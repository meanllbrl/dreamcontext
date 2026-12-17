/**
 * Docs-in-lockstep for WHICH sleep agent a cycle dispatches. Since hafiza-yeni-yon D10 that is
 * exactly one, the sleep coordinator; the four specialists it replaced are retired. The roster is
 * stated on four code surfaces (the hook's flow line, the dashboard Sleep button, the headless
 * Sleep button, the background dispatcher) through `SLEEP_ROSTER_CLAUSE`, and on the skill's sleep
 * flow step 3; this test fails the moment one stops. Mirror-with-drift-test pattern.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SLEEP_ROSTER_CLAUSE, SLEEP_AGENT_PROMPT } from '../../src/lib/sleep-prompt.js';
import { SLEEP_FLOW_LINE } from '../../src/cli/commands/hook.js';
import { buildSleepPrompt, buildSleepPromptV1 } from '../../src/server/routes/launcher.js';
import { SLEEP_ROSTER_CLAUSE as SLEEP_ROSTER_CLAUSE_V1, SLEEP_AGENT_PROMPT as SLEEP_AGENT_PROMPT_V1 } from '../../src/lib/memory-v1/sleep-prompt.js';
import { SLEEP_SPECIALISTS, RETIRED_SLEEP_SPECIALISTS, MERGED_SLEEP_SPECIALISTS } from '../../src/lib/setup-config.js';
import { RETIRED_CORE_AGENTS } from '../../src/cli/commands/install-skill.js';

const repoRoot = join(import.meta.dirname, '..', '..');
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf-8');

const SURFACES: Array<[string, string]> = [
  ['SLEEP_FLOW_LINE (hook directive)', SLEEP_FLOW_LINE],
  ['SLEEP_AGENT_PROMPT (Sleep button + background dispatcher)', SLEEP_AGENT_PROMPT],
  ...(['light', 'standard', 'deep'] as const).map(
    (depth): [string, string] => [`buildSleepPrompt('${depth}')`, buildSleepPrompt(depth)],
  ),
];

describe('the sleep roster clause', () => {
  it('names the one coordinator and no retired agent', () => {
    expect([...SLEEP_SPECIALISTS]).toEqual(['sleep-coordinator']);
    expect(SLEEP_ROSTER_CLAUSE).toContain('exactly one sub-agent, sleep-coordinator');
    for (const name of RETIRED_SLEEP_SPECIALISTS) expect(SLEEP_ROSTER_CLAUSE).not.toContain(name);
  });

  it('is newline-free and carries no em dash', () => {
    expect(SLEEP_ROSTER_CLAUSE).not.toMatch(/\n/);
    expect(SLEEP_ROSTER_CLAUSE).not.toContain('—');
  });

  it('D8: the four sleep specialists are not retired from the install, never pruned, and ship beside the coordinator', () => {
    // This release a V1 brain still runs them (plan hafiza-v2-ayar D8): RETIRED_CORE_AGENTS is 8a99127b4's three names.
    expect([...RETIRED_CORE_AGENTS]).toEqual(['sleep-federation', 'review-coordinator', 'sleep-migration']);
    for (const name of MERGED_SLEEP_SPECIALISTS) {
      expect(RETIRED_CORE_AGENTS as readonly string[]).not.toContain(name);
      expect(existsSync(join(repoRoot, 'agents', `${name}.md`)), `agents/${name}.md`).toBe(true);
    }
    expect(existsSync(join(repoRoot, 'agents', 'sleep-coordinator.md'))).toBe(true);
  });
});

describe('every surface that asks for a sleep states the same roster', () => {
  it.each(SURFACES)('%s carries the clause verbatim', (_name, text) => {
    expect(text).toContain(SLEEP_ROSTER_CLAUSE);
  });

  it.each(SURFACES)('%s names no retired sleep agent', (_name, text) => {
    for (const name of RETIRED_SLEEP_SPECIALISTS) expect(text).not.toContain(name);
  });
});

describe('the dashboard mirror of the tunable roster', () => {
  it('lists exactly SLEEP_SPECIALISTS, in order', () => {
    const source = read('dashboard/src/hooks/useConfig.ts');
    const start = source.indexOf('export const SLEEP_SPECIALISTS = [');
    expect(start, 'SLEEP_SPECIALISTS not found in dashboard/src/hooks/useConfig.ts').toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf(']', start));
    const names = [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(names).toEqual([...SLEEP_SPECIALISTS]);
  });
});

describe('the shipped docs state the same roster', () => {
  const SHIPPED_DOC_ROOTS = ['skill', 'agents', 'skill-council', 'skill-multi-review', 'skill-goal-skill', 'skill-video-watching', 'src/templates'];
  /** The sleep docs this lane owns: they never name a merged specialist. */
  const SLEEP_DOCS = [
    'skill/SKILL.md', 'skill/references/sleep.md', 'skill/references/sleep-specialists.md',
    'skill/references/sleep-conditional.md', 'agents/sleep-coordinator.md',
  ];

  function markdownFiles(rel: string): string[] {
    const abs = join(repoRoot, rel);
    return readdirSync(abs, { withFileTypes: true }).flatMap((entry) => {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) return markdownFiles(child);
      return entry.name.endsWith('.md') ? [child] : [];
    });
  }

  it('SKILL.md sleep flow step 3 carries the clause verbatim', () => {
    const skill = read('skill/SKILL.md');
    const at = skill.indexOf('3. Dispatch exactly one sub-agent');
    expect(at, 'SKILL.md sleep flow step 3 not found').toBeGreaterThan(-1);
    const step3 = skill.slice(at, skill.indexOf('\n4. ', at));
    expect(step3).toContain(SLEEP_ROSTER_CLAUSE);
  });

  it('SKILL.md names the sleep coordinator among the sub-agents', () => {
    const skill = read('skill/SKILL.md');
    const line = skill.split('\n').find((l) => l.includes('**Sleep coordinator**'));
    expect(line, 'Sleep coordinator line not found in SKILL.md').toBeDefined();
    expect(line).toContain('sleep-coordinator');
  });

  it('sleep.md dispatches the coordinator', () => {
    expect(read('skill/references/sleep.md')).toMatch(/Dispatch exactly one sub-agent, `sleep-coordinator`/);
  });

  it('the sleep docs never name a merged specialist', () => {
    const offenders: string[] = [];
    for (const file of SLEEP_DOCS) {
      read(file).split('\n').forEach((line, i) => {
        for (const name of MERGED_SLEEP_SPECIALISTS) if (line.includes(name)) offenders.push(`${file}:${i + 1} ${name}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('no shipped doc names an older retired specialist except to say it is retired', () => {
    const files = [...SHIPPED_DOC_ROOTS.flatMap(markdownFiles), 'README.md'];
    const offenders: string[] = [];
    for (const file of files) {
      read(file).split('\n').forEach((line, i) => {
        for (const name of ['sleep-federation', 'sleep-migration']) {
          if (line.includes(name) && !/retired/i.test(line)) offenders.push(`${file}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});

describe('the sleep roster clause on memory V1 (plan hafiza-v2-ayar)', () => {
  it('names the four specialists, as 8a99127b4 did, on every V1 surface', () => {
    for (const name of ['sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn']) expect(SLEEP_ROSTER_CLAUSE_V1).toContain(name);
    expect(SLEEP_ROSTER_CLAUSE_V1).not.toContain('sleep-coordinator');
    expect(SLEEP_AGENT_PROMPT_V1).toContain(SLEEP_ROSTER_CLAUSE_V1);
    for (const depth of ['light', 'standard', 'deep'] as const) {
      const prompt = buildSleepPromptV1(depth);
      expect(prompt, depth).toContain(SLEEP_ROSTER_CLAUSE_V1);
      expect(prompt, depth).not.toContain('sleep-coordinator');
    }
  });
});
