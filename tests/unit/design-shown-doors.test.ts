/**
 * Plan tasarimi-dogru-ac, the doors a design is shown at: which places of a changed screen are
 * outlined (C8), which face a board has (C9), a plain board's ring (C10), the phone and Telegram
 * (C11), and a closed card coming back with the same screens.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_CHANGED_PARTS, diffParts, treeOf, type PartNode } from '../../dashboard/src/pages/design/changedParts.js';
import { readMarkup } from '../../src/lib/whiteboards/design-look.js';
import { faceOf, namedScreens } from '../../dashboard/src/hooks/useBoardFace.js';
import { focusBox } from '../../dashboard/src/components/whiteboard/BoardFocusRing.js';
import { readPresentPayload } from '../../dashboard/src/components/appLink/presentPayload.js';
import { openedByCommand, reopenBody } from '../../dashboard/src/lib/turnCards.js';
import { phoneOpenOf } from '../../dashboard/src/components/phone/PhoneSuperDoors.js';
import { createFlow, initSystem } from '../../src/lib/whiteboards/design-roles.js';
import { placeUses, upsertMaster } from '../../src/lib/whiteboards/design-ops.js';
import { keepBeforeUpsert } from '../../src/lib/whiteboards/design-versions.js';
import { mutateWhiteboard } from '../../src/lib/whiteboards/store.js';
import type { CoverRequest } from '../../src/lib/whiteboards/board-shots.js';
import { MAX_PHONE_SCREENS, designPhonePictures } from '../../src/lib/whiteboards/design-phone-pictures.js';
import type { DesignShown } from '../../src/lib/whiteboards/design-shown.js';
import { cardOut } from '../../src/server/telegram/cards.js';

const n = (tag: string, text = '', kids: PartNode[] = [], attrs = ''): PartNode => ({ tag, attrs, text, kids });
const page = (...kids: PartNode[]) => n('body', '', [n('main', '', kids)]);
const changed: DesignShown = { key: 'iki', mark: 'changed', from: 1 };

describe('the places a changed screen outlines (C8)', () => {
  const rows = (...t: string[]) => t.map((x) => n('p', x));

  it('one changed line, one added line: those, by their place now', () => {
    expect(diffParts(page(...rows('a', 'b', 'c')), page(...rows('a', 'B', 'c')))).toEqual([[0, 1]]);
    expect(diffParts(page(...rows('a', 'b', 'c')), page(...rows('a', 'b', 'x', 'c')))).toEqual([[0, 2]]);
  });
  it('nothing changed, or a change of the whole screen: nothing', () => {
    expect(diffParts(page(...rows('a', 'b')), page(...rows('a', 'b')))).toEqual([]);
    expect(diffParts(page(...rows('a', 'b')), page(...rows('x', 'y')))).toEqual([]);
  });
  it("another variant's hidden block is no change, and never moves the count", () => {
    const css = ['.v-x [data-v]:not([data-v~=x]),.v-y [data-v]:not([data-v~=y]){display:none!important}'];
    const at = (y: string, last: string) => treeOf(readMarkup(`<div class="v-x"><p>a</p><p data-v="y">${y}</p><p data-v="x y">b</p><p>${last}</p></div>`), css);
    expect(diffParts(at('1', 'c'), at('2', 'c'))).toEqual([]);
    expect(diffParts(at('1', 'c'), at('2', 'C'))).toEqual([[0, 3]]);
  });
  it('text that moved past its icon outlines that button', () => {
    const at = (b: string) => treeOf(readMarkup(`<main><p>a</p><b>${b}</b><p>c</p></main>`), []);
    expect(diffParts(at('<svg></svg>FİLTRELER'), at('FİLTRELER<svg></svg>'))).toEqual([[0, 1]]);
    expect(diffParts(at('<svg></svg>FİLTRELER'), at('<svg></svg>FİLTRELER'))).toEqual([]);
  });
  it('more than six places is a new look', () => {
    const many = Array.from({ length: MAX_CHANGED_PARTS + 1 }, (_, i) => `r${i}`);
    const build = (mark: string) => page(...many.flatMap((r) => [n('p', r + mark), n('h2', `same ${r}`)]));
    expect(diffParts(build(''), build('!'))).toEqual([]);
  });
});

describe('the face of a board (C9)', () => {
  it('a flow with screens is its screens; empty, unknown or an older server is the canvas; the system its components', () => {
    expect(faceOf('akis', { role: 'flow', title: 'Akış', screens: [changed] })).toEqual({ kind: 'design', slug: 'akis', title: 'Akış', screens: [changed] });
    expect(faceOf('akis', { role: 'flow', screens: [] }).kind).toBe('board');
    expect(faceOf('akis', { role: 'system' })).toEqual({ kind: 'system', slug: 'akis' });
    for (const raw of [null, 'x', {}, { role: 'archive' }]) expect(faceOf('akis', raw).kind).toBe('board');
  });
  it('an embed names its screens after the file', () => {
    expect(namedScreens('a/x.excalidraw.md#bir,iki:yeni, ../kotu')).toEqual(['bir', 'iki:yeni']);
    expect(namedScreens('a/x.excalidraw.md')).toEqual([]);
  });
  it('its own window keeps the screens, a malformed set is dropped', () => {
    const slide = (design: unknown) => readPresentPayload(JSON.stringify({ name: 't', at: 0, slides: [{ id: 'a', title: 'a', label: 'a', path: '_dream_context/whiteboards/x/x.excalidraw.md', design }] }))?.slides[0];
    expect(slide({ screens: [changed] })?.design).toEqual({ screens: [changed] });
    expect(slide({ screens: [{ key: '../x' }] })?.design).toBeUndefined();
  });
});

describe('a plain board opened at a place (C10)', () => {
  it('the ring is round the named elements that are still there', () => {
    const el = (id: string, x: number, width: number, isDeleted = false) => ({ id, x, y: 0, width, height: 10, isDeleted });
    const box = focusBox([el('a', 0, 10), el('b', 100, -20), el('c', 900, 10, true), el('d', 500, 10)], { ids: ['a', 'b', 'c'] });
    expect(box && box.x + box.w - (box.x)).toBe(100 + 32);
    expect(focusBox([el('c', 0, 1, true)], { ids: ['c'] })).toBeNull();
    expect(focusBox([el('a', 0, 1)], undefined)).toBeNull();
  });
});

describe('a card he closed, and the phone', () => {
  it('comes back with the same screens', () => {
    expect(reopenBody({ id: 'c1', kind: 'whiteboard', ref: 'akis', design: { screens: [changed] } })).toEqual({ kind: 'whiteboard', ref: 'akis', design: { screens: [changed] } });
    expect(reopenBody({ id: 'c1', kind: 'whiteboard', ref: 'tahta', focus: { ids: ['a'] } })).toEqual({ kind: 'whiteboard', ref: 'tahta', focus: { ids: ['a'] } });
  });
  it('the place after --at is not a card', () => {
    expect(openedByCommand('dreamcontext super open board docs/a.excalidraw.md --at giris.excalidraw.md').map((c) => c.ref)).toEqual(['docs/a.excalidraw.md']);
  });
  it('a design opens on the phone, a plain whiteboard only on the Mac', () => {
    const open = phoneOpenOf('whiteboard', 'akis', 'Akış', { screens: [changed] });
    expect(open).toEqual({ card: { path: '_dream_context/whiteboards/akis/akis.excalidraw.md', kind: 'board', title: 'Akış', design: { screens: [changed] } } });
    expect(JSON.stringify(phoneOpenOf('whiteboard', 'tahta', 'Tahta'))).not.toContain('excalidraw');
  });
});

describe('a design card on Telegram (C11)', () => {
  let dir: string; let root: string; let flow: string;
  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'design-doors-')));
    root = join(dir, '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    await initSystem(root, {});
    flow = (await createFlow(root, 'Paket akisi')).slug;
    const draw = (name: string, html: string) => mutateWhiteboard(root, flow, (b) => {
      const master = { name, level: 'screen' as const, size: [390, 844] as [number, number] };
      keepBeforeUpsert(root, flow, b, { master, html });
      upsertMaster(b, master, html);
    });
    for (const name of ['bir', 'iki']) {
      await draw(name, `<main>${name} eski</main>`);
      await mutateWhiteboard(root, flow, (b) => { placeUses(b, { master: name, themes: [undefined], states: [[]] } as Parameters<typeof placeUses>[1]); });
    }
    await draw('iki', '<main>iki yeni</main>');
  });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

  const shoot = (seen: CoverRequest[]) => (async (pages: readonly CoverRequest[]) => { seen.push(...pages); return pages.map(() => Buffer.from('png')); }) as never;

  it('one picture per screen; a changed one holds its earlier look and today\'s side by side', async () => {
    const seen: CoverRequest[] = [];
    const pics = await designPhonePictures(root, flow, [{ key: 'bir', mark: null, from: null }, changed], 'tr', shoot(seen));
    expect(pics).toHaveLength(2);
    expect(seen[0].html).not.toContain('<iframe');
    expect(seen[1].html.match(/<iframe /g)).toHaveLength(2);
    expect(seen[1].html.indexOf('iki eski')).toBeGreaterThan(-1);
    expect(seen[1].html.indexOf('iki eski')).toBeLessThan(seen[1].html.indexOf('iki yeni'));
    expect(seen[1].html).toContain('Önce');
    expect(seen[1].width).toBeGreaterThan(780);
  });
  it('at most ten; nothing drawn is null, and the card falls back to its line', async () => {
    const seen: CoverRequest[] = [];
    await designPhonePictures(root, flow, Array.from({ length: 14 }, () => ({ key: 'bir', mark: null, from: null })), 'en', shoot(seen));
    expect(seen).toHaveLength(MAX_PHONE_SCREENS);
    expect(await designPhonePictures(root, flow, [changed], 'en', (async () => [null]) as never)).toBeNull();
    expect(await designPhonePictures(root, 'yok', [changed], 'en', shoot([]))).toBeNull();
  });
  it('the card hands over its own screens, and names each picture', async () => {
    const got: unknown[] = [];
    const out = await cardOut({ lang: 'tr', contextRoot: root, sessionId: 's', pictures: true, snapshot: (async () => null) as never, renderWhiteboard: async (_r, slug, screens) => { got.push(slug, screens); return [{ png: Buffer.from('x'), label: 'İki' }]; } },
      { id: 'c1', kind: 'whiteboard', ref: flow, shape: 'square', place: 'float', title: 'Paket', design: { screens: [changed] } });
    expect(got).toEqual([flow, [changed]]);
    expect(out.kind === 'media' && out.items[0].title).toBe('Paket · İki');
  });
});
