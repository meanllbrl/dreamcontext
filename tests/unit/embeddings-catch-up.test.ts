/**
 * AC7 (plan anlamca-arama-geri D13): a stale e5 index catches up in ONE background refresh. The claim makes
 * the spawn single-flight (a second doctor while it runs spawns nothing), a claim older than 30 min is taken
 * over, and nothing runs inline. Fixture vaults: fictional, temp.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { REFRESH_CLAIM_STALE_MS, refreshClaimPath, spawnEmbeddingCatchUp, takeRefreshClaim } from '../../src/lib/sleep-cycle-tools.js';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'dc-e5-catchup-')));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const vault = () => { const r = join(base, `v${++n}`, '_dream_context'); mkdirSync(r, { recursive: true }); return r; };

describe('the catch-up claim', () => {
  it('two doctors in a row: the first spawns one refresh holding the claim, the second spawns nothing', () => {
    const root = vault();
    const calls: string[][] = [];
    const launch = (_cli: string, cwd: string, _env: NodeJS.ProcessEnv, args: string[]) => { calls.push([cwd, ...args]); };
    expect(spawnEmbeddingCatchUp(root, launch, '/x/dist/index.js')).toBe(true);
    expect(spawnEmbeddingCatchUp(root, launch, '/x/dist/index.js')).toBe(false);
    expect(calls).toEqual([[join(root, '..'), '--if-present', '--claim', refreshClaimPath(root)]]);
    expect(existsSync(refreshClaimPath(root))).toBe(true);
  });

  it('a claim older than 30 minutes is taken over; a fresh one is not', () => {
    const root = vault();
    expect(takeRefreshClaim(root)).toBe(true);
    expect(takeRefreshClaim(root)).toBe(false);
    const old = new Date(Date.now() - REFRESH_CLAIM_STALE_MS - 60_000);
    utimesSync(refreshClaimPath(root), old, old);
    expect(takeRefreshClaim(root)).toBe(true);
  });

  it('a symlinked claim is never taken over or followed', () => {
    const root = vault();
    mkdirSync(join(root, '.embeddings'), { recursive: true });
    const target = join(base, `elsewhere-${n}`);
    writeFileSync(target, 'keep');
    symlinkSync(target, refreshClaimPath(root));
    const old = new Date(Date.now() - REFRESH_CLAIM_STALE_MS - 60_000);
    utimesSync(target, old, old);
    expect(takeRefreshClaim(root)).toBe(false);
    expect(existsSync(target)).toBe(true);
  });

  it('no CLI entry (the server, the worker): nothing is spawned and no claim is taken', () => {
    const root = vault();
    expect(spawnEmbeddingCatchUp(root, () => { throw new Error('must not launch'); }, '')).toBe(false);
    expect(existsSync(refreshClaimPath(root))).toBe(false);
  });
});
