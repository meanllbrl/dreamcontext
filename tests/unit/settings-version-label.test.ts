/**
 * Settings → Version: the running app's version, channel and build as one copyable label, and no
 * npm version check anywhere the owner sees it (npm is exited: the app's own update feed is the
 * only source).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { versionLabel } from '../../dashboard/src/lib/selfUpdateStatus.js';
import { updateChannelView } from '../../src/server/routes/launcher.js';

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const STRINGS: Record<string, string> = { 'settings.version.channel.stable': 'Stable', 'settings.version.channel.beta': 'Beta' };
const t = (k: string) => STRINGS[k] ?? k;

describe('the version label', () => {
  it('names the version, the channel and the build', () => {
    expect(versionLabel({ version: '0.50.1', channel: 'beta', build: '05cc9d31e' }, t)).toBe('dreamcontext 0.50.1 · Beta · 05cc9d31e');
    expect(versionLabel({ version: '0.50.0', channel: 'stable', build: '4701c8692' }, t)).toBe('dreamcontext 0.50.0 · Stable · 4701c8692');
  });

  it('leaves the build out when this bundle carries none', () => {
    expect(versionLabel({ version: '0.50.0', channel: 'stable', build: null }, t)).toBe('dreamcontext 0.50.0 · Stable');
  });

  it('exists in English and Turkish', () => {
    const src = read('dashboard/src/context/I18nContext.tsx');
    for (const key of ['settings.version.group', 'settings.version.label', 'settings.version.hint', 'settings.version.copy',
      'settings.version.copied', 'settings.version.channel.stable', 'settings.version.channel.beta']) {
      const rows = [...src.matchAll(new RegExp(`'${key.replace(/\./g, '\\.')}': '([^']*)'`, 'g'))].map((m) => m[1]);
      expect(rows, key).toHaveLength(2);
      for (const row of rows) expect(row, key).not.toMatch(/—/);
    }
  });
});

describe('GET /api/launcher/update-channel carries the label parts', () => {
  const saved = process.env.DREAMCONTEXT_BUILD_COMMIT;
  afterEach(() => { if (saved === undefined) delete process.env.DREAMCONTEXT_BUILD_COMMIT; else process.env.DREAMCONTEXT_BUILD_COMMIT = saved; });

  it('the app version wins, and a stamped commit is the build', async () => {
    process.env.DREAMCONTEXT_BUILD_COMMIT = '05cc9d31e';
    const v = await updateChannelView({ home: '/nonexistent-home', env: { DREAMCONTEXT_APP_VERSION: '0.50.1', DREAMCONTEXT_DESKTOP: '1' }, fetchRelease: async () => ({ tag_name: 'v0.50.0' }) });
    // No channel record and ahead of stable 0.50.0: the app follows beta.
    expect(v).toMatchObject({ version: '0.50.1', appVersion: '0.50.1', build: '05cc9d31e', channel: 'beta' });
  });

  it('outside the app it names this CLI, and an unstamped or malformed build is null', async () => {
    process.env.DREAMCONTEXT_BUILD_COMMIT = 'not a sha; rm -rf';
    const v = await updateChannelView({ home: '/nonexistent-home', env: {}, fetchRelease: async () => null });
    expect(v.build).toBeNull();
    expect(v.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('no npm version check where the owner sees it', () => {
  it('the Settings version rows read only the update-channel route', () => {
    const src = read('dashboard/src/components/settings/AutoUpdateSetting.tsx').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/launcher\/self-update|version-check|npm/i);
    expect(src).toContain('/launcher/update-channel');
  });

  it('the header badge and its npm cache hook are gone', () => {
    expect(existsSync(join(ROOT, 'dashboard/src/components/layout/UpdateBadge.tsx'))).toBe(false);
    expect(existsSync(join(ROOT, 'dashboard/src/hooks/useVersionCheck.ts'))).toBe(false);
    for (const f of ['dashboard/src/components/layout/Header.tsx', 'dashboard/src/components/layout/newshell/NewShellControls.tsx']) {
      expect(read(f), f).not.toMatch(/UpdateBadge|useVersionCheck/);
    }
  });

  it('nothing in the dashboard calls the npm-fed routes', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (/\.tsx?$/.test(e.name) && !rel.endsWith('phoneSurface.ts') && /version-check|launcher\/self-update/.test(read(rel))) hits.push(rel);
      }
    };
    walk('dashboard/src');
    expect(hits).toEqual([]);
  });

  it('the Settings strings of the removed npm status lines are gone', () => {
    expect(read('dashboard/src/context/I18nContext.tsx')).not.toContain('settings.selfUpdate.');
  });
});
