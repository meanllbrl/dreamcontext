/** A file the phone already keeps is not sent again, whichever header the question arrives in. */
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FILE_HAVE_HEADER, FILE_TAG_HEADER, fileEtag, serveMedia } from '../../src/server/media.js';

let dir = '';
let server: Server;
let url = '';
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'media-unchanged-'));
  const f = join(dir, 'a.mp3');
  writeFileSync(f, 'abcdefghij');
  server = createServer((req, res) => serveMedia(req, res, f, 10, 'audio/mpeg', 'private, no-cache', fileEtag(statSync(f))));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

describe('a file already on the phone', () => {
  it('carries its tag under our own name and answers our own question with no body', async () => {
    const first = await fetch(url, { headers: { Range: 'bytes=0-9' } });
    const tag = first.headers.get(FILE_TAG_HEADER)!;
    expect([first.status, await first.text(), tag]).toEqual([206, 'abcdefghij', first.headers.get('ETag')]);
    const again = await fetch(url, { headers: { [FILE_HAVE_HEADER]: tag } });
    expect([again.status, await again.text(), again.headers.get(FILE_TAG_HEADER)]).toEqual([204, '', tag]);
  });

  it('sends the file when the copy is an old one, and still answers a browser with a 304', async () => {
    const old = await fetch(url, { headers: { [FILE_HAVE_HEADER]: 'W/"old"' } });
    expect([old.status, await old.text()]).toEqual([200, 'abcdefghij']);
    const browser = await fetch(url, { headers: { 'If-None-Match': old.headers.get('ETag')! } });
    expect(browser.status).toBe(304);
  });
});
