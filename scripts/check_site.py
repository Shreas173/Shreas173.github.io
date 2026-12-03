#!/usr/bin/env python3
"""Smoke-test the site in a real browser before pushing.

    ~/.venvs/playwright/bin/python scripts/check_site.py            # run every check
    ~/.venvs/playwright/bin/python scripts/check_site.py --shots out # also save screenshots

Serves the repo on a local port, then opens every page and every note in
notes-index.json at desktop and phone sizes, including every chapter of the notes
imported from LaTeX. It fails on console errors, missing files, math that KaTeX
couldn't render, sideways scrolling on phones, and broken empty states. Needs Python Playwright. It uses Playwright's own Chromium if that's
installed, otherwise any Chromium-based browser given with --browser (default:
/opt/helium/helium when it exists).
"""

from __future__ import annotations

import argparse
import functools
import http.server
import json
import os
import re
import sys
import threading
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DESKTOP = {"width": 1440, "height": 900}
PHONE = {"width": 390, "height": 844}
WIDE = {"width": 1920, "height": 1080}

# Cobwebs (assets/js/webs.js) go only in measured empty space: none may cover these.
CONTENT = ".masthead > *, .back, .hero, .lyric, .library__head, .page-grid > *, .site-footer > *, .chapter, .toc, .prose, .lost"
WEB_OVERLAPS = """(content) => {
  const boxes = [...document.querySelectorAll(content)].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
  const webs = [...document.querySelectorAll('.web:not(.web--empty) svg, .drop .spider')]
    .filter((e) => e.checkVisibility({ opacityProperty: true }))
    .map((e) => e.getBoundingClientRect());
  const hit = (a, b) => a.left < b.right - 2 && b.left < a.right - 2 && a.top < b.bottom - 2 && b.top < a.bottom - 2;
  return { webs: webs.length, overlaps: webs.filter((w) => boxes.some((b) => hit(w, b))).length };
}"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):  # keep the output readable
        pass


def serve() -> tuple[http.server.ThreadingHTTPServer, str]:
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


class Checker:
    def __init__(self, base: str, shots: Path | None):
        self.base = base
        self.shots = shots
        self.failures: list[str] = []
        self.passed = 0

    def check(self, ok: bool, label: str, detail: str = "") -> None:
        if ok:
            self.passed += 1
            print(f"  ok    {label}")
        else:
            self.failures.append(f"{label}: {detail}" if detail else label)
            print(f"  FAIL  {label}{': ' + detail if detail else ''}")

    def open(self, page: Page, path: str, name: str) -> list[str]:
        """Load a page, collect console errors and failed requests, optionally screenshot."""
        problems: list[str] = []
        on_console = lambda m: problems.append(f"console {m.type}: {m.text}") if m.type == "error" else None
        on_error = lambda e: problems.append(f"page error: {e}")
        on_response = lambda r: problems.append(f"HTTP {r.status} {r.url}") if r.status >= 400 else None
        page.on("console", on_console)
        page.on("pageerror", on_error)
        page.on("response", on_response)
        page.goto(self.base + path)
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(300)
        if self.shots:
            vp = page.viewport_size
            page.screenshot(path=str(self.shots / f"{name}-{vp['width']}.png"), full_page=True)
        page.remove_listener("console", on_console)
        page.remove_listener("pageerror", on_error)
        page.remove_listener("response", on_response)
        return problems

    def no_overflow(self, page: Page, label: str) -> None:
        width = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        self.check(width <= 1, f"{label}: no sideways scrolling", f"page is {width}px too wide")


def run(base: str, browser_path: str | None, shots: Path | None) -> Checker:
    c = Checker(base, shots)
    notes = json.loads((ROOT / "notes-index.json").read_text(encoding="utf-8"))

    with sync_playwright() as p:
        launch = {"headless": True}
        if browser_path:
            launch["executable_path"] = browser_path
        browser = p.chromium.launch(**launch)
        # Reduced motion makes the hero skip its intro, so every check sees the final state.
        ctx = browser.new_context(reduced_motion="reduce")

        for viewport, size in (("desktop", DESKTOP), ("phone", PHONE)):
            page = ctx.new_page()
            page.set_viewport_size(size)
            print(f"\nHome ({viewport})")
            problems = c.open(page, "/", f"home-{viewport}")
            c.check(not problems, "loads cleanly", "; ".join(problems))
            panels = page.locator(".panel").count()
            c.check(panels == len(notes), "shows every note", f"{panels} panels for {len(notes)} notes")
            c.check(page.locator(".meter--hero .meter__value").inner_text() == "100%",
                    "hero meter ends at 100% with reduced motion")
            c.no_overflow(page, "home")
            page.close()

        page = ctx.new_page()
        page.set_viewport_size(DESKTOP)
        print("\nLibrary states")
        c.open(page, "/?q=zzzz-no-such-note", "no-match")
        c.check(page.locator(".empty").count() == 1, "a search with no match shows the empty state")
        page.get_by_role("button", name="Clear search").click()
        c.check(page.locator(".panel").count() == len(notes), "'Clear search' brings every note back")
        for subject in ("math", "cs"):
            c.open(page, f"/?subject={subject}", f"subject-{subject}")
            expected = sum(n["subject"] == subject for n in notes)
            shown = page.locator(".panel").count()
            ok = shown == expected if expected else page.locator(".empty").count() == 1
            c.check(ok, f"subject filter '{subject}'", f"{shown} shown, {expected} expected")

        print("\nNotes")
        for note in notes:
            problems = c.open(page, f"/note.html?n={note['id']}", f"note-{note['id'].replace('/', '-')}")
            title = page.locator("#note-title").inner_text()
            # A book opens on its first chapter, so the heading is that chapter's title.
            expected = note["chapters"][0]["title"] if note.get("book") else note["title"]
            c.check(not problems and title == expected, f"{note['id']} opens", "; ".join(problems) or f"title is {title!r}")
            if note["type"] == "pdf":
                c.check(page.locator(".pdf-view iframe, .pdf-view__fallback").count() == 1, f"{note['id']} shows the PDF")
            else:
                bad = page.locator(".katex-error, .math-error").count()
                c.check(bad == 0, f"{note['id']} math renders", f"{bad} math errors")

        books = [n for n in notes if n.get("book")]
        if books:
            check_books(c, page, books)

        print("\nTemplate note (all features)")
        page.set_viewport_size(PHONE)
        problems = c.open(page, "/note.html?draft=notes/_template.md", "template-phone")
        c.check(not problems, "loads cleanly", "; ".join(problems))
        counts = page.evaluate("""() => ({
            math: document.querySelectorAll('.katex').length,
            errors: document.querySelectorAll('.katex-error, .math-error').length,
            callouts: document.querySelectorAll('.callout').length,
            code: document.querySelectorAll('.hljs-keyword').length,
            toc: document.querySelectorAll('.toc li').length })""")
        c.check(counts["math"] > 10 and counts["errors"] == 0, "math renders", json.dumps(counts))
        c.check(counts["callouts"] >= 6, "callouts render", json.dumps(counts))
        c.check(counts["code"] > 0, "code is highlighted", json.dumps(counts))
        c.check(counts["toc"] >= 2, "contents list is built", json.dumps(counts))
        c.no_overflow(page, "template note on a phone")
        unreachable = page.evaluate("""() => [...document.querySelectorAll('.table-wrap, .math-block, .code pre')]
            .filter((el) => el.scrollWidth > el.clientWidth + 1 && el.tabIndex !== 0).length""")
        c.check(unreachable == 0, "wide code, maths and tables can be scrolled from the keyboard",
                f"{unreachable} scrolling boxes without a tab stop")

        print("\nReading stickers")
        page.set_viewport_size(DESKTOP)
        pdf = next((n for n in notes if n["type"] == "pdf"), None)
        if pdf:
            c.open(page, f"/note.html?n={pdf['id']}", "sticker-note")
            c.open(page, "/", "sticker-home")
            panel = page.locator(f'.panel[href="/note.html?n={pdf["id"]}"]')
            c.check(panel.locator(".sticker").inner_text() == "Opened", "an opened PDF gets an 'Opened' sticker")

        print("\nErrors and 404")
        c.open(page, "/note.html?n=does/not-exist", "missing-note")
        c.check(page.locator("#note-title").inner_text() == "Note not found", "unknown note shows 'Note not found'")
        c.open(page, "/note.html?draft=../outside.md", "bad-draft")
        c.check(page.locator(".problem").count() == 1, "draft previews refuse paths outside notes/")
        problems = c.open(page, "/404.html", "404")
        c.check(not problems and page.locator("h1").inner_text() == "This page isn't here", "404 page renders")

        print("\nCobwebs (wide screen)")
        page.set_viewport_size(WIDE)
        c.open(page, "/", "webs-home")
        res = page.evaluate(WEB_OVERLAPS, CONTENT)
        c.check(res["webs"] >= 5 and res["overlaps"] == 0, "home: webs fill the margins without covering anything", json.dumps(res))
        c.no_overflow(page, "home with webs")
        lyric = page.locator(".lyric")
        c.check(lyric.count() == 1 and "Green Day" in lyric.inner_text() and lyric.evaluate("e => getComputedStyle(e).opacity") == "1",
                "the lyric box is on the home page, credited")
        book = next((n for n in notes if n.get("book")), None)
        if book:
            c.open(page, f"/note.html?n={book['id']}&ch={book['chapters'][-1]['key']}", "webs-reader")
            spider = page.locator(".web-rail .drop__body")
            start = spider.evaluate("e => new DOMMatrix(getComputedStyle(e).transform).m42") if spider.count() else None
            res = page.evaluate(WEB_OVERLAPS, CONTENT)
            page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
            page.wait_for_timeout(900)
            res2 = page.evaluate(WEB_OVERLAPS, CONTENT)
            end = spider.evaluate("e => new DOMMatrix(getComputedStyle(e).transform).m42") if spider.count() else None
            c.check(res["webs"] >= 1 and res["overlaps"] == 0 and res2["overlaps"] == 0,
                    "reader: webs beside the text never cover it", json.dumps([res, res2]))
            c.check(start is not None and end > start + 100, "reader: the spider lowers itself as you read", f"{start} -> {end}")
            c.no_overflow(page, "reader with webs")
        c.open(page, "/404.html", "webs-404")
        res = page.evaluate(WEB_OVERLAPS, CONTENT)
        c.check(res["webs"] >= 3 and res["overlaps"] == 0, "404: webs in the margins only", json.dumps(res))
        page.set_viewport_size(DESKTOP)

        print("\nMotion (animations allowed)")
        moving = browser.new_context(reduced_motion="no-preference")
        page = moving.new_page()
        page.set_viewport_size(DESKTOP)
        problems = c.open(page, "/", "motion-home")
        c.check(not problems, "loads cleanly", "; ".join(problems))
        page.wait_for_function("document.querySelector('.meter--hero .meter__value').textContent === '100%'", timeout=5000)
        c.check(page.locator(".hero.is-full").count() == 1, "the intro counts up to 100% once the notes list is in")
        page.get_by_role("button", name="Pause animation").click()
        state = page.evaluate("""() => ({
            paused: document.documentElement.classList.contains('motion-paused'),
            stored: localStorage.getItem('motion'),
            rings: document.querySelector('.ring').getAnimations().map((a) => a.playState),
            spiders: [...document.querySelectorAll('.drop')].flatMap((d) => d.getAnimations().map((a) => a.playState)),
            record: document.querySelector('.vinyl__disc').getAnimations().map((a) => a.playState) })""")
        c.check(state["paused"] and state["stored"] == "paused" and set(state["rings"]) == {"paused"}
                and set(state["spiders"]) == {"paused"} and state["record"] == ["paused"],
                "'Pause animation' stops the rings, the spiders and the record, and is remembered", json.dumps(state))
        page.reload()
        pressed = page.get_by_role("button", name="Pause animation").get_attribute("aria-pressed")
        c.check(pressed == "true", "the pause stays on after a reload", f"aria-pressed={pressed}")
        moving.close()

        browser.close()
    return c


def check_books(c: Checker, page: Page, books: list[dict]) -> None:
    """Notes made from LaTeX by scripts/import_tex.py: one page per chapter."""
    print("\nBooks (notes imported from LaTeX)")
    page.set_viewport_size(DESKTOP)
    for note in books:
        bad = []
        for ch in note["chapters"]:
            url = f"/note.html?n={note['id']}&ch={ch['key']}"
            problems = c.open(page, url, f"book-{note['id'].replace('/', '-')}-{ch['key']}")
            title = page.locator("#note-title").inner_text()
            errors = page.locator(".katex-error, .math-error").count()
            raw = page.locator(".prose span.math:not(:has(.katex))").count()
            if problems or title != ch["title"] or errors or raw:
                bad.append(f"{ch['key']}: {'; '.join(problems) or ''} title={title!r} math errors={errors} untypeset={raw}")
        c.check(not bad, f"{note['id']}: all {len(note['chapters'])} chapters load with their maths typeset", " | ".join(bad))

    # One book in detail: the first with at least two chapters.
    note = next((n for n in books if len(n["chapters"]) >= 2), books[0])
    chapters = note["chapters"]
    c.open(page, f"/note.html?n={note['id']}", "book-detail")
    toc = page.locator(".toc a[href*='&ch=']")
    c.check(toc.count() == len(chapters), "the contents list links every chapter",
            f"{toc.count()} links for {len(chapters)} chapters")
    here = page.locator(".toc a[aria-current='page']")
    c.check(here.count() == 1 and here.inner_text().endswith(chapters[0]["title"]),
            "the contents list marks the chapter being read")
    c.check(page.locator(".prose .callout").count() > 0, "theorems and definitions become callouts")
    pdf = page.locator(".chapter__meta a.chip-link[download]")
    href = pdf.get_attribute("href") if pdf.count() else ""
    c.check(bool(href) and (ROOT / href.lstrip("/")).is_file(), "the PDF stays available as a download", f"href={href!r}")
    c.check(page.locator(".pager__link--prev").count() == 0, "the first chapter has no 'Previous' link")
    page.locator(".pager__link--next").click()
    page.wait_for_function("document.querySelector('#note-title').textContent === %s" % json.dumps(chapters[1]["title"]))
    c.check(f"ch={chapters[1]['key']}" in page.url, "'Next' goes to the second chapter", page.url)

    links = page.evaluate("""() => [...document.querySelectorAll('.prose a[href^="#"]')]
        .map((a) => decodeURIComponent(a.getAttribute('href').slice(1)))
        .filter((id) => id && !document.getElementById(id))""")
    c.check(not links, "cross-references inside a chapter point at something", ", ".join(links[:5]))

    c.open(page, f"/note.html?n={note['id']}&ch=no-such-chapter", "book-missing-chapter")
    c.check(page.locator("#note-title").inner_text() == "Chapter not found", "an unknown chapter shows 'Chapter not found'")

    page.set_viewport_size(PHONE)
    widest = max(books, key=lambda n: n["minutes"])
    c.open(page, f"/note.html?n={widest['id']}&ch={widest['chapters'][0]['key']}", "book-phone")
    c.no_overflow(page, "longest book chapter on a phone")
    unreachable = page.evaluate("""() => [...document.querySelectorAll('.table-wrap, .math-block, .code pre')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1 && el.tabIndex !== 0).length""")
    c.check(unreachable == 0, "wide matrices in a chapter can be scrolled from the keyboard",
            f"{unreachable} scrolling boxes without a tab stop")
    page.set_viewport_size(DESKTOP)


def check_assets(c: Checker) -> None:
    """Every /assets/... path the pages point at must exist (og:image and touch icons are
    never requested by a normal page load, so the browser checks can't catch them)."""
    print("\nAssets")
    for html in ("index.html", "note.html", "404.html"):
        text = (ROOT / html).read_text(encoding="utf-8")
        refs = set(re.findall(r'(?:href|src|content)="(?:https://shreas173\.github\.io)?(/assets/[^"#?]+)"', text))
        missing = sorted(r for r in refs if not (ROOT / r.lstrip("/")).is_file())
        c.check(not missing, f"{html}: every asset it names exists", ", ".join(missing))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--browser", default="/opt/helium/helium" if os.path.exists("/opt/helium/helium") else None,
                        help="path to a Chromium-based browser (default: Helium if installed, else Playwright's Chromium)")
    parser.add_argument("--shots", type=Path, help="folder to save full-page screenshots in")
    args = parser.parse_args()
    if args.shots:
        args.shots.mkdir(parents=True, exist_ok=True)

    server, base = serve()
    try:
        c = run(base, args.browser, args.shots)
        check_assets(c)
    finally:
        server.shutdown()
    print(f"\n{c.passed} passed, {len(c.failures)} failed")
    for f in c.failures:
        print(f"  - {f}")
    return 1 if c.failures else 0


if __name__ == "__main__":
    sys.exit(main())
