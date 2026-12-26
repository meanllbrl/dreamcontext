import { beatBelieved } from '../../notch-state.js';
import type { PushPayload } from './push-notifier.js';

/**
 * Is the phone app in front right now? Owner, 2026-12-11: "Ben uygulama içindeyken bildirim
 * dışardan gelmemeli, in-app şeklinde gelmeli". While the app is on his screen a notice arrives
 * as the app's own banner, never as an iOS notification on top of it; in the background or closed,
 * the iOS notification stays.
 *
 * THE SAME RULE AS THE MAC NOTCH (`notch-state.ts`): a beat with a short lease, and anything
 * unknown sends the OS notification (better twice than never). The beat is the phone's one small
 * question it already asks every 5 s while it can be seen (`GET /api/changes?inapp=1`, the change
 * hub, sent only while a banner is mounted to draw what comes back), so knowing this costs no
 * extra request. Hiding the app (`visibilitychange`/`pagehide`) says `away` at once; a frozen or
 * killed app simply stops beating and is away after {@link PHONE_FRONT_TTL_MS}.
 *
 * The decision stays in ONE place, the push notifier: the same event that would have been a web
 * push is queued here for that device and rides back on its beats. The service worker never
 * swallows a push (iOS requires every push to show a notification and revokes the permission of
 * one that does not).
 *
 * NEVER NONE: an event stays queued, handed out again on every beat, until a later beat ACKS its
 * id (the phone drew it). One not acked within the lease, or still unacked when the app says
 * away, is sent as the iOS notification after all (`missed`); a rare double beats a lost one.
 */

/** A phone that has not beaten for this long is away: two missed asks at Light mode's 10 s cadence. */
export const PHONE_FRONT_TTL_MS = 20_000;
/** A beat this soon after `away` is a request that was already on its way: not a return to front. */
export const AWAY_SETTLE_MS = 1_500;
/** At most this many waiting in-app events per device; older ones fall to the iOS notification. */
const MAX_QUEUED = 20;

/** One in-app notice as the phone receives it: the push's own payload, its id and when it was made. */
export interface InAppEvent extends PushPayload {
  id: number;
  at: number;
}

interface Waiting {
  event: InAppEvent;
  missed: () => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface PhoneFrontDeps {
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> | null;
  clearTimer?: (t: ReturnType<typeof setTimeout>) => void;
}

export class PhoneFront {
  private readonly beats = new Map<string, number>();
  private readonly awayAt = new Map<string, number>();
  /** The Threads post each device has open, as its last beat said. */
  private readonly reading = new Map<string, string>();
  private readonly queues = new Map<string, Waiting[]>();
  /** Event ids start at the boot time (ms), so a restarted server never reuses an id a phone already acked. */
  private seq = Date.now();
  private readonly now: () => number;
  private readonly setTimer: NonNullable<PhoneFrontDeps['setTimer']>;
  private readonly clearTimer: NonNullable<PhoneFrontDeps['clearTimer']>;

  constructor(d: PhoneFrontDeps = {}) {
    this.now = d.now ?? Date.now;
    this.setTimer = d.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
    this.clearTimer = d.clearTimer ?? ((t) => clearTimeout(t));
  }

  /**
   * The device asked while it could be seen and draw a banner: it is in front. `ack` is the
   * highest event id it has drawn; those leave the queue. Every event still unacked is handed out
   * (the phone drops ids it already showed).
   */
  beat(device: string, ack: number | null = null, reading: string | null = null): InAppEvent[] {
    const now = this.now();
    if (reading) this.reading.set(device, reading); else this.reading.delete(device);
    const away = this.awayAt.get(device);
    if (away === undefined || now - away > AWAY_SETTLE_MS) {
      this.awayAt.delete(device);
      this.beats.set(device, now);
    }
    const q = this.queues.get(device);
    if (!q?.length) return [];
    if (ack !== null) {
      const keep = q.filter((w) => {
        if (w.event.id > ack) return true;
        if (w.timer) this.clearTimer(w.timer);
        return false;
      });
      if (keep.length) this.queues.set(device, keep);
      else { this.queues.delete(device); return []; }
      return keep.map((w) => w.event);
    }
    return q.map((w) => w.event);
  }

  /** The app was hidden: away now, and whatever it did not ack goes out as iOS notifications. */
  away(device: string): number {
    this.beats.delete(device);
    this.awayAt.set(device, this.now());
    return this.flush(device);
  }

  /** Is this device's app on screen right now (a believed beat)? Unknown is not in front. */
  inFront(device: string): boolean {
    const at = this.beats.get(device);
    if (at === undefined) return false;
    if (beatBelieved(at, this.now(), PHONE_FRONT_TTL_MS)) return true;
    this.beats.delete(device);
    return false;
  }

  /** The device in front that shows this Threads post now, or null. */
  readerOf(ref: string): string | null {
    return this.frontDevices().find((d) => this.reading.get(d) === ref) ?? null;
  }

  /** The devices in front right now. */
  frontDevices(): string[] {
    return [...this.beats.keys()].filter((d) => this.inFront(d));
  }

  /**
   * Hold `payload` for `device` until a beat acks it. `missed` sends it as the iOS notification
   * instead, called once if it is not acked within the lease, the device goes away first, or the
   * queue overflows.
   */
  queue(device: string, payload: PushPayload, missed: () => void): void {
    const w: Waiting = { event: { ...payload, id: ++this.seq, at: this.now() }, missed, timer: null };
    w.timer = this.setTimer(() => this.expire(device, w), PHONE_FRONT_TTL_MS);
    const q = this.queues.get(device) ?? [];
    q.push(w);
    while (q.length > MAX_QUEUED) this.fire(q.shift()!);
    this.queues.set(device, q);
  }

  /** A signed-out device: forget it without sending anything. */
  forget(device: string): void {
    this.beats.delete(device);
    this.awayAt.delete(device);
    for (const w of this.queues.get(device) ?? []) if (w.timer) this.clearTimer(w.timer);
    this.queues.delete(device);
  }

  private expire(device: string, w: Waiting): void {
    const q = this.queues.get(device);
    const i = q?.indexOf(w) ?? -1;
    if (!q || i < 0) return;
    q.splice(i, 1);
    if (!q.length) this.queues.delete(device);
    w.timer = null;
    this.fire(w);
  }

  private flush(device: string): number {
    const q = this.queues.get(device);
    if (!q?.length) return 0;
    this.queues.delete(device);
    for (const w of q) this.fire(w);
    return q.length;
  }

  private fire(w: Waiting): void {
    if (w.timer) { this.clearTimer(w.timer); w.timer = null; }
    try { w.missed(); } catch (err) { console.warn('[handsfree-push] in-app fallback failed:', (err as Error)?.message ?? err); }
  }
}

/** The server's one instance: the change route beats it, the push notifier reads it. */
export const phoneFront = new PhoneFront();

/**
 * Is he using the phone app right now (any signed-in phone has it in front)? Then the phone app
 * is his channel and wins over Telegram (owner 2026-12-11: "mobil uygulamayı kullanıyorum ama
 * bildirimler hala telegramdan geliyor"): the hub sends nothing to a bot and streams nothing
 * while this is true, and the phone gets it in-app. Unknown (no believed beat) is false: Telegram
 * keeps today's rule the moment the app is put down.
 */
export function phoneInFront(vault?: string | null): boolean {
  if (phoneFront.frontDevices().length === 0) return false;
  if (vault === undefined) return true;
  // Only a project the phone carries (Mac mode exposes it): any other keeps Telegram (end review).
  try { return !!vault && phoneCarries(vault); } catch { return false; }
}

let phoneCarries: (vault: string) => boolean = () => false;

/** Which projects the phone app carries (the Mac mode route wires its exposed list at arm time). */
export function setPhoneCarries(fn: (vault: string) => boolean): void { phoneCarries = fn; }
