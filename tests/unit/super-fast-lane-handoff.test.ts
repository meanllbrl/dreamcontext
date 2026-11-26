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

  it('the second-run refusal says the same', () => {
    const budget = join(mkdtempSync(join(tmpdir(), 'ff-')), 'b.json');
    const scope = fastBrowserScope('/w/x', 'a'.repeat(40));
    recordStart(budget, scope, 'browser', FAST_BROWSER_TARGET, Date.now());
    expect(refusal(readBudget(budget), scope, 'browser', FAST_BROWSER_TARGET, Date.now(), lane(true))).toContain(FAST_REFUSED_NEXT);
  });

  it('the child is told on its first prompt', () => {
    expect(childFacts('/nonexistent', undefined, 'fast')).toMatch(/ask your Super for the full lane/);
  });

  const base = { mode: 'develop', worktree: 'dreamcontext', laneIntent: 'fast' };
  it.each([
    'Fix the label and attach before/after screenshots',
    'Başlığı düzelt, önce/sonra ekran görüntüsü ekle',
    'Run /verify on the change',
    'drive it with playwright',
  ])('a fast job whose brief asks for browser proof starts full: %s', (prompt) => {
    const r = parseJob({ ...base, prompt });
    expect('job' in r && r.job.laneIntent).toBe('full');
  });

  it('a plain one-screenshot fast job stays fast', () => {
    const r = parseJob({ ...base, prompt: 'Change the button copy and take one screenshot' });
    expect('job' in r && r.job.laneIntent).toBe('fast');
  });

  it('an explicit full stays full', () => {
    const r = parseJob({ ...base, laneIntent: 'full', prompt: 'x' });
    expect('job' in r && r.job.laneIntent).toBe('full');
  });
});
