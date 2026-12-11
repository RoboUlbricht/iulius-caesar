#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const BOOKS_DIR = path.join(PROJECT_ROOT, 'books');
const DOCS_DIR = path.join(PROJECT_ROOT, 'docs');

const CHAPTER_MARKER_RE = /^\s*(\[(?:\d+|pr\.|praef\.)\])\s*(.*)$/i;
const CHAPTER_ONLY_RE = /^\s*(\[(?:\d+|pr\.|praef\.)\])\s*$/i;

const WORK_META = {
  'bello-gallico': {
    titleLa: 'Commentarii de bello Gallico',
    titleSk: 'Zápisky o vojne v Galii',
    author: 'Gaius Iulius Caesar',
    subtitle: 'Bilingválne latinsko-slovenské vydanie s podrobným poznámkovým aparátom',
  },
  'bello-civili': {
    titleLa: 'Commentarii de bello civili',
    titleSk: 'Zápisky o občianskej vojne',
    author: 'Gaius Iulius Caesar',
    subtitle: 'Bilingválne latinsko-slovenské vydanie s podrobným poznámkovým aparátom',
  },
  pilot: {
    titleLa: 'Pilot – De bello Gallico I, 1–5',
    titleSk: 'Pilotná ukážka (De bello Gallico I, 1–5)',
    author: 'Gaius Iulius Caesar',
    subtitle: 'Skúšobný text na ladenie normalizácie, prekladu a poznámok',
  },
};

const ROMAN_NUMERALS = [
  '', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X',
];

function parseArgs(argv) {
  return {
    includePilot: argv.includes('--include-pilot'),
    onlyTranslated: argv.includes('--only-translated'),
  };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Renderuje bezpečný inline Markdown (`code`, **bold**, *italic*) na HTML.
 * Spracuje aj vnorené *italic* vnútri **bold** (napr. **tvar *phalanga***).
 * @param {string} raw
 * @returns {string}
 */
function renderInlineMarkdown(raw) {
  const escaped = escapeHtml(raw);
  const codeTokens = [];
  const withPlaceholders = escaped.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  const withBold = withPlaceholders.replace(/\*\*([^\n]+?)\*\*(?!\*)/g, '<strong>$1</strong>');
  const withItalic = withBold.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  return withItalic.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)]);
}

function groupIntoParagraphs(lines) {
  const paragraphs = [];
  let buffer = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === '') {
      if (buffer.length > 0) {
        paragraphs.push(buffer.join(' '));
        buffer = [];
      }
    } else {
      buffer.push(trimmed);
    }
  }
  if (buffer.length > 0) {
    paragraphs.push(buffer.join(' '));
  }
  return paragraphs;
}

/**
 * Rozparsuje normalizovaný alebo surový knižný súbor (.txt / sk-*.txt).
 * @param {string} raw
 */
function parseBookText(raw) {
  const content = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const lines = content.split(/\r?\n/).map((l) => l.replace(/[ \t]+$/, ''));

  const preambleLines = [];
  const rawChapters = [];
  let current = null;

  for (const line of lines) {
    const match = line.match(CHAPTER_MARKER_RE);
    if (match) {
      if (current) rawChapters.push(current);
      const marker = match[1];
      const inline = match[2] ? match[2].trim() : '';
      current = {
        marker,
        bodyLines: inline ? [inline] : [],
      };
      continue;
    }
    if (current) {
      current.bodyLines.push(line);
    } else {
      preambleLines.push(line);
    }
  }
  if (current) rawChapters.push(current);

  const preambleBlocks = groupIntoParagraphs(preambleLines);
  let title = null;
  const preambleParagraphs = [];

  if (preambleBlocks.length > 0) {
    title = preambleBlocks[0].replace(/^#+\s*/, '').trim();
    preambleParagraphs.push(...preambleBlocks.slice(1));
  }

  const chapters = rawChapters.map((ch, idx) => ({
    index: idx + 1,
    marker: ch.marker,
    paragraphs: groupIntoParagraphs(ch.bodyLines),
  }));

  return { title, preambleParagraphs, chapters };
}

/**
 * Rozparsuje súbor poznámok pozn-<N>.txt na nadpis, rýchly kontext knihy a mapu kapitol.
 * @param {string} raw
 */
function parseNotesFile(raw) {
  const content = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const lines = content.split(/\r?\n/);

  let h1 = null;
  const contextLines = [];
  const chapters = new Map();
  let inContext = false;
  let currentMarker = null;
  let currentLines = [];

  const flush = () => {
    if (currentMarker !== null) {
      chapters.set(currentMarker.toLowerCase(), currentLines.slice());
      currentMarker = null;
      currentLines = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/[ \t]+$/, '');
    const markerMatch = line.match(CHAPTER_ONLY_RE);
    if (markerMatch) {
      inContext = false;
      flush();
      currentMarker = markerMatch[1];
      continue;
    }

    if (currentMarker !== null) {
      currentLines.push(line);
      continue;
    }

    if (h1 === null && /^#\s+/.test(line)) {
      h1 = line.replace(/^#\s+/, '').trim();
      continue;
    }
    if (/^##\s+Rýchly kontext knihy\s*$/i.test(line)) {
      inContext = true;
      continue;
    }
    if (inContext) {
      contextLines.push(line);
    }
  }

  flush();

  return {
    h1,
    contextParagraphs: groupIntoParagraphs(contextLines),
    chapters,
  };
}

function renderNotesListHtml(noteLines) {
  const nonEmpty = noteLines.map((l) => l.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return '';

  const parts = [];
  let listItems = [];

  const flushList = () => {
    if (listItems.length > 0) {
      parts.push(`<ul class="notes-list">\n${listItems.join('\n')}\n      </ul>`);
      listItems = [];
    }
  };

  for (const line of nonEmpty) {
    if (line.startsWith('- ')) {
      listItems.push(`        <li>${renderInlineMarkdown(line.slice(2).trim())}</li>`);
    } else {
      flushList();
      parts.push(`<p>${renderInlineMarkdown(line)}</p>`);
    }
  }
  flushList();

  return parts.join('\n      ');
}

function toRomanLabel(id) {
  const num = Number(id);
  if (Number.isInteger(num) && num >= 1 && num < ROMAN_NUMERALS.length) {
    return ROMAN_NUMERALS[num];
  }
  return id.toUpperCase();
}

function buildStylesheet() {
  return `:root {
  --bg: #faf8f3;
  --surface: #f2eee5;
  --surface-strong: #eae3d5;
  --ink: #1f1d1a;
  --ink-muted: #5c564e;
  --ink-latin: #47423b;
  --accent: #8b2635;
  --border: #ddd5c5;
  --max-width: 48rem;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  scroll-behavior: smooth;
}

body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: Georgia, "Palatino Linotype", "Book Antiqua", Palatino, serif;
  font-size: 1.0625rem;
  line-height: 1.72;
  -webkit-font-smoothing: antialiased;
}

/* Pravidlá prepínania vrstiev cez triedy na body */
body.hide-la .lang-la {
  display: none;
}

body.hide-sk .lang-sk {
  display: none;
}

body.hide-notes .notes-block {
  display: none;
}

a {
  color: var(--accent);
  text-decoration: none;
}

a:hover {
  text-decoration: underline;
}

/* Horná lišta s minimálnym ovládaním */
.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  background: rgba(250, 248, 243, 0.95);
  backdrop-filter: blur(6px);
  border-bottom: 1px solid var(--border);
}

.topbar-inner {
  max-width: var(--max-width);
  margin: 0 auto;
  padding: 0.65rem 1.25rem;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.topbar-nav {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.9rem;
}

.topbar-book {
  color: var(--ink-muted);
  font-weight: 600;
}

.layer-toggles {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.85rem;
}

.toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.28rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: #fffdf9;
  cursor: pointer;
  user-select: none;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.toggle:hover:not(.is-disabled) {
  border-color: var(--accent);
}

.toggle input {
  accent-color: var(--accent);
  margin: 0;
  cursor: pointer;
}

.toggle.is-disabled {
  opacity: 0.48;
  cursor: not-allowed;
  background: var(--surface);
}

.toggle.is-disabled input {
  cursor: not-allowed;
}

/* Hlavný obsah */
.container {
  max-width: var(--max-width);
  margin: 0 auto;
  padding: 2.25rem 1.25rem 4rem;
}

.book-header {
  padding-bottom: 1.5rem;
  border-bottom: 1px solid var(--border);
  margin-bottom: 1.75rem;
}

.work-kicker {
  margin: 0 0 0.35rem;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.82rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
  font-weight: 600;
}

.book-header h1 {
  margin: 0.2rem 0 0.4rem;
  font-size: clamp(1.5rem, 3vw, 2.05rem);
  line-height: 1.25;
  font-weight: 700;
}

.book-header h1.lang-la {
  font-size: clamp(1.15rem, 2.3vw, 1.45rem);
  font-weight: 600;
  color: var(--ink-latin);
  border-left: none;
  padding-left: 0;
  letter-spacing: 0.02em;
}

.book-subtitle {
  margin: 0.5rem 0 0;
  color: var(--ink-muted);
  font-size: 1rem;
}

.book-context {
  background: var(--surface);
  border-left: 3px solid var(--accent);
  padding: 1rem 1.2rem;
  border-radius: 0 6px 6px 0;
  margin: 1.5rem 0 1.75rem;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.94rem;
  line-height: 1.62;
}

.book-context h2 {
  margin: 0 0 0.4rem;
  font-size: 0.92rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--accent);
}

.book-context p {
  margin: 0.35rem 0 0;
}

.preamble {
  margin-bottom: 2rem;
  padding-bottom: 1.5rem;
  border-bottom: 1px solid var(--border);
}

.preamble-label {
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.78rem;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--ink-muted);
  margin: 0 0 0.75rem;
}

/* Rýchly skok na kapitoly */
.chapter-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin: 1.25rem 0 2.25rem;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.78rem;
}

.chapter-nav a {
  display: inline-block;
  padding: 0.16rem 0.45rem;
  border: 1px solid var(--border);
  border-radius: 4px;
  color: var(--ink-muted);
  background: #fffdf9;
}

.chapter-nav a:hover {
  border-color: var(--accent);
  color: var(--accent);
  text-decoration: none;
}

/* Kapitoly */
.chapter {
  margin-bottom: 2.5rem;
  padding-bottom: 2rem;
  border-bottom: 1px solid var(--border);
  scroll-margin-top: 4.5rem;
}

.chapter:last-of-type {
  border-bottom: none;
}

.chapter-num {
  margin: 0 0 0.7rem;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--accent);
}

.chapter-num a {
  color: inherit;
}

p.lang-la {
  margin: 0 0 1rem;
  padding-left: 0.95rem;
  border-left: 3px solid var(--border);
  color: var(--ink-latin);
}

p.lang-sk {
  margin: 0 0 1rem;
  color: var(--ink);
}

aside.notes-block {
  margin-top: 1.15rem;
  padding: 0.95rem 1.15rem;
  background: var(--surface);
  border-radius: 6px;
  border: 1px solid var(--border);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.92rem;
  line-height: 1.6;
}

.notes-label {
  font-size: 0.76rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--accent);
  margin-bottom: 0.45rem;
}

.notes-list {
  margin: 0;
  padding-left: 1.2rem;
}

.notes-list li {
  margin-bottom: 0.45rem;
}

.notes-list li:last-child {
  margin-bottom: 0;
}

/* Dolné stránkovanie medzi knihami */
.book-pager {
  margin-top: 2.5rem;
  padding-top: 1.25rem;
  border-top: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.92rem;
}

/* Úvodná stránka (index.html) */
.book-list {
  list-style: none;
  margin: 1.75rem 0 0;
  padding: 0;
  display: grid;
  gap: 0.85rem;
}

.book-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 1rem 1.2rem;
  background: #fffdf9;
  border: 1px solid var(--border);
  border-radius: 8px;
  transition: border-color 0.15s ease;
}

.book-card:hover {
  border-color: var(--accent);
}

.book-card-title {
  font-size: 1.12rem;
  font-weight: 700;
  color: var(--ink);
}

.book-card-meta {
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.85rem;
  color: var(--ink-muted);
  margin-top: 0.2rem;
}

.badges {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.76rem;
  font-weight: 600;
}

.badge {
  padding: 0.18rem 0.5rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink-muted);
}

.badge.is-ready {
  border-color: #c9b59d;
  background: var(--surface-strong);
  color: var(--accent);
}

.site-footer {
  margin-top: 3rem;
  padding-top: 1.25rem;
  border-top: 1px solid var(--border);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.84rem;
  color: var(--ink-muted);
}

@media (max-width: 640px) {
  .topbar-inner {
    padding: 0.55rem 0.9rem;
  }
  .container {
    padding: 1.5rem 0.9rem 3rem;
  }
  p.lang-la {
    padding-left: 0.75rem;
  }
  aside.notes-block {
    padding: 0.85rem 0.95rem;
  }
}

@media print {
  .topbar,
  .chapter-nav,
  .book-pager {
    display: none;
  }
  body {
    background: #ffffff;
  }
  .container {
    max-width: none;
    padding: 0;
  }
}
`;
}

function buildToggleScript(hasSlovak, hasNotes) {
  return `<script>
(function () {
  var layers = [
    { id: 'toggle-la', cls: 'hide-la', key: 'caesar.hideLa', available: true },
    { id: 'toggle-sk', cls: 'hide-sk', key: 'caesar.hideSk', available: ${Boolean(hasSlovak)} },
    { id: 'toggle-notes', cls: 'hide-notes', key: 'caesar.hideNotes', available: ${Boolean(hasNotes)} }
  ];

  layers.forEach(function (layer) {
    var checkbox = document.getElementById(layer.id);
    if (!checkbox) return;

    if (!layer.available) {
      document.body.classList.remove(layer.cls);
      checkbox.checked = false;
      return;
    }

    try {
      if (localStorage.getItem(layer.key) === '1') {
        document.body.classList.add(layer.cls);
        checkbox.checked = false;
      }
    } catch (e) {}

    checkbox.addEventListener('change', function () {
      var hidden = !checkbox.checked;
      document.body.classList.toggle(layer.cls, hidden);
      try {
        localStorage.setItem(layer.key, hidden ? '1' : '0');
      } catch (e) {}
    });
  });
})();
</script>`;
}

function buildBookHtml({ workDir, workMeta, book, prevBook, nextBook }) {
  const hasSlovak = book.slovak !== null;
  const hasNotes = book.notes !== null;
  const roman = toRomanLabel(book.id);
  const pageTitleSk = book.slovak?.title || `${workMeta.titleSk} – ${roman}. kniha`;
  const pageTitle = hasSlovak ? `${pageTitleSk} | ${workMeta.author}` : `${workMeta.titleLa} – Liber ${roman}`;

  const skMap = new Map();
  if (book.slovak) {
    for (const ch of book.slovak.chapters) {
      skMap.set(ch.marker.toLowerCase(), ch.paragraphs);
    }
  }

  const chapterJumpLinks = book.latin.chapters
    .map((ch) => `<a href="#kap-${ch.index}">${escapeHtml(ch.marker)}</a>`)
    .join('\n        ');

  let preambleHtml = '';
  if (book.latin.preambleParagraphs.length > 0 || (book.slovak && book.slovak.preambleParagraphs.length > 0)) {
    const laParas = book.latin.preambleParagraphs
      .map((p) => `      <p class="lang-la">${escapeHtml(p)}</p>`)
      .join('\n');
    const skParas = (book.slovak?.preambleParagraphs || [])
      .map((p) => `      <p class="lang-sk">${escapeHtml(p)}</p>`)
      .join('\n');

    preambleHtml = `
    <section class="preamble" aria-label="Úvod a predhovor">
      <p class="preamble-label">Úvodný text / Predhovor</p>
${laParas}${skParas ? '\n' + skParas : ''}
    </section>`;
  }

  let contextHtml = '';
  if (book.notes && book.notes.contextParagraphs.length > 0) {
    const paras = book.notes.contextParagraphs
      .map((p) => `      <p>${renderInlineMarkdown(p)}</p>`)
      .join('\n');
    contextHtml = `
    <section class="book-context notes-block" aria-label="Rýchly kontext knihy">
      <h2>Rýchly kontext knihy</h2>
${paras}
    </section>`;
  }

  const chaptersHtml = book.latin.chapters
    .map((ch) => {
      const laHtml = ch.paragraphs
        .map((p) => `      <p class="lang-la">${escapeHtml(p)}</p>`)
        .join('\n');

      const skParas = skMap.get(ch.marker.toLowerCase()) || [];
      const skHtml = skParas.length > 0
        ? '\n' + skParas.map((p) => `      <p class="lang-sk">${escapeHtml(p)}</p>`).join('\n')
        : '';

      const noteLines = book.notes?.chapters.get(ch.marker.toLowerCase()) || [];
      const renderedNotes = renderNotesListHtml(noteLines);
      const notesHtml = renderedNotes
        ? `\n      <aside class="notes-block" aria-label="Poznámky ku kapitole ${ch.index}">\n        <div class="notes-label">Poznámky</div>\n        ${renderedNotes}\n      </aside>`
        : '';

      return `    <section class="chapter" id="kap-${ch.index}">
      <h2 class="chapter-num"><a href="#kap-${ch.index}">${escapeHtml(ch.marker)}</a></h2>
${laHtml}${skHtml}${notesHtml}
    </section>`;
    })
    .join('\n\n');

  const prevLink = prevBook
    ? `<a href="${escapeHtml(prevBook.id)}.html">← Kniha ${escapeHtml(toRomanLabel(prevBook.id))}.</a>`
    : '<span></span>';
  const nextLink = nextBook
    ? `<a href="${escapeHtml(nextBook.id)}.html">Kniha ${escapeHtml(toRomanLabel(nextBook.id))}. →</a>`
    : '<span></span>';

  return `<!DOCTYPE html>
<html lang="sk">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(pageTitle)}</title>
  <link rel="stylesheet" href="../assets/style.css">
</head>
<body>
  <div class="topbar">
    <div class="topbar-inner">
      <div class="topbar-nav">
        <a href="../index.html">← Obsah</a>
        <span class="topbar-book">${escapeHtml(workMeta.titleSk)} · Kniha ${escapeHtml(roman)}.</span>
      </div>
      <div class="layer-toggles" role="group" aria-label="Zobrazenie vrstiev textu">
        <label class="toggle">
          <input type="checkbox" id="toggle-la" checked>
          <span>Latinčina</span>
        </label>
        <label class="toggle${hasSlovak ? '' : ' is-disabled'}"${hasSlovak ? '' : ' title="Slovenský preklad zatiaľ nie je k dispozícii"'}>
          <input type="checkbox" id="toggle-sk"${hasSlovak ? ' checked' : ' disabled'}>
          <span>Slovenčina</span>
        </label>
        <label class="toggle${hasNotes ? '' : ' is-disabled'}"${hasNotes ? '' : ' title="Poznámky zatiaľ nie sú k dispozícii"'}>
          <input type="checkbox" id="toggle-notes"${hasNotes ? ' checked' : ' disabled'}>
          <span>Poznámky</span>
        </label>
      </div>
    </div>
  </div>

  <main class="container">
    <header class="book-header">
      <p class="work-kicker">${escapeHtml(workMeta.author)} · ${escapeHtml(workMeta.titleLa)}</p>
      ${hasSlovak ? `<h1 class="lang-sk">${escapeHtml(book.slovak.title || pageTitleSk)}</h1>` : ''}
      <h1 class="lang-la">${escapeHtml(book.latin.title || `${workMeta.titleLa} – Liber ${roman}`)}</h1>
    </header>
${contextHtml}${preambleHtml}
    <nav class="chapter-nav" aria-label="Kapitoly">
        ${chapterJumpLinks}
    </nav>

${chaptersHtml}

    <nav class="book-pager" aria-label="Navigácia medzi knihami">
      ${prevLink}
      <a href="../index.html">Všetky knihy</a>
      ${nextLink}
    </nav>
  </main>

  ${buildToggleScript(hasSlovak, hasNotes)}
</body>
</html>
`;
}

function buildIndexHtml(works) {
  const sectionsHtml = works
    .map((work) => {
      const itemsHtml = work.books
        .map((b) => {
          const roman = toRomanLabel(b.id);
          const title = b.slovak?.title || `${work.meta.titleSk} – ${roman}. kniha`;
          const laReady = '<span class="badge is-ready">Latinčina</span>';
          const skReady = b.slovak
            ? '<span class="badge is-ready">Slovenčina</span>'
            : '<span class="badge">Slovenčina (pripravuje sa)</span>';
          const notesReady = b.notes
            ? '<span class="badge is-ready">Poznámky</span>'
            : '<span class="badge">Poznámky (pripravujú sa)</span>';

          return `        <li>
          <a class="book-card" href="${escapeHtml(work.dir)}/${escapeHtml(b.id)}.html">
            <div>
              <div class="book-card-title">Kniha ${escapeHtml(roman)}. – ${escapeHtml(title)}</div>
              <div class="book-card-meta">${escapeHtml(b.latin.title || '')} · ${b.latin.chapters.length} kapitol</div>
            </div>
            <div class="badges">
              ${laReady}
              ${skReady}
              ${notesReady}
            </div>
          </a>
        </li>`;
        })
        .join('\n');

      return `    <section aria-labelledby="work-${escapeHtml(work.dir)}">
      <p class="work-kicker">${escapeHtml(work.meta.author)}</p>
      <h1 id="work-${escapeHtml(work.dir)}">${escapeHtml(work.meta.titleSk)} <em>(${escapeHtml(work.meta.titleLa)})</em></h1>
      <p class="book-subtitle">${escapeHtml(work.meta.subtitle)}</p>
      <ul class="book-list">
${itemsHtml}
      </ul>
    </section>`;
    })
    .join('\n\n');

  return `<!DOCTYPE html>
<html lang="sk">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Gaius Iulius Caesar – Zápisky o vojne v Galii (LA / SK / Poznámky)</title>
  <link rel="stylesheet" href="assets/style.css">
</head>
<body>
  <main class="container">
${sectionsHtml}

    <footer class="site-footer">
      Statická edícia generovaná z textových podkladov projektu. Na každej knihe možno prepínať zobrazenie latinčiny, slovenského prekladu a poznámkového aparátu.
    </footer>
  </main>
</body>
</html>
`;
}

function discoverWorks({ includePilot, onlyTranslated }) {
  if (!fs.existsSync(BOOKS_DIR)) {
    throw new Error(`Chýba adresár s knihami: ${BOOKS_DIR}`);
  }

  const workDirs = fs
    .readdirSync(BOOKS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));

  const works = [];

  for (const dirName of workDirs) {
    if (!includePilot && dirName === 'pilot') continue;
    const workPath = path.join(BOOKS_DIR, dirName);
    const files = fs.readdirSync(workPath);

    const bookIds = files
      .filter((f) => {
        if (!f.endsWith('.txt')) return false;
        if (/^(sk-|pozn-|normalized-)/i.test(f)) return false;
        if (/backup/i.test(f)) return false;
        const base = f.slice(0, -4);
        if (includePilot && base === 'pilot') return true;
        return /^\d+$/.test(base);
      })
      .map((f) => f.slice(0, -4))
      .sort((a, b) => {
        const na = Number(a);
        const nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return a.localeCompare(b);
      });

    const books = [];
    for (const id of bookIds) {
      const laPath = path.join(workPath, `${id}.txt`);
      const skPath = path.join(workPath, `sk-${id}.txt`);
      const poznPath = path.join(workPath, `pozn-${id}.txt`);

      const hasSk = fs.existsSync(skPath);
      const hasNotes = fs.existsSync(poznPath);

      if (onlyTranslated && !hasSk) continue;

      const latin = parseBookText(fs.readFileSync(laPath, 'utf8'));
      const slovak = hasSk ? parseBookText(fs.readFileSync(skPath, 'utf8')) : null;
      const notes = hasNotes ? parseNotesFile(fs.readFileSync(poznPath, 'utf8')) : null;

      books.push({ id, latin, slovak, notes });
    }

    if (books.length > 0) {
      const meta = WORK_META[dirName] || {
        titleLa: dirName,
        titleSk: dirName,
        author: 'Gaius Iulius Caesar',
        subtitle: 'Bilingválne latinsko-slovenské vydanie s poznámkami',
      };
      works.push({ dir: dirName, meta, books });
    }
  }

  return works;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const works = discoverWorks(options);

  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.mkdirSync(path.join(DOCS_DIR, 'assets'), { recursive: true });

  fs.writeFileSync(path.join(DOCS_DIR, '.nojekyll'), '', 'utf8');
  fs.writeFileSync(path.join(DOCS_DIR, 'assets', 'style.css'), buildStylesheet(), 'utf8');
  fs.writeFileSync(path.join(DOCS_DIR, 'index.html'), buildIndexHtml(works), 'utf8');

  if (!options.includePilot) {
    const stalePilotDir = path.join(DOCS_DIR, 'pilot');
    if (fs.existsSync(stalePilotDir)) {
      fs.rmSync(stalePilotDir, { recursive: true, force: true });
    }
  }

  const summaryBooks = [];

  for (const work of works) {
    const outWorkDir = path.join(DOCS_DIR, work.dir);
    fs.mkdirSync(outWorkDir, { recursive: true });

    // Odstránenie starších vygenerovaných .html súborov v danom podadresári
    for (const existing of fs.readdirSync(outWorkDir)) {
      if (existing.endsWith('.html')) {
        fs.unlinkSync(path.join(outWorkDir, existing));
      }
    }

    for (let i = 0; i < work.books.length; i++) {
      const book = work.books[i];
      const prevBook = i > 0 ? work.books[i - 1] : null;
      const nextBook = i + 1 < work.books.length ? work.books[i + 1] : null;

      const html = buildBookHtml({
        workDir: work.dir,
        workMeta: work.meta,
        book,
        prevBook,
        nextBook,
      });

      const outFile = path.join(outWorkDir, `${book.id}.html`);
      fs.writeFileSync(outFile, html, 'utf8');

      summaryBooks.push({
        work: work.dir,
        book: book.id,
        output: path.relative(PROJECT_ROOT, outFile).replace(/\\/g, '/'),
        chapters: book.latin.chapters.length,
        hasLatin: true,
        hasSlovak: Boolean(book.slovak),
        hasNotes: Boolean(book.notes),
      });
    }
  }

  process.stdout.write(
    JSON.stringify(
      {
        outputDir: DOCS_DIR,
        booksBuilt: summaryBooks.length,
        books: summaryBooks,
      },
      null,
      2
    ) + '\n'
  );
}

main();
