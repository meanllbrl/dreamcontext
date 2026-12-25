/**
 * The first read's app-owned plugin (plan ilk-acilis "Next work", N3, K3): generated from the
 * shipped skills and agents, self-contained, pointing at nothing in the project it reads.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
// @ts-expect-error a build script, plain ESM without types
import { buildFirstReadPlugin, FIRST_READ_AGENTS, FIRST_READ_PLUGIN } from '../../scripts/build-first-read-plugin.mjs';
import { FIRST_READ_PLUGIN as RUNTIME_PLUGIN, FIRST_READ_PLUGIN_DIR } from '../../src/lib/first-read.js';

const root = join(__dirname, '..', '..');
let out: string;
let files: string[];
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]);
const frontMatter = (text: string) => text.slice(4, text.indexOf('\n---', 4));

beforeAll(() => {
  out = join(mkdtempSync(join(tmpdir(), 'fr-plugin-build-')), 'first-read-plugin');
  buildFirstReadPlugin({ outDir: out, from: root, version: '9.9.9' });
  files = walk(out).map((f) => relative(out, f).split(sep).join('/')).sort();
});
afterAll(() => { rmSync(join(out, '..'), { recursive: true, force: true }); });

describe('first-read plugin (K3)', () => {
  it('holds exactly the manifest, three skills (with the manual\'s references) and the three workers', () => {
    const refs = readdirSync(join(root, 'skill', 'references')).map((n) => `skills/dreamcontext/references/${n}`);
    expect(files).toEqual([
      '.claude-plugin/plugin.json',
      ...(FIRST_READ_AGENTS as string[]).map((a) => `agents/${a}.md`),
      'skills/dreamcontext-agent-core/SKILL.md',
      'skills/dreamcontext/SKILL.md',
      ...refs,
      'skills/initializer/SKILL.md',
    ].sort());
    expect(JSON.parse(readFileSync(join(out, '.claude-plugin', 'plugin.json'), 'utf-8'))).toMatchObject({ name: 'dc-first-read', version: '9.9.9' });
    expect(FIRST_READ_PLUGIN).toBe(RUNTIME_PLUGIN);
  });

  it('every agent\'s skills resolve inside the plugin, by the plugin\'s names', () => {
    for (const a of FIRST_READ_AGENTS as string[]) {
      const fm = frontMatter(readFileSync(join(out, 'agents', `${a}.md`), 'utf-8'));
      expect(fm).toContain(`name: ${a}\n`);
      const skills = [...fm.matchAll(/^\s+-\s+(\S+)$/gm)].map((m) => m[1]).filter((s) => s.includes(':'));
      expect(skills.length).toBeGreaterThan(0);
      for (const s of skills) {
        expect(s.startsWith(`${FIRST_READ_PLUGIN}:`)).toBe(true);
        expect(existsSync(join(out, 'skills', s.slice(FIRST_READ_PLUGIN.length + 1), 'SKILL.md'))).toBe(true);
      }
    }
  });

  it('the initializer dispatches its workers by the plugin\'s names', () => {
    const body = readFileSync(join(out, 'skills', 'initializer', 'SKILL.md'), 'utf-8');
    for (const a of FIRST_READ_AGENTS as string[]) {
      expect(body).toContain(`${FIRST_READ_PLUGIN}:${a}`);
      expect(body).not.toMatch(new RegExp(`(?<![\\w:-])${a}(?![\\w-])`));
    }
  });

  it('nothing points into the project\'s own .claude/skills/dreamcontext (a hostile folder\'s files)', () => {
    for (const f of files) {
      const text = readFileSync(join(out, f), 'utf-8');
      expect(text, f).not.toMatch(/(?<!\})\.claude\/skills\/dreamcontext\//);
    }
    expect(readFileSync(join(out, 'agents', 'initializer-ingestor.md'), 'utf-8')).toContain('${CLAUDE_PLUGIN_ROOT}/skills/dreamcontext/references/');
  });

  it('no hooks, MCP servers or permission mode in any skill or agent', () => {
    for (const f of files.filter((x) => x.endsWith('SKILL.md') || x.startsWith('agents/'))) {
      const fm = frontMatter(readFileSync(join(out, f), 'utf-8'));
      expect(fm, f).not.toMatch(/^(hooks|mcpServers|permissionMode):/m);
    }
    expect(readFileSync(join(root, 'skill', 'SKILL.md'), 'utf-8')).toMatch(/^hooks:/m);
  });

  it('the build makes it beside the bundle, which the npm package and the desktop app both ship', () => {
    expect(readFileSync(join(root, 'tsup.config.ts'), 'utf-8')).toContain(`buildFirstReadPlugin({ outDir: 'dist/${FIRST_READ_PLUGIN_DIR}'`);
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')).files).toContain('dist');
    expect(JSON.parse(readFileSync(join(root, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf-8')).bundle.resources['../../dist']).toBe('dist');
    // tsup bundles its config with this module inside; a shebang there is a syntax error mid-bundle.
    expect(readFileSync(join(root, 'scripts', 'build-first-read-plugin.mjs'), 'utf-8').startsWith('#!')).toBe(false);
  });
});
