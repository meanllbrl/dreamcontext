#!/usr/bin/env node
/**
 * The load hash (plan yeniden-indirme-kok C8): the ONE place it is computed. The load gate's
 * receipt (eval/load-gate/RECEIPT.json) is bound to it, so a change to what decides how often
 * the app downloads what it already holds needs a new `npm run verify:refetch-load`.
 *
 *   node scripts/load-gate-hash.mjs [repoRoot] [--json]   -> <64 hex> | {"loadHash":"<64 hex>"}
 *
 * The load surface: the transcript index (C1), the change numbers and their tables (C2), the light
 * lists and ETag (C3), the client hub and its query table (C4), the covered page (C6). Call sites
 * (C5) are guarded by the unit tests (query-kinds, query-defaults), not by this hash: hashing every
 * hook would ask for a browser run on any page edit.
 *
 * sha256 over the sorted path and WORKING-TREE content of every file matched, committed or not.
 * Plain node, no dependencies.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { globToRegex } from './memory-gate-hash.mjs';

export const LOAD_GLOBS = Object.freeze([
  // C1: the transcript index.
  'src/lib/transcript-locate.ts',
  'src/server/transcript-index.ts',
  // C2: the change numbers.
  'src/lib/live-data/*.ts',
  'src/server/live-revs.ts',
  'src/server/routes/changes.ts',
  // C3: ETag and the light lists.
  'src/server/middleware.ts',
  'src/lib/knowledge-index.ts',
  // C4: the client hub, its query table and the client defaults.
  'dashboard/src/lib/instanceQueryClient.ts',
  'dashboard/src/lib/changeFeedHub.ts',
  'dashboard/src/lib/queryKinds.ts',
  'dashboard/src/hooks/useChangeFeed.ts',
  // C6: the covered page.
  'dashboard/src/lib/pageCovered.ts',
]);

const MATCHERS = LOAD_GLOBS.map(globToRegex);

export function loadFiles(repoRoot) {
  const out = execFileSync('git', ['-C', repoRoot, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf-8', maxBuffer: 1 << 28 });
  return [...new Set(out.split('\0').filter(Boolean))].filter((p) => MATCHERS.some((re) => re.test(p))).sort();
}

export function loadHash(repoRoot) {
  const root = resolve(repoRoot);
  const h = createHash('sha256');
  h.update('dreamcontext-load-hash-v1\n');
  for (const p of loadFiles(root)) {
    let st = null;
    try { st = lstatSync(join(root, p)); } catch { /* tracked, deleted in the working tree */ }
    if (!st || !st.isFile()) { h.update(`${p}\0-\0`); continue; }
    const body = readFileSync(join(root, p));
    h.update(`${p}\0${body.length}\0`);
    h.update(body);
  }
  return h.digest('hex');
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const root = args.find((a) => !a.startsWith('--')) ?? resolve(fileURLToPath(import.meta.url), '..', '..');
  try {
    const hash = loadHash(root);
    console.log(args.includes('--json') ? JSON.stringify({ loadHash: hash }) : hash);
  } catch (e) {
    console.error(`load-gate-hash: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
