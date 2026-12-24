/**
 * "Connecting" always ends (Ekrem's phone link, 24 Dec): a step that hangs or fails turns into
 * "Cannot connect" with its reason, and a retry in the background never says "Connecting" again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PhoneLink, type PhoneLinkDeps } from '../../src/lib/handsfree/mac/phone-link.js';
import { ensureCloudflared, forgetNetworkForTests, startTunnel, TunnelBlockedError, TunnelProgramError } from '../../src/lib/handsfree/mac/tunnel.js';
import { ensureIdentity, writeEdgeRecord } from '../../src/lib/handsfree/mac/identity.js';

const SLUG = 'k7m2q6xw4b';
const never = (): Promise<never> => new Promise(() => {});

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'phone-link-connecting-')); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); rmSync(home, { recursive: true, force: true }); });

function link(want: () => Promise<string>, over: Partial<PhoneLinkDeps> = {}): PhoneLink {
  ensureIdentity(home);
  writeEdgeRecord(home, SLUG, `${SLUG}.dreamcontext.app`);
  return new PhoneLink({
    home, serverPid: 777,
    keeper: () => ({ want, drop: async () => {}, on: () => () => {} }) as never,
    store: () => ({ passphraseVerifier: { v: 1 }, keptDeviceHashes: () => new Set(['kept-1']), isKeptDeviceHash: () => true }),
    supported: () => true, listProjects: () => ['proj'],
    startListener: async () => ({ port: 41234 }), stopListener: async () => {},
    setPublicOrigin: () => {}, setProbeNonce: () => {}, ensureBinary: async () => '/bin/cloudflared',
    probe: async () => true, notify: () => {}, lang: () => 'en',
    ...over,
  });
}

describe('"Connecting" always ends', () => {
  it('a step that never answers: "Cannot connect" within three minutes', async () => {
    const l = link(never);
    void l.sync();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(l.status().phase).toBe('starting');
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(l.status().phase).toBe('retrying');
  });

  it('a background retry keeps saying "Cannot connect" while it tries', async () => {
    let n = 0;
    const l = link(async () => { n += 1; if (n === 1) throw new Error('lease_unreachable'); return never(); });
    await l.sync();
    expect(l.status()).toMatchObject({ phase: 'retrying', reason: 'lease_unreachable' });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(n).toBe(2);
    expect(l.status()).toMatchObject({ phase: 'retrying', reason: 'lease_unreachable' });
  });

  it('names what failed, keeps it after the pairing let the link go, and clears it once up', async () => {
    const cases: Array<[unknown, string]> = [
      [new TunnelProgramError(new Error('github.com stopped answering.')), 'program_download'],
      [new Error('tunnel_failed: x', { cause: new TunnelBlockedError('no way out') }), 'tunnel_blocked'],
      [new Error('tunnel_failed: cloudflared exited early (1)'), 'tunnel_failed'],
    ];
    for (const [err, reason] of cases) {
      const l = link(async () => { throw err; });
      await l.sync();
      expect(l.status()).toMatchObject({ phase: 'retrying', reason });
    }
    // A clean Mac with no address: the pairing's own quick tunnel fails, then the window closes.
    const l = link(async () => '', { ensureBinary: async () => { throw new Error('no space left'); } });
    rmSync(join(home, '.dreamcontext'), { recursive: true, force: true });
    expect(await l.want('pairing')).toMatchObject({ phase: 'retrying', reason: 'program_download' });
    await l.drop('pairing');
    expect(l.status()).toMatchObject({ phase: 'off', reason: null });
    expect(l.failedReason()).toBe('program_download');
  });

  it('one line to copy: version, state, reason and tries; no address, no home folder; none when up', async () => {
    let ok = false;
    const l = link(async () => { if (ok) return `https://${SLUG}.dreamcontext.app`; throw new Error(`lease_unreachable at ${SLUG}.dreamcontext.app in ${home}/x`); });
    await l.sync();
    const d = l.detail()!;
    expect(d).toMatch(/^dreamcontext \d+\.\d+\.\d+.* · phone link retrying \(lease_unreachable\) · 1 failed since /);
    expect(d).not.toContain(SLUG);
    expect(d).not.toContain(home);
    expect(d).not.toContain('\n');
    ok = true;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(l.status().phase).toBe('up');
    expect(l.detail()).toBeNull();
    expect(l.detail('phone chat did not open 3 times in a row')).toContain('phone chat did not open');
  });
});

describe('the tunnel program and the network', () => {
  beforeEach(() => { vi.useRealTimers(); forgetNetworkForTests(); });

  it('a download that goes silent is given up on, never waited for', async () => {
    const server: Server = createServer((_q, r) => { r.writeHead(200, { 'content-length': '1000' }); r.write('x'); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const pin = { asset: 'a.tgz', sha256: 'a'.repeat(64), binarySha256: 'b'.repeat(64), size: 1000 };
      await expect(ensureCloudflared({ home, stallMs: 200, baseOverride: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
        pins: { version: '9', base: '', files: { 'darwin-arm64': pin, 'darwin-x64': pin } } })).rejects.toThrow(/stopped answering/);
    } finally { server.closeAllConnections(); server.close(); }
  }, 5_000);

  /** A cloudflared on a network that drops UDP: it asks over UDP for ever; over TCP `tcp` decides. */
  function fakeCf(tcp: 'works' | 'blocked'): { starts: string[][]; run: (quick: boolean) => ReturnType<typeof startTunnel> } {
    const bin = join(home, 'cf.cjs');
    writeFileSync(bin, `
      const http2 = process.argv.includes('http2');
      if (process.argv.includes('--url')) console.error('https://quiet-lake-1234.trycloudflare.com');
      if (!http2) setInterval(() => console.error('ERR Failed to dial a quic connection error="timeout"'), 30);
      else if (${JSON.stringify(tcp)} === 'works') { console.error('Registered tunnel connection'); setInterval(() => {}, 1000); }
      else { console.error('ERR connection with edge closed'); process.exit(1); }`);
    const macDir = join(home, 'mac');
    mkdirSync(macDir, { recursive: true });
    const starts: string[][] = [];
    return { starts, run: (quick) => startTunnel({
      bin: process.execPath, macDir, phonePort: 45678, timeoutMs: 4_000, confirm: true,
      lease: quick ? null : { hostname: `${SLUG}.dreamcontext.app`, tunnelId: '6f1c2e9a-a001-4a5b-8c9d-0123456789ab', credentialsFile: '/x', configFile: '/y' },
      spawnImpl: (f, a, o) => { starts.push(a); return spawn(f, [bin, ...a], { env: o.env, cwd: o.cwd, stdio: ['ignore', 'pipe', 'pipe'] }); },
    }) };
  }

  it('UDP dropped: the same start goes over TCP and connects; the next one goes there at once', async () => {
    for (const quick of [false, true]) {
      forgetNetworkForTests();
      const cf = fakeCf('works');
      const a = await cf.run(quick);
      a.child.kill('SIGKILL');
      expect(cf.starts.map((x) => x.includes('http2'))).toEqual([false, true]);
      const b = await cf.run(quick);
      b.child.kill('SIGKILL');
      expect(cf.starts).toHaveLength(3);
      expect(cf.starts[2]).toContain('http2');
    }
  }, 20_000);

  it('neither gets out: the network is named', async () => {
    await expect(fakeCf('blocked').run(false)).rejects.toBeInstanceOf(TunnelBlockedError);
  }, 10_000);
});
