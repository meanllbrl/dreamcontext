import { useEffect, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { usePendingVoice } from '../../../lib/voice/pendingVoice';
import { clockOf } from '../../../lib/voice/liveTake';
import { usePhoneGlass } from '../../../hooks/usePhoneLayout';
import { PhoneVoiceBubble } from '../../phone/PhoneVoiceBubble';

/**
 * The voice messages the owner sent whose words are still being written out (owner 2026-12-07:
 * "önce gitmeli, orada çevrilmeye çalışılmalı"), drawn at the end of the chat as his own
 * message: the phone's voice bubble, the Mac's message bubble. Each says what is happening to
 * it; one that could not be written out keeps its recording, with Try again and Remove. Once
 * its words are there it is the real message, drawn by the transcript like any other.
 */
export function PendingVoiceBubbles({ session }: { session: object }) {
  const { t } = useI18n();
  const glass = usePhoneGlass();
  const { items, actions } = usePendingVoice(session);
  if (!items.length) return null;
  return (
    <>
      {items.map((p) => {
        const busy = p.status === 'transcribing';
        const note = busy ? (p.detail || t('voice.note.transcribing'))
          : p.status === 'garbled' ? t('voice.note.garbled')
            : (p.text ? t('voice.pending.unsent') : t('voice.pending.failed'));
        // What whisper made of a take nobody understood: shown dimmed (plain text), never sent.
        const heard = p.status === 'garbled' && p.detail ? p.detail : '';
        const canRetry = !busy && !!actions && (p.retryable || !!p.text);
        const buttons = !busy && actions ? (
          <span className={glass ? 'pg-rec-recovered' : 'chat-queue-actions'} role="group">
            <button type="button" className={glass ? 'is-drop' : 'chat-queue-btn'} onClick={() => actions.remove(p.id)} data-testid="pending-voice-remove">
              {t('voice.pending.remove')}
            </button>
            {canRetry && (
              <button type="button" className={glass ? 'is-send' : 'chat-queue-btn accent'} onClick={() => actions.retry(p.id)} data-testid="pending-voice-retry">
                {t('voice.pending.retry')}
              </button>
            )}
          </span>
        ) : null;
        return (
          <div key={p.id} className="chat-msg-user-row" data-testid="pending-voice" data-status={p.status} aria-live="polite">
            {glass && (p.audio.blob || p.audio.url) ? (
              // No time and no tick yet: it is not a message until its words are there.
              <PhoneVoiceBubble take={{ ref: p.id, ms: p.audio.ms, ...(p.audio.blob ? { blob: p.audio.blob } : {}), ...(p.audio.url ? { url: p.audio.url } : {}) }} ts={0}>
                <p className="pg-voice-text pg-voice-pending" data-testid="pending-voice-note" title={!busy && p.detail ? p.detail : undefined}>{note}</p>
                {heard ? <p className="pg-voice-text pg-voice-pending" data-testid="pending-voice-heard">{heard}</p> : null}
                {buttons}
              </PhoneVoiceBubble>
            ) : (
              <div className="chat-msg-user-bubble">
                <span aria-hidden>🎙 </span>{clockOf(p.audio.ms)} · <span data-testid="pending-voice-note" title={!busy && p.detail ? p.detail : undefined}>{note}</span>
                {heard ? <span className="chat-cmp-voice-heard" data-testid="pending-voice-heard" style={{ display: "block" }}>{heard}</span> : null}
                {!busy && p.audio.blob ? <AudioOf blob={p.audio.blob} /> : null}
                {buttons}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

/** The kept recording, playable on the Mac's bubble once it could not be written out. */
function AudioOf({ blob }: { blob: Blob }) {
  // Made and revoked by the same effect (StrictMode's second mount gets a fresh URL).
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return undefined;
    const made = URL.createObjectURL(blob);
    setUrl(made);
    return () => { URL.revokeObjectURL(made); };
  }, [blob]);
  return url ? <audio controls preload="metadata" src={url} style={{ display: 'block', marginTop: 6, maxWidth: '100%' }} /> : null;
}
