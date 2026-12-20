/**
 * The phone's project-chip reorder (telefon-proje-sirala): the drag's slot maths, the Reorder
 * sheet's step, and what the strip draws (the `…` entry only when the order can be saved; `All`
 * never movable).
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t, locale: 'en', setLocale: () => {} }), useOwnerCardT: () => t };
});

const { dropSlot, placeAt, stepProject, sameOrder } = await import('../../dashboard/src/components/phone/stripOrder.js');
const { PhoneStrip } = await import('../../dashboard/src/components/phone/glass/PhoneStrip.js');

describe('the drag slot', () => {
  it('lands after every chip whose centre the lifted chip has passed', () => {
    expect(dropSlot([50, 150, 250], 10)).toBe(0);
    expect(dropSlot([50, 150, 250], 160)).toBe(2);
    expect(dropSlot([50, 150, 250], 900)).toBe(3);
  });

  it('placeAt moves one key and keeps the rest in order, clamped at both ends', () => {
    expect(placeAt(['a', 'b', 'c', 'd'], 'a', 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(placeAt(['a', 'b', 'c'], 'c', -4)).toEqual(['c', 'a', 'b']);
    expect(placeAt(['a', 'b', 'c'], 'a', 99)).toEqual(['b', 'c', 'a']);
    expect(placeAt(['a', 'b'], 'zz', 0)).toEqual(['a', 'b']);
  });

  it('the sheet steps one place; the ends stay put', () => {
    expect(stepProject(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(stepProject(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(stepProject(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c']);
    expect(stepProject(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c']);
    expect(sameOrder(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameOrder(['a', 'b'], ['b', 'a'])).toBe(false);
  });
});

describe('the strip', () => {
  const items = [
    { key: '*all', label: 'All' },
    { key: 'acme', label: 'acme', movable: true },
    { key: 'beta', label: 'beta', movable: true },
  ];
  const draw = (props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(PhoneStrip, {
    items, selected: '*all', onSelect: () => {}, label: 'Projects', ...props,
  } as never));

  it('with a saver: the chips in order, then the … entry that opens the Reorder sheet', () => {
    const html = draw({ onReorder: () => {}, onOpenReorder: () => {}, reorderLabel: 'Reorder projects' });
    expect(html.indexOf('pg-chip-*all')).toBeLessThan(html.indexOf('pg-chip-acme'));
    expect(html.indexOf('pg-chip-acme')).toBeLessThan(html.indexOf('pg-chip-beta'));
    expect(html.indexOf('pg-chip-beta')).toBeLessThan(html.indexOf('pg-strip-reorder'));
    expect(html).toContain('aria-label="Reorder projects"');
  });

  it('without one: no … entry and no lifted chip', () => {
    const html = draw();
    expect(html).not.toContain('pg-strip-reorder');
    expect(html).not.toContain('pg-filter-chip--lift');
  });
});
