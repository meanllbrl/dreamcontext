/**
 * 2026-12-01 (owner: "neden boardu açmıyor da png açıyor"): a Super showed a board's exported
 * PNG instead of the live board, because a whiteboard card reached Telegram only as a text line.
 * Now: an export PNG names its board, `super open image` of one opens the live board, and a
 * whiteboard card goes to Telegram as the board's pictures.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-open-board-export-home-`);
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { readSuperState, resetSuperIndex, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { emptySuperState, SUPER_SHOW_SECTION, type SuperContainer } from '../../src/lib/super/types.js';
import { SUPER_OWNER_HANDLERS, SUPER_VERB_HANDLERS, type SuperCaller } from '../../src/server/routes/super.js';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { createWhiteboard } from '../../src/lib/whiteboards/store.js';
import { withPngText } from '../../src/lib/whiteboards/raster.js';
import { BOARD_SLUG_KEY, RENDER_KIND_KEY } from '../../src/lib/whiteboards/render-mark.js';
import { exportRerouteNote, whiteboardOfExportPicture } from '../../src/lib/super/board-ref.js';
import { cardOut, type CardContext } from '../../src/server/telegram/cards.js';

type Reply = ServerResponse & { status: number; json: Record<string, unknown> };

/** A 1x1 PNG (any encoder's bytes) with the given text chunks. */
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const png = (text: Record<string, string> = {}): Buffer => withPngText(PNG_1X1, text);

let dir: string;
let root: string;
let slug: string;

function res(): Reply {
  const out = { status: 0, json: {} } as Reply;
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s) => { out.status = s; };
  (out as unknown as { end: (b?: string) => void }).end = (b) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}

async function agentOpen(body: Record<string, unknown>): Promise<Reply> {
  const r = res();
  const caller = { token: 't', who: { contextRoot: root }, state: await readSuperState(root) } as unknown as SuperCaller;
  await SUPER_VERB_HANDLERS.open(caller, body, r);
  return r;
}

function put(rel: string, data: Buffer): void {
  const abs = join(dirname(root), rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, data);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'super-open-board-export-'));
  root = join(dir, 'kit', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sess-board-png', enabled: true }));
  slug = createWhiteboard(root, 'CRO panosu').slug;
  _resetChatRegistry();
  _resetSuperInbox();
  resetSuperIndex();
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('whiteboardOfExportPicture', () => {
  const has = (s: string) => s === 'cro-panosu';
  it('reads the board an export names in its bytes', () => {
    expect(whiteboardOfExportPicture(png({ [RENDER_KIND_KEY]: 'export', [BOARD_SLUG_KEY]: 'cro-panosu' }), 'tmp/x.png', has)).toBe('cro-panosu');
  });
  it('an older export: its split or single file name', () => {
    const old = png({ [RENDER_KIND_KEY]: 'export' });
    expect(whiteboardOfExportPicture(old, 'tmp/b/cro-panosu-03-aktif-testler.png', has)).toBe('cro-panosu');
    expect(whiteboardOfExportPicture(old, 'tmp/cro-panosu.png', has)).toBe('cro-panosu');
    expect(whiteboardOfExportPicture(old, 'tmp/rapor.png', has)).toBeNull();
  });
  it('a layout check, a plain picture or a board this project lacks is no board', () => {
    expect(whiteboardOfExportPicture(png({ [RENDER_KIND_KEY]: 'layout', [BOARD_SLUG_KEY]: 'cro-panosu' }), 'cro-panosu.png', has)).toBeNull();
    expect(whiteboardOfExportPicture(png(), 'cro-panosu.png', has)).toBeNull();
    expect(whiteboardOfExportPicture(png({ [RENDER_KIND_KEY]: 'export', [BOARD_SLUG_KEY]: 'baska' }), 'cro-panosu.png', has)).toBeNull();
  });
});

describe('super open image of a board export', () => {
  it('opens the live board, keeps its label and says why', async () => {
    put('_dream_context/tmp/cro.png', png({ [RENDER_KIND_KEY]: 'export', [BOARD_SLUG_KEY]: slug }));
    const r = await agentOpen({ kind: 'image', ref: '_dream_context/tmp/cro.png', title: 'CRO panosu · 1 Ara', present: true, for: undefined });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const s = await readSuperState(root);
    expect(s.containers.map((k: SuperContainer) => [k.kind, k.ref, k.title])).toEqual([['whiteboard', slug, 'CRO panosu · 1 Ara']]);
    expect(JSON.stringify(r.json)).toContain(`super open whiteboard ${slug}`);
    // Asked with --present: the board is presented, as the picture would have been.
    expect(s.view.mode).toBe('present');
    expect(s.view.cards).toEqual([s.containers[0].id]);
  });

  it('several section pictures of one board are one board card', async () => {
    for (const n of ['01-a', '02-b']) put(`_dream_context/tmp/b/${slug}-${n}.png`, png({ [RENDER_KIND_KEY]: 'export', [BOARD_SLUG_KEY]: slug }));
    const r = await agentOpen({ kind: 'image', refs: [`_dream_context/tmp/b/${slug}-01-a.png`, `_dream_context/tmp/b/${slug}-02-b.png`], titles: ['a', 'b'] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((await readSuperState(root)).containers.map((k) => [k.kind, k.ref])).toEqual([['whiteboard', slug]]);
  });

  it('a board picture mixed with other pictures is refused, naming the board verb', async () => {
    put('_dream_context/tmp/cro.png', png({ [RENDER_KIND_KEY]: 'export', [BOARD_SLUG_KEY]: slug }));
    put('_dream_context/tmp/shot.png', png());
    const r = await agentOpen({ kind: 'image', refs: ['_dream_context/tmp/cro.png', '_dream_context/tmp/shot.png'] });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.json)).toContain(`super open whiteboard ${slug}`);
    expect((await readSuperState(root)).containers).toHaveLength(0);
  });

  it('a plain picture and a layout check stay pictures', async () => {
    put('_dream_context/tmp/shot.png', png());
    put('_dream_context/tmp/layout.png', png({ [RENDER_KIND_KEY]: 'layout', [BOARD_SLUG_KEY]: slug }));
    expect((await agentOpen({ kind: 'image', ref: '_dream_context/tmp/shot.png' })).status).toBe(200);
    expect((await agentOpen({ kind: 'image', ref: '_dream_context/tmp/layout.png' })).status).toBe(200);
    expect((await readSuperState(root)).containers.map((k) => k.kind)).toEqual(['image', 'image']);
  });

  it('the owner opening the picture himself keeps the picture', async () => {
    put('_dream_context/tmp/cro.png', png({ [RENDER_KIND_KEY]: 'export', [BOARD_SLUG_KEY]: slug }));
    const r = res();
    await SUPER_OWNER_HANDLERS.open({} as never, r, root, { path: '_dream_context/tmp/cro.png' }, 'main');
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((await readSuperState(root)).containers.map((k) => k.kind)).toEqual(['image']);
  });

  it('the note and the Super briefing name the live board', () => {
    expect(exportRerouteNote([slug])).toContain(`super open whiteboard ${slug}`);
    expect(SUPER_SHOW_SECTION).toContain('Never its export PNG');
  });
});

describe('a whiteboard card on Telegram', () => {
  const board = (): SuperContainer => ({ id: 'c1', kind: 'whiteboard', ref: slug, shape: 'square', place: 'float', title: 'CRO panosu' });
  const ctx = (extra: Partial<CardContext>): CardContext => ({ lang: 'tr', contextRoot: root, sessionId: 's', pictures: true, snapshot: (async () => null) as never, ...extra });

  it('goes as the board\'s pictures, each named by its section', async () => {
    const seen: string[] = [];
    const out = await cardOut(ctx({ renderWhiteboard: async (_r, s) => { seen.push(s); return [{ png: PNG_1X1, label: 'Bu hafta' }, { png: PNG_1X1, label: 'Aktif testler' }]; } }), board());
    expect(seen).toEqual([slug]);
    expect(out.kind).toBe('media');
    if (out.kind === 'media') expect(out.items.map((m) => [m.kind, m.title])).toEqual([['photo', 'CRO panosu · Bu hafta'], ['photo', 'CRO panosu · Aktif testler']]);
  });

  it('falls back to its text line: no renderer, nothing drawn, or no pictures allowed', async () => {
    expect((await cardOut(ctx({}), board())).kind).toBe('text');
    expect((await cardOut(ctx({ renderWhiteboard: async () => null }), board())).kind).toBe('text');
    let called = false;
    const out = await cardOut(ctx({ pictures: false, renderWhiteboard: async () => { called = true; return [{ png: PNG_1X1, label: 'x' }]; } }), board());
    expect(out.kind).toBe('text');
    expect(called).toBe(false);
  });
});
