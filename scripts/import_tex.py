#!/usr/bin/env python3
"""Turn a LaTeX note written with mangamath.cls into web pages for the site's reader.

    python3 scripts/import_tex.py ~/Documents/Latex/Calculus-I notes/math/MAT123

The first argument is the LaTeX project: main.tex, macros.tex, chapters/*.tex and
mangamath.cls. The second is where the note lives on the site, without an extension.
That example writes

    notes/math/MAT123.pdf          the PDF, rebuilt with latexmk (skip with --no-pdf)
    notes/math/MAT123/book.json    titles, chapters, sections and reading times
    notes/math/MAT123/*.html       one page per chapter, plus front and back matter
    notes/math/MAT123/fig/*.svg    every TikZ or pgfplots picture

Then run scripts/build_index.py: a PDF with a book folder beside it is listed as a web
note, and the PDF becomes its download.

Runs on your own machine, not in GitHub Actions: it needs TeX Live (latexmk, pdflatex),
pandoc 3 and pdftocairo (poppler-utils). It never edits your .tex files.
"""
from __future__ import annotations

import argparse
import html
import json
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NOTES = ROOT / "notes"
FILTER = Path(__file__).with_name("tex_filter.lua")
WORDS_PER_MINUTE = 160
PICTURE_SCALE = 1.25

# Statements mangamath defines, as (name shown, callout colour on the site).
KINDS = {
    "theorem": ("Theorem", "theorem"), "proposition": ("Proposition", "theorem"),
    "lemma": ("Lemma", "theorem"), "corollary": ("Corollary", "theorem"),
    "conjecture": ("Conjecture", "theorem"),
    "definition": ("Definition", "definition"), "axiom": ("Axiom", "definition"),
    "notation": ("Notation", "definition"),
    "example": ("Example", "example"), "exercise": ("Exercise", "example"),
    "remark": ("Remark", "note"),
}
UNNUMBERED = {"proof": "Proof", "solution": "Solution"}
GROUP_OF_STYLE = {"major": "theorem", "def": "definition", "minor": "example"}
NOTE_LIKE = {"remark", "note"}

# The class's math shortcuts, written so pandoc can expand them. Paired delimiters become
# fixed size; their starred, self-sizing forms are renamed to \absS and so on first.
CLASS_MACROS = r"""
\newcommand{\NN}{\mathbb{N}}\newcommand{\ZZ}{\mathbb{Z}}\newcommand{\QQ}{\mathbb{Q}}
\newcommand{\RR}{\mathbb{R}}\newcommand{\CC}{\mathbb{C}}\newcommand{\FF}{\mathbb{F}}
\newcommand{\eps}{\varepsilon}\newcommand{\defeq}{\coloneqq}\newcommand{\dd}{\mathop{}\!\mathrm{d}}
\newcommand{\given}{\mid}
\newcommand{\abs}[1]{\lvert #1\rvert}\newcommand{\absS}[1]{\left\lvert #1\right\rvert}
\newcommand{\norm}[1]{\lVert #1\rVert}\newcommand{\normS}[1]{\left\lVert #1\right\rVert}
\newcommand{\floor}[1]{\lfloor #1\rfloor}\newcommand{\floorS}[1]{\left\lfloor #1\right\rfloor}
\newcommand{\ceil}[1]{\lceil #1\rceil}\newcommand{\ceilS}[1]{\left\lceil #1\right\rceil}
\newcommand{\inner}[2]{\langle #1,#2\rangle}\newcommand{\innerS}[2]{\left\langle #1,#2\right\rangle}
\newcommand{\set}[1]{\{#1\}}\newcommand{\setS}[1]{\left\{#1\right\}}
\DeclareMathOperator{\id}{id}\DeclareMathOperator{\im}{im}\DeclareMathOperator{\rank}{rank}
\DeclareMathOperator{\supp}{supp}\DeclareMathOperator{\diam}{diam}\DeclareMathOperator{\dist}{dist}
\DeclareMathOperator{\spn}{span}
"""


def fail(message: str) -> None:
    sys.exit(f"import_tex: {message}")


# ----------------------------------------------------------------------------- reading TeX

def read_group(s: str, i: int, open_: str = "{", close: str = "}") -> tuple[str, int]:
    """s[i] opens a group. Returns (its inside, the index just after it closes)."""
    if s[i] != open_:
        raise ValueError(f"expected {open_!r} near: {s[i:i + 60]!r}")
    depth, j = 0, i
    while j < len(s):
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if open_ == "[" and c == "{":  # a ] inside braces doesn't close the brackets
            _, j = read_group(s, j)
            continue
        if c == open_:
            depth += 1
        elif c == close:
            depth -= 1
            if depth == 0:
                return s[i + 1:j], j + 1
        j += 1
    raise ValueError(f"unbalanced {open_!r} near: {s[i:i + 60]!r}")


def skip_space(s: str, i: int) -> int:
    while i < len(s) and s[i] in " \t\n":
        i += 1
    return i


def read_args(s: str, i: int, n: int) -> tuple[list[str], int]:
    args = []
    for _ in range(n):
        arg, i = read_group(s, skip_space(s, i))
        args.append(arg)
    return args, i


def replace_command(s: str, name: str, nargs: int, render) -> str:
    """Replace every \\name{a}{b}... with render([a, b, ...])."""
    pat = re.compile(r"\\" + name + r"(?![A-Za-z])")
    out, i = [], 0
    while (m := pat.search(s, i)):
        args, end = read_args(s, m.end(), nargs)
        out += [s[i:m.start()], render(args)]
        i = end
    return "".join(out + [s[i:]])


def find_env(s: str, name: str, start: int = 0) -> tuple[int, int, int, int] | None:
    """(begin, body start, body end, end) of the next \\begin{name}...\\end{name}, nesting-aware."""
    b = s.find(f"\\begin{{{name}}}", start)
    if b < 0:
        return None
    depth, i = 0, b
    tok = re.compile(r"\\(begin|end)\{" + re.escape(name) + r"\}")
    while (m := tok.search(s, i)):
        depth += 1 if m.group(1) == "begin" else -1
        if depth == 0:
            return b, b + len(f"\\begin{{{name}}}"), m.start(), m.end()
        i = m.end()
    raise ValueError(f"\\begin{{{name}}} is never closed")


def strip_comments(s: str) -> str:
    out = []
    for line in s.split("\n"):
        m = re.search(r"(?<!\\)%", line)
        if m:
            line = line[:m.start()]
            if not line.strip():
                continue
        out.append(line)
    return "\n".join(out)


def command_arg(s: str, name: str) -> str:
    m = re.search(r"\\" + name + r"\s*\{", s)
    return read_group(s, m.end() - 1)[0].strip() if m else ""


def sanitize(label: str) -> str:
    """Labels become HTML ids and URL fragments: keep them plain."""
    return re.sub(r"[^A-Za-z0-9_-]+", "-", label).strip("-") or "x"


# ----------------------------------------------------------------------------- macros

DEF_RE = re.compile(r"\\(newcommand|renewcommand|providecommand|DeclareMathOperator\*?|let)(?![A-Za-z])")


def math_macros(macros_tex: str) -> str:
    """The \\newcommand-style definitions in macros.tex that pandoc should expand."""
    text, keep, i = strip_comments(macros_tex), [], 0
    while (m := DEF_RE.search(text, i)):
        k = skip_space(text, m.end())
        try:
            if m.group(1) == "let":
                mm = re.match(r"\\[A-Za-z]+\s*=?\s*\\[A-Za-z]+", text[k:])
                end = k + mm.end()
            else:
                if text[k] == "{":
                    _, k = read_group(text, k)
                else:
                    k += re.match(r"\\[A-Za-z]+", text[k:]).end()
                k = skip_space(text, k)
                while text[k] == "[":
                    _, k = read_group(text, k, "[", "]")
                    k = skip_space(text, k)
                _, end = read_group(text, k)
        except (ValueError, AttributeError, IndexError):
            i = m.end()
            continue
        definition = text[m.start():end]
        # Pictures, environments and anything with internals are for the PDF only.
        if not re.search(r"tikz|pgf|\\begin|minipage|caption|@|\\par\b", definition):
            keep.append(unwrap(definition, "ensuremath"))
        i = end
    return "\n".join(keep)


def unwrap(s: str, name: str) -> str:
    return replace_command(s, name, 1, lambda a: a[0])


def statement_kinds(macros_tex: str) -> dict[str, tuple[str, str]]:
    kinds = dict(KINDS)
    for style, env, name, _ in re.findall(r"\\NewStatement\{(\w+)\}\{(\w+)\}\{([^}]*)\}\{([^}]*)\}", macros_tex):
        kinds[env] = (name, "note" if env in NOTE_LIKE else GROUP_OF_STYLE.get(style, "example"))
    return kinds


# ----------------------------------------------------------------------------- the book

@dataclass
class Page:
    key: str              # ?ch= value: the chapter number, or a slug for front and back matter
    title: str
    number: str           # "" for unnumbered pages
    source: str           # LaTeX of the page body
    tagline: str = ""
    html: str = ""
    sections: list = field(default_factory=list)
    words: int = 0


@dataclass
class Label:
    kind: str             # statement kind, "section", "chapter", "equation" or "figure"
    name: str             # what \cref calls it: "Theorem", "Section", ...
    number: str
    page: str             # Page.key
    anchor: str           # id on that page; "" for the top


@dataclass
class Picture:
    code: str
    width: float          # fraction of the text width the picture was drawn in
    file: str = ""
    size: tuple = (0, 0)  # CSS pixels


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "page"


def read_book(src: Path) -> tuple[dict, list[Page]]:
    main = strip_comments((src / "main.tex").read_text(encoding="utf-8"))
    meta = {k: command_arg(main, k) for k in ("kicker", "title", "subtitle", "author", "date")}
    body = main.split(r"\begin{document}", 1)[1].split(r"\end{document}", 1)[0]

    def split_star_chapters(text: str) -> list[Page]:
        pages = []
        for part in re.split(r"(?=\\chapter\*\s*\{)", text):
            m = re.match(r"\\chapter\*\s*\{", part)
            if not m:
                continue
            title, end = read_group(part, m.end() - 1)
            pages.append(Page(slug(title), title, "", part[end:]))
        return pages

    front, rest = "", body
    if r"\mainmatter" in body:
        front, rest = body.split(r"\mainmatter", 1)
    front = front.split(r"\maketitle", 1)[-1].split(r"\tableofcontents", 1)[0]
    back = ""
    if r"\backmatter" in rest:
        rest, back = rest.split(r"\backmatter", 1)

    pages = split_star_chapters(front)
    for n, name in enumerate(re.findall(r"\\input\{([^}]+)\}", rest), 1):
        path = src / (name if name.endswith(".tex") else name + ".tex")
        text = strip_comments(path.read_text(encoding="utf-8"))
        m = re.search(r"\\chapter\s*\{", text)
        if not m:
            fail(f"{path.name} has no \\chapter")
        title = read_group(text, m.end() - 1)[0]
        pages.append(Page(str(n), title, str(n), text))
    pages += split_star_chapters(back)
    if re.search(r"\\begin\{thebibliography\}", back) and not any(p.key == "bibliography" for p in pages):
        pages.append(Page("bibliography", "Bibliography", "", back))
    return meta, pages


# ----------------------------------------------------------------------------- cleanup

def tidy(s: str) -> tuple[str, str]:
    """Rewrite what pandoc or KaTeX don't know. Returns (text, tagline)."""
    tagline = ""
    m = re.search(r"\\tagline\s*\{", s)
    if m:
        tagline, end = read_group(s, m.end() - 1)
        s = s[:m.start()] + s[end:]
        tagline = re.sub(r"\s*\\\\\s*", " ", tagline).strip()
    s = re.sub(r"\\qedhere\b", "", s)
    s = re.sub(r"\\(big|med|small)break\b", "", s)
    s = unwrap(s, "NoCaseChange")
    s = unwrap(s, "ensuremath")
    s = replace_command(s, "vdotswithin", 1, lambda a: r"\vdots")
    s = re.sub(r"\\(abs|norm|floor|ceil|inner|set)\*", r"\\\1S", s)
    s = re.sub(r"\\begin\{thebibliography\}\s*\{[^}]*\}", r"\\begin{thebibliography}", s)
    for name, sample in (("alph", "(a)"), ("Alph", "(A)"), ("roman", "(i)"), ("Roman", "(I)"), ("arabic", "(1)")):
        s = re.sub(r"\\begin\{enumerate\}\[\s*label\s*=\s*\(\\" + name + r"\*\)\s*\]",
                   lambda _, x=sample: r"\begin{enumerate}[" + x + "]", s)

    def multicolumn(args: list[str]) -> str:
        n = int(args[0])  # KaTeX can't span columns: put the cell in the middle column
        mid = (n + 1) // 2
        return "&" * (mid - 1) + " " + args[2] + " " + "&" * (n - mid)
    s = replace_command(s, "multicolumn", 3, multicolumn)
    return s, tagline


# ----------------------------------------------------------------------------- pictures

def take_pictures(s: str, pictures: list[Picture]) -> str:
    """Swap TikZ and pgfplots pictures for <img> placeholders; the code is drawn later."""
    def place(code: str, width: float, caption: str | None) -> str:
        pictures.append(Picture(code.strip(), width))
        img = rf"\includegraphics{{@@PICTURE{len(pictures) - 1}@@}}"
        if caption is None:
            return img
        return f"\n\\begin{{figure}}\n{img}\n\\caption{{{caption}}}\n\\end{{figure}}\n"

    # \graphcell{caption}{axis code}: half-width graphs, two to a row
    s = replace_command(s, "graphcell", 2,
                        lambda a: place(rf"\begin{{tikzpicture}}{a[1]}\end{{tikzpicture}}", 0.48, a[0]))
    s = re.sub(r"\\hfill\s*(?=\n\\begin\{figure\})", "", s)

    # a centred picture with \captionof{figure}{...} under it
    out, i = [], 0
    while (env := find_env(s, "center", i)):
        b, bs, be, e = env
        inner = s[bs:be]
        cap = re.search(r"\\captionof\{figure\}\s*\{", inner)
        if cap and re.search(r"\\begin\{tikzpicture\}|\\setmap\b", inner):
            caption, end = read_group(inner, cap.end() - 1)
            out += [s[i:b], place(inner[:cap.start()] + inner[end:], 1.0, caption)]
        else:
            out.append(s[i:e])
        i = e
    s = "".join(out + [s[i:]])

    # any other picture, uncaptioned
    out, i = [], 0
    while (env := find_env(s, "tikzpicture", i)):
        b, _, _, e = env
        out += [s[i:b], place(s[b:e], 1.0, None)]
        i = e
    s = "".join(out + [s[i:]])
    return replace_command(s, "setmap", 3, lambda a: place(rf"\setmap{{{a[0]}}}{{{a[1]}}}{{{a[2]}}}", 1.0, None))


def draw_pictures(pictures: list[Picture], src: Path, out_dir: Path, url_base: str) -> None:
    """Compile every picture with the note's own class and macros, one PDF page each, then SVG."""
    if not pictures:
        return
    if not shutil.which("pdftocairo"):
        fail("pdftocairo is missing: install poppler-utils")
    fig_dir = out_dir / "fig"
    fig_dir.mkdir(parents=True)
    with tempfile.TemporaryDirectory() as tmp:
        for name in ("mangamath.cls", "macros.tex"):
            if (src / name).exists():
                shutil.copy(src / name, tmp)
        doc = [r"\documentclass{mangamath}", r"\input{macros}" if (src / "macros.tex").exists() else "",
               r"\usepackage[active,tightpage]{preview}", r"\setlength\PreviewBorder{2pt}",
               r"\begin{document}"]
        for p in pictures:
            doc += [r"\begin{preview}\setlength\linewidth{" + f"{p.width}" + r"\textwidth}%", p.code, r"\end{preview}"]
        doc.append(r"\end{document}")
        Path(tmp, "pictures.tex").write_text("\n".join(doc), encoding="utf-8")
        run = subprocess.run(["pdflatex", "-interaction=nonstopmode", "-halt-on-error", "pictures.tex"],
                             cwd=tmp, capture_output=True, text=True, errors="replace")
        if run.returncode:
            log = Path(tmp, "pictures.log").read_text(errors="replace")
            fail("drawing the pictures failed:\n" + "\n".join(re.findall(r"^!.*\n.*\n.*", log, re.M)[:3]))
        for n, p in enumerate(pictures, 1):
            name = f"{n:02d}.svg"
            subprocess.run(["pdftocairo", "-svg", "-f", str(n), "-l", str(n), "pictures.pdf", str(fig_dir / name)],
                           cwd=tmp, check=True)
            p.file = f"{url_base}fig/{name}"
            head = (fig_dir / name).read_text(encoding="utf-8")[:600]
            w, h = (float(x) for x in re.search(r'width="([\d.]+)pt" height="([\d.]+)pt"', head).groups())
            # CSS pixels are 3/4 pt; drawn a quarter larger than print, the labels read like body text
            p.size = (round(w * 4 / 3 * PICTURE_SCALE), round(h * 4 / 3 * PICTURE_SCALE))


# ----------------------------------------------------------------------------- numbering

class Numberer:
    """Walks a page in reading order, numbering what LaTeX numbers and rewriting statements
    and equations for pandoc. Runs twice: first to collect every label, then to link them."""

    EVENT = re.compile(r"\\(?:(?P<sec>section|subsection)(?P<star>\*?)\s*(?=[\[{])"
                       r"|chapter\s*(?=[\[{])|begin\{(?P<env>[A-Za-z]+\*?)\}|label\{)")

    def __init__(self, kinds, labels, note_id):
        self.kinds, self.labels, self.note_id = kinds, labels, note_id
        self.collected: dict[str, Label] = {}

    def num(self, page: Page, n: int) -> str:
        return f"{page.number}.{n}" if page.number else str(n)

    def run(self, page: Page) -> str:
        s, out, i = page.source, [], 0
        sec = sub = stmt = eq = fig = 0
        current = Label("chapter", "Chapter", page.number, page.key, "")
        while (m := self.EVENT.search(s, i)):
            out.append(s[i:m.start()])
            i = m.end()
            env = m.group("env")
            if m.group(0).startswith(r"\chapter"):
                current = Label("chapter", "Chapter", page.number, page.key, "")
                out.append(m.group(0))
            elif m.group("sec"):
                out.append(m.group(0))
                if m.group("star"):
                    continue
                if m.group("sec") == "section":
                    sec, sub = sec + 1, 0
                    current = Label("section", "Section", self.num(page, sec), page.key, "")
                else:
                    sub += 1
                    current = Label("section", "Section", f"{self.num(page, sec)}.{sub}", page.key, "")
            elif m.group(0) == r"\label{":
                key, i = read_group(s, i - 1)
                anchor = sanitize(key)
                # a chapter's label points at its page; anything else at the labelled spot
                target = "" if current.kind == "chapter" else (current.anchor or anchor)
                self.collected[key] = Label(current.kind, current.name, current.number, page.key, target)
                out.append(rf"\label{{{anchor}}}")
            elif env in self.kinds or env in UNNUMBERED:
                text, i, stmt = self.statement(s, i, env, page, stmt)
                out.append(text)
                if env in self.kinds:
                    current = self.last
            elif env in ("equation", "align"):
                text, i, eq = self.equations(s, m.start(), env, page, eq)
                out.append(text)
            elif env == "figure":
                fig += 1
                current = Label("figure", "Figure", self.num(page, fig), page.key, "")
                out.append(m.group(0))
            else:
                out.append(m.group(0))
        out.append(s[i:])
        text = "".join(out)
        for kind in list(self.kinds) + list(UNNUMBERED):
            text = text.replace(f"\\end{{{kind}}}", r"\end{mmbox}")
        return self.link_refs(text, page)

    def statement(self, s, i, env, page, stmt):
        title = ""
        if s.startswith("[", i):
            title, i = read_group(s, i, "[", "]")
        if s.startswith("[", i):  # mangamath's second option: tcolorbox keys, PDF only
            _, i = read_group(s, i, "[", "]")
        j = skip_space(s, i)
        key = ""
        if s.startswith(r"\label{", j):
            key, i = read_group(s, j + len(r"\label"))
        title = self.plain_refs(title.strip())
        if env in UNNUMBERED:
            label, number, group = ("", "", "proof") if title else (UNNUMBERED[env], "", "proof")
            anchor = sanitize(key) if key else ""
        else:
            stmt += 1
            name, group = self.kinds[env]
            label, number = name, self.num(page, stmt)
            anchor = sanitize(key) if key else f"{env}-{number.replace('.', '-')}"
            self.last = Label(env, name, number, page.key, anchor)
            if key:
                self.collected[key] = self.last
        head = rf"\begin{{mmbox}}\href{{mmhead;{group};{label};{number};{anchor}}}{{{title}}}"
        return head, i, stmt

    def equations(self, s, start, env, page, eq):
        b, bs, be, e = find_env(s, env, start)
        body, tags, keys = s[bs:be], [], []
        rows = split_rows(body) if env == "align" else [body]
        new_rows = []
        for row in rows:
            row_keys = re.findall(r"\\label\{([^}]*)\}", row)
            row = re.sub(r"\\label\{[^}]*\}", "", row)
            if re.search(r"\\(nonumber|notag)\b", row):
                row = re.sub(r"\\(nonumber|notag)\b", "", row)
                tag = ""
            elif (t := re.search(r"\\tag\*?\{([^}]*)\}", row)):
                tag = t.group(1)
            else:
                eq += 1
                tag = self.num(page, eq)
                row = row.rstrip() + rf" \tag{{{tag}}}"
            for key in row_keys:
                self.collected[key] = Label("equation", "Equation", tag, page.key, sanitize(key))
                keys.append(sanitize(key))
            new_rows.append(row)
        targets = "".join(rf"\hypertarget{{{k}}}{{}}" for k in keys)
        if env == "align":
            math = r"\[\begin{align*}" + r"\\".join(new_rows) + r"\end{align*}\]"
        else:
            math = r"\[" + new_rows[0] + r"\]"
        return targets + math, e, eq

    # ---- references

    REF = re.compile(r"\\(cref|Cref|ref|eqref|autoref|pageref)\{([^}]*)\}")

    def ref_text(self, cmd: str, keys: str) -> list[tuple[str, Label | None]]:
        out = []
        for key in [k.strip() for k in keys.split(",") if k.strip()]:
            lab = self.labels.get(key) if self.labels is not None else None
            if lab is None:
                if self.labels is not None:
                    print(f"  warning: \\{cmd}{{{key}}} points at no label", file=sys.stderr)
                out.append(("??", None))
            elif cmd in ("ref", "pageref"):
                out.append((lab.number, lab))
            elif lab.kind == "equation":
                out.append(((("Equation " if cmd == "Cref" else "") + f"({lab.number})"), lab))
            elif cmd == "eqref":
                out.append((f"({lab.number})", lab))
            else:
                out.append((f"{lab.name} {lab.number}", lab))
        return out

    def plain_refs(self, s: str) -> str:
        return self.REF.sub(lambda m: " and ".join(t for t, _ in self.ref_text(m.group(1), m.group(2))), s)

    def link_refs(self, s: str, page: Page) -> str:
        def link(m):
            parts = []
            for text, lab in self.ref_text(m.group(1), m.group(2)):
                if lab is None:
                    parts.append(text)
                    continue
                url = "" if lab.page == page.key else f"/note.html?n={self.note_id}&ch={lab.page}"
                url += f"#{lab.anchor}" if lab.anchor else ""
                parts.append(rf"\href{{{url or '#'}}}{{{text}}}")
            return " and ".join(parts)
        return self.REF.sub(link, s)


def split_rows(body: str) -> list[str]:
    """Split an align body at its top-level \\\\ (not inside braces or inner environments)."""
    rows, depth, envs, start, i = [], 0, 0, 0, 0
    while i < len(body):
        if body.startswith(r"\begin{", i):
            envs += 1
        elif body.startswith(r"\end{", i):
            envs -= 1
        c = body[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        elif c == "\\" and body.startswith("\\\\", i) and depth == 0 and envs == 0:
            rows.append(body[start:i])
            i += 2
            if (m := re.match(r"\s*\[[^\]]*\]", body[i:])):  # \\[3pt]
                i += m.end()
            start = i
            continue
        elif c == "\\":
            i += 2
            continue
        i += 1
    rows.append(body[start:])
    return [r for r in rows if r.strip()]


# ----------------------------------------------------------------------------- pandoc

def pandoc(tex: str, chapnum: str, where: str = "a page") -> str:
    run = subprocess.run(["pandoc", "-f", "latex", "-t", "html5", "--katex", "--wrap=none",
                          "--top-level-division=chapter", "--lua-filter", str(FILTER), "-M", f"chapnum={chapnum}"],
                         input=tex, capture_output=True, text=True)
    if run.returncode:
        fail(f"pandoc couldn't convert {where}:\n  " + run.stderr.strip().replace("\n", "\n  "))
    for line in run.stderr.splitlines():
        print("  pandoc: " + line, file=sys.stderr)
    return run.stdout


def finish_page(page: Page, fragment: str) -> None:
    m = re.search(r'<div class="mmtagline">\s*(?:<p>)?(.*?)(?:</p>)?\s*</div>\n?', fragment, re.S)
    if m:
        page.tagline = m.group(1).strip()
        fragment = fragment[:m.start()] + fragment[m.end():]
    # the page header shows the chapter title; drop pandoc's <h1>
    fragment = re.sub(r"<h1[^>]*>.*?</h1>\n?", "", fragment, count=1, flags=re.S)
    page.sections = [{"id": hid, "html": inner.strip()}
                     for hid, inner in re.findall(r'<h2 id="([^"]+)"[^>]*>(.*?)</h2>', fragment, re.S)]
    # TeX inside math isn't words: count an inline formula as two words, a display as five
    inline = len(re.findall(r'<span class="math inline">', fragment))
    display = len(re.findall(r'<span class="math display">', fragment))
    prose = re.sub(r'<span class="math (?:inline|display)">.*?</span>', " ", fragment, flags=re.S)
    text = html.unescape(re.sub(r"<[^>]+>", " ", prose))
    page.words = len(re.findall(r"\w+", text)) + 2 * inline + 5 * display
    page.html = fragment.strip() + "\n"


# ----------------------------------------------------------------------------- main

def note_id_for(note: Path) -> str:
    try:
        return str(note.resolve().relative_to(NOTES.resolve())).replace("\\", "/")
    except ValueError:
        fail(f"{note} is not inside {NOTES}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("source", type=Path, help="the LaTeX project folder (main.tex, macros.tex, chapters/)")
    ap.add_argument("note", type=Path, help="the note on the site without extension, e.g. notes/math/MAT123")
    ap.add_argument("--no-pdf", action="store_true", help="don't rebuild and copy the PDF")
    args = ap.parse_args()

    src = args.source.expanduser().resolve()
    note = (args.note if args.note.is_absolute() else Path.cwd() / args.note)
    note = note.with_suffix("") if note.suffix == ".pdf" else note
    note_id = note_id_for(note)
    if not (src / "main.tex").is_file():
        fail(f"no main.tex in {src}")
    for tool in ("pandoc",) + (() if args.no_pdf else ("latexmk",)):
        if not shutil.which(tool):
            fail(f"{tool} is not installed")

    print(f"{note_id}: reading {src}")
    macros_tex = (src / "macros.tex").read_text(encoding="utf-8") if (src / "macros.tex").exists() else ""
    kinds = statement_kinds(macros_tex)
    preamble = CLASS_MACROS + "\n" + math_macros(macros_tex) + "\n"
    meta, pages = read_book(src)

    out_dir = note
    if out_dir.exists() and not (out_dir / "book.json").exists():
        fail(f"{out_dir} exists and wasn't made by this script; move it away first")
    # Everything is built in a staging folder and swapped in only once it all worked, so a
    # failed import leaves the published note exactly as it was.
    stage = out_dir.with_name(out_dir.name + ".importing")
    if stage.exists():
        shutil.rmtree(stage)
    stage.mkdir(parents=True)
    try:
        build(src, note, note_id, stage, not args.no_pdf, kinds, preamble, meta, pages)
    except BaseException:
        shutil.rmtree(stage, ignore_errors=True)
        raise
    if out_dir.exists():
        shutil.rmtree(out_dir)
    stage.rename(out_dir)
    if not args.no_pdf:
        shutil.copy(src / "main.pdf", note.with_suffix(".pdf"))
    book = json.loads((out_dir / "book.json").read_text(encoding="utf-8"))
    total = sum(e["minutes"] for e in book["pages"])
    print(f"  wrote {out_dir.relative_to(ROOT)}/: {len(book['pages'])} pages, about {total} min of reading")
    print("  next: python3 scripts/build_index.py")


def build(src: Path, note: Path, note_id: str, stage: Path, pdf: bool, kinds, preamble: str,
          meta: dict, pages: list[Page]) -> None:
    """Write the note's pages, pictures and book.json into `stage`, and build the PDF."""
    url_base = "/" + str(note.resolve().relative_to(ROOT.resolve())).replace("\\", "/") + "/"

    pictures: list[Picture] = []
    for page in pages:
        page.source, page.tagline = tidy(page.source)
        page.source = take_pictures(page.source, pictures)
    draw_pictures(pictures, src, stage, url_base)
    print(f"  {len(pages)} pages, {len(pictures)} pictures")

    first = Numberer(kinds, None, note_id)
    for page in pages:
        first.run(page)
    numberer = Numberer(kinds, first.collected, note_id)
    for n, page in enumerate(pages, 1):
        print(f"  page {n}/{len(pages)}: {page.title}", flush=True)
        tex = numberer.run(page)
        tex = re.sub(r"@@PICTURE(\d+)@@", lambda m: pictures[int(m.group(1))].file, tex)
        if page.tagline:
            tex = rf"\begin{{mmtagline}}{page.tagline}\end{{mmtagline}}" + "\n" + tex
        fragment = pandoc(preamble + tex, page.number, f'"{page.title}"')
        for pic in pictures:  # sized up front, so the page doesn't jump as pictures load
            fragment = fragment.replace(f'<img src="{pic.file}"', f'<img src="{pic.file}" width="{pic.size[0]}" height="{pic.size[1]}"')
        finish_page(page, fragment)

    entries = []
    for n, page in enumerate(pages, 1):
        name = f"{n:02d}-{slug(page.title)}.html"
        (stage / name).write_text(page.html, encoding="utf-8")
        entries.append({"key": page.key, "number": page.number, "title": page.title, "tagline": page.tagline,
                        "file": name, "sections": page.sections,
                        "minutes": max(1, round(page.words / WORDS_PER_MINUTE))})
    book = {**meta, "pages": entries}
    (stage / "book.json").write_text(json.dumps(book, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if pdf:
        print("  building the PDF with latexmk")
        run = subprocess.run(["latexmk", "-pdf", "-interaction=nonstopmode", "-halt-on-error", "main.tex"],
                             cwd=src, capture_output=True, text=True, errors="replace")
        if run.returncode:
            # The last few lines of the log usually name the problem.
            tail = [l for l in run.stdout.splitlines() if l.startswith("!") or l.startswith("l.")][-6:]
            fail("latexmk failed" + (":\n  " + "\n  ".join(tail) if tail else "") + "\n  see main.log in " + str(src))


if __name__ == "__main__":
    main()
