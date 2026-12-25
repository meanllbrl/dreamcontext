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

  it('a bare folder name joined to the repo root counts: skill/ and agents/, in a named run too', () => {
    put('skill/references/new.md', 'x');
    put('agents/scout.md', 'x');
    put('tests/unit/root-skill.test.ts', "import { readdirSync } from 'node:fs';\nconst dir = join(ROOT, 'skill');\nreaddirSync(dir);\n");
    put('tests/unit/shipped.test.ts', "import { readdirSync } from 'node:fs';\nconst all = [...markdown('skill'), ...markdown('agents')];\nreaddirSync(x);\n");
    put('tests/unit/prompts.test.ts', "import { readdirSync } from 'node:fs';\nreaddirSync(join(REPO, 'agents'));\n");
    // 'agents' as a vault folder or a CLI word is not the repo's agents/.
    put('tests/unit/vault.test.ts', "import { readdirSync } from 'node:fs';\nreaddirSync(join(tmp, 'agents'));\nrun(['agents', 'list']);\n");
    const idx = buildGuardIndex(root);
    for (const named of [false, true]) {
      expect(guardTestsFor(idx, ['skill/references/new.md'], { named })).toEqual(['tests/unit/root-skill.test.ts', 'tests/unit/shipped.test.ts']);
      expect(guardTestsFor(idx, ['agents/scout.md'], { named })).toEqual(['tests/unit/prompts.test.ts', 'tests/unit/shipped.test.ts']);
    }
  });

  it('a walker that filters the repo root for skill folders watches every one of them', () => {
    put('skill-video/references/recipes.md', 'x');
    put('tests/unit/prefix.test.ts', "import { readdirSync } from 'node:fs';\nreaddirSync(ROOT).filter((n) => n.startsWith('skill-'));\n");
    put('tests/unit/regex.test.ts', "import { readdirSync } from 'node:fs';\nreaddirSync(ROOT).filter((n) => /^skill(?:-|$)/.test(n));\n");
    // A cache file's name is not a skill folder.
    put('tests/unit/cache.test.ts', "import { readdirSync } from 'node:fs';\nreaddirSync(cache).find((n) => /^skills-[0-9a-f]+$/.test(n));\n");
    const idx = buildGuardIndex(root);
    for (const named of [false, true]) {
      expect(guardTestsFor(idx, ['skill-video/references/recipes.md'], { named })).toEqual(['tests/unit/prefix.test.ts', 'tests/unit/regex.test.ts']);
    }
  });

  it('on this repo, the walkers that take skill folders from an imported table watch each of them', () => {
    const idx = buildGuardIndex(join(import.meta.dirname, '..', '..'));
    for (const named of [false, true]) {
      const got = guardTestsFor(idx, ['skill-council/SKILL.md'], { named });
      expect(got).toContain('tests/unit/built-in-skills.test.ts');
      expect(got).toContain('tests/unit/tool-text.test.ts');
    }
  });

  it('a walker of the other shipped text folders stays in a named run', () => {
    put('src/templates/feature.md', 'x');
    put('assets/memory-v1/skill/SKILL.md', 'x');
    put('tests/unit/templates.test.ts', "import { readdirSync } from 'node:fs';\nreaddirSync(join(ROOT, 'src', 'templates'));\n");
    put('tests/unit/v1.test.ts', "import { readdirSync } from 'node:fs';\nreaddirSync(join(ROOT, 'assets', 'memory-v1'));\n");
    const idx = buildGuardIndex(root);
    expect(guardTestsFor(idx, ['src/templates/feature.md'], { named: true })).toEqual(['tests/unit/templates.test.ts']);
    expect(guardTestsFor(idx, ['assets/memory-v1/skill/SKILL.md'], { named: true })).toEqual(['tests/unit/v1.test.ts']);
  });

  it('addPathGuards puts them on the root package\'s explicit list', () => {
    const plan = { tsc: [], tests: [] as { pkg: string; runner: 'vitest' | 'jest'; related: string[]; explicit: string[] }[] };
    expect(addPathGuards(root, plan, ['skill/references/super-briefing.md'])).toEqual(['tests/unit/briefing.test.ts']);
    expect(plan.tests).toEqual([{ pkg: '.', runner: 'vitest', related: [], explicit: ['tests/unit/briefing.test.ts'] }]);
    expect(addPathGuards(root, plan, ['skill/references/super-briefing.md'])).toEqual([]);
  });
});
