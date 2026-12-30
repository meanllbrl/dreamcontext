import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, statSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { photoVersion } from '../../src/lib/agents/photo-version.js';
import { sendPhotoFile } from '../../src/server/routes/automations.js';

/** A captured response: status, headers and the body length it ended with. */
function fakeRes() {
  const out: { status?: number; headers: Record<string, unknown>; bytes: number } = { headers: {}, bytes: 0 };
  const res = {
    writeHead(status: number, headers: Record<string, unknown> = {}) { out.status = status; out.headers = headers; return res; },
    setHeader() { return res; },
    end(body?: Buffer | string) { out.bytes = body ? body.length : 0; return res; },
  } as unknown as ServerResponse;
  return { res, out };
}

const req = (etag?: string, url = '/') => ({ url, headers: etag ? { 'if-none-match': etag } : {} }) as unknown as IncomingMessage;

describe('sendPhotoFile caching', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'photo-cache-'));
    file = join(dir, 'fixture-agent.png');
    writeFileSync(file, Buffer.alloc(2048, 1));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('revalidates instead of storing nothing: no-cache + ETag, never no-store', async () => {
    const { res, out } = fakeRes();
    await sendPhotoFile(res, file, req());
    expect(out.status).toBe(200);
    expect(out.headers['Cache-Control']).toBe('private, no-cache');
    expect(typeof out.headers.ETag).toBe('string');
    expect(out.bytes).toBe(2048);
  });

  it('answers 304 with no body for an unchanged photo', async () => {
    const first = fakeRes();
    await sendPhotoFile(first.res, file, req());
    const second = fakeRes();
    await sendPhotoFile(second.res, file, req(first.out.headers.ETag as string));
    expect(second.out.status).toBe(304);
    expect(second.out.bytes).toBe(0);
  });

  it('a replaced photo sends the new bytes, not a 304', async () => {
    const first = fakeRes();
    await sendPhotoFile(first.res, file, req());
    writeFileSync(file, Buffer.alloc(4096, 2));
    const later = new Date(Date.now() + 5_000);
    utimesSync(file, later, later);
    const second = fakeRes();
    await sendPhotoFile(second.res, file, req(first.out.headers.ETag as string));
    expect(second.out.status).toBe(200);
    expect(second.out.bytes).toBe(4096);
  });

  const KEEP = 'private, max-age=31536000, immutable';
  const cacheOf = async (url: string) => {
    const { res, out } = fakeRes();
    await sendPhotoFile(res, file, req(undefined, url));
    return out.headers['Cache-Control'];
  };

  it('an address that names the file\'s own version is kept for good, and only by this browser', async () => {
    const v = photoVersion(file)!;
    expect(await cacheOf(`/p?v=${v}&thumb=256`)).toBe(KEEP);
    // The phone's stamp is the file's time.
    expect(await cacheOf(`/p?v=${Math.round(statSync(file).mtimeMs)}`)).toBe(KEEP);
  });

  it('a replaced photo has another version, and its old address is no longer kept', async () => {
    const old = photoVersion(file)!;
    writeFileSync(file, Buffer.alloc(4096, 2));
    expect(photoVersion(file)).not.toBe(old);
    expect(await cacheOf(`/p?v=${old}`)).toBe('private, no-cache');
  });

  it('no photo is a plain 404, with no version', async () => {
    const { res, out } = fakeRes();
    await sendPhotoFile(res, null, req());
    expect(out.status).toBe(404);
    expect(photoVersion(join(dir, 'gone.png'))).toBeNull();
  });
});
