/**
 * What the phone's recorder (`PhoneRecorder`) and the Mac's (`TakeBar`) are both made of: the
 * icons, and the paused take played back over its own waveform.
 */
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import type { TakePreview } from '../../../lib/voice/useVoiceCapture';
import { clockOf } from '../../../lib/voice/liveTake';
import { recClock } from '../../phone/recGesture';

export function TrashIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v6M14 11v6" />
    </svg>
  );
}
export function PauseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <rect x="6" y="5" width="4" height="14" rx="1.2" /><rect x="14" y="5" width="4" height="14" rx="1.2" />
    </svg>
  );
}
export function PlayIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
    </svg>
  );
}
export function LockIcon({ shut }: { shut: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d={shut ? 'M8 11V8a4 4 0 0 1 8 0v3' : 'M8 11V8a4 4 0 0 1 7.6-1.8'} />
    </svg>
  );
}

/** The two looks of the preview: the phone's panel, and one line of the Mac's toolbar. */
const LOOKS = {
  panel: { top: 'pg-rec-top', play: 'pg-rec-play', peaks: 'pg-rec-peaks', time: 'pg-rec-time', testid: 'pg-rec-play' },
  row: { top: 'chat-cmp-take-lead', play: 'chat-cmp-take-round', peaks: 'chat-cmp-take-peaks', time: 'chat-cmp-take-time', testid: 'take-play' },
} as const;

/** The preview: its own audio element, a play/pause disc, the real waveform filling as it plays. */
export function Preview({ preview, look = 'panel', note }: {
  preview: TakePreview | null;
  look?: keyof typeof LOOKS;
  /** Said in the waveform's place (why the take did not go on). */
  note?: string;
}) {
  const { t } = useI18n();
  const cls = LOOKS[look];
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
    <div className={cls.top}>
      <button type="button" className={cls.play} data-haptic="light" onClick={toggle} disabled={!url} aria-label={playing ? t('phone.rec.stopPlay') : t('phone.rec.play')} data-testid={cls.testid}>
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      {note ? <span className="chat-cmp-take-note" role="alert" title={note}>{note}</span> : (
        <span className={cls.peaks} aria-hidden>
          {peaks.map((p, i) => (
            // eslint-disable-next-line react/no-array-index-key -- positional bars of one waveform
            <i key={i} style={{ height: `${Math.max(12, Math.round(p * 100))}%` }} data-on={i / peaks.length < done ? '' : undefined} />
          ))}
        </span>
      )}
      {/* One line has room for one number: where it is while it plays, its length at rest. */}
      <b className={cls.time}>{look === 'row' ? clockOf((at > 0 ? at : totalS) * 1000) : `${recClock(at)} / ${recClock(totalS)}`}</b>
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
