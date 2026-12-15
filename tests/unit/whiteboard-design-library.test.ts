import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LIB_SLUG_RE,
  RESERVED_LIB_SLUGS,
  affectedByLibrary,
  boardDesignOf,
  cssClasses,
  cssClassRules,
  designFieldsProblem,
  directUses,
  designPageOf,
  expandUse,
  libraryRefs,
  libraryUsage,
  parseRef,
  problemsOf,
  rewriteUses,
  sameMasterDefinition,
  type BoardDesign,
  type DesignElementLike,
  type DesignMaster,
  type DesignTheme,
  type DesignUse,
  type LibraryState,
} from '../../src/lib/whiteboards/design.js';
import { RESERVED_SLUGS } from '../../src/lib/whiteboards/store.js';
import { isValidWhiteboardSlug } from '../../src/lib/whiteboards/validate.js';

/** Design libraries (tasarim-kutuphane): the pure half, L2-L4, D3-D6, D15's compare and rewrite, D16. */
let n = 0;
const card = (dc: Record<string, unknown>, extra: Partial<DesignElementLike> = {}): DesignElementLike => ({
  id: `e${++n}`, index: `a${String(n).padStart(4, '0')}`, width: 400, height: 300, customData: { dc: { v: 1, kind: 'html', ...dc } }, ...extra,
});
const theme = (t: DesignTheme, css?: string) => card({ html: '', theme: t, ...(css !== undefined ? { css } : {}) });
const master = (m: DesignMaster, html: string) => card({ html, master: m });
const use = (u: DesignUse) => card({ use: u });

/** A library board `ui-kit` (named UI Kit) with a button, a nav bar using it, and shared CSS. */
function uiKit(extra: DesignElementLike[] = []): LibraryState {
  const els = [
    theme({ name: 'kit', default: true, tokens: { primary: '#f00' } }, '.kit-shared{gap:var(--space-2)}'),
    master({ name: 'button', level: 'atom', props: { label: 'OK' } }, '<style>.b{color:var(--primary)}</style><button class="b">{{label}}</button>'),
    master({ name: 'nav-bar', level: 'component', size: [390, 56] }, '<style>.nav{background:var(--surface)}</style><nav class="nav"><dc-use master="button" label="Back"></dc-use></nav>'),
    ...extra,
  ];
  return { slug: 'ui-kit', name: 'UI Kit', state: 'ok', design: boardDesignOf(els, null, 'ui-kit') };
}
const libs = (...ls: LibraryState[]) => new Map(ls.map((l) => [l.slug, l]));
const board = (els: DesignElementLike[], ls: Map<string, LibraryState> = libs(uiKit()), self = 'calendar'): BoardDesign => boardDesignOf(els, ls, self);

describe('parseRef (L2)', () => {
  it('reads a bare name and lib/name', () => {
    expect(parseRef('nav-bar')).toEqual({ master: 'nav-bar' });
    expect(parseRef('ui-kit/nav-bar')).toEqual({ lib: 'ui-kit', master: 'nav-bar' });
  });

  it('never names a path, a reserved slug or anything outside the rules', () => {
    for (const bad of ['../x', 'a/../b', 'a/b/c', '/x', 'x/', 'UI-Kit/x', 'ui-kit/X', 'ui kit/x', '', 'trash/x', 'pages/x', 'default/x', 'ui-kit//x', '-a/x', 'a\\b', 'a/b\u0000']) {
      expect(parseRef(bad), bad).toBeNull();
    }
    expect(parseRef(42)).toBeNull();
  });

  it('its slug rule and reserved list are the store\'s', () => {
    expect([...RESERVED_LIB_SLUGS].sort()).toEqual([...RESERVED_SLUGS].sort());
    for (const s of ['ui-kit', 'a', '0', 'a'.repeat(64), 'a'.repeat(65), 'A', '-a', 'a_b', 'a.b', 'ü']) {
      expect(LIB_SLUG_RE.test(s), s).toBe(isValidWhiteboardSlug(s));
    }
  });
});

describe('payload (L1)', () => {
  it('accepts use.lib by the slug rule and refuses anything else', () => {
    expect(designFieldsProblem({ kind: 'html', use: { master: 'nav-bar', lib: 'ui-kit' } })).toBeNull();
    for (const lib of ['../x', 'UI', 'trash', '', 5, 'a/b']) expect(designFieldsProblem({ kind: 'html', use: { master: 'nav-bar', lib } }), String(lib)).not.toBeNull();
  });

  it('a 0.50.0 server (no lib rule) still accepts the payload: lib is a separate field, master stays bare (D1)', () => {
    // The 0.50.0 use rule, copied: master by the bare-name rule, unknown keys ignored.
    const v050 = (u: Record<string, unknown>) => typeof u.master === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(u.master);
    expect(v050({ master: 'nav-bar', lib: 'ui-kit' })).toBe(true);
  });
});

describe('library refs (L3)', () => {
  it('collects use.lib and nested lib/x refs, never the board itself or a bad slug', () => {
    const els = [
      use({ master: 'nav-bar', lib: 'ui-kit' }),
      master({ name: 'screen', level: 'screen' }, '<dc-use master="brand/logo"></dc-use><dc-use master=calendar/x></dc-use><dc-use master="local"></dc-use><dc-use master="trash/x"></dc-use>'),
      use({ master: 'x', lib: 'calendar' }),
    ];
    expect([...libraryRefs(els, 'calendar')].sort()).toEqual(['brand', 'ui-kit']);
  });

  it('every reader sees the ref the renderer draws: unquoted with a slash, self-closing, entity-encoded', () => {
    for (const html of [
      '<div><dc-use master=ui-kit/nav-bar></dc-use></div>',
      '<dc-use master=ui-kit/nav-bar/>',
      '<dc-use master="ui-kit&#47;nav-bar"></dc-use>',
      '<dc-use label="a>b" master=\'ui-kit/nav-bar\'></dc-use>',
    ]) {
      expect(directUses(html), html).toEqual(['ui-kit/nav-bar']);
      const els = [master({ name: 'screen', level: 'screen' }, html)];
      expect([...libraryRefs(els, 'calendar')], html).toEqual(['ui-kit']);
      const x = expandUse(board(els), { master: 'screen' });
      expect(x.problems, html).toEqual([]);
      expect(x.body, html).toContain('<nav class="nav">');
    }
    // The first master attribute wins, as in the renderer; a nested tag is read too.
    expect(directUses('<dc-use master="a" master="b"><dc-use master=c/></dc-use>')).toEqual(['a', 'c']);
  });
});

describe('expansion across libraries (L4, D16)', () => {
  it('draws a library instance with the library master, nesting resolved in the library, and marks it data-dc-lib', () => {
    const inst = use({ master: 'nav-bar', lib: 'ui-kit' });
    const x = expandUse(board([inst]), { master: 'nav-bar', lib: 'ui-kit' });
    expect(x.problems).toEqual([]);
    expect(x.body).toContain('<nav class="nav">');
    expect(x.body).toContain('<button class="b">Back</button>');
    // D16: data-dc-use keeps name/variant, the library rides on its own attribute, path segments are name#n.
    expect(x.body).toMatch(/<div data-dc-use="nav-bar" data-dc-lib="ui-kit" data-dc-path="nav-bar">/);
    expect(x.body).toMatch(/<div data-dc-use="button" data-dc-lib="ui-kit" data-dc-path="nav-bar&gt;button#1">/);
    expect(x.used.sort()).toEqual(['ui-kit/button', 'ui-kit/nav-bar']);
  });

  it('a local master and a library namesake on one page keep both styles, each wrapper says where it lives', () => {
    const els = [
      master({ name: 'button', level: 'atom' }, '<style>.local-b{color:blue}</style><b class="local-b">L</b>'),
      master({ name: 'screen', level: 'screen' }, '<dc-use master="button"></dc-use><dc-use master="ui-kit/button"></dc-use>'),
    ];
    const x = expandUse(board(els), { master: 'screen' });
    expect(x.styles).toContain('.local-b{color:blue}');
    expect(x.styles).toContain('.b{color:var(--primary)}');
    expect(x.body).toMatch(/data-dc-use="button" data-dc-path="screen&gt;button#1"/);
    expect(x.body).toMatch(/data-dc-use="button" data-dc-lib="ui-kit" data-dc-path="screen&gt;button#2"/);
    // Different class names: no problem.
    expect(x.problems).toEqual([]);
  });

  it('a local master and a library master styling the same class on one page is a shared-class problem', () => {
    const local = master({ name: 'button', level: 'atom' }, '<style>/* .nav here is a comment */ .b{color:blue} .x[title=".nav"]{}</style><b class="b">L</b>');
    const els = [local, master({ name: 'screen', level: 'screen' }, '<dc-use master="button"></dc-use><dc-use master="ui-kit/nav-bar"></dc-use>')];
    const x = expandUse(board(els), { master: 'screen' });
    const shared = x.problems.filter((p) => p.code === 'shared-class');
    expect(shared).toHaveLength(1);
    expect(shared[0].message).toMatch(/'button' and 'ui-kit\/button' both style \.b on one page/);
    expect(shared[0].ids).toEqual([local.id]);
    // It reaches design list through problemsOf, and a page with only one of them is clean.
    const inst = use({ master: 'screen' });
    expect(problemsOf(board([...els, inst])).some((p) => p.code === 'shared-class')).toBe(true);
    expect(expandUse(board(els), { master: 'button' }).problems).toEqual([]);
    // Comments and quoted strings never count as a styled class.
    expect([...cssClasses('/* .a */ .b{} [x=".c"]{} .d:hover{margin:.5em;background:url(data:image/x.svg)}')]).toEqual(['b', 'd']);
  });

  it('two masters giving a class the same rules (one shared sheet copied into each) are no shared-class problem', () => {
    const sheet = '.b{color:var(--primary)}';
    const same = master({ name: 'button', level: 'atom' }, `<style>\n  .b { color: var(--primary); }\n</style><b class="b">L</b>`);
    const els = [same, master({ name: 'screen', level: 'screen' }, '<dc-use master="button"></dc-use><dc-use master="ui-kit/button"></dc-use>')];
    expect(expandUse(board(els), { master: 'screen' }).problems.filter((p) => p.code === 'shared-class')).toEqual([]);
    // One extra rule for the class on one side is a different look again.
    const more = master({ name: 'button', level: 'atom' }, `<style>${sheet} .b:hover{color:red}</style><b class="b">L</b>`);
    const els2 = [more, els[1]];
    expect(expandUse(board(els2), { master: 'screen' }).problems.filter((p) => p.code === 'shared-class')).toHaveLength(1);
    expect(cssClassRules('.a .b{x:1} .b{ y : 2 ; }').get('b')).toBe('.b{y:2}');
    // A parent restyling a used child's class inside its own class is anchored on its own class.
    const scoped = cssClassRules('.ld__row > [data-dc-use] .tb{width:100%} [data-dc-state~=hover] > .sg span{x:1} .p.q:hover .r, .s{y:2}');
    expect([...scoped.keys()].sort()).toEqual(['ld__row', 'p', 'q', 's', 'sg']);
    const parent = master({ name: 'card', level: 'component' }, '<style>.card .b{width:100%}</style><div class="card"><dc-use master="ui-kit/button"></dc-use></div>');
    expect(expandUse(board([parent]), { master: 'card' }).problems.filter((p) => p.code === 'shared-class')).toEqual([]);
  });

  it('a self-qualified name is local (D5)', () => {
    const els = [master({ name: 'chip', level: 'atom' }, '<i>chip</i>'), master({ name: 'row', level: 'component' }, '<dc-use master="calendar/chip"></dc-use>')];
    const x = expandUse(board(els), { master: 'row' });
    expect(x.problems).toEqual([]);
    expect(x.body).toContain('<i>chip</i>');
    expect(x.body).not.toContain('data-dc-lib');
  });

  it('atomik zincir: a library master drawing another library\'s master draws it (no library-chain box)', () => {
    const kit = uiKit([master({ name: 'promo', level: 'component' }, '<dc-use master="brand/logo"></dc-use>')]);
    const brand: LibraryState = { slug: 'brand', name: 'Brand', state: 'ok', design: boardDesignOf([master({ name: 'logo', level: 'atom' }, '<i>logo</i>')], null, 'brand') };
    const x = expandUse(board([], libs(kit, brand)), { master: 'promo', lib: 'ui-kit' });
    expect(x.problems.map((p) => p.code)).not.toContain('library-chain');
    expect(x.body).not.toContain('dc-use-missing');
    expect(x.body).toContain('<i>logo</i>');
    expect(x.body).toContain('data-dc-lib="brand"');
  });

  it('each library state gets its own box, problem and issue', () => {
    const cases: [LibraryState | null, string][] = [
      [null, 'library-missing'],
      [{ slug: 'ui-kit', state: 'missing' }, 'library-missing'],
      [{ slug: 'ui-kit', name: 'UI Kit', state: 'trashed' }, 'library-trashed'],
      [{ slug: 'ui-kit', state: 'corrupt' }, 'library-corrupt'],
    ];
    for (const [L, code] of cases) {
      const d = board([], L ? libs(L) : new Map());
      const x = expandUse(d, { master: 'nav-bar', lib: 'ui-kit' });
      expect(x.problems.map((p) => p.code), code).toContain(code);
      expect(x.issue, code).toEqual({ code, master: 'nav-bar', lib: 'ui-kit' });
      expect(x.body).toContain('dc-use-missing');
    }
    const gone = expandUse(board([]), { master: 'tab-bar', lib: 'ui-kit' });
    expect(gone.issue?.code).toBe('library-master-missing');
    expect(gone.body).toContain('no master &#39;tab-bar&#39; on library UI Kit');
  });

  it('a library still loading draws nothing and reports nothing (no red flash)', () => {
    const loading = { slug: 'ui-kit', state: 'loading' } as unknown as LibraryState;
    const x = expandUse(board([], libs(loading)), { master: 'nav-bar', lib: 'ui-kit' });
    expect(x.problems).toEqual([]);
    expect(x.body).toBe('');
  });

  it('a cycle inside a library is caught with scope/name keys', () => {
    const kit = uiKit([master({ name: 'a', level: 'component' }, '<dc-use master="b"></dc-use>'), master({ name: 'b', level: 'component' }, '<dc-use master="a"></dc-use>')]);
    const x = expandUse(board([], libs(kit)), { master: 'a', lib: 'ui-kit' });
    expect(x.problems.find((p) => p.code === 'cycle')?.message).toContain('ui-kit/a > ui-kit/b > ui-kit/a');
  });
});

describe('the page of a library instance (D3, D4)', () => {
  it('draws in the using board\'s theme, library CSS once and before the board\'s own', () => {
    const els = [
      theme({ name: 'tilki', default: true, tokens: { primary: '#0a0', surface: '#fff' } }, '.board-shared{x:1}'),
      master({ name: 'screen', level: 'screen' }, '<dc-use master="ui-kit/nav-bar"></dc-use><dc-use master="ui-kit/button"></dc-use>'),
    ];
    const inst = use({ master: 'screen' });
    const d = board([...els, inst]);
    const page = designPageOf(d, inst)!;
    const all = page.css.join('\n');
    expect(all).toContain('--primary: #0a0');
    expect(all).not.toContain('#f00');
    expect(all.split('.kit-shared').length - 1).toBe(1);
    expect(all.indexOf('.kit-shared')).toBeLessThan(all.indexOf('.board-shared'));
  });

  it('a library instance names its library in the header data and its issue when it cannot draw', () => {
    const inst = use({ master: 'nav-bar', lib: 'ui-kit' });
    const ok = designPageOf(board([inst]), inst)!;
    expect(ok.lib).toEqual({ slug: 'ui-kit', name: 'UI Kit', master: 'nav-bar' });
    expect(ok.label.startsWith('ui-kit/nav-bar')).toBe(true);
    const trashed = designPageOf(board([inst], libs({ slug: 'ui-kit', name: 'UI Kit', state: 'trashed' })), inst)!;
    expect(trashed.issue).toEqual({ code: 'library-trashed', master: 'nav-bar', lib: 'ui-kit' });
  });

  it('the undefined-token check runs a library master against each using theme (D3)', () => {
    const els = [theme({ name: 'tilki', default: true, tokens: { primary: '#0a0' } }), use({ master: 'nav-bar', lib: 'ui-kit' })];
    const msgs = problemsOf(board(els)).map((p) => p.message).join('\n');
    expect(msgs).toMatch(/--surface/);
    expect(msgs).toMatch(/tilki/);
    const full = [theme({ name: 'tilki', default: true, tokens: { primary: '#0a0', surface: '#fff', 'space-2': '8px' } }), use({ master: 'nav-bar', lib: 'ui-kit' })];
    expect(problemsOf(board(full)).map((p) => p.message).join('\n')).not.toMatch(/--surface|--space-2/);
  });
});

describe('reach across boards (D8)', () => {
  it('a library master change reaches instances drawing it, nested ones included; a token change reaches none', () => {
    const screen = master({ name: 'screen', level: 'screen' }, '<dc-use master="ui-kit/nav-bar"></dc-use>');
    const direct = use({ master: 'button', lib: 'ui-kit' });
    const nested = use({ master: 'screen' });
    const other = use({ master: 'nav-bar', lib: 'ui-kit' });
    const d = board([screen, direct, nested, other]);
    expect(affectedByLibrary(d, 'ui-kit', { master: 'button' }).sort()).toEqual([direct.id, nested.id, other.id, screen.id].sort());
    expect(affectedByLibrary(d, 'ui-kit', { master: 'nav-bar' }).sort()).toEqual([nested.id, other.id, screen.id].sort());
    expect(affectedByLibrary(d, 'ui-kit', { theme: 'kit' })).toEqual([]);
    // D14: the refs a board names (through its own nesting); nesting inside the library is followed at query time.
    const usage = libraryUsage(d);
    expect(usage.get('ui-kit/button')).toEqual([direct.id]);
    expect(usage.get('ui-kit/nav-bar')?.sort()).toEqual([nested.id, other.id].sort());
  });
});

describe('relink helpers (D15)', () => {
  it('rewriteUses rewrites only the mapped names, any quoting, and leaves the rest byte-equal', () => {
    const html = `<p>a</p><dc-use master="button" label="x>y"></dc-use><dc-use master='chip'></dc-use><dc-use master=tab></dc-use><dc-use master="keep"></dc-use>`;
    const out = rewriteUses(html, (m) => (['button', 'chip', 'tab'].includes(m) ? `ui-kit/${m}` : null));
    expect(out).toBe(`<p>a</p><dc-use master="ui-kit/button" label="x>y"></dc-use><dc-use master="ui-kit/chip"></dc-use><dc-use master="ui-kit/tab"></dc-use><dc-use master="keep"></dc-use>`);
    expect(rewriteUses(html, () => null)).toBe(html);
    // Self-closing, entity-encoded and unquoted-with-slash values are read as the renderer reads them.
    const odd = `<dc-use master=tab/><dc-use master="ch&#105;p"></dc-use><dc-use master=calendar/button></dc-use>`;
    const seen: string[] = [];
    const out2 = rewriteUses(odd, (m) => { seen.push(m); return m === 'tab' || m === 'chip' ? `ui-kit/${m}` : null; });
    expect(seen).toEqual(['tab', 'chip', 'calendar/button']);
    expect(out2).toBe(`<dc-use master="ui-kit/tab"/><dc-use master="ui-kit/chip"></dc-use><dc-use master=calendar/button></dc-use>`);
  });

  it('sameMasterDefinition compares html, level, props, variants, size, states, ux; key order never matters', () => {
    const a = { id: 'a', html: '<b/>', master: { name: 'x', level: 'atom' as const, props: { a: '1', b: '2' }, states: ['hover' as const] } };
    const b = { id: 'b', html: '<b/>', master: { name: 'x', states: ['hover' as const], props: { b: '2', a: '1' }, level: 'atom' as const } };
    expect(sameMasterDefinition(a, b)).toBe(true);
    for (const diff of [{ html: '<i/>' }, { master: { ...a.master, level: 'component' as const } }, { master: { ...a.master, props: { a: '1' } } }, { master: { ...a.master, size: [40, 40] as [number, number] } }, { master: { ...a.master, ux: 'snappy' } }, { master: { ...a.master, variants: { v: {} } } }]) {
      expect(sameMasterDefinition(a, { ...b, ...diff }), JSON.stringify(diff)).toBe(false);
    }
  });
});

describe('mirror', () => {
  it('the dashboard copy is byte-equal', () => {
    const src = readFileSync(join(__dirname, '../../src/lib/whiteboards/design.ts'), 'utf-8');
    const copy = readFileSync(join(__dirname, '../../dashboard/src/lib/whiteboardDesign.ts'), 'utf-8');
    expect(copy).toBe(src);
  });
});
