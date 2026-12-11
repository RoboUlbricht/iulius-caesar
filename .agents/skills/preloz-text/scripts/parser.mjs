import path from 'node:path';

const CHAPTER_MARKER_RE = /^\s*(\[(?:\d+|pr\.|praef\.)\])\s*(.*)$/i;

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
 * Rozparsuje normalizovaný (alebo surový) text latinskej knihy na nadpis, predhovor a kapitoly.
 * @param {string} raw
 * @returns {{
 *   eol: '\r\n' | '\n',
 *   title: string | null,
 *   preambleParagraphs: string[],
 *   chapters: Array<{ index: number, marker: string, key: string, text: string }>
 * }}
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
  let preambleParagraphs = [];

  if (preambleBlocks.length > 0) {
    const firstBlockLines = preambleBlocks[0].split('\n');
    title = firstBlockLines[0].replace(/^#+\s*/, '').trim();
    if (firstBlockLines.length > 1) {
      preambleParagraphs.push(firstBlockLines.slice(1).join('\n'));
    }
    preambleParagraphs.push(...preambleBlocks.slice(1));
  }

  const chapters = rawChapters.map((ch, idx) => {
    const index = idx + 1;
    const paragraphs = groupIntoParagraphs(ch.bodyLines);
    return {
      index,
      marker: ch.marker,
      key: `ch_${String(index).padStart(3, '0')}`,
      text: paragraphs.join('\n\n'),
    };
  });

  return {
    eol,
    title,
    preambleParagraphs,
    chapters,
  };
}

/**
 * Odvodí cestu výstupného súboru v tvare sk-<originál>.txt v rovnakom priečinku.
 * @param {string} inputPath
 * @param {string | null} [explicitOutput]
 * @returns {string}
 */
export function deriveOutputPath(inputPath, explicitOutput = null) {
  if (explicitOutput) {
    return path.resolve(explicitOutput);
  }
  const resolved = path.resolve(inputPath);
  const dir = path.dirname(resolved);
  const base = path.basename(resolved);
  return path.join(dir, `sk-${base}`);
}

/**
 * Očistí preložený text úvodu (nadpis + prípadný predhovor) od kódových blokov a zjednotí H1.
 * @param {string} rawText
 * @returns {string}
 */
export function cleanPreambleTranslation(rawText) {
  const cleaned = stripCodeFences(rawText).replace(/\r\n/g, '\n').trim();
  if (!cleaned) return '';

  const blocks = groupIntoParagraphs(cleaned.split('\n'));
  if (blocks.length === 0) return '';

  const firstLines = blocks[0].split('\n');
  firstLines[0] = `# ${firstLines[0].replace(/^#+\s*/, '').trim()}`;
  blocks[0] = firstLines.join('\n');

  return blocks.join('\n\n');
}

/**
 * Očistí preloženú kapitolu: odstráni kódové bloky a prípadnú úvodnú značku [N].
 * @param {string} rawText
 * @param {string} marker
 * @returns {string}
 */
export function cleanChapterTranslation(rawText, marker) {
  let cleaned = stripCodeFences(rawText).replace(/\r\n/g, '\n').trim();
  if (!cleaned) return '';

  const escapedMarker = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const standaloneHeaderRe = new RegExp(`^${escapedMarker}\\s*\\n+`, 'i');
  const inlineHeaderRe = new RegExp(`^${escapedMarker}\\s+`, 'i');

  if (standaloneHeaderRe.test(cleaned)) {
    cleaned = cleaned.replace(standaloneHeaderRe, '');
  } else if (inlineHeaderRe.test(cleaned)) {
    cleaned = cleaned.replace(inlineHeaderRe, '');
  } else if (cleaned.toLowerCase() === marker.toLowerCase()) {
    cleaned = '';
  }

  return groupIntoParagraphs(cleaned.split('\n')).join('\n\n');
}

/**
 * Poskladá kompletný slovenský preklad knihy v štruktúre pilot.txt.
 * @param {Object} params
 * @param {'\r\n' | '\n'} params.eol
 * @param {string} [params.preambleText]
 * @param {Array<{ marker: string, key: string }>} params.chapters
 * @param {Map<string, string>} params.translatedMap
 * @returns {string}
 */
export function assembleTranslatedBook({ eol, preambleText = '', chapters, translatedMap }) {
  const sections = [];

  if (preambleText && preambleText.trim()) {
    sections.push(preambleText.trim().replace(/\r?\n/g, eol));
  }

  for (const ch of chapters) {
    const rawChapter = translatedMap.get(ch.key);
    const body = rawChapter !== undefined
      ? cleanChapterTranslation(rawChapter, ch.marker)
      : '[PREKLAD CHÝBA]';

    const normalizedBody = body ? body.replace(/\r?\n/g, eol) : '';
    sections.push(normalizedBody ? `${ch.marker}${eol}${normalizedBody}` : ch.marker);
  }

  return sections.length > 0 ? sections.join(`${eol}${eol}`) + eol : '';
}
