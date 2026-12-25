import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTaskHead, readTaskHeads, resetTaskHeadsForTests } from '../../src/lib/task-heads.js';
import { WARM_SLICE, warmTaskHeads } from '../../src/server/warm-task-heads.js';
import { aged } from '../helpers/aged.js';

// Load gate, release 0.50.8: the first agents list after a boot read every task file in one pass.
let root: string;
let ctx: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dc-warm-heads-'));
  ctx = join(root, '_dream_context');
  mkdirSync(join(ctx, 'state'), { recursive: true });
  resetTaskHeadsForTests();
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('warmTaskHeads', () => {
  it('gives the thread back between slices, shares one run, and leaves every head as the scan reads it', async () => {
    const n = WARM_SLICE * 4;
    for (let i = 0; i < n; i += 1) writeFileSync(join(ctx, 'state', `task-${i}.md`), `---\nname: Task ${i}\nagent: scout\n---\nbody\n`);
    aged(join(ctx, 'state'));
    let turns = 0;
    let on = true;
    const tick = () => { if (on) { turns += 1; setImmediate(tick); } };
    setImmediate(tick);
    const run = warmTaskHeads(ctx);
    expect(warmTaskHeads(ctx)).toBe(run);
    await run;
    on = false;
    expect(turns).toBeGreaterThanOrEqual(3);
    const warmed = readTaskHead(ctx, 'task-0.md');
    const heads = readTaskHeads(ctx);
    expect(heads).toHaveLength(n);
    expect(heads.find((h) => h.slug === 'task-0')).toBe(warmed);
  });

  it('a file written after the warm is read fresh, and a brain without state/ is no error', async () => {
    writeFileSync(join(ctx, 'state', 'alpha.md'), '---\nname: Alpha\nagent: scout\n---\n');
    await warmTaskHeads(ctx);
    writeFileSync(join(ctx, 'state', 'alpha.md'), '---\nname: Alpha\nagent: another\n---\n');
    expect(readTaskHeads(ctx)[0]?.data.agent).toBe('another');
    await expect(warmTaskHeads(join(root, 'missing'))).resolves.toBeUndefined();
  });
});
