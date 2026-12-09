#!/usr/bin/env node
/**
 * Freezes the base for the nothing-lost `briefings`, `events` and `hook` targets (talimat-yuku K1):
 * copies the base tree's instruction sources and a compose-turn render dir into
 * tmp/instructions-slim/baseline/ with a SHA256SUMS manifest. Run ONCE, on the base tree, before any
 * instruction edit; nothing-lost refuses a baseline that moved since.
 *
 *   node scripts/prompt-load/freeze-base.mjs <base-render-dir>
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'tmp', 'instructions-slim', 'baseline');
const renderDir = process.argv[2] ? resolve(process.argv[2]) : null;
if (!renderDir || !existsSync(join(renderDir, 'manifest.json'))) {
  console.error('usage: node scripts/prompt-load/freeze-base.mjs <base-render-dir> (a compose-turn --out dir)');
  process.exit(2);
}

const SKILLS = ['skill', 'skill-apps', 'skill-council', 'skill-curator', 'skill-deep-research', 'skill-design',
  'skill-draw', 'skill-goal-skill', 'skill-initializer', 'skill-multi-review', 'skill-sync', 'skill-video-watching'];
const sources = [
  ['src/server/chat-surface.ts', 'chat-surface.ts'],
  ['src/server/chat-modes.ts', 'chat-modes.ts'],
  ['skill/references/super-orchestration.md', 'super-orchestration.md'],
  ...SKILLS.map((d) => [`${d}/SKILL.md`, `${d}.SKILL.md`]),
];

mkdirSync(OUT, { recursive: true });
const sums = [];
const put = (from, name) => {
  copyFileSync(from, join(OUT, name));
  sums.push(`${createHash('sha256').update(readFileSync(join(OUT, name))).digest('hex')}  ${name}`);
};
for (const [rel, name] of sources) if (existsSync(join(ROOT, rel))) put(join(ROOT, rel), name);
const walk = (d) => {
  for (const n of readdirSync(d).sort()) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (n.endsWith('.txt')) put(p, `render.${relative(renderDir, p).replace(/\//g, '.')}`);
  }
};
walk(renderDir);
writeFileSync(join(OUT, 'SHA256SUMS'), `${sums.join('\n')}\n`);
console.log(`froze ${sums.length} files into ${relative(ROOT, OUT)}`);
