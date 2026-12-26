/**
 * Plan tasarimi-dogru-ac (owner, 2026-12-26: a design an agent shows him opens in Studio's own view
 * on the screens that changed, never the whole board): what counts as new and changed (C2, C3), the
 * record of what he has seen, the page of an earlier version (C4), the card fields (C5), the open
 * from both chats (C1, C6) and a plain board's place (C10).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/design-changes-home-`);
});

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFlow, initSystem } from '../../src/lib/whiteboards/design-roles.js';
import { placeUses, upsertMaster } from '../../src/lib/whiteboards/design-ops.js';
import { keepBeforeUpsert, screenHistory } from '../../src/lib/whiteboards/design-versions.js';
import type { DesignMaster } from '../../src/lib/whiteboards/design.js';
import { designChanges, markSeen, rememberShown } from '../../src/lib/whiteboards/design-changes.js';
import { lookOf, readMarkup } from '../../src/lib/whiteboards/design-look.js';
import { designCardPage } from '../../src/lib/whiteboards/design-pages.js';
import { designState } from '../../src/lib/whiteboards/design-state.js';
import { boardCardFields, readDesignShown } from '../../src/lib/whiteboards/design-shown.js';
import { boardCard } from '../../src/lib/whiteboards/board-card.js';
import { foldOwnWrite, readLastWrite } from '../../src/lib/whiteboards/seen.js';
import { createWhiteboard, mutateWhiteboard, readWhiteboard, resolveWhiteboardPath } from '../../src/lib/whiteboards/store.js';
import { designRefOf } from '../../src/lib/super/board-ref.js';
import { readSuperState, resetSuperIndex, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperContainer } from '../../src/lib/super/types.js';
import { superRemoteView } from '../../src/lib/super/remote-view.js';
import { SUPER_VERB_HANDLERS, type SuperCaller } from '../../src/server/routes/super.js';
import { presentToChat, resetChatPanelsForTests } from '../../src/server/chat-panel.js';
import { superOpenCalls } from '../../src/cli/commands/present.js';

let dir: string;
let root: string;
let flow: string;

const HOUR = 3600_000;

/** Write a screen as the CLI does: keep the version it replaces, then upsert. */
async function draw(name: string, html: string, more: Partial<DesignMaster> = {}): Promise<void> {
  const master: DesignMaster = { name, level: 'screen', size: [390, 844], ...more };
  await mutateWhiteboard(root, flow, (b) => {
    keepBeforeUpsert(root, flow, b, { master, html });
    upsertMaster(b, master, html);
  });
}
async function place(name: string, variant?: string): Promise<void> {
  await mutateWhiteboard(root, flow, (b) => { placeUses(b, { master: name, ...(variant ? { variant } : {}), themes: [undefined], states: [[]] } as Parameters<typeof placeUses>[1]); });
}
/** Move every kept version and creation time of a screen back in time. */
function age(name: string, ms: number): void {
  const file = join(resolveWhiteboardPath(root, flow).dir, '.screen-versions', `${name}.json`);
  const h = JSON.parse(readFileSync(file, 'utf-8')) as { versions: { at: string }[]; created?: string };
  for (const v of h.versions) v.at = new Date(Date.parse(v.at) - ms).toISOString();
  if (h.created) h.created = new Date(Date.parse(h.created) - ms).toISOString();
  writeFileSync(file, JSON.stringify(h));
}
const keys = (c: Awaited<ReturnType<typeof designChanges>>) => c!.screens.map((s) => `${s.key}${s.mark ? `=${s.mark}` : ''}`);

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'design-changes-')));
  root = join(dir, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sess-design', enabled: true }));
  resetSuperIndex();
  resetChatPanelsForTests();
  await initSystem(root, {});
  flow = (await createFlow(root, 'Paket akisi')).slug;
  for (const n of ['bir', 'iki', 'uc', 'dort']) {
    await draw(n, `<main><h1>${n}</h1><p>eski</p></main>`);
    await place(n);
    age(n, 30 * 24 * HOUR);
  }
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('what changed (C2, C3)', () => {
  it('no record: the oldest version of the last 12 hours is the before, only what looks different is shown', async () => {
    await draw('iki', '<main><h1>iki</h1><p>yeni</p></main>');
    await draw('iki', '<main><h1>iki</h1><p>en yeni</p></main>');
    await draw('uc', '<main><h1>uc</h1><p>gecici</p></main>');
    await draw('uc', '<main><h1>uc</h1><p>eski</p></main>');
    const c = await designChanges(root, flow);
    expect(c).toEqual({ source: 'recent', screens: [{ key: 'iki', mark: 'changed', from: 1 }] });
    // Named: always shown, with its mark when it has one (criterion 4).
    expect(keys(await designChanges(root, flow, ['bir', 'iki']))).toEqual(['bir', 'iki=changed']);
  });

  it('a screen created in the window is New, also when it was written again since', async () => {
    await draw('bes', '<main>bes</main>');
    await place('bes');
    await draw('bes', '<main>bes 2</main>');
    expect(screenHistory(root, flow, 'bes').created).toBeTruthy();
    expect(keys(await designChanges(root, flow))).toEqual(['bes=new']);
  });

  it('he looks at 2 of N, one changes: exactly that one, and no old screen is ever New (criterion 5)', async () => {
    rememberShown(root, flow, (await designChanges(root, flow, ['bir', 'iki']))!.screens);
    await markSeen(root, flow, 'bir', 'phone');
    await markSeen(root, flow, 'iki', 'phone');
    await draw('iki', '<main><h1>iki</h1><p>yeni</p></main>');
    expect(await designChanges(root, flow)).toEqual({ source: 'unseen', screens: [{ key: 'iki', mark: 'changed', from: 1 }] });
    await draw('dort', '<main><h1>dort</h1><p>yeni</p></main>');
    expect(keys(await designChanges(root, flow))).toEqual(['dort=changed', 'iki=changed'].sort());
  });

  it('a set he has not finished stays unseen; once he has, a new open shows the last set with its marks (criterion 6)', async () => {
    await draw('bir', '<main><h1>bir</h1><p>yeni</p></main>');
    await draw('iki', '<main><h1>iki</h1><p>yeni</p></main>');
    const first = (await designChanges(root, flow))!;
    rememberShown(root, flow, first.screens);
    await markSeen(root, flow, 'bir', 'phone');
    expect(keys(await designChanges(root, flow))).toEqual(['iki=changed']);
    await markSeen(root, flow, 'iki', 'phone');
    expect(await designChanges(root, flow)).toEqual({ source: 'last', screens: first.screens });
    expect(keys(await designChanges(root, flow, ['iki']))).toEqual(['iki=changed']);
  });

  it('a desktop layout changed alone marks its screen, at that size; its own key names the screen (criterion 7)', async () => {
    await draw('bir-genis', '<main>genis</main>', { size: [1440, 900], device: { of: 'bir', size: 'desktop' } });
    await place('bir-genis');
    age('bir-genis', 30 * 24 * HOUR);
    await draw('bir-genis', '<main>genis 2</main>', { size: [1440, 900], device: { of: 'bir', size: 'desktop' } });
    expect((await designChanges(root, flow))!.screens).toEqual([{ key: 'bir', mark: 'changed', from: 1, size: 'desktop' }]);
    expect((await designChanges(root, flow, ['bir-genis']))!.screens).toEqual([{ key: 'bir', mark: 'changed', from: 1, size: 'desktop' }]);
    await markSeen(root, flow, 'bir', 'phone');
    expect(keys(await designChanges(root, flow))).toEqual(['bir=changed']);
    await markSeen(root, flow, 'bir', 'desktop');
    expect((await designChanges(root, flow))!.source).not.toBe('unseen');
  });

  it('one master holds every variant: only the variant that looks different is Changed', async () => {
    const V = ['x', 'y'];
    const html = (vs: string[], xText: string, more = '') => `<style>.pb{padding:4px}${more}${vs.map((v) => `.v-${v} [data-v]:not([data-v~=${v}])`).join(',')}{display:none!important}</style><div class="pb v-{{v}}"><p data-v="${vs.join(' ')}">ortak</p><p data-v="x" class="a">${xText}</p><p data-v="y">y</p></div>`;
    const meta = (vs: string[]) => ({ props: { v: 'x' }, variants: Object.fromEntries(vs.map((v) => [v, { v }])) });
    await draw('cok', html(V, 'eski'), meta(V));
    for (const v of V) await place('cok', v);
    age('cok', 30 * 24 * HOUR);
    for (const k of ['bir', 'iki', 'uc', 'dort', 'cok:x', 'cok:y']) await markSeen(root, flow, k, 'phone');
    await draw('cok', html(V, 'yeni'), meta(V));
    expect(keys(await designChanges(root, flow))).toEqual(['cok:x=changed']);
    await markSeen(root, flow, 'cok:x', 'phone');
    // A rule only one variant meets.
    await draw('cok', html(V, 'yeni', '.v-y .pb,.v-y{color:red}'), meta(V));
    expect(keys(await designChanges(root, flow))).toEqual(['cok:y=changed']);
    await markSeen(root, flow, 'cok:y', 'phone');
    // A new variant with its own block and rule: New alone.
    await draw('cok', html([...V, 'z'], 'yeni', '.v-y .pb,.v-y{color:red}.v-z .a{color:blue}'), meta([...V, 'z']));
    await place('cok', 'z');
    expect(keys(await designChanges(root, flow))).toEqual(['cok:z=new']);
  });

  it('hidden only when the CSS is certain of it', () => {
    const page = (css: string, body: string) => lookOf(readMarkup(body), css).page();
    const same = (css: string, a: string, b: string) => page(css, a) === page(css, b);
    const [a, b] = ['<div class="m"><i data-s="1">a</i></div>', '<div class="m"><i data-s="1">b</i></div>'];
    expect(same('.m [data-s]{display:none}', a, b)).toBe(true);
    expect(same('.m [data-s]{display:none}.m [data-s~="1"]{display:flex}', a, b)).toBe(false);
    expect(same('@media print{.m [data-s]{display:none}}', a, b)).toBe(false);
    expect(same('.m:hover [data-s]{display:none}', a, b)).toBe(false);
    expect(same('.m:has(> i[data-s]) i{display:none}', a, b)).toBe(true);
    // A rule that reaches nothing changes nothing; one that reaches it does.
    expect(page('.m{color:red}.q{color:red}', a)).toBe(page('.m{color:red}.q{color:blue}', a));
    expect(page('.m{color:red}', a)).not.toBe(page('.m{color:blue}', a));
    expect(same('', '<svg><path d="M0"/><g/></svg><b>x</b>', '<svg><path d="M1"/><g/></svg><b>x</b>')).toBe(false);
  });

  it('text that moves among its children is a change; a hidden block between is none', () => {
    const page = (body: string, css = '') => lookOf(readMarkup(body), css).page();
    expect(page('<b><svg/>FİLTRELER</b>')).not.toBe(page('<b>FİLTRELER<svg/></b>'));
    expect(page('<b>a b<i></i>c</b>')).not.toBe(page('<b>a<i></i>b c</b>'));
    const css = '.gone{display:none}';
    expect(page('<b>bir <i class="gone">x</i> iki<svg/></b>', css)).toBe(page('<b>bir iki<svg/></b>', css));
  });

  it('a hidden block a drawn element points at is a change there; one nobody points at is none', () => {
    const page = (d: string, use: string) => lookOf(readMarkup(`<svg style="display:none"><symbol id="x"><path d="${d}"/></symbol><symbol id="w"><use href="#x"/></symbol></svg><p>${use}</p>`), '').page();
    expect(page('M0', '<svg><use href="#x"/></svg>')).not.toBe(page('M1', '<svg><use href="#x"/></svg>'));
    expect(page('M0', '<svg><use xlink:href="#w"/></svg>')).not.toBe(page('M1', '<svg><use xlink:href="#w"/></svg>'));
    expect(page('M0', '<i style="fill:url(#x)"></i>')).not.toBe(page('M1', '<i style="fill:url(#x)"></i>'));
    expect(page('M0', '<a href="#x">git</a>')).toBe(page('M1', '<a href="#x">git</a>'));
  });

  it('a nested rule hides its own element, never the block it is written in', () => {
    const page = (t: string) => lookOf(readMarkup(`<div class="k"><b class="x">1</b><p>${t}</p></div>`), '.k{color:red; .x{color:blue; display:none; }}').page();
    expect(page('a')).not.toBe(page('b'));
  });

  it('an edit made after his look is Changed at the next open', async () => {
    await draw('bes', '<main>bes</main>');
    await place('bes');
    const first = (await designChanges(root, flow, ['bes']))!;
    expect(first.screens[0].mark).toBe('new');
    rememberShown(root, flow, first.screens);
    await markSeen(root, flow, 'bes', 'phone');
    await draw('bes', '<main>bes 2</main>');
    expect((await designChanges(root, flow, ['bes']))!.screens).toEqual([{ key: 'bes', mark: 'changed', from: 1 }]);
  });

  it('both layouts changed and one was looked at: the other is still offered', async () => {
    const wide = { size: [1440, 900] as [number, number], device: { of: 'bir', size: 'desktop' as const } };
    await draw('bir-genis', '<main>genis</main>', wide);
    await place('bir-genis');
    age('bir-genis', 30 * 24 * HOUR);
    await draw('bir', '<main>yeni</main>');
    await draw('bir-genis', '<main>genis 2</main>', wide);
    rememberShown(root, flow, (await designChanges(root, flow))!.screens);
    await markSeen(root, flow, 'bir', 'phone');
    expect(await designChanges(root, flow)).toEqual({ source: 'unseen', screens: [{ key: 'bir', mark: 'changed', from: 1, size: 'desktop' }] });
  });

  it('a new layout is a change of its old screen, never a New screen', async () => {
    await draw('bir-genis', '<main>genis</main>', { size: [1440, 900], device: { of: 'bir', size: 'desktop' } });
    await place('bir-genis');
    const want = [{ key: 'bir', mark: 'changed', from: null, size: 'desktop' }];
    const first = (await designChanges(root, flow))!;
    expect(first.screens).toEqual(want);
    expect(readDesignShown({ screens: first.screens })!.screens).toEqual(want);
    rememberShown(root, flow, first.screens);
    await markSeen(root, flow, 'iki', 'phone');
    expect(await designChanges(root, flow)).toEqual({ source: 'unseen', screens: want });
  });

  it('moving a card, a token edit and a link mark nothing (criterion 8)', async () => {
    // All four were drawn together and count as new until looked at.
    for (const n of ['bir', 'iki', 'uc', 'dort']) await markSeen(root, flow, n, 'phone');
    await mutateWhiteboard(root, flow, (b) => { for (const e of b.elements) { e.x = Number(e.x) + 500; (e as { updated?: number }).updated = Date.now(); } });
    const sys = designState(root).system!.slug;
    await mutateWhiteboard(root, sys, (b) => {
      for (const e of b.elements) {
        const t = (e.customData as { dc?: { theme?: { tokens?: Record<string, string> } } } | undefined)?.dc?.theme;
        if (t?.tokens) t.tokens.bg = '#123456';
      }
    });
    await draw('uc', '<main><h1 data-go="iki">uc</h1><p>eski</p></main>');
    expect((await designChanges(root, flow))!.source).not.toBe('unseen');
  });

  it('a new variant is New, a broken record reads as none', async () => {
    await draw('bir', '<main><h1>bir</h1><p>eski</p></main>', { variants: { bos: {} } });
    await place('bir', 'bos');
    expect(keys(await designChanges(root, flow))).toEqual(['bir:bos=new']);
    mkdirSync(join(root, 'whiteboards', '.locks', 'design-seen'), { recursive: true });
    writeFileSync(join(root, 'whiteboards', '.locks', 'design-seen', `${flow}.json`), '{ not json');
    expect(keys(await designChanges(root, flow))).toEqual(['bir:bos=new']);
    expect(await markSeen(root, flow, 'yok')).toBe(false);
  });

  it('draws a card as a kept version drew it (C4)', async () => {
    await draw('iki', '<main><h1>iki</h1><p>yeni</p></main>');
    const card = designState(root).flows[0].groups.flatMap((g) => g.screens).find((s) => s.key === 'iki')!.cardIds[0];
    expect(designCardPage(root, flow, card)!.body).toContain('yeni');
    expect(designCardPage(root, flow, card, 1)!.body).toContain('eski');
    expect(() => designCardPage(root, flow, card, 9)).toThrow(/no v9/);
  });
});

describe('the card (C1, C5, C6)', () => {
  type Reply = ServerResponse & { status: number; json: { error?: string; message?: string; result: { note?: string; container: SuperContainer; containers: SuperContainer[] } } };
  async function open(body: Record<string, unknown>): Promise<Reply> {
    const out = { status: 0, json: {} } as unknown as Reply;
    (out as unknown as { writeHead: (s: number) => void }).writeHead = (s) => { out.status = s; };
    (out as unknown as { end: (b?: string) => void }).end = (b) => { out.json = b ? JSON.parse(b) : {}; };
    await SUPER_VERB_HANDLERS.open({ token: 't', who: { contextRoot: root }, state: await readSuperState(root) } as unknown as SuperCaller, body, out);
    return out;
  }

  it('one parser: <flow>/<screen>, with a variant, or any board spelling', () => {
    expect(designRefOf('paket/bir:bos')).toEqual({ slug: 'paket', key: 'bir:bos' });
    expect(designRefOf('_dream_context/whiteboards/paket/paket.excalidraw.md')).toEqual({ slug: 'paket', key: null });
    for (const bad of ['a/b/c', '../x', 'docs/x.png', 'A/b', '/b']) expect(designRefOf(bad)).toBeNull();
  });

  it('studio, whiteboard and board name the same card, with exactly the named screens (criteria 1, 2)', async () => {
    const r = await open({ kind: 'studio', refs: [`${flow}/iki`, `${flow}/uc`] });
    expect(r.status).toBe(200);
    expect(r.json.result.containers).toHaveLength(1);
    expect(r.json.result.container).toMatchObject({ kind: 'whiteboard', ref: flow, title: 'Paket akisi', design: { screens: [{ key: 'iki' }, { key: 'uc' }] } });
    expect(r.json.result.note).toContain(`${flow}/<screen>`);
    const labelled = await open({ kind: 'studio', refs: [`${flow}/iki`, `${flow}/uc`], titles: ['', 'Yeni paket'] });
    expect(labelled.status).toBe(200);
    expect(labelled.json.result.container.title).toBe('Yeni paket');
    const again = await open({ kind: 'whiteboard', ref: `${flow}/dort` });
    expect(again.json.result.container.design!.screens.map((s) => s.key)).toEqual(['dort']);
    const file = await open({ kind: 'board', ref: `_dream_context/whiteboards/${flow}/${flow}.excalidraw.md` });
    expect(file.json.result.container.kind).toBe('whiteboard');
    expect(file.json.result.container.design!.screens.length).toBeGreaterThan(0);
    // Written, read back and seen from the phone with its screens (criterion 12).
    resetSuperIndex();
    const state = await readSuperState(root);
    expect(state.containers).toHaveLength(1);
    expect(state.containers[0].design).toEqual(file.json.result.container.design);
    expect(superRemoteView(state, 'v', null).containers[0].design).toEqual(state.containers[0].design);
  });

  it('an unknown screen is refused with the screens there are (criterion 9)', async () => {
    const r = await open({ kind: 'whiteboard', ref: `${flow}/yok` });
    expect(r.status).toBe(404);
    expect(r.json.message).toMatch(/bir, dort, iki, uc/);
  });

  it('a malformed field is dropped, never the card', () => {
    expect(readDesignShown({ screens: [{ key: '../x', mark: 'new', from: null }] })).toBeNull();
    expect(readDesignShown({ screens: Array.from({ length: 201 }, () => ({ key: 'a', mark: null, from: null })) })).toBeNull();
    expect(boardCardFields({ design: { screens: [{ key: 'a', mark: 'changed', from: 0 }] }, focus: { ids: [1] } })).toEqual({ design: { screens: [{ key: 'a', mark: null, from: null }] } });
  });

  it('a normal chat presents the same card: named screens of one design are one tab', async () => {
    const r = await presentToChat('pin-1', dir, { refs: [`${flow}/iki`, `${flow}/uc`] });
    expect(r).toMatchObject({ ok: true, presented: { title: 'Paket akisi', count: 1, kinds: ['board'] } });
    const bad = await presentToChat('pin-1', dir, { refs: [`${flow}/yok`] });
    expect(bad).toMatchObject({ ok: false, status: 404, error: 'unknown_screen' });
    expect(superOpenCalls({ refs: [`${flow}/iki`] })).toEqual([{ kind: 'whiteboard', ref: `${flow}/iki` }]);
    expect(superOpenCalls({ refs: [`${flow}/iki`, `${flow}/uc`], title: 'Yeni paket' })).toEqual([{ kind: 'whiteboard', refs: [`${flow}/iki`, `${flow}/uc`], title: 'Yeni paket' }]);
  });
});

describe('a plain whiteboard (C10)', () => {
  it('opens on the last agent write, or the named place; with no record on the whole board', async () => {
    const slug = createWhiteboard(root, 'Duz', '', { by: 'agent' }).slug;
    const el = (id: string, x: number, tag?: string) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 60, version: 1, isDeleted: false, ...(tag ? { customData: { dcTag: tag } } : {}) });
    await mutateWhiteboard(root, slug, (b) => { b.elements.push(...([el('a', 0), el('b', 900), el('c', 1800)] as never[])); });
    expect(await boardCard(root, slug)).toEqual({ ok: true });
    const { board } = readWhiteboard(root, slug);
    foldOwnWrite(root, slug, { before: 'x', rev: 'y', elements: board.elements }, ['b']);
    expect(readLastWrite(root, slug)!.ids).toEqual(['b']);
    expect(await boardCard(root, slug)).toEqual({ ok: true, focus: { ids: ['b'], changed: true } });
    expect(await boardCard(root, slug, { at: 'c' })).toEqual({ ok: true, focus: { ids: ['c'] } });
    foldOwnWrite(root, slug, { before: 'y', rev: 'z', elements: board.elements }, ['c']);
    expect(readLastWrite(root, slug)!.ids).toEqual(['b', 'c']);
    expect(await boardCard(root, slug, { at: 'yok' })).toMatchObject({ ok: false });
    expect(await boardCard(root, slug, { keys: ['bir'] })).toMatchObject({ ok: false });
  });
});

describe('the mirror', () => {
  it('the window reads the card fields with the server\'s own rules', () => {
    const body = (p: string) => readFileSync(p, 'utf-8').replace(/ \* MIRROR: .*/, '');
    expect(body('dashboard/src/lib/designShown.ts')).toBe(body('src/lib/whiteboards/design-shown.ts'));
  });
});
