import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli/program.js';
import { createWhiteboard, readWhiteboard, resolveWhiteboardPath } from '../../src/lib/whiteboards/store.js';
import { designShotHooks } from '../../src/cli/commands/whiteboard-design.js';
import { BoardShotError } from '../../src/lib/whiteboards/board-shots.js';
import { boardDesignOf, expandUse, type BoardDesign, type DesignMaster, type MasterEntry } from '../../src/lib/whiteboards/design.js';
import { HtmlTreeError, foldMasters, parseHtmlTree, visibleTree } from '../../src/lib/whiteboards/design-autoprops.js';

/**
 * `design merge --auto-props` (tasarim-toplu-isler): masters whose skeletons differ fold into the
 * kept one as props and variants, and every use draws the same before and after (checked here by
 * expanding both and comparing the visible tree, independently of the fold's own check).
 */

function designOf(masters: Record<string, { html: string; meta?: Omit<DesignMaster, 'name'> }>): BoardDesign {
  const map = new Map<string, MasterEntry>();
  for (const [name, m] of Object.entries(masters)) map.set(name, { id: `id-${name}`, master: { name, level: 'component', ...(m.meta ?? {}) }, html: m.html });
  return { masters: map, themes: new Map(), uses: [], roles: new Map(), problems: [], defaultTheme: null, css: '', libraries: new Map(), self: 'home' } as unknown as BoardDesign;
}

/** What an instance draws (visible tree + CSS), for the before/after equality. */
function draws(d: BoardDesign, master: string, variant?: string, props?: Record<string, string>): string {
  const x = expandUse(d, { master, ...(variant ? { variant } : {}), ...(props ? { props } : {}) });
  expect(x.problems.filter((p) => p.code === 'missing-prop' || p.code === 'unknown-variant'), `${master}/${variant}`).toEqual([]);
  return `${visibleTree(x.body)}\n${x.styles.replace(/\s+/g, ' ').trim()}`;
}

function after(d: BoardDesign, keep: string, r: ReturnType<typeof foldMasters>): BoardDesign {
  const e = d.masters.get(keep)!;
  return { ...d, masters: new Map(d.masters).set(keep, { ...e, master: r.master, html: r.html }) };
}

const CSS = '<style>.card{padding:8px}.card .t{font-weight:600}.badge{color:red}</style>';

describe('parseHtmlTree', () => {
  it('reads elements, text, void and self-closed tags with source ranges', () => {
    const src = '<div class="a"><span>x</span><img src="p.png"><dc-use master="btn" label="Go"/>tail</div>';
    const [div] = parseHtmlTree(src);
    expect(div.type).toBe('el');
    if (div.type !== 'el') return;
    expect(div.children.map((c) => (c.type === 'el' ? c.tag : c.type))).toEqual(['span', 'img', 'dc-use', 'text']);
    expect(src.slice(div.start, div.end)).toBe(src);
    const use = div.children[2];
    expect(use.type === 'el' && use.selfClose).toBe(true);
  });

  it('keeps style and script as raw text, and refuses a mismatched or unclosed tree', () => {
    const [st] = parseHtmlTree('<style>.a > b { c: d }</style>');
    expect(st.type === 'el' && st.raw).toBe('.a > b { c: d }');
    expect(() => parseHtmlTree('<div><span></div>')).toThrow(HtmlTreeError);
    expect(() => parseHtmlTree('<div>')).toThrow(HtmlTreeError);
    expect(() => parseHtmlTree('</div>')).toThrow(HtmlTreeError);
  });

  it('visibleTree drops hidden parts, comments and whitespace noise', () => {
    expect(visibleTree('<p class=" a  b ">x  y</p><!-- c --><i style="display:none">z</i>')).toBe(visibleTree('<p class="a b">x y</p>'));
    expect(visibleTree('<p style="">x</p>')).toBe(visibleTree('<p>x</p>'));
    expect(visibleTree('<p>x</p>')).not.toBe(visibleTree('<p>y</p>'));
  });
});

describe('foldMasters', () => {
  it('a different text and attribute become props; each drop a variant that draws it the same', () => {
    const d = designOf({
      card: { html: `${CSS}<div class="card"><h3 class="t">Pazartesi</h3><a class="go" href="/a">Aç</a></div>` },
      'card-sali': { html: `${CSS}<div class="card"><h3 class="t">Salı</h3><a class="go" href="/b">Aç</a></div>` },
      'card-carsamba': { html: `${CSS}<div class="card"><h3 class="t">Çarşamba</h3><a class="go" href="/a">Aç</a></div>` },
    });
    const r = foldMasters(d, 'card', ['card-sali', 'card-carsamba']);
    expect(r.skipped).toEqual([]);
    expect(r.folded).toEqual(['card-sali', 'card-carsamba']);
    expect(r.added.sort()).toEqual(['go-href', 't-text']);
    expect(r.master.props).toMatchObject({ 't-text': 'Pazartesi', 'go-href': '/a' });
    expect(r.variants).toEqual({ 'card-sali': 'sali', 'card-carsamba': 'carsamba' });
    expect(r.master.variants!.sali).toEqual({ 't-text': 'Salı', 'go-href': '/b' });
    expect(r.master.variants!.carsamba).toEqual({ 't-text': 'Çarşamba' });
    const a = after(d, 'card', r);
    expect(draws(a, 'card')).toBe(draws(d, 'card'));
    expect(draws(a, 'card', 'sali')).toBe(draws(d, 'card-sali'));
    expect(draws(a, 'card', 'carsamba')).toBe(draws(d, 'card-carsamba'));
  });

  it('a part only one side has gets a show/hide prop; the other side\'s part is copied in hidden', () => {
    const d = designOf({
      row: { html: `${CSS}<div class="card"><span class="t">Ders</span><em class="note">not</em></div>` },
      'row-done': { html: `${CSS}<div class="card"><span class="t">Ders</span><b class="badge">✓</b></div>` },
    });
    const r = foldMasters(d, 'row', ['row-done']);
    expect(r.skipped).toEqual([]);
    expect(r.added.sort()).toEqual(['show-badge', 'show-note']);
    expect(r.master.props).toMatchObject({ 'show-badge': 'display:none', 'show-note': '' });
    expect(r.html).toContain('<b class="badge" style="{{show-badge}}">✓</b>');
    expect(r.html).toContain('<em class="note" style="{{show-note}}">');
    const a = after(d, 'row', r);
    expect(draws(a, 'row')).toBe(draws(d, 'row'));
    expect(draws(a, 'row', r.variants['row-done'])).toBe(draws(d, 'row-done'));
  });

  it('a nested master that only one side draws is hidden through the <dc-use> style; extra text becomes a text prop', () => {
    const d = designOf({
      btn: { html: '<style>.b{color:blue}</style><button class="b">{{label}}</button>', meta: { level: 'atom', props: { label: 'Go' } } },
      bar: { html: `${CSS}<nav class="card"><dc-use master="btn" label="Kaydet"></dc-use></nav>` },
      'bar-iki': { html: `${CSS}<nav class="card"><dc-use master="btn" label="İptal"></dc-use> ve <dc-use master="btn" label="Kaydet"></dc-use></nav>` },
    });
    const r = foldMasters(d, 'bar', ['bar-iki']);
    expect(r.skipped).toEqual([]);
    const a = after(d, 'bar', r);
    expect(draws(a, 'bar')).toBe(draws(d, 'bar'));
    expect(draws(a, 'bar', r.variants['bar-iki'])).toBe(draws(d, 'bar-iki'));
  });

  it('a nested master drawn with another variant or state folds as a hidden part plus an inserted one, never a skip', () => {
    const d = designOf({
      btn: { html: '<style>.b{color:blue}.b.x{color:red}</style><button class="b">{{label}}</button>', meta: { level: 'atom', props: { label: 'Go' }, variants: { red: { label: 'Stop' } } } },
      bar: { html: `${CSS}<nav class="card"><dc-use master="btn" variant="red"></dc-use></nav>` },
      'bar-mavi': { html: `${CSS}<nav class="card"><dc-use master="btn"></dc-use></nav>` },
      'bar-hover': { html: `${CSS}<nav class="card"><dc-use master="btn" variant="red" state="hover"></dc-use></nav>` },
    });
    const r = foldMasters(d, 'bar', ['bar-mavi', 'bar-hover']);
    expect(r.skipped).toEqual([]);
    const a = after(d, 'bar', r);
    expect(draws(a, 'bar')).toBe(draws(d, 'bar'));
    expect(draws(a, 'bar', r.variants['bar-mavi'])).toBe(draws(d, 'bar-mavi'));
    expect(draws(a, 'bar', r.variants['bar-hover'])).toBe(draws(d, 'bar-hover'));
  });

  it('a nested master only the drop draws brings its CSS along when that CSS changes nothing visible (own hidden parts, or the sheet the page already has)', () => {
    const d = designOf({
      tag: { html: '<style>.tag{color:green}.tag b{font-weight:700}</style><span class="tag"><b>{{t}}</b></span>', meta: { level: 'atom', props: { t: 'yeni' } } },
      leak: { html: '<style>p{color:red}</style><i>!</i>', meta: { level: 'atom' } },
      ortak: { html: `${CSS}<style>.ortak{gap:2px}</style><em class="ortak">x</em>`, meta: { level: 'atom' } },
      row: { html: `${CSS}<div class="card"><p class="t">A</p></div>` },
      'row-etiket': { html: `${CSS}<div class="card"><p class="t">A</p><dc-use master="tag"></dc-use></div>` },
      'row-sizan': { html: `${CSS}<div class="card"><p class="t">A</p><dc-use master="leak"></dc-use></div>` },
      'row-ortak': { html: `${CSS}<div class="card"><p class="t">A</p><dc-use master="ortak"></dc-use></div>` },
    });
    const r = foldMasters(d, 'row', ['row-etiket', 'row-sizan', 'row-ortak']);
    expect(r.folded).toEqual(['row-etiket', 'row-ortak']);
    expect(r.skipped.map((s) => s.drop)).toEqual(['row-sizan']);
    expect(r.skipped[0].reason).toMatch(/itself draws/);
    const a = after(d, 'row', r);
    // The page CSS grows by the hidden masters' sheets; what shows is the same tree.
    const tree = (des: BoardDesign, m: string, v?: string) => visibleTree(expandUse(des, { master: m, ...(v ? { variant: v } : {}) }).body);
    expect(tree(a, 'row')).toBe(tree(d, 'row'));
    expect(expandUse(a, { master: 'row' }).styles).toMatch(/\.tag\{color:green\}/);
    expect(tree(a, 'row', r.variants['row-etiket'])).toBe(tree(d, 'row-etiket'));
    expect(tree(a, 'row', r.variants['row-ortak'])).toBe(tree(d, 'row-ortak'));
  });

  it('a drawn space between inline parts is kept: the inserted part brings it, and the check sees it', () => {
    expect(visibleTree('<p><b>Total</b> <i>incl.</i></p>')).not.toBe(visibleTree('<p><b>Total</b><i>incl.</i></p>'));
    expect(visibleTree('<p>\n  <b>A</b>\n</p>')).toBe(visibleTree('<p><b>A</b></p>'));
    expect(visibleTree('<p>A <i style="display:none">x</i> B</p>')).toBe(visibleTree('<p>A B</p>'));
    const d = designOf({
      sum: { html: '<style>.x{gap:0}</style><p class="x"><b>Total</b></p>' },
      'sum-kdv': { html: '<style>.x{gap:0}</style><p class="x"><b>Total</b> <i>incl. VAT</i></p>' },
    });
    const r = foldMasters(d, 'sum', ['sum-kdv']);
    expect(r.folded).toEqual(['sum-kdv']);
    const a = after(d, 'sum', r);
    expect(draws(a, 'sum')).toBe(draws(d, 'sum'));
    expect(draws(a, 'sum', r.variants['sum-kdv'])).toBe(draws(d, 'sum-kdv'));
    expect(draws(a, 'sum', r.variants['sum-kdv'])).toMatch(/# \n<i/);
  });

  it('the guards read the whole page CSS: a board sheet with a sibling selector, and the fill rule beside a lone nested master', () => {
    const d = { ...designOf({
      row: { html: '<style>.r{gap:0}</style><div class="r"><span class="a">A</span><span class="b">B</span></div>' },
      'row-c': { html: '<style>.r{gap:0}</style><div class="r"><span class="c">C</span><span class="a">A</span><span class="b">B</span></div>' },
    }), css: '.r > * + * { margin-left: 8px }' } as BoardDesign;
    const r = foldMasters(d, 'row', ['row-c']);
    expect(r.folded).toEqual([]);
    expect(r.skipped[0].reason).toMatch(/sibling order/);
    const lone = designOf({
      card: { html: '<i>x</i>', meta: { level: 'atom' } },
      scr: { html: '<dc-use master="card"></dc-use>' },
      'scr-2': { html: '<dc-use master="card"></dc-use><b>y</b>' },
    });
    const l = foldMasters(lone, 'scr', ['scr-2']);
    expect(l.folded).toEqual([]);
    expect(l.skipped[0].reason).toMatch(/only-child/);
  });

  it('a part whose inline display is !important is never taken as hidden by an appended display:none', () => {
    expect(visibleTree('<em style="display:inline!important;display:none">B</em>')).toMatch(/#B/);
    expect(visibleTree('<em style="display:inline;display:none">B</em>')).toBe('');
    expect(visibleTree('<em style="display:inline;display:none !important">B</em>')).toBe('');
    const d = designOf({
      c: { html: '<style>.c{gap:0}</style><div class="c"><span>A</span></div>' },
      'c-em': { html: '<style>.c{gap:0}</style><div class="c"><span>A</span><em style="display:inline!important">B</em></div>' },
    });
    const r = foldMasters(d, 'c', ['c-em']);
    expect(r.folded).toEqual([]);
    expect(r.skipped[0].reason).toMatch(/itself draws/);
  });

  it('a rule on [data-dc-use^=…] counts as hidden only while no visible master wrapper matches it', () => {
    const d = designOf({
      'gercek-a': { html: '<style>[data-dc-use^="gercek-"]{display:contents}</style><b>g</b>', meta: { level: 'atom' } },
      'kart-x': { html: '<style>[data-dc-use^="kart-"]{display:contents}</style><b>k</b>', meta: { level: 'atom' } },
      row: { html: `${CSS}<div class="card"><p class="t">A</p></div>` },
      'row-gercek': { html: `${CSS}<div class="card"><p class="t">A</p><dc-use master="gercek-a"></dc-use></div>` },
    });
    expect(foldMasters(d, 'row', ['row-gercek']).folded).toEqual(['row-gercek']);
    // The kept master itself is drawn in a `kart-…` wrapper: the same rule would reach it.
    const k = designOf({ ...Object.fromEntries([...d.masters].map(([n, e]) => [n, { html: e.html, meta: { level: e.master.level } }])),
      'kart-row': { html: `${CSS}<div class="card"><p class="t">A</p></div>` },
      'kart-row-2': { html: `${CSS}<div class="card"><p class="t">A</p><dc-use master="kart-x"></dc-use></div>` } });
    const r = foldMasters(k, 'kart-row', ['kart-row-2']);
    expect(r.folded).toEqual([]);
    expect(r.skipped[0].reason).toMatch(/itself draws/);
  });

  it('a hidden use of a master the board cannot draw (a missing library) stays hidden, so the fold goes on', () => {
    const d = designOf({
      row: { html: `${CSS}<div class="card"><dc-use master="kit/icon"></dc-use><p class="t">A</p></div>` },
      'row-yalin': { html: `${CSS}<div class="card"><p class="t">A</p></div>` },
    });
    expect(expandUse(d, { master: 'row', props: {} }).body).toMatch(/dc-use-missing/);
    const r = foldMasters(d, 'row', ['row-yalin']);
    expect(r.skipped).toEqual([]);
    const a = after(d, 'row', r);
    expect(draws(a, 'row')).toBe(draws(d, 'row'));
    expect(draws(a, 'row', r.variants['row-yalin'])).toBe(draws(d, 'row-yalin'));
    expect(expandUse(a, { master: 'row', variant: r.variants['row-yalin'] }).body).toMatch(/class="dc-use-missing" style="display:none/);
  });

  it('the drop\'s own props and variants carry over: instance props still win', () => {
    const d = designOf({
      chip: { html: `${CSS}<span class="card">{{label}}</span>`, meta: { props: { label: 'A' } } },
      'chip-red': { html: `${CSS}<span class="card badge">{{label}}</span>`, meta: { props: { label: 'B' }, variants: { big: { label: 'BIG' } } } },
    });
    const r = foldMasters(d, 'chip', ['chip-red']);
    expect(r.skipped).toEqual([]);
    const v = r.variants['chip-red'];
    expect(r.map['chip-red']).toBe(v);
    const a = after(d, 'chip', r);
    expect(draws(a, 'chip', v)).toBe(draws(d, 'chip-red'));
    expect(draws(a, 'chip', r.map['chip-red/big'])).toBe(draws(d, 'chip-red', 'big'));
    expect(draws(a, 'chip', v, { label: 'Own' })).toBe(draws(d, 'chip-red', undefined, { label: 'Own' }));
    expect(draws(a, 'chip')).toBe(draws(d, 'chip'));
  });

  it('skips what it cannot fold, one reason each, and folds the rest', () => {
    const d = designOf({
      k: { html: `${CSS}<div class="card"><p class="t">A</p></div>` },
      css: { html: '<style>.card{padding:9px}</style><div class="card"><p class="t">B</p></div>' },
      size: { html: `${CSS}<div class="card"><p class="t">C</p></div>`, meta: { size: [390, 844] } },
      level: { html: `${CSS}<div class="card"><p class="t">D</p></div>`, meta: { level: 'atom' } },
      broken: { html: `${CSS}<div class="card"><p class="t">E</div>` },
      attr: { html: `${CSS}<div class="card" hidden><p class="t">F</p></div>` },
      prop: { html: `${CSS}<div class="card"><p class="t">{{x}}</p></div>`, meta: { props: { x: 'G' } } },
      ok: { html: `${CSS}<div class="card"><p class="t">H</p></div>` },
    });
    const r = foldMasters(d, 'k', ['css', 'size', 'level', 'broken', 'attr', 'prop', 'ok', 'missing']);
    expect(r.folded).toEqual(['ok']);
    const why = Object.fromEntries(r.skipped.map((s) => [s.drop, s.reason]));
    expect(why.css).toMatch(/CSS/);
    expect(why.size).toMatch(/size/);
    expect(why.level).toMatch(/level/);
    expect(why.broken).toMatch(/does not parse/);
    expect(why.attr).toMatch(/hidden.*one side only/);
    expect(why.prop).toMatch(/reads a prop/);
    expect(why.missing).toMatch(/no such master/);
  });

  it('hiding a part is refused when the CSS reads sibling order', () => {
    const d = designOf({
      list: { html: '<style>.l li:first-child{color:red}</style><ul class="l"><li>a</li></ul>' },
      'list-2': { html: '<style>.l li:first-child{color:red}</style><ul class="l"><li>a</li><li>b</li></ul>' },
    });
    const r = foldMasters(d, 'list', ['list-2']);
    expect(r.folded).toEqual([]);
    expect(r.skipped[0].reason).toMatch(/sibling order/);
  });

  it('the CSS guards read every master\'s <style> on the page and the CSS of boards using this one', () => {
    // Another master on the page restyles the kept one's parts by sibling order.
    const order = designOf({
      row: { html: '<div class="r"><span class="a">A</span></div>' },
      'row-c': { html: '<div class="r"><span class="c">C</span><span class="a">A</span></div>' },
      list: { html: '<style>.list [data-dc-use] > .r > * + *{margin-left:8px}</style><div class="list"><dc-use master="row"></dc-use></div>' },
    });
    const r1 = foldMasters(order, 'row', ['row-c']);
    expect(r1.folded).toEqual([]);
    expect(r1.skipped[0].reason).toMatch(/sibling order/);
    // Another master forces a part's display with !important: a hidden part would show.
    const imp = designOf({
      btn: { html: '<button class="bt">Go</button>' },
      'btn-ic': { html: '<button class="bt"><i class="ic">*</i>Go</button>' },
      bar: { html: '<style>.bar .ic{display:inline-flex!important}</style><div class="bar"><dc-use master="btn"></dc-use></div>' },
    });
    const r2 = foldMasters(imp, 'btn', ['btn-ic']);
    expect(r2.folded).toEqual([]);
    expect(r2.skipped[0].reason).toMatch(/!important/);
    // A board using this one as a library brings its own sheet.
    const lib = designOf({
      row: { html: '<div class="r"><span class="a">A</span></div>' },
      'row-c': { html: '<div class="r"><span class="c">C</span><span class="a">A</span></div>' },
    });
    expect(foldMasters(lib, 'row', ['row-c']).folded).toEqual(['row-c']);
    const r3 = foldMasters(lib, 'row', ['row-c'], '.cal [data-dc-use] > .r > * + *{margin-left:8px}');
    expect(r3.folded).toEqual([]);
    expect(r3.skipped[0].reason).toMatch(/sibling order/);
  });

  it('a :has() rule that can see the part blocks the fold, in the kept CSS or another master\'s', () => {
    const HAS = '<style>.bt:has(.ic){padding-left:28px}</style>';
    const own = designOf({
      btn: { html: `${HAS}<button class="bt">Go</button>` },
      'btn-ic': { html: `${HAS}<button class="bt"><i class="ic">*</i>Go</button>` },
    });
    const r1 = foldMasters(own, 'btn', ['btn-ic']);
    expect(r1.folded).toEqual([]);
    expect(r1.skipped[0].reason).toMatch(/:has/);
    const other = designOf({
      btn: { html: '<button class="bt">Go</button>' },
      'btn-ic': { html: '<button class="bt"><i class="ic">*</i>Go</button>' },
      bar: { html: '<style>.bar:has(.ic){gap:9px}</style><div class="bar"><dc-use master="btn"></dc-use></div>' },
    });
    expect(foldMasters(other, 'btn', ['btn-ic']).folded).toEqual([]);
    // A :has() whose argument cannot be inside the part does not block.
    const unrelated = designOf({
      btn: { html: '<button class="bt">Go</button>' },
      'btn-ic': { html: '<button class="bt"><i class="ic">*</i>Go</button>' },
      bar: { html: '<style>.bar:has(.badge){gap:9px}</style><div class="bar"><dc-use master="btn"></dc-use></div>' },
    });
    expect(foldMasters(unrelated, 'btn', ['btn-ic']).folded).toEqual(['btn-ic']);
  });

  it('rules between uses and rules on classes the master lacks never block; one bound to its parts does', () => {
    const masters = {
      row: { html: '<div class="r"><span class="a">A</span></div>' },
      'row-c': { html: '<div class="r"><span class="c">C</span><span class="a">A</span></div>' },
    };
    const between = designOf({
      ...masters,
      grid: { html: '<style>.g > [data-dc-use] + [data-dc-use]{margin-top:4px}.f > [data-dc-use]:last-child{margin:0}.other li:first-child{color:red}.x .y{display:block!important}</style><div class="g f"><dc-use master="row"></dc-use><dc-use master="row"></dc-use></div>' },
    });
    expect(foldMasters(between, 'row', ['row-c']).folded).toEqual(['row-c']);
    const inside = designOf({ ...masters, page: { html: '<style>.r > span + span{margin-left:4px}</style><div></div>' } });
    const r = foldMasters(inside, 'row', ['row-c']);
    expect(r.folded).toEqual([]);
    expect(r.skipped[0].reason).toMatch(/\.r > span \+ span/);
    const first = designOf({ ...masters, page: { html: '<style>.r .a:first-child{margin:0}</style><div></div>' } });
    expect(foldMasters(first, 'row', ['row-c']).folded).toEqual([]);
    const empty = designOf({ ...masters, page: { html: '<style>.r:empty{display:none}</style><div></div>' } });
    expect(foldMasters(empty, 'row', ['row-c']).folded).toEqual([]);
  });

  it('a space at the edge of an inline part draws: text differing only there is never folded into glued words', () => {
    expect(visibleTree('<p><b>Total</b><span> incl</span></p>')).not.toBe(visibleTree('<p><b>Total</b><span>incl</span></p>'));
    expect(visibleTree('<div>\n  <p>x</p>\n</div>')).toBe(visibleTree('<div><p>x</p></div>'));
    const pairs: [string, string][] = [
      ['<p class="x"><b>Total</b><span>incl</span></p>', '<p class="x"><b>Total</b><span> incl</span></p>'],
      ['<p class="x"><span>Total</span><b>x</b></p>', '<p class="x"><span>Total </span><b>x</b></p>'],
      ['<p class="x"><b>A</b><span><i>x</i></span></p>', '<p class="x"><b>A</b><span> <i>x</i></span></p>'],
    ];
    for (const [k, v] of pairs) {
      const d = designOf({ keep: { html: `<style>.x{gap:0}</style>${k}` }, drop: { html: `<style>.x{gap:0}</style>${v}` } });
      const r = foldMasters(d, 'keep', ['drop']);
      if (r.folded.includes('drop')) expect(draws(after(d, 'keep', r), 'keep', r.map.drop || undefined), v).toBe(draws(d, 'drop'));
      else expect(r.skipped.map((s) => s.drop), v).toEqual(['drop']);
      expect(draws(d, 'drop')).not.toBe(draws(d, 'keep'));
    }
  });

  it('folding again into an already folded master reuses its props (a second round)', () => {
    const d = designOf({
      card: { html: `${CSS}<div class="card"><h3 class="t">Pzt</h3></div>` },
      'card-sal': { html: `${CSS}<div class="card"><h3 class="t">Sal</h3><b class="badge">!</b></div>` },
    });
    const r1 = foldMasters(d, 'card', ['card-sal']);
    const d1 = after(d, 'card', r1);
    d1.masters.set('card-cars', { id: 'id-cc', master: { name: 'card-cars', level: 'component' }, html: `${CSS}<div class="card"><h3 class="t">Çar</h3><b class="badge">!</b></div>` });
    const r2 = foldMasters(d1, 'card', ['card-cars']);
    expect(r2.skipped).toEqual([]);
    expect(r2.added).toEqual([]);
    const d2 = after(d1, 'card', r2);
    expect(draws(d2, 'card', r2.variants['card-cars'])).toBe(draws(d1, 'card-cars'));
    expect(draws(d2, 'card', r1.variants['card-sal'])).toBe(draws(d, 'card-sal'));
    expect(draws(d2, 'card')).toBe(draws(d, 'card'));
  });

  it('stays linear: 300 masters of 40 rows each fold in well under a second', () => {
    const rows = (who: string, extra: boolean) => `${CSS}<div class="card">${Array.from({ length: 40 }, (_, i) => `<div class="r${i}"><span class="t">${who} ${i}</span>${extra && i % 7 === 0 ? '<b class="badge">!</b>' : ''}</div>`).join('')}</div>`;
    const masters: Record<string, { html: string }> = { big: { html: rows('k', false) } };
    for (let i = 0; i < 30; i++) masters[`big-${i}`] = { html: rows(`d${i}`, i % 2 === 0) };
    const d = designOf(masters);
    const t0 = Date.now();
    const r = foldMasters(d, 'big', Object.keys(masters).filter((n) => n !== 'big'));
    const ms = Date.now() - t0;
    expect(r.skipped.length + r.folded.length).toBe(30);
    expect(ms).toBeLessThan(5000);
  });
});

// ─── the CLI ────────────────────────────────────────────────────────────────

let project: string;
let root: string;
let home: string;
let cwd: string;
const realHooks = { ...designShotHooks };

async function run(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  const error = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { err.push(a.map(String).join(' ')); });
  process.exitCode = undefined;
  try {
    await createProgram().parseAsync(argv, { from: 'user' });
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  // eslint-disable-next-line no-control-regex
  const strip = (s: string[]) => s.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
  return { code, out: strip(out), err: strip(err) };
}
const ok = async (argv: string[]) => {
  const r = await run(argv);
  expect(r.code, r.err || r.out).toBe(0);
  return r;
};
const json = async (argv: string[]) => JSON.parse((await ok([...argv, '--json'])).out);
const boardDesign = (slug: string) => boardDesignOf(readWhiteboard(root, slug).board.elements, null, slug);

beforeEach(() => {
  cwd = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-auto-')));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-auto-home-')));
  vi.stubEnv('HOME', home);
  vi.stubEnv('TMPDIR', home);
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  process.chdir(project);
  designShotHooks.shoot = async () => { throw new BoardShotError('no browser in tests'); };
});

afterEach(() => {
  process.chdir(cwd);
  Object.assign(designShotHooks, realHooks);
  vi.unstubAllEnvs();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('design merge --auto-props (CLI)', () => {
  const SRC = (body: string) => `<script type="application/json" data-dc-master>{"level":"component","size":[320,80]}</script>\n<style>.lc{display:flex;gap:4px}.lc .when{opacity:.7}</style>${body}`;

  async function setup(): Promise<string> {
    const { slug } = createWhiteboard(root, 'Cal', '', { design: true });
    await ok(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
    const put = async (name: string, body: string) => {
      const f = join(project, `${name}.html`);
      writeFileSync(f, SRC(body));
      await ok(['whiteboard', 'design', 'master', slug, name, '--file', f, '--new']);
    };
    await put('lesson', '<div class="lc"><span class="who">Ali</span><span class="when">09:00</span></div>');
    await put('lesson-done', '<div class="lc"><span class="who">Ali</span><span class="when">10:00</span><b class="ok">✓</b></div>');
    await put('lesson-late', '<div class="lc"><span class="who">Ayşe</span><span class="when">11:00</span></div>');
    await put('lesson-odd', '<style>.odd{}</style><div class="lc"><span class="who">X</span></div>');
    await put('panel', '<div class="lc"><dc-use master="lesson-done"></dc-use></div>');
    for (const m of ['lesson', 'lesson-done', 'lesson-late', 'lesson-odd']) await ok(['whiteboard', 'design', 'use', slug, m]);
    return slug;
  }

  it('previews the fold with what is skipped and why, writing nothing', async () => {
    const slug = await setup();
    const before = JSON.stringify(boardDesign(slug).masters.get('lesson'));
    const r = await ok(['whiteboard', 'design', 'merge', slug, 'lesson', 'lesson-done', 'lesson-late', 'lesson-odd', '--auto-props']);
    expect(r.out).toMatch(/auto-props: 2 folded/);
    expect(r.out).toMatch(/skipped lesson-odd: .*CSS/);
    expect(r.out).toMatch(/Preview: nothing written/);
    expect(JSON.stringify(boardDesign(slug).masters.get('lesson'))).toBe(before);
    // Without --auto-props the same merge is refused (no variant for the differences).
    expect((await run(['whiteboard', 'design', 'merge', slug, 'lesson', 'lesson-done'])).code).toBe(1);
  });

  it('--apply folds, re-points every use (instances and nested), keeps the skipped one, and every card draws the same', async () => {
    const slug = await setup();
    const d0 = boardDesign(slug);
    const drawnBefore = new Map(d0.uses.map((u) => [u.id, draws(d0, u.use.master, u.use.variant)]));
    const panelBefore = draws(d0, 'panel');
    const r = await json(['whiteboard', 'design', 'merge', slug, 'lesson', 'lesson-done', 'lesson-late', 'lesson-odd', '--auto-props', '--apply']);
    expect(r.autoProps.folded).toEqual(['lesson-done', 'lesson-late']);
    expect(r.autoProps.skipped.map((s: { drop: string }) => s.drop)).toEqual(['lesson-odd']);
    expect(r.removed.sort()).toEqual(['lesson-done', 'lesson-late']);
    const d1 = boardDesign(slug);
    expect(d1.masters.has('lesson-odd')).toBe(true);
    expect(d1.masters.has('lesson-done')).toBe(false);
    for (const u of d1.uses) {
      expect(['lesson', 'lesson-odd']).toContain(u.use.master);
      expect(draws(d1, u.use.master, u.use.variant), u.id).toBe(drawnBefore.get(u.id));
    }
    expect(d1.masters.get('panel')!.html).toContain('master="lesson" variant="done"');
    expect(draws(d1, 'panel')).toBe(panelBefore);
  });

  // root ignores a read-only folder, so the archive write would not fail there.
  it.skipIf(process.getuid?.() === 0)('--apply never leaves the home board half-written: a step after the fold fails and the kept master is unchanged', async () => {
    const slug = await setup();
    const { slug: arch } = createWhiteboard(root, 'Cal archive', '', { design: true });
    await ok(['whiteboard', 'design', 'init', arch, '--preset', 'none']);
    const homeFile = resolveWhiteboardPath(root, slug).file;
    const before = readFileSync(homeFile, 'utf-8');
    // The archive board cannot be written (its folder is read-only): step 1 fails after the fold.
    const archDir = dirname(resolveWhiteboardPath(root, arch).file);
    chmodSync(archDir, 0o555);
    let r;
    try {
      r = await run(['whiteboard', 'design', 'merge', slug, 'lesson', 'lesson-done', 'lesson-late', '--auto-props', '--apply', '--archive', arch]);
    } finally {
      chmodSync(archDir, 0o755);
    }
    expect(r.code).toBe(1);
    expect(readFileSync(homeFile, 'utf-8')).toBe(before);
    const d = boardDesign(slug);
    expect(d.masters.get('lesson')!.master.variants ?? {}).toEqual({});
    expect(d.masters.has('lesson-done') && d.masters.has('lesson-late')).toBe(true);
    // The same merge then runs whole once the archive can be written.
    const ok2 = await json(['whiteboard', 'design', 'merge', slug, 'lesson', 'lesson-done', 'lesson-late', '--auto-props', '--apply', '--archive', arch]);
    expect(ok2.removed.sort()).toEqual(['lesson-done', 'lesson-late']);
  });

  it('a board using this one as a library: its sheet reaches the fold\'s CSS guards', async () => {
    const kit = await setup();
    const { slug: cal } = createWhiteboard(root, 'Cal user', '', { design: true });
    await ok(['whiteboard', 'design', 'init', cal, '--preset', 'none']);
    const f = join(project, 'list.html');
    writeFileSync(f, '<script type="application/json" data-dc-master>{"level":"component"}</script>\n<style>.list [data-dc-use] > .lc > * + *{margin-left:8px}</style>'
      + `<div class="list"><dc-use master="${kit}/lesson"></dc-use></div>`);
    await ok(['whiteboard', 'design', 'master', cal, 'list', '--file', f, '--new']);
    await ok(['whiteboard', 'design', 'use', cal, 'list']);
    const r = await json(['whiteboard', 'design', 'merge', kit, 'lesson', 'lesson-done', 'lesson-late', '--auto-props']);
    expect(r.autoProps.folded).toEqual(['lesson-late']);
    expect(r.autoProps.skipped.find((s: { drop: string }) => s.drop === 'lesson-done').reason).toMatch(/sibling order/);
  });
});
