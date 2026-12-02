/**
 * The app half of design mode (C6, C7, C11): the board design's signature and state, the page
 * each design card draws, the design card's sandbox document, the S / M / L / XL aspect, and the
 * "Design" badge. Root vitest, no DOM: pure modules plus a read of the component sources where
 * the contract is a JSX attribute.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  boardLibraryRefs, designPage, designPresetBox, designSignature, nextBoardDesign,
} from '../../dashboard/src/components/whiteboard/boardDesign.js';
import { buildDesignSrcdoc, buildBoardHtmlSrcdoc, BOARD_HTML_SANDBOX } from '../../dashboard/src/components/whiteboard/htmlWidgetFrame.js';
import {
  DESIGN_HEAD_H, designBodyBox, designLayout, pinToFrame,
  type DesignElementLike, type DesignMaster, type DesignTheme, type DesignUse,
} from '../../dashboard/src/lib/whiteboardDesign.js';
import { showsDesignBadge } from '../../dashboard/src/hooks/useWhiteboards.js';
import {
  fillLibraryCounts, focusMasterOnOpen, libraryDesignKey, libraryRecordOf, syncLibraryRevs, takeMasterFocus, unreachableRecord, usersCount, type LibraryRecord,
} from '../../dashboard/src/hooks/boardLibraryRecords.js';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

let n = 0;
const card = (dc: Record<string, unknown>, extra: Partial<DesignElementLike> = {}): DesignElementLike => ({
  id: `e${++n}`, index: `a${String(n).padStart(4, '0')}`, width: 400, height: 300, customData: { dc: { v: 1, kind: 'html', ...dc } }, ...extra,
});
const theme = (t: DesignTheme, css?: string) => card({ html: '', theme: t, ...(css !== undefined ? { css } : {}) });
const master = (m: DesignMaster, html: string) => card({ html, master: m });
const use = (u: DesignUse, extra: Partial<DesignElementLike> = {}) => card({ use: u }, extra);
const dcOf = (el: DesignElementLike) => (el.customData as { dc: Record<string, unknown> }).dc;
/** The same element with a rebuilt (equal) dc object and new geometry: what a setWidgetSize or drag produces. */
const rebuilt = (el: DesignElementLike, extra: Partial<DesignElementLike> = {}): DesignElementLike => ({
  ...el, ...extra, customData: { dc: JSON.parse(JSON.stringify(dcOf(el))) },
});

function board() {
  const light = theme({ name: 'light', scheme: 'light', tokens: { primary: '#0055ff', bg: '#ffffff', text: '#111111' } });
  const dark = theme({ name: 'dark', scheme: 'dark', extends: 'light', tokens: { bg: '#000000', text: '#eeeeee' } });
  const button = master(
    { name: 'button', level: 'atom', states: ['default', 'pressed'], ux: 'Press <b>down</b>' },
    '<button class="b">{{label}}</button><style>.b{background:var(--primary)}[data-dc-state~=pressed] > .b{transform:translateY(2px)}</style>',
  );
  const screen = master({ name: 'home', level: 'screen', size: [1440, 900] }, '<main><dc-use master="button" label="Go"></dc-use></main>');
  const onLight = use({ master: 'button', theme: 'light' });
  const onDark = use({ master: 'button', theme: 'dark' });
  const pressed = use({ master: 'button', theme: 'light', state: ['pressed'] });
  const home = use({ master: 'home', theme: 'light' });
  return { light, dark, button, screen, onLight, onDark, pressed, home, all: [light, dark, button, screen, onLight, onDark, pressed, home] };
}

describe('the design signature (C6)', () => {
  it('ignores geometry, version and a rebuilt-but-equal dc; instances are not in it', () => {
    const b = board();
    const sig = designSignature(b.all);
    const moved = b.all.map((el) => rebuilt(el, { width: 999, height: 111, ...( { x: 5, y: 7, version: 42 } as object) }));
    expect(designSignature(moved)).toBe(sig);
    const instanceEdited = b.all.map((el) => (el === b.onLight ? card({ use: { master: 'button', theme: 'dark' } }, { id: el.id, index: el.index }) : el));
    expect(designSignature(instanceEdited)).toBe(sig);
  });

  it('moves on a token edit, a master html edit, a twin reorder, and a delete or undo', () => {
    const b = board();
    const sig = designSignature(b.all);
    const tokenEdit = b.all.map((el) => (el === b.light ? theme({ name: 'light', scheme: 'light', tokens: { primary: '#ff0000', bg: '#ffffff', text: '#111111' } }) : el));
    expect(designSignature(tokenEdit)).not.toBe(sig);
    const htmlEdit = b.all.map((el) => (el === b.button ? { ...el, customData: { dc: { ...dcOf(el), html: '<button>{{label}}!</button>' } } } : el));
    expect(designSignature(htmlEdit)).not.toBe(sig);
    const twin = master({ name: 'button', level: 'atom' }, '<i>twin</i>');
    const order1 = [...b.all, { ...twin, index: 'z0' }];
    const order2 = [...b.all, { ...twin, index: 'a0000' }];
    expect(designSignature(order1)).not.toBe(designSignature(order2));
    const deleted = b.all.map((el) => (el === b.button ? { ...el, isDeleted: true } : el));
    expect(designSignature(deleted)).not.toBe(sig);
    expect(designSignature(deleted.map((el) => (el.id === b.button.id ? { ...el, isDeleted: false } : el)))).toBe(sig);
  });

  it('keeps the same state object while the signature holds, so no design card re-renders', () => {
    const b = board();
    const s1 = nextBoardDesign(null, b.all);
    expect(nextBoardDesign(s1, b.all.map((el) => rebuilt(el, { width: 10 })))).toBe(s1);
    const s2 = nextBoardDesign(s1, b.all.map((el) => (el === b.button ? { ...el, customData: { dc: { ...dcOf(el), html: '<b>x</b>' } } } : el)));
    expect(s2).not.toBe(s1);
  });
});

describe('the page each design card draws (C6, C7)', () => {
  it('a token edit changes exactly the instances on that theme', () => {
    const b = board();
    const before = nextBoardDesign(null, b.all).design;
    const edited = b.all.map((el) => (el === b.dark ? theme({ name: 'dark', scheme: 'dark', extends: 'light', tokens: { bg: '#101010', text: '#eeeeee' } }) : el));
    const after = nextBoardDesign(null, edited).design;
    const doc = (d: typeof before, el: DesignElementLike) => buildDesignSrcdoc(designPage(d, el.id, dcOf(el))!);
    expect(doc(after, b.onDark)).not.toBe(doc(before, b.onDark));
    expect(doc(after, b.onLight)).toBe(doc(before, b.onLight));
    expect(doc(after, b.pressed)).toBe(doc(before, b.pressed));
  });

  it('per role: theme specimen, master by name, instance label master · state · theme', () => {
    const b = board();
    const d = nextBoardDesign(null, b.all).design;
    expect(designPage(d, b.light.id, dcOf(b.light))!.role).toBe('theme');
    const m = designPage(d, b.button.id, dcOf(b.button))!;
    expect(m.role).toBe('master');
    expect(m.label).toBe('button (atom)');
    const p = designPage(d, b.pressed.id, dcOf(b.pressed))!;
    expect(p.role).toBe('use');
    expect(p.label).toBe('button · pressed · light');
    // A forced state becomes data-dc-state on the top-level wrapper.
    expect(p.body).toMatch(/data-dc-state="pressed"/);
    // The UX footer is plain text: drawn as a React text child, so markup in it shows as characters.
    expect(m.ux).toBe('Press <b>down</b>');
    const cardSrc = src('dashboard/src/components/whiteboard/widgets/DesignCard.tsx');
    expect(cardSrc).toMatch(/<div className="wb-design-ux">\{page\.ux\}<\/div>/);
    expect(cardSrc).not.toMatch(/dangerouslySetInnerHTML/);
  });

  it('a light-pinned instance under app dark is color-scheme light with no app token values', () => {
    const b = board();
    const d = nextBoardDesign(null, b.all).design;
    const page = designPage(d, b.onLight.id, dcOf(b.onLight))!;
    const doc = buildDesignSrcdoc(page);
    expect(doc).toContain(':root { color-scheme: light;  }');
    expect(doc).toContain('Content-Security-Policy');
    expect(doc).toContain('--primary: #0055ff');
    // No app token (the app's own palette and kit) inside a design page.
    expect(doc).not.toMatch(/--color-bg|--font-family|dc-card|dc-stack/);
    expect(doc).toContain('prefers-reduced-motion');
    const dark = buildDesignSrcdoc(designPage(d, b.onDark.id, dcOf(b.onDark))!);
    expect(dark).toContain(':root { color-scheme: dark;  }');
  });

  it('a CSS part can never close its style element, and a notice is escaped', () => {
    const doc = buildDesignSrcdoc({ css: ['a{}</style><script>x()</script>'], body: '', scheme: 'light', notice: '<img onerror=x>' });
    expect(doc).not.toContain('</style><script>x()');
    expect(doc).toContain('&lt;img onerror=x&gt;');
  });

  it('a filtered print still resolves: the design comes from the whole board', () => {
    const b = board();
    const d = nextBoardDesign(null, b.all).design;
    const page = designPage(d, b.home.id, dcOf(b.home))!;
    expect(page.notice).toBeUndefined();
    expect(page.body).toContain('<button class="b">Go</button>');
  });
});

describe('scale and pins on a design card (C7, C10)', () => {
  it('a screen at design size and resized to XL maps a pin to the same frame point', () => {
    const size: [number, number] = [1440, 900];
    const small = { width: 720, height: 450 + DESIGN_HEAD_H };
    const xl = { width: 1440, height: 900 + DESIGN_HEAD_H };
    expect(designLayout(size, designBodyBox(small, false)).scale).toBeCloseTo(0.5);
    const a = pinToFrame({ ox: 360, oy: DESIGN_HEAD_H + 225 }, small, size, false)!;
    const b = pinToFrame({ ox: 720, oy: DESIGN_HEAD_H + 450 }, xl, size, false)!;
    expect(a.x).toBeCloseTo(b.x);
    expect(a.y).toBeCloseTo(b.y);
    expect(pinToFrame({ ox: 10, oy: 5 }, small, size, false)).toBeNull();
  });

  it('S / M / L / XL keeps a screen or frame card at its design aspect, and only those', () => {
    const b = board();
    expect(designPresetBox(b.all, b.screen.id, 720)).toEqual({ width: 720, height: 450 + DESIGN_HEAD_H });
    expect(designPresetBox(b.all, b.home.id, 1440)).toEqual({ width: 1440, height: 900 + DESIGN_HEAD_H });
    expect(designPresetBox(b.all, b.button.id, 720)).toBeNull();
    expect(designPresetBox(b.all, b.onLight.id, 720)).toBeNull();
    expect(designPresetBox(b.all, 'nope', 720)).toBeNull();
  });
});

describe('the design card in the app', () => {
  it('the "Design" badge shows only for kind: design', () => {
    expect(showsDesignBadge({ kind: 'design' })).toBe(true);
    expect(showsDesignBadge({})).toBe(false);
    expect(showsDesignBadge({ kind: 'other' })).toBe(false);
    expect(showsDesignBadge(undefined)).toBe(false);
  });

  it('a design-role card never opens the empty-html editor, and its frame is the board sandbox', () => {
    const card = src('dashboard/src/components/whiteboard/widgets/DesignCard.tsx');
    expect(card).not.toMatch(/useOpenEditorWhenEmpty/);
    expect(card).toMatch(/sandbox=\{BOARD_HTML_SANDBOX\}/);
    expect(card).toMatch(/name=\{elementId\}/);
    expect(card).toMatch(/data-dc-design=""/);
    expect(card).toMatch(/data-dc-ready=/);
    expect(BOARD_HTML_SANDBOX).toBe('allow-scripts');
    const html = src('dashboard/src/components/whiteboard/widgets/HtmlWidget.tsx');
    expect(html).toMatch(/designRoleOf\(\{ customData: \{ dc: props\.payload \} \}\) \? <DesignCard/);
  });

  it('the design recompute runs before the canvas version early return', () => {
    const canvas = src('dashboard/src/components/whiteboard/WhiteboardCanvas.tsx');
    const recompute = canvas.indexOf('nextBoardDesign(prev, els, libsRef.current');
    const early = canvas.indexOf('if (version === lastVersion.current) return;');
    expect(recompute).toBeGreaterThan(0);
    expect(early).toBeGreaterThan(recompute);
    expect(src('dashboard/src/components/whiteboard/BoardPrint.tsx')).toMatch(/iframe\[data-dc-design\]:not\(\[data-dc-ready\]\)/);
  });

  it('a plain HTML block keeps the app kit (the design shell is separate)', () => {
    expect(buildBoardHtmlSrcdoc({ html: '<p>x</p>', tokens: { '--color-bg': '#fff' }, scheme: 'light' })).toContain('--color-bg');
  });
});

describe('design libraries in the app (L8)', () => {
  /** A library board's /design answer: its theme and master cards only. */
  function libraryAnswer(navHtml: string) {
    const libTheme = theme({ name: 'kit', scheme: 'light', tokens: { primary: '#ff0000' } }, '.kit-shared{color:red}');
    const nav = master({ name: 'nav-bar', level: 'component' }, navHtml);
    const shell = master({ name: 'shell', level: 'screen', size: [1440, 900] }, '<main><dc-use master="nav-bar"></dc-use></main>');
    return { name: 'UI Kit', rev: 'r1', elements: [libTheme, nav, shell] };
  }
  function usingBoard() {
    const light = theme({ name: 'light', scheme: 'light', tokens: { primary: '#0055ff' } });
    const local = master({ name: 'card', level: 'component' }, '<div class="c">local</div>');
    const libNav = use({ master: 'nav-bar', lib: 'ui-kit', theme: 'light' } as DesignUse);
    const libShell = use({ master: 'shell', lib: 'ui-kit', theme: 'light' } as DesignUse);
    const plain = use({ master: 'card', theme: 'light' });
    return { light, local, libNav, libShell, plain, all: [light, local, libNav, libShell, plain] };
  }
  const libsOf = (rec: LibraryRecord) => ({ map: new Map([['ui-kit', rec.state]]), signature: rec.sig });

  it('a library instance draws from the library in the using board theme, and names the library', () => {
    const b = usingBoard();
    const rec = libraryRecordOf('ui-kit', 200, libraryAnswer('<nav class="n">{{brand}}</nav>'));
    const d = nextBoardDesign(null, b.all, libsOf(rec), 'calendar').design;
    const p = designPage(d, b.libNav.id, dcOf(b.libNav))!;
    expect(p.lib).toEqual({ slug: 'ui-kit', name: 'UI Kit', master: 'nav-bar' });
    expect(p.body).toMatch(/class="n"/);
    expect(p.css.join('\n')).toContain('#0055ff');
    expect(p.css.join('\n')).not.toContain('#ff0000');
    // The library's shared CSS comes before this board's.
    expect(p.css.join('\n')).toContain('.kit-shared');
    expect(p.issue).toBeUndefined();
  });

  it('the signature moves on a library content change, not on library geometry or an equal refetch', () => {
    const b = usingBoard();
    const answer = libraryAnswer('<nav class="n">a</nav>');
    const one = libraryRecordOf('ui-kit', 200, answer);
    // The same cards refetched: rebuilt dc objects, new geometry.
    const moved = libraryRecordOf('ui-kit', 200, { ...answer, elements: answer.elements.map((el) => rebuilt(el, { width: 999, height: 5 })) });
    const edited = libraryRecordOf('ui-kit', 200, {
      ...answer,
      elements: answer.elements.map((el) => (dcOf(el).master && (dcOf(el).master as { name: string }).name === 'nav-bar'
        ? { ...el, customData: { dc: { ...dcOf(el), html: '<nav class="n" style="height:40px">a</nav>' } } }
        : el)),
    });
    expect(moved.sig).toBe(one.sig);
    expect(edited.sig).not.toBe(one.sig);
    const first = nextBoardDesign(null, b.all, libsOf(one), 'calendar');
    expect(nextBoardDesign(first, b.all, libsOf(moved), 'calendar')).toBe(first);
    expect(nextBoardDesign(first, b.all, libsOf(edited), 'calendar')).not.toBe(first);
  });

  it('a library edit leaves an unaffected card the same page (its frame key does not move)', () => {
    const b = usingBoard();
    const one = nextBoardDesign(null, b.all, libsOf(libraryRecordOf('ui-kit', 200, libraryAnswer('<nav>a</nav>'))), 'calendar').design;
    const two = nextBoardDesign(null, b.all, libsOf(libraryRecordOf('ui-kit', 200, libraryAnswer('<nav>b</nav>'))), 'calendar').design;
    const key = (d: typeof one, el: DesignElementLike) => buildDesignSrcdoc(designPage(d, el.id, dcOf(el))!);
    expect(key(two, b.plain)).toBe(key(one, b.plain));
    expect(key(two, b.libNav)).not.toBe(key(one, b.libNav));
    expect(key(two, b.libShell)).not.toBe(key(one, b.libShell));
  });

  it('a new use.lib instance changes the scene refs (its fetch starts) though the design signature does not move', () => {
    const b = usingBoard();
    const without = [b.light, b.local, b.plain];
    expect(boardLibraryRefs(without, 'calendar')).toBe('');
    const added = [...without, use({ master: 'nav-bar', lib: 'ui-kit' } as DesignUse)];
    expect(designSignature(added)).toBe(designSignature(without));
    expect(boardLibraryRefs(added, 'calendar')).toBe('ui-kit');
    // A master nesting another library's master names it too; the board's own slug never.
    const nesting = master({ name: 'page', level: 'screen' }, '<dc-use master="brand-kit/logo"></dc-use><dc-use master="calendar/card"></dc-use>');
    expect(boardLibraryRefs([...added, nesting], 'calendar')).toBe('brand-kit,ui-kit');
    expect(boardLibraryRefs([...added, { ...nesting, isDeleted: true }], 'calendar')).toBe('ui-kit');
  });

  it('while a library loads the instance draws nothing and reports no problem; each 404 has its own state', () => {
    const b = usingBoard();
    const loading = { map: new Map([['ui-kit', { slug: 'ui-kit', state: 'loading' as const }]]), signature: 'ui-kit:loading' };
    const p = designPage(nextBoardDesign(null, b.all, loading, 'calendar').design, b.libNav.id, dcOf(b.libNav))!;
    expect(p.issue?.code).toBe('library-loading');
    expect(p.problems).toEqual([]);
    const trashed = libraryRecordOf('ui-kit', 404, { state: 'trashed', trashId: 'ui-kit--123' });
    expect(trashed).toMatchObject({ rev: 'trashed', trashId: 'ui-kit--123', state: { state: 'trashed' } });
    expect(libraryRecordOf('ui-kit', 404, { state: 'missing', corrupt: true, rev: 'abc' })).toMatchObject({ rev: 'abc', state: { state: 'corrupt' } });
    expect(libraryRecordOf('ui-kit', 404, { state: 'missing' })).toMatchObject({ rev: 'missing', state: { state: 'missing' } });
    const t = designPage(nextBoardDesign(null, b.all, libsOf(trashed), 'calendar').design, b.libNav.id, dcOf(b.libNav))!;
    expect(t.issue).toMatchObject({ code: 'library-trashed', lib: 'ui-kit', master: 'nav-bar' });
  });

  it('a library that could not be fetched draws a box with a retry, never a blank card, and the poll refetches it', () => {
    const b = usingBoard();
    const down = libraryRecordOf('ui-kit', 500, {});
    expect(down).toMatchObject({ rev: '', state: { slug: 'ui-kit', state: 'unreachable' } });
    expect(unreachableRecord('ui-kit')).toEqual(down);
    const p = designPage(nextBoardDesign(null, b.all, libsOf(down), 'calendar').design, b.libNav.id, dcOf(b.libNav))!;
    expect(p.issue).toMatchObject({ code: 'library-unreachable', lib: 'ui-kit', master: 'nav-bar' });
    expect(p.problems.map((q) => q.code)).toContain('library-unreachable');
    // A nested use of it shows the visible box inside the page, so a print or a read view is never blank either.
    const shell = designPage(nextBoardDesign(null, b.all, libsOf(down), 'calendar').design, b.libShell.id, dcOf(b.libShell))!;
    expect(shell.issue?.code).toBe('library-unreachable');
    // Its signature differs from the loaded one, so a later good fetch redraws the card.
    expect(down.sig).not.toBe(libraryRecordOf('ui-kit', 200, libraryAnswer('<nav></nav>')).sig);
    // The fetch never rejects: a thrown request is the unreachable record too.
    const hook = src('dashboard/src/hooks/useBoardLibraries.ts');
    expect(hook).toMatch(/catch \{\s*return unreachableRecord\(lib\);/);
    // The card draws it with a retry, and a loading library a visible placeholder.
    const card = src('dashboard/src/components/whiteboard/widgets/DesignCard.tsx');
    expect(card).toMatch(/issue\.code === 'library-unreachable'/);
    expect(card).toMatch(/wb-design-loading/);
  });

  it('the library cache is per vault; the poll refetches a held library whose rev moved and one with nothing held, never one still fetching', () => {
    expect(libraryDesignKey('tilki', 'ui-kit')).not.toEqual(libraryDesignKey('dreamcontext', 'ui-kit'));
    const k = (v: string, l: string) => JSON.stringify(libraryDesignKey(v, l));
    const held = new Map<string, unknown>([[k('tilki', 'ui-kit'), { rev: 'r1' }], [k('tilki', 'brand'), { rev: 'r9' }], [k('tilki', 'busy'), { rev: 'r0' }]]);
    const fetching = new Set([k('tilki', 'busy'), k('tilki', 'opening')]);
    const invalidated: unknown[] = [];
    const qc = {
      getQueryData: (key: unknown) => held.get(JSON.stringify(key)),
      getQueryState: (key: unknown) => ({ fetchStatus: fetching.has(JSON.stringify(key)) ? 'fetching' : 'idle' }),
      invalidateQueries: (f: { queryKey: unknown }) => { invalidated.push(f.queryKey); return Promise.resolve(); },
    } as unknown as Parameters<typeof syncLibraryRevs>[0];
    expect(syncLibraryRevs(qc, 'tilki', { 'ui-kit': 'r2', brand: 'r9', unheld: 'x', busy: 'r5', opening: 'r1' })).toEqual(['ui-kit', 'unheld']);
    expect(invalidated).toEqual([libraryDesignKey('tilki', 'ui-kit'), libraryDesignKey('tilki', 'unheld')]);
    // An unreachable library (empty rev) is refetched by the next poll.
    held.set(k('tilki', 'down'), unreachableRecord('down'));
    expect(syncLibraryRevs(qc, 'tilki', { down: 'r3' })).toEqual(['down']);
    // Another vault's poll never touches this vault's held library: it names its own key only.
    invalidated.length = 0;
    syncLibraryRevs(qc, 'dreamcontext', { 'ui-kit': 'r2' });
    expect(invalidated).toEqual([libraryDesignKey('dreamcontext', 'ui-kit')]);
    // The fetch goes through the vault-scoped client (useApi), never a bare fetch.
    const hook = src('dashboard/src/hooks/useBoardLibraries.ts');
    expect(hook).toMatch(/const api = useApi\(\);/);
    expect(hook).toMatch(/api\.send<DesignAnswer>\('GET', `\/whiteboards\/\$\{encodeURIComponent\(lib\)\}\/design`\)/);
    expect(hook).not.toMatch(/\bfetch\(/);
  });

  it('a library instance of a screen master takes its preset box from the library master', () => {
    const b = usingBoard();
    const d = nextBoardDesign(null, b.all, libsOf(libraryRecordOf('ui-kit', 200, libraryAnswer('<nav></nav>'))), 'calendar').design;
    expect(designPresetBox(b.all, b.libShell.id, 720, d)).toEqual({ width: 720, height: 450 + DESIGN_HEAD_H });
    expect(designPresetBox(b.all, b.libShell.id, 720)).toBeNull();
  });

  it('usersCount sums boards and copies; the master focus is taken once per vault and board', () => {
    expect(usersCount([{ slug: 'a', name: 'A', cards: 7 }, { slug: 'b', name: 'B', cards: 2 }])).toEqual({ boards: 2, cards: 9 });
    expect(usersCount(undefined)).toEqual({ boards: 0, cards: 0 });
    focusMasterOnOpen('tilki', 'ui-kit', 'nav-bar');
    expect(takeMasterFocus('other', 'ui-kit')).toBeNull();
    expect(takeMasterFocus('tilki', 'ui-kit')).toBe('nav-bar');
    expect(takeMasterFocus('tilki', 'ui-kit')).toBeNull();
  });

  it('library count lines say one board and one copy in the singular', () => {
    const en: Record<string, string> = { 'whiteboard.design.lib.boards': '{n} boards', 'whiteboard.design.lib.boards.one': '1 board', 'whiteboard.design.lib.copies': '{n} copies', 'whiteboard.design.lib.copies.one': '1 copy' };
    const tr = (k: string) => en[k] ?? k;
    expect(fillLibraryCounts('on {boardsN} · {cardsN}', tr, 1, 1)).toBe('on 1 board · 1 copy');
    expect(fillLibraryCounts('on {boardsN} · {cardsN}', tr, 2, 9)).toBe('on 2 boards · 9 copies');
    expect(fillLibraryCounts('{boards} panoda · {cards} kopya', tr, 1, 1)).toBe('1 panoda · 1 kopya');
  });
});
