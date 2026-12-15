/**
 * Live mix (plan studio-video C4, P3): Mute and Solo are heard at once, before any render. While a
 * Mute or Solo is on, the video plays silent and each audible audio layer plays its own file, held
 * on the video's clock: a layer that drifts more than 80 ms is put back. When every Mute and Solo
 * is off the video's own (rendered) sound returns and the layer players stop.
 */
import type { Layer } from './studioApi';

/** How far a layer's player may drift from the video before it is put back (seconds). */
export const REALIGN_S = 0.08;

export interface MixState { muted: ReadonlySet<string>; solo: ReadonlySet<string> }

/** Whether the mix is live: any Mute or Solo pressed. */
export const mixLive = (m: MixState): boolean => m.muted.size > 0 || m.solo.size > 0;

/** Whether an audio layer is heard: soloed when any solo is on, else not muted (nor muted in the map). */
export function audible(l: Pick<Layer, 'id' | 'muted' | 'hidden'>, m: MixState): boolean {
  if (l.hidden) return false;
  if (m.solo.size > 0) return m.solo.has(l.id);
  return !m.muted.has(l.id) && !l.muted;
}

/** The second inside the layer's file that matches the video's second, or null outside the layer. */
export function layerTime(l: Pick<Layer, 'from' | 'dur' | 'trim'>, videoT: number, fps: number): number | null {
  const start = l.from / fps;
  const end = (l.from + l.dur) / fps;
  if (videoT < start || videoT >= end) return null;
  return videoT - start + (l.trim ?? 0);
}

/** Whether a player at `at` must be put back to `want`. */
export const needsRealign = (at: number, want: number): boolean => Math.abs(at - want) > REALIGN_S;

/** The players of one asset's audio layers, held to a video element. */
export class LiveMix {
  private players = new Map<string, HTMLAudioElement>();
  private raf = 0;

  constructor(private video: HTMLVideoElement, private layers: readonly Layer[], private urls: Readonly<Record<string, string>>, private fps: number) {}

  /** Apply a mix; a mix with nothing pressed gives the video its sound back. */
  set(m: MixState): void {
    if (!mixLive(m)) { this.stop(); return; }
    this.video.muted = true;
    for (const l of this.layers) {
      if (l.kind !== 'audio' || !this.urls[l.id]) continue;
      let p = this.players.get(l.id);
      if (!p) {
        p = new Audio(this.urls[l.id]);
        p.preload = 'auto';
        this.players.set(l.id, p);
      }
      p.volume = Math.min(1, Math.max(0, l.volume ?? 1));
      p.dataset.on = audible(l, m) ? '1' : '';
    }
    if (!this.raf) this.tick();
  }

  private tick = (): void => {
    const v = this.video;
    for (const l of this.layers) {
      const p = this.players.get(l.id);
      if (!p) continue;
      const want = p.dataset.on ? layerTime(l, v.currentTime, this.fps) : null;
      if (want === null || v.paused) {
        if (!p.paused) p.pause();
        if (want !== null && needsRealign(p.currentTime, want)) p.currentTime = want;
        continue;
      }
      if (needsRealign(p.currentTime, want)) p.currentTime = want;
      if (p.paused) void p.play().catch(() => undefined);
    }
    this.raf = window.requestAnimationFrame(this.tick);
  };

  stop(): void {
    if (this.raf) window.cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const p of this.players.values()) { p.pause(); p.removeAttribute('src'); p.load(); }
    this.players.clear();
    this.video.muted = false;
  }
}
