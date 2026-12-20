import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import matter from 'gray-matter';
import { installCoreForPlatform } from '../../src/cli/commands/install-skill.js';
import { emptyManifest, type Manifest } from '../../src/lib/manifest.js';
import { AGENT_CORE_SKILL } from '../../src/lib/catalog.js';
import { loadSkillDocs } from '../../src/lib/recall.js';
import { MEMORY_WRITE_LINE, RECALL_GUIDANCE, TASK_CREATE_GUIDANCE } from '../../src/lib/agent-guidance.js';

/**
 * Spec for `dreamcontext-agent-core`: the small skill dreamcontext's own
 * sub-agents preload instead of the full 70 KB `dreamcontext` skill.
 *
 * What is pinned and why:
 *  - it ships and installs through the same core pipeline as the other core
 *    skills (repo-root folder, package.json `files`, manifest kind `core`), or an
 *    agent naming it in `skills:` would start without it;
 *  - it stays preloadable: Claude Code refuses to preload a skill that sets
 *    `disable-model-invocation: true`;
 *  - it stays SMALL (the whole point) and says recall/task essentials in the
 *    exact words the SubagentStart briefing uses, so the two never drift apart;
 *  - skill recall never surfaces it in the main session, which already carries
 *    the full skill.
 */

const ROOT = join(__dirname, '..', '..');
const SKILL_PATH = join(ROOT, 'skill-agent-core', 'SKILL.md');
// 6,144 -> 6,500 (2026-11-22, local cut yerel-21kas-b): global-uye-ogrenme's member-rule rows (measured 6,471 on its own branch).
// 6,500 -> 6,700 (2026-12-15, hafiza-yeni-yon Lane L): the live write door line, MEMORY_WRITE_LINE (267 bytes + a blank line).
// 6,700 -> 7,000 (2026-12-17, baslik-okuma): the long-files-by-heading line (owner rule 7wdrmcbi2l, ~260 bytes + a blank line).
const MAX_BYTES = 7_000;

const raw = (): string => readFileSync(SKILL_PATH, 'utf-8');

describe('agent-core skill: the shipped file', () => {
  it('ships at the repo root and is listed in package.json files', () => {
    expect(existsSync(SKILL_PATH)).toBe(true);
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8')) as { files: string[] };
    expect(pkg.files).toContain('skill-agent-core');
  });

  it('frontmatter name is the single shared constant', () => {
    expect(matter(raw()).data.name).toBe(AGENT_CORE_SKILL);
  });

  it('is hidden from the slash menu but stays preloadable', () => {
    const data = matter(raw()).data as Record<string, unknown>;
    expect(data['user-invocable']).toBe(false);
    expect(data['disable-model-invocation']).toBeUndefined();
  });

  it(`stays small: at most ${MAX_BYTES} bytes`, () => {
    expect(Buffer.byteLength(raw(), 'utf-8')).toBeLessThanOrEqual(MAX_BYTES);
  });

  it('contains no em dash', () => {
    expect(raw()).not.toContain('\u2014');
  });

  it('uses the briefing\'s exact task-creation wording', () => {
    expect(raw()).toContain(TASK_CREATE_GUIDANCE);
  });

  // skill-denetimi (2026-12-19): the recall and write lines ride in every sub-agent briefing (full
  // and lean); the skill points at them instead of carrying a second copy.
  it('leaves the recall and write lines to the briefing, pointing at them', () => {
    expect(raw()).not.toContain(RECALL_GUIDANCE);
    expect(raw()).not.toContain(MEMORY_WRITE_LINE);
    expect(raw()).toContain('ride in your sub-agent briefing');
  });

  it('points at the full manual and carries the path-safety rule', () => {
    const b = raw();
    expect(b).toContain('.claude/skills/dreamcontext/SKILL.md');
    expect(b).toContain('dreamcontext memory recall');
    expect(b.toLowerCase()).toContain('symlink');
  });

  // An agent is a routable entity since 0.31.0: a sub-agent that cannot name it
  // shadow-builds one as an automation manifest or a person.
  it('routes an agent to `agents create` and keeps the automation bound to one', () => {
    const b = raw();
    expect(b).toContain('- Agent (who does the work');
    expect(b).toContain('dreamcontext agents create <slug>');
    // The call carries its required --title (instruction-commands-exist, plan hafiza-uyum-goc C2).
    expect(b).toContain('dreamcontext automations create <slug> --title "<t>" --agent <agent>');
    expect(b).toContain('agents/      <slug>.md');
  });
});

describe('agent-core skill: install wiring and recall exclusion', () => {
  let projectRoot: string;
  let manifest: Manifest;

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = join(tmpdir(), `ac-agent-core-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    projectRoot = realpathSync(dir);
    manifest = emptyManifest();
    // The main tree is the V2 text; a project with no brain is V1 and gets the overlay (plan hafiza-v2-ayar D4).
    await installCoreForPlatform('claude', projectRoot, manifest, { memoryVersion: 2 });
  });

  afterAll(() => {
    vi.restoreAllMocks();
    rmSync(projectRoot, { recursive: true, force: true });
  });

  it(`installs to .claude/skills/${AGENT_CORE_SKILL}/SKILL.md, byte-identical to the source`, () => {
    const installed = join(projectRoot, '.claude', 'skills', AGENT_CORE_SKILL, 'SKILL.md');
    expect(existsSync(installed)).toBe(true);
    expect(readFileSync(installed, 'utf-8')).toBe(raw());
  });

  it('a V1 project gets the V1 overlay copy byte for byte (plan hafiza-v2-ayar D4)', async () => {
    const v1Root = realpathSync(mkdtempSync(join(tmpdir(), 'ac-agent-core-v1-')));
    try {
      await installCoreForPlatform('claude', v1Root, emptyManifest(), { memoryVersion: 1 });
      const overlay = join(ROOT, 'assets', 'memory-v1', 'skill-agent-core', 'SKILL.md');
      const expected = existsSync(overlay) ? readFileSync(overlay, 'utf-8') : raw();
      expect(readFileSync(join(v1Root, '.claude', 'skills', AGENT_CORE_SKILL, 'SKILL.md'), 'utf-8')).toBe(expected);
    } finally {
      rmSync(v1Root, { recursive: true, force: true });
    }
  });

  it('is recorded in the manifest as kind `core`', () => {
    const entry = manifest.files[`.claude/skills/${AGENT_CORE_SKILL}/SKILL.md`];
    expect(entry).toBeDefined();
    expect(entry.kind).toBe('core');
  });

  it('never surfaces in skill recall, while an ordinary pack skill still does', () => {
    const skillsRoot = join(projectRoot, '.claude', 'skills');
    mkdirSync(join(skillsRoot, 'northwind-pack'), { recursive: true });
    writeFileSync(
      join(skillsRoot, 'northwind-pack', 'SKILL.md'),
      '---\nname: northwind-pack\ndescription: A fictional pack for this test.\n---\n\nBody.\n',
    );
    const slugs = loadSkillDocs(skillsRoot).map((d) => d.slug);
    expect(slugs).not.toContain(AGENT_CORE_SKILL);
    expect(slugs).toContain('northwind-pack');
  });
});
