#!/usr/bin/env python3
"""Build notes-index.json from everything under notes/.

Run it from anywhere:  python3 scripts/build_index.py

What it picks up
  notes/math/**  and  notes/cs/**   PDFs (.pdf) and web notes (.md)
  Any other folder under notes/ is listed under "Other".
  Files or folders whose name starts with "_" are drafts: they are skipped.

Web notes can start with front matter:

  ---
  title: Eigenvalues and diagonalisation
  course: MAT221
  summary: When a matrix is secretly just scaling.
  tags: [linear algebra, eigenvalues]
  date: 2026-11-20
  ---

Every field is optional. Without a title, the first "# Heading" is used,
then the file name. Without a date, the date of the file's last git commit
is used, so the index only changes when a note actually changes.

PDFs take the same fields from a file next to them with the same name:
notes/math/MAT123.pdf reads notes/math/MAT123.yml (the lines between the
--- fences above, without the fences).

A PDF with a folder of the same name holding book.json (made from LaTeX by
scripts/import_tex.py) is listed as a web note: the reader shows its chapters
as pages, and the PDF becomes their download.

It also writes sitemap.xml so search engines can find every note.
"""

from __future__ import annotations

import json
import re
import subprocess
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NOTES = ROOT / "notes"
OUT = ROOT / "notes-index.json"
SITEMAP = ROOT / "sitemap.xml"
SITE = "https://shreas173.github.io"
SUBJECTS = {"math", "cs"}
WORDS_PER_MINUTE = 160  # math reads slower than prose


def parse_front_matter(text: str) -> tuple[dict, str]:
    """Split a small YAML-ish front matter block (key: value lines) from the body."""
    if not text.startswith("---"):
        return {}, text
    match = re.match(r"^---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)", text, re.S)
    if not match:
        return {}, text
    meta: dict = {}
    for line in match.group(1).splitlines():
        if not line.strip() or line.lstrip().startswith("#") or ":" not in line:
            continue
        key, value = line.split(":", 1)
        key, value = key.strip().lower(), value.strip()
        if value.startswith("[") and value.endswith("]"):
            meta[key] = [v.strip().strip("'\"") for v in value[1:-1].split(",") if v.strip()]
        else:
            meta[key] = value.strip("'\"")
    return meta, text[match.end():]


def title_from_filename(path: Path) -> str:
    name = re.sub(r"[_\-]+", " ", path.stem).strip()
    return re.sub(r"\s+", " ", name)


def git_date(path: Path) -> str | None:
    try:
        out = subprocess.run(
            # --follow + --diff-filter=AM: date of the last real content change,
            # ignoring commits that only moved or renamed the file.
            ["git", "log", "-1", "--follow", "--diff-filter=AM", "--format=%cs", "--",
             str(path.relative_to(ROOT))],
            cwd=ROOT, capture_output=True, text=True, check=True,
        ).stdout.strip()
        return out or None
    except (subprocess.CalledProcessError, FileNotFoundError):
        return None


def file_date(path: Path) -> str:
    return git_date(path) or datetime.fromtimestamp(path.stat().st_mtime).date().isoformat()


def human_size(size: int) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.0f} {unit}" if unit in ("B", "KB") else f"{size:.1f} {unit}"
        size /= 1024
    return f"{size} B"


def normalise_date(value: str, fallback: str) -> str:
    try:
        return date.fromisoformat(str(value)[:10]).isoformat()
    except ValueError:
        return fallback


def sidecar_meta(path: Path) -> dict:
    """Metadata for a PDF from the .yml file beside it, if there is one."""
    side = path.with_suffix(".yml")
    if not side.is_file():
        return {}
    meta, _ = parse_front_matter("---\n" + side.read_text(encoding="utf-8").strip() + "\n---\n")
    return meta


def apply_meta(entry: dict, meta: dict) -> None:
    for key in ("title", "course", "summary"):
        if meta.get(key):
            entry[key] = meta[key]
    tags = meta.get("tags", [])
    entry["tags"] = tags if isinstance(tags, list) else [t.strip() for t in tags.split(",") if t.strip()]
    if meta.get("subject", "").lower() in SUBJECTS and entry["subject"] == "other":
        entry["subject"] = meta["subject"].lower()
    if meta.get("date"):
        entry["updated"] = normalise_date(meta["date"], entry["updated"])


def add_book(entry: dict, pdf: Path, book_file: Path) -> None:
    """A PDF converted to web pages: list it as a web note, keep the PDF as its download."""
    book = json.loads(book_file.read_text(encoding="utf-8"))
    pages = book.get("pages", [])
    entry["type"] = "web"
    entry["book"] = "notes/" + str(book_file.relative_to(NOTES)).replace("\\", "/")
    entry["pdf"] = entry["path"]
    entry["chapters"] = [{"key": p["key"], "number": p.get("number", ""), "title": p["title"]} for p in pages]
    entry["minutes"] = max(1, sum(p.get("minutes", 1) for p in pages))
    # the book's date is the newer of the PDF and the pages made from it
    entry["updated"] = max(entry["updated"], file_date(book_file))


def is_draft(path: Path) -> bool:
    return any(part.startswith("_") for part in path.relative_to(NOTES).parts)


def entry_for(path: Path) -> dict | None:
    rel = path.relative_to(NOTES)
    folder = rel.parts[0].lower() if len(rel.parts) > 1 else ""
    subject = folder if folder in SUBJECTS else "other"
    note_id = str(rel.with_suffix("")).replace("\\", "/")
    entry = {
        "id": note_id,
        "path": "notes/" + str(rel).replace("\\", "/"),
        "type": "pdf" if path.suffix.lower() == ".pdf" else "web",
        "subject": subject,
        "title": title_from_filename(path),
        "course": "",
        "summary": "",
        "tags": [],
        "updated": file_date(path),
    }
    if entry["type"] == "pdf":
        entry["size"] = human_size(path.stat().st_size)
        apply_meta(entry, sidecar_meta(path))
        book = path.with_suffix("") / "book.json"
        if book.is_file():
            add_book(entry, path, book)
        return entry

    meta, body = parse_front_matter(path.read_text(encoding="utf-8"))
    heading = re.search(r"^#\s+(.+?)\s*#*\s*$", body, re.M)
    if heading and not meta.get("title"):
        entry["title"] = heading.group(1)
    apply_meta(entry, meta)
    words = len(re.findall(r"\w+", body))
    entry["minutes"] = max(1, round(words / WORDS_PER_MINUTE))
    return entry


def write_sitemap(entries: list[dict]) -> None:
    from urllib.parse import quote
    from xml.sax.saxutils import escape

    latest = max((e["updated"] for e in entries), default=date.today().isoformat())
    urls = [(f"{SITE}/", latest)]
    for e in entries:
        urls.append((f"{SITE}/note.html?n={quote(e['id'], safe='/')}", e["updated"]))
        for page in e.get("chapters", [])[1:]:
            urls.append((f"{SITE}/note.html?n={quote(e['id'], safe='/')}&ch={quote(page['key'])}", e["updated"]))
        if e["type"] == "pdf" or e.get("pdf"):
            urls.append((f"{SITE}/{quote(e.get('pdf', e['path']), safe='/')}", e["updated"]))
    body = "".join(f"  <url><loc>{escape(u)}</loc><lastmod>{d}</lastmod></url>\n" for u, d in urls)
    SITEMAP.write_text('<?xml version="1.0" encoding="UTF-8"?>\n'
                       '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                       f"{body}</urlset>\n", encoding="utf-8")


def main() -> None:
    entries = []
    if NOTES.exists():
        for path in sorted(NOTES.rglob("*")):
            if path.is_file() and path.suffix.lower() in (".pdf", ".md") and not is_draft(path):
                entry = entry_for(path)
                if entry:
                    entries.append(entry)
    # Newest first; notes from the same day in A–Z order.
    entries.sort(key=lambda e: e["title"].lower())
    entries.sort(key=lambda e: e["updated"], reverse=True)
    OUT.write_text(json.dumps(entries, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    write_sitemap(entries)
    counts = {s: sum(e["subject"] == s for e in entries) for s in ("math", "cs", "other")}
    print(f"Wrote {OUT.name}: {len(entries)} notes ({counts['math']} math, {counts['cs']} CS, {counts['other']} other)")


if __name__ == "__main__":
    main()
