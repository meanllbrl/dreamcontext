/**
 * The local new shell's page tabs (tek-kenar C7, knowledge-jakob): Chat, Tasks, Insights, Whiteboards, Apps, Knowledge, More;
 * More = Roadmap, Hypotheses, Map, then Council, Core, Sleep, Stats; Settings at the
 * sidebar's foot. Every classic page reachable exactly once; at ≤900 Insights and Apps join More.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../dashboard/src/hooks/useAppsWaiting.js', () => ({ useAppsWaiting: () => 0, APPS_WAITING_KEY: 'apps-waiting' }));
vi.mock('../../dashboard/src/components/sleepy/AgentSurface.js', () => ({ PROJECT_ROLLUP_EVENT: 'dc-project-rollup' }));
const { TAB_PAGES, TAB_MORE, RAIL_FOOT, tabsModel, litTab, tabShortcutHint, tabShortcutTarget } = await import('../../dashboard/src/components/layout/newshell/railModel.js');
const { NAV_GROUPS } = await import('../../dashboard/src/components/layout/Sidebar.js');

const classic = (): string[] => {
  const s = new Set<string>(['stats']);
  for (const g of NAV_GROUPS) for (const i of g.items as any[]) if (!('launch' in i)) s.add(i.page);
  return [...s].sort();
};

describe('page tabs', () => {
  it('are Chat, Tasks, Insights, Whiteboards, Studio, Apps, Knowledge, then More', () => {
    expect(TAB_PAGES).toEqual(['chat', 'tasks', 'lab', 'whiteboards', 'design', 'apps', 'knowledge']);
    expect(TAB_MORE.slice(0, 3)).toEqual(['roadmap', 'hypotheses', 'brain']);
    expect(TAB_MORE).not.toContain('knowledge');
    expect(RAIL_FOOT).toBe('settings');
  });

  it.each([false, true])('every classic page is reachable exactly once (narrow=%s)', (narrow) => {
    const { tabs, more } = tabsModel(narrow);
    const reach = [...tabs.filter((t: string) => t !== 'chat'), ...more, RAIL_FOOT];
    expect(new Set(reach).size).toBe(reach.length);
    expect([...reach].sort()).toEqual(classic());
  });

  it('at 900 and below Insights, Studio and Apps move into More', () => {
    const { tabs, more } = tabsModel(true);
    expect(tabs).toEqual(['chat', 'tasks', 'whiteboards', 'knowledge']);
    expect(more.slice(0, 3)).toEqual(['lab', 'design', 'apps']);
  });

  it('at a phone width (480 and below) Whiteboards and Knowledge move into More too, every page still reachable once', () => {
    const { tabs, more } = tabsModel(true, true);
    expect(tabs).toEqual(['chat', 'tasks']);
    expect(more.slice(0, 5)).toEqual(['lab', 'whiteboards', 'design', 'apps', 'knowledge']);
    const reach = [...tabs.filter((t: string) => t !== 'chat'), ...more, RAIL_FOOT];
    expect(new Set(reach).size).toBe(reach.length);
    expect([...reach].sort()).toEqual(classic());
    expect(litTab('whiteboards', false, true, true)).toBe('more');
    expect(litTab('whiteboards', false, true, false)).toBe('whiteboards');
  });

  it('lights Chat while chat is open, the page tab, or More for a More page', () => {
    expect(litTab('tasks', true, false)).toBe('chat');
    expect(litTab('whiteboards', false, false)).toBe('whiteboards');
    expect(litTab('roadmap', false, false)).toBe('more');
    expect(litTab('lab', false, true)).toBe('more');
    expect(litTab('lab', false, false)).toBe('lab');
  });

  it('⌘1-9 open the Nth visible tab, on the physical digit key, More excluded', () => {
    const chord = (code: string, o: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
      ({ code, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...o });
    const { tabs } = tabsModel(false);
    expect(tabShortcutTarget(chord('Digit1'), tabs)).toBe('chat');
    expect(tabShortcutTarget(chord('Digit2'), tabs)).toBe('tasks');
    expect(tabShortcutTarget(chord('Digit4'), tabs)).toBe('whiteboards');
    expect(tabShortcutTarget(chord('Digit5'), tabs)).toBe('design');
    expect(tabShortcutTarget(chord('Digit6'), tabs)).toBe('apps');
    expect(tabShortcutTarget(chord('Digit7'), tabs)).toBe('knowledge');
    expect(tabShortcutTarget(chord('Digit8'), tabs)).toBeNull();
    // At ≤900 Insights and Apps fold into More: Knowledge is ⌘4.
    expect(tabShortcutTarget(chord('Digit4'), tabsModel(true).tabs)).toBe('knowledge');
    expect(tabShortcutTarget(chord('Digit2', { metaKey: false, ctrlKey: true }), tabs)).toBe('tasks');
    // The numbers follow what the bar shows: without Chat, ⌘1 is Tasks.
    expect(tabShortcutTarget(chord('Digit1'), tabs.filter((t) => t !== 'chat'))).toBe('tasks');
    // ⌥⌘N is the project jump; ⇧⌘N and a bare digit are not ours.
    expect(tabShortcutTarget(chord('Digit1', { altKey: true }), tabs)).toBeNull();
    expect(tabShortcutTarget(chord('Digit1', { shiftKey: true }), tabs)).toBeNull();
    expect(tabShortcutTarget(chord('Digit1', { metaKey: false }), tabs)).toBeNull();
    expect(tabShortcutTarget(chord('KeyA'), tabs)).toBeNull();
  });

  it('the tooltip hint is ⌘N on a Mac and Ctrl+N elsewhere', () => {
    expect(tabShortcutHint(1, true)).toBe('⌘2');
    expect(tabShortcutHint(1, false)).toBe('Ctrl+2');
    expect(tabShortcutHint(-1, true)).toBeNull();
    expect(tabShortcutHint(9, true)).toBeNull();
  });
});
