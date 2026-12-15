/**
 * A sleep never asks anyone anything (plan hafiza-yeni-yon D11, D21; criterion 14). Every row of the
 * plan's owner-questions table moved: the approval step is gone (on by default), agents are not told
 * to offer or demand a sleep, held closes and held rules become one fixed-id alert, the thesis gap and
 * the sync pause and the link heal are alerts, and "[ASK THE USER]" is gone from the skill.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SLEEP_AGENT_PROMPT, buildAutoSleepPreamble } from '../../src/lib/sleep-prompt.js';
import { MEMORY_WRITE_LINE } from '../../src/lib/agent-guidance.js';
import { remainingChecklist } from '../../src/cli/commands/sleep.js';
import { heldRuleIds } from '../../src/lib/sleep-learns.js';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf-8');

const AGENT = read('agents/sleep-coordinator.md');
// hafiza-yeni-yon W2 fix: the coordinator never leaves an ask-the-user marker either.
const SKILL = read('skill/SKILL.md');
const SLEEP_MD = read('skill/references/sleep.md');
const SLEEP_CLI = read('src/cli/commands/sleep.ts');

/** Phrases that put a question to the owner. */
const ASKING = [/\[ASK THE USER\]/, /Want me to run it\?/, /waits for his word/i, /Waiting for his word/, /owner's call\)/, /run \/dream-sync to reconcile/, /for a person to run/];

describe('the coordinator never asks', () => {
  it('its prompt forbids questions and routes a person\'s decision to an alert line', () => {
    expect(AGENT).toContain('## No questions, ever');
    expect(AGENT).toContain('--alert "');
    expect(AGENT).toContain('--agent-alert "');
    expect(AGENT).toMatch(/Never close an open alert yourself/);
    for (const re of ASKING) expect(AGENT).not.toMatch(re);
  });

  it('declares its skill and stays under 6,000 tokens', () => {
    expect(AGENT).toMatch(/^skills:\n {2}- dreamcontext-agent-core$/m);
    expect(AGENT).toContain('## Skills always loaded');
    expect(AGENT).toMatch(/^model: claude-opus-5$/m);
    expect(AGENT).toMatch(/^effort: medium$/m);
    expect(AGENT.length / 4).toBeLessThanOrEqual(6_000);
  });

  it('logs a task only on a status or criterion change (D14)', () => {
    expect(AGENT).toMatch(/only when a status changes or a criterion is added or ticked/);
    expect(AGENT).toMatch(/never when the session's own handoff already logged/);
  });
});

describe('every surface that starts a sleep says so', () => {
  it('the Sleep button and background prompt', () => {
    expect(SLEEP_AGENT_PROMPT).toContain('never ask a question');
    expect(buildAutoSleepPreamble([])).toContain('Never ask a question');
  });

  it('the checklist sleep start prints', () => {
    const text = remainingChecklist().join('\n');
    expect(text).toContain('Never ask the owner anything');
    expect(text).toContain('--checked');
  });
});

describe('the owner-questions table, row by row', () => {
  it('auto-sleep needs no approval: no fingerprint read or write in the CLI', () => {
    expect(SLEEP_CLI).not.toContain('currentAutoSleepFingerprint');
    expect(SLEEP_CLI).not.toContain('approvedFingerprint');
    expect(read('src/server/routes/sleep.ts')).not.toContain('approvedFingerprint');
  });

  it('the skill and the sleep reference tell no agent to offer or demand a sleep', () => {
    for (const text of [SKILL, SLEEP_MD]) {
      for (const re of ASKING) expect(text).not.toMatch(re);
      expect(text).not.toContain('CONSOLIDATION REQUIRED');
    }
    expect(SKILL).toContain('Never offer, recommend or demand a sleep');
  });

  it('rules waiting for his word: no line asks, and the ids are held in one alert', () => {
    // The source of the list says nothing that waits for a yes (sleep-learns.ts), and sleep done
    // reads the held ids straight from the rule store for the one alert.
    const learns = read('src/lib/sleep-learns.ts');
    expect(learns).not.toMatch(/Waiting for his word:/);
    expect(learns).not.toContain('proposed (waits for his word)');
    expect(learns).toContain('proposed (held in one alert for the owner)');
    expect(SLEEP_CLI).toContain('heldRules: heldRuleIds(root)');
    expect(heldRuleIds('/nonexistent/_dream_context', { home: '/nonexistent-home' })).toEqual([]);
  });

  it('held closes, held rules, check findings and the sync pause are alert families placed by one planner in the CLI', () => {
    expect(SLEEP_CLI).toContain('HELD_CLOSES_ALERT_ID');
    expect(SLEEP_CLI).toContain('HELD_RULES_ALERT_ID');
    expect(SLEEP_CLI).toContain('BRAIN_SYNC_ALERT_ID');
    expect(SLEEP_CLI).toContain('planSleepAlert');
    expect(SLEEP_CLI).not.toContain('one occasion, one alert');
    expect(SLEEP_CLI).toContain('alertAddressee');
    expect(SLEEP_CLI).not.toContain('run /dream-sync to reconcile');
  });

  it('a required custom field is filled from evidence or left empty with an alert', () => {
    expect(SKILL).toContain('stays empty and becomes an alert for the owner');
    expect(AGENT).toContain('A required custom field you cannot fill from evidence stays empty and becomes an alert line.');
  });
});

describe('the skill renders the live write line (C6)', () => {
  it('SKILL.md carries MEMORY_WRITE_LINE verbatim, once', () => {
    expect(SKILL.split(MEMORY_WRITE_LINE).length - 1).toBe(1);
  });
});
