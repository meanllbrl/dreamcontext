/**
 * The recall worker's entry (plan hafiza-sureci): built as its own bundle, dist/recall-worker.js
 * (tsup.config.ts), and forked by the dashboard server on the first recall call
 * (src/server/recall-worker/client.ts). It holds the query models, sharp and the warm recall data;
 * the server shuts it down after a quiet spell and the system takes all of that memory back.
 *
 * The models and sharp load only through dynamic import(), at the first call that needs them: the
 * packaged app ships dist/ without node_modules, so a static import would kill the worker before
 * `ready`.
 */

// The server went away (any way at all, even SIGKILL): never outlive it.
process.on('disconnect', () => { process.exit(0); });

import '../../lib/frontmatter-cache.js';
import { describeWorkerFailure, isRecallWorkerOp, recallWorkerBuildId, type FromWorker, type ToWorker } from './protocol.js';
import { OpError, runRecallOp } from './ops.js';

function post(msg: FromWorker): void {
  if (!process.connected) return;
  try { process.send?.(msg); } catch { /* the channel closed: the disconnect handler ends us */ }
}

process.on('message', (raw: ToWorker) => {
  if (!raw || typeof raw !== 'object') return;
  if (raw.t === 'shutdown') { process.exit(0); }
  if (raw.t !== 'call' || typeof raw.id !== 'number') return;
  const { id, op, args } = raw;
  if (!isRecallWorkerOp(op)) {
    post({ t: 'result', id, ok: false, code: 'unknown_op', message: 'unknown op' });
    return;
  }
  void runRecallOp(op, args, { progress: (value) => { post({ t: 'progress', id, value }); } }).then(
    (value) => { post({ t: 'result', id, ok: true, value }); },
    (err: unknown) => {
      if (err instanceof OpError) post({ t: 'result', id, ok: false, code: err.code, message: err.code === 'bad_args' ? err.message : describeWorkerFailure(err) });
      else post({ t: 'result', id, ok: false, code: 'op_failed', message: describeWorkerFailure(err) });
    },
  );
});

post({ t: 'ready', pid: process.pid, buildId: recallWorkerBuildId() });
