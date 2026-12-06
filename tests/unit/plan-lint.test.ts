import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { writeFileSync } from 'node:fs';
import { lintWaveMap } from '../../src/lib/plan-lint.js';
import { planLink, planOpen, planPacket } from '../../src/cli/commands/plan.js';
import { planFilePath } from '../../src/lib/plan-store.js';
import { makePlanVault, makeReadyTask, writePlan, type PlanVault } from '../helpers/plan-vault.js';

const plan = (map: string, contracts = '- c'): string =>
  ['# P', '', '## Contracts', contracts, '', '## Wave map', map, '', '## Build notes', '- none'].join('\n');

describe('lintWaveMap', () => {
  it('names a whole-screen gate tied to every wave (Tilki W8 lines), not one run once at the end', () => {
    const tilki = [
      '- Eşitlik kapısı (`tests/visual/flag-off-gate.spec.ts`, bugün 21/21 durum) her dalga sonunda 0 piksel fark verir.',
      '- After each wave: e2e suite, 390 px screenshots and a reviewer pass.',
    ].join('\n');
    const out = lintWaveMap(['# P', '', '## Acceptance criteria', tilki].join('\n'));
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^Per-wave gate: .*run ONCE, at the end of the build/);
    expect(lintWaveMap('# P\n\n## Criteria\n- The pixel gate runs once at the end of the build, never per wave.\n- Each wave closes on tsc and its tests.\n')).toEqual([]);
  });

  it('is silent for a clean one-lane-per-file map, and for a plan with no wave map', () => {
    expect(lintWaveMap('# P\n\n## Decisions\n- x\n')).toEqual([]);
    const map = [
      '| Wave | After | Lanes and files |',
      '|---|---|---|',
      '| **W1 Core** | none | **L1 lib:** `src/lib/a.ts`, `src/lib/b.ts`. **L2 cli:** `src/cli/c.ts` |',
      '| **W2 Docs** | W1 | **L1 docs:** `src/lib/a.ts`, `README.md` |',
    ].join('\n');
    expect(lintWaveMap(plan(map, '- `src/lib/a.ts` holds it'))).toEqual([]);
  });

  it('names a file claimed by two lanes of one wave (also by path suffix), not across waves', () => {
    const map = [
      '| **W1 Core** | none | **L1 rust:** `desktop/src-tauri/src/lib.rs` **L2 ci:** `src-tauri/src/lib.rs`, `x.sh` |',
      '| **W2 Next** | W1 | **L1 a:** `x.sh` |',
    ].join('\n');
    const out = lintWaveMap(plan(map));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^W1: `desktop\/src-tauri\/src\/lib\.rs` is in lane L1 and lane L2/);
  });

  it('names a file the Contracts or criteria cite that no lane owns, ignoring tmp/assets paths and versions', () => {
    const map = '| **W1** | none | **L1 a:** `src/lib/a.ts` |';
    const out = lintWaveMap(plan(map, '- `src/lib/a.ts` ok, `src/lib/orphan.ts` and `tmp/plans/x.md` and `0.41.17` too'));
    expect(out).toEqual(['`src/lib/orphan.ts` is named in Contracts or criteria but no lane of the wave map owns it.']);
  });

  it('reads a bullet wave map with no lane markers as one lane per wave', () => {
    expect(lintWaveMap(plan('EXECUTION: lead\n- W1 `src/lib/a.ts`\n- W2 `src/lib/a.ts`'))).toEqual([]);
  });

  it('reads the Files lines under a wave label, not only the label line (no false "no lane owns")', () => {
    const map = [
      'EXECUTION: lead.',
      '',
      '**W1 (REVIEWED; contracts C1-C3)**: the window and its list.',
      '- Files:',
      '  - `dashboard/src/lib/openAgents.ts`, `src/server/routes/ui-settings.ts` (one line)',
      '- Tests in lane:',
      '  - `tests/unit/team-window.test.ts` (new)',
      '',
      '**W2 (after W1)**: docs.',
      '- Files: `README.md`',
    ].join('\n');
    const contracts = '- C1 lives in `dashboard/src/lib/openAgents.ts`; C9 in `src/server/routes/ui-settings.ts`; `src/lib/orphan.ts` too';
    expect(lintWaveMap(plan(map, contracts))).toEqual(['`src/lib/orphan.ts` is named in Contracts or criteria but no lane of the wave map owns it.']);
  });

  it('lanes marked on the lines under a wave label still clash within the wave, never across the next wave', () => {
    const map = [
      '**W1**',
      '- **L1 lib:** `src/lib/a.ts`',
      '- **L2 cli:** `src/cli/c.ts`, `src/lib/a.ts`',
      '**W2**',
      '- **L1 docs:** `src/cli/c.ts`',
    ].join('\n');
    expect(lintWaveMap(plan(map))).toEqual(['W1: `src/lib/a.ts` is in lane L1 and lane L2: one lane per file (merge the lanes or move the file).']);
  });

  it('reads a map titled `## Waves`', () => {
    const text = ['# P', '', '## Contracts', '- `src/lib/orphan.ts`', '', '## Waves', '- W1 `src/lib/a.ts`'].join('\n');
    expect(lintWaveMap(text)).toEqual(['`src/lib/orphan.ts` is named in Contracts or criteria but no lane of the wave map owns it.']);
  });

  it('caps the output', () => {
    const files = Array.from({ length: 12 }, (_, i) => `\`src/f${i}.ts\``);
    const map = `| **W1** | none | **L1 a:** ${files.join(' ')} **L2 b:** ${files.join(' ')} |`;
    const out = lintWaveMap(plan(map));
    expect(out).toHaveLength(9);
    expect(out[8]).toBe('(+4 more)');
  });
});

describe('plan packet and link', () => {
  let v: PlanVault;
  beforeEach(() => { v = makePlanVault(); });
  afterEach(() => v.cleanup());

  it('packet returns the lint, writes it into the packet, and stays silent on a clean plan', async () => {
    const slug = await makeReadyTask(v, 'Lint task');
    await planOpen(v.deps, 'lp', { task: slug, goal: 'Ship it', lenses: 'critic,edge-cases' });
    writePlan(v, 'lp', 1);
    const clean = await planPacket(v.deps, 'lp', 'critic');
    expect(clean.lint).toEqual([]);
    expect(clean.text).not.toMatch(/Wave map lint/);
  });

  it('a lane clash shows in the packet text and the returned lint', async () => {
    const slug = await makeReadyTask(v, 'Lint task 2');
    await planOpen(v.deps, 'lq', { task: slug, goal: 'Ship it', lenses: 'critic,edge-cases' });
    writePlan(v, 'lq', 1);
    writeFileSync(planFilePath(v.root, 'lq'), plan('| **W1** | none | **L1 a:** `src/a.ts` **L2 b:** `src/a.ts` |'));
    const r = await planPacket(v.deps, 'lq', 'critic');
    expect(r.lint).toHaveLength(1);
    expect(r.text).toMatch(/## Wave map lint[\s\S]*- W1: `src\/a\.ts` is in lane L1 and lane L2/);
  });

  it('a refused link tells the Super the bypass is an owner card', async () => {
    const slug = await makeReadyTask(v, 'Lint task 3');
    await planOpen(v.deps, 'lr', { task: slug, goal: 'Ship it', lenses: 'critic,edge-cases' });
    writePlan(v, 'lr', 1);
    await planPacket(v.deps, 'lr', 'critic');
    await expect(planLink(v.deps, 'lr')).rejects.toThrow(/owner's call, never the Super's: ask him as an owner card/);
  });
});
