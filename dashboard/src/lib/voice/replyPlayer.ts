/**
 * The one audio element a chat's spoken reply plays through (the in-chat voice card is gone, owner 2026-12-13), unlocked on
 * the owner's own tap so the reply can play by itself when it arrives (owner 2026-12-13: "ben
 * yazsam da sen sesli konuş diyorsam sesli konuşacaksın").
 *
 * WHY ONE SHARED ELEMENT. iPhone Safari plays sound only from a media element that has already
 * played inside a user gesture. The reply's audio is made seconds after he tapped Send (the
 * answer streams, then `/api/agent/voice/summary` speaks it), far outside that gesture, so a new
 * `Audio()` there is refused. {@link primeReplyPlayer} runs INSIDE the send tap: it plays a few
 * milliseconds of MUTED silence on this element (muted, so his music plays on), and the same element then takes the reply's audio
 * later. Where the phone still refuses (low-power mode, a muted page), the reply stays a voice
 * message with its play button: nothing is lost, it waits for a tap, like Telegram's.
 *
 * EVERY voice message plays through it (an agent's audio file, a spoken answer, his own note), so
 * only one plays at a time: a new one stops the one before, which keeps its place (`playPlaces`).
 *
 * A TAP NEVER RESTARTS A LOAD (owner 2026-12-26: he tapped play again and again and it started very
 * late). Setting `src` again throws away what already arrived: with a Mac that answered 2 s late,
 * eight taps put the start off by 9 s. The holder has a state from the first tap on (`loading`),
 * and {@link toggleReply} leaves a loading one alone.
 */

import { applySpeed } from './playbackSpeed';
import { placeFits, readPlace, savePlace } from './playPlaces';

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
let owner: ReplyToken | null = null;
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
  // The app closed or put away while it plays: the place of this second, not of the last write.
  if (element && typeof window !== 'undefined' && typeof document !== 'undefined') {
    const keep = () => { if (owner) keepPlace(owner); };
    window.addEventListener('pagehide', keep);
    document.addEventListener('visibilitychange', keep);
  }
  return element;
}

/**
 * His message itself asks for a spoken answer: an explicit ask ("sesli konuş", "sesli cevap ver",
 * "answer by voice", "read it aloud"), matched as whole words. Never a word that only contains
 * one ("konuşma", "voice notes", "sesli mesaj özelliği"): those talk ABOUT voice and must not
 * unlock the phone's player.
 */
const LETTER = '[\\p{L}\\p{N}]';
const VOICE_ASK = new RegExp(
  `(?<!${LETTER})(?:`
  + 'sesli\\s+(?:konuş(?!ma)\\p{L}*|cevapla\\p{L}*|yanıtla\\p{L}*|(?:cevap|yanıt)\\s+ver\\p{L}*|anlat\\p{L}*|söyle\\p{L}*|oku\\p{L}*)'
  + '|sesle\\s+(?:konuş(?!ma)\\p{L}*|cevapla\\p{L}*|yanıtla\\p{L}*|(?:cevap|yanıt)\\s+ver\\p{L}*|anlat\\p{L}*|söyle\\p{L}*|oku\\p{L}*)'
  + '|(?:cevab\\p{L}*|yanıt\\p{L}*|bunu|bana)\\s+seslendir\\p{L}*'
  + '|oku\\s+bana'
  + '|(?:answer|reply|respond|talk|speak)\\s+(?:to\\s+me\\s+)?(?:by|with|in)\\s+(?:a\\s+)?voice'
  + '|voice\\s+(?:reply|replies|answer|answers)\\s+(?:please|on)'
  + '|(?:read|say|answer|reply|speak)\\s+(?:\\S+\\s+){0,2}?(?:aloud|out\\s+loud)'
  + `)(?!${LETTER})`,
  'u',
);
export function asksForVoiceReply(text: string): boolean {
  return VOICE_ASK.test(text.toLocaleLowerCase('tr'));
}

/**
 * Call inside the owner's tap (Send, the phone mic). Cheap and silent; never throws.
 *
 * MUTED ON PURPOSE. An audible element that plays takes the iPhone's audio session and pauses his
 * music, even for 0.05 s of silence. A MUTED element never takes it (the same reason a muted
 * autoplaying video leaves music alone), yet its play() inside the tap still lifts the element's
 * gesture restriction, so {@link playReply} can unmute it and play the answer later.
 */
export function primeReplyPlayer(): void {
  const a = el();
  if (!a || primed) return;
  // Something is playing through it already (a reply): it is unlocked, and must not be cut.
  if (owner) return;
  try {
    a.muted = true;
    a.src = silentWav();
    const p = a.play();
    if (p && typeof p.then === 'function') p.then(() => { primed = true; }, () => { /* refused: a tap will play */ });
    else primed = true;
  } catch { /* no media here: the play button stays the way */ }
}

/** What a card shows: `idle` (not the holder), or the holder's own state. `failed` lets go too. */
export type ReplyState = 'idle' | 'loading' | 'playing' | 'paused' | 'failed';

export interface ReplyHooks {
  onState: (state: ReplyState) => void;
  /** The place, and the length as far as it is known, in seconds. */
  onTime?: (sec: number, dur: number) => void;
}

/** One audio to play: `key` names its remembered place, `ms` its length when the file cannot say. */
export interface ReplyAudio { url: string; key: string; ms?: number }

/** Who holds the element now: the token {@link playReply} handed out. */
export interface ReplyToken extends ReplyHooks {
  readonly audio: ReplyAudio;
  state: ReplyState;
  /** Where the audio is, or will start once it can. */
  sec: number;
  /** It played since it took the element: a later wait is a stall, and he may pause it. */
  began: boolean;
  /** The file's metadata is in and `sec` was applied to the element. */
  placed: boolean;
  savedAt: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** No sound this long after it was asked for: say so and offer a retry, never a spinner forever. */
export const LOAD_GIVE_UP_MS = 25_000;
/** A wait in the middle shorter than this (every drag makes one) is not worth a spinner. */
export const STALL_SHOWN_MS = 300;
/** How often the place is written down while it plays. */
const SAVE_EVERY_MS = 2_000;

function lengthOf(me: ReplyToken): number {
  const d = element && owner === me ? element.duration : NaN;
  return Number.isFinite(d) && d > 0 ? d : (me.audio.ms ?? 0) / 1000;
}

function keepPlace(me: ReplyToken): void {
  me.savedAt = Date.now();
  // Until the file is in, the stored place is the truth (a drag meanwhile wrote it itself).
  if (me.placed) savePlace(me.audio.key, me.sec, lengthOf(me));
}

function setState(me: ReplyToken, state: ReplyState): void {
  clearTimeout(me.timer);
  me.timer = state === 'loading' ? setTimeout(() => { if (owner === me) letGo(me, 'failed'); }, LOAD_GIVE_UP_MS) : undefined;
  if (me.state === state) return;
  me.state = state;
  me.onState(state);
}

/** The holder lets the element go and keeps its place. */
function letGo(me: ReplyToken, state: 'idle' | 'failed'): void {
  keepPlace(me);
  if (owner === me) owner = null;
  try { element?.pause(); } catch { /* nothing playing */ }
  setState(me, state);
}

function wire(a: HTMLAudioElement, me: ReplyToken): void {
  // An event of the audio before can still be on its way when this one takes over, so each
  // handler asks the element too, not only who holds it.
  a.onloadedmetadata = () => {
    if (owner !== me) return;
    const kept = readPlace(me.audio.key);
    // Only a real length can refuse a place: a recording whose file does not know its own keeps it.
    if (kept && me.sec === kept.sec && Number.isFinite(a.duration) && !placeFits(kept, a.duration)) me.sec = 0;
    const dur = lengthOf(me);
    if (dur > 0 && me.sec >= dur) me.sec = 0;
    if (Math.abs(a.currentTime - me.sec) > 0.25) { try { a.currentTime = me.sec; } catch { me.sec = 0; } }
    me.placed = true;
    me.onTime?.(me.sec, dur);
  };
  a.onplaying = () => {
    if (owner !== me || a.paused) return;
    // WebKit can drop a seek made while the file was still opening.
    if (!me.began && me.sec > 1 && a.currentTime < me.sec - 1) { try { a.currentTime = me.sec; } catch { /* it plays from where it is */ } }
    me.began = true;
    setState(me, 'playing');
  };
  a.onwaiting = () => {
    if (owner !== me || a.paused || me.state !== 'playing') return;
    clearTimeout(me.timer);
    me.timer = setTimeout(() => { if (owner === me && me.state === 'playing') setState(me, 'loading'); }, STALL_SHOWN_MS);
  };
  // A pause nobody asked for here: a phone call, the headset's button, the lock screen.
  a.onpause = () => { if (owner === me && a.paused && !a.ended && me.began) { keepPlace(me); setState(me, 'paused'); } };
  a.ontimeupdate = () => {
    if (owner !== me || !me.placed || a.seeking) return;
    me.sec = a.currentTime;
    me.onTime?.(me.sec, lengthOf(me));
    if (!a.paused && Date.now() - me.savedAt >= SAVE_EVERY_MS) keepPlace(me);
  };
  a.onended = () => {
    if (owner !== me || !a.ended) return;
    const dur = lengthOf(me);
    me.sec = 0;
    letGo(me, 'idle');
    me.onTime?.(0, dur);
  };
  a.onerror = () => { if (owner === me && a.error) letGo(me, 'failed'); };
}

/** Start the element for the holder. Synchronous up to `play()`: the iPhone counts it to the tap. */
function begin(a: HTMLAudioElement, me: ReplyToken, auto: boolean): void {
  // A refused automatic play leaves the card ready: one tap plays it.
  const refused = () => letGo(me, auto ? 'idle' : 'failed');
  let p: Promise<void> | undefined;
  try { p = a.play(); } catch { refused(); return; }
  void p?.then?.(() => { primed = true; }, (err: unknown) => {
    // A pause or a takeover ends a pending play the same way: neither is a failure.
    if (owner === me && (err as { name?: string } | null)?.name !== 'AbortError') refused();
  });
}

/**
 * Play `audio` through the shared element from its remembered place, stopping whatever played
 * before. The token is handed out at once, already `loading`; the hooks tell the rest. Null when
 * nothing can play here, or for an automatic play (`since`) he stopped while it was being made.
 */
export function playReply(audio: ReplyAudio, hooks: ReplyHooks, opts: { since?: number; speed?: number } = {}): ReplyToken | null {
  const a = el();
  if (!a) return null;
  if (opts.since !== undefined && opts.since !== generation) return null;
  if (owner) letGo(owner, 'idle');
  const me: ReplyToken = { ...hooks, audio, state: 'idle', sec: readPlace(audio.key)?.sec ?? 0, began: false, placed: false, savedAt: Date.now(), timer: undefined };
  owner = me;
  wire(a, me);
  setState(me, 'loading');
  a.muted = false;
  a.src = audio.url;
  if (opts.speed) { a.defaultPlaybackRate = opts.speed; applySpeed(a, opts.speed); }
  begin(a, me, opts.since !== undefined);
  return me;
}

/** The play button on the holder's card: pause, go on, or, while it still loads, nothing (it is
 *  coming). False when `token` no longer holds the element: the card starts it anew. */
export function toggleReply(token: ReplyToken | null): boolean {
  if (!token || !holdsReply(token) || !element) return false;
  if (token.state === 'loading' && !token.began) return true;
  // The state changes now, not when the browser's own event comes: the button answers the tap.
  if (token.state === 'paused') { setState(token, 'playing'); begin(element, token, false); return true; }
  try { element.pause(); } catch { /* nothing to pause */ }
  keepPlace(token);
  setState(token, 'paused');
  return true;
}

/** Move an audio to `sec`: the holder at once, playing or paused; any other keeps it as its place. */
export function seekReply(token: ReplyToken | null, audio: ReplyAudio, sec: number, dur: number): void {
  if (token && holdsReply(token) && element) {
    token.sec = sec;
    if (token.placed) { try { element.currentTime = sec; } catch { /* not seekable */ } }
  }
  savePlace(audio.key, sec, dur);
}

/** Change the speed of the reply that holds the element now (the card's speed chip). */
export function setReplySpeed(token: ReplyToken | null, speed: number): void {
  if (token && owner === token && element) { element.defaultPlaybackRate = speed; applySpeed(element, speed); }
}

/** `token` still holds the element (nothing else started since). */
export function holdsReply(token: ReplyToken | null): boolean {
  return !!token && owner === token;
}

/** Stop the holder's reply (its card unmounting); another holder's reply plays on. */
export function stopReply(token: ReplyToken | null): void {
  if (token && holdsReply(token)) letGo(token, 'idle');
}

/** Stop whatever reply is playing, whoever holds it (Stop, a steer, the mic pressed): his
 *  barge-in silences this path too, never only the pane's own speech queue. */
export function stopAnyReply(): void {
  generation += 1;
  if (owner) letGo(owner, 'idle');
}

/** Tests only. */
export function resetReplyPlayerForTests(): void {
  clearTimeout(owner?.timer);
  element = null; primed = false; owner = null; generation = 0;
}
