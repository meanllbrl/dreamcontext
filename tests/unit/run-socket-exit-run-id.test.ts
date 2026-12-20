/**
 * A run card's socket ends with the exit frame, and that frame names the run it ended
 * (`runId`): the card then knows a record read a beat late that still shows that run as live is
 * its own finished run, not a new one to attach to (a fast command's second ticket, a 403).
 */
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { serveRunSocket } from '../../src/server/routes/run-terminal.js';
import type { Run } from '../../src/server/runs/registry.js';

class FakeWs extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  sent: Array<string | Buffer> = [];
  send(d: string | Buffer) { this.sent.push(d); }
  close() { this.readyState = 3; }
}

describe('the run socket\'s exit frame', () => {
  it('carries the exit code and the run id, for a run that ended before the socket was served too', async () => {
    const run = {
      runId: 'run-1234',
      replay: () => 'done\r\n',
      onOutput: () => () => undefined,
      // A run that already ended answers a late subscriber on the next microtask.
      onExit: (fn: (r: unknown, code: number | null) => void) => { queueMicrotask(() => fn({}, 0)); return () => undefined; },
    } as unknown as Run;
    const ws = new FakeWs();
    serveRunSocket(ws as never, run);
    await Promise.resolve();
    await Promise.resolve();
    const frames = ws.sent.filter((d): d is Buffer => Buffer.isBuffer(d)).map((b) => JSON.parse(b.toString('utf-8')));
    expect(frames).toEqual([{ type: 'exit', code: 0, runId: 'run-1234' }]);
    expect(ws.sent[0]).toBe('done\r\n');
  });
});
