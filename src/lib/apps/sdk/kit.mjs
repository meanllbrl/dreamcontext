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
    // A KitError the App throws with its own sentence is shown as is; api() sets this from the answer.
    this.fromServer = Boolean(message);
  }
}

// ─── language ────────────────────────────────────────────────────────────────────────

function lang() {
  const l = (hasDoc && document.documentElement && document.documentElement.lang) || (typeof navigator !== 'undefined' && navigator.language) || 'en';
  return String(l);
}
const WORDS = {
  tr: { loading: 'Yükleniyor…', empty: 'Henüz bir şey yok.', retry: 'Tekrar dene', more: 'Daha fazla', left: 'kaldı', refreshing: 'yenileniyor', failed: 'alınamadı', notConfirmed: 'Kaydedildiği doğrulanamadı; ekran sunucudaki hali gösteriyor.', saveFailed: 'Kaydedilemedi', error: 'Veri alınamadı.', stamp: (t) => `${t} verisi`, yesterday: 'dün', moreFailed: 'Sonraki sayfa alınamadı.', network: 'Sunucuya ulaşılamadı.', timeout: 'Sunucu zamanında cevap vermedi.', paused: 'Veriler eşitleniyor; birazdan tekrar deneyin.', forbidden: 'Bunun için izin yok.', notFound: 'Aranan kayıt bulunamadı.', server: 'Sunucuda bir hata oldu.', refused: 'Sunucu isteği kabul etmedi.', broken: 'Bu ekran çizilemedi.' },
  en: { loading: 'Loading…', empty: 'Nothing here yet.', retry: 'Try again', more: 'Show more', left: 'left', refreshing: 'refreshing', failed: 'could not load', notConfirmed: 'The save could not be confirmed; the screen shows what the server has.', saveFailed: 'Could not save', error: 'Could not load the data.', stamp: (t) => `Data from ${t}`, yesterday: 'yesterday', moreFailed: 'The next page could not load.', network: 'The server could not be reached.', timeout: 'The server did not answer in time.', paused: 'The data is syncing; try again in a moment.', forbidden: 'There is no permission for this.', notFound: 'The record was not found.', server: 'Something went wrong on the server.', refused: 'The server refused the request.', broken: 'This screen could not be drawn.' },
};
const words = () => (lang().toLowerCase().startsWith('tr') ? WORDS.tr : WORDS.en);

// ─── api: one fetch wrapper ─────────────────────────────────────────────────────────

const CHAIN_CAP_MS = 30_000;
const RETRY_DELAYS = [500, 1500];
const PAUSE_HOLD_MS = 10_000;

async function attempt(method, path, body, timeoutMs, signal) {
  if (signal && signal.aborted) throw new KitError('aborted', 'The request was cancelled.');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const onAbort = () => ctl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const failed = (e) => {
    if (signal && signal.aborted) return new KitError('aborted', 'The request was cancelled.');
    if (ctl.signal.aborted) return new KitError('timeout', `No answer in ${Math.round(timeoutMs / 1000)} s.`);
    return new KitError('network', (e && e.message) || 'The network failed.');
  };
  let res;
  let text;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal: ctl.signal,
    });
    // The deadline covers the body too: headers that arrive with a body that stalls still time out.
    text = await res.text();
  } catch (e) {
    throw failed(e);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  let data = text;
  let json = false;
  try { data = text ? JSON.parse(text) : null; json = true; } catch { /* plain text or an HTML error page */ }
  if (!res.ok) {
    const obj = json && data && typeof data === 'object' ? data : null;
    // Only a JSON body's own `message` is the server speaking; an HTML page or engine text never reaches the screen.
    // An `error` that is a sentence (it has a space), not a code, is the server speaking too.
    const said = obj && typeof obj.message === 'string' && obj.message ? obj.message : obj && typeof obj.error === 'string' && /\s/.test(obj.error.trim()) ? obj.error.trim() : '';
    const fromServer = Boolean(said);
    const err = new KitError(obj && typeof obj.error === 'string' ? obj.error : `http_${res.status}`, fromServer ? said : `HTTP ${res.status}`, res.status);
    err.body = obj;
    err.fromServer = fromServer;
    const ra = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
    if (ra && /^\d+(\.\d+)?$/.test(ra.trim())) err.retryAfter = Number(ra) * 1000;
    throw err;
  }
  return data;
}

/**
 * `say(error)` → one sentence for the screen in the page's language: the App's own `new Error(sentence)`, a JSON answer's own `message`
 * when the server sent one, else the kit's words for its kind (no network, timeout, no permission,
 * not found, a server fault). Never an HTML page, a status line or an engine's English.
 */
export function say(e) {
  const w = words();
  if (!e) return w.error;
  if (e.code === 'network' || e.code === 'aborted') return w.network;
  if (e.code === 'timeout') return w.timeout;
  if (e.code === 'paused_for_sync') return w.paused;
  if (e.fromServer && typeof e.message === 'string' && e.message) return e.message;
  // The App's own `throw new Error('Başlık gerekli.')` is its sentence; an engine's (TypeError, DOMException…) never is.
  if (!(e instanceof KitError) && e instanceof Error && e.name === 'Error' && typeof e.message === 'string' && e.message.trim()) return e.message.trim();
  const st = Number(e.status) || 0;
  if (st === 401 || st === 403) return w.forbidden;
  if (st === 404) return w.notFound;
  if (st >= 500) return w.server;
  if (st >= 400) return w.refused;
  return w.error;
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
      if (!read || !(e instanceof KitError) || e.code === 'aborted') throw e;
      const paused = e.status === 503 && e.code === 'paused_for_sync';
      const retriable = e.code === 'network' || e.code === 'timeout' || e.status === 429 || e.status >= 500;
      let delay;
      if (paused && now() - started < PAUSE_HOLD_MS) delay = 1000;
      else if (retriable && !paused && retries < RETRY_DELAYS.length) delay = e.status === 429 && e.retryAfter !== undefined ? e.retryAfter : RETRY_DELAYS[retries];
      else throw e;
      if (now() - started + delay >= CHAIN_CAP_MS) throw e;
      retries += 1;
      await wait(delay);
      if (opts.signal && opts.signal.aborted) throw new KitError('aborted', 'The request was cancelled.');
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
    /**
     * Fetch again. A read already running is joined, unless `{after: true}`: then a new read starts
     * and the older answer is dropped, so what shows was read after the caller's write settled.
     * An error stays on screen while it retries (its button shows busy), never flipping to loading.
     */
    refresh(o) {
      if (inflight && !(o && o.after)) return inflight.promise;
      const id = ++seq;
      store.refreshing = true;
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
      store._rev = (store._rev || 0) + 1; // a set always redraws, even an in-place change
      // Nothing loaded yet and nothing set: still loading, not "empty".
      if (next !== undefined || store.state !== 'loading') store.state = isEmpty(next) ? 'empty' : 'ready';
      notify();
    },
    /** Optimistic updaters of a running write: applied now and over every server answer until removed. */
    hold(updater) { pending.add(updater); store.set(updater); },
    release(updater) { pending.delete(updater); },
    /** Redraw from the last server answer with the still-running writes' changes on top (a failed write's rollback). */
    rebase() {
      if (!hasBase) return;
      const shown = overBase();
      store.data = shown;
      store._rev = (store._rev || 0) + 1;
      // An App's `empty` that throws never breaks a rollback (mutate's toast and refetch still run).
      if (store.state !== 'loading' && store.state !== 'error') { try { store.state = isEmpty(shown) ? 'empty' : 'ready'; } catch (e) { console.error(e); } }
      notify();
    },
    get _base() { return hasBase ? base : undefined; },
    set _base(v) { base = v; hasBase = true; },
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
    /** Change the polling period (ms; 0 or null stops it) after the store exists. */
    every(ms) { stopTimer(); opts.every = ms || 0; if (subs.size > 0) startTimer(); },
    _subs: subs,
    _fetch: fetchFn,
  };
  function notify() { for (const fn of [...subs]) { try { fn(store); } catch (e) { console.error(e); } } }
  // The last answer the server gave (or the stored copy): a failed write rolls back to it without the network.
  let base;
  let hasBase = false;
  const overBase = () => { let shown = base; for (const u of pending) { try { shown = u(shown); } catch { /* an updater that cannot apply is skipped */ } } return shown; };
  function accept(data, meta) {
    base = data;
    hasBase = true;
    const shown = overBase();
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
      base = e.data;
      hasBase = true;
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
  s.idOf = idOf;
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
        const b = s._base;
        if (b && Array.isArray(b.items)) s._base = { items: merge([...b.items], p && p.items), total, hasMore: next !== null };
        // Only what the server sent goes on disk, never a row a running write added.
        if (opts.keep !== 'memory') disk.write(k, { v: opts.v ?? 0, at: s.updatedAt, data: s._base ?? s.data, meta: s.meta });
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
  // A new read, never a join: a read already running may have started before the caller's write landed.
  return Promise.all((keys || []).map((k) => { const s = stores.get(String(k)); return s ? s.refresh({ after: true }) : null; }));
}

// ─── mutate: a write that touches one row ───────────────────────────────────────────

const busyButtons = new WeakSet();
const busyKeys = new Set();
const writeKeyOf = (btn) => (btn && btn.dataset && btn.dataset.kitWrite) || null;
/**
 * Every button drawn for a write still running stays busy, even one a redraw just made. Busy is
 * aria-disabled, never the native `disabled`: a disabled button drops the keyboard focus to <body>.
 * The press itself is refused by the busy key / busy button sets.
 */
const setBusy = (b, on) => {
  if (!b || typeof b.setAttribute !== 'function') return;
  if (on) { b.setAttribute('aria-disabled', 'true'); b.setAttribute('aria-busy', 'true'); } else { b.removeAttribute('aria-disabled'); b.removeAttribute('aria-busy'); }
};
function markBusy(root) {
  if (!root || typeof root.querySelectorAll !== 'function' || busyKeys.size === 0) return;
  for (const b of root.querySelectorAll('[data-kit-write]')) {
    if (busyKeys.has(b.dataset.kitWrite)) setBusy(b, true);
  }
}
function unmarkBusy(key) {
  if (!hasDoc || typeof document.querySelectorAll !== 'function') return;
  for (const b of document.querySelectorAll('[data-kit-write]')) {
    if (b.dataset.kitWrite === key) setBusy(b, false);
  }
}

/**
 * `mutate(run, {optimistic?, invalidate?: string[], button?, key?, failed?, toast?, rethrow?})` →
 * `run()`'s result, or undefined when it failed (a toast says so) or the same write is already running.
 * `optimistic(set)` runs first: `set(key, updater)` changes that store at once and keeps the change
 * over any refetch until this write settles. Write updaters so they can run twice (add a row only
 * when its id is missing). On success only the `invalidate` keys refetch; on an error they refetch
 * too (that is the rollback). A timeout or network error says the save could not be confirmed.
 * A button inside a `view` is redrawn by the optimistic change: give it `data-kit-write="<row id>"`
 * (or pass `key`) so a second press on the redrawn button is refused too. `toast: false` leaves the
 * failure to the caller (with `rethrow: true` to catch it).
 */
export async function mutate(run, opts = {}) {
  const btn = opts.button || null;
  const wkey = opts.key != null ? String(opts.key) : writeKeyOf(btn);
  if (wkey !== null && busyKeys.has(wkey)) return undefined;
  if (btn) {
    if (busyButtons.has(btn)) return undefined;
    busyButtons.add(btn);
    setBusy(btn, true);
  }
  if (wkey !== null) busyKeys.add(wkey);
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
    // A refetch that throws (an App's `empty` that fails) never turns a landed save into "Kaydedilemedi".
    await invalidate([...keys]).catch((e) => console.error(e));
    return out;
  } catch (e) {
    for (const [s, u] of held) s.release(u);
    // Roll back at once from the last server answer, whatever the network does next; then refetch.
    for (const s of new Set(held.map(([st]) => st))) s.rebase();
    void invalidate([...keys]).catch((e) => console.error(e));
    if (opts.toast !== false) {
      const w = words();
      const unknown = e && (e.code === 'timeout' || e.code === 'network');
      toast(unknown ? w.notConfirmed : `${opts.failed || w.saveFailed}: ${say(e)}`, { tone: 'bad' });
    }
    if (opts.rethrow) throw e;
    return undefined;
  } finally {
    if (wkey !== null) { busyKeys.delete(wkey); unmarkBusy(wkey); }
    if (btn) {
      busyButtons.delete(btn);
      setBusy(btn, false);
    }
  }
}

// ─── pieces (text only, never HTML) ─────────────────────────────────────────────────

const REFUSED_PROPS = new Set(['innerHTML', 'outerHTML', 'srcdoc', 'insertAdjacentHTML']);
const URL_PROPS = new Set(['href', 'src', 'action', 'formaction', 'formAction', 'xlink:href', 'poster', 'data']);
const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:', 'blob:']);
/** A link is followed only to http(s), mailto, tel, blob or a relative path (plus a data: image as a `src`); the browser's own parse decides. */
function safeUrl(v) {
  try {
    const base = typeof location !== 'undefined' && location.href ? location.href : 'http://app/';
    return SAFE_SCHEMES.has(new URL(String(v), base).protocol);
  } catch { return false; }
}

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
    if (URL_PROPS.has(k) && !safeUrl(v) && !(k === 'src' && /^data:image\/(?:png|jpeg|gif|webp);/i.test(String(v)))) continue;
    // A style string goes through the CSSOM: an App's CSP (style-src 'self') refuses a style attribute.
    if (k === 'style') { if (typeof v === 'string') el.style.cssText = v; else if (typeof v === 'object') Object.assign(el.style, v); continue; }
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
/** What `render` returned, as nodes: nested arrays flattened, null/undefined/booleans dropped, the rest as text. */
const asNodes = (x) => {
  const out = [];
  const walk = (v) => {
    if (v === null || v === undefined || v === false || v === true) return;
    if (Array.isArray(v)) { for (const c of v) walk(c); return; }
    out.push(typeof v === 'object' && typeof v.nodeType === 'number' ? v : document.createTextNode(String(v)));
  };
  walk(x);
  return out;
};

function stateBox(kind, text, extra) {
  return h('div', { class: `kit-state kit-${kind}`, role: kind === 'error' ? 'alert' : 'status', 'aria-busy': kind === 'loading' ? 'true' : null }, h('p', { class: 'kit-state-text' }, text), extra);
}
function retryButton(store) {
  // While the retry runs the button stays (focus stays on it) and says so; the error does not flip to loading.
  const busy = Boolean(store.refreshing);
  return h('button', { type: 'button', class: 'kit-button', 'data-kit-focus': 'retry', 'aria-disabled': busy ? 'true' : null, 'aria-busy': busy ? 'true' : null, onclick: () => { if (!store.refreshing) store.refresh(); } }, busy ? words().loading : words().retry);
}
/** A state slot: a function or a node replaces the kit's box; a string is the text inside the kit's box. */
function slot(value, kind, text, extra, ...args) {
  if (typeof value === 'function') return value(...args);
  if (value !== undefined && value !== null && typeof value === 'object') return value;
  return stateBox(kind, typeof value === 'string' && value ? value : text, extra);
}

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
/** "14:32" today, "dün 14:32" yesterday, "3 Ara 14:32" before that: old numbers never read as today's. */
function stampTime(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const t = fmt.time(d);
  const today = new Date(now());
  if (sameDay(d, today)) return t;
  const y = new Date(today);
  y.setDate(y.getDate() - 1);
  if (sameDay(d, y)) return `${words().yesterday} ${t}`;
  const opts = d.getFullYear() === today.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' };
  return `${fmt.date(d, opts)} ${t}`;
}

function stampLine(store) {
  if (!store.stale && !(store.refreshing && store.fromDisk)) return null;
  const w = words();
  const t = store.updatedAt ? stampTime(store.updatedAt) : '';
  if (store.refreshing) return h('p', { class: 'kit-stamp', role: 'status' }, `${w.stamp(t)} · ${w.refreshing}`);
  if (store.error) return h('p', { class: 'kit-stamp', role: 'status' }, `${w.stamp(t)} · ${w.failed} · `, h('button', { type: 'button', class: 'kit-link', 'data-kit-focus': 'stamp-retry', onclick: () => store.refresh() }, w.retry));
  return h('p', { class: 'kit-stamp' }, w.stamp(t));
}

// Focus survives a redraw: the same kit piece, or the same control inside the same keyed row.
const FOCUSABLE = 'a[href],button,input,select,textarea,[tabindex]';
const canQuery = (el) => el && typeof el.querySelectorAll === 'function';
function rememberFocus(host) {
  if (!hasDoc || !canQuery(host) || typeof host.contains !== 'function') return null;
  const a = document.activeElement;
  if (!a || a === document.body || !host.contains(a)) return null;
  const keyed = typeof a.closest === 'function' ? a.closest('[data-kit-key]') : null;
  const scope = keyed && host.contains(keyed) ? keyed : host;
  return {
    key: scope === host ? null : scope.getAttribute('data-kit-key'),
    row: scope === host ? -1 : [...host.querySelectorAll('[data-kit-key]')].indexOf(scope),
    tag: a.getAttribute('data-kit-focus'),
    index: [...scope.querySelectorAll(FOCUSABLE)].indexOf(a),
  };
}
/**
 * Put the focus back after a redraw, never on <body>: the same kit piece; else the same control in
 * the same row; else that row's first control; when the row is gone (a delete), the row now at its
 * place, else the one before; else the host itself.
 */
function restoreFocus(host, f) {
  if (!f) return;
  const rows = [...host.querySelectorAll('[data-kit-key]')];
  const first = (row) => (row ? row.querySelector(FOCUSABLE) : null);
  let el = null;
  const scope = f.key !== null ? rows.find((e) => e.getAttribute('data-kit-key') === f.key) : host;
  if (scope) {
    el = f.tag ? [...scope.querySelectorAll('[data-kit-focus]')].find((e) => e.getAttribute('data-kit-focus') === f.tag) || null : null;
    if (!el && f.index >= 0) el = scope.querySelectorAll(FOCUSABLE)[f.index] || null;
    if (!el && scope !== host) el = first(scope);
  } else if (rows.length) {
    const at = Math.min(Math.max(f.row, 0), rows.length - 1);
    el = first(rows[at]) || first(rows[at - 1]) || null;
  }
  if (!el && f.key === null && f.tag && rows.length) el = first(rows[rows.length - 1]); // the more button left: the last row
  if (!el) { if (!host.hasAttribute('tabindex')) host.setAttribute('tabindex', '-1'); el = host; }
  if (typeof el.focus === 'function') el.focus({ preventScroll: true });
}

/**
 * `view(host, store, {render, loading?, empty?, error?})` draws the store's state into `host`:
 * loading, empty, error (with Tekrar dene), or `render(data)` plus a stamp line when the data is
 * stale. A string slot is the text inside the kit's own box (the error keeps its Tekrar dene); a
 * node or a function `(error, retry)` replaces the box. A throw from `render` on a stored copy drops
 * that copy and shows loading. Focus and a running write's disabled buttons survive every redraw;
 * nothing is redrawn when nothing changed. Returns unsubscribe.
 */
export function view(host, store, opts = {}) {
  let last = null;
  const draw = () => {
    // `refreshing` changes the screen only on an error (its button) or over a stale or stored copy (the stamp):
    // a background refetch of fresh data never redraws a playing video or an open row.
    const busyShown = store.refreshing && (store.state === 'error' || store.stale || store.fromDisk);
    const sig = [store.state, store.data, store.error, store.stale, busyShown, store.updatedAt, store.meta, store.loadingMore, store.moreError, store._rev];
    if (last && sig.every((v, i) => v === last[i])) return;
    last = sig;
    const w = words();
    let nodes;
    if (store.state === 'loading') nodes = asNodes(slot(opts.loading, 'loading', w.loading, null));
    else if (store.state === 'error') nodes = asNodes(slot(opts.error, 'error', say(store.error), retryButton(store), store.error, () => store.refresh()));
    else {
      const stamp = stampLine(store);
      if (store.state === 'empty') nodes = [...asNodes(slot(opts.empty, 'empty', w.empty, null)), ...asNodes(stamp)];
      else {
        try { nodes = [...asNodes(stamp), ...asNodes(opts.render(store.data, store))]; } catch (e) {
          console.error(e);
          if (store.fromDisk) { last = null; void store.discard(); return; }
          nodes = [stateBox('error', w.broken, retryButton(store))];
        }
      }
    }
    const focus = rememberFocus(host);
    host.replaceChildren(...nodes);
    markBusy(host);
    restoreFocus(host, focus);
  };
  const off = store.subscribe(draw);
  draw();
  return off;
}

/**
 * `list(host, pagesStore, {item, empty?, more?})`: the rows (`item(row)` → a node; each row carries
 * `data-kit-key` from the store's id), then a "Daha fazla · N kaldı" button while more pages exist.
 * Returns unsubscribe.
 */
export function list(host, store, opts = {}) {
  const keyOf = typeof store.idOf === 'function' ? store.idOf : null;
  return view(host, store, {
    loading: opts.loading,
    empty: opts.empty,
    error: opts.error,
    render: (data) => {
      const w = words();
      const rows = h('ul', { class: 'kit-list' }, data.items.map((row) => {
        const k = keyOf ? keyOf(row) : null;
        return h('li', { class: 'kit-row', 'data-kit-key': k === null || k === undefined ? null : String(k) }, opts.item(row));
      }));
      if (!data.hasMore) return rows;
      const left = typeof data.total === 'number' ? Math.max(0, data.total - data.items.length) : null;
      const label = store.loadingMore ? w.loading : store.moreError ? w.retry : left !== null ? `${opts.more || w.more} · ${fmt.num(left)} ${w.left}` : (opts.more || w.more);
      // aria-disabled, not disabled: a disabled button drops the keyboard focus while the page loads.
      const btn = h('button', { type: 'button', class: 'kit-button kit-more', 'data-kit-focus': 'more', 'aria-disabled': store.loadingMore ? 'true' : null, 'aria-busy': store.loadingMore ? 'true' : null, onclick: () => { if (!store.loadingMore) store.more(); } }, label);
      const failed = store.moreError ? h('p', { class: 'kit-stamp', role: 'alert' }, w.moreFailed) : null;
      return [rows, failed, btn];
    },
  });
}

let toastHost = null;
/** `toast(text, {tone?: 'good'|'bad', action?: {label, run}, ms=5000})`: one line in a live region. */
export function toast(text, opts = {}) {
  if (!hasDoc || !document.body) return;
  // An open modal <dialog> sits in the top layer over everything else: the toast goes inside it.
  const modal = typeof document.querySelectorAll === 'function' ? [...document.querySelectorAll('dialog[open]')].filter((d) => typeof d.matches !== 'function' || d.matches(':modal')).pop() : null;
  const parent = modal || document.body;
  if (!toastHost || !toastHost.isConnected || toastHost.parentNode !== parent) {
    if (toastHost && toastHost.isConnected) toastHost.remove();
    toastHost = h('div', { class: 'kit-toasts', role: 'status', 'aria-live': 'polite' });
    parent.appendChild(toastHost);
  }
  const item = h('div', { class: 'kit-toast', role: opts.tone === 'bad' ? 'alert' : null, dataset: opts.tone ? { tone: opts.tone } : {} }, h('span', null, String(text)));
  if (opts.action && typeof opts.action.run === 'function') {
    item.appendChild(h('button', { type: 'button', class: 'kit-link', onclick: () => { item.remove(); opts.action.run(); } }, opts.action.label || words().retry));
  }
  toastHost.appendChild(item);
  // A toast with an action stays long enough to reach its button by keyboard.
  setTimeout(() => item.remove(), opts.ms ?? (opts.action ? 10_000 : 5000));
  return item;
}

// ─── fmt: formatters in the page's language ─────────────────────────────────────────

const dash = '—';
const toDate = (d) => (d instanceof Date ? d : new Date(typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00` : d));
const validDate = (d) => !Number.isNaN(d.getTime());

function makeFmt(loc) {
  const L = typeof loc === 'function' ? loc : () => loc;
  const f = {
    /** 12.345 (tr) / 12,345 (en); `opts` go to Intl.NumberFormat. */
    num(n, opts) { const v = Number(n); return n === null || n === undefined || n === '' || !Number.isFinite(v) ? dash : new Intl.NumberFormat(L(), opts).format(v); },
    /** ₺1.234,50; `currency` defaults to TRY. */
    money(n, currency = 'TRY', opts) { const v = Number(n); return n === null || n === undefined || n === '' || !Number.isFinite(v) ? dash : new Intl.NumberFormat(L(), { style: 'currency', currency, ...opts }).format(v); },
    date(d, opts = { day: 'numeric', month: 'short', year: 'numeric' }) { const x = toDate(d); return d === null || d === undefined || !validDate(x) ? dash : new Intl.DateTimeFormat(L(), opts).format(x); },
    time(d, opts = { hour: '2-digit', minute: '2-digit' }) { const x = toDate(d); return d === null || d === undefined || !validDate(x) ? dash : new Intl.DateTimeFormat(L(), opts).format(x); },
    /** "3 dakika önce" / "in 2 days". */
    rel(d, from = now()) {
      const x = toDate(d);
      if (d === null || d === undefined || !validDate(x)) return dash;
      const s = Math.round((x.getTime() - from) / 1000);
      const steps = [[60, 'second'], [3600, 'minute'], [86400, 'hour'], [604800, 'day'], [2629800, 'week'], [31557600, 'month'], [Infinity, 'year']];
      const div = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2629800, year: 31557600 };
      const unit = steps.find(([lim]) => Math.abs(s) < lim)[1];
      return new Intl.RelativeTimeFormat(L(), { numeric: 'auto' }).format(Math.round(s / div[unit]), unit);
    },
    /** Locale-aware capitals: "istanbul" → "İSTANBUL" under tr. */
    upper(s) { return String(s ?? '').toLocaleUpperCase(L()); },
    /** The same formatters in a fixed language ("tr"): for code with no page, such as a module its tests run in node. */
    in(locale) { return makeFmt(String(locale || 'en')); },
  };
  return f;
}
/** Formatters in the page's language (`<html lang>`); `fmt.in('tr')` fixes the language. */
export const fmt = makeFmt(lang);

export default { KIT_VERSION, KitError, api, say, query, pages, invalidate, mutate, view, list, toast, h, fmt };
