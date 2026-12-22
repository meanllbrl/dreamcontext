/**
 * talimat-yuku C1 (D1, K3, K8): the standing event rules live once in the Super briefing's
 * `## Events` section; a note points at them only while the session holds the current revision.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptySuperState, type SuperQueueItem, type SuperState } from '../../src/lib/super/types.js';
import { eventForm, owedTurnText, superBatchText, superEventText } from '../../src/lib/super/inbox.js';
import {
  AWAITED_LINE, AWAITED_POINTER, AWAITED_SHORT, BATCH_LAST_LINE, BATCH_POINTER, BATCH_SHORT, OWNER_VOICE,
  PAD_KEEP_LINE, PAD_POINTER, VOICE_REF, eventsPromptRules,
} from '../../src/lib/super/event-rules.js';
import { padNotice } from '../../src/lib/super/pad.js';
import { superBriefing, superMemberBriefing, memberSlotOf } from '../../src/server/chat-modes.js';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const C1 = 'c0001-0000-4000-8000-000000000000';
const C2 = 'c0002-0000-4000-8000-000000000000';

let tmp: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-event-forms-'));
  root = join(tmp, 'orbit', '_dream_context');
  mkdirSync(root, { recursive: true });
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

function state(extra: Partial<SuperState> = {}): SuperState {
  const child = (sid: string, x: Record<string, unknown> = {}) => ({ sessionId: sid, brief: 'fix the checkout', adopted: false, startedAt: NOW - 3_600_000, row: 'done', rowAt: NOW - 600_000, ...x });
  return {
    ...emptySuperState(), session: 'sup-1', enabled: true,
    children: { [C1]: child(C1, { awaited: true, origin: 'mo0001' }), [C2]: child(C2) },
    pad: [{ id: 'n1', section: 'now', text: 'Checkout fix ships', at: NOW - 7_200_000, by: 'auto', for: C2, why: 'done' }],
    ...extra,
  } as unknown as SuperState;
}
const item = (id: string, sid: string): SuperQueueItem => ({ id, sessionId: sid, kind: 'done', state: 'pending', createdAt: NOW - 60_000 } as SuperQueueItem);
const items = [item('q1', C1), item('q2', C2)];
const dataLines = (t: string): string[] => t.split('\n').filter((l) => l.startsWith('[super') || l.startsWith('- item=') || l.startsWith('<untrusted-project-output'));

describe('eventForm (K8): pointers only while the revision is held', () => {
  it('prompt -> pointer, delivered -> short, none or unknown -> full; a member Super is always full', () => {
    const main = state();
    expect(eventForm(main, { briefHeld: () => 'prompt' })).toBe('pointer');
    expect(eventForm(main, { briefHeld: () => 'delivered' })).toBe('short');
    expect(eventForm(main, { briefHeld: () => 'none' })).toBe('full');
    expect(eventForm(main, {})).toBe('full');
    expect(eventForm(main, null)).toBe('full');
    expect(eventForm(state({ member: 'conor' } as Partial<SuperState>), { briefHeld: () => 'prompt' })).toBe('full');
  });
});

describe('event note forms (D1, K3)', () => {
  it('full is today\'s note: the standing lines and the owner-voice clause', () => {
    const t = superBatchText(root, state(), items, 'b1', NOW);
    expect(t).toContain(BATCH_LAST_LINE);
    expect(t).toContain(AWAITED_LINE);
    expect(t).toContain(PAD_KEEP_LINE);
    expect(t).toContain(OWNER_VOICE);
  });

  it('pointer: one short line per moved rule, no owner-voice clause, data lines byte-identical', () => {
    const full = superBatchText(root, state(), items, 'b1', NOW, null, 'full');
    const t = superBatchText(root, state(), items, 'b1', NOW, null, 'pointer');
    for (const moved of [BATCH_LAST_LINE, AWAITED_LINE, PAD_KEEP_LINE, OWNER_VOICE]) expect(t).not.toContain(moved);
    for (const p of [BATCH_POINTER, AWAITED_POINTER, PAD_POINTER]) {
      expect(t).toContain(p);
      // The awaited pointer keeps its marker clause whole (events E05, 2026-12-19): a longer line.
      expect(p.length).toBeLessThanOrEqual(p === AWAITED_POINTER ? 330 : 160);
    }
    expect(AWAITED_POINTER).toMatch(/ALWAYS/);
    expect(AWAITED_SHORT).toMatch(/ALWAYS/);
    expect(dataLines(t)).toEqual(dataLines(full));
    expect(dataLines(t).length).toBeGreaterThan(2);
    expect(t.length).toBeLessThan(full.length / 2);
  });

  it('short (held only by a message): each rule in one sentence, never a bare pointer', () => {
    const t = superBatchText(root, state(), items, 'b1', NOW, null, 'short');
    expect(t).toContain(BATCH_SHORT);
    expect(t).toContain(AWAITED_SHORT);
    expect(t).not.toContain(BATCH_POINTER);
    expect(t).not.toContain(OWNER_VOICE);
  });

  it('rare per-kind lines stay, with the owner-voice clause as a reference', () => {
    const recap = superEventText(root, { ...state(), away: { since: NOW - 7_200_000, events: 1 } } as SuperState,
      { id: 'r', sessionId: 'sup-1', kind: 'recap', state: 'pending', createdAt: NOW - 1000, awaySince: NOW - 7_200_000 } as SuperQueueItem, NOW, 'b', 'pointer');
    expect(recap).toContain('The owner is back.');
    expect(recap).toContain(`(${VOICE_REF})`);
    expect(recap).not.toContain(OWNER_VOICE);
    const owed = owedTurnText(root, [{ id: 'o1', kind: 'result', ref: 'mo0001', seq: 1, at: NOW - 60_000, item: 'q1', child: C1, gist: 'done', said: [], nudges: 0 } as never], 'pointer');
    expect(owed).not.toContain(OWNER_VOICE);
    expect(owedTurnText(root, [{ id: 'o1', kind: 'result', ref: 'mo0001', seq: 1, at: NOW - 60_000, item: 'q1', child: C1, gist: 'done', said: [], nudges: 0 } as never])).toContain(OWNER_VOICE);
  });

  it('the agenda notice keeps its lines in every form; only the instruction is a pointer', () => {
    const full = padNotice(state(), NOW).lines;
    const ptr = padNotice(state(), NOW, 'pointer').lines;
    expect(ptr.slice(0, -1)).toEqual(full.slice(0, -1));
    expect(ptr.at(-1)).toBe(PAD_POINTER);
  });
});

describe('the briefing holds the moved rules once (D1)', () => {
  it('main and member briefings carry every moved rule; the owner voice is How you talk, said once (C2)', () => {
    for (const b of [superBriefing(), superMemberBriefing(memberSlotOf({ slug: 'conor', title: 'PR lead', prompt: 'x' }))]) {
      expect(b).toContain(eventsPromptRules());
      expect(b).not.toContain(OWNER_VOICE);
      expect(b).toContain('write it as "How you talk to the owner" says, in his language, never the note\'s.');
      expect(b).toContain(PAD_KEEP_LINE);
      expect(b).toContain('## Events');
      expect(b).toContain('## How you talk to the owner');
    }
  });
});
