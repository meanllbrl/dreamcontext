/**
 * Studio (the Design tab), W2: its pure model (where the tab is, the tree, sizes and frames, the
 * prototype bridge's gate, pins both ways, link following) and the server's drawn pages (a card,
 * a specimen, the themes) plus a prototype comment's size.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mutateWhiteboard, readWhiteboard } from '../../src/lib/whiteboards/store.js';
import { createFlow, initSystem } from '../../src/lib/whiteboards/design-roles.js';
import { upsertMaster, upsertTheme } from '../../src/lib/whiteboards/design-ops.js';
import { commentsForAgent } from '../../src/lib/whiteboards/comments-ask.js';
import { designState } from '../../src/lib/whiteboards/design-state.js';
import { designCardPage, designSpecimen, designThemes, tokenGroup } from '../../src/lib/whiteboards/design-pages.js';
import { addComment, listComments } from '../../src/lib/whiteboards/comments.js';
import {
  OVERVIEW, reviewTargets, componentTree, drawWidth, followGo, frameChrome, frameOf, parseViewId, pinToPoint, pointToPin, readProtoMessage,
  sizeOfWidth, viewId, type DesignStateDto, type DesignView, type StateMaster, type StateScreen,
} from '../../dashboard/src/pages/design/designModel';
import { tabsModel, TAB_PAGES } from '../../dashboard/src/components/layout/newshell/railModel';
import { sidebarMode } from '../../dashboard/src/components/layout/newshell/drawerModel';
import { keepsSavedView, readableTopView } from '../../dashboard/src/components/whiteboard/boardPlace';

describe('where the tab is', () => {
  const views: DesignView[] = [
    OVERVIEW, { kind: 'overview', tab: 'screens' }, { kind: 'overview', tab: 'components' }, { kind: 'flow', flow: 'takvim' },
    { kind: 'screen', flow: 'takvim', key: 'ders-ekle' }, { kind: 'proto', flow: 'takvim', key: 'hafta:gun' },
    { kind: 'component', name: 'button' }, { kind: 'theme' }, { kind: 'archive', slug: 'eski' },
    { kind: 'library', filter: 'all' }, { kind: 'library', filter: 'image' }, { kind: 'library', filter: 'video' }, { kind: 'library', filter: 'screen' }, { kind: 'asset', slug: 'notch-tanitimi' },
  ];
  it('every view survives its focus id', () => {
    for (const v of views) expect(parseViewId(viewId(v))).toEqual(v);
  });
  it('an old board slug opens that flow; junk is the overview', () => {
    expect(parseViewId('takvim')).toEqual({ kind: 'flow', flow: 'takvim' });
    for (const bad of ['screen:Takvim/x', 'proto:a', '../x', 'component:A B', 'theme:x', 'library:gif', 'asset:A B']) expect(parseViewId(bad)).toEqual(OVERVIEW);
  });
  it('Studio sits between Whiteboard and Apps and uses the project sidebar', () => {
    expect(TAB_PAGES.indexOf('design')).toBe(TAB_PAGES.indexOf('whiteboards') + 1);
    expect(TAB_PAGES.indexOf('apps')).toBe(TAB_PAGES.indexOf('design') + 1);
    const phone = tabsModel(true, true);
    expect(phone.tabs).not.toContain('design');
    expect(phone.more).toContain('design');
    expect(sidebarMode({ onChat: false, page: 'design' })).toBe('boards');
  });
});

describe('the component tree', () => {
  const m = (name: string, level: StateMaster['level'], folder: string | null): StateMaster => ({ name, level, folder, uses: 0, usedIn: [], variants: [], states: [] });
  it('levels into folders two deep, counts match', () => {
    const t = componentTree([m('button', 'atom', 'Actions'), m('icon-button', 'atom', 'Actions'), m('input', 'atom', 'Inputs/Text'), m('chip', 'atom', null), m('sheet', 'organism', 'Takvim'), m('frame', 'frame', null)]);
    expect(t.map((l) => [l.level, l.total])).toEqual([['atom', 4], ['molecule', 0], ['organism', 1]]);
    const atoms = t[0];
    expect(atoms.masters.map((x) => x.name)).toEqual(['chip']);
    expect(atoms.folders.map((f) => [f.name, f.total])).toEqual([['Actions', 2], ['Inputs', 1]]);
    expect(atoms.folders[1].folders[0]).toMatchObject({ name: 'Text', path: 'Inputs/Text', total: 1 });
  });
});

describe('sizes and frames', () => {
  const screen = (w: number): StateScreen => ({ key: 'x', master: 'x', variant: null, step: 1, commentCount: 0, cardIds: [], cards: [], size: [w, 900], links: [] });
  it('a width is a size; the frame follows the drawn width (≤ 600 phone)', () => {
    expect([390, 600, 601, 834, 1024, 1440].map(sizeOfWidth)).toEqual(['phone', 'phone', 'tablet', 'tablet', 'tablet', 'desktop']);
    expect(frameOf(390)).toBe('phone');
    expect(frameOf(1440)).toBe('window');
  });
  it('a phone screen without a tablet layout stays in its phone case at Tablet size (blocker 11: never stretched)', () => {
    expect(frameOf(drawWidth(screen(390), 'tablet'))).toBe('phone');
    expect(frameOf(834)).toBe('tablet');
    expect(frameChrome('tablet').bezel).toBeGreaterThan(0);
    expect(frameChrome('window').head).toBeGreaterThan(0);
  });
  it('a screen keeps its own width in its own size and in a size it has no layout for', () => {
    expect(drawWidth(screen(375), 'phone')).toBe(375);
    expect(drawWidth(screen(375), 'desktop')).toBe(375);
    expect(drawWidth(screen(1440), 'desktop')).toBe(1440);
    expect(frameOf(drawWidth(screen(1440), 'desktop'))).toBe('window');
  });
});

describe("a flow canvas opens readable (not at 10%)", () => {
  const inset = { top: 112, right: 32, bottom: 32, left: 32 };
  const row = (n: number, h = 872) => Array.from({ length: n }, (_, i) => ({ x: i * 430, y: 83, width: 390, height: h }));
  it('a board that fits at 30% or more keeps the normal fit', () => {
    expect(readableTopView(row(2), 1116, 724, inset)).toBeNull();
  });
  it('a wide, tall flow opens fitted to its width, never under 30%, its top at the insets', () => {
    const v = readableTopView([...row(14, 2000)], 1116, 724, inset)!;
    expect(v.zoom).toBeCloseTo(0.3, 5);
    // The first card's top-left lands at the insets: screen = (scene + scroll) * zoom.
    expect((0 + v.scrollX) * v.zoom).toBeCloseTo(inset.left, 5);
    expect((83 + v.scrollY) * v.zoom).toBeCloseTo(inset.top, 5);
  });
  it('a flow wider than tall reads at its width when that is above the floor', () => {
    const v = readableTopView(row(6, 2600), 1116, 724, inset)!;
    expect(v.zoom).toBeCloseTo((1116 - 64) / (5 * 430 + 390), 5);
  });
  it('a remembered view under the floor (the old 10% fit) gives way to the readable open; one at or above it is kept', () => {
    expect(keepsSavedView({ scrollX: 0, scrollY: 0, zoom: 0.1 }, 'readable')).toBe(false);
    expect(keepsSavedView({ scrollX: 0, scrollY: 0, zoom: 0.3 }, 'readable')).toBe(true);
    expect(keepsSavedView({ scrollX: 0, scrollY: 0, zoom: 0.1 }, 'fit')).toBe(true);
  });
  it('nothing to place, or no viewport yet: the normal fit', () => {
    expect(readableTopView([], 1116, 724, inset)).toBeNull();
    expect(readableTopView(row(9), 0, 0, inset)).toBeNull();
  });
});

describe('the prototype bridge (C7)', () => {
  const win = {};
  it('only this frame, only these shapes', () => {
    expect(readProtoMessage({ source: {}, data: { type: 'dc-proto-miss' } }, win)).toBeNull();
    expect(readProtoMessage({ source: win, data: { type: 'dc-proto-go', go: 'ders-ekle' } }, win)).toEqual({ type: 'dc-proto-go', go: 'ders-ekle' });
    expect(readProtoMessage({ source: win, data: { type: 'dc-proto-key', key: 'R' } }, win)).toEqual({ type: 'dc-proto-key', key: 'r' });
    expect(readProtoMessage({ source: win, data: { type: 'dc-proto-key', key: 'Enter' } }, win)).toBeNull();
    expect(readProtoMessage({ source: win, data: { type: 'dc-proto-point', x: -1, y: 4 } }, win)).toBeNull();
    expect(readProtoMessage({ source: win, data: { type: 'dc-proto-point', x: 12, y: 1800 } }, win)).toEqual({ type: 'dc-proto-point', x: 12, y: 1800 });
    expect(readProtoMessage({ source: win, data: { type: 'dc-proto-scroll', y: 640 } }, win)).toEqual({ type: 'dc-proto-scroll', y: 640 });
    expect(readProtoMessage({ source: win, data: { type: 'dc-proto-scroll', y: -3 } }, win)).toBeNull();
    expect(readProtoMessage({ source: {}, data: { type: 'dc-proto-scroll', y: 10 } }, win)).toBeNull();
    expect(readProtoMessage({ source: win, data: 'dc-proto-miss' }, win)).toBeNull();
  });
});

describe('pins (C8): a prototype point and back, ±1 px, in each size', () => {
  const card = { w: 358, h: Math.round(358 * 844 / 390) + 28 };
  const size: [number, number] = [390, 844];
  for (const [label, drawW, p] of [['phone, its own width', 390, { x: 200, y: 500 }], ['tablet', 834, { x: 700, y: 300 }], ['desktop', 1440, { x: 1300, y: 640 }]] as const) {
    it(label, () => {
      const pin = pointToPin(p, drawW, card, size, false);
      const back = pinToPoint(pin, drawW, card, size, false)!;
      expect(Math.abs(back.x - p.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.y - p.y)).toBeLessThanOrEqual(1);
    });
  }
});

let project: string;
let root: string;
beforeEach(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-design-studio-')));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

async function fixture() {
  const sys = await initSystem(root, { preset: 'none' });
  await mutateWhiteboard(root, sys.slug, (b) => {
    upsertTheme(b, { name: 'light', scheme: 'light', tokens: { primary: '#f60', bg: '#fff', 'text-muted': '#888' } }, undefined);
    upsertTheme(b, { name: 'dark', scheme: 'dark', extends: 'light', tokens: { bg: '#111' } }, undefined);
    upsertMaster(b, { name: 'button', level: 'atom', folder: 'Actions', variants: { danger: {} }, states: ['hover'], props: { label: 'Kaydet' } }, '<button style="background:var(--primary)">{{label}}</button>');
  });
  const { slug } = await createFlow(root, 'Takvim');
  await mutateWhiteboard(root, slug, (b) => {
    upsertMaster(b, { name: 'hafta', level: 'screen', size: [390, 844], screens: { '*': { group: 'Hafta', step: 1 } } }, `<main><dc-use master="${sys.slug}/button" data-go="gun"></dc-use></main>`);
    upsertMaster(b, { name: 'gun', level: 'screen', size: [1440, 900], screens: { '*': { group: 'Hafta', step: 2 } } }, '<main data-go="back">gün</main>');
  });
  const { placeUses } = await import('../../src/lib/whiteboards/design-ops.js');
  const { designWithLibraries } = await import('../../src/lib/whiteboards/design-libraries.js');
  for (const m of ['hafta', 'gun']) {
    await mutateWhiteboard(root, slug, (b) => { placeUses(b, { master: m, themes: ['light', 'dark'], states: [[]], props: {}, drawn: designWithLibraries(root, b, slug) }); });
  }
  return { sys: sys.slug, flow: slug };
}

describe("the server's drawn pages", () => {
  it('a screen card draws as its page; links follow C4; a card box rides in the state', async () => {
    const { flow } = await fixture();
    const s = designState(root) as unknown as DesignStateDto;
    const f = s.flows.find((x) => x.slug === flow)!;
    const hafta = f.groups[0].screens[0];
    expect(hafta.key).toBe('hafta');
    expect(hafta.cards[0].w).toBeGreaterThan(0);
    const page = designCardPage(root, flow, hafta.cardIds[0])!;
    expect(page.body).toContain('Kaydet');
    expect(page.size?.[0]).toBe(390);
    expect(designCardPage(root, flow, 'nope')).toBeNull();
    expect(followGo(s, flow, 'gun')).toEqual({ flow, key: 'gun' });
    expect(followGo(s, flow, 'back')).toBe('back');
    expect(followGo(s, flow, 'missing')).toBeNull();
  });
  it('a specimen: every variant in every state, one theme; the tokens it reads', async () => {
    await fixture();
    const dark = designSpecimen(root, 'button', 'dark')!;
    expect(dark.variants).toEqual(['default', 'danger']);
    expect(dark.states).toEqual(['default', 'hover']);
    expect(dark.page.scheme).toBe('dark');
    expect(dark.page.body.match(/Kaydet/g)).toHaveLength(4);
    expect(dark.tokens).toContain('primary');
    expect(designSpecimen(root, 'nope', null)).toBeNull();
  });
  it('the themes side by side, inherited values marked', async () => {
    await fixture();
    const t = designThemes(root)!;
    expect(t.themes.map((x) => x.name)).toEqual(expect.arrayContaining(['light', 'dark']));
    const primary = t.rows.find((r) => r.key === 'primary')!;
    expect(primary.values.dark).toEqual({ value: '#f60', inherited: true });
    expect(t.rows.find((r) => r.key === 'bg')!.values.dark).toEqual({ value: '#111', inherited: false });
    expect(tokenGroup('text-muted')).toBe('Text');
  });
  it('a prototype comment keeps its size; anything else is dropped', async () => {
    const { flow } = await fixture();
    const card = readWhiteboard(root, flow).board.elements.find((e) => (e as { customData?: { dc?: { use?: unknown } } }).customData?.dc?.use)!;
    await addComment(root, flow, { text: 'tablet', elementId: card.id, ox: 10, oy: 40, size: 'tablet', author: 'M', by: 'owner' });
    await addComment(root, flow, { text: 'odd', elementId: card.id, ox: 10, oy: 40, size: 'watch', author: 'M', by: 'owner' });
    const list = listComments(root, flow);
    expect(list.find((c) => c.text === 'tablet')?.size).toBe('tablet');
    expect(list.find((c) => c.text === 'odd')?.size).toBeUndefined();
  });
});

describe('flow review', () => {
  it('identifies screen, theme and device for each note in the same send', async () => {
    const { flow } = await fixture();
    const [a, b] = (designState(root) as unknown as DesignStateDto).flows[0].groups[0].screens;
    const targets = reviewTargets([a, b]);
    const first = a.cards.find(c => c.theme === 'dark')!;
    const last = b.cards.find(c => c.theme === 'light')!;
    expect(targets.get(first.id)).toMatchObject({ screen: { key: a.key }, size: 'phone', theme: 'dark' });
    expect(targets.get(last.id)).toMatchObject({ screen: { key: b.key }, size: 'desktop', theme: 'light' });
    expect(targets.has('not-a-screen')).toBe(false);
    const [c1, c2] = await Promise.all([first, last].map((c, i) =>
      addComment(root, flow, { text: 'Note '+i, elementId: c.id, ox: 12, oy: 58, size: i ? 'desktop' : 'phone' })));
    const batch = commentsForAgent(root, flow, [c1.id, c2.id]);
    for (const [id, card, size] of [[c1.id, first.id, 'phone'], [c2.id, last.id, 'desktop']]) {
      expect(batch.comments.find(c => c.id === id)?.on?.design).toContain('card '+card+' · '+size+' · card offset (12, 58)');
    }
    expect(batch.reply).toContain('Leave resolution to the owner');
    expect(batch.pointer).toContain('span screens');
    const folded = reviewTargets([{ ...a, devices: { desktop: b } }]);
    expect(folded.get(last.id)).toMatchObject({ screen: { key: a.key }, size: 'desktop' });
  });
});
