import {
  SUBJECTS, loadIndex, escapeHTML, formatDate, noteHref, icon, fold, readProgress, levelOf,
} from "./notes.js";
import {
  Meter, buildBurst, drawFocusLines, speedLinesURI, spiritSVG,
  reduceMotion, motionOff, motionToggle, boil, smoothAnchors, onResize,
} from "./fx.js";
import { gutterWebs, emptyWebSVG } from "./webs.js";

smoothAnchors();
motionToggle();
document.documentElement.style.setProperty("--speedlines", speedLinesURI());

/* ---------------------------------------------------------------- hero */

const hero = document.querySelector(".hero");
const heroLines = hero.querySelector(".hero__lines");
const burst = hero.querySelector(".hero__burst");
const meterWrap = hero.querySelector(".hero__meter-wrap");
const meter = new Meter(hero.querySelector(".meter"));
const title = hero.querySelector(".hero__title");
const titleBoil = boil(document.querySelector("#ink-boil feTurbulence"), [2, 5, 9], 7);

meterWrap.insertAdjacentHTML("beforeend", spiritSVG({ mood: "idle" }));
const spirit = meterWrap.querySelector(".spirit");
buildBurst(burst);
hero.classList.add("fx-ready");
const webs = gutterWebs(hero);

// The record under the lyric stops spinning while it's off screen.
const lyric = document.querySelector(".lyric");
if (lyric) {
  new IntersectionObserver(([entry]) => lyric.classList.toggle("is-offscreen", !entry.isIntersecting)).observe(lyric);
}

function layoutHero() {
  const h = hero.getBoundingClientRect();
  const m = meterWrap.querySelector(".meter").getBoundingClientRect();
  const cx = m.left + m.width / 2 - h.left;
  const cy = m.top + m.height / 2 - h.top;
  const narrow = h.width < 820;
  const size = narrow ? Math.min(h.width * 1.05, 560) : Math.min(h.height * 1.08, h.width * 0.62, 760);
  hero.style.setProperty("--burst-x", `${cx}px`);
  hero.style.setProperty("--burst-y", `${cy}px`);
  hero.style.setProperty("--burst-size", `${size}px`);
  const far = Math.hypot(Math.max(cx, h.width - cx), Math.max(cy, h.height - cy));
  drawFocusLines(heroLines, {
    width: h.width, height: h.height, cx, cy,
    count: narrow ? 110 : 170,
    inner: Math.min(0.85, (size * 0.47) / far),
    spread: 0.3,
  });
}
layoutHero();
onResize(hero, layoutHero);

function becomeFull({ instant }) {
  meter.set(100);
  spirit.dataset.mood = "happy";
  if (instant) {
    hero.classList.add("is-instant", "is-full");
    requestAnimationFrame(() => requestAnimationFrame(() => hero.classList.remove("is-instant")));
    return;
  }
  hero.classList.add("is-full");
  // The spider in the margin drops down its silk at the hit and settles lower.
  webs.spider?.startle(90);
  // Support beat: the number the reader watched count up takes the hit.
  meterWrap.querySelector(".meter__value").animate(
    [{ transform: "scale(1.22)" }, { transform: "scale(1)" }],
    { duration: 320, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
  );
  title.animate(
    [
      { transform: "translate(0, 0)" },
      { transform: "translate(-6px, 3px)" },
      { transform: "translate(5px, -4px)" },
      { transform: "translate(-3px, 2px)" },
      { transform: "translate(2px, -1px)" },
      { transform: "translate(0, 0)" },
    ],
    { duration: 300, easing: "linear" },
  );
}

// The meter reads ???% until the notes list has actually arrived: the count-up is the
// library powering up, not a canned intro. If the list never comes, it stays at ???%.
const session = (() => { try { return window.sessionStorage; } catch { return null; } })();
const skipIntro = motionOff() || session?.getItem("hero-played") === "1";
let sequence = "waiting"; // waiting → playing → done, or failed
let indexReady = false;
let heroVisible = false;
let heroInView = false; // at least half of it on screen
meter.unknown();

// The once-a-session explosion only plays when the hero is actually on screen
// (nav links land on /#library), and is only marked as seen if it finished on screen.
function playSequence() {
  if (sequence !== "waiting" || !indexReady) return;
  if (skipIntro) {
    sequence = "done";
    becomeFull({ instant: true });
    return;
  }
  if (!heroInView) return;
  sequence = "playing";
  setTimeout(() => {
    meter.countTo(100, 1150, () => {
      sequence = "done";
      becomeFull({ instant: false });
      if (heroVisible) session?.setItem("hero-played", "1");
    });
  }, 300);
}

function heroFailed(message) {
  sequence = "failed";
  hero.classList.add("is-failed");
  spirit.dataset.mood = "lost";
  heroCount.textContent = message;
  heroCount.classList.add("is-error");
}

// Stop the boiling title and spinning rings while the hero is off screen.
new IntersectionObserver(([entry]) => {
  heroVisible = entry.isIntersecting;
  heroInView = entry.intersectionRatio >= 0.5;
  hero.classList.toggle("is-offscreen", !heroVisible);
  heroVisible ? titleBoil.start() : titleBoil.stop();
  playSequence();
}, { threshold: [0, 0.5] }).observe(hero);

/* ---------------------------------------------------------------- library */

const grid = document.querySelector(".page-grid");
const filters = document.querySelector(".filters");
const searchInput = document.querySelector("#search");
const status = document.querySelector(".library__status");
const heroCount = document.querySelector(".hero__count");

const params = new URLSearchParams(location.search);
const state = {
  subject: SUBJECTS[params.get("subject")] ? params.get("subject") : "all",
  q: params.get("q") ?? "",
};
let notes = [];

/* Panel sizes in a 6-column page. Only the first (newest) note gets the wide feature
   panel; every row is full, so no panel is ever left alone at the end of a short row. */
function spansFor(n) {
  if (n === 1) return [6];
  if (n === 3) return [6, 3, 3];
  const spans = [4, 2];
  const rest = n - 2;
  const threes = Math.floor(rest / 3);
  const extra = rest % 3;
  // a remainder of one: trade the last row of three for two rows of two
  for (let i = 0; i < threes - (extra === 1 ? 1 : 0); i++) spans.push(2, 2, 2);
  if (extra === 2) spans.push(3, 3);
  if (extra === 1) spans.push(3, 3, 3, 3);
  return spans;
}

function stickerHTML(note) {
  const progress = readProgress(note.id);
  if (progress === "opened") return note.type === "pdf" ? `<span class="sticker">Opened</span>` : "";
  if (progress == null || progress < 1 || note.type === "pdf") return "";
  const text = progress >= 100 ? "Read" : `${progress}% read`;
  return `<span class="sticker" data-level="${levelOf(progress)}">${text}</span>`;
}

function panelHTML(note, span, i) {
  const subject = SUBJECTS[note.subject] ?? SUBJECTS.other;
  const feature = span >= 4;
  const kind = note.type === "pdf"
    ? `${icon("pdf")} PDF, ${escapeHTML(note.size ?? "")}`
    : `${icon("web")} Web note, ${note.minutes ?? 1} min read`;
  const angle = [135, 200, 45, 300, 160, 20][i % 6];
  // Reading order inside the link: title first. The stamp is decoration; the subject is
  // read out from a hidden line instead.
  return `<li class="cell${feature ? " cell--feature" : ""}" style="--span:${span}">
  <div class="cell__aura" aria-hidden="true"></div>
  <a class="panel${feature ? " panel--feature" : ""}" href="${noteHref(note)}">
    <span class="panel__tone" style="--tone-angle:${angle}deg" aria-hidden="true"></span>
    <div class="panel__body">
      <h3 class="panel__title">${escapeHTML(note.title)}</h3>
      <span class="visually-hidden">${subject.name}.</span>
      ${note.course ? `<span class="panel__course">${escapeHTML(note.course)}</span>` : ""}
      ${note.summary ? `<span class="panel__summary">${escapeHTML(note.summary)}</span>` : ""}
    </div>
    <div class="panel__meta">
      <span class="panel__kind">${kind}</span>
      <span>Updated <time datetime="${escapeHTML(note.updated)}">${formatDate(note.updated)}</time></span>
      ${stickerHTML(note)}
    </div>
    <span class="stamp stamp--${escapeHTML(note.subject)}" aria-hidden="true">
      <span class="stamp__kanji">${subject.kanji}</span>
      <span class="stamp__label">${subject.label}</span>
    </span>
  </a>
</li>`;
}

const haystacks = new WeakMap();
function matches(note, words) {
  if (state.subject !== "all" && note.subject !== state.subject) return false;
  if (!words.length) return true;
  let hay = haystacks.get(note);
  if (!hay) {
    hay = fold([note.title, note.course, note.summary, ...(note.tags ?? []),
      SUBJECTS[note.subject]?.name, note.type === "pdf" ? "pdf" : "web note"].join(" "));
    haystacks.set(note, hay);
  }
  return words.every((w) => hay.includes(w));
}

function emptyHTML(message, action) {
  return `<li class="empty"><span class="web web--empty" aria-hidden="true">${emptyWebSVG()}</span>${spiritSVG({ mood: "lost", float: false })}
  <div><p>${message}</p>${action ? `<button class="btn" type="button" data-action="${action.id}">${action.label}</button>` : ""}</div></li>`;
}

function renderFilters() {
  const count = (s) => notes.filter((n) => s === "all" || n.subject === s).length;
  const keys = ["all", "math", "cs", ...(count("other") ? ["other"] : [])];
  filters.innerHTML = keys.map((key) => {
    const label = key === "all" ? "All" : SUBJECTS[key].label;
    const n = count(key);
    return `<button class="bubble" type="button" data-subject="${key}" aria-pressed="${state.subject === key}">
      ${label} <span class="bubble__count">${n}<span class="visually-hidden"> ${n === 1 ? "note" : "notes"}</span></span></button>`;
  }).join("");
}

function render() {
  const words = fold(state.q).split(/\s+/).filter(Boolean);
  const shown = notes.filter((n) => matches(n, words));
  const where = state.subject === "all" ? "" : ` in ${SUBJECTS[state.subject].label}`;
  const what = words.length ? ` matching “${escapeHTML(state.q.trim())}”` : "";
  status.innerHTML = `${shown.length} ${shown.length === 1 ? "note" : "notes"}${where}${what}`;

  if (shown.length) {
    const spans = spansFor(shown.length);
    grid.innerHTML = shown.map((n, i) => panelHTML(n, spans[i], i)).join("");
  } else if (!notes.length) {
    grid.innerHTML = emptyHTML("No notes yet. The first ones are on the way.");
  } else if (words.length) {
    grid.innerHTML = emptyHTML(`Nothing matches “${escapeHTML(state.q.trim())}”${where}.`, { id: "clear", label: "Clear search" });
  } else {
    grid.innerHTML = emptyHTML(`No ${SUBJECTS[state.subject].label} notes yet. They're on the way.`, { id: "all", label: "Show all notes" });
  }
}

// One entrance for the whole page of panels: no stagger, since filtering is a repeat action.
function revealGrid() {
  const r = grid.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight) return; // off screen: nothing to bridge
  const running = grid.getAnimations();
  const from = running.length ? getComputedStyle(grid).opacity : 0; // retarget, don't restart
  running.forEach((a) => a.cancel());
  grid.animate(
    reduceMotion.matches
      ? [{ opacity: from }, { opacity: 1 }]
      : [{ opacity: from, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
    { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
  );
}

const auraBoil = boil(document.querySelector("#aura-boil feTurbulence"), [3, 6, 10, 13], 8);
grid.addEventListener("pointerenter", (e) => e.pointerType === "mouse" && auraBoil.start());
grid.addEventListener("pointerleave", () => grid.matches(":focus-within") || auraBoil.stop());
grid.addEventListener("focusin", auraBoil.start);
grid.addEventListener("focusout", (e) => grid.contains(e.relatedTarget) || grid.matches(":hover") || auraBoil.stop());

function syncURL() {
  const p = new URLSearchParams();
  if (state.subject !== "all") p.set("subject", state.subject);
  if (state.q.trim()) p.set("q", state.q.trim());
  const qs = p.toString();
  history.replaceState(null, "", `${location.pathname}${qs ? `?${qs}` : ""}${location.hash}`);
}

filters.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-subject]");
  if (!btn) return;
  state.subject = btn.dataset.subject;
  filters.querySelectorAll("[data-subject]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
  render();
  revealGrid();
  syncURL();
});

searchInput.value = state.q;
searchInput.addEventListener("input", () => {
  state.q = searchInput.value;
  render();
  syncURL();
});

grid.addEventListener("click", (e) => {
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "clear") {
    state.q = searchInput.value = "";
    searchInput.focus();
  } else if (action === "all") {
    state.subject = "all";
    renderFilters();
  } else if (action === "reload") {
    location.reload();
    return;
  } else return;
  render();
  syncURL();
});

// Coming back with the Back button restores this page from the cache: refresh the stickers.
addEventListener("pageshow", (e) => { if (e.persisted && notes.length) render(); });

try {
  notes = await loadIndex();
  heroCount.textContent = `${notes.length} ${notes.length === 1 ? "note" : "notes"} so far`;
  renderFilters();
  render();
  revealGrid();
  indexReady = true;
  playSequence();
} catch (err) {
  console.error(err);
  const message = err.userMessage ?? "The notes list didn't load.";
  heroFailed("The notes didn't load");
  status.textContent = message;
  grid.innerHTML = emptyHTML(`${escapeHTML(message)} Check your connection, then try again.`, { id: "reload", label: "Reload" });
}
