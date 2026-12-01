/**
 * "At its limit" has ONE definition (`AT_LIMIT_PERCENT`, a refusal, a lock). Past the switch
 * line is only "nearly full": the account still serves, so no surface may call it full.
 *
 * Owner, 2026-11-29: "tüm hesaplar limitte diyor ama değil?" One account refused on its week,
 * the other at a 97% week and working; the chooser found nothing under 90% and the card said
 * "All accounts at limit".
 */
import { describe, it, expect } from 'vitest';
import {
  AT_LIMIT_PERCENT,
  SWITCH_THRESHOLD_PERCENT,
  chooseAccount,
  pickRoomLeft,
  type AccountReading,
  type ChooseOptions,
} from '../../src/lib/claude-account-switch.js';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-29T20:08:00Z');
const read = (id: string, session: number, weekly: number): AccountReading => ({
  id,
  limits: {
    fetchedAtMs: NOW,
    limits: [
      { key: 'session', percent: session, resetsAt: NOW + 2 * HOUR },
      { key: 'weekly', percent: weekly, resetsAt: NOW + 34 * HOUR },
    ],
  },
});
const refusedUntil = NOW + 35 * HOUR;
const base: ChooseOptions = {
  threshold: SWITCH_THRESHOLD_PERCENT,
  now: NOW,
  orderedIds: ['team', 'solo'],
  rejectedUntil: { team: { until: refusedUntil, window: 'weekly' } },
};

describe('at the limit vs nearly full', () => {
  it('the switch line stays below the limit', () => {
    expect(AT_LIMIT_PERCENT).toBe(100);
    expect(SWITCH_THRESHOLD_PERCENT).toBeLessThan(AT_LIMIT_PERCENT);
  });

  it('one refused, one at a 97% week: nothing under the line, but the 97% account still has room', () => {
    const choice = chooseAccount([read('team', 0, 100), read('solo', 20, 97)], { ...base, currentId: 'solo' });
    // The 90% rule still holds: no account under the line is chosen.
    expect(choice.accountId).toBeNull();
    // But it is NOT "every account at its limit".
    expect(choice.roomLeft).toEqual([{ id: 'solo', percent: 97 }]);
    expect(pickRoomLeft(choice, 'solo', base.orderedIds)).toEqual({ id: 'solo', percent: 97 });
    // The refused one says when it comes back, so the card can show it.
    expect(choice.rejected.find((r) => r.id === 'team')?.until).toBe(refusedUntil);
  });

  it('a refused current account moves to the nearly full one instead of reporting all full', () => {
    const choice = chooseAccount([read('team', 0, 100), read('solo', 20, 97)], { ...base, currentId: 'team' });
    expect(pickRoomLeft(choice, 'team', base.orderedIds)?.id).toBe('solo');
  });

  it('several nearly full: the current one stays, else the least used', () => {
    const readings = [read('a', 10, 95), read('b', 92, 40), read('c', 0, 99)];
    const opts = { ...base, rejectedUntil: {}, orderedIds: ['a', 'b', 'c'] };
    expect(pickRoomLeft(chooseAccount(readings, { ...opts, currentId: 'c' }), 'c', opts.orderedIds)?.id).toBe('c');
    expect(pickRoomLeft(chooseAccount(readings, { ...opts, currentId: 'x' }), 'x', opts.orderedIds)?.id).toBe('b');
  });

  it('truly all full (refused, 100%, locked): no room, so "All accounts at limit" is true', () => {
    const locked: AccountReading = {
      id: 'locked',
      limits: { fetchedAtMs: NOW, limits: [{ key: 'session', percent: 40, resetsAt: NOW + HOUR, lockedReason: 'x' }] },
    };
    const choice = chooseAccount([read('team', 0, 50), read('solo', 100, 30), locked], { ...base, currentId: 'solo' });
    expect(choice.accountId).toBeNull();
    expect(choice.roomLeft).toBeUndefined();
    expect(pickRoomLeft(choice, 'solo', base.orderedIds)).toBeNull();
  });

  it('a full account never refused, and a locked one, still say when they come back', () => {
    const lockedAt = NOW + 3 * HOUR;
    const locked: AccountReading = {
      id: 'locked',
      limits: { fetchedAtMs: NOW, limits: [{ key: 'session', percent: 40, resetsAt: lockedAt, lockedReason: 'x' }] },
    };
    const choice = chooseAccount([read('full', 30, 100), locked, read('near', 10, 95)], { ...base, rejectedUntil: {}, currentId: 'near' });
    expect(choice.rejected.find((r) => r.id === 'full')?.until).toBe(NOW + 34 * HOUR);
    expect(choice.rejected.find((r) => r.id === 'locked')?.until).toBe(lockedAt);
    // Nearly full still serves: no return time.
    expect(choice.rejected.find((r) => r.id === 'near')?.until).toBeUndefined();
    const seq = chooseAccount([read('full', 30, 100), locked], { ...base, rejectedUntil: {}, strategy: 'sequential', skipProvenFull: true });
    expect(seq.rejected.find((r) => r.id === 'full')?.until).toBe(NOW + 34 * HOUR);
    expect(seq.rejected.find((r) => r.id === 'locked')?.until).toBe(lockedAt);
  });

  it('an account under the line is still chosen first, the nearly full one is not consulted', () => {
    const choice = chooseAccount([read('solo', 20, 97), read('free', 10, 30)], { ...base, rejectedUntil: {}, currentId: 'solo' });
    expect(choice.accountId).toBe('free');
    expect(choice.roomLeft).toBeUndefined();
  });

  it('sequential with skipProvenFull reports the same room', () => {
    const choice = chooseAccount([read('team', 0, 100), read('solo', 20, 97)],
      { ...base, strategy: 'sequential', skipProvenFull: true, currentId: 'solo' });
    expect(choice.accountId).toBeNull();
    expect(choice.roomLeft).toEqual([{ id: 'solo', percent: 97 }]);
  });
});
