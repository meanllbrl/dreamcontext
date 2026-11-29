import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createWhiteboard, mutateWhiteboard, readWhiteboard, whiteboardsDir } from '../../src/lib/whiteboards/store.js';
import { liveElements } from '../../src/lib/whiteboards/ops.js';
import { mockupOf } from '../../src/lib/whiteboards/sections.js';
import type { WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';
import {
  MOCKUP_CSP,
  MOCKUP_MAX_HEIGHT_PX,
  measureHeight,
  runMockup,
  serveMockups,
  withMockupLock,
  type MockupRequest,
  type MockupShooter,
} from '../../src/lib/whiteboards/mockup.js';

/**
 * The mockup engine with bytes (plan C5-C8): store containment, the server's isolation, the
 * machine lock and the stored-source check, with a fake shooter (a real one runs in the
 * integration test when Chromium exists).
 */

/** A real-shaped PNG (header + IHDR) of w x h, padded past the 64-byte floor. */
function png(w: number, h: number, salt = 0): Buffer {
  const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const ihdr = Buffer.alloc(17);
  ihdr.write('IHDR', 0);
  ihdr.writeUInt32BE(w, 4);
  ihdr.writeUInt32BE(h, 8);
  ihdr[12] = 8;
  ihdr[13] = 6;
  return Buffer.concat([head, ihdr, Buffer.alloc(64, salt)]);
}

let root: string;
let slug: string;
let lockPath: string;
let shots: string[];
let salt: number;
const shooter: MockupShooter = async (_dir, rel, width, height) => {
  shots.push(rel);
  const h = height ?? 700;
  return { png: png(width * 2, h * 2, ++salt), height: h };
};
const html = (name: string, body = '<h1>Ekran</h1>') => ({ name, bytes: Buffer.from(`<!doctype html><body>${body}</body>`) });
const req = (o: Partial<MockupRequest>): MockupRequest => ({ sources: [], kit: [], section: null, place: { anchor: {} }, width: 390, height: null, tag: 'ekranlar', ...o });
const boardDir = () => join(whiteboardsDir(root), slug);
const boardFile = () => join(boardDir(), `${slug}.excalidraw.md`);
const deps = () => ({ shooter, lockPath });

beforeEach(() => {
  root = join(mkdtempSync(join(tmpdir(), 'dc-wb-mockup-')), '_dream_context');
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  slug = createWhiteboard(root, 'Maket').slug;
  lockPath = join(root, '..', 'locks', 'mockup.lock');
  shots = [];
  salt = 0;
});
afterEach(() => rmSync(join(root, '..'), { recursive: true, force: true }));

describe('runMockup: store, shoot, place', () => {
  it('stores both sources under mockups/<tag>/, places two tagged pictures with dcMockup, returns their PNG paths', async () => {
    const r = await runMockup(root, slug, req({ sources: [html('a.html'), html('b.html')] }), deps());
    expect(readFileSync(join(boardDir(), 'mockups', 'ekranlar', 'a.html'), 'utf8')).toContain('Ekran');
    expect(r.pictures).toHaveLength(2);
    expect(r.touched).toEqual(r.pictures.map((p) => p.id));
    for (const p of r.pictures) expect(p.file).toMatch(new RegExp(`^whiteboards/${slug}/files/[0-9a-f]+\\.png$`));
    const els = liveElements(readWhiteboard(root, slug).board.elements);
    expect(els).toHaveLength(2);
    expect(els.map((e) => mockupOf(e)!.src)).toEqual(['mockups/ekranlar/a.html', 'mockups/ekranlar/b.html']);
    expect(els.every((e) => (e.customData as Record<string, unknown>).dcTag === 'ekranlar')).toBe(true);
    expect(els[0].width).toBe(390);
    // Side by side, not on top of each other.
    expect(els[1].x).toBeGreaterThanOrEqual(els[0].x + 390);
  });

  it('several screens placed --below a group go side by side in one row, 40 px apart (bench t5 stacked them)', async () => {
    await runMockup(root, slug, req({ sources: [html('wide.html')], width: 600, tag: 'r11' }), deps());
    const r = await runMockup(root, slug, req({ sources: [html('s1.html'), html('s2.html'), html('s3.html'), html('s4.html')], place: { anchor: { below: 'r11' } }, tag: 'r12' }), deps());
    const byId = new Map(liveElements(readWhiteboard(root, slug).board.elements).map((e) => [e.id, e]));
    const row = r.pictures.map((p) => byId.get(p.id)!);
    const wide = [...byId.values()].find((e) => (e.customData as Record<string, unknown>).dcTag === 'r11')!;
    expect(new Set(row.map((e) => e.y)).size).toBe(1);
    expect(row[0].y).toBeGreaterThanOrEqual(wide.y + wide.height);
    for (let i = 1; i < row.length; i++) expect(row[i].x).toBe(row[i - 1].x + 390 + 40);
  });

  it('--refresh of one id shoots only its stored source and swaps it in place', async () => {
    const r = await runMockup(root, slug, req({ sources: [html('a.html'), html('b.html')] }), deps());
    const [a, b] = r.pictures;
    const before = liveElements(readWhiteboard(root, slug).board.elements);
    writeFileSync(join(boardDir(), 'mockups', 'ekranlar', 'b.html'), '<!doctype html><body>yeni</body>');
    shots = [];
    const r2 = await runMockup(root, slug, req({ place: { refresh: { ids: [b.id] } }, tag: 'refresh' }), deps());
    expect(shots).toEqual(['ekranlar/b.html']);
    expect(r2.pictures.map((p) => p.id)).toEqual([b.id]);
    const after = liveElements(readWhiteboard(root, slug).board.elements);
    const pick = (els: WhiteboardElement[], id: string) => els.find((e) => e.id === id)!;
    expect(pick(after, a.id)).toEqual(pick(before, a.id));
    expect(pick(after, b.id).fileId).not.toBe(pick(before, b.id).fileId);
    expect([pick(after, b.id).x, pick(after, b.id).y]).toEqual([pick(before, b.id).x, pick(before, b.id).y]);
  });

  it('--replace swaps one picture with a new source and keeps its place and tag', async () => {
    const r = await runMockup(root, slug, req({ sources: [html('a.html')] }), deps());
    const id = r.pictures[0].id;
    const r2 = await runMockup(root, slug, req({ sources: [html('a2.html')], place: { replaceId: id } }), deps());
    expect(r2.pictures[0].id).toBe(id);
    const el = liveElements(readWhiteboard(root, slug).board.elements).find((e) => e.id === id)!;
    expect(mockupOf(el)!.src).toBe('mockups/ekranlar/a2.html');
  });

  it('--replace and --refresh without a width keep the width the picture was shot at (review r1)', async () => {
    const r = await runMockup(root, slug, req({ sources: [html('wide.html')], width: 1200 }), deps());
    const id = r.pictures[0].id;
    await runMockup(root, slug, req({ sources: [html('wide2.html')], width: null, place: { replaceId: id } }), deps());
    let el = liveElements(readWhiteboard(root, slug).board.elements).find((e) => e.id === id)!;
    expect(el.width).toBe(1200);
    expect(mockupOf(el)!.width).toBe(1200);
    await runMockup(root, slug, req({ width: null, place: { refresh: { ids: [id] } }, tag: 'refresh' }), deps());
    el = liveElements(readWhiteboard(root, slug).board.elements).find((e) => e.id === id)!;
    expect(el.width).toBe(1200);
  });

  it('a new screen without a width gets the default phone width', async () => {
    const r = await runMockup(root, slug, req({ sources: [html('a.html')], width: null }), deps());
    expect(liveElements(readWhiteboard(root, slug).board.elements).find((e) => e.id === r.pictures[0].id)!.width).toBe(390);
  });
});

describe('measureHeight: the window a page is measured in (review r1)', () => {
  it('is a phone screen at phone widths and 16:10 above', () => {
    expect(measureHeight(390)).toBe(844);
    expect(measureHeight(600)).toBe(844);
    expect(measureHeight(1440)).toBe(900);
  });
});

describe('C5: store containment', () => {
  it('a symlinked mockups/<tag> folder is refused and nothing is written', async () => {
    const outside = join(root, '..', 'outside');
    mkdirSync(outside);
    mkdirSync(join(boardDir(), 'mockups'), { recursive: true });
    symlinkSync(outside, join(boardDir(), 'mockups', 'ekranlar'));
    const before = readFileSync(boardFile());
    await expect(runMockup(root, slug, req({ sources: [html('a.html')] }), deps())).rejects.toThrow(/symlink/);
    expect(readdirSync(outside)).toEqual([]);
    expect(readFileSync(boardFile()).equals(before)).toBe(true);
    expect(shots).toEqual([]);
  });

  it('a symlinked _kit destination file (dangling too) is refused', async () => {
    mkdirSync(join(boardDir(), 'mockups', '_kit'), { recursive: true });
    symlinkSync(join(root, '..', 'nowhere.css'), join(boardDir(), 'mockups', '_kit', 'k.css'));
    await expect(runMockup(root, slug, req({ sources: [html('a.html')], kit: [{ name: 'k.css', bytes: Buffer.from('body{}') }] }), deps())).rejects.toThrow(/symlink/);
    expect(existsSync(join(root, '..', 'nowhere.css'))).toBe(false);
    expect(existsSync(join(boardDir(), 'mockups', 'ekranlar'))).toBe(false);
  });

  it('a .env kit name, a dotfile, a folder in a name and a non-html source are refused', async () => {
    for (const kit of ['.env', 'prod.env', 'x/../y.css', '.hidden.css', 'k.exe']) {
      await expect(runMockup(root, slug, req({ sources: [html('a.html')], kit: [{ name: kit, bytes: Buffer.from('x') }] }), deps())).rejects.toThrow();
    }
    await expect(runMockup(root, slug, req({ sources: [{ name: 'a.js', bytes: Buffer.from('x') }] }), deps())).rejects.toThrow(/\.html/);
    expect(existsSync(join(boardDir(), 'mockups'))).toBe(false);
  });

  it('a secret in a kit css refuses the whole call with nothing written', async () => {
    const css = 'body{background:url("x")} /* sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA */';
    await expect(runMockup(root, slug, req({ sources: [html('a.html')], kit: [{ name: 'k.css', bytes: Buffer.from(css) }] }), deps())).rejects.toThrow(/k\.css.*secret/);
    expect(existsSync(join(boardDir(), 'mockups'))).toBe(false);
    expect(shots).toEqual([]);
  });

  it('a section folder that is not a tag is refused', async () => {
    await expect(runMockup(root, slug, req({ sources: [html('a.html')], tag: '../x' }), deps())).rejects.toThrow(/tag/);
    await expect(runMockup(root, slug, req({ sources: [html('a.html')], tag: '_kit' }), deps())).rejects.toThrow(/tag/);
  });

  it('a failing shot leaves the board byte-identical', async () => {
    const before = readFileSync(boardFile());
    const bad: MockupShooter = async () => ({ png: Buffer.from('not a png'.repeat(20)), height: 100 });
    await expect(runMockup(root, slug, req({ sources: [html('a.html')] }), { shooter: bad, lockPath })).rejects.toThrow(/PNG/);
    expect(readFileSync(boardFile()).equals(before)).toBe(true);
  });
});

describe('C8: a dcMockup.src outside the mockups folder is skipped by --refresh', () => {
  it('names the skipped picture and shoots nothing', async () => {
    const r = await runMockup(root, slug, req({ sources: [html('a.html')] }), deps());
    const id = r.pictures[0].id;
    await mutateWhiteboard(root, slug, (b) => {
      const el = b.elements.find((e) => e.id === id)!;
      el.customData = { ...(el.customData as object), dcMockup: { src: '../../../etc/passwd', width: 390 } };
    });
    shots = [];
    await expect(runMockup(root, slug, req({ place: { refresh: { ids: [id] } }, tag: 'refresh' }), deps())).rejects.toThrow(/not a stored file/);
    expect(shots).toEqual([]);
  });
});

describe('C6: the mockup server', () => {
  let mockups: string;
  let srv: Awaited<ReturnType<typeof serveMockups>>;
  beforeEach(async () => {
    mockups = join(boardDir(), 'mockups');
    mkdirSync(join(mockups, 'ekranlar'), { recursive: true });
    mkdirSync(join(mockups, '_kit'), { recursive: true });
    writeFileSync(join(mockups, 'ekranlar', 'a.html'), '<p>a</p>');
    writeFileSync(join(mockups, '_kit', 'k.css'), 'p{}');
    writeFileSync(join(mockups, '_kit', '.secret.css'), 'p{}');
    writeFileSync(join(mockups, '_kit', 'k.txt'), 'x');
    writeFileSync(join(root, 'outside.html'), 'OUTSIDE');
    symlinkSync(join(root, 'outside.html'), join(mockups, 'ekranlar', 'link.html'));
    srv = await serveMockups(mockups);
  });
  afterEach(() => srv.close());
  const get = (url: string, init?: RequestInit) => fetch(url, init);
  const base = () => srv.url('ekranlar/a.html', false).replace('ekranlar/a.html', '');

  it('serves a page with the CSP and nosniff; the query string does not change the match', async () => {
    const r = await get(srv.url('ekranlar/a.html', false) + '?cache=1');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toBe(MOCKUP_CSP);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await r.text()).toBe('<p>a</p>');
    expect((await get(srv.url('_kit/k.css', false))).headers.get('content-type')).toMatch(/text\/css/);
  });

  it('refuses .., a symlink, a dotfile, an unlisted type, another prefix and a POST', async () => {
    for (const path of ['ekranlar%2F..%2F_kit%2Fk.css', '..%2Foutside.html', '%2E%2E%2Foutside.html', 'ekranlar/link.html', '_kit/.secret.css', '_kit/k.txt']) {
      expect((await get(base() + path)).status, path).toBe(404);
    }
    const port = new URL(base()).port;
    expect((await get(`http://127.0.0.1:${port}/ekranlar/a.html`)).status).toBe(404);
    expect((await get(srv.url('ekranlar/a.html', false), { method: 'POST' })).status).toBe(404);
  });

  it(`a page's height report is capped at ${MOCKUP_MAX_HEIGHT_PX}`, async () => {
    await get(srv.url('ekranlar/a.html', false) + '?h=999999');
    expect(srv.height('ekranlar/a.html')).toBe(MOCKUP_MAX_HEIGHT_PX);
  });

  it('a measuring run appends the height script; a plain run does not', async () => {
    expect(await (await get(srv.url('ekranlar/a.html', true))).text()).toContain('location.replace');
    expect(await (await get(srv.url('ekranlar/a.html', false))).text()).not.toContain('location.replace');
  });
});

describe('C7: the machine shot lock', () => {
  it('takes over a lock whose holder is dead', async () => {
    const child = spawn(process.execPath, ['-e', '0']);
    const pid = await new Promise<number>((done) => child.on('exit', () => done(child.pid!)));
    mkdirSync(join(lockPath, '..'), { recursive: true });
    writeFileSync(lockPath, JSON.stringify({ pid, at: Date.now() }));
    let ran = false;
    await withMockupLock(async () => { ran = true; }, 500, lockPath);
    expect(ran).toBe(true);
    expect(existsSync(lockPath)).toBe(false);
  });

  it('waits a bounded time for a live holder, then refuses', async () => {
    mkdirSync(join(lockPath, '..'), { recursive: true });
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }));
    await expect(withMockupLock(async () => undefined, 300, lockPath)).rejects.toThrow(/held the machine's browser/);
  });
});
