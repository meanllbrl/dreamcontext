/**
 * C3 (plan centik-soru-dynamic r3): folded with an unanswered off-screen ask, the notch is the
 * COMPACT (the asker's face + a pink "?", the waiting number when 2+). ONE selector (`askFocus`,
 * a permission before a question) feeds the timed ask peek, the compact's face and the card a
 * hover opens; a hover plays no cue.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { COMPACT_EAR_W, QUIET_EAR_W, askFocus, foldedLook, offScreenAsks, peekIsLoud, readGlance, relTime } from '../../dashboard/src/components/assistant/notchModel.js';
import { peekItem } from '../../dashboard/src/components/assistant/NotchPeek.js';

type Row = { sessionId: string; vault: string; ask: { id: string; kind: 'permission' | 'question'; tool: string; text: string } | null; asker?: { kind: 'super' | 'member' | 'chat'; name: string } };
const q = (id: string, name = 'Super'): Row => ({ sessionId: id, vault: 'acme', ask: { id: `a-${id}`, kind: 'question', tool: '', text: 'soru?' }, asker: { kind: 'super', name } });
const p = (id: string, name = 'Claude'): Row => ({ sessionId: id, vault: 'tilki', ask: { id: `a-${id}`, kind: 'permission', tool: 'Bash', text: 'npm test' }, asker: { kind: 'chat', name } });
const ROLL = (asking: number, proposals = 0) => ({ asking, proposals });

describe('foldedLook', () => {
  it('peek open: never the compact', () => {
    expect(foldedLook(true, [q('s1')], ROLL(1)).kind).toBe('ears');
  });

  it('folded with an off-screen ask: the compact, "?" for one, the rollup number for 2+', () => {
    const one = foldedLook(false, [q('s1')], ROLL(1));
    expect(one).toMatchObject({ kind: 'compact', count: '?', focus: { kind: 'question', chat: { sessionId: 's1' } } });
    expect(foldedLook(false, [q('s1'), q('s2')], ROLL(2))).toMatchObject({ kind: 'compact', count: '2' });
    // The number is the rollup's (asks + proposals), the same as today's ear: it never drops from "3" to "?".
    expect(foldedLook(false, [q('s1')], ROLL(1, 2))).toMatchObject({ kind: 'compact', count: '3' });
    expect(foldedLook(false, [q('s1')], ROLL(12))).toMatchObject({ count: '9+' });
  });

  it('proposals only, or the ask is in the focused chat: today\'s asking ears', () => {
    expect(foldedLook(false, [], ROLL(0, 1)).kind).toBe('ears');
    const focused = offScreenAsks([q('s1')], 's1');
    expect(foldedLook(false, focused, ROLL(1)).kind).toBe('ears');
  });

  it('nothing waiting: today\'s pill; answering removes the compact', () => {
    expect(foldedLook(false, [], ROLL(0)).kind).toBe('pill');
  });

  it('a reload with a waiting ask shows the compact (a pure function of the polled state, no seen set)', () => {
    const glance = readGlance({ chats: [{ sessionId: 's1', vault: 'acme', activity: 'asking', title: '', ask: { id: 'a1', kind: 'question', tool: '', text: 'x' }, asker: { kind: 'super', name: 'Super' } }] });
    expect(foldedLook(false, offScreenAsks(glance, null), ROLL(1)).kind).toBe('compact');
  });
});

describe('askFocus: ONE selector for the timed peek, the compact face and the hover card', () => {
  it('a permission before a question, whatever the order', () => {
    const rows = [q('s1'), p('s2')];
    expect(askFocus(rows)).toMatchObject({ kind: 'permission', chat: { sessionId: 's2' } });
    // The compact's face is the permission's asker…
    const look = foldedLook(false, rows, ROLL(2));
    expect(look.kind === 'compact' && look.focus.chat.asker?.name).toBe('Claude');
    // …and the card a hover opens is that same ask.
    const card = peekItem(rows as never, [], null);
    expect(card).toMatchObject({ kind: 'permission', chat: { sessionId: 's2' } });
  });

  it('no ask: null (the hover keeps today\'s list)', () => {
    expect(askFocus([])).toBeNull();
    expect(peekItem([], [], null).kind).toBe('summary');
  });
});

describe('peekIsLoud: a hover plays no cue', () => {
  it('only a peek that dropped by itself ticks', () => {
    expect(peekIsLoud('hover')).toBe(false);
    expect(peekIsLoud('progress')).toBe(false);
    expect(peekIsLoud(null)).toBe(false);
    // A NEW unseen ask arriving while a hover card is open switches the reason to 'ask': it ticks.
    expect(peekIsLoud('ask')).toBe(true);
    expect(peekIsLoud('finished')).toBe(true);
    expect(peekIsLoud('event')).toBe(true);
  });

  it('Notch.tsx draws the hover card from the ask selector and asks peekIsLoud for the cue', () => {
    const src = readFileSync(new URL('../../dashboard/src/components/assistant/Notch.tsx', import.meta.url), 'utf-8');
    expect(src).toMatch(/const askLed = peek === 'ask' \|\| \(peek === 'hover' && peekAsks\.length > 0\);/);
    expect(src).toMatch(/const loud = peekShown && peekIsLoud\(peek\);/);
    expect(src).toMatch(/foldedLook\(peekShown, peekAsks, rollup\)/);
    // Popped out the compact never draws (it rides the quiet pill, which is never popped).
    expect(src).toMatch(/const compact = quiet && look\.kind === 'compact' \? look : null;/);
  });

  it('the compact seats the window with its own 44 px ears, never by changing the quiet ear', () => {
    const src = readFileSync(new URL('../../dashboard/src/components/assistant/Notch.tsx', import.meta.url), 'utf-8');
    expect(src).toMatch(/const earW = compact \? COMPACT_EAR_W : quietEarWidth\(signal\);/);
    expect(src).toMatch(/geo!\.notch_width \+ 2 \* restEarW/);
    expect(COMPACT_EAR_W).toBe(44);
    expect(QUIET_EAR_W).toBe(30);
  });
});

describe('relTime: the WHERE line\'s time', () => {
  const t = (k: string) => ({ 'notch.card.now': 'şimdi', 'notch.card.min': '{n} dk', 'notch.card.hour': '{n} sa' }[k] ?? k);
  it('şimdi, minutes, hours; nothing without a time', () => {
    expect(relTime(1_000, 30_000, t)).toBe('şimdi');
    expect(relTime(0 + 1, 3 * 60_000 + 1, t)).toBe('3 dk');
    expect(relTime(1, 2 * 3600_000 + 1, t)).toBe('2 sa');
    expect(relTime(undefined, 5, t)).toBeNull();
  });
});
