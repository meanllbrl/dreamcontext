// A ping round that comes late is the server having stood still (a loaded Mac): the answers may wait
// unread behind it, so no live screen is cut for it (owner 2026-12-24: the phone's link stays open).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { ChatPeers } from '../../src/lib/handsfree/mac/peers.js';
import { MirrorSet } from '../../src/lib/super/phone-mirror.js';

class FakeWs extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  send = vi.fn();
  close = vi.fn();
  ping = vi.fn();
  terminate = vi.fn();
}
const EVERY = 1000;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const JOIN: Record<string, (ws: FakeWs) => void> = {
  'a phone beside the Mac': (ws) => { new ChatPeers({ onFrame: () => {}, pingMs: EVERY }).add(ws); },
  'a phone on the Super chat': (ws) => { new MirrorSet<string>({ valid: () => true, holder: () => null, key: (d) => d, pingMs: EVERY }).add(ws, 'a'); },
};

describe('a late ping round', () => {
  it.each(Object.keys(JOIN))('%s is not cut by it, and a really dead one goes on the next round', (who) => {
    const ws = new FakeWs();
    JOIN[who](ws);
    vi.advanceTimersByTime(EVERY);
    expect(ws.ping).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 60_000); // the process stood still
    vi.advanceTimersByTime(EVERY);
    expect(ws.terminate).not.toHaveBeenCalled();
    ws.emit('pong');
    vi.advanceTimersByTime(EVERY);
    expect(ws.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(EVERY);
    expect(ws.terminate).toHaveBeenCalledTimes(1);
  });
});
