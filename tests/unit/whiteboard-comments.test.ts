import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { COMMENTS_FILE_SUFFIX, createWhiteboard, mutateWhiteboard, nextIndices, restoreWhiteboard, trashWhiteboard, whiteboardRev, whiteboardsDir } from '../../src/lib/whiteboards/store.js';
import {
  COMMENTS_SUFFIX, COMMENT_TEXT_MAX, addComment, commentsRev, deleteComment, listComments, mergeCommentsJson, openCommentCount,
  parseComments, replyToComment, serializeComments, setCommentResolved, type BoardComment,
} from '../../src/lib/whiteboards/comments.js';
import { WhiteboardNotFoundError, WhiteboardValidationError } from '../../src/lib/whiteboards/errors.js';
import { makeWidgetElement } from '../../src/lib/whiteboards/widgets.js';
import { classifyPath } from '../../src/lib/git-sync/semantic-merge.js';
import { decideBoardPath } from '../../src/lib/git-sync/board-exchange.js';
import {
  handleWhiteboardCommentAction, handleWhiteboardCommentAdd, handleWhiteboardCommentsList, handleWhiteboardRev, handleWhiteboardsList,
} from '../../src/server/routes/whiteboards.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';

/** Board comments (whiteboard Tur 2 §R2): stored beside the board, never in it. */
let root: string;
let slug: string;

beforeEach(() => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-comments-')));
  root = join(project, '_dream_context');
  mkdirSync(root);
  slug = createWhiteboard(root, 'Launch plan').slug;
});
afterEach(() => { rmSync(join(root, '..'), { recursive: true, force: true }); });

const file = () => join(whiteboardsDir(root), slug, `${slug}${COMMENTS_SUFFIX}`);
const me = { author: 'Mehmet', by: 'owner' as const };

describe('comments store', () => {
  it('a comment lands beside the board and never changes the board\'s rev', async () => {
    const rev = whiteboardRev(root, slug);
    expect(listComments(root, slug)).toEqual([]);
    expect(commentsRev(root, slug)).toBe('');
    const c = await addComment(root, slug, { text: '  Is Tuesday a hard date?  ', x: 10, y: 20, ...me });
    expect(c).toMatchObject({ author: 'Mehmet', by: 'owner', x: 10, y: 20, text: 'Is Tuesday a hard date?', replies: [] });
    expect(existsSync(file())).toBe(true);
    expect(whiteboardRev(root, slug)).toBe(rev);
    expect(commentsRev(root, slug)).toMatch(/^[0-9a-f]{40}$/);
    expect(listComments(root, slug)).toEqual([c]);
  });

  it('reply, resolve, reopen and delete; the open count follows', async () => {
    const a = await addComment(root, slug, { text: 'one', x: 0, y: 0, ...me });
    await addComment(root, slug, { text: 'two', x: 5, y: 5, ...me });
    expect(openCommentCount(root, slug)).toBe(2);
    const replied = await replyToComment(root, slug, a.id, { text: 'Moving it to Wednesday', author: 'Claude', by: 'agent' });
    expect(replied.replies).toHaveLength(1);
    expect(replied.replies[0]).toMatchObject({ author: 'Claude', by: 'agent', text: 'Moving it to Wednesday' });
    expect((await setCommentResolved(root, slug, a.id, true)).resolvedAt).toBeTruthy();
    expect(openCommentCount(root, slug)).toBe(1);
    const before = readFileSync(file(), 'utf-8');
    await setCommentResolved(root, slug, a.id, true); // already resolved: nothing written
    expect(readFileSync(file(), 'utf-8')).toBe(before);
    expect((await setCommentResolved(root, slug, a.id, false)).resolvedAt).toBeUndefined();
    await deleteComment(root, slug, a.id);
    expect(listComments(root, slug).map((c) => c.text)).toEqual(['two']);
    await expect(deleteComment(root, slug, a.id)).rejects.toThrow(WhiteboardNotFoundError);
  });

  it('a pin on an element rides on it: offset from the element, top-right by default; an unknown element is refused', async () => {
    const el = makeWidgetElement('note', { markdown: 'x' }, { x: 100, y: 50 }, nextIndices([], 1)[0]);
    await mutateWhiteboard(root, slug, (b) => { b.elements.push(el); });
    const c = await addComment(root, slug, { text: 'here', elementId: el.id, ...me });
    expect(c).toMatchObject({ elementId: el.id, x: 100 + (el.width as number), y: 50, ox: el.width, oy: 0 });
    const d = await addComment(root, slug, { text: 'there', elementId: el.id, x: 110, y: 60, ...me });
    expect(d).toMatchObject({ ox: 10, oy: 10 });
    await expect(addComment(root, slug, { text: 'x', elementId: 'nope', ...me })).rejects.toThrow(WhiteboardValidationError);
  });

  it('refuses empty or overlong text, a missing place, and a missing board', async () => {
    await expect(addComment(root, slug, { text: '   ', x: 0, y: 0, ...me })).rejects.toThrow(WhiteboardValidationError);
    await expect(addComment(root, slug, { text: 'x'.repeat(COMMENT_TEXT_MAX + 1), x: 0, y: 0, ...me })).rejects.toThrow(WhiteboardValidationError);
    await expect(addComment(root, slug, { text: 'x', ...me })).rejects.toThrow(WhiteboardValidationError);
    await expect(addComment(root, slug, { text: 'x', x: Number.NaN, y: 0, ...me })).rejects.toThrow(WhiteboardValidationError);
    await expect(addComment(root, 'missing', { text: 'x', x: 0, y: 0, ...me })).rejects.toThrow(WhiteboardNotFoundError);
  });

  it('a symlinked comments file is never read or written through', async () => {
    const outside = join(root, '..', 'outside.json');
    writeFileSync(outside, serializeComments([]), 'utf-8');
    symlinkSync(outside, file());
    expect(() => listComments(root, slug)).toThrow(WhiteboardValidationError);
    await expect(addComment(root, slug, { text: 'x', x: 0, y: 0, ...me })).rejects.toThrow(WhiteboardValidationError);
    expect(readFileSync(outside, 'utf-8')).toBe(serializeComments([]));
    expect(openCommentCount(root, slug)).toBe(0);
  });

  it('a broken file reads as no comments; bad records are dropped, never thrown', () => {
    writeFileSync(file(), '{not json', 'utf-8');
    expect(listComments(root, slug)).toEqual([]);
    expect(parseComments(JSON.stringify({ comments: [{ id: 'bad' }, { id: 'cabcdef1', at: '2026-11-25T10:00:00Z', x: 1, y: 2, text: 'ok', replies: [{ id: 'x' }] }] }))).toEqual([
      { id: 'cabcdef1', author: 'Someone', by: 'owner', at: '2026-11-25T10:00:00.000Z', x: 1, y: 2, text: 'ok', replies: [] },
    ]);
  });

  it('the comments travel with the board into the trash', async () => {
    await addComment(root, slug, { text: 'x', x: 0, y: 0, ...me });
    const { id } = await trashWhiteboard(root, slug);
    expect(existsSync(join(whiteboardsDir(root), '.trash', id, `${slug}${COMMENTS_SUFFIX}`))).toBe(true);
  });
});

function rec(id: string, extra: Partial<BoardComment> = {}): BoardComment {
  return { id, author: 'A', by: 'owner', at: '2026-11-25T10:00:00.000Z', x: 0, y: 0, text: id, replies: [], ...extra };
}
const S = (...c: BoardComment[]) => serializeComments(c);
const ids = (text: string) => parseComments(text).map((c) => c.id);

describe('mergeCommentsJson: record by record', () => {
  it('two people commenting at once both keep theirs', () => {
    expect(ids(mergeCommentsJson(S(rec('cbase001')), S(rec('cbase001'), rec('cours001')), S(rec('cbase001'), rec('ctheir01'))))).toEqual(['cbase001', 'cours001', 'ctheir01']);
  });

  it('a delete on one side stays deleted unless the other side changed that comment', () => {
    expect(ids(mergeCommentsJson(S(rec('cbase001')), S(), S(rec('cbase001'))))).toEqual([]);
    const replied = rec('cbase001', { replies: [{ id: 'creply01', author: 'B', by: 'owner', at: '2026-11-25T11:00:00.000Z', text: 'r' }] });
    expect(ids(mergeCommentsJson(S(rec('cbase001')), S(), S(replied)))).toEqual(['cbase001']);
  });

  it('replies union by id; a resolve on one side and a reply on the other both land', () => {
    const r1 = { id: 'creply01', author: 'B', by: 'owner' as const, at: '2026-11-25T11:00:00.000Z', text: 'one' };
    const r2 = { id: 'creply02', author: 'C', by: 'agent' as const, at: '2026-11-25T11:05:00.000Z', text: 'two' };
    const merged = parseComments(mergeCommentsJson(
      S(rec('cbase001')),
      S(rec('cbase001', { resolvedAt: '2026-11-25T12:00:00.000Z', replies: [r1] })),
      S(rec('cbase001', { replies: [r2] })),
    ));
    expect(merged[0].resolvedAt).toBe('2026-11-25T12:00:00.000Z');
    expect(merged[0].replies.map((r) => r.id)).toEqual(['creply01', 'creply02']);
  });

  it('the comments file is merged as comments by the sync and the board exchange', () => {
    expect(classifyPath(`whiteboards/${slug}/${slug}${COMMENTS_SUFFIX}`)).toBe('whiteboard-comments');
    expect(classifyPath(`_dream_context/whiteboards/a/a${COMMENTS_SUFFIX}`)).toBe('whiteboard-comments');
    expect(classifyPath(`whiteboards/a/b${COMMENTS_SUFFIX}`)).toBe('other');
    const base = Buffer.from(S(rec('cbase001')));
    const pick = decideBoardPath(`_dream_context/whiteboards/a/a${COMMENTS_SUFFIX}`, base, Buffer.from(S(rec('cbase001'), rec('cours001'))), Buffer.from(S(rec('cbase001'), rec('ctheir01'))));
    expect(pick.kind).toBe('both');
    expect(ids((pick as { bytes: Buffer }).bytes.toString('utf-8'))).toEqual(['cbase001', 'cours001', 'ctheir01']);
  });
});

async function call(
  handler: (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, root: string) => Promise<void>,
  opts: { method?: string; body?: unknown; params?: Record<string, string> } = {},
): Promise<{ status: number; body: any }> {
  let status = 0;
  let body: unknown = null;
  const res = {
    headersSent: false,
    writeHead(s: number) { status = s; this.headersSent = true; },
    setHeader() {},
    end(data?: string) { body = data ? JSON.parse(data) : null; },
  } as unknown as ServerResponse;
  const chunks = opts.body === undefined ? [] : [Buffer.from(JSON.stringify(opts.body))];
  const req = Object.assign(Readable.from(chunks), {
    method: opts.method ?? 'GET', url: '/', headers: { host: 'localhost:4000' },
  }) as unknown as IncomingMessage;
  return handler(req, res, opts.params ?? { slug }, root).then(() => ({ status, body }));
}

describe('comments routes', () => {
  it('add, list, reply, resolve, reopen, delete; the list and the rev poll carry the open count and the comments rev', async () => {
    const added = await call(handleWhiteboardCommentAdd, { method: 'POST', body: { text: 'Hi', x: 1, y: 2 } });
    expect(added.status).toBe(201);
    const id = added.body.comment.id as string;
    expect(added.body.comment).toMatchObject({ text: 'Hi', by: 'owner' });
    const listed = await call(handleWhiteboardCommentsList);
    expect(listed.body.comments).toHaveLength(1);
    expect(listed.body.rev).toMatch(/^[0-9a-f]{40}$/);
    expect((await call(handleWhiteboardRev)).body.commentsRev).toBe(listed.body.rev);
    expect((await call(handleWhiteboardsList, { params: {} })).body.whiteboards.find((b: any) => b.slug === slug).comments).toBe(1);
    const params = { slug, id };
    expect((await call(handleWhiteboardCommentAction, { method: 'POST', params, body: { action: 'reply', text: 'ok' } })).body.comment.replies).toHaveLength(1);
    expect((await call(handleWhiteboardCommentAction, { method: 'POST', params, body: { action: 'resolve' } })).body.comment.resolvedAt).toBeTruthy();
    expect((await call(handleWhiteboardsList, { params: {} })).body.whiteboards.find((b: any) => b.slug === slug).comments).toBeUndefined();
    expect((await call(handleWhiteboardCommentAction, { method: 'POST', params, body: { action: 'reopen' } })).body.comment.resolvedAt).toBeUndefined();
    expect((await call(handleWhiteboardCommentAction, { method: 'POST', params, body: { action: 'delete' } })).body).toEqual({ ok: true });
    expect((await call(handleWhiteboardCommentsList)).body.comments).toEqual([]);
  });

  it('a bad body is a 400, an unknown comment or board a 404', async () => {
    expect((await call(handleWhiteboardCommentAdd, { method: 'POST' })).status).toBe(400);
    expect((await call(handleWhiteboardCommentAdd, { method: 'POST', body: { text: '' , x: 0, y: 0 } })).status).toBe(400);
    expect((await call(handleWhiteboardCommentAction, { method: 'POST', params: { slug, id: 'cnope0001' }, body: { action: 'resolve' } })).status).toBe(404);
    expect((await call(handleWhiteboardCommentAction, { method: 'POST', params: { slug, id: 'x' }, body: { action: 'fly' } })).status).toBe(400);
    expect((await call(handleWhiteboardCommentsList, { params: { slug: 'missing' } })).status).toBe(404);
  });

  it('every comments route has a phone policy row', () => {
    for (const k of ['GET /api/whiteboards/:slug/comments', 'POST /api/whiteboards/:slug/comments', 'POST /api/whiteboards/:slug/comments/:id']) {
      expect(ROUTE_POLICY[k as keyof typeof ROUTE_POLICY]).toBeTruthy();
    }
  });
});

describe('a board restored under a new slug', () => {
  it('keeps its comments (the comments file follows the board file)', async () => {
    expect(COMMENTS_FILE_SUFFIX).toBe(COMMENTS_SUFFIX);
    await addComment(root, slug, { text: 'Keep me', x: 1, y: 2, author: 'Mehmet', by: 'owner' });
    const { id } = await trashWhiteboard(root, slug);
    createWhiteboard(root, 'Launch plan');
    const restored = await restoreWhiteboard(root, id);
    expect(restored.slug).toBe(`${slug}-2`);
    expect(listComments(root, restored.slug).map((c) => c.text)).toEqual(['Keep me']);
    expect(existsSync(join(whiteboardsDir(root), restored.slug, `${slug}${COMMENTS_SUFFIX}`))).toBe(false);
    expect(listComments(root, slug)).toEqual([]);
  });
});
