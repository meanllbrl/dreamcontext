/**
 * The agenda keeps itself true (owner 2026-10-27: "the agenda goes stale" — a job finished
 * before noon and its Now line stayed under Now until he asked; the Super forgot to close it):
 *  - a Now line linked to a job (`note add now --for <child>`, `delegate --note`) moves to Done by
 *    itself when that child is done, ended or gone (`by: 'auto'`, `why`), and back to Now when it
 *    works again — on every write of the record;
 *  - a line the owner moved by hand (`POST /api/super/pad`, `by: 'owner'`) is never moved by the
 *    server again; a line the super moved itself (`note done`) is its own;
 *  - a Now line with no job, unchanged for PAD_STALE_MS, is flagged in `super state` and told in
 *    the next event batch once (`[agenda]`), with every auto move; `note keep` clears the flag.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { readSuperState, resetSuperIndex, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { _resetSuperInbox, superBatchText, superEventText, writeSuper } from '../../src/lib/super/inbox.js';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { resetWindowControl } from '../../src/lib/window-control.js';
import { markPadTold, padAwaitsOwner, padDayStart, padNotice, padRolledOff, padStale, padUnconfirmed, settlePad } from '../../src/lib/super/pad.js';
import { agendaPinHtml } from '../../src/server/telegram/sade.js';
import { PAD_STALE_MS, emptySuperState, type SuperChild, type SuperPadItem, type SuperState } from '../../src/lib/super/types.js';
import { SUPER_OWNER_HANDLERS, SUPER_VERB_HANDLERS, type SuperCaller } from '../../src/server/routes/super.js';
import { agendaWaitingCount, superNotepad } from '../../dashboard/src/components/sleepy/super/superHandover.js';

const SESSION = 'sess-pad';
const KID = 'kid-1';
const NOW = 10 * PAD_STALE_MS;

const child = (extra: Partial<SuperChild> = {}): SuperChild => ({ sessionId: KID, brief: 'Board layout', adopted: false, startedAt: 1, row: 'working', ...extra });
const line = (extra: Partial<SuperPadItem> = {}): SuperPadItem => ({ id: 'n1', section: 'now', text: 'Task board layout and sprints', at: NOW - 1000, ...extra });
function state(extra: Partial<SuperState> = {}): SuperState {
  return { ...emptySuperState(), session: SESSION, enabled: true, children: { [KID]: child() }, pad: [line()], ...extra };
}

describe('settlePad: a linked Now line follows its job', () => {
  // ajanda-sahte-bitti (2 Dec, a teammate: "bu aradaki iş bitmedi daha aslında bitmiş gibi
  // kapatıyo"): "put the pictures on this Mac" went to Done as "closed by itself" the moment its
  // job ended, while the pictures were not on his Mac yet. A job ending is not the owner's
  // outcome: the line stays in Now, marked, until the Super closes or keeps it.
  it('never closes itself when its job ends: it stays in Now, marked for the Super (done, ended, gone, left the record)', () => {
    const cases: Array<[string, Partial<SuperState>]> = [
      ['done', { children: { [KID]: child({ row: 'done' }) } }],
      ['ended', { children: { [KID]: child({ row: 'working', endedAt: 5 }) } }],
      ['gone', { children: { [KID]: child({ row: 'gone' }) } }],
      ['gone', { children: {} }],
    ];
    for (const [why, extra] of cases) {
      const s = state({ pad: [line({ text: 'Karşılama kapak duvarı görsellerini bu Mac\'e koymak', for: KID, toldAt: NOW - 10 })], ...extra });
      expect(settlePad(s, NOW)).toBe(true);
      expect(s.pad).toEqual([{ id: 'n1', section: 'now', text: 'Karşılama kapak duvarı görsellerini bu Mac\'e koymak', at: NOW, for: KID, by: 'auto', why }]);
      // Settled once: the next write moves nothing.
      expect(settlePad(s, NOW + 1)).toBe(false);
      // The card shows it under Now, never as "closed by itself" under Done.
      const rows = superNotepad({ queue: [], pad: s.pad }, { live: () => null, titleFor: (x: string) => x, superTitle: 'Super' }, NOW + 1);
      expect(rows.done).toEqual([]);
      expect(rows.now.map((r) => [r.note, !!r.auto])).toEqual([['n1', false]]);
    }
  });

  it('the Super is told once to close it when the outcome is reached or keep it', () => {
    const s = state({ children: { [KID]: child({ row: 'done' }) }, pad: [line({ for: KID })] });
    settlePad(s, NOW);
    const n = padNotice(s, NOW + 1);
    expect(n.ids).toEqual(['n1']);
    const text = n.lines.join('\n');
    expect(text).toContain(`note=n1: its job (child=${KID}) is done, and the line stays in Now`);
    expect(text).toContain('`dreamcontext super note done n1 --reached');
    expect(text).toContain('`dreamcontext super note keep n1 --left');
    markPadTold(s, n.ids, NOW + 1);
    expect(padNotice(s, NOW + 2).ids).toEqual([]);
  });

  it('a line whose job ended and that nobody closed folds stale like a jobless one', () => {
    const s = state({ children: { [KID]: child({ row: 'done' }) }, pad: [line({ for: KID })] });
    settlePad(s, NOW);
    expect(padStale(s.pad![0], NOW + PAD_STALE_MS - 1)).toBe(false);
    expect(padStale(s.pad![0], NOW + PAD_STALE_MS)).toBe(true);
    const rows = superNotepad({ queue: [], pad: s.pad }, { live: () => null, titleFor: (x: string) => x, superTitle: 'Super' }, NOW + PAD_STALE_MS);
    expect(rows.now.map((r) => [r.note, !!r.stale])).toEqual([['n1', true]]);
  });

  it('a marked line loses its mark when its job works again', () => {
    const s = state({ pad: [line({ for: KID, by: 'auto', why: 'done', toldAt: NOW })] });
    expect(settlePad(s, NOW + 1)).toBe(true);
    expect(s.pad).toEqual([{ id: 'n1', section: 'now', text: 'Task board layout and sprints', at: NOW + 1, for: KID }]);
  });

  it('stays in Now while the job works, asks, waits on the owner or is stuck', () => {
    for (const row of ['working', 'asking', 'waiting', 'stuck'] as const) {
      const s = state({ children: { [KID]: child({ row }) }, pad: [line({ for: KID })] });
      expect(settlePad(s, NOW)).toBe(false);
      expect(s.pad?.[0].section).toBe('now');
    }
  });

  it('an auto-closed line comes back to Now when the job works again; the super\'s own Done line does not', () => {
    const s = state({ pad: [line({ section: 'done', for: KID, by: 'auto', why: 'done', toldAt: NOW })] });
    expect(settlePad(s, NOW + 1)).toBe(true);
    expect(s.pad).toEqual([{ id: 'n1', section: 'now', text: 'Task board layout and sprints', at: NOW + 1, for: KID }]);
    const mine = state({ pad: [line({ section: 'done', for: KID })] });
    expect(settlePad(mine, NOW)).toBe(false);
  });

  it('a line relinked to a successor (`delegate --succeeds`) follows the new child back to Now', () => {
    const s = state({ children: { [KID]: child({ row: 'done', endedAt: 4 }), 'kid-2': child({ sessionId: 'kid-2', row: 'working' }) },
      pad: [line({ section: 'done', for: KID, by: 'auto', why: 'ended' })] });
    s.pad = s.pad!.map((p) => (p.for === KID ? { ...p, for: 'kid-2' } : p));
    expect(settlePad(s, NOW)).toBe(true);
    expect(s.pad[0]).toEqual({ id: 'n1', section: 'now', text: 'Task board layout and sprints', at: NOW, for: 'kid-2' });
  });

  it('a row cleared for a moment (a gone child starting again) does not flip a closed line back', () => {
    const s = state({ children: { [KID]: child({ row: undefined }) }, pad: [line({ section: 'done', for: KID, by: 'auto', why: 'gone' })] });
    expect(settlePad(s, NOW)).toBe(false);
    expect(s.pad?.[0].section).toBe('done');
  });

  it('a linked line the owner put back goes stale like a jobless one', () => {
    expect(padStale(line({ for: KID, by: 'owner', at: NOW - PAD_STALE_MS }), NOW)).toBe(true);
    expect(padStale(line({ for: KID, at: NOW - PAD_STALE_MS }), NOW)).toBe(false);
  });

  it('never moves a line the owner moved by hand, nor a line with no job', () => {
    const owner = state({ children: { [KID]: child({ row: 'done' }) }, pad: [line({ for: KID, by: 'owner' })] });
    expect(settlePad(owner, NOW)).toBe(false);
    expect(owner.pad?.[0]).toMatchObject({ section: 'now', by: 'owner' });
    const free = state({ children: { [KID]: child({ row: 'done' }) } });
    expect(settlePad(free, NOW)).toBe(false);
  });

  it('runs on every write of the record: a row that finishes marks its line in the same write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'super-pad-'));
    const root = join(dir, 'acme', '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    try {
      writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify(state({ pad: [line({ for: KID })] })));
      const after = await writeSuper(root, (s) => { s.children[KID].row = 'done'; });
      expect(after.pad?.[0]).toMatchObject({ section: 'now', by: 'auto', why: 'done', for: KID });
      // The store keeps the new fields.
      expect((await readSuperState(root)).pad?.[0]).toMatchObject({ section: 'now', by: 'auto', why: 'done', for: KID });
    } finally {
      _resetSuperInbox();
      resetSuperIndex();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('settlePad: a Waiting line about a running job (then: waiting)', () => {
  const later = (extra: Partial<SuperPadItem> = {}) => line({ for: KID, then: 'waiting', ...extra });
  it('stays a Now line while the job runs, so nothing counts it as waiting on him', () => {
    for (const row of ['working', 'asking', 'waiting', 'stuck'] as const) {
      const s = state({ children: { [KID]: child({ row }) }, pad: [later()] });
      expect(settlePad(s, NOW)).toBe(false);
      expect(padAwaitsOwner(s.pad![0], NOW)).toBe(false);
    }
  });
  it('moves to Waiting (never Done) when the job is done, ended or gone, stamped now; back with the job', () => {
    for (const extra of [{ row: 'done' as const }, { endedAt: 5 }, { row: 'gone' as const }]) {
      const s = state({ children: { [KID]: child(extra) }, pad: [later({ stage: 'almost', toldAt: NOW - 10 })] });
      expect(settlePad(s, NOW)).toBe(true);
      expect(s.pad![0]).toMatchObject({ section: 'waiting', at: NOW, by: 'auto', then: 'waiting', for: KID });
      expect(s.pad![0].stage).toBeUndefined();
      expect(s.pad![0].toldAt).toBeUndefined();
      expect(padAwaitsOwner(s.pad![0], NOW)).toBe(true);
    }
    const s = state({ pad: [later({ section: 'waiting', by: 'auto', why: 'done' })] });
    expect(settlePad(s, NOW)).toBe(true);
    expect(s.pad![0]).toEqual({ id: 'n1', section: 'now', text: 'Task board layout and sprints', at: NOW, for: KID, then: 'waiting' });
  });
  it('the owner\'s hand and the Super\'s own Waiting move stand', () => {
    const owner = state({ children: { [KID]: child({ row: 'done' }) }, pad: [later({ by: 'owner' })] });
    expect(settlePad(owner, NOW)).toBe(false);
    const own = state({ pad: [later({ section: 'waiting' })] });
    expect(settlePad(own, NOW)).toBe(false);
  });
  it('the move is told once; on a later day it is asked about as an unconfirmed line, not as a move', () => {
    const s = state({ pad: [later({ section: 'waiting', by: 'auto', why: 'done', at: NOW })] });
    expect(padNotice(s, NOW).lines[1]).toContain('moved Now -> Waiting by itself');
    markPadTold(s, ['n1'], NOW);
    expect(padNotice(s, NOW).lines).toEqual([]);
    const tomorrow = padDayStart(NOW) + 36 * 3600_000;
    expect(padNotice(s, tomorrow).lines[1]).toContain('since an earlier day');
  });
});

describe('padNotice: what the next event batch tells the super, once', () => {
  it('tells an auto move once, then not again', () => {
    const s = state({ pad: [line({ section: 'done', for: KID, by: 'auto', why: 'done', at: NOW })] });
    const n = padNotice(s, NOW + 5);
    expect(n.ids).toEqual(['n1']);
    expect(n.lines.join('\n')).toContain(`note=n1 moved Now -> Done by itself: its job (child=${KID}) is done`);
    markPadTold(s, n.ids, NOW + 5);
    expect(padNotice(s, NOW + 6).ids).toEqual([]);
  });

  it('flags a jobless Now line unchanged for PAD_STALE_MS, once', () => {
    const s = state({ pad: [line({ at: NOW - PAD_STALE_MS })] });
    expect(padStale(s.pad![0], NOW)).toBe(true);
    expect(padStale(s.pad![0], NOW - 1)).toBe(false);
    expect(padStale({ ...s.pad![0], for: KID }, NOW)).toBe(false);
    const n = padNotice(s, NOW);
    expect(n.ids).toEqual(['n1']);
    expect(n.lines.join('\n')).toContain('has stood in Now unchanged for 120 min and nothing moves it');
    markPadTold(s, n.ids, NOW);
    expect(padNotice(s, NOW + PAD_STALE_MS - 1).ids).toEqual([]);
    expect(padNotice(s, NOW + 10 * PAD_STALE_MS).ids).toEqual([]);
  });

  it('rides in the `[super events]` text, and nothing is added when the pad is fine', () => {
    const item = { id: 'q-1', sessionId: KID, kind: 'done' as const, state: 'pending' as const, createdAt: 1 };
    const moved = state({ pad: [line({ section: 'done', for: KID, by: 'auto', why: 'done', at: NOW })] });
    const text = superBatchText('/tmp/acme/_dream_context', moved, [item], 'b-1', NOW + 1);
    expect(text).toContain('[agenda] The owner reads these lines on his agenda card:');
    expect(text).toContain('`dreamcontext super note keep <id>`');
    expect(superBatchText('/tmp/acme/_dream_context', state(), [item], 'b-1', NOW + 1)).not.toContain('[agenda]');
  });
});

describe('the card reads the same record', () => {
  it('marks an auto-closed line and a stale line', () => {
    const look = { live: () => null, titleFor: (s: string) => s, superTitle: 'Super' };
    const rows = superNotepad({ queue: [], pad: [
      line({ id: 'n1', at: NOW - PAD_STALE_MS }),
      line({ id: 'n2', text: 'Linked', for: KID, at: NOW - PAD_STALE_MS }),
      line({ id: 'n3', text: 'Closed', section: 'done', for: KID, by: 'auto', why: 'done', at: NOW }),
    ] }, look, NOW);
    expect(rows.now.map((r) => [r.note, !!r.stale])).toEqual([['n1', true], ['n2', false]]);
    expect(rows.done.map((r) => [r.note, !!r.auto])).toEqual([['n3', true]]);
  });
});

// ─── A new day (owner 2026-10-28: "is the agenda current?" — yesterday's Done sat under today) ──

describe('a new day keeps the agenda current', () => {
  // 10:00 local on a real day; the day before, 15:00.
  const TODAY = new Date(2026, 9, 28, 10, 0).getTime();
  const YESTERDAY = new Date(2026, 9, 27, 15, 0).getTime();
  const look = { live: () => null, titleFor: (s: string) => s, superTitle: 'Super' };

  it('padDayStart is local midnight', () => {
    expect(padDayStart(TODAY)).toBe(new Date(2026, 9, 28).getTime());
  });

  it('drops every earlier day\'s Done line on the next write, his own move too (it is kept in its day); today\'s stays', () => {
    const s = state({ children: {}, pad: [
      line({ id: 'n1', section: 'done', at: YESTERDAY }),
      line({ id: 'n2', section: 'done', by: 'auto', why: 'done', at: YESTERDAY }),
      line({ id: 'n3', section: 'done', at: TODAY - 1000 }),
      line({ id: 'n4', section: 'done', by: 'owner', at: YESTERDAY }),
      line({ id: 'n5', section: 'waiting', at: YESTERDAY }),
    ] });
    expect(padRolledOff(s.pad![0], TODAY)).toBe(true);
    expect(settlePad(s, TODAY)).toBe(true);
    expect(s.pad!.map((p) => p.id)).toEqual(['n3', 'n5']);
    expect(settlePad(s, TODAY)).toBe(false);
  });

  it('a Super Waiting line from an earlier day is unconfirmed from the day\'s start, a linked one too; today\'s and his own are not', () => {
    expect(padUnconfirmed(line({ section: 'waiting', at: YESTERDAY }), TODAY)).toBe(true);
    expect(padUnconfirmed(line({ section: 'waiting', at: YESTERDAY, for: KID }), TODAY)).toBe(true);
    // Just before midnight is already an earlier day: no PAD_STALE_MS wait for a Waiting line.
    expect(padUnconfirmed(line({ section: 'waiting', at: padDayStart(TODAY) - 1000 }), padDayStart(TODAY) + 1000)).toBe(true);
    expect(padUnconfirmed(line({ section: 'waiting', at: TODAY - PAD_STALE_MS - 1 }), TODAY)).toBe(false);
    expect(padUnconfirmed(line({ section: 'waiting', at: YESTERDAY, author: 'owner' }), TODAY)).toBe(false);
    expect(padUnconfirmed(line({ section: 'now', at: YESTERDAY }), TODAY)).toBe(false);
    expect(padStale(line({ section: 'waiting', at: YESTERDAY, for: KID }), TODAY)).toBe(true);
    expect(padStale(line({ section: 'waiting', at: YESTERDAY, author: 'owner' }), TODAY)).toBe(false);
  });

  it('padAwaitsOwner: only his own Waiting lines and the Super\'s of today wait on him', () => {
    expect(padAwaitsOwner(line({ section: 'waiting', at: TODAY - 1000 }), TODAY)).toBe(true);
    expect(padAwaitsOwner(line({ section: 'waiting', at: YESTERDAY, author: 'owner' }), TODAY)).toBe(true);
    expect(padAwaitsOwner(line({ section: 'waiting', at: YESTERDAY }), TODAY)).toBe(false);
    expect(padAwaitsOwner(line({ section: 'now', at: TODAY - 1000 }), TODAY)).toBe(false);
  });

  it('an unconfirmed Waiting line is asked about once a DAY: told today stays quiet, told yesterday is asked again', () => {
    const ask = (toldAt?: number) => padNotice(state({ pad: [line({ id: 'n7', section: 'waiting', at: YESTERDAY - 60_000, text: 'Restart the app', ...(toldAt ? { toldAt } : {}) })] }), TODAY);
    const first = ask();
    expect(first.ids).toEqual(['n7']);
    expect(first.lines.join('\n')).toContain('note=n7 has stood in Waiting since an earlier day');
    expect(first.lines.join('\n')).toContain('try it later / once installed');
    expect(ask(padDayStart(TODAY) + 1000).ids).toEqual([]);
    expect(ask(YESTERDAY).ids).toEqual(['n7']);
    // markPadTold stamps it today: the same day's next batch is quiet.
    const s = state({ pad: [line({ id: 'n7', section: 'waiting', at: YESTERDAY })] });
    markPadTold(s, ['n7'], TODAY);
    expect(padNotice(s, TODAY + 60_000).ids).toEqual([]);
    expect(padNotice(s, TODAY + 24 * 3600_000).ids).toEqual(['n7']);
    // His own line is never asked about.
    expect(padNotice(state({ pad: [line({ id: 'n8', section: 'waiting', at: YESTERDAY, author: 'owner' })] }), TODAY).ids).toEqual([]);
  });

  it('the card hides an earlier day\'s Done line and moves an unconfirmed Waiting line out of Waiting on you, like the server', () => {
    const rows = superNotepad({ queue: [], pad: [
      line({ id: 'n1', section: 'done', at: YESTERDAY }),
      line({ id: 'n2', section: 'done', at: TODAY - 1000 }),
      line({ id: 'n3', section: 'done', by: 'owner', at: YESTERDAY }),
      line({ id: 'n4', section: 'waiting', at: YESTERDAY }),
      line({ id: 'n5', section: 'waiting', at: TODAY - 1000 }),
      line({ id: 'n6', section: 'waiting', at: YESTERDAY, author: 'owner' }),
    ] }, look, TODAY);
    expect(rows.done.map((r) => r.note)).toEqual(['n2']);
    expect(rows.waiting.map((r) => [r.note, !!r.stale])).toEqual([['n5', false], ['n6', false]]);
    expect(rows.unconfirmed.map((r) => [r.note, r.section, !!r.stale])).toEqual([['n4', 'waiting', true]]);
    expect(agendaWaitingCount({ queue: [], pad: [line({ id: 'n4', section: 'waiting', at: YESTERDAY }), line({ id: 'n5', section: 'waiting', at: TODAY - 1000 })] }, look, TODAY)).toBe(1);
  });

  it('Telegram counts by the same rule: the pin and the agenda drop an unconfirmed Waiting line', () => {
    const pin = agendaPinHtml({ pad: [line({ id: 'n4', section: 'waiting', at: YESTERDAY, text: 'Try the old DMG' }), line({ id: 'n5', section: 'waiting', at: TODAY - 1000, text: 'Pick a paywall' })] }, TODAY, 'tr')!;
    expect(pin).toContain('Pick a paywall');
    expect(pin).not.toContain('Try the old DMG');
  });

  it('a recap and a handover turn carry the agenda check; a fresh turn does not', () => {
    const s = state({ children: {}, pad: [line({ id: 'n8', at: TODAY - 3 * PAD_STALE_MS })] });
    const item = (kind: 'recap' | 'handover' | 'fresh') => ({ id: 'q-9', sessionId: SESSION, kind, state: 'pending' as const, createdAt: 1 });
    expect(superEventText('/tmp/acme/_dream_context', s, item('recap'), TODAY)).toContain('note=n8 has stood in Now');
    expect(superEventText('/tmp/acme/_dream_context', s, item('handover'), TODAY)).toContain('[agenda]');
    expect(superEventText('/tmp/acme/_dream_context', s, item('fresh'), TODAY)).not.toContain('[agenda]');
    expect(superEventText('/tmp/acme/_dream_context', state({ children: {}, pad: [] }), item('recap'), TODAY)).not.toContain('[agenda]');
  });
});

// ─── The verbs and the owner's route ──────────────────────────────────────────

let dir: string;
let root: string;
const savedDesktop = process.env.DREAMCONTEXT_DESKTOP;

function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}
async function verb(name: keyof typeof SUPER_VERB_HANDLERS, body: Record<string, unknown>) {
  const r = res();
  const caller = { token: 't', who: { contextRoot: root }, state: await readSuperState(root) } as unknown as SuperCaller;
  await SUPER_VERB_HANDLERS[name](caller, body, r);
  return r;
}
async function ownerPad(body: Record<string, unknown>) {
  const r = res();
  await SUPER_OWNER_HANDLERS.pad({} as never, r, root, body, 'main');
  return r;
}
const result = (r: { json: Record<string, unknown> }) => r.json.result as Record<string, unknown>;

describe('`super note add --for`, `note keep`, `note done` and the owner\'s hand', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'super-pad-verbs-'));
    root = join(dir, 'acme', '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    _resetChatRegistry();
    resetSuperIndex();
    _resetSuperInbox();
    resetWindowControl();
    process.env.DREAMCONTEXT_DESKTOP = '1';
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify(state({ pad: [] })));
  });
  afterEach(() => {
    _resetSuperInbox();
    resetSuperIndex();
    if (savedDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedDesktop;
    rmSync(dir, { recursive: true, force: true });
  });

  it('links a Now line to a child; refuses an unknown child, the super itself, and a non-Now section', async () => {
    const a = await verb('note-add', { section: 'now', text: 'Task board layout', for: KID });
    expect(result(a).note).toMatchObject({ id: 'n1', section: 'now', for: KID });
    expect((await verb('note-add', { section: 'now', text: 'x', for: 'nobody' })).json.error).toBe('unknown_child');
    expect((await verb('note-add', { section: 'now', text: 'x', for: SESSION })).json.error).toBe('unknown_child');
    expect((await verb('note-add', { section: 'done', text: 'x', for: KID })).json.error).toBe('invalid_args');
    // The owner's own chat and a job already over are refused (the line would come and go).
    await writeSuper(root, (s) => {
      s.children['own-1'] = { ...child({ sessionId: 'own-1' }), adopted: true };
      s.children['old-1'] = child({ sessionId: 'old-1', row: 'done' });
    });
    expect((await verb('note-add', { section: 'now', text: 'x', for: 'own-1' })).json.error).toBe('adopted');
    expect((await verb('note-add', { section: 'now', text: 'x', for: 'old-1' })).json.error).toBe('job_over');
    // The same line again with a link is the same note, now linked.
    await verb('note-add', { section: 'now', text: 'Plain line' });
    expect(result(await verb('note-add', { section: 'now', text: 'Plain line', for: KID })).note).toMatchObject({ id: 'n2', for: KID });
  });

  it('`note add waiting --for` sits with its running job (no count) and waits on him once the job ends', async () => {
    // Owner 27 Nov: "henüz bitmeyen iş waiting on you'da duruyor" (a reply he sends once the job ends).
    const text = 'Reply to MESA once the fix ships (with your yes)';
    const a = result(await verb('note-add', { section: 'waiting', text, for: KID })).note as SuperPadItem;
    expect(a).toMatchObject({ id: 'n1', section: 'now', for: KID, then: 'waiting' });
    let st = await readSuperState(root);
    expect(st.pad?.[0]).toMatchObject({ section: 'now', then: 'waiting' });
    expect(padAwaitsOwner(st.pad![0], Date.now())).toBe(false);
    expect(agendaWaitingCount({ queue: [], pad: st.pad }, { live: () => null, titleFor: (x: string) => x, superTitle: 'Super' }, Date.now())).toBe(0);
    // The Telegram pin lists it as going on (⏳), never as his (✋).
    expect(agendaPinHtml({ pad: st.pad }, Date.now(), 'tr')).toContain('⏳ Reply to MESA');
    expect(agendaPinHtml({ pad: st.pad }, Date.now(), 'tr')).not.toContain('✋');
    // The same words again are the same line; a plain twin written earlier gets the link.
    expect(result(await verb('note-add', { section: 'waiting', text, for: KID })).note).toMatchObject({ id: 'n1' });
    await verb('note-add', { section: 'waiting', text: 'Old plain wait' });
    expect(result(await verb('note-add', { section: 'waiting', text: 'Old plain wait', for: KID })).note).toMatchObject({ id: 'n2', section: 'now', then: 'waiting', for: KID });
    // A job already over is refused, like a Now line.
    await writeSuper(root, (x) => { x.children['old-1'] = child({ sessionId: 'old-1', row: 'done' }); });
    expect((await verb('note-add', { section: 'waiting', text: 'y', for: 'old-1' })).json.error).toBe('job_over');
    // The job ends: the line is his now, counted today, and the Super hears it once.
    await writeSuper(root, (x) => { x.children[KID].row = 'done'; });
    st = await readSuperState(root);
    const moved = st.pad!.find((p) => p.id === 'n1')!;
    expect(moved).toMatchObject({ section: 'waiting', by: 'auto', why: 'done', then: 'waiting', for: KID });
    expect(padAwaitsOwner(moved, Date.now())).toBe(true);
    expect(padNotice(st).lines.join('\n')).toContain('note=n1 moved Now -> Waiting by itself');
    // Kept by the Super as the notice asks: its own line now, never told "moved by itself" again.
    const kept = result(await verb('note-keep', { id: 'n1' })).note as SuperPadItem;
    expect(kept).toMatchObject({ section: 'waiting', then: 'waiting' });
    expect(kept.by).toBeUndefined();
    st = await readSuperState(root);
    expect(padNotice(st).ids).not.toContain('n1');
    expect(padAwaitsOwner(st.pad!.find((p) => p.id === 'n1')!, Date.now())).toBe(true);
  });

  it('`note add waiting --for` never takes over his own Waiting line of the same words', async () => {
    await writeSuper(root, (x) => { x.pad = [{ id: 'n1', section: 'waiting', text: 'Sign the contract', at: Date.now(), author: 'owner', by: 'owner' }]; x.padSeq = 1; });
    const a = result(await verb('note-add', { section: 'waiting', text: 'Sign the contract', for: KID })).note as SuperPadItem;
    expect(a.id).not.toBe('n1');
    const st = await readSuperState(root);
    expect(st.pad!.find((p) => p.id === 'n1')).toMatchObject({ section: 'waiting', author: 'owner' });
  });

  it('the linked line stays in Now when the child finishes, and the owner\'s hand settles it for good', async () => {
    await verb('note-add', { section: 'now', text: 'Task board layout', for: KID });
    await writeSuper(root, (s) => { s.children[KID].row = 'done'; });
    expect((await readSuperState(root)).pad?.[0]).toMatchObject({ section: 'now', by: 'auto', why: 'done' });
    const back = await ownerPad({ id: 'n1', section: 'now' });
    expect(back.status).toBe(200);
    expect((back.json.state as SuperState).pad?.[0]).toMatchObject({ section: 'now', by: 'owner' });
    // Another write with the child still done: the owner's move stands.
    await writeSuper(root, (s) => { s.children[KID].brief = 'still done'; });
    expect((await readSuperState(root)).pad?.[0]).toMatchObject({ section: 'now', by: 'owner' });
    expect((await ownerPad({ id: 'n9', section: 'done' })).status).toBe(404);
    expect((await ownerPad({ id: 'n1', section: 'waiting' })).status).toBe(400);
  });

  it('`note done` makes the line the super\'s own: no longer the server\'s to move back', async () => {
    await verb('note-add', { section: 'now', text: 'Task board layout', for: KID });
    await writeSuper(root, (s) => { s.children[KID].row = 'done'; });
    expect(result(await verb('note-done', { id: 'n1', reached: 'The board shows the new layout' })).note).toEqual(expect.not.objectContaining({ by: 'auto' }));
    await writeSuper(root, (s) => { s.children[KID].row = 'working'; });
    expect((await readSuperState(root)).pad?.[0].section).toBe('done');
  });

  it('a job\'s line is never closed with its job: `note done` without --reached is refused (Tilki "Tema ayrı tahta", 2026-12-03)', async () => {
    // The child ended cleanly but reported it could not be done; the super closed the line with the job.
    await verb('note-add', { section: 'now', text: 'Tema ayrı tahta, calendar-design oradan okusun', for: KID });
    await writeSuper(root, (s) => { s.children[KID].row = 'done'; });
    const refused = await verb('note-done', { id: 'n1' });
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe('needs_reached');
    expect(String(refused.json.message)).toContain('note keep n1');
    // note status done is the same door.
    expect((await verb('note-status', { id: 'n1', status: 'done' })).json.error).toBe('needs_reached');
    expect((await readSuperState(root)).pad?.[0]).toMatchObject({ section: 'now', by: 'auto' });
    // A running job's line too: the job is not his outcome either.
    await writeSuper(root, (s) => { s.children['run-1'] = child({ sessionId: 'run-1', row: 'working' }); });
    await verb('note-add', { section: 'now', text: 'Video PR merged and live', for: 'run-1' });
    expect((await verb('note-done', { id: 'n2' })).json.error).toBe('needs_reached');
    // Blank words are no outcome.
    expect((await verb('note-done', { id: 'n1', reached: '   ' })).status).toBe(400);
  });

  it('`note done` on a line the server already moved to Done makes it the super\'s own, as before', async () => {
    await writeSuper(root, (x) => { x.pad = [{ id: 'n1', section: 'done', text: 'Answered', at: Date.now(), by: 'auto', why: 'answered', toldAt: Date.now() }]; x.padSeq = 1; });
    const n = result(await verb('note-done', { id: 'n1' })).note as SuperPadItem;
    expect(n).toMatchObject({ id: 'n1', section: 'done' });
    expect(n.by).toBeUndefined();
    expect(n.why).toBeUndefined();
    expect(n.toldAt).toBeUndefined();
  });

  it('`note done --reached` closes a job\'s line and keeps the words on it, until it leaves Done', async () => {
    await verb('note-add', { section: 'now', text: 'Ali Berke paketi 4.000₺', for: KID });
    await writeSuper(root, (s) => { s.children[KID].row = 'done'; });
    const done = result(await verb('note-done', { id: 'n1', reached: 'Borç 4.750 → 4.000, kayıtta' })).note as SuperPadItem;
    expect(done).toMatchObject({ section: 'done', reached: 'Borç 4.750 → 4.000, kayıtta' });
    expect(done.by).toBeUndefined();
    // Stored through the sanitizer (a Turkish arrow and letters survive), and a Done line needs nothing more.
    expect((await readSuperState(root)).pad?.[0].reached).toBe('Borç 4.750 → 4.000, kayıtta');
    expect((await verb('note-done', { id: 'n1' })).status).toBe(200);
    expect((await verb('note-status', { id: 'n1', status: 'done' })).status).toBe(200);
    expect((await readSuperState(root)).pad?.[0].reached).toBe('Borç 4.750 → 4.000, kayıtta');
    // New words on a Done line replace the old ones, on both doors.
    expect(result(await verb('note-done', { id: 'n1', reached: 'Kayıtta, hoca gördü' })).note).toMatchObject({ reached: 'Kayıtta, hoca gördü' });
    expect(result(await verb('note-status', { id: 'n1', status: 'done', reached: 'Borç 4.750 → 4.000, kayıtta' })).note).toMatchObject({ reached: 'Borç 4.750 → 4.000, kayıtta' });
    // Put back to Now: the words go with Done.
    const back = result(await verb('note-status', { id: 'n1', status: 'in-progress' })).note as SuperPadItem;
    expect(back.reached).toBeUndefined();
    expect((await verb('note-status', { id: 'n1', status: 'waiting', reached: 'x' })).status).toBe(400);
    // A line with no job closes as before.
    await verb('note-add', { section: 'now', text: 'Plain line' });
    expect((await verb('note-done', { id: 'n2' })).status).toBe(200);
    // note status done --reached on a job line.
    await writeSuper(root, (s) => { s.children['run-2'] = child({ sessionId: 'run-2', row: 'working' }); });
    await verb('note-add', { section: 'now', text: 'Third', for: 'run-2' });
    expect(result(await verb('note-status', { id: 'n3', status: 'done', reached: 'Live on the site' })).note).toMatchObject({ section: 'done', reached: 'Live on the site' });
  });

  it('`note keep` on a line whose job ended: the work goes on past that job, the line is never marked or told again', async () => {
    await verb('note-add', { section: 'now', text: 'Pictures on this Mac', for: KID });
    await writeSuper(root, (s) => { s.children[KID].row = 'done'; });
    // Finished work is kept only with what is left of it (24 Dec).
    const refused = await verb('note-keep', { id: 'n1' });
    expect(refused.json.error).toBe('needs_left');
    expect((await readSuperState(root)).pad?.[0].for).toBe(KID);
    const kept = result(await verb('note-keep', { id: 'n1', left: 'Copy the pictures over, the Super does it' })).note as SuperPadItem;
    expect(kept).toMatchObject({ id: 'n1', section: 'now', left: 'Copy the pictures over, the Super does it' });
    expect(kept.for).toBeUndefined();
    expect(kept.by).toBeUndefined();
    const after = await writeSuper(root, (s) => { s.children[KID].brief = 'still done'; });
    expect(after.pad?.[0]).toMatchObject({ section: 'now' });
    expect(after.pad?.[0].by).toBeUndefined();
    expect(padNotice(after, Date.now()).ids).toEqual([]);
  });

  it('`note status` on a marked line whose job ended unlinks it too', async () => {
    await verb('note-add', { section: 'now', text: 'Pictures on this Mac', for: KID });
    await writeSuper(root, (s) => { s.children[KID].row = 'done'; });
    const set = result(await verb('note-status', { id: 'n1', status: 'almost-done' })).note as SuperPadItem;
    expect(set).toMatchObject({ section: 'now', stage: 'almost' });
    expect(set.for).toBeUndefined();
    const after = await writeSuper(root, (s) => { s.children[KID].brief = 'still done'; });
    expect(after.pad?.[0].by).toBeUndefined();
  });

  it('`super state` flags a stale line; `note keep` clears it', async () => {
    const old = Date.now() - PAD_STALE_MS - 60_000;
    await writeSuper(root, (s) => { s.pad = [line({ at: old })]; s.padSeq = 1; });
    const st = await verb('state', {});
    const pad = result(st).pad as Array<Record<string, unknown>>;
    expect(pad[0]).toMatchObject({ id: 'n1', stale: true });
    expect(pad[0].staleMin).toBeGreaterThanOrEqual(121);
    expect(result(st).padStale).toMatchObject({ ids: ['n1'] });
    expect(result(await verb('note-keep', { id: 'n1' })).note).toMatchObject({ id: 'n1', section: 'now' });
    const again = result(await verb('state', {}));
    expect((again.pad as Array<Record<string, unknown>>)[0].stale).toBeUndefined();
    expect(again.padStale).toBeUndefined();
    expect((await verb('note-keep', { id: 'n7' })).json.error).toBe('unknown_note');
  });
});
