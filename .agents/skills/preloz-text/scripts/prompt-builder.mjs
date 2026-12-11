import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const INSTRUCTION_FILE = path.resolve(__dirname, '../resources/la-sk-translator.md');

/**
 * Načíta systémové inštrukcie pre preklad z latinčiny do slovenčiny.
 * @returns {string}
 */
export function loadSystemInstruction() {
  if (!fs.existsSync(INSTRUCTION_FILE)) {
    throw new Error(`Chýba súbor so systémovými inštrukciami: ${INSTRUCTION_FILE}`);
  }
  return fs.readFileSync(INSTRUCTION_FILE, 'utf8').trim();
}

/**
 * Vytvorí zoznam prekladových úloh pre Batch API (úvod/nadpis + jednotlivé kapitoly s okolitým kontextom).
 * @param {{
 *   title: string | null,
 *   preambleParagraphs: string[],
 *   chapters: Array<{ index: number, marker: string, key: string, text: string }>
 * }} parsedBook
 * @returns {Array<{ key: string, kind: 'preamble' | 'chapter', marker: string | null, userPrompt: string, temperature: number }>}
 */
export function buildBatchUnits(parsedBook) {
  const { title, preambleParagraphs, chapters } = parsedBook;
  const units = [];

  if (title || preambleParagraphs.length > 0) {
    const preambleParts = [];
    if (title) {
      preambleParts.push(`# ${title}`);
    }
    for (const para of preambleParagraphs) {
      preambleParts.push(para);
    }

    let prompt = `Prelož do slovenčiny úvodné údaje knihy (hlavný nadpis${preambleParagraphs.length > 0 ? ' a úvodný predhovor/podnadpis' : ''}) podľa systémových inštrukcií.\n\n`;
    prompt += `[ÚVOD A NADPIS KNIHY NA PREKLAD]:\n${preambleParts.join('\n\n')}\n\n`;

    if (chapters.length > 0) {
      const ch1Snippet = `${chapters[0].marker}\n${chapters[0].text.slice(0, 400)}`;
      prompt += `[ZAČIATOK KAPITOLY ${chapters[0].marker} - neprekladaj, slúži len ako kontext]:\n${ch1Snippet}\n\n`;
    }

    prompt += `[INŠTRUKCIA PRE PREKLAD]:
- Vráť VÝHRADNE slovenský preklad nadpisu${preambleParagraphs.length > 0 ? ' a úvodného textu' : ''}.
- Prvý riadok nech začína znakom "# " nasledovaným slovenským nadpisom knihy.${preambleParagraphs.length > 0 ? '\n- Prípadné ďalšie odseky úvodu oddeľ jedným prázdnym riadkom.' : ''}
- Neprepisuj text kapitoly [1], nepridávaj poznámky ani kódové bloky.`;

    units.push({
      key: 'preamble',
      kind: 'preamble',
      marker: null,
      userPrompt: prompt,
      temperature: 0.1,
    });
  }

  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    const prev = i > 0 ? chapters[i - 1] : null;
    const next = i + 1 < chapters.length ? chapters[i + 1] : null;

    let prompt = `Prelož nasledujúcu kapitolu ${ch.marker} z latinčiny do slovenčiny podľa systémových inštrukcií.\n`;
    if (title) {
      prompt += `Kniha: ${title}\n`;
    }
    prompt += '\n';

    if (prev) {
      const prevFull = `${prev.marker}\n${prev.text}`;
      const prevContext = prevFull.length > 1000 ? `...${prevFull.slice(-1000)}` : prevFull;
      prompt += `[PREDCHÁDZAJÚCI KONTEXT (Kapitola ${prev.marker} - neprekladaj, slúži len na nadväznosť)]:\n${prevContext}\n\n`;
    } else if (preambleParagraphs.length > 0) {
      const preFull = preambleParagraphs.join('\n\n');
      const preContext = preFull.length > 800 ? `...${preFull.slice(-800)}` : preFull;
      prompt += `[PREDCHÁDZAJÚCI KONTEXT (Predhovor - neprekladaj, slúži len na nadväznosť)]:\n${preContext}\n\n`;
    }

    prompt += `[KAPITOLA ${ch.marker} NA PREKLAD]:\n${ch.marker}\n${ch.text}\n\n`;

    if (next) {
      const nextFull = `${next.marker}\n${next.text}`;
      const nextContext = nextFull.length > 500 ? `${nextFull.slice(0, 500)}...` : nextFull;
      prompt += `[NASLEDUJÚCI KONTEXT (Kapitola ${next.marker} - neprekladaj, slúži len pre orientáciu)]:\n${nextContext}\n\n`;
    }

    prompt += `[INŠTRUKCIA PRE PREKLAD]:
- Vráť VÝHRADNE slovenský preklad kapitoly ${ch.marker}.
- Začni značkou "${ch.marker}" na samostatnom riadku a hneď na ďalšom riadku uveď preložený text (bez prázdneho riadku medzi značkou a textom).
- Nikdy do výstupu nepridávaj text predchádzajúcej ani nasledujúcej kapitoly, poznámky ani kódové bloky.`;

    units.push({
      key: ch.key,
      kind: 'chapter',
      marker: ch.marker,
      userPrompt: prompt,
      temperature: 0.1,
    });
  }

  return units;
}
