/**
 * app-sabit-pwa L3 (approved drawing panel C, D9, C5): "Telefonda aç" on the phone's App card. It
 * shows only on the phone and only when the Mac can open the App on its permanent address
 * (`phone.canOpen`); elsewhere the card keeps "Mac uygulamasında açılır". The open asks the
 * phone route, goes only to the App host's install page, retries a `503 host_not_ready` while its address comes up
 * and names every refusal of C5 in its own words.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createElement, type ReactNode } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

const { SURFACE } = vi.hoisted(() => ({ SURFACE: { phone: true } }));

vi.mock('../../dashboard/src/context/I18nContext.js', () => {
  const t = (key: string) => key;
  return { useI18n: () => ({ locale: 'en', setLocale: () => {}, t }), useOwnerCardT: () => t };
});
vi.mock('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js', async (orig) => ({
  ...(await orig<object>()),
  useQuery: () => ({ data: undefined, isLoading: false, isError: false, refetch: async () => {} }),
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
}));
vi.mock('../../dashboard/src/components/apps/Sheet.js', async (orig) => {
  const React = await import('../../dashboard/node_modules/react/index.js');
  return {
    ...(await orig<object>()),
    Sheet: ({ children, foot }: { children: unknown; foot?: unknown }) => React.createElement('div', { 'data-sheet': '' }, children as never, foot as never),
  };
});
vi.mock('../../dashboard/src/lib/phoneSurface.js', () => ({
  phoneAllows: () => true,
  isMacPhoneSurface: () => SURFACE.phone,
  isPhoneSurface: () => SURFACE.phone,
}));

const { VaultProvider } = await import('../../dashboard/src/context/VaultContext.js');
const card = await import('../../dashboard/src/components/apps/AppCard.js');
const { AppTile, AppPage, openAppOnPhone, phoneOpenUrl, phoneOpenErrorKey, phoneOpenPath, canOpenOnPhone, watchPhoneReturn, PHONE_OPEN_RELEASE_MS, PHONE_OPEN_PATIENCE_MS, phoneOpenProgress } = card;

const bus = new EventTarget();
const inWindow = (child: ReactNode) => createElement(VaultProvider, { vault: 'funnelcan', instanceId: 'i1', isActive: true, bus, children: child });
const app = (over: Record<string, unknown> = {}) => ({
  slug: 'funnel', hash: 'aaaaaaaaaaaaaaaa', name: 'Funnel Masası', vault: 'funnelcan', projectName: 'funnelcan', state: 'running',
  hasBackend: true, actions: [], schedules: [], mcp: [], origin: 'own', ...over,
}) as never;
const tile = (a: unknown) => renderToStaticMarkup(inWindow(createElement(AppTile, { app: a as never, vault: 'funnelcan', canLaunch: false, onOpen: () => {}, onChanged: () => {} })));
const page = (a: unknown) => renderToStaticMarkup(inWindow(createElement(AppPage, { app: a as never, vault: 'funnelcan', canLaunch: false, onClose: () => {}, onChanged: () => {} })));

const INSTALL = 'https://k7m2q6xw4b-r4tq7mza.dreamcontext.app/__share/install?i=abc';
const refusal = (status: number, code: string, message = 'refused') => Object.assign(new Error(message), { status, code });

describe('the card on the phone (drawing C)', () => {
  beforeEach(() => { SURFACE.phone = true; });

  it('an App the Mac can open has "Telefonda aç" on its tile and its page', () => {
    const a = app({ phone: { canOpen: true } });
    expect(tile(a)).toMatch(/<button[^>]*data-testid="app-phone-open"[^>]*>apps\.phone\.open<\/button>/);
    expect(tile(a)).not.toContain('apps.macOnly');
    expect(page(a)).toMatch(/<button[^>]*class="app-card__launch pp-btn-lg"[^>]*data-testid="app-phone-open"[^>]*>apps\.phone\.open<\/button>/);
  });

  it('no permanent address (canOpen false), an older server (no field) or an orphan keeps "Mac uygulamasında açılır"', () => {
    for (const a of [app({ phone: { canOpen: false } }), app(), app({ phone: { canOpen: true }, orphan: true })]) {
      const html = tile(a);
      expect(html).not.toContain('app-phone-open');
    }
    expect(tile(app({ phone: { canOpen: false } }))).toContain('apps.macOnly');
    expect(page(app({ phone: { canOpen: false } }))).toContain('apps.macOnly');
  });

  it('the Mac window never shows it, even with canOpen', () => {
    SURFACE.phone = false;
    expect(tile(app({ phone: { canOpen: true } }))).not.toContain('app-phone-open');
    expect(canOpenOnPhone({ phone: { canOpen: true } }, false)).toBe(false);
    expect(canOpenOnPhone({ phone: { canOpen: true } }, true)).toBe(true);
    expect(canOpenOnPhone({ phone: { canOpen: true }, orphan: true }, true)).toBe(false);
  });
});

describe('the App icon on the phone (telefon-uyandirma-hiz W3)', () => {
  const row = { slug: 'yuk', hasIcon: true, iconPlaceholder: false, iconStamp: undefined };
  it('the phone draws the real icon through the icon route, never the initials fallback', () => {
    SURFACE.phone = true;
    expect(card.appIconSrc(row, 'Second-brain', false)).toBe('/api/apps/yuk/icon?vault=Second-brain');
    expect(card.appIconSrc({ ...row, hasIcon: false }, 'Second-brain', false)).toBeNull();
  });
  it('off the phone a surface that cannot launch still draws no icon', () => {
    SURFACE.phone = false;
    expect(card.appIconSrc(row, 'v', false)).toBeNull();
    expect(card.appIconSrc(row, 'v', true)).toBe('/api/apps/yuk/icon?vault=v');
  });
});

describe('openAppOnPhone (C5 phone route)', () => {
  it('posts to the App\'s open route and goes to the install page it answers', async () => {
    const posted: string[] = [];
    const went: string[] = [];
    const r = await openAppOnPhone('aaaaaaaaaaaaaaaa', async (p) => { posted.push(p); return { url: INSTALL }; }, (u) => went.push(u));
    expect(r).toEqual({ ok: true });
    expect(posted).toEqual(['/handsfree/apps/aaaaaaaaaaaaaaaa/open']);
    expect(went).toEqual([INSTALL]);
    expect(phoneOpenPath('a/b')).toBe('/handsfree/apps/a%2Fb/open');
  });

  it('503 host_not_ready is asked again while the address comes up; past the patience it says "Birkaç saniye sonra tekrar dene"', async () => {
    let n = 0;
    const went: string[] = [];
    // A cold lease: three "not ready" answers, then the install page. One tap, no "try again".
    const ok = await openAppOnPhone('h', async () => { n++; if (n <= 3) throw refusal(503, 'host_not_ready'); return { url: INSTALL }; }, (u) => went.push(u), { pauseMs: 0 });
    expect(ok).toEqual({ ok: true });
    expect(n).toBe(4);
    expect(went).toEqual([INSTALL]);

    n = 0;
    let clock = 0;
    const bad = await openAppOnPhone('h', async () => { n++; clock += 5_000; throw refusal(503, 'host_not_ready'); }, () => { throw new Error('must not navigate'); }, { now: () => clock, pauseMs: 0 });
    // 180 s of patience at 5 s per ask (a fresh record routes in 60-200 s): the 37th answer is past it.
    expect(PHONE_OPEN_PATIENCE_MS).toBe(180_000);
    expect(n).toBe(36);
    expect(bad).toEqual({ ok: false, key: 'apps.phone.err.notReady', message: 'refused' });
  });

  it('a request lost on the way (the 25 s timeout over a slow tunnel) is asked again, not "try again" (telefon-app-acilis-hiz)', async () => {
    let n = 0;
    const went: string[] = [];
    const r = await openAppOnPhone('h', async () => { n++; if (n === 1) throw refusal(0, 'timeout', 'The app did not answer in time. Try again.'); return { url: INSTALL }; }, (u) => went.push(u), { pauseMs: 0 });
    expect(r).toEqual({ ok: true });
    expect(n).toBe(2);
    expect(went).toEqual([INSTALL]);
  });

  it('each answer\'s step reaches the progress line: asking, then the address, then its answer', async () => {
    let n = 0;
    const steps: string[] = [];
    const answers = [Object.assign(refusal(503, 'host_not_ready'), { step: 'address' }), Object.assign(refusal(503, 'host_not_ready'), { step: 'reach' })];
    const r = await openAppOnPhone('h', async () => { const a = answers[n++]; if (a) throw a; return { url: INSTALL }; }, () => {}, { pauseMs: 0, onStep: (s) => steps.push(s) });
    expect(r).toEqual({ ok: true });
    expect(steps).toEqual(['ask', 'address', 'reach']);
  });

  it('the progress line names the step and, past the first moment, the seconds', () => {
    const t = (k: string) => (k === 'apps.phone.step.seconds' ? '{n} sn' : k);
    expect(phoneOpenProgress('ask', 400, t)).toEqual({ step: 'apps.phone.step.ask', seconds: null });
    expect(phoneOpenProgress('address', 24_900, t)).toEqual({ step: 'apps.phone.step.address', seconds: '24 sn' });
  });

  it('a dropped connection is asked again; past the patience it says so in the owner\'s words, never the browser\'s', async () => {
    let n = 0;
    let clock = 0;
    const dropped = () => Object.assign(new TypeError('Load failed'));
    const r = await openAppOnPhone('h', async () => { n++; clock += 30_000; throw dropped(); }, () => { throw new Error('must not navigate'); }, { now: () => clock, pauseMs: 0 });
    expect(n).toBe(6);
    expect(r).toEqual({ ok: false, key: 'apps.phone.err.unreachable', message: 'Load failed' });
    clock = 0; n = 0;
    const t = await openAppOnPhone('h', async () => { n++; clock += 30_000; throw refusal(0, 'timeout', 'The app did not answer in time. Try again.'); }, () => { throw new Error('must not navigate'); }, { now: () => clock, pauseMs: 0 });
    expect(t).toMatchObject({ ok: false, key: 'apps.phone.err.unreachable' });
  });

  it('a 200 whose body is not JSON (a captive portal page) fails at once, never 3 minutes of asking', async () => {
    let n = 0;
    const r = await openAppOnPhone('h', async () => { n++; throw new SyntaxError('The string did not match the expected pattern.'); }, () => { throw new Error('must not navigate'); }, { pauseMs: 0 });
    expect(n).toBe(1);
    expect(r).toMatchObject({ ok: false, key: 'apps.phone.err.unreachable' });
  });

  it('Cloudflare\'s own 502/530 page while the tunnel is down is asked again, a 502 the Mac coded is not', async () => {
    let n = 0;
    const r = await openAppOnPhone('h', async () => { n++; if (n === 1) throw refusal(530, '', 'Request failed: 530'); return { url: INSTALL }; }, () => {}, { pauseMs: 0 });
    expect(r).toEqual({ ok: true });
    expect(n).toBe(2);
  });

  it('a tile that left the screen stops asking and never moves the phone', async () => {
    let n = 0;
    let alive = true;
    const r = await openAppOnPhone('h', async () => { n++; if (n === 2) alive = false; throw refusal(503, 'host_not_ready'); }, () => { throw new Error('must not navigate'); }, { pauseMs: 0, alive: () => alive });
    expect(n).toBe(2);
    expect(r).toEqual({ ok: false, key: null, message: '' });
  });

  it('every refusal of C5 gets its own line, and none is retried', async () => {
    const cases: Array<[number, string, string | null]> = [
      [403, 'not_kept', 'apps.phone.err.notKept'],
      [404, 'not_found', 'apps.phone.err.notFound'],
      [409, 'no_fixed_address', 'apps.phone.err.noAddress'],
      [409, 'app_stopped', 'apps.phone.err.stopped'],
      [409, 'edge_full', 'apps.phone.err.full'],
      [503, 'address_down', 'apps.phone.err.addressDown'],
      [500, 'boom', null],
    ];
    for (const [status, code, key] of cases) {
      let n = 0;
      const r = await openAppOnPhone('h', async () => { n++; throw refusal(status, code, `server ${code}`); }, () => { throw new Error('must not navigate'); });
      expect(n).toBe(1);
      expect(r).toEqual({ ok: false, key, message: `server ${code}` });
      expect(phoneOpenErrorKey(status, code)).toBe(key);
    }
  });

  it('an answer that is not the App host\'s install page never moves the phone', async () => {
    for (const url of [undefined, 42, 'javascript:alert(1)', 'http://k7m2q6xw4b-r4tq7mza.dreamcontext.app/__share/install?i=a', 'https://evil.example/elsewhere', 'https://u:p@x.dreamcontext.app/__share/install', 'not a url']) {
      const r = await openAppOnPhone('h', async () => ({ url }), () => { throw new Error('must not navigate'); });
      expect(r).toEqual({ ok: false, key: 'apps.phone.err.badUrl', message: '' });
    }
  });

  it('phoneOpenUrl takes https install pages, and plain http only on loopback (the local verify)', () => {
    expect(phoneOpenUrl(INSTALL)).toBe(INSTALL);
    expect(phoneOpenUrl('http://127.0.0.1:5123/__share/install?i=abc')).toBe('http://127.0.0.1:5123/__share/install?i=abc');
    expect(phoneOpenUrl('http://10.0.0.2/__share/install?i=abc')).toBeNull();
    expect(phoneOpenUrl('https://x.dreamcontext.app/__share/install/../k/abc')).toBeNull();
    expect(phoneOpenUrl('x'.repeat(3000))).toBeNull();
  });
});

describe('the busy button after "Telefonda aç" sent the phone away (r1 busy-state-never-cleared)', () => {
  const fakeWin = (visibility: 'visible' | 'hidden' = 'hidden') => {
    const et = new EventTarget();
    return Object.assign(et, { document: { visibilityState: visibility } }) as EventTarget & { document: { visibilityState: string } };
  };
  const show = (persisted: boolean) => Object.assign(new Event('pageshow'), { persisted });

  it('a back swipe from the bfcache frees it once; a fresh pageshow does not', () => {
    const w = fakeWin(); const release = vi.fn();
    watchPhoneReturn(w as never, release, 60_000);
    w.dispatchEvent(show(false));
    expect(release).not.toHaveBeenCalled();
    w.dispatchEvent(show(true)); w.dispatchEvent(show(true));
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('coming back to a visible page frees it; going hidden does not', () => {
    const w = fakeWin(); const release = vi.fn();
    watchPhoneReturn(w as never, release, 60_000);
    w.dispatchEvent(new Event('visibilitychange'));
    expect(release).not.toHaveBeenCalled();
    w.document.visibilityState = 'visible';
    w.dispatchEvent(new Event('visibilitychange'));
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('a navigation that never left runs out; an unmount before that never fires it', () => {
    vi.useFakeTimers();
    try {
      const w = fakeWin(); const release = vi.fn();
      watchPhoneReturn(w as never, release);
      vi.advanceTimersByTime(PHONE_OPEN_RELEASE_MS - 1);
      expect(release).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(release).toHaveBeenCalledTimes(1);
      const w2 = fakeWin(); const release2 = vi.fn();
      const stop = watchPhoneReturn(w2 as never, release2);
      stop();
      vi.advanceTimersByTime(PHONE_OPEN_RELEASE_MS * 2);
      w2.document.visibilityState = 'visible';
      w2.dispatchEvent(new Event('visibilitychange'));
      expect(release2).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
