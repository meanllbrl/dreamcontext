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

  it.runIf(existsSync(join(ROOT, 'dist/recall-worker.js')) && existsSync(join(ROOT, 'dist/cli.js')))(
    'a built dist: the hook and the worker compute the same corpus fingerprint, so neither rebuilds the other\'s cache',
    async () => {
      // Every function the fingerprint reads, as each bundle spells it, normalized the way the code does.
      const { bundleNeutralSource } = await import('../../src/lib/recall.js');
      const src = read('src/lib/recall.ts');
      const list = /const sources: Array<.*?>\s*=\s*\[([\s\S]*?)\];/.exec(src)?.[1] ?? '';
      const names = list.split(',').map((s) => s.trim()).filter(Boolean);
      expect(names.length).toBeGreaterThan(20);
      // The skills cache keys on loadSkillDoc too; the worker never loads skills, so it is checked only if bundled.
      if (read('dist/recall-worker.js').includes('function loadSkillDoc(')) names.push('loadSkillDoc');
      // Every function declared under the name or a bundler-renamed spelling of it (`tokenize2`): one
      // bundle can hold several (the CLI has an HTML `tokenize` too); the recall one is among them.
      const bodiesOf = (bundle: string, name: string): string[] => {
        const out: string[] = [];
        for (const m of bundle.matchAll(new RegExp(`(?:async )?function\\*? ${name}\\d*\\(`, 'g'))) {
          const i = m.index;
          const open = bundle.indexOf('{', bundle.indexOf(')', i));
          let depth = 0;
          for (let k = open; k < bundle.length; k++) {
            if (bundle[k] === '{') depth++;
            else if (bundle[k] === '}' && --depth === 0) { out.push(bundle.slice(i, k + 1)); break; }
          }
        }
        expect(out.length, `${name} in bundle`).toBeGreaterThan(0);
        return out;
      };
      // String(fn) of a declared function is its text from `function` to the closing brace.
      const neutral = (text: string) => bundleNeutralSource({ toString: () => text } as unknown as () => unknown);
      const cli = read('dist/cli.js');
      const worker = read('dist/recall-worker.js');
      for (const n of names) {
        const inCli = bodiesOf(cli, n).map(neutral);
        for (const w of bodiesOf(worker, n).map(neutral)) expect(inCli, n).toContain(w);
      }
    },
  );
});
