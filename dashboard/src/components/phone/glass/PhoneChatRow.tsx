import { useRef, useState, type ReactNode } from 'react';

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

/** How far a row must be dragged left before Close shows (px). */
const SWIPE_OPEN = 72;

/**
 * One chat row (pwa-01 `chat-row`): 56 px avatar, name · project, time, two lines of the last
 * message, the Mac state word and dot (working, waiting on you), an unread pill only where the
 * wire carries a count (D10). Swipe left reveals Close only when `onClose` is given (a tab this
 * phone holds).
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
  const start = useRef<{ x: number; y: number; base: number; moved: boolean } | null>(null);
  const open = dx <= -SWIPE_OPEN / 2;
  const onDown = (e: React.PointerEvent) => {
    if (!onClose) return;
    start.current = { x: e.clientX, y: e.clientY, base: dx, moved: false };
  };
  const onMove = (e: React.PointerEvent) => {
    const s = start.current;
    if (!s || !onClose) return;
    const mx = e.clientX - s.x;
    const my = e.clientY - s.y;
    if (!s.moved && Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.5) s.moved = true;
    if (s.moved) {
      e.stopPropagation();
      setDx(Math.max(-SWIPE_OPEN, Math.min(0, s.base + mx)));
    }
  };
  // A mouse or trackpad drag (an iPad with a pointer) ends in a click on the same row: that click
  // belongs to the swipe, never to the row (it would shut the Close the swipe just showed).
  const swiped = useRef(false);
  const onUp = () => {
    const s = start.current;
    start.current = null;
    if (!s?.moved) return;
    swiped.current = true;
    window.setTimeout(() => { swiped.current = false; }, 0);
    setDx((d) => (d <= -SWIPE_OPEN / 2 ? -SWIPE_OPEN : 0));
  };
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
