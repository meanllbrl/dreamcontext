/**
 * `doctor`'s e5 check (plan anlamca-arama-geri C2): the same classification the turn uses, never a
 * download. Missing or damaged model files with a usable index are `broken`; no model and no index is
 * `off`; otherwise the model loads and embeds a fixed Turkish/English paraphrase pair and an unrelated
 * sentence, and the paraphrase must score higher. The result is recorded like any other embed.
 */
import { buildCorpus } from '../recall.js';
import { spawnEmbeddingCatchUp } from '../sleep-cycle-tools.js';
import { EMBED_DIMS, EMBED_MODEL, embedModelDir, embedQuery } from './embedder.js';
import { clearVaultHealth, recordModelBroken, recordVaultOk, shortCause, type E5State } from './health.js';
import { E5_MODEL_FILES, checkModelFiles, damagedModelMessage } from './model-files.js';
import { embeddingBacklog, embeddingCacheUsable } from './store.js';

export interface E5Check {
  state: E5State;
  /** One line for the owner. */
  message: string;
  /** Docs the index does not cover yet (only when the model works and the vault has an index). */
  backlog?: number;
  /** A background catch-up refresh was started by this check. */
  catchUp?: boolean;
}

const PAIR = ['Toplantıyı yarın sabaha erteledik.', 'We moved the meeting to tomorrow morning.'] as const;
const UNRELATED = 'Kedi sıcak pencere pervazında uyuyor.';

function cos(a: Float32Array, b: Float32Array): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
}

export async function checkE5(contextRoot: string, o: { catchUp?: (contextRoot: string) => boolean } = {}): Promise<E5Check> {
  const files = checkModelFiles(embedModelDir(), E5_MODEL_FILES);
  const usable = embeddingCacheUsable(contextRoot);
  if (!usable) clearVaultHealth(contextRoot);
  if (!files.ok) {
    if (!usable) return { state: 'off', message: 'Semantic memory search is off (no model and no index in this vault).' };
    const cause = files.damaged ? damagedModelMessage(files.bad) : `The ${EMBED_MODEL} model files are missing.`;
    recordModelBroken('load', cause);
    return { state: 'broken', message: `${cause} This vault has a semantic index, so memory runs on keywords only. Download the model again (Settings, Hybrid), or remove _dream_context/.embeddings/e5 to turn semantic search off.` };
  }
  // No index here: nothing in this vault uses the model, so it is not loaded (seconds) for nothing.
  if (!usable) return { state: 'off', message: 'The semantic model is on disk; this vault has no semantic index, so memory uses keywords (hybrid recall builds one).' };
  let vs: Array<Float32Array | null>;
  try {
    vs = [];
    for (const t of [...PAIR, UNRELATED]) vs.push(await embedQuery(t));
  } catch (err) {
    return { state: 'broken', message: `The model is on disk but an embed fails: ${shortCause(err)}` };
  }
  const [a, b, c] = vs;
  if (!a || !b || !c) return { state: 'broken', message: 'The model is on disk but does not load (see dreamcontext doctor --json).' };
  if (a.length !== EMBED_DIMS || b.length !== EMBED_DIMS || c.length !== EMBED_DIMS) {
    const cause = `the model returned ${a.length}-dim vectors, not ${EMBED_DIMS}`;
    recordModelBroken('query', cause);
    return { state: 'broken', message: `Semantic search is broken: ${cause}.` };
  }
  if (cos(a, b) <= cos(a, c)) {
    const cause = 'a Turkish/English paraphrase does not score above an unrelated sentence';
    recordModelBroken('query', cause);
    return { state: 'broken', message: `Semantic search is broken: ${cause}.` };
  }
  recordVaultOk(contextRoot);
  const backlog = embeddingBacklog(contextRoot, buildCorpus(contextRoot));
  const catchUp = backlog > 0 ? (o.catchUp ?? spawnEmbeddingCatchUp)(contextRoot) : false;
  const tail = backlog === 0 ? 'the index is up to date.'
    : catchUp ? `${backlog} file(s) are not in the index yet; a background refresh started.`
    : `${backlog} file(s) are not in the index yet; a background refresh is already running.`;
  return { state: 'ok', message: `The semantic model works; ${tail}`, backlog, catchUp };
}
