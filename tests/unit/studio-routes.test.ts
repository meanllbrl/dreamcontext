/**
 * Studio's routes (plan studio-video C7, S1-S3, criteria 5, 11, 13): every write needs the owner's
 * own page and key (an agent's curl gets 403 owner_page_only); files only through S1, raster or
 * media, never SVG, `nosniff`; the brief carries the `studio add` path and the skills.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable, Writable } from 'node:stream';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as routes from '../../src/server/routes/studio.js';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { createAssetBoard, readAsset, resolveAssetHome, type AssetHome, type StudioAsset } from '../../src/lib/studio/asset.js';
import { addVersion } from '../../src/lib/studio/versions.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';
import { markPhoneSocket } from '../../src/server/phone-origin.js';
import { PHONE_ONLY_MAC } from '../../src/lib/studio/view.js';
import { studioWorld, type StudioWorld } from '../helpers/studio-fixtures.js';

const KEY = 'c4'.repeat(32);
const PORT = 4173;
const OWNER = { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', [OWNER_KEY_HEADER]: KEY };
const AGENT = { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json' };

type Handler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string) => Promise<void>;

let w: StudioWorld;
let slug: string;
let home: AssetHome;
const savedHome = process.env.HOME;
const savedDesktop = process.env.DREAMCONTEXT_DESKTOP;
beforeAll(() => { process.env.DREAMCONTEXT_DESKTOP = '1'; });
afterAll(() => { setOwnerKey(null); if (savedDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedDesktop; });
beforeEach(async () => {
  setOwnerKey(KEY);
  w = studioWorld();
  process.env.HOME = w.home;
  slug = await createAssetBoard(w.root, { name: 'Logo', kind: 'image' });
  home = resolveAssetHome(w.root, slug, readAsset(w.root, slug)!.asset as StudioAsset) as AssetHome;
  await addVersion(home, w.png('v1.png'));
});
afterEach(() => { process.env.HOME = savedHome; w.cleanup(); });

function req(method: string, headers: Record<string, string>, body: unknown = {}, url = '/'): IncomingMessage {
  return Object.assign(Readable.from(method === 'POST' ? [Buffer.from(JSON.stringify(body))] : []), {
    method, url, headers,
    socket: { remoteAddress: '127.0.0.1', setTimeout() {} },
    setTimeout() {},
  }) as unknown as IncomingMessage;
}

async function call(h: Handler, opts: { method?: string; headers?: Record<string, string>; body?: unknown; url?: string; params?: Record<string, string>; phone?: boolean }) {
  let status = 0;
  const set: Record<string, unknown> = {};
  let headersOut: Record<string, unknown> = {};
  const chunks: Buffer[] = [];
  const res = new Writable({ write(c: Buffer, _e, cb) { chunks.push(Buffer.from(c)); cb(); } });
  Object.assign(res, {
    writeHead(code: number, hs?: Record<string, unknown>) { status = code; headersOut = { ...set, ...(hs ?? {}) }; return res; },
    setHeader(k: string, v: unknown) { set[k] = v; },
    getHeader(k: string) { return set[k]; },
  });
  const finished = new Promise<void>((resolve) => res.on('finish', () => resolve()));
  const rq = req(opts.method ?? 'GET', opts.headers ?? OWNER, opts.body, opts.url);
  if (opts.phone) markPhoneSocket((rq as unknown as { socket: object }).socket);
  await h(rq, res as unknown as ServerResponse, opts.params ?? {}, w.root);
  await finished;
  let out: Record<string, unknown> = {};
  try { out = JSON.parse(Buffer.concat(chunks).toString()); } catch { out = {}; }
  return { status, body: out, headers: headersOut };
}

describe('owner-only writes (S2, S3, criterion 5)', () => {
  const writes: Array<[string, Handler, Record<string, string>, unknown]> = [
    ['render', routes.handleStudioRender, { slug: 'x' }, {}],
    ['layer', routes.handleStudioLayer, { slug: 'x', id: 'music' }, { field: 'muted', value: true }],
    ['brief', routes.handleStudioBrief, {}, { intent: 'new', kind: 'video', text: 'x' }],
    ['propose', routes.handleStudioGenPropose, {}, { asset: 'x' }],
    ['dismiss', routes.handleStudioGenDismiss, { id: 'g1' }, { asset: 'x' }],
    ['run', routes.handleStudioGenRun, { id: 'g1' }, { asset: 'x', shown: 'y' }],
  ];
  for (const [name, h, params, body] of writes) {
    it(`${name}: an agent's call is 403 owner_page_only`, async () => {
      const r = await call(h, { method: 'POST', headers: AGENT, params, body });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('owner_page_only');
    });
  }
  it('every write is denied on the phone; reads are allowed', () => {
    for (const [k, v] of Object.entries(ROUTE_POLICY).filter(([k]) => k.includes('/api/studio'))) {
      expect(v.allow).toBe(k.startsWith('GET '));
    }
  });
});

describe('the brief (criterion 5)', () => {
  it('carries the studio add path and the skills', async () => {
    const r = await call(routes.handleStudioBrief, { method: 'POST', body: { intent: 'add-existing', kind: 'video', text: 'Add my Remotion video: super-jakob-v3' } });
    expect(r.status).toBe(200);
    expect(String(r.body.prompt)).toContain('dreamcontext studio add');
    expect(String(r.body.prompt)).toContain('video-remotion');
    expect(r.body.title).toBe('Add a video');
  });
});

describe('files (S1, C7)', () => {
  it('a version streams with nosniff; an SVG or a path outside is 404/415', async () => {
    const ok = await call(routes.handleStudioVersionFile, { params: { slug, n: '1' } });
    expect(ok.status).toBe(200);
    expect(ok.headers['Content-Type']).toBe('image/png');
    expect(ok.headers['X-Content-Type-Options']).toBe('nosniff');
    writeFileSync(join(home.local, 'evil.svg'), '<svg onload="alert(1)"/>');
    for (const path of ['local:evil.svg', '../../_dream_context/state/.config.json', '/etc/passwd']) {
      const r = await call(routes.handleStudioFile, { params: { slug }, url: `/?path=${encodeURIComponent(path)}` });
      expect(r.status).toBe(404);
    }
  });
  it('the asset answer has its versions and view; library lists it', async () => {
    const a = await call(routes.handleStudioAsset, { params: { slug } });
    expect(a.status).toBe(200);
    expect(a.body.view).toBe('ready');
    const lib = await call(routes.handleStudioLibrary, { url: '/?kind=image' });
    expect(JSON.stringify(lib.body.groups)).toContain(slug);
  });
});

describe('the phone (criterion 21)', () => {
  it('an asset and Generate read on the phone listener carry "Open on the Mac"; the Mac\'s own read does not', async () => {
    const onPhone = await call(routes.handleStudioAsset, { params: { slug }, phone: true });
    expect(onPhone.status).toBe(200);
    expect(onPhone.body.phone).toBe(PHONE_ONLY_MAC);
    expect(PHONE_ONLY_MAC).toMatch(/Open on the Mac/);
    expect(onPhone.body.project ?? null).toBeNull();
    const gen = await call(routes.handleStudioGenList, { url: `/api/studio/gen?asset=${slug}`, phone: true });
    expect(gen.body.phone).toBe(PHONE_ONLY_MAC);
    const onMac = await call(routes.handleStudioAsset, { params: { slug } });
    expect(onMac.body.phone).toBeNull();
  });
});
