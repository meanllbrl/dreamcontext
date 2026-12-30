/**
 * One chat per window (owner, 2026-12-26): the drawer's rows are the tabs. Whatever stacks a chat
 * behind another gives it a window of its own; none is lost. Side by side is opened on purpose and
 * shows ONE right panel.
 */
import { describe, expect, it } from 'vitest';
import {
  adoptTabs, besideParked, neighbourOf, parkedHomes, reuseWindow, standAloneParked, initialWindows, oneChatPerPane, openBeside, ownerWindowName, panelOwner, restoreWindows, savePlacement, standAlone, kinKey, leavesOnJoin, type WinPane, type WindowsState,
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

describe('windows that are not on screen', () => {
  const win = (id: string, names: string[], kin?: string) => ({ id, name: id, panes: names.map((n, i) => ({ id: `${id}-${i}`, tabs: [`c-${n}`], active: `c-${n}` })), activePaneId: names.length ? `${id}-0` : '', ...(kin ? { kin } : {}) });
  const parked = (): WindowsState => ({ activeId: 'x', list: [win('x', []), win('w1', ['a']), win('w2', ['b'], 'w1')] });
  it('an agent in the background brings its chat beside itself there; the screen does not move', () => {
    const r = besideParked(parked(), 'w1', 'c-b', mint())!;
    expect(r.activeId).toBe('x');
    expect(r.list.map((w) => [w.id, w.panes.map((p) => p.tabs)])).toEqual([['x', []], ['w1', [['c-a'], ['c-b']]]]);
    // the owner's own chat (on screen, so in no parked window) is never taken
    expect(besideParked(parked(), 'w1', 'c-d', mint())).toBeNull();
    const out = standAloneParked(r, 'c-b', 'Window {n}', mint(), 5)!;
    expect(out.list.map((w) => w.panes.map((p) => p.tabs))).toEqual([[], [['c-a']], [['c-b']]]);
    expect(kinKey(out, out.list[2].id)).toBe('w1');
    expect([...parkedHomes(out).keys()].sort()).toEqual(['c-a', 'c-b']);
    expect(standAloneParked(out, 'c-b', 'Window {n}', mint())).toBeNull();
  });
  it('undoing a split on screen: the chat he is in stays, whichever one was named', () => {
    const panes = [pane('p', ['a']), pane('q', ['b'])];
    expect(leavesOnJoin(panes, 'p', 's-a', 's-b')).toBe('s-b');
    expect(leavesOnJoin(panes, 'p', 's-b', 's-a')).toBe('s-b');
  });
  it('a reused window is no kin of the chats that came out of it', () => {
    const s = parked();
    for (const id of ['w1', 'w2']) {
      const r = reuseWindow(s, id, 'Window {n}', 7);
      expect(kinKey(r, 'w1')).not.toBe(kinKey(r, 'w2'));
      expect(kinKey(r, id)).toMatch(/^[a-z0-9-]{1,24}$/);
    }
  });
  it('a window left empty (a terminal\'s, after a restart) never comes up over chats that are there', () => {
    const s: WindowsState = { activeId: 'a', list: [win('a', []), win('empty', []), win('b', ['b'])] };
    const holds = (id: string) => id !== 'empty';
    expect(neighbourOf(s, 'a', holds)).toBe('b');
    expect(neighbourOf(s, 'b', holds)).toBe('a');
    expect(neighbourOf(s, 'a', () => false)).toBe('empty');
    // The terminal had the focus when the app closed: its pane matches no saved chat.
    const r = restoreWindows([{ id: 'empty', name: 'Terminal' }, { id: 'b', name: 'B' }], [{ ...T('b'), window: 'b', pane: 1 }], 0, mint());
    expect(r.state.activeId).toBe('b');
    expect(r.live).toHaveLength(1);
  });
  it('the kinship survives a relaunch', () => {
    const r = rule(initialWindows(), [pane('p', ['a', 'b'], 'b')])!;
    const sp = savePlacement(r.state, r, tabs.slice(0, 2));
    const back = restoreWindows(sp.windows, tabs.slice(0, 2).map((t) => ({ ...t, ...sp.placement.get(t.id)! })), sp.activePane, mint());
    expect(new Set(back.state.list.map((w) => kinKey(back.state, w.id))).size).toBe(1);
  });
  it('chats another app window opened get their own windows, off screen', () => {
    const state: WindowsState = { activeId: 'main', list: [{ id: 'main', name: 'Chat', panes: [], activePaneId: '' }] };
    const saved = [{ id: 'main', name: 'Chat' }, { id: 'w2', name: 'Window 2' }, { id: 'w3', name: 'Window 3', kin: 'w2' }];
    const r = adoptTabs(state, saved, [{ ...T('b'), window: 'w2', pane: 1 }, { ...T('c'), window: 'w3', pane: 2 }, { ...T('d'), window: 'main', pane: 0 }], 'Window {n}', mint(), 9);
    expect(r.activeId).toBe('main');
    expect(r.list.find((w) => w.id === 'main')!.panes).toEqual([]);
    expect(r.list.filter((w) => w.id !== 'main').map((w) => w.panes.map((p) => p.tabs)).sort()).toEqual([[['c-b']], [['c-c']], [['c-d']]]);
    expect(kinKey(r, 'w3')).toBe('w2');
    expect(adoptTabs(state, saved, [], 'Window {n}', mint())).toBe(state);
    // Nothing on screen (Mac mode's Return): each is back in the very window it was saved in.
    const bare = adoptTabs({ ...state, activeId: '' }, saved, [{ ...T('d'), window: 'main', pane: 0 }, { ...T('b'), window: 'w2', pane: 1 }], 'Window {n}', mint());
    expect(bare.list.map((w) => [w.id, w.panes.map((p) => p.tabs)])).toEqual([['main', [['c-d']]], ['w2', [['c-b']]]]);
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
  it('join undoes a split, and never stacks a chat of another window', async () => {
    const tab = (n: string) => ({ sid: `s-${n}`, tab: `c-${n}`, title: n, kind: 'chat', busy: false, asking: false, dormant: false });
    const calls: string[] = [];
    const deps = (beside: boolean) => ({
      self: 's-a', panes: [{ id: 'p', tabs: ['s-a'], active: 's-a' }], kinPanes: [{ id: 'q', tabs: ['s-b'], active: 's-b' }], activePaneId: 'p', tabs: [tab('a'), tab('b')],
      apart: () => !beside, sideBySide: () => beside, join: (s: string) => calls.push(s),
    }) as unknown as WindowVerbDeps;
    expect(await runWindowVerb(deps(false), 'join', { tab: 'c-b', into: 'c-a' })).toMatchObject({ ok: true, result: { unchanged: expect.any(String) } });
    expect(calls).toEqual([]);
    expect(await runWindowVerb(deps(true), 'join', { tab: 'c-b', into: 'c-a' })).toMatchObject({ ok: true, result: { placed: 'own window' } });
    expect(calls).toEqual(['s-b']);
  });
});
