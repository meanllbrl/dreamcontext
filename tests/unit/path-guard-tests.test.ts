/**
 * Guard tests that read the files they protect by path join `builder test --related` on their own
 * (lib/path-guard-tests.ts): `vitest related` follows imports only, so 18 guard files went red on
 * the installed cut (2026-12-19) after branches merged green.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildGuardIndex, guardTestsFor } from '../../src/lib/path-guard-tests.js';
import { addPathGuards } from '../../src/lib/builder-test.js';

let root: string;
const put = (rel: string, text: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'path-guards-'));
  put('package.json', JSON.stringify({ devDependencies: { vitest: '1' } }));
  put('skill/references/super-briefing.md', '# briefing\n');
  put('src/lib/shipped.ts', 'export const X = 1;\n');
  put('dashboard/src/a/overlays.css', '.a{}\n');
  put('dashboard/src/lib/phoneSurface.ts', 'export {};\n');
  put('dashboard/src/generated/cli-manifest.json', '{}\n');
  put('src/lib/unrelated.ts', 'export {};\n');
  // join(ROOT, 'a', 'b') with the literals side by side
  put('tests/unit/briefing.test.ts', "import { readFileSync } from 'node:fs';\nconst ROOT = join(__dirname, '..', '..');\nreadFileSync(join(ROOT, 'skill', 'references', 'super-briefing.md'), 'utf-8');\n");
  // new URL relative to the test, and a base dir joined to a bare relative literal
  put('tests/unit/manifest.test.ts', "import { readFileSync } from 'node:fs';\nconst SRC = fileURLToPath(new URL('../../dashboard/src', import.meta.url));\nreadFileSync(join(SRC, 'generated/cli-manifest.json'));\n");
  // a directory walk: every file under it
  put('tests/unit/motion.test.ts', "import { readdirSync, readFileSync } from 'node:fs';\nconst SRC = fileURLToPath(new URL('../../dashboard/src', import.meta.url));\nreaddirSync(SRC);\n");
  // a test that imports what it checks: related's business, not a guard
  put('tests/unit/imports.test.ts', "import { X } from '../../src/lib/shipped.js';\n");
  // a whole-repo walk never makes a test a guard of everything
  put('tests/unit/wide.test.ts', "import { readdirSync } from 'node:fs';\nreaddirSync(join(__dirname, '..', '..', 'src'));\n");
  // a template literal path up to its first ${}
  put('tests/unit/template.test.ts', "import { readFileSync } from 'node:fs';\nconst n = 'phoneSurface';\nreadFileSync(`dashboard/src/lib/phoneSurface.ts`);\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('path guard index', () => {
  it('finds the tests that read a changed file by path, in every form they name it', () => {
    const idx = buildGuardIndex(root);
    expect(guardTestsFor(idx, ['skill/references/super-briefing.md'])).toEqual(['tests/unit/briefing.test.ts']);
    expect(guardTestsFor(idx, ['dashboard/src/generated/cli-manifest.json'])).toEqual(['tests/unit/manifest.test.ts', 'tests/unit/motion.test.ts']);
    expect(guardTestsFor(idx, ['dashboard/src/a/overlays.css'])).toEqual(['tests/unit/motion.test.ts']);
    expect(guardTestsFor(idx, ['dashboard/src/lib/phoneSurface.ts'])).toEqual(['tests/unit/motion.test.ts', 'tests/unit/template.test.ts']);
  });

  it('an import is not a path read, and a whole-repo walk guards nothing', () => {
    const idx = buildGuardIndex(root);
    expect(guardTestsFor(idx, ['src/lib/shipped.ts'])).toEqual([]);
    expect(guardTestsFor(idx, ['src/lib/unrelated.ts'])).toEqual([]);
  });

  it('a changed test file is left to related, not listed twice', () => {
    const idx = buildGuardIndex(root);
    expect(guardTestsFor(idx, ['dashboard/src/a/overlays.css', 'tests/unit/motion.test.ts'])).toEqual([]);
  });

  it('with no related run (install:cut), a changed guard test stays, and a changed guard alone is listed', () => {
    const idx = buildGuardIndex(root);
    expect(guardTestsFor(idx, ['dashboard/src/a/overlays.css', 'tests/unit/motion.test.ts'], { keepChanged: true })).toEqual(['tests/unit/motion.test.ts']);
    expect(guardTestsFor(idx, ['tests/unit/briefing.test.ts'], { keepChanged: true })).toEqual(['tests/unit/briefing.test.ts']);
    expect(guardTestsFor(idx, ['tests/unit/imports.test.ts'], { keepChanged: true })).toEqual([]);
  });

  it('a test that walks a skill folder is picked for a changed file in it, in a named run too', () => {
    put('skill-design/studio.md', 'x');
    put('tests/unit/skill-hash.test.ts', "import { readdirSync } from 'node:fs';\nconst dir = join(ROOT, 'skill-design');\nreaddirSync(dir);\n");
    const idx = buildGuardIndex(root);
    for (const named of [false, true]) expect(guardTestsFor(idx, ['skill-design/studio.md'], { named })).toEqual(['tests/unit/skill-hash.test.ts']);
  });

  it('addPathGuards puts them on the root package\'s explicit list', () => {
    const plan = { tsc: [], tests: [] as { pkg: string; runner: 'vitest' | 'jest'; related: string[]; explicit: string[] }[] };
    expect(addPathGuards(root, plan, ['skill/references/super-briefing.md'])).toEqual(['tests/unit/briefing.test.ts']);
    expect(plan.tests).toEqual([{ pkg: '.', runner: 'vitest', related: [], explicit: ['tests/unit/briefing.test.ts'] }]);
    expect(addPathGuards(root, plan, ['skill/references/super-briefing.md'])).toEqual([]);
  });
});
