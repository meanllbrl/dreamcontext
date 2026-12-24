// When a chat's link counts as lost (dashboard chat/linkWatch.ts): only time on screen counts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINK_LOST_MS, watchLink } from '../../dashboard/src/components/sleepy/chat/linkWatch';
import { RECONNECT_CHIP_DELAY_MS } from '../../dashboard/src/components/sleepy/chat/reconnectChip';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('watchLink', () => {
  it('says lost after 4 s down, once; an open before that says nothing', () => {
    expect(LINK_LOST_MS).toBe(4000);
    expect(RECONNECT_CHIP_DELAY_MS).toBe(LINK_LOST_MS);
    const said: boolean[] = [];
    const link = watchLink((v) => said.push(v));
    link.down();
    vi.advanceTimersByTime(3900);
    link.up();
    vi.advanceTimersByTime(10_000);
    expect(said).toEqual([]);
    link.down();
    vi.advanceTimersByTime(2000);
    link.down(); // a second failure of the same outage does not start the wait over
    vi.advanceTimersByTime(2000);
    expect(said).toEqual([true]);
  });

  it('a wait that slept through a frozen page starts over instead of firing at once', () => {
    const said: boolean[] = [];
    const link = watchLink((v) => said.push(v));
    link.down();
    vi.setSystemTime(Date.now() + 60_000); // iOS froze the timers for a minute
    vi.advanceTimersByTime(LINK_LOST_MS);
    expect(said).toEqual([]);
    vi.advanceTimersByTime(LINK_LOST_MS);
    expect(said).toEqual([true]);
  });

  it('a return takes back what was said before it and counts again', () => {
    const said: boolean[] = [];
    const link = watchLink((v) => said.push(v));
    link.down();
    vi.advanceTimersByTime(LINK_LOST_MS);
    link.restart();
    vi.advanceTimersByTime(LINK_LOST_MS - 1);
    expect(said).toEqual([true, false]);
    vi.advanceTimersByTime(1);
    expect(said).toEqual([true, false, true]);
  });
});
