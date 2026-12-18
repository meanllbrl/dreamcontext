/**
 * Reach guard: a capability the agent is never taught is not shipped (task her-yeni-yetenek-ajana-
 * ogretilir…, 2026-12-02). The soul's "docs in lockstep" was a rule with nothing enforcing it, and
 * an audit found shipped commands no surface an agent loads ever named (`whiteboard design`,
 * `handsfree`, `install`), while fresh `claude -p` probes reached for Claude in Chrome instead of the
 * project's own browser and never found the design board.
 *
 * The CLI's own command tree is the registry: nothing to keep by hand. Each test names what to do
 * when it fails, so the author of a new command decides who must know it in the same change:
 *  1. every command, at every depth, is in `skill/references/cli-reference.md`, except the frozen
 *     list in capability-reach.known-gaps.json, which may only shrink (stale lines and growth fail);
 *  2. every top-level command is named in the core skill (`skill/SKILL.md`, the capability map
 *     its sessions open), or is listed in NOT_IN_MAP with where it IS taught.
 *
 * A command counts as written only as a command: inside a code span (`` `whiteboard design init` ``,
 * `` `learn show\|list` ``) or on a `dreamcontext …` line of a code block, word by word from its
 * first word. A word in prose or a `--flag` never counts (review r1: `tasks version` passed on a
 * `-v/--version` flag).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { createProgram } from '../../src/cli/program.js';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (...p: string[]): string => readFileSync(join(ROOT, ...p), 'utf-8');
const REF = read('skill', 'references', 'cli-reference.md');
const SKILL = read('skill', 'SKILL.md');
const GAPS: string[] = JSON.parse(read('tests', 'unit', 'capability-reach.known-gaps.json')).undocumented;
/** The frozen list's size on 2026-12-02: lower it when you document one, never raise it. */
const GAPS_CEILING = 147;

/** Every command written as a command: a code span, or a `dreamcontext …` line, as its words. */
function commandSpans(text: string): string[][] {
  return [...text.matchAll(/`([^`\n]+)`/g), ...text.matchAll(/^[ \t]*(dreamcontext[ \t]+[^\n#`]+)/gm)]
    .map((m) => m[1].replace(/^dreamcontext\s+/, '').trim().split(/\s+/));
}
/** A span word's alternatives: `show\|list` (a table cell) and `show|list` both give show, list. */
const alternatives = (word: string): string[] => word.split(/\\?\|/).map((w) => w.replace(/[,;:.)]+$/, ''));
/** Is this command path written as a command in the text? */
function documents(text: string, path: readonly string[]): boolean {
  return commandSpans(text).some((span) => path.every((p, i) => i < span.length && alternatives(span[i]).includes(p)));
}

/** Commander keeps `.hideHelp()` in a private field; renamed by an upgrade, the tests below fail loudly. */
const visible = (c: Command): boolean => !(c as unknown as { _hidden?: boolean })._hidden;
const PATHS: string[][] = [];
const walk = (c: Command, path: string[]): void => {
  for (const s of c.commands.filter(visible)) {
    const p = [...path, s.name()];
    PATHS.push(p);
    walk(s, p);
  }
};
walk(createProgram(), []);
const TOP = PATHS.filter((p) => p.length === 1).map((p) => p[0]);

/** Top-level commands the capability map does not name, with the surface that teaches them. */
const NOT_IN_MAP: Record<string, string> = {
  init: 'setup, run by the owner or the initializer skill',
  'install-skill': 'setup', 'install-instructions': 'setup', 'install-claude-md': 'setup', install: 'setup (Codex opt-in)',
  hook: 'called by the platform, never by an agent', migrations: 'plumbing, the snapshot names due migrations',
  config: 'owner settings', embed: 'recall plumbing', tmp: 'scratch-file plumbing', transcript: 'sleep plumbing',
  features: 'PRDs, written by sleep only (the Entity Router)', patterns: 'the patterns skill',
  models: "the Super briefing's models block", marketing: 'the Marketing (`mk`) row',
  ask: 'cli-reference (Other): another tool asked from a chat; the Super briefing for children on other tools',
  'goal-live': 'the Develop mode prompt and recipe', builder: 'the Develop recipe', ci: 'the Develop recipe',
  ops: 'the Develop recipe', shots: 'the Develop recipe and goal-validator',
  window: 'the Chat surface', voice: 'the Chat surface', assistant: 'the Assistant mode prompt',
  vaults: 'the Federation row', federation: 'the Federation row', links: 'the Linked repos row', unlink: 'the Linked repos row',
  connect: 'the Cloud task sync row (integrations.md)', disconnect: 'the Cloud task sync row (integrations.md)',
  connections: 'the Cloud task sync row (integrations.md)',
  handsfree: "the owner's Mac mode (hands-free.md)", eco: "the owner's switch", shares: "the owner's click; the apps skill",
};
/** NOT_IN_MAP's size on 2026-12-02: a new command is named in the map, never added there unasked. */
const NOT_IN_MAP_CEILING = 34;

describe('the matcher counts a command only where it is written as one', () => {
  it('takes a code span or a dreamcontext line, word by word, with table-cell alternatives', () => {
    expect(documents('Run `whiteboard design init <slug>` first.', ['whiteboard', 'design', 'init'])).toBe(true);
    expect(documents('| `learn show\\|list <id>` | … |', ['learn', 'list'])).toBe(true);
    expect(documents('```bash\ndreamcontext apps open|start <slug>   # open\n```', ['apps', 'start'])).toBe(true);
  });

  it('never takes prose or a flag (review r1)', () => {
    expect(documents('| `tasks create <name>` | `-v/--version <v>` sets its version |', ['tasks', 'version'])).toBe(false);
    expect(documents('the `council verdict` row says research comes first', ['council', 'research'])).toBe(false);
    expect(documents('**Peer mail (ask another project)**', ['ask'])).toBe(false);
    expect(documents('`whatsapp channel`', ['app', 'channel'])).toBe(false);
  });
});

describe('capability reach: every shipped command is taught where agents look', () => {
  it('reads a real command tree, nested groups included', () => {
    expect(TOP.length).toBeGreaterThan(50);
    expect(PATHS.some((p) => p.length === 3)).toBe(true);
  });

  it('names every top-level command in cli-reference.md', () => {
    const missing = TOP.filter((n) => !documents(REF, [n]));
    expect(missing, 'add a row for it to skill/references/cli-reference.md').toEqual([]);
  });

  it('names every command at every depth in cli-reference.md, except the frozen list', () => {
    const gaps = new Set(GAPS);
    const missing = PATHS.filter((p) => p.length > 1 && !documents(REF, p) && !gaps.has(p.join(' '))).map((p) => p.join(' '));
    expect(missing, 'document it in skill/references/cli-reference.md (never add it to capability-reach.known-gaps.json)').toEqual([]);
  });

  it('keeps the frozen list honest: it never grows, and each line is a real command still undocumented', () => {
    expect(GAPS.length, 'the list only shrinks: lower GAPS_CEILING when you document one').toBeLessThanOrEqual(GAPS_CEILING);
    expect(new Set(GAPS).size).toBe(GAPS.length);
    const real = new Set(PATHS.map((p) => p.join(' ')));
    const stale = GAPS.filter((g) => !real.has(g) || documents(REF, g.split(' ')));
    expect(stale, 'delete these lines from capability-reach.known-gaps.json').toEqual([]);
  });

  it('names every top-level command in the core skill, or says where it is taught', () => {
    const unplaced = TOP.filter((n) => !documents(SKILL, [n]) && !(n in NOT_IN_MAP));
    expect(unplaced, 'name it in skill/SKILL.md (a Capabilities row), or add it to NOT_IN_MAP with the surface that teaches it').toEqual([]);
  });

  it('keeps NOT_IN_MAP honest: it never grows, and each key is a real command the skill still does not name', () => {
    expect(Object.keys(NOT_IN_MAP).length).toBeLessThanOrEqual(NOT_IN_MAP_CEILING);
    const stale = Object.keys(NOT_IN_MAP).filter((n) => !TOP.includes(n) || documents(SKILL, [n]));
    expect(stale, 'delete these keys from NOT_IN_MAP').toEqual([]);
  });

  it('teaches the capabilities the 2026-12-02 probes missed, where those agents look', () => {
    expect(SKILL).toMatch(/\*\*Browser \+ panel\*\*/);
    expect(documents(SKILL, ['present'])).toBe(true);
    expect(documents(SKILL, ['whiteboard', 'design'])).toBe(true);
    expect(documents(SKILL, ['agents', 'rate'])).toBe(true);
    for (const verb of ['init', 'theme', 'token', 'master', 'use', 'list', 'show', 'pick']) {
      expect(documents(REF, ['whiteboard', 'design', verb]), verb).toBe(true);
    }
    const design = read('skill-design', 'SKILL.md');
    expect(design).toMatch(/Design screens or a component set before code[^\n]*`design-board\.md`/);
    // The probe only turned green once the design board was in the skill's DESCRIPTION: an agent
    // sees every skill's description without loading it, never the table inside its body.
    const description = design.slice(0, design.indexOf('\n---', 4)).replace(/\s+/g, ' ');
    expect(description).toContain('design-board (a design asked for before code');
    expect(description).toContain('`whiteboard design`');
  });
});
