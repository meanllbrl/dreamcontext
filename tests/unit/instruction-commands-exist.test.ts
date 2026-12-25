import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { createProgram } from '../../src/cli/program.js';
import { buildCliManifest, type CliEndpoint } from '../../src/lib/cli-manifest.js';

/**
 * Every `dreamcontext <cmd> <sub>` an instruction names must exist.
 *
 * Skills, agent prompts and the briefings the server writes into a session are read by an agent
 * that copies the command it is shown. A command that was renamed or never existed is a failed
 * call at best and a guessed workaround at worst (the 2026-11-12 audit found `features list`,
 * `core list`, `tasks show` and `lab report create --insights` in live instruction text). So the
 * command words in each backticked span and each fenced code line are walked against the real
 * command tree from `createProgram()`, the same tree `cli-manifest.json` is generated from.
 *
 * The command PATH is walked (`tasks create`): the walk stops at the first token that is not a
 * plain lowercase word, or at a node that takes positionals. A path that resolves must also be live
 * (not a `[Moved …]` stub that only prints where the command went) and, when the mention names a
 * subcommand, carry each of its required options somewhere in the same inline span or fenced block
 * (plan hafiza-uyum-goc D3: `tasks rules set` without `--rests-on`, `config people` were both
 * shipped in agent text and passed the path check).
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Instruction text an agent reads: every skill, every agent prompt, the briefing sources. */
const BRIEFING_SOURCES = [
  'src/server/chat-modes.ts',
  'src/server/chat-surface.ts',
  'src/lib/agent-guidance.ts',
  'src/lib/develop-recipe.ts',
  'src/lib/builder-brief.ts',
  'src/lib/planner-brief.ts',
  'src/cli/commands/snapshot.ts',
];

/**
 * Dead mentions that live in files another change owns, as `file: command path`. Each one is a
 * real defect, listed so this test can guard every OTHER line today; delete an entry when its line
 * is fixed.
 */
const KNOWN_DEAD: readonly string[] = [
  // skill/references: no wave-1 job owns them (the generated cli-reference work, IN-10).
  'skill/references/integrations.md: dreamcontext config shareable',
  'skill/references/tasks-and-features.md: dreamcontext lab report',
  // The AI Team member briefing (B7's chat-modes.ts) and the snapshot pointer (B4's snapshot.ts).
  'src/server/chat-modes.ts: dreamcontext tasks show',
  'src/cli/commands/snapshot.ts: dreamcontext core list',
];

/**
 * A mention that names a command but rightly leaves its required option out, as `file: path`, each
 * with its reason. Delete an entry when its line names the option.
 */
const KNOWN_PARTIAL: readonly string[] = [];

function mdFilesUnder(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) mdFilesUnder(p, out);
    else if (name.endsWith('.md')) out.push(p);
  }
  return out;
}

function instructionFiles(): string[] {
  const skills = readdirSync(ROOT)
    .filter((n) => n === 'skill' || n.startsWith('skill-'))
    .filter((n) => statSync(join(ROOT, n)).isDirectory())
    .flatMap((n) => mdFilesUnder(join(ROOT, n)));
  const agents = readdirSync(join(ROOT, 'agents')).filter((n) => n.endsWith('.md')).map((n) => join(ROOT, 'agents', n));
  return [...skills, ...agents, ...BRIEFING_SOURCES.map((f) => join(ROOT, f))];
}

/** The units a flag may sit in: each inline backtick span, and each fenced block as a whole. */
export function codeUnits(text: string): { line: number; unit: string }[] {
  const out: { line: number; unit: string }[] = [];
  const lines = text.replace(/\\`/g, '`').split('\n');
  let block: string[] | null = null;
  let start = 0;
  lines.forEach((raw, i) => {
    if (/^\s*```/.test(raw)) {
      if (block) { out.push({ line: start, unit: block.join('\n') }); block = null; } else { block = []; start = i + 2; }
      return;
    }
    if (block) { block.push(raw); return; }
    for (const m of raw.matchAll(/`([^`]+)`/g)) out.push({ line: i + 1, unit: m[1] });
  });
  return out;
}

/** The code spans of a text: inline backtick spans (one line) and the lines of fenced blocks. */
export function codeSpans(text: string): { line: number; span: string }[] {
  const out: { line: number; span: string }[] = [];
  // A TS template literal escapes its backticks; read them as the agent finally sees them.
  const lines = text.replace(/\\`/g, '`').split('\n');
  let fenced = false;
  lines.forEach((raw, i) => {
    if (/^\s*```/.test(raw)) { fenced = !fenced; return; }
    if (fenced) { out.push({ line: i + 1, span: raw }); return; }
    for (const m of raw.matchAll(/`([^`]+)`/g)) out.push({ line: i + 1, span: m[1] });
  });
  return out;
}

const WORD = /^[a-z][a-z0-9-]*$/;

/**
 * Walk one `dreamcontext a b c …` mention down the tree. Returns the path it named when that path
 * does not exist, or null when it resolves (or names nothing checkable).
 */
export function deadPath(tokens: string[], byPath: Map<string, CliEndpoint>, aliasOf: Map<string, string>): string | null {
  let path = '';
  for (const tok of tokens) {
    if (!WORD.test(tok)) return null;
    const node = path ? byPath.get(path) : undefined;
    // A leaf, or a group that also takes positionals: the next word is an argument.
    if (path && (!node?.group || (node.args.length > 0))) return null;
    const key = path ? `${path} ${tok}` : tok;
    const resolved = byPath.has(key) ? key : aliasOf.get(key);
    if (!resolved) return key;
    path = resolved;
  }
  return null;
}

/** The command path a mention resolves to (as deep as it goes), or null. */
export function livePath(tokens: string[], byPath: Map<string, CliEndpoint>, aliasOf: Map<string, string>): string | null {
  let path = '';
  for (const tok of tokens) {
    if (!WORD.test(tok)) break;
    const node = path ? byPath.get(path) : undefined;
    if (path && (!node?.group || (node.args.length > 0))) break;
    const key = path ? `${path} ${tok}` : tok;
    const resolved = byPath.has(key) ? key : aliasOf.get(key);
    if (!resolved) return null;
    path = resolved;
  }
  return path || null;
}

/** Every command's mandatory options by path (`tasks rules set` -> ['--rests-on']). */
export function requiredOptions(program: Command): Map<string, Array<{ long?: string; short?: string }>> {
  const out = new Map<string, Array<{ long?: string; short?: string }>>();
  const walk = (cmd: Command, prefix: string): void => {
    for (const sub of cmd.commands) {
      const path = prefix ? `${prefix} ${sub.name()}` : sub.name();
      const req = sub.options.filter((o) => o.mandatory).map((o) => ({ long: o.long, short: o.short }));
      if (req.length > 0) out.set(path, req);
      walk(sub, path);
    }
  };
  walk(program, '');
  return out;
}

/**
 * Options a command requires only together with another, which commander cannot declare: the action
 * refuses the call at run time. `[when, then]`: a shown call that carries `when` must carry `then`.
 */
const REQUIRED_WITH: Readonly<Record<string, ReadonlyArray<readonly [string, string]>>> = {
  // src/cli/commands/memory.ts: 'a changed value says why: add --because "<why>"'.
  'memory write': [['--supersedes', '--because']],
};

const hasFlag = (unit: string, flag: string | undefined): boolean => !!flag && new RegExp(`(^|[\\s(\\[])${flag.replace(/[-]/g, '\\-')}(?=$|[\\s=\\]),])`).test(unit);

/** The required options a mention of `path` leaves out of its unit (a flag on any line of the block counts). */
export function missingRequired(path: string, unit: string, required: Map<string, Array<{ long?: string; short?: string }>>): string[] {
  const always = (required.get(path) ?? []).filter((o) => !hasFlag(unit, o.long) && !hasFlag(unit, o.short)).map((o) => o.long ?? o.short ?? '');
  const paired = (REQUIRED_WITH[path] ?? []).filter(([when, then]) => hasFlag(unit, when) && !hasFlag(unit, then)).map(([, then]) => then);
  return [...always, ...paired];
}

/**
 * Whether a mention is shown as a call to copy, not a command named in prose: after its path it
 * carries an argument (a `<placeholder>`, a flag, a quoted value) and is not elided with `…`.
 * "`dreamcontext plan packet` hands you a file" names a command; "`dreamcontext lab create <slug>`"
 * shows how to run it, so it must show every required option.
 */
export function isInvocation(tokens: string[], path: string): boolean {
  const rest = tokens.slice(path.split(' ').length);
  if (rest.length === 0) return false;
  if (rest.some((t) => /…|\.\.\./.test(t))) return false;
  return rest.some((t) => /^(<|--?[a-z]|["'])/.test(t));
}

export function mentions(span: string): string[][] {
  const out: string[][] = [];
  // A command, not prose: `dreamcontext` opens the span (after `$ ` or `npx `) or follows a shell
  // separator. "what dreamcontext should have done" inside a code block is a sentence.
  for (const m of span.matchAll(/(?:^\s*(?:\$\s+)?(?:npx\s+)?|(?:&&|\|\||[|;]|\$\()\s*)dreamcontext((?:[ \t]+[^\s`]+)+)/g)) {
    out.push(m[1].trim().split(/[ \t]+/));
  }
  return out;
}

describe('commands named in instruction text exist', () => {
  const manifest = buildCliManifest(createProgram());
  const byPath = new Map(manifest.endpoints.map((e) => [e.path, e]));
  const aliasOf = new Map<string, string>();
  for (const e of manifest.endpoints) {
    const parent = e.path.split(' ').slice(0, -1).join(' ');
    for (const a of e.aliases ?? []) aliasOf.set(parent ? `${parent} ${a}` : a, e.path);
  }

  const program = createProgram();
  const required = requiredOptions(program);
  const found: string[] = [];
  const moved: string[] = [];
  const partial: string[] = [];
  let checked = 0;
  for (const abs of instructionFiles()) {
    const rel = relative(ROOT, abs).split(sep).join('/');
    const text = readFileSync(abs, 'utf-8');
    for (const { line, span } of codeSpans(text)) {
      for (const tokens of mentions(span)) {
        checked++;
        const dead = deadPath(tokens, byPath, aliasOf);
        if (dead) found.push(`${rel}:${line}: dreamcontext ${dead}`);
      }
    }
    for (const { line, unit } of codeUnits(text)) {
      for (const tokens of unit.split('\n').flatMap((l) => mentions(l))) {
        const path = livePath(tokens, byPath, aliasOf);
        if (!path) continue;
        if (/^\[Moved/.test(byPath.get(path)?.desc ?? '')) moved.push(`${rel}:${line}: dreamcontext ${path}`);
        if (!path.includes(' ') || !isInvocation(tokens, path)) continue;
        const missing = missingRequired(path, unit, required);
        if (missing.length > 0) partial.push(`${rel}:${line}: dreamcontext ${path} (no ${missing.join(', ')})`);
      }
    }
  }

  it('scans a real corpus', () => {
    expect(checked).toBeGreaterThan(500);
  });

  it('names no command path the CLI does not have', () => {
    const known = (f: string) => KNOWN_DEAD.some((k) => f.replace(/:\d+:/, ':') === k);
    expect(found.filter((f) => !known(f))).toEqual([]);
  });

  it('names no moved stub', () => {
    expect(moved).toEqual([]);
  });

  it('a named subcommand carries its required options', () => {
    const known = (f: string) => KNOWN_PARTIAL.some((k) => f.replace(/:\d+:/, ':').startsWith(k));
    expect(partial.filter((f) => !known(f))).toEqual([]);
  });

  it('catches a moved stub and a missing required option (criterion 2)', () => {
    const scan = (text: string): { moved: string[]; partial: string[] } => {
      const r = { moved: [] as string[], partial: [] as string[] };
      for (const { unit } of codeUnits(text)) {
        for (const tokens of unit.split('\n').flatMap((l) => mentions(l))) {
          const path = livePath(tokens, byPath, aliasOf);
          if (!path) continue;
          if (/^\[Moved/.test(byPath.get(path)?.desc ?? '')) r.moved.push(path);
          if (path.includes(' ') && isInvocation(tokens, path) && missingRequired(path, unit, required).length > 0) r.partial.push(path);
        }
      }
      return r;
    };
    expect(scan('Add them: `dreamcontext config people "A"`').moved).toEqual(['config people']);
    expect(scan('`dreamcontext tasks rules set --title x --dont y --do z`').partial).toEqual(['tasks rules set']);
    expect(scan('`dreamcontext tasks rules set --title x --dont y --do z --rests-on obj_1`').partial).toEqual([]);
    expect(scan('```bash\ndreamcontext tasks rules set --title x \\\n  --dont y --do z --rests-on obj_1\n```').partial).toEqual([]);
    expect(scan('`dreamcontext people add "A" --email a@example.test`')).toEqual({ moved: [], partial: [] });
    // A command named in prose, or a call elided with `…`, is not held to its required options.
    expect(scan('the packet `dreamcontext tasks rules set` writes').partial).toEqual([]);
    expect(scan('`dreamcontext tasks rules set --title x …`').partial).toEqual([]);
    expect(scan('`dreamcontext tasks rules set <slug>`').partial).toEqual(['tasks rules set']);
    // An option required only with another (the action refuses it, commander cannot say so).
    expect(scan('`dreamcontext memory write "x" --kind fact --supersedes b-1`').partial).toEqual(['memory write']);
    expect(scan('`dreamcontext memory write "x" --kind fact --supersedes b-1 --because "y"`').partial).toEqual([]);
  });

  it('the walk catches a dead subcommand and passes a live one and its arguments', () => {
    expect(deadPath(['features', 'list'], byPath, aliasOf)).toBe('features list');
    expect(deadPath(['tasks', 'create', 'x'], byPath, aliasOf)).toBeNull();
    expect(deadPath(['memory', 'recall', 'anything', 'here'], byPath, aliasOf)).toBeNull();
    expect(deadPath(['<command>', '--help'], byPath, aliasOf)).toBeNull();
    expect(mentions('run `dreamcontext tasks create "x"` now')).toEqual([]);
    expect(mentions('-e "<what dreamcontext should have done>"')).toEqual([]);
    expect(mentions('cd x && dreamcontext tasks log a')).toEqual([['tasks', 'log', 'a']]);
    expect(mentions('// a board (dreamcontext indexes name + tags)')).toEqual([]);
    expect(mentions('S=$(dreamcontext builder review packet x)')).toEqual([['builder', 'review', 'packet', 'x)']]);
    expect(mentions('dreamcontext tasks create "x"')).toEqual([['tasks', 'create', '"x"']]);
  });
});

/** A `## ` section from its heading to the next `## ` heading. */
function sectionOf(text: string, heading: string): string {
  const start = text.indexOf(heading);
  expect(start, `${heading} not found`).toBeGreaterThan(-1);
  const end = text.indexOf('\n## ', start + heading.length);
  return text.slice(start, end < 0 ? undefined : end);
}

describe('one home per kind of knowledge in every placement text (plan hafiza-uyum-goc C1)', () => {
  const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf-8');
  const HOMES: ReadonlyArray<[string, RegExp]> = [
    ['his rule', /learn/],
    ['a rule found in a document', /rule found in a document/],
    ['a fact, decision or value', /memory write/],
    ['a known issue', /known issue\W[^\n]*memory write/i],
    ['a preference', /people\/<slug>\.md/],
    ['never hand-edited records', /core\/records\.jsonl/],
    ['never hand-edited tags', /core\/memory-tags\.json/],
  ];

  it.each([
    ['skill-agent-core/SKILL.md', '## Entities: one home each'],
    ['skill/SKILL.md', '## Memory & Knowledge'],
  ])('%s %s names every home', (file, heading) => {
    const sec = sectionOf(read(file), heading);
    for (const [kind, re] of HOMES) expect(sec, `${file} ${heading}: ${kind}`).toMatch(re);
  });

  it('the Entity Router sends a decision to a record, never a bookmark', () => {
    const router = sectionOf(read('skill/SKILL.md'), '## Entity Router');
    expect(router).toMatch(/\| a decision made, a fact, a changed value \| \*\*Record\*\*/);
    expect(router).not.toMatch(/a decision made \| \*\*Bookmark\*\*/);
  });

  it('curator, initializer and the sleep coordinator name no retired home and never offer a sleep', () => {
    const files = ['skill-curator/SKILL.md', 'skill-initializer/SKILL.md', 'agents/sleep-coordinator.md',
      ...readdirSync(join(ROOT, 'agents')).filter((n) => /^(curator|initializer)-.*\.md$/.test(n)).map((n) => `agents/${n}`)];
    for (const f of files) {
      const t = read(f);
      for (const bad of [/offer (a|the first) sleep/i, /1\.user\.md/, /config people/, /features list/, /Agent Behaviou?rs & Rules/]) {
        expect(t, `${f}: ${bad}`).not.toMatch(bad);
      }
    }
    expect(read('src/templates/init/0.soul.md')).not.toMatch(/Agent Behaviou?rs & Rules/);
  });
});
