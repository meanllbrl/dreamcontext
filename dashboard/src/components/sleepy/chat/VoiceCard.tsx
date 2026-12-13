import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { phoneAllows } from '../../../lib/phoneSurface';
import { playReply, pauseReply, resumeReply, stopReply, holdsReply, replyGeneration, type ReplyToken } from '../../../lib/voice/replyPlayer';
import './VoiceCard.css';

/** Characters of text shown before the fold. */
const FOLD_CHARS = 280;

type Phase = 'idle' | 'loading' | 'playing' | 'paused' | 'failed';

/**
 * A `dream-voice <title>` block, drawn as a voice message (Telegram turns the same block into
 * one). The text is always readable; the audio is made by the same speech as the Telegram voice
 * (`POST /api/agent/voice/summary`) and kept for replays.
 *
 * It plays BY ITSELF once, when `autoPlay` says so: the answer to a message this device sent,
 * in a chat he asked to answer by voice (`ChatSession.claimVoiceAutoplay`, owner 2026-12-13).
 * Otherwise only a tap plays it. Every reply plays through the one shared element
 * (`lib/voice/replyPlayer.ts`), so two never talk at once and the iPhone's unlock carries over.
 * A refused autoplay (the phone blocks sound) leaves the card as it is: one tap plays it.
 */
export function VoiceCard({ title, text, autoPlay }: { title: string; text: string; autoPlay?: () => boolean }) {
  const { t } = useI18n();
  const [phase, setPhase] = useState<Phase>('idle');
  const [open, setOpen] = useState(false);
  const url = useRef<string | null>(null);
  const token = useRef<ReplyToken | null>(null);
  const abort = useRef<AbortController | null>(null);
  const phaseRef = useRef<Phase>('idle');
  const set = (p: Phase) => { phaseRef.current = p; setPhase(p); };

  useEffect(() => () => {
    abort.current?.abort();
    stopReply(token.current);
    if (url.current) URL.revokeObjectURL(url.current);
  }, []);

  const start = async (auto: boolean): Promise<void> => {
    // His Stop, a steer or the mic while this one is still being made cancels the automatic play.
    const since = auto ? replyGeneration() : undefined;
    if (!url.current) {
      set('loading');
      const ctl = new AbortController();
      abort.current = ctl;
      try {
        const res = await fetch('/api/agent/voice/summary', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: ctl.signal,
        });
        if (!res.ok || res.status === 204) { set('failed'); return; }
        url.current = URL.createObjectURL(await res.blob());
      } catch {
        // Aborted (the card left, or StrictMode's rehearsal): back to a playable card, unless a
        // newer fetch of this card is already running.
        if (abort.current === ctl) set(ctl.signal.aborted ? 'idle' : 'failed');
        return;
      }
    }
    const got = await playReply(url.current, { onEnd: () => set('idle'), onStop: () => set('idle') }, since === undefined ? {} : { since });
    token.current = got;
    // A refused autoplay is not a failure: the audio is ready, one tap plays it.
    set(got ? 'playing' : auto ? 'idle' : 'failed');
  };

  const play = async (): Promise<void> => {
    const now = phaseRef.current;
    if (now === 'loading') return;
    if (now === 'playing') { pauseReply(token.current); set('paused'); return; }
    if (now === 'paused' && holdsReply(token.current)) {
      set(await resumeReply(token.current) ? 'playing' : 'failed');
      return;
    }
    await start(false);
  };

  const canSpeak = phoneAllows('POST', '/api/agent/voice/summary');

  // Once, on mount: the session says whether this card is the reply he asked to hear.
  useEffect(() => {
    if (canSpeak && autoPlay?.()) void start(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const long = text.length > FOLD_CHARS;
  const shown = open || !long ? text : `${text.slice(0, FOLD_CHARS).replace(/\s+\S*$/, '')}…`;
  const busy = phase === 'loading';
  const label = phase === 'playing' ? t('voicecard.pause') : t('voicecard.play');

  return (
    <div className="chat-voice" data-phase={phase} data-testid="chat-voice-card">
      {canSpeak && <button type="button" className="chat-voice-play" onClick={() => { void play(); }} disabled={busy} aria-label={label} title={label}>
        {busy ? <span className="chat-voice-spin" aria-hidden />
          : phase === 'playing'
            ? <svg viewBox="0 0 24 24" aria-hidden><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /></svg>
            : <svg viewBox="0 0 24 24" aria-hidden><path d="M8 5.5v13l11-6.5z" /></svg>}
      </button>}
      <div className="chat-voice-main">
        <div className="chat-voice-head">
          <span className="chat-voice-kind">{t('voicecard.label')}</span>
          {title && <span className="chat-voice-title">{title}</span>}
        </div>
        <p className="chat-voice-text">{shown}</p>
        {long && (
          <button type="button" className="chat-voice-more" onClick={() => setOpen((o) => !o)}>
            {open ? t('voicecard.less') : t('voicecard.more')}
          </button>
        )}
        {(busy || phase === 'failed') && (
          <span className="chat-voice-note" role="status" data-failed={phase === 'failed'}>
            {busy ? t('voicecard.loading') : t('voicecard.failed')}
          </span>
        )}
      </div>
    </div>
  );
}

/** The `voice` view: spoken replies went on or off in this chat. One quiet line, never a card. */
export function VoiceSwitchLine({ on }: { on: boolean }) {
  const { t } = useI18n();
  return (
    <p className="chat-voice-switch" data-on={on} data-testid="chat-voice-switch">
      <svg viewBox="0 0 24 24" aria-hidden>
        <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
        {on
          ? <path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          : <path d="M16 9.5l5 5M21 9.5l-5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />}
      </svg>
      <span>{on ? t('voicecard.switchOn') : t('voicecard.switchOff')}</span>
    </p>
  );
}
