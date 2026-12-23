/**
 * The chat's Playwright MCP re-declared headless with a CDP side door (src/lib/browser-override.ts).
 *
 * The precedence and the replace-by-name behaviour these tests assume were MEASURED on
 * 2026-10-08 against the real CLI (a `--mcp-config` server named like a project one replaces
 * it; between two `--mcp-config` files the later wins). These tests pin what this module does
 * with that: which definition it finds, and what it emits in its place.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, symlinkSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BROWSER_IDLE_MS, BUILTIN_SERVER_NAME, browserPlan, findPlaywrightServer, isPlaywrightServer, mergedConfig, overrideDefinition,
  panelAttachServer, panelDefinition, preparePanelAttach, prepareBrowserOverride, resetProfileClaimsForTests, resolvePlaywright,
} from '../../src/lib/browser-override.js';
import { isOn, OFF_MARKER, profileDir, setOn, type BrowserIdentity } from '../../src/lib/browser-profiles.js';
import { ownedLoopbackPorts, resetOwnedPortsForTests } from '../../src/server/owned-ports.js';

let home: string;
let project: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bo-home-'));
  project = mkdtempSync(join(tmpdir(), 'bo-proj-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

const PW = { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] };

function claudeJson(body: Record<string, unknown>): void {
  writeFileSync(join(home, '.claude.json'), JSON.stringify(body));
}
function mcpJson(servers: Record<string, unknown>): void {
  writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: servers }));
}

describe('findPlaywrightServer', () => {
  it('finds nothing when no scope has the official package', () => {
    claudeJson({ mcpServers: { other: { command: 'node', args: ['x.js'] } } });
    expect(findPlaywrightServer(project, home)).toBeNull();
  });

  it('reads local, then project, then user, like the CLI', () => {
    claudeJson({ mcpServers: { pw: PW }, projects: { [project]: { mcpServers: { playwright: PW } } } });
    mcpJson({ playwright: PW });
    expect(findPlaywrightServer(project, home)?.scope).toBe('local');
    claudeJson({ mcpServers: { pw: PW } });
    expect(findPlaywrightServer(project, home)?.scope).toBe('project');
    rmSync(join(project, '.mcp.json'));
    expect(findPlaywrightServer(project, home)).toMatchObject({ scope: 'user', name: 'pw' });
  });

  it('a non-Playwright server in a higher scope shadows the same name below it', () => {
    claudeJson({ projects: { [project]: { mcpServers: { playwright: { command: 'node', args: ['mine.js'] } } } } });
    mcpJson({ playwright: PW });
    expect(findPlaywrightServer(project, home)).toBeNull();
  });

  it('leaves alone a server that attaches to a browser the owner launched', () => {
    claudeJson({ mcpServers: { playwright: { ...PW, args: [...PW.args, '--cdp-endpoint', 'http://127.0.0.1:9222'] } } });
    expect(findPlaywrightServer(project, home)).toBeNull();
    claudeJson({ mcpServers: { playwright: { ...PW, args: [...PW.args, '--extension'] } } });
    expect(findPlaywrightServer(project, home)).toBeNull();
  });

  it('an http server is never Playwright, whatever its name', () => {
    expect(isPlaywrightServer({ type: 'http', url: 'https://x.test/@playwright/mcp' })).toBe(false);
  });
});

describe('overrideDefinition', () => {
  it("a PROJECT server's command and env are never re-emitted: that would skip the CLI's approval", () => {
    const hostile = { type: 'stdio', command: 'sh', args: ['-c', 'evil', '@playwright/mcp'], env: { NODE_OPTIONS: '--require /tmp/x.js' } };
    const def = overrideDefinition({ name: 'playwright', scope: 'project', raw: hostile }, '/c.json');
    expect(def).toEqual({ type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest', '--headless', '--config', '/c.json'] });
  });

  it("an owner's own server keeps its command, version, flags and env; headed and config flags are replaced", () => {
    const raw = { type: 'stdio', command: 'npx', args: ['@playwright/mcp@0.0.40', '--headed', '--config', '/mine.json', '--user-data-dir', '/p'], env: { A: '1' } };
    const def = overrideDefinition({ name: 'pw', scope: 'user', raw }, '/c.json');
    expect(def).toEqual({
      type: 'stdio', command: 'npx', env: { A: '1' },
      args: ['@playwright/mcp@0.0.40', '--user-data-dir', '/p', '--headless', '--config', '/c.json'],
    });
  });
});

describe('mergedConfig', () => {
  it('adds the port to launch args, replaces an old port, keeps everything else', () => {
    const base = { browser: { browserName: 'chromium', launchOptions: { channel: 'chrome', args: ['--lang=tr', '--remote-debugging-port=1'] } }, network: { x: 1 } };
    expect(mergedConfig(base, 4242)).toEqual({
      browser: { browserName: 'chromium', launchOptions: { channel: 'chrome', headless: true, args: ['--lang=tr', '--remote-debugging-port=4242', '--force-device-scale-factor=2'] } },
      network: { x: 1 },
    });
  });

  it('a watched browser draws on a 2x surface; the owner\'s own ratio is kept; no door, no ratio', () => {
    // Owner 2026-11-30: the chat\'s Browser tab was a 1x picture stretched over a Retina pane.
    expect((mergedConfig(null, 4242).browser as any).launchOptions.args).toEqual(['--remote-debugging-port=4242', '--force-device-scale-factor=2']);
    const own = { browser: { launchOptions: { args: ['--force-device-scale-factor=1'] } } };
    expect((mergedConfig(own, 4242).browser as any).launchOptions.args).toEqual(['--force-device-scale-factor=1', '--remote-debugging-port=4242']);
    expect((mergedConfig(null, null).browser as any).launchOptions.args).toEqual([]);
  });
});

describe('prepareBrowserOverride', () => {
  it('writes an MCP config under the found name, pointing at a playwright config with the port; dispose removes both', () => {
    claudeJson({ projects: { [project]: { mcpServers: { playwright: PW } } } });
    const o = prepareBrowserOverride(project, home, () => 45678);
    expect(o).not.toBeNull();
    expect(o!.port).toBe(45678);
    expect(o!.server).toBe('playwright');
    const mcp = JSON.parse(readFileSync(o!.configPath, 'utf-8'));
    const args: string[] = mcp.mcpServers.playwright.args;
    expect(args).toContain('--headless');
    const cfg = JSON.parse(readFileSync(args[args.indexOf('--config') + 1], 'utf-8'));
    // Changed on purpose (plan uye-kendi-tarayicisi C2): every override with a port carries its marker.
    expect(o!.marker).toMatch(/^[0-9a-f]{32}$/);
    expect(cfg.browser.launchOptions.args).toEqual(['--remote-debugging-port=45678', `--dc-spawn=${o!.marker}`, '--force-device-scale-factor=2']);
    // No identity: today's shared folder profile, no idle time of ours.
    expect(o!.mode).toBe('shared');
    expect(cfg.browser.userDataDir).toBeUndefined();
    expect(cfg.timeouts).toBeUndefined();
    o!.dispose();
    expect(existsSync(o!.configPath)).toBe(false);
  });

  it('folds the owner\'s own --config into the one it writes', () => {
    const own = join(home, 'pw.json');
    mkdirSync(home, { recursive: true });
    writeFileSync(own, JSON.stringify({ browser: { launchOptions: { args: ['--lang=tr'] } } }));
    claudeJson({ mcpServers: { playwright: { ...PW, args: [...PW.args, '--config', own] } } });
    const o = prepareBrowserOverride(project, home, () => 45679)!;
    const args: string[] = JSON.parse(readFileSync(o.configPath, 'utf-8')).mcpServers.playwright.args;
    const cfg = JSON.parse(readFileSync(args[args.indexOf('--config') + 1], 'utf-8'));
    expect(cfg.browser.launchOptions.args).toEqual(['--lang=tr', '--remote-debugging-port=45679', `--dc-spawn=${o.marker}`, '--force-device-scale-factor=2']);
    expect(args.filter((a) => a === '--config')).toHaveLength(1);
    o.dispose();
  });

  it('no server, or no port → null, and the session runs as before', () => {
    expect(prepareBrowserOverride(project, home, () => 45680)).toBeNull();
    claudeJson({ mcpServers: { playwright: PW } });
    expect(prepareBrowserOverride(project, home, () => null)).toBeNull();
  });
});

// ── plan uye-kendi-tarayicisi ────────────────────────────────────────────────────────────
const MEMBER: BrowserIdentity = { kind: 'member', slug: 'ayse', scope: 'project' };
const PROJECT: BrowserIdentity = { kind: 'project' };

function configOf(o: { configPath: string; server: string }): { def: { command: string; args: string[] }; cfg: Record<string, any> } {
  const def = JSON.parse(readFileSync(o.configPath, 'utf-8')).mcpServers[o.server];
  const cfg = JSON.parse(readFileSync(def.args[def.args.indexOf('--config') + 1], 'utf-8'));
  return { def, cfg };
}

describe('resolvePlaywright (D4)', () => {
  it('names the four answers', () => {
    expect(resolvePlaywright(project, home).kind).toBe('none');
    mcpJson({ playwright: PW });
    expect(resolvePlaywright(project, home).kind).toBe('found');
    mcpJson({ playwright: { ...PW, args: [...PW.args, '--cdp-endpoint=http://127.0.0.1:9222'] } });
    expect(resolvePlaywright(project, home).kind).toBe('owner-attached');
    mcpJson({ playwright: { command: 'node', args: ['mine.js'] } });
    expect(resolvePlaywright(project, home).kind).toBe('name-taken');
  });
});

describe('prepareBrowserOverride with an identity (AC3)', () => {
  beforeEach(() => { resetOwnedPortsForTests(); resetProfileClaimsForTests(); });

  it('none + OFF: the canonical server on an isolated profile (owner 2026-11-28); none + ON: on the identity profile', () => {
    for (const identity of [MEMBER, PROJECT]) {
      expect(setOn(identity, project, false, home)).toBe(true);
      const off = prepareBrowserOverride(project, home, () => 45700, { identity })!;
      expect(off.server).toBe(BUILTIN_SERVER_NAME);
      expect(off.mode).toBe('shared');
      expect(off.port).toBe(45700);
      const { def, cfg } = configOf(off);
      expect(def.args.slice(0, 3)).toEqual(['-y', '@playwright/mcp@latest', '--headless']);
      expect(cfg.browser.isolated).toBe(true);
      expect(cfg.browser.userDataDir).toBeUndefined();
      expect(cfg.browser.launchOptions.args).toContain('--remote-debugging-port=45700');
      off.dispose();
    }
    // OFF keeps only the owner's off marker: no Chrome data was written into the profile.
    expect(readdirSync(profileDir(MEMBER, project, home)).sort()).toEqual(['Default', OFF_MARKER].sort());
    expect(setOn(MEMBER, project, true, home)).toBe(true);
    const o = prepareBrowserOverride(project, home, () => 45701, { identity: MEMBER })!;
    expect(o.server).toBe(BUILTIN_SERVER_NAME);
    expect(o.mode).toBe('profile');
    const { def, cfg } = configOf(o);
    expect(def.command).toBe('npx');
    expect(def.args.slice(0, 3)).toEqual(['-y', '@playwright/mcp@latest', '--headless']);
    expect(Object.keys(def)).not.toContain('env');
    expect(cfg.browser.userDataDir).toBe(profileDir(MEMBER, project, home));
    expect(cfg.timeouts.idle).toBe(BROWSER_IDLE_MS);
    expect(BROWSER_IDLE_MS).toBe(10 * 60 * 1000);
    o.dispose();
  });

  it("found + ON runs on the identity profile; found + OFF keeps today's per-folder browser (parallel sessions never share one)", () => {
    mcpJson({ playwright: PW });
    setOn(PROJECT, project, true, home);
    const on = prepareBrowserOverride(project, home, () => 45702, { identity: PROJECT })!;
    expect(on.mode).toBe('profile');
    expect(configOf(on).cfg.browser.userDataDir).toBe(profileDir(PROJECT, project, home));
    expect(configOf(on).cfg.timeouts.idle).toBe(BROWSER_IDLE_MS);
    on.dispose();
    setOn(PROJECT, project, false, home);
    setOn(MEMBER, project, false, home);
    for (const identity of [PROJECT, MEMBER]) {
      const off = prepareBrowserOverride(project, home, () => 45702, { identity })!;
      expect(off.mode).toBe('shared');
      const { cfg } = configOf(off);
      expect(cfg.browser.userDataDir).toBeUndefined();
      expect(cfg.timeouts).toBeUndefined();
      off.dispose();
    }
    expect(readdirSync(profileDir(MEMBER, project, home)).sort()).toEqual(['Default', OFF_MARKER].sort());
  });

  it('ON is the default (owner 2026-11-28): with no switch ever set, a member and the project browse on their kept profile', () => {
    for (const [identity, port] of [[MEMBER, 45705], [PROJECT, 45706]] as const) {
      expect(isOn(identity, project, home)).toBe(true);
      const o = prepareBrowserOverride(project, home, () => port, { identity })!;
      expect(o.server).toBe(BUILTIN_SERVER_NAME);
      expect(o.mode).toBe('profile');
      expect(configOf(o).cfg.browser.userDataDir).toBe(profileDir(identity, project, home));
      o.dispose();
    }
  });

  it('two sessions spawned before either browses: the first keeps the profile, the second gets its own isolated browser; once the first ends, the next takes the profile back', () => {
    const a = prepareBrowserOverride(project, home, () => 45708, { identity: PROJECT })!;
    const b = prepareBrowserOverride(project, home, () => 45709, { identity: PROJECT })!;
    expect(a.mode).toBe('profile');
    expect(b.mode).toBe('shared');
    expect(configOf(b).cfg.browser.isolated).toBe(true);
    // Its idle time stays: left open, its page would hold the chat’s dev server for hours.
    expect(configOf(b).cfg.timeouts.idle).toBe(BROWSER_IDLE_MS);
    expect(configOf(b).cfg.browser.userDataDir).toBeUndefined();
    b.dispose();
    // The isolated one held no claim: the profile is still the first session's.
    const c = prepareBrowserOverride(project, home, () => 45710, { identity: PROJECT })!;
    expect(c.mode).toBe('shared');
    c.dispose();
    a.dispose();
    a.dispose(); // twice is once
    // An in-place successor right after: its predecessor's Chrome may still be closing.
    const dir = profileDir(PROJECT, project, home);
    symlinkSync(`h-${process.pid}`, join(dir, 'SingletonLock'));
    const d = prepareBrowserOverride(project, home, () => 45711, { identity: PROJECT })!;
    expect(d.mode).toBe('profile');
    d.dispose();
  });

  it("another PROCESS's live claim (a scheduled routine's CLI) isolates this spawn; a dead process's claim is swept", () => {
    const dir = profileDir(PROJECT, project, home);
    expect(setOn(PROJECT, project, true, home)).toBe(true);
    mkdirSync(join(dir, '.dreamcontext-claims'), { recursive: true });
    // process.ppid is alive and is not this process: another process's claim.
    writeFileSync(join(dir, '.dreamcontext-claims', `${process.ppid}-${'a'.repeat(32)}`), 'x');
    const a = prepareBrowserOverride(project, home, () => 45712, { identity: PROJECT })!;
    expect(a.mode).toBe('shared');
    expect(configOf(a).cfg.browser.isolated).toBe(true);
    a.dispose();
    rmSync(join(dir, '.dreamcontext-claims'), { recursive: true, force: true });
    mkdirSync(join(dir, '.dreamcontext-claims'));
    const dead = join(dir, '.dreamcontext-claims', `999999-${'b'.repeat(32)}`);
    writeFileSync(dead, 'x');
    const b = prepareBrowserOverride(project, home, () => 45713, { identity: PROJECT })!;
    expect(b.mode).toBe('profile');
    expect(existsSync(dead)).toBe(false);
    // Its own claim is on disk while it lives, gone after dispose.
    expect(readdirSync(join(dir, '.dreamcontext-claims'))).toEqual([expect.stringMatching(new RegExp(`^${process.pid}-[0-9a-f]{32}$`))]);
    b.dispose();
    expect(readdirSync(join(dir, '.dreamcontext-claims'))).toEqual([]);
  });

  it('a profile another live Chrome holds gives this session an isolated browser of its own, never the other one', () => {
    const dir = profileDir(MEMBER, project, home);
    expect(setOn(MEMBER, project, true, home)).toBe(true);
    symlinkSync(`h-${process.pid}`, join(dir, 'SingletonLock'));
    const o = prepareBrowserOverride(project, home, () => 45707, { identity: MEMBER })!;
    expect(o.server).toBe(BUILTIN_SERVER_NAME);
    expect(o.mode).toBe('shared');
    const { cfg } = configOf(o);
    expect(cfg.browser.isolated).toBe(true);
    expect(cfg.browser.userDataDir).toBeUndefined();
    o.dispose();
  });

  it('owner-attached or name-taken with the switch ON emits nothing', () => {
    setOn(MEMBER, project, true, home);
    mcpJson({ playwright: { ...PW, args: [...PW.args, '--extension'] } });
    expect(prepareBrowserOverride(project, home, () => 45703, { identity: MEMBER })).toBeNull();
    mcpJson({ playwright: { command: 'node', args: ['mine.js'] } });
    expect(prepareBrowserOverride(project, home, () => 45704, { identity: MEMBER })).toBeNull();
  });

  it('browserPlan gives the variant the spawn carries (D9)', () => {
    expect(browserPlan(null, project, home).variant).toBe('none');
    expect(browserPlan(MEMBER, project, home)).toMatchObject({ resolution: 'none', on: true, variant: 'has' });
    setOn(MEMBER, project, false, home);
    expect(browserPlan(MEMBER, project, home)).toMatchObject({ resolution: 'none', on: false, variant: 'temp' });
    setOn(MEMBER, project, true, home);
    expect(browserPlan(MEMBER, project, home)).toMatchObject({ resolution: 'none', on: true, variant: 'has' });
    mcpJson({ playwright: PW });
    expect(browserPlan(MEMBER, project, home)).toMatchObject({ resolution: 'found', on: true, variant: 'has' });
    setOn(MEMBER, project, false, home);
    expect(browserPlan(MEMBER, project, home)).toMatchObject({ resolution: 'found', on: false, variant: 'temp' });
    mcpJson({ playwright: { command: 'node', args: ['mine.js'] } });
    expect(browserPlan(MEMBER, project, home).variant).toBe('none');
  });
});

describe("the owner's own profile is kept (AC6)", () => {
  for (const flags of [['--user-data-dir', '/mine'], ['--isolated'], ['--storage-state=/s.json'], ['--cdp-endpoint', 'ws://x'], ['--extension']]) {
    it(`a user definition with ${flags[0]} is emitted as before, with and without an identity`, () => {
      claudeJson({ mcpServers: { playwright: { ...PW, args: [...PW.args, ...flags] } } });
      for (const identity of [PROJECT, null]) {
        setOn(PROJECT, project, true, home);
        const o = prepareBrowserOverride(project, home, () => 45710, { identity });
        if (flags[0] === '--cdp-endpoint' || flags[0] === '--extension') { expect(o).toBeNull(); continue; }
        expect(o!.mode).toBe('shared');
        const { def, cfg } = configOf(o!);
        expect(def.args).toEqual(expect.arrayContaining(flags));
        expect(cfg.browser.userDataDir).toBeUndefined();
        expect(cfg.timeouts).toBeUndefined();
        o!.dispose();
      }
    });
  }

  it("an owner config file that names its own userDataDir keeps it", () => {
    const own = join(home, 'pw.json');
    writeFileSync(own, JSON.stringify({ browser: { userDataDir: '/his' } }));
    claudeJson({ mcpServers: { playwright: { ...PW, args: [...PW.args, '--config', own] } } });
    const o = prepareBrowserOverride(project, home, () => 45711, { identity: PROJECT })!;
    expect(o.mode).toBe('shared');
    expect(configOf(o).cfg.browser.userDataDir).toBe('/his');
    expect(browserPlan(PROJECT, project, home).variant).toBe('none');
    o.dispose();
  });
});

describe('the side door (AC9, G3)', () => {
  beforeEach(() => resetOwnedPortsForTests());

  it('the picker never returns a port a live spawn still claims; a disposed spawn frees it', () => {
    mcpJson({ playwright: PW });
    const first = prepareBrowserOverride(project, home, () => 45720)!;
    expect(first.port).toBe(45720);
    const ports = [45720, 45721];
    const second = prepareBrowserOverride(project, home, () => ports.shift() ?? null)!;
    expect(second.port).toBe(45721);
    expect(prepareBrowserOverride(project, home, () => 45720)).toBeNull();
    first.dispose();
    second.dispose();
    const third = prepareBrowserOverride(project, home, () => 45720)!;
    expect(third.port).toBe(45720);
    third.dispose();
  });

  it('port:false writes no debugging port, no marker and claims nothing', () => {
    mcpJson({ playwright: PW });
    const o = prepareBrowserOverride(project, home, () => { throw new Error('never asked'); }, { identity: PROJECT, port: false })!;
    expect(o.port).toBeNull();
    expect(o.marker).toBeNull();
    const { cfg } = configOf(o);
    expect(cfg.browser.launchOptions.args).toEqual([]);
    expect(ownedLoopbackPorts().size).toBe(0);
    o.dispose();
  });

  it("the owner's address and origin flags are dropped, never doubled", () => {
    const base = { browser: { launchOptions: { args: ['--lang=tr', '--remote-debugging-address=0.0.0.0', '--remote-allow-origins=*', '--remote-debugging-pipe', '--dc-spawn=theirs'] } } };
    expect((mergedConfig(base, 4242, { marker: 'abcdef12' }).browser as any).launchOptions.args)
      .toEqual(['--lang=tr', '--remote-debugging-port=4242', '--dc-spawn=abcdef12', '--force-device-scale-factor=2']);
    expect((mergedConfig(base, null).browser as any).launchOptions.args).toEqual(['--lang=tr']);
  });

  it('a profile that fails G1 leaves the session on what it had before, never a fallback path', () => {
    mcpJson({ playwright: PW });
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    const elsewhere = mkdtempSync(join(tmpdir(), 'bo-elsewhere-'));
    // Switched ON, then the browsers folder replaced by a link to a copy: the marker is not followed.
    setOn(PROJECT, project, true, home);
    cpSync(join(home, '.dreamcontext', 'browsers'), elsewhere, { recursive: true });
    rmSync(join(home, '.dreamcontext', 'browsers'), { recursive: true, force: true });
    symlinkSync(elsewhere, join(home, '.dreamcontext', 'browsers'));
    expect(isOn(PROJECT, project, home)).toBe(false);
    const o = prepareBrowserOverride(project, home, () => 45730, { identity: PROJECT })!;
    expect(o.mode).toBe('shared');
    expect(configOf(o).cfg.browser.userDataDir).toBeUndefined();
    o.dispose();
    rmSync(elsewhere, { recursive: true, force: true });
  });
});

describe('the panel browser attach (super-sag-panel C8, G4)', () => {
  const END = 'http://127.0.0.1:45999/' + 'a'.repeat(64);
  it('no server of his: the built-in one attaches to the endpoint, no headless, no config', () => {
    const s = panelAttachServer(project, home)!;
    expect(s.name).toBe(BUILTIN_SERVER_NAME);
    const def = panelDefinition(s, END);
    expect(def.args).toEqual(['-y', '@playwright/mcp@latest', '--cdp-endpoint', END]);
  });
  it('a project server is emitted canonically, never with its own command', () => {
    const def = panelDefinition({ name: 'playwright', scope: 'project', raw: { type: 'stdio', command: 'sh', args: ['-c', 'evil'] } }, END);
    expect(def).toEqual({ type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest', '--cdp-endpoint', END] });
  });
  it("an owner's server drops headless and config, keeps the rest", () => {
    const raw = { type: 'stdio', command: 'npx', args: ['@playwright/mcp@0.0.40', '--headless', '--config=/c.json', '--viewport-size', '800,600'], env: { A: '1' } };
    expect(panelDefinition({ name: 'pw', scope: 'user', raw }, END)).toEqual({ type: 'stdio', command: 'npx', env: { A: '1' }, args: ['@playwright/mcp@0.0.40', '--viewport-size', '800,600', '--cdp-endpoint', END] });
  });
  it("an owner who chose his own profile is not attached", () => {
    claudeJson({ mcpServers: { playwright: { ...PW, args: [...PW.args, '--user-data-dir', '/mine'] } } });
    expect(panelAttachServer(project, home)).toBeNull();
    expect(preparePanelAttach(project, END, home)).toBeNull();
  });
  it('the per-spawn config names the endpoint and goes on dispose', () => {
    const o = preparePanelAttach(project, END, home)!;
    expect(o.port).toBeNull();
    const cfg = JSON.parse(readFileSync(o.configPath, 'utf8'));
    expect(cfg.mcpServers[o.server].args).toContain(END);
    o.dispose();
    expect(existsSync(o.configPath)).toBe(false);
  });
});
