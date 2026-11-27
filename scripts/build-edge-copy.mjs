#!/usr/bin/env node
/**
 * Bundles the edge copy's Worker (src/lib/shares/edge/worker.ts) into dist/edge-copy/worker.mjs,
 * the module deploy.ts uploads to the owner's account (plan tahta-uyku-kopya W1). The viewer's
 * static assets are not copied here: deploy.ts reads the same `share.html` closure the live
 * share serves (board-kind.ts viewerAssets), so the two can never differ.
 *
 * `__EDGE_TEST__` is false in the deployed bundle, so every test-only branch (a wider origin
 * pattern, a fixed clock) is cut out of it; tests build their own bundle with it true.
 */
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function buildEdgeWorker({ test = false, outfile = resolve(root, 'dist', 'edge-copy', 'worker.mjs') } = {}) {
  mkdirSync(dirname(outfile), { recursive: true });
  await build({
    entryPoints: [resolve(root, 'src', 'lib', 'shares', 'edge', 'worker.ts')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    minifySyntax: true,
    legalComments: 'none',
    define: { __EDGE_TEST__: test ? 'true' : 'false' },
    logLevel: 'warning',
  });
  return outfile;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = await buildEdgeWorker();
  console.log(`edge copy worker: ${out}`);
}
