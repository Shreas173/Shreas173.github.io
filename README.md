# Shreas's Notes

Math and CS lecture notes, published at <https://shreas173.github.io>.

## Adding a note

Put the file in the right folder and push:

| Folder        | Shows up under |
|---------------|----------------|
| `notes/math/` | Math           |
| `notes/cs/`   | CS             |

Both **PDFs** and **web notes** (`.md`) work. After a push that touches `notes/`, the
*Update notes index* GitHub Action rebuilds `notes-index.json` and `sitemap.xml`, and the note
appears in the library a minute later. Pull before your next push, since the Action adds a commit.

A PDF can't carry front matter, so give it a `.yml` file with the same name next to it
(`notes/math/MAT123.pdf` → `notes/math/MAT123.yml`). Every line is optional:

```yaml
title: Calculus I
course: MAT123, Fall 2024
summary: Functions and their inverses, limits, continuity, derivatives and integrals.
tags: [calculus, limits, derivatives]
date: 2024-12-15
```

`date` replaces the date of the file's last commit. Without a `.yml`, the title comes from the
file name and the panel shows no course or summary.

To preview the library locally:

```sh
python3 scripts/build_index.py      # refresh notes-index.json
python3 -m http.server 8000         # then open http://localhost:8000
```

To check everything in a real browser before pushing (needs Python Playwright):

```sh
~/.venvs/playwright/bin/python scripts/check_site.py              # add --shots out/ for screenshots
```

It opens every page, every note and every chapter of the LaTeX notes at desktop and phone
sizes. It fails on console errors, missing files, math that didn't render, sideways
scrolling, broken empty states, wide boxes you can't scroll with the keyboard, and a hero
intro or *Pause animation* button that doesn't work.

## Writing web notes

Start from [`notes/_template.md`](notes/_template.md); it shows every feature. In short:

- Optional front matter: `title`, `course`, `summary`, `tags: [a, b]`, `date: 2026-12-03`.
- Math: `$inline$`, `$$display$$`, `\( \)` and `\[ \]`, rendered with KaTeX.
  `\R \N \Z \Q \C \F`, `\abs{}`, `\norm{}` and `\set{}` are built in.
- Callouts: `> [!theorem] Name`, also definition, lemma, proposition, corollary, proof,
  example, exercise, note, warning and a few more.
- Code blocks with a language (```` ```python ````) are highlighted.
- Images go next to the note: `![diagram](figure.png)`.

Files or folders starting with `_` are drafts: they stay out of the library. Preview one at
`/note.html?draft=notes/math/_my-draft.md`.

## Notes written in LaTeX

A LaTeX project that uses `mangamath.cls` can become a web note with one page per chapter.
Its theorems, definitions and proofs become callouts, its math is typeset with KaTeX and its
TikZ pictures become SVGs. The PDF stays available as a download. Run the importer on your own
machine, since it needs TeX Live, pandoc 3 and `pdftocairo` (poppler-utils), and commit what it
writes:

```sh
python3 scripts/import_tex.py ~/Documents/Latex/Calculus-I notes/math/MAT123
python3 scripts/build_index.py
```

That writes `notes/math/MAT123.pdf` (rebuilt with latexmk; skip with `--no-pdf`) and a
`notes/math/MAT123/` folder with `book.json`, one `.html` page per chapter and `fig/*.svg`.
A PDF with a book folder beside it is listed as a web note; its `.yml` still gives the title,
course and summary. Your `.tex` files are never edited.

- Statements are numbered like the PDF (Theorem 2.3), and so are sections, equations and
  figures. `\cref`, `\ref` and `\eqref` become links, including links to other chapters.
- Shortcuts from `macros.tex` and the class are expanded before KaTeX sees them.
- `\chapter*` pages before the contents (a preface) and the bibliography get pages of their own.
- Re-run the importer after editing the LaTeX. It replaces the note's folder only if that
  folder already has a `book.json`, and only once everything, PDF included, has been built (in
  a `<name>.importing` folder beside it), so a failed run leaves the note as it was. It prints
  a warning for each `\ref` that points at no label.

### Notes Studio

To do the same without a terminal, open **Notes Studio** from the app menu, or run
`python3 scripts/studio.py`. It opens a page in your browser:

1. Drop the project's folder on it, or a .zip of the folder.
2. It checks the project (mangamath class, chapters, tools), lists the chapters, and asks
   where the note goes: a new note, or one you imported before. It fills in the library
   panel (title, course, summary) from `main.tex` or from the note's `.yml`.
3. *Convert* runs the importer and the index builder, then links to the note in the site's
   own reader, and lists the git commands that publish it. It never commits or pushes.

The studio listens on 127.0.0.1:8010 only, and stops five minutes after its page is closed.
`--install-launcher` adds the app-menu entry; delete
`~/.local/share/applications/notes-studio.desktop` to take it out.

The notes imported so far:

| LaTeX project (`~/Documents/Latex/`)  | Note (`notes/math/`)            |
|---------------------------------------|---------------------------------|
| `Calculus-I`                          | `MAT123`                        |
| `Linear-Algebra`                      | `Linear-Algebra`                |
| `Linear-Algebra-Notes-and-Problems`   | `Linear_Alg_Notes_and_Problems` |
| `Analysis-II`                         | `Real-Analysis-II`              |

A chapter's address is `note.html?n=math/MAT123&ch=2`. Front and back matter use their
title instead of a number (`&ch=preface`).

## How the site works

Plain static files with no build step (`.nojekyll` turns off Jekyll):

- `index.html` is the home page and library. `note.html` reads one note. `404.html` is the
  not-found page.
- `assets/js/` and `assets/css/` hold the code and styles. `assets/vendor/` holds pinned copies
  of KaTeX, marked and highlight.js, and `assets/fonts/` holds Dela Gothic One,
  Zen Kaku Gothic New and a small subset of Noto Serif CJK JP (all SIL Open Font License).
- `scripts/build_index.py` builds the index and the sitemap, dating each note by its last
  git commit. `scripts/import_tex.py` and its pandoc filter `scripts/tex_filter.lua` turn
  LaTeX notes into chapter pages (see above); they run locally, not in the Action.
  `scripts/studio.py` and `scripts/studio/` are Notes Studio, the local page that runs them.
- Dela Gothic One is split in two: `dela-gothic-one.woff2` holds only the characters the design
  uses (ASCII and the kana and kanji in the lettering) and loads on every page;
  `dela-gothic-one-ext.woff2` (accented Latin, Greek, arrows, maths symbols) loads only when a
  title needs it. To use a new kanji or kana in the lettering, add it to the main subset
  (fontTools: `pyftsubset --flavor=woff2`) and to its `unicode-range` in `site.css`.
- The Japanese lines (the hero's lede and the footer credit) are lettered like manga: kanji in
  Dela Gothic One, kana in Noto Serif JP (the "Manga Antique" family in `site.css`), with
  English glosses as ruby. The footer is all Noto Serif JP. `noto-serif-jp-700.woff2` holds
  only the characters those lines use, so after changing them, re-subset it from Noto Serif
  CJK JP Bold (`pyftsubset NotoSerifCJK-Bold.ttc --font-number=0 --text="…"`) and add any new
  kanji to the Dela subset. Each Japanese line has an English twin for screen readers.
- `assets/og.png` is the picture link previews show. It's a 1200×630 screenshot of the
  hero; retake it if the hero changes.

The look takes after manga and anime splash pages: focus lines, a ???% meter, psychic
auras and cobwebs in the empty corners. All the artwork is original SVG drawn in code.

- The home meter stays at ???% until the notes list has loaded, then counts up once per visit.
- The reader's meter shows how far down a web note you are. The library remembers it on that
  device only (localStorage) and puts a sticker on the panel: *42% read*, *Read*, or
  *Opened* for PDFs.
- Cobwebs (`assets/js/webs.js`) fill the empty margins on wide screens. Each is sized to
  the space it measures beside the content, so none covers text. On a note, a web sits in the
  empty strip right of the text and its spider lowers itself as you read; the home page's
  spider drops when the meter hits 100%.
- Under the hero, a Green Day lyric sits in a narration box that doubles as a record sleeve.
  After the meter's ドンッ, the box drops in and a record slides out of it, spinning at 33⅓ rpm.
- *Pause animation* in the footer stops the spinning, floating, swaying and boiling, and is
  remembered. With the system's reduce-motion setting on, nothing moves to begin with.
