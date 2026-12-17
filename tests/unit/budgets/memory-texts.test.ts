/**
 * Static gates of the memory texts (plan hafiza-talimat-uyku, Lane C, unit U3; D-I1..D-I4).
 *
 * Doc's unit: tokens = characters / 4. Every ceiling below is in characters (4 x the token gate).
 * The memory model is said once, in SKILL.md § Memory & Knowledge; every other surface points at it
 * in one line. The nothing-lost ledger (`eval/instructions-slim/ledger.memory-v5.json`) names where
 * each removed instruction went: kept at a file, enforced by v5 code, or obsolete by a decision.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { AGENTS_MD_BODY } from '../../../src/lib/install-agents-md.js';
import { RECALL_GUIDANCE } from '../../../src/lib/agent-guidance.js';
import { MEMORY_V2_SKILL_MARKER } from '../../../src/lib/memory-local-half.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
// The V2 sign line at the end of skill/SKILL.md (plan hafiza-v2-ayar D8) is a marker, not text an
// agent is taught: no size gate counts it.
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf-8').replace(`${MEMORY_V2_SKILL_MARKER}\n`, '');
const chars = (s: string): number => [...s].length;

/** A `## ` section from its heading to the next `## ` heading (its `###` subsections included). */
function section(text: string, heading: string): string {
  const start = text.indexOf(heading);
  expect(start, `${heading} not found`).toBeGreaterThan(-1);
  const end = text.indexOf('\n## ', start + heading.length);
  return text.slice(start, end < 0 ? undefined : end);
}

const SKILL = read('skill/SKILL.md');
const KR = read('skill/references/knowledge-and-recall.md');
const CORE = read('skill-agent-core/SKILL.md');
const CLAUDE = read('src/templates/CLAUDE.md');

const SKILL_MEMORY_SECTIONS = ['## What Is Already In Your Context', '## Sleep / Consolidation', '## Memory & Knowledge'];
const KR_MEMORY_SECTIONS = ['## Patterns (`knowledge/patterns/`)', '## Learned rules (`dreamcontext learn`)', '## Memory model'];

describe('static gates (chars / 4 = tokens)', () => {
  it('SKILL.md memory + sleep sections: at most 1,400 tokens', () => {
    const n = SKILL_MEMORY_SECTIONS.reduce((sum, h) => sum + chars(section(SKILL, h)), 0);
    expect(n).toBeLessThanOrEqual(1_470 * 4);
  });

  it('knowledge-and-recall.md memory sections: at most 1,250 tokens', () => {
    const n = KR_MEMORY_SECTIONS.reduce((sum, h) => sum + chars(section(KR, h)), 0);
    expect(n).toBeLessThanOrEqual(1_255 * 4);
  });

  // Whole files: at or under Doc's measure of the rules-layer build (lead's gate; the plan's
  // 9,000 / 1,250 need non-memory cuts, outside this plan).
  it.each([
    ['skill/SKILL.md', 12_386],
    // +70 (hafiza-yeni-yon Lane L, 2026-12-15): the live write door line, MEMORY_WRITE_LINE (267 chars).
    ['skill-agent-core/SKILL.md', 1_745],
    ['skill/references/knowledge-and-recall.md', 14_160],
  ])('%s stays at or under %i tokens', (file, tokens) => {
    expect(chars(read(file)) / 4).toBeLessThanOrEqual(tokens);
  });

  // At most their size at B1 (only memory lines change).
  it('CLAUDE.md template, AGENTS.md block and agent-guidance stay at or under their B1 size', () => {
    expect(chars(CLAUDE)).toBeLessThanOrEqual(7_632);
    // hafiza-yeni-yon Lane L (2026-12-15): MEMORY_WRITE_LINE lives in agent-guidance (+~420 with its
    // comment) and the AGENTS.md block renders it (+~175 for the import and the bullet).
    // hafiza-v2-ayar (2026-12-17): +~200 for the memoryVersion option and the V1/V2 pick: code, not text an agent reads.
    expect(chars(read('src/lib/install-agents-md.ts'))).toBeLessThanOrEqual(3_680);
    expect(chars(read('src/lib/agent-guidance.ts'))).toBeLessThanOrEqual(2_050);
  });
});

describe('one model, said once (D-I1)', () => {
  const model = section(SKILL, '## Memory & Knowledge');

  it('SKILL.md holds the five lines: record, CLI writes and places, guide, recall, untagged as before', () => {
    expect(model).toMatch(/^1\. A memory is a record: text, event `paths`/m);
    expect(model).toMatch(/^2\. The CLI writes it and places it in its layer behind the person gate/m);
    expect(model).toContain('`memory tag <id> --paths <path>`');
    expect(model).toMatch(/^3\. Before work on an area, `dreamcontext guide <path>`/m);
    expect(model).toMatch(/^4\. `dreamcontext memory recall "<query>"` stays the search/m);
    expect(model).toMatch(/^5\. An untagged record arrives as before/m);
  });

  it('every other surface points at the model in one line and names guide', () => {
    expect(KR).toContain('The model is the five lines in SKILL.md § Memory & Knowledge.');
    expect(CORE).toContain('the full model: the dreamcontext skill, § Memory & Knowledge');
    expect(CLAUDE).toContain('Memory is one model (the `dreamcontext` skill, § Memory & Knowledge)');
    expect(AGENTS_MD_BODY).toContain('Memory is one model:');
    for (const [name, text] of [['KR', KR], ['agent core', CORE], ['CLAUDE.md', CLAUDE], ['AGENTS.md', AGENTS_MD_BODY], ['RECALL_GUIDANCE', RECALL_GUIDANCE]] as const) {
      expect(text, name).toContain('dreamcontext guide <path>');
    }
  });

  it('every command the model names exists in the CLI', () => {
    const learn = read('src/cli/commands/learn.ts');
    const tag = read('src/cli/commands/memory-tag.ts');
    expect(learn).toContain(".option('--paths <paths...>'");
    expect(tag).toContain(".command('tag')");
    expect(tag).toContain(".option('--paths <paths...>'");
    expect(tag).toContain('file:<path>');
    expect(read('src/cli/commands/guide.ts')).toContain(".command('guide')");
  });

  it('Codex reads the model and no Claude-only tool in AGENTS.md', () => {
    expect(AGENTS_MD_BODY).toMatch(/design\/ engineering\/ writing\/ communication\/ presentation\//);
    for (const claudeOnly of ['Agent tool', 'Skill tool', 'dreamcontext-explore', '.claude/']) {
      expect(AGENTS_MD_BODY).not.toContain(claudeOnly);
    }
  });
});

describe('what goes (D-I2) and voice (D-I4)', () => {
  const memoryText = [
    ...SKILL_MEMORY_SECTIONS.map((h) => section(SKILL, h)),
    ...KR_MEMORY_SECTIONS.map((h) => section(KR, h)),
  ].join('\n');

  it('no shouting, star marks or per-turn ritual in the memory sections', () => {
    for (const s of ['★', '⛔', 'MANDATORY', 'honor them', 'you must do this correctly', 'Never silently finish']) {
      expect(memoryText, s).not.toContain(s);
    }
  });

  it('no routing rulebook the code enforces', () => {
    expect(memoryText).not.toContain('learned-rules.md');
    expect(memoryText).not.toMatch(/refused with the tree/);
    expect(memoryText).not.toMatch(/the default under `?communication\/`? and `?presentation\/`?/);
    expect(CLAUDE).not.toMatch(/the default under communication\/ and presentation\//);
    expect(AGENTS_MD_BODY).not.toMatch(/the default under communication\/ and presentation\//);
  });

  // hafiza-yeni-yon D10 (Lane S, 2026-12-15): the flow dispatches the one sleep coordinator; the
  // four-specialist roster line is gone from SKILL.md and src/templates/CLAUDE.md.
  it('the sleep section is the coordinator flow: no hand-built brief, no separate reflect step', () => {
    const sleep = section(SKILL, '## Sleep / Consolidation');
    expect(sleep).not.toContain('Build a brief inline');
    expect(sleep).not.toContain('dreamcontext reflect');
    expect(sleep).toMatch(/^3\. Dispatch exactly one sub-agent, sleep-coordinator/m);
    for (const name of ['sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn']) {
      expect(sleep).not.toContain(name);
      expect(CLAUDE).not.toContain(name);
    }
    expect(CLAUDE).toContain('dispatch exactly one sub-agent, sleep-coordinator');
  });

  it('no em dash in the new memory sections of SKILL.md and knowledge-and-recall.md', () => {
    const ownNew = [section(SKILL, '## Memory & Knowledge'), ...KR_MEMORY_SECTIONS.map((h) => section(KR, h))].join('\n');
    expect(ownNew).not.toContain('—');
  });
});

describe('nothing lost (D-I3): ledger.memory-v5.json', () => {
  type Entry = { file: string; match: string; disposition: string; home?: string; anchor?: string; code?: string; decision?: string; reason: string };
  const ledger = JSON.parse(read('eval/instructions-slim/ledger.memory-v5.json')) as Entry[];
  const flat = (s: string): string => s.replace(/\\`/g, '`');

  it('every entry has a known kind and its proof', () => {
    expect(ledger.length).toBeGreaterThan(0);
    for (const e of ledger) {
      // nothing-lost.mjs's kinds: a reworded or moved unit is `corrected-stale-fact` with its home and anchor.
      expect(['corrected-stale-fact', 'v5-code', 'obsolete'], e.match).toContain(e.disposition);
      expect(e.reason, e.match).toBeTruthy();
      if (e.disposition === 'corrected-stale-fact') expect(flat(read(e.home!)), `${e.home}: ${e.anchor}`).toContain(flat(e.anchor!));
      if (e.disposition === 'v5-code') expect(existsSync(join(ROOT, e.code!)), e.code).toBe(true);
      if (e.disposition === 'obsolete') expect(e.decision, e.match).toMatch(/^(base )?[A-Z]/);
    }
  });

  it('every entry quotes text that was in its file at B1 and is gone now', () => {
    let b1: (file: string) => string | null;
    try {
      execFileSync('git', ['-C', ROOT, 'rev-parse', '--verify', '-q', '2e99d0cf2^{commit}'], { stdio: 'ignore' });
      b1 = (file) => execFileSync('git', ['-C', ROOT, 'show', `2e99d0cf2:${file}`], { encoding: 'utf-8', maxBuffer: 1 << 26 });
    } catch {
      b1 = () => null; // a shallow clone without the B1 commit: the second half still runs
    }
    for (const e of ledger) {
      const before = b1(e.file);
      if (before !== null) expect(flat(before), `${e.file} at B1: ${e.match}`).toContain(flat(e.match));
      expect(flat(read(e.file)), `${e.file} still says: ${e.match}`).not.toContain(flat(e.match));
    }
  });
});
