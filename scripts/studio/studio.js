/* Notes Studio: the page for scripts/studio.py. Upload a mangamath project, check it,
   convert it with import_tex.py, then open the note in the site's own reader. */

import { Meter, drawFocusLines, reduceMotion } from "/assets/js/fx.js";
import { emptyWebSVG } from "/assets/js/webs.js";

const $ = (id) => document.getElementById(id);
const token = document.querySelector('meta[name="studio-token"]').content;

// Build output that isn't part of the notes (and the old PDF, which latexmk rebuilds).
const SKIP_FILE = /\.(aux|log|out|toc|lof|lot|fls|fdb_latexmk|synctex(\.gz)?|bbl|blg|bcf|run\.xml|idx|ilg|ind|nav|snm|vrb|xdv|dvi)$|^main\.pdf$/i;
const skipDir = (name) => name.startsWith(".") || name === "node_modules" || name === "__MACOSX";
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

let notes = [];        // notes already on the site, from /api/status
let upload = null;     // { id, info } once a project has been inspected
const edited = new Set(); // library fields the person has typed in, kept when the defaults change

class StudioError extends Error {}

async function api(method, path, { json, raw } = {}) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: { "X-Studio-Token": token, ...(json ? { "Content-Type": "application/json" } : {}) },
      body: json ? JSON.stringify(json) : raw,
    });
  } catch {
    gone();
    throw new StudioError("The studio isn't running any more.");
  }
  const data = (res.headers.get("content-type") || "").includes("json") ? await res.json() : {};
  if (!res.ok) throw new StudioError(data.error || `The studio answered ${res.status}.`);
  return data;
}

function gone() {
  for (const id of ["step-drop", "step-check", "step-run"]) $(id).hidden = true;
  $("stop").hidden = true;
  $("offline").hidden = false;
}

// ---------------------------------------------------------------- step 1: the project

function setStatus(text, kind = "") {
  const el = $("upload-status");
  el.textContent = text;
  el.dataset.kind = kind;
}

const readEntries = (reader) => new Promise((ok, fail) => reader.readEntries(ok, fail));
const entryFile = (entry) => new Promise((ok, fail) => entry.file(ok, fail));

/** Files from a drop, with their paths inside the dropped folder. */
async function filesFromEntries(entries) {
  const out = [];
  async function walk(entry, prefix) {
    if (entry.isFile) {
      if (!SKIP_FILE.test(entry.name) && !entry.name.startsWith(".")) {
        out.push({ path: prefix + entry.name, file: await entryFile(entry) });
      }
    } else if (entry.isDirectory && !skipDir(entry.name)) {
      const reader = entry.createReader();
      for (let batch; (batch = await readEntries(reader)).length; ) {
        for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
      }
    }
  }
  for (const entry of entries) await walk(entry, "");
  return out;
}

function filesFromInput(list) {
  return [...list]
    .map((file) => ({ path: file.webkitRelativePath || file.name, file }))
    .filter(({ path }) => {
      const parts = path.split("/");
      return !SKIP_FILE.test(parts.at(-1)) && !parts.some((p, i) => (i < parts.length - 1 ? skipDir(p) : p.startsWith(".")));
    });
}

let busy = false;

async function takeProject(files) {
  if (busy) return;
  if (!files.length) {
    setStatus("Nothing to upload there. Drop the folder that holds main.tex.", "bad");
    return;
  }
  busy = true;
  $("step-check").hidden = true;
  $("step-run").hidden = true;
  $("drop").setAttribute("aria-busy", "true");
  try {
    const { id } = await api("POST", "uploads");
    let done = 0;
    const queue = [...files];
    const worker = async () => {
      for (let item; (item = queue.shift()); ) {
        await api("PUT", `uploads/${id}/file?path=${encodeURIComponent(item.path)}`, { raw: item.file });
        done++;
        setStatus(`Uploading ${done} of ${files.length} files`);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    setStatus("Reading main.tex");
    const info = await api("POST", `uploads/${id}/inspect`);
    upload = { id, info };
    setStatus(`${info.project}: ${info.files} file${info.files === 1 ? "" : "s"} uploaded.`, "ok");
    showCheck(info);
  } catch (err) {
    setStatus(err.message, "bad");
  } finally {
    busy = false;
    $("drop").removeAttribute("aria-busy");
  }
}

function setupDrop() {
  const drop = $("drop");
  const lines = $("drop-lines");
  let depth = 0;
  const over = (on) => {
    drop.classList.toggle("is-over", on);
    $("drop-big").textContent = on ? "Let go to upload it" : "Drop the project folder here";
    if (on) {
      const { width, height } = drop.getBoundingClientRect();
      drawFocusLines(lines, { width, height, cx: width / 2, cy: height / 2, count: 120, inner: 0.36, spread: 0.32, seed: 23 });
    }
  };
  // Drops anywhere on the page count, so a near miss doesn't open the file in the browser.
  document.addEventListener("dragenter", (e) => {
    if (![...(e.dataTransfer?.types || [])].includes("Files") || $("step-drop").hidden) return;
    e.preventDefault();
    if (depth++ === 0) over(true);
  });
  document.addEventListener("dragleave", () => {
    if (depth && --depth === 0) over(false);
  });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    depth = 0;
    over(false);
    if ($("step-drop").hidden || !e.dataTransfer) return;
    // Entries have to be taken before the first await: the drop's data is gone after it.
    const entries = [...e.dataTransfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
    const plainFiles = [...e.dataTransfer.files];
    (entries.length ? filesFromEntries(entries) : Promise.resolve(plainFiles.map((file) => ({ path: file.name, file }))))
      .then(takeProject, (err) => setStatus(`Couldn't read that folder: ${err.message}`, "bad"));
  });

  $("pick-folder").addEventListener("click", () => $("folder-input").click());
  $("pick-zip").addEventListener("click", () => $("zip-input").click());
  for (const id of ["folder-input", "zip-input"]) {
    $(id).addEventListener("change", (e) => {
      const files = filesFromInput(e.target.files);
      e.target.value = "";
      takeProject(files);
    });
  }
  $("drop-web").innerHTML = emptyWebSVG();
}

// ---------------------------------------------------------------- step 2: check and name it

function el(tag, props = {}, text) {
  const node = Object.assign(document.createElement(tag), props);
  if (text !== undefined) node.textContent = text;
  return node;
}

const bookNotes = () => notes.filter((n) => n.isBook);
const mode = () => document.querySelector('input[name="mode"]:checked').value;
const subject = () => document.querySelector('input[name="subject"]:checked').value;
const subjectName = (s) => (s === "cs" ? "CS" : "Math");

function showCheck(info) {
  const { meta, chapters, checks, problems, suggest } = info;
  $("found-kicker").textContent = meta.kicker;
  $("found-kicker").hidden = !meta.kicker;
  $("found-title").textContent = meta.title || info.project;
  $("found-sub").textContent = meta.subtitle;
  $("found-sub").hidden = !meta.subtitle;

  const numbered = chapters.filter((c) => c.number).length;
  $("found-count").textContent = numbered
    ? `${numbered} chapter${numbered === 1 ? "" : "s"}${chapters.length > numbered ? `, plus ${chapters.length - numbered} more page${chapters.length - numbered === 1 ? "" : "s"}` : ""}`
    : "No chapters found";
  $("found-chapters").replaceChildren(...chapters.map((c) => {
    const li = el("li");
    li.append(el("span", { className: "found__num" }, c.number), el("span", {}, c.title));
    return li;
  }));
  $("checks").replaceChildren(...checks.map((c) => el("li", { className: c.ok ? "is-ok" : "is-warn" }, c.text)));

  $("problems").hidden = !problems.length;
  $("problem-list").replaceChildren(...problems.map((p) => el("li", {}, p)));
  $("form").hidden = problems.length > 0;

  edited.clear();
  const replaceable = bookNotes();
  $("replace").replaceChildren(...replaceable.map((n) => el("option", { value: n.id }, `${n.title} (notes/${n.id})`)));
  document.querySelector('input[name="mode"][value="replace"]').disabled = !replaceable.length;
  document.querySelector(`input[name="mode"][value="${suggest.replace ? "replace" : "new"}"]`).checked = true;
  if (suggest.replace) $("replace").value = suggest.replace;
  document.querySelector(`input[name="subject"][value="${suggest.subject}"]`).checked = true;
  $("name").value = suggest.name;
  $("form-error").hidden = true;
  syncForm(true);

  $("step-check").hidden = false;
  $("check-title").focus({ preventScroll: true });
  $("step-check").scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
}

function fillFields(values) {
  for (const key of ["title", "course", "summary", "tags", "date"]) {
    if (!edited.has(key)) $(key).value = values[key] || "";
  }
}

/** Show the fields for "new" or "replace", the paths it will write, and check the name. */
function syncForm(refill = false) {
  const replacing = mode() === "replace";
  const target = replacing ? notes.find((n) => n.id === $("replace").value) : null;
  $("field-replace").hidden = !replacing;
  $("new-fields").hidden = replacing;
  $("pdf-field").hidden = !replacing;

  const subj = target ? target.subject : subject();
  const name = target ? target.name : $("name").value.trim();
  $("name-hint").replaceChildren(
    replacing ? "Replaces " : "Writes ",
    el("code", {}, `notes/${subj}/${name || "…"}.pdf`), " and the folder ",
    el("code", {}, `notes/${subj}/${name || "…"}/`), ".",
  );

  if (refill) {
    const s = upload.info.suggest;
    fillFields(target ? target.meta : { title: s.title, course: s.course, summary: s.summary, tags: "", date: "" });
  }
  checkName();
}

function checkName() {
  const err = $("name-error");
  let message = "";
  if (mode() === "new") {
    const name = $("name").value.trim();
    if (!name) message = "Give the note a file name.";
    else if (!NAME.test(name)) message = "Use letters, digits, dashes, dots and underscores, starting with a letter or digit.";
    else if (notes.some((n) => n.subject === subject() && n.name.toLowerCase() === name.toLowerCase())) {
      message = `There's already a note called ${name} under ${subjectName(subject())}. Pick another name, or replace that note.`;
    }
  }
  err.textContent = message;
  err.hidden = !message;
  $("name").setAttribute("aria-invalid", String(Boolean(message)));
  return !message;
}

function setupForm() {
  for (const input of document.querySelectorAll('input[name="mode"]')) input.addEventListener("change", () => syncForm(true));
  for (const input of document.querySelectorAll('input[name="subject"]')) input.addEventListener("change", () => syncForm());
  $("replace").addEventListener("change", () => syncForm(true));
  $("name").addEventListener("input", () => syncForm());
  for (const key of ["title", "course", "summary", "tags", "date"]) {
    $(key).addEventListener("input", () => edited.add(key));
  }
  $("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!checkName()) {
      $("name").focus();
      return;
    }
    const replacing = mode() === "replace";
    const target = replacing ? notes.find((n) => n.id === $("replace").value) : null;
    const body = {
      upload: upload.id,
      mode: mode(),
      subject: target ? target.subject : subject(),
      name: target ? target.name : $("name").value.trim(),
      pdf: !replacing || $("pdf").checked,
      ...Object.fromEntries(["title", "course", "summary", "tags", "date"].map((k) => [k, $(k).value])),
    };
    $("convert").disabled = true;
    $("form-error").hidden = true;
    try {
      const { job } = await api("POST", "convert", { json: body });
      runJob(job, body);
    } catch (err) {
      $("form-error").textContent = err.message;
      $("form-error").hidden = false;
      $("convert").disabled = false;
    }
  });
}

// ---------------------------------------------------------------- step 3: convert

const meter = new Meter($("meter"));

/** How far along the importer is, read from what it prints. */
function progress(line, state) {
  let m;
  if (/^\S+: reading /.test(line)) {
    state.value = 6;
    state.label = upload.info.pictures ? "Drawing the pictures" : "Converting the chapters";
  } else if ((m = line.match(/^\s+(\d+) pages, \d+ pictures/))) {
    state.value = 22;
    state.label = "Converting the chapters";
  } else if ((m = line.match(/^\s+page (\d+)\/(\d+): (.*)/))) {
    state.value = 22 + (52 * (+m[1] - 1)) / +m[2];
    state.label = `Page ${m[1]} of ${m[2]}: ${m[3]}`;
  } else if (/^\s+building the PDF/.test(line)) {
    state.value = 76;
    state.label = "Building the PDF with latexmk";
  } else if (/^\s+wrote /.test(line)) {
    state.value = 90;
    state.label = "Saving the note";
  } else if (/^studio: updating/.test(line)) {
    state.value = 95;
    state.label = "Updating the library";
  }
}

function runJob(job, body) {
  $("form").inert = true;
  $("step-drop").inert = true;
  $("step-run").hidden = false;
  $("run-heading").textContent = "Converting";
  $("result").hidden = true;
  $("run-error").hidden = true;
  $("log").textContent = "";
  $("log-box").open = false;
  meter.unknown();
  $("run-label").textContent = "Starting";
  $("step-run").scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });

  const state = { value: 0, label: "" };
  let since = 0;
  const poll = async () => {
    let data;
    try {
      data = await api("GET", `jobs/${job}?since=${since}`);
    } catch (err) {
      return finish(false, err.message);
    }
    since = data.next;
    if (data.lines.length) {
      $("log").textContent += data.lines.join("\n") + "\n";
      $("log").scrollTop = $("log").scrollHeight;
      for (const line of data.lines) progress(line, state);
      if (state.value) meter.set(state.value);
      if (state.label) $("run-label").textContent = state.label;
    }
    if (data.state === "running") return setTimeout(poll, 350);
    finish(data.state === "done", data.error, data.result);
  };
  poll();

  function finish(ok, error, result) {
    $("form").inert = false;
    $("step-drop").inert = false;
    $("convert").disabled = false;
    if (!ok) {
      $("run-heading").textContent = "Stopped";
      meter.root.dataset.level = "failed"; // the label keeps the stage it stopped at
      $("run-error-text").textContent = error;
      $("run-error").hidden = false;
      $("log-box").open = true;
      $("run-title").focus({ preventScroll: true });
      return;
    }
    meter.set(100);
    $("run-heading").textContent = "Done";
    $("run-label").textContent = `Saved to notes/${result.id}`;
    showResult(result, body);
    $("run-title").focus({ preventScroll: true });
    refreshNotes();
  }
}

function showResult(r, body) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  $("result-title").textContent = `${r.title} is ready`;
  const facts = [plural(r.chapters, "chapter"), r.pictures && plural(r.pictures, "picture"), `about ${r.minutes} minutes of reading`].filter(Boolean);
  const list = facts.length > 2 ? `${facts.slice(0, -1).join(", ")} and ${facts.at(-1)}` : facts.join(" and ");
  $("result-facts").textContent = `${list}.${r.pdfRebuilt ? " The PDF was rebuilt too." : ""}`;
  $("result-warnings").hidden = !r.warnings.length;
  $("warning-list").replaceChildren(...r.warnings.map((w) => el("li", {}, w)));
  $("open-note").href = r.url;
  const verb = body.mode === "replace" ? "Update" : "Add";
  $("git-lines").textContent = [
    `git add ${r.files.map((f) => (f.includes(" ") ? `"${f}"` : f)).join(" ")}`,
    `git commit -m "${verb} ${r.title.replace(/["\\$`]/g, "")}"`,
    "git push",
  ].join("\n");
  $("copy").textContent = "Copy the commands";
  $("result").hidden = false;
}

function setupResult() {
  $("again").addEventListener("click", () => {
    upload = null;
    $("step-check").hidden = true;
    $("step-run").hidden = true;
    setStatus("");
    $("step-drop").scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
    $("pick-folder").focus({ preventScroll: true });
  });
  $("copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("git-lines").textContent);
      $("copy").textContent = "Copied";
    } catch {
      getSelection().selectAllChildren($("git-lines"));
      $("copy").textContent = "Selected: press Ctrl+C";
    }
  });
}

// ---------------------------------------------------------------- start

async function refreshNotes() {
  try {
    notes = (await api("GET", "status")).notes;
  } catch {}
}

async function start() {
  if (token.startsWith("__")) return gone(); // opened as a plain file or on the public site
  try {
    notes = (await api("GET", "status")).notes;
  } catch {
    return gone();
  }
  $("step-drop").hidden = false;
  $("stop").hidden = false;
  setupDrop();
  setupForm();
  setupResult();

  // Tells the studio this page is still open; it stops by itself a while after the last one.
  setInterval(() => api("POST", "ping").catch(() => {}), 30_000);

  $("stop").addEventListener("click", async () => {
    if (!$("step-run").hidden && $("run-heading").textContent === "Converting" &&
        !confirm("A conversion is running. Stop the studio anyway?")) return;
    try {
      await api("POST", "quit");
    } catch {}
    gone();
    $("offline").querySelector(".notice__title").textContent = "The studio has stopped";
  });
}

start();
