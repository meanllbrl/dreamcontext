import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DESIGN_HEAD_H,
  DESIGN_FOOT_H,
  MAX_DEPTH,
  affectedBy,
  boardDesignOf,
  cleanUx,
  colorLiterals,
  designDocument,
  designFieldsProblem,
  designLayout,
  designPageOf,
  designResetCss,
  endlessAnimations,
  expandUse,
  instanceBox,
  isDesignBoard,
  motionLiterals,
  parseMasterSource,
  pinToFrame,
  printMasterSource,
  problemsOf,
  resolveTheme,
  themeCss,
  tokenReads,
  tokenValueProblem,
  type DesignElementLike,
  type DesignMaster,
  type DesignTheme,
  type DesignUse,
} from '../../src/lib/whiteboards/design.js';
import { fillStandardKeys, inheritedKeys } from '../../src/lib/whiteboards/design-ops.js';
import { STANDARD_TOKENS, presetTokens } from '../../src/lib/whiteboards/design-presets.js';
import { validateWidgetPayload } from '../../src/lib/whiteboards/validate.js';

let n = 0;
const card = (dc: Record<string, unknown>, extra: Partial<DesignElementLike> = {}): DesignElementLike => ({
  id: `e${++n}`, index: `a${String(n).padStart(4, '0')}`, width: 400, height: 300, customData: { dc: { v: 1, kind: 'html', ...dc } }, ...extra,
});
const theme = (t: DesignTheme, css?: string) => card({ html: '', theme: t, ...(css !== undefined ? { css } : {}) });
const master = (m: DesignMaster, html: string) => card({ html, master: m });
const use = (u: DesignUse, extra: Partial<DesignElementLike> = {}) => card({ use: u }, extra);

describe('token values (C1)', () => {
  it('accepts ordinary values, calc with *, and refuses every escape form', () => {
    for (const ok of ['#0055FF', '12px', '600 14px/1.5 Inter, system-ui', 'calc(4px * 2)', 'rgba(0,0,0,.2)', '0 1px 2px rgba(0,0,0,.1)', 'color-mix(in srgb, #fff 40%, rgb(0,0,0))']) expect(tokenValueProblem(ok)).toBeNull();
    for (const bad of ['/* x', 'a */', 'a\\b', '"x"', "'x'", 'a\nb', 'red;', '}', 'URL(x)', 'url(x)', 'var(--x)', 'rgb(0,85,255', 'calc((4px * 2)', 'a)', ')(', '', 'x'.repeat(201)]) {
      expect(tokenValueProblem(bad), bad).not.toBeNull();
    }
  });

  it('the save path refuses a bad token through validateWidgetPayload', () => {
    const base = { v: 1, kind: 'html', html: '', theme: { name: 'light', tokens: { primary: 'red;}body{' } } };
    expect(designFieldsProblem(base)).toMatch(/token primary/);
    expect(() => validateWidgetPayload(base as never)).toThrow();
  });

  it('every payload valid before stays valid; design fields only on html', () => {
    expect(designFieldsProblem({ v: 1, kind: 'html', html: '<b>x</b>' })).toBeNull();
    expect(designFieldsProblem({ v: 1, kind: 'note', markdown: 'x', use: { master: 'a' } })).toMatch(/html cards only/);
    expect(designFieldsProblem({ v: 1, kind: 'html', master: { name: 'a', states: ['hover', 'hover'] } })).toMatch(/twice/);
    expect(designFieldsProblem({ v: 1, kind: 'html', use: { master: 'a', state: ['wobble'] } })).toMatch(/unknown state/);
    expect(designFieldsProblem({ v: 1, kind: 'html', master: { name: 'a', size: [10, 10] } })).toMatch(/size/);
  });

  it('themeCss writes one declaration per line and drops a bad value', () => {
    const css = themeCss({ primary: '#05f', bad: 'x;}' , gap: '4px' });
    expect(css).toBe(':root{\n--gap: 4px;\n--primary: #05f;\n}');
  });

  it('cleanUx strips control characters and ANSI', () => {
    expect(cleanUx('\u001b[31mfast\u0007\n press ')).toBe('fast press');
  });

  it('isDesignBoard takes only the exact string', () => {
    expect(isDesignBoard({ kind: 'design' })).toBe(true);
    for (const v of [undefined, 'Design', 'designs', true]) expect(isDesignBoard({ kind: v })).toBe(false);
    expect(isDesignBoard(null)).toBe(false);
  });
});

describe('themes (C3)', () => {
  it('extends, override, scheme, cycle and unknown base', () => {
    const d = boardDesignOf([
      theme({ name: 'light', default: true, tokens: { primary: '#111', bg: '#fff' } }),
      theme({ name: 'dark', scheme: 'dark', extends: 'light', tokens: { bg: '#000' } }),
      theme({ name: 'a', extends: 'b', tokens: {} }),
      theme({ name: 'b', extends: 'a', tokens: {} }),
      theme({ name: 'orphan', extends: 'nope', tokens: { x: '1' } }),
    ]);
    const dark = resolveTheme(d, 'dark');
    expect(dark.tokens).toEqual({ primary: '#111', bg: '#000' });
    expect(dark.scheme).toBe('dark');
    expect(resolveTheme(d, 'a').problems.map((p) => p.code)).toContain('theme-cycle');
    const o = resolveTheme(d, 'orphan');
    expect(o.tokens).toEqual({ x: '1' });
    expect(o.problems.map((p) => p.code)).toContain('unknown-base');
    const unknown = resolveTheme(d, 'zzz');
    expect(unknown.name).toBe('light');
    expect(unknown.problems[0].code).toBe('unknown-theme');
  });

  it('no theme on the board falls back to the given preset with a notice', () => {
    const r = resolveTheme(boardDesignOf([]), undefined, { scheme: 'light', tokens: { primary: '#1' } });
    expect(r.tokens.primary).toBe('#1');
    expect(r.problems[0].code).toBe('no-theme');
  });

  it('removing a key on the child lets it inherit again', () => {
    const els = [theme({ name: 'light', tokens: { primary: '#111' } }), theme({ name: 'dark', extends: 'light', tokens: { primary: '#222' } })];
    expect(resolveTheme(boardDesignOf(els), 'dark').tokens.primary).toBe('#222');
    (els[1].customData as { dc: { theme: DesignTheme } }).dc.theme.tokens = {};
    expect(resolveTheme(boardDesignOf(els), 'dark').tokens.primary).toBe('#111');
  });

  it('standard keys are filled from the preset, except what the theme inherits', () => {
    const d = boardDesignOf([theme({ name: 'light', tokens: { primary: '#111', bg: '#fff' } })]);
    const t: DesignTheme = { name: 'tilki', tokens: { primary: '#f60' } };
    const filled = fillStandardKeys(t, inheritedKeys(d, t));
    expect(filled).not.toContain('primary');
    expect(filled).toContain('bg');
    expect(t.tokens.bg).toBe(presetTokens('light').bg);
    const child: DesignTheme = { name: 'tilki-dark', scheme: 'dark', extends: 'light', tokens: {} };
    const f2 = fillStandardKeys(child, inheritedKeys(d, child));
    expect(f2).not.toContain('bg');
    expect(f2).not.toContain('primary');
    expect(f2.length).toBe(STANDARD_TOKENS.length - 2);
  });
});

describe('master source (C2)', () => {
  it('round trips the meta block', () => {
    const src = '<script type="application/json" data-dc-master>{"level":"atom","props":{"label":"Go"},"states":["hover"],"ux":"snappy"}</script>\n<button class="root">{{label}}</button>';
    const p = parseMasterSource(src);
    expect(p.meta).toEqual({ level: 'atom', props: { label: 'Go' }, states: ['hover'], ux: 'snappy' });
    expect(p.html).toBe('<button class="root">{{label}}</button>');
    const again = parseMasterSource(printMasterSource({ name: 'button', ...p.meta }, p.html));
    expect(again).toEqual(p);
    expect(parseMasterSource('<b>x</b>')).toEqual({ meta: {}, html: '<b>x</b>' });
    expect(() => parseMasterSource('<script type="application/json" data-dc-master>{"nope":1}</script>')).toThrow(/unknown keys/);
  });
});

describe('expansion (C4)', () => {
  const btn = master({ name: 'button', level: 'atom', props: { label: 'OK' }, variants: { danger: { label: 'Delete' } }, states: ['pressed'] },
    '<style>.root{color:var(--primary)}[data-dc-state~=pressed] > .root{transform:scale(var(--press-scale))}</style><button class="root">{{label}}</button>');

  it('escapes props and applies variant precedence', () => {
    const d = boardDesignOf([btn]);
    expect(expandUse(d, { master: 'button', props: { label: '<b>Ayşe</b>' } }).body).toContain('&lt;b&gt;Ayşe&lt;/b&gt;');
    expect(expandUse(d, { master: 'button', variant: 'danger' }).body).toContain('>Delete<');
    expect(expandUse(d, { master: 'button', variant: 'danger', props: { label: 'Mine' } }).body).toContain('>Mine<');
    const x = expandUse(d, { master: 'button', variant: 'nope' });
    expect(x.body).toContain('>OK<');
    expect(x.problems.map((p) => p.code)).toContain('unknown-variant');
  });

  it('wraps every expansion, styles once, state on the wrapper only', () => {
    const row = master({ name: 'row', level: 'component', states: ['selected'] },
      '<div class="root"><dc-use master="button" label="A"></dc-use><dc-use master="button" label="B" state="pressed"></dc-use></div>');
    const d = boardDesignOf([btn, row]);
    const x = expandUse(d, { master: 'row', state: ['selected'] });
    expect(x.body.startsWith('<div data-dc-use="row" data-dc-path="row" data-dc-state="selected">')).toBe(true);
    expect(x.body).toContain('data-dc-path="row&gt;button#1"');
    expect(x.body).toContain('data-dc-path="row&gt;button#2" data-dc-state="pressed"');
    // a forced `selected` on the outer master leaves the nested buttons in their own state
    expect((x.body.match(/data-dc-state="selected"/g) ?? []).length).toBe(1);
    expect((x.styles.match(/\.root\{color/g) ?? []).length).toBe(1);
    expect(x.body).not.toContain('<style');
  });

  it('decodes entities in attributes without double escaping', () => {
    const wrap = master({ name: 'wrap' }, '<dc-use master="button" label="Tom &amp; Jerry &lt;3"></dc-use>');
    const x = expandUse(boardDesignOf([btn, wrap]), { master: 'wrap' });
    expect(x.body).toContain('Tom &amp; Jerry &lt;3');
    expect(x.body).not.toContain('&amp;amp;');
  });

  it('keeps the markup around a use whose attributes hold İ (case folding never shifts indexes)', () => {
    const wrap = master({ name: 'wrap' }, '<div class="c"><dc-use master="button" label="İpek İlk"></dc-use></div><div class="c"><dc-use master="button" label="Ali"></dc-use></div>');
    const x = expandUse(boardDesignOf([btn, wrap]), { master: 'wrap' });
    expect(x.body).toContain('İpek İlk');
    expect(x.body).toContain('Ali');
    expect((x.body.match(/<\/div>/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(x.body).not.toMatch(/<\/dc-use>|>\s*i?v>/);
  });

  it('fills a slot with children expanded in the caller scope', () => {
    const frame = master({ name: 'frame-x', level: 'frame' }, '<main class="root"><dc-slot></dc-slot></main>');
    const screen = master({ name: 'scr', level: 'screen' }, '<dc-use master="frame-x"><p>{{title}}</p><dc-use master="button"></dc-use></dc-use>');
    const x = expandUse(boardDesignOf([btn, frame, screen]), { master: 'scr', props: { title: 'Week' } });
    expect(x.body).toMatch(/<main class="root"><p>Week<\/p><div data-dc-use="button"/);
  });

  it('unknown master and cycles become visible boxes; the rest renders', () => {
    const a = master({ name: 'a' }, '<i>a</i><dc-use master="b"></dc-use><dc-use master="ghost"></dc-use>');
    const b = master({ name: 'b' }, '<dc-use master="a"></dc-use>');
    const x = expandUse(boardDesignOf([a, b]), { master: 'a' });
    expect(x.body).toContain('<i>a</i>');
    expect(x.body).toContain('cycle: a &gt; b &gt; a');
    expect(x.body).toContain('unknown master: ghost');
    expect(x.problems.map((p) => p.code)).toEqual(expect.arrayContaining(['cycle', 'unknown-master']));
  });

  it('aborts at the depth bound with nothing partial', () => {
    const els = Array.from({ length: MAX_DEPTH + 2 }, (_, i) => master({ name: `m${i}` }, `<dc-use master="m${i + 1}"></dc-use>`));
    const x = expandUse(boardDesignOf(els), { master: 'm0' });
    expect(x.aborted).toBe('depth');
    expect(x.body).toBe('');
    expect(x.problems.at(-1)?.code).toBe('bound');
  });

  it('aborts at the expansion count bound', () => {
    const leaf = master({ name: 'leaf' }, 'x');
    const ten = (child: string) => Array.from({ length: 10 }, () => `<dc-use master="${child}"></dc-use>`).join('');
    const x = expandUse(boardDesignOf([leaf, master({ name: 'l1' }, ten('leaf')), master({ name: 'l2' }, ten('l1')), master({ name: 'l3' }, ten('l2')), master({ name: 'l4' }, ten('l3'))]), { master: 'l4' });
    expect(x.aborted).toBe('expansions');
  });

  it('a missing prop is empty and a problem', () => {
    const x = expandUse(boardDesignOf([master({ name: 'm' }, '<b>{{who}}</b>')]), { master: 'm' });
    expect(x.body).toContain('<b></b>');
    expect(x.problems[0].code).toBe('missing-prop');
  });

  it('twins: the lowest scene index wins and a twin problem is reported', () => {
    const late = master({ name: 'dup' }, 'late');
    const early = master({ name: 'dup' }, 'early');
    (early as { index: string }).index = 'a0000';
    const d = boardDesignOf([late, early]);
    expect(d.masters.get('dup')!.html).toBe('early');
    expect(d.problems.map((p) => p.code)).toContain('twin');
  });
});

describe('pages, scale and pins (C7, C10)', () => {
  it('an instance page carries its theme scheme, no app tokens, the reduced-motion rule', () => {
    const els = [
      theme({ name: 'light', default: true, tokens: { primary: '#111' } }),
      theme({ name: 'dark', scheme: 'dark', extends: 'light', tokens: { primary: '#eee' } }),
      master({ name: 'm', level: 'atom' }, '<b class="root">x</b>'),
    ];
    const inst = use({ master: 'm', theme: 'light' });
    const d = boardDesignOf([...els, inst]);
    const p = designPageOf(d, inst)!;
    expect(p.scheme).toBe('light');
    const doc = designDocument(p);
    expect(doc).toContain('color-scheme:light');
    expect(doc).toContain('--primary: #111;');
    expect(doc).not.toContain('--space-');
    expect(designResetCss('atom')).toContain('prefers-reduced-motion');
    expect(designResetCss('component')).toContain('width:fit-content');
    expect(designResetCss('component', true)).not.toContain('width:fit-content');
    expect(designResetCss('component', true)).toContain('body>[data-dc-use]');
    const dark = use({ master: 'm', theme: 'dark' });
    expect(designPageOf(boardDesignOf([...els, dark]), dark)!.scheme).toBe('dark');
  });

  it('a top-level use.state gets the wrapper attribute; the UX note stays plain text', () => {
    const m = master({ name: 'b', level: 'atom', states: ['hover'], ux: '<script>x</script> quick' }, '<i class="root"></i>');
    const inst = use({ master: 'b', state: ['hover'] });
    const p = designPageOf(boardDesignOf([m, inst]), inst)!;
    expect(p.body).toContain('data-dc-state="hover"');
    expect(p.ux).toBe('<script>x</script> quick');
    expect(designDocument(p)).not.toContain('quick');
  });

  it('a style text can never close its element', () => {
    const m = master({ name: 'b' }, '<style>.x{}</style ><b>x</b>');
    const d = boardDesignOf([m, theme({ name: 'l', tokens: {} }, '</style><script>alert(1)</script>')]);
    const doc = designDocument(designPageOf(d, { id: 'x', customData: { dc: { kind: 'html', use: { master: 'b' } } } })!);
    expect(doc).not.toContain('</style><script>');
  });

  it('layout: letterboxed scale for a sized master, scale 1 without size', () => {
    expect(designLayout([1440, 900], { w: 1440, h: 900 }).scale).toBe(1);
    expect(designLayout([1440, 900], { w: 720, h: 900 }).scale).toBe(0.5);
    expect(designLayout(undefined, { w: 300, h: 100 })).toEqual({ w: 300, h: 100, scale: 1 });
  });

  it('pin to frame at design size and resized to XL', () => {
    const size: [number, number] = [1440, 900];
    const el = { width: 1440, height: 900 + DESIGN_HEAD_H };
    expect(pinToFrame({ ox: 100, oy: DESIGN_HEAD_H + 50 }, el, size, false)).toEqual({ x: 100, y: 50 });
    const xl = { width: 2880, height: 1800 + DESIGN_HEAD_H };
    expect(pinToFrame({ ox: 200, oy: DESIGN_HEAD_H + 100 }, xl, size, false)).toEqual({ x: 100, y: 50 });
    expect(pinToFrame({ ox: 10, oy: 5 }, el, size, false)).toBeNull();
  });

  it('instanceBox: size + header (+ footer), else by level', () => {
    expect(instanceBox({ name: 's', level: 'screen', size: [390, 844] })).toEqual({ w: 390, h: 844 + DESIGN_HEAD_H });
    expect(instanceBox({ name: 'a', level: 'atom', ux: 'x' })).toEqual({ w: 376, h: 180 + DESIGN_FOOT_H });
    expect(instanceBox({ name: 'c', level: 'component' })).toEqual({ w: 376, h: 376 });
  });
});

describe('use graph and lint (C5)', () => {
  const els = () => {
    const light = theme({ name: 'light', default: true, tokens: { primary: '#111', 'dur-fast': '120ms' } });
    const dark = theme({ name: 'dark', scheme: 'dark', extends: 'light', tokens: {} });
    const other = theme({ name: 'other', tokens: { primary: '#222' } });
    const btn = master({ name: 'button', level: 'atom' }, '<style>.r{color:var(--primary);transition:transform var(--dur-fast)}</style><b class="r"></b>');
    const cardM = master({ name: 'card', level: 'component' }, '<dc-use master="button"></dc-use>');
    const lone = master({ name: 'lone' }, '<i></i>');
    const u1 = use({ master: 'card', theme: 'dark' });
    const u2 = use({ master: 'button', theme: 'other' });
    const u3 = use({ master: 'lone' });
    return { light, dark, other, btn, cardM, lone, u1, u2, u3, all: [light, dark, other, btn, cardM, lone, u1, u2, u3] };
  };

  it('affectedBy a master reaches nesting masters and their instances', () => {
    const e = els();
    const got = affectedBy(boardDesignOf(e.all), { master: 'button' }).sort();
    expect(got).toEqual([e.btn.id, e.cardM.id, e.u1.id, e.u2.id].sort());
  });

  it('affectedBy a theme reaches extenders, their instances and master cards on the default', () => {
    const e = els();
    const got = affectedBy(boardDesignOf(e.all), { theme: 'light' });
    expect(got).toEqual(expect.arrayContaining([e.light.id, e.dark.id, e.u1.id, e.u3.id, e.btn.id]));
    expect(got).not.toContain(e.u2.id);
    expect(got).not.toContain(e.other.id);
    expect(affectedBy(boardDesignOf(e.all), { theme: 'other' }).sort()).toEqual([e.other.id, e.u2.id].sort());
  });

  it('undefined tokens per resolved theme', () => {
    const e = els();
    const msgs = problemsOf(boardDesignOf(e.all)).filter((p) => p.code === 'undefined-token').map((p) => p.message);
    expect(msgs).toEqual([`master 'button' reads --dur-fast, theme other does not define it`]);
  });

  it('a self-declared custom property and a var fallback are not undefined reads', () => {
    expect(tokenReads('.x{--k: 1px; width: var(--k); height: var(--z, 4px); color: var(--c)}')).toEqual(['c']);
  });

  it('lint: colour and motion literals, endless animations, missing state selectors, ux on a screen', () => {
    expect(colorLiterals('.a{color:#fff}.b{color:var(--x)}.c{background:var(--x, #fff)}')).toHaveLength(1);
    expect(motionLiterals('.a{transition:transform 120ms ease}.b{transition:none}.c{transition-duration:0s}.d{transition:opacity var(--dur-fast) var(--ease-standard)}')).toHaveLength(1);
    expect(endlessAnimations('.s{animation:spin 1s infinite}[data-dc-state~=loading] > .r{animation:spin var(--dur-slow) infinite}')).toEqual(['.s']);
    const d = boardDesignOf([
      theme({ name: 'light', tokens: {} }),
      master({ name: 'b', level: 'atom', states: ['default', 'hover', 'pressed'] }, '<style>[data-dc-state~="hover"] > .r{}</style>'),
      master({ name: 's', level: 'screen', ux: 'x' }, ''),
    ]);
    const codes = problemsOf(d).map((p) => `${p.code}:${p.message}`);
    expect(codes.some((c) => c.startsWith('state-selector') && c.includes("'pressed'"))).toBe(true);
    expect(codes.some((c) => c.startsWith('state-selector') && c.includes("'hover'"))).toBe(false);
    expect(codes.some((c) => c.startsWith('ux-level'))).toBe(true);
  });

  it('stale html on an instance and css on a non-default theme are reported, never refused', () => {
    const d = boardDesignOf([
      theme({ name: 'light', default: true, tokens: {} }),
      theme({ name: 'dark', tokens: {} }, '.x{}'),
      master({ name: 'm' }, 'x'),
      card({ use: { master: 'm' }, html: '<b>old</b>' }),
    ]);
    expect(d.problems.map((p) => p.code)).toEqual(expect.arrayContaining(['stale-html', 'css-not-default']));
  });
});

describe('mirror', () => {
  it('the dashboard copy of design.ts is byte-identical', () => {
    const root = join(__dirname, '..', '..');
    expect(readFileSync(join(root, 'dashboard/src/lib/whiteboardDesign.ts'), 'utf-8')).toBe(readFileSync(join(root, 'src/lib/whiteboards/design.ts'), 'utf-8'));
  });
});
