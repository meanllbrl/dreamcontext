/**
 * Plan hafiza-sureci C7 (criterion 10): the recall worker is its own bundle (dist/recall-worker.js),
 * every entry of one build carries the same random DREAMCONTEXT_BUILD_ID (a server refuses a worker
 * from another build), and the desktop app copies the whole dist/ folder, so the worker ships with it.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CORPUS_SOURCE_FILES, corpusSourceStamp } from '../../scripts/corpus-source.mjs';

const ROOT = resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf-8');
/** The id a bundle's `recallWorkerBuildId()` returns (esbuild put the literal in place of the env read). */
const idOf = (src: string): string | null => /function recallWorkerBuildId\(\)\s*\{\s*return\s*"([0-9a-f]{16})"/.exec(src)?.[1] ?? null;
/** The corpus source stamp a bundle's `corpusSourceStamp()` reads (the literal tsup put in). */
const stampOf = (src: string): string | null =>
  /function corpusSourceStamp\d*\(\)\s*\{\s*const stamp\d* = "([0-9a-f]{40})"/.exec(src)?.[1] ?? null;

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

describe('the corpus fingerprint across bundles', () => {
  it('tsup stamps the corpus source hash into every entry', () => {
    expect(read('tsup.config.ts')).toMatch(/'process\.env\.DREAMCONTEXT_CORPUS_SOURCE':\s*JSON\.stringify\(corpusSourceStamp\(\)\)/);
  });

  it('every function the fingerprint and the skills key read is defined in a stamped file', () => {
    const src = read('src/lib/recall.ts');
    const list = /const sources: Array<.*?>\s*=\s*\[([\s\S]*?)\];/.exec(src)?.[1] ?? '';
    const names = list.split(',').map((s) => s.trim()).filter(Boolean);
    expect(names.length).toBeGreaterThan(20);
    names.push('loadSkillDoc');
    const files = (CORPUS_SOURCE_FILES as string[]).map(read);
    for (const n of names) {
      const def = new RegExp(`(?:^|\\n)(?:export )?(?:(?:async )?function ${n}\\s*[<(]|const ${n}\\b)`);
      expect(files.some((f) => def.test(f)), `${n} is defined in one of CORPUS_SOURCE_FILES`).toBe(true);
    }
  });

  it('the stamp changes with any byte of a listed file, digits in literals included', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-corpus-stamp-'));
    try {
      for (const rel of CORPUS_SOURCE_FILES as string[]) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        copyFileSync(join(ROOT, rel), join(dir, rel));
      }
      const a = corpusSourceStamp(dir) as string;
      expect(a).toMatch(/^[0-9a-f]{40}$/);
      expect(corpusSourceStamp(dir)).toBe(a);
      // 'v8' -> 'v9' inside a string literal: the edit the old normalized fingerprint missed.
      writeFileSync(join(dir, 'src/lib/fold-ascii.ts'), read('src/lib/fold-ascii.ts') + "\nconst probe = 'v8';\n");
      const b = corpusSourceStamp(dir) as string;
      writeFileSync(join(dir, 'src/lib/fold-ascii.ts'), read('src/lib/fold-ascii.ts') + "\nconst probe = 'v9';\n");
      const c = corpusSourceStamp(dir) as string;
      expect(b).not.toBe(a);
      expect(c).not.toBe(b);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(existsSync(join(ROOT, 'dist/recall-worker.js')) && existsSync(join(ROOT, 'dist/cli.js')))(
    'a built dist: the hook and the worker carry the same stamp, so neither rebuilds the other\'s cache',
    () => {
      const cli = stampOf(read('dist/cli.js'));
      const worker = stampOf(read('dist/recall-worker.js'));
      expect(cli).not.toBeNull();
      expect(worker).toBe(cli);
    },
  );
});
