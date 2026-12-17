/**
 * AC2 (plan anlamca-arama-geri): a broken e5 is recorded, and a repair clears it.
 *   (a) the seam throws at tokenize (the 30 Nov failure), in process;
 *   (b) a damaged model file with a usable vault index, through the real built CLI.
 * Each: `embed refresh` alone records `broken` with the cause; after the repair one refresh brings both
 * health files back to `ok`. (Since 17 Dec recall is keyword-only: no SessionStart line, no doctor e5 check.)
 * Needs the real e5 model on this machine (cloned into a scratch HOME, never touched in place); skipped elsewhere.
 * Fixture vault and texts: fictional.
 */
import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The developer's real home: the run itself has an empty one (tests/setup/run-tmp.ts).
const REAL_HOME = process.env.DREAMCONTEXT_TEST_REAL_HOME ?? homedir();

const MODEL = 'Xenova/multilingual-e5-small';
const REAL_MODEL = join(REAL_HOME, '.dreamcontext', 'models', MODEL);
const have = existsSync(join(REAL_MODEL, 'onnx', 'model_quantized.onnx')) && existsSync(join(REAL_MODEL, 'tokenizer.json'));
const CLI = join(__dirname, '..', '..', 'dist', 'index.js');
const realHome = process.env.HOME;
const base = realpathSync(mkdtempSync(join(tmpdir(), 'dc-e5-fault-')));
afterAll(() => { process.env.HOME = realHome; rmSync(base, { recursive: true, force: true }); });

/** A scratch HOME holding a clone of the real model (APFS clone where it can, a copy otherwise). */
function homeWithModel(name: string): string {
  const home = join(base, name);
  const dir = join(home, '.dreamcontext', 'models', MODEL);
  mkdirSync(join(dir, 'onnx'), { recursive: true });
  for (const f of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx']) {
    if (existsSync(join(REAL_MODEL, f))) copyFileSync(join(REAL_MODEL, f), join(dir, f), constants.COPYFILE_FICLONE);
  }
  return home;
}

function vault(name: string): string {
  const project = join(base, name);
  const ctx = join(project, '_dream_context');
  for (const d of ['core', 'knowledge', 'state']) mkdirSync(join(ctx, d), { recursive: true });
  writeFileSync(join(ctx, 'core', '0.soul.md'), '---\nname: lantern\n---\nLantern is a fictional bakery planner.');
  writeFileSync(join(ctx, 'state', '.sleep.json'), JSON.stringify({ debt: 0, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] }));
  writeFileSync(join(ctx, 'knowledge', 'oven-schedule.md'), '---\nname: oven-schedule\ndescription: When the ovens run\n---\nThe ovens start at five in the morning; sourdough goes in first.\n');
  writeFileSync(join(ctx, 'knowledge', 'flour-orders.md'), '---\nname: flour-orders\ndescription: Flour supplier orders\n---\nFlour is ordered every Tuesday from the mill, two pallets.\n');
  return project;
}

describe.skipIf(!have)('AC2: a broken e5 is recorded and cleared', () => {
  it('(a) the tokenize fault: refresh records it, a clean refresh clears it', async () => {
    const home = homeWithModel('home-a');
    const root = join(vault('vault-a'), '_dream_context');
    process.env.HOME = home;
    const { setEmbedderFaultForTest } = await import('../../src/lib/embeddings/embedder.js');
    const { refreshEmbeddings } = await import('../../src/lib/embeddings/store.js');
    const { buildCorpus } = await import('../../src/lib/recall.js');
    const health = await import('../../src/lib/embeddings/health.js');

    // A healthy index first.
    expect(await refreshEmbeddings(root, buildCorpus(root))).not.toBeNull();
    expect(health.readVaultHealth(root)!.state).toBe('ok');

    // A changed file needs a new embed (an unchanged one is reused by its hash, with no model call).
    writeFileSync(join(root, 'knowledge', 'oven-schedule.md'), '---\nname: oven-schedule\ndescription: When the ovens run\n---\nThe ovens start at four now; rye goes in first.\n');
    setEmbedderFaultForTest('embed');
    try {
      await expect(refreshEmbeddings(root, buildCorpus(root))).rejects.toThrow(/test fault at tokenize/);
      const m = health.readModelHealth()!;
      expect(m.state).toBe('broken');
      expect(m.stage).toBe('passage');
      expect(m.cause).toMatch(/test fault at tokenize/);
    } finally {
      setEmbedderFaultForTest(null);
    }

    expect(await refreshEmbeddings(root, buildCorpus(root))).not.toBeNull();
    expect(health.readModelHealth()!.state).toBe('ok');
    expect(health.readVaultHealth(root)!.state).toBe('ok');
  }, 180_000);

  describe.skipIf(!existsSync(CLI))('(b) a damaged model file, through the built CLI', () => {
    let home: string;
    let project: string;
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], {
      cwd: project, encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, HOME: home, DREAMCONTEXT_VERSION_CHECK: '0', DREAMCONTEXT_AUTO_UPGRADE: '0', DREAMCONTEXT_BRAIN_SYNC: '0', NO_COLOR: '1' },
    });
    const modelHealth = () => JSON.parse(readFileSync(join(home, '.dreamcontext', 'embeddings', 'health.json'), 'utf8'));
    const vaultHealth = () => JSON.parse(readFileSync(join(project, '_dream_context', '.embeddings', 'health.json'), 'utf8'));
    const onnx = () => join(home, '.dreamcontext', 'models', MODEL, 'onnx', 'model_quantized.onnx');

    beforeAll(() => {
      home = homeWithModel('home-b');
      project = vault('vault-b');
      const first = run('embed', 'refresh');
      expect(first.status, first.stderr).toBe(0);
      expect(vaultHealth().state).toBe('ok');
    }, 180_000);

    it('refresh alone records broken; one refresh after the repair clears both', () => {
      // Damage: the weights cut to a stub (the 7 Dec failure), the vault index still usable.
      rmSync(join(home, '.dreamcontext', 'models', MODEL, 'onnx'), { recursive: true, force: true });
      mkdirSync(join(home, '.dreamcontext', 'models', MODEL, 'onnx'), { recursive: true });
      writeFileSync(onnx(), 'x');

      run('embed', 'refresh', '--if-present');
      const m = modelHealth();
      expect(m.state).toBe('broken');
      expect(m.stage).toBe('load');
      expect(m.cause).toBeTruthy();

      // Repair: the real weights back, then one refresh.
      copyFileSync(join(REAL_MODEL, 'onnx', 'model_quantized.onnx'), onnx(), constants.COPYFILE_FICLONE);
      const fixed = run('embed', 'refresh');
      expect(fixed.status, fixed.stderr).toBe(0);
      expect(modelHealth().state).toBe('ok');
      expect(vaultHealth().state).toBe('ok');
    }, 300_000);

    it('no model and no index: the snapshot writes no health record', () => {
      const bare = join(base, 'home-off');
      mkdirSync(bare, { recursive: true });
      const p = vault('vault-off');
      const r = spawnSync(process.execPath, [CLI, 'snapshot'], { cwd: p, encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: bare, DREAMCONTEXT_VERSION_CHECK: '0', DREAMCONTEXT_BRAIN_SYNC: '0' } });
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(bare, '.dreamcontext', 'embeddings', 'health.json'))).toBe(false);
    }, 60_000);
  });
});
