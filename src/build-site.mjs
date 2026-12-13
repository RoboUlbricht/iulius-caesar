#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const BOOKS_DIR = path.join(PROJECT_ROOT, 'books');
const ASSETS_DIR = path.join(__dirname, 'assets');
const TEMPLATES_DIR = path.join(ASSETS_DIR, 'templates');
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

function loadTemplate(filename) {
  const filePath = path.join(TEMPLATES_DIR, filename);
  return fs.readFileSync(filePath, 'utf8');
}

/**
 * Nahradí {{KEY}} v HTML šablóne pomocou callbacku (bez špeciálnych významov znaku `$`).
 * @param {string} template
 * @param {Record<string, string>} vars
 * @returns {string}
 */
function renderTemplate(template, vars) {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, key) => {
    if (!Object.prototype.hasOwnProperty.call(vars, key)) {
      throw new Error(`Chýbajúci kľúč v HTML šablóne: ${key}`);
    }
    return String(vars[key]);
  });
}

function copyStaticAssets(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Chýba adresár statických podkladov: ${srcDir}`);
  }
  fs.mkdirSync(destDir, { recursive: true });

  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  const copied = [];
  for (const entry of entries) {
    if (entry.isDirectory() || entry.name === 'templates') continue;
    const srcFile = path.join(srcDir, entry.name);
    const destFile = path.join(destDir, entry.name);
    fs.copyFileSync(srcFile, destFile);
    copied.push(entry.name);
  }
  return copied;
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

function buildToggleVars(enabled, unavailableTitle) {
  return {
    cls: enabled ? '' : ' is-disabled',
    titleAttr: enabled ? '' : ` title="${escapeHtml(unavailableTitle)}"`,
    inputAttr: enabled ? ' checked' : ' disabled',
  };
}

function buildBookHtml({ workMeta, book, prevBook, nextBook, bookTemplate }) {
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

  let bookPreamble = '';
  if (book.latin.preambleParagraphs.length > 0 || (book.slovak && book.slovak.preambleParagraphs.length > 0)) {
    const laParas = book.latin.preambleParagraphs
      .map((p) => `      <p class="lang-la">${escapeHtml(p)}</p>`)
      .join('\n');
    const skParas = (book.slovak?.preambleParagraphs || [])
      .map((p) => `      <p class="lang-sk">${escapeHtml(p)}</p>`)
      .join('\n');

    bookPreamble = `
    <section class="preamble" aria-label="Úvod a predhovor">
      <p class="preamble-label">Úvodný text / Predhovor</p>
${laParas}${skParas ? '\n' + skParas : ''}
    </section>`;
  }

  let bookContext = '';
  if (book.notes && book.notes.contextParagraphs.length > 0) {
    const paras = book.notes.contextParagraphs
      .map((p) => `      <p>${renderInlineMarkdown(p)}</p>`)
      .join('\n');
    bookContext = `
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

  const skToggle = buildToggleVars(hasSlovak, 'Slovenský preklad zatiaľ nie je k dispozícii');
  const notesToggle = buildToggleVars(hasNotes, 'Poznámky zatiaľ nie sú k dispozícii');

  const prevLink = prevBook
    ? `<a href="${escapeHtml(prevBook.id)}.html">← Kniha ${escapeHtml(toRomanLabel(prevBook.id))}.</a>`
    : '<span></span>';
  const nextLink = nextBook
    ? `<a href="${escapeHtml(nextBook.id)}.html">Kniha ${escapeHtml(toRomanLabel(nextBook.id))}. →</a>`
    : '<span></span>';

  return renderTemplate(bookTemplate, {
    PAGE_TITLE: escapeHtml(pageTitle),
    WORK_TITLE_SK: escapeHtml(workMeta.titleSk),
    BOOK_ROMAN: escapeHtml(roman),
    TOGGLE_SK_CLASS: skToggle.cls,
    TOGGLE_SK_TITLE_ATTR: skToggle.titleAttr,
    TOGGLE_SK_INPUT_ATTR: skToggle.inputAttr,
    TOGGLE_NOTES_CLASS: notesToggle.cls,
    TOGGLE_NOTES_TITLE_ATTR: notesToggle.titleAttr,
    TOGGLE_NOTES_INPUT_ATTR: notesToggle.inputAttr,
    WORK_AUTHOR: escapeHtml(workMeta.author),
    WORK_TITLE_LA: escapeHtml(workMeta.titleLa),
    HEADER_TITLE_SK: hasSlovak
      ? `<h1 class="lang-sk">${escapeHtml(book.slovak.title || pageTitleSk)}</h1>`
      : '',
    HEADER_TITLE_LA: escapeHtml(book.latin.title || `${workMeta.titleLa} – Liber ${roman}`),
    BOOK_CONTEXT: bookContext,
    BOOK_PREAMBLE: bookPreamble,
    CHAPTER_JUMP_LINKS: chapterJumpLinks,
    CHAPTERS_HTML: chaptersHtml,
    PREV_LINK: prevLink,
    NEXT_LINK: nextLink,
  });
}

function buildIndexHtml(works, indexTemplate) {
  const primaryWork = works.length === 1 ? works[0].meta : null;
  const heroKicker = primaryWork ? primaryWork.author : 'Gaius Iulius Caesar';
  const heroTitle = primaryWork ? primaryWork.titleSk : 'Zápisky – bilingválne vydania';
  const heroSubtitle = primaryWork
    ? primaryWork.subtitle
    : 'Latinské originály, slovenské preklady a podrobný poznámkový aparát';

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

      const subtitleHtml = works.length > 1
        ? `\n      <p class="book-subtitle">${escapeHtml(work.meta.subtitle)}</p>`
        : '';

      return `    <section class="work-section" aria-labelledby="work-${escapeHtml(work.dir)}">
      <h2 id="work-${escapeHtml(work.dir)}">${escapeHtml(work.meta.titleSk)} <em>(${escapeHtml(work.meta.titleLa)})</em></h2>${subtitleHtml}
      <ul class="book-list">
${itemsHtml}
      </ul>
    </section>`;
    })
    .join('\n\n');

  return renderTemplate(indexTemplate, {
    PAGE_TITLE: escapeHtml(`${heroKicker} – ${heroTitle} (LA / SK / Poznámky)`),
    HERO_KICKER: escapeHtml(heroKicker),
    HERO_TITLE: escapeHtml(heroTitle),
    HERO_SUBTITLE: escapeHtml(heroSubtitle),
    WORKS_SECTIONS: sectionsHtml,
  });
}

function buildForewordHtml(works, predhovorTemplate) {
  let firstBookLink = '<span></span>';
  if (works.length > 0 && works[0].books.length > 0) {
    const firstWork = works[0];
    const firstBook = firstWork.books[0];
    const roman = toRomanLabel(firstBook.id);
    firstBookLink = `<a href="${escapeHtml(firstWork.dir)}/${escapeHtml(firstBook.id)}.html">Začať čítať: Kniha ${escapeHtml(roman)}. →</a>`;
  }

  return renderTemplate(predhovorTemplate, {
    FIRST_BOOK_LINK: firstBookLink,
  });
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
  const indexTemplate = loadTemplate('index.html');
  const bookTemplate = loadTemplate('book.html');
  const predhovorTemplate = loadTemplate('predhovor.html');

  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.writeFileSync(path.join(DOCS_DIR, '.nojekyll'), '', 'utf8');

  const copiedAssets = copyStaticAssets(ASSETS_DIR, path.join(DOCS_DIR, 'assets'));
  fs.writeFileSync(path.join(DOCS_DIR, 'index.html'), buildIndexHtml(works, indexTemplate), 'utf8');
  fs.writeFileSync(path.join(DOCS_DIR, 'predhovor.html'), buildForewordHtml(works, predhovorTemplate), 'utf8');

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
        workMeta: work.meta,
        book,
        prevBook,
        nextBook,
        bookTemplate,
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
        assetsCopied: copiedAssets,
        booksBuilt: summaryBooks.length,
        books: summaryBooks,
      },
      null,
      2
    ) + '\n'
  );
}

main();
