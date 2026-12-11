import fs from 'node:fs';
import path from 'node:path';

const CHAPTER_MARKER_RE = /^\s*(\[(?:\d+|pr\.|praef\.)\])\s*(.*)$/i;
const CHAPTER_ONLY_RE = /^\s*(\[(?:\d+|pr\.|praef\.)\])\s*$/i;

/**
 * Odstráni prípadný obalujúci Markdown kódový blok (```markdown ... ```).
 * @param {string} text
 * @returns {string}
 */
export function stripCodeFences(text) {
  if (!text) return '';
  const cleaned = text.trim();
  const fenceRegex = /^```(?:markdown|md|text)?\r?\n([\s\S]*?)\r?\n```$/i;
  const match = cleaned.match(fenceRegex);
  if (match) {
    return match[1].trim();
  }
  return cleaned;
}

/**
 * Zoskupí neprázdne riadky oddelené prázdnymi riadkami do odsekov.
 * @param {string[]} lines
 * @returns {string[]}
 */
function groupIntoParagraphs(lines) {
  const paragraphs = [];
  let buffer = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === '') {
      if (buffer.length > 0) {
        paragraphs.push(buffer.join('\n'));
        buffer = [];
      }
    } else {
      buffer.push(trimmed);
    }
  }
  if (buffer.length > 0) {
    paragraphs.push(buffer.join('\n'));
  }

  return paragraphs;
}

/**
 * Z ľubovoľnej cesty (<originál>.txt, sk-<originál>.txt, pozn-<originál>.txt)
 * odvodí trojicu ciest: latinský originál, slovenský preklad a výstupný súbor poznámok.
 * @param {string} inputPath
 * @param {string | null} [explicitOutput]
 * @returns {{ latinPath: string, slovakPath: string, outputPath: string, baseName: string }}
 */
export function resolveBookFiles(inputPath, explicitOutput = null) {
  const resolved = path.resolve(inputPath);
  const dir = path.dirname(resolved);
  let baseName = path.basename(resolved);

  if (/^sk-/i.test(baseName)) {
    baseName = baseName.replace(/^sk-/i, '');
  } else if (/^pozn-/i.test(baseName)) {
    baseName = baseName.replace(/^pozn-/i, '');
  }

  const latinPath = path.join(dir, baseName);
  const slovakPath = path.join(dir, `sk-${baseName}`);
  const outputPath = explicitOutput
    ? path.resolve(explicitOutput)
    : path.join(dir, `pozn-${baseName}`);

  return {
    latinPath,
    slovakPath,
    outputPath,
    baseName,
  };
}

/**
 * Rozparsuje text knihy na nadpis, odseky úvodu a kapitoly [N].
 * @param {string} raw
 */
export function parseBookText(raw) {
  const content = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/).map((l) => l.replace(/[ \t]+$/, ''));

  const preambleLines = [];
  const rawChapters = [];
  let current = null;

  for (const line of lines) {
    const match = line.match(CHAPTER_MARKER_RE);
    if (match) {
      if (current) {
        rawChapters.push(current);
      }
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

  if (current) {
    rawChapters.push(current);
  }

  const preambleBlocks = groupIntoParagraphs(preambleLines);
  let title = null;
  const preambleParagraphs = [];

  if (preambleBlocks.length > 0) {
    const firstBlockLines = preambleBlocks[0].split('\n');
    title = firstBlockLines[0].replace(/^#+\s*/, '').trim();
    if (firstBlockLines.length > 1) {
      preambleParagraphs.push(firstBlockLines.slice(1).join('\n'));
    }
    preambleParagraphs.push(...preambleBlocks.slice(1));
  }

  const chapters = rawChapters.map((ch, idx) => ({
    index: idx + 1,
    marker: ch.marker,
    text: groupIntoParagraphs(ch.bodyLines).join('\n\n'),
  }));

  return {
    eol,
    title,
    preambleParagraphs,
    chapters,
  };
}

/**
 * Spáruje kapitoly latinského originálu a slovenského prekladu podľa značky [N].
 * @param {ReturnType<typeof parseBookText>} latinParsed
 * @param {ReturnType<typeof parseBookText>} slovakParsed
 */
export function pairBookChapters(latinParsed, slovakParsed) {
  const slovakByMarker = new Map();
  for (const ch of slovakParsed.chapters) {
    slovakByMarker.set(ch.marker.toLowerCase(), ch);
  }

  const latinByMarker = new Map();
  for (const ch of latinParsed.chapters) {
    latinByMarker.set(ch.marker.toLowerCase(), ch);
  }

  const chapters = [];
  const missingInSlovak = [];

  for (const laCh of latinParsed.chapters) {
    const skCh = slovakByMarker.get(laCh.marker.toLowerCase());
    if (!skCh) {
      missingInSlovak.push(laCh.marker);
    }
    chapters.push({
      index: laCh.index,
      marker: laCh.marker,
      latinText: laCh.text,
      slovakText: skCh ? skCh.text : '',
    });
  }

  const missingInLatin = [];
  for (const skCh of slovakParsed.chapters) {
    if (!latinByMarker.has(skCh.marker.toLowerCase())) {
      missingInLatin.push(skCh.marker);
    }
  }

  return {
    eol: slovakParsed.eol || latinParsed.eol || '\r\n',
    latinTitle: latinParsed.title,
    slovakTitle: slovakParsed.title,
    latinPreamble: latinParsed.preambleParagraphs,
    slovakPreamble: slovakParsed.preambleParagraphs,
    chapters,
    missingInSlovak,
    missingInLatin,
  };
}

/**
 * Rozparsuje odpoveď modelu z jedného bloku na voliteľný H1, kontext knihy a mapu kapitolových poznámok.
 * @param {string} rawText
 * @param {boolean} isFirstBlock
 * @returns {{ h1: string | null, contextText: string, chapterNotes: Map<string, string> }}
 */
export function parseNotesBlockResponse(rawText, isFirstBlock) {
  const cleaned = stripCodeFences(rawText).replace(/\r\n/g, '\n').trim();
  const lines = cleaned.split('\n');

  let h1 = null;
  const contextLines = [];
  const chapterNotes = new Map();
  let inContext = false;
  let currentMarker = null;
  let currentBody = [];

  const flushChapter = () => {
    if (currentMarker !== null) {
      const body = currentBody
        .map((l) => l.replace(/[ \t]+$/, ''))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      chapterNotes.set(currentMarker.toLowerCase(), body);
      currentMarker = null;
      currentBody = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/[ \t]+$/, '');
    const markerMatch = line.match(CHAPTER_ONLY_RE);

    if (markerMatch) {
      inContext = false;
      flushChapter();
      currentMarker = markerMatch[1];
      continue;
    }

    if (currentMarker !== null) {
      currentBody.push(line);
      continue;
    }

    if (isFirstBlock) {
      if (h1 === null && /^#\s+/.test(line)) {
        h1 = line.trim();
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
  }

  flushChapter();

  return {
    h1: isFirstBlock ? h1 : null,
    contextText: isFirstBlock ? contextLines.join('\n').trim() : '',
    chapterNotes,
  };
}

/**
 * Normalizuje heslo z odrážky `- **Heslo**` na detekciu prípadných opakovaní medzi kapitolami.
 * @param {string} rawHeadword
 * @returns {string}
 */
function normalizeHeadword(rawHeadword) {
  return rawHeadword
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/[.,:;!?„“"'–—-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Poskladá finálny súbor pozn-<originál>.txt zo zozbieraných blokov a zistí chýbajúce značky či duplicitné heslá.
 * @param {Object} params
 * @param {'\r\n' | '\n'} params.eol
 * @param {string | null} params.fallbackTitle
 * @param {Array<{ h1: string | null, contextText: string, chapterNotes: Map<string, string> }>} params.blockResults
 * @param {string[]} params.orderedMarkers
 * @returns {{
 *   text: string,
 *   chapterNotesCount: number,
 *   missingMarkers: string[],
 *   duplicateHeadwords: Array<{ headword: string, chapters: string[] }>
 * }}
 */
export function assembleNotesBook({ eol, fallbackTitle, blockResults, orderedMarkers }) {
  const firstBlock = blockResults[0] || { h1: null, contextText: '', chapterNotes: new Map() };
  const h1 = firstBlock.h1 || `# Poznámky: ${fallbackTitle || 'Kniha'}`;

  const mergedNotes = new Map();
  for (const res of blockResults) {
    for (const [key, body] of res.chapterNotes.entries()) {
      if (!mergedNotes.has(key) || !mergedNotes.get(key)) {
        mergedNotes.set(key, body);
      }
    }
  }

  const sections = [h1];

  if (firstBlock.contextText) {
    sections.push(`## Rýchly kontext knihy${eol}${firstBlock.contextText.replace(/\r?\n/g, eol)}`);
  }

  const missingMarkers = [];
  let chapterNotesCount = 0;
  const headwordChapters = new Map();

  for (const marker of orderedMarkers) {
    const body = mergedNotes.get(marker.toLowerCase());
    if (!body) {
      missingMarkers.push(marker);
      sections.push(`${marker}${eol}- *(Poznámky pre túto kapitolu neboli vygenerované.)*`);
      continue;
    }

    chapterNotesCount++;
    for (const line of body.split('\n')) {
      const m = line.match(/^-\s+\*\*([^*]+)\*\*/);
      if (m) {
        const norm = normalizeHeadword(m[1]);
        if (norm.length >= 3) {
          if (!headwordChapters.has(norm)) {
            headwordChapters.set(norm, { display: m[1].trim(), chapters: [] });
          }
          const entry = headwordChapters.get(norm);
          if (!entry.chapters.includes(marker)) {
            entry.chapters.push(marker);
          }
        }
      }
    }

    sections.push(`${marker}${eol}${body.replace(/\r?\n/g, eol)}`);
  }

  const duplicateHeadwords = [];
  for (const entry of headwordChapters.values()) {
    if (entry.chapters.length > 1) {
      duplicateHeadwords.push({
        headword: entry.display,
        chapters: entry.chapters,
      });
    }
  }

  const text = sections.join(`${eol}${eol}`) + eol;
  return {
    text,
    chapterNotesCount,
    missingMarkers,
    duplicateHeadwords,
  };
}
