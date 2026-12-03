// Shared data helpers: the notes index, subjects, formatting, icons.

export const SUBJECTS = {
  math: { label: "Math", kanji: "数", name: "Mathematics" },
  cs: { label: "CS", kanji: "電", name: "Computer science" }, // 電 as in 電算, computing
  other: { label: "Other", kanji: "他", name: "Other" },
};

/** An error whose message is fit to show on the page. */
const problem = (message) => Object.assign(new Error(message), { userMessage: message });

export async function loadIndex({ timeout = 12000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    let res;
    try {
      res = await fetch("/notes-index.json", { cache: "no-cache", signal: controller.signal });
    } catch {
      throw problem(controller.signal.aborted
        ? "The notes list took too long to load."
        : "The notes list didn't load. You may be offline.");
    }
    if (!res.ok) throw problem(`The notes list didn't load (the server said ${res.status}).`);
    const notes = await res.json().catch(() => null);
    if (!Array.isArray(notes)) throw problem("The notes list is damaged, so the library can't show it.");
    return notes;
  } finally {
    clearTimeout(timer);
  }
}

/** Lower case without accents, so "schrodinger" finds "Schrödinger". */
export const fold = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/* How far you got in each note, kept on this device only: a number 0–100 for web notes,
   "opened" for PDFs (their pages can't be tracked). */
const local = (() => { try { return window.localStorage; } catch { return null; } })();

export function readProgress(id) {
  const v = local?.getItem(`read:${id}`);
  if (v == null) return null;
  return v === "opened" ? "opened" : Math.max(0, Math.min(100, Number(v) || 0));
}

export function saveProgress(id, value) {
  const before = readProgress(id);
  if (value === "opened" ? before != null : typeof before === "number" && before >= value) return;
  try { local?.setItem(`read:${id}`, String(value)); } catch { /* storage full or blocked */ }
}

export const levelOf = (v) => (v >= 100 ? "full" : v >= 66 ? "high" : v >= 33 ? "mid" : "low");

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHTML = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

export function formatDate(iso) {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export const noteHref = (note) => `/note.html?n=${encodeURIComponent(note.id).replace(/%2F/g, "/")}`;

export const fileURL = (path) => "/" + path.split("/").map(encodeURIComponent).join("/");

/** Front matter: a block of `key: value` lines between --- fences. Mirrors scripts/build_index.py. */
export function parseFrontMatter(text) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i < 1 || line.trimStart().startsWith("#")) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    meta[key] = value.startsWith("[") && value.endsWith("]")
      ? value.slice(1, -1).split(",").map((v) => v.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean)
      : value.replace(/^['"]|['"]$/g, "");
  }
  return { meta, body: text.slice(m[0].length) };
}

const ICONS = {
  pdf: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/>',
  web: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 9h18M7 13h7M7 16h10"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  back: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
  open: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
};

export const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] ?? ""}</svg>`;
