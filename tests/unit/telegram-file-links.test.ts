/**
 * Owner 2026-11-24 ("video bana gelmedi"): the Super answered with `[name](path.mp4)` as a plain
 * link, the prompt promised the file would reach his phone, and only `![alt](path)` did. A plain
 * link to a LOCAL picture, video or PDF now goes as the file itself, through the same guarded
 * read as pictures; one that cannot go gets a "gönderilmedi" line; the text keeps only its name.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { zipOf } from '../helpers/zip.js';
import { picturesOnly } from '../../src/server/telegram/sade.js';
import { markdownImages, markdownToTelegramHtml } from '../../src/lib/telegram/format.js';
import { TelegramTransport } from '../../src/lib/telegram/transport.js';
import { sendAnswerBlocks } from '../../src/server/telegram/blocks.js';

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(32)]);
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');
function png(): Buffer {
  const head = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8); head.write('IHDR', 12, 'latin1'); head.writeUInt32BE(800, 16); head.writeUInt32BE(600, 20);
  return Buffer.concat([head, Buffer.alloc(64)]);
}

let base: string;
let ctxRoot: string;
let outside: string;
const put = (p: string, data: Buffer | string): string => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, data); return p; };
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'tg-file-links-')));
  ctxRoot = join(base, 'brain', '_dream_context');
  outside = join(base, 'elsewhere');
  mkdirSync(ctxRoot, { recursive: true }); mkdirSync(outside, { recursive: true });
});
afterEach(() => { rmSync(base, { recursive: true, force: true }); });

interface Hit { method: string; body: string; files: string[] }
async function fakeBot(): Promise<{ server: Server; url: string; hits: Hit[] }> {
  const hits: Hit[] = [];
  let id = 100;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const files = [...raw.toString('latin1').matchAll(/filename="([^"]+)"/g)].map((m) => m[1]);
      hits.push({ method: (req.url ?? '').split('/').pop() ?? '', body: raw.toString('utf8'), files });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, result: { message_id: ++id, text: '' } }));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, hits };
}
async function run(text: string): Promise<Hit[]> {
  const bot = await fakeBot();
  try {
    const transport = new TelegramTransport({ token: '123:abc', baseUrl: bot.url, timeoutMs: 5000 });
    const ab = { lang: () => 'tr', key: 'k', target: 'super', scope: 'p', contextRoot: ctxRoot, binding: { chatId: 42 }, transport } as never;
    const hub = { send: (_a: unknown, html: string) => transport.sendMessage(42, html), notice: async () => {}, reply: async () => {}, sendButtons: async () => '', rootOf: (a: { contextRoot: string | null }) => a.contextRoot } as never;
    await sendAnswerBlocks(hub, ab, text, 'no-such-session', { snapshot: async () => null, mediaRoots: async () => [], isGitIgnored: () => true });
    return bot.hits;
  } finally { bot.server.close(); }
}

describe('a plain link to a local file (text side)', () => {
  it('is found only for a local picture, video or PDF, never in code, never a web link', () => {
    const md = ['[video](tmp/a.mp4)', '[pdf](tmp/b.pdf)', '[foto](tmp/c.png)', '[web](https://example.com/d.mp4)', '`[kod](tmp/e.mp4)`', '[not](tmp/f.md)', '```', '[fence](g.pdf)', '```'].join('\n');
    expect(markdownImages(md).map((i) => [i.src, !!i.link])).toEqual([['tmp/a.mp4', true], ['tmp/b.pdf', true], ['tmp/c.png', true]]);
  });
  it('hub mode: the link becomes its name, never the path; web and other links stay', () => {
    const html = markdownToTelegramHtml('[Yeni tasarım](_dream_context/tmp/v.mp4)\n[web](https://example.com/x)\n[not](tmp/f.md)', { lang: 'tr', blocks: 'hub' });
    expect(html).toContain('Yeni tasarım');
    expect(html).not.toContain('v.mp4');
    expect(html).toContain('href="https://example.com/x"');
  });
});

describe('a plain link to a local file reaches the fake bot', () => {
  it('video link → sendVideo', async () => {
    put(join(ctxRoot, 'tmp', 'v.mp4'), MP4);
    const hits = await run('[Yeni tasarım](_dream_context/tmp/v.mp4)');
    expect(hits.map((h) => h.method)).toEqual(['sendVideo']);
    expect(hits[0].files).toEqual(['v.mp4']);
    expect(hits[0].body).toContain('Yeni tasarım');
  });
  it('PDF link → sendDocument', async () => {
    put(join(ctxRoot, 'tmp', 'r.pdf'), PDF);
    const hits = await run('[Rapor](_dream_context/tmp/r.pdf)');
    expect(hits.map((h) => h.method)).toEqual(['sendDocument']);
    expect(hits[0].files).toEqual(['r.pdf']);
  });
  it('zip link → sendDocument once, never a picture; one with a key file in it says which', async () => {
    put(join(ctxRoot, 'tmp', 'k.zip'), zipOf(['a.ts']));
    put(join(ctxRoot, 'tmp', 's.zip'), zipOf(['kod/.env']));
    const hits = await run('[Kaynak](_dream_context/tmp/k.zip)');
    expect(hits.map((h) => h.method)).toEqual(['sendDocument']);
    expect(hits[0].files).toEqual(['k.zip']);
    const bad = await run('[Kod](_dream_context/tmp/s.zip)');
    expect(bad.map((h) => h.method)).toEqual(['sendMessage']);
    expect(bad[0].body).toContain('Dosya: Kod (gönderilmedi');
    expect(bad[0].body).toContain('kod/.env');
    expect(picturesOnly('[Kaynak](a/k.zip) ![r](a/r.png)').trim().split('\n')).toEqual(['![r](<a/r.png>)', '[Kaynak](<a/k.zip>)']);
  });
  it('picture link → sendPhoto', async () => {
    put(join(ctxRoot, 'tmp', 'p.png'), png());
    const hits = await run('[Ekran](_dream_context/tmp/p.png)');
    expect(hits.map((h) => h.method)).toEqual(['sendPhoto']);
  });
  it('a missing file and a file outside the project each get a "gönderilmedi" line', async () => {
    put(join(outside, 'uzak.mp4'), MP4);
    const hits = await run(`[Yok](_dream_context/tmp/yok.mp4)\n[Uzak](${join(outside, 'uzak.mp4')})`);
    expect(hits.map((h) => h.method)).toEqual(['sendMessage']);
    expect(hits[0].body).toContain('Dosya: Yok (gönderilmedi: dosya bulunamadı');
    expect(hits[0].body).toContain('Dosya: Uzak (gönderilmedi: proje klasörünün dışında');
  });
  it('a link inside a code span and a web link send nothing', async () => {
    put(join(ctxRoot, 'tmp', 'v.mp4'), MP4);
    const hits = await run('`[kod](_dream_context/tmp/v.mp4)` ve [web](https://example.com/v.mp4)');
    expect(hits).toEqual([]);
  });
});
