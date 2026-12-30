/** Who may close an earlier process of a chat (routes/earlier-copy.ts): the owner's own window only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import { setOwnerKey } from '../../src/server/owner-key.js';
import { routePolicyFor } from '../../src/lib/handsfree/mac/route-policy.js';

const closeEarlierCopy = vi.hoisted(() => vi.fn());
const earlierCopy = vi.hoisted(() => vi.fn());
vi.mock('../../src/server/orphan-chats.js', () => ({ closeEarlierCopy, earlierCopy }));
const { handleEarlierCopy, handleEarlierCopyClose } = await import('../../src/server/routes/earlier-copy.js');

const ROOT = '/acme/_dream_context';
const SID = '2f2215d4-b83a-4927-8d79-256dd5f4cee7';
const KEY = 'k'.repeat(43);
const OWNER = { origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin', 'x-dreamcontext-owner-key': KEY };

interface Out { status: number; json: Record<string, unknown> }
async function call(h: typeof handleEarlierCopy, o: { headers?: Record<string, string>; remote?: string; body?: unknown; url?: string } = {}, root: string | null = ROOT): Promise<Out> {
  const req = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(req, { headers: { host: '127.0.0.1:4173', ...(o.headers ?? {}) }, socket: { remoteAddress: o.remote ?? '127.0.0.1' }, method: 'POST', url: o.url ?? '/' });
  setImmediate(() => { (req as unknown as PassThrough).end(o.body === undefined ? '' : JSON.stringify(o.body)); });
  const out: Out = { status: 0, json: {} };
  const res = { writeHead: (s: number) => { out.status = s; }, end: (b?: string) => { out.json = b ? JSON.parse(b) as Record<string, unknown> : {}; } } as unknown as ServerResponse;
  await h(req, res, {}, root);
  return out;
}

beforeEach(() => { setOwnerKey(KEY); closeEarlierCopy.mockReset().mockResolvedValue('gone'); earlierCopy.mockReset().mockResolvedValue({ state: 'running', closable: true }); });
afterEach(() => { setOwnerKey(null); });

describe('POST /api/agent/earlier-copy/close', () => {
  const refused: Array<[string, Parameters<typeof call>[1]]> = [
    ['no owner key (an agent\'s curl)', { headers: { origin: OWNER.origin, 'sec-fetch-site': 'same-origin' } }],
    ['a wrong owner key', { headers: { ...OWNER, 'x-dreamcontext-owner-key': 'z'.repeat(43) } }],
    ['another origin', { headers: { ...OWNER, origin: 'http://127.0.0.1:9999' } }],
    ['a chat\'s window token beside the key', { headers: { ...OWNER, 'x-dreamcontext-window-token': 'ab'.repeat(24) } }],
    ['a caller from the network', { headers: OWNER, remote: '100.64.0.7' }],
  ];
  it.each(refused)('403 for %s, and nothing is closed', async (_what, o) => {
    expect(await call(handleEarlierCopyClose, { ...o, body: { claudeId: SID, running: true } })).toMatchObject({ status: 403, json: { error: 'owner_only' } });
    expect(closeEarlierCopy).not.toHaveBeenCalled();
  });
  it('the owner\'s press closes it', async () => {
    expect(await call(handleEarlierCopyClose, { headers: OWNER, body: { claudeId: SID } })).toEqual({ status: 200, json: { ok: true } });
    expect(closeEarlierCopy).toHaveBeenCalledWith(ROOT, SID, false);
  });
  it('one that still works needs his second word: only a plain true is one', async () => {
    closeEarlierCopy.mockResolvedValue('running');
    expect(await call(handleEarlierCopyClose, { headers: OWNER, body: { claudeId: SID, running: 'yes' } })).toMatchObject({ status: 409, json: { error: 'turn_running' } });
    expect(closeEarlierCopy).toHaveBeenLastCalledWith(ROOT, SID, false);
    await call(handleEarlierCopyClose, { headers: OWNER, body: { claudeId: SID, running: true } });
    expect(closeEarlierCopy).toHaveBeenLastCalledWith(ROOT, SID, true);
  });
  it('one that could not be closed says so, never a false success', async () => {
    closeEarlierCopy.mockResolvedValue('refused');
    expect(await call(handleEarlierCopyClose, { headers: OWNER, body: { claudeId: SID } })).toMatchObject({ status: 409, json: { error: 'not_closed' } });
  });
  it('400 for anything that is no chat of a project', async () => {
    expect((await call(handleEarlierCopyClose, { headers: OWNER, body: { claudeId: '../x' } })).status).toBe(400);
    expect((await call(handleEarlierCopyClose, { headers: OWNER, body: { claudeId: SID } }, null)).status).toBe(400);
    expect(closeEarlierCopy).not.toHaveBeenCalled();
  });
});

describe('GET /api/agent/earlier-copy', () => {
  it('says why a chat waits', async () => {
    expect(await call(handleEarlierCopy, { url: `/api/agent/earlier-copy?claudeId=${SID}` })).toEqual({ status: 200, json: { state: 'running', closable: true } });
    expect(earlierCopy).toHaveBeenCalledWith(ROOT, SID);
  });
  it('tells the network, or a nonsense id, nothing', async () => {
    expect((await call(handleEarlierCopy, { url: `/api/agent/earlier-copy?claudeId=${SID}`, remote: '100.64.0.7' })).json).toEqual({ state: 'none', closable: false });
    expect((await call(handleEarlierCopy, { url: '/api/agent/earlier-copy?claudeId=x' })).json).toEqual({ state: 'none', closable: false });
    expect(earlierCopy).not.toHaveBeenCalled();
  });
});

it('neither door, nor the hello, is open on the phone', () => {
  for (const [method, path] of [['GET', '/api/agent/earlier-copy'], ['POST', '/api/agent/earlier-copy/close'], ['GET', '/api/window/hello']] as const) {
    expect(routePolicyFor(method, path)?.allow).toBe(false);
  }
});
