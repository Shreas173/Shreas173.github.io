// Cobwebs for the page's empty corners, inked like the focus lines in fx.js.
// Every web is sized to free space measured around the content, so none sits behind text,
// and the seeds are fixed so they look the same on every visit.

import { rng, onResize } from "./fx.js";

const f = (n) => n.toFixed(1);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const SIGNS = { tl: [1, 1], tr: [-1, 1], bl: [1, -1], br: [-1, -1] };

/** A four-point "kira" sparkle with concave sides. */
const sparkle = (x, y, r) =>
  `M${f(x)} ${f(y - r)}Q${f(x)} ${f(y)} ${f(x + r)} ${f(y)}Q${f(x)} ${f(y)} ${f(x)} ${f(y + r)}` +
  `Q${f(x)} ${f(y)} ${f(x - r)} ${f(y)}Q${f(x)} ${f(y)} ${f(x)} ${f(y - r)}Z`;

/**
 * A corner cobweb, w×h px, its hub in `corner` (tl, tr, bl or br). Returns the SVG markup and
 * the points of its outer ring, in the SVG's own coordinates, to hang a spider from.
 */
export function cobweb({ w, h, corner = "tl", seed = 1, tone = true }) {
  const rand = rng(seed);
  const [sx, sy] = SIGNS[corner];
  const ox = sx > 0 ? 0 : w;
  const oy = sy > 0 ? 0 : h;
  const size = Math.min(w, h);
  const ink = clamp(size / 230, 0.8, 1.3);
  const nSpokes = clamp(Math.round(size / 42) + 3, 5, 10);
  const nRings = clamp(Math.round(size / 30), 4, 11);

  // Spokes fan across the quarter, a little uneven; the outer two hug the walls.
  const spokes = [];
  for (let i = 0; i < nSpokes; i++) {
    const wobble = i > 0 && i < nSpokes - 1 ? (rand() - 0.5) * (0.55 / nSpokes) : 0;
    const a = (0.03 + 0.94 * (i / (nSpokes - 1)) + wobble) * (Math.PI / 2);
    const c = Math.cos(a);
    const s = Math.sin(a);
    const edge = 1 / Math.hypot(c / w, s / h); // where the ray leaves a quarter-ellipse filling the box
    spokes.push({ c, s, len: edge * (0.88 + rand() * 0.12) });
  }
  const at = (sp, t) => [ox + sx * sp.c * sp.len * t, oy + sy * sp.s * sp.len * t];

  // Spokes are wedges, not lines: a loaded pen at the hub thinning out toward the tip.
  let spokePath = "";
  for (const sp of spokes) {
    const [tx, ty] = at(sp, 1);
    const nx = -sy * sp.s;
    const ny = sx * sp.c;
    const w0 = 1.5 * ink;
    const w1 = 0.22 * ink;
    spokePath += `M${f(ox + nx * w0)} ${f(oy + ny * w0)}L${f(tx + nx * w1)} ${f(ty + ny * w1)}` +
      `L${f(tx - nx * w1)} ${f(ty - ny * w1)}L${f(ox - nx * w0)} ${f(oy - ny * w0)}Z`;
  }

  // Capture threads: tight at the hub, wider apart outside, each span sagging toward the hub.
  // One span near the edge is torn and its ends hang loose.
  const torn = { k: nRings - 1, i: 1 + Math.floor(rand() * (nSpokes - 3)) };
  let rings = "";
  let rim = "";
  let loose = "";
  let glints = "";
  let outer = [];
  for (let k = 1; k <= nRings; k++) {
    const base = 0.06 + 0.86 * Math.pow(k / nRings, 1.3);
    const pts = spokes.map((sp) => at(sp, base * (1 + (rand() - 0.5) * 0.08)));
    let d = "";
    let pen = false;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[i + 1];
      if (k === torn.k && i === torn.i) {
        // Hang the ends straight down, but never past the bottom of the box.
        const room = (x, y) => Math.min(size * 0.24, h - y - 4);
        const l1 = room(x1, y1);
        const l2 = Math.min(room(x2, y2), size * 0.07);
        if (l1 > 8) loose += `M${f(x1)} ${f(y1)}C${f(x1 + 3)} ${f(y1 + l1 * 0.45)} ${f(x1 - 4)} ${f(y1 + l1 * 0.7)} ${f(x1 + 1.5)} ${f(y1 + l1)}`;
        if (l2 > 4) loose += `M${f(x2)} ${f(y2)}Q${f(x2 - 3)} ${f(y2 + l2 * 0.6)} ${f(x2 + 1)} ${f(y2 + l2)}`;
        pen = false;
        continue;
      }
      if (k > 2 && rand() < 0.035) { pen = false; continue; }
      const sag = 0.06 + rand() * 0.1;
      const cx = ox + ((x1 + x2) / 2 - ox) * (1 - sag);
      const cy = oy + ((y1 + y2) / 2 - oy) * (1 - sag);
      if (!pen) d += `M${f(x1)} ${f(y1)}`;
      d += `Q${f(cx)} ${f(cy)} ${f(x2)} ${f(y2)}`;
      pen = true;
    }
    if (k === nRings) { rim = d; outer = pts; } else rings += d;
    if (k === Math.round(nRings * 0.45) || k === Math.round(nRings * 0.75)) {
      const [gx, gy] = pts[1 + Math.floor(rand() * (nSpokes - 2))];
      glints += sparkle(gx, gy, 3.2 * ink + 1.5);
    }
  }

  // Screentone shading the corner: real halftone, the dots shrinking away from the hub.
  let dots = "";
  if (tone) {
    const step = 6.5;
    const reach = size * 0.6;
    for (let j = 0; j * step * 0.866 < reach * (h / size); j++) {
      const dy = j * step * 0.866;
      for (let i = 0; i * step < reach * (w / size) + step; i++) {
        const dx = i * step + (j % 2 ? step / 2 : 0);
        const d = Math.hypot(dx * (size / w), dy * (size / h)) / reach;
        if (d >= 1) continue;
        const r = step * 0.34 * Math.pow(1 - d, 1.7);
        if (r < 0.4) continue;
        const x = ox + sx * dx;
        const y = oy + sy * dy;
        dots += `M${f(x - r)} ${f(y)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0`;
      }
    }
  }

  const svg = `<svg class="web__svg" viewBox="0 0 ${f(w)} ${f(h)}" width="${f(w)}" height="${f(h)}" aria-hidden="true" focusable="false">` +
    (dots ? `<path class="web__tone" d="${dots}"/>` : "") +
    `<path class="web__thread" d="${rings}" stroke-width="${f(ink)}"/>` +
    `<path class="web__thread" d="${rim}" stroke-width="${f(ink * 1.3)}"/>` +
    (loose ? `<path class="web__thread" d="${loose}" stroke-width="${f(ink * 0.85)}"/>` : "") +
    `<path class="web__spokes" d="${spokePath}"/>` +
    `<path class="web__glint" d="${glints}"/>` +
    `</svg>`;
  return { svg, outer };
}

/**
 * An orb web strung across a w×h gap, tied to its left and right edges (the screen edge and
 * the edge of a panel). Returns the SVG markup and the hub, where its spider waits.
 */
export function orbweb({ w, h, seed = 1 }) {
  const rand = rng(seed);
  const cx = w * (0.5 + (rand() - 0.5) * 0.08);
  const cy = h * (0.44 + (rand() - 0.5) * 0.06);
  const rx = Math.min(cx, w - cx) * 0.78;
  const ry = Math.min(cy, h - cy) * 0.86;
  const size = Math.min(rx, ry);
  const ink = clamp(size / 150, 0.8, 1.2);
  const n = clamp(Math.round(size / 10), 12, 18);

  const spokes = [];
  for (let i = 0; i < n; i++) {
    const a = ((i + (rand() - 0.5) * 0.45) / n) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    spokes.push({ a, c, s, len: (1 / Math.hypot(c / rx, s / ry)) * (0.88 + rand() * 0.12) });
  }
  const at = (sp, t) => [cx + sp.c * sp.len * t, cy + sp.s * sp.len * t];

  let spokePath = "";
  for (const sp of spokes) {
    const [tx, ty] = at(sp, 1);
    const w0 = 0.55 * ink; // fine at the hub, where the spider sits
    const w1 = 0.4 * ink;
    spokePath += `M${f(cx - sp.s * w0)} ${f(cy + sp.c * w0)}L${f(tx - sp.s * w1)} ${f(ty + sp.c * w1)}` +
      `L${f(tx + sp.s * w1)} ${f(ty - sp.c * w1)}L${f(cx + sp.s * w0)} ${f(cy - sp.c * w0)}Z`;
  }

  // The frame joins the spoke tips, sagging a little; anchor threads tie it to the two edges.
  const tips = spokes.map((sp) => at(sp, 1));
  let frame = `M${f(tips[0][0])} ${f(tips[0][1])}`;
  tips.forEach(([x1, y1], i) => {
    const [x2, y2] = tips[(i + 1) % n];
    const sag = 0.05 + rand() * 0.05;
    frame += `Q${f(cx + ((x1 + x2) / 2 - cx) * (1 - sag))} ${f(cy + ((y1 + y2) / 2 - cy) * (1 - sag))} ${f(x2)} ${f(y2)}`;
  });
  const toward = (angle) => spokes.reduce((best, sp, i) =>
    Math.abs(Math.atan2(Math.sin(sp.a - angle), Math.cos(sp.a - angle))) <
    Math.abs(Math.atan2(Math.sin(spokes[best].a - angle), Math.cos(spokes[best].a - angle))) ? i : best, 0);
  for (const [angle, edgeX] of [[Math.PI * 1.2, 0], [Math.PI * 0.8, 0], [-0.25, w], [0.4, w]]) {
    const [x, y] = tips[toward(angle)];
    const ey = clamp(y + Math.sin(angle) * Math.abs(edgeX - x) * 0.5 + (rand() - 0.5) * 20, 4, h - 4);
    frame += `M${f(x)} ${f(y)}L${f(edgeX)} ${f(ey)}`;
  }

  // A small hub ring, an open zone around it, then the sticky spiral out toward the frame.
  const rings = [0.09];
  const m = clamp(Math.round(size / 19), 5, 9);
  for (let k = 0; k < m; k++) rings.push(0.3 + (0.6 * k) / (m - 1));
  const torn = { k: rings.length - 2, i: Math.floor(rand() * n) };
  let threads = "";
  let loose = "";
  let glints = "";
  rings.forEach((base, k) => {
    const pts = spokes.map((sp) => at(sp, base * (1 + (rand() - 0.5) * 0.06)));
    let pen = false;
    for (let i = 0; i < n; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % n];
      if (k === torn.k && i === torn.i) {
        const l1 = Math.min(size * 0.3, h - y1 - 4);
        if (l1 > 8) loose += `M${f(x1)} ${f(y1)}C${f(x1 + 3)} ${f(y1 + l1 * 0.45)} ${f(x1 - 4)} ${f(y1 + l1 * 0.7)} ${f(x1 + 1.5)} ${f(y1 + l1)}`;
        loose += `M${f(x2)} ${f(y2)}q-2 ${f(size * 0.04)} 1 ${f(size * 0.07)}`;
        pen = false;
        continue;
      }
      if (k > 1 && rand() < 0.03) { pen = false; continue; }
      const sag = k < 1 ? 0.02 : 0.09 + rand() * 0.09;
      const qx = cx + ((x1 + x2) / 2 - cx) * (1 - sag);
      const qy = cy + ((y1 + y2) / 2 - cy) * (1 - sag);
      if (!pen) threads += `M${f(x1)} ${f(y1)}`;
      threads += `Q${f(qx)} ${f(qy)} ${f(x2)} ${f(y2)}`;
      pen = true;
    }
    if (k === 2 || k === rings.length - 2) {
      const [gx, gy] = pts[Math.floor(rand() * n)];
      glints += sparkle(gx, gy, 3.2 * ink + 1.5);
    }
  });

  const svg = `<svg class="web__svg" viewBox="0 0 ${f(w)} ${f(h)}" width="${f(w)}" height="${f(h)}" aria-hidden="true" focusable="false">` +
    `<path class="web__thread" d="${threads}" stroke-width="${f(ink * 0.95)}"/>` +
    `<path class="web__thread" d="${frame}" stroke-width="${f(ink * 1.35)}"/>` +
    `<path class="web__thread" d="${loose}" stroke-width="${f(ink * 0.85)}"/>` +
    `<path class="web__spokes" d="${spokePath}"/>` +
    `<path class="web__glint" d="${glints}"/>` +
    `</svg>`;
  return { svg, hub: [cx, cy], size };
}

/** An original ink spider, hanging head down from its silk at (0, 0). */
export function spiderSVG() {
  return `<svg class="spider" viewBox="-22 -4 44 48" aria-hidden="true" focusable="false">
  <g class="spider__legs">
    <path d="M3 25L11 30 13 40M4 23L14 24 19 32M4 21L14 15 20 20M3 19L11 8 16 4"/>
    <path d="M-3 25L-11 30-13 40M-4 23L-14 24-19 32M-4 21L-14 15-20 20M-3 19L-11 8-16 4"/>
  </g>
  <ellipse class="spider__ink" cx="0" cy="9" rx="8.5" ry="10.5"/>
  <ellipse class="spider__ink" cx="0" cy="22.5" rx="5.6" ry="5.2"/>
  <ellipse class="spider__shine" cx="-3.2" cy="4.6" rx="1.9" ry="3.6" transform="rotate(-24 -3.2 4.6)"/>
  <circle class="spider__shine" cx="-2.2" cy="24" r="1.3"/>
  <circle class="spider__shine" cx="2.2" cy="24" r="1.3"/>
</svg>`;
}

/**
 * Hang a spider from (x, y) inside `parent`, on `len` px of silk.
 * Returns set(len) to raise or lower it, and startle(px) for a sudden drop that settles a little higher.
 */
function hang(parent, { x, y, len, size }) {
  parent.insertAdjacentHTML("beforeend",
    `<div class="drop" style="left:${f(x)}px;top:${f(y)}px;--spider:${f(size)}px"><i class="drop__silk"></i><div class="drop__body">${spiderSVG()}</div></div>`);
  const el = parent.lastElementChild;
  const silk = el.firstElementChild;
  const body = el.lastElementChild;
  let current = len;
  const set = (l) => {
    current = l;
    silk.style.transform = `scaleY(${f(l)})`;
    body.style.transform = `translateY(${f(l)}px)`;
  };
  set(len);
  return {
    el,
    set,
    startle(extra) {
      const keys = [0, extra, extra * 0.55, extra * 0.8, extra * 0.7].map((d) => current + d);
      const timing = { duration: 900, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "forwards" };
      silk.animate(keys.map((l) => ({ transform: `scaleY(${f(l)})` })), timing);
      body.animate(keys.map((l) => ({ transform: `translateY(${f(l)}px)` })), timing)
        .finished.then(() => set(keys.at(-1))).catch(() => {});
    },
  };
}

/** Place a web's SVG at (x, y) in `parent`. */
function place(parent, web, x, y, extraClass = "") {
  parent.insertAdjacentHTML("beforeend", `<div class="web${extraClass}" style="left:${f(x)}px;top:${f(y)}px">${web.svg}</div>`);
  return parent.lastElementChild;
}

/** The outer-ring point whose x is closest to `x`. */
const nearestX = (points, x) => points.reduce((best, p) => (Math.abs(p[0] - x) < Math.abs(best[0] - x) ? p : best));

/**
 * Webs in the side margins of a wide screen, beside `frame` (the hero, the 404 panel). Down the
 * page they alternate sides: a big corner web top left, a smaller one top right with a spider
 * let down beside the frame, orb webs strung from the screen edge to the panels when there's
 * room, and a corner web bottom right by the footer. Nothing below about 1350px wide, where
 * the margins are too narrow. Returns { spider } for the top-right spider, or null.
 */
export function gutterWebs(frame, { seed = 40 } = {}) {
  const layer = document.createElement("div");
  layer.className = "webs";
  layer.setAttribute("aria-hidden", "true");
  document.body.append(layer);
  const api = { spider: null };

  const draw = () => {
    layer.textContent = "";
    api.spider = null;
    const cw = document.documentElement.clientWidth;
    const r = frame.getBoundingClientRect();
    const left = r.left;
    const right = cw - r.right;
    const gutter = Math.min(left, right) - 14;
    if (gutter < 80) return;
    const pageH = document.documentElement.scrollHeight;

    const w1 = Math.min(gutter, 340);
    const h1 = Math.min(w1 * 1.25, 440);
    place(layer, cobweb({ w: w1, h: h1, corner: "tl", seed }), 0, 0);

    const w2 = Math.min(gutter, 280) * 0.9;
    const web2 = cobweb({ w: w2, h: w2 * 0.8, corner: "tr", seed: seed + 1 });
    place(layer, web2, cw - w2, 0);
    const [hx, hy] = nearestX(web2.outer, w2 * 0.45);
    const size = clamp(gutter * 0.2, 22, 40);
    const len = clamp(r.height * 0.42, 60, 420);
    api.spider = hang(layer, { x: cw - w2 + hx, y: hy, len, size });

    const w4 = Math.min(gutter, 300) * 0.95;
    const h4 = Math.min(w4 * 0.95, 320);
    place(layer, cobweb({ w: w4, h: h4, corner: "br", seed: seed + 2 }), cw - w4, pageH - h4);

    // Orb webs in the band between the top webs and the bottom one: right side, then left.
    const top = Math.max(h1, hy + len + size * 1.4 + 90) + 40;
    const band = pageH - h4 - 60 - top;
    const oh = Math.min(gutter * 1.05, band * 0.46, 440);
    if (gutter < 200 || oh < 220) return;
    [[right, cw - right, 0.27, seed + 3], [left, 0, 0.73, seed + 4]].forEach(([ow, x, at, s], i) => {
      const orb = orbweb({ w: ow, h: oh, seed: s });
      place(layer, orb, x, top + band * at - oh / 2);
      const spider = hang(layer, {
        x: x + orb.hub[0],
        y: top + band * at - oh / 2 + orb.hub[1] - size * 0.55,
        len: 0,
        size: clamp(orb.size * 0.3, 26, 40),
      });
      spider.el.classList.add("drop--still");
      if (i) spider.el.querySelector(".spider").style.rotate = "180deg";
    });
  };
  draw();
  // The body's height changes when the notes list arrives; the bottom web follows it.
  onResize(document.body, draw);
  return api;
}

/**
 * The reader's webs. On a wide screen the strip right of the text is empty for the whole
 * note: a web sits in its top corner while you read, and its spider lowers itself as you get
 * further. Another web fills the space under the contents list once you've scrolled past it.
 * Returns progress(fraction read).
 */
export function readerWebs({ layout, prose, toc, meter }) {
  const rail = document.createElement("div");
  rail.className = "web-rail";
  rail.setAttribute("aria-hidden", "true");
  rail.innerHTML = `<div class="web-rail__stick"></div>`;
  const floor = document.createElement("div");
  floor.className = "web-floor";
  floor.setAttribute("aria-hidden", "true");
  floor.innerHTML = `<div class="web-floor__stick"></div>`;
  layout.append(rail, floor);

  let spider = null;
  let span = [0, 0];
  let read = 0;
  let floorH = 0;

  const draw = () => {
    const stick = rail.firstElementChild;
    const base = floor.firstElementChild;
    stick.textContent = base.textContent = "";
    rail.hidden = floor.hidden = true;
    spider = null;
    const cw = document.documentElement.clientWidth;
    const L = layout.getBoundingClientRect();
    const p = prose.getBoundingClientRect();
    const free = Math.floor(cw - p.right - 28);
    if (free < 150 || p.height < innerHeight) return;

    // The strip from the text to the screen edge, as tall as the note; the web sticks in its top.
    rail.hidden = false;
    rail.style.cssText = `top:${f(p.top - L.top)}px;height:${f(p.height)}px;width:${free}px;right:${f(L.right - cw)}px`;
    const w = Math.min(free - 8, 470);
    const h = Math.min(w * 0.82, innerHeight * 0.46);
    const web = cobweb({ w, h, corner: "tr", seed: 31 });
    place(stick, web, free - w, 0);
    const [hx, hy] = nearestX(web.outer, w * 0.3);
    const x = free - w + hx;
    // Stop above the reading meter if the spider would land on it.
    const m = meter?.getBoundingClientRect();
    const sx = cw - free + x;
    const floorY = m && m.width && sx > m.left - 40 ? m.top - 34 : innerHeight - 70;
    span = [26, Math.max(40, floorY - hy - 40)];
    spider = hang(stick, { x, y: hy, len: span[0], size: clamp(w * 0.085, 26, 38) });

    // Under the contents list: from the screen's left edge across the contents column.
    const t = toc && !toc.hidden && getComputedStyle(toc).position === "sticky" ? toc.getBoundingClientRect() : null;
    if (t && t.left > 60) {
      const fw = Math.floor(t.right);
      floorH = Math.min(fw * 0.85, 320, innerHeight * 0.4);
      floor.hidden = false;
      floor.style.cssText = `top:${f(p.top - L.top)}px;height:${f(p.height)}px;width:${fw}px;left:${f(-L.left)}px`;
      base.style.height = `${f(floorH)}px`;
      place(base, cobweb({ w: Math.min(fw - 6, 380), h: floorH, corner: "bl", seed: 52 }), 0, 0);
    }
    progress(read);
  };

  // Called on every scroll frame by the reading meter, so it reads layout before writing.
  function progress(fraction) {
    read = fraction;
    // Show the bottom web only once the contents list has left it room.
    const tucked = !floor.hidden && toc.getBoundingClientRect().bottom > innerHeight - floorH - 12;
    floor.classList.toggle("is-tucked", tucked);
    spider?.set(span[0] + (span[1] - span[0]) * clamp(fraction, 0, 1));
  }

  let frame = 0;
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  };
  draw();
  onResize(prose, schedule);
  addEventListener("resize", schedule);
  document.fonts?.ready.then(schedule);
  return { progress };
}

/** A small web for the corner of an empty box (no notes match): nobody's been here in a while. */
export function emptyWebSVG() {
  return cobweb({ w: 120, h: 96, corner: "tr", seed: 77 }).svg;
}
