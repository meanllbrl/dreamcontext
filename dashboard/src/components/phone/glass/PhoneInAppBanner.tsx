import { useCallback, useEffect, useRef, useState } from 'react';
import { PhoneAvatar } from './PhoneChatRow';
import { haptic } from '../../../lib/haptics';
import { onInApp, type InAppEvent } from '../../handsfree/phone/inAppNotices';
import { memberPictureUrl, superPictureUrl } from '../phonePictures';
import { memberPictureKey, superPictureKey } from '../keptPictures';
import { messageLine } from '../../../../../src/lib/message-preview.js';

/** How long the banner stays after its latest notice (iOS's own banner time). */
export const BANNER_SHOW_MS = 5_000;
/** An upward drag this far dismisses it. */
const SWIPE_UP_PX = 24;

/**
 * Merge a new batch into what the banner shows: newest last, one entry per chat (a chat that
 * speaks again replaces its older line), so stacked notices read as ONE banner with a count.
 */
export function mergeNotices(shown: readonly InAppEvent[], incoming: readonly InAppEvent[]): InAppEvent[] {
  const key = (e: InAppEvent) => `${e.vault}\u0000${e.conversationId ?? e.kind}`;
  const out = [...shown];
  for (const e of incoming) {
    const i = out.findIndex((x) => key(x) === key(e));
    if (i >= 0) out.splice(i, 1);
    out.push(e);
  }
  return out;
}

/** Who the notice draws (the server's `who`, `agent-identity.ts`): the project's main agent with
 *  the project's logo, a member with its photo (its initial without one); a question or permission with no speaker is the
 *  project's main agent's to put to him. Never read from the title (it is the project's name). */
export function avatarKind(e: Pick<InAppEvent, 'kind' | 'who'>): 'super' | 'member' {
  if (e.who) return e.who;
  return e.kind === 'question' || e.kind === 'permission' ? 'super' : 'member';
}

/**
 * The in-app notice (owner 2026-12-11): while the phone app is in front a notice is drawn here
 * instead of arriving as an iOS notification. It is the Mac notch's pill ("uygulamada notch gibi
 * gelsin"): the notch's own black palette (`surface-notch`, tokens.css) in both themes, compact
 * and centred, grown out of the Dynamic Island (a web app cannot draw inside it), with the chat
 * list's avatar: who, and one line. It carries only what the notch shows (the server's filter). Tap opens that chat; an upward swipe or {@link BANNER_SHOW_MS}
 * hides it; it arrives with a light haptic tick. Several notices merge into one banner with a
 * count; the chat already on screen never gets one (the server holds it back there).
 */
export function PhoneInAppBanner({ onOpen, initial = [], still = false, logos }: {
  /** Open the notice's chat (its `open` link) or, without one, its project. */
  onOpen: (e: InAppEvent) => void;
  /** Each project's logo stamp: the project's main agent is drawn with its project's logo, as in
   *  the chat list. */
  logos?: Record<string, number>;
  /** Tests and screenshots: start showing these. */
  initial?: readonly InAppEvent[];
  /** Tests and screenshots: never auto-hide. */
  still?: boolean;
}) {
  const [shown, setShown] = useState<InAppEvent[]>(() => [...initial]);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<number | null>(null);
  /** The leave animation's end: a notice that arrives during it cancels it (never wiped unseen). */
  const leaveTimer = useRef<number | null>(null);
  const startY = useRef<number | null>(null);
  const [dragY, setDragY] = useState(0);

  const hide = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setLeaving(true);
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(() => { leaveTimer.current = null; setShown([]); setLeaving(false); setDragY(0); }, 220);
  }, []);

  const arm = useCallback(() => {
    if (still) return;
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(hide, BANNER_SHOW_MS);
  }, [hide, still]);

  useEffect(() => onInApp((events) => {
    if (leaveTimer.current !== null) { window.clearTimeout(leaveTimer.current); leaveTimer.current = null; }
    setLeaving(false);
    setDragY(0);
    setShown((prev) => mergeNotices(prev, events));
    haptic('light');
    arm();
  }), [arm]);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
  }, []);

  const latest = shown[shown.length - 1];
  if (!latest) return null;
  const more = shown.length - 1;
  // What the notice is about as a person reads it (`📷 Photo`), never a raw marker or path.
  const title = messageLine(latest.title, 120) || latest.vault;

  return (
    <div
      className={`pg-inapp surface-night surface-notch${leaving ? ' pg-inapp--leaving' : ''}`}
      style={dragY < 0 ? { transform: `translateY(${dragY}px)` } : undefined}
      role="status"
      aria-live="polite"
      data-testid="pg-inapp"
    >
      <button
        type="button"
        className="pg-inapp-b"
        onClick={() => { onOpen(latest); hide(); }}
        onTouchStart={(e) => { startY.current = e.touches[0]?.clientY ?? null; if (timer.current !== null) window.clearTimeout(timer.current); }}
        onTouchMove={(e) => { if (startY.current !== null) setDragY(Math.min(0, (e.touches[0]?.clientY ?? startY.current) - startY.current)); }}
        onTouchEnd={() => { startY.current = null; if (dragY <= -SWIPE_UP_PX) hide(); else { setDragY(0); arm(); } }}
      >
        {(() => {
          const kind = avatarKind(latest);
          return kind === 'super'
            ? <PhoneAvatar kind="super" initial={title} size={28} src={superPictureUrl({ logos }, latest.vault)} keep={superPictureKey(latest.vault)} />
            : <PhoneAvatar kind="member" initial={title} size={28} src={latest.member ? memberPictureUrl(latest.vault, latest.member.slug, latest.member.photo) : null} keep={memberPictureKey(latest.vault, latest.member?.slug)} />;
        })()}
        <span className="pg-inapp-t">
          <b>{title}</b>
          <small>{latest.body}</small>
        </span>
        {more > 0 ? <span className="pg-inapp-n" aria-label={`+${more}`}>+{more}</span> : null}
      </button>
    </div>
  );
}
