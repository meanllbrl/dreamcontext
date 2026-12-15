import { describe, it, expect } from 'vitest';
import { RECONNECT_CHIP_DELAY_MS, reconnectChipDue } from '../../dashboard/src/components/sleepy/chat/reconnectChip';

describe('reconnectChipDue', () => {
  it('says "Reconnecting…" only after 4 s of connecting (a phone return heals before that)', () => {
    expect(RECONNECT_CHIP_DELAY_MS).toBe(4000);
    expect(reconnectChipDue(1000, 1000)).toBe(false);
    expect(reconnectChipDue(1000, 4999)).toBe(false);
    expect(reconnectChipDue(1000, 5000)).toBe(true);
    expect(reconnectChipDue(1000, 60_000)).toBe(true);
  });
});
