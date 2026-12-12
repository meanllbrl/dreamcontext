// Owner 2026-12-12: the strip under the clock turned black. WebKit draws the canvas and the ^ v
// check pill from the document's `color-scheme`, the status bar from `theme-color`: the page ships
// both per system scheme for the first paint, and the app pins both to the theme it resolved.
// The keyboard's keys are not covered here on purpose: they follow the iPhone's Light/Dark
// setting, never the page (iOS 26.5 Simulator, 13 Dec: every page and manifest signal dark,
// iPhone Light -> light keys on 3 of 3 opens; iPhone Dark -> dark keys on 3 of 3).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyTheme } from '../../dashboard/src/context/ThemeContext.js';

const INDEX = readFileSync(join(__dirname, '..', '..', 'dashboard', 'index.html'), 'utf8');

function fakeDoc(bg: Record<string, string>) {
  const metas: Record<string, { content: string }[]> = {
    'color-scheme': [{ content: 'light dark' }],
    'theme-color': [{ content: '#ffffff' }, { content: '#14171f' }],
  };
  const root = { attrs: {} as Record<string, string>, style: { colorScheme: '' }, setAttribute(k: string, v: string) { this.attrs[k] = v; } };
  const meta = (m: { content: string }) => ({ setAttribute: (_k: string, v: string) => { m.content = v; } });
  const doc = {
    documentElement: root,
    querySelector: (s: string) => (s.includes('color-scheme') ? meta(metas['color-scheme'][0]) : meta(metas['theme-color'][0])),
    querySelectorAll: (s: string) => (s.includes('theme-color') ? metas['theme-color'].map(meta) : []),
  };
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => bg[root.attrs['data-theme']] ?? '' }));
  return { doc: doc as unknown as Document, root, metas };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('the phone is told its scheme (owner 2026-12-12)', () => {
  it('the first paint carries color-scheme and a theme-color per system scheme (navy in dark)', () => {
    expect(INDEX).toContain('<meta name="color-scheme" content="light dark" />');
    expect(INDEX).toContain('<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#14171f" />');
    expect(INDEX).toContain('<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff" />');
  });

  it('the resolved theme pins color-scheme (canvas, check pill) and every theme-color (status bar)', () => {
    const f = fakeDoc({ dark: '#14171f', light: '#ffffff' });
    applyTheme('dark', f.doc);
    expect(f.root.attrs['data-theme']).toBe('dark');
    expect(f.root.style.colorScheme).toBe('dark');
    expect(f.metas['color-scheme'][0].content).toBe('dark');
    expect(f.metas['theme-color'].map((m) => m.content)).toEqual(['#14171f', '#14171f']);
    // The app's own pick wins over the phone's: light in the app means a light canvas and bar (the keys stay the iPhone's).
    applyTheme('light', f.doc);
    expect(f.metas['color-scheme'][0].content).toBe('light');
    expect(f.metas['theme-color'].map((m) => m.content)).toEqual(['#ffffff', '#ffffff']);
  });
});
