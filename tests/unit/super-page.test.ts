/**
 * The Super screen as a page (Yön 2, owner 25 Nov): the chat is the page, Today is one column on
 * its right, and a presented card, a page side by side or an opened job takes that column as a
 * wider tab panel. A running job's ring and grey line come from its own to-do list.
 */
import { describe, expect, it } from 'vitest';
import { PAGE, openCard, panelBounds, panelWidth, planPage } from '../../dashboard/src/components/sleepy/super/superPage.js';
import { jobProgress, todosOf } from '../../dashboard/src/components/sleepy/super/jobSteps.js';
import { stageItems, type StageItem } from '../../dashboard/src/components/sleepy/super/superLayout.js';
import type { SuperContainer, SuperGroup } from '../../dashboard/src/lib/superTypes.js';
import type { ChatItem } from '../../dashboard/src/components/sleepy/chatSession.js';

const card = (id: string): StageItem => ({ id, kind: 'task', place: 'float', shape: 'square' } as StageItem);
const S = { width: 1208, height: 840 };

describe('planPage', () => {
  it('floating: the chat takes the page beside Today, every card waits in Others', () => {
    const p = planPage([card('a'), card('b')], { mode: 'float' }, S);
    expect(p.page.rect).toEqual({ x: S.width - PAGE.TODAY, y: 0, width: PAGE.TODAY, height: S.height });
    expect(p.centre).toEqual({ x: 0, y: 0, width: S.width - PAGE.TODAY, height: S.height });
    expect(p.others).toEqual(['a', 'b']);
    expect(p.page.open).toBeNull();
    // The tab row carries Today's actions (D2): it is there with only Today open.
    expect(p.page.tabs).toEqual({ x: S.width - PAGE.TODAY, y: 0, width: PAGE.TODAY, height: PAGE.TABS });
    expect(p.othersInHead).toBe(true);
  });

  it('presenting: the panel widens, the first card is shown under the tabs, the rest wait behind theirs', () => {
    const p = planPage([card('a'), card('b'), card('c')], { mode: 'present', cards: ['b', 'c'] }, S);
    const w = panelWidth(S.width, true);
    expect(w).toBeGreaterThan(PAGE.TODAY);
    expect(p.centre.width + w).toBe(S.width);
    expect(p.centre.width).toBeGreaterThanOrEqual(PAGE.CHAT_MIN);
    expect(p.cards.b.where).toBe('present');
    expect(p.cards.b.rect).toEqual({ x: S.width - w, y: PAGE.TABS, width: w, height: S.height - PAGE.TABS });
    expect(p.cards.c.where).toBe('tab');
    expect(p.cards.a.where).toBe('others');
    expect(p.page.ids).toEqual(['b', 'c']);
  });

  it('the Today tab while presenting: the cards keep their tabs, the column is Today again', () => {
    const p = planPage([card('a')], { mode: 'present', cards: ['a'] }, S, { tab: 'today' });
    expect(p.page.open).toBeNull();
    expect(p.cards.a.where).toBe('tab');
    expect(p.page.tabs).toBeDefined();
    expect(p.page.rect.width).toBe(PAGE.TODAY);
  });

  it('a page side by side (a job opened from its row) is shown the same way', () => {
    const p = planPage([card('job')], { mode: 'half', card: 'job' }, S);
    expect(p.cards.job.where).toBe('present');
  });

  it('a window under the switch width is one column: chat or panel, never both', () => {
    const small = { width: 390, height: 800 };
    const chat = planPage([card('a')], { mode: 'present', cards: ['a'] }, small, { side: 'chat' });
    expect(chat.centre.width).toBe(390);
    expect(chat.page.rect.width).toBe(0);
    expect(chat.cards.a.where).toBe('tab');
    const panel = planPage([card('a')], { mode: 'present', cards: ['a'] }, small, { side: 'panel' });
    expect(panel.centre.width).toBe(0);
    expect(panel.cards.a.where).toBe('present');
    expect(panel.page.switch).toBe(true);
    // The "Chat · Today" switch sits above both sides: nothing is planned under it.
    expect(chat.centre.y).toBe(PAGE.SWITCH);
    expect(chat.centre.height).toBe(800 - PAGE.SWITCH);
    expect(panel.cards.a.rect.y).toBe(PAGE.SWITCH + PAGE.TABS);
  });

  it('the tab row is in every page form; only the phone\'s full page goes without (D2)', () => {
    const small = { width: 390, height: 800 };
    // One column, only Today: the switch, then the tab row, then the agenda.
    const today = planPage([], { mode: 'float' }, small, { side: 'panel' });
    expect(today.page.tabs).toEqual({ x: 0, y: PAGE.SWITCH, width: 390, height: PAGE.TABS });
    const chat = planPage([], { mode: 'float' }, small, { side: 'chat' });
    expect(chat.page.tabs).toBeDefined();
    const wide = planPage([card('a')], { mode: 'float' }, { width: 1000, height: 800 });
    expect(wide.page.tabs?.width).toBe(PAGE.TODAY_TIGHT);
    const full = planPage([card('a'), card('b')], { mode: 'present', cards: ['a', 'b'] }, small, { side: 'panel', tabs: { cards: ['a', 'b'], show: ['a'], present: { count: 2 } } });
    expect(full.page.full).toBe(true);
    expect(full.page.tabs).toBeUndefined();
  });

  it('a card in the panel is hosted bare: chrome panel on the shown card only (C13)', () => {
    const p = planPage([card('a'), card('b'), card('c')], { mode: 'present', cards: ['b', 'c'] }, S, { tabs: { cards: ['b', 'c'], show: ['b'] } });
    expect(p.cards.b.chrome).toBe('panel');
    expect(p.cards.c.chrome).toBeUndefined();
    expect(p.cards.a.chrome).toBeUndefined();
  });

  it('a presentation\'s bar only with 2+ pictures or on the phone\'s full page (D15)', () => {
    const one = planPage([card('a')], { mode: 'present', cards: ['a'] }, S, { tabs: { cards: ['a'], show: ['a'], present: { count: 1 } } });
    expect(one.page.bar).toBeUndefined();
    expect(one.cards.a.rect.y).toBe(PAGE.TABS + PAGE.PAD);
    const two = planPage([card('a'), card('b')], { mode: 'present', cards: ['a', 'b'] }, S, { tabs: { cards: ['a', 'b'], show: ['a'], present: { count: 2 } } });
    expect(two.page.bar?.y).toBe(PAGE.TABS);
    const phone = planPage([card('a')], { mode: 'present', cards: ['a'] }, { width: 390, height: 800 }, { side: 'panel', tabs: { cards: ['a'], show: ['a'], present: { count: 1 } } });
    expect(phone.page.full).toBe(true);
    expect(phone.page.bar?.y).toBe(0);
  });

  it('a card body at 390 sits under the switch AND the tab row (bodyY +48 on purpose)', () => {
    const p = planPage([card('job')], { mode: 'half', card: 'job' }, { width: 390, height: 800 }, { side: 'panel', tabs: { cards: ['job'], show: ['job'] } });
    expect(p.cards.job.rect.y).toBe(PAGE.SWITCH + PAGE.TABS);
  });

  it('panelWidth with a dragged width: clamped to the chat\'s 440 and the panel\'s 300 (C15)', () => {
    expect(panelWidth(1440, false, 500)).toBe(500);
    expect(panelWidth(1440, false, 100)).toBe(300);
    expect(panelWidth(1440, true, 5000)).toBe(1440 - PAGE.CHAT_MIN);
    // 720-740: the chat's bound wins over the panel's floor.
    expect(panelWidth(730, false, 500)).toBe(730 - PAGE.CHAT_MIN);
    expect(panelWidth(730, false, 100)).toBe(730 - PAGE.CHAT_MIN);
    expect(panelBounds(730)).toEqual({ min: 290, max: 290 });
    // An invalid width is ignored: the default stands.
    expect(panelWidth(1440, false, Number.NaN)).toBe(PAGE.TODAY);
    expect(panelWidth(1440, false, -20)).toBe(PAGE.TODAY);
    expect(panelWidth(1440, true, 0)).toBe(panelWidth(1440, true));
    // The plan reads the slot of what it shows.
    const today = planPage([card('a')], { mode: 'float' }, { width: 1440, height: 800 }, { panelWant: { today: 420, card: 900 } });
    expect(today.page.rect.width).toBe(420);
    const shown = planPage([card('a')], { mode: 'half', card: 'a' }, { width: 1440, height: 800 }, { panelWant: { today: 420, card: 900 } });
    expect(shown.page.rect.width).toBe(900);
    // A window shrink re-clamps the stored width.
    const narrow = planPage([card('a')], { mode: 'half', card: 'a' }, { width: 1000, height: 800 }, { panelWant: { card: 900 } });
    expect(narrow.page.rect.width).toBe(1000 - PAGE.CHAT_MIN);
  });

  it('a tight window keeps the chat its minimum beside a card', () => {
    expect(panelWidth(900, true)).toBe(900 - PAGE.CHAT_MIN);
    expect(panelWidth(900, false)).toBe(PAGE.TODAY_TIGHT);
  });

  it('openCard: his tab, then the selection, then the first; a gone card falls back', () => {
    expect(openCard(['a', 'b'], { tab: 'b' })).toBe('b');
    expect(openCard(['a', 'b'], { tab: 'x', selected: 'b' })).toBe('b');
    expect(openCard(['a', 'b'], {})).toBe('a');
    expect(openCard([], {})).toBeNull();
  });

  // Owner 12 Dec recording: a job's tab was selected while the panel drew Today's list under it,
  // because the job's card sat in the server's Running group and the stage's items skip a
  // grouped card. The tab and the body come from the same card: the card the window shows is
  // drawn even inside its group, so the panel opens on it.
  it('a job tab whose card sits in a group shows that card, never Today under its tab', () => {
    const chat = (id: string) => ({ id, kind: 'chat', ref: `s-${id}`, shape: 'tall', place: 'float' }) as SuperContainer;
    const containers = [chat('a'), chat('b'), chat('c')];
    const groups = [{ id: 'grp-running-x', name: 'Running', cards: ['a', 'c'], place: 'float' }] as SuperGroup[];
    const tabs = { cards: ['a', 'b'], show: ['a'] };
    // Before: the grouped card is not an item, so nothing is open and the body is Today.
    const before = planPage(stageItems(containers, groups, { mode: 'float' }), { mode: 'float' }, S, { tabs });
    expect(before.page.open).toBeNull();
    // The window's shown tab is drawn: the panel opens on it, the group keeps its other card.
    const items = stageItems(containers, groups, { mode: 'float' }, undefined, undefined, undefined, tabs.show);
    const p = planPage(items, { mode: 'float' }, S, { tabs });
    expect(p.page.open).toBe('a');
    expect(p.cards.a.where).toBe('present');
    expect(p.cards.b.where).toBe('tab');
    expect(items.some((i) => i.id === 'grp-running-x')).toBe(true);
    // Not shown any more: the card is back inside its group only.
    expect(stageItems(containers, groups, { mode: 'float' }, undefined, undefined, undefined, []).some((i) => i.id === 'a')).toBe(false);
  });
});

const tool = (name: string, input: unknown, status: 'running' | 'done' = 'done'): ChatItem =>
  ({ kind: 'tool', id: Math.random().toString(36), toolUseId: 'x', name, input, status, startedAt: 0 });
const text = (t: string): ChatItem => ({ kind: 'text', id: 't', index: 0, text: t, done: true, ts: 0 });

describe('jobProgress', () => {
  const todos = {
    todos: [
      { content: 'Kupon alanını çiz', activeForm: 'Kupon alanını çiziyor', status: 'completed' },
      { content: 'Doğrulama kurallarını yaz', status: 'completed' },
      { content: 'Testleri koş', activeForm: 'Testler koşuyor', status: 'in_progress' },
      { content: 'İndirimi fişe yansıt', status: 'pending' },
    ],
  };

  it('the ring fills as its own list does and the line is the step in hand', () => {
    const p = jobProgress([tool('TodoWrite', todos)]);
    expect(p.progress).toBe(0.5);
    expect(p.now).toBe('Testler koşuyor');
    expect(p.steps.map((s) => s.state)).toEqual(['done', 'done', 'now', 'next']);
  });

  it('the latest list wins', () => {
    const later = { todos: todos.todos.map((t) => ({ ...t, status: 'completed' })) };
    expect(jobProgress([tool('TodoWrite', todos), tool('TodoWrite', later)]).progress).toBe(1);
  });

  it('no list: no fill, and the line is what its tools do', () => {
    const p = jobProgress([text('Bakıyorum.'), tool('Read', { file_path: '/a/b.ts' }, 'running')]);
    expect(p.progress).toBeNull();
    expect(p.steps).toEqual([]);
    expect(p.now).not.toBe('');
  });

  it('a generic tool phrase is never the line: the list step in hand wins (D13)', () => {
    const p = jobProgress([tool('TodoWrite', todos), tool('Bash', { command: 'npx vitest run' }, 'running')]);
    expect(p.now).toBe('Testler koşuyor');
    expect(p.now).not.toMatch(/Running a command/);
    expect(p.step).toEqual({ n: 3, of: 4 });
  });

  it('a running step that says what it does is the line', () => {
    const p = jobProgress([tool('TodoWrite', todos), tool('Bash', { command: 'npx vitest run', description: 'Run the coupon tests' }, 'running')]);
    expect(p.now).not.toBe('Testler koşuyor');
    expect(p.now).not.toMatch(/Running a command/);
  });

  it('no list and only generic steps: no line, no step count', () => {
    const p = jobProgress([tool('Bash', { command: 'ls -la' }, 'running')]);
    expect(p.now).toBe('');
    expect(p.step).toBeNull();
  });

  it('a list with nothing readable is no list', () => {
    expect(todosOf({ todos: [{ content: '  ' }] })).toBeNull();
    expect(todosOf(null)).toBeNull();
  });
});
