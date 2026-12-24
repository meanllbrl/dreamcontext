import { afterEach, describe, expect, it, vi } from 'vitest';
import { fitRow, markMore, watchRow } from '../../dashboard/src/components/sleepy/super/tabRowOverflow';

/** A row `room` wide whose tabs need `wide` px, or `tight` px once they draw closer. */
class Row extends EventTarget {
  scrollLeft = 0;
  private attrs = new Set<string>();
  constructor(readonly clientWidth: number, private wide: number, private tight: number) { super(); }
  get scrollWidth() { return Math.max(this.clientWidth, this.attrs.has('data-tight') ? this.tight : this.wide); }
  setAttribute(name: string) { this.attrs.add(name); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string) { return this.attrs.has(name); }
}
const row = (room: number, wide: number, tight: number) => new Row(room, wide, tight) as unknown as HTMLElement;
const marks = (el: HTMLElement) => [el.hasAttribute('data-tight'), el.hasAttribute('data-more')];

afterEach(() => vi.unstubAllGlobals());

describe("a tab row that outgrows its width (the panel's row and Today's strip)", () => {
  it('keeps its own spacing while everything fits', () => {
    const el = row(320, 310, 280);
    fitRow(el);
    expect(marks(el)).toEqual([false, false]);
  });
  it('draws closer when that is enough: every tab is in sight, nothing to hint at', () => {
    const el = row(300, 317, 287);
    fitRow(el);
    expect(marks(el)).toEqual([true, false]);
  });
  it('says there is more at the right, until the row is scrolled to its end', () => {
    const el = row(268, 317, 287);
    fitRow(el);
    expect(marks(el)).toEqual([true, true]);
    el.scrollLeft = 19;
    markMore(el);
    expect(marks(el)).toEqual([true, false]);
  });
  it('a mouse wheel moves the row, and only while it can move', () => {
    const el = row(268, 317, 287);
    vi.stubGlobal('document', {});
    const stop = watchRow(el, fitRow);
    const wheel = () => { const e = Object.assign(new Event('wheel', { cancelable: true }), { deltaX: 0, deltaY: 50 }); el.dispatchEvent(e); return e.defaultPrevented; };
    expect(wheel()).toBe(true);
    expect(el.scrollLeft).toBe(19);
    expect(wheel()).toBe(false);
    stop();
    el.scrollLeft = 0;
    expect(wheel()).toBe(false);
  });
});
