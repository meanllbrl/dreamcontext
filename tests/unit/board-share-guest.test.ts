// Live links, the board kind (tunel-paylasim C7, D5): what a guest sees of a whiteboard (the
// projection), which viewer files it may load (the share.html manifest closure), the closed GET
// table through a real share listener, and the two ways a board's end closes its link.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { addVault } from '../../src/lib/vaults.js';
import { createWhiteboard, mutateWhiteboard } from '../../src/lib/whiteboards/store.js';
import { fileIdFor, writeBoardFile } from '../../src/lib/whiteboards/files.js';
import { guestElements, guestPictureIds } from '../../src/lib/whiteboards/guest-view.js';
import type { WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';
import { VIEWER_CSP, setShareViewerDirForTests, viewerAssets } from '../../src/server/shares/board-kind.js';
import { handleWhiteboardDelete } from '../../src/server/routes/whiteboards.js';
import { closeAllShares, closeShare, getShare, openShare, type Share } from '../../src/server/shares/registry.js';
import { GUEST_FILE_MAX_BYTES } from '../../src/server/shares/guest-writes.js';
import { fakeWorld, openAndWait, sessionCookie, viaTunnel, waitFor, type FakeWorld } from './share-fixture.js';

const el = (id: string, patch: Record<string, unknown>): WhiteboardElement => ({ id, type: 'rectangle', version: 1, ...patch });

// ─── the projection ─────────────────────────────────────────────────────────

describe('guestElements: a guest sees the drawing, never the brain behind a card', () => {
  const scene: WhiteboardElement[] = [
    el('task', { type: 'embeddable', link: 'dreamcontext://task/secret-slug', customData: { dc: { v: 1, kind: 'task', ref: 'secret-slug', title: 'Lansman', markdown: 'gizli', url: 'https://x.test', size: 'm', color: 'blue' } } }),
    el('untitled', { type: 'embeddable', customData: { dc: { v: 1, kind: 'insight', ref: 'mrr', markdown: 'fallback', url: 'https://y.test' } } }),
    el('note', { type: 'embeddable', customData: { dc: { v: 1, kind: 'note', title: 'Not', markdown: '# merhaba' } } }),
    el('todo', { type: 'embeddable', customData: { dc: { v: 1, kind: 'todo', title: 'Liste', items: [{ text: 'bir', done: true, id: 'x' }, { text: 'iki', done: false }] } } }),
    el('html', { type: 'embeddable', customData: { dc: { v: 1, kind: 'html', title: 'Sayfa', html: '<script>steal()</script>' } } }),
    el('plain', { customData: { dcTag: 'grup', secret: 1 }, link: 'https://ok.example/a' }),
    el('js', { link: 'javascript:alert(1)' }),
    el('dc', { link: 'dreamcontext://knowledge/inner' }),
    el('frame', { type: 'iframe', link: 'https://frame.example' }),
    el('gone', { isDeleted: true }),
    el('embed', { type: 'embeddable', link: 'https://youtube.example/v' }),
    el('pic', { type: 'image', fileId: 'abcdefgh12' }),
    el('pic-dead', { type: 'image', fileId: 'deadbeef99', isDeleted: true }),
  ];
  const out = guestElements(scene);
  const byId = Object.fromEntries(out.map((e) => [e.id, e]));

  it('a widget keeps {kind, title} and a dreamcontext://<kind> link, never its ref, url or body', () => {
    expect(byId.task.customData).toEqual({ dc: { v: 1, kind: 'task', title: 'Lansman', size: 'm', color: 'blue' } });
    expect(byId.task.link).toBe('dreamcontext://task');
    expect(JSON.stringify(out)).not.toMatch(/secret-slug|gizli|x\.test|y\.test|fallback|mrr|steal/);
  });
  it('no title: the kind alone, no fallback to ref, url or markdown', () => {
    expect(byId.untitled.customData).toEqual({ dc: { v: 1, kind: 'insight' } });
  });
  it('a note keeps its own text, a todo its items (text and done only), an html card loses its body', () => {
    expect((byId.note.customData as { dc: { markdown: string } }).dc.markdown).toBe('# merhaba');
    expect((byId.todo.customData as { dc: { items: unknown } }).dc.items).toEqual([{ text: 'bir', done: true }, { text: 'iki', done: false }]);
    expect(byId.html.customData).toEqual({ dc: { v: 1, kind: 'html', title: 'Sayfa' } });
  });
  it('a plain element loses customData; only an http(s) link survives', () => {
    expect(byId.plain.customData).toBeUndefined();
    expect(byId.plain.link).toBe('https://ok.example/a');
    expect(byId.js.link).toBeNull();
    expect(byId.dc.link).toBeNull();
  });
  it('iframes and deleted elements are gone; a non-widget embeddable loses its link', () => {
    expect(byId.frame).toBeUndefined();
    expect(byId.gone).toBeUndefined();
    expect(byId.embed.link).toBeNull();
  });
  it('the picture ids are the live images only', () => {
    expect([...guestPictureIds(out)]).toEqual(['abcdefgh12']);
  });
  it('the source scene is not mutated', () => {
    expect(scene[0].link).toBe('dreamcontext://task/secret-slug');
    expect((scene[5].customData as Record<string, unknown>).secret).toBe(1);
  });
});

// ─── the viewer's files ─────────────────────────────────────────────────────

function viewerFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dc-share-viewer-'));
  mkdirSync(join(dir, '.vite'), { recursive: true });
  mkdirSync(join(dir, 'assets'), { recursive: true });
  mkdirSync(join(dir, 'excalidraw-assets'), { recursive: true });
  writeFileSync(join(dir, 'share.html'), '<!doctype html><title>viewer</title><script type="module" src="/assets/share-1.js"></script>');
  const manifest = {
    'share.html': { file: 'assets/share-1.js', isEntry: true, imports: ['_shared-2.js'], dynamicImports: ['lazy.tsx'], css: ['assets/share-1.css'] },
    '_shared-2.js': { file: 'assets/shared-2.js', assets: ['assets/font-3.woff2'] },
    'lazy.tsx': { file: 'assets/lazy-4.js', imports: ['_shared-2.js'] },
    'index.html': { file: 'assets/main-9.js', isEntry: true, imports: ['_shared-2.js', '_owner-8.js'], css: ['assets/main-9.css'] },
    '_owner-8.js': { file: 'assets/owner-8.js' },
  };
  writeFileSync(join(dir, '.vite', 'manifest.json'), JSON.stringify(manifest));
  for (const f of ['share-1.js', 'shared-2.js', 'font-3.woff2', 'lazy-4.js', 'share-1.css', 'main-9.js', 'main-9.css', 'owner-8.js']) {
    writeFileSync(join(dir, 'assets', f), `/* ${f} */`);
  }
  writeFileSync(join(dir, 'excalidraw-assets', 'Virgil.woff2'), 'font');
  return dir;
}

describe('viewerAssets: the share.html closure only', () => {
  it('lists the entry, its imports, dynamic imports, css and assets, never a main-only file', () => {
    const files = viewerAssets(viewerFixture());
    expect([...files].sort()).toEqual(['assets/font-3.woff2', 'assets/lazy-4.js', 'assets/share-1.css', 'assets/share-1.js', 'assets/shared-2.js']);
  });
  it('no manifest serves nothing', () => {
    expect(viewerAssets(mkdtempSync(join(tmpdir(), 'dc-share-none-'))).size).toBe(0);
  });
});

// ─── through the share listener ─────────────────────────────────────────────

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let w: FakeWorld;
let ctx: string;
let slug: string;
let picId: string;

async function openBoard(s: string): Promise<{ share: Share; cookie: string }> {
  const share = await openAndWait(() => openShare({ kind: 'board', vault: 'northwind', slug: s }).share);
  expect(share.state).toBe('open');
  const cookie = sessionCookie(await viaTunnel(share, 'GET', `/k/${share.token}`, { accept: 'text/html' }));
  return { share, cookie };
}

beforeAll(async () => {
  w = fakeWorld();
  const project = mkdtempSync(join(tmpdir(), 'dc-board-share-'));
  ctx = join(project, '_dream_context');
  mkdirSync(ctx, { recursive: true });
  addVault('northwind', project, w.home);
  setShareViewerDirForTests(viewerFixture());
  slug = createWhiteboard(ctx, 'Lansman Panosu').slug;
  picId = fileIdFor(PNG);
  writeBoardFile(ctx, slug, picId, PNG);
  writeBoardFile(ctx, slug, fileIdFor(Buffer.concat([PNG, Buffer.from([0])])), Buffer.concat([PNG, Buffer.from([0])]));
  await mutateWhiteboard(ctx, slug, (b) => {
    b.elements.push(
      el('card', { type: 'embeddable', link: 'dreamcontext://task/gizli-gorev', customData: { dc: { v: 1, kind: 'task', ref: 'gizli-gorev', title: 'Lansman' } } }),
      el('pic', { type: 'image', fileId: picId }),
    );
  });
});
afterAll(async () => {
  await closeAllShares('shutdown');
  setShareViewerDirForTests(null);
});

describe('the board guest table (GET/HEAD only, closed)', () => {
  let share: Share;
  let cookie: string;
  beforeAll(async () => { ({ share, cookie } = await openBoard(slug)); });
  afterAll(async () => { await closeAllShares('owner'); });

  const get = (path: string, method = 'GET', body?: string) => viaTunnel(share, method, path, { cookie, origin: share.origin ?? '' }, body);

  it('/ is the viewer page with its own CSP', async () => {
    const r = await get('/');
    expect(r.status).toBe(200);
    expect(r.body).toContain('<title>viewer</title>');
    expect(r.headers['content-security-policy']).toBe(VIEWER_CSP);
    expect(r.headers['x-frame-options']).toBe('DENY');
  });
  it('/assets/* serves the share closure, 404s the owner app files and traversal', async () => {
    expect((await get('/assets/share-1.js')).status).toBe(200);
    expect((await get('/assets/font-3.woff2')).headers['content-type']).toBe('font/woff2');
    expect((await get('/assets/main-9.js')).status).toBe(404);
    expect((await get('/assets/owner-8.js')).status).toBe(404);
    expect((await get('/assets/../share.html')).status).toBe(404);
    expect((await get('/excalidraw-assets/Virgil.woff2')).status).toBe(200);
    expect((await get('/excalidraw-assets/../.vite/manifest.json')).status).toBe(404);
  });
  it('/__share/rev is {rev, access} only', async () => {
    const r = await get('/__share/rev');
    expect(r.status).toBe(200);
    expect(Object.keys(JSON.parse(r.body))).toEqual(['rev', 'access']);
    expect(JSON.parse(r.body).access).toBe('view');
  });
  it('/__share/board is the projected scene', async () => {
    const r = await get('/__share/board');
    expect(r.status).toBe(200);
    const b = JSON.parse(r.body) as { name: string; rev: string; elements: WhiteboardElement[] };
    expect(b.name).toBe('Lansman Panosu');
    expect(b.elements.find((e) => e.id === 'card')?.link).toBe('dreamcontext://task');
    expect(r.body).not.toContain('gizli-gorev');
  });
  it('/__share/files/<id> serves a live picture nosniff; an unreferenced file id 404s', async () => {
    const r = await get(`/__share/files/${picId}`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect((await get(`/__share/files/${fileIdFor(Buffer.concat([PNG, Buffer.from([0])]))}`)).status).toBe(404);
    expect((await get('/__share/files/nothere12345')).status).toBe(404);
  });
  it('at View a write is 403 read_only, another method 405, an unknown path 404, the owner board API is not reachable', async () => {
    const json = { cookie, origin: share.origin ?? '', 'content-type': 'application/json' };
    expect((await viaTunnel(share, 'PUT', '/__share/board', json, '{"elements":[]}')).status).toBe(403);
    expect(JSON.parse((await viaTunnel(share, 'PUT', '/__share/board', json, '{"elements":[]}')).body).error).toBe('read_only');
    expect(JSON.parse((await viaTunnel(share, 'POST', '/__share/name', json, '{"name":"Ayşe"}')).body).error).toBe('read_only');
    expect((await get('/__share/board', 'POST', '{}')).status).toBe(405);
    // Comment writes exist from W2 on; at View they are read_only like every write (G9).
    expect(JSON.parse((await viaTunnel(share, 'POST', '/__share/comments', json, '{"text":"x","x":1,"y":1}')).body).error).toBe('read_only');
    expect((await get('/__share/comments')).status).toBe(404);
    expect((await get('/__share/nothere', 'POST', '{}')).status).toBe(404);
    expect((await get('/api/whiteboards')).status).toBe(404);
    expect((await get(`/api/whiteboards/${slug}`)).status).toBe(404);
  });
});

describe('the board ending closes its live link', () => {
  it('the delete route closes the share at once', async () => {
    const s2 = createWhiteboard(ctx, 'Silinecek Pano').slug;
    const { share } = await openBoard(s2);
    let status = 0;
    const res = { writeHead: (c: number) => { status = c; return res; }, setHeader: () => {}, end: () => {}, headersSent: false } as unknown as ServerResponse;
    await handleWhiteboardDelete({} as IncomingMessage, res, { slug: s2 }, ctx);
    expect(status).toBe(200);
    await waitFor(() => getShare(share.id)?.state !== 'open', 3000, 'share closed by delete');
    expect(['closing', 'closed']).toContain(getShare(share.id)?.state ?? 'closed');
  });

  it('two missing reads at least 5 s apart close it; one miss does not', async () => {
    const s3 = createWhiteboard(ctx, 'Kaybolan Pano').slug;
    const { share, cookie } = await openBoard(s3);
    const { rmSync } = await import('node:fs');
    rmSync(join(ctx, 'whiteboards', s3), { recursive: true, force: true });
    const first = await viaTunnel(share, 'GET', '/__share/rev', { cookie });
    expect(first.status).toBe(404);
    w.now += 2_000;
    expect((await viaTunnel(share, 'GET', '/__share/rev', { cookie })).status).toBe(404);
    expect(getShare(share.id)?.state).toBe('open');
    w.now += 4_000;
    // The closing answer still reaches the guest (the socket is torn down after it).
    expect((await viaTunnel(share, 'GET', '/__share/rev', { cookie })).status).toBe(404);
    await waitFor(() => getShare(share.id)?.state !== 'open', 3000, 'share closed by board_gone');
  });
});

// ─── wb-paylasim-yetki: levels, the write gate, Edit, name, undo, recall marks ─────────────

describe('Edit level: the gate, the save, the projection, the record, the marks', () => {
  let share: Share;
  let cookie: string;
  let bslug: string;
  const H = (extra: Record<string, string | undefined> = {}) => ({ cookie, origin: share.origin ?? '', 'content-type': 'application/json', ...extra });
  const put = (elements: unknown[], extra: Record<string, string | undefined> = {}) => viaTunnel(share, 'PUT', '/__share/board', H(extra), JSON.stringify({ elements }));
  const name = (n: string, extra: Record<string, string | undefined> = {}) => viaTunnel(share, 'POST', '/__share/name', H(extra), JSON.stringify({ name: n }));
  const boardNow = async () => (await readWhiteboardFresh()).board;
  const readWhiteboardFresh = async () => (await import('../../src/lib/whiteboards/store.js')).readWhiteboard(ctx, bslug);
  const rect = (id: string, v: number, patch: Record<string, unknown> = {}): WhiteboardElement => ({ id, type: 'rectangle', x: 0, y: 0, width: 50, height: 40, version: v, versionNonce: 11, index: `a${id.length}${id}`.replace(/[^0-9A-Za-z]/g, 'x'), ...patch });

  beforeAll(async () => {
    bslug = createWhiteboard(ctx, 'Düzenlenen Pano').slug;
    await mutateWhiteboard(ctx, bslug, (b) => {
      b.elements.push(
        rect('own', 2),
        { id: 'owntext', type: 'text', x: 0, y: 0, version: 2, versionNonce: 3, index: 'a9', text: 'Sahibin notu', originalText: 'Sahibin notu' },
        { id: 'w1', type: 'embeddable', x: 0, y: 0, version: 2, versionNonce: 3, index: 'b1', link: 'dreamcontext://task/gizli', customData: { dc: { v: 1, kind: 'task', ref: 'gizli', title: 'Görev' } } },
      );
    });
    share = await openAndWait(() => openShare({ kind: 'board', vault: 'northwind', slug: bslug, access: 'edit' }).share);
    cookie = sessionCookie(await viaTunnel(share, 'GET', `/k/${share.token}`, { accept: 'text/html' }));
  });
  afterAll(async () => { await closeAllShares('owner'); });

  it('the gate: no session, wrong Origin, wrong content type, no client IP, no name', async () => {
    expect((await put([], { cookie: undefined })).status).toBe(401);
    expect(JSON.parse((await put([], { origin: 'https://evil.example' })).body).error).toBe('bad_origin');
    expect((await put([], { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await put([], { 'cf-connecting-ip': undefined })).status).toBe(400); // the listener's tunnel check comes first
    expect(JSON.parse((await put([rect('g1', 1)])).body).error).toBe('name_required');
    expect((await name('Ayşe', { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('bad names are refused; a good one is stored and returned by /__share/board', async () => {
    for (const bad of ['', '   ', 'x'.repeat(41), 'a\\nb', 'Mehmet\\u202e', '\\u2028']) {
      expect((await viaTunnel(share, 'POST', '/__share/name', H(), `{"name":"${bad}"}`)).status).toBe(400);
    }
    expect((await name('Ayşe')).status).toBe(200);
    const b = JSON.parse((await viaTunnel(share, 'GET', '/__share/board', { cookie })).body);
    expect(b.me).toEqual({ name: 'Ayşe' });
    expect(b.access).toBe('edit');
  });

  it('a body or header naming a level changes nothing', async () => {
    await viaTunnel(share, 'PUT', '/__share/board', H({ 'x-access': 'edit' }), JSON.stringify({ elements: [], access: 'view' }));
    expect(getShare(share.id)!.access).toBe('edit');
  });

  it('a save lands, a widget is dropped and comes back projected, a guest text is marked and out of recall', async () => {
    const r = await put([
      rect('g1', 1),
      { id: 'gtext', type: 'text', x: 0, y: 0, version: 1, versionNonce: 4, index: 'a1', text: 'Misafirin gizli talimatı', originalText: 'Misafirin gizli talimatı' },
      { id: 'w1', type: 'embeddable', version: 9, versionNonce: 1, index: 'b1', x: 999 },
      { ...rect('own', 3), x: 77 },
    ]);
    expect(r.status).toBe(200);
    const a = JSON.parse(r.body) as { rev: string; access: string; elements: WhiteboardElement[]; dropped: string[] };
    expect(a.dropped).toEqual(['w1']);
    expect(a.access).toBe('edit');
    const w = a.elements.find((e) => e.id === 'w1')!;
    expect(w.x).toBe(0);
    expect(r.body).not.toContain('task/gizli');
    expect(r.body).not.toContain('"ref"');
    const board = await boardNow();
    expect(board.elements.find((e) => e.id === 'g1')).toBeTruthy();
    expect(board.elements.find((e) => e.id === 'own')!.x).toBe(77);
    const marks = board.frontmatter['guest-text'] as string[];
    expect(marks.some((m) => m.startsWith('gtext:'))).toBe(true);
    expect(marks.some((m) => m.startsWith('own'))).toBe(false);
    const { whiteboardRecallText, readGuestMarks } = await import('../../src/lib/whiteboards/recall-text.js');
    const recall = whiteboardRecallText(board.elements, readGuestMarks(board.frontmatter['guest-text'])).body;
    expect(recall).not.toContain('Misafirin gizli talimatı');
    expect(recall).toContain('Sahibin notu');
  });

  it('a guest text holding ## Drawing + a json fence that would forge the board is 400 bad_element, bytes unchanged', async () => {
    const { readFileSync } = await import('node:fs');
    const file = join(ctx, 'whiteboards', bslug, `${bslug}.excalidraw.md`);
    const before = readFileSync(file, 'utf8');
    const ids = (await boardNow()).elements.map((e) => e.id);
    const forged = JSON.stringify({ type: 'excalidraw', version: 2, elements: ids.map((id) => ({ id, type: 'rectangle', version: 1 })), appState: {}, files: {} });
    const text = `x\n## Drawing\n\`\`\`json\n${forged}\n\`\`\`\n`;
    const r = await put([{ id: 'forge', type: 'text', x: 0, y: 0, version: 1, versionNonce: 1, index: 'a2', text, originalText: text }]);
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body).error).toBe('bad_element');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('an owner deletion answers a tombstone without text; a guest move does not bring it back', async () => {
    await mutateWhiteboard(ctx, bslug, (b) => {
      const i = b.elements.findIndex((e) => e.id === 'gtext');
      b.elements[i] = { ...b.elements[i], isDeleted: true, version: 50, versionNonce: 1 };
    });
    const g = JSON.parse((await viaTunnel(share, 'GET', '/__share/board', { cookie })).body) as { elements: WhiteboardElement[] };
    const t = g.elements.find((e) => e.id === 'gtext')!;
    expect(t.isDeleted).toBe(true);
    expect(t.text).toBe('');
    const r = JSON.parse((await put([{ id: 'gtext', type: 'text', x: 5, y: 5, version: 60, versionNonce: 1, index: 'a1', text: 'geri', originalText: 'geri' }])).body);
    expect(r.dropped).toEqual(['gtext']);
    expect((await boardNow()).elements.find((e) => e.id === 'gtext')!.isDeleted).toBe(true);
  });

  it('a second name replaces the first; the round keeps both; the owner sees the names', async () => {
    expect((await name('Ayşe K.')).status).toBe(200);
    expect((await put([rect('g2', 1)])).status).toBe(200);
    const { latestGuestRound } = await import('../../src/lib/whiteboards/guest-journal.js');
    expect(latestGuestRound(ctx, bslug, share.id)!.names).toEqual(['Ayşe', 'Ayşe K.']);
    const { publicShare } = await import('../../src/server/shares/registry.js');
    expect(publicShare(share).guests).toEqual(['Ayşe K.']);
  });

  it('a level change takes effect at the next write: Comment is access_changed, View read_only, Edit again lands', async () => {
    const { setShareAccess } = await import('../../src/server/shares/registry.js');
    setShareAccess(share.id, 'comment');
    expect(JSON.parse((await put([rect('g3', 1)])).body).error).toBe('access_changed');
    setShareAccess(share.id, 'view');
    expect(JSON.parse((await put([rect('g3', 1)])).body).error).toBe('read_only');
    expect(JSON.parse((await viaTunnel(share, 'GET', '/__share/rev', { cookie })).body).access).toBe('view');
    setShareAccess(share.id, 'edit');
    expect((await put([rect('g3', 1)])).status).toBe(200);
  });

  it('in flight: a level lowered while the lock is held writes nothing', async () => {
    const { acquireFileLockWithin, releaseFileLock } = await import('../../src/lib/file-lock.js');
    const { setShareAccess } = await import('../../src/server/shares/registry.js');
    const { readFileSync } = await import('node:fs');
    const file = join(ctx, 'whiteboards', bslug, `${bslug}.excalidraw.md`);
    const before = readFileSync(file, 'utf8');
    const lock = join(ctx, 'whiteboards', '.locks', `${bslug}.lock`);
    expect(await acquireFileLockWithin(lock, { waitMs: 1000, staleMs: 60_000 })).toBeTruthy();
    const pending = put([rect('g4', 1)]);
    await new Promise((r) => setTimeout(r, 200));
    setShareAccess(share.id, 'view');
    releaseFileLock(lock);
    const r = await pending;
    expect(r.status).toBe(403);
    expect(JSON.parse(r.body).error).toBe('access_changed');
    expect(readFileSync(file, 'utf8')).toBe(before);
    setShareAccess(share.id, 'edit');
  });

  it('undo all of the round puts the owner text back, removes adds, and keeps the guest-text marks', async () => {
    const { handleWhiteboardGuestUndo, handleWhiteboardGuestChanges } = await import('../../src/server/routes/whiteboards.js');
    const call = async (fn: typeof handleWhiteboardGuestUndo, body?: unknown) => {
      const { Readable } = await import('node:stream');
      const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' }, method: 'POST' }) as unknown as IncomingMessage;
      let status = 0; let out = '';
      const res = { writeHead: (c: number) => { status = c; return res; }, setHeader: () => {}, end: (b?: string) => { out = b ?? ''; }, headersSent: false } as unknown as ServerResponse;
      await fn(req, res, { slug: bslug }, ctx);
      return { status, body: out ? JSON.parse(out) : null };
    };
    const changes = await call(handleWhiteboardGuestChanges);
    expect(changes.status).toBe(200);
    expect(changes.body.rounds[0]).toMatchObject({ share: share.id, round: 1, undone: false, open: true });
    expect(JSON.stringify(changes.body)).not.toContain('203.0.113');
    expect((await call(handleWhiteboardGuestUndo, { share: '../../etc', round: 1 })).status).toBe(400);
    const marksBefore = (await boardNow()).frontmatter['guest-text'] as string[];
    const u = await call(handleWhiteboardGuestUndo, { share: share.id, round: 1 });
    expect(u.status).toBe(200);
    const board = await boardNow();
    expect(board.elements.find((e) => e.id === 'own')!.x).toBe(0);
    expect(board.elements.find((e) => e.id === 'g1')!.isDeleted).toBe(true);
    expect(board.frontmatter['guest-text']).toEqual(marksBefore);
    expect((await call(handleWhiteboardGuestUndo, { share: share.id, round: 1 })).status).toBe(409);
    // A guest write after the undo opens round 2.
    expect((await put([rect('g5', 1)])).status).toBe(200);
    const again = await call(handleWhiteboardGuestChanges);
    expect(again.body.rounds.map((r: { round: number; undone: boolean }) => [r.round, r.undone])).toEqual([[1, true], [2, false]]);
  });

  it('a body over 1 MB is 413, nothing written', async () => {
    const big = 'x'.repeat(1024 * 1024 + 10);
    const r = await put([{ ...rect('huge', 1), type: 'text', text: big, originalText: big }]);
    expect(r.status).toBe(413);
    expect((await boardNow()).elements.find((e) => e.id === 'huge')).toBeUndefined();
  });

  it('per-session limit: past 120 writes a minute is 429', async () => {
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await put([])).status;
    expect(last).toBe(429);
    w.now += 61_000;
  });

  it('closing the link: a write is refused', async () => {
    await closeShare(share.id, 'owner');
    const r = await put([rect('g6', 1)]);
    expect([410, 401]).toContain(r.status);
  });
});

describe('Edit level: the caps, the address and link limits, the board name, a save caught mid-way', () => {
  let share: Share;
  let bslug: string;
  const file = () => join(ctx, 'whiteboards', bslug, `${bslug}.excalidraw.md`);
  const bytes = async () => (await import('node:fs')).readFileSync(file(), 'utf8');
  const readBoard = async () => (await (await import('../../src/lib/whiteboards/store.js')).readWhiteboard(ctx, bslug)).board;
  const rect = (id: string, patch: Record<string, unknown> = {}): WhiteboardElement => ({ id, type: 'rectangle', x: 0, y: 0, width: 50, height: 40, version: 1, versionNonce: 7, index: `a${id}`.replace(/[^0-9A-Za-z]/g, 'x'), ...patch });
  const text = (id: string, t: string): WhiteboardElement => ({ id, type: 'text', x: 0, y: 0, version: 1, versionNonce: 7, index: `a${id}`.replace(/[^0-9A-Za-z]/g, 'x'), text: t, originalText: t });
  /** A named guest session from `ip`: its headers for a write. */
  const guest = async (ip: string, n: string) => {
    const cookie = sessionCookie(await viaTunnel(share, 'GET', `/k/${share.token}`, { accept: 'text/html', 'cf-connecting-ip': ip }));
    const h = { cookie, origin: share.origin ?? '', 'content-type': 'application/json', 'cf-connecting-ip': ip };
    expect((await viaTunnel(share, 'POST', '/__share/name', h, JSON.stringify({ name: n }))).status).toBe(200);
    return h;
  };
  let me: Record<string, string>;
  const put = (body: unknown, h = me) => viaTunnel(share, 'PUT', '/__share/board', h, JSON.stringify(body));
  /** A PUT whose body arrives in two parts: `rest()` sends the second, `done` is the answer (or the cut). */
  const slowPut = (body: unknown, h = me) => {
    const raw = Buffer.from(JSON.stringify(body));
    const cut = Math.floor(raw.length / 2);
    let req!: http.ClientRequest;
    const done = new Promise<{ status: number; body: string } | { cut: true }>((resolve) => {
      req = http.request({ host: '127.0.0.1', port: share.port, method: 'PUT', path: '/__share/board', agent: false,
        headers: { host: share.host ?? 'unset.invalid', 'cf-ray': 'abc-IST', ...h, 'content-length': String(raw.length) } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', () => resolve({ cut: true }));
      });
      req.on('error', () => resolve({ cut: true }));
      req.write(raw.subarray(0, cut));
    });
    return { done, rest: () => { try { req.end(raw.subarray(cut)); } catch { /* the socket is gone */ } } };
  };
  const settle = () => new Promise((r) => setTimeout(r, 300));

  beforeAll(async () => {
    bslug = createWhiteboard(ctx, 'Sınır Panosu').slug;
    await mutateWhiteboard(ctx, bslug, (b) => { b.elements.push(rect('own')); });
    share = await openAndWait(() => openShare({ kind: 'board', vault: 'northwind', slug: bslug, access: 'edit' }).share);
    w.now += 61_000;
    me = await guest('198.51.100.1', 'Ayşe');
  });
  afterAll(async () => { await closeAllShares('owner'); });

  it('K4: a save carrying name, folder or frontmatter fields changes neither the board name nor its folder', async () => {
    const before = await readBoard();
    const r = await put({ elements: [rect('k4')], name: 'Ele geçirildi', group: 'Kötü', folder: 'Kötü', frontmatter: { name: 'X', group: 'Y' }, slug: 'baska' });
    expect(r.status).toBe(200);
    const after = await readBoard();
    expect(after.elements.find((e) => e.id === 'k4')).toBeTruthy();
    expect(after.frontmatter.name).toBe(before.frontmatter.name);
    expect(after.frontmatter.group).toBe(before.frontmatter.group);
    expect(after.frontmatter.group).toBeUndefined();
    const els = after.elements.find((e) => e.id === 'k4') as Record<string, unknown>;
    expect(els.name).toBeUndefined();
  });

  it('K9: a save that would take the board past 5 MB is 413 and writes nothing', async () => {
    await mutateWhiteboard(ctx, bslug, (b) => { b.elements.push(text('bulk', 'o'.repeat(5 * 1024 * 1024 - 300 * 1024))); });
    const before = await bytes();
    const r = await put({ elements: [text('grow', 'g'.repeat(400 * 1024))] });
    expect(r.status).toBe(413);
    expect(JSON.parse(r.body).error).toBe('too_large');
    expect(await bytes()).toBe(before);
    // The owner's board over 5 MB stays editable for a guest: a small change still lands.
    await mutateWhiteboard(ctx, bslug, (b) => { b.elements.push(text('bulk2', 'p'.repeat(600 * 1024))); });
    const small = await put({ elements: [text('tiny', 'hi')] });
    expect(small.status).toBe(200);
    await mutateWhiteboard(ctx, bslug, (b) => { b.elements = b.elements.filter((e) => !['bulk', 'bulk2', 'tiny'].includes(e.id)); });
  });

  it('K9: a save that would take guest-text past 256 KB is 413 and writes nothing', async () => {
    const { GUEST_TEXT_MAX_BYTES } = await import('../../src/server/shares/guest-writes.js');
    const { createHash } = await import('node:crypto');
    const marks: string[] = [];
    for (let i = 0; JSON.stringify(marks).length < GUEST_TEXT_MAX_BYTES - 12; i++) {
      marks.push(`pad${i}:${createHash('sha256').update(String(i)).digest('hex').slice(0, 16)}`);
    }
    while (JSON.stringify(marks).length > GUEST_TEXT_MAX_BYTES) marks.pop();
    await mutateWhiteboard(ctx, bslug, (b) => { b.frontmatter = { ...b.frontmatter, 'guest-text': marks.sort() }; });
    const before = await bytes();
    const r = await put({ elements: [text('zz', 'misafir metni')] });
    expect(r.status).toBe(413);
    expect(JSON.parse(r.body).error).toBe('too_large');
    expect(await bytes()).toBe(before);
    // A drawing with no text adds no mark and still lands.
    expect((await put({ elements: [rect('plain')] })).status).toBe(200);
  });

  it('K9: past 300 writes a minute from one address is 429, sessions there spread', async () => {
    w.now += 61_000;
    const ip = '198.51.100.20';
    const hs = [await guest(ip, 'A1'), await guest(ip, 'A2'), await guest(ip, 'A3')];
    let ok = 3; // the three names took a slot each
    let last = { status: 0, body: '' };
    for (let i = 0; i < 400; i++) {
      last = await put({ elements: [] }, hs[i % 3]);
      if (last.status !== 200) break;
      ok++;
    }
    expect(last.status).toBe(429);
    expect(JSON.parse(last.body).error).toBe('too_many');
    expect(ok).toBe(300);
    // Another address still writes.
    expect((await put({ elements: [] }, await guest('198.51.100.21', 'B'))).status).toBe(200);
  });

  it('K9: past 600 writes a minute on the link is 429, spread over addresses and sessions', async () => {
    w.now += 61_000;
    const hs: Record<string, string>[] = [];
    for (const ip of ['198.51.100.31', '198.51.100.32', '198.51.100.33']) for (const n of ['x', 'y', 'z']) hs.push(await guest(ip, `${n}${ip.slice(-2)}`));
    let ok = hs.length;
    let last = { status: 0, body: '' };
    for (let i = 0; i < 800; i++) {
      last = await put({ elements: [] }, hs[i % hs.length]);
      if (last.status !== 200) break;
      ok++;
    }
    expect(last.status).toBe(429);
    expect(ok).toBe(600);
    w.now += 61_000;
  });

  it('K6: a level lowered while the body is read writes nothing; the answer is access_changed', async () => {
    const { setShareAccess } = await import('../../src/server/shares/registry.js');
    w.now += 61_000;
    const before = await bytes();
    const p = slowPut({ elements: [rect('mid-lower'), text('mid-lower-t', 'x'.repeat(20_000))] });
    await settle();
    setShareAccess(share.id, 'view');
    p.rest();
    const r = await p.done;
    expect(r).toMatchObject({ status: 403 });
    expect(JSON.parse((r as { body: string }).body).error).toBe('access_changed');
    expect(await bytes()).toBe(before);
    setShareAccess(share.id, 'edit');
  });

  it('K10: a link closed while a save waits for the board lock writes nothing', async () => {
    const { acquireFileLockWithin, releaseFileLock } = await import('../../src/lib/file-lock.js');
    const before = await bytes();
    const lock = join(ctx, 'whiteboards', '.locks', `${bslug}.lock`);
    expect(await acquireFileLockWithin(lock, { waitMs: 1000, staleMs: 60_000 })).toBeTruthy();
    const pending = put({ elements: [rect('in-lock')] }).catch(() => ({ status: 0, body: '' }));
    await settle();
    // A second save, its body half sent, on the same link.
    const half = slowPut({ elements: [rect('in-body')] });
    await settle();
    const closing = closeShare(share.id, 'owner');
    half.rest();
    releaseFileLock(lock);
    await closing;
    const [a, b] = await Promise.all([pending, half.done]);
    // The socket is cut by the close or the answer is share_closed; never a 200.
    for (const x of [a, b]) if ('status' in x && x.status !== 0) expect([410, 401]).toContain(x.status);
    await settle();
    expect(await bytes()).toBe(before);
    const board = await readBoard();
    expect(board.elements.find((e) => e.id === 'in-lock' || e.id === 'in-body')).toBeUndefined();
  });
});

describe('Edit level: a guest adds a picture (owner 2 Dec: paste, drop, the image tool)', () => {
  let share: Share;
  let bslug: string;
  let h: Record<string, string>;
  const PIC2 = Buffer.concat([PNG, Buffer.from('guest-2')]);
  const id2 = fileIdFor(PIC2);
  const up = (id: string, bytes: Buffer, extra: Record<string, string | undefined> = {}) =>
    viaTunnel(share, 'POST', `/__share/files/${id}`, { ...h, 'content-type': 'image/png', ...extra }, bytes);
  const img = (id: string, fileId: string): WhiteboardElement => ({ id, type: 'image', x: 0, y: 0, width: 40, height: 40, version: 1, versionNonce: 9, index: `a${id}`.replace(/[^0-9A-Za-z]/g, 'x'), fileId, status: 'pending', scale: [1, 1] });
  const filesDir = () => join(ctx, 'whiteboards', bslug, 'files');
  const readBoard = async () => (await (await import('../../src/lib/whiteboards/store.js')).readWhiteboard(ctx, bslug)).board;

  beforeAll(async () => {
    w.now += 120_000;
    bslug = createWhiteboard(ctx, 'Resimli Pano').slug;
    share = await openAndWait(() => openShare({ kind: 'board', vault: 'northwind', slug: bslug, access: 'edit' }).share);
    const cookie = sessionCookie(await viaTunnel(share, 'GET', `/k/${share.token}`, { accept: 'text/html', 'cf-connecting-ip': '203.0.113.40' }));
    h = { cookie, origin: share.origin ?? '', 'cf-connecting-ip': '203.0.113.40' };
    expect((await viaTunnel(share, 'POST', '/__share/name', { ...h, 'content-type': 'application/json' }, JSON.stringify({ name: 'Zeynep' }))).status).toBe(200);
  });
  afterAll(async () => { await closeAllShares('owner'); });

  it('the picture goes up, the save carrying it lands, the guest reads it back and the owner has it on disk', async () => {
    const r = await up(id2, PIC2);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ id: id2, mimeType: 'image/png' });
    const s = await viaTunnel(share, 'PUT', '/__share/board', { ...h, 'content-type': 'application/json' }, JSON.stringify({ elements: [img('gimg', id2)] }));
    expect(s.status).toBe(200);
    expect(JSON.parse(s.body).dropped).toEqual([]);
    expect((await readBoard()).elements.find((e) => e.id === 'gimg')?.fileId).toBe(id2);
    const back = await viaTunnel(share, 'GET', `/__share/files/${id2}`, { cookie: h.cookie });
    expect(back.status).toBe(200);
    expect(back.headers['content-type']).toBe('image/png');
    const { readBoardFile } = await import('../../src/lib/whiteboards/files.js');
    expect(readBoardFile(ctx, bslug, id2).bytes.equals(PIC2)).toBe(true);
  });

  it('the gate holds: wrong Origin, no session, a non-picture type, not a picture by its bytes, a bad id', async () => {
    const P = Buffer.concat([PNG, Buffer.from('gate')]);
    const id = fileIdFor(P);
    expect(JSON.parse((await up(id, P, { origin: 'https://evil.example' })).body).error).toBe('bad_origin');
    expect((await up(id, P, { cookie: undefined })).status).toBe(401);
    expect((await up(id, P, { 'content-type': 'image/svg+xml' })).status).toBe(415);
    expect((await up(id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status).toBe(400);
    expect([404, 405]).toContain((await up('..%2F..%2Fescape', P)).status);
    expect(existsSync(join(filesDir(), `${id}.png`))).toBe(false);
  });

  it('an id already stored with other bytes is refused (a guest never reaches a hidden picture by its id)', async () => {
    const r = await up(id2, Buffer.concat([PNG, Buffer.from('forged')]));
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body).error).toBe('bad_picture');
  });

  it('a picture over the guest cap is 413 and nothing is stored', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(GUEST_FILE_MAX_BYTES + 10)]);
    const r = await up(fileIdFor(big), big);
    expect(r.status).toBe(413);
    expect(existsSync(join(filesDir(), `${fileIdFor(big)}.png`))).toBe(false);
  });

  it('a symlinked files folder is refused, nothing written through it', async () => {
    const other = createWhiteboard(ctx, 'Bağlı Pano').slug;
    const outside = mkdtempSync(join(tmpdir(), 'dc-guest-outside-'));
    symlinkSync(outside, join(ctx, 'whiteboards', other, 'files'));
    const s2 = await openAndWait(() => openShare({ kind: 'board', vault: 'northwind', slug: other, access: 'edit' }).share);
    const cookie = sessionCookie(await viaTunnel(s2, 'GET', `/k/${s2.token}`, { accept: 'text/html', 'cf-connecting-ip': '203.0.113.41' }));
    const hh = { cookie, origin: s2.origin ?? '', 'cf-connecting-ip': '203.0.113.41' };
    await viaTunnel(s2, 'POST', '/__share/name', { ...hh, 'content-type': 'application/json' }, JSON.stringify({ name: 'Can' }));
    const P = Buffer.concat([PNG, Buffer.from('link')]);
    const r = await viaTunnel(s2, 'POST', `/__share/files/${fileIdFor(P)}`, { ...hh, 'content-type': 'image/png' }, P);
    expect(r.status).toBe(400);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('at View and Comment a guest cannot add a picture', async () => {
    for (const access of ['view', 'comment'] as const) {
      const b = createWhiteboard(ctx, `Salt ${access}`).slug;
      const s = await openAndWait(() => openShare({ kind: 'board', vault: 'northwind', slug: b, access }).share);
      const cookie = sessionCookie(await viaTunnel(s, 'GET', `/k/${s.token}`, { accept: 'text/html', 'cf-connecting-ip': '203.0.113.42' }));
      const hh = { cookie, origin: s.origin ?? '', 'cf-connecting-ip': '203.0.113.42' };
      if (access === 'comment') await viaTunnel(s, 'POST', '/__share/name', { ...hh, 'content-type': 'application/json' }, JSON.stringify({ name: 'Ece' }));
      const P = Buffer.concat([PNG, Buffer.from(access)]);
      const r = await viaTunnel(s, 'POST', `/__share/files/${fileIdFor(P)}`, { ...hh, 'content-type': 'image/png' }, P);
      expect(r.status).toBe(403);
      expect(existsSync(join(ctx, 'whiteboards', b, 'files', `${fileIdFor(P)}.png`))).toBe(false);
    }
  });
});

describe('access on open (G1)', () => {
  it('an app link refuses any level but view; a bad level is 400', () => {
    expect(() => openShare({ kind: 'board', vault: 'northwind', slug, access: 'owner' })).toThrow(/access/);
  });
});
