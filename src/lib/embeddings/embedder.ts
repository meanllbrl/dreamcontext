import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { LEAN_SESSION_OPTIONS, compactUnigramTrie, mappedModelFileName } from './lean-model.js';
import { E5_MODEL_FILES, checkModelFiles, damagedModelMessage, removeBadModelFiles } from './model-files.js';
import { recordModelBroken, recordModelOk } from './health.js';

/**
 * Local embedding model wrapper — pure Node, offline after first download,
 * zero daemons. Loads @huggingface/transformers (ONNX/WASM) via dynamic
 * import(): it is an optionalDependency (native onnxruntime binaries, same
 * treatment as node-pty), so recall degrades gracefully to BM25-only when it
 * is not installed.
 *
 * Model: multilingual-e5-small — 384-dim, ~113 MB quantized (q8), best
 * TR/EN quality-per-MB (spike-validated 2026-07-07: no token_type_ids error,
 * ~1s cached cold-start, ~22 ms warm single embed, ~3 ms/doc batched).
 *
 * E5 contract: queries are prefixed `query: `, documents `passage: ` — the
 * model was trained with these markers and retrieval quality drops without them.
 */
export const EMBED_MODEL = process.env.DREAMCONTEXT_EMBED_MODEL ?? 'Xenova/multilingual-e5-small';
export const EMBED_DIMS = 384;

/** Where the model files are cached — survives npm reinstalls (the library
 *  default is node_modules/.cache, wiped on install). Read from HOME at every call, never once at
 *  import: a constant captured with the real HOME is how a test that faked HOME afterwards wrote
 *  its stub model into the developer's real ~/.dreamcontext/models (2026-12-07). */
export function embedModelCacheDir(): string {
  return join(homedir(), '.dreamcontext', 'models');
}

/** The e5 model's own folder inside the cache. */
export function embedModelDir(): string {
  return join(embedModelCacheDir(), EMBED_MODEL);
}

/** Batch size for passage embedding — spike showed ~3 ms/doc at 16. */
const BATCH_SIZE = 16;

type Extractor = (
  texts: string | string[],
  opts: { pooling: 'mean'; normalize: boolean },
) => Promise<{ data: Float32Array; dims: number[] }>;

let extractorPromise: Promise<Extractor | null> | null = null;
/** When this process's model load failed, and the model files' mtime it saw then (the retry below). */
let failedLoad: { at: number; mtime: number } | null = null;
/** A long-lived process (the recall worker) retries a failed load this long after it, or when the files change. */
export const MODEL_LOAD_RETRY_MS = 10 * 60_000;

function modelFilesMtime(): number {
  let max = 0;
  for (const f of E5_MODEL_FILES) {
    try { max = Math.max(max, statSync(join(embedModelDir(), f.file)).mtimeMs); } catch { /* missing */ }
  }
  return max;
}

/** Test seam (AC2a): make every embed throw at its extractor call, as the 4.3 tokenizer did. Never read from env. */
let faultForTest: 'embed' | null = null;
export function setEmbedderFaultForTest(fault: 'embed' | null): void {
  faultForTest = fault;
}

// ─── Model host (the dashboard server runs every model call in its recall worker) ───
//
// The server never loads a model or the native runtime itself: it installs a host at boot
// (src/server/index.ts, plan hafiza-sureci C3) and every inference and the download go to the
// worker process, which exits after a quiet spell and gives all of that memory back. The CLI, the
// hook and the worker itself install none and load the model in-process as before.

/** What the server's recall worker answers in place of the in-process model. */
export interface ModelHost {
  embedQuery(text: string): Promise<Float32Array | null>;
  embedPassages(texts: string[], onProgress?: (done: number, total: number) => void): Promise<Float32Array[] | null>;
  nanoEmbedQuery(text: string, home?: string): Promise<Float32Array | null>;
  /** Run the e5 download (or load) to its end, reporting the worker's status as it goes. */
  modelDownload(onProgress: (status: EmbedModelStatus) => void): Promise<EmbedModelStatus>;
}

let host: ModelHost | null = null;
/** The host's running download: its last status, or the error it ended with. */
const hostDownload: { running: boolean; last: EmbedModelStatus | null; error: string | null; errorCode: EmbedModelStatus['errorCode'] } = {
  running: false, last: null, error: null, errorCode: null,
};
let hostModelError: (() => string | null) | null = null;

/** Install (or with null remove) the host. `modelError` reads the worker's last model-load failure. */
export function setModelHost(h: ModelHost | null, modelError?: () => string | null): void {
  host = h;
  hostModelError = h ? modelError ?? null : null;
  hostDownload.running = false;
  hostDownload.last = null;
  hostDownload.error = null;
  hostDownload.errorCode = null;
}

/** The installed host, or null in a process that loads its own model. */
export function modelHost(): ModelHost | null {
  return host;
}

/** Thrown when a process with a host reaches the in-process model loader (plan C3 invariant). */
export function modelHostViolation(): Error {
  const err = new Error('model_host_violation: this process runs its models in the recall worker');
  err.name = 'ModelHostViolation';
  return err;
}

// ─── Model download / readiness status (drives the Settings "Hybrid" card) ────
//
// The model is a one-time ~113 MB download shared across every process via the
// cache dir above. The dashboard warms it explicitly (POST /api/embeddings/download)
// so a user who switches to Hybrid mode SEES the download instead of it silently
// happening — and later failing — on their next CLI prompt. This module is the
// single source of truth for that status; the route layer just serialises it.

export type EmbedModelState = 'not_downloaded' | 'downloading' | 'ready' | 'error';

export interface EmbedModelFileProgress {
  /** Filename being fetched (e.g. `onnx/model_quantized.onnx`). */
  file: string;
  /** transformers.js phase: 'initiate' | 'download' | 'progress' | 'done'. */
  status: string;
  loaded: number;
  total: number;
  /** 0–100 for this file. */
  progress: number;
}

export interface EmbedModelStatus {
  model: string;
  state: EmbedModelState;
  /** The model files are present on disk (usable offline). */
  downloaded: boolean;
  /** The @huggingface/transformers runtime is installed on this machine. */
  packageInstalled: boolean;
  /** 0–100 overall (byte-weighted across in-flight files). */
  progress: number;
  loadedBytes: number;
  totalBytes: number;
  files: EmbedModelFileProgress[];
  error: string | null;
  errorCode: 'package_missing' | 'download_failed' | null;
}

interface ModelStatusInternal {
  state: EmbedModelState;
  files: Map<string, EmbedModelFileProgress>;
  error?: string;
  errorCode?: 'package_missing' | 'download_failed';
  startedAt?: number;
  endedAt?: number;
}

const modelStatus: ModelStatusInternal = { state: 'not_downloaded', files: new Map() };

interface TfProgressEvent {
  status: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

/** Fold one transformers.js progress event into the per-file map. */
function recordProgress(p: TfProgressEvent): void {
  if (!p.file) return;
  const prev = modelStatus.files.get(p.file);
  modelStatus.files.set(p.file, {
    file: p.file,
    status: p.status,
    loaded: p.loaded ?? prev?.loaded ?? 0,
    total: p.total ?? prev?.total ?? 0,
    progress: p.status === 'done' ? 100 : (p.progress ?? prev?.progress ?? 0),
  });
}

let pkgInstalledCache: boolean | null = null;

/** True when @huggingface/transformers resolves on disk (cheap, cached). Resolves
 *  the BARE specifier — the package's `exports` map blocks the `/package.json`
 *  subpath (ERR_PACKAGE_PATH_NOT_EXPORTED), which would false-negative. */
export function isEmbedPackageInstalled(): boolean {
  if (pkgInstalledCache !== null) return pkgInstalledCache;
  try {
    createRequire(import.meta.url).resolve('@huggingface/transformers');
    pkgInstalledCache = true;
  } catch {
    pkgInstalledCache = false;
  }
  return pkgInstalledCache;
}

/**
 * True when the model files are cached on disk (a completed download). We check
 * the big ONNX weights plus the two small metadata files transformers.js writes
 * alongside them — all three present means the download finished, not a partial —
 * and each must pass a cheap integrity check (size, JSON parse): a damaged copy is
 * NOT downloaded, so recall never loads it and the status says so.
 */
export function isEmbedModelDownloaded(): boolean {
  return checkModelFiles(embedModelDir(), E5_MODEL_FILES).ok;
}

/** The damaged files of a complete-but-broken copy, or null when the copy is fine or not all there. */
function damagedEmbedFiles(): string[] | null {
  const c = checkModelFiles(embedModelDir(), E5_MODEL_FILES);
  return c.damaged ? c.bad : null;
}

/** Snapshot the model download/readiness status for the dashboard. */
export function getEmbedModelStatus(): EmbedModelStatus {
  const downloaded = isEmbedModelDownloaded();
  if (host !== null) return hostModelStatus(downloaded);
  const damaged = downloaded || modelStatus.state === 'downloading' ? null : damagedEmbedFiles();
  const files = [...modelStatus.files.values()];
  const totalBytes = files.reduce((s, f) => s + (f.total || 0), 0);
  const loadedBytes = files.reduce((s, f) => s + (f.loaded || 0), 0);

  // Precedence: an explicit failure is the most useful thing to show; otherwise a
  // model on disk is ready (a cache load is instant, so there's no download to
  // report); a live fetch with nothing on disk yet is 'downloading'; a complete but
  // damaged copy is an error the owner sees (its Retry downloads it again).
  let state: EmbedModelState;
  if (modelStatus.state === 'error') state = 'error';
  else if (downloaded) state = 'ready';
  else if (modelStatus.state === 'downloading') state = 'downloading';
  else if (damaged) state = 'error';
  else state = 'not_downloaded';

  const progress =
    state === 'ready' ? 100
    : totalBytes > 0 ? Math.min(99, Math.round((loadedBytes / totalBytes) * 100))
    : 0;

  return {
    model: EMBED_MODEL,
    state,
    downloaded,
    packageInstalled: isEmbedPackageInstalled(),
    progress,
    loadedBytes,
    totalBytes,
    files,
    error: modelStatus.error ?? (damaged ? damagedModelMessage(damaged) : null),
    errorCode: modelStatus.errorCode ?? (damaged ? 'download_failed' : null),
  };
}

/**
 * The status in a process with a host: the disk says ready or not, the host's running download
 * reports its own last status, and a failure (the download's, or the worker's last model load)
 * is shown so a card that reads `ready` while every call fails says why.
 */
function hostModelStatus(downloaded: boolean): EmbedModelStatus {
  if (hostDownload.running && hostDownload.last) return { ...hostDownload.last, downloaded };
  const loadError = hostModelError?.() ?? null;
  const damaged = downloaded || hostDownload.running ? null : damagedEmbedFiles();
  const state: EmbedModelState = hostDownload.error !== null ? 'error' : downloaded ? 'ready' : hostDownload.running ? 'downloading' : damaged ? 'error' : 'not_downloaded';
  return {
    model: EMBED_MODEL,
    state,
    downloaded,
    packageInstalled: isEmbedPackageInstalled(),
    progress: state === 'ready' ? 100 : 0,
    loadedBytes: 0,
    totalBytes: 0,
    files: [],
    error: hostDownload.error ?? (damaged ? damagedModelMessage(damaged) : loadError ? `The recall worker could not load the model (${loadError}).` : null),
    errorCode: hostDownload.errorCode ?? (damaged ? 'download_failed' : null),
  };
}

/**
 * Kick off (or resume) the model download and return the current status. Idempotent:
 * a ready or in-flight model is left untouched; a previous failure is reset so the
 * user can retry. The heavy work runs in the background via {@link getExtractor} —
 * the caller polls {@link getEmbedModelStatus} for progress.
 */
export function startEmbedModelDownload(): EmbedModelStatus {
  if (host !== null) {
    if (!hostDownload.running) {
      hostDownload.running = true;
      hostDownload.last = null;
      hostDownload.error = null;
      hostDownload.errorCode = null;
      host.modelDownload((s) => { hostDownload.last = s; }).then((final) => {
        hostDownload.last = final;
        if (final.state === 'error') { hostDownload.error = final.error; hostDownload.errorCode = final.errorCode; }
      }, () => {
        hostDownload.error = 'The recall worker stopped during the download.';
        hostDownload.errorCode = 'download_failed';
      }).finally(() => { hostDownload.running = false; });
    }
    return getEmbedModelStatus();
  }
  // A copy damaged on disk after this process loaded it is retried too: the Retry the card offers
  // must not answer with the same error until a restart.
  const damagedOnDisk = modelStatus.state === 'ready' && checkModelFiles(embedModelDir(), E5_MODEL_FILES).damaged;
  if (modelStatus.state === 'not_downloaded' || modelStatus.state === 'error' || damagedOnDisk) {
    // Fresh start or retry-after-error: clear the memoised (failed/unstarted)
    // promise so getExtractor re-attempts. Never disturb an in-flight load.
    extractorPromise = null;
    modelStatus.files.clear();
    modelStatus.error = undefined;
    modelStatus.errorCode = undefined;
    // A damaged copy would be served from the cache as is: drop its bad files so they are fetched again.
    removeBadModelFiles(embedModelDir(), E5_MODEL_FILES);
  }
  void getExtractor();
  return getEmbedModelStatus();
}

/**
 * Lazily load the feature-extraction pipeline. Returns null (never throws)
 * when @huggingface/transformers is unavailable — callers fall back to BM25.
 * Also records download/readiness status into {@link modelStatus} so the
 * dashboard can surface progress, failures, and the already-downloaded state.
 */
async function getExtractor(): Promise<Extractor | null> {
  if (host !== null) throw modelHostViolation();
  // A failed load is retried once the model files change (a repair, a new download) or after a quiet
  // spell, so a repair reaches a long-lived process without a restart. Never starts a download.
  if (failedLoad !== null && modelStatus.state === 'error' && isEmbedModelDownloaded()
    && (modelFilesMtime() !== failedLoad.mtime || Date.now() - failedLoad.at >= MODEL_LOAD_RETRY_MS)) {
    extractorPromise = null;
    failedLoad = null;
    modelStatus.error = undefined;
    modelStatus.errorCode = undefined;
  }
  if (extractorPromise === null) {
    modelStatus.state = 'downloading';
    modelStatus.startedAt = Date.now();
    modelStatus.endedAt = undefined;
    extractorPromise = (async () => {
      try {
        const tf = await import('@huggingface/transformers');
        tf.env.cacheDir = embedModelCacheDir();
        // Offline once the model is on disk: the hook and the index build must never touch
        // the network (a revalidation fetch is seconds in front of a prompt). Only a load with
        // the model ABSENT — the explicit download door, POST /api/embeddings/download — may
        // fetch. Set right before EVERY pipeline call because tf.env is process-global; this
        // pipeline is memoized per process, so a later download attempt re-sets it.
        const downloaded = isEmbedModelDownloaded();
        tf.env.allowRemoteModels = !downloaded;
        const load = (modelFileName: string | null) => tf.pipeline('feature-extraction', EMBED_MODEL, {
          dtype: 'q8',
          progress_callback: recordProgress,
          session_options: LEAN_SESSION_OPTIONS,
          ...(modelFileName ? { model_file_name: modelFileName } : {}),
        });
        // The weights mapped from the downloaded file instead of copied (lean-model.ts); any failure loads it as is.
        const mapped = downloaded ? mappedModelFileName(embedModelDir()) : null;
        const pipe = mapped
          ? await load(mapped).catch((err: unknown) => {
            if (process.env.DREAMCONTEXT_DEBUG) console.error('[embed] mapped model did not load, loading the download as it is:', err instanceof Error ? err.message : err);
            return load(null);
          })
          : await load(null);
        compactUnigramTrie((pipe as unknown as { tokenizer?: unknown }).tokenizer);
        recordModelOk('load');
        modelStatus.state = 'ready';
        modelStatus.endedAt = Date.now();
        return pipe as unknown as Extractor;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        modelStatus.state = 'error';
        modelStatus.error = msg;
        modelStatus.errorCode = /cannot find (module|package)|ERR_MODULE_NOT_FOUND/i.test(msg)
          ? 'package_missing'
          : 'download_failed';
        modelStatus.endedAt = Date.now();
        failedLoad = { at: Date.now(), mtime: modelFilesMtime() };
        // Health (C2): a damaged copy names its bad files; anything else, the load's own error.
        const damaged = damagedEmbedFiles();
        recordModelBroken('load', damaged ? damagedModelMessage(damaged) : msg);
        if (process.env.DREAMCONTEXT_DEBUG) {
          console.error(`[embed] model load failed: ${msg}`);
        }
        return null;
      }
    })();
  }
  return extractorPromise;
}

/**
 * Run one embed and record its health (C2): a throw is `broken` at its stage (then rethrown, exactly as
 * before), vectors of the model's width are `ok`. Only the in-process model reaches here: a host's
 * failure is the worker's to record.
 */
async function withExtractor<T extends Float32Array | Float32Array[]>(stage: 'query' | 'passage', fn: (e: Extractor) => Promise<T>): Promise<T | null> {
  const extractor = await getExtractor();
  if (extractor === null) return null;
  const run: Extractor = faultForTest === 'embed'
    ? async () => { throw new Error('Cannot read properties of undefined (test fault at tokenize)'); }
    : extractor;
  let out: T;
  try {
    out = await fn(run);
  } catch (err) {
    recordModelBroken(stage, err);
    throw err;
  }
  const first = Array.isArray(out) ? out[0] : out;
  if (first === undefined || first.length === EMBED_DIMS) recordModelOk(stage);
  else recordModelBroken(stage, `the model returned ${first.length}-dim vectors, not ${EMBED_DIMS}`);
  return out;
}

/** True when the embedding model can be loaded on this machine. */
export async function embeddingsAvailable(): Promise<boolean> {
  return (await getExtractor()) !== null;
}

/** The model reads at most this many tokens of a text; the rest is truncated away. */
const MODEL_MAX_TOKENS = 512;
/** Words kept for the model: every word is at least one token, so this many always fill its window. */
export const MODEL_HEAD_WORDS = 600;
if (MODEL_HEAD_WORDS <= MODEL_MAX_TOKENS) throw new Error('MODEL_HEAD_WORDS must exceed the model window');

/**
 * The part of a text the model can see. The tokenizer works on the WHOLE text before the model keeps
 * its first 512 tokens, and its cost grows faster than the length: an oversized chunk (one long
 * paragraph, a task changelog) of 40 KB took 44 s to embed and its first 600 words 1.1 s, with a
 * bit-identical vector (22 Nov, six chunks of 27-40 KB, max |diff| 0). Cut at the end of a word, so
 * the words before the cut tokenize exactly as they do inside the full text.
 */
export function modelHead(text: string): string {
  const re = /\S+/g;
  let n = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (++n === MODEL_HEAD_WORDS) return text.slice(0, m.index + m[0].length);
  }
  return text;
}

/**
 * Embed document passages (batched, `passage: ` prefix). Returns one
 * L2-normalized 384-dim vector per input, or null when the model is
 * unavailable. Output order matches input order.
 *
 * `onProgress(done, total)` (optional) fires after each batch so a long first
 * index build can report progress — additive, no effect on the returned vectors.
 */
export async function embedPassages(
  texts: string[],
  onProgress?: (done: number, total: number) => void,
): Promise<Float32Array[] | null> {
  if (host !== null) return host.embedPassages(texts, onProgress);
  return withExtractor('passage', async (extractor) => {
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE).map((t) => `passage: ${modelHead(t)}`);
      const res = await extractor(batch, { pooling: 'mean', normalize: true });
      const dims = res.dims[res.dims.length - 1];
      for (let j = 0; j < batch.length; j++) {
        out.push(res.data.slice(j * dims, (j + 1) * dims));
      }
      onProgress?.(Math.min(i + BATCH_SIZE, texts.length), texts.length);
    }
    return out;
  });
}

/** Embed a search query (`query: ` prefix). Null when the model is unavailable. */
export async function embedQuery(text: string): Promise<Float32Array | null> {
  if (host !== null) return host.embedQuery(text);
  return withExtractor('query', async (extractor) => {
    const res = await extractor(`query: ${modelHead(text)}`, { pooling: 'mean', normalize: true });
    return res.data.slice(0, res.dims[res.dims.length - 1]);
  });
}
