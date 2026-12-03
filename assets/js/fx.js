// Visual effects: manga focus lines, psychic bursts, speed lines, the meter, the spirit.
// Everything is drawn here as SVG; there is no artwork from any existing series.

const NS = "http://www.w3.org/2000/svg";

export const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/* The footer's "Pause animation" button. The choice is kept in localStorage, and an inline
   script in each page's <head> sets .motion-paused before the first paint. */
const root = document.documentElement;
export const motionPaused = () => root.classList.contains("motion-paused");
/** True when nothing should move: the OS asks for reduced motion, or the reader pressed pause. */
export const motionOff = () => reduceMotion.matches || motionPaused();

export function motionToggle() {
  for (const button of document.querySelectorAll(".motion-toggle")) {
    button.setAttribute("aria-pressed", String(motionPaused()));
    button.addEventListener("click", () => {
      const paused = !motionPaused();
      root.classList.toggle("motion-paused", paused);
      try { paused ? localStorage.setItem("motion", "paused") : localStorage.removeItem("motion"); } catch {}
      document.querySelectorAll(".motion-toggle").forEach((b) => b.setAttribute("aria-pressed", String(paused)));
      document.dispatchEvent(new Event("motionchange"));
    });
  }
}

export const AURA = ["#ff3d9a", "#8a4dff", "#3ba8ff", "#2ee6a6", "#ffe14d", "#ffffff"];

/** Small deterministic PRNG (mulberry32) so the art looks the same on every visit. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const f = (n) => n.toFixed(1);

/**
 * Manga focus lines: thin ink wedges converging on (cx, cy), leaving the centre clear.
 * `inner` is how much of the radius stays empty (0..1).
 */
export function drawFocusLines(svg, { width, height, cx, cy, count = 150, inner = 0.3, spread = 0.4, seed = 7 }) {
  svg.setAttribute("viewBox", `0 0 ${Math.round(width)} ${Math.round(height)}`);
  svg.setAttribute("preserveAspectRatio", "none");
  const R = Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy)) * 1.04;
  const rand = rng(seed);
  const step = (Math.PI * 2) / count;
  let d = "";
  for (let i = 0; i < count; i++) {
    const a = i * step + (rand() - 0.5) * step * 0.9;
    const w = step * (0.06 + rand() * 0.22);
    const r0 = R * (inner + rand() * spread);
    d += `M${f(cx + Math.cos(a) * r0)} ${f(cy + Math.sin(a) * r0)}`;
    d += `L${f(cx + Math.cos(a - w) * R)} ${f(cy + Math.sin(a - w) * R)}`;
    d += `L${f(cx + Math.cos(a + w) * R)} ${f(cy + Math.sin(a + w) * R)}Z`;
  }
  svg.innerHTML = `<path d="${d}" fill="currentColor"/>`;
}

function starPath(r, spikes, depth, rand) {
  let d = "";
  const n = spikes * 2;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (rand() - 0.5) * (Math.PI / n) * 0.8;
    const rr = i % 2 === 0 ? r * (1 - rand() * 0.14) : r * (1 - depth) * (1 - rand() * 0.1);
    d += `${i ? "L" : "M"}${f(Math.cos(a) * rr)} ${f(Math.sin(a) * rr)}`;
  }
  return d + "Z";
}

/**
 * Psychic burst: stacked jagged rings in aura colours. Each ring is its own
 * element so it can rotate on the compositor.
 */
export function buildBurst(container, { seed = 3, colors = AURA, spikes = 22 } = {}) {
  container.textContent = "";
  const rand = rng(seed);
  const size = 1000;
  colors.forEach((color, i) => {
    const r = (size / 2) * (1 - i * 0.135);
    const half = r + 6; // room for the 6px outline
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `${-half} ${-half} ${half * 2} ${half * 2}`);
    svg.setAttribute("class", "ring");
    // Size each ring's box to the ring, not the whole burst: inner rings get much smaller GPU layers.
    const pct = 50 - (half / size) * 100;
    svg.style.cssText = `left:${pct}%;top:${pct}%;width:${100 - 2 * pct}%;height:${100 - 2 * pct}%`;
    svg.style.setProperty("--spin", `${70 + i * 18}s`);
    svg.style.setProperty("--spin-dir", i % 2 ? "reverse" : "normal");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", starPath(r, spikes + i * 2, 0.16 + rand() * 0.08, rand));
    path.setAttribute("fill", color);
    if (i === 0 || i === colors.length - 1) {
      path.setAttribute("stroke", "#18121f");
      path.setAttribute("stroke-width", "6");
      path.setAttribute("stroke-linejoin", "round");
    }
    svg.append(path);
    container.append(svg);
  });
}

/** Horizontal speed lines as a data URI, for feature panels. */
export function speedLinesURI({ seed = 5, w = 600, h = 300, count = 54 } = {}) {
  const rand = rng(seed);
  let d = "";
  for (let i = 0; i < count; i++) {
    const y = rand() * h;
    const len = w * (0.25 + rand() * 0.7);
    const th = 0.5 + rand() * 2.6;
    d += `M${f(w - len)} ${f(y)}L${w} ${f(y - th)}L${w} ${f(y + th)}Z`;
  }
  const svg = `<svg xmlns="${NS}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path d="${d}" fill="#18121f"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** The spirit: an original blob character. Moods: idle, happy, lost. */
export function spiritSVG({ mood = "idle", float = true, label = "" } = {}) {
  const a11y = label ? `role="img" aria-label="${label}"` : `aria-hidden="true"`;
  return `<svg class="spirit${float ? " spirit--float" : ""}" data-mood="${mood}" viewBox="0 0 120 132" ${a11y}>
  <path class="stroke" d="M63 12c-2-8 4-12 9-9"/>
  <path class="body" d="M60 10c31 0 47 25 46 52-1 22-10 37-20 45-6 5-4 16-13 18-8 1-7-9-14-9-9 0-14 9-22 4-7-5-2-13-8-20C19 88 13 75 14 58 16 30 33 10 60 10Z"/>
  <g data-show="idle">
    <ellipse class="ink" cx="46" cy="56" rx="5" ry="8"/>
    <ellipse class="ink" cx="75" cy="56" rx="5" ry="8"/>
    <ellipse class="ink" cx="61" cy="78" rx="4" ry="3"/>
  </g>
  <g data-show="happy">
    <path class="stroke" d="M39 59q7-11 14 0M68 59q7-11 14 0"/>
    <path class="ink" d="M48 72q13 18 26 0z"/>
    <path class="blush" d="M31 70l4-5M36 71l4-5M83 70l4-5M88 71l4-5"/>
  </g>
  <g data-show="lost">
    <path class="stroke" d="M41 51l10 10M51 51l-10 10M70 51l10 10M80 51l-10 10"/>
    <path class="stroke" d="M47 82q4-5 8 0t8 0t8 0"/>
  </g>
</svg>`;
}

/** The meter: "???%" until it knows, then 0–100 with colour by level. */
export class Meter {
  constructor(root) {
    this.root = root;
    this.valueEl = root.querySelector(".meter__value");
    this.value = null;
    this.timer = 0;
  }

  unknown() {
    this.value = null;
    this.valueEl.textContent = "???%";
    this.root.dataset.level = "unknown";
  }

  set(v) {
    const value = Math.max(0, Math.min(100, Math.round(v)));
    if (value === this.value) return value;
    this.value = value;
    this.valueEl.textContent = `${value}%`;
    this.root.style.setProperty("--p", String(value / 100));
    this.root.dataset.level = value >= 100 ? "full" : value >= 66 ? "high" : value >= 33 ? "mid" : "low";
    return value;
  }

  /** Stepped count-up (anime meters tick, they don't glide). Accelerates toward the end. */
  countTo(target, duration, onDone) {
    clearInterval(this.timer);
    const start = performance.now();
    this.set(0);
    this.timer = setInterval(() => {
      const p = Math.min(1, (performance.now() - start) / duration);
      this.set(target * Math.pow(p, 1.7));
      if (p >= 1) {
        clearInterval(this.timer);
        onDone?.();
      }
    }, 48);
  }
}

/**
 * Ink boil "on twos": step a feTurbulence seed a few times a second.
 * Replaces SMIL <animate>, which makes Chrome repaint every element using the
 * filter on every frame even though a discrete seed only changes 7-8 times a second.
 */
export function boil(turbulence, seeds, fps) {
  let i = 0;
  let timer = 0;
  let wanted = false; // the caller wants it running (e.g. the hero is on screen)
  const step = () => {
    i = (i + 1) % seeds.length;
    turbulence.setAttribute("seed", seeds[i]);
  };
  const sync = () => {
    const run = wanted && turbulence && !motionOff();
    if (run && !timer) timer = setInterval(step, 1000 / fps);
    if (!run && timer) { clearInterval(timer); timer = 0; }
  };
  reduceMotion.addEventListener?.("change", sync);
  document.addEventListener("motionchange", sync);
  return {
    start: () => { wanted = true; sync(); },
    stop: () => { wanted = false; sync(); },
  };
}

/** Smooth-scroll in-page links on pointer clicks only; keyboard activation and Tab focus jump instantly. */
export function smoothAnchors() {
  document.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="#"]');
    // e.detail === 0: activated from the keyboard. Skip links keep the browser's own focus move.
    if (!a || e.detail === 0 || a.classList.contains("skip-link") || reduceMotion.matches || e.defaultPrevented) return;
    const target = document.getElementById(decodeURIComponent(a.hash.slice(1)));
    if (!target) return;
    e.preventDefault();
    history.pushState(null, "", a.hash);
    target.scrollIntoView({ behavior: "smooth" });
  });
}

/** Debounced resize via ResizeObserver. */
export function onResize(el, fn) {
  let frame = 0;
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fn);
  });
  ro.observe(el);
  return ro;
}
