/**
 * The covered-page rule (plan yeniden-indirme-kok C6): the pure decision and what a page-level
 * poll gets. The behaviour itself (0 requests under the expanded Chat) is measured in the browser
 * by `verify:refetch-load` (C8).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isCovered, pagePollMs } from '../../dashboard/src/lib/pageCovered.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => readFileSync(new URL(rel, `file://${ROOT}`), 'utf-8');

describe('isCovered', () => {
  it('a project page is covered exactly while its Chat is expanded', () => {
    expect(isCovered({ surface: 'page', chatOpen: true })).toBe(true);
    expect(isCovered({ surface: 'page', chatOpen: false })).toBe(false);
    expect(isCovered({ surface: 'page' })).toBe(false);
  });
  it('the phone home is covered exactly while it is slid away', () => {
    expect(isCovered({ surface: 'phone-home', homeShown: false })).toBe(true);
    expect(isCovered({ surface: 'phone-home', homeShown: true })).toBe(false);
    expect(isCovered({ surface: 'phone-home' })).toBe(false);
  });
});

describe('pagePollMs', () => {
  it('false while covered, the interval otherwise', () => {
    expect(pagePollMs(2000, true)).toBe(false);
    expect(pagePollMs(2000, false)).toBe(2000);
    expect(pagePollMs(false, false)).toBe(false);
  });
});

describe('wiring', () => {
  it('Shell provides the cover to its page slot only (the Chat renders outside it)', () => {
    const shell = read('dashboard/src/components/layout/Shell.tsx');
    expect(shell.match(/<PageCoveredContext\.Provider value=\{pageCovered\}>\{children\(drawnNav\)\}<\/PageCoveredContext\.Provider>/g)?.length).toBe(2);
    const inst = read('dashboard/src/ProjectInstance.tsx');
    expect(inst.indexOf('<m.AgentSurface')).toBeGreaterThan(inst.indexOf('</m.Shell>'));
    expect(inst.indexOf('</m.Shell>')).toBeGreaterThan(-1);
  });
  it('the board rev loop stops while covered and polls once on the uncover', () => {
    const wb = read('dashboard/src/hooks/useWhiteboards.ts');
    expect(wb).toMatch(/isActiveRef\.current && !coveredRef\.current/);
    expect(wb).not.toMatch(/owedPollRef/);
    expect(wb).toMatch(/if \(covered\) \{ saveViewport\(\); loop\.flush\(\); return; \}/);
  });
});
