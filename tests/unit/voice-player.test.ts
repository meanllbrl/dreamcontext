/**
 * The one voice message player (owner 2026-12-26: it starts late however often he taps, forgets
 * his place on another page, and cannot be dragged): a tap during loading never restarts the load,
 * the place is remembered per audio, a finished audio starts over, a takeover keeps the first
 * one's place, and the wave is a slider.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

const { playReply, toggleReply, seekReply, stopReply, stopAnyReply, setReplySpeed, holdsReply, primeReplyPlayer, replyGeneration, resetReplyPlayerForTests, LOAD_GIVE_UP_MS, STALL_SHOWN_MS } = await import('../../dashboard/src/lib/voice/replyPlayer.js');
const { readPlace, savePlace } = await import('../../dashboard/src/lib/voice/playPlaces.js');
const { VoiceWave, wavePart, waveKey } = await import('../../dashboard/src/components/phone/VoiceWave.js');

/** A media element that loads only when the test says so. */
class FakeAudio {
  static last: FakeAudio;
  loads = 0; plays = 0; muted = false; paused = true; ended = false; seeking = false;
  duration = NaN; currentTime = 0; playbackRate = 1; defaultPlaybackRate = 1; preservesPitch = true;
  error: unknown = null;
  onloadedmetadata?: () => void; onplaying?: () => void; onwaiting?: () => void; onpause?: () => void;
  ontimeupdate?: () => void; onended?: () => void; onerror?: () => void;
  refuse: string | null = null;
  #src = '';
  constructor() { FakeAudio.last = this; }
  get src() { return this.#src; }
  set src(v: string) { this.#src = v; this.loads += 1; this.duration = NaN; this.currentTime = 0; this.ended = false; this.error = null; this.playbackRate = this.defaultPlaybackRate; }
  play() {
    this.plays += 1;
    if (this.refuse) { const e = new Error('no'); e.name = this.refuse; return Promise.reject(e); }
    this.paused = false; this.ended = false;
    return Promise.resolve();
  }
  pause() { if (!this.paused) { this.paused = true; this.onpause?.(); } }
  arrive(dur: number) { this.duration = dur; this.onloadedmetadata?.(); this.onplaying?.(); }
  at(sec: number) { this.currentTime = sec; this.ontimeupdate?.(); }
  finish() { this.at(this.duration); this.paused = true; this.ended = true; this.onpause?.(); this.onended?.(); }
}

const card = () => {
  const seen = { states: [] as string[], sec: -1, dur: -1 };
  return { seen, hooks: { onState: (s: string) => { seen.states.push(s); }, onTime: (sec: number, dur: number) => { seen.sec = sec; seen.dur = dur; } } };
};
const A = { url: '/a.mp3', key: 'a', ms: 65_000 };
const B = { url: '/b.mp3', key: 'b', ms: 30_000 };

beforeEach(() => {
  vi.useFakeTimers();
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } });
  vi.stubGlobal('Audio', FakeAudio);
  resetReplyPlayerForTests();
});
afterEach(() => { resetReplyPlayerForTests(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('a tap', () => {
  it('shows loading at once, and more taps while it loads never load it again', () => {
    const c = card();
    const t = playReply(A, c.hooks);
    expect(c.seen.states).toEqual(['loading']);
    for (let i = 0; i < 8; i += 1) expect(toggleReply(t)).toBe(true);
    expect(FakeAudio.last.loads).toBe(1);
    expect(FakeAudio.last.paused).toBe(false);
    FakeAudio.last.arrive(65);
    expect(c.seen.states).toEqual(['loading', 'playing']);
  });

  it('pauses and goes on without loading again', () => {
    const c = card();
    const t = playReply(A, c.hooks);
    FakeAudio.last.arrive(65);
    FakeAudio.last.at(12);
    toggleReply(t);
    expect(c.seen.states.at(-1)).toBe('paused');
    toggleReply(t);
    expect(c.seen.states.at(-1)).toBe('playing');
    expect(FakeAudio.last.loads).toBe(1);
  });

  it('that cannot play says so and lets go, so the next tap tries again', async () => {
    const c = card();
    playReply(A, c.hooks);
    FakeAudio.last.error = { code: 4 };
    FakeAudio.last.onerror?.();
    expect(c.seen.states.at(-1)).toBe('failed');
    const late = card();
    const t = playReply(A, late.hooks);
    await vi.advanceTimersByTimeAsync(LOAD_GIVE_UP_MS + 1);
    expect(late.seen.states.at(-1)).toBe('failed');
    expect(holdsReply(t)).toBe(false);
  });

  it('refused by the browser: a tap fails aloud, an automatic play waits quietly for a tap', async () => {
    primeReplyPlayer();
    FakeAudio.last.refuse = 'NotAllowedError';
    const tap = card();
    playReply(A, tap.hooks);
    await vi.advanceTimersByTimeAsync(0);
    expect(tap.seen.states.at(-1)).toBe('failed');
    const auto = card();
    playReply(A, auto.hooks, { since: replyGeneration() });
    await vi.advanceTimersByTimeAsync(0);
    expect(auto.seen.states).toEqual(['loading', 'idle']);
  });

  it('a short wait in the middle draws no spinner, a long one does', async () => {
    const c = card();
    playReply(A, c.hooks);
    FakeAudio.last.arrive(65);
    FakeAudio.last.onwaiting?.();
    FakeAudio.last.onplaying?.();
    await vi.advanceTimersByTimeAsync(STALL_SHOWN_MS + 1);
    expect(c.seen.states).toEqual(['loading', 'playing']);
    FakeAudio.last.onwaiting?.();
    await vi.advanceTimersByTimeAsync(STALL_SHOWN_MS + 1);
    expect(c.seen.states.at(-1)).toBe('loading');
  });
});

describe('the place', () => {
  it('survives leaving the page while it plays, and the next play goes on from there', () => {
    const t = playReply(A, card().hooks);
    FakeAudio.last.arrive(65);
    FakeAudio.last.at(20.5);
    stopReply(t);
    expect(readPlace('a')).toEqual({ sec: 20.5, dur: 65 });
    // The app opened again: a new element, the same storage.
    resetReplyPlayerForTests();
    const c = card();
    playReply(A, c.hooks);
    FakeAudio.last.arrive(65);
    expect(FakeAudio.last.currentTime).toBe(20.5);
    expect(c.seen.sec).toBe(20.5);
  });

  it('is kept when another audio takes over, and when Stop silences it', () => {
    const first = card();
    playReply(A, first.hooks);
    FakeAudio.last.arrive(65);
    FakeAudio.last.at(9);
    playReply(B, card().hooks);
    expect(first.seen.states.at(-1)).toBe('idle');
    expect(readPlace('a')?.sec).toBe(9);
    FakeAudio.last.arrive(30);
    expect(FakeAudio.last.currentTime).toBe(0);
    FakeAudio.last.at(4);
    stopAnyReply();
    expect(readPlace('b')?.sec).toBe(4);
    expect(FakeAudio.last.paused).toBe(true);
  });

  it('is not lost by a takeover before the file arrived', () => {
    savePlace('a', 33, 65);
    playReply(A, card().hooks);
    playReply(B, card().hooks);
    expect(readPlace('a')?.sec).toBe(33);
  });

  it('is gone once it finished: the next play starts at the beginning', () => {
    const c = card();
    playReply(A, c.hooks);
    FakeAudio.last.arrive(65);
    FakeAudio.last.at(50);
    FakeAudio.last.finish();
    expect(c.seen.states.at(-1)).toBe('idle');
    expect(c.seen.sec).toBe(0);
    expect(readPlace('a')).toBeNull();
  });

  it('is written while it plays, survives a speed change, and is not used for a file of another length', () => {
    const t = playReply(A, card().hooks, { speed: 1.5 });
    FakeAudio.last.arrive(65);
    expect(FakeAudio.last.playbackRate).toBe(1.5);
    vi.advanceTimersByTime(2_500);
    FakeAudio.last.at(3);
    expect(readPlace('a')?.sec).toBe(3);
    setReplySpeed(t, 2);
    expect(FakeAudio.last.playbackRate).toBe(2);
    expect(FakeAudio.last.currentTime).toBe(3);
    stopReply(t);
    playReply(A, card().hooks);
    FakeAudio.last.arrive(20);
    expect(FakeAudio.last.currentTime).toBe(0);
  });
});

describe('the drag', () => {
  it('moves the audio, playing, paused, still loading or not started', () => {
    seekReply(null, A, 40, 65);
    expect(readPlace('a')?.sec).toBe(40);
    const t = playReply(A, card().hooks);
    seekReply(t, A, 10, 65);
    FakeAudio.last.arrive(65);
    expect(FakeAudio.last.currentTime).toBe(10);
    seekReply(t, A, 30, 65);
    expect(FakeAudio.last.currentTime).toBe(30);
    toggleReply(t);
    seekReply(t, A, 50, 65);
    expect(FakeAudio.last.currentTime).toBe(50);
    expect(readPlace('a')?.sec).toBe(50);
  });

  it('a finger to seconds: clamped to the wave', () => {
    expect(wavePart(150, 100, 200)).toBe(0.25);
    expect(wavePart(0, 100, 200)).toBe(0);
    expect(wavePart(999, 100, 200)).toBe(1);
    expect(wavePart(5, 0, 0)).toBe(0);
  });

  it('the arrow keys, Home and End', () => {
    expect(waveKey('ArrowRight', 10, 65)).toBe(15);
    expect(waveKey('ArrowLeft', 3, 65)).toBe(0);
    expect(waveKey('Home', 30, 65)).toBe(0);
    expect(waveKey('End', 30, 65)).toBe(65);
    expect(waveKey('Tab', 30, 65)).toBeNull();
  });

  it('reads as a slider', () => {
    const html = renderToStaticMarkup(createElement(VoiceWave as never, { id: 'a', sec: 32.5, dur: 65, label: 'Place', valueText: '0:33 / 1:05', dragging: false, onDrag: () => {}, onSeek: () => {} } as never));
    expect(html).toContain('role="slider"');
    expect(html).toContain('aria-valuemax="65"');
    expect(html).toContain('aria-valuetext="0:33 / 1:05"');
    expect(html.match(/data-on=""/g)).toHaveLength(14);
  });
});
