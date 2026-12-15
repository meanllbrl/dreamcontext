import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import './agentVoice.css';
import { getByRef, getByChat } from './phoneVoiceStore';
import { bubbleTime } from './phoneDays';
import { useVaultId } from '../../context/VaultContext';
import { takeAudioUrl } from '../../lib/voice/liveTake';
import { playReply, pauseReply, resumeReply, stopReply, holdsReply, setReplySpeed, type ReplyToken } from '../../lib/voice/replyPlayer';
import { applySpeed, nextSpeed, readSpeed, saveSpeed, speedLabel, type Speed } from '../../lib/voice/playbackSpeed';

/**
 * The phone's own message bubble parts (plan pwa-liquid-glass C5, D16): the time and the sent
 * tick inside the bubble, and the voice bubble that plays a take recorded on this phone. A voice
 * message whose audio is not here (another device, evicted, storage cleared) keeps its text.
 */

/** Bumped when a take is stored, so a bubble drawn before its audio landed looks again. */
let storedTick = 0;
const listeners = new Set<() => void>();
export function noteTakeStored(): void {
  storedTick += 1;
  for (const fn of listeners) fn();
}

/** What a voice bubble plays: this phone's own copy (`blob`), or a long voice note's file on the
 *  Mac (`url`, kept there for good: owner 2026-12-05). */
export interface BubbleTake { ref: string; ms: number; blob?: Blob; url?: string }

/** The takes sent from this page, by ref: what the bubble that waited for its words already
 *  played. The message they became draws as a voice bubble in its FIRST frame from here; looked
 *  up only in the phone's store (asynchronous) it drew as a text bubble first and grew 71 px a
 *  frame later. A few are enough: after a reload the store and the Mac answer as before. */
const sentTakes = new Map<string, BubbleTake>();
export function noteTakeSent(take: BubbleTake): void {
  if (!take.ref || (!take.blob && !take.url)) return;
  sentTakes.delete(take.ref);
  sentTakes.set(take.ref, take);
  while (sentTakes.size > 8) sentTakes.delete(sentTakes.keys().next().value as string);
}

/** A voice note kept on the Mac, by its ref (null for a short take, which the Mac does not keep).
 *  Asked once per ref and vault: a bubble redrawn never asks again. */
const macTakes = new Map<string, Promise<BubbleTake | null>>();
function macTake(ref: string, vault: string | null): Promise<BubbleTake | null> {
  if (!/^vt_[0-9a-f]{32}$/.test(ref)) return Promise.resolve(null);
  const key = `${vault ?? ''}|${ref}`;
  let p = macTakes.get(key);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetch(`/api/agent/voice/take/${ref}`, { headers: vault ? { 'X-Dreamcontext-Vault': vault } : {} });
        if (!res.ok) return null;
        const st = await res.json() as { state?: string; ms?: number };
        return st.state === 'done' && typeof st.ms === 'number' && st.ms > 0 ? { ref, ms: st.ms, url: takeAudioUrl(ref, vault) } : null;
      } catch { return null; }
    })();
    macTakes.set(key, p);
    // An unreachable Mac is asked again next time.
    void p.then((v) => { if (!v) macTakes.delete(key); });
  }
  return p;
}

/** The take for one own message: by its ref (a live send), else by this chat and its exact text
 *  (a history-seeded message after a reload), else a long voice note kept on the Mac. Null while
 *  looking and when there is none. */
export function useTakeAudio(item: { text: string; ts: number; voiceTake?: { ref: string } }, conversationId: string, on: boolean): BubbleTake | null {
  const { vault } = useVaultId();
  const [take, setTake] = useState<BubbleTake | null>(() => (on ? sentTakes.get(item.voiceTake?.ref ?? '') ?? null : null));
  const [tick, setTick] = useState(storedTick);
  useEffect(() => {
    if (!on) return undefined;
    const fn = () => setTick(storedTick);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, [on]);
  const ref = item.voiceTake?.ref ?? '';
  const text = item.text.trim();
  useEffect(() => {
    if (!on || (!ref && (!conversationId || !text))) { setTake(null); return undefined; }
    let live = true;
    void (async () => {
      const found: BubbleTake | null = (ref ? await getByRef(ref) : null) ?? (conversationId && text ? await getByChat(conversationId, text, item.ts) : null)
        ?? (ref ? await macTake(ref, vault) : null);
      // Not found yet (its write to the store is still on its way): what was sent stays drawn.
      if (live) setTake(found ?? sentTakes.get(ref) ?? null);
    })();
    return () => { live = false; };
  }, [on, ref, conversationId, text, item.ts, tick, vault]);
  return take;
}

/** The time and the sent tick, bottom right inside the own bubble. */
/** `sending`: his message is on its way (the wire is coming back): a small clock where the tick
 *  goes, as Telegram and iMessage draw it; the tick replaces it when it is sent. */
export function PhoneBubbleMeta({ ts, sending = false }: { ts: number; sending?: boolean }) {
  const { t } = useI18n();
  if (!(ts > 0)) return null;
  return (
    <span className="pg-bubble-meta" data-testid="pg-bubble-meta" data-sending={sending || undefined}>
      <time>{bubbleTime(ts)}</time>
      {sending
        ? <svg viewBox="0 0 16 16" aria-label={t('phone.chat.sending')} role="img"><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.2l2 1.3" /></svg>
        : <svg viewBox="0 0 16 16" aria-label={t('phone.chat.sent')} role="img"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>}
    </span>
  );
}

function clock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
}

/** A steady waveform from the take's ref: the same bars every time it is drawn. */
function bars(ref: string, n = 28): number[] {
  let h = 2166136261;
  for (let i = 0; i < ref.length; i++) { h ^= ref.charCodeAt(i); h = Math.imul(h, 16777619); }
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    out.push(0.25 + ((h >>> 0) % 1000) / 1333);
  }
  return out;
}

/** The own voice message: the audio, and under it the words the Mac wrote out (owner 2026-12-05:
 *  the transcript is shown with the audio). `from="agent"` is an agent's spoken answer (a
 *  `dream-voice` block, owner 2026-12-12): the same bubble on the answer's side, no sent tick;
 *  `busy` while its voice is being made (the play button waits, the length reads "…"). */
export function PhoneVoiceBubble({ take, ts, text, children, from = 'own', busy = false, autoPlaySince, sending = false }: { take: BubbleTake; ts: number; text?: string; children?: ReactNode; from?: 'own' | 'agent'; busy?: boolean; autoPlaySince?: number; sending?: boolean }) {
  const { t } = useI18n();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [speed, setSpeed] = useState<Speed>(readSpeed);
  // Made and revoked by the same effect: StrictMode's second mount gets a fresh URL instead of a
  // revoked one.
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!take.blob) { setUrl(take.url ?? ''); return undefined; }
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return undefined;
    const made = URL.createObjectURL(take.blob);
    setUrl(made);
    return () => { URL.revokeObjectURL(made); };
  }, [take.blob, take.url]);
  const wave = useMemo(() => bars(take.ref), [take.ref]);
  // An agent's answer plays through the shared element (`replyPlayer`): the iPhone's unlock
  // carries over and two replies never talk at once. His own take keeps its own element.
  const token = useRef<ReplyToken | null>(null);
  const autoDone = useRef(false);
  const startReply = async (since?: number) => {
    const halt = () => { setPlaying(false); setProgress(0); };
    token.current = await playReply(url, { onEnd: halt, onStop: halt, onProgress: setProgress }, since === undefined ? { speed } : { since, speed });
    // A refused autoplay leaves the card ready: one tap plays it.
    setPlaying(!!token.current);
  };
  useEffect(() => () => { stopReply(token.current); }, []);
  useEffect(() => {
    if (from !== 'agent' || autoPlaySince === undefined || busy || !url || autoDone.current) return;
    autoDone.current = true;
    void startReply(autoPlaySince);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, autoPlaySince, busy, url]);
  const toggle = () => {
    if (from === 'agent') {
      if (!url) return;
      if (playing) { pauseReply(token.current); setPlaying(false); return; }
      if (holdsReply(token.current)) { void resumeReply(token.current).then(setPlaying); return; }
      void startReply();
      return;
    }
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) { void a.play().then(() => setPlaying(true)).catch(() => setPlaying(false)); } else { a.pause(); setPlaying(false); }
  };
  const cycle = () => {
    const n = nextSpeed(speed);
    setSpeed(n);
    saveSpeed(n);
    if (audioRef.current) applySpeed(audioRef.current, n);
    setReplySpeed(token.current, n);
  };
  return (
    <div className={from === 'agent' ? 'pg-voice-bubble pg-voice-bubble--agent' : 'chat-msg-user-bubble pg-voice-bubble'} data-testid="pg-voice-bubble" data-from={from} data-busy={busy || undefined}>
      <div className="pg-voice-row">
      <button type="button" className="pg-voice-play" data-haptic="light" aria-label={playing ? t('phone.chat.pause') : t('phone.chat.play')} onClick={toggle} disabled={busy} aria-busy={busy || undefined}>
        {busy ? <span className="pg-voice-spin" aria-hidden="true" />
          : playing
          ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h3v14H8zM13 5h3v14h-3z" /></svg>
          : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>}
      </button>
      <span className="pg-voice-wave" aria-hidden="true">
        {wave.map((v, i) => <i key={i} style={{ height: `${Math.round(v * 100)}%` }} data-on={i / wave.length < progress ? '' : undefined} />)}
      </span>
      <span className="pg-voice-len">{busy ? '…' : clock(take.ms)}</span>
      <button type="button" className="pg-voice-speed" data-haptic="selection" data-testid="pg-voice-speed" aria-label={`${t('phone.chat.speed')} ${speedLabel(speed)}`} onClick={cycle}>{speedLabel(speed)}</button>
      </div>
      {text ? <p className="pg-voice-text" data-testid="pg-voice-text">{text}</p> : null}
      {children}
      {from === 'own' && <PhoneBubbleMeta ts={ts} sending={sending} />}
      {url && from === 'own' ? (
        <audio
          ref={audioRef}
          src={url}
          preload="metadata"
          onLoadedMetadata={(e) => applySpeed(e.currentTarget, speed)}
          onTimeUpdate={(e) => { const a = e.currentTarget; setProgress(a.duration > 0 ? a.currentTime / a.duration : 0); }}
          onEnded={() => { setPlaying(false); setProgress(0); }}
        />
      ) : null}
    </div>
  );
}
