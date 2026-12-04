// dreamcontext App kit (app-kiti plan r2). The page imports it from the runtime, never a copy:
//   import { api, query, pages, mutate, view, list, toast, h, fmt } from '/__dc/kit.js';
//   <link rel="stylesheet" href="/__dc/kit.css">
// It brings behaviour and states (fetch with timeout and read retries, a page cache with
// freshness, paging, writes that touch one row, loading/empty/error/stale), never a look.
// Additive only: a breaking change ships as /__dc/kit2.js (KIT_VERSION).
// The gateway serves this file with `const KIT_APP = "<app id>"` as its first line, so one App's
// stored copy is never shown in another App that later reuses the port.

export const KIT_VERSION = 1;

/* global KIT_APP */
const APP_ID = typeof KIT_APP === 'string' && KIT_APP ? KIT_APP : 'app';
const hasDoc = typeof document !== 'undefined';
const now = () => Date.now();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export class KitError extends Error {
  constructor(code, message, status = 0) {
    super(message || code);
    this.name = 'KitError';
    this.code = code;
    this.status = status;
  }
}

// ─── language ────────────────────────────────────────────────────────────────────────

function lang() {
  const l = (hasDoc && document.documentElement && document.documentElement.lang) || (typeof navigator !== 'undefined' && navigator.language) || 'en';
  return String(l);
}
const WORDS = {
  tr: { loading: 'Yükleniyor…', empty: 'Henüz bir şey yok.', retry: 'Tekrar dene', more: 'Daha fazla', left: 'kaldı', refreshing: 'yenileniyor', failed: 'alınamadı', notConfirmed: 'Kaydedildiği doğrulanamadı; ekran sunucudaki hali gösteriyor.', saveFailed: 'Kaydedilemedi', error: 'Veri alınamadı.', stamp: (t) => `${t} verisi` },
  en: { loading: 'Loading…', empty: 'Nothing here yet.', retry: 'Try again', more: 'Show more', left: 'left', refreshing: 'refreshing', failed: 'could not load', notConfirmed: 'The save could not be confirmed; the screen shows what the server has.', saveFailed: 'Could not save', error: 'Could not load the data.', stamp: (t) => `Data from ${t}` },
};
const words = () => (lang().toLowerCase().startsWith('tr') ? WORDS.tr : WORDS.en);

// ─── api: one fetch wrapper ─────────────────────────────────────────────────────────

const CHAIN_CAP_MS = 30_000;
const RETRY_DELAYS = [500, 1500];
const PAUSE_HOLD_MS = 10_000;

async function attempt(method, path, body, timeoutMs, signal) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const onAbort = () => ctl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal: ctl.signal,
    });
  } catch (e) {
    if (signal && signal.aborted) throw new KitError('aborted', 'The request was cancelled.');
    if (ctl.signal.aborted) throw new KitError('timeout', `No answer in ${Math.round(timeoutMs / 1000)} s.`);
    throw new KitError('network', (e && e.message) || 'The network failed.');
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  const text = await res.text().catch(() => '');
  let data = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  if (!res.ok) {
    const obj = data && typeof data === 'object' ? data : null;
    const err = new KitError(obj && typeof obj.error === 'string' ? obj.error : `http_${res.status}`, obj && typeof obj.message === 'string' ? obj.message : String(text).slice(0, 300) || `HTTP ${res.status}`, res.status);
    const ra = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
    if (ra && /^\d+(\.\d+)?$/.test(ra.trim())) err.retryAfter = Number(ra) * 1000;
    throw err;
  }
  return data;
}

/**
 * `api(method, path, body?, {timeoutMs=15000, signal?})` → the parsed JSON answer.
 * Throws KitError {status, code, message}. Reads (GET/HEAD) are retried twice (0.5 s, 1.5 s;
 * Retry-After honoured on 429) on a network error, a timeout, 429 and 5xx, and a 503
 * `paused_for_sync` is retried for up to 10 s. The whole chain stops at 30 s. A write is never retried.
 */
export async function api(method, path, body, opts = {}) {
  const m = String(method || 'GET').toUpperCase();
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const read = m === 'GET' || m === 'HEAD';
  const started = now();
  let retries = 0;
  for (;;) {
    try {
      return await attempt(m, path, body, timeoutMs, opts.signal);
    } catch (e) {
      if (!read || !(e instanceof KitError)) throw e;
      const paused = e.status === 503 && e.code === 'paused_for_sync';
      const retriable = e.code === 'network' || e.code === 'timeout' || e.status === 429 || e.status >= 500;
      let delay;
      if (paused && now() - started < PAUSE_HOLD_MS) delay = 1000;
      else if (retriable && !paused && retries < RETRY_DELAYS.length) delay = e.status === 429 && e.retryAfter !== undefined ? e.retryAfter : RETRY_DELAYS[retries];
      else throw e;
      if (now() - started + delay >= CHAIN_CAP_MS) throw e;
      retries += 1;
      await wait(delay);
    }
  }
}

// ─── the page cache ─────────────────────────────────────────────────────────────────

function storage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}
const storageKey = (key) => `kit:${APP_ID}:${key}`;
const disk = {
  read(key) {
    const ls = storage();
    if (!ls) return null;
    try {
      const raw = ls.getItem(storageKey(key));
      if (!raw) return null;
      const e = JSON.parse(raw);
      if (e && typeof e === 'object' && typeof e.at === 'number' && 'data' in e) return e;
    } catch { /* corrupt or refused: dropped below */ }
    disk.drop(key);
    return null;
  },
  write(key, envelope) {
    const ls = storage();
    if (!ls) return;
    let text;
    try { text = JSON.stringify(envelope); } catch { return; }
    try { ls.setItem(storageKey(key), text); return; } catch { /* quota or refused */ }
    disk.clearApp();
    try { ls.setItem(storageKey(key), text); } catch { /* stays in memory */ }
  },
  drop(key) {
    try { const ls = storage(); if (ls) ls.removeItem(storageKey(key)); } catch { /* nothing to drop */ }
  },
  clearApp() {
    const ls = storage();
    if (!ls) return;
    try {
      const prefix = `kit:${APP_ID}:`;
      const keys = [];
      for (let i = 0; i < ls.length; i += 1) { const k = ls.key(i); if (k && k.startsWith(prefix)) keys.push(k); }
      for (const k of keys) ls.removeItem(k);
    } catch { /* storage refused */ }
  },
};

function defaultEmpty(data) {
  if (data === null || data === undefined) return true;
  if (Array.isArray(data)) return data.length === 0;
  if (typeof data === 'object' && Array.isArray(data.items)) return data.items.length === 0;
  return false;
}

const stores = new Map();
const visible = () => !hasDoc || document.visibilityState !== 'hidden';

/**
 * One store per key. `load()` answers the server's state (with `meta` for paging); `pending`
 * holds the optimistic updaters of writes still running, re-applied over every server answer so a
 * refetch never drops a row another write has not finished saving.
 */
function createStore(key, opts, load, fetchFn) {
  const subs = new Set();
  const pending = new Set();
  let seq = 0; // the newest request or set
  let inflight = null;
  let timer = null;
  let fromDisk = false;
  const isEmpty = (d) => (opts.empty ? Boolean(opts.empty(d)) : defaultEmpty(d));
  const store = {
    key,
    state: 'loading',
    data: undefined,
    error: null,
    stale: false,
    updatedAt: 0,
    refreshing: false,
    meta: null,
    get fromDisk() { return fromDisk; },
    subscribe(fn) {
      subs.add(fn);
      if (subs.size === 1) startTimer();
      return () => { subs.delete(fn); if (subs.size === 0) stopTimer(); };
    },
    refresh() {
      if (inflight) return inflight.promise;
      const id = ++seq;
      store.refreshing = true;
      if (store.state === 'error') { store.state = 'loading'; store.error = null; }
      notify();
      const promise = (async () => {
        let result;
        try {
          result = await load(store);
        } catch (e) {
          if (id !== seq) return;
          inflight = null;
          store.refreshing = false;
          store.error = e;
          if (store.data !== undefined) store.stale = true;
          else store.state = 'error';
          notify();
          return;
        }
        if (id !== seq) return; // an older answer than the newest request or set
        inflight = null;
        accept(result.data, result.meta);
      })();
      inflight = { id, promise };
      return promise;
    },
    set(updater) {
      seq += 1;
      inflight = null;
      store.refreshing = false;
      const next = typeof updater === 'function' ? updater(store.data) : updater;
      store.data = next;
      // Nothing loaded yet and nothing set: still loading, not "empty".
      if (next !== undefined || store.state !== 'loading') store.state = isEmpty(next) ? 'empty' : 'ready';
      notify();
    },
    /** Optimistic updaters of a running write: applied now and over every server answer until removed. */
    hold(updater) { pending.add(updater); store.set(updater); },
    release(updater) { pending.delete(updater); },
    /** Drop the stored copy (a render threw on it) and fetch again. */
    discard() {
      disk.drop(key);
      fromDisk = false;
      seq += 1;
      inflight = null;
      store.data = undefined;
      store.state = 'loading';
      store.stale = false;
      store.meta = null;
      return store.refresh();
    },
    isFresh() { return store.updatedAt > 0 && now() - store.updatedAt < (opts.fresh ?? 30_000); },
    _subs: subs,
    _fetch: fetchFn,
  };
  function notify() { for (const fn of [...subs]) { try { fn(store); } catch (e) { console.error(e); } } }
  function accept(data, meta) {
    let shown = data;
    for (const u of pending) { try { shown = u(shown); } catch { /* an updater that cannot apply is skipped */ } }
    store.data = shown;
    store.meta = meta ?? null;
    store.error = null;
    store.stale = false;
    store.refreshing = false;
    store.updatedAt = now();
    store.state = isEmpty(shown) ? 'empty' : 'ready';
    fromDisk = false;
    if (opts.keep !== 'memory') disk.write(key, { v: opts.v ?? 0, at: store.updatedAt, data, meta: meta ?? null });
    notify();
  }
  function startTimer() {
    if (!opts.every || timer) return;
    timer = setInterval(() => { if (visible()) store.refresh(); }, opts.every);
  }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }
  store._notify = notify;

  // A stored copy shows at once; the network decides whether it is fresh.
  if (opts.keep !== 'memory') {
    const e = disk.read(key);
    if (e && (e.v ?? 0) === (opts.v ?? 0)) {
      store.data = e.data;
      store.meta = e.meta ?? null;
      store.updatedAt = e.at;
      store.state = isEmpty(e.data) ? 'empty' : 'ready';
      fromDisk = true;
      store.stale = !store.isFresh();
    }
  }
  if (!store.isFresh()) store.refresh();
  return store;
}

function revalidateStale() {
  for (const s of stores.values()) if (s._subs.size > 0 && !s.isFresh()) s.refresh();
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('focus', revalidateStale);
  if (hasDoc && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', () => { if (visible()) revalidateStale(); });
}

/**
 * `query(key, fetcher, {fresh=30000, every?, keep='disk'|'memory', empty?, v?})` → a store
 * `{state, data, error, stale, updatedAt, refreshing, subscribe, refresh, set}`. The same key is
 * the same store. The stored copy shows at once and is refetched when older than `fresh`, on focus,
 * on `refresh()`, and every `every` ms while visible. A failed refresh keeps the data (`stale`).
 */
export function query(key, fetcher, opts = {}) {
  const k = String(key);
  const known = stores.get(k);
  if (known) { known._fetch = fetcher; return known; }
  const s = createStore(k, opts, async (st) => ({ data: await st._fetch() }), fetcher);
  stores.set(k, s);
  return s;
}

/**
 * `pages(key, fetchPage, {size=50, id='id', fresh, keep, v})` → a store whose `data` is
 * `{items, total, hasMore}`, plus `more()`. `fetchPage({cursor, limit})` answers `{items, next, total}`.
 * Rows are deduped by `id`; `more()` is single-flight; a refresh walks again as many pages as were loaded.
 */
export function pages(key, fetchPage, opts = {}) {
  const k = String(key);
  const known = stores.get(k);
  if (known) { known._fetch = fetchPage; return known; }
  const size = Math.max(1, Math.min(200, opts.size ?? 50));
  const idOf = typeof opts.id === 'function' ? opts.id : (row) => (row && typeof row === 'object' ? row[opts.id ?? 'id'] : row);
  const merge = (into, rows) => {
    const seen = new Set(into.map(idOf));
    for (const r of rows || []) { const id = idOf(r); if (!seen.has(id)) { seen.add(id); into.push(r); } }
    return into;
  };
  const s = createStore(k, opts, async (st) => {
    const want = Math.max(1, (st.meta && st.meta.pages) || 1);
    const items = [];
    let cursor = null;
    let total = null;
    let walked = 0;
    for (let i = 0; i < want; i += 1) {
      const p = await st._fetch({ cursor, limit: size });
      merge(items, p && p.items);
      total = p && typeof p.total === 'number' ? p.total : null;
      cursor = p && p.next != null ? p.next : null;
      walked += 1;
      if (cursor === null) break;
    }
    return { data: { items, total, hasMore: cursor !== null }, meta: { next: cursor, pages: walked } };
  }, fetchPage);
  let moreRun = null;
  s.moreError = null;
  s.loadingMore = false;
  s.more = () => {
    if (moreRun) return moreRun;
    if (!s.data || !s.data.hasMore || !s.meta || s.meta.next == null) return Promise.resolve();
    const cursor = s.meta.next;
    const since = s.updatedAt;
    s.loadingMore = true;
    s.moreError = null;
    s._notify();
    moreRun = (async () => {
      try {
        const p = await s._fetch({ cursor, limit: size });
        if (s.updatedAt !== since || !s.meta || s.meta.next !== cursor) return; // a refresh replaced the list meanwhile
        const items = merge([...s.data.items], p && p.items);
        const next = p && p.next != null ? p.next : null;
        const total = p && typeof p.total === 'number' ? p.total : s.data.total;
        s.meta = { next, pages: (s.meta.pages || 1) + 1 };
        s.data = { items, total, hasMore: next !== null };
        if (opts.keep !== 'memory') disk.write(k, { v: opts.v ?? 0, at: s.updatedAt, data: s.data, meta: s.meta });
      } catch (e) {
        s.moreError = e;
      } finally {
        moreRun = null;
        s.loadingMore = false;
        s._notify();
      }
    })();
    return moreRun;
  };
  stores.set(k, s);
  return s;
}

/** Refetch these keys (a pages store walks its loaded pages again). */
export function invalidate(keys) {
  return Promise.all((keys || []).map((k) => { const s = stores.get(String(k)); return s ? s.refresh() : null; }));
}

// ─── mutate: a write that touches one row ───────────────────────────────────────────

const busyButtons = new WeakSet();

/**
 * `mutate(run, {optimistic?, invalidate?: string[], button?, failed?})` → `run()`'s result, or
 * undefined when it failed (a toast says so) or the button was already busy.
 * `optimistic(set)` runs first: `set(key, updater)` changes that store at once and keeps the change
 * over any refetch until this write settles. Write updaters so they can run twice (add a row only
 * when its id is missing). On success only the `invalidate` keys refetch; on an error they refetch
 * too (that is the rollback). A timeout or network error says the save could not be confirmed.
 */
export async function mutate(run, opts = {}) {
  const btn = opts.button || null;
  if (btn) {
    if (busyButtons.has(btn)) return undefined;
    busyButtons.add(btn);
    btn.disabled = true;
    if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-busy', 'true');
  }
  const held = [];
  const keys = new Set(opts.invalidate || []);
  try {
    if (typeof opts.optimistic === 'function') {
      opts.optimistic((key, updater) => {
        const s = stores.get(String(key));
        if (!s) return;
        keys.add(String(key));
        s.hold(updater);
        held.push([s, updater]);
      });
    }
    const out = await run();
    for (const [s, u] of held) s.release(u);
    await invalidate([...keys]);
    return out;
  } catch (e) {
    for (const [s, u] of held) s.release(u);
    void invalidate([...keys]);
    const w = words();
    const unknown = e && (e.code === 'timeout' || e.code === 'network');
    toast(unknown ? w.notConfirmed : `${opts.failed || w.saveFailed}: ${(e && e.message) || e}`, { tone: 'bad' });
    if (opts.rethrow) throw e;
    return undefined;
  } finally {
    if (btn) {
      busyButtons.delete(btn);
      btn.disabled = false;
      if (typeof btn.removeAttribute === 'function') btn.removeAttribute('aria-busy');
    }
  }
}

// ─── pieces (text only, never HTML) ─────────────────────────────────────────────────

const REFUSED_PROPS = new Set(['innerHTML', 'outerHTML', 'srcdoc', 'insertAdjacentHTML']);

/** `h(tag, props, ...children)`: strings become text nodes; HTML-taking props are refused. */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false || REFUSED_PROPS.has(k)) continue;
    if (k.startsWith('on') && typeof v === 'function') { el.addEventListener(k.slice(2).toLowerCase(), v); continue; }
    if (k.startsWith('on')) continue; // an inline handler string is script
    if (k === 'class' || k === 'className') { el.className = String(v); continue; }
    if (k === 'dataset' && typeof v === 'object') { Object.assign(el.dataset, v); continue; }
    if (k === 'text') { el.textContent = String(v); continue; }
    if ((k === 'href' || k === 'src' || k === 'action') && /^\s*javascript:/i.test(String(v))) continue;
    if (v === true) el.setAttribute(k, '');
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false || c === true) continue;
    if (Array.isArray(c)) append(el, c);
    else if (typeof c === 'object' && typeof c.nodeType === 'number') el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}
const asNodes = (x) => (x === null || x === undefined ? [] : Array.isArray(x) ? x : [x]);

function stateBox(kind, text, extra) {
  return h('div', { class: `kit-state kit-${kind}`, role: kind === 'error' ? 'alert' : 'status', 'aria-busy': kind === 'loading' ? 'true' : null }, h('p', { class: 'kit-state-text' }, text), extra);
}
function retryButton(store) {
  return h('button', { type: 'button', class: 'kit-button', onclick: () => store.refresh() }, words().retry);
}
function slot(value, fallback, ...args) {
  if (typeof value === 'function') return value(...args);
  if (value !== undefined && value !== null) return value;
  return fallback;
}

function stampLine(store) {
  if (!store.stale && !(store.refreshing && store.fromDisk)) return null;
  const w = words();
  const t = store.updatedAt ? fmt.time(store.updatedAt) : '';
  if (store.refreshing) return h('p', { class: 'kit-stamp', role: 'status' }, `${w.stamp(t)} · ${w.refreshing}`);
  if (store.error) return h('p', { class: 'kit-stamp', role: 'status' }, `${w.stamp(t)} · ${w.failed} · `, h('button', { type: 'button', class: 'kit-link', onclick: () => store.refresh() }, w.retry));
  return h('p', { class: 'kit-stamp' }, w.stamp(t));
}

/**
 * `view(host, store, {render, loading?, empty?, error?})` draws the store's state into `host`:
 * loading, empty, error (with Tekrar dene), or `render(data)` plus a stamp line when the data is
 * stale. A throw from `render` on a stored copy drops that copy and shows loading. Returns unsubscribe.
 */
export function view(host, store, opts = {}) {
  const draw = () => {
    const w = words();
    if (store.state === 'loading') { host.replaceChildren(...asNodes(slot(opts.loading, stateBox('loading', w.loading)))); return; }
    if (store.state === 'error') {
      host.replaceChildren(...asNodes(slot(opts.error, stateBox('error', (store.error && store.error.message) || w.error, retryButton(store)), store.error, () => store.refresh())));
      return;
    }
    const stamp = stampLine(store);
    if (store.state === 'empty') { host.replaceChildren(...asNodes(slot(opts.empty, stateBox('empty', w.empty))), ...asNodes(stamp)); return; }
    let body;
    try { body = opts.render(store.data, store); } catch (e) {
      if (store.fromDisk) { void store.discard(); return; }
      host.replaceChildren(stateBox('error', (e && e.message) || w.error, retryButton(store)));
      console.error(e);
      return;
    }
    host.replaceChildren(...asNodes(stamp), ...asNodes(body));
  };
  const off = store.subscribe(draw);
  draw();
  return off;
}

/**
 * `list(host, pagesStore, {item, empty?, more?})`: the rows (`item(row)` → a node), then a
 * "Daha fazla · N kaldı" button while more pages exist. Returns unsubscribe.
 */
export function list(host, store, opts = {}) {
  return view(host, store, {
    loading: opts.loading,
    empty: opts.empty,
    error: opts.error,
    render: (data) => {
      const w = words();
      const rows = h('ul', { class: 'kit-list' }, data.items.map((row) => h('li', { class: 'kit-row' }, opts.item(row))));
      if (!data.hasMore) return rows;
      const left = typeof data.total === 'number' ? Math.max(0, data.total - data.items.length) : null;
      const label = store.loadingMore ? w.loading : store.moreError ? w.retry : left !== null ? `${opts.more || w.more} · ${fmt.num(left)} ${w.left}` : (opts.more || w.more);
      const btn = h('button', { type: 'button', class: 'kit-button kit-more', disabled: store.loadingMore, onclick: () => store.more() }, label);
      return [rows, btn];
    },
  });
}

let toastHost = null;
/** `toast(text, {tone?: 'good'|'bad', action?: {label, run}, ms=5000})`: one line in a live region. */
export function toast(text, opts = {}) {
  if (!hasDoc || !document.body) return;
  if (!toastHost || !toastHost.isConnected) {
    toastHost = h('div', { class: 'kit-toasts', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(toastHost);
  }
  const item = h('div', { class: 'kit-toast', dataset: opts.tone ? { tone: opts.tone } : {} }, h('span', null, String(text)));
  if (opts.action && typeof opts.action.run === 'function') {
    item.appendChild(h('button', { type: 'button', class: 'kit-link', onclick: () => { item.remove(); opts.action.run(); } }, opts.action.label || words().retry));
  }
  toastHost.appendChild(item);
  setTimeout(() => item.remove(), opts.ms ?? 5000);
  return item;
}

// ─── fmt: formatters in the page's language ─────────────────────────────────────────

const dash = '—';
const toDate = (d) => (d instanceof Date ? d : new Date(typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00` : d));
const validDate = (d) => !Number.isNaN(d.getTime());

export const fmt = {
  /** 12.345 (tr) / 12,345 (en); `opts` go to Intl.NumberFormat. */
  num(n, opts) { const v = Number(n); return n === null || n === undefined || n === '' || !Number.isFinite(v) ? dash : new Intl.NumberFormat(lang(), opts).format(v); },
  /** ₺1.234,50; `currency` defaults to TRY. */
  money(n, currency = 'TRY', opts) { const v = Number(n); return n === null || n === undefined || n === '' || !Number.isFinite(v) ? dash : new Intl.NumberFormat(lang(), { style: 'currency', currency, ...opts }).format(v); },
  date(d, opts = { day: 'numeric', month: 'short', year: 'numeric' }) { const x = toDate(d); return d === null || d === undefined || !validDate(x) ? dash : new Intl.DateTimeFormat(lang(), opts).format(x); },
  time(d, opts = { hour: '2-digit', minute: '2-digit' }) { const x = toDate(d); return d === null || d === undefined || !validDate(x) ? dash : new Intl.DateTimeFormat(lang(), opts).format(x); },
  /** "3 dakika önce" / "in 2 days". */
  rel(d, from = now()) {
    const x = toDate(d);
    if (d === null || d === undefined || !validDate(x)) return dash;
    const s = Math.round((x.getTime() - from) / 1000);
    const steps = [[60, 'second'], [3600, 'minute'], [86400, 'hour'], [604800, 'day'], [2629800, 'week'], [31557600, 'month'], [Infinity, 'year']];
    const div = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2629800, year: 31557600 };
    const unit = steps.find(([lim]) => Math.abs(s) < lim)[1];
    return new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' }).format(Math.round(s / div[unit]), unit);
  },
  /** Locale-aware capitals: "istanbul" → "İSTANBUL" under tr. */
  upper(s) { return String(s ?? '').toLocaleUpperCase(lang()); },
};

export default { KIT_VERSION, KitError, api, query, pages, invalidate, mutate, view, list, toast, h, fmt };
