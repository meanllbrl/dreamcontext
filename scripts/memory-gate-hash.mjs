#!/usr/bin/env node
/**
 * The memory hash (plan hafiza-en-iyi C8): the ONE place it is computed. gate.ts and the release
 * check (scripts/check-memory-gate.mjs) import it; nothing else recomputes it.
 *
 *   node scripts/memory-gate-hash.mjs [repoRoot] [--json]     -> <64 hex>  |  {"memoryHash":"<64 hex>"}
 *
 * Exports (stable):
 *   MEMORY_GLOBS                 the files that are memory code
 *   IGNORE                       files that import the recall engine but are NOT memory code, each with its reason
 *   memoryFiles(repoRoot)        the sorted repo paths the hash covers
 *   memoryHash(repoRoot)         sha256 over the sorted path and WORKING-TREE content of every file the globs
 *                                match: tracked (`git ls-files`) and untracked-not-ignored
 *                                (`git ls-files --others --exclude-standard`), so it is the hash of the tree that
 *                                is built and packed, committed or not
 *   dirtyMemoryFiles(repoRoot)   matched files whose working tree differs from HEAD, or that are untracked
 *                                (buildOf refuses a tree with any)
 *   unmatchedRecallImporters(repoRoot)
 *                                the drift check: tracked or untracked src files whose relative imports
 *                                RESOLVE to src/lib/recall.ts, recall-judge.ts or recall-judged.ts and are
 *                                neither matched nor ignored
 *
 * Limit (stated in eval/memory-gate/README.md): package-lock.json and the build config are not hashed,
 * so a dependency bump in the embedding or tokenizer path changes recall without changing this hash.
 *
 * Plain node, no dependencies.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Memory code: the hook command, the recall engine and judge, embeddings, rules delivery and store,
 *  patterns, hook delivery, the team roster, the About-header module, the recall mode resolver. */
export const MEMORY_GLOBS = Object.freeze([
  'src/cli/commands/hook.ts',
  // The recall mode resolver (resolveRecallMode) lives here; the hook imports it from this file.
  'src/cli/commands/sleep.ts',
  'src/lib/recall*.ts',
  'src/lib/embeddings/**',
  'src/lib/federation-recall.ts',
  'src/lib/rules-store.ts',
  'src/lib/rules-delivery.ts',
  'src/lib/patterns.ts',
  'src/lib/hook-delivery.ts',
  'src/lib/agents/team-roster.ts',
  // The About-header module (aboutHeads) and the Super brief's skill line (I0).
  'src/lib/super/types.ts',
  // The Super brief's skill line (I0) rides the chat modes.
  'src/server/chat-modes.ts',
  // The judge's "needed when" lines (recall-judged reads them).
  'src/lib/when-lines.ts',
]);

/** Files that import the recall engine and are deliberately NOT memory code (the drift test reads this). */
export const IGNORE = Object.freeze({
  'src/cli/commands/embed.ts': 'the `embed` CLI: builds indexes on request, never runs on a prompt turn',
  'src/cli/commands/learn.ts': 'the learn CLI reads recall for its own listing; rule delivery is rules-delivery.ts',
  'src/cli/commands/memory.ts': 'the `memory recall` CLI: agent-search cases measure it, the gate slice does not',
  'src/cli/commands/recall-cloud.ts': 'the cloud-index settings CLI',
  'src/cli/commands/reflect.ts': 'reflection, not delivery',
  'src/cli/commands/taxonomy.ts': 'the taxonomy CLI',
  'src/lib/apps/tool-index.ts': 'the app tools line (BM25 over installed apps), not memory recall',
  'src/lib/assistant/brains.ts': 'the assistant\'s brain list',
  'src/lib/federation-digest.ts': 'the peer digest writer (sleep side), not the live read',
  'src/lib/owner-words.ts': 'the owner-words ledger (sleep side)',
  'src/lib/reflection.ts': 'reflection, not delivery',
  'src/lib/session-digest.ts': 'session digests (sleep side)',
  'src/server/corpus-memo.ts': 'the dashboard server\'s corpus cache; the measured hooks never ask a live server',
  'src/server/routes/assistant.ts': 'dashboard route',
  'src/server/routes/embeddings.ts': 'dashboard route',
  'src/server/routes/recall-cloud.ts': 'dashboard route (cloud-index settings)',
  'src/server/routes/recall-options.ts': 'dashboard route (recall settings page)',
  'src/server/routes/recall.ts': 'dashboard route; it runs the same hybridPromptRecall the hook runs, which is hashed',
  'src/server/index.ts': 'wires the dashboard routes (recall via the live server); the measured hooks never ask a live server',
});

/** A glob of this file's form (`*` within a segment, `**` across segments) as a regex. */
export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
      else re += '[^/]*';
    } else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const MATCHERS = MEMORY_GLOBS.map(globToRegex);
export const isMemoryPath = (p) => MATCHERS.some((re) => re.test(p));

function git(repoRoot, args) {
  return execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf-8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Tracked and untracked-not-ignored paths of the repo (repo-relative, `/`-separated). */
export function repoPaths(repoRoot) {
  const out = git(repoRoot, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  return [...new Set(out.split('\0').filter(Boolean))].sort();
}

export function memoryFiles(repoRoot) {
  return repoPaths(resolve(repoRoot)).filter(isMemoryPath);
}

export function memoryHash(repoRoot) {
  const root = resolve(repoRoot);
  const h = createHash('sha256');
  h.update('dreamcontext-memory-hash-v1\n');
  for (const p of memoryFiles(root)) {
    const abs = join(root, p);
    let st = null;
    try { st = lstatSync(abs); } catch { /* tracked, deleted in the working tree */ }
    if (!st || !st.isFile()) { h.update(`${p}\0-\0`); continue; }
    const body = readFileSync(abs);
    h.update(`${p}\0${body.length}\0`);
    h.update(body);
  }
  return h.digest('hex');
}

export function dirtyMemoryFiles(repoRoot) {
  const root = resolve(repoRoot);
  const out = git(root, ['status', '--porcelain', '-z', '--untracked-files=all']);
  const dirty = new Set();
  const recs = out.split('\0');
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r) continue;
    const code = r.slice(0, 2);
    const path = r.slice(3);
    if (code[0] === 'R' || code[0] === 'C') i++; // the next record is the old name
    if (isMemoryPath(path)) dirty.add(path);
  }
  return [...dirty].sort();
}

/** The recall engine's entry points: an import counts only when it RESOLVES to one of these (a route file named recall.js is not the engine). */
export const RECALL_ENGINE = Object.freeze(['src/lib/recall.ts', 'src/lib/recall-judge.ts', 'src/lib/recall-judged.ts']);
const IMPORT_SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g;

/** Repo paths of the recall engine a source file imports (relative specifiers resolved, `.js` read as `.ts`). */
export function recallEngineImports(fileRel, text) {
  const out = new Set();
  for (const m of text.matchAll(IMPORT_SPEC)) {
    const target = posix.normalize(posix.join(posix.dirname(fileRel), m[1])).replace(/\.js$/, '.ts');
    if (RECALL_ENGINE.includes(target)) out.add(target);
  }
  return [...out];
}

export function unmatchedRecallImporters(repoRoot) {
  const root = resolve(repoRoot);
  const out = [];
  for (const p of repoPaths(root)) {
    if (!p.startsWith('src/') || !/\.(ts|tsx|mts|js|mjs)$/.test(p)) continue;
    if (isMemoryPath(p) || Object.prototype.hasOwnProperty.call(IGNORE, p)) continue;
    const abs = join(root, p);
    if (!existsSync(abs)) continue;
    if (recallEngineImports(p, readFileSync(abs, 'utf-8')).length > 0) out.push(p);
  }
  return out;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const root = args.find((a) => !a.startsWith('--')) ?? resolve(fileURLToPath(import.meta.url), '..', '..');
  try {
    const hash = memoryHash(root);
    console.log(args.includes('--json') ? JSON.stringify({ memoryHash: hash }) : hash);
  } catch (e) {
    console.error(`memory-gate-hash: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
