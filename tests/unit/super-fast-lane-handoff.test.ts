import { describe, it, expect } from 'vitest';
import { parseJob } from '../../src/lib/super/jobs.js';
import { FAST_REFUSED_NEXT, FAST_BROWSER_TARGET, fastBrowserScope, readBudget, recordStart, refusal } from '../../src/lib/run-budget.js';
import { childFacts } from '../../src/server/routes/super.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lane = (visible: boolean) => ({ lane: 'fast' as const, reason: '3 lines', lines: 3, visible, customScripts: [] });

describe('a fast child never hands a refused browser step to the owner', () => {
  it('the refusal tells the child to ask its Super for --full, never to send a run card', () => {
    const budget = join(mkdtempSync(join(tmpdir(), 'ff-')), 'b.json');
    const msg = refusal(readBudget(budget), fastBrowserScope('/w/x', 'a'.repeat(40)), 'browser', FAST_BROWSER_TARGET, Date.now(), lane(false))!;
    expect(msg).toContain(FAST_REFUSED_NEXT);
    expect(msg).toMatch(/super update <you> --full/);
    expect(msg).toMatch(/do NOT send him a run card/);
  });

  it('the third-run refusal says the same', () => {
    const budget = join(mkdtempSync(join(tmpdir(), 'ff-')), 'b.json');
    const scope = fastBrowserScope('/w/x', 'a'.repeat(40));
    recordStart(budget, scope, 'browser', FAST_BROWSER_TARGET, Date.now());
    recordStart(budget, scope, 'browser', FAST_BROWSER_TARGET, Date.now());
    expect(refusal(readBudget(budget), scope, 'browser', FAST_BROWSER_TARGET, Date.now(), lane(true))).toContain(FAST_REFUSED_NEXT);
  });

  it('the child is told on its first prompt', () => {
    expect(childFacts('/nonexistent', undefined, 'fast')).toMatch(/ask your Super for the full lane/);
  });

  it('a fast job stays fast whatever its prompt says: no silent lane change', () => {
    const r = parseJob({ mode: 'develop', worktree: 'dreamcontext', laneIntent: 'fast', prompt: 'Rename the Video tab, show before/after screenshots' });
    expect('job' in r && r.job.laneIntent).toBe('fast');
  });
});
