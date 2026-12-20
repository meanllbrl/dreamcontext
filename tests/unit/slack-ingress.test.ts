/**
 * The Slack host's one door (slack-uye-botlari C3 I0-I3), over real HTTP on 127.0.0.1: a request
 * matches one row or is 404; an unsigned event is 401 before its body is read; a forged or stale one
 * 401; an oversized one 413; the per-IP bucket answers 429; url_verification moves a created app to
 * url-set; only an installed app's event reaches the hub; the OAuth return exists only for an app
 * whose URL is set; the probe carries the lease nonce. Fictional ids.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SlackIngress, SLACK_BODY_MAX, type IngressHub } from '../../src/server/slack/ingress.js';
import { markUrlSet, recordCreated, recordInstall, stateOf } from '../../src/lib/slack/apps.js';
import { forgetHeldSlackHashes } from '../../src/lib/slack/store.js';
import { signSlack } from '../../src/lib/slack/signing.js';
import { MAC_PROBE_HEADER } from '../../src/lib/handsfree/mac/contract.js';

const SCOPE = '0123456789abcdef';
const SECRET = '5'.repeat(32);
const BOT = `xoxb-a0one-${'7'.repeat(12)}-abcdefghijklmnopqrstuvwx`;

let home: string; let ingress: SlackIngress; let port: number;
let events: { appId: string; payload: unknown }[]; let returns: { appId: string; state: string | null }[];

const hub: IngressHub = {
  onEvent: (appId, payload) => { events.push({ appId, payload }); },
  oauthReturn: async (appId, state) => { returns.push({ appId, state }); return state === 'good' ? { ok: true } : { ok: false, error: 'bad_state' }; },
};

function hit(path: string, o: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: o.method ?? 'GET', headers: { ...(o.headers ?? {}), ...(o.body !== undefined ? { 'Content-Length': String(Buffer.byteLength(o.body)) } : {}) } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8'), headers: res.headers }));
    });
    req.on('error', (e: NodeJS.ErrnoException) => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? resolve({ status: -1, body: '', headers: {} }) : reject(e)));
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });
}

function signed(payload: unknown, o: { secret?: string; ts?: string; ip?: string } = {}): { method: string; headers: Record<string, string>; body: string } {
  const body = JSON.stringify(payload);
  const ts = o.ts ?? String(Math.floor(Date.now() / 1000));
  return { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Slack-Request-Timestamp': ts, 'X-Slack-Signature': signSlack(o.secret ?? SECRET, ts, body), ...(o.ip ? { 'CF-Connecting-IP': o.ip } : {}) } };
}

const callback = { type: 'event_callback', team_id: 'T0ACME', api_app_id: 'A0ONE', event_id: 'Ev1', event: { type: 'app_mention', channel: 'C0URUN', user: 'U0CAN', text: '<@U0BOT> hi', ts: '1733222333.000100' } };

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'slk-ing-'));
  forgetHeldSlackHashes();
  events = []; returns = [];
  recordCreated(SCOPE, 'super', { appId: 'A0ONE', clientId: '111111.222222', clientSecret: 'c'.repeat(32), signingSecret: SECRET, name: 'Acme Super' }, home);
  ingress = new SlackIngress({ hub: () => hub, home, ipBucket: { capacity: 20, perSecond: 0.001 } });
  port = await ingress.start();
});
afterEach(async () => { await ingress.stop(); rmSync(home, { recursive: true, force: true }); });

describe('the events row', () => {
  it('url_verification is answered for a created app and moves it to url-set; nothing reaches the hub', async () => {
    const r = await hit('/slack/events/A0ONE', signed({ type: 'url_verification', token: 'x', challenge: 'ch123' }));
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ challenge: 'ch123' });
    expect(stateOf(SCOPE, 'super', home)).toBe('url-set');
    expect(events).toEqual([]);
  });

  it('an event for an app not yet installed is acked with no work; an installed app\'s reaches the hub', async () => {
    expect((await hit('/slack/events/A0ONE', signed(callback))).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual([]);
    markUrlSet(SCOPE, 'super', home);
    recordInstall(SCOPE, 'super', BOT, 'U0BOT', home);
    expect((await hit('/slack/events/A0ONE', signed(callback))).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual([{ appId: 'A0ONE', payload: callback }]);
  });

  it('unsigned is 401 (before the body); forged or stale 401; unknown app 404; another path 404', async () => {
    // Each from its own address: an unverified request costs its address a penalty (the next test).
    expect((await hit('/slack/events/A0ONE', { method: 'POST', body: '{}', headers: { 'CF-Connecting-IP': '192.0.2.1' } })).status).toBe(401);
    expect((await hit('/slack/events/A0ONE', signed(callback, { secret: 'f'.repeat(32), ip: '192.0.2.2' }))).status).toBe(401);
    expect((await hit('/slack/events/A0ONE', signed(callback, { ts: String(Math.floor(Date.now() / 1000) - 301), ip: '192.0.2.3' }))).status).toBe(401);
    expect((await hit('/slack/events/A0NONE', signed(callback, { ip: '192.0.2.4' }))).status).toBe(404);
    expect((await hit('/api/slack', signed(callback, { ip: '192.0.2.5' }))).status).toBe(404);
    expect((await hit('/slack/events/A0ONE', { headers: { 'CF-Connecting-IP': '192.0.2.6' } })).status).toBe(404);
    expect(events).toEqual([]);
  });

  it('a body over 1 MB is refused (413 or the connection cut), never parsed', async () => {
    const big = 'x'.repeat(SLACK_BODY_MAX + 10);
    const r = await hit('/slack/events/A0ONE', { method: 'POST', body: big, headers: { 'X-Slack-Request-Timestamp': String(Math.floor(Date.now() / 1000)), 'X-Slack-Signature': 'v0=' + 'a'.repeat(64) } });
    expect([413, -1]).toContain(r.status);
  });

  it('unverified requests cost their address a penalty: a few forgeries and it meets 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await hit('/slack/events/A0ONE', signed(callback, { secret: 'f'.repeat(32), ip: '203.0.113.7' }))).status);
    expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
    expect(statuses).toContain(429);
  });

  it('a flood from one address meets 429; another address still gets through', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) statuses.push((await hit('/nothing', { headers: { 'CF-Connecting-IP': '203.0.113.9' } })).status);
    expect(statuses).toContain(429);
    expect((await hit('/slack/events/A0ONE', signed({ type: 'url_verification', challenge: 'c' }, { ip: '198.51.100.4' }))).status).toBe(200);
  });
});

describe('the OAuth and probe rows', () => {
  it('the OAuth return is 404 for a created app (its URL not verified), then reaches the hub once set', async () => {
    expect((await hit('/slack/oauth/A0ONE?state=good&code=abcdefgh')).status).toBe(404);
    expect(returns).toEqual([]);
    markUrlSet(SCOPE, 'super', home);
    const ok = await hit('/slack/oauth/A0ONE?state=good&code=abcdefgh');
    expect(ok.status).toBe(200);
    expect(ok.body).toContain('Done');
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.headers['referrer-policy']).toBe('no-referrer');
    const bad = await hit('/slack/oauth/A0ONE?state=old&code=abcdefgh');
    expect(bad.status).toBe(400);
    expect(bad.body).not.toContain('abcdefgh');
    expect(returns.map((x) => x.state)).toEqual(['good', 'old']);
  });

  it('Slack\'s "not allowed" return never reaches the hub', async () => {
    markUrlSet(SCOPE, 'super', home);
    expect((await hit('/slack/oauth/A0ONE?error=access_denied&state=good')).status).toBe(200);
    expect(returns).toEqual([]);
  });

  it('the probe answers with the lease\'s nonce, and without one when none is set', async () => {
    expect((await hit('/slack/probe')).headers[MAC_PROBE_HEADER.toLowerCase()]).toBeUndefined();
    ingress.setProbeNonce('n0nce');
    const r = await hit('/slack/probe');
    expect(r.status).toBe(200);
    expect(r.headers[MAC_PROBE_HEADER.toLowerCase()]).toBe('n0nce');
  });
});
