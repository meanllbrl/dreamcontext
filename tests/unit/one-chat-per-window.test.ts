/**
 * One chat per window (owner, 2026-12-26): the drawer's rows are the tabs. Whatever stacks a chat
 * behind another gives it a window of its own; none is lost. Side by side is opened on purpose and
 * shows ONE right panel.
 */
import { describe, expect, it } from 'vitest';
import {
  initialWindows, oneChatPerPane, openBeside, ownerWindowName, panelOwner, restoreWindows, savePlacement, standAlone, kinKey, type WinPane, type WindowsState,
} from '../../dashboard/src/components/sleepy/chatWindows.js';
import { buildDrawerRows } from '../../dashboard/src/components/layout/newshell/drawerModel.js';
import { runWindowVerb, windowState, type WindowVerbDeps } from '../../dashboard/src/components/sleepy/windowVerbs.js';

const T = (n: string) => ({ id: `s-${n}`, claudeId: `c-${n}` });
const tabs = ['a', 'b', 'c', 'd', 'kid'].map(T);
const owned = (k: string) => k !== 'c-kid';
const mint = () => { let n = 0; return () => `np${++n}`; };
const pane = (id: string, names: string[], active = names[0]): WinPane => ({ id, tabs: names.map((n) => `s-${n}`), active: `s-${active}` });
const rule = (state: WindowsState, panes: WinPane[], activePaneId = panes[0]?.id ?? '') => oneChatPerPane(state, { panes, activePaneId }, tabs, owned, 'Window {n}', mint(), 1000);
const chatsOf = (r: { state: WindowsState; panes: WinPane[] }) => r.state.list.map((w) => (w.id === r.state.activeId ? r.panes.flatMap((p) => p.tabs.map((t) => t.replace('s-', 'c-'))) : w.panes.flatMap((p) => p.tabs)));

describe('one chat per pane', () => {
  it('a stack becomes one window per chat, in order, and the shown chat stays shown', () => {
    const r = rule(initialWindows(), [pane('p', ['a', 'b', 'c'], 'b')])!;
    expect(chatsOf(r)).toEqual([['c-a'], ['c-b'], ['c-c']]);
    expect(r.panes.map((p) => p.active)).toEqual(['s-b']);
    expect(r.state.list[0].id).toBe('main');
    expect(new Set(r.state.list.map((w) => w.id)).size).toBe(3);
    // settled: the rule has nothing more to do
    expect(oneChatPerPane(r.state, r, tabs, owned, 'Window {n}', mint())).toBeNull();
  });
  it('side by side stays side by side; only what is hidden behind moves out', () => {
    const r = rule(initialWindows(), [pane('p', ['a', 'b'], 'b'), pane('q', ['c'])], 'q')!;
    expect(r.panes.map((p) => p.tabs)).toEqual([['s-b'], ['s-c']]);
    expect(r.activePaneId).toBe('q');
    expect(chatsOf(r)).toEqual([['c-b', 'c-c'], ['c-a']]);
  });
  it("a Super's child is no chat of the owner: it stays where it is and moves nobody", () => {
    expect(rule(initialWindows(), [pane('p', ['a', 'kid'])])).toBeNull();
  });
  it('a parked window is unstacked too, and the window on screen does not change', () => {
    const state: WindowsState = { activeId: 'main', list: [{ id: 'main', name: 'Chat', panes: [], activePaneId: '' }, { id: 'w2', name: 'Window 2', panes: [{ id: 'z', tabs: ['c-b', 'c-c'], active: 'c-c' }], activePaneId: 'z' }] };
    const r = rule(state, [pane('p', ['a'])])!;
    expect(r.state.activeId).toBe('main');
    expect(chatsOf(r)).toEqual([['c-a'], ['c-b'], ['c-c']]);
  });
  it('a relaunch brings back the same rows and the same chat on screen', () => {
    const r = rule(initialWindows(), [pane('p', ['a', 'b', 'c'], 'c')])!;
    const sp = savePlacement(r.state, r, tabs.slice(0, 3));
    const back = restoreWindows(sp.windows, tabs.slice(0, 3).map((t) => ({ ...t, ...sp.placement.get(t.id)! })), sp.activePane, mint());
    expect(back.state.list.map((w) => w.id)).toEqual(r.state.list.map((w) => w.id));
    expect(back.live.map((p) => p.tabs)).toEqual([['s-c']]);
  });
});

describe('side by side, on purpose', () => {
  const two = () => rule(initialWindows(), [pane('p', ['a', 'b'], 'a')])!;
  it('Open beside puts the chat right of the shown one and its empty window goes', () => {
    const s = two();
    const r = openBeside(s.state, s, tabs, 'c-b', mint())!;
    expect(r.panes.map((p) => p.tabs)).toEqual([['s-a'], ['s-b']]);
    expect(r.state.list).toHaveLength(1);
    expect(openBeside(r.state, r, tabs, 'c-b', mint())).toBeNull();
    const out = standAlone(r.state, r, tabs, 's-b', 'Window {n}', mint())!;
    expect(chatsOf(out)).toEqual([['c-a'], ['c-b']]);
    expect(standAlone(out.state, out, tabs, 's-a', 'Window {n}', mint())).toBeNull();
  });
  it('one panel: the chat in use, else the one already up', () => {
    const has = (...x: string[]) => (s: string) => x.includes(s);
    expect(panelOwner(['a', 'b'], 'b', 'a', has('a', 'b'))).toBe('b');
    expect(panelOwner(['a', 'b'], 'b', 'a', has('a'))).toBe('a');
    expect(panelOwner(['a', 'b'], 'a', '', has('b'))).toBe('b');
    expect(panelOwner(['a'], 'a', 'z', has())).toBe('a');
  });
});

describe('names and rows', () => {
  it('only a name the owner chose counts', () => {
    expect(['Chat', 'Window 3', 'Pencere 2', 'Marketing'].map(ownerWindowName)).toEqual([null, null, null, 'Marketing']);
  });
  it('the drawer lists every chat by its name; both chats on screen read as selected', () => {
    const info = (kind: string) => ({ kind, label: kind, mood: 'idle' }) as never;
    const chat = (n: string, windowId: string, kind = 'ready') => ({ id: `s-${n}`, paneId: '', title: n, info: info(kind), attention: false, claudeId: `c-${n}`, altClaudeId: `c-${n}`, windowId });
    const w = (id: string) => ({ id, name: id, working: 0, asking: 0, flagged: 0, other: 1, tabs: 1 });
    const [row] = buildDrawerRows({
      projects: [{ name: 'acme', logo: false, logoStamp: null, mounted: true, asleep: false, otherWindow: false, rollup: null }],
      activeVault: 'acme', expanded: ['acme'], fanout: {},
      facts: { acme: { superSelected: false, chatOpen: true, team: [], windows: [w('w1'), w('w2')], activeWindowId: 'w1', chats: [chat('Pricing', 'w1'), chat('Funnel', 'w2', 'asking'), chat('Plan', 'w1')] } },
    } as never);
    const rows = row.children.flatMap((c) => (c.kind === 'window' ? [[c.name, c.selected, c.asking, !!c.beside]] : []));
    expect(rows).toEqual([['Pricing', true, 0, true], ['Plan', true, 0, true], ['Funnel', false, 1, false]]);
  });
});

describe("an agent's window verbs", () => {
  it('still reach the chat it opened, now in its own window', async () => {
    const r = rule(initialWindows(), [pane('p', ['a', 'b'], 'b')])!;
    expect(new Set(r.state.list.map((w) => kinKey(r.state, w.id))).size).toBe(1);
    const calls: string[] = [];
    const tab = (n: string) => ({ sid: `s-${n}`, tab: `c-${n}`, title: n, kind: 'chat', busy: false, asking: false, dormant: false });
    const deps = {
      self: 's-a', panes: [{ id: 'p', tabs: ['s-a'], active: 's-a' }], kinPanes: [{ id: 'q', tabs: ['s-b'], active: 's-b' }], apart: (s: string) => s === 's-b', activePaneId: 'p', tabs: [tab('a'), tab('b')],
      split: (s: string) => calls.push(`split ${s}`), focus: (s: string, p: string) => calls.push(`focus ${s} ${p}`),
    } as unknown as WindowVerbDeps;
    expect((windowState(deps).panes as { ownWindow?: true }[]).map((p) => !!p.ownWindow)).toEqual([false, true]);
    await runWindowVerb(deps, 'split', { tab: 'c-b' });
    await runWindowVerb(deps, 'focus', { tab: 'c-b' });
    expect(calls).toEqual(['split s-b', 'focus s-b q']);
  });
});
