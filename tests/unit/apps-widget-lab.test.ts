/**
 * Insight widgets (insight-widget W1): the headline per render (value, change, parts, freshness,
 * refresh tone), the sizes per render, the fallback doc, the store's insight source (one per
 * project and insight, removed by key, a misplaced entry dropped), the board item (visible, gone,
 * hidden without a name), the gallery's projects, the add and remove routes, the Home Screen
 * answer (G6) and install, the sync driver (only on, visible, automatic insights; never forced),
 * and the Lab route sharing `autoSyncSlugs`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { addVault, listVaults } from '../../src/lib/vaults.js';
import { createInsight, readCache, writeCache } from '../../src/lib/lab/store.js';
import { syncAll } from '../../src/lib/lab/sync.js';
import { readFrontmatter, writeFrontmatter } from '../../src/lib/frontmatter.js';
import type { InsightCache, InsightManifest } from '../../src/lib/lab/types.js';
import { insightFallbackDoc, insightHeadline, labWidgetSizes, refreshTone } from '../../src/lib/lab/widget-headline.js';
import { autoSyncSlugs } from '../../src/lib/lab/auto-sync.js';
import {
  dcSourceKey, LAB_WIDGET_ID, labKeyOf, labSourceKey, placeDcWidget, readWidgetStore, THREADS_SOURCE, setWidgetSize, unplaceByKey, widgetStorePath,
} from '../../src/lib/apps/widget/store.js';
import { DEVICE_COOKIE, HandsfreeAuth, setMacHandsfreeAuthForTests } from '../../src/server/handsfree-auth.js';
import { markPhoneSocket } from '../../src/server/phone-origin.js';
import {
  handleDcInstall, handleDcToggle, handleWidgetBoardGet, handleWidgetBoardOrder, handleWidgetBoardSize, handleWidgetGalleryGet, labWidgetTick, phoneWidgetRows, readLabHeadline, setBoardDepsForTests,
} from '../../src/server/apps/widget-board.js';
import { emptySuperState } from '../../src/lib/super/types.js';

// ─── The headline (pure) ────────────────────────────────────────────────────

const NOW = Date.parse('2026-12-12T12:00:00Z');
const H = 60 * 60_000;

function manifest(over: Partial<InsightManifest> = {}): InsightManifest {
  return {
    slug: 'wau', title: 'Haftalık Aktif Öğretmen (WAU)', description: null, category: 'Growth', group: null, render: 'line',
    size: null, width: null, height: null, source: { adapter: 'script', file: 'scripts/wau.mjs' }, refresh: { ttl_minutes: 1440 },
    tweaks: [], tweaks_from: null, binding: null, credentials_used: [], unit: 'öğretmen', path: '/x/wau.md', body: '', ...over,
  };
}

function cache(over: Partial<InsightCache> = {}): InsightCache {
  return {
    slug: 'wau', fetchedAt: new Date(NOW - H).toISOString(), tweaks: {}, granularity: 'weekly', unit: 'öğretmen',
    series: [{ name: 'wau', points: Array.from({ length: 30 }, (_, i) => ({ t: `2026-W${i + 10}`, v: 100 + i })) }],
    latest: null, error: null, errorAt: null, scriptHash: null, ...over,
  };
}

describe('insightHeadline (IW-AC1)', () => {
  it('value = latest ?? last point, the change from the previous point, ≤24 points, the granularity', () => {
    const h = insightHeadline(manifest(), cache(), NOW - H, 1440, NOW);
    expect(h.value).toBe(129);
    expect(h.prev).toBe(128);
    expect(h.points).toHaveLength(24);
    expect(h.points[23]).toBe(129);
    expect(h.granularity).toBe('weekly');
    expect(h.unit).toBe('öğretmen');
    expect(h.freshness).toBe('fresh');
    expect(h.ageMin).toBe(60);
    expect(insightHeadline(manifest(), cache({ latest: 7 }), NOW - H, 1440, NOW).value).toBe(7);
  });

  it('stale at the TTL, an unchanged probe (a newer confirmation) keeps an old fetch fresh, never without a fetch', () => {
    const old = cache({ fetchedAt: new Date(NOW - 30 * H).toISOString() });
    expect(insightHeadline(manifest(), old, NOW - 30 * H, 1440, NOW).freshness).toBe('stale');
    expect(insightHeadline(manifest(), old, NOW - H, 1440, NOW).freshness).toBe('fresh');
    const never = insightHeadline(manifest(), null, Number.NaN, 1440, NOW);
    expect(never.freshness).toBe('never');
    expect(never.value).toBeNull();
    expect(never.ageMin).toBeNull();
    expect(never.lastOkAt).toBeNull();
  });

  it('failing keeps the last value and the "son veri" date, and never carries the error text', () => {
    const c = cache({ error: 'HTTP 401 token sk_live_abc at https://api.paddle.com', errorAt: new Date(NOW - 10 * 60_000).toISOString() });
    const h = insightHeadline(manifest(), c, NOW - H, 1440, NOW);
    expect(h.failing).toBe(true);
    expect(h.value).toBe(129);
    expect(h.lastOkAt).toBe(c.fetchedAt);
    expect(JSON.stringify(h)).not.toMatch(/401|sk_live|paddle|scripts\//);
    // An error older than the last good fetch is past.
    expect(insightHeadline(manifest(), cache({ error: 'x', errorAt: new Date(NOW - 5 * H).toISOString() }), NOW - H, 1440, NOW).failing).toBe(false);
  });

  it('manual and the refresh tone (D12)', () => {
    const m = manifest({ refresh: { ttl_minutes: 60, auto: false } });
    const stale = insightHeadline(m, cache({ fetchedAt: new Date(NOW - 5 * H).toISOString() }), NOW - 5 * H, 60, NOW);
    expect(stale.manual).toBe(true);
    expect(refreshTone(stale)).toBe('quiet');
    expect(refreshTone({ ...stale, failing: true })).toBe('warn');
    expect(refreshTone({ ...stale, manual: false })).toBe('warn');
    expect(refreshTone({ failing: false, freshness: 'never', manual: false })).toBe('warn');
    expect(refreshTone({ failing: false, freshness: 'fresh', manual: false })).toBe('quiet');
  });

  it('parts: ≤5 series with shares for a chart render, ≤9 funnel steps with the top step as the value', () => {
    const series = Array.from({ length: 7 }, (_, i) => ({ name: `s${i}`, points: [{ t: '2026-12-01', v: 10 }] }));
    const pie = insightHeadline(manifest({ render: 'pie' }), cache({ series }), NOW, 1440, NOW);
    expect(pie.parts).toHaveLength(5);
    expect(pie.parts![0]).toEqual({ label: 's0', value: 10, share: 0.2 });
    const steps = Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, label: `Step ${i}`, users: 1000 - i * 50, ...(i === 0 ? { prev: 900 } : {}) }));
    const c = cache({ funnel: { set: { kind: 'funnel-set/v1', dimensions: [], funnels: [{ id: 'f', name: 'F', meta: {}, metrics: {}, steps }] }, notices: [], range: { fromISO: '', toISO: '' } } });
    const f = insightHeadline(manifest({ render: 'funnel' }), c, NOW, 1440, NOW);
    expect(f.value).toBe(1000);
    expect(f.prev).toBe(900);
    expect(f.parts).toHaveLength(9);
    expect(f.parts![8]).toEqual({ label: 'Step 8', value: 600, share: 0.6 });
    expect(insightHeadline(manifest({ render: 'line' }), cache({ series }), NOW, 1440, NOW).parts).toBeUndefined();
  });

  it('sizes by render, and a fallback doc inside the limits without source or error text', () => {
    expect(labWidgetSizes('line')).toEqual(['small', 'medium', 'large']);
    expect(labWidgetSizes('funnel')).toEqual(['small', 'medium', 'large']);
    expect(labWidgetSizes('table')).toEqual(['small', 'medium']);
    expect(labWidgetSizes('app')).toEqual(['small', 'medium']);
    const h = insightHeadline(manifest(), cache({ error: 'secret-token', errorAt: new Date(NOW).toISOString() }), NOW - H, 1440, NOW);
    const doc = insightFallbackDoc(h);
    expect(doc.big?.value).toBe('129');
    expect(doc.big?.sub).toBe('▲ 1 geçen hafta');
    expect(doc.blocks?.[0]).toMatchObject({ type: 'spark' });
    expect(JSON.stringify(doc)).not.toMatch(/secret|scripts/);
    // Fewer than 7 points: no spark.
    const few = insightHeadline(manifest(), cache({ series: [{ name: 'a', points: [{ t: '1', v: 1 }, { t: '2', v: 2 }] }] }), NOW, 1440, NOW);
    expect(insightFallbackDoc(few).blocks).toBeUndefined();
  });
});

// ─── Store, board, routes, G6, tick ─────────────────────────────────────────

let home: string;
let alpha: string;
let beta: string;
let exposed: Set<string>;
let fixed: boolean;
let clock: number;
let synced: Array<{ cr: string; slugs: string[] }>;
let auth: HandsfreeAuth;

/** An insight added through the one dc-source path (the store's `placeDcWidget`). */
const placeLab = (vault: string, slug: string, size: 'small' | 'medium' | 'large') =>
  ({ key: labSourceKey(vault, slug), entry: placeDcWidget(home, { lab: { vault, slug } }, LAB_WIDGET_ID, size) });
let keptCookie: string;

const prevDesktop = process.env.DREAMCONTEXT_DESKTOP;
beforeAll(() => { process.env.DREAMCONTEXT_DESKTOP = '1'; });
afterAll(() => { if (prevDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = prevDesktop; });

function vault(name: string): string {
  const p = join(home, 'projects', name);
  mkdirSync(join(p, '_dream_context', 'state'), { recursive: true });
  mkdirSync(join(p, '_dream_context', 'core'), { recursive: true });
  addVault(name, p, home);
  return p;
}
const ctx = (v: string) => join(v, '_dream_context');

function insight(v: string, slug: string, title: string, o: { auto?: false; render?: 'line' | 'table'; cache?: Partial<InsightCache> | null } = {}): void {
  createInsight(ctx(v), { slug, title, render: o.render ?? 'line', unit: '$' });
  if (o.auto === false) {
    const path = join(ctx(v), 'lab', 'insights', `${slug}.md`);
    const { data, content } = readFrontmatter(path);
    writeFrontmatter(path, { ...data, refresh: { ...(data.refresh as object), auto: false } }, content);
  }
  if (o.cache !== null) writeCache(ctx(v), slug, cache({ slug, fetchedAt: new Date(clock - H).toISOString(), ...(o.cache ?? {}) }));
}

type Who = 'desktop' | 'kept' | 'cross';
function req(who: Who, method: string, body?: unknown): IncomingMessage {
  const s = new PassThrough() as unknown as IncomingMessage & PassThrough;
  const socket: Record<string, unknown> = { remoteAddress: '127.0.0.1' };
  const headers: Record<string, string> = { host: '127.0.0.1:4173' };
  if (who === 'kept') { markPhoneSocket(socket); headers.host = 'phone.example.dreamcontext.app'; headers.cookie = keptCookie; }
  if (who === 'cross') { headers.origin = 'https://evil.example'; headers['sec-fetch-site'] = 'cross-site'; }
  Object.assign(s, { method, url: '/api/widgets/dc', headers, socket });
  (s as PassThrough).end(body === undefined ? undefined : JSON.stringify(body));
  return s;
}
interface Out { status: number; body: Record<string, unknown>; text: string }
function resOf(): ServerResponse & { done: Promise<Out> } {
  let resolve!: (o: Out) => void;
  const done = new Promise<Out>((r) => { resolve = r; });
  const headers: Record<string, unknown> = {};
  const r = {
    statusCode: 200, headersSent: false,
    setHeader: (k: string, v: unknown) => { headers[k.toLowerCase()] = v; },
    getHeader: (k: string) => headers[k.toLowerCase()],
    writeHead(status: number, h?: Record<string, unknown>) { this.statusCode = status; Object.assign(headers, h ?? {}); return this; },
    end(text?: string) { this.headersSent = true; const t = String(text ?? ''); let b: Record<string, unknown> = {}; try { b = JSON.parse(t); } catch { /* html */ } resolve({ status: this.statusCode, body: b, text: t }); },
    destroy() {},
    done,
  };
  return r as unknown as ServerResponse & { done: Promise<Out> };
}
async function call(h: (q: IncomingMessage, s: ServerResponse) => Promise<void>, who: Who, method = 'GET', body?: unknown): Promise<Out> {
  const r = resOf();
  await h(req(who, method, body), r);
  return r.done;
}
async function rows(path: string, key?: string): Promise<Out> {
  const q = new PassThrough() as unknown as IncomingMessage & PassThrough;
  const headers: Record<string, string> = { host: 'phone.example.dreamcontext.app', 'cf-connecting-ip': '203.0.113.7' };
  if (key) headers.authorization = `Bearer ${key}`;
  Object.assign(q, { method: 'GET', url: path, headers, socket: {} });
  (q as PassThrough).end();
  const r = resOf();
  expect(phoneWidgetRows(q, r, path.split('?')[0])).toBe(true);
  return r.done;
}

interface LabItem { key: string; id: string; vault: string; size: string; sizes: string[]; title: string; lab: { slug?: string; title?: string; headline?: { value: number } | null; gone?: boolean; hidden?: boolean } }
const labItems = (o: Out) => (o.body.items as LabItem[]).filter((i) => i.lab);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-labw-'));
  clock = NOW;
  alpha = vault('alpha');
  beta = vault('beta');
  exposed = new Set(['alpha', 'beta']);
  fixed = true;
  synced = [];
  mkdirSync(join(home, 'mac'), { recursive: true });
  auth = new HandsfreeAuth({ dir: join(home, 'mac') });
  keptCookie = `${DEVICE_COOKIE}=${auth.store.createDevice('iPhone · Safari', { kept: true })}`;
  setMacHandsfreeAuthForTests(auth);
  setBoardDepsForTests({
    home: () => home,
    apps: () => [],
    vaults: () => listVaults(home),
    exposed: (n) => exposed.has(n),
    fixedHost: () => fixed,
    phoneOrigin: () => 'https://phone.example.dreamcontext.app',
    readSuper: async () => ({ ...emptySuperState(), session: null, enabled: false }) as never,
    superMtime: () => 1,
    appFace: () => ({ fetchedAt: null, doc: null, error: null, image: null }),
    now: () => clock,
    labSync: (cr, slugs) => { synced.push({ cr, slugs }); },
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  setBoardDepsForTests(null);
  setMacHandsfreeAuthForTests(null);
  rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('the insight source in the store (IW-AC2)', () => {
  it('one per (project, insight), on top at M, resized within its sizes, removed by key; the same slug in two vaults = two sources', () => {
    const a = placeLab(alpha, 'mrr', 'medium');
    const b = placeLab(beta, 'mrr', 'medium');
    expect(a.key).toBe(labSourceKey(alpha, 'mrr'));
    expect(a.key).not.toBe(b.key);
    expect(a.key).not.toBe(dcSourceKey(alpha));
    const store = readWidgetStore(home);
    expect(store[a.key].dc).toMatchObject({ lab: { slug: 'mrr' } });
    expect(store[b.key].widgets!.insight.order!).toBeLessThan(store[a.key].widgets!.insight.order!);
    expect(store[a.key].widgets!.insight.size).toBe('medium');
    expect(setWidgetSize(home, a.key, 'insight', 'large', ['small', 'medium'])).toBe(false);
    expect(setWidgetSize(home, a.key, 'insight', 'large', ['small', 'medium', 'large'])).toBe(true);
    // Placing it again moves nothing.
    placeLab(alpha, 'mrr', 'small');
    expect(readWidgetStore(home)[a.key].widgets!.insight.size).toBe('large');
    expect(unplaceByKey(home, a.key, 'insight')).toBe(true);
    expect(readWidgetStore(home)[a.key]).toBeUndefined();
    expect(unplaceByKey(home, a.key, 'insight')).toBe(false);
  });

  it('the reader drops an insight scope under another key or with an unsafe slug (as it does a Threads or vault scope)', () => {
    const { key } = placeLab(alpha, 'mrr', 'medium');
    const raw = JSON.parse(readFileSync(widgetStorePath(home), 'utf-8'));
    const entry = raw[key];
    raw['0123456789abcdef'] = entry;
    const unsafeKey = labKeyOf(entry.dc.lab.vault, '../x');
    raw[unsafeKey] = { ...entry, dc: { lab: { vault: entry.dc.lab.vault, slug: '../x' } } };
    writeFileSync(widgetStorePath(home), JSON.stringify(raw));
    const store = readWidgetStore(home);
    expect(store[key].dc).toMatchObject({ lab: { slug: 'mrr' } });
    expect(store['0123456789abcdef'].dc).toBeUndefined();
    expect(store[unsafeKey].dc).toBeUndefined();
    // Two scopes in one entry are no scope at all.
    raw[key] = { ...entry, dc: { ...entry.dc, scope: 'threads' } };
    writeFileSync(widgetStorePath(home), JSON.stringify(raw));
    expect(readWidgetStore(home)[key].dc).toBeUndefined();
    expect(() => placeLab(alpha, 'Bad Slug', 'small')).toThrow();
  });
});

describe('board, gallery and routes (IW-AC2, IW-AC3, IW-AC4)', () => {
  it('add by project + slug puts it on top at M; the board item carries the headline and the render sizes', async () => {
    insight(alpha, 'mrr', 'MRR (Paddle)');
    insight(alpha, 'tbl', 'Tablo', { render: 'table' });
    expect((await call(handleDcToggle, 'kept', 'POST', { lab: { vault: 'alpha', slug: 'mrr' }, on: true })).status).toBe(200);
    const out = await call(handleDcToggle, 'desktop', 'POST', { lab: { vault: 'alpha', slug: 'tbl' }, on: true });
    const items = labItems(out);
    expect(items.map((i) => `${i.vault}/${i.lab.slug}/${i.size}`)).toEqual(['alpha/tbl/medium', 'alpha/mrr/medium']);
    expect(items[0].sizes).toEqual(['small', 'medium']);
    expect(items[1].sizes).toEqual(['small', 'medium', 'large']);
    expect(items[1].lab.headline?.value).toBe(129);
    expect(items[1].title).toBe('MRR (Paddle)');
    // Size re-checked against the render.
    expect((await call(handleWidgetBoardSize, 'desktop', 'POST', { key: items[0].key, id: 'insight', size: 'large' })).status).toBe(400);
    expect((await call(handleWidgetBoardSize, 'desktop', 'POST', { key: items[1].key, id: 'insight', size: 'large' })).status).toBe(200);
  });

  it('add refuses an unexposed project and a missing slug, writing nothing; a cross-site page is refused', async () => {
    insight(beta, 'mrr', 'MRR');
    exposed.delete('beta');
    expect((await call(handleDcToggle, 'kept', 'POST', { lab: { vault: 'beta', slug: 'mrr' }, on: true })).status).toBe(403);
    expect((await call(handleDcToggle, 'kept', 'POST', { lab: { vault: 'alpha', slug: 'nope' }, on: true })).status).toBe(404);
    expect((await call(handleDcToggle, 'kept', 'POST', { lab: { vault: 'alpha', slug: '../x' }, on: true })).status).toBe(400);
    expect((await call(handleDcToggle, 'cross', 'POST', { lab: { vault: 'alpha', slug: 'mrr' }, on: true })).status).toBe(403);
    expect(readWidgetStore(home)).toEqual({});
  });

  it('a deleted insight is a gone card, a hidden project a nameless card; both are removed by key', async () => {
    insight(alpha, 'gone', 'Gone');
    insight(beta, 'secret', 'Revenue secret');
    await call(handleDcToggle, 'desktop', 'POST', { lab: { vault: 'alpha', slug: 'gone' }, on: true });
    await call(handleDcToggle, 'desktop', 'POST', { lab: { vault: 'beta', slug: 'secret' }, on: true });
    rmSync(join(ctx(alpha), 'lab', 'insights', 'gone.md'));
    exposed.delete('beta');
    const board = await call(handleWidgetBoardGet, 'kept');
    const [hidden, gone] = labItems(board);
    expect(hidden.lab).toEqual({ hidden: true });
    expect(hidden.vault).toBe('');
    expect(board.text).not.toMatch(/beta|secret|Revenue/);
    expect(gone.lab).toMatchObject({ slug: 'gone', gone: true, headline: null });
    for (const it of [hidden, gone]) {
      const out = await call(handleDcToggle, 'kept', 'POST', { key: it.key, id: 'insight', on: false });
      expect(out.status).toBe(200);
    }
    // Only the insight sources leave; the Threads widget the board seeded once stays.
    expect(Object.values(readWidgetStore(home)).filter((e) => e.dc && 'lab' in e.dc)).toEqual([]);
    expect(Object.values(readWidgetStore(home)).map((e) => e.dc)).toEqual([{ scope: 'threads' }]);
    // A key not on this board is refused.
    expect((await call(handleDcToggle, 'kept', 'POST', { key: '0123456789abcdef', id: 'insight', on: false })).status).toBe(403);
  });

  it('gallery: insightProjects = visible projects with ≥1 insight and their count', async () => {
    insight(alpha, 'a1', 'A1');
    insight(alpha, 'a2', 'A2');
    insight(beta, 'b1', 'B1');
    vault('empty');
    exposed.add('empty');
    expect((await call(handleWidgetGalleryGet, 'kept')).body.insightProjects).toEqual([{ vault: 'alpha', count: 2 }, { vault: 'beta', count: 1 }]);
    exposed.delete('beta');
    expect((await call(handleWidgetGalleryGet, 'kept')).body.insightProjects).toEqual([{ vault: 'alpha', count: 2 }]);
  });
});

describe('the Home Screen copy (IW-AC3, G6)', () => {
  async function installed(slug = 'mrr'): Promise<{ key: string; source: string }> {
    await call(handleDcToggle, 'desktop', 'POST', { lab: { vault: 'alpha', slug }, on: true });
    const r = await call(handleDcInstall, 'kept', 'POST', { lab: { vault: 'alpha', slug } });
    expect(r.status).toBe(200);
    const t = String(r.body.url).split('t=')[1];
    const page = await rows(`/__widget/install?t=${t}`);
    expect(page.status).toBe(200);
    const key = /"key":"([A-Za-z0-9_-]{43})"/.exec(page.text.replace(/&quot;/g, '"'))?.[1];
    expect(key).toBeTruthy();
    // One use.
    expect((await rows(`/__widget/install?t=${t}`)).status).toBe(410);
    return { key: key!, source: labSourceKey(alpha, slug) };
  }

  it('answers insight.json and summary.json with headline, ref (the source key) and the fallback doc only', async () => {
    insight(alpha, 'mrr', 'MRR (Paddle)', { cache: { error: 'HTTP 500 at https://api.paddle.com?token=sk_live', errorAt: new Date(clock).toISOString() } });
    const { key, source } = await installed();
    const a = await rows('/__widget/insight.json', key);
    expect(a.status).toBe(200);
    expect(Object.keys(a.body).sort()).toEqual(['app', 'doc', 'every', 'fetchedAt', 'headline', 'ref', 'v', 'widget']);
    expect(a.body.ref).toBe(source);
    expect(a.text).not.toContain(key);
    expect(a.text).not.toMatch(/sk_live|paddle\.com|scripts\//);
    expect((a.body.headline as { failing: boolean }).failing).toBe(true);
    expect((a.body.app as { name: string }).name).toBe('alpha');
    expect((await rows('/__widget/summary.json', key)).status).toBe(200);
  });

  it('every other mix is the identical 404: a Super id, a hidden vault, a removed widget, a temporary host, a deleted insight', async () => {
    insight(alpha, 'mrr', 'MRR');
    const { key, source } = await installed();
    const same = (o: Out) => { expect(o.status).toBe(404); expect(o.body).toEqual({ error: 'not_found' }); };
    same(await rows('/__widget/waiting.json', key));
    same(await rows('/__widget/now.json', key));
    fixed = false; same(await rows('/__widget/insight.json', key)); fixed = true;
    exposed.delete('alpha'); same(await rows('/__widget/insight.json', key)); exposed.add('alpha');
    rmSync(join(ctx(alpha), 'lab', 'insights', 'mrr.md'));
    same(await rows('/__widget/insight.json', key));
    unplaceByKey(home, source, 'insight');
    same(await rows('/__widget/insight.json', key));
  });

  it('a vault key never answers insight.json; a lab ticket never mints a vault key', async () => {
    insight(alpha, 'mrr', 'MRR');
    await installed();
    // The vault source has no entry at all: its install is refused, nothing minted.
    expect((await call(handleDcInstall, 'kept', 'POST', { vault: 'alpha' })).status).toBe(409);
    expect(Object.values(readWidgetStore(home)).filter((e) => e.keySha256)).toHaveLength(1);
  });

  it('Threads and an insight side by side (one dc model): each key answers only its own source', async () => {
    insight(alpha, 'mrr', 'MRR');
    const lab = await installed();
    await call(handleDcToggle, 'kept', 'POST', { scope: 'threads', on: true });
    const th = await call(handleDcInstall, 'kept', 'POST', { scope: 'threads' });
    expect(th.status).toBe(200);
    const page = await rows(`/__widget/install?t=${String(th.body.url).split('t=')[1]}`);
    const threadsKey = /"key":"([A-Za-z0-9_-]{43})"/.exec(page.text.replace(/&quot;/g, '"'))![1];
    const same = (o: Out) => { expect(o.status).toBe(404); expect(o.body).toEqual({ error: 'not_found' }); };
    same(await rows('/__widget/threads.json', lab.key));
    same(await rows('/__widget/insight.json', threadsKey));
    expect((await rows('/__widget/insight.json', lab.key)).status).toBe(200);
    expect((await rows('/__widget/threads.json', threadsKey)).status).toBe(200);
    // A Threads ticket never mints an insight key, nor the other way round: two keys, two sources.
    const keyed = Object.entries(readWidgetStore(home)).filter(([, e]) => e.keySha256).map(([k]) => k).sort();
    expect(keyed).toEqual([lab.source, THREADS_SOURCE].sort());
  });
});

describe('every widget kind on one board (insight-widget on cut b)', () => {
  it('Threads, an insight and an App-free dc board: ordered, moved and resized in one list', async () => {
    insight(alpha, 'mrr', 'MRR (Paddle)');
    // The first board seeds Threads (medium, on top); then the insight goes on top of it.
    await call(handleWidgetBoardGet, 'kept');
    const added = await call(handleDcToggle, 'kept', 'POST', { lab: { vault: 'alpha', slug: 'mrr' }, on: true });
    const items = added.body.items as LabItem[];
    expect(items.map((i) => i.id)).toEqual(['insight', 'threads']);
    expect(items.map((i) => i.size)).toEqual(['medium', 'medium']);
    // Move Threads above the insight.
    const moved = await call(handleWidgetBoardOrder, 'kept', 'POST', { items: [...items].reverse().map((i) => ({ key: i.key, id: i.id })) });
    expect(moved.status).toBe(200);
    expect((moved.body.items as LabItem[]).map((i) => i.id)).toEqual(['threads', 'insight']);
    // Resize each within its own sizes.
    const ins = items.find((i) => i.id === 'insight')!;
    const thr = items.find((i) => i.id === 'threads')!;
    expect((await call(handleWidgetBoardSize, 'kept', 'POST', { key: ins.key, id: 'insight', size: 'small' })).status).toBe(200);
    const big = await call(handleWidgetBoardSize, 'kept', 'POST', { key: thr.key, id: 'threads', size: 'large' });
    expect((big.body.items as LabItem[]).map((i) => `${i.id}:${i.size}`)).toEqual(['threads:large', 'insight:small']);
    // Removing the insight leaves Threads alone, and the other way round.
    await call(handleDcToggle, 'kept', 'POST', { key: ins.key, id: 'insight', on: false });
    const left = await call(handleDcToggle, 'kept', 'POST', { scope: 'threads', on: false });
    expect(left.body.items).toEqual([]);
    expect(readWidgetStore(home)).toEqual({});
  });
});

describe('the sync driver (IW-AC5)', () => {
  it('names only on, visible, automatic slugs with the _dream_context root, ≤ once per 5 min per vault, never empty', () => {
    insight(alpha, 'auto1', 'A');
    insight(alpha, 'manual1', 'M', { auto: false });
    insight(beta, 'b1', 'B');
    placeLab(alpha, 'auto1', 'medium');
    placeLab(alpha, 'manual1', 'medium');
    placeLab(beta, 'b1', 'medium');
    exposed.delete('beta');
    labWidgetTick();
    expect(synced).toEqual([{ cr: join(alpha, '_dream_context'), slugs: ['auto1'] }]);
    labWidgetTick();
    expect(synced).toHaveLength(1);
    clock += 5 * 60_000;
    labWidgetTick();
    expect(synced).toHaveLength(2);
    // Only a manual insight on: no call (an empty list would sync the whole board).
    unplaceByKey(home, labSourceKey(alpha, 'auto1'), 'insight');
    clock += 5 * 60_000;
    labWidgetTick();
    expect(synced).toHaveLength(2);
    expect(autoSyncSlugs(ctx(alpha), ['auto1', 'manual1', 'missing'])).toEqual(['auto1', 'missing']);
  });

  it('against the real syncAll a fresh insight is not fetched and a stale one is', async () => {
    const cr = ctx(alpha);
    mkdirSync(join(cr, 'lab', 'scripts'), { recursive: true });
    for (const slug of ['fresh1', 'stale1']) {
      createInsight(cr, { slug, title: slug, ttl_minutes: 60 });
      const path = join(cr, 'lab', 'insights', `${slug}.md`);
      const { data, content } = readFrontmatter(path);
      writeFrontmatter(path, { ...data, source: { adapter: 'script', script: { file: `scripts/${slug}.mjs` } } }, content);
      writeFileSync(join(cr, 'lab', 'scripts', `${slug}.mjs`), 'export default async () => [{ name: "d", points: [{ t: "2026-12-01", v: 5 }] }];\n');
    }
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await syncAll(cr, { force: 'user' });
    const old = new Date(Date.now() - 5 * H).toISOString();
    writeCache(cr, 'stale1', { ...readCache(cr, 'stale1')!, fetchedAt: old });
    const freshAt = readCache(cr, 'fresh1')!.fetchedAt;
    const out = await syncAll(cr, { only: autoSyncSlugs(cr, ['fresh1', 'stale1']) });
    expect(out.results.find((r) => r.slug === 'fresh1')?.status).toBe('fresh');
    expect(out.results.find((r) => r.slug === 'stale1')?.status).toBe('ok');
    expect(readCache(cr, 'fresh1')!.fetchedAt).toBe(freshAt);
    expect(readCache(cr, 'stale1')!.fetchedAt).not.toBe(old);
  });

  it('the Lab route uses the same helper; readLabHeadline reads through the contained store', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src', 'server', 'routes', 'lab.ts'), 'utf-8');
    expect(src).toMatch(/slugs = autoSyncSlugs\(contextRoot, slugs\)/);
    expect(src).toMatch(/holdOpen\(req\)/);
    insight(alpha, 'mrr', 'MRR');
    expect(readLabHeadline(ctx(alpha), 'mrr', clock)?.headline.value).toBe(129);
    expect(readLabHeadline(ctx(alpha), '../mrr', clock)).toBeNull();
  });
});
