import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { APP_BETA_FEED, appSourceNote, resolveUpdateRelease } from '../../src/cli/commands/app.js';
import { effectiveUpdateChannel, setUpdateChannel } from '../../src/lib/update-channel.js';
import { compareVersions } from '../../src/lib/version-check.js';

// 2026-12-15: the owner's Mac ran a local build 0.50.1 with no channel record. The CLI's update of
// that app read only GitHub's /releases/latest (stable 0.50.0), said "up to date", and beta 0.50.3
// never came; he downloaded it by hand. These pin the comparison that failed.

const STABLE = { tag_name: 'v0.50.0', assets: [] };
const BETA = { tag_name: 'v0.50.3', assets: [] };

function fakeFetch(asked: string[]): typeof fetch {
  return (async (url: string | URL) => {
    const u = String(url);
    asked.push(u);
    const ok = (body: unknown) => ({ ok: true, json: async () => body }) as Response;
    if (u.endsWith('/releases/latest')) return ok(STABLE);
    if (u === APP_BETA_FEED) return ok({ version: '0.50.3', platforms: {} });
    if (u.endsWith('/releases/tags/v0.50.3')) return ok(BETA);
    return { ok: false, json: async () => ({}) } as Response;
  }) as typeof fetch;
}

describe('the release an app update compares against', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-upd-chan-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('no record, app ahead of stable (local 0.50.1 vs stable 0.50.0): the beta 0.50.3 is the target', async () => {
    const asked: string[] = [];
    const r = await resolveUpdateRelease('0.50.1', { home, fetchImpl: fakeFetch(asked) });
    expect(r.channel).toBe('beta');
    expect(r.release?.tag_name).toBe('v0.50.3');
    expect(compareVersions('0.50.1', '0.50.3')).toBeLessThan(0); // so the update installs
  });

  it('no record, app at stable: stays on stable, beta is not read', async () => {
    const asked: string[] = [];
    const r = await resolveUpdateRelease('0.50.0', { home, fetchImpl: fakeFetch(asked) });
    expect(r.channel).toBe('stable');
    expect(r.release?.tag_name).toBe('v0.50.0');
    expect(asked.some((u) => u === APP_BETA_FEED)).toBe(false);
  });

  it('an explicit stable record wins: the build ahead of stable stays (never a downgrade)', async () => {
    setUpdateChannel('stable', home);
    const r = await resolveUpdateRelease('0.50.1', { home, fetchImpl: fakeFetch([]) });
    expect(r.channel).toBe('stable');
    expect(compareVersions('0.50.1', versionTag(r.release?.tag_name))).toBeGreaterThan(0);
  });

  it('a beta record reads the beta feed without asking stable', async () => {
    setUpdateChannel('beta', home);
    const asked: string[] = [];
    const r = await resolveUpdateRelease('0.50.0', { home, fetchImpl: fakeFetch(asked) });
    expect(r.channel).toBe('beta');
    expect(r.release?.tag_name).toBe('v0.50.3');
    expect(asked.some((u) => u.endsWith('/releases/latest'))).toBe(false);
  });

  it('a local build at the release number is not replaced by that release (it was cut from it)', async () => {
    const r = await resolveUpdateRelease('0.50.3', { home, fetchImpl: fakeFetch([]) });
    expect(compareVersions('0.50.3', versionTag(r.release?.tag_name))).toBe(0);
  });
});

describe('effectiveUpdateChannel', () => {
  it('record wins; no record follows beta only when ahead of stable', () => {
    expect(effectiveUpdateChannel('stable', '0.9.0', '0.1.0', compareVersions)).toBe('stable');
    expect(effectiveUpdateChannel('beta', '0.1.0', '0.9.0', compareVersions)).toBe('beta');
    expect(effectiveUpdateChannel(null, '0.50.1', '0.50.0', compareVersions)).toBe('beta');
    expect(effectiveUpdateChannel(null, '0.50.0', '0.50.0', compareVersions)).toBe('stable');
    expect(effectiveUpdateChannel(null, '0.50.1', null, compareVersions)).toBe('stable');
  });
});

describe('app status names a local build as one', () => {
  it('a local build is never reported as the published release', () => {
    expect(appSourceNote('local', '0.50.3')).toContain('local build');
    expect(appSourceNote('github', '0.50.3')).toBe('');
  });
});

function versionTag(tag: string | undefined): string {
  return (tag ?? '').replace(/^v/, '');
}
