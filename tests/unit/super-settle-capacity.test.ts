/**
 * A Super child settles `done` only on a turn whose classified outcome is a success (plan
 * gemini-esitlik D5, criterion 7). A Gemini capacity or quota reply reaches the registry as an
 * error turn (to-wire.ts `dc_capacity` / `dc_limit`, `is_error: true`), a limit moved to another
 * account as `limited`: neither is ever `done`.
 */
import { describe, expect, it } from 'vitest';
import { lastTurnOutcome } from '../../src/lib/super/inbox.js';

const turn = (o: { isError?: boolean; limited?: boolean; interrupted?: boolean } = {}) => ({
  lastTurn: { endedAt: new Date().toISOString(), interrupted: o.interrupted ?? false, resultSeq: 1, ...(o.isError ? { isError: true } : {}), ...(o.limited ? { limited: true } : {}) },
});

describe('lastTurnOutcome', () => {
  it('no turn yet: nothing to read', () => {
    expect(lastTurnOutcome(null)).toBeNull();
    expect(lastTurnOutcome({})).toBeNull();
  });
  it('a clean turn is a success', () => {
    expect(lastTurnOutcome(turn())).toBe('success');
  });
  it('a capacity refusal (an error turn) is an error, never a success', () => {
    expect(lastTurnOutcome(turn({ isError: true }))).toBe('error');
  });
  it('a limit is a limit, even when it also failed', () => {
    expect(lastTurnOutcome(turn({ limited: true }))).toBe('limit');
    expect(lastTurnOutcome(turn({ limited: true, isError: true }))).toBe('limit');
  });
  it('a turn the owner stopped is neither', () => {
    expect(lastTurnOutcome(turn({ interrupted: true }))).toBeNull();
  });
});
