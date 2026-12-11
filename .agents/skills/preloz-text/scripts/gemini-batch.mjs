import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseBookText,
  deriveOutputPath,
  cleanPreambleTranslation,
  assembleTranslatedBook,
} from './parser.mjs';
import { loadSystemInstruction, buildBatchUnits } from './prompt-builder.mjs';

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
 * Odvodí cestu k stavovému JSON súboru pre daný vstupný súbor.
 * @param {string} inputPath
 * @returns {string}
 */
export function getStateFilePath(inputPath) {
  const resolved = path.resolve(inputPath);
  let rel = path.relative(WORKSPACE_ROOT, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    rel = resolved.replace(/[:\\\/]+/g, '__');
  }
  const slug = rel.replace(/[\\\/]+/g, '__').replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(STATE_DIR, `${slug}.json`);
}

/**
 * Rozlíši, či argument ukazuje na stavový .json súbor alebo priamo na vstupný .txt súbor.
 * @param {string} fileOrStatePath
 * @returns {string}
 */
export function resolveStatePath(fileOrStatePath) {
  const resolved = path.resolve(fileOrStatePath);
  if (resolved.toLowerCase().endsWith('.json')) {
    return resolved;
  }
  return getStateFilePath(resolved);
}

/**
 * Načíta stav dávky zo stavového JSON súboru.
 * @param {string} fileOrStatePath
 * @returns {{ statePath: string, state: Object }}
 */
export function loadJobState(fileOrStatePath) {
  const statePath = resolveStatePath(fileOrStatePath);
  if (!fs.existsSync(statePath)) {
    throw new Error(`Stavový súbor dávky neexistuje: ${statePath}. Najprv spusti príkaz "submit".`);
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
 * Pripraví a odošle prekladovú dávku (po jednotlivých kapitolách) do Gemini Batch API.
 * @param {Object} params
 * @param {string} params.inputPath
 * @param {string | null} [params.outputPath]
 * @param {string | null} [params.model]
 * @param {boolean} [params.dryRun]
 * @returns {Promise<Object>}
 */
export async function submitBatchJob({ inputPath, outputPath = null, model = null, dryRun = false }) {
  const resolvedInput = path.resolve(inputPath);
  if (!fs.existsSync(resolvedInput)) {
    throw new Error(`Vstupný súbor neexistuje: ${resolvedInput}`);
  }

  const raw = fs.readFileSync(resolvedInput, 'utf8');
  const parsed = parseBookText(raw);
  if (parsed.chapters.length === 0) {
    throw new Error(`V súbore ${resolvedInput} sa nenašli žiadne kapitoly v tvare [N].`);
  }

  const units = buildBatchUnits(parsed);
  const systemInstruction = loadSystemInstruction();
  const config = loadGeminiConfig(path.dirname(resolvedInput));
  const effectiveModel = model || config.model;
  const resolvedOutput = deriveOutputPath(resolvedInput, outputPath);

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
        temperature: unit.temperature ?? 0.1,
      },
    },
    metadata: {
      key: unit.key,
    },
  }));

  const displayName = `caesar-${path.basename(resolvedInput, path.extname(resolvedInput))}-${Date.now()}`;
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
      inputPath: resolvedInput,
      outputPath: resolvedOutput,
      eol: parsed.eol === '\r\n' ? 'crlf' : 'lf',
      title: parsed.title,
      preambleParagraphsCount: parsed.preambleParagraphs.length,
      chapterCount: parsed.chapters.length,
      requestCount: units.length,
      payloadBytes: Buffer.byteLength(JSON.stringify(payload), 'utf8'),
      sampleKeys: units.slice(0, 6).map((u) => u.key),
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
  const statePath = getStateFilePath(resolvedInput);

  const state = {
    batchId,
    status: 'submitted',
    remoteState,
    model: effectiveModel,
    displayName,
    inputPath: resolvedInput,
    outputPath: resolvedOutput,
    eol: parsed.eol === '\r\n' ? 'crlf' : 'lf',
    title: parsed.title,
    chapterCount: parsed.chapters.length,
    requestCount: units.length,
    units: units.map((u) => ({
      key: u.key,
      kind: u.kind,
      marker: u.marker,
    })),
    submittedAt,
    lastCheckedAt: null,
    completedAt: null,
    translatedCount: 0,
    failedKeys: [],
  };

  saveJobState(statePath, state);

  return {
    success: true,
    batchId,
    stateFile: statePath,
    remoteState,
    model: effectiveModel,
    inputPath: resolvedInput,
    outputPath: resolvedOutput,
    chapterCount: parsed.chapters.length,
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

  const config = loadGeminiConfig(path.dirname(state.inputPath || process.cwd()));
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
    inputPath: state.inputPath,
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
 * Skontroluje stav bežiacej dávky v Gemini Batch API.
 * @param {string} fileOrStatePath
 * @returns {Promise<Object>}
 */
export async function checkBatchJobStatus(fileOrStatePath) {
  const { statusInfo } = await fetchBatchStatusInternal(fileOrStatePath);
  return statusInfo;
}

/**
 * Stiahne hotové preklady z Gemini Batch API a uloží ich do cieľového súboru sk-<originál>.txt.
 * @param {string} fileOrStatePath
 * @returns {Promise<Object>}
 */
export async function collectBatchJob(fileOrStatePath) {
  const { statusInfo, rawData, state, statePath, apiKey } = await fetchBatchStatusInternal(fileOrStatePath);

  if (statusInfo.isRunning) {
    return {
      success: false,
      code: 'RUNNING',
      state: statusInfo.state,
      batchId: state.batchId,
      outputPath: state.outputPath,
      stats: statusInfo.stats,
      message: `Dávka ${state.batchId} ešte stále beží (${statusInfo.state}).`,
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
  let preambleText = '';
  const translatedMap = new Map();
  const failedKeys = [];
  let translatedCount = 0;

  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    const respItem = respByKey.get(unit.key) || responses[i];

    try {
      const rawText = extractTextFromResponseItem(respItem);
      if (unit.kind === 'preamble') {
        preambleText = cleanPreambleTranslation(rawText);
      } else {
        translatedMap.set(unit.key, rawText);
      }
      translatedCount++;
    } catch (err) {
      failedKeys.push({ key: unit.key, marker: unit.marker, error: err.message });
    }
  }

  let eol = state.eol === 'lf' ? '\n' : '\r\n';
  let chapters = units
    .filter((u) => u.kind === 'chapter')
    .map((u) => ({ key: u.key, marker: u.marker }));

  if (state.inputPath && fs.existsSync(state.inputPath)) {
    const parsedSource = parseBookText(fs.readFileSync(state.inputPath, 'utf8'));
    eol = parsedSource.eol;
    if (parsedSource.chapters.length > 0) {
      chapters = parsedSource.chapters;
    }
  }

  const assembled = assembleTranslatedBook({
    eol,
    preambleText,
    chapters,
    translatedMap,
  });

  fs.mkdirSync(path.dirname(state.outputPath), { recursive: true });
  fs.writeFileSync(state.outputPath, assembled, 'utf8');

  state.status = failedKeys.length === 0 ? 'completed' : 'completed_with_errors';
  state.completedAt = new Date().toISOString();
  state.translatedCount = translatedCount;
  state.failedKeys = failedKeys;
  saveJobState(statePath, state);

  return {
    success: true,
    batchId: state.batchId,
    inputPath: state.inputPath,
    outputPath: state.outputPath,
    stateFile: statePath,
    chapterCount: chapters.length,
    requestCount: units.length,
    translatedCount,
    failedCount: failedKeys.length,
    failedKeys,
    completedAt: state.completedAt,
  };
}
