import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { blobIdOf, exchangeBoards } from '../../src/lib/git-sync/board-exchange.js';
import { cleanUp, ctx, fakeGit, git, noNetwork, read, remote, sync, twoMacs, write } from '../setup/two-macs.js';

/** The board exchange starts no git process per file (C8): one per board was the call that hung a sync for days. */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

const board = (i: number): string => `_dream_context/whiteboards/b${i}/b${i}.excalidraw.md`;

describe('the board exchange', { timeout: 60_000 }, () => {
  it('the id it computes is git\'s own, in both object formats', async () => {
    const m = await twoMacs();
    for (const bytes of [Buffer.from(''), Buffer.from('é\r\n\0x'), Buffer.alloc(300_000, 7)]) {
      write(m.a, 'blob.bin', bytes);
      expect(blobIdOf(bytes)).toBe(git(m.a, 'hash-object', '--no-filters', 'blob.bin').trim());
    }
    expect(blobIdOf(Buffer.from(''), 'sha256')).toBe('473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813');
  });

  it('120 boards, 40 changed on each side: every one travels, with at most 20 git processes', async () => {
    const m = await twoMacs(Object.fromEntries(Array.from({ length: 120 }, (_, i) => [board(i), `# board ${i}\n`])));
    for (let i = 0; i < 40; i++) write(m.a, board(i), `# board ${i}, A\n`);
    expect((await sync(m.a)).action).toBe('pushed');
    for (let i = 40; i < 80; i++) write(m.b, board(i), `# board ${i}, B\n`);
    write(m.b, '_dream_context/whiteboards/new/new.excalidraw.md', '# new board, B\n');
    const head = git(m.b, 'rev-parse', 'HEAD');

    const calls = join(m.b, '..', 'calls');
    const fake = fakeGit(`echo "$sub" >> "${calls}"`);
    fake.on();
    let r;
    try {
      r = await exchangeBoards({ gitCwd: m.b, contextRoot: ctx(m.b), prefix: '_dream_context/', remote: 'origin', branch: 'main', network: async (fn) => fn(process.env) });
    } finally { fake.off(); }
    expect(r).toMatchObject({ received: 40, sent: 41, waiting: 0 });
    expect(existsSync(calls)).toBe(true);
    const started = readFileSync(calls, 'utf-8').trim().split('\n');
    expect(started.length, started.join(' ')).toBeLessThanOrEqual(20);
    for (const i of [0, 39]) expect(read(m.b, board(i))).toBe(`# board ${i}, A\n`);
    for (const i of [40, 79]) expect(remote(m, board(i))).toBe(`# board ${i}, B\n`);
    expect(remote(m, '_dream_context/whiteboards/new/new.excalidraw.md')).toBe('# new board, B\n');
    expect(git(m.b, 'rev-parse', 'HEAD')).toBe(head);
  });
});
