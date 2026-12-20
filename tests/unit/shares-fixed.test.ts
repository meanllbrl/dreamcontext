// app-sabit-pwa D5, D7, D13, D15, C7: an App's live link on its permanent host. Close keeps the link,
// password and people and cuts the guests' sockets; "Linki yenile" is the one thing that changes the
// link; a restart opens every open one again; shutdown keeps `open`; a Mac with no fixed address (or a
// full cap) falls back to a quick link with its reason; the password and "Çıkar" routes.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allShares, closeAllShares, closeShare, configureFixedShares, fixedShareId, getShare, listShares, openShare, publicShare,
  registerShareKind, renewShare, restoreFixedShares, revealShare, revokeShareGuest, setShareAccess, setSharePassword, ShareError,
  type FixedShareDeps, type Share, type ShareKindHandler,
} from '../../src/server/shares/registry.js';
import { AppHostStore } from '../../src/server/shares/app-hosts.js';
import { handleShareGuestRevoke, handleSharePassword, handleShareRenew } from '../../src/server/routes/shares.js';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { fakeWorld, openAndWait, waitFor, type FakeWorld } from './share-fixture.js';

const KEY = 'e7'.repeat(32);
const PORT = 4173;
const OWNER_CLICK = { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', [OWNER_KEY_HEADER]: KEY };
const CLI = { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json' };
const PASSWORD = 'kuzey-limon-pencere';
const savedDesktop = process.env.DREAMCONTEXT_DESKTOP;

let world: FakeWorld;
let home: string;
let storeNow: number;
let store: AppHostStore;
let available: boolean;
let hasAddress: boolean;
let refusals: Map<string, string>;
let capReached: boolean;
let hostLive: boolean;
let retrying: boolean;
let edgeOutdated = false;
let cuts: string[];
let guestCuts: string[] = [];
let changes: number;
let holds: number;
let released: number;

const hashOf = (slug: string): string => `hash-${slug}`;

function appKind(): void {
  const handler: ShareKindHandler = {
    resolve: ({ vault, slug }) => ({
      name: `Yük İzleme ${slug}`, key: `app:${vault}:${slug}`, appHash: hashOf(slug),
      hold: () => { holds++; return () => { released++; }; },
    }),
    serve: (_s, req, res) => { req.resume(); res.writeHead(200); res.end('guest ok'); },
    upgrade: (_s, _req, sock) => { sock.destroy(); },
  };
  registerShareKind('app', handler);
}

function deps(): FixedShareDeps {
  return {
    store,
    available: () => available,
    hasAddress: () => hasAddress,
    poolFull: () => refusals.size > 0,
    refusal: (k) => refusals.get(k) ?? null,
    capReached: () => capReached,
    originOf: (key) => `https://demo-mac-${key}.dreamcontext.app`,
    hostLive: () => hostLive,
    retrying: () => retrying,
    edgeOutdated: () => edgeOutdated,
    cutInvalid: (key) => { cuts.push(key); },
    cutGuests: (key) => { guestCuts.push(key); },
    changed: () => { changes++; },
    appOf: (hash) => (hash.startsWith('hash-') ? { vault: 'demo', slug: hash.slice(5) } : null),
  };
}

async function openFixed(slug: string, extra: { password?: string | null } = {}): Promise<Share> {
  const s = openShare({ kind: 'app', vault: 'demo', slug, ...extra }).share;
  await waitFor(() => s.state === 'open' || s.state === 'broken', 5000, 'fixed open');
  return s;
}

const tokenOf = (s: Share): string | undefined => store.read(s.appKey as string)?.share?.token;

/** A guest chain that came back (C7 lists only those). */
function guestThatReturned(key: string, label = 'iPhone'): string {
  const { session } = store.mintSession(key, { kind: 'guest', label });
  storeNow += 2 * 60 * 60_000;
  store.touchSession(key, session.idSha256);
  return session.chain;
}

beforeAll(() => { process.env.DREAMCONTEXT_DESKTOP = '1'; setOwnerKey(KEY); });
afterAll(() => { if (savedDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedDesktop; });

beforeEach(() => {
  world = fakeWorld();
  appKind();
  home = mkdtempSync(join(tmpdir(), 'dc-fixed-shares-'));
  storeNow = Date.UTC(2026, 11, 3, 12, 0, 0);
  store = new AppHostStore({ home: () => home, now: () => storeNow, onChange: () => {} });
  available = true; capReached = false; hostLive = true; retrying = false; hasAddress = true; refusals = new Map(); edgeOutdated = false;
  cuts = []; changes = 0; holds = 0; released = 0;
  configureFixedShares(deps());
});

afterEach(async () => {
  await closeAllShares('shutdown');
  for (const s of allShares()) await closeShare(s.id, 'removed');
  configureFixedShares(null);
  rmSync(home, { recursive: true, force: true });
});

describe('open (D1)', () => {
  it('opens on the App host: id fx<key>, store open, runtime and awake holds, the permanent link', async () => {
    const s = await openFixed('yuk');
    expect(s.state).toBe('open');
    expect(s.mode).toBe('fixed');
    expect(s.id).toBe(fixedShareId(s.appKey as string));
    expect(store.read(s.appKey as string)?.share?.open).toBe(true);
    expect(holds).toBe(1);
    expect(world.awake.held).toBe(1);
    expect(changes).toBeGreaterThan(0);
    // No tunnel child: a fixed link rides the App host listener.
    expect(world.children).toHaveLength(0);
    const r = revealShare(s.id)!;
    expect(r.link).toBe(`https://demo-mac-${s.appKey}.dreamcontext.app/k/${tokenOf(s)}`);
    expect(r.host).toBe(`demo-mac-${s.appKey}.dreamcontext.app`);
    expect(listShares()[0]).toMatchObject({ id: s.id, fixed: true, state: 'open', password: false, people: 0, guests: [] });
  });
});

describe('close and reopen (D5)', () => {
  it('close keeps the link, cuts the guests at once, releases the holds; a reopen keeps the token and password', async () => {
    const s = await openFixed('yuk', { password: PASSWORD });
    const key = s.appKey as string;
    const token = tokenOf(s);
    await closeShare(s.id, 'owner');
    expect(getShare(s.id)?.state).toBe('closed');
    expect(store.read(key)?.share).toMatchObject({ open: false, token });
    expect(cuts).toEqual([key]);
    expect(released).toBe(1);
    expect(world.awake.held).toBe(0);
    // The closed row stays listed and its link can still be copied.
    expect(listShares().map((r) => r.state)).toEqual(['closed']);
    expect(revealShare(s.id)?.link).toContain(`/k/${token}`);
    const again = await openFixed('yuk');
    expect(again.state).toBe('open');
    expect(tokenOf(again)).toBe(token);
    expect(store.read(key)?.share?.passwordVerifier).not.toBeNull();
    expect(revealShare(again.id)?.password).toBe(PASSWORD);
  });

  it('shutdown keeps `open` in the store and only lets the holds go (D15)', async () => {
    const s = await openFixed('yuk');
    await closeAllShares('shutdown');
    expect(store.read(s.appKey as string)?.share?.open).toBe(true);
    expect(world.awake.held).toBe(0);
    expect(released).toBe(1);
    expect(cuts).toEqual([]);
  });
});

describe('restart (D15)', () => {
  it('every open fixed link comes back open with its holds; a closed one comes back closed; a gone App is skipped', async () => {
    const a = await openFixed('acik');
    const b = await openFixed('kapali');
    await closeShare(b.id, 'owner');
    const goneKey = store.ensureKey('removed-app');
    store.openShare(goneKey, { access: 'edit', ai: false });
    // The process ends: the rows go (the store stays on disk).
    await closeAllShares('shutdown');
    for (const s of allShares()) await closeShare(s.id, 'removed');
    expect(allShares()).toHaveLength(0);
    holds = 0;
    expect(restoreFixedShares()).toBe(1);
    expect(getShare(a.id)?.state).toBe('open');
    expect(getShare(b.id)?.state).toBe('closed');
    expect(getShare(fixedShareId(goneKey))).toBeNull();
    expect(holds).toBe(1);
    expect(world.awake.held).toBe(1);
  });
});

describe('renew and Çıkar (D5, C7)', () => {
  it('"Linki yenile" mints a new token, revokes every guest, keeps the owner and the password', async () => {
    const s = await openFixed('yuk', { password: PASSWORD });
    const key = s.appKey as string;
    const old = tokenOf(s);
    guestThatReturned(key);
    store.mintSession(key, { kind: 'owner', label: 'Telefon', deviceId: 'dev-1' });
    cuts = [];
    const { link } = renewShare(s.id);
    expect(tokenOf(s)).not.toBe(old);
    expect(link).toContain(`/k/${tokenOf(s)}`);
    const rec = store.read(key)!;
    expect(rec.sessions.map((x) => x.kind)).toEqual(['owner']);
    expect(rec.share?.passwordVerifier).not.toBeNull();
    expect(cuts).toEqual([key]);
  });

  it('a level change on a fixed link cuts every guest pipe at once and stores the new level; the same level cuts nothing', async () => {
    const s = await openFixed('yuk', { password: PASSWORD });
    const key = s.appKey as string;
    guestCuts = [];
    setShareAccess(s.id, 'edit');
    expect(guestCuts).toEqual([]);
    setShareAccess(s.id, 'view');
    expect(guestCuts).toEqual([key]);
    expect(store.read(key)?.share?.access).toBe('view');
  });

  it('a quick link cannot be renewed (409 not_fixed)', async () => {
    available = false;
    const q = await openAndWait(() => openShare({ kind: 'app', vault: 'demo', slug: 'hizli' }).share);
    expect(() => renewShare(q.id)).toThrow(ShareError);
    try { renewShare(q.id); } catch (e) { expect((e as ShareError).code).toBe('not_fixed'); }
  });

  it('"Çıkar" revokes one guest chain and cuts; an owner chain or an unknown one is refused', async () => {
    const s = await openFixed('yuk');
    const key = s.appKey as string;
    const a = guestThatReturned(key, 'iPhone');
    const b = guestThatReturned(key, 'Android');
    const { session: owner } = store.mintSession(key, { kind: 'owner', label: 'Telefon', deviceId: 'dev-1' });
    // The registry's clock is the store's: the count used to pass only while the wall clock was
    // still before the store's fixed date (a negative age reads as "here now").
    world.now = storeNow;
    const row = publicShare(s);
    // `people` is who was seen within the last minute: b just now, a two hours ago.
    expect(row.people).toBe(1);
    expect((row.guests as Array<{ chain: string }>).map((g) => g.chain).sort()).toEqual([a, b].sort());
    expect(JSON.stringify(row)).not.toContain(tokenOf(s));
    cuts = [];
    expect(revokeShareGuest(s.id, a)).toBe(true);
    expect(cuts).toEqual([key]);
    expect(store.guests(key).map((g) => g.chain)).toEqual([b]);
    expect(revokeShareGuest(s.id, owner.chain)).toBe(false);
    expect(revokeShareGuest(s.id, 'nochainhere0')).toBe(false);
  });
});

describe('quick fallback (D13)', () => {
  it('no fixed address: a quick link with reason no_fixed_address', async () => {
    available = false;
    const q = await openAndWait(() => openShare({ kind: 'app', vault: 'demo', slug: 'hizli' }).share);
    expect(q.mode).toBe('quick');
    expect(publicShare(q)).toMatchObject({ fixed: false, reason: 'no_fixed_address' });
    expect(world.children).toHaveLength(1);
  });

  it('the per-Mac cap reached: a quick link with reason host_cap', async () => {
    capReached = true;
    const q = await openAndWait(() => openShare({ kind: 'app', vault: 'demo', slug: 'hizli' }).share);
    expect(publicShare(q)).toMatchObject({ fixed: false, reason: 'host_cap' });
  });

  it('a fixed link whose lease is retrying shows edge_unreachable', async () => {
    const s = await openFixed('yuk');
    hostLive = false; retrying = true;
    expect(publicShare(s).reason).toBe('edge_unreachable');
    hostLive = true;
    expect(publicShare(s).reason).toBeUndefined();
  });

  it('an App pool refusal (D11): the refused fixed link says edge_full, a NEW App link opens quick with edge_full', async () => {
    const s = await openFixed('yuk');
    refusals.set(s.appKey as string, 'edge_full');
    hostLive = false;
    expect(publicShare(s).reason).toBe('edge_full');
    const q = await openAndWait(() => openShare({ kind: 'app', vault: 'demo', slug: 'hizli' }).share);
    expect(q.mode).toBe('quick');
    expect(publicShare(q)).toMatchObject({ fixed: false, reason: 'edge_full' });
  });

  it('a pre-App-hosts edge (7 Dec): a handed-out fixed link says edge_outdated, a NEW App link opens quick with it', async () => {
    const s = await openFixed('yuk');
    edgeOutdated = true;
    hostLive = false;
    expect(publicShare(s).reason).toBe('edge_outdated');
    const q = await openAndWait(() => openShare({ kind: 'app', vault: 'demo', slug: 'hizli' }).share);
    expect(q.mode).toBe('quick');
    expect(publicShare(q)).toMatchObject({ fixed: false, reason: 'edge_outdated' });
  });

  it('a link already handed out reopens as itself while the lease retries (D13: never silently swapped)', async () => {
    const s = await openFixed('yuk');
    const token = tokenOf(s);
    await closeShare(s.id, 'owner');
    available = false; retrying = true; hostLive = false;
    const again = await openFixed('yuk');
    expect(again.mode).toBe('fixed');
    expect(tokenOf(again)).toBe(token);
    expect(publicShare(again).reason).toBe('edge_unreachable');
  });
});

// ─── The owner routes ───────────────────────────────────────────────────────

interface Out { status: number; body: Record<string, unknown> }

function fakeReq(method: string, headers: Record<string, string>, body?: unknown): IncomingMessage {
  const text = body === undefined ? '' : JSON.stringify(body);
  const r = Readable.from(text ? [Buffer.from(text)] : []) as unknown as IncomingMessage;
  Object.assign(r, { method, url: '/api/shares', headers: { ...headers }, socket: { remoteAddress: '127.0.0.1' } });
  return r;
}

async function call(h: (req: IncomingMessage, res: ServerResponse, params: Record<string, string>) => Promise<void>, headers: Record<string, string>, body: unknown, params: Record<string, string>): Promise<Out> {
  let resolve!: (o: Out) => void;
  const done = new Promise<Out>((r) => { resolve = r; });
  let status = 200;
  const res = {
    headersSent: false,
    setHeader: () => {},
    writeHead: (s: number) => { status = s; return res; },
    end: (chunk?: string) => { let parsed = {}; try { parsed = JSON.parse(String(chunk ?? '')); } catch { /* empty */ } resolve({ status, body: parsed }); },
  } as unknown as ServerResponse;
  await h(fakeReq('POST', headers, body), res, params);
  return done;
}

describe('routes', () => {
  it('password: the owner sets a new one (the reveal shows it); a weak one is 400; the CLI is refused', async () => {
    const s = await openFixed('yuk');
    expect((await call(handleSharePassword, OWNER_CLICK, { password: 'kisa' }, { id: s.id })).status).toBe(400);
    expect((await call(handleSharePassword, CLI, { password: PASSWORD }, { id: s.id })).status).toBe(403);
    const r = await call(handleSharePassword, OWNER_CLICK, { password: PASSWORD }, { id: s.id });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: s.id, fixed: true, password: true, passwordShown: true });
    expect(JSON.stringify(r.body)).not.toContain(PASSWORD);
    expect(revealShare(s.id)?.password).toBe(PASSWORD);
    await expect(setSharePassword(s.id, 42)).rejects.toThrow(ShareError);
  });

  it('renew: the owner page gets the link back, the CLI only the fact', async () => {
    const s = await openFixed('yuk');
    const owner = await call(handleShareRenew, OWNER_CLICK, {}, { id: s.id });
    expect(owner.status).toBe(200);
    expect(String(owner.body.link)).toContain(`/k/${tokenOf(s)}`);
    const cli = await call(handleShareRenew, CLI, {}, { id: s.id });
    expect(cli).toEqual({ status: 200, body: { ok: true } });
    expect((await call(handleShareRenew, CLI, {}, { id: 'fxnosuchshare' })).status).toBe(404);
  });

  it('guest revoke: 204, a bad chain 400, an unknown device 404', async () => {
    const s = await openFixed('yuk');
    const chain = guestThatReturned(s.appKey as string);
    expect((await call(handleShareGuestRevoke, OWNER_CLICK, {}, { id: s.id, chain: 'bad chain!' })).status).toBe(400);
    expect((await call(handleShareGuestRevoke, OWNER_CLICK, {}, { id: s.id, chain })).status).toBe(204);
    expect((await call(handleShareGuestRevoke, OWNER_CLICK, {}, { id: s.id, chain })).status).toBe(404);
  });
});
