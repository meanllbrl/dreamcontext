import { useEffect, useState } from 'react';
import type { TakeAudio, TakeEvent, TakeProgress } from './useVoiceCapture';
import type { Attachment, VoiceChip } from '../../components/sleepy/chat/composerScratch';
import { registerUnsentSource } from '../unsentText';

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
  /** What its bubble says instead of the usual line (why a sent message did not go). */
  note?: string;
  /** Can be written out again from this device (`canRetryTake`). */
  retryable: boolean;
  /** Its words, when they were written out but the chat refused them (no connection): a retry
   *  sends these instead of writing the audio out again. */
  text?: string;
  /** The take those words came from (the Mac's ref): a retry sends them linked to it. */
  take?: string;
  /** Its words are written out and wait their turn: they go once every earlier bubble has settled
   *  (`nextVoiceToSend`), so voice notes reach the chat in the order they were spoken. */
  queued?: boolean;
  /** A whole message he sent while one of its voice chips was still being written out (owner
   *  2026-12-12: send never waits): his words, its chips and its quote, as the box held them. Its
   *  bubble shows them at once; the message goes once every voice chip has its words
   *  (`heldState`), never half. `audio` is unused (ms 0). */
  held?: HeldMessage;
}

export interface HeldMessage {
  draft: string;
  chips: Attachment[];
  quote: string | null;
  /** A filtered Super chat's About block as it stood when he pressed send (it opens the message
   *  as a box send would have, even if the filter changed meanwhile). */
  about?: string;
}

export interface PendingVoiceActions {
  retry: (id: string) => void;
  remove: (id: string) => void;
  /** A held message: send it without its voice chips that could not be written out. */
  dropVoice?: (id: string) => void;
}

interface Entry { items: PendingVoice[]; actions: PendingVoiceActions | null; subs: Set<() => void> }

const bus = new WeakMap<object, Entry>();
/** The chats on screen holding any pending voice message (being written out, failed, queued,
 *  held): words and recordings that live only in this page, so a reload the window starts on its
 *  own (a newer build, `stalePageReload.ts`) waits for them. Only a chat something still draws
 *  (a subscriber): a session a respawn replaced, or a closed chat, never holds the page forever. */
const holding = new Set<object>();
registerUnsentSource(() => holding.size > 0);

function sync(key: object, e: Entry): void {
  if (e.items.length && e.subs.size) holding.add(key); else holding.delete(key);
}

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
  sync(key, e);
  for (const fn of [...e.subs]) {
    try { fn(); } catch { /* a drawer's failure is its own */ }
  }
}

/**
 * The chat took a bubble's words: the bubble leaves the bus NOW, in the same tick its real
 * message joins the transcript, so React draws both changes in one commit. Left to the
 * composer's own state and its publishing effect, the bubble stayed one more frame beside the
 * message it had become (two copies of his voice message, the list 105 px taller for a frame).
 * The composer's effect publishes the same list again afterwards, which changes nothing.
 */
export function dropPendingVoice(key: object, id: string): void {
  const e = bus.get(key);
  if (!e || !e.items.some((p) => p.id === id)) return;
  publishPendingVoice(key, e.items.filter((p) => p.id !== id), e.actions);
}

/**
 * A message he sent waits for a voice chip's words: it is on the bus in the same tick the box is
 * emptied for it, so whoever asks what the box holds never finds it in neither place. The
 * composer's effect publishes the same list again afterwards.
 */
export function addPendingVoice(key: object, item: PendingVoice): void {
  const e = entry(key);
  publishPendingVoice(key, [...e.items.filter((p) => p.id !== item.id), item], e.actions);
}

/**
 * What is left of a chat's pending voice messages once its composer stops (it unmounts, or its
 * session is replaced): a take being written out stops with the composer, so its bubble and every
 * voice chip still being written out become failed, kept with their recordings for Try again.
 * Held messages always stay; a bubble whose words are written out and only wait their turn stays
 * as it is. A bare transcribing bubble with nothing to retry from goes (its recovered row offers it).
 */
export function stopPendingVoice(items: readonly PendingVoice[]): PendingVoice[] {
  const stopped = (c: Attachment): Attachment => (c.kind === 'voice' && c.voice?.state === 'transcribing' ? { ...c, voice: { ...c.voice, state: 'failed' } } : c);
  return items
    .filter((p) => p.status !== 'transcribing' || p.retryable || !!p.text || !!p.held)
    .map((p) => (p.held ? { ...p, held: { ...p.held, chips: p.held.chips.map(stopped) } } : p))
    .map((p) => (p.status === 'transcribing' && !(p.held && p.queued) ? { ...p, status: 'failed' as const } : p));
}

/**
 * A respawn (an account switch, a permission or mode switch, Resume, an empty tab handed to
 * another tool) replaces the session this bus is keyed by, and the chat's composer remounts
 * against the new one. Called where the respawn happens, BEFORE the new composer renders, so its
 * first state already holds them: what he sent and is still waiting (held messages, voice notes)
 * never depends on the order React unmounts the old composer and mounts the new one.
 */
export function carryPendingVoice(from: object, to: object): void {
  const left = stopPendingVoice(readPendingVoice(from));
  if (left.length) publishPendingVoice(to, left, null);
}

/** What a chat holds now (a composer mounting again picks up the bubbles it left). */
export function readPendingVoice(key: object): PendingVoice[] {
  return bus.get(key)?.items ?? [];
}

/** Call `fn` now and whenever a chat's pending voice messages change; returns the unsubscribe. */
export function subscribePendingVoice(key: object, fn: () => void): () => void {
  const e = entry(key);
  e.subs.add(fn);
  sync(key, e);
  fn();
  return () => { e.subs.delete(fn); sync(key, e); };
}

/** A chat's pending voice messages and what their buttons do; redraws when they change. */
export function usePendingVoice(key: object | null): { items: PendingVoice[]; actions: PendingVoiceActions | null } {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!key) return undefined;
    return subscribePendingVoice(key, () => setTick((n) => n + 1));
  }, [key]);
  const e = key ? bus.get(key) : undefined;
  return { items: e?.items ?? [], actions: e?.actions ?? null };
}

/** The words a bubble shows while its take is written out. */
export interface TakeNoteWords {
  uploading: string;
  parts: string;
  retry: string;
  clock: (ms: number) => string;
  retries: number;
}

/** A take's progress line under its bubble ('' = none yet). Pure. */
export function takeNote(progress: TakeProgress | null, attempt: number, w: TakeNoteWords): string {
  if (progress?.stage === 'uploading' && progress.leftMs >= 1000) return w.uploading.replace('{t}', w.clock(progress.leftMs));
  if (progress?.stage === 'parts') return w.parts.replace('{done}', String(progress.done)).replace('{n}', String(progress.total));
  if (attempt > 0) return w.retry.replace('{n}', String(attempt)).replace('{max}', String(w.retries));
  return '';
}

/**
 * A detached take's word on its bubble (`VoiceCapture.detach`), every outcome but its words
 * (those the composer sends). Silence drops the bubble (nothing was said); not understood or not
 * written out keeps it with its audio (never lost, never sent as text). Pure.
 */
export function bubbleOnTakeEvent(list: readonly PendingVoice[], id: string, e: Exclude<TakeEvent, { kind: 'done' }>, note = ''): PendingVoice[] {
  if (e.kind === 'silent') return list.filter((p) => p.id !== id);
  return list.map((p) => {
    if (p.id !== id) return p;
    if (e.kind === 'progress') {
      if (p.status !== 'transcribing') return p;
      if (note) return { ...p, detail: note };
      const { detail: _drop, ...rest } = p;
      return rest;
    }
    const detail = e.kind === 'garbled' ? e.heard : e.error;
    // A progress line it showed before is no longer true (and must not read as what was heard).
    const { detail: _old, ...rest } = p;
    return { ...rest, status: e.kind === 'garbled' ? 'garbled' as const : 'failed' as const, ...(detail ? { detail } : {}) };
  });
}

/**
 * The voice note whose words go next, in the order the notes were sent (`at`): the first one
 * whose words wait (`queued`), unless an earlier one is still being written out or sent. One
 * not understood or not written out (garbled, failed) never holds the others back. Pure.
 */
export function nextVoiceToSend(list: readonly PendingVoice[]): PendingVoice | null {
  const ordered = [...list].sort((a, b) => a.at - b.at);
  for (const p of ordered) {
    if (p.status !== 'transcribing') continue;
    return p.queued && typeof p.text === 'string' ? p : null;
  }
  return null;
}

/**
 * Where a held message stands: `ready` once no voice chip waits for words (each is done or has no
 * audio left), `waiting` while one is still written out, else `garbled` / `failed` (the first such
 * chip's word, kept with its audio for Try again). Pure.
 */
export function heldState(chips: readonly Pick<Attachment, 'kind' | 'voice'>[]): { state: 'ready' | 'waiting' | 'garbled' | 'failed'; detail?: string } {
  const voices = chips.filter((c) => c.kind === 'voice' && c.voice);
  if (voices.some((c) => c.voice?.state === 'transcribing')) return { state: 'waiting' };
  const bad = voices.find((c) => c.voice?.state === 'garbled' || c.voice?.state === 'failed');
  if (bad?.voice) return { state: bad.voice.state as 'garbled' | 'failed', ...(bad.voice.detail ? { detail: bad.voice.detail } : {}) };
  return { state: 'ready' };
}

/** One voice chip of a held message changed (its words came, it failed, it was silent: `null`
 *  removes it). Every other entry is returned as it was. Pure. */
export function patchHeld(list: readonly PendingVoice[], chipId: string, patch: Partial<VoiceChip> | null): PendingVoice[] {
  return list.map((p) => {
    if (!p.held || !p.held.chips.some((c) => c.id === chipId)) return p;
    const chips = patch === null
      ? p.held.chips.filter((c) => c.id !== chipId)
      : p.held.chips.map((c) => (c.id === chipId && c.voice ? { ...c, voice: { ...c.voice, ...patch } } : c));
    return { ...p, held: { ...p.held, chips } };
  });
}
