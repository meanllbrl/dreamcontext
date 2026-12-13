/**
 * "Where should the result go?" through the dialog's save (slack-izin-profili C5, drawing 6):
 * `POST /api/automations/:slug/update` carries `post`. A save that ADDS a group or channel sends
 * more off the Mac, so it needs the owner key (the key only his windows hold); dropping one, or a
 * save that leaves `post` alone, needs only the page. The detail the dialog reads shows `post`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createAutomation, getAutomation } from '../../src/lib/automations/store.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { handleAutomationsShow, handleAutomationsUpdate } from '../../src/server/routes/automations.js';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';

const KEY = 'a1'.repeat(32);
const PAGE = { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const OWNER = { ...PAGE, [OWNER_KEY_HEADER]: KEY };
const SLUG = 'gunluk-ozet';

let projectRoot: string; let contextRoot: string; let fakeHome: string; let realHome: string | undefined;

function makeRes() {
  let status = 0;
  let body: Record<string, unknown> = {};
  const res = {
    writeHead(code: number) { status = code; },
    end(data: string) { try { body = JSON.parse(data); } catch { body = {}; } },
    setHeader() {},
  } as unknown as ServerResponse;
  return { res, status: () => status, body: () => body };
}
const req = (method: string, headers: Record<string, string>, body?: unknown): IncomingMessage =>
  Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method, url: '/', headers, socket: { remoteAddress: '127.0.0.1', setTimeout() {} }, setTimeout() {},
  }) as unknown as IncomingMessage;

async function update(headers: Record<string, string>, body: Record<string, unknown>) {
  const r = makeRes();
  await handleAutomationsUpdate(req('POST', headers, body), r.res, { slug: SLUG }, contextRoot);
  return { status: r.status(), body: r.body() };
}

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), 'dc-post-route-'));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'automations'), { recursive: true });
  realHome = process.env.HOME;
  fakeHome = mkdtempSync(join(tmpdir(), 'dc-post-route-home-'));
  process.env.HOME = fakeHome;
  setOwnerKey(KEY);
  createAutomation(contextRoot, { slug: SLUG, title: 'Günlük özet', prompt: 'Özetle.', days: 'daily', at: '09:00' });
});
afterEach(() => {
  setOwnerKey(null);
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(fakeHome, { recursive: true, force: true });
  rmSync(projectRoot, { recursive: true, force: true });
});

describe('the dialog\'s post through the update route', () => {
  it('a new channel without the owner key is refused before anything is written', async () => {
    const r = await update(PAGE, { post: ['slack:C0URUN'] });
    expect(r.status).toBe(403);
    expect(r.body.error ?? r.body.code).toBeTruthy();
    expect(getAutomation(contextRoot, SLUG)?.post ?? []).toEqual([]);
  });

  it('with the owner key it is saved (unknown entries dropped), and the detail shows it', async () => {
    const r = await update(OWNER, { post: ['slack:C0URUN', 'tg-group:-1001234567', 'mail:x'] });
    expect(r.status).toBe(200);
    expect(getAutomation(contextRoot, SLUG)?.post).toEqual(['slack:C0URUN', 'tg-group:-1001234567']);
    const show = makeRes();
    await handleAutomationsShow(req('GET', PAGE), show.res, { slug: SLUG }, contextRoot);
    expect(show.status()).toBe(200);
    expect((show.body().automation as { post?: string[] }).post).toEqual(['slack:C0URUN', 'tg-group:-1001234567']);
  });

  it('dropping a place, clearing all, or a save without post needs only the page', async () => {
    expect((await update(OWNER, { post: ['slack:C0URUN', 'tg-group:-1001234567'] })).status).toBe(200);
    expect((await update(PAGE, { post: ['slack:C0URUN'] })).status).toBe(200);
    expect(getAutomation(contextRoot, SLUG)?.post).toEqual(['slack:C0URUN']);
    expect((await update(PAGE, { title: 'Günlük özet 2' })).status).toBe(200);
    expect(getAutomation(contextRoot, SLUG)?.post).toEqual(['slack:C0URUN']);
    expect((await update(PAGE, { post: [] })).status).toBe(200);
    expect(getAutomation(contextRoot, SLUG)?.post ?? []).toEqual([]);
  });

  it('swapping one place for another counts as adding one: the owner key again', async () => {
    expect((await update(OWNER, { post: ['slack:C0URUN'] })).status).toBe(200);
    expect((await update(PAGE, { post: ['slack:C0GENEL'] })).status).toBe(403);
    expect(getAutomation(contextRoot, SLUG)?.post).toEqual(['slack:C0URUN']);
  });

  it('a post that is not a list is a 400', async () => {
    expect((await update(OWNER, { post: 'slack:C0URUN' })).status).toBe(400);
  });
});

describe('a member routine\'s "Where the result goes" (slack-uye-botlari drawing d)', () => {
  it('saves its post on the split path (owner key to add); My Telegram stays the member bot\'s', async () => {
    createAgent(contextRoot, { slug: 'ege', title: 'Ege', prompt: 'Funnel.' });
    createAutomation(contextRoot, { slug: 'ege-gunluk', title: 'Ege günlük', agent: 'ege', days: 'daily', at: '09:00' });
    const at = async (headers: Record<string, string>, body: Record<string, unknown>) => {
      const r = makeRes();
      await handleAutomationsUpdate(req('POST', headers, body), r.res, { slug: 'ege-gunluk' }, contextRoot);
      return r.status();
    };
    expect(await at(PAGE, { post: ['slack:C0URUN'] })).toBe(403);
    expect(await at(OWNER, { post: ['slack:C0URUN'] })).toBe(200);
    expect(getAutomation(contextRoot, 'ege-gunluk')!.post).toEqual(['slack:C0URUN']);
    expect(await at(PAGE, { post: [] })).toBe(200);
    expect(getAutomation(contextRoot, 'ege-gunluk')!.post ?? []).toEqual([]);
  });
});
