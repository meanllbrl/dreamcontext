/**
 * Finished work under "Up next" (24 Dec, a teammate: "finished jobs also stay on the right as up
 * next, they do not close"). A job's line closes by itself only on evidence in the record: its
 * result reached its place, nothing unchecked, and the owner was told. Otherwise the row says what
 * is left, and what nobody touched since an earlier day rests under "From earlier days".
 */
import { describe, it, expect } from 'vitest';
import { closeByMarks, closeStepsSent, dropDebt, openResultDebt, openStepDebt } from '../../src/lib/super/owed.js';
import { markPadTold, padDayStart, padNotice, settlePad } from '../../src/lib/super/pad.js';
import { noteOutcomes } from '../../src/lib/super/inbox.js';
import { superDigest } from '../../src/lib/super/phone-mirror.js';
import { sanitizeSuperState } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperChild, type SuperPadItem, type SuperQueueItem, type SuperState } from '../../src/lib/super/types.js';
import { readSuperDigest } from '../../dashboard/src/lib/superTypes.js';
import { filterEntries, leftWords, smallEntries, todayGroups, type AgendaEntry } from '../../dashboard/src/components/sleepy/super/agendaGroups.js';
import { agendaWaitingCount, superNotepad, superUnanswered } from '../../dashboard/src/components/sleepy/super/superHandover.js';

const NOW = new Date(2026, 11, 24, 14, 0).getTime();
const DAY = 86_400_000;
const child = (sid: string, extra: Partial<SuperChild> = {}): SuperChild => ({ sessionId: sid, brief: sid, adopted: false, startedAt: NOW - 9000, row: 'done', finishedAt: NOW - 5000, ...extra });
const line = (id: string, extra: Partial<SuperPadItem> = {}): SuperPadItem => ({ id, section: 'now', text: `Line ${id}`, at: NOW - 9000, bornAt: NOW - 9000, ...extra });
const rec = (extra: Partial<SuperState>): SuperState => sanitizeSuperState({ ...emptySuperState(), session: 'sup', enabled: true, ...extra });
/** A job that ended and whose result the owner is owed, then told. */
function ended(extra: Partial<SuperChild>, tell = true): SuperState {
  const s = rec({ children: { c1: child('c1', extra) }, pad: [line('n1', { for: 'c1' })] });
  const d = openResultDebt(s, { ref: 'abc123', item: 'q0', child: 'c1', gist: 'Search' }, NOW - 4000);
  if (tell) closeByMarks(s, [d.ref], 99, NOW - 3000);
  return s;
}
const look = { live: () => null, titleFor: (x: string) => x, superTitle: 'Super' };
const groupsOf = (s: SuperState, now = NOW) => todayGroups({ notepad: superNotepad(s as never, look, now), unanswered: superUnanswered(s as never, now), pad: s.pad as never, now });
function column(s: SuperState, now = NOW) {
  const g = groupsOf(s, now);
  const read = (es: AgendaEntry[]) => es.map((e) => `${e.row!.text} | ${(leftWords(e.row!) ?? []).map((w) => w.en.replace(/\{\w+\}/, () => Object.values(w.vars ?? {})[0])).join(' · ')}`);
  return { open: read([...g.waiting.filter((e) => e.kind === 'owed'), ...g.super]), earlier: read(g.earlier) };
}

const doneItem = (id: string, sid: string, createdAt = NOW - 5000): SuperQueueItem => ({ id, sessionId: sid, kind: 'done', state: 'done', createdAt } as SuperQueueItem);

describe('the line of a finished job closes by itself only on evidence', () => {
  it('result at its target, nothing unchecked, told: Done as of the telling, and the Super is not asked', () => {
    const s = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' } });
    expect(s.children.c1.outcome?.told).toBe(NOW - 3000);
    expect(settlePad(s, NOW)).toBe(true);
    expect(s.pad).toMatchObject([{ id: 'n1', section: 'done', by: 'auto', why: 'told', at: NOW - 3000, for: 'c1' }]);
    expect(padNotice(s, NOW).ids).toEqual([]);
    expect(sanitizeSuperState(JSON.parse(JSON.stringify(s))).pad?.[0].why).toBe('told');
    // The job works again: the line is open again.
    s.children.c1.row = 'working';
    expect(settlePad(s, NOW + 1)).toBe(true);
    expect(s.pad?.[0].section).toBe('now');
  });

  it('stays open: not told, short of its target, something unchecked, place unknown, a draft with no target, an unsettled item, a sibling at work', () => {
    const open = (s: SuperState) => { settlePad(s, NOW); return s.pad?.[0].section === 'now' && s.pad[0].by === 'auto'; };
    expect(open(ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' } }, false))).toBe(true);
    expect(open(ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'test' } }))).toBe(true);
    expect(open(ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live', unchecked: true } }))).toBe(true);
    expect(open(ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'unknown' } }))).toBe(true);
    expect(open(ended({ outcome: { item: 'q0', doneAt: NOW - 5000, at: 'draft' } }))).toBe(true);
    const q = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' } });
    q.queue.push({ id: 'q1', sessionId: 'c1', kind: 'question', state: 'pending', createdAt: 1 } as SuperQueueItem);
    expect(open(q)).toBe(true);
    const two = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' }, task: 'search' });
    two.children.c2 = child('c2', { row: 'working', task: 'search' });
    expect(open(two)).toBe(true);
    // Told about an EARLIER finish: the newer one is not told yet.
    const again = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' } });
    again.children.c1.finishedAt = NOW - 1000;
    expect(open(again)).toBe(true);
  });

  it('while only the telling is missing the Super is not asked about the line', () => {
    const s = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' } }, false);
    settlePad(s, NOW);
    expect(padNotice(s, NOW).ids).toEqual([]);
  });

  it('an unsettled ended line is asked about again on a new day, once', () => {
    const s = ended({ outcome: { item: 'q0', doneAt: NOW - 5000, at: 'unknown' } });
    settlePad(s, NOW);
    expect(padNotice(s, NOW).ids).toEqual(['n1']);
    s.pad![0].toldAt = NOW;
    expect(padNotice(s, NOW + 60_000).ids).toEqual([]);
    expect(padNotice(s, NOW + DAY).ids).toEqual(['n1']);
  });

  it('noteOutcomes: a new finish replaces the told one', () => {
    const s = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' } });
    // The same finish delivered again (its first turn failed) stays told.
    noteOutcomes(s, [doneItem('q0', 'c1')], new Map([['q0', { at: 'live' as const }]]));
    expect(s.children.c1.outcome).toEqual({ item: 'q0', doneAt: NOW - 5000, at: 'live', told: NOW - 3000 });
    noteOutcomes(s, [doneItem('q9', 'c1')], new Map([['q9', { at: 'test' as const, unchecked: 'the phone' }]]));
    expect(s.children.c1.outcome).toEqual({ item: 'q9', doneAt: NOW - 5000, at: 'test', unchecked: true });
  });

  it('a job that died is never closed as done, whatever it reported before', () => {
    // It reached live and he was told; then it worked again and died, and he was told that too.
    const s = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' } });
    Object.assign(s.children.c1, { row: 'gone', workingSince: NOW - 2500, finishedAt: NOW - 2000 });
    closeByMarks(s, [openResultDebt(s, { ref: 'dead01', item: 'q-gone', child: 'c1', gist: 'x' }, NOW - 1900).ref], 99, NOW - 1800);
    settlePad(s, NOW);
    expect(s.pad?.[0]).toMatchObject({ section: 'now', by: 'auto' });
    // Told only after the death, both at once: the finish he hears is not the job's last run.
    for (const old of [false, true]) {
      const l = ended({ target: 'live', ...(old ? {} : { outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' as const } }) }, false);
      l.queue.push(doneItem('q0', 'c1'));
      Object.assign(l.children.c1, { row: 'gone', workingSince: NOW - 3900, finishedAt: NOW - 3000 });
      openResultDebt(l, { ref: 'abc123', item: 'q-gone', child: 'c1', gist: 'x' }, NOW - 2900);
      closeByMarks(l, ['abc123', 'abc123'], 99, NOW - 1000);
      expect(l.owed!.every((d) => d.closed)).toBe(true);
      settlePad(l, NOW);
      expect(l.pad?.[0]).toMatchObject({ section: 'now', by: 'auto' });
    }
    // Asked first, then died: no `workingSince` of its own, the death is still a later end.
    const a = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' } });
    Object.assign(a.children.c1, { row: 'gone', finishedAt: NOW - 3500 });
    settlePad(a, NOW);
    expect(a.pad?.[0].section).toBe('now');
    // Its chat ended while it worked again: the old finish proves nothing either.
    const e = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'live' } });
    Object.assign(e.children.c1, { row: 'working', workingSince: NOW - 2500, endedAt: NOW - 2000 });
    settlePad(e, NOW);
    expect(e.pad?.[0].section).toBe('now');
    // An older record: the debt closed was a death's.
    const o = ended({ target: 'live', row: 'gone' });
    o.queue.push({ ...doneItem('q0', 'c1'), kind: 'gone' } as SuperQueueItem);
    settlePad(o, NOW);
    expect(o.pad?.[0].section).toBe('now');
  });
});

describe('a last step another job carries out', () => {
  /** c1 finished on test (told), c2 was started for its last step. */
  function carried(c1: Partial<SuperChild> = {}) {
    const s = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'test' }, ...c1 });
    const d = openStepDebt(s, { item: 'q0', child: 'c1', gist: 'c1', target: 'live', where: { at: 'test' } }, NOW - 4000);
    s.children.c2 = child('c2', { row: 'working', step: d.id, target: 'live' });
    return { s, d };
  }
  const section = (s: SuperState) => { settlePad(s, NOW); return s.pad![0]; };

  it('its merge closes the debt, never the line while it still works', () => {
    const { s } = carried();
    expect(closeStepsSent(s, { child: 'c2', step: s.children.c2.step }, ['PR merge'], NOW - 2000)).toBe(1);
    expect(section(s).section).toBe('now');
  });

  it('the line closes when he is told the second job\'s result, as of then, also when the first named something unchecked', () => {
    const { s, d } = carried({ outcome: { item: 'q0', doneAt: NOW - 5000, at: 'test', unchecked: true } });
    Object.assign(s.children.c2, { row: 'done', finishedAt: NOW - 2000, outcome: { item: 'q2', doneAt: NOW - 2000, at: 'live' } });
    d.closed = { at: NOW - 1900, by: 'done' };
    const r = openResultDebt(s, { ref: 'def456', item: 'q2', child: 'c2', gist: 'c2' }, NOW - 1900);
    expect(section(s).section).toBe('now');
    expect(padNotice(s, NOW).ids).toEqual([]);
    closeByMarks(s, [r.ref], 99, NOW - 1000);
    expect(section(s)).toMatchObject({ section: 'done', why: 'told', at: NOW - 1000 });
  });

  it('the second job short of the place, or with something unchecked, leaves the line open', () => {
    for (const outcome of [{ item: 'q2', doneAt: NOW - 2000, at: 'test' as const }, { item: 'q2', doneAt: NOW - 2000, at: 'live' as const, unchecked: true as const }]) {
      const { s, d } = carried();
      Object.assign(s.children.c2, { row: 'done', finishedAt: NOW - 2000, outcome: { ...outcome, told: NOW - 1000 } });
      d.closed = { at: NOW - 1900, by: 'done' };
      expect(section(s).section).toBe('now');
    }
  });
});

describe('the backlog of an older record', () => {
  const old = NOW - 3 * DAY;
  it('closes only what the record shows as told; the rest stays, and the owner\'s own line is untouched', () => {
    const c = (sid: string, extra: Partial<SuperChild> = {}) => child(sid, { finishedAt: old, startedAt: old - 9, ...extra });
    const marked = { at: old, toldAt: old + 9, bornAt: old - 9, by: 'auto' as const, why: 'done' as const };
    const s = rec({
      children: { told: c('told', { target: 'live' }), short: c('short', { target: 'live' }), notarget: c('notarget'), untold: c('untold', { target: 'live' }), his: c('his', { target: 'live' }) },
      pad: [line('n1', { for: 'told', ...marked }), line('n2', { for: 'short', ...marked }), line('n3', { for: 'notarget', ...marked }), line('n4', { for: 'untold', ...marked }),
        line('n5', { at: old, toldAt: old + 9, bornAt: old }), line('n6', { at: old, bornAt: old, author: 'owner', for: 'his' }), line('n7', { at: old, toldAt: old + 9, bornAt: old, for: 'gone', by: 'auto', why: 'gone' })],
    });
    for (const x of ['told', 'short', 'notarget', 'his']) {
      s.queue.push(doneItem(`q-${x}`, x, old));
      closeByMarks(s, [openResultDebt(s, { ref: 'abc123', item: `q-${x}`, child: x, gist: x }, old + 1).ref], 99, old + 2);
    }
    openStepDebt(s, { item: 'q1', child: 'short', gist: 'short', target: 'live', where: { at: 'test' } }, old + 1).nudges = 2;
    expect(settlePad(s, NOW)).toBe(true);
    expect(s.pad!.map((p) => [p.id, p.section]).sort()).toEqual([['n1', 'done'], ['n2', 'now'], ['n3', 'now'], ['n4', 'now'], ['n5', 'now'], ['n6', 'now'], ['n7', 'now']]);
    expect(s.pad!.find((p) => p.id === 'n1')!.at).toBe(old + 2);
    expect(s.pad!.find((p) => p.id === 'n1')!.at).toBeLessThan(padDayStart(NOW));
    // The column: the last step that is really left is open; the rest rests, none is lost.
    const col = column(s);
    expect(col.open).toEqual(['Line n2 | On test · not live yet']);
    expect(col.earlier.map((x) => x.split(' | ')[0]).sort()).toEqual(['Line n1', 'Line n3', 'Line n4', 'Line n5', 'Line n7']);
    // The phone draws the same: its digest says when the Super was asked.
    const wire = readSuperDigest(JSON.parse(JSON.stringify(superDigest(s as never))))!;
    expect(superNotepad({ queue: [], pad: wire.pad } as never, look, NOW).now.filter((r) => r.resting).map((r) => r.note).sort()).toEqual(['n2', 'n3', 'n4', 'n5', 'n7']);
    // Never asked about (or asked today): it keeps its place, as he decided on 26 Nov.
    s.pad!.find((p) => p.id === 'n5')!.toldAt = NOW;
    expect(column(s).open).toContain('Line n5 | ');
    expect(groupsOf(s).mine.map((e) => e.row!.note)).toEqual(['n6']);
  });

  it('a step he dropped is no proof that the place was reached', () => {
    const s = ended({ target: 'live' });
    dropDebt(s, openStepDebt(s, { item: 'q1', child: 'c1', gist: 'x', target: 'live', where: { at: 'test' } }, NOW - 4000).id, NOW - 10);
    settlePad(s, NOW);
    expect(s.pad?.[0].section).toBe('now');
  });
});

describe('when a line rests', () => {
  it('counts from the first day the Super was asked, not from the job\'s end, and a later question does not reset it', () => {
    const s = ended({ outcome: { item: 'q0', doneAt: NOW - 5000, at: 'unknown' }, finishedAt: NOW - 2 * DAY });
    s.pad![0] = line('n1', { for: 'c1', at: NOW - 2 * DAY, bornAt: NOW - 2 * DAY, by: 'auto', why: 'done' });
    markPadTold(s, ['n1'], NOW);
    expect(column(s).earlier).toEqual([]);
    markPadTold(s, ['n1'], NOW + DAY);
    expect(s.pad![0]).toMatchObject({ toldAt: NOW + DAY, askedAt: NOW });
    expect(column(sanitizeSuperState(JSON.parse(JSON.stringify(s))), NOW + DAY).earlier).toHaveLength(1);
  });
});

describe('what the column shows', () => {
  const step = (s: SuperState, sid: string, where: 'test' | 'unknown', at = NOW - 4000) => { const d = openStepDebt(s, { item: `q-${sid}`, child: sid, gist: sid, target: 'live', where: { at: where } }, at); d.nudges = 2; return d; };

  it('one row per job: its last step stands for its result and its line, and says what is left', () => {
    const s = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'test' } }, false);
    s.owed![0].nudges = 2;
    step(s, 'c1', 'test').unchecked = 'the real phone';
    settlePad(s, NOW);
    expect(column(s).open).toEqual(['Line n1 | Job finished, the Super has not told you the result yet']);
    closeByMarks(s, ['abc123'], 99, NOW);
    expect(column(s).open).toEqual(['Line n1 | On test · not live yet · not checked: the real phone']);
  });

  it('a last step a job works on now is that job\'s Working row, never an open one', () => {
    const s = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'test' } });
    const d = step(s, 'c1', 'test');
    s.children.c2 = child('c2', { row: 'working', step: d.id });
    settlePad(s, NOW);
    // Every size: the Super's work, not waiting on him and not counted; the column drops it for the
    // job's own Working row (SuperAgenda).
    const g = groupsOf(s);
    expect([g.waiting.length, g.super.map((e) => [e.row!.text, e.row!.step?.runs]), g.earlier.length]).toEqual([0, [['Line n1', ['c2']]], 0]);
    expect(column(s).open).toEqual(['Line n1 | A job is on the last step now']);
    expect(agendaWaitingCount(s as never, look, NOW)).toBe(0);
    s.children.c2.row = 'done';
    // The Super owes the next move (Still open): never in the number of what waits on him.
    expect(groupsOf(s).waiting).toHaveLength(1);
    expect(agendaWaitingCount(s as never, look, NOW)).toBe(0);
    s.children.c2.row = 'working';
    // The phone has no children: its digest names the job.
    const wire = readSuperDigest(JSON.parse(JSON.stringify(superDigest(s as never))))!;
    expect(wire.owed?.find((o) => o.kind === 'step')).toMatchObject({ target: 'live', where: 'test', runs: 'c2' });
  });

  it('a result he was not told never hides behind its last step: not by resting, not by the job on it', () => {
    const s = ended({ target: 'live', outcome: { item: 'q0', doneAt: NOW - 5000, at: 'unknown' } }, false);
    s.owed![0].nudges = 2;
    const d = step(s, 'c1', 'unknown', NOW - DAY);
    s.children.c2 = child('c2', { row: 'working', step: d.id });
    settlePad(s, NOW);
    const g = groupsOf(s);
    expect([g.waiting.length, g.super.length, g.earlier.length, agendaWaitingCount(s as never, look, NOW)]).toEqual([1, 0, 0, 0]);
  });

  it('the sizes with no earlier days keep a resting row under On it', () => {
    const s = rec({ pad: [line('n1', { at: NOW - 2 * DAY, bornAt: NOW - 2 * DAY, toldAt: NOW - DAY })] });
    const g = groupsOf(s);
    expect(g.earlier).toHaveLength(1);
    expect(filterEntries(g, 'onit').map((e) => e.row!.text)).toEqual(['Line n1']);
    expect(smallEntries(g)).toHaveLength(1);
  });

  it('an ended line nobody settled, and a kept one, say what is left', () => {
    const s = ended({ outcome: { item: 'q0', doneAt: NOW - 5000, at: 'unknown' } });
    s.pad!.push(line('n2', { left: 'Publish it, the Super does it' }));
    settlePad(s, NOW);
    expect(column(s).open.sort()).toEqual(['Line n1 | Job finished, the Super still has to check the result', 'Line n2 | Left: Publish it, the Super does it']);
    const wire = readSuperDigest(JSON.parse(JSON.stringify(superDigest(s as never))))!;
    expect(wire.pad.find((p) => p.id === 'n2')?.left).toBe('Publish it, the Super does it');
  });

  it('an old last step whose place was never said rests with the earlier days; a known one and a not started line stay open', () => {
    const s = rec({ children: { a: child('a'), b: child('b') }, pad: [line('n1', { at: NOW - 2 * DAY, bornAt: NOW - 2 * DAY, stage: 'todo' })] });
    step(s, 'a', 'unknown', NOW - 2 * DAY);
    step(s, 'b', 'test', NOW - 2 * DAY);
    const col = column(s);
    expect(col.open).toEqual(['b | On test · not live yet', 'Line n1 | ']);
    expect(col.earlier).toEqual(['a | Finished, but where the result is was not said']);
    expect(agendaWaitingCount(s as never, look, NOW)).toBe(0);
  });
});
