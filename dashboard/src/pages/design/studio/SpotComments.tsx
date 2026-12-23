/**
 * Commenting on a spot, the same on every Studio surface (a screen, an image or video, a part): one
 * click opens the composer beside what was clicked, a click on a pin opens its thread there. The
 * surface says what a place is and how it is posted ({@link useSpotComments}); the shared
 * `CommentOverlay` draws the outline and the pins and hangs the floating box ({@link AnchoredPop}) on
 * them.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useVault } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { useIsMobile } from '../../../hooks/useIsMobile';
import type { BoardComment, CommentAction } from '../../../hooks/useBoardComments';
import { Lightbox } from '../../../components/sleepy/chat/Lightbox';
import { CommentComposer, type CommentPost } from './CommentComposer';
import { boxEmpty, escAction, readPlace, usePlace, useSending } from './commentDrafts';
import { placePop, placeSheet, POP_W, visibleRect, type Rect } from './popPlace';
import { mediaUrl } from './studioApi';

/** The composer box of a surface's new comment, and of a reply in one thread. */
export const commentConv = (vault: string | null, surface: string): string => `studio-comment:${vault ?? ''}:${surface}`;
export const replyConv = (vault: string | null, slug: string, id: string): string => `studio-reply:${vault ?? ''}:${slug}:${id}`;

/** A window narrower than this has no room beside a part: the box takes its full width. */
const SHEET_BELOW = 480;

// ─── the floating box ────────────────────────────────────────────────────────

const rectOf = (el: Element): Rect => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };

/** The elements that clip `el` (a scrolling stage, the rail of screens). */
function clippersOf(el: Element): Element[] {
  const out: Element[] = [];
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (/(auto|scroll|hidden|clip)/.test(`${s.overflowX} ${s.overflowY}`)) out.push(p);
  }
  return out;
}

/**
 * A box beside the layer's `[data-pop-anchor]` elements (the part, else the spot on it), in the
 * window's own pixels, never scaled with the stage. It follows them through every scroll, pan and
 * zoom, hides while they are out of view, and stays inside the window. `onOutside`: a press anywhere
 * but the box and the layer. It lives in the full-screen view when the layer does (that view keeps
 * Tab to itself), else on the page.
 */
export function AnchoredPop({ layer, onOutside, children }: { layer: HTMLElement; onOutside: () => void; children: ReactNode }) {
  const { isActive } = useVault();
  const phone = useIsMobile();
  const box = useRef<HTMLDivElement>(null);
  const outside = useRef(onOutside);
  outside.current = onOutside;

  useLayoutEffect(() => {
    let frame = 0;
    const clips = clippersOf(layer);
    let last = '';
    const place = () => {
      const el = box.current;
      if (!el) return;
      const vv = window.visualViewport;
      const view: Rect = vv
        ? { left: vv.offsetLeft, top: vv.offsetTop, right: vv.offsetLeft + vv.width, bottom: vv.offsetTop + vv.height }
        : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
      const clip = clips.reduce<Rect | null>((r, c) => r && visibleRect(r, rectOf(c)), view);
      const seen = !isActive || !clip ? [] : Array.from(layer.querySelectorAll('[data-pop-anchor]')).flatMap((a) => visibleRect(rectOf(a), clip) ?? []);
      const spot = seen[seen.length - 1];
      const size = { w: el.offsetWidth, h: el.offsetHeight };
      const width = Math.min(POP_W, view.right - view.left - 16);
      const beside = () => { const part = placePop(seen[0], size, view, spot); return { ...(part.fits ? part : placePop(spot, size, view)), width }; };
      const p = !spot ? null : phone || view.right - view.left < SHEET_BELOW ? placeSheet(seen[0], size.h, view) : beside();
      const next = p ? `${Math.round(p.left)},${Math.round(p.top)},${Math.round(p.width)},${Math.round(view.bottom - view.top)}` : 'hidden';
      if (next === last) return;
      last = next;
      // Out of view it keeps its words and its place in the page, only unseen.
      el.style.opacity = p ? '1' : '0';
      el.style.pointerEvents = p ? 'auto' : 'none';
      if (!p) return;
      el.style.left = `${Math.round(p.left)}px`;
      el.style.top = `${Math.round(p.top)}px`;
      el.style.width = `${Math.round(p.width)}px`;
      el.style.maxHeight = `${Math.round(view.bottom - view.top - 16)}px`;
    };
    const loop = () => { place(); frame = requestAnimationFrame(loop); };
    place();
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [phone, isActive, layer]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      const at = e.target as Element | null;
      if (!at || box.current?.contains(at)) return;
      // The layer picks or opens a pin itself; a menu or window the box opened is part of it.
      if (layer.contains(at)) return;
      const over = at.closest('[role="menu"], [role="dialog"], [aria-modal="true"], .popover');
      if (over && !over.contains(layer)) return;
      outside.current();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [layer]);

  return createPortal(
    <div ref={box} className="std-pop" data-testid="std-pop" style={{ width: POP_W, opacity: 0 }}
      onKeyDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      {children}
    </div>,
    layer.closest('.fullscreen-overlay') ?? document.body,
  );
}

// ─── pictures and the thread ─────────────────────────────────────────────────

/** A comment's or a reply's pictures: small, a press opens one. */
export function CommentPictures({ slug, ids }: { slug: string; ids?: readonly string[] }) {
  const { vault } = useVault();
  const { t } = useI18n();
  const [shown, setShown] = useState<string | null>(null);
  if (!ids?.length) return null;
  const url = (id: string) => mediaUrl(vault, `/api/whiteboards/${encodeURIComponent(slug)}/files/${encodeURIComponent(id)}`);
  return (
    <div className="std-cmt-pics">
      {ids.map((id) => (
        <button key={id} type="button" onClick={(e) => { e.stopPropagation(); setShown(id); }} aria-label={t('studio.openPicture')} data-testid="std-comment-picture">
          <img src={`${url(id)}${url(id).includes('?') ? '&' : '?'}size=small`} alt="" loading="lazy" />
        </button>
      ))}
      {/* Its presses are its own: never a press on the thread under it. */}
      {shown && <div onClick={(e) => e.stopPropagation()}><Lightbox src={url(shown)} onClose={() => setShown(null)} /></div>}
    </div>
  );
}

function ThreadPop({ slug, c, n, act, onClose }: { slug: string; c: BoardComment; n: number; act: ActFn; onClose: () => void }) {
  const { t } = useI18n();
  const { vault } = useVault();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = list.current; if (el) el.scrollTop = el.scrollHeight; }, [c.id, c.replies.length]);
  return (
    <div className="std-thread-pop" data-testid="std-thread-pop">
      <div className="std-thread-pop-head">
        <span className="dsn-avatar">{c.author.charAt(0).toUpperCase()}<i>{n}</i></span><b>{c.author}</b>
        <time>{new Date(c.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
        {!c.resolvedAt && <button type="button" className="dsn-link" onClick={() => { void act(c.id, 'resolve').then(onClose, () => {}); }}>{t('studio.resolve')}</button>}
        <button type="button" className="std-pop-x" onClick={onClose} aria-label={t('common.close')} title={t('common.close')}>✕</button>
      </div>
      <div className="std-thread-pop-list" ref={list}>
        <p>{c.text}</p>
        <CommentPictures slug={slug} ids={c.pictures} />
        {c.replies.map((r) => (
          <div key={r.id} className="dsn-reply"><b>{r.by === 'agent' ? 'Claude' : r.author}</b><p>{r.text}</p><CommentPictures slug={slug} ids={r.pictures} /></div>
        ))}
      </div>
      <CommentComposer conv={replyConv(vault, slug, c.id)} placeholder={t('studio.reply')} testId="std-reply"
        onPost={async (p) => {
          // Resolved while he was writing: his answer opens it again, or nobody would read it.
          if (c.resolvedAt) await act(c.id, 'reopen');
          await act(c.id, 'reply', p.text, p.pictures);
        }} onClose={onClose} />
    </div>
  );
}

// ─── one surface's commenting ────────────────────────────────────────────────

type ActFn = (id: string, action: CommentAction, text?: string, pictures?: string[]) => Promise<void>;

/** What hangs on the layer now: the box and what a press elsewhere does. */
export interface OverlayPop { node: ReactNode; onOutside: () => unknown; /** The pin it hangs on; absent: the draft. */ markId?: string }

export interface SpotComments<P> {
  /** Where the comment being written goes, or null. */
  place: P | null;
  /** One click on a spot: the comment goes there; what is already written comes along. */
  pick: (place: P) => void;
  /** Changes the place being written on (the part it is on arrived), when it is still that one. */
  refine: (change: (place: P) => P) => void;
  close: () => void;
  /** A press or Esc elsewhere: closes what is open when nothing is written in it; true when it did. */
  dismiss: () => boolean;
  /** A pin was pressed: its thread opens there. */
  openThread: (id: string | null) => void;
  /** The box for the layer (null: nothing open on a spot). */
  pop: OverlayPop | null;
  /** The bare composer for a place with no spot (a whole screen, a theme row). */
  composer: ReactNode;
  posting: boolean;
  /** The comments with a pin: the open ones, then a resolved one his unsent reply still hangs on. */
  pins: readonly BoardComment[];
}

/**
 * `surface` keeps one unsent comment (a flow's screens share one, so it follows him from screen to
 * screen). `post` saves it and may throw; `onPosted` hears the saved comment.
 */
export function useSpotComments<P>({ surface, slug, open, resolved, act, active, post, onPosted, focusKey, lead, placeholder, inline }: {
  surface: string;
  slug: string;
  open: readonly BoardComment[];
  resolved: readonly BoardComment[];
  act: ActFn;
  /** Comment mode is on: with it off, a written comment waits unseen in its place. */
  active: boolean;
  post: (place: P, what: CommentPost) => Promise<BoardComment | undefined>;
  onPosted: (c: BoardComment) => void;
  focusKey?: (place: P) => string;
  lead?: (place: P) => ReactNode;
  placeholder?: (place: P) => string;
  /** The place has no spot (a whole screen, a theme row): the surface draws `composer` itself. */
  inline?: (place: P) => boolean;
}): SpotComments<P> {
  const { t } = useI18n();
  const { vault } = useVault();
  const conv = commentConv(vault, surface);
  const [place, setPlace] = usePlace<P>(conv);
  const [threadId, setThreadId] = useState<string | null>(null);
  const posting = useSending(conv);
  const pins = [...open, ...resolved.filter((c) => !boxEmpty(vault, replyConv(vault, slug, c.id)))];
  const at = threadId ? pins.findIndex((c) => c.id === threadId) : -1;
  const thread = at >= 0 ? pins[at] : null;
  useEffect(() => { setThreadId(null); }, [surface]);
  const close = () => setPlace(null);
  const closeIfEmpty = () => { if (place === null || posting || escAction(boxEmpty(vault, conv)) !== 'close') return false; close(); return true; };
  // Comment mode turned off: an empty composer is gone, a written one waits.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only the mode's own change
  useEffect(() => { if (!active) closeIfEmpty(); }, [active]);

  const composer = place !== null && (
    <CommentComposer conv={conv} placeholder={placeholder?.(place) ?? t('studio.addComment')} lead={lead?.(place)} focusKey={focusKey?.(place) ?? ''} discard
      onClose={close}
      onPost={async (what) => {
        const c = await post(place, what);
        setPlace(null);
        if (c) onPosted(c);
      }} />
  );
  const closeThread = () => { if (!thread || !boxEmpty(vault, replyConv(vault, slug, thread.id))) return false; setThreadId(null); return true; };
  const pop: OverlayPop | null = thread
    ? { markId: thread.id, onOutside: closeThread, node: <ThreadPop slug={slug} c={thread} n={at + 1} act={act} onClose={() => setThreadId(null)} /> }
    : place !== null && active && !inline?.(place) ? { node: composer, onOutside: closeIfEmpty } : null;
  return {
    place, posting, pins, close, pop, composer,
    dismiss: () => (thread ? closeThread() : closeIfEmpty()),
    refine: (change) => { const now = readPlace<P>(conv); if (now !== null) setPlace(change(now)); },
    pick: (p) => { if (posting) return; setThreadId(null); setPlace(p); },
    openThread: (id) => { closeIfEmpty(); setThreadId(id); },
  };
}
