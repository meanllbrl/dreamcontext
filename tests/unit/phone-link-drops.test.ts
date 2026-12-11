// Task baglanti-kopuyor (2026-12-11): one request that got no answer (the phone's LTE waking a
// moment after the app) flipped the Mac disc to "asleep" for a whole 30 s poll. Now two drops in a
// row are needed, and the next poll after a drop comes in 3 s. The server answers the client's
// own liveness check on a chat socket and on a Super mirror.
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  DROP_RETRY_MS, DROPS_BEFORE_UNREACHABLE, dropsMeanUnreachable, nextPollDelay,
} from '../../dashboard/src/components/handsfree/phone/phoneState';
import { answerAppPing, appPongOf } from '../../src/server/routes/agent-chat.js';
import { APP_PING_TIMEOUT_MS, HOLDER_PROBE_MS } from '../../src/lib/handsfree/mac/contract.js';
import { MirrorSet, type MirrorSocket } from '../../src/lib/super/phone-mirror.js';

describe('the phone link and a dropped request', () => {
  it('one drop is the phone network, two in a row mean the Mac is not answering', () => {
    expect(DROPS_BEFORE_UNREACHABLE).toBe(2);
    expect(dropsMeanUnreachable(0)).toBe(false);
    expect(dropsMeanUnreachable(1)).toBe(false);
    expect(dropsMeanUnreachable(2)).toBe(true);
  });

  it('asks again soon after a drop, then falls back to the normal poll', () => {
    expect(nextPollDelay(0)).toBe(30_000);
    expect(nextPollDelay(1)).toBe(DROP_RETRY_MS);
    expect(nextPollDelay(3)).toBe(DROP_RETRY_MS);
    expect(nextPollDelay(4)).toBe(30_000);
  });
});

describe('the server answers the app ping', () => {
  it('on a chat socket: the pong carries the same n; anything else is not a ping', () => {
    expect(JSON.parse(appPongOf(JSON.stringify({ type: 'app_ping', n: 7 }))!)).toEqual({ type: '_meta', subtype: 'app_pong', n: 7 });
    expect(appPongOf(Buffer.from(JSON.stringify({ type: 'app_ping', n: 2 })))).toContain('"n":2');
    expect(appPongOf(JSON.stringify({ type: 'user', text: 'type app_ping please "app_ping"' }))).toBeNull();
    expect(appPongOf('not json "app_ping"')).toBeNull();
  });

  it('answerAppPing answers and swallows a ping (the passive-adopt and respawn holds use it), leaves anything else', () => {
    const sent: string[] = [];
    const sock = { readyState: 1, OPEN: 1, send: (d: string) => { sent.push(d); } };
    expect(answerAppPing(sock, JSON.stringify({ type: 'app_ping', n: 9 }))).toBe(true);
    expect(answerAppPing(sock, JSON.stringify({ type: 'user', text: 'hi' }))).toBe(false);
    expect(sent).toEqual([JSON.stringify({ type: '_meta', subtype: 'app_pong', n: 9 })]);
    // A closing socket is not written to, but the ping is still not held for later.
    expect(answerAppPing({ ...sock, readyState: 2 }, JSON.stringify({ type: 'app_ping', n: 1 }))).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('answers well inside the client wait, which itself stays under the holder probe', () => {
    expect(APP_PING_TIMEOUT_MS).toBeLessThan(HOLDER_PROBE_MS);
  });

  it('on a Super mirror, read-only too, and never as the owner\'s words', () => {
    for (const readOnly of [false, true]) {
      const owner: string[] = [];
      const set = new MirrorSet<string>({ valid: () => true, onOwnerFrame: (raw) => { owner.push(raw); }, holder: () => null, key: (d) => d, readOnly });
      const em = new EventEmitter();
      const sent: string[] = [];
      const sock: MirrorSocket = {
        readyState: 1, OPEN: 1, send: (d) => { sent.push(d); }, close: () => {},
        on: (ev: string, fn: (...a: never[]) => void) => em.on(ev, fn),
      } as MirrorSocket;
      expect(set.add(sock, 'phone')).toBe(true);
      em.emit('message', Buffer.from(JSON.stringify({ type: 'app_ping', n: 4 })));
      expect(sent.map((s) => JSON.parse(s))).toEqual([{ type: '_meta', subtype: 'app_pong', n: 4 }]);
      expect(owner).toEqual([]);
      set.closeAll(1000, 'done');
    }
  });
});
