import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { kitModule } from '../../src/server/apps/gateway-w3.js';

/**
 * The page kit (app-kiti plan r2, K1): api retries, the query cache, paging, mutate and the
 * text-only pieces, under plain Node with a stub localStorage, fetch, clock and a tiny DOM.
 */

// ─── a tiny DOM: enough for h, view, list and toast ─────────────────────────────────
class TextNode { nodeType = 3; parent: El | null = null; constructor(public textContent: string) {} }
class El {
  nodeType = 1;
  children: Array<El | TextNode> = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<(e: unknown) => void>> = {};
  dataset: Record<string, string> = {};
  className = '';
  disabled = false;
  style: Record<string, string> = {};
  parent: El | null = null;
  constructor(public tagName: string) {}
  appendChild<T extends El | TextNode>(c: T): T { c.parent = this; this.children.push(c); return c; }
  replaceChildren(...cs: Array<El | TextNode>) { for (const c of this.children) c.parent = null; this.children = []; for (const c of cs) this.appendChild(c); }
  setAttribute(k: string, v: string) { this.attrs[k] = v; if (k === 'disabled') this.disabled = true; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  getAttribute(k: string): string | null {
    if (k in this.attrs) return this.attrs[k];
    if (k.startsWith('data-')) { const c = k.slice(5).replace(/-([a-z])/g, (_, x) => x.toUpperCase()); if (c in this.dataset) return this.dataset[c]; }
    return null;
  }
  hasAttribute(k: string) { return this.getAttribute(k) !== null; }
  // Selectors the kit uses: `tag`, `[attr]`, `tag[attr]`, comma lists.
  matches(sel: string) {
    return sel.split(',').some((one) => {
      const m = /^([a-z]*)(?:\[([\w-]+)\])?$/.exec(one.trim());
      return !!m && (!m[1] || m[1] === this.tagName) && (!m[2] || this.hasAttribute(m[2]));
    });
  }
  querySelectorAll(sel: string): El[] {
    const out: El[] = [];
    const walk = (e: El) => { for (const c of e.children) if (c instanceof El) { if (c.matches(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel: string) { let e: El | null = this; while (e) { if (e.matches(sel)) return e; e = e.parent; } return null; }
  contains(x: El | TextNode | null) { let e = x; while (e) { if (e === this) return true; e = e.parent; } return false; }
  focus() { (document as unknown as { activeElement: El }).activeElement = this; }
  addEventListener(t: string, f: (e: unknown) => void) { (this.listeners[t] ||= []).push(f); }
  click() { for (const f of this.listeners.click || []) f({}); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); this.parent = null; }
  get isConnected() { return true; }
  get textContent(): string { return this.children.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.children = [new TextNode(v)]; }
  all(cls: string): El[] {
    const out: El[] = [];
    const walk = (e: El) => { for (const c of e.children) if (c instanceof El) { if (c.className.split(' ').includes(cls)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
}

class MemStorage {
  map = new Map<string, string>();
  failSet = false;
  quotaLeft = Infinity;
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string) {
    if (this.failSet) throw Object.assign(new Error('denied'), { name: 'SecurityError' });
    const used = [...this.map].reduce((a, [key, val]) => a + (key === k ? 0 : val.length), 0);
    if (used + v.length > this.quotaLeft) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    this.map.set(k, v);
  }
  removeItem(k: string) { this.map.delete(k); }
}

let ls: MemStorage;
let n = 0;
type Kit = Record<string, any>;
const KIT_URL = pathToFileURL(resolve('src/lib/apps/sdk/kit.mjs')).href;
const DC_URL = pathToFileURL(resolve('src/lib/apps/sdk/dc.mjs')).href;
async function freshKit(): Promise<Kit> { n += 1; return import(/* @vite-ignore */ `${KIT_URL}?t=${n}`); }
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

beforeEach(() => {
  ls = new MemStorage();
  vi.stubGlobal('localStorage', ls);
  vi.stubGlobal('document', { createElement: (t: string) => new El(t), createTextNode: (t: string) => new TextNode(t), documentElement: { lang: 'tr' }, body: new El('body'), visibilityState: 'visible' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('exports', () => {
  it('has the K1 names and KIT_VERSION 1', async () => {
    const kit = await freshKit();
    expect(kit.KIT_VERSION).toBe(1);
    for (const k of ['api', 'query', 'pages', 'mutate', 'view', 'list', 'toast', 'h', 'fmt', 'KitError']) expect(kit, k).toHaveProperty(k);
  });
});

describe('query (D4-D6)', () => {
  it('shows the stored copy before the network answers, and refetches only when stale', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    ls.setItem('kit:app:sum', JSON.stringify({ v: 0, at: 1_000_000 - 5_000, data: { n: 7 } }));
    const kit = await freshKit();
    const fetcher = vi.fn(async () => ({ n: 8 }));
    const s = kit.query('sum', fetcher, { fresh: 30_000 });
    expect(s.state).toBe('ready');
    expect(s.data).toEqual({ n: 7 });
    expect(fetcher).not.toHaveBeenCalled(); // fresh: no request
    expect(kit.query('sum', fetcher)).toBe(s); // same key, same store

    vi.setSystemTime(1_000_000 + 60_000);
    ls.setItem('kit:app:old', JSON.stringify({ v: 0, at: 1_000_000, data: { n: 1 } }));
    let resolve!: (v: unknown) => void;
    const slow = vi.fn(() => new Promise((r) => { resolve = r; }));
    const o = kit.query('old', slow, { fresh: 30_000 });
    expect(o.data).toEqual({ n: 1 }); // shown at once
    expect(o.stale).toBe(true);
    expect(slow).toHaveBeenCalledTimes(1);
    o.refresh(); o.refresh();
    expect(slow).toHaveBeenCalledTimes(1); // one request in flight
    resolve({ n: 2 });
    await flush();
    expect(o.data).toEqual({ n: 2 });
    expect(o.stale).toBe(false);
    expect(JSON.parse(ls.getItem('kit:app:old')!).data).toEqual({ n: 2 });
  });

  it('drops an answer older than the newest request or set', async () => {
    const kit = await freshKit();
    const answers: Array<(v: unknown) => void> = [];
    const s = kit.query('race', () => new Promise((r) => answers.push(r)));
    s.set([{ id: 'mine' }]); // supersedes the first fetch
    answers[0]([{ id: 'old' }]);
    await flush();
    expect(s.data).toEqual([{ id: 'mine' }]);
    s.refresh();
    answers[1]([{ id: 'new' }]);
    await flush();
    expect(s.data).toEqual([{ id: 'new' }]);
  });

  it('a failed refresh over data stays ready and stale; error only with no data', async () => {
    const kit = await freshKit();
    let fail = false;
    const s = kit.query('f', async () => { if (fail) throw new kit.KitError('network', 'down'); return [1]; });
    await flush();
    expect(s.state).toBe('ready');
    fail = true;
    await s.refresh();
    expect(s.state).toBe('ready');
    expect(s.stale).toBe(true);
    expect(s.error.code).toBe('network');
    expect(s.data).toEqual([1]);
    const e = kit.query('nodata', async () => { throw new kit.KitError('http_500', 'boom', 500); });
    await flush();
    expect(e.state).toBe('error');
    const z = kit.query('zero', async () => []);
    await flush();
    expect(z.state).toBe('empty');
  });

  it('storage errors fall back to memory; a quota error clears this App\'s entries and tries once more', async () => {
    const kit = await freshKit();
    ls.failSet = true;
    const s = kit.query('a', async () => ({ ok: 1 }));
    await flush();
    expect(s.data).toEqual({ ok: 1 }); // in memory
    expect(ls.getItem('kit:app:a')).toBeNull();
    ls.failSet = false;

    ls.setItem('kit:app:junk', 'x'.repeat(150));
    ls.setItem('kit:other:keep', 'y');
    ls.quotaLeft = 160;
    const q = kit.query('b', async () => ({ ok: 2 }));
    await flush();
    expect(q.data).toEqual({ ok: 2 });
    expect(ls.getItem('kit:app:junk')).toBeNull(); // this App's entries cleared
    expect(ls.getItem('kit:other:keep')).toBe('y'); // another App's kept
    expect(ls.getItem('kit:app:b')).not.toBeNull(); // written on the second try

    ls.setItem('kit:app:bad', '{nope');
    const c = kit.query('bad', async () => 3);
    expect(c.state).toBe('loading'); // corrupt = miss
    expect(ls.getItem('kit:app:bad')).toBeNull();

    ls.setItem('kit:app:ver', JSON.stringify({ v: 1, at: Date.now(), data: 'old shape' }));
    const v = kit.query('ver', async () => 'new shape', { v: 2 });
    expect(v.data).toBeUndefined(); // another version's copy is ignored
    await flush();
    expect(v.data).toBe('new shape');

    const m = kit.query('mem', async () => 'secret', { keep: 'memory' });
    await flush();
    expect(m.data).toBe('secret');
    expect(ls.getItem('kit:app:mem')).toBeNull();
  });

  it('keys the stored copy by the App id the gateway serves', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-kit-id-'));
    try {
      writeFileSync(join(dir, 'a.mjs'), kitModule('appA'));
      writeFileSync(join(dir, 'b.mjs'), kitModule('appB'));
      const a = await import(join(dir, 'a.mjs'));
      const b = await import(join(dir, 'b.mjs'));
      a.query('k', async () => 'from A');
      await flush();
      expect(ls.getItem('kit:appA:k')).not.toBeNull();
      const sb = b.query('k', async () => new Promise(() => {}));
      expect(sb.data).toBeUndefined(); // B never shows A's copy
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('api retries (D7)', () => {
  it('retries a read on 5xx, network and 429 (Retry-After), and paused_for_sync up to 10 s', async () => {
    vi.useFakeTimers();
    const kit = await freshKit();
    const f = vi.fn()
      .mockResolvedValueOnce(json({ error: 'boom' }, 500))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(json({ ok: true }));
    vi.stubGlobal('fetch', f);
    const p = kit.api('GET', '/api/x');
    await vi.advanceTimersByTimeAsync(2_100);
    await expect(p).resolves.toEqual({ ok: true });
    expect(f).toHaveBeenCalledTimes(3);

    const g = vi.fn(async () => json({ error: 'boom' }, 502));
    vi.stubGlobal('fetch', g);
    const q = kit.api('GET', '/api/x').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(3_000);
    const err = await q;
    expect(err).toBeInstanceOf(kit.KitError);
    expect(err.status).toBe(502);
    expect(g).toHaveBeenCalledTimes(3); // two retries, then the error

    const r = vi.fn().mockResolvedValueOnce(json({ error: 'slow_down' }, 429, { 'retry-after': '3' })).mockResolvedValueOnce(json([1]));
    vi.stubGlobal('fetch', r);
    const rp = kit.api('GET', '/api/x');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(r).toHaveBeenCalledTimes(1); // Retry-After 3 s, not 0.5 s
    await vi.advanceTimersByTimeAsync(1_100);
    await expect(rp).resolves.toEqual([1]);

    const paused = vi.fn(async () => json({ error: 'paused_for_sync' }, 503));
    vi.stubGlobal('fetch', paused);
    const pp = kit.api('GET', '/api/x').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await pp).code).toBe('paused_for_sync');
    expect(paused.mock.calls.length).toBeGreaterThan(5); // held for ~10 s, not 2 retries
  });

  it('never retries a write, and a timeout is KitError timeout', async () => {
    vi.useFakeTimers();
    const kit = await freshKit();
    for (const method of ['POST', 'PATCH', 'DELETE']) {
      const f = vi.fn(async () => json({ error: 'boom' }, 503));
      vi.stubGlobal('fetch', f);
      await expect(kit.api(method, '/api/x', { a: 1 })).rejects.toMatchObject({ status: 503 });
      const net = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
      vi.stubGlobal('fetch', net);
      await expect(kit.api(method, '/api/x', {})).rejects.toMatchObject({ code: 'network' });
      expect(f).toHaveBeenCalledTimes(1);
      expect(net).toHaveBeenCalledTimes(1);
    }
    const hang = vi.fn((_u: string, init: RequestInit) => new Promise((_r, reject) => { init.signal!.addEventListener('abort', () => reject(new Error('aborted'))); }));
    vi.stubGlobal('fetch', hang);
    const p = kit.api('POST', '/api/x', {}, { timeoutMs: 1_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_100);
    expect((await p).code).toBe('timeout');
    expect(hang).toHaveBeenCalledTimes(1);
  });
});

describe('pages + dc.page (D9)', () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ id: `r${i}` }));
  it('walks 120 rows in pages of 50, dedups after an add, more() is single-flight, invalidate re-walks', async () => {
    const { dc } = await import(/* @vite-ignore */ `${DC_URL}?kitpages`);
    expect(dc.page(rows, '/api/items?limit=50')).toMatchObject({ next: '50', total: 120 });
    expect(dc.page(rows, '/api/items?cursor=100&limit=50')).toMatchObject({ next: null, total: 120 });
    expect(dc.page(rows, '/api/items?cursor=100&limit=50').items).toHaveLength(20);
    expect(dc.page(rows, '/api/items?cursor=zzz').items[0].id).toBe('r0'); // bad cursor = page one
    expect(dc.page(rows, '/api/items?cursor=999')).toMatchObject({ items: [], next: null }); // past the end = the end
    expect(dc.page(rows, { limit: 9999 }).items).toHaveLength(200 > rows.length ? rows.length : 200);
    expect(dc.page(rows, new URLSearchParams('limit=0')).items).toHaveLength(1);

    const kit = await freshKit();
    let server = [...rows];
    const fetchPage = vi.fn(async ({ cursor, limit }: { cursor: string | null; limit: number }) => dc.page(server, { cursor, limit }));
    const s = kit.pages('items', fetchPage, { size: 50 });
    await flush();
    expect(s.data.items).toHaveLength(50);
    expect(s.data.total).toBe(120);
    expect(s.data.hasMore).toBe(true);

    server = [{ id: 'new' }, ...server]; // an add shifts every offset by one
    const a = s.more(); const b = s.more();
    expect(a).toBe(b);
    await a;
    expect(fetchPage).toHaveBeenCalledTimes(2);
    const ids = s.data.items.map((r: { id: string }) => r.id);
    expect(new Set(ids).size).toBe(ids.length); // r49 came twice, shown once
    expect(ids).toHaveLength(99);

    await kit.invalidate(['items']);
    expect(fetchPage).toHaveBeenCalledTimes(4); // two pages walked again
    expect(s.data.items[0].id).toBe('new');
    expect(s.data.items).toHaveLength(100);
    await s.more();
    expect(s.data.items).toHaveLength(121);
    expect(s.data.hasMore).toBe(false);
  });
});

describe('mutate (D8)', () => {
  it('disables its button, refuses a second press, keeps another write\'s row when one fails', async () => {
    const kit = await freshKit();
    let server: Array<{ id: string }> = [];
    const s = kit.query('rows', async () => [...server]);
    await flush();
    const add = (row: { id: string }) => (set: (k: string, u: (d: Array<{ id: string }>) => unknown) => void) =>
      set('rows', (d) => (d.some((r) => r.id === row.id) ? d : [...d, row]));

    const btn = new El('button');
    let finishA!: () => void;
    const runA = vi.fn(() => new Promise<void>((r) => { finishA = () => { server.push({ id: 'a' }); r(); }; }));
    const pa = kit.mutate(runA, { optimistic: add({ id: 'a' }), invalidate: ['rows'], button: btn });
    expect(btn.attrs['aria-disabled']).toBe('true'); // busy but focusable
    const second = await kit.mutate(runA, { button: btn });
    expect(second).toBeUndefined();
    expect(runA).toHaveBeenCalledTimes(1);
    expect(s.data.map((r: { id: string }) => r.id)).toEqual(['a']);

    const pb = kit.mutate(async () => { throw new kit.KitError('bad_input', 'refused', 400); }, { optimistic: add({ id: 'b' }), invalidate: ['rows'] });
    await pb;
    await flush();
    expect(s.data.map((r: { id: string }) => r.id)).toEqual(['a']); // b rolled back by the refetch, a kept
    const toasts = (document as unknown as { body: El }).body.all('kit-toast');
    expect(toasts.at(-1)!.textContent).toContain('refused');

    finishA();
    await pa;
    expect(btn.attrs['aria-disabled']).toBeUndefined();
    expect(s.data).toEqual([{ id: 'a' }]); // the server's row, once
  });

  it('a timeout refetches and says not confirmed; success refetches only the named keys', async () => {
    const kit = await freshKit();
    const one = vi.fn(async () => [1]);
    const two = vi.fn(async () => [2]);
    kit.query('one', one); kit.query('two', two);
    await flush();
    await kit.mutate(async () => 'ok', { invalidate: ['one'] });
    expect(one).toHaveBeenCalledTimes(2);
    expect(two).toHaveBeenCalledTimes(1);
    const out = await kit.mutate(async () => { throw new kit.KitError('timeout', 'slow'); }, { invalidate: ['two'] });
    expect(out).toBeUndefined();
    await flush();
    expect(two).toHaveBeenCalledTimes(2);
    const toasts = (document as unknown as { body: El }).body.all('kit-toast');
    expect(toasts.at(-1)!.textContent).toContain('doğrulanamadı');
  });
});

describe('pieces: view, list, h, fmt (D6, D12)', () => {
  it('draws loading, error with Tekrar dene, data with the stamp line over a failed refresh', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-05T12:04:00').getTime() });
    const kit = await freshKit();
    let mode = 'fail';
    const s = kit.query('v', async () => { if (mode === 'fail') throw new kit.KitError('network', 'down'); return [{ id: 1, t: 'bir' }]; });
    const host = new El('div');
    kit.view(host, s, { render: (d: Array<{ t: string }>) => kit.h('p', null, d.map((x) => x.t).join(',')) });
    expect(host.textContent).toContain('Yükleniyor');
    await flush();
    expect(host.textContent).toContain('Sunucuya ulaşılamadı.'); // the kit's words, never the engine's
    mode = 'ok';
    host.all('kit-button')[0].click();
    await flush();
    expect(host.textContent).toBe('bir');
    mode = 'fail';
    await s.refresh();
    expect(host.textContent).toContain('12:04 verisi · alınamadı');
    expect(host.textContent).toContain('bir'); // the data stays
    mode = 'ok';
    host.all('kit-link')[0].click();
    await flush();
    expect(host.textContent).toBe('bir');
  });

  it('a render that throws on a stored copy drops the copy and shows loading', async () => {
    ls.setItem('kit:app:shape', JSON.stringify({ v: 0, at: Date.now(), data: { old: true } }));
    const kit = await freshKit();
    const s = kit.query('shape', () => new Promise(() => {}));
    const host = new El('div');
    kit.view(host, s, { render: (d: { items: unknown[] }) => kit.h('p', null, String(d.items.length)) });
    await flush();
    expect(ls.getItem('kit:app:shape')).toBeNull();
    expect(host.textContent).toContain('Yükleniyor');
  });

  it('list ends with "Daha fazla · N kaldı"; h puts text in as text and refuses HTML props', async () => {
    const kit = await freshKit();
    const { dc } = await import(/* @vite-ignore */ `${DC_URL}?kitlist`);
    const rows = Array.from({ length: 120 }, (_, i) => ({ id: i, name: `<b>${i}</b>` }));
    const s = kit.pages('l', async (p: { cursor: string | null; limit: number }) => dc.page(rows, p), { size: 50 });
    const host = new El('div');
    kit.list(host, s, { item: (r: { name: string }) => kit.h('span', { innerHTML: '<img onerror=x>', onclick: 'evil()' }, r.name) });
    await flush();
    expect(host.all('kit-row')).toHaveLength(50);
    expect(host.all('kit-more')[0].textContent).toBe('Daha fazla · 70 kaldı');
    const span = host.all('kit-row')[0].children[0] as El;
    expect(span.textContent).toBe('<b>0</b>');
    expect(span.attrs.innerHTML).toBeUndefined();
    expect(span.attrs.onclick).toBeUndefined();
    host.all('kit-more')[0].click();
    await flush();
    expect(host.all('kit-row')).toHaveLength(100);
    expect(kit.h('a', { href: 'javascript:alert(1)' }).attrs.href).toBeUndefined();
  });

  it('fmt follows <html lang>; upper is locale-aware', async () => {
    const kit = await freshKit();
    expect(kit.fmt.upper('istanbul')).toBe('İSTANBUL');
    expect(kit.fmt.num(12345.5)).toBe('12.345,5');
    expect(kit.fmt.num(null)).toBe('—');
    expect(kit.fmt.money(10)).toContain('₺');
    (document as unknown as { documentElement: { lang: string } }).documentElement.lang = 'en';
    expect(kit.fmt.upper('istanbul')).toBe('ISTANBUL');
    expect(kit.fmt.num(12345.5)).toBe('12,345.5');
  });
});

describe('end review r1 fixes', () => {
  it('error words: an HTML page or engine text never reaches the screen; a JSON message or sentence does; body is kept', async () => {
    const kit = await freshKit();
    const html = new Response('<!doctype html><title>x</title><body style="font:14px">down</body>', { status: 502, headers: { 'content-type': 'text/html' } });
    vi.stubGlobal('fetch', vi.fn(async () => html));
    const e1 = await kit.api('POST', '/api/x', {}).catch((e: unknown) => e);
    expect(e1.message).not.toContain('<');
    expect(kit.say(e1)).toBe('Sunucuda bir hata oldu.');
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'stale_price', message: 'Fiyat eskidi.', price_usd: 3 }, 409)));
    const e2 = await kit.api('POST', '/api/x', {}).catch((e: unknown) => e);
    expect(kit.say(e2)).toBe('Fiyat eskidi.');
    expect(e2.body.price_usd).toBe(3);
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'Başlık boş olamaz.' }, 400)));
    expect(kit.say(await kit.api('POST', '/api/x', {}).catch((e: unknown) => e))).toBe('Başlık boş olamaz.');
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'forbidden' }, 403)));
    expect(kit.say(await kit.api('POST', '/api/x', {}).catch((e: unknown) => e))).toBe('Bunun için izin yok.');
    expect(kit.say(new kit.KitError('timeout', 'No answer in 15 s.'))).toBe('Sunucu zamanında cevap vermedi.');
    expect(kit.say(new kit.KitError('network', 'Load failed'))).toBe('Sunucuya ulaşılamadı.');
    // The App's own sentence shows; an engine's error never does.
    expect(kit.say(new Error('Başlık gerekli.'))).toBe('Başlık gerekli.');
    class InputError extends Error {}
    expect(kit.say(new InputError('Tutar sayı değil.'))).toBe('Tutar sayı değil.');
    expect(kit.say(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe('Veri alınamadı.');
    expect(kit.say(new Error('   '))).toBe('Veri alınamadı.');
  });

  it('a write that settles while an older read runs gets a NEW read: its change never flips back', async () => {
    const kit = await freshKit();
    let server: string[] = [];
    const reads: Array<() => void> = [];
    const s = kit.query('rows', () => { const snap = [...server]; return new Promise((r) => reads.push(() => r(snap))); });
    reads.shift()!();
    await flush();
    let finishB!: () => void;
    const pb = kit.mutate(() => new Promise<void>((r) => { finishB = () => { server.push('b'); r(); }; }), { optimistic: (set: (k: string, u: (d: string[]) => string[]) => void) => set('rows', (d) => (d.includes('b') ? d : [...d, 'b'])), invalidate: ['rows'] });
    void s.refresh(); // a read that starts before b lands (a poll, a focus, another write's invalidate)
    finishB();
    await flush();
    expect(reads.length).toBe(2); // the old read and a new one after b settled
    reads[1](); // the new read answers ['b']
    reads[0](); // the old read answers [] late
    await pb;
    await flush();
    expect(s.data).toEqual(['b']);
  });

  it('an error stays on screen while its retry runs (no flicker to loading); a string error slot keeps Tekrar dene', async () => {
    const kit = await freshKit();
    let fail = true;
    let release!: () => void;
    const s = kit.query('e', () => (fail ? Promise.reject(new kit.KitError('network', 'x')) : new Promise((r) => { release = () => r([1]); })));
    const host = new El('div');
    kit.view(host, s, { error: 'Veriler alınamadı.', render: () => 'ok' });
    await flush();
    expect(host.textContent).toContain('Veriler alınamadı.');
    const box = host.all('kit-error')[0];
    expect(box.attrs.role).toBe('alert');
    fail = false;
    host.all('kit-button')[0].click();
    await flush();
    expect(s.state).toBe('error');
    expect(host.textContent).toContain('Veriler alınamadı.');
    expect(host.all('kit-button')[0].attrs['aria-busy']).toBe('true');
    release();
    await flush();
    expect(host.textContent).toBe('ok');
  });

  it('the stamp names the day when the copy is not from today', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-05T09:00:00').getTime() });
    ls.setItem('kit:app:old', JSON.stringify({ v: 0, at: new Date('2026-12-04T14:32:00').getTime(), data: [1] }));
    ls.setItem('kit:app:older', JSON.stringify({ v: 0, at: new Date('2026-12-01T14:32:00').getTime(), data: [1] }));
    const kit = await freshKit();
    for (const [key, want] of [['old', 'dün 14:32 verisi · alınamadı'], ['older', '1 Ara 14:32 verisi · alınamadı']]) {
      const s = kit.query(key, async () => { throw new kit.KitError('network', 'x'); });
      const host = new El('div');
      kit.view(host, s, { render: () => 'x' });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(host.textContent).toContain(want);
    }
  });

  it('a write key refuses a second press on a redrawn button; toast: false stays quiet', async () => {
    const kit = await freshKit();
    let finish!: () => void;
    const run = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    const b1 = new El('button'); b1.dataset.kitWrite = 'row-7';
    const b2 = new El('button'); b2.dataset.kitWrite = 'row-7'; // the same row's button after a redraw
    const p = kit.mutate(run, { button: b1 });
    expect(await kit.mutate(run, { button: b2 })).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await p;
    expect(await kit.mutate(async () => 2, { key: 'row-7' })).toBe(2);
    const before = (document as unknown as { body: El }).body.all('kit-toast').length;
    await kit.mutate(async () => { throw new kit.KitError('bad', 'no', 400); }, { toast: false });
    expect((document as unknown as { body: El }).body.all('kit-toast').length).toBe(before);
  });

  it('an optimistic delete of the focused row moves focus to the row now at its place, never to body', async () => {
    const kit = await freshKit();
    const { dc } = await import(/* @vite-ignore */ `${DC_URL}?kitfocus`);
    let rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const s = kit.pages('del', async (p: { cursor: string | null; limit: number }) => dc.page(rows, p), { size: 50 });
    const host = new El('div');
    kit.list(host, s, { item: (r: { id: number }) => kit.h('button', { type: 'button', 'data-kit-write': String(r.id) }, `Sil ${r.id}`) });
    await flush();
    const doc = document as unknown as { activeElement: El | null; body: El };
    const target = host.querySelectorAll('[data-kit-write]')[1];
    target.focus();
    let finish!: () => void;
    const p = kit.mutate(() => new Promise<void>((r) => { finish = r; }), {
      button: target,
      optimistic: (set: (k: string, u: (d: { items: Array<{ id: number }> }) => unknown) => void) => set('del', (d) => ({ ...d, items: d.items.filter((r) => r.id !== 2) })),
    });
    await flush();
    expect(host.querySelectorAll('[data-kit-write]').map((b) => b.getAttribute('data-kit-write'))).toEqual(['1', '3']);
    expect(doc.activeElement).not.toBe(doc.body);
    expect(host.contains(doc.activeElement)).toBe(true);
    expect(doc.activeElement!.getAttribute('data-kit-write')).toBe('3');
    rows = rows.filter((r) => r.id !== 2);
    finish();
    await p;
    await flush();
    expect(host.contains(doc.activeElement)).toBe(true);
    // The last row deleted: the row before it takes the focus.
    const last = host.querySelectorAll('[data-kit-write]')[1];
    last.focus();
    await kit.mutate(async () => { rows = rows.filter((r) => r.id !== 3); }, { button: last, optimistic: (set: (k: string, u: (d: { items: Array<{ id: number }> }) => unknown) => void) => set('del', (d) => ({ ...d, items: d.items.filter((r) => r.id !== 3) })) });
    await flush();
    expect(doc.activeElement!.getAttribute('data-kit-write')).toBe('1');
  });

  it('h: links by the parsed scheme, formaction too, style through the CSSOM; view drops null', async () => {
    const kit = await freshKit();
    for (const bad of ['java\tscript:x', '\u0001javascript:x', 'JAVASCRIPT:x', 'data:text/html,x']) expect(kit.h('a', { href: bad }).attrs.href, bad).toBeUndefined();
    expect(kit.h('button', { formaction: 'javascript:x' }).attrs.formaction).toBeUndefined();
    expect(kit.h('a', { href: '/rows/1' }).attrs.href).toBe('/rows/1');
    expect(kit.h('a', { href: 'https://example.com' }).attrs.href).toBe('https://example.com');
    const bar = kit.h('div', { style: 'height: 12px' });
    expect(bar.style.cssText).toBe('height: 12px');
    expect(bar.attrs.style).toBeUndefined();
    const s = kit.query('n', async () => [1]);
    const host = new El('div');
    kit.view(host, s, { render: () => ['a', null, false, ['b', undefined]] });
    await flush();
    expect(host.textContent).toBe('ab');
  });

  it('fmt.in fixes the language for code with no page', async () => {
    const kit = await freshKit();
    (document as unknown as { documentElement: { lang: string } }).documentElement.lang = 'en';
    expect(kit.fmt.in('tr').num(5.5)).toBe('5,5');
    expect(kit.fmt.num(5.5)).toBe('5.5');
  });
  it('a failed write rolls back from the last server answer even when the refetch fails too', async () => {
    const kit = await freshKit();
    let down = false;
    const s = kit.query('t', async () => { if (down) throw new kit.KitError('http_502', 'HTTP 502', 502); return [{ id: 'a', on: false }]; });
    await flush();
    down = true;
    const out = await kit.mutate(async () => { throw new kit.KitError('http_502', 'HTTP 502', 502); }, {
      optimistic: (set: (k: string, u: (d: Array<{ id: string; on: boolean }>) => unknown) => void) => set('t', (d) => d.map((r) => ({ ...r, on: true }))),
      invalidate: ['t'],
    });
    expect(out).toBeUndefined();
    expect(s.data).toEqual([{ id: 'a', on: false }]); // back at once, no network needed
    await flush();
    expect(s.data).toEqual([{ id: 'a', on: false }]);
    expect(s.stale).toBe(true);
  });
});
