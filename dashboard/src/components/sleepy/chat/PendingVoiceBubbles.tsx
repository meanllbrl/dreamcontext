import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { usePendingVoice, type PendingVoice, type PendingVoiceActions } from '../../../lib/voice/pendingVoice';
import { clockOf } from '../../../lib/voice/liveTake';
import { usePhoneGlass } from '../../../hooks/usePhoneLayout';
import { PhoneVoiceBubble } from '../../phone/PhoneVoiceBubble';
import { RefRuns, refMirrorSegments } from './ComposerRefLayer';
import { stripTokens } from './composerRefs';

/**
 * The voice messages the owner sent whose words are still being written out (owner 2026-12-07:
 * "önce gitmeli, orada çevrilmeye çalışılmalı"), drawn at the end of the chat as his own
 * message: the phone's voice bubble, the Mac's message bubble. Each says what is happening to
 * it; one that could not be written out keeps its recording, with Try again and Remove. Once
 * its words are there it is the real message, drawn by the transcript like any other.
 */
export function PendingVoiceBubbles({ session, reasonFirst, unsent }: { session: object; reasonFirst?: boolean; unsent?: string }) {
  const { items, actions } = usePendingVoice(session);
  return <PendingBubbles items={items} actions={actions} reasonFirst={reasonFirst} unsent={unsent} />;
}

/**
 * The same bubbles over a list the caller holds (a Threads box's messages that did not go).
 * `reasonFirst`: they are drawn in a short space above a box, so one that did not go says why and
 * offers Try again BEFORE its words, and the words fold: whatever their length, they push neither
 * out of sight. `unsent`: why words that are written out did not go, when the caller knows it (a
 * chat's own reason, not reachable, otherwise).
 */
export function PendingBubbles({ items, actions, reasonFirst = false, unsent }: { items: readonly PendingVoice[]; actions: PendingVoiceActions | null; reasonFirst?: boolean; unsent?: string }) {
  const { t } = useI18n();
  const glass = usePhoneGlass();
  if (!items.length) return null;
  return (
    <>
      {items.map((p) => {
        if (p.held) return <HeldBubble key={p.id} p={p} actions={actions} reasonFirst={reasonFirst} unsent={unsent} />;
        const busy = p.status === 'transcribing';
        const note = busy ? (p.detail || t('voice.note.transcribing'))
          : p.status === 'garbled' ? t('voice.note.garbled')
            : (p.text ? unsent ?? t('voice.pending.unsent') : t('voice.pending.failed'));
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
          <div key={p.id} className="chat-msg-user-row" data-testid="pending-voice" data-id={p.id} data-status={p.status} aria-live="polite">
            {glass && (p.audio.blob || p.audio.url) ? (
              // No time and no tick yet: it is not a message until its words are there.
              <PhoneVoiceBubble take={{ ref: p.id, ms: p.audio.ms, ...(p.audio.blob ? { blob: p.audio.blob } : {}), ...(p.audio.url ? { url: p.audio.url } : {}) }} ts={0}>
                <p className="pg-voice-text pg-voice-pending" data-testid="pending-voice-note" title={!busy && p.detail ? p.detail : undefined}>{note}</p>
                {reasonFirst ? buttons : null}
                {heard ? <p className="pg-voice-text pg-voice-pending" data-testid="pending-voice-heard">{reasonFirst ? <Folded>{heard}</Folded> : heard}</p> : null}
                {reasonFirst ? null : buttons}
              </PhoneVoiceBubble>
            ) : (
              <div className="chat-msg-user-bubble">
                <span aria-hidden>🎙 </span>{clockOf(p.audio.ms)} · <span data-testid="pending-voice-note" title={!busy && p.detail ? p.detail : undefined}>{note}</span>
                {reasonFirst ? buttons : null}
                {heard ? <span className="chat-cmp-voice-heard" data-testid="pending-voice-heard" style={{ display: "block" }}>{reasonFirst ? <Folded>{heard}</Folded> : heard}</span> : null}
                {!busy && p.audio.blob ? <AudioOf blob={p.audio.blob} /> : null}
                {reasonFirst ? null : buttons}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

/** Words shown in a few lines; a press opens them whole, and folds them again. */
function Folded({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  // Only words that do not fit are a control: a short message is plain text.
  const [folds, setFolds] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return undefined;
    const read = () => setFolds(el.scrollHeight > el.clientHeight + 1);
    read();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => seen.disconnect();
  }, [children, open]);
  const press = folds ? {
    role: 'button', tabIndex: 0, 'aria-expanded': open, onClick: () => setOpen((o) => !o),
    onKeyDown: (e: React.KeyboardEvent) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setOpen((o) => !o); } },
  } : {};
  return <span ref={ref} className="chat-held-fold" data-open={open ? 'true' : undefined} data-testid="held-fold" {...press}>{children}</span>;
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

/**
 * A message he sent while one of its voice chips was still being written out (owner 2026-12-12:
 * send never waits): his words with every chip where he put it, drawn as the box drew them, at once. It reaches the agent
 * whole once every voice chip has its words; one not understood or not written out keeps
 * everything, with Try again and "send without the voice".
 */
function HeldBubble({ p, actions, reasonFirst, unsent }: { p: PendingVoice; actions: PendingVoiceActions | null; reasonFirst: boolean; unsent?: string }) {
  const { t } = useI18n();
  const held = p.held;
  if (!held) return null;
  const hasWords = !!stripTokens(held.draft).trim() || held.chips.some((c) => c.kind !== 'page' && c.kind !== 'about');
  const busy = p.status === 'transcribing';
  const note = p.note ? p.note
    : busy ? (p.queued || typeof p.text === 'string' ? '' : t('voice.note.transcribing'))
    : p.status === 'garbled' ? t('voice.note.garbled')
      : p.text ? unsent ?? t('voice.pending.unsent') : t('voice.pending.failed');
  const runs = hasWords ? <RefRuns segments={refMirrorSegments(held.draft.trim(), [], held.chips)} sent /> : null;
  const words = runs ? <p className="chat-held-words" data-testid="held-words">{reasonFirst ? <Folded>{runs}</Folded> : runs}</p> : null;
  return (
    <div className="chat-msg-user-row" data-testid="pending-voice" data-id={p.id} data-held="" data-status={p.status} aria-live="polite">
      <div className="chat-msg-user-bubble chat-held-bubble">
        {reasonFirst ? null : words}
        {note ? <span className="chat-held-note" data-testid="pending-voice-note" title={!busy && p.detail ? p.detail : undefined}>{note}</span> : null}
        {!busy && actions ? (
          <span className="chat-queue-actions" role="group">
            <button type="button" className="chat-queue-btn" onClick={() => actions.remove(p.id)} data-testid="pending-voice-remove">
              {t('voice.pending.remove')}
            </button>
            {!p.text && actions.dropVoice ? (
              <button type="button" className="chat-queue-btn" onClick={() => actions.dropVoice?.(p.id)} data-testid="pending-voice-drop">
                {t('voice.held.dropVoice')}
              </button>
            ) : null}
            <button type="button" className="chat-queue-btn accent" onClick={() => actions.retry(p.id)} data-testid="pending-voice-retry">
              {t('voice.pending.retry')}
            </button>
          </span>
        ) : null}
        {reasonFirst ? words : null}
      </div>
    </div>
  );
}
