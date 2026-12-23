/**
 * One Mac recording from the press until its words are safe (`nativeTape.ts`, and the hook over it):
 * on disk while it is spoken, whole however the page loses it, never in another composer
 * (task: the Mac recorder, criteria 5, 7, 12 to 17). The shell is a fake with mic.rs's rules, the
 * store is the real one on a scratch HOME.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeShell, FakeStore, RATE, SECOND } from '../helpers/fake-mic-shell.js';

// ─── React, as far as one hook needs it ──────────────────────────────────────────────────
interface Host { slots: unknown[]; i: number; effects: Array<() => void>; dirty: boolean; render: () => void }
const cur: { h: Host | null } = { h: null };
const slot = <T,>(init: () => T): { v: T } => {
  const h = cur.h!;
  const k = h.i++;
  if (k >= h.slots.length) h.slots.push({ v: init() });
  return h.slots[k] as { v: T };
};
const same = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
vi.mock('../../dashboard/node_modules/react/index.js', () => ({
  useRef: (v: unknown) => slot(() => ({ current: v })).v,
  useState: (init: unknown) => {
    const h = cur.h!;
    const s = slot(() => (typeof init === 'function' ? (init as () => unknown)() : init));
    return [s.v, (next: unknown) => {
      const v = typeof next === 'function' ? (next as (p: unknown) => unknown)(s.v) : next;
      if (Object.is(v, s.v)) return;
      s.v = v;
      if (!h.dirty) { h.dirty = true; queueMicrotask(h.render); }
    }];
  },
  useCallback: (fn: unknown, deps: unknown[]) => {
    const s = slot<{ fn: unknown; deps: unknown[] }>(() => ({ fn, deps }));
    if (!same(s.v.deps, deps)) s.v = { fn, deps };
    return s.v.fn;
  },
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
    const s = slot<{ deps?: unknown[]; off?: void | (() => void); ran: boolean }>(() => ({ ran: false }));
    if (s.v.ran && same(s.v.deps, deps)) return;
    cur.h!.effects.push(() => { s.v.off?.(); s.v = { deps, ran: true, off: fn() }; });
  },
}));
function mount<T>(use: () => T): { readonly at: T; unmount(): void } {
  let out!: T;
  let dead = false;
  const h: Host = {
    slots: [], i: 0, effects: [], dirty: false,
    render: () => {
      h.dirty = false;
      if (dead) return;
      h.i = 0;
      cur.h = h;
      out = use();
      cur.h = null;
      for (const e of h.effects.splice(0)) e();
    },
  };
  h.render();
  return {
    get at() { return out; },
    unmount() { dead = true; for (const s of h.slots as Array<{ v: { off?: () => void } | null }>) if (s.v && typeof s.v === 'object' && typeof s.v.off === 'function') s.v.off(); },
  };
}

const { NativeTape } = await import('../../dashboard/src/lib/voice/nativeTape.js');
const { LiveTakeUpload, pcm16Bytes } = await import('../../dashboard/src/lib/voice/liveTake.js');
const { resample } = await import('../../dashboard/src/lib/voice/wavEncoder.js');
const { readLongRecord, freeMacTakes, voiceNotesDir } = await import('../../src/lib/voice/longTake.js');

const ROOT = '/vault/a/_dream_context';
let home: string;
let savedHome: string | undefined;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-tape-'));
  savedHome = process.env.HOME;
  process.env.HOME = home;
});
afterEach(() => {
  process.env.HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

/** A voice nobody could mix up with its neighbour: every sample depends on its place. */
function voice(from: number, n: number, rate = RATE): Float32Array {
  return Float32Array.from({ length: n }, (_, k) => {
    const t = (from + k) / rate;
    return 0.2 * Math.sin(2 * Math.PI * (200 + 40 * Math.sin(t / 3)) * t) + 0.05 * Math.sin(2 * Math.PI * 611 * t);
  });
}
const pcmOf = (ref: string) => { const w = readFileSync(readLongRecord(ref)!.wavPath); return new Int16Array(w.buffer.slice(w.byteOffset + 44, w.byteOffset + w.length)); };
const int16 = (s: Float32Array) => new Int16Array(pcm16Bytes(s).buffer);
/** The loudest difference between two tapes of one length. */
function off(a: Int16Array, b: Int16Array): number {
  expect(a.length).toBe(b.length);
  let d = 0;
  for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  return d;
}
const offered = (box = 'chat-a') => freeMacTakes({ contextRoot: ROOT, box }).map((t) => t.ref);
/** The refs the store holds a copy of, in any chat's folder. */
const copies = () => (existsSync(voiceNotesDir()) ? readdirSync(voiceNotesDir(), { recursive: true }) as string[] : [])
  .flatMap((f) => /(vt_[0-9a-f]{32})\.json$/.exec(f)?.[1] ?? []);
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

function world() {
  const clock = { now: 1_000_000 };
  const shell = new FakeShell(() => clock.now);
  const store = new FakeStore(ROOT);
  const tape = (box = 'chat-a', owner = 'A') => new NativeTape({
    shell, owner, vault: null, now: () => clock.now, wait: () => settle(2), fetchImpl: store.fetch,
    up: new LiveTakeUpload({ vault: null, conv: null, mac: { box, fresh: false }, fetchImpl: store.fetch, sleep: () => settle(2) }),
  });
  /** `seconds` of the voice from second `from`, read once a second as the page does. */
  const speak = async (t: InstanceType<typeof NativeTape>, from: number, seconds: number, rate = RATE, turns = 6) => {
    for (let s = 0; s < seconds; s++) {
      shell.feed(voice((from + s) * rate, rate, rate));
      clock.now += 1000;
      t.poll();
      await settle(turns);
    }
  };
  return { clock, shell, store, tape, speak };
}

describe('the tape', () => {
  it('an input that gave nothing and was re-opened at another rate is heard at the rate of its first sample', async () => {
    const { shell, store, tape, clock, speak } = world();
    shell.rate = RATE;
    const t = tape();
    await t.begin();
    // Read before any sample: the shell already names the first input's rate.
    clock.now += 1000;
    t.poll();
    await settle();
    shell.reopen(48_000);
    await speak(t, 0, 3, 48_000);
    await t.end();
    await settle();
    expect(t.samples()!.rate).toBe(48_000);
    expect(Math.round(t.facts.capturedMs)).toBe(3000);
    expect(readLongRecord(t.ref!)!.bytes).toBe(3 * SECOND);
    expect(store.down).toBe(false);
  });

  it('twenty minutes arrive whole and in order, and the shell holds only what the store has not confirmed', async () => {
    const w = world();
    const t = w.tape();
    await t.begin();
    const minute = voice(0, RATE * 60);
    let most = 0;
    for (let s = 0; s < 1200; s++) {
      w.shell.feed(minute.subarray((s % 60) * RATE, ((s % 60) + 1) * RATE));
      w.clock.now += 1000;
      t.poll();
      await settle(4);
      if (s > 5) most = Math.max(most, w.shell.held);
    }
    expect(most).toBeLessThanOrEqual(4 * RATE);
    await t.end();
    await settle();
    expect(w.shell.listening).toBe(false);
    expect(t.whole).toBe(false);
    expect(Math.round(t.ms)).toBe(1_200_000);
    const got = pcmOf(t.ref!);
    const want = int16(minute);
    expect(got.length).toBe(1200 * RATE);
    for (const m of [0, 7, 19]) expect(off(got.slice(m * 60 * RATE, (m + 1) * 60 * RATE), want)).toBe(0);
  }, 60_000);

  it('seconds cut at 48 kHz join without a seam: the same as one conversion of the whole', async () => {
    const w = world();
    w.shell.rate = 48_000;
    const t = w.tape();
    await t.begin();
    await w.speak(t, 0, 4, 48_000);
    w.shell.feed(voice(4 * 48_000, 24_000, 48_000));
    await t.end();
    await settle();
    expect(off(pcmOf(t.ref!), int16(resample(voice(0, 4.5 * 48_000, 48_000), 48_000, RATE)))).toBeLessThanOrEqual(1);
  });

  it('a pause gives the microphone back; going on at another rate lands after the first part', async () => {
    const w = world();
    const t = w.tape();
    await t.begin();
    await w.speak(t, 0, 2);
    w.shell.feed(voice(2 * RATE, RATE / 2));
    await t.end();
    expect(w.shell.listening).toBe(false);
    w.clock.now += 60_000;
    expect(Math.round(t.ms)).toBe(2500);
    w.shell.rate = 48_000;
    await t.begin();
    await w.speak(t, 10, 3, 48_000);
    await t.end();
    await settle();
    const got = pcmOf(t.ref!);
    expect(got.length).toBe(5.5 * RATE);
    expect(off(got.slice(0, 2.5 * RATE), int16(voice(0, 2.5 * RATE)))).toBe(0);
    // One conversion of the second part; its outer edges hear silence, as any take's do.
    expect(off(got.slice(2.5 * RATE), int16(resample(voice(480_000, 144_000, 48_000), 48_000, RATE)))).toBeLessThanOrEqual(1);
    const mem = t.samples()!;
    expect([mem.rate, mem.samples.length]).toEqual([RATE, 5.5 * RATE]);
    expect(off(int16(mem.samples), got)).toBeLessThanOrEqual(1);
  });

  it('a press elsewhere sets it aside: paused with all its audio, and none of it in the other', async () => {
    const w = world();
    const a = w.tape();
    const b = w.tape('chat-b', 'B');
    const ended = vi.fn();
    a.onEnded = ended;
    await a.begin();
    await w.speak(a, 0, 3);
    w.shell.feed(voice(3 * RATE, 800));
    await b.begin();
    w.clock.now += 1000;
    a.poll();
    await settle();
    expect(ended).toHaveBeenCalledTimes(1);
    await w.speak(b, 50, 2);
    await b.end();
    await settle();
    expect(off(pcmOf(a.ref!), int16(voice(0, 3 * RATE + 800)))).toBe(0);
    expect(off(pcmOf(b.ref!), int16(voice(50 * RATE, 2 * RATE)))).toBe(0);
    // And it goes on afterwards.
    await a.begin();
    await w.speak(a, 60, 1);
    await a.end();
    await settle();
    expect(pcmOf(a.ref!).length).toBe(4 * RATE + 800);
  });

  it.each([['while it records', false], ['while it is paused', true]])('a quit %s: nothing listens, and the chat offers every sample', async (_n, paused) => {
    const w = world();
    const t = w.tape();
    await t.begin();
    await w.speak(t, 0, 3);
    w.store.down = true;
    await w.speak(t, 3, 2);
    w.shell.feed(voice(5 * RATE, 4000));
    if (paused) await t.end();
    expect(offered()).toEqual([]);
    w.shell.quit();
    expect(w.shell.listening).toBe(false);
    expect(offered('chat-b')).toEqual([]);
    expect(offered()).toEqual([t.ref]);
    expect(off(pcmOf(t.ref!), int16(voice(0, 5 * RATE + 4000)))).toBeLessThanOrEqual(1);
  });

  it('a take paused, gone on with and then lost comes back whole from both of its parts', async () => {
    const w = world();
    const t = w.tape();
    await t.begin();
    await w.speak(t, 0, 2);
    w.store.down = true;
    await w.speak(t, 2, 1);
    await t.end();
    await t.begin();
    await w.speak(t, 3, 2);
    w.shell.quit();
    expect(offered()).toEqual([t.ref]);
    expect(off(pcmOf(t.ref!), int16(voice(0, 5 * RATE)))).toBeLessThanOrEqual(1);
  });

  it('a composer that goes away hands it to the shell, even before the store had answered', async () => {
    const w = world();
    const t = w.tape();
    w.store.down = true;
    await t.begin();
    await w.speak(t, 0, 2);
    const kept = t.keep();
    await settle();
    expect(w.shell.listening).toBe(false);
    w.store.down = false;
    await kept;
    expect(offered()).toEqual([t.ref]);
    expect(off(pcmOf(t.ref!), int16(voice(0, 2 * RATE)))).toBeLessThanOrEqual(1);
  });

  it('the shell let go of it by itself: the page hears it once, and the chat offers it', async () => {
    const w = world();
    const t = w.tape();
    const gone = vi.fn();
    t.onGone = gone;
    await t.begin();
    await w.speak(t, 0, 2);
    w.shell.feed(voice(2 * RATE, RATE));
    w.shell.quit();
    w.clock.now += 1000;
    t.poll();
    await settle();
    t.poll();
    await settle();
    expect(gone).toHaveBeenCalledTimes(1);
    expect(offered()).toEqual([t.ref]);
    expect(pcmOf(t.ref!).length).toBe(3 * RATE);
  });

  it('thrown away, while recording or still opening, leaves nothing anywhere', async () => {
    const w = world();
    const t = w.tape();
    await t.begin();
    await w.speak(t, 0, 2);
    const ref = t.ref!;
    await t.drop();
    expect([w.shell.takes.size, readLongRecord(ref)]).toEqual([0, null]);

    let go: () => void = () => {};
    w.shell.gate = new Promise((r) => { go = r; });
    const u = w.tape();
    const begun = u.begin();
    const dropped = u.drop();
    go();
    expect(await begun).toBeNull();
    await dropped;
    expect([w.shell.takes.size, w.shell.listening]).toEqual([0, false]);
    await settle();
    expect(copies()).toEqual([]);
  });
});

// ─── The hook ────────────────────────────────────────────────────────────────────────────
describe('the recorder over it', () => {
  const T0 = Date.UTC(2026, 11, 23);
  let shell: FakeShell;
  let store: FakeStore;
  let level: (() => void) | null;
  let permission: string;
  let mic: typeof import('../../dashboard/src/lib/voice/nativeMic.js');
  let mod: typeof import('../../dashboard/src/lib/voice/useVoiceCapture.js');

  const body = (r: Awaited<ReturnType<FakeShell['read']>>) => {
    const b = new ArrayBuffer(32 + r.samples.length * 4);
    const v = new DataView(b);
    [r.rate, r.openedMs ?? 0xffffffff, r.firstSampleMs ?? 0xffffffff, r.wallMs, r.ended ? 1 : 0, 0, r.from, 0].forEach((n, i) => v.setUint32(i * 4, n, true));
    r.samples.forEach((s, i) => v.setFloat32(32 + i * 4, s, true));
    return b;
  };

  beforeEach(async () => {
    vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    shell = new FakeShell();
    store = new FakeStore(ROOT);
    level = null;
    permission = 'granted';
    const events = new EventTarget();
    const callbacks = new Map<number, (e: unknown) => void>();
    const w = {
      setInterval: (...a: Parameters<typeof setInterval>) => setInterval(...a), clearInterval: (t: number) => clearInterval(t),
      setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a), clearTimeout: (t: number) => clearTimeout(t),
      addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events), location: { search: '', pathname: '/', hash: '' },
      __TAURI_INTERNALS__: {
        transformCallback: (fn: (e: unknown) => void) => { callbacks.set(callbacks.size + 1, fn); return callbacks.size; },
        invoke: async (cmd: string, a: Record<string, never> = {}) => {
          const place = { ack: a.ack as number, takeRef: a.takeRef as string | undefined, at: a.at as number | undefined };
          if (cmd === 'mic_take_begin') return shell.begin(a);
          if (cmd === 'mic_take_read') return body(await shell.read(a.id, a.from, place, a.stop === true));
          if (cmd === 'mic_take_keep') return shell.keep(a.id, place);
          if (cmd === 'mic_take_cancel') return shell.cancel(a.id);
          if (cmd === 'mic_input_name') return 'Desk Mic';
          if (cmd === 'mic_permission') return permission;
          if (cmd === 'plugin:event|listen') { const fn = callbacks.get(a.handler)!; level = () => fn({ event: 'mic://level', id: 1, payload: 0.1 }); return 1; }
          return null;
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
    };
    vi.stubGlobal('window', w);
    vi.stubGlobal('dispatchEvent', w.dispatchEvent);
    vi.stubGlobal('fetch', store.fetch);
    vi.resetModules();
    mic = await import('../../dashboard/src/lib/voice/nativeMic.js');
    mod = await import('../../dashboard/src/lib/voice/useVoiceCapture.js');
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  /** Let everything that waits on a promise or a short timer go. */
  const pass = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); };
  const composer = async (box = 'chat-a', o: { onScreen?: () => boolean; carried?: () => Set<string> } = {}) => {
    const said: Array<{ text: string; audio?: { copy?: unknown } }> = [];
    const c = mount(() => mod.useVoiceCapture({ vault: null, onTranscript: (text, _t, audio) => said.push({ text, audio }), mac: { box, fresh: false, ...o } }));
    await pass(10);
    // The first composer's probe loads the shell's module from the disk.
    for (let n = 0; n < 200 && !mic.nativeTapeReady(); n++) await pass(10);
    await pass(10);
    return { get v() { return c.at; }, said, unmount: c.unmount };
  };
  const speak = async (seconds: number, sound: (s: number) => Float32Array = (s) => voice(s * RATE, RATE)) => {
    for (let s = 0; s < seconds; s++) { shell.feed(sound(s)); level?.(); await pass(1000); }
  };

  it('a short take goes to /stt with nobody waiting for the store, and no copy is left', async () => {
    const c = await composer();
    store.down = true;
    c.v.start();
    await pass();
    await speak(5);
    expect(c.v.state).toBe('recording');
    c.v.stop();
    await pass();
    expect(store.sttSizes).toEqual([44 + 5 * SECOND]);
    expect(c.said.map((s) => s.text)).toEqual(['the words']);
    expect(c.v.state).toBe('idle');
    store.down = false;
    await pass(60_000);
    expect(copies()).toEqual([]);
    expect(shell.takes.size).toBe(0);
  });

  it('a failed take keeps its copy until a Retry brings the words', async () => {
    const c = await composer();
    store.stt = [{ status: 400, body: { error: 'stt_failed' } }, { status: 200, body: { text: 'at last' } }];
    c.v.start();
    await pass();
    await speak(3);
    c.v.stop();
    await pass();
    expect(c.v.state).toBe('error');
    expect(copies()).toHaveLength(1);
    expect(c.v.retry(c.v.audio!)).toBe(true);
    await pass();
    expect(c.said.map((s) => s.text)).toEqual(['at last']);
    await pass(5000);
    expect(copies()).toEqual([]);
    expect(shell.takes.size).toBe(0);
  });

  it('a failed take whose chat is closed is offered there again', async () => {
    const c = await composer();
    store.stt = [{ status: 400, body: { error: 'stt_failed' } }];
    c.v.start();
    await pass();
    await speak(3);
    c.v.stop();
    await pass();
    c.unmount();
    await pass();
    const back = await composer();
    expect(back.v.recovered).toEqual({ ms: 3000 });
  });

  it('a long take is written out by the store and never offered again', async () => {
    const c = await composer();
    c.v.start();
    await pass();
    await speak(303);
    c.v.stop();
    await pass();
    await pass(3000);
    expect(store.sttSizes).toEqual([]);
    expect(c.said).toHaveLength(1);
    c.unmount();
    await pass();
    const back = await composer();
    expect(back.v.recovered).toBeNull();
    expect(copies()).toHaveLength(1);
  }, 60_000);

  it('at the limit it pauses by itself with the microphone off, and all of it can be sent', async () => {
    const c = await composer();
    c.v.start();
    await pass();
    expect(c.v.limit).toBe(mod.PHONE_LONG_TAKE_MS / 1000);
    await speak(3);
    // The clock goes to just before the limit; the twenty minute test holds the sound of a long one.
    vi.setSystemTime(Date.now() + mod.PHONE_LONG_TAKE_MS - 5000);
    await pass(500);
    expect([c.v.paused, shell.listening]).toEqual([false, true]);
    await pass(2000);
    expect([c.v.paused, c.v.state, shell.listening]).toEqual([true, 'recording', false]);
    expect(c.said).toHaveLength(0);
    c.v.stop();
    await pass();
    expect(store.sttSizes).toEqual([44 + 3 * SECOND]);
    expect(c.said).toHaveLength(1);
  });

  it('a take with nothing on it says so, writes one log line, leaves no copy, and the next press works', async () => {
    const c = await composer();
    c.v.start();
    await pass();
    await speak(2, () => new Float32Array(RATE));
    c.v.stop();
    await pass();
    expect(c.v.state).toBe('no-signal');
    expect(c.v.error).toContain('No sound reached the app from "Desk Mic".');
    expect(store.logs.map((l) => [l.kind, l.verdict, l.source, l.rate, l.device])).toEqual([['capture', 'no-signal', 'native', RATE, 'Desk Mic']]);
    expect(copies()).toEqual([]);

    permission = 'denied';
    c.v.start();
    await pass();
    await speak(2, () => new Float32Array(RATE));
    c.v.stop();
    await pass();
    expect(c.v.error).toBe(mod.MIC_REFUSED_MESSAGE);

    c.v.start();
    await pass();
    // A room, and nobody speaking in it.
    await speak(2, () => voice(0, RATE).map((x) => x * 0.002));
    c.v.stop();
    await pass();
    expect(c.v.state).toBe('silent');

    shell.refuse = 'no input device';
    c.v.start();
    await pass();
    expect([c.v.state, c.v.busy]).toEqual(['error', false]);
    c.v.start();
    await pass();
    await speak(1);
    c.v.stop();
    await pass();
    expect(c.said).toHaveLength(1);
  });

  it('pause, play back, go on, send: one message with both parts', async () => {
    const c = await composer();
    c.v.start();
    await pass();
    await speak(2);
    c.v.pause();
    await pass();
    expect([c.v.paused, c.v.state, shell.listening]).toEqual([true, 'recording', false]);
    expect(c.v.preview()!.ms).toBe(2000);
    expect(c.v.preview()!.blob!.size).toBe(44 + 2 * SECOND);
    await pass(30_000);
    expect(c.v.elapsed).toBe(2);
    c.v.resume();
    await pass();
    expect(c.v.paused).toBe(false);
    await speak(1);
    c.v.stop();
    await pass();
    expect(store.sttSizes).toEqual([44 + 3 * SECOND]);
    expect(c.said).toHaveLength(1);
  });

  it('its chat leaves the screen: paused, and still there to go on with', async () => {
    let seen = true;
    const c = await composer('chat-a', { onScreen: () => seen });
    c.v.start();
    await pass();
    await speak(2);
    seen = false;
    await pass(500);
    expect([c.v.paused, shell.listening]).toEqual([true, false]);
    seen = true;
    await pass(1000);
    expect([c.v.paused, c.v.state]).toEqual([true, 'recording']);
  });

  it('a press in another chat pauses the first; each keeps its own words', async () => {
    const a = await composer('chat-a');
    const b = await composer('chat-b');
    a.v.start();
    await pass();
    await speak(2);
    b.v.start();
    await pass(1000);
    expect([a.v.paused, b.v.state]).toEqual([true, 'recording']);
    await speak(3);
    b.v.stop();
    await pass();
    a.v.stop();
    await pass();
    expect(store.sttSizes).toEqual([44 + 3 * SECOND, 44 + 2 * SECOND]);
  });

  it('a chat closed mid-take offers it when it opens again, only there; Send sends it once', async () => {
    const a = await composer('chat-a');
    a.v.start();
    await pass();
    await speak(3);
    store.down = true;
    await speak(1);
    a.unmount();
    await pass();
    expect(shell.listening).toBe(false);
    store.down = false;
    const other = await composer('chat-b');
    expect(other.v.recovered).toBeNull();
    const back = await composer('chat-a');
    expect(back.v.recovered).toEqual({ ms: 4000 });
    back.v.sendRecovered();
    await pass();
    await pass(3000);
    expect(back.said.map((s) => s.text)).toEqual(['the words']);
    expect(back.v.recovered).toBeNull();
    back.unmount();
    await pass();
    expect((await composer('chat-a')).v.recovered).toBeNull();
  });

  it('Delete on the offered line removes it for good; a recording a bubble already carries is not offered', async () => {
    const a = await composer('chat-a');
    a.v.start();
    await pass();
    await speak(3);
    a.unmount();
    await pass();
    const ref = copies()[0];
    const carrying = await composer('chat-a', { carried: () => new Set([ref]) });
    expect(carrying.v.recovered).toBeNull();
    carrying.unmount();
    const back = await composer('chat-a');
    expect(back.v.recovered).toEqual({ ms: 3000 });
    back.v.dropRecovered();
    await pass(1000);
    expect([back.v.recovered, copies()]).toEqual([null, []]);
  });

  it('cancel drops the take everywhere at once', async () => {
    const c = await composer();
    c.v.start();
    await pass();
    await speak(2);
    c.v.cancel();
    await pass();
    expect([c.v.state, shell.takes.size, copies()]).toEqual(['idle', 0, []]);
  });
});
