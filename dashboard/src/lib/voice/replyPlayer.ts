/**
 * The one audio element a chat's spoken reply plays through (`chat/VoiceCard.tsx`), unlocked on
 * the owner's own tap so the reply can play by itself when it arrives (owner 2026-12-13: "ben
 * yazsam da sen sesli konuş diyorsam sesli konuşacaksın").
 *
 * WHY ONE SHARED ELEMENT. iPhone Safari plays sound only from a media element that has already
 * played inside a user gesture. The reply's audio is made seconds after he tapped Send (the
 * answer streams, then `/api/agent/voice/summary` speaks it), far outside that gesture, so a new
 * `Audio()` there is refused. {@link primeReplyPlayer} runs INSIDE the send tap: it plays a few
 * milliseconds of silence on this element, and the same element then takes the reply's audio
 * later. Where the phone still refuses (low-power mode, a muted page), the reply stays a voice
 * message with its play button: nothing is lost, it waits for a tap, like Telegram's.
 *
 * Only one reply plays at a time: a new one stops the one before (its card hears `onStop`).
 */

/** 0.05 s of silent 8 kHz mono PCM: enough for Safari to count the element as played. */
function silentWav(): string {
  const samples = 400;
  const bytes = new Uint8Array(44 + samples * 2);
  const v = new DataView(bytes.buffer);
  const ascii = (o: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i); };
  ascii(0, 'RIFF'); v.setUint32(4, 36 + samples * 2, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ascii(36, 'data'); v.setUint32(40, samples * 2, true);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:audio/wav;base64,${btoa(bin)}`;
}

let element: HTMLAudioElement | null = null;
let primed = false;
let owner: { onStop: () => void } | null = null;
/** Bumped by every {@link stopAnyReply}: a reply that started loading before his Stop never
 *  starts by itself after it (`playReply`'s `since`). */
let generation = 0;

/** The current stop generation, read by a card before it starts making an automatic reply. */
export function replyGeneration(): number {
  return generation;
}

function el(): HTMLAudioElement | null {
  if (element) return element;
  if (typeof Audio === 'undefined') return null;
  try { element = new Audio(); } catch { element = null; }
  return element;
}

/** Call inside the owner's tap (Send). Cheap and silent; never throws. */
export function primeReplyPlayer(): void {
  const a = el();
  if (!a || primed) return;
  // Something is playing through it already (a reply): it is unlocked, and must not be cut.
  if (owner) return;
  try {
    a.src = silentWav();
    const p = a.play();
    if (p && typeof p.then === 'function') p.then(() => { primed = true; }, () => { /* refused: a tap will play */ });
    else primed = true;
  } catch { /* no media here: the play button stays the way */ }
}

/** Who holds the element now: the token {@link playReply} handed out. */
export type ReplyToken = { onStop: () => void };

/**
 * Play `url` through the shared element, stopping whatever played before. Resolves the holder's
 * token when it started; null when the browser refused (the card keeps its play button). `onEnd`
 * runs when it finishes on its own; `onStop` when another reply or {@link stopReply} cut it.
 */
export async function playReply(url: string, hooks: { onEnd: () => void; onStop: () => void }, opts: { since?: number } = {}): Promise<ReplyToken | null> {
  const a = el();
  if (!a) return null;
  // An automatic play he stopped while it was still being made: it waits for a tap instead.
  if (opts.since !== undefined && opts.since !== generation) return null;
  const prev = owner;
  owner = null;
  try { a.pause(); } catch { /* nothing playing */ }
  prev?.onStop();
  const me: ReplyToken = { onStop: hooks.onStop };
  owner = me;
  a.onended = () => { if (owner === me) { owner = null; hooks.onEnd(); } };
  try {
    a.src = url;
    await a.play();
    primed = true;
    return owner === me ? me : null;
  } catch {
    if (owner === me) owner = null;
    return null;
  }
}

/** `token` still holds the element (nothing else started since). */
export function holdsReply(token: ReplyToken | null): boolean {
  return !!token && owner === token;
}

/** Pause the holder's reply; a token that no longer holds it does nothing. */
export function pauseReply(token: ReplyToken | null): void {
  if (!holdsReply(token)) return;
  try { element?.pause(); } catch { /* nothing to pause */ }
}

/** Resume the holder's paused reply. False when it no longer holds the element or was refused. */
export async function resumeReply(token: ReplyToken | null): Promise<boolean> {
  if (!holdsReply(token) || !element) return false;
  try { await element.play(); return true; } catch { return false; }
}

/** Stop the holder's reply (its card unmounting); another holder's reply plays on. */
export function stopReply(token: ReplyToken | null): void {
  if (!holdsReply(token)) return;
  owner = null;
  try { element?.pause(); } catch { /* nothing playing */ }
}

/** Stop whatever reply is playing, whoever holds it (Stop, a steer, the mic pressed): his
 *  barge-in silences this path too, never only the pane's own speech queue. */
export function stopAnyReply(): void {
  generation += 1;
  const prev = owner;
  owner = null;
  try { element?.pause(); } catch { /* nothing playing */ }
  prev?.onStop();
}

/** Tests only. */
export function resetReplyPlayerForTests(): void {
  element = null; primed = false; owner = null; generation = 0;
}
