// Live links, the Comment level (wb-paylasim-yetki G9, W2): every guest comment route at every
// level, the gate in all its states, a level lowered or a link closed while the write waits for the
// board lock, the guest's projection, the guest's 1 MB share of the comments file, no delete, the
// guest page's answers (commentWriteOutcome, commentsRevOf) and the guest label in the CLI.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { addVault } from '../../src/lib/vaults.js';
import { createWhiteboard, mutateWhiteboard, whiteboardRev } from '../../src/lib/whiteboards/store.js';
import { addComment, listComments, COMMENTS_SUFFIX, COMMENTS_FILE_MAX_BYTES } from '../../src/lib/whiteboards/comments.js';
import { cleanGuestText, guestCommentView, GUEST_COMMENTS_MAX_BYTES, GUEST_OWNER_FALLBACK } from '../../src/lib/whiteboards/guest-comments.js';
import type { WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';
import { setShareViewerDirForTests } from '../../src/server/shares/board-kind.js';
import { closeAllShares, closeShare, openShare, setShareAccess, type Share } from '../../src/server/shares/registry.js';
import { acquireFileLockWithin, releaseFileLock } from '../../src/lib/file-lock.js';
import { commentWriteOutcome, commentsRevOf, GUEST_COMMENT_TEXT_MAX as PAGE_TEXT_MAX } from '../../dashboard/src/share/viewerModel.js';
import { GUEST_COMMENT_TEXT_MAX } from '../../src/lib/whiteboards/guest-comments.js';
import { fakeWorld, openAndWait, sessionCookie, viaTunnel, type FakeWorld } from './share-fixture.js';

// ─── the guest page's answers ───────────────────────────────────────────────

describe('commentWriteOutcome: what the guest page does with a comment write\'s answer', () => {
  it('201 and 200 are saved; 409 name_required asks the name', () => {
    expect(commentWriteOutcome(201, { comment: {} })).toBe('saved');
    expect(commentWriteOutcome(200, { comment: {} })).toBe('saved');
    expect(commentWriteOutcome(409, { error: 'name_required' })).toBe('name');
  });
  it('403 read_only / access_changed is the level; another 403 is not', () => {
    expect(commentWriteOutcome(403, { error: 'read_only' })).toBe('level');
    expect(commentWriteOutcome(403, { error: 'access_changed' })).toBe('level');
    expect(commentWriteOutcome(403, { error: 'bad_origin' })).toBe('retry');
  });
  it('400, 413 and a 404 not_found / board_gone are refused (told, never retried); 410 and 401 closed', () => {
    expect(commentWriteOutcome(400, { error: 'bad_comment' })).toBe('refused');
    expect(commentWriteOutcome(413, { error: 'too_large' })).toBe('refused');
    expect(commentWriteOutcome(404, { error: 'not_found' })).toBe('refused');
    expect(commentWriteOutcome(404, { error: 'board_gone' })).toBe('refused');
    expect(commentWriteOutcome(410, { error: 'share_closed' })).toBe('closed');
    expect(commentWriteOutcome(401, null)).toBe('closed');
  });
  it('the network (0), 429, 503 and an edge page are a retry', () => {
    expect(commentWriteOutcome(0, null)).toBe('retry');
    expect(commentWriteOutcome(429, { error: 'too_many' })).toBe('retry');
    expect(commentWriteOutcome(503, { error: 'busy' })).toBe('retry');
    expect(commentWriteOutcome(404, null)).toBe('retry');
  });
});

describe('commentsRevOf: the comments rev a /__share/rev answer carries', () => {
  it('a string rev is read; none, another type or a failed poll is null', () => {
    expect(commentsRevOf({ status: 200, body: { rev: 'a', access: 'comment', comments: 'abc' } })).toBe('abc');
    expect(commentsRevOf({ status: 200, body: { rev: 'a', access: 'comment', comments: '' } })).toBe('');
    expect(commentsRevOf({ status: 200, body: { rev: 'a', access: 'view' } })).toBeNull();
    expect(commentsRevOf({ status: 200, body: { comments: 7 } })).toBeNull();
    expect(commentsRevOf({ status: 200, body: null })).toBeNull();
    expect(commentsRevOf({ status: 503, body: { comments: 'abc' } })).toBeNull();
  });
});

// ─── the words and the projection ───────────────────────────────────────────

describe('cleanGuestText and guestCommentView', () => {
  it('control, line-separator and bidi characters are taken out; CRLF is a newline; 3+ blank lines fold', () => {
    expect(cleanGuestText('a\u0000b\u0007c')).toBe('abc');
    expect(cleanGuestText('Ödeme\u202e gnp.exe')).toBe('Ödeme gnp.exe');
    expect(cleanGuestText('x\u2028y\u2066z\u200f')).toBe('xyz');
    expect(cleanGuestText('a\u200bd\ufeffm\u2060i\u061cn')).toBe('admin');
    expect(cleanGuestText('👨\u200d👩\u200d👧')).toBe('👨\u200d👩\u200d👧');
    expect(cleanGuestText('bir\r\niki\rüç')).toBe('bir\niki\nüç');
    expect(cleanGuestText('a\n\n\n\nb')).toBe('a\n\nb');
    expect(cleanGuestText('\tsekme\tkalır ')).toBe('sekme\tkalır');
  });
  it('the guest page\'s comment box stops where the server does', () => {
    expect(PAGE_TEXT_MAX).toBe(GUEST_COMMENT_TEXT_MAX);
  });
  it('empty after cleaning, not a string or over 2000 characters is null; 2000 (counted by code point) is kept', () => {
    expect(cleanGuestText('  \u202e\u0001 ')).toBeNull();
    expect(cleanGuestText(42)).toBeNull();
    expect(cleanGuestText(null)).toBeNull();
    expect(cleanGuestText('x'.repeat(2001))).toBeNull();
    expect(cleanGuestText('😀'.repeat(2000))).toBe('😀'.repeat(2000));
  });
  it('the projection names its fields: a field a later version adds never reaches a guest', () => {
    const c = {
      id: 'cabc1234', author: 'Mehmet', by: 'owner' as const, at: '2026-11-25T10:00:00.000Z', x: 1, y: 2, text: 'Merhaba',
      replies: [{ id: 'cdef5678', author: 'Claude', by: 'agent' as const, at: '2026-11-25T10:01:00.000Z', text: 'Tamam', email: 'gizli@x.test' }],
      email: 'gizli@x.test', person: 'mehmet-nuraydin', agentId: 'sess-123',
    };
    const ctx = { owner: 'Mehmet', visible: new Set(['r1']) };
    const v = guestCommentView({ ...c, author: 'Mehmet Nuraydın' } as never, ctx);
    expect(Object.keys(v).sort()).toEqual(['at', 'author', 'by', 'id', 'replies', 'text', 'x', 'y']);
    expect(Object.keys(v.replies[0]).sort()).toEqual(['at', 'author', 'by', 'id', 'text']);
    expect(JSON.stringify(v)).not.toMatch(/gizli|mehmet-nuraydin|sess-123/);
    const pinned = guestCommentView({ ...c, elementId: 'r1', ox: 3, oy: 4, resolvedAt: '2026-11-25T11:00:00.000Z' } as never, ctx);
    expect(pinned).toMatchObject({ elementId: 'r1', ox: 3, oy: 4, resolvedAt: '2026-11-25T11:00:00.000Z' });
  });
  it('the owner is named as the share names them, never the brain\'s full name or the login name; agents and guests keep theirs', () => {
    const base = { id: 'cabc1234', at: '2026-11-25T10:00:00.000Z', x: 1, y: 2, text: 'x' };
    const owner = { ...base, author: 'Mehmet Nuraydın', by: 'owner' as const, replies: [{ id: 'cdef5678', author: 'mehmetnuraydin', by: 'owner' as const, at: base.at, text: 'y' }] };
    const v = guestCommentView(owner, { owner: 'Mehmet', visible: new Set() });
    expect([v.author, v.replies[0].author]).toEqual(['Mehmet', 'Mehmet']);
    expect(guestCommentView(owner, { owner: null, visible: new Set() }).author).toBe(GUEST_OWNER_FALLBACK);
    expect(JSON.stringify(guestCommentView(owner, { owner: null, visible: new Set() }))).not.toMatch(/Nuraydın|mehmetnuraydin/);
    expect(guestCommentView({ ...base, author: 'Claude', by: 'agent', replies: [] }, { owner: 'Mehmet', visible: new Set() }).author).toBe('Claude');
    expect(guestCommentView({ ...base, author: 'Ayşe', by: 'guest', replies: [] }, { owner: 'Mehmet', visible: new Set() }).author).toBe('Ayşe');
  });
  it('a pin on an element the guest does not see keeps its place, never the element id', () => {
    const c = { id: 'cabc1234', author: 'Mehmet', by: 'owner' as const, at: '2026-11-25T10:00:00.000Z', x: 5, y: 6, elementId: 'hidden', ox: 1, oy: 2, text: 'x', replies: [] };
    const v = guestCommentView(c, { owner: 'Mehmet', visible: new Set(['shape']) });
    expect(v).toMatchObject({ x: 5, y: 6 });
    expect(v.elementId).toBeUndefined();
    expect(v.ox).toBeUndefined();
  });
});

// ─── through the share listener ─────────────────────────────────────────────

function viewerFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dc-share-viewer-c-'));
  mkdirSync(join(dir, '.vite'), { recursive: true });
  writeFileSync(join(dir, 'share.html'), '<!doctype html><title>viewer</title>');
  writeFileSync(join(dir, '.vite', 'manifest.json'), JSON.stringify({ 'share.html': { file: 'assets/share-1.js', isEntry: true } }));
  return dir;
}

let w: FakeWorld;
let project: string;
let ctx: string;
const rect = (id: string, patch: Record<string, unknown> = {}): WhiteboardElement => ({ id, type: 'rectangle', x: 100, y: 50, width: 40, height: 30, version: 1, versionNonce: 7, index: `a${id}`.replace(/[^0-9A-Za-z]/g, 'x'), ...patch });

beforeAll(() => {
  w = fakeWorld();
  project = mkdtempSync(join(tmpdir(), 'dc-board-comments-'));
  ctx = join(project, '_dream_context');
  mkdirSync(ctx, { recursive: true });
  addVault('northwind', project, w.home);
  setShareViewerDirForTests(viewerFixture());
});
afterAll(async () => {
  await closeAllShares('shutdown');
  setShareViewerDirForTests(null);
});

/** A board with a plain shape, a widget card, an iframe and a deleted shape; one owner comment. */
async function boardWithComment(name: string): Promise<{ slug: string; ownerComment: string }> {
  const slug = createWhiteboard(ctx, name).slug;
  await mutateWhiteboard(ctx, slug, (b) => {
    b.elements.push(
      rect('shape'),
      rect('gone', { isDeleted: true }),
      { ...rect('frame'), type: 'iframe', link: 'https://frame.example' },
      { ...rect('card'), type: 'embeddable', link: 'dreamcontext://task/gizli', customData: { dc: { v: 1, kind: 'task', ref: 'gizli', title: 'Görev' } } },
    );
  });
  const c = await addComment(ctx, slug, { text: 'Sahibin sorusu', x: 10, y: 20, author: 'Mehmet Nuraydın', by: 'owner' });
  await addComment(ctx, slug, { text: 'Bu kartın içi', elementId: 'card', author: 'Mehmet Nuraydın', by: 'owner' });
  await addComment(ctx, slug, { text: 'Gömülü sayfa', elementId: 'frame', author: 'Mehmet Nuraydın', by: 'owner' });
  return { slug, ownerComment: c.id };
}

interface Guest { share: Share; h: Record<string, string> }
async function openAt(slug: string, access: 'view' | 'comment' | 'edit'): Promise<Guest> {
  const share = await openAndWait(() => openShare({ kind: 'board', vault: 'northwind', slug, access, ownerName: 'Mehmet' }).share);
  expect(share.state).toBe('open');
  const cookie = sessionCookie(await viaTunnel(share, 'GET', `/k/${share.token}`, { accept: 'text/html' }));
  return { share, h: { cookie, origin: share.origin ?? '', 'content-type': 'application/json' } };
}
const post = (g: Guest, path: string, body: unknown, extra: Record<string, string | undefined> = {}) =>
  viaTunnel(g.share, 'POST', path, { ...g.h, ...extra }, typeof body === 'string' ? body : JSON.stringify(body));
const get = (g: Guest, path: string) => viaTunnel(g.share, 'GET', path, { cookie: g.h.cookie });
const errorOf = (r: { body: string }) => (JSON.parse(r.body) as { error?: string }).error;
const commentsFile = (slug: string) => join(ctx, 'whiteboards', slug, `${slug}${COMMENTS_SUFFIX}`);
const fileText = (slug: string) => (existsSync(commentsFile(slug)) ? readFileSync(commentsFile(slug), 'utf8') : '');

describe('View: comments do not exist for the guest', () => {
  let g: Guest;
  let slug: string;
  let id: string;
  beforeAll(async () => { ({ slug, ownerComment: id } = await boardWithComment('Görüntülenen Pano')); g = await openAt(slug, 'view'); });
  afterAll(async () => { await closeAllShares('owner'); });

  it('GET /__share/comments is 404 and the rev poll carries no comments rev', async () => {
    expect((await get(g, '/__share/comments')).status).toBe(404);
    expect(Object.keys(JSON.parse((await get(g, '/__share/rev')).body))).toEqual(['rev', 'access']);
  });
  it('every comment write is 403 read_only and writes nothing; the name route too', async () => {
    const before = fileText(slug);
    for (const [path, body] of [['/__share/comments', { text: 'x', x: 1, y: 1 }], [`/__share/comments/${id}`, { action: 'resolve' }], [`/__share/comments/${id}`, { action: 'reply', text: 'x' }]] as const) {
      const r = await post(g, path, body);
      expect([r.status, errorOf(r)]).toEqual([403, 'read_only']);
    }
    expect(errorOf(await post(g, '/__share/name', { name: 'Ayşe' }))).toBe('read_only');
    expect(fileText(slug)).toBe(before);
  });
  it('another method or a path that is no comment id is 404 / 405', async () => {
    expect((await viaTunnel(g.share, 'DELETE', `/__share/comments/${id}`, g.h)).status).toBe(404);
    expect((await viaTunnel(g.share, 'PUT', '/__share/comments', g.h, '{}')).status).toBe(405);
    expect((await post(g, '/__share/comments/c1', {})).status).toBe(404);
    expect((await post(g, '/__share/comments/cabc1234/x', {})).status).toBe(404);
    expect((await post(g, '/__share/comments/NOTANID', {})).status).toBe(404);
  });
});

describe('Comment: the gate, add, reply, resolve, reopen; drawing refused; no delete', () => {
  let g: Guest;
  let slug: string;
  let ownerId: string;
  let mine: string;
  beforeAll(async () => {
    ({ slug, ownerComment: ownerId } = await boardWithComment('Yorumlanan Pano'));
    w.now += 61_000;
    g = await openAt(slug, 'comment');
  });
  afterAll(async () => { await closeAllShares('owner'); });

  it('GET lists the comments through the projection; the rev poll carries the comments rev', async () => {
    const r = await get(g, '/__share/comments');
    expect(r.status).toBe(200);
    const body = JSON.parse(r.body) as { comments: { id: string; author: string; by: string; elementId?: string; text: string }[]; rev: string };
    expect(body.comments.find((c) => c.id === ownerId)).toMatchObject({ author: 'Mehmet', by: 'owner' });
    expect(r.body).not.toContain('Nuraydın');
    // The card is on the guest's board (title only): its pin keeps the id; the iframe is not: its pin keeps only its place.
    expect(body.comments.find((c) => c.text === 'Bu kartın içi')?.elementId).toBe('card');
    expect(body.comments.find((c) => c.text === 'Gömülü sayfa')?.elementId).toBeUndefined();
    expect(r.body).not.toContain('"frame"');
    expect(body.rev).toMatch(/^[0-9a-f]{40}$/);
    const rev = JSON.parse((await get(g, '/__share/rev')).body);
    expect(rev).toMatchObject({ access: 'comment', comments: body.rev });
  });

  it('the gate: no session 401, wrong Origin 403, not JSON 415, no client IP refused, no name 409', async () => {
    const add = { text: 'Merhaba', x: 1, y: 1 };
    expect((await post(g, '/__share/comments', add, { cookie: undefined })).status).toBe(401);
    expect(errorOf(await post(g, '/__share/comments', add, { origin: 'https://evil.example' }))).toBe('bad_origin');
    expect((await post(g, '/__share/comments', add, { origin: undefined })).status).toBe(403);
    expect((await post(g, '/__share/comments', add, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post(g, '/__share/comments', add, { 'cf-connecting-ip': undefined })).status).toBe(400);
    const r = await post(g, '/__share/comments', add);
    expect([r.status, errorOf(r)]).toEqual([409, 'name_required']);
    expect(listComments(ctx, slug)).toHaveLength(3);
  });

  it('a named guest adds a comment: the author is the session name with by guest, whatever the body says', async () => {
    expect((await post(g, '/__share/name', { name: 'Ayşe' })).status).toBe(200);
    const boardRev = whiteboardRev(ctx, slug);
    const before = JSON.parse((await get(g, '/__share/rev')).body).comments as string;
    const r = await post(g, '/__share/comments', { text: 'Bu kutu\u202e neden burada?', x: 300, y: 40, author: 'Mehmet', by: 'owner', id: 'cforged01', access: 'edit' });
    expect(r.status).toBe(201);
    const c = (JSON.parse(r.body) as { comment: { id: string; author: string; by: string; text: string } }).comment;
    expect(c).toMatchObject({ author: 'Ayşe', by: 'guest', text: 'Bu kutu neden burada?' });
    expect(c.id).not.toBe('cforged01');
    mine = c.id;
    const stored = listComments(ctx, slug).find((x) => x.id === mine)!;
    expect(stored).toMatchObject({ author: 'Ayşe', by: 'guest', x: 300, y: 40 });
    // A comment never moves the board; the comments rev moves.
    expect(whiteboardRev(ctx, slug)).toBe(boardRev);
    expect(JSON.parse((await get(g, '/__share/rev')).body).comments).not.toBe(before);
    expect(g.share.access).toBe('comment');
  });

  it('a pin rides on an element the guest sees; a deleted, an iframe or an unknown element is bad_place', async () => {
    const r = await post(g, '/__share/comments', { text: 'Burası', elementId: 'shape' });
    expect(r.status).toBe(201);
    expect((JSON.parse(r.body) as { comment: unknown }).comment).toMatchObject({ elementId: 'shape', x: 140, y: 50, ox: 40, oy: 0 });
    for (const elementId of ['gone', 'frame', 'nothere', '../x', 7]) {
      const bad = await post(g, '/__share/comments', { text: 'x', elementId, x: 1, y: 1 });
      expect([bad.status, errorOf(bad)]).toEqual([400, 'bad_place']);
    }
    // A widget card is on the guest's board (title only): a pin on it is fine.
    expect((await post(g, '/__share/comments', { text: 'Kart', elementId: 'card' })).status).toBe(201);
  });

  it('bad words or places are 400; a body over 16 KB is 413; nothing is written', async () => {
    const before = fileText(slug);
    for (const body of [{ text: '', x: 1, y: 1 }, { text: '\u202e\u0001', x: 1, y: 1 }, { text: 'x'.repeat(2001), x: 1, y: 1 }, { text: 5, x: 1, y: 1 }]) {
      expect(errorOf(await post(g, '/__share/comments', body))).toBe('bad_comment');
    }
    for (const body of [{ text: 'x' }, { text: 'x', x: 'a', y: 1 }, { text: 'x', x: 1e9, y: 1 }, { text: 'x', x: Infinity, y: 1 }]) {
      expect(errorOf(await post(g, '/__share/comments', body))).toBe('bad_place');
    }
    expect(errorOf(await post(g, '/__share/comments', '[1,2]'))).toBe('bad_body');
    expect(errorOf(await post(g, '/__share/comments', '{nope'))).toBe('bad_body');
    expect((await post(g, '/__share/comments', { text: 'x', x: 1, y: 1, pad: 'y'.repeat(17 * 1024) })).status).toBe(413);
    expect(fileText(slug)).toBe(before);
  });

  it('reply, resolve and reopen on the owner\'s comment; resolving twice writes once', async () => {
    const reply = await post(g, `/__share/comments/${ownerId}`, { action: 'reply', text: 'Bence\u0000 doğru', author: 'Mehmet' });
    expect(reply.status).toBe(200);
    const rc = (JSON.parse(reply.body) as { comment: { replies: { author: string; by: string; text: string }[] } }).comment;
    expect(rc.replies.at(-1)).toMatchObject({ author: 'Ayşe', by: 'guest', text: 'Bence doğru' });
    expect((JSON.parse(reply.body) as { comment: { author: string } }).comment.author).toBe('Mehmet');
    expect(reply.body).not.toContain('Nuraydın');
    expect((await post(g, `/__share/comments/${ownerId}`, { action: 'resolve' })).status).toBe(200);
    expect(listComments(ctx, slug).find((c) => c.id === ownerId)!.resolvedAt).toBeTruthy();
    const once = fileText(slug);
    expect((await post(g, `/__share/comments/${ownerId}`, { action: 'resolve' })).status).toBe(200);
    expect(fileText(slug)).toBe(once);
    expect((await post(g, `/__share/comments/${ownerId}`, { action: 'reopen' })).status).toBe(200);
    expect(listComments(ctx, slug).find((c) => c.id === ownerId)!.resolvedAt).toBeUndefined();
    expect(errorOf(await post(g, `/__share/comments/${ownerId}`, { action: 'reply', text: '   ' }))).toBe('bad_comment');
  });

  it('a guest never deletes or edits a comment, its own included; an unknown id is 404 not_found', async () => {
    const before = fileText(slug);
    for (const action of ['delete', 'edit', undefined, 'DELETE']) {
      expect(errorOf(await post(g, `/__share/comments/${mine}`, { action, text: 'değişti' }))).toBe('bad_action');
    }
    expect((await viaTunnel(g.share, 'DELETE', `/__share/comments/${mine}`, g.h)).status).toBe(404);
    const r = await post(g, '/__share/comments/czzzzzzzz', { action: 'resolve' });
    expect([r.status, errorOf(r)]).toEqual([404, 'not_found']);
    expect(fileText(slug)).toBe(before);
  });

  it('every drawing write is 403 access_changed and the board is unchanged', async () => {
    const rev = whiteboardRev(ctx, slug);
    const r = await viaTunnel(g.share, 'PUT', '/__share/board', g.h, JSON.stringify({ elements: [rect('g1')] }));
    expect([r.status, errorOf(r)]).toEqual([403, 'access_changed']);
    expect(whiteboardRev(ctx, slug)).toBe(rev);
  });

  it('the owner\'s list shows the guest with the guest label; the comments never touch the board file (recall reads only the board)', async () => {
    const list = listComments(ctx, slug);
    expect(list.filter((c) => c.by === 'guest').map((c) => c.author)).toEqual(['Ayşe', 'Ayşe', 'Ayşe']);
    const boardFile = readFileSync(join(ctx, 'whiteboards', slug, `${slug}.excalidraw.md`), 'utf8');
    expect(boardFile).not.toContain('neden burada');
  });

  it('the CLI\'s comments list names a guest "<name> (guest)"; the owner and agents carry no label', async () => {
    const { registerWhiteboardCommand } = await import('../../src/cli/commands/whiteboard.js');
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    const cwd = process.cwd();
    const env = { NO_COLOR: process.env.NO_COLOR, FORCE_COLOR: process.env.FORCE_COLOR };
    process.env.NO_COLOR = '1';
    delete process.env.FORCE_COLOR;
    try {
      process.chdir(project);
      await addComment(ctx, slug, { text: 'Ajan notu', x: 5, y: 5, author: 'Claude', by: 'agent' });
      const program = new Command();
      program.exitOverride();
      registerWhiteboardCommand(program);
      await program.parseAsync(['node', 'dreamcontext', 'whiteboard', 'comments', 'list', slug, '--all']);
    } finally {
      process.chdir(cwd);
      log.mockRestore();
      for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    // eslint-disable-next-line no-control-regex
    const out = lines.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
    expect(out).toMatch(/Ayşe \(guest\)/);
    expect(out).toMatch(/↳ Ayşe \(guest\)/);
    expect(out).toMatch(/Mehmet(?! \(guest\))/);
    expect(out).toMatch(/Claude(?! \(guest\))/);
    expect(out).not.toMatch(/Mehmet \(guest\)|Claude \(guest\)/);
  });

  it('closing the link: a comment write is refused', async () => {
    await closeShare(g.share.id, 'owner');
    const r = await post(g, '/__share/comments', { text: 'geç', x: 1, y: 1 });
    expect([410, 401]).toContain(r.status);
  });
});

describe('a level or the link changing under a comment write (G7, K6, K10)', () => {
  let g: Guest;
  let slug: string;
  let ownerId: string;
  const lock = () => join(ctx, 'whiteboards', '.locks', `${slug}.lock`);
  const settle = () => new Promise((r) => setTimeout(r, 250));
  beforeAll(async () => {
    ({ slug, ownerComment: ownerId } = await boardWithComment('Değişen Pano'));
    w.now += 61_000;
    g = await openAt(slug, 'edit');
    expect((await post(g, '/__share/name', { name: 'Can' })).status).toBe(200);
  });
  afterAll(async () => { await closeAllShares('owner'); });

  it('Edit includes Comment: an Edit guest comments too', async () => {
    expect((await post(g, '/__share/comments', { text: 'Edit misafiri', x: 1, y: 1 })).status).toBe(201);
    expect((await get(g, '/__share/comments')).status).toBe(200);
  });

  it('lowered to View before the write starts: read_only; to Comment it still comments; back up it works', async () => {
    setShareAccess(g.share.id, 'view');
    expect(errorOf(await post(g, '/__share/comments', { text: 'x', x: 1, y: 1 }))).toBe('read_only');
    expect((await get(g, '/__share/comments')).status).toBe(404);
    setShareAccess(g.share.id, 'comment');
    expect((await post(g, '/__share/comments', { text: 'Yorum seviyesi', x: 1, y: 1 })).status).toBe(201);
    setShareAccess(g.share.id, 'edit');
  });

  it('lowered to View while the write waits for the board lock: access_changed, nothing written', async () => {
    const before = fileText(slug);
    expect(await acquireFileLockWithin(lock(), { waitMs: 1000, staleMs: 60_000 })).toBeTruthy();
    const pending = [post(g, '/__share/comments', { text: 'yolda', x: 1, y: 1 }), post(g, `/__share/comments/${ownerId}`, { action: 'resolve' })];
    await settle();
    setShareAccess(g.share.id, 'view');
    releaseFileLock(lock());
    for (const r of await Promise.all(pending)) expect([r.status, errorOf(r)]).toEqual([403, 'access_changed']);
    expect(fileText(slug)).toBe(before);
    setShareAccess(g.share.id, 'edit');
  });

  it('the link closed while the write waits for the lock: share_closed or cut, nothing written', async () => {
    const before = fileText(slug);
    expect(await acquireFileLockWithin(lock(), { waitMs: 1000, staleMs: 60_000 })).toBeTruthy();
    const pending = post(g, '/__share/comments', { text: 'kapanırken', x: 1, y: 1 }).catch(() => ({ status: 0, body: '{}' }));
    await settle();
    const closing = closeShare(g.share.id, 'owner');
    releaseFileLock(lock());
    await closing;
    const r = await pending;
    if (r.status !== 0) expect([410, 401]).toContain(r.status);
    await settle();
    expect(fileText(slug)).toBe(before);
  });
});

describe('the guest\'s share of the comments file (1 MB of its 2 MB)', () => {
  let g: Guest;
  let slug: string;
  beforeAll(async () => {
    ({ slug } = await boardWithComment('Dolu Pano'));
    // Fill the file past the guest's 1 MB with the owner's comments, still under the file's 2 MB.
    const filler = 'ö'.repeat(1000);
    const list = Array.from({ length: 600 }, (_, i) => ({ id: `cfill${String(i).padStart(6, '0')}`, author: 'Mehmet', by: 'owner', at: '2026-11-25T10:00:00.000Z', x: i, y: 0, text: filler, replies: [] }));
    writeFileSync(commentsFile(slug), JSON.stringify({ comments: list }, null, 2));
    const size = readFileSync(commentsFile(slug)).length;
    expect(size).toBeGreaterThan(GUEST_COMMENTS_MAX_BYTES);
    expect(size).toBeLessThan(COMMENTS_FILE_MAX_BYTES);
    expect(listComments(ctx, slug).length).toBe(600);
    w.now += 61_000;
    g = await openAt(slug, 'comment');
    expect((await post(g, '/__share/name', { name: 'Deniz' })).status).toBe(200);
  });
  afterAll(async () => { await closeAllShares('owner'); });

  it('a guest write past 1 MB is 413 too_large, nothing written; the owner still has room', async () => {
    const before = fileText(slug);
    const r = await post(g, '/__share/comments', { text: 'Bir tane daha', x: 1, y: 1 });
    expect([r.status, errorOf(r)]).toEqual([413, 'too_large']);
    const id = listComments(ctx, slug)[0].id;
    expect((await post(g, `/__share/comments/${id}`, { action: 'reply', text: 'yanıt' })).status).toBe(413);
    expect(fileText(slug)).toBe(before);
    await addComment(ctx, slug, { text: 'Sahip yine yazar', x: 1, y: 1, author: 'Mehmet', by: 'owner' });
    expect(listComments(ctx, slug).length).toBe(601);
  });
});
