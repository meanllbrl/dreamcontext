import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createWhiteboard, mutateWhiteboard, resolveWhiteboardPath, trashWhiteboard, whiteboardRev } from '../../src/lib/whiteboards/store.js';
import { makeWidgetElement } from '../../src/lib/whiteboards/widgets.js';
import { handleWhiteboardDesign, handleWhiteboardDesignUsers, handleWhiteboardRev } from '../../src/server/routes/whiteboards.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';

/** The library routes (tasarim-kutuphane L5, D7, D11): what a using board reads from a library board. */
let root: string;

async function call(
  handler: (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, root: string) => Promise<void>,
  slug: string,
  url = '/',
): Promise<{ status: number; body: any }> {
  let status = 0;
  let body: unknown = null;
  const res = {
    headersSent: false,
    writeHead(s: number) { status = s; this.headersSent = true; },
    setHeader() {},
    end(data?: string) { body = data ? JSON.parse(data) : null; },
  } as unknown as ServerResponse;
  const req = Object.assign(Readable.from([]), { method: 'GET', url, headers: { host: 'localhost:4000' } }) as unknown as IncomingMessage;
  return handler(req, res, { slug }, root).then(() => ({ status, body }));
}

const card = (dc: Record<string, unknown>, i: number, extra: Record<string, unknown> = {}) =>
  ({ ...makeWidgetElement('html', { v: 1, ...dc } as never, { x: i * 500, y: 0, w: 400, h: 300 }, `a${i}`), ...extra });

beforeEach(async () => {
  root = join(realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-lib-routes-'))), '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  createWhiteboard(root, 'UI Kit', '', { design: true });
  createWhiteboard(root, 'Calendar', '', { design: true });
  await mutateWhiteboard(root, 'ui-kit', (b) => {
    b.elements.push(
      card({ html: '', theme: { name: 'kit', tokens: { primary: '#f00' } }, css: '.x{}' }, 1),
      card({ html: '<nav>secret-free</nav>', master: { name: 'nav-bar', level: 'component' } }, 2),
      card({ html: '<p>a note</p>', title: 'private note' }, 3),
      card({ use: { master: 'nav-bar' } }, 4),
      card({ html: '<b/>', master: { name: 'gone', level: 'atom' } }, 5, { isDeleted: true }),
      { id: 'txt1', type: 'text', text: 'owner text', x: 0, y: 0, width: 10, height: 10, index: 'a6', version: 1, isDeleted: false } as never,
    );
  });
  await mutateWhiteboard(root, 'calendar', (b) => {
    b.elements.push(
      card({ use: { master: 'nav-bar', lib: 'ui-kit' } }, 1),
      card({ html: '<dc-use master="brand/logo"></dc-use>', master: { name: 'screen', level: 'screen' } }, 2),
    );
  });
});
afterEach(() => {
  rmSync(join(root, '..'), { recursive: true, force: true });
});

describe('GET /api/whiteboards/:slug/design (L5)', () => {
  it('returns only the live theme and master cards, each reduced to id, index, isDeleted and customData.dc', async () => {
    const r = await call(handleWhiteboardDesign, 'ui-kit');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ slug: 'ui-kit', name: 'UI Kit', rev: whiteboardRev(root, 'ui-kit') });
    expect(r.body.elements).toHaveLength(2);
    for (const el of r.body.elements) expect(Object.keys(el).sort()).toEqual(['customData', 'id', 'index', 'isDeleted']);
    expect(r.body.elements.map((e: any) => e.customData.dc.theme?.name ?? e.customData.dc.master?.name)).toEqual(['kit', 'nav-bar']);
    const text = JSON.stringify(r.body);
    expect(text).not.toContain('private note');
    expect(text).not.toContain('owner text');
  });

  it('a trashed board is 404 with its trashId, a missing or corrupt one 404 missing with a reason, a bad slug never names a path', async () => {
    const { id } = await trashWhiteboard(root, 'ui-kit');
    const t = await call(handleWhiteboardDesign, 'ui-kit');
    expect(t.status).toBe(404);
    expect(t.body).toMatchObject({ state: 'trashed', trashId: id });
    const m = await call(handleWhiteboardDesign, 'nope');
    expect(m.status).toBe(404);
    expect(m.body.state).toBe('missing');
    for (const bad of ['../calendar', 'Calendar', '..', 'a/b']) {
      const b = await call(handleWhiteboardDesign, bad);
      expect(b.status, bad).toBe(404);
      expect(b.body.state).toBe('missing');
    }
    writeFileSync(resolveWhiteboardPath(root, 'calendar').file, '---\nnot: [valid\n---\n{{{');
    const c = await call(handleWhiteboardDesign, 'calendar');
    expect(c.status).toBe(404);
    expect(c.body.state).toBe('missing');
    expect(c.body.reason).toMatch(/does not parse/);
  });
});

describe('GET /api/whiteboards/:slug/rev libs (D7)', () => {
  it('carries the rev of each library the board references, derived by the server; missing and trashed named', async () => {
    const r = await call(handleWhiteboardRev, 'calendar');
    expect(r.body.libs).toEqual({ 'ui-kit': whiteboardRev(root, 'ui-kit'), brand: 'missing' });
    // A client-supplied list is ignored: the poll can never probe other slugs.
    const probe = await call(handleWhiteboardRev, 'calendar', '/?libs=secret-board,../x');
    expect(Object.keys(probe.body.libs).sort()).toEqual(['brand', 'ui-kit']);
    await trashWhiteboard(root, 'ui-kit');
    expect((await call(handleWhiteboardRev, 'calendar')).body.libs['ui-kit']).toBe('trashed');
    // A board with no library refs answers as before.
    createWhiteboard(root, 'Plain');
    expect((await call(handleWhiteboardRev, 'plain')).body.libs).toBeUndefined();
  });

  it('follows a library edit and a board edit that adds a reference', async () => {
    const before = (await call(handleWhiteboardRev, 'calendar')).body.libs['ui-kit'];
    await mutateWhiteboard(root, 'ui-kit', (b) => { b.elements.push(card({ html: '<i/>', master: { name: 'chip', level: 'atom' } }, 9)); });
    expect((await call(handleWhiteboardRev, 'calendar')).body.libs['ui-kit']).not.toBe(before);
    createWhiteboard(root, 'Icons', '', { design: true });
    await mutateWhiteboard(root, 'calendar', (b) => { b.elements.push(card({ use: { master: 'star', lib: 'icons' } }, 9)); });
    expect(Object.keys((await call(handleWhiteboardRev, 'calendar')).body.libs).sort()).toEqual(['brand', 'icons', 'ui-kit']);
  });
});

describe('GET /api/whiteboards/:slug/design-users (L5, D14)', () => {
  it('lists the boards drawing each master with their card counts', async () => {
    const r = await call(handleWhiteboardDesignUsers, 'ui-kit');
    expect(r.status).toBe(200);
    expect(r.body.masters['nav-bar']).toEqual([{ slug: 'calendar', name: 'Calendar', cards: 1 }]);
    expect((await call(handleWhiteboardDesignUsers, 'nope')).status).toBe(404);
  });
});

describe('guards (D11)', () => {
  it('both routes are owner routes with a policy row, and no share path serves them', () => {
    expect(ROUTE_POLICY['GET /api/whiteboards/:slug/design']).toBeTruthy();
    expect(ROUTE_POLICY['GET /api/whiteboards/:slug/design-users']).toBeTruthy();
    const src = readFileSync(join(__dirname, '../../src/server/shares/board-kind.ts'), 'utf-8');
    const paths = src.slice(src.indexOf('const GET_PATHS'), src.indexOf('const COMMENT_PATH'));
    expect(paths).not.toMatch(/\/api\//);
    expect(paths).not.toMatch(/design/);
  });
});
