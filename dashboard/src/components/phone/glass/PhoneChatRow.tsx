import { useEffect, useRef, useState, type ReactNode } from 'react';

/** The dreamcontext gem. */
const Gem = () => <svg viewBox="0 0 24 24"><path d="M5 12.2 9.6 5.7a1.6 1.6 0 0 1 2.1-.45l8 4.7a2.2 2.2 0 0 1 0 3.8l-8 4.7a1.6 1.6 0 0 1-2.1-.45z" /></svg>;

/** The phone's avatar (pwa-01 `avatar`, Mac agent-av). With a picture (`src`): the Super = its
 *  project's logo with a small gem badge, an AI Team member = its profile photo. Without one (or
 *  when it fails to load): the Super = the gem on a soft violet disc, a member = its initial on a
 *  neutral disc. A plain chat = a mono # disc. */
export function PhoneAvatar({ kind, initial = '', size = 56, src = null }: { kind: 'super' | 'member' | 'chat'; initial?: string; size?: number; src?: string | null }) {
  // By URL, so a replaced picture gets its own try and a failed one stays on the fallback.
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const picture = kind !== 'chat' && src && failed !== src ? src : null;
  const shown = picture !== null && loaded === picture;
  return (
    <span className={`pg-avatar pg-avatar--${kind}${shown ? ' pg-avatar--picture' : ''}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.375) }} aria-hidden="true">
      {shown ? null : kind === 'super' ? <Gem /> : <b>{kind === 'chat' ? '#' : (initial.trim().slice(0, 1).toUpperCase() || '#')}</b>}
      {picture ? <img className="pg-avatar-img" src={picture} alt="" style={shown ? undefined : { opacity: 0 }} onLoad={() => setLoaded(picture)} onError={() => setFailed(picture)} /> : null}
      {shown && kind === 'super' ? <span className="pg-avatar-badge" data-testid="pg-avatar-badge"><Gem /></span> : null}
    </span>
  );
}

/** How far the row moves aside to show Close (px). */
const SWIPE_OPEN = 72;
/** Hold this long without moving to show Close (iOS's own long-press feel). */
export const ROW_HOLD_MS = 450;
/** A finger that moves this far before the hold is a scroll or a page swipe, never a hold. */
const ROW_SLOP_PX = 8;

/**
 * One chat row (pwa-01 `chat-row`): 56 px avatar, name · project, time, two lines of the last
 * message, the Mac state word and dot (working, waiting on you), an unread pill only where the
 * wire carries a count (D10). A long press shows Close only when `onClose` is given (a tab this
 * phone holds). Sideways the row never moves: a sideways drag is the list's page swipe (owner
 * 2026-12-06, his Telegram reference), which a row swipe used to block.
 */
export function PhoneChatRow({
  avatar, name, project, time, line, state, stateWord, unread = 0, onOpen, onClose, closeLabel, highlight, testId,
}: {
  avatar: ReactNode;
  name: ReactNode;
  project?: string;
  time?: string;
  line: ReactNode;
  state: 'asking' | 'working' | 'idle';
  stateWord?: string;
  unread?: number;
  onOpen: () => void;
  onClose?: () => void;
  closeLabel?: string;
  highlight?: boolean;
  testId?: string;
}) {
  const [dx, setDx] = useState(0);
  const open = dx !== 0;
  const hold = useRef<{ x: number; y: number; timer: number } | null>(null);
  // The click that ends a long press belongs to it, never to the row.
  const swiped = useRef(false);
  const endHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => endHold, []);
  const onDown = (e: React.PointerEvent) => {
    if (!onClose || open) return;
    endHold();
    const timer = window.setTimeout(() => {
      hold.current = null;
      swiped.current = true;
      // iOS may send no click after a long press: the flag never outlives this gesture.
      window.setTimeout(() => { swiped.current = false; }, 700);
      setDx(-SWIPE_OPEN);
    }, ROW_HOLD_MS);
    hold.current = { x: e.clientX, y: e.clientY, timer };
  };
  const onMove = (e: React.PointerEvent) => {
    const h = hold.current;
    if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > ROW_SLOP_PX) endHold();
  };
  const onUp = () => { endHold(); };
  return (
    <div className={`pg-chat-row-wrap${open ? ' is-open' : ''}`} data-testid={testId}>
      {onClose ? (
        <button type="button" className="pg-chat-row-close" onClick={() => { setDx(0); onClose(); }} tabIndex={open ? 0 : -1} aria-hidden={!open}>
          {closeLabel}
        </button>
      ) : null}
      <button
        type="button"
        className={`pg-chat-row pg-chat-row--${state}${highlight ? ' pg-chat-row--hl' : ''}`}
        style={dx ? { transform: `translateX(${dx}px)` } : undefined}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onContextMenu={onClose ? (e) => e.preventDefault() : undefined}
        onClick={(e) => {
          if (swiped.current) { swiped.current = false; e.preventDefault(); return; }
          if (dx !== 0) { e.preventDefault(); setDx(0); return; }
          onOpen();
        }}
      >
        {avatar}
        <span className="pg-chat-row-b">
          <span className="pg-chat-row-t">
            <b className="pg-chat-row-n">{name}{project ? <span className="pg-chat-row-p">{project}</span> : null}</b>
            {time ? <span className="pg-chat-row-tm">{time}</span> : null}
          </span>
          <span className="pg-chat-row-m">
            <span className="pg-chat-row-x">
              {state !== 'idle' && stateWord ? <span className="pg-chat-row-s"><i aria-hidden="true" />{stateWord}</span> : null}
              {line}
            </span>
            {unread > 0 ? <b className="pg-chat-row-u">{unread > 99 ? '99+' : unread}</b> : null}
          </span>
        </span>
      </button>
    </div>
  );
}
