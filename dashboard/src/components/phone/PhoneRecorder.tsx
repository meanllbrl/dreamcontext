/**
 * The phone's recorder (owner 2026-12-05, the wide card): drawn over the composer card the moment
 * the mic is pressed. Three faces, one panel:
 *  - `holding`: the finger is on the mic. Live waveform and clock; the lock rail rises above the
 *    mic (slide up to go hands free), "slide left to cancel" beside it.
 *  - `locked`: hands free (a tap, or a slide onto the lock). Delete, Pause, Send.
 *  - `paused`: the preview. Play it back over its real waveform, Record more, Delete, Send.
 * Nothing is sent except by the arrow. The audio is the take's own tape (`useVoiceCapture.preview`).
 */
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { VoiceMeter } from '../sleepy/chat/VoiceMeter';
import { MicIcon } from '../sleepy/chat/voiceIcons';
import type { TakePreview } from '../../lib/voice/useVoiceCapture';
import { recClock } from './recGesture';

export type RecFace = 'holding' | 'locked' | 'paused';

/** The clock turns amber this many seconds before the cap. */
export const REC_WARN_LEFT_S = 10;

export interface PhoneRecorderProps {
  face: RecFace;
  /** Recorded seconds (pauses excluded). */
  elapsed: number;
  /** The take's cap in seconds; the clock warns near it and Record more stops at it. */
  maxS: number;
  subscribeLevel: (fn: (level: number) => void) => () => void;
  preview: TakePreview | null;
  onDelete: () => void;
  onPause: () => void;
  onResume: () => void;
  onSend: () => void;
  /** The ↑ when the take is dictated into a box that holds something (it adds, it does not send). */
  sendLabel?: string;
  /** A streamed take's one line under the clock: saved on the Mac, the connection down, or
   *  iOS having stopped the microphone (`warn`). Null on a take that is not streamed. */
  status?: { text: string; warn?: boolean } | null;
}

function TrashIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v6M14 11v6" />
    </svg>
  );
}
function PauseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <rect x="6" y="5" width="4" height="14" rx="1.2" /><rect x="14" y="5" width="4" height="14" rx="1.2" />
    </svg>
  );
}
function PlayIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
    </svg>
  );
}
function LockIcon({ shut }: { shut: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d={shut ? 'M8 11V8a4 4 0 0 1 8 0v3' : 'M8 11V8a4 4 0 0 1 7.6-1.8'} />
    </svg>
  );
}

/** The preview: its own audio element, a play/pause disc, the real waveform filling as it plays. */
function Preview({ preview }: { preview: TakePreview | null }) {
  const { t } = useI18n();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!preview || (!preview.blob && !preview.url)) { setUrl(null); return undefined; }
    setAt(0);
    setPlaying(false);
    // A long take past the phone's own copy plays the Mac's file (byte ranges, `takeAudioUrl`).
    if (!preview.blob) { setUrl(preview.url ?? null); return undefined; }
    const u = URL.createObjectURL(preview.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [preview]);
  const totalS = (preview?.ms ?? 0) / 1000;
  const peaks = preview?.peaks ?? [];
  const done = totalS > 0 ? at / totalS : 0;
  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) void a.play().catch(() => setPlaying(false));
    else a.pause();
  };
  return (
    <div className="pg-rec-top">
      <button type="button" className="pg-rec-play" data-haptic="light" onClick={toggle} disabled={!url} aria-label={playing ? t('phone.rec.stopPlay') : t('phone.rec.play')} data-testid="pg-rec-play">
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <span className="pg-rec-peaks" aria-hidden>
        {peaks.map((p, i) => (
          // eslint-disable-next-line react/no-array-index-key -- positional bars of one waveform
          <i key={i} style={{ height: `${Math.max(12, Math.round(p * 100))}%` }} data-on={i / peaks.length < done ? '' : undefined} />
        ))}
      </span>
      <b className="pg-rec-time">{`${recClock(at)} / ${recClock(totalS)}`}</b>
      {url && (
        <audio
          ref={audioRef}
          src={url}
          preload="auto"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => { setPlaying(false); setAt(0); }}
          onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
        />
      )}
    </div>
  );
}

export function PhoneRecorder({ face, elapsed, maxS, subscribeLevel, preview, onDelete, onPause, onResume, onSend, sendLabel, status }: PhoneRecorderProps) {
  const { t } = useI18n();
  const warn = maxS - elapsed <= REC_WARN_LEFT_S;
  const atCap = elapsed >= maxS;
  return (
    <div className="pg-rec" data-testid="pg-rec" data-face={face} data-locked={face === 'holding' ? undefined : ''} role="group" aria-label={t('phone.rec.label')}>
      {face === 'paused' ? <Preview preview={preview} /> : (
        <div className="pg-rec-top">
          <i className="pg-rec-dot" aria-hidden="true" />
          <b className="pg-rec-time" data-warn={warn ? '' : undefined} role="timer">{recClock(elapsed)}</b>
          <VoiceMeter className="pg-rec-meter" subscribe={subscribeLevel} phase="live" color="var(--pg-primary)" />
        </div>
      )}
      {status && face !== 'holding' && (
        <span className="pg-rec-link" data-warn={status.warn ? '' : undefined} role="status" data-testid="pg-rec-link">{status.text}</span>
      )}
      <div className="pg-rec-bar">
        {face === 'holding' ? (
          <>
            <span className="pg-rec-hint">‹ {t('phone.chat.slideCancel')}</span>
            {/* Above the finger: the lock it slides onto. Drawn, not pressed (the mic keeps the pointer). */}
            <span className="pg-rec-lock" aria-hidden><LockIcon shut={false} /><span className="pg-rec-lock-arrow">⌃</span></span>
            <span className="pg-rec-bigmic" aria-hidden><MicIcon /></span>
          </>
        ) : (
          <>
            <button type="button" className="pg-rec-cancel" data-haptic="medium" onClick={onDelete} data-testid="pg-rec-cancel">
              <TrashIcon /><span>{t('phone.rec.delete')}</span>
            </button>
            {face === 'locked' ? (
              <button type="button" className="pg-rec-round" data-haptic="light" onClick={onPause} aria-label={t('phone.rec.pause')} data-testid="pg-rec-pause">
                <PauseIcon />
              </button>
            ) : atCap ? (
              // At the length cap there is nothing more to record: say so instead of a grey button.
              <span className="pg-rec-cap" data-testid="pg-rec-cap">{t('phone.rec.cap')}</span>
            ) : (
              <button type="button" className="pg-rec-more" data-haptic="light" onClick={onResume} data-testid="pg-rec-more">
                <MicIcon /><span>{t('phone.rec.more')}</span>
              </button>
            )}
            <button type="button" className="chat-cmp-send is-enabled pg-rec-send" data-haptic-press="" aria-label={sendLabel ?? t('phone.chat.send')} onClick={onSend} data-testid="pg-rec-send"><span aria-hidden>↑</span></button>
          </>
        )}
      </div>
    </div>
  );
}
