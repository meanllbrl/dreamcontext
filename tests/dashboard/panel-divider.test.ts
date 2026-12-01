/**
 * The chat/panel line he drags (task super-sag-panel W2, owner 26 Nov: "o diğer pencerenin
 * genişliğini de ayarlayabiliyim"): the width follows the pointer within the chat's 440 and the
 * panel's 300, is stored per Mac only when the drag ends or a key steps it (two slots: Today and
 * a card), a double-click clears it, ←/→ move it 16 px, and a window shrink re-clamps the stored
 * width without writing it (planPage reads it clamped).
 */
import { describe, it, expect } from 'vitest';
import { PANEL_KEYS, PANEL_STEP, dragWidth, readPanelWant, stepWidth, writePanelWant } from '../../dashboard/src/components/sleepy/super/panelWidthStore.js';
import { PAGE, planPage } from '../../dashboard/src/components/sleepy/super/superPage.js';

const memory = () => {
  const m = new Map<string, string>();
  let writes = 0;
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { writes++; m.set(k, v); },
    removeItem: (k: string) => { writes++; m.delete(k); },
    writes: () => writes,
    raw: m,
  };
};

describe('the divider', () => {
  it('a drag clamps to the chat\'s 440 and the panel\'s 300', () => {
    // A 1440 px page whose right edge is at 1440.
    expect(dragWidth(1440, 1440, 1000)).toBe(440);
    expect(dragWidth(1440, 1440, 1300)).toBe(300);
    expect(dragWidth(1440, 1440, 100)).toBe(1440 - PAGE.CHAT_MIN);
  });

  it('stores on release only: a drag that moves writes nothing until it is written', () => {
    const s = memory();
    // Moving: the surface keeps the width in state; only release calls writePanelWant.
    dragWidth(1440, 1440, 900); dragWidth(1440, 1440, 880);
    expect(s.writes()).toBe(0);
    writePanelWant('today', 520, s);
    expect(s.raw.get(PANEL_KEYS.today)).toBe('520');
    expect(readPanelWant(s)).toEqual({ today: 520 });
  });

  it('two slots: Today and a card', () => {
    const s = memory();
    writePanelWant('today', 400, s);
    writePanelWant('card', 860, s);
    expect(readPanelWant(s)).toEqual({ today: 400, card: 860 });
  });

  it('a double-click clears the slot: the default is back', () => {
    const s = memory();
    writePanelWant('card', 860, s);
    writePanelWant('card', null, s);
    expect(readPanelWant(s)).toEqual({});
  });

  it('←/→ step 16 px, clamped; another key does nothing', () => {
    expect(PANEL_STEP).toBe(16);
    expect(stepWidth(1440, 400, 'ArrowLeft')).toBe(416);
    expect(stepWidth(1440, 400, 'ArrowRight')).toBe(384);
    expect(stepWidth(1440, 300, 'ArrowRight')).toBe(300);
    expect(stepWidth(1440, 1000, 'ArrowLeft')).toBe(1000);
    expect(stepWidth(1440, 400, 'Enter')).toBeNull();
  });

  it('only integers are read; anything else is the default', () => {
    const s = memory();
    s.raw.set(PANEL_KEYS.today, '12.5');
    s.raw.set(PANEL_KEYS.card, 'wide');
    expect(readPanelWant(s)).toEqual({});
    s.raw.set(PANEL_KEYS.today, '0');
    expect(readPanelWant(s)).toEqual({});
  });

  it('a window shrink re-clamps without writing: the stored width comes back when it grows', () => {
    const s = memory();
    writePanelWant('card', 900, s);
    const before = s.writes();
    const want = readPanelWant(s);
    const narrow = planPage([{ id: 'a', kind: 'task', place: 'float', shape: 'square' } as never], { mode: 'half', card: 'a' }, { width: 1000, height: 800 }, { panelWant: want });
    expect(narrow.page.rect.width).toBe(1000 - PAGE.CHAT_MIN);
    const wide = planPage([{ id: 'a', kind: 'task', place: 'float', shape: 'square' } as never], { mode: 'half', card: 'a' }, { width: 1600, height: 800 }, { panelWant: readPanelWant(s) });
    expect(wide.page.rect.width).toBe(900);
    expect(s.writes()).toBe(before);
  });

  it('no divider below 720 px: the one-column form has none (planPage switch)', () => {
    expect(planPage([], { mode: 'float' }, { width: 700, height: 800 }).page.switch).toBe(true);
    expect(planPage([], { mode: 'float' }, { width: 720, height: 800 }).page.switch).toBe(false);
  });
});
