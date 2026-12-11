#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const CHAPTER_MARKER_RE = /^\s*(\[(?:\d+|pr\.|praef\.)\])\s*(.*)$/i;

/**
 * Parse CLI arguments.
 * @param {string[]} argv
 */
function parseArgs(argv) {
  let inputFile = null;
  let outputFile = null;
  let dryRun = false;
  let check = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--output' || arg === '-o') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error(`Chyba: Parameter ${arg} vyžaduje cestu k výstupnému súboru.`);
      }
      outputFile = val;
      i++;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--check') {
      check = true;
    } else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else if (arg.startsWith('-')) {
      throw new Error(`Neznámy parameter: ${arg}`);
    } else if (!inputFile) {
      inputFile = arg;
    } else {
      throw new Error(`Neočakávaný argument navyše: ${arg}`);
    }
  }

  if (!inputFile) {
    throw new Error('Chýba vstupný súbor. Použitie: node normalize-text.mjs <input-file> [--output <output-file>] [--dry-run] [--check]');
  }

  if (outputFile && (dryRun || check)) {
    throw new Error('Parameter --output nemožno kombinovať s --dry-run ani --check.');
  }

  return { inputFile, outputFile, dryRun, check };
}

function printUsage() {
  console.log(`Použitie:
  node .agents/skills/normalizuj-text/scripts/normalize-text.mjs <input-file> [--output <output-file>] [--dry-run] [--check]

Možnosti:
  -o, --output <cesta>  Zapíše normalizovaný text do iného súboru (vstup ostane nezmenený)
  --dry-run             Vypíše iba JSON report bez zápisu na disk
  --check               Overí, či je súbor už normalizovaný (exit 0 = OK, exit 1 = potrebuje úpravu)
  -h, --help            Zobrazí túto nápovedu`);
}

/**
 * Collapse consecutive blank lines in a paragraph block while keeping single blank lines between paragraphs.
 * @param {string[]} bodyLines
 * @returns {string[]}
 */
function cleanBodyLines(bodyLines) {
  const result = [];
  let pendingBlank = false;

  for (const rawLine of bodyLines) {
    const trimmedRight = rawLine.replace(/[ \t]+$/, '');
    if (trimmedRight.trim() === '') {
      if (result.length > 0) {
        pendingBlank = true;
      }
      continue;
    }
    if (pendingBlank) {
      result.push('');
      pendingBlank = false;
    }
    result.push(trimmedRight.trimStart());
  }

  return result;
}

/**
 * Normalize raw Latin book text into the pilot.txt format.
 * @param {string} raw
 */
export function normalizeText(raw) {
  const hasBom = raw.startsWith('\uFEFF');
  const content = hasBom ? raw.slice(1) : raw;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/).map((line) => line.replace(/[ \t]+$/, ''));

  const preambleLines = [];
  const chapters = [];
  const anomalies = [];
  let currentChapter = null;

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const line = lines[i];
    const match = line.match(CHAPTER_MARKER_RE);

    if (match) {
      if (currentChapter) {
        chapters.push(currentChapter);
      }
      const marker = match[1];
      const inlineText = match[2] ? match[2].trim() : '';
      currentChapter = {
        marker,
        lineNum,
        bodyLines: inlineText ? [inlineText] : [],
      };
      continue;
    }

    if (currentChapter) {
      currentChapter.bodyLines.push(line);
    } else {
      preambleLines.push({ lineNum, text: line });
    }
  }

  if (currentChapter) {
    chapters.push(currentChapter);
  }

  const outLines = [];
  let title = null;

  // Process leading title and optional preface/subtitle lines before the first chapter
  const nonEmptyPreamble = preambleLines.filter((item) => item.text.trim() !== '');
  for (let idx = 0; idx < nonEmptyPreamble.length; idx++) {
    const item = nonEmptyPreamble[idx];
    const trimmed = item.text.trim();

    if (idx === 0) {
      const cleanTitle = trimmed.replace(/^#+\s*/, '').trim();
      title = cleanTitle;
      outLines.push(`# ${cleanTitle}`);
    } else {
      outLines.push('');
      outLines.push(trimmed);
    }
  }

  if (chapters.length === 0 && nonEmptyPreamble.length > 0) {
    anomalies.push({
      line: nonEmptyPreamble[0].lineNum,
      text: nonEmptyPreamble[0].text.trim(),
      reason: 'no_chapters_found',
    });
  }

  // Track chapter numbering and duplicates
  const seenMarkers = new Map();
  const duplicateChapters = [];
  const numericChapters = [];

  for (const ch of chapters) {
    const markerKey = ch.marker.toLowerCase();
    const prevLine = seenMarkers.get(markerKey);
    if (prevLine !== undefined) {
      duplicateChapters.push(ch.marker);
      anomalies.push({
        line: ch.lineNum,
        text: ch.marker,
        reason: `duplicate_chapter_first_at_line_${prevLine}`,
      });
    } else {
      seenMarkers.set(markerKey, ch.lineNum);
    }

    const numMatch = ch.marker.match(/^\[(\d+)\]$/);
    if (numMatch) {
      numericChapters.push(Number(numMatch[1]));
    }

    const cleanedBody = cleanBodyLines(ch.bodyLines);
    if (cleanedBody.length === 0) {
      anomalies.push({
        line: ch.lineNum,
        text: ch.marker,
        reason: 'empty_chapter',
      });
    }

    if (outLines.length > 0) {
      outLines.push('');
    }
    outLines.push(ch.marker);
    for (const bodyLine of cleanedBody) {
      outLines.push(bodyLine);
    }
  }

  // Compute missing numeric chapters between min and max
  const missingChapters = [];
  let firstChapter = null;
  let lastChapter = null;

  if (numericChapters.length > 0) {
    const uniqueSorted = Array.from(new Set(numericChapters)).sort((a, b) => a - b);
    firstChapter = uniqueSorted[0];
    lastChapter = uniqueSorted[uniqueSorted.length - 1];
    const numSet = new Set(uniqueSorted);
    for (let n = firstChapter; n <= lastChapter; n++) {
      if (!numSet.has(n)) {
        missingChapters.push(n);
      }
    }
  } else if (chapters.length > 0) {
    firstChapter = chapters[0].marker;
    lastChapter = chapters[chapters.length - 1].marker;
  }

  const normalized = outLines.length > 0 ? outLines.join(eol) + eol : '';
  const changed = normalized !== raw;

  return {
    normalized,
    stats: {
      eol: eol === '\r\n' ? 'crlf' : 'lf',
      changed,
      title,
      chapterCount: chapters.length,
      firstChapter,
      lastChapter,
      missingChapters,
      duplicateChapters,
      anomalies,
    },
  };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  const resolvedInput = path.resolve(args.inputFile);
  if (!fs.existsSync(resolvedInput)) {
    console.error(`Vstupný súbor neexistuje: ${resolvedInput}`);
    process.exit(1);
  }

  const raw = fs.readFileSync(resolvedInput, 'utf8');
  const { normalized, stats } = normalizeText(raw);

  const targetOutput = args.dryRun || args.check
    ? null
    : path.resolve(args.outputFile || resolvedInput);

  let written = false;
  if (targetOutput) {
    const shouldWrite = args.outputFile
      ? !fs.existsSync(targetOutput) || fs.readFileSync(targetOutput, 'utf8') !== normalized
      : stats.changed;

    if (shouldWrite) {
      fs.mkdirSync(path.dirname(targetOutput), { recursive: true });
      fs.writeFileSync(targetOutput, normalized, 'utf8');
      written = true;
    }
  }

  const report = {
    inputPath: resolvedInput,
    outputPath: targetOutput,
    ...stats,
    written,
  };

  process.stdout.write(JSON.stringify(report, null, 2) + '\n');

  if (args.check && stats.changed) {
    process.exit(1);
  }
}

main();
