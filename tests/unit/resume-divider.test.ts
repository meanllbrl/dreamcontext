// The "earlier conversation ↑ · resumed" divider (owner 2026-12-11, phone Super chat): drawn only
// where he came back to a conversation after a real break, never where a reconnect, reopen or
// handoff split the transcript (history) from the live tail.
import { describe, it, expect } from 'vitest';
import { RESUME_BREAK_MS, resumeBreakShown } from '../../dashboard/src/components/sleepy/chat/chatFeed';

const T = 1_797_000_000_000;
const user = (ts: number, extra: object = {}) => ({ kind: 'user', id: `u${ts}`, text: 'hi', ts, ...extra });
const text = (ts: number) => ({ kind: 'text', id: `t${ts}`, index: 0, text: 'ok', done: true, ts });
const tool = (startedAt: number, endedAt?: number) => ({ kind: 'tool', id: `x${startedAt}`, toolUseId: 'a', name: 'Bash', status: 'done', startedAt, endedAt });

describe('resumeBreakShown', () => {
  it('a reconnect mid-turn (his message already in the history, nothing live yet): no divider', () => {
    // ref-1: "Sen tam neyi çözdün pardon ?!" 21:43 in the history, the reply still running.
    expect(resumeBreakShown([user(T - 60_000), text(T - 50_000), user(T)], [])).toBe(false);
  });

  it('the live tail is the reply to his last message: no divider', () => {
    expect(resumeBreakShown([text(T - 5_000), user(T)], [text(T + 3_000)])).toBe(false);
    expect(resumeBreakShown([user(T)], [tool(T + 2 * RESUME_BREAK_MS)])).toBe(false);
  });

  it('a new message of his minutes after the history: the same conversation going on', () => {
    expect(resumeBreakShown([user(T), text(T + 10_000)], [user(T + 5 * 60_000)])).toBe(false);
  });

  it('a new message of his after a real break: the divider marks the return', () => {
    expect(resumeBreakShown([user(T), text(T + 10_000)], [user(T + 10_000 + RESUME_BREAK_MS)])).toBe(true);
  });

  it('a long tool run ending just before his message counts from its end', () => {
    expect(resumeBreakShown([tool(T, T + 2 * RESUME_BREAK_MS)], [user(T + 2 * RESUME_BREAK_MS + 60_000)])).toBe(false);
  });

  it('rows that are no message of his never open a return', () => {
    const later = T + 2 * RESUME_BREAK_MS;
    for (const extra of [{ superEvent: 'inbox' }, { stageMedia: [{ ref: 'a' }] }, { serverPrompt: true }]) {
      expect(resumeBreakShown([text(T)], [user(later, extra)])).toBe(false);
    }
  });

  it('an unknown time on either side reads as one conversation', () => {
    expect(resumeBreakShown([text(0)], [user(T)])).toBe(false);
    expect(resumeBreakShown([text(T)], [user(0)])).toBe(false);
    expect(resumeBreakShown([], [user(T)])).toBe(false);
  });

  it('the last timed history row decides when later ones carry no time', () => {
    expect(resumeBreakShown([text(T), text(0)], [user(T + RESUME_BREAK_MS)])).toBe(true);
  });
});
