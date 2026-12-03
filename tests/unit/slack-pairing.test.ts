/**
 * Slack setup and pairing (slack-izin-profili S1, S2, S4; criterion 9) against a fake Slack: the
 * tokens are kept only with the owner key and never returned; a wrong code locks its sender; the
 * right code after a lockout fails; nobody is the owner until his "Bu sen misin" confirm on the Mac.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/slack-pairing-home-`);
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SlackPairing, mintSlackCode } from '../../src/lib/slack/pairing.js';
import { SLACK_PAIRING_CODE_RE, SLACK_PAIRING_MAX_WRONG, SLACK_PAIRING_TTL_MS } from '../../src/lib/slack/contract.js';
import { readCursor, readSlackApp, removeSlackApp, slackAppFile, writeCursor, writeSlackApp } from '../../src/lib/slack/store.js';
import { SlackHubs, setSlackHubs } from '../../src/server/slack/hub.js';
import { registerSlackRoutes } from '../../src/server/routes/slack.js';
import { scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import type { TelegramHub } from '../../src/server/telegram/hub.js';
import { FakeSlack, SLACK_APP_TOKEN, SLACK_BOT_TOKEN } from '../helpers/fake-slack.js';

const KEY = 'slack-pairing-owner-key-0123456789abcdefgh';
const ORIGIN = 'http://127.0.0.1:4173';

describe('SlackPairing', () => {
  it('a code is 128 bits of base32, single use, 10 minutes', () => {
    const codes = new Set(Array.from({ length: 50 }, () => mintSlackCode()));
    expect(codes.size).toBe(50);
    for (const c of codes) expect(c).toMatch(SLACK_PAIRING_CODE_RE);
    let t = 1_000;
    const p = new SlackPairing(() => t);
    const { code, pairingId } = p.mint();
    expect(p.onCode('U0DENIZ', 'T0ACME', 'T0ACME', code, 'Deniz')).toEqual({ result: 'pending', pending: { userId: 'U0DENIZ', team: 'T0ACME', label: 'Deniz' } });
    // Spent: the same code again (even by the same user) does nothing more.
    expect(p.onCode('U0CAN', 'T0ACME', 'T0ACME', code, 'Can').result).toBe('ignored');
    expect(p.preview(pairingId)).toMatchObject({ userId: 'U0DENIZ' });
    const again = p.mint();
    t += SLACK_PAIRING_TTL_MS + 1;
    expect(p.onCode('U0DENIZ', 'T0ACME', 'T0ACME', again.code, 'Deniz').result).toBe('ignored');
    expect(p.preview(again.pairingId)).toBeNull();
  });

  it('wrong codes lock the sender; the right code after the lockout fails; another workspace is ignored', () => {
    const p = new SlackPairing();
    const { code } = p.mint();
    expect(p.onCode('U0EVE', 'T0OTHER', 'T0ACME', code, 'Eve')).toEqual({ result: 'ignored' });
    for (let i = 1; i < SLACK_PAIRING_MAX_WRONG; i++) expect(p.onCode('U0EVE', 'T0ACME', 'T0ACME', 'A'.repeat(26), 'Eve')).toEqual({ result: 'wrong', left: SLACK_PAIRING_MAX_WRONG - i });
    expect(p.onCode('U0EVE', 'T0ACME', 'T0ACME', 'B'.repeat(26), 'Eve')).toEqual({ result: 'locked' });
    expect(p.onCode('U0EVE', 'T0ACME', 'T0ACME', code, 'Eve')).toEqual({ result: 'locked' });
    // The code is still good for someone not locked out.
    expect(p.onCode('U0DENIZ', 'T0ACME', 'T0ACME', code, 'Deniz').result).toBe('pending');
  });

  it('confirm needs the shown user; it consumes the pairing', () => {
    const p = new SlackPairing();
    const { code, pairingId } = p.mint();
    expect(p.confirm(pairingId, 'U0DENIZ')).toEqual({ result: 'gone' });
    p.onCode('U0DENIZ', 'T0ACME', 'T0ACME', code, 'Deniz');
    expect(p.confirm(pairingId, 'U0EVE')).toEqual({ result: 'mismatch' });
    expect(p.confirm('x'.repeat(22), 'U0DENIZ')).toEqual({ result: 'gone' });
    expect(p.confirm(pairingId, 'U0DENIZ').result).toBe('ok');
    expect(p.confirm(pairingId, 'U0DENIZ')).toEqual({ result: 'gone' });
  });
});

describe('Slack routes (S4)', () => {
  let dir: string; let root: string; let scope: string;
  let slack: FakeSlack;
  let routes: Map<string, (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, root: string) => Promise<void>>;
  let hubs: SlackHubs;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'slack-routes-'));
    root = join(dir, 'Acme', '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    scope = scopeOfContextRoot(root);
    process.env.DREAMCONTEXT_DESKTOP = '1';
    setOwnerKey(KEY);
    slack = new FakeSlack();
    const tg = { home: process.env.HOME!, active: new Map(), rooms: null } as unknown as TelegramHub;
    hubs = new SlackHubs(tg, { fetch: slack.fetch, ws: slack.ws, backoff: () => 60_000 });
    setSlackHubs(hubs);
    routes = new Map();
    registerSlackRoutes({ get: (p: string, h: never) => routes.set(`GET ${p}`, h), post: (p: string, h: never) => routes.set(`POST ${p}`, h) } as never);
  });
  afterEach(() => {
    hubs.stop();
    setSlackHubs(null);
    setOwnerKey(null);
    delete process.env.DREAMCONTEXT_DESKTOP;
    try { removeSlackApp(scope); } catch { /* none */ }
    rmSync(dir, { recursive: true, force: true });
  });

  const owner = { origin: ORIGIN, 'sec-fetch-site': 'same-origin', [OWNER_KEY_HEADER]: KEY };
  const page = { origin: ORIGIN, 'sec-fetch-site': 'same-origin' };

  function req(method: string, headers: Record<string, string>, body?: unknown, url = '/'): IncomingMessage {
    const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
    Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket: { remoteAddress: '127.0.0.1' }, method, url });
    setImmediate(() => { if (body !== undefined) (r as unknown as PassThrough).write(JSON.stringify(body)); (r as unknown as PassThrough).end(); });
    return r;
  }
  function res() {
    const out = { status: 0, json: {} as Record<string, unknown>, raw: '' } as ServerResponse & { status: number; json: Record<string, unknown>; raw: string };
    (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
    (out as unknown as { setHeader: () => void }).setHeader = () => {};
    (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.raw = b ?? ''; out.json = b ? JSON.parse(b) : {}; };
    return out;
  }
  async function call(key: string, headers: Record<string, string>, body?: unknown, params: Record<string, string> = {}, url = '/') {
    const out = res();
    await routes.get(key)!(req(key.split(' ')[0], headers, body, url), out, params, root);
    return out;
  }

  async function connect() {
    const r = await call('POST /api/slack/tokens', owner, { botToken: SLACK_BOT_TOKEN, appToken: SLACK_APP_TOKEN });
    expect(r.status).toBe(200);
    return r;
  }

  it('tokens are kept only with the owner key, checked with Slack first, and never returned', async () => {
    for (const h of [{}, page, { ...owner, [OWNER_KEY_HEADER]: 'nope' }, { ...owner, 'x-dreamcontext-window-token': 'run' }]) {
      const r = await call('POST /api/slack/tokens', h, { botToken: SLACK_BOT_TOKEN, appToken: SLACK_APP_TOKEN });
      expect(r.status, JSON.stringify(h)).toBe(403);
    }
    expect(readSlackApp(scope).app).toBeNull();
    expect(slack.calls).toHaveLength(0);

    const bad = await call('POST /api/slack/tokens', owner, { botToken: 'xoxp-nope', appToken: SLACK_APP_TOKEN });
    expect(bad.status).toBe(400);

    const ok = await connect();
    expect(ok.raw).not.toContain(SLACK_BOT_TOKEN);
    expect(ok.raw).not.toContain(SLACK_APP_TOKEN);
    expect(slack.calls.slice(0, 3).map((c) => c.method)).toEqual(['auth.test', 'bots.info', 'apps.connections.open']);
    const app = readSlackApp(scope).app!;
    expect(app).toMatchObject({ teamId: 'T0ACME', appId: 'A0APP', botUserId: 'U0BOT', botId: 'B0BOT', ownerUserId: null });
    expect(statSync(slackAppFile(scope)).mode & 0o777).toBe(0o600);

    const status = await call('GET /api/slack', {});
    expect(status.status).toBe(200);
    expect(status.raw).not.toContain(SLACK_BOT_TOKEN);
    expect(status.raw).not.toContain(SLACK_APP_TOKEN);
    expect(status.raw).not.toMatch(/xoxb-|xapp-/);
    expect((status.json.app as Record<string, unknown>).teamId).toBe('T0ACME');
    // The file itself holds them (0600), nothing else does.
    expect(readFileSync(slackAppFile(scope), 'utf8')).toContain(SLACK_BOT_TOKEN);
  });

  it('a token Slack refuses is never kept', async () => {
    slack.refuse.add('apps.connections.open');
    const r = await call('POST /api/slack/tokens', owner, { botToken: SLACK_BOT_TOKEN, appToken: SLACK_APP_TOKEN });
    expect(r.status).toBe(400);
    expect(r.json.error ?? r.json.code).toBeTruthy();
    expect(readSlackApp(scope).app).toBeNull();
  });

  it('pairing: a wrong DM locks, the right code after the lockout fails, no owner until the Mac confirm with the key', async () => {
    await connect();
    const hub = hubs.of(scope);
    slack.users = { U0DENIZ: { name: 'Deniz' }, U0EVE: { name: 'Eve' } };
    const mint = await call('POST /api/slack/pairing', page);
    expect(mint.status).toBe(200);
    const { code, pairingId } = mint.json as { code: string; pairingId: string };
    const dm = (user: string, text: string) => hub.onEvent({ type: 'event_callback', team_id: 'T0ACME', api_app_id: 'A0APP', event: { type: 'message', channel_type: 'im', channel: 'D0DM', user, text, ts: '1733222333.000100' } });

    for (let i = 0; i < SLACK_PAIRING_MAX_WRONG; i++) dm('U0EVE', `bagla ${'A'.repeat(26)}`);
    await vi.waitFor(() => expect(slack.posts().filter((p) => p.text.startsWith('Kod yanlış')).length).toBe(SLACK_PAIRING_MAX_WRONG - 1));
    dm('U0EVE', `bagla ${code}`);
    await new Promise((r) => setTimeout(r, 40));
    expect(hub.pairing.preview(pairingId)).toBeNull();

    dm('U0DENIZ', `bagla ${code}`);
    await vi.waitFor(() => expect(hub.pairing.preview(pairingId)).toMatchObject({ userId: 'U0DENIZ', label: 'Deniz' }));
    expect(slack.posts().some((p) => p.channel === 'D0DM' && p.text.startsWith('Kod doğru'))).toBe(true);
    expect(readSlackApp(scope).app!.ownerUserId).toBeNull();

    const preview = await call('GET /api/slack/pairing/:id', {}, undefined, { id: pairingId });
    expect(preview.json.pending).toMatchObject({ userId: 'U0DENIZ', label: 'Deniz', teamName: 'Acme' });

    // Keyless or a run: refused, still no owner.
    for (const h of [page, { ...owner, 'x-dreamcontext-window-token': 'run' }]) {
      const r = await call('POST /api/slack/pairing/:id/confirm', h, { userId: 'U0DENIZ' }, { id: pairingId });
      expect(r.status).toBe(403);
    }
    expect(readSlackApp(scope).app!.ownerUserId).toBeNull();
    // Another user than the one shown: refused.
    expect((await call('POST /api/slack/pairing/:id/confirm', owner, { userId: 'U0EVE' }, { id: pairingId })).status).toBe(409);
    // The shown user, with the key: the owner.
    const ok = await call('POST /api/slack/pairing/:id/confirm', owner, { userId: 'U0DENIZ' }, { id: pairingId });
    expect(ok.status).toBe(200);
    expect(readSlackApp(scope).app).toMatchObject({ ownerUserId: 'U0DENIZ', ownerLabel: 'Deniz' });
  });

  it('a DM that is not a code gets one fixed line, at most once an hour', async () => {
    await connect();
    const hub = hubs.of(scope);
    const dm = () => hub.onEvent({ type: 'event_callback', team_id: 'T0ACME', api_app_id: 'A0APP', event: { type: 'message', channel_type: 'im', channel: 'D0DM', user: 'U0CAN', text: 'gelir ne?', ts: '1733222333.000100' } });
    dm(); dm();
    await new Promise((r) => setTimeout(r, 40));
    expect(slack.posts().map((p) => p.text)).toEqual(['Bana bir kanalda etiketleyerek yaz.']);
  });

  it('switching an agent ON needs the key, its Telegram bot and a paired owner; OFF is keyless', async () => {
    await connect();
    const on = await call('POST /api/slack/agent', page, { target: 'super', on: true });
    expect(on.status).toBe(403);
    const noBot = await call('POST /api/slack/agent', owner, { target: 'super', on: true });
    expect(noBot.status).toBe(409);
    expect(JSON.stringify(noBot.json)).toContain('Önce Telegram botunu bağla.');
    const tick = await call('POST /api/slack/agent', page, { target: 'super', channel: 'C0URUN', tick: true });
    expect(tick.status).toBe(403);
    const off = await call('POST /api/slack/agent', page, { target: 'super', on: false });
    expect(off.status).toBe(200);
  });

  it('a channel ticked for an ON agent starts now: its old cursor and unread window are dropped, so a catch-up never answers what was said while it was unticked', async () => {
    await connect();
    const app = readSlackApp(scope).app!;
    writeSlackApp(scope, { ...app, ownerUserId: 'U0DENIZ', ownerLabel: 'Deniz', agents: { super: { on: true, channels: [] } } });
    writeCursor(scope, { v: 1, channels: { C0URUN: '1700000000.000100' }, threads: {}, gaps: { C0URUN: { from: '1700000000.000100', to: '1700000500.000000' } } });
    const before = Math.floor(Date.now() / 1000);
    const tick = await call('POST /api/slack/agent', owner, { target: 'super', channel: 'C0URUN', tick: true });
    expect(tick.status).toBe(200);
    const cur = readCursor(scope);
    expect(Number(cur.channels.C0URUN.split('.')[0])).toBeGreaterThanOrEqual(before);
    expect(cur.gaps.C0URUN).toBeUndefined();
    // Unticking and an OFF switch leave the cursor alone (nothing is read while not live).
    const untick = await call('POST /api/slack/agent', page, { target: 'super', channel: 'C0URUN', tick: false });
    expect(untick.status).toBe(200);
    expect(readCursor(scope).channels.C0URUN).toBe(cur.channels.C0URUN);
  });
});
