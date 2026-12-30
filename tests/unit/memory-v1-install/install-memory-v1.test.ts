/**
 * Plan hafiza-v2-ayar lane B (D4, D8, C3; criteria 1 and 5, the install side): the local half of a
 * project is installed in its brain's memory version.
 *
 * - V1 (no mark) installs 8a99127b4's texts: the overlay `assets/memory-v1/<path>` where it has the
 *   file, else the main tree; never `sleep-coordinator`; the four `sleep-*` agents.
 * - V2 installs the main tree: the four `sleep-*` agents kept, `sleep-coordinator` added, the
 *   skill's last line the V2 marker.
 * - `runMemoryLocalHalf` repairs by content only (D8's rule), under a lock taken with waitMs 0.
 *
 * Fictional projects in temp folders; HOME points at a temp folder so no user settings are touched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { installCoreForPlatform } from '../../../src/cli/commands/install-skill.js';
import { installInstructions } from '../../../src/cli/commands/install-claude-md.js';
import { computeUsedAssetsChanged } from '../../../src/cli/commands/asset-drift.js';
import { AGENTS_MD_START, ensureAgentsMdBlock } from '../../../src/lib/install-agents-md.js';
import { emptyManifest, readManifest, writeManifest } from '../../../src/lib/manifest.js';
import { clearMemoryVersionCache, writeMemoryV2Mark } from '../../../src/lib/memory-version.js';
import {
  LOCAL_HALF_LOCK_REL, MEMORY_V2_SKILL_MARKER, localHalfNeedsRepair, localHalfState, memoryTemplatePath, runMemoryLocalHalf,
} from '../../../src/lib/memory-local-half.js';
import type { SetupConfig } from '../../../src/lib/setup-config.js';

const ROOT = join(__dirname, '..', '..', '..');
const OVERLAY = join(ROOT, 'assets', 'memory-v1');
const V1_COMMIT = '8a99127b4';
const SLEEP_FOUR = ['sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn'] as const;
const COORDINATOR = '.claude/agents/sleep-coordinator.md';
const SKILL_REL = '.claude/skills/dreamcontext/SKILL.md';

let scratch: string[] = [];
let oldHome: string | undefined;

beforeEach(() => {
  clearMemoryVersionCache();
  oldHome = process.env.HOME;
  const home = mkdtempSync(join(tmpdir(), 'dc-v1inst-home-'));
  scratch.push(home);
  process.env.HOME = home;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  process.env.HOME = oldHome;
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
  scratch = [];
});

/** A project with a brain and no mark (V1). */
function project(): string {
  const p = realpathSync(mkdtempSync(join(tmpdir(), 'dc-v1inst-')));
  scratch.push(p);
  mkdirSync(join(p, '_dream_context', 'core'), { recursive: true });
  mkdirSync(join(p, '_dream_context', 'state'), { recursive: true });
  return p;
}

function markV2(p: string): void {
  writeMemoryV2Mark(join(p, '_dream_context'), { by: 'person:fixture-owner', now: new Date('2026-12-17T10:00:00Z') });
  clearMemoryVersionCache();
}

/** Install the core the way `install-skill` does: the manifest is written. */
async function install(p: string, memoryVersion?: 1 | 2): Promise<void> {
  const manifest = readManifest(p) ?? emptyManifest();
  await installCoreForPlatform('claude', p, manifest, memoryVersion ? { memoryVersion } : {});
  writeManifest(p, manifest);
}

/** The package text a project on V1 gets: the overlay copy when there is one, else the main tree. */
const v1Source = (rel: string): string => (existsSync(join(OVERLAY, rel)) ? join(OVERLAY, rel) : join(ROOT, rel));
const read = (abs: string): string => readFileSync(abs, 'utf-8');

/** Installed path -> package path, for every text the memory versions can differ in. */
function memoryTexts(): Array<[string, string]> {
  const out: Array<[string, string]> = [
    [SKILL_REL, 'skill/SKILL.md'],
    ['.claude/skills/initializer/SKILL.md', 'skill-initializer/SKILL.md'],
    ['.claude/skills/curator/SKILL.md', 'skill-curator/SKILL.md'],
    ['.claude/skills/dreamcontext-agent-core/SKILL.md', 'skill-agent-core/SKILL.md'],
  ];
  for (const f of readdirSync(join(ROOT, 'skill', 'references')).filter((n) => n.endsWith('.md'))) {
    out.push([`.claude/skills/dreamcontext/references/${f}`, `skill/references/${f}`]);
  }
  for (const f of readdirSync(join(ROOT, 'agents')).filter((n) => n.endsWith('.md') && n !== 'sleep-coordinator.md')) {
    out.push([`.claude/agents/${f}`, `agents/${f}`]);
  }
  return out;
}

/** 8a99127b4's file list under a folder, or null when the commit is not in this clone. */
function v1List(dir: string): string[] | null {
  try {
    return execFileSync('git', ['-C', ROOT, 'ls-tree', '--name-only', `${V1_COMMIT}:${dir}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').filter((n) => n.endsWith('.md')).sort();
  } catch {
    return null;
  }
}

/** Every regular file under `.claude/` with its mtime. */
function claudeFiles(p: string): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (dir: string): void => {
    for (const n of readdirSync(dir)) {
      const abs = join(dir, n);
      const st = lstatSync(abs);
      if (st.isDirectory()) walk(abs);
      else if (st.isFile()) out.set(relative(p, abs).split(sep).join('/'), st.mtimeMs);
    }
  };
  if (existsSync(join(p, '.claude'))) walk(join(p, '.claude'));
  return out;
}

describe('a fresh V1 install equals 8a99127b4 (criterion 1)', () => {
  it('writes every memory text from the overlay or the main tree, byte for byte', async () => {
    const p = project();
    await install(p); // no option: the project's own version, V1
    for (const [installed, pkg] of memoryTexts()) {
      expect(read(join(p, installed)), installed).toBe(read(v1Source(pkg)));
    }
    expect(read(join(p, SKILL_REL))).not.toContain(MEMORY_V2_SKILL_MARKER);
  });

  it('installs the four sleep agents and never the coordinator', async () => {
    const p = project();
    await install(p);
    for (const a of SLEEP_FOUR) expect(existsSync(join(p, '.claude', 'agents', `${a}.md`)), a).toBe(true);
    expect(existsSync(join(p, COORDINATOR))).toBe(false);
    expect(Object.keys(readManifest(p)!.files)).not.toContain(COORDINATOR);
    expect(localHalfState(p)).toEqual({ skill: true, coordinator: false, v2Marker: false });
    expect(localHalfNeedsRepair(localHalfState(p), 1)).toBe(false);
  });

  it('installs the draw skill texts from the overlay too (a guarded skill)', async () => {
    const p = project();
    await install(p);
    const rel = 'references/excalidraw.md';
    expect(read(join(p, '.claude', 'skills', 'draw', rel))).toBe(read(v1Source(`skill-draw/${rel}`)));
    expect(read(join(p, '.claude', 'skills', 'draw', rel))).not.toContain('sleep coordinator');
  });

  it('every installed text changed since 8a99127b4 has its overlay copy (V2-only files excepted)', () => {
    let changed: string[];
    try {
      changed = execFileSync('git', ['-C', ROOT, 'diff', '--name-only', V1_COMMIT, '--', 'agents', 'src/templates', ':(glob)skill*/**'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split('\n').filter(Boolean);
    } catch {
      return; // the commit is not in this clone
    }
    // super-orchestration.md: a memory-free cut change after 8a99127b4 (6 lines, no memory text); V1 installs the current file.
    const v2Only = new Set(['agents/sleep-coordinator.md', 'skill/references/super-orchestration.md']);
    // Heading-based reading of long brain files (plan baslik-okuma, owner 2026-12-17) is for V1 and V2
    // alike: V1 installs these four from the current tree, not from an overlay copy.
    for (const f of ['agents/sleep-product.md', 'agents/sleep-tasks.md', 'agents/sleep-learn.md', 'skill/references/automations.md', 'src/templates/init/2.memory.md']) v2Only.add(f);
    // Studio's flow review lines (3b8cc9434, 6db20da63, 18-19 Dec): no memory text; V1 installs the current file.
    v2Only.add('skill-design/design-board.md');
    // Instruction cuts (skill-denetimi, 2026-12-19): shouting, repeats and stale facts out of skills and
    // agents, no memory text; V1 installs the current file.
    for (const f of [
      'agents/council-persona.md', 'agents/council-synthesizer.md', 'agents/dreamcontext-explore.md',
      'agents/goal-implementer.md', 'agents/goal-plan-reviewer.md', 'agents/goal-planner.md', 'agents/goal-validator.md',
      'agents/review-cloud-functions.md', 'agents/review-edge-cases.md', 'agents/review-frontend.md',
      'agents/review-router.md', 'agents/review-security.md', 'agents/reviewer.md',
      'skill-apps/SKILL.md', 'skill-council/SKILL.md', 'skill-deep-research/SKILL.md', 'skill-design/SKILL.md',
      'skill-goal-skill/SKILL.md', 'skill-image-generation-craft/SKILL.md', 'skill-multi-review/SKILL.md',
      'skill-patterns/SKILL.md', 'skill-sync/SKILL.md', 'skill-video-ffmpeg/SKILL.md', 'skill-video-remotion/SKILL.md',
      'skill-video-watching/SKILL.md',
      // skill-denetimi-devam: one music level under the voice, no memory text.
      'skill-video-edit-patterns/references/kinetic-typography.md',
    ]) v2Only.add(f);
    // The owner report page (0.50.8, 22 Dec): three draw texts, no memory text; V1 installs the current file.
    for (const f of ['skill-draw/SKILL.md', 'skill-draw/references/chat-html.md', 'skill-draw/references/report-page.md']) v2Only.add(f);
    // A board refusal quotes the routine's title (0.50.10, 23 Dec): no memory text; V1 installs the current file.
    v2Only.add('skill-draw/references/whiteboards.md');
    // Which Studio comments a new version settles (0.50.11): no memory text; V1 installs the current file.
    v2Only.add('skill-design/studio.md');
    // hands-free.md: what `--project` does on the phone (0.50.13) and the memory-short heavy line
    // (0.50.16); no memory-layer text, V1 installs the current file.
    v2Only.add('skill/references/hands-free.md');
    // Team sync never stops on a merge (23 Dec): the same sync on V1 and V2, no memory text; the
    // texts that DO have an overlay copy (SKILL, cli-reference, integrations, sleep, sleep-state) carry the lines too.
    for (const f of ['skill/references/brain-sync.md', 'skill/references/troubleshooting.md', 'skill-sync/references/merge-rules.md']) v2Only.add(f);
    // An app's conditional routine (0.50.46): how `dc.automations.create` takes a condition; no memory
    // text, V1 installs the current file.
    v2Only.add('skill-apps/references/sdk.md');
    const overlayRel = (f: string): string =>(f.startsWith('src/templates/') ? `templates/${f.slice('src/templates/'.length)}` : f);
    const v1Bytes = (f: string): string => execFileSync('git', ['-C', ROOT, 'show', `${V1_COMMIT}:${f}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    const missing = changed.filter((f) => !v2Only.has(f) && existsSync(join(ROOT, f))
      && !existsSync(join(OVERLAY, overlayRel(f))) && read(join(ROOT, f)) !== v1Bytes(f));
    expect(missing).toEqual([]);
  });

  it("has 8a99127b4's agent and reference file lists", async () => {
    const p = project();
    await install(p);
    const agents = v1List('agents');
    if (agents) {
      const installedAgents = readdirSync(join(p, '.claude', 'agents')).filter((n) => n.endsWith('.md')).sort();
      expect(installedAgents).toEqual(agents);
    }
    const refs = v1List('skill/references');
    if (refs) {
      expect(readdirSync(join(p, '.claude', 'skills', 'dreamcontext', 'references')).filter((n) => n.endsWith('.md')).sort()).toEqual(refs);
    }
  });

  it('the overlay holds 8a99127b4 bytes for every file it carries', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const n of readdirSync(dir)) {
        const abs = join(dir, n);
        if (statSync(abs).isDirectory()) walk(abs);
        else files.push(relative(OVERLAY, abs).split(sep).join('/'));
      }
    };
    walk(OVERLAY);
    expect(files.length).toBeGreaterThan(0);
    for (const rel of files) {
      if (rel === 'templates/AGENTS.md') continue; // rendered from install-agents-md.ts, checked below
      // The heading-reading line (plan baslik-okuma) is in V1's SKILL.md and cli-reference.md on purpose.
      if (['skill/SKILL.md', 'skill/references/cli-reference.md', 'skill-agent-core/SKILL.md'].includes(rel)) continue;
      const at = rel.startsWith('templates/') ? `src/${rel}` : rel;
      let head: string;
      try {
        head = execFileSync('git', ['-C', ROOT, 'show', `${V1_COMMIT}:${at}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 });
      } catch {
        continue; // the commit is not in this clone
      }
      // The team sync's lines (23 Dec): three frozen texts say what the sync does now, on purpose. At most
      // three lines each differ from 8a99127b4, so nothing else rides in.
      if (['agents/sleep-state.md', 'skill/references/sleep.md', 'skill/references/integrations.md'].includes(rel)) {
        const was = new Set(head.split('\n'));
        const own = read(join(OVERLAY, rel)).split('\n').filter((l) => !was.has(l));
        expect(own.length, rel).toBeLessThanOrEqual(3);
        for (const l of own) expect(l, rel).toMatch(/held|Cloud-sync/i);
        continue;
      }
      expect(read(join(OVERLAY, rel)), rel).toBe(head);
    }
  });

  it('writes the V1 managed CLAUDE.md block and the V1 AGENTS.md block', async () => {
    const p = project();
    await installInstructions(p, 'claude', 'append');
    const tmpl = read(memoryTemplatePath('CLAUDE.md', 1));
    expect(read(join(p, 'CLAUDE.md'))).toBe(`<!-- dreamcontext:claude:start -->\n${tmpl.trim()}\n<!-- dreamcontext:claude:end -->\n`);
    if (existsSync(join(OVERLAY, 'templates', 'CLAUDE.md'))) expect(tmpl).toBe(read(join(OVERLAY, 'templates', 'CLAUDE.md')));

    expect(ensureAgentsMdBlock(p)).toBe('created');
    const agentsMd = read(join(p, 'AGENTS.md'));
    expect(agentsMd.startsWith(AGENTS_MD_START)).toBe(true);
    expect(agentsMd).toContain('- Before answering a question about the project, look it up');
    expect(agentsMd).not.toContain('Memory is one model');
    expect(agentsMd).not.toContain('{{');
    expect(ensureAgentsMdBlock(p)).toBe('unchanged');
  });
});

describe('a V2 install (D8)', () => {
  it('keeps the four sleep agents, adds the coordinator and carries the marker', async () => {
    const p = project();
    markV2(p);
    await install(p);
    for (const a of SLEEP_FOUR) expect(existsSync(join(p, '.claude', 'agents', `${a}.md`)), a).toBe(true);
    expect(read(join(p, COORDINATOR))).toBe(read(join(ROOT, 'agents', 'sleep-coordinator.md')));
    expect(read(join(p, SKILL_REL))).toBe(read(join(ROOT, 'skill', 'SKILL.md')));
    expect(read(join(p, SKILL_REL)).trimEnd().endsWith(MEMORY_V2_SKILL_MARKER)).toBe(true);
    expect(localHalfState(p)).toEqual({ skill: true, coordinator: true, v2Marker: true });
  });

  it('writes the main CLAUDE.md template and AGENTS.md body', async () => {
    const p = project();
    markV2(p);
    await installInstructions(p, 'claude', 'append');
    expect(read(join(p, 'CLAUDE.md'))).toContain(read(join(ROOT, 'src', 'templates', 'CLAUDE.md')).trim());
    ensureAgentsMdBlock(p);
    expect(read(join(p, 'AGENTS.md'))).toContain('Memory is one model');
  });
});

describe('runMemoryLocalHalf (D8 repair rule)', () => {
  it('a V1 repair over a V2-shaped project restores the four agents and removes the coordinator', async () => {
    const p = project();
    await install(p, 2); // the shape this brain's tree had after the morning install
    expect(localHalfNeedsRepair(localHalfState(p), 1)).toBe(true);

    const res = await runMemoryLocalHalf(p);
    expect(res.skipped).toBeUndefined();
    expect(res.removed).toContain(COORDINATOR);
    expect(res.installed).toContain(SKILL_REL);
    expect(existsSync(join(p, COORDINATOR))).toBe(false);
    for (const a of SLEEP_FOUR) expect(existsSync(join(p, '.claude', 'agents', `${a}.md`)), a).toBe(true);
    for (const [installed, pkg] of memoryTexts()) expect(read(join(p, installed)), installed).toBe(read(v1Source(pkg)));
    expect(Object.keys(readManifest(p)!.files)).not.toContain(COORDINATOR);
    expect(localHalfState(p)).toEqual({ skill: true, coordinator: false, v2Marker: false });

    expect(await runMemoryLocalHalf(p)).toEqual({ installed: [], removed: [] });
  });

  it('a V2 repair by content installs once, then nothing (criterion 5)', async () => {
    const p = project();
    await install(p, 1);
    await installInstructions(p, 'claude', 'append');
    markV2(p);

    const res = await runMemoryLocalHalf(p);
    expect(res.installed).toContain(COORDINATOR);
    expect(res.installed).toContain(SKILL_REL);
    expect(res.installed).toContain('CLAUDE.md');
    expect(res.removed).toEqual([]);
    expect(localHalfState(p)).toEqual({ skill: true, coordinator: true, v2Marker: true });
    for (const a of SLEEP_FOUR) expect(existsSync(join(p, '.claude', 'agents', `${a}.md`)), a).toBe(true);
    expect(Object.keys(readManifest(p)!.files)).toContain(COORDINATOR);
    expect(read(join(p, 'CLAUDE.md'))).toContain(read(join(ROOT, 'src', 'templates', 'CLAUDE.md')).trim());

    expect(await runMemoryLocalHalf(p)).toEqual({ installed: [], removed: [] });
  });

  it('refreshes an AGENTS.md block in the version, and never creates AGENTS.md', async () => {
    const p = project();
    await install(p, 1);
    ensureAgentsMdBlock(p);
    markV2(p);
    const res = await runMemoryLocalHalf(p);
    expect(res.installed).toContain('AGENTS.md');
    expect(read(join(p, 'AGENTS.md'))).toContain('Memory is one model');

    const q = project();
    await install(q, 1);
    markV2(q);
    await runMemoryLocalHalf(q);
    expect(existsSync(join(q, 'AGENTS.md'))).toBe(false);
  });

  it('never touches a 0.50.5-installed project on V1 (no marker, no coordinator)', async () => {
    const p = project();
    await install(p, 1);
    await installInstructions(p, 'claude', 'append');
    const old = new Date('2000-01-01T00:00:00Z');
    const files = [...claudeFiles(p).keys()];
    for (const rel of files) utimesSync(join(p, rel), old, old);
    utimesSync(join(p, 'CLAUDE.md'), old, old);
    const before = claudeFiles(p);

    expect(await runMemoryLocalHalf(p)).toEqual({ installed: [], removed: [] });
    expect(claudeFiles(p)).toEqual(before);
    expect(statSync(join(p, 'CLAUDE.md')).mtimeMs).toBe(old.getTime());
  });

  it('skips with busy when another repair holds the lock', async () => {
    const p = project();
    await install(p, 2);
    const lock = join(p, '_dream_context', LOCAL_HALF_LOCK_REL);
    mkdirSync(join(lock, '..'), { recursive: true });
    writeFileSync(lock, `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`);

    expect(await runMemoryLocalHalf(p)).toEqual({ installed: [], removed: [], skipped: 'busy' });
    expect(existsSync(join(p, COORDINATOR))).toBe(true);
    expect(existsSync(lock)).toBe(true); // someone else's lock is never released by the skipper
  });

  it('skips with not-installed when the skill is not installed (Codex-only, never installed)', async () => {
    const p = project();
    expect(await runMemoryLocalHalf(p)).toEqual({ installed: [], removed: [], skipped: 'not-installed' });
    markV2(p);
    expect(await runMemoryLocalHalf(p)).toEqual({ installed: [], removed: [], skipped: 'not-installed' });
    expect(existsSync(join(p, '.claude'))).toBe(false);
  });

  it('takes the version from the option over the brain', async () => {
    const p = project();
    await install(p, 1);
    const res = await runMemoryLocalHalf(p, { memoryVersion: 2 });
    expect(res.installed).toContain(COORDINATOR);
    expect(localHalfState(p).v2Marker).toBe(true);
  });
});

describe('asset drift follows the checked project version (C3)', () => {
  const config = { platforms: ['claude'] } as unknown as SetupConfig;

  it('is clean on a V1 project installed in V1', async () => {
    const p = project();
    await install(p);
    expect(await computeUsedAssetsChanged(p, config)).toBe(false);
  });

  it('is clean on a V2 project installed in V2', async () => {
    const p = project();
    markV2(p);
    await install(p);
    expect(await computeUsedAssetsChanged(p, config)).toBe(false);
  });

  it('reads a V2 project still holding V1 texts as drifted', async () => {
    const p = project();
    await install(p, 1);
    markV2(p);
    expect(await computeUsedAssetsChanged(p, config)).toBe(true);
  });
});
