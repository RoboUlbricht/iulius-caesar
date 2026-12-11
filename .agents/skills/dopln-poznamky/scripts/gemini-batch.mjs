import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveBookFiles,
  parseBookText,
  pairBookChapters,
  parseNotesBlockResponse,
  assembleNotesBook,
} from './parser.mjs';
import { loadNotesSystemInstruction, buildNotesBatchUnits } from './prompt-builder.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SKILL_DIR = path.resolve(__dirname, '..');
const STATE_DIR = path.join(SKILL_DIR, '.state');
const WORKSPACE_ROOT = path.resolve(SKILL_DIR, '../../..');
const DEFAULT_MODEL = 'gemini-3.8-flash';

/**
 * Vyhľadá súbor .env smerom nahor od počiatočného adresára a v koreni projektu.
 * @param {string} [startDir]
 * @returns {string | null}
 */
function findEnvFile(startDir = process.cwd()) {
  const candidates = [];
  let dir = path.resolve(startDir);
  while (true) {
    candidates.push(path.join(dir, '.env'));
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const rootEnv = path.join(WORKSPACE_ROOT, '.env');
  if (!candidates.includes(rootEnv)) {
    candidates.push(rootEnv);
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

/**
 * Načíta GEMINI_API_KEY a MODEL z process.env alebo zo súboru .env.
 * @param {string} [startDir]
 * @returns {{ apiKey: string | null, model: string, envFile: string | null }}
 */
export function loadGeminiConfig(startDir = process.cwd()) {
  let apiKey = process.env.GEMINI_API_KEY ? process.env.GEMINI_API_KEY.trim() : null;
  let model = process.env.MODEL ? process.env.MODEL.trim() : null;

  const envFile = findEnvFile(startDir);
  if (envFile) {
    const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;

      const keyMatch = line.match(/^GEMINI_API_KEY\s*=\s*(.*)$/);
      if (keyMatch && !apiKey) {
        apiKey = keyMatch[1].replace(/^["']|["']$/g, '').trim();
        continue;
      }

      const modelMatch = line.match(/^MODEL\s*=\s*(.*)$/);
      if (modelMatch && !model) {
        model = modelMatch[1].replace(/^["']|["']$/g, '').trim();
      }
    }
  }

  return {
    apiKey: apiKey || null,
    model: model || DEFAULT_MODEL,
    envFile,
  };
}

/**
 * Odvodí cestu k stavovému JSON súboru podľa latinského originálu knihy.
 * @param {string} latinPath
 * @returns {string}
 */
export function getStateFilePath(latinPath) {
  const resolved = path.resolve(latinPath);
  let rel = path.relative(WORKSPACE_ROOT, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    rel = resolved.replace(/[:\\\/]+/g, '__');
  }
  const slug = rel.replace(/[\\\/]+/g, '__').replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(STATE_DIR, `${slug}.json`);
}

/**
 * Rozlíši, či argument ukazuje na stavový .json súbor alebo na niektorý zo súborov knihy.
 * @param {string} fileOrStatePath
 * @returns {string}
 */
export function resolveStatePath(fileOrStatePath) {
  const resolved = path.resolve(fileOrStatePath);
  if (resolved.toLowerCase().endsWith('.json')) {
    return resolved;
  }
  const { latinPath } = resolveBookFiles(resolved);
  return getStateFilePath(latinPath);
}

/**
 * Načíta stav dávky zo stavového JSON súboru.
 * @param {string} fileOrStatePath
 * @returns {{ statePath: string, state: Object }}
 */
export function loadJobState(fileOrStatePath) {
  const statePath = resolveStatePath(fileOrStatePath);
  if (!fs.existsSync(statePath)) {
    throw new Error(`Stavový súbor dávky poznámok neexistuje: ${statePath}. Najprv spusti príkaz "submit".`);
  }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  return { statePath, state };
}

/**
 * Uloží stav dávky do stavového JSON súboru (bez akýchkoľvek tajných kľúčov).
 * @param {string} statePath
 * @param {Object} state
 */
export function saveJobState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

/**
 * Extrahuje čistý text odpovede z jedného prvku Batch API (ignoruje thinking časti).
 * @param {Object} respItem
 * @returns {string}
 */
export function extractTextFromResponseItem(respItem) {
  if (!respItem) {
    throw new Error('Chýba položka odpovede.');
  }
  if (respItem.error) {
    throw new Error(respItem.error.message || JSON.stringify(respItem.error));
  }

  const candidate = respItem.response?.candidates?.[0];
  const parts = candidate?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    const reason = candidate?.finishReason ? ` (finishReason: ${candidate.finishReason})` : '';
    throw new Error(`Prázdna odpoveď od modelu${reason}.`);
  }

  const text = parts
    .filter((part) => !part.thought && typeof part.text === 'string')
    .map((part) => part.text)
    .join('');

  if (!text.trim()) {
    throw new Error('Model vrátil iba prázdny text alebo interné uvažovanie.');
  }

  return text;
}

/**
 * Pripraví a odošle dávku na generovanie podrobných poznámok do Gemini Batch API.
 * @param {Object} params
 * @param {string} params.inputPath
 * @param {string | null} [params.outputPath]
 * @param {string | null} [params.model]
 * @param {number} [params.blockSize=10]
 * @param {boolean} [params.dryRun=false]
 * @returns {Promise<Object>}
 */
export async function submitNotesBatchJob({
  inputPath,
  outputPath = null,
  model = null,
  blockSize = 10,
  dryRun = false,
}) {
  const { latinPath, slovakPath, outputPath: resolvedOutput, baseName } = resolveBookFiles(
    inputPath,
    outputPath
  );

  if (!fs.existsSync(latinPath)) {
    throw new Error(`Latinský originál neexistuje: ${latinPath}`);
  }
  if (!fs.existsSync(slovakPath)) {
    throw new Error(
      `Slovenský preklad neexistuje: ${slovakPath}. Najprv knihu prelož cez skill preloz-text.`
    );
  }

  const latinParsed = parseBookText(fs.readFileSync(latinPath, 'utf8'));
  const slovakParsed = parseBookText(fs.readFileSync(slovakPath, 'utf8'));

  if (latinParsed.chapters.length === 0) {
    throw new Error(`V súbore ${latinPath} sa nenašli žiadne kapitoly v tvare [N].`);
  }

  const paired = pairBookChapters(latinParsed, slovakParsed);
  const units = buildNotesBatchUnits(paired, { blockSize });
  const systemInstruction = loadNotesSystemInstruction();
  const config = loadGeminiConfig(path.dirname(latinPath));
  const effectiveModel = model || config.model;

  const requests = units.map((unit) => ({
    request: {
      contents: [
        {
          role: 'user',
          parts: [{ text: unit.userPrompt }],
        },
      ],
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
      generationConfig: {
        temperature: unit.temperature ?? 0.2,
      },
    },
    metadata: {
      key: unit.key,
    },
  }));

  const displayName = `caesar-notes-${path.basename(baseName, path.extname(baseName))}-${Date.now()}`;
  const payload = {
    batch: {
      displayName,
      inputConfig: {
        requests: {
          requests,
        },
      },
    },
  };

  if (dryRun) {
    return {
      dryRun: true,
      apiKeyPresent: Boolean(config.apiKey),
      model: effectiveModel,
      latinPath,
      slovakPath,
      outputPath: resolvedOutput,
      eol: paired.eol === '\r\n' ? 'crlf' : 'lf',
      latinTitle: paired.latinTitle,
      slovakTitle: paired.slovakTitle,
      chapterCount: paired.chapters.length,
      missingInSlovak: paired.missingInSlovak,
      missingInLatin: paired.missingInLatin,
      blockSize: Math.max(1, Number(blockSize) || 10),
      requestCount: units.length,
      payloadBytes: Buffer.byteLength(JSON.stringify(payload), 'utf8'),
      blocks: units.map((u) => ({
        key: u.key,
        firstMarker: u.markers[0],
        lastMarker: u.markers[u.markers.length - 1],
        count: u.markers.length,
      })),
    };
  }

  if (!config.apiKey) {
    throw new Error('Chýba GEMINI_API_KEY v súbore .env ani v premenných prostredia.');
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${effectiveModel}:batchGenerateContent?key=${config.apiKey}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errBody = await response.text();
    throw new Error(`Gemini Batch API HTTP ${response.status}: ${errBody}`);
  }

  const resData = await response.json();
  const batchId = resData.name;
  if (!batchId) {
    throw new Error('Gemini Batch API nevrátilo identifikátor dávky (name).');
  }

  const remoteState = resData.metadata?.state || resData.state || 'BATCH_STATE_PENDING';
  const submittedAt = new Date().toISOString();
  const statePath = getStateFilePath(latinPath);

  const state = {
    batchId,
    status: 'submitted',
    remoteState,
    model: effectiveModel,
    displayName,
    latinPath,
    slovakPath,
    outputPath: resolvedOutput,
    eol: paired.eol === '\r\n' ? 'crlf' : 'lf',
    fallbackTitle: paired.slovakTitle || paired.latinTitle,
    chapterCount: paired.chapters.length,
    orderedMarkers: paired.chapters.map((c) => c.marker),
    blockSize: Math.max(1, Number(blockSize) || 10),
    requestCount: units.length,
    units: units.map((u) => ({
      key: u.key,
      blockIndex: u.blockIndex,
      isFirstBlock: u.isFirstBlock,
      markers: u.markers,
    })),
    submittedAt,
    lastCheckedAt: null,
    completedAt: null,
    failedKeys: [],
  };

  saveJobState(statePath, state);

  return {
    success: true,
    batchId,
    stateFile: statePath,
    remoteState,
    model: effectiveModel,
    latinPath,
    slovakPath,
    outputPath: resolvedOutput,
    chapterCount: paired.chapters.length,
    requestCount: units.length,
    submittedAt,
  };
}

/**
 * Interné dotiahnutie stavu dávky vrátane surovej odpovede API.
 * @param {string} fileOrStatePath
 */
async function fetchBatchStatusInternal(fileOrStatePath) {
  const { statePath, state } = loadJobState(fileOrStatePath);
  if (!state.batchId) {
    throw new Error(`V stavovom súbore ${statePath} chýba batchId.`);
  }

  const config = loadGeminiConfig(path.dirname(state.latinPath || process.cwd()));
  if (!config.apiKey) {
    throw new Error('Chýba GEMINI_API_KEY v súbore .env ani v premenných prostredia.');
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/${state.batchId}?key=${config.apiKey}`;
  const response = await fetch(url);
  if (!response.ok) {
    const errBody = await response.text();
    throw new Error(`Gemini Batch API HTTP ${response.status}: ${errBody}`);
  }

  const rawData = await response.json();
  const meta = rawData.metadata || {};
  const remoteState =
    meta.state ||
    rawData.state ||
    (rawData.done ? (rawData.error ? 'BATCH_STATE_FAILED' : 'BATCH_STATE_SUCCEEDED') : 'BATCH_STATE_RUNNING');

  const isSuccess = remoteState === 'BATCH_STATE_SUCCEEDED';
  const isFailed =
    remoteState === 'BATCH_STATE_FAILED' ||
    remoteState === 'BATCH_STATE_CANCELLED' ||
    remoteState === 'BATCH_STATE_EXPIRED';
  const isRunning = !isSuccess && !isFailed;
  const isDone = isSuccess || isFailed;

  state.remoteState = remoteState;
  state.lastCheckedAt = new Date().toISOString();
  saveJobState(statePath, state);

  const statusInfo = {
    success: true,
    batchId: state.batchId,
    stateFile: statePath,
    latinPath: state.latinPath,
    slovakPath: state.slovakPath,
    outputPath: state.outputPath,
    state: remoteState,
    isDone,
    isSuccess,
    isFailed,
    isRunning,
    stats: meta.batchStats || null,
    model: meta.model || state.model,
    createTime: meta.createTime || null,
    updateTime: meta.updateTime || null,
    error: rawData.error || null,
  };

  return { statusInfo, rawData, state, statePath, apiKey: config.apiKey };
}

/**
 * Skontroluje stav bežiacej dávky poznámok v Gemini Batch API.
 * @param {string} fileOrStatePath
 * @returns {Promise<Object>}
 */
export async function checkNotesBatchJobStatus(fileOrStatePath) {
  const { statusInfo } = await fetchBatchStatusInternal(fileOrStatePath);
  return statusInfo;
}

/**
 * Stiahne hotové poznámky z Gemini Batch API a uloží ich do pozn-<originál>.txt.
 * @param {string} fileOrStatePath
 * @returns {Promise<Object>}
 */
export async function collectNotesBatchJob(fileOrStatePath) {
  const { statusInfo, rawData, state, statePath, apiKey } = await fetchBatchStatusInternal(fileOrStatePath);

  if (statusInfo.isRunning) {
    return {
      success: false,
      code: 'RUNNING',
      state: statusInfo.state,
      batchId: state.batchId,
      outputPath: state.outputPath,
      stats: statusInfo.stats,
      message: `Dávka poznámok ${state.batchId} ešte stále beží (${statusInfo.state}).`,
    };
  }

  if (!statusInfo.isSuccess) {
    state.status = 'failed';
    saveJobState(statePath, state);
    return {
      success: false,
      code: 'FAILED',
      state: statusInfo.state,
      batchId: state.batchId,
      error: statusInfo.error || `Dávka skončila v stave ${statusInfo.state}.`,
    };
  }

  const meta = rawData.metadata || {};
  let responses = [];
  const inlinedObj =
    meta.output?.inlinedResponses ||
    rawData.response?.inlinedResponses ||
    rawData.output?.inlinedResponses;

  if (Array.isArray(inlinedObj)) {
    responses = inlinedObj;
  } else if (inlinedObj && Array.isArray(inlinedObj.inlinedResponses)) {
    responses = inlinedObj.inlinedResponses;
  } else {
    const responsesFile =
      meta.output?.responsesFile ||
      rawData.response?.responsesFile ||
      rawData.output?.responsesFile;

    if (responsesFile) {
      const fileUrl = `https://generativelanguage.googleapis.com/v1beta/${responsesFile}?key=${apiKey}&alt=media`;
      const fileRes = await fetch(fileUrl);
      if (!fileRes.ok) {
        const errText = await fileRes.text();
        throw new Error(`Nepodarilo sa stiahnuť výstupný súbor dávky (${fileRes.status}): ${errText}`);
      }
      const fileText = await fileRes.text();
      responses = fileText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    }
  }

  if (responses.length === 0) {
    throw new Error('Dávka je v stave BATCH_STATE_SUCCEEDED, ale nevrátila žiadne odpovede.');
  }

  const respByKey = new Map();
  for (const item of responses) {
    const k = item?.metadata?.key || item?.key;
    if (k) {
      respByKey.set(k, item);
    }
  }

  const units = state.units || [];
  const blockResults = [];
  const failedKeys = [];

  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    const respItem = respByKey.get(unit.key) || responses[i];

    try {
      const rawText = extractTextFromResponseItem(respItem);
      blockResults.push(parseNotesBlockResponse(rawText, unit.isFirstBlock));
    } catch (err) {
      failedKeys.push({ key: unit.key, markers: unit.markers, error: err.message });
    }
  }

  const eol = state.eol === 'lf' ? '\n' : '\r\n';
  const orderedMarkers =
    state.orderedMarkers && state.orderedMarkers.length > 0
      ? state.orderedMarkers
      : units.flatMap((u) => u.markers || []);

  const assembled = assembleNotesBook({
    eol,
    fallbackTitle: state.fallbackTitle,
    blockResults,
    orderedMarkers,
  });

  fs.mkdirSync(path.dirname(state.outputPath), { recursive: true });
  fs.writeFileSync(state.outputPath, assembled.text, 'utf8');

  state.status =
    failedKeys.length === 0 && assembled.missingMarkers.length === 0
      ? 'completed'
      : 'completed_with_errors';
  state.completedAt = new Date().toISOString();
  state.failedKeys = failedKeys;
  saveJobState(statePath, state);

  return {
    success: true,
    batchId: state.batchId,
    latinPath: state.latinPath,
    slovakPath: state.slovakPath,
    outputPath: state.outputPath,
    stateFile: statePath,
    chapterCount: orderedMarkers.length,
    chapterNotesCount: assembled.chapterNotesCount,
    missingMarkers: assembled.missingMarkers,
    duplicateHeadwordsCount: assembled.duplicateHeadwords.length,
    duplicateHeadwords: assembled.duplicateHeadwords,
    failedCount: failedKeys.length,
    failedKeys,
    completedAt: state.completedAt,
  };
}
