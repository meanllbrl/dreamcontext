/**
 * The recall worker's wire (plan hafiza-sureci C1). The dashboard server keeps the query models
 * (e5, voyage-4-nano), the native image library (sharp) and the warm recall data in a child
 * process that exits after a quiet spell, so the operating system takes every page and mapping
 * back (macOS keeps freed malloc pages and loaded library code resident inside a live process).
 * Parent and worker talk over the fork IPC channel only: no port, no new trust boundary.
 */

/** Every operation the worker runs; anything else is `unknown_op` and nothing runs. */
export const RECALL_WORKER_OPS = [
  'shortlist',
  'promptRecall',
  'queryRecall',
  'search',
  'teamFit',
  'embedQuery',
  'embedPassages',
  'nanoEmbedQuery',
  'modelDownload',
  'indexBuild',
  'compressImage',
] as const;

export type RecallWorkerOp = (typeof RECALL_WORKER_OPS)[number];

/**
 * The ops the worker answers one at a time, in arrival order (a hook's or the UI's short query). Run
 * side by side they share one event loop and the model threads, so a burst of eight finishes all at
 * once, every one past its caller's deadline; in a line the early ones answer in time.
 */
export const QUEUED_RECALL_OPS: ReadonlySet<RecallWorkerOp> = new Set<RecallWorkerOp>([
  'shortlist', 'promptRecall', 'queryRecall', 'search', 'teamFit', 'embedQuery', 'nanoEmbedQuery',
]);

export function isRecallWorkerOp(op: unknown): op is RecallWorkerOp {
  return typeof op === 'string' && (RECALL_WORKER_OPS as readonly string[]).includes(op);
}

export type RecallWorkerErrorCode =
  | 'unknown_op'
  | 'bad_args'
  | 'op_failed'
  | 'worker_exited'
  | 'worker_unavailable'
  | 'timeout';

/** Parent to worker. */
export type ToWorker =
  | { t: 'call'; id: number; op: RecallWorkerOp; args: unknown; notAfter?: number }
  | { t: 'shutdown' };

/** Worker to parent. */
export type FromWorker =
  | { t: 'ready'; pid: number; buildId: string | null }
  | { t: 'result'; id: number; ok: true; value: unknown }
  | { t: 'result'; id: number; ok: false; code: RecallWorkerErrorCode; message: string }
  | { t: 'progress'; id: number; value: unknown };

/**
 * The build this bundle came from: tsup stamps one random value into every entry of a build
 * (tsup.config.ts), so a parent and a worker from different builds can tell (an npm update
 * replaced the worker file under a running server). Null when running unbundled (vitest).
 */
export function recallWorkerBuildId(): string | null {
  return process.env.DREAMCONTEXT_BUILD_ID ?? null;
}

/**
 * An error's class and system code, never its text: a message can quote a document, a prompt, a
 * key or a path, and this one crosses into the server's log and an HTTP body.
 */
export function describeWorkerFailure(err: unknown): string {
  if (!(err instanceof Error)) return 'unexpected error';
  const code = (err as NodeJS.ErrnoException).code;
  return `${err.name}${typeof code === 'string' ? ` (${code})` : ''}`;
}
