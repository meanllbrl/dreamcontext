/**
 * His pictures, voice notes and clips on the phone (owner 2026-12-27): downloaded once, kept on the
 * phone, and only asked about after that. Runs the generated worker with the platform's own
 * Response, Headers and Blob, against a Mac that answers by tag and by range as `serveMedia` does.
 */
import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { FILE_CACHE, FILE_CACHE_MAX, FILE_CHECK_MS, FILE_INDEX_KEY, SHELL_CACHE, serviceWorkerSource, swCachesFile, swRange } from '../../src/server/handsfree-sw.js';

const O = 'https://phone.example.com';
const VOICE = `${O}/api/agent/file?path=notes%2Fa.mp3&raw=1&vault=proj`;

function phone() {
  const handlers: Record<string, (e: unknown) => void> = {};
  const store = new Map<string, Map<string, Response>>();
  const mac = { body: 'abcdefghij', tag: 'W/"1"', up: true, status: 0, ours: true, sent: 0, asked: [] as string[], type: 'audio/mpeg', bareEdge: false };
  const clock = { now: 1_000_000 };
  const cacheOf = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name)!;
    const key = (k: string | { url: string }) => (typeof k === 'string' ? k : k.url);
    return {
      match: async (k: string | { url: string }) => m.get(key(k))?.clone(),
      put: async (k: string, r: Response) => { m.set(k, r); },
      delete: async (k: string | { url: string }) => m.delete(key(k)),
      keys: async () => [...m.keys()].map((url) => ({ url })),
    };
  };
  const fetchMac = async (input: string | { url: string; headers: Headers }, init?: { headers?: Record<string, string> }) => {
    if (!mac.up) throw new Error('offline');
    const h = new Headers(typeof input === 'string' ? init?.headers : input.headers);
    const headers: Record<string, string> = { 'Content-Type': mac.type, ...(mac.bareEdge ? {} : { ETag: mac.tag }), 'X-Dreamcontext-File-Tag': mac.tag, ...(mac.ours ? { 'X-Dreamcontext-Surface': 'mac' } : {}) };
    if (mac.status) { mac.asked.push(String(mac.status)); return new Response('no', { status: mac.status, headers }); }
    if (h.get('X-Dreamcontext-File-Have') === mac.tag) { mac.asked.push('204'); return new Response(null, { status: 204, headers }); }
    if (!mac.bareEdge && h.get('If-None-Match') === mac.tag) { mac.asked.push('304'); return new Response(null, { status: 304, headers }); }
    const part = swRange(h.get('Range'), mac.body.length);
    if (part && part !== 'none') {
      const b = mac.body.slice(part.start, part.end + 1);
      mac.sent += b.length; mac.asked.push('206');
      return new Response(b, { status: 206, headers: { ...headers, 'Content-Length': String(b.length), 'Content-Range': `bytes ${part.start}-${part.end}/${mac.body.length}` } });
    }
    mac.sent += mac.body.length; mac.asked.push('200');
    return new Response(mac.body, { status: 200, headers: { ...headers, 'Content-Length': String(mac.body.length) } });
  };
  class FakeDate extends Date { static now() { return clock.now; } }
  const start = () => runInNewContext(serviceWorkerSource('testver'), {
    self: { addEventListener: (n: string, fn: (e: unknown) => void) => { handlers[n] = fn; }, skipWaiting: () => undefined, location: { origin: O }, clients: { claim: async () => undefined, matchAll: async () => [] } },
    fetch: fetchMac,
    caches: { open: async (n: string) => cacheOf(n), match: async () => undefined, keys: async () => [...store.keys()], delete: async (n: string) => store.delete(n) },
    Response, Headers, Blob, ReadableStream, AbortController, setTimeout, clearTimeout, URL, Date: FakeDate,
  });
  start();
  const get = async (url = VOICE, range?: string, mode = 'no-cors', leave = false) => {
    let answer: Promise<Response> | null = null;
    const waits: Promise<unknown>[] = [];
    handlers.fetch({ request: { url, mode, method: 'GET', headers: new Headers(range ? { Range: range } : {}) }, respondWith: (p: Promise<Response>) => { answer = p; }, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
    if (!answer) return null;
    const res = await (answer as Promise<Response>);
    if (leave) await res.body!.cancel();
    const text = leave ? '' : await res.text();
    await Promise.all(waits);
    return { status: res.status, text, range: res.headers.get('Content-Range') };
  };
  const files = () => new Map([...(store.get(FILE_CACHE) ?? new Map<string, Response>())].filter(([k]) => k !== FILE_INDEX_KEY));
  return { mac, clock, get, files, store, restart: start, handlers, later: () => { clock.now += FILE_CHECK_MS + 1; } };
}

describe('which requests are a file of his', () => {
  it('the bytes of a file or a voice note, never a page, a probe, a text preview or another site', () => {
    const yes = [VOICE, `${O}/api/agent/file?path=a.png&raw=1&thumb=1024`, `${O}/api/agent/voice/take/vt_ab12/audio?vault=proj`];
    const no = [`${O}/api/agent/file?path=a.md`, `${VOICE}&probe=1`, `${VOICE}&page=1`, `${O}/api/agent/voice/take/vt_ab12`, `${O}/api/threads`, VOICE.replace('phone.', 'other.')];
    for (const u of yes) expect(swCachesFile('GET', u, O), u).toBe(true);
    for (const u of no) expect(swCachesFile('GET', u, O), u).toBe(false);
    expect(swCachesFile('POST', VOICE, O)).toBe(false);
  });
  it('reads a range as the Mac does', () => {
    expect(swRange(null, 10)).toBeNull();
    expect(swRange('bytes=0-1', 10)).toEqual({ start: 0, end: 1 });
    expect(swRange('bytes=4-', 10)).toEqual({ start: 4, end: 9 });
    expect(swRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
    expect(swRange('bytes=10-', 10)).toBe('none');
  });
});

describe('downloaded once', () => {
  it('the second look downloads nothing, after the app was closed too', async () => {
    const p = phone();
    expect((await p.get())?.text).toBe('abcdefghij');
    p.restart();
    expect((await p.get())?.text).toBe('abcdefghij');
    expect(p.mac.asked).toEqual(['200', '204']);
    expect(p.mac.sent).toBe(10);
  });

  it('downloads nothing twice when the way to the Mac drops ETag and If-None-Match', async () => {
    const p = phone();
    p.mac.bareEdge = true;
    await p.get(VOICE, 'bytes=0-9');
    p.restart();
    expect((await p.get(VOICE, 'bytes=0-9'))?.text).toBe('abcdefghij');
    expect(p.mac.asked).toEqual(['206', '204']);
    expect(p.mac.sent).toBe(10);
    Object.assign(p.mac, { body: 'new', tag: 'W/"2"' });
    p.later();
    expect((await p.get())?.text).toBe('new');
  });

  it('a voice note the player asks for in parts is kept from the part that is the whole, then played from the phone', async () => {
    const p = phone();
    await p.get(VOICE, 'bytes=0-1');
    expect(p.files().size).toBe(0);
    await p.get(VOICE, 'bytes=0-9');
    expect(p.files().size).toBe(1);
    p.later();
    expect(await p.get(VOICE, 'bytes=0-1')).toEqual({ status: 206, text: 'ab', range: 'bytes 0-1/10' });
    // One play asks for several parts: one question to the Mac covers them.
    expect(await p.get(VOICE, 'bytes=4-')).toEqual({ status: 206, text: 'efghij', range: 'bytes 4-9/10' });
    expect((await p.get(VOICE, 'bytes=99-'))?.status).toBe(416);
    expect(p.mac.asked).toEqual(['206', '206', '204']);
  });

  it('a clip is kept when it was read to its end, and one left halfway is not', async () => {
    const p = phone();
    p.mac.type = 'video/mp4';
    await p.get(VOICE, 'bytes=0-9', 'no-cors', true);
    expect(p.files().size).toBe(0);
    expect(await p.get(VOICE, 'bytes=0-9')).toEqual({ status: 206, text: 'abcdefghij', range: 'bytes 0-9/10' });
    expect(p.files().size).toBe(1);
    expect((await p.get(VOICE, 'bytes=0-1'))?.text).toBe('ab');
    expect(p.mac.asked.at(-1)).toBe('204');
  });

  it('a file that changed is never shown old', async () => {
    const p = phone();
    await p.get();
    Object.assign(p.mac, { body: 'new', tag: 'W/"2"' });
    p.later();
    expect((await p.get())?.text).toBe('new');
    p.later();
    expect((await p.get())?.text).toBe('new');
    Object.assign(p.mac, { body: 'newer', tag: 'W/"3"' });
    p.later();
    expect(await p.get(VOICE, 'bytes=0-1')).toEqual({ status: 206, text: 'ne', range: 'bytes 0-1/5' });
  });

  it('a file deleted on the Mac, or no longer his to see, leaves the phone', async () => {
    for (const status of [404, 401, 403]) {
      const p = phone();
      await p.get();
      p.mac.status = status;
      expect((await p.get())?.status).toBe(status);
      expect(p.files().size).toBe(0);
    }
  });

  it('a phone the Mac no longer knows keeps none of them', async () => {
    const p = phone();
    await p.get();
    await p.get(`${VOICE}&n=2`);
    p.mac.status = 401;
    await p.get();
    expect(p.files().size).toBe(0);
  });

  it('several at once are all kept and all counted', async () => {
    const p = phone();
    await Promise.all([1, 2, 3, 4, 5].map((n) => p.get(`${VOICE}&n=${n}`)));
    expect(p.files().size).toBe(5);
    expect(JSON.parse(await p.store.get(FILE_CACHE)!.get(FILE_INDEX_KEY)!.clone().text())).toHaveLength(5);
  });

  it('a Mac that cannot be reached leaves him what the phone has', async () => {
    const p = phone();
    await p.get();
    p.mac.up = false;
    expect((await p.get())?.text).toBe('abcdefghij');
    Object.assign(p.mac, { up: true, status: 530, ours: false });
    expect((await p.get())?.text).toBe('abcdefghij');
    expect(p.files().size).toBe(1);
  });

  it('keeps nothing of an error or of a tunnel\'s own page', async () => {
    const p = phone();
    p.mac.status = 404;
    await p.get();
    Object.assign(p.mac, { status: 0, ours: false });
    await p.get();
    expect(p.files().size).toBe(0);
  });

  it('a file opened as a page of its own goes to the Mac', async () => {
    expect(await phone().get(VOICE, undefined, 'navigate')).toBeNull();
  });

  it('the oldest go first past the count, and a new version of the worker keeps the rest', async () => {
    const p = phone();
    for (let i = 0; i < FILE_CACHE_MAX + 2; i++) await p.get(`${VOICE}&n=${i}`);
    expect(p.files().size).toBe(FILE_CACHE_MAX);
    expect(p.files().has(`${VOICE}&n=0`)).toBe(false);
    p.store.set('dc-hf-offline-old', new Map());
    let done: Promise<unknown> = Promise.resolve();
    p.handlers.activate({ waitUntil: (x: Promise<unknown>) => { done = x; } });
    await done;
    expect(p.files().size).toBe(FILE_CACHE_MAX);
    expect(p.store.has('dc-hf-offline-old')).toBe(false);
  });

  it('goes with the kept app when the Mac ends the phone\'s session', () => {
    expect(serviceWorkerSource('v')).toMatch(/caches\.delete\(SHELL\);\s+await caches\.delete\(PHOTOS\);\s+await caches\.delete\(FILES\);/);
    expect(SHELL_CACHE).not.toBe(FILE_CACHE);
  });
});
