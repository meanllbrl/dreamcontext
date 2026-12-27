/**
 * The agenda's pure model (task ajanda-gunluk, plan C3, C4, C8) and the render rule that no row
 * draws an action `rowActions` did not return:
 *  - groups by who acts next, every Waiting row kind kept; his open lines in Added by you; lines
 *    an open line opened before today stays in its own group with its day (owner 26 Nov); lines
 *    finished on an earlier day, still on the pad, in "From earlier days", last;
 *  - newest update first in each group (a job's newer state lifts its line), untimed rows below;
 *    the order holds while the pointer is over the list;
 *  - today's Done merge: route only, both, push only, each once, the push winning;
 *  - a past day's two lists; "X of Y done";
 *  - rowActions row by row (live open, live Done, archived today and earlier, question, owed,
 *    approval, task, sync) and the phone's read-only answer;
 *  - the five-status mirror equals the server's padStatus.
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { padStatus } from '../../src/lib/super/pad.js';
import type { SuperPadItem } from '../../dashboard/src/lib/superTypes.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({}),
  useVaultId: () => ({ vault: 'acme', bus: new EventTarget() }),
  emitInstance: (bus: EventTarget, type: string, detail?: unknown) => { bus.dispatchEvent(new CustomEvent(type, { detail })); },
}));

const G = await import('../../dashboard/src/components/sleepy/super/agendaGroups.js');
const { superNotepad, superUnanswered, padStatusOf, agendaWaitingCount } = await import('../../dashboard/src/components/sleepy/super/superHandover.js');
const { SuperAgenda } = await import('../../dashboard/src/components/sleepy/super/SuperAgenda.js');

const NOW = new Date(2026, 10, 14, 15, 0).getTime();
const at = (h: number, m = 0, day = 14) => new Date(2026, 10, day, h, m).getTime();
const look = { live: () => null, titleFor: (s: string) => `job ${s}`, superTitle: 'Super' };

const pad: SuperPadItem[] = [
  { id: 'n1', section: 'now', text: 'Super running', at: at(10), bornAt: at(9), for: 'c1' },
  { id: 'n2', section: 'now', text: 'Super almost', at: at(11), bornAt: at(9), stage: 'almost' },
  { id: 'n3', section: 'waiting', text: 'Super waits on you', at: at(12), bornAt: at(9) },
  { id: 'n4', section: 'now', text: 'His own line', at: at(13), bornAt: at(13), stage: 'todo', author: 'owner', by: 'owner' },
  { id: 'n5', section: 'waiting', text: 'Left from Friday', at: at(16, 0, 13), bornAt: at(16, 0, 13) },
  { id: 'n6', section: 'done', text: 'Finished today', at: at(14), bornAt: at(9) },
  { id: 'n7', section: 'done', text: 'Finished today, opened Thursday', at: at(9, 30), bornAt: at(10, 0, 12) },
  { id: 'n8', section: 'done', text: 'Finished Friday, still on the pad', at: at(18, 0, 13), bornAt: at(9, 0, 13) },
  { id: 'n9', section: 'now', text: 'Super running since Friday', at: at(17, 0, 13), bornAt: at(17, 0, 13) },
];
const queue = [{ id: 'q1', sessionId: 'S', kind: 'ask', state: 'escalated', ownerText: 'Ship it?', createdAt: at(14, 30) }];
const owed = [{ id: 'o1', kind: 'msg', ref: 'abc', seq: 1, at: at(8), gist: 'Your message about pricing', nudges: 2 }];
const children = { c1: { sessionId: 'c1', brief: 'x', startedAt: 1, rowAt: at(14, 45), mode: 'develop' } };

const input = (extra: Partial<Parameters<typeof G.todayGroups>[0]> = {}) => {
  const state = { queue, pad, owed } as never;
  return {
    notepad: superNotepad(state, look, NOW), unanswered: superUnanswered(state, NOW), pad, children: children as never, now: NOW, ...extra,
  };
};
const keys = (es: { key: string }[]) => es.map((e) => e.key);

describe('groups by who acts next (criterion 3)', () => {
  it('From earlier days comes last, under Done (owner 26 Nov: it sat over the live work)', () => {
    expect([...G.TODAY_GROUPS]).toEqual(['waiting', 'super', 'later', 'mine', 'done', 'earlier']);
  });

  it('every row lands in its group; an open line from an earlier day keeps its group and its day', () => {
    const g = G.todayGroups(input({
      approvals: [{ key: 'agent:turing', kind: 'agent', slug: 'turing', title: 'Turing', memberTitle: 'Turing', member: 'turing', changed: false }] as never,
      taskRows: [{ id: 't1', kind: 'task-review', ref: 'task-a', agent: null, title: 'Review task a', actions: [], createdAt: new Date(at(7)).toISOString() }] as never,
      syncRows: [{ id: 's1', kind: 'brain-sync-paused', ref: '', agent: null, title: 'Sync', actions: [], createdAt: 'not a date' }] as never,
    }));
    // Only a line FINISHED on an earlier day is history; open ones stay where they act.
    // The Super's Waiting line left from Friday is not confirmed today: it sits in Earlier (owner 26 Nov), not in Waiting on you.
    expect(keys(g.earlier)).toEqual(['n:n8', 'n:n5']);
    expect(g.earlier[0].fromDay).toBe('2026-11-13');
    expect(keys(g.super)).toEqual(['n:n1', 'n:n2', 'n:n9']); // n1's job moved at 14:45: it is the newest
    expect(g.super.find((e) => e.key === 'n:n9')?.fromDay).toBe('2026-11-13');
    expect(g.super.find((e) => e.key === 'n:n1')?.fromDay).toBeUndefined();
    expect(g.earlier.find((e) => e.key === 'n:n5')?.fromDay).toBe('2026-11-13');
    expect(keys(g.mine)).toEqual(['n:n4']);
    expect(keys(g.done)).toEqual(['n:n6', 'n:n7']);
    expect(g.done[1].fromDay).toBe('2026-11-12');
    // Waiting: question 14:30, Super's waiting line 12:00, owed 08:00, task 07:00, then the untimed rows.
    expect(keys(g.waiting)).toEqual(['q:q1', 'n:n3', 'o:o1', 't1', 'agent:turing', 's1']);
    expect(g.waiting.map((e) => e.kind)).toEqual(['question', 'line', 'owed', 'task', 'approval', 'sync']);
  });

  it('an earlier day\'s Super Waiting line not confirmed today is never in Waiting on you nor its count (owner 26 Nov)', () => {
    const stalePad: SuperPadItem[] = [
      { id: 'n1', section: 'waiting', text: 'Try the 0.41.24 DMG', at: at(11, 0, 13), bornAt: at(11, 0, 13) },
      { id: 'n2', section: 'waiting', text: 'His own reminder', at: at(11, 0, 13), bornAt: at(11, 0, 13), author: 'owner' },
    ];
    const state = { queue: [], pad: stalePad, owed: [] } as never;
    const notepad = superNotepad(state, look, NOW);
    expect(notepad.unconfirmed.map((r) => r.note)).toEqual(['n1']);
    const g = G.todayGroups({ notepad, unanswered: [], pad: stalePad, now: NOW });
    expect(keys(g.waiting)).toEqual([]);
    expect(keys(g.earlier)).toContain('n:n1');
    expect(g.earlier.find((e) => e.key === 'n:n1')?.fromDay).toBe('2026-11-13');
    expect(G.agendaProgress(g).waiting).toBe(0);
  });

  it('a line the Super kept today (`note keep`: at today, bornAt earlier) is back in Waiting on you, where every count reads it', () => {
    const keptPad: SuperPadItem[] = [{ id: 'n1', section: 'waiting', text: 'Pick the paywall', at: at(9), bornAt: at(11, 0, 13) }];
    const state = { queue: [], pad: keptPad, owed: [] } as never;
    const notepad = superNotepad(state, look, NOW);
    const g = G.todayGroups({ notepad, unanswered: [], pad: keptPad, now: NOW });
    expect(keys(g.waiting)).toEqual(['n:n1']);
    expect(g.waiting[0].fromDay).toBe('2026-11-13');
    expect(keys(g.earlier)).toEqual([]);
    expect(G.agendaProgress(g).waiting).toBe(agendaWaitingCount(state, look, NOW));
  });

  it('a status change (stage only included) moves a line up', () => {
    const moved = pad.map((p) => (p.id === 'n2' ? { ...p, stage: undefined, at: at(14, 50) } : p));
    const state = { queue, pad: moved, owed } as never;
    const g = G.todayGroups({ notepad: superNotepad(state, look, NOW), unanswered: [], pad: moved, children: children as never, now: NOW });
    expect(keys(g.super)).toEqual(['n:n2', 'n:n1', 'n:n9']);
  });

  it('progress counts today and the open leftovers, not what an earlier day finished; questions count in Y', () => {
    const p = G.agendaProgress(G.todayGroups(input()));
    expect(p).toEqual({ done: 2, total: 9, working: 3, waiting: 3 });
  });

  it('no filter, column or small list draws an earlier day\'s finished line as work', () => {
    const g = G.todayGroups(input());
    for (const f of ['waiting', 'onit', 'done'] as const) expect(keys(G.filterEntries(g, f))).not.toContain('n:n8');
    expect(keys(G.filterEntries(g, 'onit'))).toContain('n:n9');
    expect(keys(G.smallEntries(g, 99))).not.toContain('n:n8');
  });

  it('the hover word: Answer on what waits on him, Write on the rest (owner 26 Nov)', () => {
    expect(G.askVerb({ kind: 'question' })).toBe('answer');
    expect(G.askVerb({ kind: 'line', row: { section: 'waiting' } as never })).toBe('answer');
    expect(G.askVerb({ kind: 'line', row: { section: 'now' } as never })).toBe('write');
    expect(G.askVerb({ kind: 'line', row: { section: 'done' } as never })).toBe('write');
    expect(G.askVerb({ kind: 'owed' })).toBe('write');
  });
});

describe('the order holds while the pointer is over the list (C3)', () => {
  it('drawn rows keep their order, a new one goes on top', () => {
    const e = (key: string, t: number) => ({ key, kind: 'line' as const, group: 'super' as const, at: t, live: true });
    const held = ['a', 'b', 'c'];
    expect(keys(G.holdOrder([e('c', 9), e('new', 10), e('a', 1), e('b', 5)], held))).toEqual(['new', 'a', 'b', 'c']);
    expect(keys(G.holdOrder([e('c', 9), e('a', 1)], null))).toEqual(['c', 'a']);
  });
});

describe("today's Done merge (C4)", () => {
  const today = '2026-11-14';
  const live = (id: string, t: number, section: SuperPadItem['section'] = 'done'): SuperPadItem => ({ id, section, text: id, at: t });
  it('only in the route, in both, only in the push: each once, the push winning', () => {
    const merged = G.mergeTodayDone([live('p', at(9)), live('both', at(10))], [live('both', at(8)), live('r', at(7)), live('r', at(7, 30))], today);
    expect(merged.map((m) => [m.item.id, m.live, m.item.at])).toEqual([['p', true, at(9)], ['both', true, at(10)], ['r', false, at(7, 30)]]);
  });
  it('a reopened line is not Done any more, whatever the file says', () => {
    expect(G.mergeTodayDone([live('x', at(11), 'now')], [live('x', at(9))], today)).toEqual([]);
  });
  it('an evicted line of today shows in Done and counts', () => {
    const g = G.todayGroups(input({ routeDone: [{ id: 'n99', section: 'done', text: 'Evicted', at: at(12) }] }));
    expect(g.done.find((e) => e.key === 'n:n99')?.live).toBe(false);
    expect(G.agendaProgress(g).done).toBe(3);
  });
});

describe('a past day (C4)', () => {
  it('Done that day from the route (archived unless live), started that day and still open from the pad', () => {
    const d = G.dayGroups('2026-11-13', pad, [
      { id: 'old', section: 'done', text: 'closed Friday', at: at(10, 0, 13), bornAt: at(10, 0, 11) },
    ]);
    expect(d.dayDone.map((e) => [e.key, e.live, e.fromDay])).toEqual([['n:old', false, '2026-11-11']]);
    expect(keys(d.dayOpen)).toEqual(['n:n9', 'n:n5']);
  });
});

describe('rowActions (C8): the one source of what a row may do', () => {
  const ent = (kind: string, live: boolean, row: Record<string, unknown> = {}) => ({ kind, live, row } as never);
  it('row by row', () => {
    expect(G.rowActions(ent('line', true, { section: 'now', status: 'in-progress' }))).toEqual({ mark: 'status', menu: true, press: 'detail', hover: ['ask'], detail: 'full', remove: false });
    expect(G.rowActions(ent('line', true, { section: 'now', author: 'owner' })).remove).toBe(true);
    expect(G.rowActions(ent('line', true, { section: 'done', author: 'owner' }))).toEqual({ mark: 'status', menu: true, press: 'detail', hover: ['ask'], detail: 'full', remove: false });
    // An archived line, today's or a past day's: check, Ask, read-only detail, never the menu.
    expect(G.rowActions(ent('line', false, { section: 'done' }))).toEqual({ mark: 'check', menu: false, press: 'detail', hover: ['ask'], detail: 'readonly', remove: false });
    expect(G.rowActions(ent('question', false))).toEqual({ mark: 'icon', menu: false, press: 'legacy', hover: ['ask'], detail: 'none', remove: false });
    expect(G.rowActions(ent('owed', false)).hover).toEqual(['notNeeded', 'ask']);
    for (const k of ['approval', 'task', 'sync']) {
      expect(G.rowActions(ent(k, false)), k).toEqual({ mark: 'icon', menu: false, press: 'legacy', hover: [], detail: 'none', remove: false });
    }
  });
  it('the phone is read only: no hover action, no menu, no detail', () => {
    for (const [k, live] of [['line', true], ['line', false], ['question', false], ['owed', false], ['task', false]] as const) {
      const a = G.rowActions(ent(k, live, { section: 'now' }), { readOnly: true });
      expect(a.hover, k).toEqual([]);
      expect(a.menu).toBe(false);
      expect(a.detail).toBe('none');
      expect(a.remove).toBe(false);
    }
  });
});

describe('placement', () => {
  const view = { width: 1440, height: 900 };
  it('beside the card on the side with room, never over the centre chat when a side allows', () => {
    const card = { x: 900, y: 100, width: 344, height: 344 };
    expect(G.placeBeside(card, 320, 400, view)).toEqual({ x: 900 - 8 - 320, y: 100 }); // no room right
    const left = { x: 40, y: 100, width: 160, height: 160 };
    expect(G.placeBeside(left, 320, 400, view, { x: 208, y: 0, width: 600, height: 900 }).x).toBe(208);
  });
  it('a menu flips above when there is no room below', () => {
    expect(G.placeBelow({ x: 10, y: 880, width: 16, height: 16 }, 176, 180, view).y).toBe(880 - 4 - 180);
  });
});

describe('the five statuses', () => {
  it('the dashboard mirror equals the server', () => {
    for (const section of ['now', 'waiting', 'done'] as const) {
      for (const stage of [undefined, 'todo', 'almost'] as const) {
        expect(padStatusOf({ section, stage }), `${section}/${stage}`).toBe(padStatus({ section, stage }));
      }
    }
  });
});

describe('no row draws an action rowActions did not return', () => {
  it('at every size, with every handler present', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    for (const size of ['small', 'medium', 'large', 'wide', 'full'] as const) {
      const html = renderToStaticMarkup(createElement(SuperAgenda, {
        state: { queue: queue as never, pad, owed: owed as never, children: children as never }, look, size,
        canShowChild: () => true, onShowChild: () => {}, onShowQuestion: () => {}, onWriteAbout: () => {},
        onPadStatus: async () => {}, onPadAdd: async () => {}, onPadRemove: async () => {}, onDropOwed: () => {},
      }));
      const rows = [...html.matchAll(/<div class="super-agenda-row"([^>]*)>([\s\S]*?)(?=<div class="super-agenda-row"|<\/section>|<\/details>|<\/div><\/div>)/g)];
      expect(rows.length, size).toBeGreaterThan(0);
      for (const [, attrs, inner] of rows) {
        const kind = /data-kind="([^"]+)"/.exec(attrs)![1];
        const live = /data-live="true"/.test(attrs);
        const k = kind === 'note' ? 'line' : kind;
        const want = G.rowActions({ kind: k, live, row: { section: /data-state="([^"]+)"/.exec(attrs)![1] } } as never, { size });
        expect(/data-testid="super-agenda-status"/.test(inner), `${size} ${attrs}`).toBe(want.menu);
        // Owner 2026-11-17: no Done or Details on a row's hover, at any size (Done is in the detail).
        expect(/data-testid="super-agenda-done"|data-testid="super-agenda-detail-open"/.test(inner), `${size} ${attrs}`).toBe(false);
        expect(/data-testid="super-agenda-about"/.test(inner), `${size} ${attrs}`).toBe(want.hover.includes('ask'));
        // Owner 27 Nov (one press, one job): ⋯ opens a line's detail at wide and full, never smaller.
        expect(/data-testid="super-agenda-row-more"/.test(inner), `${size} ${attrs}`).toBe(want.hover.includes('more'));
      }
    }
    vi.useRealTimers();
  });

  it('drawn: From earlier days last and folded, an open leftover says since its day, the hover word fits the row (owner 26 Nov)', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const html = renderToStaticMarkup(createElement(SuperAgenda, {
      state: { queue: queue as never, pad, owed: owed as never, children: children as never }, look, size: 'large',
      canShowChild: () => true, onShowChild: () => {}, onShowQuestion: () => {}, onWriteAbout: () => {},
      onPadStatus: async () => {}, onPadAdd: async () => {}, onPadRemove: async () => {}, onDropOwed: () => {},
    }));
    vi.useRealTimers();
    const earlier = /<details[^>]*data-testid="super-agenda-section-earlier"[^>]*>/.exec(html);
    expect(earlier?.[0]).toBeDefined();
    expect(earlier![0]).not.toMatch(/\sopen/);
    expect(html.indexOf('super-agenda-section-earlier')).toBeGreaterThan(html.indexOf('super-agenda-section-done'));
    expect(html.indexOf('super-agenda-section-super')).toBeLessThan(html.indexOf('super-agenda-section-done'));
    const rowOf = (key: string) => new RegExp(`data-row="${key}"[\\s\\S]*?(?=<div class="super-agenda-row"|</section>|</details>)`).exec(html)![0];
    expect(rowOf('n:n9')).toMatch(/data-kind="day">since /);
    expect(rowOf('n:n9')).not.toContain('class="agenda-time"');
    expect(rowOf('n:n3')).toContain('super.agenda.answer');
    expect(rowOf('n:n1')).toContain('super.agenda.write');
    expect(html).not.toContain('>super.agenda.ask<');
  });

  it('read only (the phone): no +, Done, Ask or status menu', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const html = renderToStaticMarkup(createElement(SuperAgenda, {
      state: { queue: queue as never, pad, owed: owed as never }, look, size: 'large', readOnly: true,
      canShowChild: () => false, onShowChild: () => {}, onShowQuestion: () => {}, onWriteAbout: () => {},
    }));
    for (const id of ['super-agenda-plus', 'super-agenda-add', 'super-agenda-done', 'super-agenda-about', 'super-agenda-status', 'super-agenda-day-prev']) {
      expect(html, id).not.toContain(`data-testid="${id}"`);
    }
    expect(html).toContain('data-testid="super-agenda-section-waiting"');
    vi.useRealTimers();
  });
});

describe('the filter strip (owner 2026-11-17): the press filters, the line name opens its detail', () => {
  it('the name is a button when it can open the detail, plain words otherwise', async () => {
    const { SuperThreadChip } = await import('../../dashboard/src/components/sleepy/super/SuperThreadChip.js');
    const withDoor = renderToStaticMarkup(createElement(SuperThreadChip, { sessionId: 'sup-1', label: 'Ship the invoice export', count: 2, onClear: () => {}, onLabel: () => {} }));
    expect(withDoor).toMatch(/<button[^>]*data-testid="super-thread-label"[^>]*>Ship the invoice export<\/button>/);
    const plain = renderToStaticMarkup(createElement(SuperThreadChip, { sessionId: 'sup-1', label: 'Ship the invoice export', count: 2, onClear: () => {} }));
    expect(plain).not.toContain('super-thread-label');
    expect(plain).toContain('>Ship the invoice export</span>');
  });

  it('a request for a row detail reaches its own project only (row keys repeat across projects)', async () => {
    const { OPEN_ROW_DETAIL, requestRowDetail } = await import('../../dashboard/src/components/sleepy/super/agendaRowDetail.js');
    const mine = new EventTarget();
    const other = new EventTarget();
    const got: string[] = [];
    mine.addEventListener(OPEN_ROW_DETAIL, (e) => { got.push(`mine ${(e as CustomEvent).detail}`); });
    other.addEventListener(OPEN_ROW_DETAIL, (e) => { got.push(`other ${(e as CustomEvent).detail}`); });
    requestRowDetail(mine, 'n:n3');
    expect(got).toEqual(['mine n:n3']);
  });

  it('no row offers Done on its hover; Done is in the detail, which ⋯ opens at column, wide and full (owner 27 Nov)', () => {
    const live = G.rowActions({ kind: 'line', live: true, row: { section: 'now', status: 'in-progress' } } as never);
    expect(live.hover).toEqual(['ask']);
    expect(live.menu).toBe(true);
    for (const size of ['column', 'wide', 'full']) expect(G.rowActions({ kind: 'line', live: true, row: { section: 'now' } } as never, { size }).hover, size).toEqual(['ask', 'more']);
    for (const size of ['small', 'medium', 'large']) expect(G.rowActions({ kind: 'line', live: true, row: { section: 'now' } } as never, { size }).hover, size).toEqual(['ask']);
    // An archived line keeps its read-only detail behind ⋯; a question or owed row has no detail.
    expect(G.rowActions({ kind: 'line', live: false, row: { section: 'done' } } as never, { size: 'column' }).hover).toEqual(['ask', 'more']);
    expect(G.rowActions({ kind: 'question', row: {} } as never, { size: 'column' }).hover).toEqual(['ask']);
    expect(G.rowActions({ kind: 'owed', row: {} } as never, { size: 'column' }).hover).toEqual(['notNeeded', 'ask']);
  });
});

describe('the row that filters the chat stays clearly selected (owner 2026-11-17)', () => {
  const css = async () => (await import('node:fs')).readFileSync(new URL('../../dashboard/src/components/sleepy/super/SuperAgenda.css', import.meta.url), 'utf8');
  const rule = (src: string, selector: string) => {
    const i = src.indexOf(`${selector} {`);
    return i < 0 ? '' : src.slice(i, src.indexOf('}', i) + 1);
  };

  it('the selected row carries a tint and an accent bar on its left edge, drawn as layers that fade in', async () => {
    const src = await css();
    // Owner 2026-11-17: "küt diye değil". The tint and the bar are their own layers, so the press
    // animates only opacity and transform; the row's own background and shadow never change.
    expect(rule(src, ".super-agenda-row[data-thread='on']")).toBe('');
    const tint = rule(src, '.super-agenda-row::before');
    expect(tint).toMatch(/background:\s*var\(--color-accent-soft\)/);
    expect(tint).toMatch(/opacity:\s*0/);
    const bar = rule(src, '.super-agenda-row::after');
    expect(bar).toMatch(/width:\s*3px/);
    expect(bar).toMatch(/background:\s*var\(--color-accent\)/);
    expect(src).toMatch(/\.super-agenda-row\[data-thread='on'\]::before, \.super-agenda-row\[data-thread='on'\]::after \{ opacity: 1; transform: none; \}/);
  });

  it('every new motion is opacity and transform only, and none of it runs under reduced motion', async () => {
    const fs = await import('node:fs');
    const agenda = await css();
    const chat = fs.readFileSync(new URL('../../dashboard/src/components/sleepy/ChatPane.css', import.meta.url), 'utf8');
    const chip = fs.readFileSync(new URL('../../dashboard/src/components/sleepy/super/SuperThreadChip.css', import.meta.url), 'utf8');
    const motionBlock = (src: string) => {
      const i = src.indexOf('@media (prefers-reduced-motion: no-preference) {\n  /* ajanda-filtre motion');
      expect(i, 'a no-preference block named ajanda-filtre motion').toBeGreaterThan(-1);
      return src.slice(i, src.indexOf('\n}\n', i) + 3);
    };
    const a = motionBlock(agenda);
    expect(a).toMatch(/\.super-agenda-row::before, \.super-agenda-row::after \{ transition: opacity [0-9]+ms cubic-bezier\([^)]*\), transform [0-9]+ms cubic-bezier\([^)]*\); \}/);
    const c = motionBlock(chat);
    expect(c).toMatch(/\.chat-scroll-inner\[data-thread-anim='a'\]/);
    expect(c).toMatch(/\.chat-scroll-inner\[data-thread-anim='b'\]/);
    const k = motionBlock(chip);
    expect(k).toMatch(/\.super-thread-chip \{ animation:/);
    // Every keyframe and transition in these blocks moves opacity and transform only.
    for (const block of [a, c, k]) {
      for (const [, body] of block.matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\}\s*\}/g)) {
        for (const [, prop] of body.matchAll(/([a-z-]+)\s*:/g)) expect(['opacity', 'transform']).toContain(prop);
      }
      for (const [, props] of block.matchAll(/transition:\s*([^;]+);/g)) {
        for (const part of props.replace(/\([^)]*\)/g, '').split(',')) expect(['opacity', 'transform']).toContain(part.trim().split(/\s+/)[0]);
      }
    }
    // Nothing outside those blocks animates these layers.
    expect(agenda.replace(a, '')).not.toMatch(/super-agenda-row::(before|after)[^{]*\{[^}]*transition/);
  });

  it('a mouse press does not leave the Ask strip over the selected row (keyboard focus still shows it)', async () => {
    const src = await css();
    expect(src).not.toMatch(/\.super-agenda-row:focus-within \.agenda-hover/);
    expect(src).toMatch(/\.super-agenda-row:has\(:focus-visible\) \.agenda-hover/);
  });

  it('the pressed row is drawn selected and pressed, on the Mac and on the phone sheet', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const threadRow = (readOnly: boolean) => {
      const props = {
        state: { queue: queue as never, pad, owed: owed as never, children: children as never }, look, size: 'large' as const, readOnly,
        canShowChild: () => true, onShowChild: () => {}, onShowQuestion: () => {}, onWriteAbout: () => {}, onThread: () => true,
      };
      const html = renderToStaticMarkup(createElement(SuperAgenda, props));
      const key = /data-row="(n:[^"]+)"[^>]*data-kind="note"/.exec(html)![1];
      return { key, html: renderToStaticMarkup(createElement(SuperAgenda, { ...props, threadRowKey: key })) };
    };
    for (const ro of [false, true]) {
      const { key, html } = threadRow(ro);
      const row = new RegExp(`<div class="super-agenda-row" data-row="${key}"[^>]*>`).exec(html)![0];
      expect(row, `readOnly ${ro}`).toContain('data-thread="on"');
      expect(html.match(/data-thread="on"/g)?.length, `readOnly ${ro}`).toBe(1);
      expect(html).toMatch(/aria-pressed="true"/);
    }
    vi.useRealTimers();
  });
});

describe('a line reads across the whole row; its chips sit in one small line under it (owner 2026-11-17)', () => {
  const css = async () => (await import('node:fs')).readFileSync(new URL('../../dashboard/src/components/sleepy/super/SuperAgenda.css', import.meta.url), 'utf8');
  const WIDE = ".super-agenda:not([data-size='small'], [data-size='medium'])";

  it('large and up: the row wraps, the words take a whole line, then the detail, then source · date', async () => {
    const src = await css();
    expect(src).toContain(`${WIDE} .super-agenda-row-btn { display: flex; flex-wrap: wrap;`);
    expect(src).toMatch(new RegExp(`${WIDE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\.super-agenda-row-btn > \\.super-agenda-name \\{ flex: 1 1 100%;`));
    // The old grid kept a column for the chips beside the words.
    expect(src).not.toMatch(/grid-template-columns: minmax\(50%, 1fr\)/);
  });

  it('the chips under the words are muted words with a dot between them, no pills', async () => {
    const src = await css();
    expect(src).toMatch(/\.super-agenda-row-btn \.super-agenda-chip \{[^}]*background: none;[^}]*padding: 0;/);
    expect(src).toMatch(/\.super-agenda-row-btn \.super-agenda-chip \+ \.super-agenda-chip::before \{ content: '·';/);
    expect(src).toMatch(/\.super-agenda-meta:not\(:empty\) \+ \.agenda-time::before \{ content: '·';/);
  });
});

describe('Today: one row per piece of work (owner 25 Nov, option A)', () => {
  const line = (key: string, f?: string, live = true, over: Record<string, unknown> = {}) => ({ key, kind: 'line', group: 'super', at: 1, live, row: { key, text: key, section: 'now', for: f, ...over } }) as never;
  const groups = (over: Record<string, unknown[]>) => ({ earlier: [], waiting: [], super: [], later: [], mine: [], done: [], ...over }) as never;

  it('a line that names a running job owns it; the job is bound once', () => {
    const r = G.bindJobs(groups({ super: [line('a', 'c1')] }), [{ sid: 'c1' }, { sid: 'c9' }]);
    expect(r.agents.get('a')).toEqual(['c1']);
    expect([...r.bound]).toEqual(['c1']);
  });
  it('jobs on the same task are one piece of work: two agents under one line', () => {
    const r = G.bindJobs(groups({ super: [line('a', 'c1')] }), [{ sid: 'c1', task: 't' }, { sid: 'c2', task: 't' }, { sid: 'c3', task: 'x' }]);
    expect(r.agents.get('a')).toEqual(['c1', 'c2']);
    expect(r.bound.has('c3')).toBe(false);
  });
  it('the first line to claim a job keeps it; a line whose job is not running binds nothing', () => {
    const r = G.bindJobs(groups({ earlier: [line('e', 'c1')], super: [line('s', 'c1'), line('g', 'gone')] }), [{ sid: 'c1' }]);
    expect(r.agents.get('e')).toEqual(['c1']);
    expect(r.agents.has('s')).toBe(false);
    expect(r.agents.has('g')).toBe(false);
  });
  it('an archived line (not live) never claims a job', () => {
    expect(G.bindJobs(groups({ done: [line('d', 'c1', false)] }), [{ sid: 'c1' }]).bound.size).toBe(0);
  });
  it('his marks hold (end review r1): a Done, Waiting, his own or hand-moved line keeps its job out', () => {
    const jobs = [{ sid: 'c1' }, { sid: 'c2' }, { sid: 'c3' }, { sid: 'c4' }];
    const r = G.bindJobs(groups({
      done: [line('d', 'c1', true, { section: 'done' })],
      waiting: [line('w', 'c2', true, { section: 'waiting' })],
      mine: [line('m', 'c3', true, { author: 'owner' })],
      super: [line('h', 'c4', true, { byOwner: true })],
    }), jobs);
    expect(r.bound.size).toBe(0);
  });
  it('a hand-moved Now line with a running job still draws in the column (end review r2)', () => {
    // The column reads the real clock: the line is born today so it sits under Up next.
    const t0 = Date.now();
    const state = { queue: [], owed: [], pad: [{ id: 'h', section: 'now', text: 'Hand moved line', at: t0 - 1000, for: 'c1', by: 'owner' }], children: {} };
    const job = { sid: 'c1', title: 'job c1', startedAt: t0 - 60_000, brief: 'b' };
    const html = renderToStaticMarkup(createElement(SuperAgenda as never, { state, look, size: 'column', working: { jobs: [job], canOpen: () => false, onOpen: () => {} } } as never));
    // Up next starts closed: its count says the line is there; the job keeps its own Working row.
    expect(html).toMatch(/data-testid="super-agenda-count-super">1</);
    expect(html).toContain('job c1');
  });
  it('the notepad carries a hand move', () => {
    const g = G.todayGroups({ notepad: superNotepad({ queue: [], pad: [{ id: 'x', section: 'now', text: 'x', at: NOW - 1000, for: 'c1', by: 'owner' }], owed: [] } as never, look, NOW), unanswered: [], pad: [], now: NOW });
    expect(g.super[0]?.row?.byOwner).toBe(true);
    expect(G.claimsJob(g.super[0]!)).toBe(false);
  });
});

describe('Today: a job waiting on him is ONE row he can answer (field 2026-11-26, hayalet soru)', () => {
  const CMD = 'cd /Users/sam/acme && git fetch origin 2>&1 | tail -2; git log --oneline -3';
  const t0 = Date.now();
  const refusal = { id: 'r1', sessionId: 'c1', kind: 'owner', state: 'escalated', createdAt: t0 - 5000, ownerText: `Bash: ${CMD}`,
    wait: { kind: 'refusal', id: 'w1', refusal: { tool: 'Bash', input: CMD, whole: true, source: 'safety' } }, offer: { sizes: [], rewrite: true } };
  const lineFor = { id: 'n1', section: 'now', text: 'Staging: mail only + password gate', at: t0 - 60_000, bornAt: t0 - 60_000, for: 'c1' };
  const job = (asking: boolean) => ({ sid: 'c1', title: 'Staging checks', startedAt: t0 - 60_000, brief: 'b', asking });
  const draw = (state: Record<string, unknown>, asking = true) => renderToStaticMarkup(createElement(SuperAgenda as never, {
    state: { owed: [], children: {}, ...state }, look, size: 'column', canShowChild: () => false, onShowChild: () => {}, onShowQuestion: () => {},
    working: { jobs: [job(asking)], canOpen: () => false, onOpen: () => {} },
  } as never));

  it('jobAskRows: an asking job answers through its first Waiting question row; a job not asking has none', () => {
    const w = [{ key: 'q:r1', kind: 'question', group: 'waiting', at: 1, live: false, row: { key: 'q:r1', sid: 'c1', item: 'r1', section: 'waiting', text: 'x' } },
      { key: 'q:r2', kind: 'question', group: 'waiting', at: 2, live: false, row: { key: 'q:r2', sid: 'c1', item: 'r2', section: 'waiting', text: 'x' } }] as never;
    expect(G.jobAskRows(w, [{ sid: 'c1', asking: true }]).get('c1')?.key).toBe('q:r1');
    expect(G.jobAskRows(w, [{ sid: 'c1', asking: false }]).size).toBe(0);
  });
  it('a job its line names: one Waiting row (the line), its words plain, never the raw command', () => {
    const html = draw({ queue: [refusal], pad: [lineFor] });
    expect(html).toMatch(/data-testid="super-agenda-count-waiting">1</);
    expect(html).toContain('Staging: mail only + password gate');
    expect(html).toContain('The safety check stopped a command');
    expect(html).not.toContain('git fetch origin');
    expect(html).not.toContain('super-agenda-count-working');
  });
  it('a job no line names: its question row alone, in plain words; no second row under Working', () => {
    const html = draw({ queue: [refusal], pad: [] });
    expect(html).toMatch(/data-testid="super-agenda-count-waiting">1</);
    expect(html).toContain('The safety check stopped a command');
    expect(html).not.toContain('git fetch origin');
    expect(html).not.toContain('super-agenda-count-working');
  });
  it('a refusal the safety check did NOT make reads only "stopped": an Allow may lift it (end review r1)', () => {
    const classifier = { ...refusal, wait: { ...refusal.wait, refusal: { ...refusal.wait.refusal, source: 'classifier' } }, offer: { sizes: ['once'] } };
    for (const pad of [[lineFor], []]) {
      const html = draw({ queue: [classifier], pad });
      expect(html).toContain('A command was stopped: your answer is needed');
      expect(html).not.toContain('safety check');
      expect(html).not.toContain('git fetch origin');
    }
  });
  it('jobAskRows never picks a queued row (a question still with the Super)', () => {
    const w = [{ key: 'q:z', kind: 'question', group: 'waiting', at: 3, live: false, row: { key: 'q:z', sid: 'c1', item: 'z', section: 'waiting', text: 'x', chip: 'queued' } }] as never;
    expect(G.jobAskRows(w, [{ sid: 'c1', asking: true }]).size).toBe(0);
  });
  it('the band shows the item pressed on its Today row while it waits on him, else its own head', async () => {
    const { bandHeadFor } = await import('../../dashboard/src/components/sleepy/super/superHandover.js');
    const perm = { id: 'p1', sessionId: 'c2', kind: 'permission', state: 'pending', createdAt: t0 - 9000 };
    const state = { queue: [perm, refusal] } as never;
    expect(bandHeadFor(state, null)?.id).toBe('p1');
    expect(bandHeadFor(state, 'r1')?.id).toBe('r1');
    expect(bandHeadFor({ queue: [perm, { ...refusal, state: 'done' }] } as never, 'r1')?.id).toBe('p1');
  });
});

describe('Later and the order of Waiting on you (bekleyen-sonra C6, D1, D3, D4, D10)', () => {
  const q = (key: string, over: Record<string, unknown> = {}) => ({ key, text: key, at: at(12), section: 'waiting', ...over });
  const pad0 = (waiting: Record<string, unknown>[], now: Record<string, unknown>[] = []) => ({ waiting, now }) as never;
  const base = (extra: Record<string, unknown>) => G.todayGroups({ notepad: pad0([]), unanswered: [], pad: [], now: NOW, ...extra } as never);

  it('D1: a question that holds a live job comes first, whatever its age; a queued one waits below', () => {
    const g = base({ notepad: pad0([
      q('n:n1', { note: 'a line', at: at(14) }),
      q('q:old', { at: at(8), sid: 'c1' }),
      q('q:queued', { at: at(14, 30), chip: 'queued' }),
    ]) });
    expect(keys(g.waiting)).toEqual(['q:old', 'q:queued', 'n:n1']);
    expect(g.waiting[0].tier).toBe(1);
    expect(g.waiting.find((e) => e.key === 'q:queued')?.tier).toBe(2);
  });

  it('D1: a waiting line whose job asks him now is tier 1', () => {
    const g = base({ notepad: pad0([q('n:n2', { note: 'x', for: 'c7', at: at(9) }), q('n:n3', { note: 'y', at: at(14) })]), askingSids: new Set(['c7']) });
    expect(keys(g.waiting)).toEqual(['n:n2', 'n:n3']);
  });

  it('C6: a row with laterUntil, or a key in the pushed map, sits in Later, soonest back first', () => {
    const g = base({
      notepad: pad0([q('q:a', { laterUntil: at(21) }), q('q:b'), q('n:n7', { note: 'x' })]),
      later: new Map([['n:n7', at(18)]]),
    });
    expect(keys(g.later)).toEqual(['n:n7', 'q:a']);
    expect(g.later.every((e) => e.group === 'later')).toBe(true);
    expect(keys(g.waiting)).toEqual(['q:b']);
    // Later rows never count toward the day's total.
    expect(G.agendaProgress(g).total).toBe(1);
  });

  it('D3: a member\'s own question never goes to Later and offers no Later button', () => {
    const g = base({ notepad: pad0([q('q:m', { member: 'turing', laterUntil: at(21) })]) });
    expect(g.later).toEqual([]);
    expect(keys(g.waiting)).toEqual(['q:m']);
    expect(G.rowActions(g.waiting[0], { later: true }).hover).not.toContain('later');
  });

  it('an approval or a system row offers no Later: its key is not a record row (end review r1)', () => {
    const g = base({
      approvals: [{ key: 'agent:turing', kind: 'agent', slug: 'turing', title: 'Turing', changed: false }],
      taskRows: [{ id: 'inb_0123456789ab', kind: 'task-review', ref: 'a', agent: null, title: 'Review', actions: [], createdAt: new Date(at(7)).toISOString() }],
    });
    for (const e of g.waiting) expect(G.rowActions(e, { later: true }).hover).not.toContain('later');
  });

  it('rowActions: Later only on main\'s own Today; Bring back now on a Later row', () => {
    const g = base({ notepad: pad0([q('q:a'), q('q:b', { laterUntil: at(21) })]) });
    const w = g.waiting[0];
    expect(G.rowActions(w, { later: true }).hover).toContain('later');
    expect(G.rowActions(w, { later: false }).hover).not.toContain('later');
    expect(G.rowActions(w, {}).hover).not.toContain('later');
    expect(G.rowActions(w, { later: true, readOnly: true }).hover).not.toContain('later');
    // Owner 27 Nov: a Later row keeps ↩ beside Bring back (a question: no ⋯, it has no detail).
    expect(G.rowActions(g.later[0], { later: true }).hover).toEqual(['bringBack', 'ask']);
    expect(G.rowActions(g.later[0], { later: true, size: 'column' }).hover).toEqual(['bringBack', 'ask']);
    expect(G.rowActions(g.later[0], { later: true, readOnly: true }).hover).not.toContain('bringBack');
  });

  it('D10: a job asking him whose question has its own row is drawn only as that row', () => {
    const g = base({ notepad: pad0([q('q:a', { sid: 'c1' }), q('q:b', { sid: 'c2', laterUntil: at(21) })]) });
    const covered = G.askingCovered(g, [{ sid: 'c1', asking: true }, { sid: 'c2', asking: true }, { sid: 'c3', asking: true }, { sid: 'c1x' }]);
    expect([...covered].sort()).toEqual(['c1', 'c2']);
    // Not asking: still its own Working row.
    expect(G.askingCovered(g, [{ sid: 'c1' }]).size).toBe(0);
  });

  it('a stale Super line sinks to the bottom of Super is on it', () => {
    const g = base({ notepad: pad0([], [
      { key: 'n:s1', text: 'old', note: 'x', section: 'now', at: at(14), stale: true },
      { key: 'n:s2', text: 'fresh', note: 'x', section: 'now', at: at(10) },
    ]) });
    expect(keys(g.super)).toEqual(['n:s2', 'n:s1']);
  });

  it('a member job that finished today is a Done today row; yesterday\'s or a running one is not', () => {
    const row = (id: string, status: string, endedAt?: number) => ({ id, status, lastLine: '', member: 'turing', brief: 'b', startedAt: at(8), endedAt, card: `card-${id}` });
    const g = base({ teamToday: [row('j1', 'done', at(13)), row('j2', 'failed', at(12)), row('j3', 'done', at(18, 0, 13)), row('j4', 'running')] });
    expect(keys(g.done)).toEqual(['team:j1', 'team:j2']);
    expect(g.done[0].kind).toBe('team');
    expect(g.done[0].team?.card).toBe('card-j1');
  });

  it('drawn: Later is a closed section on the Mac with the row\'s way back; the phone leaves it out', () => {
    const later = [{ key: 'q:q1', until: at(21), at: 0 }];
    const props = {
      state: { queue: queue as never, pad, owed: owed as never, later: later as never }, look, size: 'large' as const,
      canShowChild: () => false, onShowChild: () => {}, onShowQuestion: () => {}, onWriteAbout: () => {},
    };
    const mac = renderToStaticMarkup(createElement(SuperAgenda, { ...props, onLater: async () => {} } as never));
    expect(mac).toMatch(/<details[^>]*data-testid="super-agenda-section-later"/);
    expect(mac).toContain('data-testid="today-later-when"');
    const phone = renderToStaticMarkup(createElement(SuperAgenda, { ...props, readOnly: true } as never));
    expect(phone).not.toContain('super-agenda-section-later');
    expect(phone).not.toContain('Ship it?');
  });

  it('D4: Later\'s times in local time; a past option is not offered; next week is Monday 09:00', () => {
    const wed15 = new Date(2026, 10, 25, 15, 0).getTime(); // Wednesday
    const o = G.laterOptions(wed15);
    expect(o.map((x) => x.id)).toEqual(['hour', 'evening', 'morning', 'week']);
    expect(o[0].until).toBe(wed15 + 3_600_000);
    expect(o[1].until).toBe(new Date(2026, 10, 25, 21, 0).getTime());
    expect(o[2].until).toBe(new Date(2026, 10, 26, 9, 0).getTime());
    expect(o[3].until).toBe(new Date(2026, 10, 30, 9, 0).getTime());
    // At 22:00 "this evening" has passed.
    expect(G.laterOptions(new Date(2026, 10, 25, 22, 0).getTime()).map((x) => x.id)).toEqual(['hour', 'morning', 'week']);
    // On a Monday, next week is the Monday after.
    const mon = new Date(2026, 10, 30, 8, 0).getTime();
    expect(G.laterOptions(mon).find((x) => x.id === 'week')?.until).toBe(new Date(2026, 11, 7, 9, 0).getTime());
  });
});

describe('one number for what waits on him (Mac button and pill, phone button and tab)', () => {
  it('is the length of Waiting on you, with the rows that stand beside the record, less what he put off', () => {
    const state = { queue: [], pad: [{ id: 'n1', section: 'waiting', text: 'Pick one', at: NOW }], owed: [], later: [{ key: 'agent:turing', until: NOW + 1000 }] } as never;
    const rows = {
      approvals: [{ key: 'agent:turing', kind: 'agent', slug: 'turing', title: 'Turing' }] as never,
      taskRows: [{ id: 't1', kind: 'task-review', ref: 'a', agent: null, title: 'Review', actions: [], createdAt: new Date(NOW).toISOString() }] as never,
      syncRows: [{ id: 's1', kind: 'brain-sync-paused', ref: 'kept-out', agent: null, title: 'Not shared', actions: [], createdAt: new Date(NOW).toISOString() }] as never,
    };
    const list = G.todayGroups({ notepad: superNotepad(state, look, NOW), unanswered: superUnanswered(state, NOW), pad: (state as { pad: never[] }).pad, now: NOW, later: new Map([['agent:turing', NOW + 1000]]), ...rows });
    expect(keys(list.waiting).sort()).toEqual(['n:n1', 's1', 't1']);
    expect(G.waitingOnYou(state, look, rows, NOW)).toBe(3);
    expect(G.waitingOnYou(state, look, {}, NOW)).toBe(1);
  });
});
