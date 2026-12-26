// A run's Priority post is heard whatever app is open (owner 26 Dec). The run is its own process on
// the newest CLI; the app in front may be older, with no thread-post route: then the Mac still rings.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const banners = vi.hoisted(() => [] as string[][]);
vi.mock('../../src/lib/automations/notifier.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  notifyViaBundle: (title: string, body: string) => { banners.push([title, body]); return true; },
}));

import { createProgram } from '../../src/cli/program.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { addVault } from '../../src/lib/vaults.js';

let home: string;
let proj: string;
let cwd: string;
let oldHome: string | undefined;
let srv: http.Server | null = null;
let asked: string[];
let minute = 0;

/** The open app's server, answering `status` to everything. */
async function app(status: number, body: object): Promise<void> {
  srv = http.createServer((q, r) => {
    asked.push(`${q.method} ${q.url}`);
    r.statusCode = status;
    r.setHeader('Content-Type', 'application/json');
    r.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => { srv!.listen(0, '127.0.0.1', done); });
  mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'handsfree-mac', 'server.json'), JSON.stringify({ pid: process.pid, port: (srv.address() as AddressInfo).port }));
}
async function closeApp(): Promise<void> {
  if (!srv) return;
  srv.closeAllConnections();
  await new Promise((done) => srv!.close(done));
  srv = null;
}

/** One run's first post, each from a run of its own. */
async function post(...flags: string[]): Promise<void> {
  const runId = new Date(Date.now() - ++minute * 60_000).toISOString();
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await createProgram().parseAsync(['automations', 'post', 'digest', 'Secret words.', '--title', `My plan ${minute}`, '--run', runId, ...flags], { from: 'user' });
  } finally { log.mockRestore(); }
}

beforeEach(() => {
  banners.length = 0;
  asked = [];
  cwd = process.cwd();
  oldHome = process.env.HOME;
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-post-ring-home-')));
  proj = realpathSync(mkdtempSync(join(tmpdir(), 'dc-post-ring-')));
  process.env.HOME = home;
  mkdirSync(join(proj, '_dream_context'), { recursive: true });
  createAutomation(join(proj, '_dream_context'), { slug: 'digest', title: 'Daily digest', days: 'daily', at: '18:00', prompt: 'Say hello.' });
  addVault('orchard', proj);
  process.chdir(proj);
});
afterEach(async () => {
  process.chdir(cwd);
  if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
  await closeApp();
  process.exitCode = undefined;
  rmSync(home, { recursive: true, force: true });
  rmSync(proj, { recursive: true, force: true });
});

describe('automations post --priority', () => {
  it('an older app with no such route, a failing one, and no app at all: the Mac rings once each', async () => {
    await app(404, { error: 'not_found' });
    await post('--priority');
    expect(asked).toEqual(['POST /api/handsfree/mac/thread-post']);
    expect(banners).toHaveLength(1);
    expect(banners[0][1]).toBe('Needs you in Threads');
    expect(JSON.stringify(banners)).not.toMatch(/Secret|My plan/);
    await closeApp();
    await app(500, { error: 'failed' });
    await post('--priority');
    expect(banners).toHaveLength(2);
    await closeApp();
    await post('--priority');
    expect(banners).toHaveLength(3);
  });

  it('an app that took it rings it itself; a plain post asks nobody', async () => {
    await app(200, { banner: true, phone: 1 });
    await post('--priority');
    expect(asked).toHaveLength(1);
    await post();
    expect(asked).toHaveLength(1);
    expect(banners).toEqual([]);
  });
});
