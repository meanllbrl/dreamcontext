import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { goValues, parseGo, resolveGo, resolveLinks, screenKey, type LinkContext } from '../../src/lib/whiteboards/design-links.js';
import { boardDesignOf, expandUse, screenKey as coreScreenKey, type DesignElementLike } from '../../src/lib/whiteboards/design.js';

/**
 * C4: prototype links. `data-go` on the EXPANDED page, so a link inside a component (filled by the
 * instance's `to` prop) counts; a `data-go` written on a `<dc-use>` rides to its wrapper and is
 * never a prop. One resolver, mirrored byte for byte into the dashboard.
 */

const card = (id: string, dc: Record<string, unknown>, index: string): DesignElementLike => ({ id, index, customData: { dc: { kind: 'html', ...dc } } });

describe('parseGo', () => {
  it('reads every written form', () => {
    expect(parseGo('ders-ekle')).toEqual({ master: 'ders-ekle' });
    expect(parseGo('ekran-p-finans:odemeler')).toEqual({ master: 'ekran-p-finans', variant: 'odemeler' });
    expect(parseGo('finans/ekran-p-finans:odemeler')).toEqual({ flow: 'finans', master: 'ekran-p-finans', variant: 'odemeler' });
    expect(parseGo('finans/ozet')).toEqual({ flow: 'finans', master: 'ozet' });
    expect(parseGo('back')).toBe('back');
  });
  it('an empty or malformed value is no link', () => {
    for (const v of ['', '   ', 'a/b/c', 'a:b:c', 'Bad Name', '../x', '/x', 'x:']) expect(parseGo(v)).toBeNull();
    expect(parseGo(undefined)).toBeNull();
  });
  it('screenKey and parseGo go there and back', () => {
    for (const [m, v] of [['ozet', undefined], ['ekran-p-finans', 'odemeler']] as const) {
      const k = screenKey(m, v);
      expect(k).toBe(coreScreenKey(m, v));
      const p = parseGo(k);
      expect(p).toEqual({ master: m, ...(v ? { variant: v } : {}) });
    }
  });
});

describe('resolveGo / resolveLinks', () => {
  const ctx: LinkContext = {
    flow: 'finans',
    screens: [
      { key: 'ekran-p-finans:ozet', master: 'ekran-p-finans', variant: 'ozet', step: 1 },
      { key: 'ekran-p-finans:odemeler', master: 'ekran-p-finans', variant: 'odemeler', step: 2 },
      { key: 'detay', master: 'detay', variant: null, step: 3 },
    ],
    flows: { takvim: [{ key: 'hafta', master: 'hafta', variant: null, step: 1 }] },
  };
  it('a variant target, a base target, the lowest step when there is no base', () => {
    expect(resolveGo('ekran-p-finans:odemeler', ctx).target).toEqual({ flow: 'finans', key: 'ekran-p-finans:odemeler' });
    expect(resolveGo('detay', ctx).target).toEqual({ flow: 'finans', key: 'detay' });
    expect(resolveGo('ekran-p-finans', ctx).target).toEqual({ flow: 'finans', key: 'ekran-p-finans:ozet' });
  });
  it('another flow, back, and broken', () => {
    expect(resolveGo('takvim/hafta', ctx).target).toEqual({ flow: 'takvim', key: 'hafta' });
    expect(resolveGo('back', ctx)).toEqual({ go: 'back', target: 'back', broken: false });
    expect(resolveGo('takvim/yok', ctx).broken).toBe(true);
    expect(resolveGo('nowhere/x', ctx).broken).toBe(true);
    expect(resolveGo('constructor/x', ctx).broken).toBe(true);
    expect(resolveGo('__proto__/x', ctx).broken).toBe(true);
    expect(resolveGo('ekran-p-finans:giderler', ctx).broken).toBe(true);
  });
  it('reads data-go from html in order, each value once, empty skipped', () => {
    const html = '<a data-go="detay">x</a><b data-go=\'back\'></b><i data-go="">e</i><a data-go="detay">again</a><u data-go="takvim/hafta"></u>';
    expect(goValues(html)).toEqual(['detay', 'back', 'detay', 'takvim/hafta']);
    expect(resolveLinks(html, ctx).map((l) => l.go)).toEqual(['detay', 'back', 'takvim/hafta']);
  });
});

describe('links in the expanded page (C4 expansion invariant)', () => {
  const tabBar = '<script type="application/json" data-dc-master>{"level":"organism","props":{"to":""}}</script><nav><a class="tab" data-go="{{to}}">Ödemeler</a></nav>';
  const elements = [
    card('m-tab', { master: { name: 'tab-bar', level: 'organism', props: { to: '' } }, html: tabBar.replace(/^<script[^]*?<\/script>/, '') }, 'a0'),
    card('m-btn', { master: { name: 'button', level: 'atom' }, html: '<button>ok</button>' }, 'a1'),
    card('m-scr', {
      master: { name: 'ozet', level: 'screen', size: [390, 844] },
      html: '<main><dc-use master="tab-bar" to="finans/ekran-p-finans:odemeler"></dc-use><dc-use master="button" data-go="detay"></dc-use></main>',
    }, 'a2'),
    card('u1', { use: { master: 'ozet' } }, 'a3'),
  ];
  const design = boardDesignOf(elements, null, 'finans');
  const body = expandUse(design, { master: 'ozet' }).body;

  it('a component link is filled by the instance prop', () => {
    expect(body).toContain('data-go="finans/ekran-p-finans:odemeler"');
  });
  it('a data-go on <dc-use> rides to the wrapper and is never a prop', () => {
    expect(body).toMatch(/<div data-dc-use="button"[^>]*data-go="detay"/);
    expect(expandUse(design, { master: 'ozet' }).problems.filter((p) => p.code === 'missing-prop')).toEqual([]);
  });
  it('the empty default of {{to}} is no link and no missing-prop', () => {
    const b2 = expandUse(boardDesignOf([elements[0], card('s', { master: { name: 's', level: 'screen' }, html: '<dc-use master="tab-bar"></dc-use>' }, 'a5')], null, 'x'), { master: 's' });
    expect(b2.problems.filter((p) => p.code === 'missing-prop')).toEqual([]);
    expect(goValues(b2.body)).toEqual([]);
  });
});

describe('the dashboard mirror', () => {
  it('is byte for byte the core file', () => {
    const root = join(__dirname, '..', '..');
    expect(readFileSync(join(root, 'dashboard/src/lib/whiteboardDesignLinks.ts'), 'utf-8')).toBe(readFileSync(join(root, 'src/lib/whiteboards/design-links.ts'), 'utf-8'));
  });
});
