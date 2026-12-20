// The phone app's opening animation (owner 2026-12-11): the Mac app's own clip, a matching static
// launch image per iPhone size, public to a cookie-less fetch, and a page that carries the links.
// The WebKit/Chromium cold-start proof is scripts/verify/phone-splash.mjs.
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { PHONE_SPLASH_SIZES, SPLASH_BACKDROP, launchImageFile, splashLaunchLinks } from '../../src/lib/handsfree/mac/splash-images.js';
import { classifyMacRoute } from '../../src/lib/handsfree/mac/route-policy.js';
import { renderMacLoginPage } from '../../src/server/handsfree-login.js';
import { PHONE_RESUME_MS, PHONE_SEEN_KEY, launchKind } from '../../dashboard/src/lib/phoneLaunch.js';

const ROOT = join(__dirname, '..', '..');
const INDEX = readFileSync(join(ROOT, 'dashboard', 'index.html'), 'utf8');
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

describe('phone splash', () => {
  it('reuses the desktop clip and stills byte for byte (one asset, never a copy that drifts)', () => {
    for (const f of ['splash.mp4', 'splash-light.mp4', 'splash-still.jpg', 'splash-still-light.jpg']) {
      expect(sha(join(ROOT, 'dashboard', 'public', 'splash', f)), f).toBe(sha(join(ROOT, 'desktop', 'src-tauri', 'frontend-placeholder', f)));
    }
  });

  it('has a launch image of exactly its pixel size for every size and scheme', () => {
    for (const scheme of ['dark', 'light'] as const) {
      for (const s of PHONE_SPLASH_SIZES) {
        const p = join(ROOT, 'dashboard', 'public', 'splash', launchImageFile(scheme, s));
        expect(existsSync(p), p).toBe(true);
        const b = readFileSync(p);
        expect([b.readUInt32BE(16), b.readUInt32BE(20)]).toEqual([s.w * s.dpr, s.h * s.dpr]);
      }
    }
  });

  it('links every launch image from the app page and from the sign-in page', () => {
    const links = splashLaunchLinks();
    expect(links.split('\n')).toHaveLength(PHONE_SPLASH_SIZES.length * 2);
    expect(INDEX).toContain(links);
    const login = renderMacLoginPage('en', { revoked: false, qrFailed: false }).html;
    expect(login).toContain(links);
  });

  it('draws the page backdrop from the same field as the launch images (no flash at the hand-over)', () => {
    expect(INDEX).toContain(SPLASH_BACKDROP.dark);
    expect(INDEX).toContain(SPLASH_BACKDROP.light);
  });

  it('ends on the first painted screen and only on a cold start of the installed phone app', () => {
    expect(INDEX).not.toContain("sessionStorage.getItem('dc-splash')");
    expect(INDEX).toContain('dreamcontext-surface');
    expect(INDEX).toContain('display-mode: standalone');
    expect(readFileSync(join(ROOT, 'dashboard', 'src', 'boot.tsx'), 'utf8')).toContain('__dcSplashDone');
    // A failed entry never leaves the splash up (telefon-kucuk-paket C1).
    expect(readFileSync(join(ROOT, 'dashboard', 'src', 'main.tsx'), 'utf8')).toContain('__dcSplashDone');
  });

  // Owner 2026-12-12 "açılış animasyonu kesinlikle gelmedi": it ended two frames after the first
  // render, so the clip never played. The two inline scripts run here against a fake page.
  describe('the clip plays to its end (owner 2026-12-12)', () => {
    const scripts = [...INDEX.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.includes('dc-splash'));
    function boot(o: { nav?: string; referrer?: string; standalone?: boolean; reduced?: boolean; phone?: boolean; seenAgoMs?: number | null } = {}) {
      const timers: { at: number; fn: () => void }[] = [];
      let now = 0;
      const listeners: Record<string, () => void> = {};
      const pageListeners: Record<string, () => void> = {};
      const store = new Map<string, string>();
      // Default: never on screen before (a first open).
      if (o.seenAgoMs !== undefined && o.seenAgoMs !== null) store.set(PHONE_SEEN_KEY, String(Date.now() - o.seenAgoMs));
      const classes = new Set<string>();
      const video = { muted: false, currentTime: 0, setAttribute() {}, addEventListener: (t: string, f: () => void) => { listeners[t] = f; }, play: () => Promise.resolve() } as Record<string, unknown>;
      const splash = { removed: false, classList: { add: (c: string) => classes.add(`splash:${c}`) }, remove() { splash.removed = true; } };
      const stage = { appendChild() {} };
      const doc = {
        documentElement: { classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c), contains: (c: string) => classes.has(c) } },
        referrer: o.referrer ?? '',
        visibilityState: 'visible',
        addEventListener: (t: string, f: () => void) => { pageListeners[`doc:${t}`] = f; },
        querySelector: (s: string) => (s.includes('dreamcontext-surface') && o.phone !== false ? {} : null),
        getElementById: (id: string) => (id === 'dc-splash' ? (splash.removed ? null : splash) : id === 'dc-splash-stage' ? stage : null),
        createElement: () => video,
      };
      const win: Record<string, unknown> = {
        document: doc,
        navigator: { standalone: o.standalone ?? true },
        performance: { getEntriesByType: () => [{ type: o.nav ?? 'navigate' }] },
        matchMedia: (q: string) => ({ matches: q.includes('reduce') ? !!o.reduced : false }),
        setTimeout: (fn: () => void, ms: number) => { timers.push({ at: now + ms, fn }); return timers.length; },
        setInterval: () => 0,
        addEventListener: (t: string, f: () => void) => { pageListeners[`win:${t}`] = f; },
        localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
        Image: function Image(this: Record<string, unknown>) { /* the still */ },
      };
      win.window = win;
      const ctx = createContext(win);
      for (const s of scripts) runInContext(s, ctx);
      const advance = (ms: number) => {
        const until = now + ms;
        for (;;) {
          timers.sort((a, b) => a.at - b.at);
          const t = timers[0];
          if (!t || t.at > until) break;
          timers.shift();
          now = t.at;
          t.fn();
        }
        now = until;
      };
      return { win, classes, splash, video, listeners, pageListeners, store, advance };
    }

    // Owner 2026-12-13 "tekrar giriş animasyonu geliyor ... 5 dakika sonra tekrar": iOS ended the
    // backgrounded app's process after 28-64 s and started it fresh; each start played the clip.
    describe('a relaunch after iOS ended the process is a return, not an open (owner 2026-12-13)', () => {
      const launch = (b: ReturnType<typeof boot>) => b.win.__dcLaunch as { kind: string; awaySec: number | null } | undefined;

      it('a fresh start within 30 minutes of the last time on screen plays nothing', () => {
        for (const ago of [28_000, 64_000, 5 * 60_000, PHONE_RESUME_MS - 60_000]) {
          const b = boot({ seenAgoMs: ago });
          expect(b.classes.has('dc-splash-on'), `${ago} ms away`).toBe(false);
          expect(launch(b)?.kind).toBe('relaunch');
          expect(launch(b)?.awaySec).toBe(Math.round(ago / 1000));
        }
      });

      it('the first open, and an open after 30 minutes away, still play it', () => {
        const first = boot();
        expect(first.classes.has('dc-splash-on')).toBe(true);
        expect(launch(first)).toEqual({ kind: 'open', awaySec: null });
        const later = boot({ seenAgoMs: PHONE_RESUME_MS + 60_000 });
        expect(later.classes.has('dc-splash-on')).toBe(true);
        expect(launch(later)?.kind).toBe('open');
      });

      it('stamps the last time on screen at load, on every show or hide, and when the page is left', () => {
        const b = boot({ seenAgoMs: 10 * 60 * 60_000 });
        const at = () => Number(b.store.get(PHONE_SEEN_KEY));
        expect(Date.now() - at()).toBeLessThan(1000);
        b.store.set(PHONE_SEEN_KEY, '1');
        b.pageListeners['doc:visibilitychange']();
        expect(Date.now() - at()).toBeLessThan(1000);
        b.store.set(PHONE_SEEN_KEY, '1');
        b.pageListeners['win:pagehide']();
        expect(Date.now() - at()).toBeLessThan(1000);
      });

      it('off the phone surface it neither stamps nor plays', () => {
        const b = boot({ phone: false });
        expect(b.store.has(PHONE_SEEN_KEY)).toBe(false);
        expect(launch(b)).toBeUndefined();
        expect(b.classes.has('dc-splash-on')).toBe(false);
      });

      it('decides exactly as launchKind() does (the inline script and the module never drift)', () => {
        for (const nav of ['navigate', 'reload', 'back_forward', 'prerender']) {
          for (const referrer of ['', 'https://phone.example/']) {
            for (const seenAgoMs of [null, 1000, PHONE_RESUME_MS - 1000, PHONE_RESUME_MS + 1000]) {
              const b = boot({ nav, referrer, seenAgoMs });
              const want = launchKind({ navType: nav, referrer, lastSeen: seenAgoMs === null ? null : Number(Date.now() - seenAgoMs), now: Date.now() });
              expect(launch(b)?.kind, `${nav} ${referrer} ${seenAgoMs}`).toBe(want.kind);
              expect(b.classes.has('dc-splash-on')).toBe(want.kind === 'open');
            }
          }
        }
      });
    });

    it('a cold start shows it; a reload, a back/forward return or a link inside the app does not', () => {
      expect(boot().classes.has('dc-splash-on')).toBe(true);
      expect(boot({ nav: 'reload' }).classes.has('dc-splash-on')).toBe(false);
      expect(boot({ nav: 'back_forward' }).classes.has('dc-splash-on')).toBe(false);
      expect(boot({ referrer: 'https://phone.example/' }).classes.has('dc-splash-on')).toBe(false);
      expect(boot({ standalone: false }).classes.has('dc-splash-on')).toBe(false);
    });

    it('the first painted screen does not cut the clip: it closes when the clip ends', () => {
      const b = boot();
      b.video.currentTime = 0.1; // playing
      (b.win.__dcSplashDone as () => void)();
      b.advance(2000);
      expect(b.classes.has('splash:out')).toBe(false);
      b.listeners.ended();
      expect(b.classes.has('splash:out')).toBe(true);
      b.advance(300);
      expect(b.splash.removed).toBe(true);
      expect(b.classes.has('dc-splash-on')).toBe(false);
    });

    it('a clip that has not started within 1.5 s is not waited for; 4.5 s is the cap either way', () => {
      const slow = boot();
      (slow.win.__dcSplashDone as () => void)();
      slow.advance(1499);
      expect(slow.classes.has('splash:out')).toBe(false);
      slow.advance(2);
      expect(slow.classes.has('splash:out')).toBe(true);
      const stuck = boot();
      stuck.video.currentTime = 0.1;
      (stuck.win.__dcSplashDone as () => void)();
      stuck.advance(4499);
      expect(stuck.classes.has('splash:out')).toBe(false);
      stuck.advance(2);
      expect(stuck.classes.has('splash:out')).toBe(true);
    });

    it('a clip that ends before the first screen waits for it; reduced motion holds the still briefly', () => {
      const b = boot();
      b.video.currentTime = 0.1;
      b.listeners.ended();
      expect(b.classes.has('splash:out')).toBe(false);
      (b.win.__dcSplashDone as () => void)();
      expect(b.classes.has('splash:out')).toBe(true);
      const r = boot({ reduced: true });
      (r.win.__dcSplashDone as () => void)();
      expect(r.classes.has('splash:out')).toBe(false);
      r.advance(700);
      expect(r.classes.has('splash:out')).toBe(true);
    });
  });

  it('serves /splash/ files with no session, and only those', () => {
    const none = () => null;
    expect(classifyMacRoute('GET', '/splash/launch-dark-1170x2532.png', none)).toBe('public');
    expect(classifyMacRoute('GET', '/splash/splash.mp4', none)).toBe('public');
    expect(classifyMacRoute('POST', '/splash/splash.mp4', none)).toBe('device');
    expect(classifyMacRoute('GET', '/splash/../api/handsfree/mac/status', none)).not.toBe('public');
    expect(classifyMacRoute('GET', '/splashy', none)).toBe('device');
  });
});
