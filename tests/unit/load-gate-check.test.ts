/**
 * The load gate's release check (plan yeniden-indirme-kok C8): 1 with no receipt or one for
 * another load hash, 0 with a passing receipt for this tree's hash; the receipt holds numbers
 * only; a waiver follows the memory gate's rules.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLoadGate, receiptBlocker, validateLoadReceipt, RECEIPT_REL } from '../../scripts/check-load-gate.mjs';
import { loadFiles, loadHash } from '../../scripts/load-gate-hash.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const H = 'a'.repeat(64);
const receipt = (o: Record<string, unknown> = {}) => ({ loadHash: H, verdict: 'pass', measuredAt: '2026-12-10T20:00:00.000Z', numbers: { 'studio.req-per-min': 4.2, 'run.full': 1, 'checks.total': 51, 'checks.failed': 0 }, ...o });

function repoWith(r: unknown | null): string {
  const d = mkdtempSync(join(tmpdir(), 'load-gate-'));
  if (r !== null) {
    mkdirSync(join(d, 'eval', 'load-gate'), { recursive: true });
    writeFileSync(join(d, RECEIPT_REL), JSON.stringify(r));
  }
  return d;
}
const run = (root: string, o: Record<string, unknown> = {}) => checkLoadGate({ repoRoot: root, hash: () => H, log: () => undefined, env: {}, interactive: false, ...o });

describe('check-load-gate', () => {
  it('no receipt → 1, and the command that writes one is printed', async () => {
    const d = repoWith(null);
    const r = await run(d);
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/npm run verify:refetch-load/);
    rmSync(d, { recursive: true, force: true });
  });
  it('a passing receipt for this hash → 0', async () => {
    const d = repoWith(receipt());
    expect((await run(d)).code).toBe(0);
    rmSync(d, { recursive: true, force: true });
  });
  it('a receipt for another load hash → 1', async () => {
    const d = repoWith(receipt({ loadHash: 'b'.repeat(64) }));
    expect((await run(d)).code).toBe(1);
    rmSync(d, { recursive: true, force: true });
  });
  it('a failing verdict → 1', async () => {
    const d = repoWith(receipt({ verdict: 'fail' }));
    expect((await run(d)).code).toBe(1);
    rmSync(d, { recursive: true, force: true });
  });
  it('a partial run (sections skipped, too few checks, not marked full) → 1', async () => {
    for (const numbers of [
      { 'run.full': 1, 'checks.total': 9, 'checks.failed': 0 },
      { 'checks.total': 51, 'checks.failed': 0 },
      { 'run.full': 1, 'checks.total': 51, 'checks.failed': 2 },
    ]) {
      const d = repoWith(receipt({ numbers }));
      expect((await run(d)).code, JSON.stringify(numbers)).toBe(1);
      rmSync(d, { recursive: true, force: true });
    }
  });
  it('a waiver without a terminal is refused; with a typed yes it passes', async () => {
    const d = repoWith(null);
    expect((await run(d, { env: { DREAMCONTEXT_LOAD_GATE_WAIVER: 'owner: ship it' } })).code).toBe(1);
    expect((await run(d, { env: { DREAMCONTEXT_LOAD_GATE_WAIVER: 'owner: ship it' }, interactive: true, confirm: async () => true })).code).toBe(0);
    rmSync(d, { recursive: true, force: true });
  });
});

describe('which measuring run may write a receipt', () => {
  const full = { sections: new Set(['idle', 'covered', 'open', 'live', 'phone']), idleS: 60, distOverride: undefined, stale: null };
  it('a full run on a fresh build of this tree may', () => {
    expect(receiptBlocker(full)).toBeNull();
  });
  it('a skipped section, a short idle or another build may not', () => {
    expect(receiptBlocker({ ...full, sections: new Set(['idle']) })).toMatch(/did not run/);
    expect(receiptBlocker({ ...full, idleS: 10 })).toMatch(/IDLE_S/);
    expect(receiptBlocker({ ...full, distOverride: 'yi-before/dist/index.js' })).toMatch(/DC_VERIFY_DIST/);
  });
  it('a stale dashboard build may not, even when dist/index.js is fresh (build:cli re-copies an old dashboard)', () => {
    const stale = { why: 'dashboard/dist/index.html is older than dashboard/src/lib/changeFeedHub.ts', build: 'npm run build' };
    expect(receiptBlocker({ ...full, stale })).toMatch(/dashboard\/dist\/index\.html is older.*npm run build/);
  });
});

describe('the receipt holds numbers only', () => {
  it('rejects text, paths and unknown keys', () => {
    expect(validateLoadReceipt(receipt())).toEqual([]);
    expect(validateLoadReceipt(receipt({ vault: 'my-project' }))).not.toEqual([]);
    expect(validateLoadReceipt(receipt({ numbers: { 'x': '/Users/me' } }))).not.toEqual([]);
    expect(validateLoadReceipt(receipt({ numbers: { '/Users/me/x': 1 } }))).not.toEqual([]);
  });
});

describe('the load hash', () => {
  it('covers the load surface of this repo and is stable', () => {
    const files = loadFiles(ROOT);
    for (const f of ['src/lib/live-data/change-stamps.ts', 'src/lib/live-data/endpoint-kinds.ts', 'dashboard/src/lib/queryKinds.ts', 'dashboard/src/lib/changeFeedHub.ts', 'src/lib/transcript-locate.ts', 'dashboard/src/lib/pageCovered.ts']) {
      expect(files).toContain(f);
    }
    expect(loadHash(ROOT)).toBe(loadHash(ROOT));
    expect(loadHash(ROOT)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('prepublishOnly and the release workflow call the gate', async () => {
    const { readFileSync } = await import('node:fs');
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
    expect(pkg.scripts.prepublishOnly).toMatch(/check-load-gate\.mjs/);
    expect(pkg.scripts['verify:refetch-load']).toBeTruthy();
    expect(pkg.scripts['load:gate']).toMatch(/check-load-gate\.mjs/);
    const wf = readFileSync(join(ROOT, '.github/workflows/desktop-release.yml'), 'utf-8');
    expect(wf).toMatch(/node scripts\/check-load-gate\.mjs/);
    expect(wf).toMatch(/load_gate_waiver/);
  });
});
