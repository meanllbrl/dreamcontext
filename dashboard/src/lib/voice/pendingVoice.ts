import { useEffect, useState } from 'react';
import type { TakeAudio } from './useVoiceCapture';

/**
 * A voice message the owner has sent whose words are not written out yet (owner 2026-12-07:
 * "ses kaydı direkt gitmeli, gittiği yerde yüklenmeli ... önce gitmeli, orada çevrilmeye
 * çalışılmalı"). The composer publishes it the moment the take is sent; the chat draws it as
 * his voice bubble at the end of the conversation with "Yazıya geçiriliyor…", and it turns into
 * the real message (which the agent then gets) once the words are there.
 *
 * A failed one stays, with its audio, until he tries again or removes it: a recording is never
 * lost (rule isme3ydlzb), and a garbled transcript never reaches the agent.
 *
 * A module bus keyed by the chat's session object, like `voiceActivity.ts`: the composer and the
 * transcript are siblings in ChatPane, not parent and child.
 */

export type PendingVoiceStatus = 'transcribing' | 'garbled' | 'failed';

export interface PendingVoice {
  id: string;
  audio: TakeAudio;
  status: PendingVoiceStatus;
  /** When it was sent: the bubble's place and time. */
  at: number;
  /** What a garbled pass heard (dimmed under the notice), or why it failed. */
  detail?: string;
  /** Can be written out again from this device (`canRetryTake`). */
  retryable: boolean;
  /** Its words, when they were written out but the chat refused them (no connection): a retry
   *  sends these instead of writing the audio out again. */
  text?: string;
  /** The take those words came from (the Mac's ref): a retry sends them linked to it. */
  take?: string;
}

export interface PendingVoiceActions {
  retry: (id: string) => void;
  remove: (id: string) => void;
}

interface Entry { items: PendingVoice[]; actions: PendingVoiceActions | null; subs: Set<() => void> }

const bus = new WeakMap<object, Entry>();

function entry(key: object): Entry {
  let e = bus.get(key);
  if (!e) { e = { items: [], actions: null, subs: new Set() }; bus.set(key, e); }
  return e;
}

/** Replace a chat's pending voice messages (the composer is their one writer). */
export function publishPendingVoice(key: object, items: PendingVoice[], actions: PendingVoiceActions | null): void {
  const e = entry(key);
  e.items = items;
  e.actions = actions;
  for (const fn of [...e.subs]) {
    try { fn(); } catch { /* a drawer's failure is its own */ }
  }
}

/** What a chat holds now (a composer mounting again picks up the bubbles it left). */
export function readPendingVoice(key: object): PendingVoice[] {
  return bus.get(key)?.items ?? [];
}

/** A chat's pending voice messages and what their buttons do; redraws when they change. */
export function usePendingVoice(key: object | null): { items: PendingVoice[]; actions: PendingVoiceActions | null } {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!key) return undefined;
    const e = entry(key);
    const fn = () => setTick((n) => n + 1);
    e.subs.add(fn);
    fn();
    return () => { e.subs.delete(fn); };
  }, [key]);
  const e = key ? bus.get(key) : undefined;
  return { items: e?.items ?? [], actions: e?.actions ?? null };
}
