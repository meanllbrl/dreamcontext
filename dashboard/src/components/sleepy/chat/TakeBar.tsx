/**
 * The Mac's recorder (owner 2026-12-23): one row in the toolbar's own place, so the card never
 * grows and the words in the box stay readable. It stands in pieces, because what surrounds it
 * stays the toolbar's: the mic while it is held, and Stop while a turn runs.
 *  - {@link TakeLead}, left: the dot, the clock and the meter; paused, the take to play back.
 *  - {@link TakeActions}, right: Cancel, Pause or Record more, and Send where the mic was.
 *  - {@link TakeLine}: the one line of a take thrown away (Undo) or left unfinished (Delete, Send).
 */
import { useEffect, useRef } from 'react';
import { useI18n } from '../../../context/I18nContext';
import type { TakePreview } from '../../../lib/voice/useVoiceCapture';
import { clockOf } from '../../../lib/voice/liveTake';
import { TAKE_WARN_LEFT_S } from '../../../lib/voice/takeState';
import { VoiceMeter } from './VoiceMeter';
import { MicIcon } from './voiceIcons';
import { LockIcon, PauseIcon, Preview, TrashIcon } from './recorderParts';

/** What the keys do while the chord is down. `esc` is off where the system owns it. */
export interface HeldKeys { lock: string; esc: boolean }

export function TakeKeys({ keys }: { keys: HeldKeys }) {
  const { t } = useI18n();
  return (
    <span className="chat-cmp-take-keys">
      <kbd>{keys.lock}</kbd> {t('voice.take.keyLock')}
      {keys.esc && <> <kbd>esc</kbd> {t('voice.take.keyCancel')}</>}
    </span>
  );
}

export function TakeLead({ face, elapsed, limit, subscribeLevel, preview, keys, note }: {
  face: 'holding' | 'locked' | 'paused';
  /** Recorded seconds, pauses out. */
  elapsed: number;
  limit: number | null;
  subscribeLevel: (fn: (level: number) => void) => () => void;
  preview: TakePreview | null;
  /** Held by keys: their hint instead of the slide's. */
  keys: HeldKeys | null;
  note?: string;
}) {
  const { t } = useI18n();
  if (face === 'paused') return <Preview preview={preview} look="row" note={note} />;
  const warn = limit !== null && limit - elapsed <= TAKE_WARN_LEFT_S;
  return (
    <div className="chat-cmp-take-lead">
      <i className="chat-cmp-take-dot" aria-hidden />
      <b className="chat-cmp-take-time" role="timer" aria-label={t('voice.take.label')} data-warn={warn ? '' : undefined}>{clockOf(elapsed * 1000)}</b>
      <VoiceMeter className="chat-cmp-take-meter" subscribe={subscribeLevel} phase="live" color="var(--color-accent)" />
      {face === 'holding' && (keys ? <TakeKeys keys={keys} /> : <span className="chat-cmp-take-hint">‹ {t('voice.take.slide')}</span>)}
    </div>
  );
}

export function TakeActions({ paused, atLimit, adds, wide, focusSend, onCancel, onPause, onResume, onSend }: {
  paused: boolean;
  atLimit: boolean;
  /** The take joins what is in the box; it is not sent by itself. */
  adds: boolean;
  /** Stop and Send both stood right of the mic: Send reaches as far left as the mic did. */
  wide?: boolean;
  /** Started from the keyboard on the mic button: the focus goes on where the button was. */
  focusSend?: boolean;
  onCancel: () => void;
  onPause: () => void;
  onResume: () => void;
  onSend: () => void;
}) {
  const { t } = useI18n();
  const sendRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (focusSend) sendRef.current?.focus(); }, [focusSend]);
  return (
    <div className="chat-cmp-take-acts">
      <button type="button" className="chat-cmp-take-ghost is-cancel" onClick={onCancel} aria-label={t('voice.take.cancel')} title={t('voice.take.cancel')} data-testid="take-cancel">
        <TrashIcon /><span>{t('voice.take.cancel')}</span><kbd aria-hidden>esc</kbd>
      </button>
      {!paused ? (
        <button type="button" className="chat-cmp-take-round" onClick={onPause} aria-label={t('phone.rec.pause')} title={t('phone.rec.pause')} data-testid="take-pause">
          <PauseIcon />
        </button>
      ) : atLimit ? (
        // At the length limit there is nothing more to record: said, instead of a dead button.
        <span className="chat-cmp-take-cap" data-testid="take-cap">{t('phone.rec.cap')}</span>
      ) : (
        <button type="button" className="chat-cmp-take-ghost" onClick={onResume} aria-label={t('phone.rec.more')} title={t('phone.rec.more')} data-testid="take-more">
          <MicIcon /><span>{t('phone.rec.more')}</span>
        </button>
      )}
      <button type="button" ref={sendRef} className={`chat-cmp-take-send${wide ? ' is-wide' : ''}`} onClick={onSend} data-testid="take-send">
        {t(adds ? 'voice.take.add' : 'phone.chat.send')} <span aria-hidden>↑</span>
      </button>
    </div>
  );
}

/** The lock above a held mic: what a slide up lands on. Drawn, not pressed: the mic has the
 *  pointer. Outside the card, which clips what leaves it. */
export function TakeLock({ at }: { at: { right: number; bottom: number } }) {
  return (
    <span className="chat-cmp-take-lock" style={at} aria-hidden data-testid="take-lock">
      <LockIcon shut={false} />
      <svg className="chat-cmp-ic" viewBox="0 0 24 24"><path d="M6 14l6-6 6 6" /></svg>
    </span>
  );
}

export function TakeLine({ words, short, onDelete, act, onAct, busy, testid }: {
  words: string;
  /** What is left of the words in the narrowest pane. */
  short: string;
  onDelete?: () => void;
  act: string;
  onAct: () => void;
  busy?: boolean;
  testid: string;
}) {
  const { t } = useI18n();
  return (
    <div className="chat-cmp-take-line" role="status" data-testid={testid}>
      <span className="is-long">{words}</span><span className="is-short" aria-hidden>{short}</span>
      {onDelete && <button type="button" className="chat-cmp-take-ghost is-cancel" onClick={onDelete} data-testid={`${testid}-delete`}><b>{t('phone.rec.delete')}</b></button>}
      <button type="button" className="chat-cmp-take-act" onClick={onAct} disabled={busy} data-testid={`${testid}-act`}>{act}</button>
    </div>
  );
}
