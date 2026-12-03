#!/usr/bin/env python3
"""Notes Studio: add a LaTeX note to the site from a page in your browser.

Drop a project written with mangamath.cls (its folder, or a .zip of it) on the page. The
studio checks it, runs import_tex.py and build_index.py, and opens the note in the site's
own reader. Nothing is committed or pushed.

    python3 scripts/studio.py                     # opens http://127.0.0.1:8010/studio/
    python3 scripts/studio.py --install-launcher  # adds "Notes Studio" to the app menu

It listens on 127.0.0.1 only, and stops by itself five minutes after its page is closed.
"""

from __future__ import annotations

import argparse
import http.server
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
import zipfile
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
NOTES = ROOT / "notes"
PAGE_DIR = HERE / "studio"
PORT = 8010
SUBJECTS = ("math", "cs")
NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}")
MAX_FILE = 64 << 20      # one file
MAX_UPLOAD = 256 << 20   # one project
IDLE_SECONDS = 5 * 60    # stop this long after the last request from an open studio page
SKIP_PARTS = {"__MACOSX", "node_modules"}
FIELDS = ("title", "course", "summary", "tags", "date")
TOKEN = secrets.token_urlsafe(24)

sys.path.insert(0, str(HERE))
import build_index  # noqa: E402  (reads the .yml sidecars the same way the site's index does)
import import_tex  # noqa: E402  (reads main.tex the same way the importer does)


class Problem(Exception):
    """Something the person can fix; the message is shown on the page as is."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


# ----------------------------------------------------------------------------- state

class Upload:
    def __init__(self) -> None:
        self.id = secrets.token_hex(8)
        self.dir = Path(tempfile.mkdtemp(prefix="notes-studio-"))
        self.size = 0
        self.root: Path | None = None  # the folder holding main.tex, once inspected
        self.ready = False              # inspected without problems


class Job:
    def __init__(self, upload: Upload, note: Path, fields: dict, pdf: bool) -> None:
        self.id = secrets.token_hex(8)
        self.upload, self.note, self.fields, self.pdf = upload, note, fields, pdf
        self.lines: list[str] = []
        self.state = "running"
        self.error = ""
        self.result: dict | None = None
        self.proc: subprocess.Popen | None = None

    def say(self, line: str) -> None:
        self.lines.append(line)


class State:
    lock = threading.Lock()
    uploads: dict[str, Upload] = {}
    jobs: dict[str, Job] = {}
    running: Job | None = None
    last_seen = time.monotonic()


def tools() -> dict:
    return {t: bool(shutil.which(t)) for t in ("pandoc", "latexmk", "pdflatex", "pdftocairo", "git")}


def class_installed() -> bool:
    if not shutil.which("kpsewhich"):
        return False
    run = subprocess.run(["kpsewhich", "mangamath.cls"], capture_output=True, text=True)
    return bool(run.stdout.strip())


# ----------------------------------------------------------------------------- notes on the site

def plain(tex: str) -> str:
    """A title or subtitle from main.tex as text."""
    s = tex.replace(r"\today", date.today().strftime("%-d %B %Y")).replace("\\\\", " ")
    s = re.sub(r"\\([&%$#_{}])", r"\1", s)
    s = s.replace("~", " ").replace("---", "—").replace("--", "–").replace("``", "“").replace("''", "”")
    s = re.sub(r"\\[A-Za-z]+\*?", "", s).replace("{", "").replace("}", "")
    return re.sub(r"\s+", " ", s).strip()


def existing_notes() -> list[dict]:
    notes = []
    for subject in SUBJECTS:
        folder = NOTES / subject
        if not folder.is_dir():
            continue
        for path in sorted(folder.iterdir(), key=lambda p: p.name.lower()):
            if path.suffix.lower() not in (".pdf", ".md") or path.name.startswith("_"):
                continue
            stem = path.with_suffix("")
            book_file = stem / "book.json"
            book = {}
            if path.suffix.lower() == ".pdf" and book_file.is_file():
                try:
                    book = json.loads(book_file.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    book = {}
            meta = build_index.sidecar_meta(path) if path.suffix.lower() == ".pdf" else {}
            tags = meta.get("tags", [])
            notes.append({
                "id": f"{subject}/{stem.name}", "subject": subject, "name": stem.name,
                "isBook": bool(book), "hasPdf": path.suffix.lower() == ".pdf",
                "title": meta.get("title") or plain(book.get("title", "")) or stem.name,
                "book": {k: plain(book.get(k, "")) for k in ("kicker", "title", "subtitle")},
                "meta": {"title": meta.get("title", ""), "course": meta.get("course", ""),
                         "summary": meta.get("summary", ""), "date": meta.get("date", ""),
                         "tags": ", ".join(tags) if isinstance(tags, list) else tags},
            })
    return notes


def taken(subject: str, name: str) -> bool:
    """Is there already a note, or anything else, under this name in the subject's folder?"""
    folder = NOTES / subject
    if not folder.is_dir():
        return False
    lower = name.lower()
    return any(p.name.lower() in (lower, lower + ".pdf", lower + ".md", lower + ".yml", lower + ".importing")
               for p in folder.iterdir())


def write_sidecar(path: Path, fields: dict) -> None:
    """Set the library card's lines in a note's .yml, keeping any other lines it has."""
    old = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    out, seen = [], set()
    for line in old:
        key = line.split(":", 1)[0].strip().lower() if ":" in line and not line.lstrip().startswith("#") else ""
        if key in FIELDS:
            seen.add(key)
            if fields[key] and key not in [l.split(":", 1)[0] for l in out]:
                out.append(f"{key}: {fields[key]}")
        else:
            out.append(line)
    out += [f"{k}: {fields[k]}" for k in FIELDS if k not in seen and fields[k]]
    if any(l.strip() for l in out):
        path.write_text("\n".join(out).strip("\n") + "\n", encoding="utf-8")
    elif path.exists():
        path.unlink()


# ----------------------------------------------------------------------------- uploads

def safe_parts(raw: str) -> list[str] | None:
    """The parts of an uploaded file's path, or None to skip the file. Refuses to climb out."""
    parts = [p for p in raw.replace("\\", "/").split("/") if p not in ("", ".")]
    if not parts or any(p == ".." or "\0" in p for p in parts):
        raise Problem(f"Can't take a file called {raw!r}.")
    if any(p.startswith(".") or p in SKIP_PARTS for p in parts):
        return None  # .git, .latexmkrc, editor folders: not part of the notes
    return parts


def save_file(upload: Upload, raw_path: str, stream, length: int) -> bool:
    parts = safe_parts(raw_path)
    if parts is None:
        stream.read(length)
        return False
    if length > MAX_FILE:
        raise Problem(f"{parts[-1]} is over {MAX_FILE >> 20} MB.", 413)
    if upload.size + length > MAX_UPLOAD:
        raise Problem(f"The project is over {MAX_UPLOAD >> 20} MB.", 413)
    target = upload.dir.joinpath(*parts)
    target.parent.mkdir(parents=True, exist_ok=True)
    left = length
    with open(target, "wb") as out:
        while left:
            chunk = stream.read(min(left, 1 << 16))
            if not chunk:
                raise Problem("The upload was cut off. Try again.")
            out.write(chunk)
            left -= len(chunk)
    upload.size += length
    return True


def unzip(upload: Upload, archive: Path) -> None:
    total = 0
    try:
        with zipfile.ZipFile(archive) as z:
            for info in z.infolist():
                if info.is_dir():
                    continue
                parts = safe_parts(info.filename)
                if parts is None:
                    continue
                total += info.file_size
                if total > MAX_UPLOAD:
                    raise Problem(f"The .zip unpacks to more than {MAX_UPLOAD >> 20} MB.", 413)
                target = upload.dir.joinpath(*parts)
                target.parent.mkdir(parents=True, exist_ok=True)
                with z.open(info) as src, open(target, "wb") as out:
                    shutil.copyfileobj(src, out)
    except zipfile.BadZipFile:
        raise Problem(f"{archive.name} isn't a .zip file that can be opened.")
    archive.unlink()


def find_root(upload: Upload) -> Path:
    mains = sorted(upload.dir.rglob("main.tex"), key=lambda p: len(p.parts))
    if not mains:
        raise Problem("There's no main.tex in what you dropped. Drop the folder that holds "
                      "main.tex, chapters/ and mangamath.cls.")
    top = [p for p in mains if len(p.parts) == len(mains[0].parts)]
    if len(top) > 1:
        names = ", ".join(str(p.parent.relative_to(upload.dir)) for p in top)
        raise Problem(f"That's {len(top)} projects ({names}). Drop them one at a time.")
    return mains[0].parent


def suggest_name(upload: Upload, root: Path, title: str) -> str:
    base = root.name if root != upload.dir else title
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", base).strip("-._")
    return name[:80] or "note"


def course_from(meta: dict) -> str:
    code = re.search(r"\b[A-Z]{2,4}\s?\d{3}[A-Z]?\b", meta["kicker"])
    if code:
        # a term or a year ("Fall 2024", "September 2025"), not "Last updated 3 December 2026"
        when = meta["date"] if re.fullmatch(r"(?:[A-Za-z]+\s+)?(?:19|20)\d\d", meta["date"]) else ""
        return code.group(0) + (f", {when}" if when else "")
    return meta["subtitle"]


def summary_from(chapters: list[dict]) -> str:
    titles = [c["title"] for c in chapters if c["number"]]
    if not titles:
        return ""
    text = titles[0] if len(titles) == 1 else ", ".join(titles[:-1]) + " and " + titles[-1]
    return text[0].upper() + text[1:] + "."


def inspect(upload: Upload) -> dict:
    files = [p for p in upload.dir.rglob("*") if p.is_file()]
    if len(files) == 1 and files[0].suffix.lower() == ".zip":
        unzip(upload, files[0])
        files = [p for p in upload.dir.rglob("*") if p.is_file()]
    root = find_root(upload)
    upload.root, upload.ready = root, False
    have = tools()
    problems: list[str] = []
    checks: list[dict] = []

    main_tex = import_tex.strip_comments((root / "main.tex").read_text(encoding="utf-8", errors="replace"))
    if not re.search(r"\\documentclass\s*(\[[^\]]*\])?\s*\{mangamath\}", main_tex):
        problems.append(r"main.tex doesn't use the mangamath class (\documentclass{mangamath}).")
    if (root / "mangamath.cls").is_file():
        checks.append({"ok": True, "text": "mangamath.cls is in the project"})
    elif class_installed():
        checks.append({"ok": True, "text": "mangamath.cls comes from your TeX installation"})
    else:
        problems.append("mangamath.cls isn't in the project. Put a copy next to main.tex.")
    if (root / "macros.tex").is_file():
        checks.append({"ok": True, "text": "macros.tex is there, so its shortcuts work on the web"})
    else:
        checks.append({"ok": False, "text": "No macros.tex: only the class's own shortcuts will work on the web"})

    meta, chapters, pictures = {k: "" for k in ("kicker", "title", "subtitle", "author", "date")}, [], 0
    try:
        raw_meta, pages = import_tex.read_book(root)
        meta = {k: plain(v) for k, v in raw_meta.items()}
        chapters = [{"number": p.number, "title": plain(p.title)} for p in pages]
        pictures = sum(len(re.findall(r"\\begin\{tikzpicture\}", p.source)) for p in pages)
        if not any(c["number"] for c in chapters):
            problems.append(r"No chapters found. The importer reads them from \input{...} lines after \mainmatter.")
    except SystemExit as e:
        problems.append(str(e).removeprefix("import_tex: "))
    except FileNotFoundError as e:
        missing = Path(e.filename or "?")
        try:
            missing = missing.relative_to(root)
        except ValueError:
            pass
        problems.append(f"main.tex reads {missing}, which isn't in the project.")
    except IndexError:
        problems.append(r"main.tex has no \begin{document}.")
    except UnicodeDecodeError as e:
        problems.append(f"A .tex file isn't UTF-8 text ({e.reason}).")

    if pictures:
        checks.append({"ok": True, "text": f"{pictures} TikZ picture{'s' * (pictures != 1)}, drawn as SVG for the web"})
    for tool, why in (("pandoc", "pandoc 3 converts the chapters"), ("latexmk", "latexmk builds the PDF"),
                      ("pdflatex", "pdflatex draws the pictures"), ("pdftocairo", "pdftocairo (poppler-utils) turns the pictures into SVG")):
        if not have[tool] and (tool not in ("pdflatex", "pdftocairo") or pictures):
            problems.append(f"{tool} isn't installed: {why}.")

    notes = existing_notes()
    match = next((n for n in notes if n["isBook"] and meta["title"]
                  and n["book"]["title"] == meta["title"] and n["book"]["kicker"] == meta["kicker"]
                  and n["book"]["subtitle"] == meta["subtitle"]), None)
    kicker = meta["kicker"]
    subject = "cs" if re.search(r"\b(CSE?|CS)\s?\d{3}", kicker) else "math"
    upload.ready = not problems
    return {
        "project": root.name if root != upload.dir else "the project",
        "files": len(files),
        "meta": meta, "chapters": chapters, "pictures": pictures,
        "checks": checks, "problems": problems,
        "suggest": {"name": suggest_name(upload, root, meta["title"]), "subject": subject,
                    "replace": match["id"] if match else None,
                    "title": meta["title"], "course": course_from(meta), "summary": summary_from(chapters)},
    }


# ----------------------------------------------------------------------------- converting

def clean_fields(body: dict) -> dict:
    out = {}
    for key in ("title", "course", "summary"):
        value = re.sub(r"\s+", " ", str(body.get(key) or "")).strip()
        if len(value) > 400:
            raise Problem(f"The {key} is too long (400 characters at most).")
        out[key] = value
    tags = body.get("tags") or ""
    tags = tags if isinstance(tags, list) else str(tags).split(",")
    tags = [re.sub(r"[\s\[\]]+", " ", str(t)).strip() for t in tags]
    out["tags"] = "[" + ", ".join(t for t in tags if t) + "]" if any(tags) else ""
    when = str(body.get("date") or "").strip()
    if when:
        try:
            when = date.fromisoformat(when).isoformat()
        except ValueError:
            raise Problem("The date should look like 2026-12-03.")
    out["date"] = when
    return out


def start_job(body: dict) -> Job:
    upload = State.uploads.get(str(body.get("upload")))
    if not upload or not upload.root:
        raise Problem("That upload has gone. Drop the project again.", 404)
    if not upload.ready:
        raise Problem("The project has problems to fix first.")
    subject, name, mode = body.get("subject"), str(body.get("name") or ""), body.get("mode")
    if subject not in SUBJECTS:
        raise Problem("Pick Math or CS.")
    if not NAME_RE.fullmatch(name) or name.endswith(".importing") or name.lower().endswith((".pdf", ".md", ".yml")):
        raise Problem("Use letters, digits, dashes, dots and underscores for the file name, "
                      "starting with a letter or digit.")
    note = NOTES / subject / name
    if mode == "new":
        if taken(subject, name):
            raise Problem(f"There's already a note called {name} under {subject.upper() if subject == 'cs' else 'Math'}. "
                          "Pick another name, or replace that note.", 409)
        pdf = True
    elif mode == "replace":
        if not (note / "book.json").is_file() or not note.with_suffix(".pdf").is_file():
            raise Problem(f"{subject}/{name} isn't a LaTeX note that can be replaced.", 404)
        pdf = bool(body.get("pdf", True))
    else:
        raise Problem("Choose a new note or a note to replace.")
    fields = clean_fields(body)
    with State.lock:
        if State.running:
            raise Problem("A conversion is already running. Wait for it to finish.", 409)
        job = Job(upload, note, fields, pdf)
        State.jobs[job.id] = job
        State.running = job
    threading.Thread(target=run_job, args=(job,), daemon=True).start()
    return job


def run_job(job: Job) -> None:
    try:
        cmd = [sys.executable, "-u", str(HERE / "import_tex.py"), str(job.upload.root), str(job.note)]
        if not job.pdf:
            cmd.append("--no-pdf")
        job.proc = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    text=True, errors="replace", bufsize=1)
        for line in job.proc.stdout:
            line = line.rstrip("\n")
            if not line.startswith("  next: "):
                job.say(line)
        if job.proc.wait():
            # The importer's own message, which can run over several lines, is the last thing it printed.
            start = max((i for i, l in enumerate(job.lines) if l.startswith("import_tex: ")), default=None)
            # (Its pointer to main.log is left out: that's in the upload's copy, which the studio deletes.)
            message = "\n".join(l for l in job.lines[start:] if not l.strip().startswith("see main.log in ")
                                 ).removeprefix("import_tex: ") if start is not None else ""
            raise Problem(message or "The importer stopped. Its output is below.")

        job.say("studio: writing the library card")
        write_sidecar(job.note.with_suffix(".yml"), job.fields)
        job.say("studio: updating the library index")
        run = subprocess.run([sys.executable, str(HERE / "build_index.py")], cwd=ROOT,
                             capture_output=True, text=True, errors="replace")
        job.lines += [l for l in (run.stdout + run.stderr).splitlines() if l.strip()]
        if run.returncode:
            raise Problem("The note was converted, but updating the library index failed. Its output is below.")

        book = json.loads((job.note / "book.json").read_text(encoding="utf-8"))
        rel = job.note.relative_to(ROOT).as_posix()
        note_id = job.note.relative_to(NOTES).as_posix()
        files = [f"{rel}.pdf", f"{rel}/"] + ([f"{rel}.yml"] if job.note.with_suffix(".yml").exists() else [])
        job.result = {
            "id": note_id, "url": f"/note.html?n={urllib.parse.quote(note_id)}",
            "title": job.fields["title"] or plain(book.get("title", "")) or job.note.name,
            "pages": len(book["pages"]),
            "chapters": sum(1 for p in book["pages"] if p.get("number")),
            "pictures": len(list((job.note / "fig").glob("*.svg"))),
            "minutes": sum(p.get("minutes", 1) for p in book["pages"]),
            "warnings": [l.strip().removeprefix("warning: ") for l in job.lines if l.strip().startswith("warning:")],
            "pdfRebuilt": job.pdf,
            "files": files + ["notes-index.json", "sitemap.xml"],
        }
        job.state = "done"
        job.say("studio: done")
    except Problem as e:
        job.state, job.error = "failed", str(e)
    except Exception as e:  # keep the server up and say what happened
        job.state, job.error = "failed", f"The studio hit an error: {e!r}"
    finally:
        with State.lock:
            State.running = None


# ----------------------------------------------------------------------------- HTTP

class Handler(http.server.SimpleHTTPRequestHandler):
    server_version = "NotesStudio"
    sys_version = ""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_request(self, code="-", size="-"):  # quiet, apart from errors
        if str(getattr(code, "value", code)).startswith(("4", "5")):
            super().log_request(code, size)

    def end_headers(self):
        # Always the files as they are on disk now: a note converted a minute ago, not a cached copy.
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def host_ok(self) -> bool:
        # Refuses requests made through another name for this machine (DNS rebinding).
        port = self.server.server_port
        if self.headers.get("Host", "") in (f"127.0.0.1:{port}", f"localhost:{port}"):
            return True
        self.send_error(403, "Use http://127.0.0.1:%d/studio/" % port)
        return False

    def send_json(self, status: int, data: dict) -> None:
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1 << 20:
            raise Problem("Request too large.", 413)
        try:
            data = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            raise Problem("That wasn't JSON.")
        if not isinstance(data, dict):
            raise Problem("That wasn't a JSON object.")
        return data

    # -- pages

    def do_GET(self):
        if not self.host_ok():
            return
        path = urllib.parse.urlsplit(self.path).path
        if path.startswith("/api/"):
            return self.api("GET", path)
        if path == "/studio":
            self.send_response(301)
            self.send_header("Location", "/studio/")
            self.end_headers()
            return
        if path.startswith("/studio/"):
            return self.studio_file(path.removeprefix("/studio/") or "index.html")
        if any(part.startswith(".") for part in path.split("/")):
            return self.send_error(404)
        super().do_GET()

    def do_HEAD(self):
        if self.host_ok():
            super().do_HEAD()

    def studio_file(self, name: str) -> None:
        types = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
                 ".js": "text/javascript; charset=utf-8"}
        file = PAGE_DIR / name
        if "/" in name or file.suffix not in types or not file.is_file():
            return self.send_error(404)
        body = file.read_bytes()
        if name == "index.html":
            body = body.replace(b"__STUDIO_TOKEN__", TOKEN.encode())
        self.send_response(200)
        self.send_header("Content-Type", types[file.suffix])
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(body)

    # -- API

    def do_POST(self):
        if self.host_ok():
            self.api("POST", urllib.parse.urlsplit(self.path).path)

    def do_PUT(self):
        if self.host_ok():
            self.api("PUT", urllib.parse.urlsplit(self.path).path)

    def api(self, method: str, path: str) -> None:
        if path == "/api/hello" and method == "GET":  # lets a second launch find this one
            return self.send_json(200, {"app": "notes-studio"})
        # A custom header can't be sent cross-site without a CORS preflight this server never
        # answers, so other websites can't drive the studio.
        if not secrets.compare_digest(self.headers.get("X-Studio-Token", ""), TOKEN):
            return self.send_json(403, {"error": "Open the studio from http://127.0.0.1:%d/studio/." % PORT})
        State.last_seen = time.monotonic()
        try:
            self.route(method, path)
        except Problem as e:
            self.send_json(e.status, {"error": str(e)})
        except Exception as e:
            self.log_error("API error: %r", e)
            self.send_json(500, {"error": f"The studio hit an error: {e!r}"})

    def route(self, method: str, path: str) -> None:
        parts = path.strip("/").split("/")[1:]
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        if method == "POST" and parts == ["ping"]:
            return self.send_json(200, {"ok": True})
        if method == "GET" and parts == ["status"]:
            return self.send_json(200, {"tools": tools(), "notes": existing_notes(), "root": str(ROOT)})
        if method == "POST" and parts == ["uploads"]:
            upload = Upload()
            with State.lock:
                # Only the newest few uploads are kept.
                for old in list(State.uploads.values())[:-3]:
                    if not State.running or State.running.upload is not old:
                        shutil.rmtree(old.dir, ignore_errors=True)
                        State.uploads.pop(old.id, None)
                State.uploads[upload.id] = upload
            return self.send_json(201, {"id": upload.id})
        if len(parts) >= 2 and parts[0] == "uploads":
            upload = State.uploads.get(parts[1])
            if not upload:
                raise Problem("That upload has gone. Drop the project again.", 404)
            if method == "PUT" and parts[2:] == ["file"]:
                length = int(self.headers.get("Content-Length") or 0)
                saved = save_file(upload, (query.get("path") or [""])[0], self.rfile, length)
                return self.send_json(200, {"saved": saved})
            if method == "POST" and parts[2:] == ["inspect"]:
                return self.send_json(200, inspect(upload))
        if method == "POST" and parts == ["convert"]:
            job = start_job(self.read_json())
            return self.send_json(202, {"job": job.id})
        if method == "GET" and len(parts) == 2 and parts[0] == "jobs":
            job = State.jobs.get(parts[1])
            if not job:
                raise Problem("No such conversion.", 404)
            since = int((query.get("since") or ["0"])[0] or 0)
            return self.send_json(200, {"state": job.state, "lines": job.lines[since:], "next": len(job.lines),
                                        "error": job.error, "result": job.result})
        if method == "POST" and parts == ["quit"]:
            self.send_json(200, {"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        raise Problem("Not found.", 404)


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


# ----------------------------------------------------------------------------- running

def already_running(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/hello", timeout=2) as r:
            return json.load(r).get("app") == "notes-studio"
    except (OSError, ValueError):
        return False


def tell(message: str) -> None:
    """Print, and when started from the app menu (no terminal) show a desktop notification too."""
    print(message, file=sys.stderr)
    if not sys.stderr.isatty() and shutil.which("notify-send"):
        subprocess.run(["notify-send", "Notes Studio", message], check=False)


def watch_idle(server: Server) -> None:
    while True:
        time.sleep(20)
        if not State.running and time.monotonic() - State.last_seen > IDLE_SECONDS:
            print("The studio page has been closed for a while: stopping.")
            server.shutdown()
            return


def install_launcher() -> None:
    def quote(arg: str) -> str:  # the Exec key's own quoting rules
        if re.fullmatch(r"[A-Za-z0-9/._+-]+", arg):
            return arg
        return '"' + re.sub(r'(["`$\\])', r"\\\1", arg) + '"'

    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    target = data / "applications" / "notes-studio.desktop"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("\n".join([
        "[Desktop Entry]",
        "Type=Application",
        "Name=Notes Studio",
        "Comment=Turn a mangamath LaTeX project into a note for the notes site",
        f"Exec={quote(sys.executable)} {quote(str(Path(__file__).resolve()))}",
        f"Icon={ROOT / 'assets' / 'favicon.svg'}",
        "Terminal=false",
        "Categories=Education;",
        "StartupNotify=false",
        "",
    ]), encoding="utf-8")
    if shutil.which("update-desktop-database"):
        subprocess.run(["update-desktop-database", str(target.parent)], check=False, capture_output=True)
    print(f"Added Notes Studio to the app menu ({target}).\nTo take it out again, delete that file.")


def main() -> None:
    global PORT
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--port", type=int, default=PORT, help=f"port on 127.0.0.1 (default {PORT})")
    ap.add_argument("--no-browser", action="store_true", help="don't open the page in a browser")
    ap.add_argument("--install-launcher", action="store_true", help='add "Notes Studio" to the app menu, then exit')
    args = ap.parse_args()
    if args.install_launcher:
        return install_launcher()

    PORT = args.port
    url = f"http://127.0.0.1:{PORT}/studio/"
    try:
        server = Server(("127.0.0.1", PORT), Handler)
    except OSError:
        if already_running(PORT):
            print(f"The studio is already running: {url}")
            if not args.no_browser:
                webbrowser.open(url)
            return
        tell(f"Port {PORT} is taken by another program. Start the studio with --port and another number.")
        sys.exit(1)

    def stop(*_):
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    threading.Thread(target=watch_idle, args=(server,), daemon=True).start()
    print(f"Notes Studio: {url}  (Ctrl+C to stop)")
    if not args.no_browser:
        threading.Timer(0.3, webbrowser.open, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        job = State.running
        if job and job.proc and job.proc.poll() is None:
            # Ctrl+C for the importer, which then throws away its half-built folder.
            job.proc.send_signal(signal.SIGINT)
            try:
                job.proc.wait(15)
            except subprocess.TimeoutExpired:
                job.proc.kill()
        for upload in State.uploads.values():
            shutil.rmtree(upload.dir, ignore_errors=True)


if __name__ == "__main__":
    main()
