import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { getByRef, getByChat, type VoiceTake } from './phoneVoiceStore';
import { bubbleTime } from './phoneDays';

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

/** The take for one own message: by its ref (a live send), else by this chat and its exact text
 *  (a history-seeded message after a reload). Null while looking and when there is none. */
export function useTakeAudio(item: { text: string; ts: number; voiceTake?: { ref: string } }, conversationId: string, on: boolean): VoiceTake | null {
  const [take, setTake] = useState<VoiceTake | null>(null);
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
      const found = (ref ? await getByRef(ref) : null) ?? (conversationId && text ? await getByChat(conversationId, text, item.ts) : null);
      if (live) setTake(found);
    })();
    return () => { live = false; };
  }, [on, ref, conversationId, text, item.ts, tick]);
  return take;
}

/** The time and the sent tick, bottom right inside the own bubble. */
export function PhoneBubbleMeta({ ts }: { ts: number }) {
  const { t } = useI18n();
  if (!(ts > 0)) return null;
  return (
    <span className="pg-bubble-meta" data-testid="pg-bubble-meta">
      <time>{bubbleTime(ts)}</time>
      <svg viewBox="0 0 16 16" aria-label={t('phone.chat.sent')} role="img"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>
    </span>
  );
}

function clock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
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

export function PhoneVoiceBubble({ take, ts }: { take: VoiceTake; ts: number }) {
  const { t } = useI18n();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  // Made and revoked by the same effect: StrictMode's second mount gets a fresh URL instead of a
  // revoked one.
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return undefined;
    const made = URL.createObjectURL(take.blob);
    setUrl(made);
    return () => { URL.revokeObjectURL(made); };
  }, [take.blob]);
  const wave = useMemo(() => bars(take.ref), [take.ref]);
  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) { void a.play().then(() => setPlaying(true)).catch(() => setPlaying(false)); } else { a.pause(); setPlaying(false); }
  };
  return (
    <div className="chat-msg-user-bubble pg-voice-bubble" data-testid="pg-voice-bubble">
      <button type="button" className="pg-voice-play" aria-label={playing ? t('phone.chat.pause') : t('phone.chat.play')} onClick={toggle}>
        {playing
          ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h3v14H8zM13 5h3v14h-3z" /></svg>
          : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>}
      </button>
      <span className="pg-voice-wave" aria-hidden="true">
        {wave.map((v, i) => <i key={i} style={{ height: `${Math.round(v * 100)}%` }} data-on={i / wave.length < progress ? '' : undefined} />)}
      </span>
      <span className="pg-voice-len">{clock(take.ms)}</span>
      <PhoneBubbleMeta ts={ts} />
      {url ? (
        <audio
          ref={audioRef}
          src={url}
          preload="metadata"
          onTimeUpdate={(e) => { const a = e.currentTarget; setProgress(a.duration > 0 ? a.currentTime / a.duration : 0); }}
          onEnded={() => { setPlaying(false); setProgress(0); }}
        />
      ) : null}
    </div>
  );
}
