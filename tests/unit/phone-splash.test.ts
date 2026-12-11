// The phone app's opening animation (owner 2026-12-11): the Mac app's own clip, a matching static
// launch image per iPhone size, public to a cookie-less fetch, and a page that carries the links.
// The WebKit/Chromium cold-start proof is scripts/verify/phone-splash.mjs.
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHONE_SPLASH_SIZES, SPLASH_BACKDROP, launchImageFile, splashLaunchLinks } from '../../src/lib/handsfree/mac/splash-images.js';
import { classifyMacRoute } from '../../src/lib/handsfree/mac/route-policy.js';
import { renderMacLoginPage } from '../../src/server/handsfree-login.js';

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
    expect(INDEX).toContain("sessionStorage.getItem('dc-splash')");
    expect(INDEX).toContain('dreamcontext-surface');
    expect(INDEX).toContain('display-mode: standalone');
    expect(readFileSync(join(ROOT, 'dashboard', 'src', 'main.tsx'), 'utf8')).toContain('__dcSplashDone');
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
