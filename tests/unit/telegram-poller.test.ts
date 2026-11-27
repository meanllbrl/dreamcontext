/**
 * At-least-once delivery, exactly-once effect; a journal replay after a crash; nothing sent while
 * the Mac slept is processed; one poller per token; managed_bot updates parse (plan E2, H10, I5, X1).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TelegramPoller, parseManagedBot, sleptBetween, type PollStateIO, type UpdateDisposition } from '../../src/lib/telegram/poller.js';
import { EMPTY_POLL, readPollState, writePollState, bindingDir } from '../../src/lib/telegram/config.js';
import { TelegramError } from '../../src/lib/telegram/transport.js';
import type { PollState } from '../../src/lib/telegram/contract.js';

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ';
let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'tg-poll-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

/** A fake Telegram queue: getUpdates returns every update with id >= offset (Telegram's rule). */
function fakeTelegram(ids: number[]) {
  const queue = ids.map((id) => ({ update_id: id, message: { text: `m${id}` } }));
  const calls: { offset?: number; timeout?: number }[] = [];
  return {
    calls,
    queue,
    push(id: number) { queue.push({ update_id: id, message: { text: `m${id}` } }); },
    getUpdates: async (p: { offset?: number; timeout?: number }) => {
      calls.push(p);
      return queue.filter((u) => u.update_id >= (p.offset ?? 0));
    },
  };
}

function diskState(): PollStateIO {
  const dir = bindingDir('abcdef0123456789', 'super', home);
  return { read: () => readPollState(dir, home), write: (s: PollState) => writePollState(dir, s, home) };
}

function memState(init: PollState = { ...EMPTY_POLL, seenIds: [], notifiedIds: [], pending: [] }): PollStateIO & { s: PollState } {
  const box = { s: init, read: () => box.s, write: (s: PollState) => { box.s = { ...s }; } };
  return box;
}

describe('confirmation and replay', () => {
  it('confirms each accepted update, never handles one twice', async () => {
    const tg = fakeTelegram([10, 11, 12]);
    const seen: number[] = [];
    const state = diskState();
    const p = new TelegramPoller({ transport: tg, token: TOKEN, state, allowedUpdates: ['message'], home, timeoutS: 0, onUpdate: async (u) => { seen.push(u.update_id as number); return 'accepted'; } });
    await p.handle(await tg.getUpdates({ offset: 0 }) as never);
    expect(seen).toEqual([10, 11, 12]);
    expect(state.read().offset).toBe(13);
    // Telegram re-delivers (offset lost in flight): replays are skipped by the ring.
    state.write({ ...state.read(), offset: 0 });
    await p.handle(await tg.getUpdates({ offset: 0 }) as never);
    expect(seen).toEqual([10, 11, 12]);
  });

  it('a "retry" keeps the offset (at-least-once) and is dropped after 3 tries', async () => {
    const tg = fakeTelegram([20, 21]);
    const state = memState();
    let tries = 0;
    const handled: number[] = [];
    const p = new TelegramPoller({
      transport: tg, token: TOKEN, state, allowedUpdates: ['message'], home, timeoutS: 0,
      onUpdate: async (u): Promise<UpdateDisposition> => {
        if (u.update_id === 20) { tries++; return 'retry'; }
        handled.push(u.update_id as number);
        return 'accepted';
      },
    });
    await p.handle(await tg.getUpdates({ offset: state.read().offset }) as never);
    expect(state.read().offset).toBe(0);
    expect(handled).toEqual([]);
    await p.handle(await tg.getUpdates({ offset: state.read().offset }) as never);
    await p.handle(await tg.getUpdates({ offset: state.read().offset }) as never);
    expect(tries).toBe(3);
    expect(handled).toEqual([21]);
    expect(state.read().offset).toBe(22);
  });

  it('a thrown handler counts as retry, never as handled', async () => {
    const tg = fakeTelegram([30]);
    const state = memState();
    const p = new TelegramPoller({ transport: tg, token: TOKEN, state, allowedUpdates: ['message'], home, timeoutS: 0, onUpdate: async () => { throw new Error('boom'); } });
    await p.handle(await tg.getUpdates({ offset: 0 }) as never);
    expect(state.read().offset).toBe(0);
  });

  it('journal entries the handler writes survive the confirmation write (crash → replay from the journal)', async () => {
    const tg = fakeTelegram([40]);
    const state = diskState();
    const p = new TelegramPoller({
      transport: tg, token: TOKEN, state, allowedUpdates: ['message'], home, timeoutS: 0,
      onUpdate: async (u) => {
        const s = state.read();
        state.write({ ...s, pending: [...s.pending, { updateId: u.update_id as number, kind: 'text', written: false, at: 1, ref: 'ab12cd' }] });
        return 'accepted';
      },
    });
    await p.handle(await tg.getUpdates({ offset: 0 }) as never);
    // "Crash": a fresh read from disk still has the journal entry and the confirmed offset.
    const after = state.read();
    expect(after.offset).toBe(41);
    expect(after.pending).toEqual([{ updateId: 40, kind: 'text', written: false, at: 1, ref: 'ab12cd' }]);
    expect(JSON.stringify(after)).not.toContain('m40');
  });
});

describe('nothing sent while the Mac was away is processed', () => {
  it('the start drain confirms the backlog without processing it', async () => {
    const tg = fakeTelegram([1, 2, 3]);
    const state = memState();
    const handled: unknown[] = [];
    let drained = 0;
    const p = new TelegramPoller({ transport: tg, token: TOKEN, state, allowedUpdates: ['message'], home, timeoutS: 0, onUpdate: async (u) => { handled.push(u); return 'accepted'; }, onDrained: (n) => { drained += n; } });
    expect(await p.drain('start')).toBe(3);
    expect(handled).toEqual([]);
    expect(drained).toBe(3);
    expect(state.read().offset).toBe(4);
    tg.push(4);
    await p.pollOnce();
    expect(handled.map((u) => (u as { update_id: number }).update_id)).toEqual([4]);
  });

  it('a 1 h poll gap: the response that carries the sleep-time messages is dropped, then drained', async () => {
    const tg = fakeTelegram([5, 6]);
    const state = memState();
    let wall = 0;
    let mono = 0;
    const handled: number[] = [];
    const p = new TelegramPoller({
      transport: { getUpdates: async (q) => { wall += 3_600_000; mono += 10; return tg.getUpdates(q); } },
      token: TOKEN, state, allowedUpdates: ['message'], home, timeoutS: 50,
      now: () => wall, monotonic: () => mono,
      onUpdate: async (u) => { handled.push(u.update_id as number); return 'accepted'; },
    });
    await p.pollOnce();
    expect(handled).toEqual([]);
    expect(state.read().offset).toBe(7);
  });

  it('sleptBetween: wall jumps past monotonic, or a request far past the wait', () => {
    expect(sleptBetween(0, 50_000, 0, 50_000)).toBe(false);
    expect(sleptBetween(0, 3_600_000, 0, 50_000)).toBe(true);
    expect(sleptBetween(0, 400_000, 0, 400_000)).toBe(true);
  });
});

describe('one poller per token, stop reasons', () => {
  it('a second poller on the same token cannot take the lock', () => {
    const a = new TelegramPoller({ transport: fakeTelegram([]), token: TOKEN, state: memState(), allowedUpdates: ['message'], home, onUpdate: async () => 'accepted' });
    const b = new TelegramPoller({ transport: fakeTelegram([]), token: TOKEN, state: memState(), allowedUpdates: ['message'], home, onUpdate: async () => 'accepted' });
    expect(a.acquire()).toBe(true);
    expect(b.acquire()).toBe(false);
    a.release();
    expect(b.acquire()).toBe(true);
    b.release();
  });

  it('409 stops the loop as conflict, 401 as unauthorized, a network error backs off', async () => {
    for (const [code, why] of [[409, 'conflict'], [401, 'unauthorized']] as const) {
      let n = 0;
      const p = new TelegramPoller({
        transport: { getUpdates: async (q: { timeout?: number }) => { if (q.timeout === 0) return []; n++; throw new TelegramError('getUpdates', code, 'x'); } },
        token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50, sleep: async () => {},
        onUpdate: async () => 'accepted',
      });
      expect(await p.run()).toBe(why);
      expect(n).toBe(1);
    }
    const waits: number[] = [];
    let calls = 0;
    const p = new TelegramPoller({
      transport: { getUpdates: async (q: { timeout?: number }) => { if (q.timeout === 0) return []; calls++; if (calls >= 3) { p.stop(); return []; } throw new TelegramError('getUpdates', 0, 'down'); } },
      token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50, sleep: async (ms) => { waits.push(ms); },
      onUpdate: async () => 'accepted',
    });
    expect(await p.run()).toBe('stopped');
    expect(waits).toEqual([1000, 2000]);
  });

  it('the start drain: a network error backs off and drains again, a 401 stops as unauthorized', async () => {
    const waits: number[] = [];
    let drains = 0;
    const stops: string[] = [];
    const p = new TelegramPoller({
      transport: { getUpdates: async (q: { timeout?: number }) => {
        if (q.timeout === 0) { drains++; if (drains <= 2) throw new TelegramError('getUpdates', 0, 'offline'); return []; }
        p.stop(); return [];
      } },
      token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50, sleep: async (ms) => { waits.push(ms); },
      onUpdate: async () => 'accepted', onStop: (why) => stops.push(why),
    });
    await expect(p.run()).resolves.toBe('stopped');
    expect(waits).toEqual([1000, 2000]);
    expect(stops).toEqual(['stopped']);
    const q = new TelegramPoller({
      transport: { getUpdates: async () => { throw new TelegramError('getUpdates', 401, 'Unauthorized'); } },
      token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50, sleep: async () => {},
      onUpdate: async () => 'accepted', onStop: (why) => stops.push(why),
    });
    await expect(q.run()).resolves.toBe('unauthorized');
    expect(stops).toEqual(['stopped', 'unauthorized']);
  });
});

describe('managed_bot updates', () => {
  it('parses the new bot and its creator, both spellings', () => {
    expect(parseManagedBot({ update_id: 9, managed_bot: { bot: { id: 5, is_bot: true, username: 'x_bot' }, user: { id: 42, first_name: 'M' } } }))
      .toEqual({ updateId: 9, bot: { id: 5, is_bot: true, username: 'x_bot' }, creator: { id: 42, first_name: 'M' } });
    expect(parseManagedBot({ update_id: 9, managed_bot: { bot: { id: 5 }, creator: { id: 42 } } })?.creator.id).toBe(42);
  });
  it('refuses a malformed one: no creator, a bot creator, a human "bot", same id, not a managed_bot', () => {
    expect(parseManagedBot({ update_id: 9, managed_bot: { bot: { id: 5 } } })).toBeNull();
    expect(parseManagedBot({ update_id: 9, managed_bot: { bot: { id: 5 }, user: { id: 6, is_bot: true } } })).toBeNull();
    expect(parseManagedBot({ update_id: 9, managed_bot: { bot: { id: 5, is_bot: false }, user: { id: 6 } } })).toBeNull();
    expect(parseManagedBot({ update_id: 9, managed_bot: { bot: { id: 5 }, user: { id: 5 } } })).toBeNull();
    expect(parseManagedBot({ update_id: 9, message: {} })).toBeNull();
  });
});

describe('a slow or cut-off link (owner 2026-11-25: a Brazil VPN, 6 messages stuck at the bot)', () => {
  const dated = (id: number, atMs: number) => ({ update_id: id, message: { text: `m${id}`, date: Math.floor(atMs / 1000) } });

  it('the start drain gets through late: what was sent before the poller began is dropped, what came after is delivered, none lost', async () => {
    let clock = 1_000_000_000_000;
    const queue: Record<string, unknown>[] = [dated(1, clock - 60_000), dated(2, clock - 1_000)];
    let offline = 3;
    let next = 10;
    const handled: number[] = [];
    const waits: number[] = [];
    const reach: boolean[] = [];
    const p = new TelegramPoller({
      transport: { getUpdates: async (q: { offset?: number; timeout?: number }) => {
        if (offline > 0) { offline--; clock += 30_000; queue.push(dated(next++, clock)); throw new TelegramError('getUpdates', 0, 'fetch failed'); }
        if (q.timeout !== 0 && handled.length >= 3) p.stop();
        return queue.filter((u) => (u.update_id as number) >= (q.offset ?? 0));
      } },
      token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50, now: () => clock,
      sleep: async (ms) => { waits.push(ms); }, onReach: (ok) => reach.push(ok),
      onUpdate: async (u) => { handled.push(u.update_id as number); return 'accepted'; },
    });
    expect(p.unreachableSince()).toBeNull();
    await expect(p.run()).resolves.toBe('stopped');
    // 1 and 2 were sent before it began (the Mac was "away"); 10, 11, 12 while Telegram was cut off.
    expect(handled).toEqual([10, 11, 12]);
    expect(waits).toEqual([1000, 2000, 4000]);
    expect(reach).toEqual([false, false, false, true]);
    expect(p.unreachableSince()).toBeNull();
  });

  it('the Mac slept (in a backoff wait, or inside a request that then failed or answered): what was sent while asleep is drained, never handled (H10)', async () => {
    type Where = 'backoff' | 'start-drain-fails' | 'start-drain-answers' | 'long-poll-fails';
    for (const where of ['backoff', 'start-drain-fails', 'start-drain-answers', 'long-poll-fails'] as Where[]) {
      for (const startOk of where === 'backoff' ? [false, true] : [where !== 'start-drain-fails' && where !== 'start-drain-answers']) {
        let clock = 1_000_000_000_000;
        const mono = 0;
        let next = 100;
        const queue: Record<string, unknown>[] = [];
        let slept = false;
        // The lid closes: 8 h of wall clock, the monotonic clock stands still, he writes twice.
        const lid = () => { if (slept) return; slept = true; clock += 8 * 3600_000; queue.push(dated(next++, clock - 3600_000), dated(next++, clock - 60_000)); };
        let fails = 1;
        const handled: number[] = [];
        let polls = 0;
        const p: TelegramPoller = new TelegramPoller({
          transport: { getUpdates: async (q: { offset?: number; timeout?: number }) => {
            const drain = q.timeout === 0;
            if (!drain) polls++;
            if (!drain && polls >= 4) { p.stop(); return []; }
            if (where === 'start-drain-fails' && drain && fails > 0) { fails--; lid(); throw new TelegramError('getUpdates', 0, 'fetch failed'); }
            if (where === 'start-drain-answers' && drain && !slept) lid();
            if (where === 'long-poll-fails' && !drain && fails > 0) { fails--; lid(); throw new TelegramError('getUpdates', 0, 'fetch failed'); }
            if (where === 'backoff' && fails > 0 && (startOk ? !drain : true)) { fails--; throw new TelegramError('getUpdates', 0, 'fetch failed'); }
            return queue.filter((u) => (u.update_id as number) >= (q.offset ?? 0));
          } },
          token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50,
          now: () => clock, monotonic: () => mono,
          sleep: async () => { if (where === 'backoff') lid(); },
          onUpdate: async (u) => { handled.push(u.update_id as number); return 'accepted'; },
        });
        await p.run();
        expect({ where, startOk, slept, handled }).toEqual({ where, startOk, slept: true, handled: [] });
      }
    }
  });

  it('one cut-off: written after the wake while the link is still down is delivered on reconnect; slept inside onUpdate is drained (owner 2026-11-25)', async () => {
    // (1) Long poll fails, the lid closes in the backoff (8 h), then 5 more failed passes 30 s apart
    // while awake, one message each, then the link is back.
    {
      let clock = 1_000_000_000_000; let mono = 0; let next = 100; let passes = 0; let slept = false;
      const queue: Record<string, unknown>[] = [];
      const handled: number[] = [];
      const p: TelegramPoller = new TelegramPoller({
        transport: { getUpdates: async (q: { offset?: number; timeout?: number }) => {
          if (q.timeout === 0 && !slept) return [];
          if (q.timeout !== 0) {
            passes++;
            if (passes === 1) throw new TelegramError('getUpdates', 0, 'fetch failed');
            if (passes <= 6) { clock += 30_000; mono += 30_000; queue.push(dated(next++, clock)); throw new TelegramError('getUpdates', 0, 'fetch failed'); }
            if (passes >= 9) { p.stop(); return []; }
          }
          return queue.filter((u) => (u.update_id as number) >= (q.offset ?? 0));
        } },
        token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50,
        now: () => clock, monotonic: () => mono,
        sleep: async () => { if (!slept) { slept = true; clock += 8 * 3600_000; queue.push(dated(next++, clock - 60_000)); } },
        onUpdate: async (u) => { handled.push(u.update_id as number); return 'accepted'; },
      });
      await p.run();
      expect(handled).toEqual([101, 102, 103, 104, 105]);
    }
    // (2) The lid closes while onUpdate runs (a send hanging on a dead VPN); 101 is written asleep.
    {
      let clock = 1_000_000_000_000; const mono = 0; let polls = 0;
      const queue: Record<string, unknown>[] = [dated(100, clock + 1000)];
      const handled: number[] = [];
      const p: TelegramPoller = new TelegramPoller({
        transport: { getUpdates: async (q: { offset?: number; timeout?: number }) => {
          if (q.timeout !== 0 && ++polls >= 4) { p.stop(); return []; }
          return queue.filter((u) => (u.update_id as number) >= (q.offset ?? 0));
        } },
        token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50,
        now: () => clock, monotonic: () => mono, sleep: async () => {},
        onUpdate: async (u) => {
          handled.push(u.update_id as number);
          if (u.update_id === 100) { clock += 8 * 3600_000; queue.push(dated(101, clock - 60_000)); }
          return 'accepted';
        },
      });
      await p.run();
      expect(handled).toEqual([100]);
    }
    // (4) The long poll answers after an 8 h sleep; he writes during the wake drain, which either
    // takes 3 s and answers, or hangs 15 s and fails: one sleep moves the cut-off once, so 101 is
    // delivered either way.
    for (const drainFails of [false, true]) {
      let clock = 1_000_000_000_000; let mono = 0; let polls = 0; let drains = 0; let wake = 0;
      const queue: Record<string, unknown>[] = [];
      const handled: number[] = [];
      const p: TelegramPoller = new TelegramPoller({
        transport: { getUpdates: async (q: { offset?: number; timeout?: number }) => {
          if (q.timeout === 0) {
            drains++;
            if (drains === 1) return [];
            if (drains === 2) {
              const took = drainFails ? 15_000 : 3_000;
              clock += took; mono += took;
              queue.push(dated(101, wake + (drainFails ? 5_000 : 1_000)));
              if (drainFails) throw new TelegramError('getUpdates', 0, 'fetch failed');
            }
          } else {
            polls++;
            if (polls === 1) { clock += 8 * 3600_000; wake = clock; queue.push(dated(100, clock - 60_000)); }
            else if (polls >= 4) { p.stop(); return []; }
          }
          return queue.filter((u) => (u.update_id as number) >= (q.offset ?? 0));
        } },
        token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50,
        now: () => clock, monotonic: () => mono, sleep: async () => {},
        onUpdate: async (u) => { handled.push(u.update_id as number); return 'accepted'; },
      });
      await p.run();
      expect({ drainFails, handled }).toEqual({ drainFails, handled: [101] });
    }
    // (3) An ordinary long wait (wall and monotonic move together) is not a sleep.
    {
      let clock = 1_000_000_000_000; let mono = 0; let fails = 1; let polls = 0;
      const queue: Record<string, unknown>[] = [];
      const handled: number[] = [];
      const p: TelegramPoller = new TelegramPoller({
        transport: { getUpdates: async (q: { offset?: number; timeout?: number }) => {
          if (q.timeout !== 0 && fails > 0) { fails--; throw new TelegramError('getUpdates', 0, 'fetch failed'); }
          if (q.timeout !== 0 && ++polls >= 3) { p.stop(); return []; }
          return queue.filter((u) => (u.update_id as number) >= (q.offset ?? 0));
        } },
        token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50,
        now: () => clock, monotonic: () => mono,
        sleep: async () => { clock += 600_000; mono += 600_000; queue.push(dated(100, clock - 1000)); },
        onUpdate: async (u) => { handled.push(u.update_id as number); return 'accepted'; },
      });
      await p.run();
      expect(handled).toEqual([100]);
    }
  });

  it('unreachableSince: one blip is not an outage, two failures in a row are, a success clears it', async () => {
    let clock = 5_000;
    let fails = 0;
    const seen: Array<number | null> = [];
    const p: TelegramPoller = new TelegramPoller({
      transport: { getUpdates: async (q: { timeout?: number }) => {
        if (q.timeout === 0) return [];
        if (fails < 2) { fails++; clock += 1000; throw new TelegramError('getUpdates', 0, 'fetch failed'); }
        p.stop(); return [];
      } },
      token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 50, now: () => clock,
      sleep: async () => { seen.push(p.unreachableSince()); },
      onUpdate: async () => 'accepted',
    });
    await p.run();
    expect(seen).toEqual([null, 6_000]);
    expect(p.unreachableSince()).toBeNull();
  });

  it('a 500 ms round trip on every call still delivers through the real transport (the request timeout is seconds, not a quarter second)', async () => {
    const { TelegramTransport } = await import('../../src/lib/telegram/transport.js');
    const queue = [{ update_id: 7, message: { text: 'merhaba', date: 2_000_000_000 } }];
    let calls = 0;
    const slowFetch = async (url: string, init?: { body?: unknown; signal?: AbortSignal }) => {
      await new Promise((r) => setTimeout(r, 500));
      if (init?.signal?.aborted) throw new Error('aborted');
      calls++;
      const q = JSON.parse(String(init?.body ?? '{}')) as { offset?: number };
      const result = url.endsWith('/getUpdates') ? queue.filter((u) => u.update_id >= (q.offset ?? 0)) : true;
      return { ok: true, status: 200, json: async () => ({ ok: true, result }), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const handled: number[] = [];
    const p = new TelegramPoller({
      transport: new TelegramTransport({ token: TOKEN, fetchImpl: slowFetch }),
      token: TOKEN, state: memState(), allowedUpdates: ['message'], home, timeoutS: 0, now: () => 1_000_000,
      sleep: async () => {},
      onUpdate: async (u) => { handled.push(u.update_id as number); p.stop(); return 'accepted'; },
    });
    await expect(p.run()).resolves.toBe('stopped');
    expect(handled).toEqual([7]);
    expect(calls).toBeGreaterThanOrEqual(2);
  }, 10_000);
});
