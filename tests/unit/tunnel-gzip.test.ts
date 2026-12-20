import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  acceptsGzip, compressibleType, gzipBody, gzipCacheStats, gzipStatic, gzipStream, gzipWanted,
  resetGzipCacheForTests, MIN_GZIP_BYTES,
} from '../../src/server/tunnel-gzip.js';
import { markPhoneSocket, markShareSocket } from '../../src/server/phone-origin.js';
import { sendJson } from '../../src/server/middleware.js';
import { serveStatic } from '../../src/server/static.js';

/** A request on a socket: `phone` / `share` mark it as the tunnel's, `loop` leaves it the laptop's. */
function req(on: 'phone' | 'share' | 'loop' | 'tailnet', ae: string | null = 'gzip, deflate, br', extra: Partial<IncomingMessage> = {}): IncomingMessage {
  const socket = { remoteAddress: on === 'tailnet' ? '100.101.102.103' : '127.0.0.1' };
  if (on === 'phone') markPhoneSocket(socket);
  if (on === 'share') markShareSocket(socket);
  return { method: 'GET', url: '/', headers: { host: 'localhost:4173', ...(ae === null ? {} : { 'accept-encoding': ae }) }, socket, ...extra } as unknown as IncomingMessage;
}

const BIG = JSON.stringify({ rows: Array.from({ length: 400 }, (_, i) => ({ i, text: 'a line the phone reads' })) });

describe('who gets gzip', () => {
  it('a tunnel (phone, live link, App host) or tailnet request that accepts gzip; never the laptop', () => {
    expect(gzipWanted(req('phone'))).toBe(true);
    expect(gzipWanted(req('share'))).toBe(true);
    expect(gzipWanted(req('tailnet'))).toBe(true);
    expect(gzipWanted(req('loop'))).toBe(false);
    expect(gzipWanted(req('phone', null))).toBe(false);
    expect(gzipWanted(req('phone', 'br'))).toBe(false);
    expect(gzipWanted(req('phone', 'gzip, extra', { method: 'HEAD' }))).toBe(false);
    expect(gzipWanted(null)).toBe(false);
  });

  it('reads Accept-Encoding the way HTTP does (q=0 refuses)', () => {
    expect(acceptsGzip('gzip')).toBe(true);
    expect(acceptsGzip('br;q=1, gzip;q=0.5')).toBe(true);
    expect(acceptsGzip('gzip;q=0')).toBe(false);
    expect(acceptsGzip('*')).toBe(true);
    expect(acceptsGzip('identity')).toBe(false);
    expect(acceptsGzip(undefined)).toBe(false);
  });

  it('only text types, never a stream or an already compressed type', () => {
    expect(compressibleType('application/json')).toBe(true);
    expect(compressibleType('application/javascript; charset=utf-8')).toBe(true);
    expect(compressibleType('text/css; charset=utf-8')).toBe(true);
    expect(compressibleType('image/svg+xml')).toBe(true);
    expect(compressibleType('text/event-stream')).toBe(false);
    expect(compressibleType('image/png')).toBe(false);
    expect(compressibleType('font/woff2')).toBe(false);
    expect(compressibleType(undefined)).toBe(false);
  });
});

describe('gzipBody', () => {
  it('gzips a big text body for the phone; Content-Length follows the gzip; Vary is set', () => {
    const out = gzipBody(req('phone'), 200, BIG, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(BIG) });
    expect(out.headers['Content-Encoding']).toBe('gzip');
    expect(out.headers.Vary).toBe('Accept-Encoding');
    expect(out.headers['Content-Length']).toBe((out.body as Buffer).length);
    expect((out.body as Buffer).length).toBeLessThan(Buffer.byteLength(BIG) / 5);
    expect(gunzipSync(out.body as Buffer).toString()).toBe(BIG);
  });

  it('leaves the laptop, small bodies, 304s, binary and already encoded bodies untouched', () => {
    const h = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(BIG) };
    for (const [r, s, b, hh] of [
      [req('loop'), 200, BIG, h],
      [req('phone'), 200, 'x'.repeat(MIN_GZIP_BYTES - 1), h],
      [req('phone'), 304, BIG, h],
      [req('phone'), 206, BIG, { ...h, 'Content-Range': 'bytes 0-99/5000' }],
      [req('phone'), 200, BIG, { ...h, 'Content-Type': 'image/png' }],
      [req('phone'), 200, BIG, { ...h, 'Content-Encoding': 'br' }],
    ] as const) {
      const out = gzipBody(r, s, b, hh);
      expect(out.body).toBe(b);
      expect(out.headers).toBe(hh);
    }
  });
});

function fakeRes(reqOf?: IncomingMessage) {
  const out = { status: 0, headers: {} as Record<string, unknown>, body: undefined as Buffer | string | undefined };
  const res = {
    req: reqOf,
    writeHead(s: number, h: Record<string, unknown>) { out.status = s; out.headers = h; },
    end(b?: Buffer | string) { out.body = b; },
  } as unknown as ServerResponse;
  return { res, out };
}

describe('sendJson over the tunnel', () => {
  it('gzips for the phone even when the caller passed no req (read off res.req); the laptop gets plain JSON', () => {
    const phone = fakeRes(req('phone'));
    sendJson(phone.res, 200, JSON.parse(BIG));
    expect(phone.out.headers['Content-Encoding']).toBe('gzip');
    expect(gunzipSync(phone.out.body as Buffer).toString()).toBe(BIG);

    const laptop = fakeRes(req('loop'));
    sendJson(laptop.res, 200, JSON.parse(BIG));
    expect(laptop.out.headers['Content-Encoding']).toBeUndefined();
    expect(laptop.out.body).toBe(BIG);
  });

  it('a 304 for an unchanged poll stays a bodyless 304 for the phone', () => {
    const a = fakeRes();
    const r = req('phone');
    sendJson(a.res, 200, JSON.parse(BIG), r);
    const etag = String(a.out.headers.ETag);
    const b = fakeRes();
    sendJson(b.res, 200, JSON.parse(BIG), req('phone', 'gzip', { headers: { 'accept-encoding': 'gzip', 'if-none-match': etag } as never }));
    expect(b.out.status).toBe(304);
    expect(b.out.body).toBeUndefined();
  });
});

describe('gzipStream (App files and App backends)', () => {
  it('gzips a text answer with a flushing stream, drops Content-Length, weakens a strong ETag', () => {
    const z = gzipStream(req('share'), 200, { 'content-type': 'text/html', 'content-length': '5000', etag: '"abc"' });
    expect(z).not.toBeNull();
    expect(z!.headers['Content-Encoding']).toBe('gzip');
    expect(z!.headers['content-length']).toBeUndefined();
    expect(z!.headers.etag).toBe('W/"abc"');
    z!.gz.destroy();
  });

  it('leaves the laptop, an event stream, an encoded body and a tiny one alone', () => {
    expect(gzipStream(req('loop'), 200, { 'content-type': 'text/html' })).toBeNull();
    expect(gzipStream(req('share'), 200, { 'content-type': 'text/event-stream' })).toBeNull();
    expect(gzipStream(req('share'), 200, { 'content-type': 'text/html', 'content-encoding': 'gzip' })).toBeNull();
    expect(gzipStream(req('share'), 200, { 'content-type': 'text/html', 'content-length': '10' })).toBeNull();
    expect(gzipStream(req('share'), 204, { 'content-type': 'text/html' })).toBeNull();
    expect(gzipStream(req('share'), 206, { 'content-type': 'text/plain', 'content-range': 'bytes 0-99/5000' })).toBeNull();
    expect(gzipStream(req('share'), 200, { 'content-type': 'text/plain', 'content-range': 'bytes 0-99/5000' })).toBeNull();
  });
});

describe('gzipStatic: compressed once, kept, recompressed when the file changes', () => {
  beforeEach(() => resetGzipCacheForTests());

  it('one compression for two asks at once; a new mtime compresses again', async () => {
    const raw = Buffer.from(BIG);
    const [a, b] = await Promise.all([gzipStatic('/x/app.js', raw, 1), gzipStatic('/x/app.js', raw, 1)]);
    expect(a).toBe(b);
    expect(gunzipSync(a).toString()).toBe(BIG);
    expect(gzipCacheStats()).toEqual({ files: 1, bytes: a.length });
    const c = await gzipStatic('/x/app.js', raw, 2);
    expect(c).not.toBe(a);
    expect(gzipCacheStats().files).toBe(1);
  });
});

describe('serveStatic over the tunnel', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'dc-gzip-static-'));
    writeFileSync(join(dir, 'index.html'), `<!doctype html><head></head><body>${'<p>row</p>'.repeat(300)}</body>`);
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets', 'main-HASH.js'), `export const rows = ${BIG};`);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function serve(r: IncomingMessage, url: string): Promise<{ status?: number; headers?: Record<string, unknown>; body: Buffer }> {
    (r as { url: string }).url = url;
    return new Promise((resolve) => {
      const captured: { status?: number; headers?: Record<string, unknown> } = {};
      const sink = new PassThrough();
      const chunks: Buffer[] = [];
      const res = {
        writeHead(s: number, h: Record<string, unknown>) { captured.status = s; captured.headers = h; },
        end(b?: Buffer | string) { if (b) chunks.push(Buffer.from(b)); resolve({ ...captured, body: Buffer.concat(chunks) }); },
      } as unknown as ServerResponse;
      void sink;
      serveStatic(r, res, dir);
    });
  }

  it('a hashed script goes gzipped to the phone and plain to the laptop, same bytes inside', async () => {
    const phone = await serve(req('phone'), '/assets/main-HASH.js');
    expect(phone.headers?.['Content-Encoding']).toBe('gzip');
    expect(phone.headers?.['Cache-Control']).toBe('public, max-age=31536000, immutable');
    const laptop = await serve(req('loop'), '/assets/main-HASH.js');
    expect(laptop.headers?.['Content-Encoding']).toBeUndefined();
    expect(gunzipSync(phone.body).equals(laptop.body)).toBe(true);
  });

  it('index.html (it carries the surface marker) is gzipped as it goes, with the marker inside', async () => {
    const phone = await serve(req('phone', 'gzip', { headers: { host: 'x', accept: 'text/html', 'accept-encoding': 'gzip' } as never }), '/');
    expect(phone.headers?.['Content-Encoding']).toBe('gzip');
    expect(gunzipSync(phone.body).toString()).toContain('name="dreamcontext-surface"');
  });
});
