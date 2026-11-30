/**
 * "Pick element" on every stage whose Browser tab can be driven (2026-11-29: a merge kept a team
 * member's own browser but passed its Inspect as undefined, so the button vanished on every
 * member's stage). The route and the pick come as one pair, the member's included, and the stage
 * hands both straight from that pair.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { panelBrowserWiring } = await import('../../dashboard/src/components/sleepy/super/panelBrowserWiring.js');
const { PanelBrowser } = await import('../../dashboard/src/components/sleepy/super/PanelBrowser.js');

const mainCall = async () => null;
const memberCall = async () => null;
const pick = () => {};
const base = { phone: false, desktop: true, member: false, main: true, memberCall: null, mainCall, pick };

describe('panelBrowserWiring: the route and Inspect are one pair', () => {
  it('main stage: the panel route and Inspect', () => {
    expect(panelBrowserWiring(base)).toEqual({ call: mainCall, pick });
  });
  it('a member stage: the member\'s own route AND Inspect (the regression)', () => {
    const w = panelBrowserWiring({ ...base, member: true, main: false, memberCall });
    expect(w.call).toBe(memberCall);
    expect(w.pick).toBe(pick);
  });
  it('a member with no chat yet: no route, so no Inspect', () => {
    expect(panelBrowserWiring({ ...base, member: true, main: false })).toEqual({ call: undefined, pick: undefined });
  });
  it('the phone and a browser dashboard: neither', () => {
    expect(panelBrowserWiring({ ...base, phone: true })).toEqual({ call: undefined, pick: undefined });
    expect(panelBrowserWiring({ ...base, desktop: false, member: true, memberCall })).toEqual({ call: undefined, pick: undefined });
  });
  it('another Super that is not a member: neither', () => {
    expect(panelBrowserWiring({ ...base, main: false })).toEqual({ call: undefined, pick: undefined });
  });
});

describe('a member\'s Browser tab shows "Pick element"', () => {
  it('a live member chat browser with the pair renders the button, Smooth beside it', () => {
    const w = panelBrowserWiring({ ...base, member: true, main: false, memberCall });
    const html = renderToStaticMarkup(createElement(PanelBrowser, {
      call: w.call, onPick: w.pick, superRunning: true,
      chat: { frameKey: 'chat:ege', state: { state: 'live', url: 'https://example.com/', title: 'Example' } },
    }));
    expect(html).toContain('data-testid="panel-browser-inspect"');
    expect(html).toContain('super.zoom.pick');
    expect(html).toContain('data-testid="panel-browser-fluid"');
  });
});

describe('the stage hands the pair straight through', () => {
  const src = readFileSync(join(__dirname, '../../dashboard/src/components/sleepy/AgentSurface.tsx'), 'utf8');
  it('onPanelBrowser and onPickBrowserElement both come from panelBrowserWiring', () => {
    expect(src).toMatch(/onPanelBrowser=\{stageBrowser\.call\}/);
    expect(src).toMatch(/onPickBrowserElement=\{stageBrowser\.pick\}/);
  });
});
