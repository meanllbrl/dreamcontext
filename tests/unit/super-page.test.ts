/**
 * The Super screen as a page (Yön 2, owner 25 Nov): the chat is the page, Today is one column on
 * its right, and a presented card, a page side by side or an opened job takes that column as a
 * wider tab panel. A running job's ring and grey line come from its own to-do list.
 */
import { describe, expect, it } from 'vitest';
import { PAGE, openCard, panelWidth, planPage } from '../../dashboard/src/components/sleepy/super/superPage.js';
import { jobProgress, todosOf } from '../../dashboard/src/components/sleepy/super/jobSteps.js';
import type { StageItem } from '../../dashboard/src/components/sleepy/super/superLayout.js';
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
    expect(p.page.tabs).toBeUndefined();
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
