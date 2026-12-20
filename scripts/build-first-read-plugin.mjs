/**
 * Builds the app-owned plugin the project's first read runs with (plan ilk-acilis "Next work",
 * N3, K3): `dist/first-read-plugin/`, passed to that child as `--plugin-dir` while every setting
 * source of the folder is off (`--setting-sources ''`). The child then finds the initializer and
 * its manual in the app, never in the project's own `.claude/`.
 *
 * Generated from the shipped sources at every build (tsup's onSuccess), so it never drifts:
 *   skills/initializer/                <- skill-initializer/SKILL.md
 *   skills/dreamcontext/               <- skill/SKILL.md (its `hooks:` dropped) + skill/references/
 *   skills/dreamcontext-agent-core/    <- skill-agent-core/SKILL.md
 *   agents/initializer-{scout,ingestor,verifier}.md <- agents/
 *
 * Every pointer into a project's `.claude/skills/dreamcontext/` becomes the plugin's own copy
 * (`${CLAUDE_PLUGIN_ROOT}`, which Claude Code fills in a plugin skill's text: measured): in a
 * hostile folder those project paths are the folder's own files. Claude Code names a plugin's
 * skills and agents `<plugin>:<name>`, so the agents' `skills:` lines and the initializer's
 * mentions of its workers are rewritten to those names. An agent keeps no `hooks`,
 * `mcpServers` or `permissionMode` key: the read's envelope is the spawn's alone.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIRST_READ_PLUGIN = 'dc-first-read';
export const FIRST_READ_AGENTS = ['initializer-scout', 'initializer-ingestor', 'initializer-verifier'];
/** Source folder of each skill in the plugin. */
export const FIRST_READ_SKILLS = { initializer: 'skill-initializer', dreamcontext: 'skill', 'dreamcontext-agent-core': 'skill-agent-core' };
/** Front-matter keys an agent or skill of the plugin never carries. */
export const STRIPPED_KEYS = ['hooks', 'mcpServers', 'permissionMode'];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_MANUAL = /(?:\.\/)?\.claude\/skills\/dreamcontext\//g;

function splitFrontMatter(text) {
  const end = text.indexOf('\n---', 4);
  if (!text.startsWith('---\n') || end < 0) throw new Error('file has no front matter');
  return { head: text.slice(0, end + 1), rest: text.slice(end + 1) };
}

/** Drops a top-level front-matter key and its indented block. */
export function stripKeys(text, keys = STRIPPED_KEYS) {
  const { head, rest } = splitFrontMatter(text);
  const lines = head.slice(0, -1).split('\n');
  const out = [];
  let dropping = false;
  for (const line of lines) {
    const top = /^([A-Za-z][\w-]*):/.exec(line);
    if (top) dropping = keys.includes(top[1]);
    else if (line !== '' && !/^\s/.test(line)) dropping = false;
    if (!dropping) out.push(line);
  }
  return out.join('\n') + '\n' + rest;
}

/** An agent file's `skills:` list, every entry named as the plugin exposes it. */
export function namespaceAgentSkills(text) {
  const { head, rest } = splitFrontMatter(text);
  const mapped = head.replace(/^(skills:\n)((?:[ \t]+-[^\n]*\n?)+)/m, (_m, key, items) => {
    const names = [...items.matchAll(/^[ \t]+-[ \t]*([^\s#]+)/gm)].map((m) => m[1].replace(new RegExp(`^${FIRST_READ_PLUGIN}:`), ''));
    const out = [...new Set(names.map((n) => `${FIRST_READ_PLUGIN}:${n}`))];
    return `${key}${out.map((n) => `  - ${n}`).join('\n')}${items.endsWith('\n') ? '\n' : ''}`;
  });
  return mapped + rest;
}

/** The workers named as the plugin exposes them. */
export function namespaceWorkers(text) {
  let out = text;
  for (const a of FIRST_READ_AGENTS) {
    out = out.replace(new RegExp(`(?<![\\w:-])${a}(?![\\w-])`, 'g'), `${FIRST_READ_PLUGIN}:${a}`);
  }
  return out;
}

/** Every pointer into a project's `.claude/skills/dreamcontext/` names the plugin's own copy. */
export function pluginManualPaths(text) {
  return text.replace(PROJECT_MANUAL, '${CLAUDE_PLUGIN_ROOT}/skills/dreamcontext/');
}

/** The body only: a front matter's `name:` stays the plain name the plugin namespaces itself. */
function fix(text) {
  const { head, rest } = splitFrontMatter(text);
  return head + pluginManualPaths(namespaceWorkers(rest));
}

export function buildFirstReadPlugin({ outDir = resolve(root, 'dist', 'first-read-plugin'), from = root, version = '0.0.0' } = {}) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, '.claude-plugin'), { recursive: true });
  writeFileSync(join(outDir, '.claude-plugin', 'plugin.json'), JSON.stringify({
    name: FIRST_READ_PLUGIN,
    version,
    description: 'dreamcontext first read: the initializer, its workers and the manual, from the app.',
  }, null, 2) + '\n');
  for (const [name, src] of Object.entries(FIRST_READ_SKILLS)) {
    const dir = join(outDir, 'skills', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), fix(stripKeys(readFileSync(join(from, src, 'SKILL.md'), 'utf-8'))));
    if (name === 'dreamcontext') {
      cpSync(join(from, src, 'references'), join(dir, 'references'), { recursive: true });
    }
  }
  mkdirSync(join(outDir, 'agents'), { recursive: true });
  for (const a of FIRST_READ_AGENTS) {
    writeFileSync(join(outDir, 'agents', `${a}.md`), fix(namespaceAgentSkills(stripKeys(readFileSync(join(from, 'agents', `${a}.md`), 'utf-8')))));
  }
  return outDir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
  console.log(`first-read plugin: ${buildFirstReadPlugin({ version: pkg.version })}`);
}
