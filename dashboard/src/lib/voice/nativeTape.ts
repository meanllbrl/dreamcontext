/**
 * One recording of the desktop app's own microphone, from the press until its words are safe.
 *
 * ── ON DISK WHILE IT IS SPOKEN ───────────────────────────────────────────────────────────────
 * Until 2026-12-23 a Mac take lived in the shell's memory until it ended: quitting the app lost
 * it, and ten minutes was the end. Now the tape reads the shell once a second (`mic_take_read`),
 * cuts whole seconds to 16 kHz PCM16 and hands them to the store the phone's takes already use
 * (`liveTake.ts` → `longTake.ts`). The shell forgets a sample only once the store confirmed it,
 * and every read tells it where the rest belongs. So however the page loses the take, the shell
 * can write what is missing by itself and nothing here has to succeed.
 *
 * ── SEGMENTS ─────────────────────────────────────────────────────────────────────────────────
 * A pause ends the shell's take and gives the microphone back; going on opens another, perhaps on
 * another input at another rate. Each is a segment, and its bytes go on where the last one ended.
 * A second of device samples is always 32,000 bytes, so a confirmed offset always names a sample.
 *
 * ── A SHORT TAKE STAYS AS FAST AS IT WAS ─────────────────────────────────────────────────────
 * The samples of the first {@link SHORT_TAKE_MS} are kept here too, and go to `/stt` from memory.
 *
 * An older shell without `mic_take_read` gives its samples only at the end: then there is no store
 * copy, and everything else (pause, going on, throwing away) works the same ({@link endOnlyShell}).
 */

import { LiveTakeUpload, pcm16Bytes, deliveredMacTake, MAC_TAKE_KEPT } from './liveTake';
import {
  beginNativeTake, readNativeTake, keepNativeTake, endNativeTake, cancelNativeTake, takeIsGone,
  type NativeRead, type TapePlace,
} from './nativeMic';
import { TARGET_SAMPLE_RATE, frameSizeFor, mergeChunks, resample, rmsOf } from './wavEncoder';

/** Up to here a take is one part and is written out from memory; past it, in parts by the store. */
export const SHORT_TAKE_MS = 5 * 60 * 1000;
/** A read this often while recording. */
export const READ_EVERY_MS = 1000;
/** An older shell stops by itself at ten minutes and says nothing: paused before that. */
export const END_ONLY_MAX_MS = 9 * 60_000 + 50_000;
/** A begin on an older shell that is this much older than the press is somebody else's take. */
export const FOREIGN_TAKE_MS = 1000;

const SECOND_BYTES = TARGET_SAMPLE_RATE * 2;

/** The shell, as the tape needs it. */
export interface TapeShell {
  begin(by: { owner?: string; takeRef?: string; at?: number }): Promise<{ id: number; sinceMs: number } | null>;
  read(id: number, from: number, place: TapePlace, stop?: boolean): Promise<NativeRead>;
  keep(id: number, place: TapePlace): Promise<void>;
  cancel(id: number): Promise<void>;
}

export const readingShell: TapeShell = {
  begin: beginNativeTake, read: readNativeTake, keep: keepNativeTake, cancel: cancelNativeTake,
};

/** A shell from before `mic_take_read`: nothing until the take ends, then all of it at once. */
export function endOnlyShell(): TapeShell {
  const none = new Float32Array(0);
  const nothing: NativeRead = { rate: 0, samples: none, openedMs: null, firstSampleMs: null, wallMs: 0, ended: false, from: 0 };
  /** What an ended take said about its input; the tape has its samples. */
  const done = new Map<number, NativeRead>();
  return {
    begin: () => beginNativeTake(),
    read: async (id, _from, _place, stop) => {
      const had = done.get(id);
      if (had) return had;
      if (!stop) return nothing;
      const got: NativeRead = { ...await endNativeTake(id), ended: true, from: 0 };
      done.set(id, { ...got, samples: none });
      return got;
    },
    keep: (id) => cancelNativeTake(id),
    cancel: (id) => (done.delete(id) ? Promise.resolve() : cancelNativeTake(id)),
  };
}

/** Bytes of 16 kHz PCM16 for `n` samples at `rate`. */
export function bytesFor(n: number, rate: number): number {
  return rate > 0 ? Math.floor((n * TARGET_SAMPLE_RATE) / rate) * 2 : 0;
}

/**
 * Samples `[start, end)` of `input` at 16 kHz, heard with what stands around them: the filter
 * takes everything outside its input as silence, so a second converted alone would dip at both
 * seams. `start` sits on a whole output sample. Pure.
 */
export function convertSpan(input: Float32Array, start: number, end: number, rate: number): Float32Array {
  const want = Math.floor(((end - start) * TARGET_SAMPLE_RATE) / rate);
  const skip = Math.round((start * TARGET_SAMPLE_RATE) / rate);
  const out = new Float32Array(want);
  if (rate >= TARGET_SAMPLE_RATE) {
    out.set(resample(input, rate, TARGET_SAMPLE_RATE).subarray(skip, skip + want));
    return out;
  }
  // A headset's 8 kHz call profile: the filter only goes down, so between two samples is a line.
  for (let i = 0; i < want; i++) {
    const x = ((skip + i) * rate) / TARGET_SAMPLE_RATE;
    const a = Math.min(input.length - 1, Math.floor(x));
    const b = Math.min(input.length - 1, a + 1);
    out[i] = input[a] + (input[b] - input[a]) * (x - a);
  }
  return out;
}

/** How much is heard on each side of a second: a tenth, or a whole one where that is no whole
 *  number of samples. */
const contextOf = (rate: number) => (rate % 10 === 0 ? rate / 10 : rate);

interface Segment {
  id: number;
  /** Byte offset of its first sample in the store. */
  base: number;
  rate: number;
  /** Samples read from the shell, and of those, converted and handed on. */
  got: number;
  cut: number;
  /** The samples not converted yet, with the context before them; `backAt` is its first one. */
  back: Float32Array;
  backAt: number;
  /** All of its samples, while the take is short. */
  kept: Float32Array[];
  /** What is left over of the last measured frame. */
  frame: Float32Array;
  ended: boolean;
  /** The `ack` last told to the shell for an ended segment; Infinity once the shell dropped it. */
  told: number;
  openedMs: number | null;
  firstSampleMs: number | null;
  wallMs: number;
  startedAt: number;
}

/** A take's copy in the store and its entry in the shell, for whoever holds its audio now. */
export interface TakeCopy {
  readonly ref: string | null;
  /** The words arrived, or he threw it away: no copy is left anywhere. */
  drop(): Promise<void>;
}

export class NativeTape implements TakeCopy {
  /** RMS per ~85 ms, the whole take: the gate's numbers and the picture of a paused take. */
  readonly levels: number[] = [];
  /** The shell stopped it and nobody here asked (a press elsewhere, its limit): it is paused. */
  onEnded: (() => void) | null = null;
  /** The shell let go of it: it is in the store, whole, for the chat to offer. */
  onGone: (() => void) | null = null;
  /** The store confirmed more. */
  onSaved: (() => void) | null = null;
  gone = false;

  private segments: Segment[] = [];
  private keeping = true;
  /** Nothing more is recorded into it: dropped, delivered or kept. */
  private over = false;
  private dropped = false;
  private lastRead = 0;
  private busy: Promise<unknown> = Promise.resolve();
  private polling = false;
  private beginning: Promise<unknown> | null = null;

  constructor(private readonly o: {
    shell: TapeShell; up: LiveTakeUpload | null; owner?: string; vault: string | null;
    now?: () => number; wait?: (ms: number) => Promise<void>; fetchImpl?: typeof fetch;
  }) {
    if (o.up) {
      o.up.onState = () => { this.onSaved?.(); void this.tell(); };
      void o.up.begin();
    }
  }

  get up(): LiveTakeUpload | null { return this.o.up; }
  get ref(): string | null { return this.o.up?.ref ?? null; }
  /** The samples of all of it are here (it is short, or the store never answered). */
  get whole(): boolean { return this.keeping; }
  private get now(): number { return (this.o.now ?? Date.now)(); }
  private get live(): Segment | null {
    const s = this.segments[this.segments.length - 1];
    return s && !s.ended ? s : null;
  }

  /** Recorded time, pauses out. */
  get ms(): number {
    return this.segments.reduce((n, s) => n + (s.ended ? this.msOf(s) : Math.max(this.msOf(s), this.now - s.startedAt)), 0);
  }
  private msOf(s: Segment): number { return s.rate > 0 ? (s.got / s.rate) * 1000 : 0; }

  /** What the shell said about the input, over the whole take. */
  get facts(): { rate: number; openedMs: number | null; firstSampleMs: number | null; wallMs: number; heldMs: number; capturedMs: number } {
    return {
      rate: this.segments.find((s) => s.rate > 0)?.rate ?? 0,
      openedMs: this.segments.find((s) => s.openedMs !== null)?.openedMs ?? null,
      firstSampleMs: this.segments[0]?.firstSampleMs ?? null,
      wallMs: this.segments.reduce((n, s) => n + s.wallMs, 0),
      heldMs: this.segments.reduce((n, s) => n + s.wallMs - (s.openedMs ?? 0), 0),
      capturedMs: this.segments.reduce((n, s) => n + this.msOf(s), 0),
    };
  }

  /** One thing at a time with the shell: a stop must not overtake a read. */
  private turn<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.busy.then(fn, fn);
    this.busy = run.catch(() => {});
    return run;
  }

  /** Start recording, or go on after a pause. Null when this shell cannot record. `pressedAt`: an
   *  older shell hands an open take to whoever asks, so one older than the press is refused. */
  begin(o: { pressedAt?: number } = {}): Promise<{ sinceMs: number } | null> {
    const go = this.turn(async () => {
      if (this.over || this.gone || this.live) return null;
      const last = this.segments[this.segments.length - 1];
      const base = last ? last.base + bytesFor(last.got, last.rate) : 0;
      const got = await this.o.shell.begin({
        ...(this.o.owner ? { owner: this.o.owner } : {}),
        ...(last && this.ref ? { takeRef: this.ref, at: base } : {}),
      });
      if (!got) return null;
      if (o.pressedAt !== undefined && got.sinceMs > this.now - o.pressedAt + FOREIGN_TAKE_MS) {
        throw new Error('the microphone is in use');
      }
      if (this.over) { await this.o.shell.cancel(got.id); return null; }
      this.lastRead = this.now;
      this.segments.push({
        id: got.id, base, rate: 0, got: 0, cut: 0, back: new Float32Array(0), backAt: 0, kept: [], frame: new Float32Array(0),
        ended: false, told: -1, openedMs: null, firstSampleMs: null, wallMs: 0, startedAt: this.now - got.sinceMs,
      });
      void this.tell();
      return { sinceMs: got.sinceMs };
    });
    this.beginning = go.catch(() => {});
    return go;
  }

  /** Called often; reads the shell once a second. Never throws, never queues up. */
  poll(): void {
    if (this.polling || this.over || this.gone || !this.live || this.now - this.lastRead < READ_EVERY_MS) return;
    this.polling = true;
    this.lastRead = this.now;
    void this.turn(async () => {
      const s = this.live;
      if (!s || this.over) return;
      const ended = await this.readAll(s, false);
      if (ended && !this.over) { this.close(s); this.onEnded?.(); }
    }).catch((err) => this.lost(err)).finally(() => { this.polling = false; });
  }

  /** Stop the microphone and take in all there is. The tape can go on ({@link begin}) or be used.
   *  Throws the input's own error when nothing at all was recorded. */
  end(): Promise<void> {
    return this.turn(async () => {
      const s = this.live;
      if (!s) return;
      try {
        await this.readAll(s, true);
      } catch (err) {
        if (takeIsGone(err)) { this.lost(err); throw err; }
        if (s.got === 0 && this.segments.length === 1) throw err;
      }
      this.close(s);
    });
  }

  private lost(err: unknown): void {
    if (!takeIsGone(err) || this.gone || this.over) return;
    this.gone = true;
    this.o.up?.halt();
    this.onGone?.();
    sayKept();
  }

  /** Read until the shell has no more. True: it records no more. */
  private async readAll(s: Segment, stop: boolean): Promise<boolean> {
    for (let first = true; ; first = false) {
      const r = await this.o.shell.read(s.id, s.got, this.place(s), stop && first);
      // Open until the first sample: an input that gave nothing can be re-opened at another rate.
      if (r.rate > 0 && s.got === 0) s.rate = r.rate;
      s.openedMs = r.openedMs;
      s.firstSampleMs = r.firstSampleMs;
      s.wallMs = r.wallMs;
      this.take(s, r.samples);
      if (r.samples.length === 0) return r.ended;
      // While it records, less than a full answer means there is no more yet.
      if (!stop && !r.ended && r.samples.length < r.rate * 10) return false;
    }
  }

  /** What the store holds of a segment, in the segment's own samples. */
  private place(s: Segment): TapePlace {
    const up = this.o.up;
    if (!up?.ref) return { ack: 0 };
    const end = s.base + bytesFor(s.got, s.rate);
    if (s.ended && up.confirmed >= end) return { ack: s.got, takeRef: up.ref, at: end };
    const seconds = s.rate ? Math.max(0, Math.floor((up.confirmed - s.base) / SECOND_BYTES)) : 0;
    return { ack: seconds * s.rate, takeRef: up.ref, at: s.base + seconds * SECOND_BYTES };
  }

  private take(s: Segment, samples: Float32Array): void {
    if (!samples.length) return;
    s.got += samples.length;
    this.measure(s, samples);
    if (this.keeping) s.kept.push(samples);
    // Past the short length the store has it; nothing is let go before it even opened the take.
    if (this.keeping && this.ref && this.facts.capturedMs > SHORT_TAKE_MS) {
      this.keeping = false;
      for (const x of this.segments) x.kept = [];
    }
    if (!this.o.up) return;
    s.back = mergeChunks([s.back, samples]);
    const side = contextOf(s.rate);
    while (s.got - s.cut >= s.rate + side) this.cutTo(s, s.cut + s.rate);
  }

  /** Convert and hand on `[cut, to)`, then forget what no later second needs. */
  private cutTo(s: Segment, to: number): void {
    const side = contextOf(s.rate);
    const span = s.back.subarray(0, Math.min(s.back.length, to + side - s.backAt));
    this.o.up?.push(pcm16Bytes(convertSpan(span, s.cut - s.backAt, to - s.backAt, s.rate)));
    s.cut = to;
    const from = Math.max(s.backAt, to - side);
    s.back = s.back.slice(from - s.backAt);
    s.backAt = from;
  }

  private measure(s: Segment, samples: Float32Array): void {
    const size = frameSizeFor(s.rate || TARGET_SAMPLE_RATE);
    const all = s.frame.length ? mergeChunks([s.frame, samples]) : samples;
    let at = 0;
    for (; at + size <= all.length; at += size) this.levels.push(rmsOf(all.subarray(at, at + size)));
    s.frame = all.slice(at);
  }

  /** The segment records no more: its last part of a second goes too. */
  private close(s: Segment): void {
    if (this.o.up && s.rate) {
      while (s.got - s.cut >= s.rate) this.cutTo(s, s.cut + s.rate);
      if (s.got > s.cut) this.cutTo(s, s.got);
    }
    s.ended = true;
    s.back = new Float32Array(0);
    s.frame = new Float32Array(0);
    void this.tell();
  }

  /**
   * A paused segment is read no more, so the shell is told here what the store holds of it: what
   * it would write on its own is then only what is missing. One that is all in the store, with a
   * later one going on, is of no more use there.
   */
  private async tell(): Promise<void> {
    if (this.over || this.gone || !this.ref) return;
    for (const s of [...this.segments]) {
      if (!s.ended || s.told === Number.POSITIVE_INFINITY) continue;
      const p = this.place(s);
      const later = this.segments.indexOf(s) < this.segments.length - 1;
      if (later && p.ack === s.got) {
        s.told = Number.POSITIVE_INFINITY;
        void this.o.shell.cancel(s.id).catch(() => {});
        continue;
      }
      if (p.ack === s.told) continue;
      s.told = p.ack;
      await this.o.shell.read(s.id, s.got, p).catch((err) => { if (!later) this.lost(err); });
    }
  }

  /** The recorded samples as one run at one rate, while they are all here. */
  samples(): { samples: Float32Array; rate: number } | null {
    if (!this.keeping) return null;
    const used = this.segments.filter((s) => s.got > 0 && s.rate > 0);
    if (!used.length) return { samples: new Float32Array(0), rate: this.facts.rate };
    if (used.every((s) => s.rate === used[0].rate)) return { samples: mergeChunks(used.flatMap((s) => s.kept)), rate: used[0].rate };
    return {
      samples: mergeChunks(used.map((s) => convertSpan(mergeChunks(s.kept), 0, s.got, s.rate))),
      rate: TARGET_SAMPLE_RATE,
    };
  }

  /** Forget it everywhere: thrown away, silent, or its words arrived. The shell's entry goes last,
   *  so a quit in between leaves nothing that would come back. */
  async drop(): Promise<void> {
    if (this.dropped) return;
    this.dropped = true;
    this.over = true;
    // The microphone first: whatever the store takes to answer, it must not listen on.
    const live = this.live;
    if (live) void this.o.shell.read(live.id, live.got, this.place(live), true).catch(() => {});
    await this.o.up?.discard();
    await this.letGo();
  }

  /** Its words came out of the store's own copy, which stays as the message's audio. */
  async delivered(): Promise<void> {
    if (this.dropped) return;
    this.dropped = true;
    this.over = true;
    if (this.ref) await deliveredMacTake(this.ref, this.o.vault, { fetchImpl: this.o.fetchImpl });
    await this.letGo();
  }

  private async letGo(): Promise<void> {
    await this.beginning;
    for (const s of this.segments) if (s.told !== Number.POSITIVE_INFINITY) await this.o.shell.cancel(s.id).catch(() => {});
  }

  /**
   * The composer goes away with it. The shell writes the rest and lets go; that is all that has to
   * succeed. A take the store has not even opened yet has no place to go to: its microphone is off
   * and it waits in the shell for that answer.
   */
  async keep(): Promise<void> {
    if (this.over || this.gone) return;
    this.over = true;
    // A begin still on its way is cancelled by itself (`over`), its words with it: it has none.
    await this.beginning;
    const up = this.o.up;
    const wait = this.o.wait ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms); }));
    let whole = true;
    for (const s of this.segments) {
      if (s.told === Number.POSITIVE_INFINITY) continue;
      for (let n = 1; ; n++) {
        try { await this.o.shell.keep(s.id, this.place(s)); break; } catch (err) {
          if (takeIsGone(err)) break;
          if (!up || n >= 5 || this.dropped) { whole = false; break; }
          if (!up.ref) await up.begin(); else await wait(200 * n);
        }
      }
    }
    // What the shell wrote is all of it; otherwise what is still here goes on to the store.
    if (whole) up?.halt();
    sayKept();
  }
}

/** Every chat of this page asks the store again what it may offer. */
function sayKept(): void {
  try { globalThis.dispatchEvent?.(new Event(MAC_TAKE_KEPT)); } catch { /* no window */ }
}
