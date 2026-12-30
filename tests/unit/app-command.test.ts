import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  detectPlatform,
  appArtifactName,
  pickAssetForArch,
  versionFromTag,
  readAppManifest,
  writeAppManifest,
  validateAppBundle,
  materializeAppBundle,
  installAppBundle,
  NewerOnDiskError,
  readBundleVersion,
  appAutoUpdateEnabled,
  appAutoUpdateOffPath,
  setAppAutoUpdate,
  installDirFor,
  defaultInstallDir,
  appRunningIn,
  maybeTriggerAppUpdate,
  downloadLatestArtifact,
  APP_BUNDLE_NAME,
  LOCAL_SIGNING_IDENTITY,
  parseSigningIdentity,
  parseDeveloperIdIdentity,
  parseDeveloperIdTeam,
  APP_RELEASE_TEAM_ID,
  type AppManifest,
} from '../../src/cli/commands/app.js';
import { createHash } from 'node:crypto';

const isDarwin = process.platform === 'darwin';

// ─── Pure helpers (run everywhere) ─────────────────────────────────────────────

describe('parseSigningIdentity', () => {
  const sha = '6F8FBB11177AD8F3FB8FE31F68B78F9228C9ADFA';
  it('finds the valid local identity among others', () => {
    const out = [
      '  1) 1111111111111111111111111111111111111111 "Apple Development: someone@example.com (ABC)"',
      `  2) ${sha} "${LOCAL_SIGNING_IDENTITY}"`,
      '     2 valid identities found',
    ].join('\n');
    expect(parseSigningIdentity(out)).toBe(sha);
  });
  it('returns null when only an untrusted copy is listed, or none', () => {
    expect(parseSigningIdentity(`  1) ${sha} "${LOCAL_SIGNING_IDENTITY}" (CSSMERR_TP_NOT_TRUSTED)`)).toBeNull();
    expect(parseSigningIdentity('     0 valid identities found')).toBeNull();
  });
});

describe('parseDeveloperIdIdentity', () => {
  const sha = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
  it('finds the release team\'s Developer ID among other identities', () => {
    const out = [
      '  1) 1111111111111111111111111111111111111111 "Apple Development: someone@example.com (ABC1234567)"',
      `  2) 2222222222222222222222222222222222222222 "${LOCAL_SIGNING_IDENTITY}"`,
      `  3) ${sha} "Developer ID Application: Example Studio (${APP_RELEASE_TEAM_ID})"`,
      '     3 valid identities found',
    ].join('\n');
    expect(parseDeveloperIdIdentity(out)).toBe(sha);
  });
  it('ignores another team\'s Developer ID and untrusted copies', () => {
    expect(parseDeveloperIdIdentity(`  1) ${sha} "Developer ID Application: Someone Else (ZZZZZZZZZZ)"`)).toBeNull();
    expect(
      parseDeveloperIdIdentity(`  1) ${sha} "Developer ID Application: Example Studio (${APP_RELEASE_TEAM_ID})" (CSSMERR_TP_NOT_TRUSTED)`),
    ).toBeNull();
  });
});

describe('parseDeveloperIdTeam', () => {
  it('reads the team of a Developer ID signature', () => {
    const details = [
      'Executable=/Applications/dreamcontext-beta.app/Contents/MacOS/dreamcontext-desktop',
      'Identifier=com.dreamcontext.beta',
      `Authority=Developer ID Application: Example Studio (${APP_RELEASE_TEAM_ID})`,
      'Authority=Developer ID Certification Authority',
      'Authority=Apple Root CA',
      `TeamIdentifier=${APP_RELEASE_TEAM_ID}`,
    ].join('\n');
    expect(parseDeveloperIdTeam(details)).toBe(APP_RELEASE_TEAM_ID);
  });
  it('is null for self-signed, Apple Development and ad-hoc signatures', () => {
    expect(parseDeveloperIdTeam(`Authority=${LOCAL_SIGNING_IDENTITY}\nTeamIdentifier=not set`)).toBeNull();
    expect(parseDeveloperIdTeam('Authority=Apple Development: a@b.c (ABC1234567)\nTeamIdentifier=ABC1234567')).toBeNull();
    expect(parseDeveloperIdTeam('Signature=adhoc\nTeamIdentifier=not set')).toBeNull();
  });
});

describe('detectPlatform', () => {
  it('maps arm64 → aarch64 on darwin', () => {
    expect(detectPlatform('darwin', 'arm64')).toEqual({ os: 'darwin', arch: 'aarch64' });
  });
  it('maps x64 → x86_64', () => {
    expect(detectPlatform('darwin', 'x64')).toEqual({ os: 'darwin', arch: 'x86_64' });
  });
  it('classifies windows/linux/other', () => {
    expect(detectPlatform('win32', 'x64').os).toBe('win32');
    expect(detectPlatform('linux', 'arm64').os).toBe('linux');
    expect(detectPlatform('freebsd' as NodeJS.Platform, 'mips' as string)).toEqual({ os: 'other', arch: 'other' });
  });
});

describe('appArtifactName', () => {
  it('matches the Tauri bundle naming', () => {
    expect(appArtifactName('0.8.0', 'aarch64')).toBe('dreamcontext-beta_0.8.0_aarch64.app.tar.gz');
  });
});

describe('pickAssetForArch', () => {
  const assets = [
    'dreamcontext-beta_0.8.0_aarch64.app.tar.gz',
    'dreamcontext-beta_0.8.0_x86_64.app.tar.gz',
    'dreamcontext-beta_0.8.0_aarch64.dmg',
    'source.zip',
  ];
  it('picks the arch-matching .app.tar.gz', () => {
    expect(pickAssetForArch(assets, 'aarch64')).toBe('dreamcontext-beta_0.8.0_aarch64.app.tar.gz');
    expect(pickAssetForArch(assets, 'x86_64')).toBe('dreamcontext-beta_0.8.0_x86_64.app.tar.gz');
  });
  it('returns null when no app tarball matches', () => {
    expect(pickAssetForArch(['source.zip', 'x.dmg'], 'aarch64')).toBeNull();
    expect(pickAssetForArch(assets, 'other')).toBeNull();
  });
});

describe('versionFromTag', () => {
  it('strips a leading v', () => {
    expect(versionFromTag('v0.8.0')).toBe('0.8.0');
    expect(versionFromTag('0.8.0')).toBe('0.8.0');
  });
});

describe('app manifest round-trip', () => {
  let home: string;
  beforeEach(() => {
    home = join(tmpdir(), `dc-appman-${Math.random().toString(36).slice(2)}`);
    mkdirSync(home, { recursive: true });
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('returns null when no manifest exists', () => {
    expect(readAppManifest(home)).toBeNull();
  });
  it('round-trips a manifest', () => {
    writeAppManifest({ version: '0.8.0', path: '/x/dreamcontext-beta.app', installedAt: 123, source: 'local' }, home);
    expect(readAppManifest(home)).toEqual({
      version: '0.8.0',
      path: '/x/dreamcontext-beta.app',
      installedAt: 123,
      source: 'local',
    });
  });
  it('returns null for a malformed manifest', () => {
    const p = join(home, '.dreamcontext');
    mkdirSync(p, { recursive: true });
    writeFileSync(join(p, 'app.json'), '{ broken', 'utf-8');
    expect(readAppManifest(home)).toBeNull();
  });
});

// ─── auto-update gate (pure) ───────────────────────────────────────────────────

describe('appAutoUpdateEnabled', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-autoupd-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('is on by default', () => {
    expect(appAutoUpdateEnabled({}, home)).toBe(true);
  });
  it('opts out with DREAMCONTEXT_APP_AUTO_UPDATE=0', () => {
    expect(appAutoUpdateEnabled({ DREAMCONTEXT_APP_AUTO_UPDATE: '0' }, home)).toBe(false);
  });
  it('is disabled by the master kill-switch', () => {
    expect(appAutoUpdateEnabled({ DREAMCONTEXT_VERSION_CHECK: '0' }, home)).toBe(false);
  });
  it('`app auto-update off` persists an opt-out a process with no such variable still honours', () => {
    expect(setAppAutoUpdate(false, home)).toBe(false);
    // The marker the app's updater (desktop/src-tauri/src/updater.rs AUTO_UPDATE_OFF_MARKER) reads.
    expect(appAutoUpdateOffPath(home)).toBe(join(home, '.dreamcontext', 'app-auto-update-off'));
    expect(existsSync(appAutoUpdateOffPath(home))).toBe(true);
    expect(appAutoUpdateEnabled({}, home)).toBe(false);
    expect(maybeTriggerAppUpdate({}, { spawner: () => { throw new Error('must not fire'); }, manifest: { version: '0.8.0', path: '/x/dreamcontext-beta.app', installedAt: 0, source: 'local' }, home })).toBe(false);
    expect(setAppAutoUpdate(true, home)).toBe(true);
    expect(appAutoUpdateEnabled({}, home)).toBe(true);
  });
  it('the marker name is the one the desktop updater reads', () => {
    const rust = readFileSync(join(__dirname, '..', '..', 'desktop', 'src-tauri', 'src', 'updater.rs'), 'utf-8');
    expect(rust).toContain('const AUTO_UPDATE_OFF_MARKER: &str = "app-auto-update-off";');
  });
});

describe('maybeTriggerAppUpdate', () => {
  const installed: AppManifest = { version: '0.8.0', path: '/x/dreamcontext-beta.app', installedAt: 0, source: 'local' };

  it('does NOT trigger when the app is not installed', () => {
    let fired = false;
    const out = maybeTriggerAppUpdate({}, { spawner: () => { fired = true; }, manifest: null });
    expect(out).toBe(false);
    expect(fired).toBe(false);
  });

  it('does NOT trigger when opted out', () => {
    let fired = false;
    const out = maybeTriggerAppUpdate(
      { DREAMCONTEXT_APP_AUTO_UPDATE: '0' },
      { spawner: () => { fired = true; }, manifest: installed },
    );
    expect(out).toBe(false);
    expect(fired).toBe(false);
  });

  it.skipIf(!isDarwin)('triggers when installed + enabled (macOS)', () => {
    let fired = false;
    const home = mkdtempSync(join(tmpdir(), 'dc-autoupd-'));
    const out = maybeTriggerAppUpdate({}, { spawner: () => { fired = true; }, manifest: installed, home });
    rmSync(home, { recursive: true, force: true });
    expect(out).toBe(true);
    expect(fired).toBe(true);
  });

  it('leaves a release that updates itself to its own updater', () => {
    let fired = false;
    const out = maybeTriggerAppUpdate(
      {},
      { spawner: () => { fired = true; }, manifest: { ...installed, source: 'github' }, selfUpdating: () => true },
    );
    expect(out).toBe(false);
    expect(fired).toBe(false);
  });
});

// ─── downloadLatestArtifact: checksum is mandatory (supply-chain) ──────────────

describe('downloadLatestArtifact: checksum and signature are mandatory', () => {
  // A payload `tauri signer sign` signed with a throwaway key (tests/fixtures/release-updater-sig).
  const FIX = join(__dirname, '..', 'fixtures', 'release-updater-sig');
  const tarball = readFileSync(join(FIX, 'example-setup.exe'));
  const sig = readFileSync(join(FIX, 'example-setup.exe.sig'), 'utf-8');
  const pubkey = readFileSync(join(FIX, 'throwaway.key.pub'), 'utf-8');
  const platform = { os: 'darwin', arch: 'aarch64' } as const;
  const assetName = 'dreamcontext-beta_0.9.0_aarch64.app.tar.gz';
  const goodSum = createHash('sha256').update(tarball).digest('hex');

  function mockFetch(assets: Array<{ name: string; body: Buffer | string }>): typeof fetch {
    return (async (url: string) => {
      const u = String(url);
      if (u.endsWith('/releases/latest')) {
        return {
          ok: true,
          json: async () => ({
            tag_name: 'v0.9.0',
            assets: assets.map((a) => ({ name: a.name, browser_download_url: `https://x/${a.name}` })),
          }),
        } as unknown as Response;
      }
      const match = assets.find((a) => u.endsWith(`/${a.name}`));
      const body = match ? match.body : '';
      return {
        ok: true,
        arrayBuffer: async () => (Buffer.isBuffer(body) ? body : Buffer.from(body)),
      } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  it('REFUSES to install when no .sha256 asset is present', async () => {
    const fetchImpl = mockFetch([{ name: assetName, body: tarball }, { name: `${assetName}.sig`, body: sig }]);
    await expect(downloadLatestArtifact('owner/repo', fetchImpl, { pubkey, platform })).rejects.toThrow(/missing.*sha256|unverified/i);
  });

  it('REJECTS on checksum mismatch', async () => {
    const fetchImpl = mockFetch([
      { name: assetName, body: tarball },
      { name: `${assetName}.sha256`, body: 'deadbeef  ' + assetName },
      { name: `${assetName}.sig`, body: sig },
    ]);
    await expect(downloadLatestArtifact('owner/repo', fetchImpl, { pubkey, platform })).rejects.toThrow(/mismatch/i);
  });

  it('REFUSES a matching checksum with no .sig (C10)', async () => {
    const fetchImpl = mockFetch([
      { name: assetName, body: tarball },
      { name: `${assetName}.sha256`, body: `${goodSum}  ${assetName}` },
    ]);
    await expect(downloadLatestArtifact('owner/repo', fetchImpl, { pubkey, platform })).rejects.toThrow(/missing.*\.sig/);
  });

  it('REFUSES a matching checksum whose .sig another key made (the app key refuses the throwaway one)', async () => {
    const fetchImpl = mockFetch([
      { name: assetName, body: tarball },
      { name: `${assetName}.sha256`, body: `${goodSum}  ${assetName}` },
      { name: `${assetName}.sig`, body: sig },
    ]);
    await expect(downloadLatestArtifact('owner/repo', fetchImpl, { platform })).rejects.toThrow(/not signed by the dreamcontext updater key/);
  });

  it('accepts a matching checksum and a .sig the trusted key made', async () => {
    const fetchImpl = mockFetch([
      { name: assetName, body: tarball },
      { name: `${assetName}.sha256`, body: `${goodSum}  ${assetName}` },
      { name: `${assetName}.sig`, body: sig },
    ]);
    const dl = await downloadLatestArtifact('owner/repo', fetchImpl, { pubkey, platform });
    expect(dl?.version).toBe('0.9.0');
    expect(dl?.archivePath.endsWith(assetName)).toBe(true);
    if (dl) rmSync(join(dl.archivePath, '..'), { recursive: true, force: true });
  });
});

// ─── macOS-only: real bundle install (uses ditto/plutil/xattr/pgrep) ───────────

function makeFakeApp(dir: string, name: string, version: string): string {
  const app = join(dir, name);
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(app, 'Contents', 'MacOS', 'dreamcontext-beta'), '#!/bin/sh\necho hi\n', { mode: 0o755 });
  writeFileSync(
    join(app, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>dreamcontext-beta</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleIdentifier</key><string>com.dreamcontext.beta</string>
</dict></plist>
`,
    'utf-8',
  );
  return app;
}

describe.skipIf(!isDarwin)('validateAppBundle / readBundleVersion (macOS)', () => {
  let work: string;
  beforeEach(() => {
    work = join(tmpdir(), `dc-validate-${Math.random().toString(36).slice(2)}`);
    mkdirSync(work, { recursive: true });
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  it('accepts a well-formed .app and reads its version', () => {
    const app = makeFakeApp(work, 'x.app', '1.2.3');
    expect(() => validateAppBundle(app)).not.toThrow();
    expect(readBundleVersion(app)).toBe('1.2.3');
  });
  it('rejects a non-.app path', () => {
    expect(() => validateAppBundle(join(work, 'nope'))).toThrow();
  });
  it('rejects a malformed bundle (no Info.plist)', () => {
    const bad = join(work, 'bad.app');
    mkdirSync(join(bad, 'Contents', 'MacOS'), { recursive: true });
    expect(() => validateAppBundle(bad)).toThrow();
  });
});

describe.skipIf(!isDarwin)('materializeAppBundle (macOS)', () => {
  let work: string;
  beforeEach(() => {
    work = join(tmpdir(), `dc-mat-${Math.random().toString(36).slice(2)}`);
    mkdirSync(work, { recursive: true });
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  it('returns a .app dir as-is', () => {
    const app = makeFakeApp(work, 'x.app', '1.0.0');
    expect(materializeAppBundle(app, work)).toBe(app);
  });
  it('extracts a .tar.gz and finds the .app', () => {
    const srcDir = join(work, 'src');
    mkdirSync(srcDir, { recursive: true });
    makeFakeApp(srcDir, 'x.app', '1.0.0');
    const tar = join(work, 'bundle.tar.gz');
    execFileSync('tar', ['-czf', tar, '-C', srcDir, 'x.app']);
    const extractDir = join(work, 'extract');
    mkdirSync(extractDir, { recursive: true });
    const out = materializeAppBundle(tar, extractDir);
    expect(out.endsWith('.app')).toBe(true);
    expect(readBundleVersion(out)).toBe('1.0.0');
  });
});

describe.skipIf(!isDarwin)('installAppBundle (macOS, real ditto/swap)', () => {
  let root: string;
  let home: string;
  let installDir: string;
  beforeEach(() => {
    root = join(tmpdir(), `dc-install-${Math.random().toString(36).slice(2)}`);
    home = join(root, 'home');
    installDir = join(root, 'Applications');
    mkdirSync(home, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('installs to <installDir>/dreamcontext-beta.app, no quarantine, writes manifest', () => {
    const src = makeFakeApp(root, 'whatever.app', '0.8.0');
    const res = installAppBundle(src, { installDir, home, signIdentity: null });

    const target = join(installDir, APP_BUNDLE_NAME);
    expect(res.path).toBe(target);
    expect(res.version).toBe('0.8.0');
    expect(res.replaced).toBe(false);
    expect(existsSync(target)).toBe(true);

    // No quarantine attribute on the installed bundle.
    const attrs = execFileSync('xattr', [target], { encoding: 'utf-8' }).toString();
    expect(attrs).not.toContain('com.apple.quarantine');

    // Manifest recorded.
    const man = readAppManifest(home);
    expect(man?.version).toBe('0.8.0');
    expect(man?.path).toBe(target);
  });

  it('replaces an existing install atomically and bumps the version', () => {
    installAppBundle(makeFakeApp(join(root, 'a'), 'a.app', '0.8.0'), { installDir, home, signIdentity: null });
    const res = installAppBundle(makeFakeApp(join(root, 'b'), 'b.app', '0.9.0'), { installDir, home, signIdentity: null });

    expect(res.replaced).toBe(true);
    expect(res.version).toBe('0.9.0');
    expect(readBundleVersion(join(installDir, APP_BUNDLE_NAME))).toBe('0.9.0');
    expect(readAppManifest(home)?.version).toBe('0.9.0');

    // No staging/backup leftovers.
    const leftovers = readFileSync; // noop ref to keep import used
    void leftovers;
    expect(existsSync(join(installDir, `.${APP_BUNDLE_NAME}.new-${process.pid}`))).toBe(false);
    expect(existsSync(join(installDir, `.${APP_BUNDLE_NAME}.old-${process.pid}`))).toBe(false);
  });

  describe('an update looks at the disk right before it writes', () => {
    const put = (version: string, onlyOverOlder: boolean) =>
      installAppBundle(makeFakeApp(join(root, `src-${version}`), 'a.app', version), { installDir, home, signIdentity: null, onlyOverOlder });
    const target = () => join(installDir, APP_BUNDLE_NAME);

    it.each(['0.50.23', '0.50.22'])('%s on disk is not replaced by the published 0.50.22', (onDisk) => {
      put(onDisk, false);
      const manifest = readAppManifest(home);
      expect(() => put('0.50.22', true)).toThrow(NewerOnDiskError);
      expect(readBundleVersion(target())).toBe(onDisk);
      expect(readAppManifest(home)).toEqual(manifest);
      expect(existsSync(join(installDir, `.${APP_BUNDLE_NAME}.new-${process.pid}`))).toBe(false);
    });

    it('an older, a missing and a broken app are replaced', () => {
      expect(put('0.50.9', true).version).toBe('0.50.9');
      expect(put('0.50.22', true).version).toBe('0.50.22');
      // Only the executable is gone (security software): the same version repairs it.
      const exe = join(target(), 'Contents', 'MacOS', 'dreamcontext-beta');
      rmSync(exe);
      expect(put('0.50.22', true).version).toBe('0.50.22');
      expect(existsSync(exe)).toBe(true);
      rmSync(join(target(), 'Contents', 'MacOS'), { recursive: true });
      expect(put('0.50.21', true).version).toBe('0.50.21');
      rmSync(target(), { recursive: true });
      expect(put('0.50.20', true).version).toBe('0.50.20');
    });

    it('going back on purpose (`app install --from`) still works', () => {
      put('0.50.23', false);
      expect(put('0.50.22', false).version).toBe('0.50.22');
    });
  });
});

// ── The two defects the owner hit on 2026-09-21, in one sitting ─────────────────────────
//
// He ended up with `dreamcontext-beta.app` in BOTH `/Applications` and `~/Applications`, and
// `app status` told him the one he was looking at was not running. Two separate bugs that
// compound: the duplicate is what an update creates, and the false negative is what stops
// anyone noticing which copy is live.

describe('installDirFor — an update updates the app you HAVE', () => {
  it('goes beside the installed bundle, not to ~/Applications', () => {
    // The whole defect: `status` reads the manifest (here /Applications) while install wrote
    // to ~/Applications unconditionally, so `update` laid down a SECOND bundle and the user
    // updated one copy while launching the other.
    const home = mkdtempSync(join(tmpdir(), 'dc-app-dir-'));
    const installed = join(home, 'Elsewhere');
    mkdirSync(join(installed, APP_BUNDLE_NAME), { recursive: true });
    writeAppManifest(
      { version: '0.28.0', path: join(installed, APP_BUNDLE_NAME), installedAt: 1, source: 'local' },
      home,
    );
    expect(installDirFor(undefined, home)).toBe(installed);
    expect(installDirFor(undefined, home)).not.toBe(defaultInstallDir(home));
  });

  it('falls back to ~/Applications when nothing is installed yet', () => {
    const home = mkdtempSync(join(tmpdir(), 'dc-app-dir-'));
    expect(installDirFor(undefined, home)).toBe(defaultInstallDir(home));
  });

  it('falls back when the manifest points at a bundle that is GONE', () => {
    // A manifest outliving its bundle must not send an install into a directory the user
    // deleted — that would silently resurrect the copy they just removed.
    const home = mkdtempSync(join(tmpdir(), 'dc-app-dir-'));
    writeAppManifest(
      { version: '0.28.0', path: join(home, 'Deleted', APP_BUNDLE_NAME), installedAt: 1, source: 'local' },
      home,
    );
    expect(installDirFor(undefined, home)).toBe(defaultInstallDir(home));
  });

  it('an explicit --dir still wins — that is how you move it on purpose', () => {
    const home = mkdtempSync(join(tmpdir(), 'dc-app-dir-'));
    mkdirSync(join(home, 'Applications', APP_BUNDLE_NAME), { recursive: true });
    writeAppManifest(
      { version: '0.28.0', path: join(home, 'Applications', APP_BUNDLE_NAME), installedAt: 1, source: 'local' },
      home,
    );
    expect(installDirFor('/Applications', home)).toBe('/Applications');
  });
});

describe('appRunningIn — a running app reports running', () => {
  const SELF = 4242;
  const MARKER = `${APP_BUNDLE_NAME}/Contents/MacOS/`;
  // Real `ps -Ao pid=,args=` output, including the leading-space alignment ps actually emits.
  const PS = [
    '    1 /sbin/launchd',
    ' 94896 /Applications/dreamcontext-beta.app/Contents/MacOS/dreamcontext-desktop',
    ' 12864 /usr/bin/node /Users/x/projects/dreamcontext/dist/index.js dashboard',
  ].join('\n');

  it('finds the app ps can see — the case pgrep answered "no" to', () => {
    // Measured 2026-09-21: `ps -A` listed 660 processes, `pgrep -f .` listed 644, and the
    // running app was in the difference. No pattern found it, not even a 5-char prefix.
    expect(appRunningIn(PS, SELF, MARKER)).toBe(true);
  });

  it('…at the OTHER install path too, where the 66-char truncation bites', () => {
    const ps = ' 1932 /Users/kerem/Applications/dreamcontext-beta.app/Contents/MacOS/dreamcontext-desktop';
    expect(appRunningIn(ps, SELF, MARKER)).toBe(true);
  });

  it('says no when nothing is running', () => {
    expect(appRunningIn('    1 /sbin/launchd\n  500 /usr/bin/ssh-agent', SELF, MARKER)).toBe(false);
  });

  it('does NOT match the command asking the question', () => {
    // The reason the old marker was lengthened past the bare bundle name in the first place:
    // `app install --from …/dreamcontext-beta.app` carries the path on its own command line.
    // Dropping our own pid is what lets the marker stay long AND stay honest.
    const ps = ` ${SELF} node dreamcontext app install --from /tmp/dreamcontext-beta.app/Contents/MacOS/`;
    expect(appRunningIn(ps, SELF, MARKER)).toBe(false);
  });

  it('the bundle NAME alone is not evidence — only the executable directory is', () => {
    // A bundle sitting in a tarball, being copied, or named in any command is not a launched
    // app. Only `<bundle>/Contents/MacOS/` means a process is executing out of it.
    const ps = ' 777 /usr/bin/ditto /tmp/build/dreamcontext-beta.app /Applications/dreamcontext-beta.app';
    expect(appRunningIn(ps, SELF, MARKER)).toBe(false);
  });

  it('scoped to ONE bundle, so a stale copy elsewhere is not your app', () => {
    // `isAppRunning(installed.path)` narrows the marker to the installed bundle — otherwise a
    // forgotten copy under ~/Applications would report the /Applications app as running.
    const scoped = `${join('/Applications', APP_BUNDLE_NAME)}/Contents/MacOS/`;
    const ps = ' 999 /Users/x/Applications/dreamcontext-beta.app/Contents/MacOS/dreamcontext-desktop';
    expect(appRunningIn(ps, SELF, scoped)).toBe(false);
    expect(appRunningIn(ps, SELF, MARKER)).toBe(true);
  });
});
