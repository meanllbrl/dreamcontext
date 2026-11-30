/**
 * Plan hafiza-sureci C7 (criterion 10): the recall worker is its own bundle (dist/recall-worker.js),
 * every entry of one build carries the same random DREAMCONTEXT_BUILD_ID (a server refuses a worker
 * from another build), and the desktop app copies the whole dist/ folder, so the worker ships with it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf-8');
/** The id a bundle's `recallWorkerBuildId()` returns (esbuild put the literal in place of the env read). */
const idOf = (src: string): string | null => /function recallWorkerBuildId\(\)\s*\{\s*return\s*"([0-9a-f]{16})"/.exec(src)?.[1] ?? null;

describe('the recall worker bundle', () => {
  it('is a tsup entry, and every entry gets the one build id', () => {
    const cfg = read('tsup.config.ts');
    expect(cfg).toMatch(/'recall-worker':\s*'src\/server\/recall-worker\/main\.ts'/);
    expect(cfg).toMatch(/'process\.env\.DREAMCONTEXT_BUILD_ID':\s*JSON\.stringify\(BUILD_ID\)/);
    expect(cfg).toMatch(/const BUILD_ID = randomBytes\(8\)\.toString\('hex'\)/);
  });

  it('the desktop app copies the whole dist/ folder', () => {
    const conf = JSON.parse(read('desktop/src-tauri/tauri.conf.json')) as { bundle?: { resources?: Record<string, string> } };
    expect(conf.bundle?.resources?.['../../dist']).toBe('dist');
  });

  it.runIf(existsSync(join(ROOT, 'dist/recall-worker.js')) && existsSync(join(ROOT, 'dist/cli.js')))(
    'a built dist: the server bundle and the worker bundle carry the same id',
    () => {
      const cli = idOf(read('dist/cli.js'));
      const worker = idOf(read('dist/recall-worker.js'));
      expect(cli).not.toBeNull();
      expect(worker).toBe(cli);
    },
  );
});
