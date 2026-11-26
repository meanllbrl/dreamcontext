/**
 * Plan tahta-uyku-kopya D12: no Claude start outside the launcher (src/lib/claude-launch.ts).
 *
 *  - Rule 1 (import gate): the binary resolvers live only in claude-launch.ts, and only the T3 Claude
 *    engine files import the Agent SDK's `query`.
 *  - Rule 2 (literal gate): a string naming the binary in a start position outside the launcher is
 *    in tests/unit/claude-launch-allowlist.json with why it starts nothing.
 *  - Rule 3 (one registry): the launcher calls found on today's tree equal CLAUDE_LAUNCH_SITES
 *    (file#within and kinds); the same scanner on the base commit (before the launcher) finds every
 *    start an entry's `base` names, and every base hit is claimed by an entry or the allowlist.
 *  - Rule 4 (planted failures): a raw start and a resolver import scan red; a guard that does not
 *    hold throws and spawns nothing; a flag start carries one --settings file holding the entries.
 */
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { t3EsbuildPlugin } from '../../scripts/t3-aliases.mjs';
import { CLAUDE_LAUNCH_SITES, launchSiteKey } from '../../src/lib/claude-launch-sites.js';
import { SpawnGuardError } from '../../src/lib/claude-launch.js';
import { executeClaudeDetached } from '../../src/lib/automations/runner.js';
import { isSweptSource, scanSource, type ScanResult } from '../helpers/claude-launch-scan.js';
import { claudeArgs } from '../helpers/launch-argv.js';

const BASE = 'fcf536490';
const LAUNCHER = 'src/lib/claude-launch.ts';
/** The launcher's own spawn: `executeClaudeDetached` runs `claudeCommand` with its caller's guard. */
const LAUNCHER_KEYS = new Set(['src/lib/automations/runner.ts#executeClaudeDetached']);

interface Allowlist {
  literals: { file: string; within: string; text: string; reason: string }[];
  baseNotStarts: { key: string; reason: string }[];
  notReached: { file: string; reason: string }[];
  sdkQuery: { file: string; reason: string }[];
}
const allow = JSON.parse(readFileSync('tests/unit/claude-launch-allowlist.json', 'utf8')) as Allowlist;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = `${dir}/${name}`;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (isSweptSource(p)) out.push(p);
  }
  return out;
}

function scanToday(): Map<string, ScanResult> {
  const out = new Map<string, ScanResult>();
  for (const f of walk('src')) {
    const src = readFileSync(f, 'utf8');
    if (/claude/i.test(src)) out.set(f, scanSource(f, src));
  }
  return out;
}

const today = scanToday();

function hasBase(): boolean {
  try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { stdio: 'ignore' }); return true; } catch { return false; }
}

function scanBase(): Map<string, ScanResult> {
  const list = execFileSync('git', ['grep', '-l', '-i', 'claude', BASE, '--', 'src'], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .trim().split('\n').map((l) => l.replace(`${BASE}:`, ''));
  const out = new Map<string, ScanResult>();
  for (const f of list) {
    if (!isSweptSource(f)) continue;
    out.set(f, scanSource(f, execFileSync('git', ['show', `${BASE}:${f}`], { encoding: 'utf8', maxBuffer: 1 << 26 })));
  }
  return out;
}

/** Every `file#within` a scan names: launcher sites, resolver uses (not imports), start literals. */
function hitKeys(scan: Map<string, ScanResult>): Set<string> {
  const keys = new Set<string>();
  for (const [f, r] of scan) {
    for (const s of r.sites) keys.add(`${f}#${s.within}`);
    for (const s of r.resolverRefs) if (s.form !== 'import') keys.add(`${f}#${s.within}`);
    for (const l of r.literals) keys.add(`${f}#${l.within}`);
  }
  return keys;
}

describe('rule 1: the import gate', () => {
  it('no src file outside the launcher defines, imports or calls a binary resolver', () => {
    const outside: string[] = [];
    for (const [f, r] of today) {
      if (f === LAUNCHER) continue;
      for (const s of r.resolverRefs) outside.push(`${f}:${s.line} ${s.form} ${s.name}`);
    }
    expect(outside).toEqual([]);
  });

  it("only the T3 Claude engine files import the Agent SDK's query", () => {
    const allowed = new Set(allow.sdkQuery.map((s) => s.file));
    const hits = [...today].filter(([, r]) => r.sdkQueryImports.length).map(([f]) => f);
    expect(hits.length).toBeGreaterThan(0);
    for (const f of hits) expect(allowed.has(f), `${f} imports the Agent SDK query`).toBe(true);
  });
});

describe('rule 2: the literal gate', () => {
  it('every start-position literal outside the launcher is allowlisted, and every allowlist row still exists', () => {
    const found: string[] = [];
    const unclaimed: string[] = [];
    for (const [f, r] of today) {
      if (f === LAUNCHER) continue;
      for (const l of r.literals) {
        found.push(`${f}#${l.within}`);
        const ok = allow.literals.some((a) => a.file === f && a.within === l.within && l.text.startsWith(a.text));
        if (!ok) unclaimed.push(`${f}:${l.line} ${l.within} ${l.position} ${JSON.stringify(l.text)}`);
      }
    }
    expect(unclaimed).toEqual([]);
    for (const a of allow.literals) expect(found, `stale allowlist row ${a.file}#${a.within}`).toContain(`${a.file}#${a.within}`);
  });

  it('the vendor files that start Claude on their own are reached by no dreamcontext bundle', async () => {
    const out = mkdtempSync(join(tmpdir(), 'dc-reach-'));
    try {
      const r = await build({
        entryPoints: ['src/cli/index.ts', 'src/lib/t3-bridge/main.ts', 'src/lib/t3-bridge/main-claude.ts'],
        bundle: true, write: false, metafile: true, platform: 'node', format: 'esm', target: 'node22',
        packages: 'external', plugins: [t3EsbuildPlugin], outdir: out, logLevel: 'silent',
      });
      const inputs = Object.keys(r.metafile!.inputs);
      expect(inputs.length).toBeGreaterThan(500);
      // Positive control: the one engine file that IS reached shows up, so the check can see vendor files.
      expect(inputs).toContain('src/vendor/t3/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts');
      for (const n of allow.notReached) expect(inputs, `${n.file} is reached`).not.toContain(n.file);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('rule 3: the start-site registry is the one list', () => {
  it('registry keys are unique and every entry names a real file', () => {
    const keys = CLAUDE_LAUNCH_SITES.map(launchSiteKey);
    expect(new Set(keys).size).toBe(keys.length);
    for (const s of CLAUDE_LAUNCH_SITES) expect(statSync(s.file).isFile(), s.file).toBe(true);
  });

  it("today's launcher calls equal the registry, key by key and kind by kind", () => {
    const kinds = new Map<string, Set<string>>();
    for (const [f, r] of today) {
      if (f === LAUNCHER) continue;
      for (const s of r.sites) {
        const key = `${f}#${s.within}`;
        if (LAUNCHER_KEYS.has(key)) continue;
        const set = kinds.get(key) ?? new Set<string>();
        for (const k of s.kinds) set.add(k);
        kinds.set(key, set);
      }
    }
    const found = Object.fromEntries([...kinds].map(([k, v]) => [k, [...v].sort()]).sort(([a], [b]) => (a < b ? -1 : 1)));
    const registry = Object.fromEntries(CLAUDE_LAUNCH_SITES.map((s) => [launchSiteKey(s), [...s.kinds].sort()]).sort(([a], [b]) => (a < b ? -1 : 1)));
    expect(found).toEqual(registry);
  });

  it.skipIf(!hasBase())(`the scanner on ${BASE} finds every start an entry replaced, and every base hit is claimed`, () => {
    const base = hitKeys(scanBase());
    // Positive control: the base tree had raw starts the scanner sees.
    expect(base.size).toBeGreaterThan(40);
    const claimed = new Set<string>([...CLAUDE_LAUNCH_SITES.flatMap((s) => s.base), ...allow.baseNotStarts.map((b) => b.key)]);
    const missing = CLAUDE_LAUNCH_SITES.flatMap((s) => s.base.filter((b) => !base.has(b)).map((b) => `${launchSiteKey(s)} base ${b}`));
    expect(missing).toEqual([]);
    expect([...base].filter((k) => !claimed.has(k)).sort()).toEqual([]);
    for (const b of allow.baseNotStarts) expect(base, `stale baseNotStarts row ${b.key}`).toContain(b.key);
  }, 60_000);
});

describe('rule 4: planted failures turn it red', () => {
  it('a raw spawn of the binary is a start literal', () => {
    const r = scanSource('src/lib/planted.ts', "import { spawn } from 'node:child_process';\nexport function go(x: string) { return spawn('claude', ['-p', x]); }\n");
    expect(r.literals.map((l) => l.position)).toContain('spawn-arg');
  });

  it('an argv array headed by the binary is a start literal', () => {
    const r = scanSource('src/lib/planted.ts', "export const CMD = { file: 'x', args: [] };\nexport function argv(p: string) { return ['claude', '-p', p]; }\n");
    expect(r.literals.map((l) => l.position)).toContain('argv-head');
  });

  it('a shell line running the binary is a start literal; prose is not', () => {
    expect(scanSource('src/lib/planted.ts', 'export const L = `exec claude -p "$0"`;\n').literals.map((l) => l.position)).toEqual(['shell-line']);
    expect(scanSource('src/lib/planted.ts', "export const M = 'claude did not spawn';\n").literals).toEqual([]);
  });

  it('a resolver import outside the launcher is caught by the import gate', () => {
    const r = scanSource('src/lib/planted.ts', "import { findClaudeBin } from './claude-path.js';\nexport const b = findClaudeBin();\n");
    expect(r.resolverRefs.map((s) => s.form).sort()).toEqual(['call', 'import']);
    const r2 = scanSource('src/lib/planted.ts', "import { launchInternals } from './claude-launch.js';\nexport const b = launchInternals.findClaudeBin();\n");
    expect(r2.resolverRefs.map((s) => s.name)).toContain('launchInternals');
  });

  it('a new launcher call with no registry entry would be a site the registry lacks', () => {
    const r = scanSource('src/lib/planted.ts', "import { claudeCommand } from './claude-launch.js';\nexport function go() { return claudeCommand('flag', ['-p', 'x']); }\n");
    expect(r.sites).toEqual([expect.objectContaining({ via: 'claudeCommand', within: 'go', kinds: ['flag'] })]);
    expect(CLAUDE_LAUNCH_SITES.map(launchSiteKey)).not.toContain('src/lib/planted.ts#go');
  });

  it('a guard that does not hold throws and spawns nothing', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dc-guard-'));
    let spawned = 0;
    const spawnImpl = (() => { spawned++; throw new Error('must not spawn'); }) as never;
    try {
      await expect(executeClaudeDetached(['-p', 'x', '--tools', 'Read,Bash'], { guard: 'scoped', cwd: home, timeoutMs: 1000, launchHome: home, spawnImpl })).rejects.toBeInstanceOf(SpawnGuardError);
      await expect(executeClaudeDetached(['-p', 'x'], { guard: 'not-claude', command: { file: '/usr/local/bin/claude', prefix: [] }, cwd: home, timeoutMs: 1000, launchHome: home, spawnImpl } as never)).rejects.toBeInstanceOf(SpawnGuardError);
      await expect(executeClaudeDetached(['-p', 'x'], { guard: 'bogus', cwd: home, timeoutMs: 1000, launchHome: home, spawnImpl } as never)).rejects.toBeInstanceOf(SpawnGuardError);
      expect(spawned).toBe(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("a flag start's argv holds exactly one --settings, its file holding the share-edge deny entries", async () => {
    const home = mkdtempSync(join(tmpdir(), 'dc-guard-'));
    let seen: string[] = [];
    const spawnImpl = ((_f: string, args: string[]) => {
      seen = args;
      return Object.assign(new EventEmitter(), { pid: undefined, stdout: null, stderr: null });
    }) as never;
    try {
      await executeClaudeDetached(['-p', 'x'], { guard: 'flag', cwd: home, timeoutMs: 1000, launchHome: home, spawnImpl });
      const argv = seen.includes('-ilc') ? seen.slice(3) : seen;
      expect(argv.filter((a) => a === '--settings')).toHaveLength(1);
      expect(claudeArgs(argv)).toEqual(['-p', 'x']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
