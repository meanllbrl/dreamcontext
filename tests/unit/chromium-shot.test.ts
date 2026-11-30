import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { findChromium } from '../../src/lib/chromium-shot.js';

/**
 * Which Chromium a shot runs in (2026-11-29, tahta-parca final check): a Playwright headless
 * shell before any full browser, and the account's own Playwright cache even when HOME is a
 * scratch folder. A full browser's cold start under memory pressure passed the 20 s shot timeout.
 */

let dir: string;
const bin = (p: string) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, ''); chmodSync(p, 0o755); return p; };
const cache = (home: string) => join(home, 'Library', 'Caches', 'ms-playwright');
const shellOf = (home: string, n: number) => join(cache(home), `chromium_headless_shell-${n}`, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell');
const fullOf = (home: string, n: number) => join(cache(home), `chromium-${n}`, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium');

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dc-chromium-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('findChromium', () => {
  it('takes the headless shell over a full Chromium of the same build (chromium-N sorts first)', () => {
    const home = join(dir, 'home');
    bin(fullOf(home, 1223));
    const shell = bin(shellOf(home, 1223));
    expect(findChromium({}, home, null)).toBe(shell);
  });

  it('takes an older headless shell over a newer full Chromium', () => {
    const home = join(dir, 'home');
    bin(fullOf(home, 1300));
    const shell = bin(shellOf(home, 1200));
    expect(findChromium({}, home, null)).toBe(shell);
  });

  it("finds the account's own Playwright cache when HOME is a scratch folder", () => {
    const scratch = join(dir, 'scratch');
    mkdirSync(scratch, { recursive: true });
    const own = join(dir, 'own');
    const shell = bin(shellOf(own, 1223));
    expect(findChromium({}, scratch, own)).toBe(shell);
  });

  it('DREAMCONTEXT_CHROMIUM still wins, and a missing one is null', () => {
    const own = join(dir, 'own');
    bin(shellOf(own, 1223));
    expect(findChromium({ DREAMCONTEXT_CHROMIUM: process.execPath }, dir, own)).toBe(process.execPath);
    expect(findChromium({ DREAMCONTEXT_CHROMIUM: join(dir, 'nope') }, dir, own)).toBeNull();
  });
});
