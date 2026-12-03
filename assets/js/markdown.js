// Markdown + LaTeX for web notes: marked for Markdown, KaTeX for math, highlight.js for code.

import { Marked } from "/assets/vendor/marked/marked.esm.js";
import katex from "/assets/vendor/katex/katex.mjs";
import hljs from "/assets/vendor/highlight/highlight.min.mjs";
import { escapeHTML } from "./notes.js";

// Shortcuts available in every note. Notes can add their own with \newcommand.
const BASE_MACROS = {
  "\\R": "\\mathbb{R}",
  "\\N": "\\mathbb{N}",
  "\\Z": "\\mathbb{Z}",
  "\\Q": "\\mathbb{Q}",
  "\\C": "\\mathbb{C}",
  "\\F": "\\mathbb{F}",
  "\\abs": "\\left\\lvert #1 \\right\\rvert",
  "\\norm": "\\left\\lVert #1 \\right\\rVert",
  "\\set": "\\left\\{ #1 \\right\\}",
};

function mathExtensions(macros) {
  const tex = (src, displayMode) => {
    try {
      return katex.renderToString(src, {
        displayMode,
        macros,
        globalGroup: true,
        throwOnError: false,
        strict: "ignore",
        output: "htmlAndMathml",
      });
    } catch {
      return `<code class="math-error">${escapeHTML(src)}</code>`;
    }
  };

  const blockMath = {
    name: "blockMath",
    level: "block",
    start(src) {
      return /^ {0,3}(?:\$\$|\\\[)/m.exec(src)?.index;
    },
    tokenizer(src) {
      const m = /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src)
        ?? /^ {0,3}\\\[([\s\S]+?)\\\][ \t]*(?:\n+|$)/.exec(src);
      if (m) return { type: "blockMath", raw: m[0], text: m[1].trim() };
    },
    renderer: (token) => `<div class="math-block">${tex(token.text, true)}</div>\n`,
  };

  const inlineMath = {
    name: "inlineMath",
    level: "inline",
    start(src) {
      const i = src.search(/\$|\\\(/);
      return i < 0 ? undefined : i;
    },
    tokenizer(src) {
      let m = /^\$\$([^$]+?)\$\$/.exec(src);
      if (m) return { type: "inlineMath", raw: m[0], text: m[1].trim(), display: true };
      m = /^\\\(([\s\S]+?)\\\)/.exec(src);
      if (m) return { type: "inlineMath", raw: m[0], text: m[1].trim(), display: false };
      // $...$ : no space just inside the dollars, and not followed by a digit (so "$5 and $6" stays text)
      m = /^\$(?!\s)((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/.exec(src);
      if (m) return { type: "inlineMath", raw: m[0], text: m[1], display: false };
    },
    renderer: (token) => tex(token.text, token.display),
  };

  return [blockMath, inlineMath];
}

function slugger() {
  const seen = new Map();
  return (text) => {
    const base = text
      .toLowerCase()
      .replace(/\$[^$]*\$/g, (m) => m.slice(1, -1))
      .replace(/<[^>]+>/g, "")
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/\s+/g, "-") || "section";
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
}

/** Render a note body. Returns HTML plus the h2/h3 outline for the contents list. */
export function renderMarkdown(source) {
  const slug = slugger();
  const headings = [];
  const marked = new Marked({ gfm: true });
  marked.use({
    extensions: mathExtensions({ ...BASE_MACROS }),
    renderer: {
      heading({ tokens, depth, text }) {
        const html = this.parser.parseInline(tokens);
        const id = slug(text);
        if (depth === 2 || depth === 3) headings.push({ id, depth, html });
        return `<h${depth} id="${id}">${html}</h${depth}>\n`;
      },
      code({ text, lang }) {
        const language = (lang || "").trim().split(/\s+/)[0].toLowerCase();
        const known = language && hljs.getLanguage(language);
        const body = known
          ? hljs.highlight(text, { language, ignoreIllegals: true }).value
          : escapeHTML(text);
        const label = language ? `<span class="code-lang">${escapeHTML(language)}</span>` : "";
        return `<figure class="code">${label}<pre><code class="hljs${known ? ` language-${language}` : ""}">${body}</code></pre></figure>\n`;
      },
    },
  });
  return { html: marked.parse(source), headings };
}

/**
 * Typeset the math in a page made from LaTeX: pandoc leaves it as
 * <span class="math inline|display">TeX</span>, with the note's own macros already expanded.
 */
export function typesetMath(root) {
  for (const el of root.querySelectorAll("span.math")) {
    const display = el.classList.contains("display");
    const source = el.textContent;
    try {
      katex.render(source, el, {
        displayMode: display,
        macros: { ...BASE_MACROS },
        throwOnError: false,
        strict: "ignore",
        output: "htmlAndMathml",
      });
    } catch {
      el.textContent = source;
      el.classList.add("math-error");
    }
    if (display) el.classList.add("math-block");
    else keepPunctuation(el);
  }
}

// A full stop or comma right after inline math stays on its line instead of wrapping alone.
function keepPunctuation(el) {
  const next = el.nextSibling;
  const m = next?.nodeType === Node.TEXT_NODE && /^[.,;:!?)]+/.exec(next.data);
  if (!m) return;
  next.data = next.data.slice(m[0].length);
  const pair = document.createElement("span");
  pair.className = "math-nowrap";
  el.replaceWith(pair);
  pair.append(el, m[0]);
}

const CALLOUTS = {
  definition: ["Definition", "definition"],
  theorem: ["Theorem", "theorem"],
  lemma: ["Lemma", "theorem"],
  proposition: ["Proposition", "theorem"],
  corollary: ["Corollary", "theorem"],
  claim: ["Claim", "theorem"],
  proof: ["Proof", "proof"],
  solution: ["Solution", "proof"],
  example: ["Example", "example"],
  exercise: ["Exercise", "example"],
  algorithm: ["Algorithm", "example"],
  remark: ["Remark", "note"],
  note: ["Note", "note"],
  tip: ["Tip", "note"],
  important: ["Important", "warning"],
  warning: ["Warning", "warning"],
  caution: ["Caution", "warning"],
};

/**
 * Turn GitHub-style alerts into boxed callouts:
 *   > [!theorem] Rank–nullity
 *   > For a linear map T: V → W, ...
 */
export function upgradeCallouts(root) {
  for (const quote of root.querySelectorAll("blockquote")) {
    const first = quote.firstElementChild;
    if (!first || first.tagName !== "P") continue;
    const m = /^\s*\[!(\w+)\]([^\n]*)(?:\n|$)/.exec(first.innerHTML);
    const kind = m && CALLOUTS[m[1].toLowerCase()];
    if (!kind) continue;
    const [label, group] = kind;
    first.innerHTML = first.innerHTML.slice(m[0].length);
    if (!first.innerHTML.trim()) first.remove();

    const box = document.createElement("div");
    box.className = `callout callout--${group}`;
    box.setAttribute("role", "note");
    const heading = document.createElement("p");
    heading.className = "callout__label";
    heading.innerHTML = m[2].trim()
      ? `${label} <span class="callout__title">${m[2].trim()}</span>`
      : label;
    box.append(heading, ...quote.childNodes);
    quote.replaceWith(box);
  }
}
