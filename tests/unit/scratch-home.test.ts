// A trial run (HOME in a temp folder) opens no tunnel to the outside. The regression: a scratch
// HOME under `/tmp` was not `os.tmpdir()` on macOS, so a real Cloudflare quick tunnel opened.
// The "cloudflared" here is a local shell script: nothing leaves the machine.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isScratchHome } from '../../src/lib/scratch-home.js';
import { defaultCommandRunner, startQuickTunnel, startTunnel } from '../../src/lib/handsfree/mac/tunnel.js';
import { edgeOrigin } from '../../src/lib/handsfree/mac/edge-client.js';

const posix = process.platform !== 'win32';

describe.skipIf(!posix)('a trial run stays local', () => {
  const saved = { home: process.env.HOME, real: process.env.DREAMCONTEXT_VERIFY_REAL_TUNNEL };
  let dir: string;
  let bin: string;
  let ran: string;

  beforeEach(() => {
    delete process.env.DREAMCONTEXT_VERIFY_REAL_TUNNEL;
    dir = mkdtempSync('/tmp/dc-scratch-home-');
    ran = join(dir, 'ran');
    bin = join(dir, 'fake-cloudflared');
    writeFileSync(bin, `#!/bin/sh\n: > '${ran}'\necho https://fake-local-only.trycloudflare.com >&2\nexec sleep 30\n`);
    chmodSync(bin, 0o700);
    process.env.HOME = dir;
  });

  afterEach(() => {
    process.env.HOME = saved.home;
    if (saved.real === undefined) delete process.env.DREAMCONTEXT_VERIFY_REAL_TUNNEL;
    else process.env.DREAMCONTEXT_VERIFY_REAL_TUNNEL = saved.real;
    rmSync(dir, { recursive: true, force: true });
  });

  it('knows a temp HOME: /tmp, /private/tmp, os.tmpdir() and a symlink into one; not a real one', () => {
    for (const h of [dir, '/tmp/not-made-yet', join(tmpdir(), 'x')]) expect(isScratchHome(h), h).toBe(true);
    if (process.platform === 'darwin') expect(isScratchHome(`/private${dir}`)).toBe(true);
    const link = join(dir, 'link');
    symlinkSync(dir, link);
    expect(isScratchHome(link)).toBe(true);
    for (const h of ['/Users/someone', '/home/someone', '/tmpfoo/home', process.cwd()]) expect(isScratchHome(h), h).toBe(false);
    expect(isScratchHome()).toBe(true); // HOME, read at call time
  });

  it('opens no quick, fixed-address or lease tunnel and runs no cloudflared command', async () => {
    const refused = /trial run/;
    await expect(startQuickTunnel({ bin, dir, port: 5000 })).rejects.toThrow(refused);
    await expect(startTunnel({ bin, macDir: dir, phonePort: 5000 })).rejects.toThrow(refused);
    await expect(startTunnel({
      bin, macDir: dir, phonePort: 5000,
      lease: { hostname: 'a.example.com', tunnelId: '00000000-0000-0000-0000-000000000000', configFile: join(dir, 'l.yml') },
    })).rejects.toThrow(refused);
    await expect(defaultCommandRunner(bin, ['tunnel', 'login'], { env: {}, cwd: dir })).rejects.toThrow(refused);
    expect(existsSync(ran)).toBe(false);
  });

  it('runs cloudflared as before on a real HOME, and on the explicit real-tunnel opt-in', async () => {
    for (const setup of [() => { process.env.HOME = process.cwd(); }, () => { process.env.DREAMCONTEXT_VERIFY_REAL_TUNNEL = '1'; }]) {
      process.env.HOME = dir;
      setup();
      const run = await startQuickTunnel({ bin, dir, port: 5000, timeoutMs: 10_000 });
      expect(run.url).toBe('https://fake-local-only.trycloudflare.com');
      run.child.kill('SIGKILL');
    }
  });

  it('the verify seams share the same answer', () => {
    expect(edgeOrigin({ DREAMCONTEXT_EDGE_URL: 'http://127.0.0.1:8787' }, homedir())).toBe('http://127.0.0.1:8787');
  });
});
