import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runAppUpdateCheck } from '../../src/server/routes/launcher.js';
import { readAppUpdateCheck, writeAppUpdateCheck, installInFlight, INSTALL_STALE_MS } from '../../src/lib/app-update-check.js';
import { updateStatusLine, checkedAgo } from '../../dashboard/src/lib/selfUpdateStatus.js';

// Settings › Software update and the app menu's "Check for Updates…" (2026-12-15).

const t = (k: string) => k;

function fakeApp(home: string, version: string): void {
  const app = join(home, 'Applications', 'dreamcontext-beta.app');
  mkdirSync(join(app, 'Contents'), { recursive: true });
  writeFileSync(join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`);
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'app.json'), JSON.stringify({ version, path: app, installedAt: 1, source: 'local' }));
}

const resolveTo = (channel: 'stable' | 'beta', tag: string | null) =>
  (async () => ({ channel, release: tag ? { tag_name: tag, assets: [] } : null, stable: null })) as never;

describe('runAppUpdateCheck', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-upd-check-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('behind the channel: records installing and starts one background install', async () => {
    fakeApp(home, '0.50.1');
    let spawned = 0;
    const c = await runAppUpdateCheck({ home, resolve: resolveTo('beta', 'v0.50.3'), spawnUpdate: () => { spawned++; } });
    expect(c).toMatchObject({ running: '0.50.1', published: '0.50.3', channel: 'beta', state: 'installing' });
    expect(spawned).toBe(1);
    // A second click while it runs starts nothing.
    await runAppUpdateCheck({ home, resolve: resolveTo('beta', 'v0.50.3'), spawnUpdate: () => { spawned++; } });
    expect(spawned).toBe(1);
  });

  it('at or past the channel: current, nothing installs', async () => {
    fakeApp(home, '0.50.3');
    let spawned = 0;
    const c = await runAppUpdateCheck({ home, resolve: resolveTo('beta', 'v0.50.3'), spawnUpdate: () => { spawned++; } });
    expect(c.state).toBe('current');
    expect(spawned).toBe(0);
    expect(readAppUpdateCheck(home)?.state).toBe('current');
  });

  it('feed unreadable: an error the owner can act on', async () => {
    fakeApp(home, '0.50.3');
    const c = await runAppUpdateCheck({ home, resolve: resolveTo('stable', null), spawnUpdate: () => {} });
    expect(c.state).toBe('error');
    expect(c.message).toMatch(/could not be read/);
  });

  it('an install lost for 10 minutes no longer blocks a new check', () => {
    const now = 10_000_000;
    writeAppUpdateCheck({ checkedAt: now - INSTALL_STALE_MS - 1, running: '0.50.1', published: '0.50.3', channel: 'beta', state: 'installing' }, home);
    expect(installInFlight(readAppUpdateCheck(home), now)).toBe(false);
  });
});

describe('updateStatusLine', () => {
  const now = 1_000_000_000;
  it('a newer bundle on disk asks for a reopen first', () => {
    expect(updateStatusLine({ restartToFinish: true, installedVersion: '0.50.4', appVersion: '0.50.3', version: '0.50.3' }, false, now, t).tone).toBe('warn');
  });
  it('checking, then up to date with how long ago', () => {
    expect(updateStatusLine({ appVersion: '0.50.3', version: '0.50.3' }, true, now, t).text).toBe('settings.update.checking');
    const v = { appVersion: '0.50.3', version: '0.50.3', lastCheck: { checkedAt: now - 3 * 60_000, running: '0.50.3', published: '0.50.3', channel: 'beta' as const, state: 'current' as const } };
    expect(updateStatusLine(v, false, now, t)).toEqual({ text: 'settings.update.current', tone: 'ok' });
  });
  it('never checked', () => {
    expect(updateStatusLine({ appVersion: '0.50.3', version: '0.50.3', lastCheck: null }, false, now, t).tone).toBe('muted');
  });
  it('ago buckets', () => {
    expect(checkedAgo(now, now, t)).toBe('settings.update.ago.now');
    expect(checkedAgo(now - 5 * 60_000, now, (k) => (k === 'settings.update.ago.min' ? '{n} min ago' : k))).toBe('5 min ago');
  });
});
