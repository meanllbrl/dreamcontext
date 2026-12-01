/**
 * Today rows (owner 27 Nov, direction A): one press, one job; ↩ stages the row as a chip.
 * C1 askTarget, C4 the job's card block, the three-head message, C5 the send path ↩ relies on.
 */
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { aboutRowOf, askTarget } from '../../dashboard/src/components/sleepy/super/agendaGroups.js';
import { agendaAboutBlock, cardSelectionBlock, type AgendaRow } from '../../dashboard/src/components/sleepy/super/superHandover.js';
import { aboutHeads } from '../../dashboard/src/lib/superTypes.js';
import { refKey } from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import { insertRef, readScratch } from '../../dashboard/src/components/sleepy/chat/composerScratch.js';
import { __resetThreadFiltersForTests, pressThread, withThreadAbout } from '../../dashboard/src/components/sleepy/super/superThreadFilter.js';

const line = (over: Partial<AgendaRow> = {}): AgendaRow => ({ section: 'now', note: 'n7', text: 'Kitu ek satış ekranları', ...over } as AgendaRow);
const question = (over: Partial<AgendaRow> = {}): AgendaRow => ({ section: 'waiting', item: 'q-17', sid: 's1', chip: 'question', text: 'Kitu', line: 'Hangi fiyat?', ...over } as AgendaRow);

afterEach(() => { __resetThreadFiltersForTests(); });

describe('askTarget (C1): the one reference a Today row stages', () => {
  it('a line, question or owed row stages its own row; the verb follows askVerb', () => {
    expect(askTarget({ entry: { kind: 'line', live: true, row: line() } })).toEqual({ kind: 'row', row: line(), verb: 'write' });
    expect(askTarget({ entry: { kind: 'line', live: true, row: line({ section: 'waiting' }) } })?.verb).toBe('answer');
    expect(askTarget({ entry: { kind: 'question', live: true, row: question() } })?.verb).toBe('answer');
    expect(askTarget({ entry: { kind: 'owed', live: true, row: line({ owed: 'o-1' }) } })?.verb).toBe('write');
  });

  it('an archived line keeps archived: true (D7)', () => {
    const t = askTarget({ entry: { kind: 'line', live: false, row: line() } });
    expect(t?.kind === 'row' && t.row.archived).toBe(true);
    expect(aboutRowOf({ kind: 'line', live: false, row: line() })?.archived).toBe(true);
  });

  it('approval, task, recall and sync rows have no ↩', () => {
    for (const kind of ['approval', 'task', 'recall', 'sync', 'team'] as const) expect(askTarget({ entry: { kind, live: true, row: line() } }), kind).toBeNull();
  });

  it('a job waiting on him stages its question (Answer), first, before its line or card (D5)', () => {
    const q = question();
    const t = askTarget({ job: { askRow: q, boundRow: line(), cardId: 'c-1', title: 'Kitu' } });
    expect(t).toEqual({ kind: 'row', row: q, verb: 'answer' });
    // The same block the question row's own ↩ stages: an item head with that id.
    const heads = aboutHeads(`${agendaAboutBlock(q)}\n\nizin ver`);
    expect(heads.map((h) => [h.kind, h.id])).toEqual([['item', 'q-17']]);
  });

  it('a queued question is not his: the job falls back to its line, then its card', () => {
    expect(askTarget({ job: { askRow: question({ chip: 'queued' }), boundRow: line(), title: 'Kitu' } })).toEqual({ kind: 'row', row: line(), verb: 'write' });
    expect(askTarget({ job: { askRow: question({ chip: 'queued' }), cardId: 'c-1', title: 'Kitu' } })).toEqual({ kind: 'card', id: 'c-1', title: 'Kitu', verb: 'write' });
  });

  it('a loose or member job names its card (Write); with no card, no ↩', () => {
    expect(askTarget({ job: { cardId: 'c-9', title: 'Funnel Masası v3' } })).toEqual({ kind: 'card', id: 'c-9', title: 'Funnel Masası v3', verb: 'write' });
    expect(askTarget({ job: { title: 'Funnel Masası v3' } })).toBeNull();
  });
});

describe('the job chip (C4): the card About block', () => {
  it('names the card and quotes the title; two jobs of one card are two chips, the same job twice one', () => {
    const a = cardSelectionBlock('team-turing', 'Kitu ek satış')!;
    const b = cardSelectionBlock('team-turing', 'Funnel Masası v3')!;
    expect(a.startsWith('[About card @card:team-turing]\nquote: ')).toBe(true);
    expect(refKey({ text: a })).not.toBe(refKey({ text: b }));
    const conv = 'conv-today-row-ask';
    expect(insertRef(conv, { id: 'a1', kind: 'about', name: 'Card: Kitu', text: a })).toBe('added');
    expect(insertRef(conv, { id: 'a2', kind: 'about', name: 'Card: Kitu', text: a })).toBe('flash');
    expect(insertRef(conv, { id: 'a3', kind: 'about', name: 'Card: Funnel', text: b })).toBe('added');
    expect(readScratch(conv).attachments.filter((x) => x.kind === 'about')).toHaveLength(2);
  });

  it('line, then job, then line: three heads in order, the middle one a card (AC5)', () => {
    const msg = [
      `${agendaAboutBlock(line({ note: 'n1', text: 'Fiyat testi' }))}\n\nne zaman?`,
      `${cardSelectionBlock('chat-s2', 'Funnel Masası v3')}\n\nW1 bugün biter mi?`,
      `${agendaAboutBlock(line({ note: 'n3', text: 'Kitu staging' }))}\n\nlinki at`,
    ].join('\n\n');
    expect(aboutHeads(msg).map((h) => [h.kind, h.id])).toEqual([['note', 'n1'], ['card', 'chat-s2'], ['note', 'n3']]);
  });
});

describe('the send path ↩ relies on (C5, unchanged)', () => {
  const SID = 'sup-today-ask';
  const x = agendaAboutBlock(line({ note: 'n5', text: 'X' }));
  const filterX = () => pressThread(SID, { rowKey: 'row-n5', key: { note: 'n5', refs: [], sent: [], label: 'X' }, about: x });

  it('filter X with his own chip: the message goes as he composed it', () => {
    filterX();
    const mine = `${cardSelectionBlock('chat-s2', 'Funnel')}\n\nsoru`;
    expect(withThreadAbout(SID, mine, { ownAbout: true })).toBe(mine);
  });

  it('filter X, the message already holds X: unchanged; no chip: X first', () => {
    filterX();
    expect(withThreadAbout(SID, `${x}\n\nsoru`)).toBe(`${x}\n\nsoru`);
    expect(withThreadAbout(SID, 'soru')).toBe(`${x}\n\nsoru`);
  });

  it('the composer still tells the filter about his own About chips', async () => {
    const src = await readFile(new URL('../../dashboard/src/components/sleepy/chat/Composer.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/withThreadAbout\(session\.claudeId, out\.message, \{ slash, ownAbout: readScratch\(convId\)\.attachments\.some\(\(a\) => a\.kind === 'about' && !isChatReply\(a\)/);
  });
});
