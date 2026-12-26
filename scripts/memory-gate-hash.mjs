#!/usr/bin/env node
/**
 * The memory hash (plan hafiza-en-iyi C8): the ONE place it is computed. gate.ts and the release
 * check (scripts/check-memory-gate.mjs) import it; nothing else recomputes it.
 *
 *   node scripts/memory-gate-hash.mjs [repoRoot] [--json]     -> <64 hex>  |  {"memoryHash":"<64 hex>"}
 *
 * Exports (stable):
 *   MEMORY_GLOBS                 the roots: the memory modules themselves (the hook and sleep commands included)
 *   EXCLUDE                      the only way out of the hash: modules that cannot shape a hook turn's output
 *                                or what recall and the judge read, each with the reason verified from its call
 *                                sites. The walk stops there
 *   IGNORE                       files that import the recall engine but are NOT memory code (the importers
 *                                drift check only), each with its reason
 *   memoryFiles(repoRoot)        THE file set, the one place it is computed: the roots plus their WHOLE relative-
 *                                import closure (static, `export … from`, type-only, side-effect, dynamic and
 *                                require imports; `.js` read as `.ts`/`.tsx`, extensionless and `index.ts`
 *                                resolved), every module the hook process can load, minus EXCLUDE.
 *                                memoryHash and dirtyMemoryFiles both go through it, so a new import anywhere in
 *                                the closure is hashed the moment it is written
 *   memoryHash(repoRoot)         sha256 over the sorted path and WORKING-TREE content of every file of
 *                                memoryFiles: tracked (`git ls-files`) and untracked-not-ignored
 *                                (`git ls-files --others --exclude-standard`), so it is the hash of the tree that
 *                                is built and packed, committed or not
 *   dirtyMemoryFiles(repoRoot)   files of memoryFiles whose working tree differs from HEAD, or that are
 *                                untracked (buildOf refuses a tree with any)
 *   unmatchedRecallImporters(repoRoot)
 *                                the other direction: src files whose relative imports RESOLVE to
 *                                src/lib/recall.ts, recall-judge.ts or recall-judged.ts and that are neither in
 *                                memoryFiles nor ignored
 *
 * Limits (stated in eval/memory-gate/README.md): package-lock.json and the build config are not hashed,
 * so a dependency bump in the embedding or tokenizer path changes recall without changing this hash;
 * and a change in an EXCLUDE module (or in what only it imports) does not change the hash.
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

/**
 * The ONLY way out of the hash. The walk is total: every module the hook process can load through a
 * relative import of a root (hook.ts and sleep.ts walked) is hashed, unless it is named here. An
 * entry is a module whose code cannot shape what a hook turn prints (session-start, user-prompt-submit,
 * subagent-start, pre-tool output) or what recall and the judge read; the reason says how that was
 * verified from its call sites. The walk stops at an entry, so what only it imports is not hashed
 * either (anything else that imports those files still pulls them in). When unsure, a module is hashed:
 * over-hashing costs an extra exam run, under-hashing ships a regression.
 */
export const EXCLUDE = Object.freeze({
  'src/lib/apps/share/host.ts': 'the GitHub app-sharing host. On the hook path its only importer is apps/share/shared.ts, of which the hook calls sharedWithMe(home, repo) (a snapshot-file read); shared.ts takes from host.ts only the HostError class and types. The host itself is built by apps/share/publish.ts and install.ts, which nothing in the closure imports',
  'src/server/voice-speak.ts': 'the Mac\'s text-to-speech. Its only importer in the closure is automations/routine-posts.ts, by a dynamic import that runs only when a routine\'s posted result carries a dream-voice block (c71cc5521); the hook never posts a routine, and through its route import (routes/agent-voice.ts) it pulled the whole voice and phone-server layer into the closure; no hook output or recall input passes through it',
  'src/lib/threads/feed.ts': 'the Threads reading list. Its only importer in the closure is automations/runner.ts, for runToldInThreads, called in one place: runAutomationInner, when a routine\'s run ends. The hook takes only text and argument helpers from the runner and never runs a routine; no hook output or recall input passes through it',
  'src/lib/onboarding/download.ts': 'the pinned-binary downloader. Its only importer in the closure is handsfree/mac/tunnel.ts, which uses downloadVerified to fetch the cloudflared binary; no hook output or recall input passes through it',
});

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
  'src/lib/learn-judge.ts': 'the learn command\'s judge (does a sentence become a rule), not delivery',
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
  'src/server/recall-worker/ops.ts': 'the dashboard server\'s recall worker; it runs the same hybridPromptRecall and judgeShortlist the hook runs (hashed), and the measured hooks never ask a live server',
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

/** Every relative import specifier of a source text: static, `export … from`, type-only, side-effect, dynamic, require. */
const IMPORT_SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;

/** A relative specifier of `fileRel` as a repo path present in `have`, or null (a package or a missing file). */
export function resolveImport(fileRel, spec, have) {
  const base = posix.normalize(posix.join(posix.dirname(fileRel), spec));
  const tries = [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), base.replace(/\.mjs$/, '.mts'), base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`];
  return tries.find((t) => have.has(t)) ?? null;
}

/** The repo paths a source file imports (relative only), resolved. */
export function importsOf(root, fileRel, have) {
  let text;
  try { text = readFileSync(join(root, fileRel), 'utf-8'); } catch { return []; }
  const out = new Set();
  for (const m of text.matchAll(IMPORT_SPEC)) {
    const r = resolveImport(fileRel, m[1], have);
    if (r) out.add(r);
  }
  return [...out];
}

/** THE file set of the hash: the roots plus their whole relative-import closure, minus EXCLUDE (the walk stops there). */
export function memoryFiles(repoRoot) {
  const root = resolve(repoRoot);
  const all = repoPaths(root);
  const have = new Set(all);
  const excluded = (f) => Object.prototype.hasOwnProperty.call(EXCLUDE, f);
  const roots = all.filter(isMemoryPath);
  for (const r of roots) if (excluded(r)) throw new Error(`memory-gate-hash: ${r} is a root (MEMORY_GLOBS) and cannot be excluded`);
  const seen = new Set(roots);
  const queue = [...roots];
  while (queue.length) {
    const f = queue.pop();
    for (const n of importsOf(root, f, have)) if (!seen.has(n) && !excluded(n)) { seen.add(n); queue.push(n); }
  }
  return [...seen].sort();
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
  const files = new Set(memoryFiles(root));
  const recs = out.split('\0');
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r) continue;
    const code = r.slice(0, 2);
    const path = r.slice(3);
    if (code[0] === 'R' || code[0] === 'C') i++; // the next record is the old name
    if (files.has(path)) dirty.add(path);
  }
  return [...dirty].sort();
}

/** The recall engine's entry points: an import counts only when it RESOLVES to one of these (a route file named recall.js is not the engine). */
export const RECALL_ENGINE = Object.freeze(['src/lib/recall.ts', 'src/lib/recall-judge.ts', 'src/lib/recall-judged.ts']);

export function unmatchedRecallImporters(repoRoot) {
  const root = resolve(repoRoot);
  const all = repoPaths(root);
  const have = new Set(all);
  const hashed = new Set(memoryFiles(root));
  const out = [];
  for (const p of all) {
    if (!p.startsWith('src/') || !/\.(ts|tsx|mts|js|mjs)$/.test(p)) continue;
    if (hashed.has(p) || Object.prototype.hasOwnProperty.call(IGNORE, p)) continue;
    if (!existsSync(join(root, p))) continue;
    if (importsOf(root, p, have).some((t) => RECALL_ENGINE.includes(t))) out.push(p);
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
