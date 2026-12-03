import { SUBJECTS, loadIndex, escapeHTML, formatDate, fileURL, noteHref, parseFrontMatter, icon, saveProgress } from "./notes.js";
import { Meter, drawFocusLines, buildBurst, spiritSVG, motionOff, motionToggle, smoothAnchors, onResize } from "./fx.js";
import { readerWebs } from "./webs.js";

smoothAnchors();
motionToggle();

const chapter = document.querySelector(".chapter");
const chapterLines = chapter.querySelector(".chapter__lines");
const titleEl = document.querySelector("#note-title");
const metaEl = document.querySelector(".chapter__meta");
const kickerEl = document.querySelector(".chapter__kicker");
const taglineEl = document.querySelector(".chapter__tagline");
const stampSlot = document.querySelector(".chapter__stamp");
const splash = document.querySelector(".chapter__splash");
const layout = document.querySelector(".reader__layout");
const article = document.querySelector("#note-body");
const tocNav = document.querySelector(".toc");
const pdfView = document.querySelector(".pdf-view");
const meterEl = document.querySelector(".meter--reader");

// The focus lines converge on the splash kanji; CSS places it, so measure where it landed.
function layoutChapter() {
  const r = chapter.getBoundingClientRect();
  let cx = r.width * 0.88;
  let cy = r.height * 0.42;
  let clear = 0;
  if (splash.textContent) {
    const s = splash.getBoundingClientRect();
    cx = s.left + s.width / 2 - r.left;
    cy = s.top + s.height / 2 - r.top;
    clear = Math.max(s.width, s.height) * 0.62;
  }
  const far = Math.hypot(Math.max(cx, r.width - cx), Math.max(cy, r.height - cy)) * 1.04;
  drawFocusLines(chapterLines, {
    width: r.width, height: r.height, cx, cy,
    count: 130, inner: clear ? Math.min(0.5, clear / far) : 0.36, spread: 0.4, seed: 21,
  });
}
layoutChapter();
onResize(chapter, layoutChapter);

function setSplash(text) {
  splash.textContent = text;
  layoutChapter();
}

function showProblem(heading, message, { reload = false } = {}) {
  document.title = `${heading} | Shreas's Notes`;
  chapter.classList.remove("is-loading");
  titleEl.textContent = heading;
  titleEl.classList.remove("is-long");
  kickerEl.textContent = "";
  taglineEl.textContent = "";
  metaEl.innerHTML = "";
  stampSlot.innerHTML = "";
  pdfView.hidden = true;
  layout.hidden = false;
  tocNav.hidden = true;
  article.innerHTML = `<div class="problem">${spiritSVG({ mood: "lost", float: false })}
    <div><p>${message}</p><div class="problem__actions">
      ${reload ? `<button class="btn btn--ink" type="button" data-action="reload">Try again</button>` : ""}
      <a class="btn${reload ? "" : " btn--ink"}" href="/#library">Go to the library</a>
    </div></div></div>`;
  article.querySelector("[data-action=reload]")?.addEventListener("click", () => location.reload());
  layout.classList.add("no-toc");
  setSplash("？");
}

function setHeader(note) {
  const subject = SUBJECTS[note.subject] ?? SUBJECTS.other;
  document.title = `${note.title} | Shreas's Notes`;
  document.querySelector('meta[name="description"]')?.setAttribute(
    "content", note.summary || `${subject.name} notes: ${note.title}.`);
  chapter.classList.remove("is-loading");
  titleEl.textContent = note.title;
  titleEl.classList.toggle("is-long", note.title.length > 48);
  stampSlot.innerHTML = `<span class="stamp stamp--${escapeHTML(note.subject)}">
    <span class="stamp__kanji" aria-hidden="true">${subject.kanji}</span>
    <span class="stamp__label">${subject.label}</span></span>`;
  const bits = [];
  if (note.course) bits.push(escapeHTML(note.course));
  if (note.updated) bits.push(`Updated <time datetime="${escapeHTML(note.updated)}">${formatDate(note.updated)}</time>`);
  if (note.type === "pdf" && note.size) bits.push(`PDF, ${escapeHTML(note.size)}`);
  if (note.type === "web" && note.minutes) bits.push(`${note.minutes} min read`);
  if (note.draft) bits.push("Draft: not listed in the library");
  metaEl.innerHTML = bits.map((b) => `<span>${b}</span>`).join("");
  setSplash(subject.kanji);
}

/* ---------------------------------------------------------------- book: a LaTeX note, one page per chapter */

const pageHref = (note, page) => `${noteHref(note)}&ch=${encodeURIComponent(page.key)}`;
const pageName = (page) => (page.number ? `Chapter ${page.number}: ` : "") + page.title;

async function fetchOK(url, as) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return as === "json" ? res.json() : res.text();
}

async function showBook(note, key) {
  const book = await fetchOK(fileURL(note.book), "json");
  const pages = book.pages ?? [];
  let index = key == null ? 0 : pages.findIndex((p) => p.key === key);
  if (index < 0) {
    showProblem("Chapter not found", `${escapeHTML(note.title)} has no chapter called “${escapeHTML(key)}”. Pick one from the <a href="${noteHref(note)}">first page</a>.`);
    return;
  }
  const page = pages[index];
  const folder = note.book.replace(/[^/]+$/, "");
  const [html, { typesetMath }] = await Promise.all([
    fetchOK(fileURL(folder + page.file)),
    import("./markdown.js"),
  ]);

  // header: the chapter is the page's title; the note's title sits above it
  document.title = `${page.title} | ${note.title} | Shreas's Notes`;
  kickerEl.textContent = page.number ? `${note.title} · Chapter ${page.number}` : note.title;
  titleEl.textContent = page.title;
  titleEl.classList.toggle("is-long", page.title.length > 48);
  taglineEl.innerHTML = page.tagline ?? "";
  const bits = [];
  if (note.course) bits.push(`<span>${escapeHTML(note.course)}</span>`);
  bits.push(`<span>${page.minutes ?? 1} min read</span>`);
  bits.push(`<a class="chip-link" href="${fileURL(note.pdf)}" download>${icon("download")} PDF, ${escapeHTML(note.size ?? "")}</a>`);
  metaEl.innerHTML = bits.join("");
  if (page.number) setSplash(page.number.padStart(2, "0"));

  article.innerHTML = html + pagerHTML(note, pages, index);
  typesetMath(article);
  typesetMath(taglineEl);
  wrapTables();
  layout.hidden = false;
  markScrollable();
  onResize(article, markScrollable);
  buildBookToc(note, pages, index);
  typesetMath(tocNav);

  // the page was filled in after load, so the browser couldn't jump to #target itself
  if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  // progress through the whole note: finished chapters before this one, plus this one so far
  startMeter(note, { toOverall: (v) => Math.round(((index + v / 100) / pages.length) * 100) });
}

function pagerHTML(note, pages, index) {
  const link = (page, dir) => page
    ? `<a class="pager__link pager__link--${dir}" href="${pageHref(note, page)}" rel="${dir}">
        <span class="pager__dir">${dir === "prev" ? "Previous" : "Next"}</span>
        <span class="pager__title">${escapeHTML(pageName(page))}</span></a>`
    : "<span></span>";
  return `<nav class="pager" aria-label="Chapters">${link(pages[index - 1], "prev")}${link(pages[index + 1], "next")}</nav>`;
}

function buildBookToc(note, pages, index) {
  tocNav.querySelector("summary").textContent = "Chapters";
  tocNav.querySelector(".toc__heading").textContent = "Chapters";
  tocNav.setAttribute("aria-label", "Chapters");
  const list = tocNav.querySelector("ol");
  list.innerHTML = pages.map((page, i) => {
    const here = i === index;
    const num = page.number ? `<span class="toc__num">${escapeHTML(page.number)}</span> ` : "";
    const sections = here && page.sections?.length
      ? `<ol>${page.sections.map((s) => `<li class="toc__item toc__item--3"><a href="#${escapeHTML(s.id)}">${s.html}</a></li>`).join("")}</ol>`
      : "";
    return `<li class="toc__item toc__item--2${here ? " is-here" : ""}"><a href="${pageHref(note, page)}"${here ? ' aria-current="page"' : ""}>${num}${escapeHTML(page.title)}</a>${sections}</li>`;
  }).join("");
  tocNav.hidden = false;
  layout.classList.remove("no-toc");
  openTocWhenWide();
  trackSections(list, (pages[index].sections ?? []).map((s) => s.id));
}

/* ---------------------------------------------------------------- PDF */

function showPDF(note) {
  const url = fileURL(note.path);
  const name = note.path.split("/").pop();
  pdfView.hidden = false;
  layout.hidden = true;
  // The skip link should land on the PDF, not on the hidden web-note article.
  document.querySelector(".skip-link")?.setAttribute("href", "#pdf-view");
  if (!note.draft) saveProgress(note.id, "opened");
  pdfView.querySelector(".pdf-view__actions").innerHTML = `
    <a class="btn btn--ink" href="${url}" target="_blank" rel="noopener">${icon("open")} Open in a new tab</a>
    <a class="btn" href="${url}" download="${escapeHTML(name)}">${icon("download")} Download</a>`;
  const frame = pdfView.querySelector(".pdf-view__frame");
  if (navigator.pdfViewerEnabled === false) {
    frame.innerHTML = `<p class="pdf-view__fallback caption">Your browser can't show PDFs inside the page. Open it in a new tab or download it instead.</p>`;
    return;
  }
  frame.innerHTML = `<iframe src="${url}#view=FitH" title="${escapeHTML(note.title)} (PDF)"></iframe>`;
}

/* ---------------------------------------------------------------- web note */

async function showWebNote(note) {
  const res = await fetch(fileURL(note.path), { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const { meta, body } = parseFrontMatter(await res.text());

  if (note.draft) {
    Object.assign(note, {
      title: meta.title || /^#\s+(.+)$/m.exec(body)?.[1] || note.title,
      course: meta.course || "",
      summary: meta.summary || "",
      minutes: Math.max(1, Math.round((body.match(/\w+/g) ?? []).length / 160)),
    });
    setHeader(note);
  }

  const { renderMarkdown, upgradeCallouts } = await import("./markdown.js");
  // The page title already shows the note title; drop a leading "# Title" that repeats it.
  const source = body.replace(/^\s*#\s+(.+)\n/, (line, text) => (text.trim() === note.title.trim() ? "" : line));
  const { html, headings } = renderMarkdown(source);
  article.innerHTML = html;
  upgradeCallouts(article);
  resolveRelativeLinks(note);
  wrapTables();
  layout.hidden = false;
  markScrollable();
  onResize(article, markScrollable);
  buildToc(headings);
  startMeter(note);
}

function wrapTables() {
  for (const table of article.querySelectorAll("table")) {
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    table.before(wrap);
    wrap.append(table);
  }
}

// A box that scrolls sideways must be reachable by keyboard, or its hidden part can't be read.
// Only boxes that actually overflow get a tab stop; re-checked whenever the article resizes.
function markScrollable() {
  const kinds = [[".table-wrap", "Table"], [".math-block", "Equation"], [".code pre", "Code"]];
  for (const [selector, label] of kinds) {
    for (const el of article.querySelectorAll(selector)) {
      const scrolls = el.scrollWidth > el.clientWidth + 1;
      if (scrolls === el.hasAttribute("tabindex")) continue;
      if (scrolls) {
        el.tabIndex = 0;
        el.setAttribute("role", "region");
        el.setAttribute("aria-label", `${label} (scrolls sideways)`);
      } else {
        el.removeAttribute("tabindex");
        el.removeAttribute("role");
        el.removeAttribute("aria-label");
      }
    }
  }
}

// `![](figure.png)` in notes/math/foo.md means notes/math/figure.png, not /figure.png.
function resolveRelativeLinks(note) {
  const base = new URL(fileURL(note.path), location.origin);
  const relative = (v) => v && !/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(v);
  for (const img of article.querySelectorAll("img[src]")) {
    const src = img.getAttribute("src");
    if (relative(src)) img.src = new URL(src, base).href;
    img.loading = "lazy";
  }
  for (const a of article.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href");
    if (relative(href)) a.href = new URL(href, base).href;
    if (/^https?:/i.test(a.getAttribute("href")) && new URL(a.href).origin !== location.origin) a.rel = "noopener";
  }
}

function buildToc(headings) {
  if (headings.length < 2) {
    tocNav.hidden = true;
    layout.classList.add("no-toc");
    return;
  }
  const list = tocNav.querySelector("ol");
  list.innerHTML = headings
    .map((h) => `<li class="toc__item toc__item--${h.depth}"><a href="#${h.id}">${h.html}</a></li>`)
    .join("");
  tocNav.hidden = false;
  openTocWhenWide();
  trackSections(list, headings.map((h) => h.id));
}

const wideToc = window.matchMedia("(min-width: 1100px)");

function openTocWhenWide() {
  const details = tocNav.querySelector("details");
  const syncOpen = () => { details.open = wideToc.matches; };
  syncOpen();
  wideToc.addEventListener?.("change", syncOpen);
  tocNav.querySelector("ol").addEventListener("click", (e) => {
    if (e.target.closest("a") && !wideToc.matches) details.open = false;
  });
}

// Mark the contents link of the section being read.
function trackSections(list, ids) {
  const links = new Map([...list.querySelectorAll('a[href^="#"]')].map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
  const targets = ids.map((id) => document.getElementById(id)).filter(Boolean);
  if (!targets.length) return;
  let current = null;
  const observer = new IntersectionObserver(() => {
    const line = innerHeight * 0.3;
    let active = targets[0];
    for (const t of targets) if (t.getBoundingClientRect().top <= line) active = t;
    if (active === current) return;
    links.get(current?.id)?.removeAttribute("aria-current");
    links.get(active.id)?.setAttribute("aria-current", "true");
    current = active;
  }, { rootMargin: "0px 0px -60% 0px", threshold: [0, 1] });
  targets.forEach((t) => observer.observe(t));
}

/* ---------------------------------------------------------------- reading meter */

function startMeter(note, { toOverall = (v) => v } = {}) {
  meterEl.hidden = false;
  meterEl.insertAdjacentHTML("afterbegin", `<div class="meter__gauge"></div>`);
  const meter = new Meter(meterEl);
  const burst = meterEl.querySelector(".meter__burst");
  buildBurst(burst, { seed: 9, colors: ["#ff3d9a", "#ffe14d", "#ffffff"], spikes: 14 });
  meterEl.querySelector(".meter__spirit").innerHTML = spiritSVG({ mood: "idle", float: false });
  const spirit = meterEl.querySelector(".spirit");
  const webs = readerWebs({ layout, prose: article, toc: tocNav, meter: meterEl });
  let scrolled = false;
  let celebrated = false;
  let frame = 0;
  let best = 0;

  // Remember how far the reader got, for the sticker on the library panel.
  const save = () => { if (!note.draft && best > 0) saveProgress(note.id, best); };
  addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && save());

  const update = () => {
    frame = 0;
    const r = article.getBoundingClientRect();
    const value = meter.set(((innerHeight - r.top) / Math.max(1, r.height)) * 100);
    webs.progress(value / 100);
    // The burst belongs to 100%: it leaves when the reader scrolls back up.
    const full = value >= 100 && scrolled;
    const overall = toOverall(value);
    if (scrolled && overall > best) {
      best = overall;
      if (best >= 100) save();
    }
    if (full === meterEl.classList.contains("is-full")) return;
    meterEl.classList.toggle("is-full", full);
    spirit.dataset.mood = full ? "happy" : "idle";
    if (full && !celebrated && !motionOff()) {
      meter.valueEl.animate(
        [{ transform: "scale(1.3)" }, { transform: "scale(1)" }],
        { duration: 320, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
      );
    }
    if (full) celebrated = true;
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  addEventListener("scroll", () => { scrolled = true; schedule(); }, { passive: true });
  addEventListener("resize", schedule);
  new ResizeObserver(schedule).observe(article);
  update();
}

/* ---------------------------------------------------------------- boot */

const params = new URLSearchParams(location.search);
const id = params.get("n");
const draft = params.get("draft");

try {
  let note;
  if (draft) {
    if (!/^notes\/[^?#]*\.md$/.test(draft) || draft.split("/").includes("..")) {
      throw Object.assign(new Error("bad draft"), {
        userMessage: "Draft previews only work for .md files inside the notes folder.", badRequest: true,
      });
    }
    const folder = draft.split("/")[1];
    note = {
      id: draft, path: draft, type: "web", draft: true,
      subject: SUBJECTS[folder] ? folder : "other",
      title: draft.split("/").pop().replace(/\.md$/, "").replace(/^_+/, "").replace(/[_-]+/g, " "),
    };
    setHeader(note);
    await showWebNote(note);
  } else {
    const notes = await loadIndex();
    note = notes.find((n) => n.id === id);
    if (!note) {
      showProblem("Note not found", id
        ? "This note isn't in the library. It may have been renamed or moved to another subject."
        : "No note was picked. Choose one from the library.");
    } else {
      setHeader(note);
      if (note.book) await showBook(note, params.get("ch"));
      else if (note.type === "pdf") showPDF(note);
      else await showWebNote(note);
    }
  }
} catch (err) {
  console.error(err);
  showProblem("This note didn't load", escapeHTML(err.userMessage
    ?? "The note file couldn't be fetched. You may be offline."), { reload: !err.badRequest });
}
