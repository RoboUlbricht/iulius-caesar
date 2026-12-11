import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const INSTRUCTION_FILE = path.resolve(__dirname, '../resources/caesar-notes.md');

const STOP_WORDS = new Set([
  'Celá', 'Títo', 'Všetci', 'Takisto', 'Okrem', 'Keďže', 'Pretože', 'Medzi', 'Podľa',
  'Tento', 'Táto', 'Toto', 'Potom', 'Nato', 'Napokon', 'Kým', 'Hoci', 'Ak', 'Kde',
  'Však', 'Ale', 'Ani', 'Iba', 'Ešte', 'Veď', 'Takto', 'Vtedy', 'Tým', 'Preto',
  'Cum', 'Ubi', 'Sed', 'Nam', 'Quod', 'Quia', 'Itaque', 'His', 'Hac', 'Hoc',
  'Horum', 'Harum', 'Quibus', 'Quorum', 'Quarum', 'Quae', 'Qui', 'Tum', 'Interim',
  'Postero', 'Eodem', 'Interea', 'Neque', 'Tamen', 'Atque', 'Etiam', 'Sive',
]);

/**
 * Načíta systémové inštrukcie pre tvorbu historických a filologických poznámok.
 * @returns {string}
 */
export function loadNotesSystemInstruction() {
  if (!fs.existsSync(INSTRUCTION_FILE)) {
    throw new Error(`Chýba súbor so systémovými inštrukciami: ${INSTRUCTION_FILE}`);
  }
  return fs.readFileSync(INSTRUCTION_FILE, 'utf8').trim();
}

/**
 * Extrahuje stručný zoznam vlastných mien a kľúčových pojmov z predchádzajúcich kapitol,
 * aby nasledujúce bloky nekomentovali znova tie isté základné pojmy.
 * @param {Array<{ latinText: string, slovakText: string }>} priorChapters
 * @param {number} [limit=120]
 * @returns {string[]}
 */
export function extractPriorTerms(priorChapters, limit = 120) {
  const seen = new Map();
  const tokenRe = /\b\p{Lu}[\p{L}’'-]{3,}\b/gu;

  for (const ch of priorChapters) {
    const combined = `${ch.slovakText}\n${ch.latinText}`;
    const matches = combined.match(tokenRe) || [];
    for (const term of matches) {
      if (STOP_WORDS.has(term)) continue;
      const lower = term.toLowerCase();
      if (!seen.has(lower)) {
        seen.set(lower, term);
        if (seen.size >= limit) {
          return Array.from(seen.values());
        }
      }
    }
  }

  return Array.from(seen.values());
}

/**
 * Rozdelí spárované kapitoly knihy na bloky pre Gemini Batch API.
 * @param {{
 *   latinTitle: string | null,
 *   slovakTitle: string | null,
 *   latinPreamble: string[],
 *   slovakPreamble: string[],
 *   chapters: Array<{ index: number, marker: string, latinText: string, slovakText: string }>
 * }} pairedBook
 * @param {{ blockSize?: number }} [options]
 * @returns {Array<{
 *   key: string,
 *   blockIndex: number,
 *   isFirstBlock: boolean,
 *   markers: string[],
 *   userPrompt: string,
 *   temperature: number
 * }>}
 */
export function buildNotesBatchUnits(pairedBook, { blockSize = 10 } = {}) {
  const { latinTitle, slovakTitle, latinPreamble, slovakPreamble, chapters } = pairedBook;
  const effectiveBlockSize = Math.max(1, Number(blockSize) || 10);
  const units = [];

  for (let start = 0; start < chapters.length; start += effectiveBlockSize) {
    const slice = chapters.slice(start, start + effectiveBlockSize);
    const blockIndex = units.length + 1;
    const isFirstBlock = blockIndex === 1;
    const key = `block_${String(blockIndex).padStart(3, '0')}`;
    const markers = slice.map((c) => c.marker);

    let prompt = `Priprav podrobné historické, geografické, reáliové a filologické poznámky k nasledujúcemu úseku knihy podľa systémových inštrukcií.\n`;
    prompt += `Kniha (SK): ${slovakTitle || latinTitle || 'Caesar: Zápisky o vojne v Galii'}\n`;
    if (latinTitle) {
      prompt += `Kniha (LA): ${latinTitle}\n`;
    }
    prompt += `Rozsah tohto bloku: ${markers[0]} až ${markers[markers.length - 1]} (z celkového počtu ${chapters.length} kapitol v knihe).\n\n`;

    if (isFirstBlock && (latinPreamble.length > 0 || slovakPreamble.length > 0)) {
      prompt += `[ÚVODNÝ PREDHOVOR KNIHY]:\n`;
      if (slovakPreamble.length > 0) {
        prompt += `SLOVENSKY:\n${slovakPreamble.join('\n\n')}\n\n`;
      }
      if (latinPreamble.length > 0) {
        prompt += `LATINSKY:\n${latinPreamble.join('\n\n')}\n\n`;
      }
    }

    if (!isFirstBlock) {
      const priorTerms = extractPriorTerms(chapters.slice(0, start), 120);
      if (priorTerms.length > 0) {
        prompt += `[POJMY A MENÁ UŽ VYSKYTUJÚCE SA V PREDCHÁDZAJÚCICH KAPITOLÁCH (${chapters[0].marker}–${chapters[start - 1].marker}) – ZÁKLADNÉ DEFINÍCIE NEOPAKUJ, KOMENTUJ LEN NOVÉ ASPEKTY]:\n`;
        prompt += `${priorTerms.join(', ')}\n\n`;
      }
    }

    prompt += `[KAPITOLY NA SPRACOVANIE]:\n\n`;
    for (const ch of slice) {
      prompt += `=== ${ch.marker} ===\n`;
      prompt += `[LATINSKÝ ORIGINÁL]:\n${ch.latinText}\n\n`;
      prompt += `[SLOVENSKÝ PREKLAD]:\n${ch.slovakText || '(chýba slovenský preklad)'}\n\n`;
    }

    prompt += `[POŽADOVANÝ VÝSTUP]:\n`;
    if (isFirstBlock) {
      prompt += `- Začni nadpisom "# Poznámky: ${slovakTitle || latinTitle || 'Zápisky o vojne v Galii'}" a sekciou "## Rýchly kontext knihy" (2–4 stručné vety).\n`;
    } else {
      prompt += `- Neopakuj hlavný nadpis "# Poznámky:" ani sekciu "## Rýchly kontext knihy"; začni priamo značkou ${markers[0]}.\n`;
    }
    prompt += `- Vytvor poznámky postupne pre presne tieto kapitoly: ${markers.join(', ')}.\n`;
    prompt += `- Pod každú značku ${markers[0]}..${markers[markers.length - 1]} na samostatnom riadku uveď odrážky "- **Výraz z prekladu** (*lat. tvar*) – podrobné vecné vysvetlenie.".\n`;
    prompt += `- Vráť výhradne čistý Markdown bez kódových blokov.`;

    units.push({
      key,
      blockIndex,
      isFirstBlock,
      markers,
      userPrompt: prompt,
      temperature: 0.2,
    });
  }

  return units;
}
