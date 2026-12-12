// The off page's automatic wake, RUN (not read): its script in a small fake page. A "Mac is down"
// answer that beats the phone's record on a cold launch must still wake exactly once and never
// tell a keyed phone it has no key; an older text stays on screen when the Mac comes up, never
// armed by itself; a text sent on this page rides the automatic wake it was waiting for.
import { describe, it, expect, beforeEach } from 'vitest';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { renderOfflinePage } from '../../src/server/handsfree-login.js';

const { html } = renderOfflinePage('en', { edge: 'http://edge.test' });
const DATA = /<script type="application\/json" id="dc-data">([\s\S]*?)<\/script>/.exec(html)![1];
const SCRIPT = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
const S = JSON.parse(DATA).strings.en as Record<string, string>;

class El {
  hidden = false; textContent = ''; value = ''; disabled = false; placeholder = '';
  listeners: Record<string, Array<(e: unknown) => void>> = {};
  setAttribute(): void {}
  focus(): void {}
  addEventListener(t: string, f: (e: unknown) => void): void { (this.listeners[t] ||= []).push(f); }
  fire(t: string): void { for (const f of this.listeners[t] ?? []) f({ preventDefault() {} }); }
  requestSubmit(): void { this.fire('submit'); }
}

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 30): Promise<void> { for (let i = 0; i < n; i++) await tick(); }

interface Page {
  els: Record<string, El>;
  wakes: number;
  reloads: number;
  record: Record<string, unknown> | null;
  macUp: boolean;
  wakeAnswer: () => Response;
  releaseIdb: () => void;
  fireWin: (t: string) => void;
  setVisible: (v: boolean) => void;
}

function openPage(opts: { record: Record<string, unknown>; holdIdb?: boolean; navType?: string; local?: Map<string, string> }): Page {
  const els: Record<string, El> = {};
  const dataEl = new El(); dataEl.textContent = DATA;
  const winL: Record<string, Array<() => void>> = {};
  const docL: Record<string, Array<() => void>> = {};
  let held: Array<() => void> = [];
  let idbOpen = !opts.holdIdb;
  const p: Page = {
    els, wakes: 0, reloads: 0, record: opts.record, macUp: false,
    wakeAnswer: () => new Response(JSON.stringify({ result: 'starting' }), { status: 200 }),
    releaseIdb: () => { idbOpen = true; const h = held; held = []; h.forEach((f) => f()); },
    fireWin: (t) => (winL[t] ?? []).forEach((f) => f()),
    setVisible: (v) => { doc.visibilityState = v ? 'visible' : 'hidden'; (docL.visibilitychange ?? []).forEach((f) => f()); },
  };
  const later = (f: () => void) => setTimeout(f, 0);
  const idb = {
    open() {
      const r: { result?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void } = {};
      const db = {
        objectStoreNames: { contains: () => true },
        transaction() {
          const t: { oncomplete?: () => void; onerror?: () => void; objectStore: () => unknown } = {
            objectStore: () => ({
              get() { const q: { result?: unknown; onsuccess?: () => void } = {}; later(() => { q.result = p.record ? structuredClone(p.record) : undefined; q.onsuccess?.(); }); return q; },
              put(v: Record<string, unknown>) { p.record = v; later(() => t.oncomplete?.()); },
            }),
          };
          return t;
        },
      };
      const done = () => later(() => { r.result = db; r.onsuccess?.(); });
      if (idbOpen) done(); else held.push(done);
      return r;
    },
  };
  const doc = {
    visibilityState: 'visible',
    documentElement: { lang: '' },
    title: '',
    getElementById: (id: string) => (id === 'dc-data' ? dataEl : (els[id] ||= new El())),
    addEventListener: (t: string, f: () => void) => { (docL[t] ||= []).push(f); },
  };
  const fetchFn = async (url: string) => {
    if (url === '/api/health') return new Response('{}', { status: p.macUp ? 200 : 530, headers: p.macUp ? { [JSON.parse(DATA).header]: 'mac' } : {} });
    if (url === 'http://edge.test/v1/wake') { p.wakes++; return p.wakeAnswer(); }
    throw new Error('unexpected ' + url);
  };
  const ctx: Record<string, unknown> = {
    document: doc, navigator: { languages: ['en'] },
    location: { hostname: 'abcdefghij.dreamcontext.app', reload: () => { p.reloads++; } },
    performance: { getEntriesByType: () => [{ type: opts.navType ?? 'navigate' }] },
    sessionStorage: { getItem: () => null, removeItem() {}, setItem() {} },
    ...(opts.local ? { localStorage: { getItem: (k: string) => opts.local!.get(k) ?? null, setItem: (k: string, v: string) => { opts.local!.set(k, v); } } } : {}),
    indexedDB: idb, crypto: webcrypto, TextEncoder, btoa, JSON, Date, Math, Number, String, Promise, Error, Uint8Array,
    fetch: fetchFn, AbortController, setTimeout, clearTimeout, setInterval: () => 0,
    addEventListener: (t: string, f: () => void) => { (winL[t] ||= []).push(f); },
  };
  ctx.window = ctx;
  vm.runInNewContext(SCRIPT, ctx);
  return p;
}

let key: { kid: string; key: CryptoKeyPair };
beforeEach(async () => {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair;
  key = { kid: 'kid-aaaaaaaaaaaa', key: pair };
});
const chat = { vault: 'proj', conversationId: '11111111-2222-3333-4444-555555555555', kind: 'chat', title: 'Plan' };

describe('the off page wakes the Mac when the app opens', () => {
  it('a "Mac is down" answer before the record is read: still exactly one wake, never the no-key line', async () => {
    const p = openPage({ record: { v: 1, wakeKey: key }, holdIdb: true });
    p.fireWin('pageshow');
    await settle();
    expect(p.wakes).toBe(0);
    expect(p.els.lead.textContent).not.toBe(S.leadNoKey);
    p.releaseIdb();
    await settle();
    expect(p.wakes).toBe(1);
    expect(p.els.lead.textContent).not.toBe(S.leadNoKey);
    expect(p.els.h.textContent).toBe(S.starting);
  });

  // telefon-handsfree-ayir D3 (Superseded row "AC7 opening the app while a quick run is on…"):
  // with a paired fixed address no run goes quick, so the verify no longer meets on_quick; the
  // page's own on_quick line is held here instead.
  it('a launch whose wake meets a link on a quick address: the quick line with Retry, no progress, no reload', async () => {
    const p = openPage({ record: { v: 1, wakeKey: key } });
    p.wakeAnswer = () => new Response(JSON.stringify({ result: 'on_quick' }), { status: 200 });
    p.fireWin('pageshow');
    await settle();
    expect(p.wakes).toBe(1);
    expect(p.els.h.textContent).toBe(S.quick);
    expect(p.els.retry.hidden).toBe(false);
    expect(p.els.prog.hidden).toBe(true);
    expect(p.reloads).toBe(0);
  });

  it('a reload never wakes by itself', async () => {
    const p = openPage({ record: { v: 1, wakeKey: key }, navType: 'reload' });
    await settle();
    expect(p.wakes).toBe(0);
    expect(p.els.h.textContent).toBe(S.down);
  });

  it('an older text is not armed: the Mac wakes and the text stays on screen with Aç', async () => {
    const pending = { id: 'old-text-id-1', text: 'eski mesaj', savedAt: Date.now() - 3_600_000 };
    const p = openPage({ record: { v: 1, wakeKey: key, lastChat: chat, pending } });
    await settle();
    expect(p.wakes).toBe(1);
    expect((p.record!.pending as { armedAt?: number }).armedAt).toBeUndefined();
    expect(p.els.bub.hidden).toBe(true);
    p.macUp = true;
    p.fireWin('focus');
    await settle();
    expect(p.reloads).toBe(0);
    expect(p.els.h.textContent).toBe(S.upKept);
    expect(p.els.tx.value).toBe('eski mesaj');
    expect(p.els.cf.hidden).toBe(false);
    expect(p.els.retry.hidden).toBe(false);
    expect((p.record!.pending as { armedAt?: number }).armedAt).toBeUndefined();
  });

  it('a text sent on this page that could not reach the Mac rides the automatic wake when the app comes back', async () => {
    const p = openPage({ record: { v: 1, wakeKey: key, lastChat: chat }, navType: 'reload' });
    await settle();
    expect(p.els.h.textContent).toBe(S.down);
    p.wakeAnswer = () => { throw new Error('offline'); };
    p.els.tx.value = 'yeni mesaj';
    p.els.cf.fire('submit');
    await settle();
    expect(p.wakes).toBe(1);
    expect(p.els.h.textContent).toBe(S.unreachable);
    expect((p.record!.pending as { armedAt?: number }).armedAt).toBeUndefined();
    p.wakeAnswer = () => new Response(JSON.stringify({ result: 'starting' }), { status: 200 });
    p.setVisible(false);
    p.setVisible(true);
    await settle();
    expect(p.wakes).toBe(2);
    expect(typeof (p.record!.pending as { armedAt?: number }).armedAt).toBe('number');
    expect(p.els.bt.textContent).toBe('yeni mesaj');
  });
});

// 7 Dec: he opened the app, it woke the Mac, he opened it again within the minute and the edge's
// one-wake-a-minute limit showed "Mac did not open · tried too often" while the Mac was opening.
describe('a wake moments ago is waited for, never shown as a refusal', () => {
  it('a second opening within the minute sends no wake and waits as "opening"', async () => {
    const local = new Map<string, string>();
    const first = openPage({ record: { v: 1, wakeKey: key }, local });
    await settle();
    expect(first.wakes).toBe(1);
    expect(Number(local.get('dc-hf-last-wake'))).toBeGreaterThan(Date.now() - 5_000);
    const again = openPage({ record: { v: 1, wakeKey: key }, local });
    await settle();
    expect(again.wakes).toBe(0);
    expect(again.els.h.textContent).toBe(S.starting);
    expect(again.els.prog.hidden).toBe(false);
  });

  it('a wake the edge did not take (Mac offline, lost) is not remembered: the next opening wakes again', async () => {
    const local = new Map<string, string>();
    const first = openPage({ record: { v: 1, wakeKey: key }, local });
    first.wakeAnswer = () => new Response(JSON.stringify({ error: 'mac_offline' }), { status: 409 });
    await settle();
    expect(first.wakes).toBe(1);
    expect(local.has('dc-hf-last-wake')).toBe(false);
    const again = openPage({ record: { v: 1, wakeKey: key }, local });
    await settle();
    expect(again.wakes).toBe(1);
  });

  it('an opening after the minute wakes again', async () => {
    const local = new Map<string, string>([['dc-hf-last-wake', String(Date.now() - 61_000)]]);
    const p = openPage({ record: { v: 1, wakeKey: key }, local });
    await settle();
    expect(p.wakes).toBe(1);
  });

  it('the edge\'s per-minute 429 keeps the page "opening" with the text armed; a longer limit still says so', async () => {
    const p = openPage({ record: { v: 1, wakeKey: key, lastChat: chat }, navType: 'reload' });
    await settle();
    p.wakeAnswer = () => new Response(JSON.stringify({ error: 'rate_limited', retryAfter: 40 }), { status: 429 });
    p.els.tx.value = 'mesaj';
    p.els.cf.fire('submit');
    await settle();
    expect(p.els.h.textContent).toBe(S.starting);
    expect(p.els.h.textContent).not.toBe(S.refused);
    expect(typeof (p.record!.pending as { armedAt?: number }).armedAt).toBe('number');
    const q = openPage({ record: { v: 1, wakeKey: key }, navType: 'reload' });
    await settle();
    q.wakeAnswer = () => new Response(JSON.stringify({ error: 'rate_limited', retryAfter: 3000 }), { status: 429 });
    q.els.wake.fire('click');
    await settle();
    expect(q.els.h.textContent).toBe(S.refused);
    expect(q.els.lead.textContent).toContain('3000');
  });
});
