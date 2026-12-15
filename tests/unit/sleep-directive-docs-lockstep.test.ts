/**
 * Docs-in-lockstep for how sleep is described. Plan hafiza-yeni-yon D8/D11 (Lane S):
 * the Must Sleep tier headers and their debt tables are gone from the docs; sleep runs
 * on its own when the sleep score reaches the trigger (100 by default, bands at 40%,
 * 67% and 100%) and an agent never offers, recommends or demands one. Spawned sessions
 * still carry no debt, and the deep cycle still starts at the deep-authority line.
 * Mirror-with-drift-test pattern: the code is the source of truth.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MUST_SLEEP_TIER_HEADERS } from '../../src/cli/commands/hook.js';
import { DEFAULT_SLEEP_THRESHOLDS } from '../../src/lib/sleep-consolidation.js';
import { DEFAULT_SLEEP_TRIGGER } from '../../src/lib/setup-config.js';
import { sleepBands } from '../../src/lib/auto-sleep.js';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string): string => readFileSync(join(repo, p), 'utf-8');

const DOCS = ['skill/SKILL.md', 'skill/references/sleep.md'] as const;

describe('sleep docs stay in lockstep with the score model', () => {
  const t = DEFAULT_SLEEP_THRESHOLDS;

  it('the default trigger is 100 with bands at 40 and 67', () => {
    expect(DEFAULT_SLEEP_TRIGGER).toBe(100);
    const b = sleepBands(DEFAULT_SLEEP_TRIGGER);
    expect(b.drowsy).toBe(40);
    expect(b.sleepy).toBe(67);
    expect(b.mustSleep).toBe(100);
  });

  for (const doc of DOCS) {
    describe(doc, () => {
      const text = read(doc);

      it.each(Object.entries(MUST_SLEEP_TIER_HEADERS))('no longer prints the %s tier header', (_tier, header) => {
        expect(text, `${doc} still names ${header}`).not.toContain(header);
      });

      it('carries no debt tier table rows', () => {
        expect(text).not.toContain(`| ${t.mustSleep}–${t.deepAuthority - 1} |`);
        expect(text).not.toContain(`| ${t.cooldownOverride}+ |`);
        expect(text).not.toContain(`| ${t.mustSleep}+ |`);
      });

      it('states the spawned-session rule', () => {
        expect(text).toMatch(/Spawned sessions carry no debt/);
        expect(text).toContain('`spawn` marker');
      });
    });
  }

  it('SKILL.md names the default trigger and never asks for a sleep', () => {
    const text = read('skill/SKILL.md');
    expect(text).toContain(`${DEFAULT_SLEEP_TRIGGER} by default`);
    expect(text).toContain('Never offer, recommend or demand a sleep');
  });

  it('sleep.md places the deep cycle at the deep-authority line, not the stale 45', () => {
    const text = read('skill/references/sleep.md');
    expect(text).toContain(`starts at debt **${t.deepAuthority}**`);
    expect(text).not.toContain('starts at debt **45**');
  });
});
