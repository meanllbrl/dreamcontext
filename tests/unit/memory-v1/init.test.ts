/**
 * `dreamcontext init` scaffolds a V1 brain (plan hafiza-v2-ayar step 4): no core/memory.json, and
 * the soul is 8a99127b4's template (assets/memory-v1/templates/init/0.soul.md) with its tokens
 * filled. Runs `dist/index.js` (as tests/integration does): build first.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { isMemoryV2, MEMORY_MARK_REL } from '../../../src/lib/memory-version.js';
import { RECORDS_REL } from '../../../src/lib/records-store.js';
import { makeVault, type Vault } from './_vault.js';
import { assertDistFresh } from './_dist.js';

const REPO = join(__dirname, '..', '..', '..');
const CLI = join(REPO, 'dist', 'index.js');

let v: Vault;
let project: string;

beforeEach(() => {
  v = makeVault('init');
  // A fresh folder with no brain: the vault's own folder is used only for its HOME.
  project = join(v.project, '..', 'fresh');
  const env = { ...process.env, HOME: v.home, USERPROFILE: v.home };
  delete env.DREAMCONTEXT_SPAWNED;
  mkdirSync(project, { recursive: true });
  const r = spawnSync(process.execPath, [CLI, 'init', '--yes', '--name', 'Mv1Init', '--description', 'A V1 test brain', '--user', 'Testers', '--stack', 'Node', '--priority', 'Ship it', '--platforms', 'claude'], {
    cwd: project, env, encoding: 'utf-8', timeout: 60_000,
  });
  expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
});

afterEach(() => v.cleanup());

// These run the built CLI: a build older than the source fails every case with the reason.
beforeAll(() => assertDistFresh());

describe('init on memory V1', () => {
  it('writes no V2 mark and no records store', () => {
    const ctx = join(project, '_dream_context');
    expect(existsSync(join(ctx, 'core', '0.soul.md'))).toBe(true);
    expect(existsSync(join(ctx, MEMORY_MARK_REL))).toBe(false);
    expect(existsSync(join(ctx, RECORDS_REL))).toBe(false);
    expect(isMemoryV2(ctx)).toBe(false);
  });

  it('the soul is 8a99127b4\'s template with its tokens filled', () => {
    const soul = readFileSync(join(project, '_dream_context', 'core', '0.soul.md'), 'utf-8');
    const template = readFileSync(join(REPO, 'assets', 'memory-v1', 'templates', 'init', '0.soul.md'), 'utf-8');
    expect(soul).toContain('## Agent Behaviors & Rules');
    expect(soul).not.toContain('{{PROJECT_NAME}}');
    expect(soul).toContain('A V1 test brain');
    // Every line of the template without a token is in the soul as it is.
    for (const line of template.split('\n').filter((l) => l.trim() && !l.includes('{{'))) {
      expect(soul).toContain(line);
    }
    expect(soul).not.toContain('dc:requires');
  });
});
