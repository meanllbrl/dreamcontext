/**
 * An earlier server's chat reaches the server running now, and nobody else gains anything:
 * window-hello.ts (which server gets the token) and window-keys.ts (whose token is taken over).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NOT_REACHABLE, callFromChat, chatServer } from '../../src/cli/lib/window-call.js';
import { WINDOW_SERVER_ENV, helloProof, provenServer, windowTokenId } from '../../src/lib/window-hello.js';
import { channelFor, identityOf, isAdoptedToken, mintWindowToken, resetWindowControl, sendWindowCommand, tokensOfSession } from '../../src/lib/window-control.js';
import { callerToken, keepWindowKey, liveWindowToken } from '../../src/server/window-keys.js';

const TOKEN = 'ab'.repeat(24);
const LAUNCH = 'L'.repeat(43);
const SID = '2f2215d4-b83a-4927-8d79-256dd5f4cee7';
const UID = process.getuid?.() ?? 0;
/** The process the token was given to: this very test, which surely runs. */
const CHAT = process.pid;
const NEXT_SERVER = 999_999;
const ARGS = `claude -p --output-format stream-json --session-id ${SID}`;

let home: string;
beforeEach(() => { resetWindowControl(); home = mkdtempSync(join(tmpdir(), 'dc-window-keys-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe.skipIf(process.platform === 'win32')('an earlier server\'s token', () => {
  const who = { vault: 'acme', contextRoot: '/acme/_dream_context', sessionId: SID, mode: 'super', superId: 'main' as const, pid: CHAT };
  const keys = () => join(home, '.dreamcontext', 'window-keys');
  const recordPath = () => join(keys(), `${windowTokenId(TOKEN)}.json`);
  const line = (pid: number, args: string, uid = UID) => `${uid} ${pid} 1 ${pid} Sun Nov 22 20:51:20 2026     ${args}`;
  let rows: string[];
  let envText: string;
  const deps = () => ({
    home, selfPid: NEXT_SERVER,
    runPs: async (a: readonly string[]) => (a.includes('-wwE') ? `${CHAT} ${ARGS} ${envText}` : rows.join('\n')),
  });
  beforeEach(() => {
    rows = [line(CHAT, ARGS)];
    envText = `HOME=/x DREAMCONTEXT_SERVER_PID=${process.pid} DREAMCONTEXT_TAB_SESSION=${SID} DREAMCONTEXT_WINDOW_TOKEN=${TOKEN}`;
    keepWindowKey(TOKEN, who, home);
  });

  it('is taken over for exactly the chat it was minted for, with no window behind it', async () => {
    expect(await liveWindowToken(TOKEN, deps())).toBe(TOKEN);
    expect(identityOf(TOKEN)).toMatchObject({ vault: 'acme', contextRoot: who.contextRoot, sessionId: SID, mode: 'super', superId: 'main' });
    expect(isAdoptedToken(TOKEN)).toBe(true);
    expect(tokensOfSession(SID)).toEqual([]);
    expect(await sendWindowCommand(TOKEN, 'state', {})).toMatchObject({ ok: false });
  });
  it('is kept as a hash, in a file only this user reads', () => {
    expect(readdirSync(keys())).toEqual([`${windowTokenId(TOKEN)}.json`]);
    expect(readFileSync(recordPath(), 'utf-8')).not.toContain(TOKEN);
    expect(statSync(recordPath()).mode & 0o777).toBe(0o600);
    expect(statSync(keys()).mode & 0o777).toBe(0o700);
  });
  const refused: Array<[string, () => void]> = [
    ['its process is gone', () => { rows = [line(4242, 'zsh')]; }],
    ['its pid is another user\'s now', () => { rows = [line(CHAT, ARGS, UID + 1)]; }],
    ['the server that minted it still runs', () => {
      const r = JSON.parse(readFileSync(recordPath(), 'utf-8')) as Record<string, unknown>;
      writeFileSync(recordPath(), JSON.stringify({ ...r, serverPid: 777 }));
      envText = envText.replace(/SERVER_PID=\d+/, 'SERVER_PID=777');
      rows.push(line(777, 'node /opt/dreamcontext/dist/index.js dashboard'));
    }],
    ['the process does not carry this token', () => { envText = envText.replace(TOKEN, 'cd'.repeat(24)); }],
    ['the process belongs to another conversation', () => { envText = envText.replace(SID, SID.replace('2f', '3f')); }],
    ['the process was another server\'s', () => { envText = envText.replace(/SERVER_PID=\d+/, 'SERVER_PID=5'); }],
    ['its environment cannot be read', () => { envText = ''; }],
    ['no record was kept', () => { rmSync(recordPath()); }],
    ['the record is a link to somewhere else', () => {
      const real = join(home, 'elsewhere.json');
      writeFileSync(real, readFileSync(recordPath()));
      rmSync(recordPath());
      symlinkSync(real, recordPath());
    }],
    ['a process of this server runs the conversation', () => { mintWindowToken({ send: () => true, vault: 'acme', contextRoot: who.contextRoot, sessionId: SID, mode: 'super' }); }],
  ];
  it.each(refused)('is refused when %s, also after it was taken over once', async (_what, change) => {
    expect(await liveWindowToken(TOKEN, deps())).toBe(TOKEN);
    change();
    expect(await liveWindowToken(TOKEN, deps())).toBeNull();
    expect(channelFor(TOKEN)).toBeNull();
  });
  it('a process table that does not answer is "try again", never "you are no chat"', async () => {
    const answer = async (d: Parameters<typeof liveWindowToken>[1]) => {
      const out = { status: 0, body: '' };
      const res = { writeHead: (s: number) => { out.status = s; }, end: (b: string) => { out.body = b; } } as unknown as ServerResponse;
      const token = await callerToken({ headers: { 'x-dreamcontext-window-token': TOKEN } } as unknown as IncomingMessage, res, 'no chat', d);
      return { token, ...out };
    };
    const silent = { ...deps(), runPs: async () => { throw new Error('ps timed out'); } };
    expect(await answer(silent)).toMatchObject({ token: null, status: 503, body: expect.stringContaining('try again') });
    let asked = 0;
    const slowOnce = { ...deps(), runPs: async (a: readonly string[]) => { if (!asked++) throw new Error('ps timed out'); return deps().runPs(a); } };
    expect((await answer(slowOnce)).token).toBe(TOKEN);
    rows = [line(4242, 'zsh')];
    expect(await answer(deps())).toMatchObject({ token: null, status: 401, body: expect.stringContaining('not_a_chat') });
  });
  it('this server\'s own token is answered as before, asking nothing', async () => {
    const own = mintWindowToken({ send: () => true, vault: 'acme', contextRoot: who.contextRoot, sessionId: 'x', mode: 'basic' }).token;
    expect(await liveWindowToken(own, { home, runPs: async () => { throw new Error('asked'); } })).toBe(own);
    expect(await liveWindowToken('nonsense', deps())).toBeNull();
    expect(await liveWindowToken(undefined, deps())).toBeNull();
  });
  it('is forgotten when its process ends, and what a killed server left is swept', () => {
    const forget = keepWindowKey('ef'.repeat(24), who, home);
    const dead = join(keys(), `${'0'.repeat(64)}.json`);
    writeFileSync(dead, JSON.stringify({ schema: 1, ...who, pid: 2 ** 30, serverPid: 5 }));
    forget();
    keepWindowKey(TOKEN, who, home);
    expect(existsSync(dead)).toBe(false);
    expect(readdirSync(keys())).toEqual([`${windowTokenId(TOKEN)}.json`]);
  });
});

describe('which server gets the token', () => {
  const open: Server[] = [];
  /** A server that answers hello with `prove(port, nonce)`; every request it saw is kept. */
  async function serve(prove: (port: number, nonce: string, req: IncomingMessage) => unknown): Promise<{ port: number; url: string; seen: string[] }> {
    const seen: string[] = [];
    const s = createServer((req, res) => {
      seen.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)}`);
      const port = (s.address() as AddressInfo).port;
      const nonce = new URL(req.url!, 'http://x').searchParams.get('n') ?? '';
      void Promise.resolve(req.method === 'POST' ? { ok: true } : prove(port, nonce, req)).then((body) => { res.end(JSON.stringify(body)); });
    });
    open.push(s);
    await new Promise<void>((r) => { s.listen(0, '127.0.0.1', r); });
    const { port } = s.address() as AddressInfo;
    return { port, url: `http://127.0.0.1:${port}`, seen };
  }
  async function deadUrl(): Promise<string> {
    const s = await serve(() => ({}));
    await new Promise((r) => { open.pop()!.close(r); });
    return s.url;
  }
  const appIs = (port: number) => {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'desktop-server.json'), JSON.stringify({ schema: 1, pid: 1, port, launchToken: LAUNCH, appBundleId: 'com.x' }));
  };
  const appServer = () => serve((port, n) => ({ server: helloProof(LAUNCH, port, n) }));
  afterEach(async () => { await Promise.all(open.splice(0).map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r); }))); });

  it('the one that started the chat, while it runs', async () => {
    const own = await serve((port, n) => ({ token: helloProof(TOKEN, port, n) }));
    expect(await provenServer(own.url, TOKEN, home)).toBe(own.url);
  });
  it('the app\'s server of now, on another port, once that one is gone', async () => {
    const now = await appServer();
    appIs(now.port);
    expect(await provenServer(await deadUrl(), TOKEN, home)).toBe(now.url);
  });
  it('never a stranger on the old port: it sees the token\'s hash and no more', async () => {
    const stranger = await serve(() => ({ token: 'x'.repeat(64), server: 'y'.repeat(64) }));
    const now = await appServer();
    appIs(now.port);
    expect(await provenServer(stranger.url, TOKEN, home)).toBe(now.url);
    expect(stranger.seen).toHaveLength(1);
    expect(stranger.seen.join()).not.toContain(TOKEN);
  });
  it('never a stranger that passes the real server\'s own answer on', async () => {
    const now = await serve((port, n) => ({ token: helloProof(TOKEN, port, n), server: helloProof(LAUNCH, port, n) }));
    const relay = await serve(async (_port, _n, req) => (await fetch(`${now.url}${req.url}`)).json());
    expect(await provenServer(relay.url, TOKEN, home)).toBeNull();
    appIs(relay.port);
    expect(await provenServer(relay.url, TOKEN, home)).toBeNull();
  });
  it('nobody proven: a plain "not reachable", and nothing was sent', async () => {
    const url = await deadUrl();
    expect(await provenServer(url, TOKEN, home)).toBeNull();
    const stranger = await serve(() => ({}));
    const r = await callFromChat({ url: stranger.url, token: TOKEN }, '/api/super/v/state', {}, () => ({}), { [WINDOW_SERVER_ENV]: 'desktop', HOME: home });
    expect(r).toEqual({ status: 0, body: { error: 'unreachable', message: NOT_REACHABLE } });
    expect(stranger.seen.some((s) => s.startsWith('POST') || s.includes(TOKEN))).toBe(false);
  });
  it('a chat of any other server keeps its one address and is asked nothing', async () => {
    const own = await serve(() => ({}));
    expect(await chatServer({ url: own.url, token: TOKEN }, {})).toBe(own.url);
    expect(own.seen).toEqual([]);
    expect(await callFromChat({ url: own.url, token: TOKEN }, '/api/window/state', {}, () => ({}), {})).toEqual({ status: 200, body: { ok: true } });
  });
});
