/**
 * Plan anlamca-arama-geri C2: e5's one health state, recorded at the two roots (the embedder for model facts,
 * refreshEmbeddings for index facts), read by the SessionStart line. Fixture vaults and HOME: fictional, temp.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  brokenE5, clearVaultHealth, e5WarningLine, modelHealthPath, readModelHealth, readVaultHealth, recordModelBroken, recordModelOk,
  recordVaultBroken, recordVaultOk, shortCause, vaultHealthPath,
} from '../../src/lib/embeddings/health.js';
import { EmbeddingLockBusyError, refreshEmbeddings } from '../../src/lib/embeddings/store.js';
import { checkE5 } from '../../src/lib/embeddings/e5-check.js';
import type { CorpusDoc } from '../../src/lib/recall.js';

const realHome = process.env.HOME;
const base = realpathSync(mkdtempSync(join(tmpdir(), 'dc-e5-health-')));
let n = 0;
let home: string;
let vaultA: string;
let vaultB: string;
beforeEach(() => {
  n++;
  home = join(base, `home-${n}`);
  mkdirSync(home, { recursive: true });
  process.env.HOME = home;
  vaultA = join(base, `a-${n}`, '_dream_context');
  vaultB = join(base, `b-${n}`, '_dream_context');
  mkdirSync(vaultA, { recursive: true });
  mkdirSync(vaultB, { recursive: true });
});
afterAll(() => { process.env.HOME = realHome; rmSync(base, { recursive: true, force: true }); });

describe('the state files', () => {
  it('a missing file reads as not broken; the line is absent', () => {
    expect(readModelHealth()).toBeNull();
    expect(brokenE5(vaultA)).toBeNull();
    expect(e5WarningLine(vaultA)).toBeNull();
  });

  it('fail → ok → fail, keeping the first time it broke and one short cause line', () => {
    recordModelBroken('query', new Error('Cannot read properties of undefined (reading x)\n    at stack'));
    const first = readModelHealth()!;
    expect(first).toMatchObject({ state: 'broken', stage: 'query', cause: 'Cannot read properties of undefined (reading x)' });
    recordModelBroken('query', 'again');
    expect(readModelHealth()!.at).toBe(first.at);
    const line = e5WarningLine(vaultA)!;
    expect(line).toMatch(/^⚠ Semantic memory search is broken since .+: again\. Memory runs on keywords only; run dreamcontext doctor\.$/);
    expect(line.split('\n')).toHaveLength(1);
    recordModelOk('query');
    expect(readModelHealth()!.state).toBe('ok');
    expect(e5WarningLine(vaultA)).toBeNull();
    recordModelBroken('passage', 'p');
    expect(readModelHealth()).toMatchObject({ state: 'broken', stage: 'passage' });
  });

  it('a load ok clears no embed fault; a query or passage ok clears both (one model, one tokenizer)', () => {
    recordModelBroken('query', 'q');
    recordModelOk('load');
    expect(readModelHealth()!.state).toBe('broken');
    recordModelOk('passage');
    expect(readModelHealth()!.state).toBe('ok');
    recordModelBroken('passage', 'p');
    recordModelOk('query');
    expect(readModelHealth()!.state).toBe('ok');
    recordModelBroken('load', 'l');
    recordModelOk('query');
    expect(readModelHealth()!.state).toBe('ok');
  });

  it('a broken model warns only in a vault with a usable index (doctor calls a vault without one off)', () => {
    recordModelBroken('load', 'model files are missing');
    expect(e5WarningLine(vaultA, undefined, false)).toBeNull();
    expect(e5WarningLine(vaultA, undefined, true)).toMatch(/model files are missing/);
    // A vault's own index record also counts only with a usable index (a failed first build, a removed index).
    recordVaultBroken(vaultB, 'disk full');
    expect(e5WarningLine(vaultB, undefined, false)).toBeNull();
    expect(e5WarningLine(vaultB, undefined, true)).toMatch(/model files are missing/);
    recordModelOk('load');
    expect(e5WarningLine(vaultB, undefined, true)).toMatch(/disk full/);
    clearVaultHealth(vaultB);
    expect(readVaultHealth(vaultB)).toBeNull();
    expect(e5WarningLine(vaultB, undefined, true)).toBeNull();
  });

  it('two vaults keep their own index state; the model state is shared', () => {
    recordVaultBroken(vaultA, new Error('ENOSPC: no space left on device, write'));
    expect(readVaultHealth(vaultA)!.state).toBe('broken');
    expect(readVaultHealth(vaultB)).toBeNull();
    expect(e5WarningLine(vaultA)).toMatch(/ENOSPC/);
    expect(e5WarningLine(vaultB)).toBeNull();
    recordVaultOk(vaultA);
    expect(e5WarningLine(vaultA)).toBeNull();
    recordModelBroken('load', 'model gone');
    expect(e5WarningLine(vaultA)).toMatch(/model gone/);
    expect(e5WarningLine(vaultB)).toMatch(/model gone/);
  });

  it('writes only on change, and never follows a symlink', () => {
    recordModelOk('query');
    const path = modelHealthPath();
    const before = readFileSync(path, 'utf8');
    recordModelOk('query');
    expect(readFileSync(path, 'utf8')).toBe(before);
    const target = join(base, `elsewhere-${n}.json`);
    writeFileSync(target, '{"keep":true}');
    mkdirSync(join(vaultA, '.embeddings'), { recursive: true });
    symlinkSync(target, vaultHealthPath(vaultA));
    recordVaultBroken(vaultA, 'x');
    expect(readFileSync(target, 'utf8')).toBe('{"keep":true}');
    expect(readVaultHealth(vaultA)).toBeNull();
  });

  it('cuts a long cause to one line', () => {
    expect(shortCause('a'.repeat(400)).length).toBeLessThanOrEqual(140);
    expect(shortCause('\n\n  first\nsecond')).toBe('first');
  });
});

describe('refreshEmbeddings feeds the vault state', () => {
  const doc = (root: string): CorpusDoc => {
    const path = join(root, 'knowledge', 'a.md');
    mkdirSync(join(root, 'knowledge'), { recursive: true });
    writeFileSync(path, '---\nname: a\n---\nalpha beta gamma\n');
    return { type: 'knowledge', path, relPath: 'knowledge/a.md', slug: 'a', title: 'a', description: '', tags: [], body: 'alpha beta gamma' } as unknown as CorpusDoc;
  };
  const vec = async (texts: string[]) => texts.map(() => new Float32Array(384).fill(0.05));

  it('a result records ok; a null result (no model) records nothing on the vault', async () => {
    expect(await refreshEmbeddings(vaultA, [doc(vaultA)], async () => null)).toBeNull();
    expect(readVaultHealth(vaultA)).toBeNull();
    await refreshEmbeddings(vaultA, [doc(vaultA)], vec);
    expect(readVaultHealth(vaultA)!.state).toBe('ok');
  });

  it('a throw from the model is the model\'s (not the vault\'s); a busy lock records nothing', async () => {
    await expect(refreshEmbeddings(vaultA, [doc(vaultA)], async () => { throw new Error('tokenizer'); })).rejects.toThrow('tokenizer');
    expect(readVaultHealth(vaultA)).toBeNull();
    mkdirSync(join(vaultB, '.embeddings'), { recursive: true });
    writeFileSync(join(vaultB, '.embeddings', 'cache.lock'), String(process.pid));
    await expect(refreshEmbeddings(vaultB, [doc(vaultB)], vec, { lockWaitMs: 10 })).rejects.toBeInstanceOf(EmbeddingLockBusyError);
    expect(readVaultHealth(vaultB)).toBeNull();
  });

  it('a damaged index (a write that fails under the lock) records the vault broken', async () => {
    await refreshEmbeddings(vaultA, [doc(vaultA)], vec);
    // The shard store's folder turned into a file: the save under the lock throws.
    const store = join(vaultA, '.embeddings', 'e5');
    rmSync(store, { recursive: true, force: true });
    writeFileSync(store, 'not a folder');
    writeFileSync(join(vaultA, 'knowledge', 'a.md'), '---\nname: a\n---\nalpha beta gamma delta\n');
    const changed = { ...doc(vaultA), body: 'alpha beta gamma delta' } as CorpusDoc;
    writeFileSync(changed.path, '---\nname: a\n---\nalpha beta gamma delta\n');
    await expect(refreshEmbeddings(vaultA, [changed], vec)).rejects.toThrow();
    expect(readVaultHealth(vaultA)!.state).toBe('broken');
    expect(existsSync(vaultHealthPath(vaultA))).toBe(true);
  });
});

describe('doctor in a vault without a usable index', () => {
  it('says off and drops a leftover index record, so no SessionStart line can outlive its cause', async () => {
    recordVaultBroken(vaultA, 'ENOSPC: no space left on device');
    const r = await checkE5(vaultA, { catchUp: () => false });
    expect(r.state).toBe('off');
    expect(readVaultHealth(vaultA)).toBeNull();
    expect(e5WarningLine(vaultA, undefined, true)).toBeNull();
  });
});
