/**
 * The Mac side of the edge copy (plan tahta-uyku-kopya D5-D8, D14, D15, D20, D23, G4, G8;
 * criteria 6, 9, 10, 11, 12, 13): the copy keeper against a fake Cloudflare and real board files on
 * a fake clock, and the share registry with a fake keeper.
 */
import { pbkdf2Sync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CfApi } from '../../src/lib/shares/edge/cloudflare-api.js';
import { BUDGET_PUSH_EVERY_MS, copyKey, filesKey, imageKey, recordKey, type KeyMeta, type PublicShareCopy } from '../../src/lib/shares/edge/contract.js';
import { installId, writeStoreFile, type EdgeCredentials } from '../../src/lib/shares/edge/credentials.js';
import { usageToday, utcDay } from '../../src/lib/shares/edge/usage.js';
import {
  EdgeCopies, nextUtcMidnight, tokenHash, type CopyOpenInput,
} from '../../src/lib/shares/edge/publish.js';
import { createWhiteboard, mutateWhiteboard, readWhiteboard, resolveWhiteboardPath, boardName } from '../../src/lib/whiteboards/store.js';
import { fileIdFor, writeBoardFile } from '../../src/lib/whiteboards/files.js';
import { guestElements, guestPictureIds, guestScene } from '../../src/lib/whiteboards/guest-view.js';
import type { WhiteboardElement } from '../../src/lib/whiteboards/format.js';
import { fakeCloudflare } from '../helpers/fake-cloudflare.js';
import {
  closeAllShares, closeShare, configureSharesForTests, openShare, publicShare, registerShareKind, revealShare,
  type ShareEdge,
} from '../../src/server/shares/registry.js';
import { fakeWorld, waitFor, type FakeWorld } from './share-fixture.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const el = (id: string, patch: Record<string, unknown>): WhiteboardElement => ({ id, type: 'rectangle', version: 1, x: 0, y: 0, width: 10, height: 10, ...patch } as WhiteboardElement);
const T0 = Date.UTC(2026, 10, 27, 9, 0, 0);
const TOKEN = 'guest-token-abcdefghijklmnopqrstuvwxyz0123456789AB';
const PASSWORD = 'uzun-bir-sifre-123';

let home: string;
let ctx: string;
let slug: string;
let now: number;
let goneCalls: number;

function world(o: Parameters<typeof fakeCloudflare>[0] = {}) {
  // A connected account already has its one namespace (connect made it).
  const cf = fakeCloudflare({ namespaces: [{ id: 'ns1', title: 'dreamcontext-share' }], ...o });
  const creds: EdgeCredentials = { v: 1, token: cf.token, accountId: 'acc1', accountName: 'Mehmet test', subdomain: 'mehmet', namespaceId: 'ns1', connectedAt: T0 };
  const alive = new Set<number>([4242]);
  const edge = new EdgeCopies({
    home, pid: 5000, boot: 'b'.repeat(32), now: () => now,
    api: (t) => new CfApi(t, { base: 'https://api.cloudflare.com/client/v4', fetchImpl: cf.fetch }),
    credentials: () => creds,
    alive: (pid) => alive.has(pid),
    ensureWorker: async () => 'current',
    health: async () => ({ status: 200, text: '{"v":1}' }),
    startTimer: () => () => {},
    log: () => {},
  });
  const kv = cf.kvOf('ns1');
  const text = (key: string): string | null => { const e = kv.get(key); return e ? Buffer.from(e.value).toString('utf8') : null; };
  return { cf, creds, edge, kv, text, alive };
}

const input = (patch: Partial<CopyOpenInput> = {}): CopyOpenInput => ({
  shareId: 'sh1', name: 'Lansman Panosu', token: TOKEN, password: null, origin: 'https://calm-river-1.trycloudflare.com',
  nonce: 'n'.repeat(32), source: { root: ctx, slug }, onGone: () => { goneCalls++; }, ...patch,
});

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-edge-pub-')));
  ctx = join(home, 'project', '_dream_context');
  mkdirSync(ctx, { recursive: true });
  now = T0;
  goneCalls = 0;
  slug = createWhiteboard(ctx, 'Lansman Panosu').slug;
  const picId = fileIdFor(PNG);
  writeBoardFile(ctx, slug, picId, PNG);
  await mutateWhiteboard(ctx, slug, (b) => {
    b.elements.push(
      el('card', { type: 'embeddable', link: 'dreamcontext://task/gizli-gorev', customData: { dc: { v: 1, kind: 'task', ref: 'gizli-gorev', title: 'Lansman' } } }),
      el('frame', { type: 'iframe', link: 'https://frame.example' }),
      el('js', { link: 'javascript:alert(1)' }),
      el('lock', { locked: true }),
      el('pic', { type: 'image', fileId: picId }),
      el('gone', { isDeleted: true }),
    );
  });
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const metaOf = (w: ReturnType<typeof world>, key: string): KeyMeta | undefined => w.kv.get(key)?.metadata;

describe('the first copy (D7, G4, C1-COPY, C1-KEYS)', () => {
  it('writes the pictures, the file index, the copy and the record last; the copy is exactly C1-COPY at View', async () => {
    const w = world();
    expect(await w.edge.open(input())).toEqual({ ok: true });
    const th = tokenHash(TOKEN);
    const rec = JSON.parse(w.text(recordKey(th)) as string);
    expect(rec).toMatchObject({ v: 1, inst: installId(home), origin: 'https://calm-river-1.trycloudflare.com', probeNonce: 'n'.repeat(32), name: 'Lansman Panosu', savedAt: T0 });
    expect(rec.cid).toMatch(/^[0-9a-f]{32}$/);
    expect(rec.pw).toBeUndefined();
    const { board, rev } = readWhiteboard(ctx, slug);
    const pics = [...guestPictureIds(guestElements(board.elements))];
    const body = JSON.parse(w.text(copyKey(rec.cid)) as string);
    expect(Object.keys(body).sort()).toEqual(['elements', 'files', 'name', 'rev', 'savedAt', 'v']);
    expect(body.v).toBe(1);
    expect(body.name).toBe(boardName(board, slug));
    expect(body.rev).toBe(rev);
    expect(body.elements).toEqual(JSON.parse(JSON.stringify(guestScene(board.elements, 'view'))));
    expect(body.files).toEqual(pics.map((id) => ({ id, mime: 'image/png' })));
    expect(body.savedAt).toBe(T0);
    expect(JSON.stringify(body)).not.toContain('gizli-gorev');
    expect(JSON.stringify(body)).not.toContain('frame.example');
    const index = JSON.parse(w.text(filesKey(rec.cid)) as string);
    expect(Object.keys(index)).toEqual(pics);
    const sha = index[pics[0]].sha256;
    expect(Buffer.from(w.kv.get(imageKey(sha))!.value).equals(PNG)).toBe(true);
    // The record is the last write: a fixed link never points at a missing copy.
    const puts = w.cf.state.calls.filter((c) => c.method === 'PUT' && c.path.includes('/values/')).map((c) => decodeURIComponent(c.path.split('/values/')[1]));
    expect(puts.at(-1)).toBe(recordKey(th));
    for (const k of [recordKey(th), copyKey(rec.cid), filesKey(rec.cid)]) expect(metaOf(w, k)).toMatchObject({ inst: installId(home), pid: 5000, boot: 'b'.repeat(32) });
    // The token never leaves: no key or value holds it.
    for (const [k, e] of w.kv) { expect(k).not.toContain(TOKEN); expect(Buffer.from(e.value).toString('utf8')).not.toContain(TOKEN); }
  });

  it("a password link's record holds a PBKDF2 verifier, never the password", async () => {
    const w = world();
    await w.edge.open(input({ password: PASSWORD }));
    const raw = w.text(recordKey(tokenHash(TOKEN))) as string;
    expect(raw).not.toContain(PASSWORD);
    const rec = JSON.parse(raw);
    expect(rec.pw.iter).toBeGreaterThanOrEqual(10_000);
    expect(rec.pw.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(pbkdf2Sync(PASSWORD, Buffer.from(rec.pw.salt, 'hex'), rec.pw.iter, 32, 'sha256').toString('hex')).toBe(rec.pw.hash);
  });

  it('a failed first publish leaves no record and names the reason (D7)', async () => {
    const w = world({ down: 503 });
    expect(await w.edge.open(input())).toEqual({ ok: false, error: 'cloudflare_unreachable' });
    expect(w.kv.has(recordKey(tokenHash(TOKEN)))).toBe(false);
    expect(w.edge.serving('sh1')).toBe(false);
  });

  it("a spent daily request limit (1027) is edge_exhausted until 00:00 UTC (D23)", async () => {
    const w = world({ down: 1027 });
    expect(await w.edge.open(input())).toEqual({ ok: false, error: 'edge_exhausted' });
    expect(w.edge.exhausted()).toBe(true);
    w.cf.state.down = undefined;
    expect(await w.edge.open(input({ shareId: 'sh2' }))).toEqual({ ok: false, error: 'edge_exhausted' });
    now = nextUtcMidnight(T0);
    expect(w.edge.exhausted()).toBe(false);
    expect(await w.edge.open(input({ shareId: 'sh3' }))).toEqual({ ok: true });
  });

  it('a spent write budget is a fallback with `budget`', async () => {
    const w = world();
    writeStoreFile(home, 'usage.json', JSON.stringify({ day: utcDay(T0), writes: 899 }));
    expect(await w.edge.open(input())).toEqual({ ok: false, error: 'budget' });
  });
});

describe('timing (D6, D8; criterion 10)', () => {
  async function changeBoardThroughOwnerRoute(): Promise<void> {
    await mutateWhiteboard(ctx, slug, (b) => { b.elements.push(el(`n${b.elements.length}`, {})); });
  }

  it('an owner-route write reaches the copy within 75 s (5 s tick, 10 s debounce, 60 s spacing)', async () => {
    const w = world();
    await w.edge.open(input());
    const cid = JSON.parse(w.text(recordKey(tokenHash(TOKEN))) as string).cid;
    const before = w.text(copyKey(cid));
    now = T0 + 1_000;
    await changeBoardThroughOwnerRoute();
    const wroteAt = now;
    let reached: number | null = null;
    for (let t = wroteAt; t <= wroteAt + 90_000; t += 5_000) {
      now = t;
      await w.edge.tick();
      if (w.text(copyKey(cid)) !== before) { reached = t; break; }
    }
    expect(reached).not.toBeNull();
    expect((reached as number) - wroteAt).toBeLessThanOrEqual(75_000);
    expect(JSON.parse(w.text(copyKey(cid)) as string).rev).toBe(readWhiteboard(ctx, slug).rev);
  });

  it('a direct file write (an agent or the CLI) reaches the copy too', async () => {
    const w = world();
    await w.edge.open(input());
    const cid = JSON.parse(w.text(recordKey(tokenHash(TOKEN))) as string).cid;
    now = T0 + 61_000;
    const { file } = resolveWhiteboardPath(ctx, slug);
    writeFileSync(file, readFileSync(file, 'utf8').replace('Lansman Panosu', 'Lansman Panosu 2'));
    let pushedAt: number | null = null;
    for (let t = now, end = now + 20_000; t <= end; t += 5_000) {
      now = t;
      await w.edge.tick();
      if (pushedAt === null && JSON.parse(w.text(copyKey(cid)) as string).name === 'Lansman Panosu 2') pushedAt = t;
    }
    expect(pushedAt).not.toBeNull();
    expect(w.edge.status('sh1')).toMatchObject({ on: true, state: 'ok', savedAt: pushedAt });
  });

  it('budget mode pushes once per 30 minutes and the row says so; the daily count never passes the cap', async () => {
    const w = world();
    await w.edge.open(input());
    const cid = JSON.parse(w.text(recordKey(tokenHash(TOKEN))) as string).cid;
    writeStoreFile(home, 'usage.json', JSON.stringify({ day: utcDay(T0), writes: 800 }));
    let pushes = 0;
    let last = w.text(copyKey(cid));
    for (let t = T0 + 61_000; t <= T0 + 61_000 + 60 * 60_000; t += 5_000) {
      now = t;
      if ((t - T0) % 20_000 === 1_000) await mutateWhiteboard(ctx, slug, (b) => { b.elements.push(el(`b${t}`, {})); });
      await w.edge.tick();
      const cur = w.text(copyKey(cid));
      if (cur !== last) { pushes++; last = cur; }
    }
    expect(pushes).toBeGreaterThanOrEqual(1);
    expect(pushes).toBeLessThanOrEqual(Math.ceil((60 * 60_000) / BUDGET_PUSH_EVERY_MS) + 1);
    expect(w.edge.status('sh1')?.state).toBe('budget');
    expect(usageToday(home, now).writes).toBeLessThanOrEqual(1_000);
  });

  it('past 900 writes scene pushes stop; the count stays under 1,000', async () => {
    const w = world();
    await w.edge.open(input());
    const cid = JSON.parse(w.text(recordKey(tokenHash(TOKEN))) as string).cid;
    // 900 is the last scene write allowed; past it no scene push goes out.
    writeStoreFile(home, 'usage.json', JSON.stringify({ day: utcDay(T0), writes: 900 }));
    const before = w.text(copyKey(cid));
    now = T0 + 61_000;
    await changeBoardThroughOwnerRoute();
    for (let t = now, end = now + 40 * 60_000; t <= end; t += 5_000) { now = t; await w.edge.tick(); }
    expect(w.text(copyKey(cid))).toBe(before);
    expect(usageToday(home, now).writes).toBe(900);
    expect(w.edge.status('sh1')?.state).toBe('budget');
  });

  it('a board that is gone closes the share once (board_gone)', async () => {
    const w = world();
    await w.edge.open(input());
    rmSync(resolveWhiteboardPath(ctx, slug).file);
    now += 5_000; await w.edge.tick();
    now += 5_000; await w.edge.tick();
    expect(goneCalls).toBe(1);
    await w.edge.revoke('sh1');
    expect(w.kv.has(recordKey(tokenHash(TOKEN)))).toBe(false);
  });

  it('a board deleted while the daily limit is spent still closes its share (review r2)', async () => {
    const w = world();
    await w.edge.open(input());
    now = T0 + 61_000;
    const { file } = resolveWhiteboardPath(ctx, slug);
    writeFileSync(file, readFileSync(file, 'utf8').replace('Lansman Panosu', 'Lansman Panosu 2'));
    w.cf.state.down = 1027;
    for (let t = now, end = now + 20_000; t <= end; t += 5_000) { now = t; await w.edge.tick(); }
    expect(w.edge.exhausted()).toBe(true);
    rmSync(file);
    now += 5_000; await w.edge.tick();
    expect(goneCalls).toBe(1);
  });
});

describe('revocation (D15, G8; criterion 9)', () => {
  it('the record delete goes first, then the copy and its index', async () => {
    const w = world();
    await w.edge.open(input());
    const cid = JSON.parse(w.text(recordKey(tokenHash(TOKEN))) as string).cid;
    w.cf.state.calls.length = 0;
    await w.edge.revoke('sh1');
    const first = w.cf.state.calls[0];
    expect(first.method).toBe('DELETE');
    expect(decodeURIComponent(first.path)).toContain(recordKey(tokenHash(TOKEN)));
    for (const k of [recordKey(tokenHash(TOKEN)), copyKey(cid), filesKey(cid)]) expect(w.kv.has(k)).toBe(false);
    // Images are content-addressed and may serve another copy: never deleted at close.
    expect([...w.kv.keys()].some((k) => k.startsWith('i:'))).toBe(true);
    expect(w.edge.pendingRevokes()).toEqual([]);
  });

  it('a close while Cloudflare is unreachable stays pending, then deletes and the line goes', async () => {
    const w = world();
    await w.edge.open(input());
    w.cf.state.down = 'network';
    await w.edge.revoke('sh1');
    expect(w.edge.pendingRevokes()).toEqual([{ board: 'Lansman Panosu', since: T0 }]);
    expect(w.kv.has(recordKey(tokenHash(TOKEN)))).toBe(true);
    now += 5_000; await w.edge.tick();
    expect(w.edge.pendingRevokes()).toHaveLength(1);
    w.cf.state.down = undefined;
    for (let i = 0; i < 20 && w.edge.pendingRevokes().length; i++) { now += 10_000; await w.edge.tick(); }
    expect(w.edge.pendingRevokes()).toEqual([]);
    expect(w.kv.has(recordKey(tokenHash(TOKEN)))).toBe(false);
  });

  it('shutdown sends ONE bulk delete of this process\'s records, waited for at most 1 s', async () => {
    const w = world();
    await w.edge.open(input());
    await w.edge.open(input({ shareId: 'sh2', token: `${TOKEN}x` }));
    const hung = world();
    void hung;
    const calls: string[] = [];
    w.edge.configure({
      api: (t) => new CfApi(t, {
        base: 'https://api.cloudflare.com/client/v4',
        fetchImpl: (async (u: string, init: RequestInit) => {
          calls.push(`${init.method} ${new URL(u).pathname} ${String(init.body ?? '')}`);
          return new Promise<Response>(() => {});
        }) as typeof fetch,
      }),
    });
    const started = Date.now();
    await w.edge.shutdown(200);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/bulk/delete');
    expect(calls[0]).toContain(recordKey(tokenHash(TOKEN)));
    expect(calls[0]).toContain(recordKey(tokenHash(`${TOKEN}x`)));
  });
});

describe('boot reconcile and ownership (D5)', () => {
  it("deletes this install's orphans, records first; a live peer's keys and another install's stay", async () => {
    const w = world();
    const inst = installId(home);
    const put = (key: string, meta: KeyMeta): void => { w.kv.set(key, { value: new TextEncoder().encode('{}'), metadata: meta }); };
    put('t:dead', { inst, pid: 999_999, boot: 'x'.repeat(32) });
    put('s:dead', { inst, pid: 999_999, boot: 'x'.repeat(32) });
    put('f:dead', { inst, pid: 999_999, boot: 'x'.repeat(32) });
    put('t:peer', { inst, pid: 4242, boot: 'y'.repeat(32) });
    put('s:peer', { inst, pid: 4242, boot: 'y'.repeat(32) });
    put('t:other', { inst: 'f'.repeat(32), pid: 999_999, boot: 'z'.repeat(32) });
    put('t:reused', { inst, pid: 5000, boot: 'q'.repeat(32) });
    put('t:mine', { inst, pid: 5000, boot: 'b'.repeat(32) });
    w.cf.state.calls.length = 0;
    expect(await w.edge.reconcile()).toBe(2);
    expect([...w.kv.keys()].sort()).toEqual(['s:peer', 't:mine', 't:other', 't:peer']);
    const bulk = w.cf.state.calls.filter((c) => c.path.endsWith('/bulk/delete'));
    expect(bulk.length).toBe(2);
  });

  it('a restarted tunnel\'s origin and nonce go into the record (D20, 1 write)', async () => {
    const w = world();
    await w.edge.open(input());
    const before = usageToday(home, now).writes;
    await w.edge.setOrigin('sh1', 'https://new-origin-2.trycloudflare.com', 'm'.repeat(32));
    const rec = JSON.parse(w.text(recordKey(tokenHash(TOKEN))) as string);
    expect(rec.origin).toBe('https://new-origin-2.trycloudflare.com');
    expect(rec.probeNonce).toBe('m'.repeat(32));
    expect(usageToday(home, now).writes).toBe(before + 1);
  });

  it('an origin change while a record put is in flight is written next, never lost', async () => {
    const w = world();
    await w.edge.open(input());
    const recPath = `/values/${encodeURIComponent(recordKey(tokenHash(TOKEN)))}`;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let held = false;
    w.edge.configure({
      credentials: () => w.creds,
      api: (t) => new CfApi(t, {
        base: 'https://api.cloudflare.com/client/v4',
        fetchImpl: (async (u: string, init: RequestInit) => {
          if (!held && init.method === 'PUT' && u.includes(recPath)) { held = true; await gate; }
          return w.cf.fetch(u, init);
        }) as typeof fetch,
      }),
    });
    const first = w.edge.setOrigin('sh1', 'https://origin-a.trycloudflare.com', 'a'.repeat(32));
    await waitFor(() => held);
    await w.edge.setOrigin('sh1', 'https://origin-b.trycloudflare.com', 'b'.repeat(32));
    release();
    await first;
    expect(JSON.parse(w.text(recordKey(tokenHash(TOKEN))) as string).origin).toBe('https://origin-a.trycloudflare.com');
    now += 5_000;
    await w.edge.tick();
    const rec = JSON.parse(w.text(recordKey(tokenHash(TOKEN))) as string);
    expect(rec.origin).toBe('https://origin-b.trycloudflare.com');
    expect(rec.probeNonce).toBe('b'.repeat(32));
  });

  it('an outage counts no writes, its retries back off, and the copy catches up after it', async () => {
    const w = world();
    await w.edge.open(input());
    const cid = JSON.parse(w.text(recordKey(tokenHash(TOKEN))) as string).cid;
    const afterOpen = usageToday(home, now).writes;
    w.cf.state.down = 'network';
    await w.edge.setOrigin('sh1', 'https://origin-c.trycloudflare.com', 'c'.repeat(32));
    await mutateWhiteboard(ctx, slug, (b) => { b.elements.push(el('during-outage', {})); });
    w.cf.state.calls.length = 0;
    for (let t = now, end = now + 30 * 60_000; t <= end; t += 5_000) { now = t; await w.edge.tick(); }
    // 360 ticks in 30 minutes; the doubling backoff (5 s up to 5 min) keeps the tries to a handful.
    expect(w.cf.state.calls.length).toBeLessThan(20);
    expect(usageToday(home, now).writes).toBe(afterOpen);
    expect(w.edge.status('sh1')).toMatchObject({ state: 'error', error: 'cloudflare_unreachable' });
    w.cf.state.down = undefined;
    for (let t = now, end = now + 6 * 60_000; t <= end; t += 5_000) { now = t; await w.edge.tick(); }
    expect(JSON.parse(w.text(recordKey(tokenHash(TOKEN))) as string).origin).toBe('https://origin-c.trycloudflare.com');
    expect(JSON.parse(w.text(copyKey(cid)) as string).elements.some((e: { id: string }) => e.id === 'during-outage')).toBe(true);
    expect(w.edge.status('sh1')).toMatchObject({ state: 'ok' });
  });

  it('a failed first publish hands its writes back', async () => {
    const w = world({ down: 503 });
    await w.edge.open(input());
    expect(usageToday(home, now).writes).toBe(0);
  });
});

// ─── the registry with a fake keeper ────────────────────────────────────────

interface FakeEdge extends ShareEdge {
  log: string[];
  openOk: boolean | 'hang';
  served: Set<string>;
  child?: () => string;
}

function fakeEdge(w: FakeWorld): FakeEdge {
  const e: FakeEdge = {
    log: [], openOk: true, served: new Set(),
    connected: () => true,
    exhausted: () => false,
    async open(i) {
      e.log.push(`open ${i.shareId} ${i.origin}`);
      if (e.openOk === 'hang') await new Promise(() => {});
      if (e.openOk) { e.served.add(i.shareId); return { ok: true }; }
      return { ok: false, error: 'cloudflare_unreachable' };
    },
    async revoke(id) { e.log.push(`revoke ${id} children-alive=${w.children.filter((c) => c.alive).length}`); e.served.delete(id); },
    async setOrigin(id, origin, nonce) { e.log.push(`origin ${id} ${origin} ${nonce}`); },
    status: (id): PublicShareCopy | null => (e.served.has(id) ? { on: true, state: 'ok', savedAt: T0 } : null),
    serving: (id) => e.served.has(id),
    fixedLink: (token) => `https://dreamcontext-share.mehmet.workers.dev/k/${token}`,
    async shutdown() { e.log.push(`shutdown children-alive=${w.children.filter((c) => c.alive).length}`); },
  };
  return e;
}

describe('the registry with the copy (D7, D13, D14, D15, D20; criteria 1, 9, 11, 12, 13)', () => {
  let w: FakeWorld;
  let edge: FakeEdge;
  beforeEach(() => {
    w = fakeWorld();
    edge = fakeEdge(w);
    configureSharesForTests({ edge });
    registerShareKind('board', {
      resolve: ({ vault, slug: s }) => ({ name: `Pano ${s}`, key: `board:${vault}:${s}`, copy: { root: '/nowhere', slug: s } }),
      serve: (_s, req, res) => { req.resume(); res.writeHead(200); res.end('ok'); },
    });
  });
  afterEach(async () => { await closeAllShares('shutdown'); configureSharesForTests(null); });

  const open = async (patch: Record<string, unknown> = {}) => {
    const { share } = openShare({ kind: 'board', vault: 'v', slug: `b${Math.random().toString(36).slice(2, 8)}`, ...patch });
    await waitFor(() => share.state === 'open' || share.state === 'broken', 3000, 'open');
    return share;
  };

  it('a copy-backed board holds no caffeinate and hands out the fixed link', async () => {
    const s = await open();
    expect(s.state).toBe('open');
    expect(w.caffeinates).toHaveLength(0);
    expect(revealShare(s.id)?.link).toBe(`https://dreamcontext-share.mehmet.workers.dev/k/${s.token}`);
    expect(publicShare(s).copy).toEqual({ on: true, state: 'ok', savedAt: T0 });
  });

  it('copy off, or a failed first publish, is today\'s share: quick link and caffeinate, the reason on the row', async () => {
    const off = await open({ copy: false });
    expect(publicShare(off).copy).toEqual({ on: false, state: 'off' });
    expect(revealShare(off.id)?.link).toBe(`${off.origin}/k/${off.token}`);
    edge.openOk = false;
    const failed = await open();
    expect(failed.state).toBe('open');
    expect(publicShare(failed).copy).toEqual({ on: true, state: 'fallback', error: 'cloudflare_unreachable' });
    expect(revealShare(failed.id)?.link).toBe(`${failed.origin}/k/${failed.token}`);
    expect(w.caffeinates.length).toBeGreaterThanOrEqual(1);
  });

  it('without a connection a board share is exactly today\'s', async () => {
    configureSharesForTests({ edge: null });
    const s = await open();
    expect(publicShare(s).copy).toEqual({ on: false, state: 'off' });
    expect(w.caffeinates.length).toBeGreaterThanOrEqual(1);
  });

  it("every close sends the record delete at step 1, before the grace", async () => {
    const s = await open();
    await closeShare(s.id, 'owner');
    expect(s.state).toBe('closing');
    expect(edge.log.some((l) => l.startsWith(`revoke ${s.id}`))).toBe(true);
  });

  it('shutdown sends the bulk delete before any child is killed', async () => {
    await open();
    await open();
    await closeAllShares('shutdown');
    const sd = edge.log.find((l) => l.startsWith('shutdown'));
    expect(sd).toBe('shutdown children-alive=2');
  });

  it('a tunnel that exits is restarted with a new origin and nonce; past 5 in 10 minutes it closes broken and revokes', async () => {
    const s = await open();
    const firstNonce = s.nonce;
    w.children[0].die();
    await waitFor(() => edge.log.some((l) => l.startsWith('origin')), 3000, 'restart');
    expect(s.state).toBe('open');
    expect(w.children).toHaveLength(2);
    expect(s.nonce).not.toBe(firstNonce);
    expect(edge.log.find((l) => l.startsWith('origin'))).toBe(`origin ${s.id} ${s.origin} ${s.nonce}`);
    for (let i = 1; i < 5; i++) {
      w.children[i].die();
      await waitFor(() => w.children.length === i + 2, 3000, `restart ${i}`);
    }
    w.children[5].die();
    await waitFor(() => s.state === 'broken', 3000, 'broken');
    expect(edge.log.some((l) => l.startsWith(`revoke ${s.id}`))).toBe(true);
  });
});
