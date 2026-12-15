/**
 * The phone's full-screen viewer (plan pwa-liquid-glass D17): spotlight, compare and filmstrip;
 * the page follows the finger sideways (its neighbours drawn beside it), a pull down closes; share hands over the file's bytes only, and is not
 * drawn where the phone cannot share files. The chat's side panel defers to it on the glass phone.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/components/appLink/DocumentReader.js', () => ({ DocumentReader: () => null }));

const P = await import('../../dashboard/src/components/phone/PhonePresent.js');

const card = (path: string, kind = 'image') => ({ path, kind, title: path });
const pres = (n: number, layout?: 'spotlight' | 'compare' | 'filmstrip') => ({
  id: 'p1', title: 'Shots', at: 1, cards: Array.from({ length: n }, (_, i) => card(`a/${i}.png`)), ...(layout ? { layout } : {}),
});
const draw = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(P.PhonePresent as never, {
  p: pres(3), vault: 'v', session: 's', slide: 'a/0.png', pair: false,
  onSlide: () => {}, onPair: () => {}, onClose: () => {},
  renderSlide: (c: { path: string }) => createElement('i', { 'data-slide': c.path }),
  shareable: false,
  ...over,
} as never));

describe('layouts', () => {
  it('opens in the presentation\'s own layout; one file is always a spotlight; pair means compare', () => {
    expect(P.presentLayoutOf(pres(3, 'filmstrip') as never)).toBe('filmstrip');
    expect(P.presentLayoutOf(pres(1, 'compare') as never)).toBe('spotlight');
    expect(P.presentLayoutOf(pres(3) as never, true)).toBe('compare');
    expect(P.presentLayoutOf(pres(3) as never)).toBe('spotlight');
  });
  it('compare shows the file and the next; the last pairs back with the one before', () => {
    const cs = pres(3).cards as never;
    expect(P.shownCards(cs, 0, 'compare').map((c: { path: string }) => c.path)).toEqual(['a/0.png', 'a/1.png']);
    expect(P.shownCards(cs, 2, 'compare').map((c: { path: string }) => c.path)).toEqual(['a/1.png', 'a/2.png']);
    expect(P.shownCards(cs, 1, 'spotlight').map((c: { path: string }) => c.path)).toEqual(['a/1.png']);
    expect(P.shownCards([], 0, 'spotlight')).toEqual([]);
  });
  it('spotlight draws one file, compare two, filmstrip one and its strip', () => {
    const spot = draw();
    // The shown page, and its neighbour drawn beside it (hidden, never focusable) for the finger.
    expect(spot.match(/data-testid="chat-panel-slide"/g)).toHaveLength(1);
    expect(spot.match(/data-testid="phone-present-neighbour"/g)).toHaveLength(1);
    expect(spot).toMatch(/data-testid="phone-present-neighbour"[^>]*aria-hidden="true"[^>]*inert/);
    expect(spot).toContain('data-layout="spotlight"');
    expect(spot).toContain('phone.present.count');
    expect(spot).not.toContain('phone-present-strip');
    const cmp = draw({ pair: true });
    expect(cmp.match(/data-slide=/g)).toHaveLength(2);
    expect(cmp).not.toContain('phone-present-neighbour');
    const film = draw({ p: pres(3, 'filmstrip') });
    expect(film).toContain('data-testid="phone-present-strip"');
    expect(film.match(/class="pg-present-thumb"/g)).toHaveLength(3);
    expect(film).toMatch(/aria-current="true"/);
  });
  it('the bar names the picture on screen, not the first one; two side by side keep the presentation\'s name (owner 12 Dec)', () => {
    const named = (over: Record<string, unknown>) => /data-testid="phone-present-name">([^<]*)</.exec(draw(over))?.[1];
    expect(named({ slide: 'a/2.png' })).toBe('a/2.png');
    expect(named({ slide: 'a/0.png', pair: true })).toBe('Shots');
    expect(named({ p: pres(1), slide: 'a/0.png' })).toBe('Shots');
  });
  it('one file: no count, no layout switch', () => {
    const one = draw({ p: pres(1), slide: 'a/0.png' });
    expect(one).not.toContain('phone-present-count');
    expect(one).not.toContain('phone-present-spotlight');
    expect(one).toContain('data-testid="present-close"');
  });
});

describe('gestures', () => {
  it('a page turns past a quarter of the width (90 px at most) or on a flick, never past either end', () => {
    expect(P.pagerRelease(-100, 0, 400, true, true)).toBe('next');
    expect(P.pagerRelease(100, 0, 400, true, true)).toBe('prev');
    expect(P.pagerRelease(-40, 0, 400, true, true)).toBe('back');
    expect(P.pagerRelease(-30, -0.6, 400, true, true)).toBe('next');
    expect(P.pagerRelease(-30, 0.6, 400, true, true)).toBe('back');
    expect(P.pagerRelease(-200, -1, 400, true, false)).toBe('back');
    expect(P.pagerRelease(200, 1, 400, false, true)).toBe('back');
  });
  it('past the first or the last page the drag gives a little and stops; elsewhere it follows the finger', () => {
    expect(P.pagerOffset(-120, true, true)).toBe(-120);
    expect(P.pagerOffset(120, false, true)).toBeLessThan(64.01);
    expect(P.pagerOffset(-400, true, false)).toBe(-64);
    expect(P.pagerOffset(0, false, false)).toBe(0);
  });
  it('draws the page and its neighbours, no wrap-around', () => {
    const cs = pres(3).cards as never;
    const at = (i: number) => P.pagesAround(cs, i).map((x: { card: { path: string }; place: number }) => `${x.place}:${x.card.path}`);
    expect(at(0)).toEqual(['0:a/0.png', '1:a/1.png']);
    expect(at(1)).toEqual(['-1:a/0.png', '0:a/1.png', '1:a/2.png']);
    expect(at(2)).toEqual(['-1:a/1.png', '0:a/2.png']);
    expect(P.pagesAround([], 0)).toEqual([]);
  });
});

describe('share', () => {
  it('drawn only where the phone can share files', () => {
    expect(draw({ shareable: false })).not.toContain('phone-present-share');
    expect(draw({ shareable: true })).toContain('data-testid="phone-present-share"');
    expect(P.canShareFiles(undefined)).toBe(false);
    expect(P.canShareFiles({ share: () => {} })).toBe(false);
    expect(P.canShareFiles({ share: () => {}, canShare: () => true })).toBe(true);
  });
  it('hands over the file and nothing else: no url, no text', () => {
    const f = new File([new Uint8Array([1, 2])], 'a.png', { type: 'image/png' });
    const payload = P.sharePayload(f) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['files']);
    expect(payload.files).toEqual([f]);
    const src = readFileSync('dashboard/src/components/phone/PhonePresent.tsx', 'utf8');
    expect(src).not.toMatch(/share\(\{[^}]*\b(url|text)\s*:/);
  });
});

describe('the side panel defers to it on the glass phone', () => {
  it('glass: PhonePresent; elsewhere the old full page', () => {
    const panel = readFileSync('dashboard/src/components/sleepy/chat/ChatSidePanel.tsx', 'utf8');
    expect(panel).toMatch(/\{sheetP && glass && \(\n\s*<PhonePresent ref=\{sheetRef\}/);
    expect(panel).toMatch(/\{sheetP && !glass && \(/);
  });
});
