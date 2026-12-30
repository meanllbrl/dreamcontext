import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { haptic } from '../../../lib/haptics';
import '../super/PhoneSheet.css';
import { PgIcon, type PgIconName } from '../../phone/glass/icons';
import { useAgents } from '../../../hooks/useAgents';
import { ratableSubject } from '../super/ChatReplyRate';
import { useI18n } from '../../../context/I18nContext';

/**
 * A message's actions on the phone (owner, 2026-12-08 06:30: "bilgisayarda hover yapıldığında olan
 * o reply kopyala vs. aksiyonları burada tık sonrasında çıkmamalı, reply için whatsapp gibi
 * kaydıralım ya da uzun bastığımızda seçenekler çıkmalı ve mobile uygun olmalı"; 07:15, with a
 * reference recording of a phone messenger: "mesaj kopyalama cevap verme ve klavye kapanması vs.
 * bunlar mobilde bu şekilde kusursuz olmalı").
 *
 * A finger has no hover, so the desktop's floating bar is never drawn on the phone. The reference's
 * pattern instead:
 *   - SWIPE LEFT on a message: Reply. The message follows the finger, a reply arrow fades in at its
 *     right edge, the haptic ticks at the point of no return; released past it, the reply chip
 *     lands in the composer and the keyboard comes up (the focus is given in the same gesture, or
 *     iOS keeps the keyboard down).
 *   - LONG PRESS: the screen dims and blurs, the message stays where it is, its actions open in a
 *     menu right under it (over it when there is no room), one 48 px row each. A tap outside or
 *     Escape closes it; a row closes it and acts.
 * A tap does nothing (it reads, scrolls, or opens what it lands on), so no bar ever pops up.
 */

/** How far the finger travels before the gesture picks a direction (a tap stays a tap). */
export const SWIPE_SLOP_PX = 10;
/** Past this the reply is armed; released here, it is started. */
export const SWIPE_REPLY_PX = 56;
/** The message never travels further than this (it stretches with resistance past the arm point). */
export const SWIPE_MAX_PX = 84;
/** The spring home after a release runs this long (phoneChat.css: --pg-dur-base, 240 ms) plus a frame. */
const SWIPE_HOME_MS = 260;
/** A press held this long, still, opens the actions. */
export const LONG_PRESS_MS = 450;

/** How far LEFT a drag puts the message, in px, as a positive number (pure): 1:1 up to the arm
 *  point, then resisted, never past the cap. A rightward drag does not move it. */
export function swipeOffset(dxLeft: number): number {
  if (dxLeft <= 0) return 0;
  if (dxLeft <= SWIPE_REPLY_PX) return dxLeft;
  return Math.min(SWIPE_MAX_PX, SWIPE_REPLY_PX + (dxLeft - SWIPE_REPLY_PX) * 0.35);
}

/** Which way a first movement goes (pure): a leftward swipe, a scroll, or not yet decided. */
export function swipeIntent(dx: number, dy: number): 'swipe' | 'scroll' | null {
  if (Math.abs(dx) < SWIPE_SLOP_PX && Math.abs(dy) < SWIPE_SLOP_PX) return null;
  return dx < 0 && Math.abs(dx) > Math.abs(dy) * 1.4 ? 'swipe' : 'scroll';
}

/** Where the menu stack (the message's copy, then the menu) starts, in px from the top (pure):
 *  at the message itself, moved up just enough to end above `floor`, never above `ceil`. */
// Moved to lib/menuTop.ts (telefon-kucuk-paket C2); this old home re-exports it.
import { menuTop } from '../../../lib/menuTop';
export { menuTop };

export interface MessageAction {
  key: string;
  label: string;
  icon: PgIconName;
  run: () => void;
  /** A row that leads into typing (Reply): the composer takes the focus in the tap itself. */
  typing?: boolean;
  /** A quiet word at the row's right (a clock time, the first choice of a sub-list). */
  hint?: string;
  /** A row that opens its own choices in the menu's place (Later's times); `run` is not called.
   *  A function is read when the list opens, so its clock times are the tap's, not the render's. */
  sub?: MessageAction[] | (() => MessageAction[]);
  /** A row that cannot be undone (Not needed): drawn in the danger colour. */
  danger?: boolean;
}

/** The long press opening the menu: a confirmed action. */
const buzz = () => haptic('medium');

/** Focus the composer of the chat `from` sits in, synchronously: inside a tap or a release, so iOS
 *  brings the keyboard up (a focus given a frame later leaves it down). */
export function focusComposerOf(from: Element | null): void {
  const pane = from?.closest('.chat-pane') ?? null;
  const box = (pane ?? document).querySelector<HTMLTextAreaElement>('.chat-cmp-input');
  box?.focus({ preventScroll: true });
}

/**
 * The gestures for one message row. Spread `rowProps` on the row; `open` is the menu's state and
 * `row` the element it was opened on. Off (`enabled` false: the desktop) it hands back nothing and
 * the row is untouched.
 */
export function usePhoneMessageGestures({ enabled, onReply, ownFocus = false, pressOk }: {
  enabled: boolean;
  onReply?: () => void;
  /** `onReply` gives the focus itself (a Threads row opens its thread and focuses THAT box): the
   *  composer beside the row must not take it, or the reply would go to the wrong place. */
  ownFocus?: boolean;
  /** A control the gesture MAY start on (a selector): an agenda row is one press button, so its own
   *  button takes the swipe and the hold; every other control (the status circle) keeps its press. */
  pressOk?: string;
}) {
  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLElement | null>(null);
  /** The paragraph (list item, quote, code block) the long press landed on, when the message has
   *  more than one: the menu's Reply and Select text act on it (`pressedBlock`). */
  const blockRef = useRef<HTMLElement | null>(null);
  const press = useRef<{ id: number; x: number; y: number; timer: number; mode: 'swipe' | 'scroll' | null; armed: boolean; fired: boolean; row: HTMLElement } | null>(null);
  const replyRef = useRef(onReply);
  replyRef.current = onReply;

  const place = (row: HTMLElement, x: number, animate: boolean) => {
    row.style.setProperty('--pg-swipe-x', `${-x}px`);
    row.style.setProperty('--pg-swipe-p', String(Math.min(1, x / SWIPE_REPLY_PX)));
    if (animate) row.setAttribute('data-swipe-back', '');
    else row.removeAttribute('data-swipe-back');
    if (x > 0) row.setAttribute('data-swiping', '');
  };
  const reset = (row: HTMLElement) => {
    place(row, 0, true);
    window.setTimeout(() => { if (!press.current || press.current.row !== row) { row.removeAttribute('data-swiping'); row.removeAttribute('data-swipe-back'); } }, SWIPE_HOME_MS);
  };
  const end = useCallback(() => {
    const p = press.current;
    if (!p) return;
    window.clearTimeout(p.timer);
    press.current = null;
  }, []);
  useEffect(() => () => end(), [end]);
  // Turned off while open: the menu is closed, so it never re-opens by itself when turned on again.
  useEffect(() => { if (!enabled) setOpen(false); }, [enabled]);

  if (!enabled) return { rowProps: {}, open: false, setOpen, row: rowRef, block: blockRef };

  const rowProps = {
    'data-pg-msg': '',
    'data-pressed': open ? '' : undefined,
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' || !e.isPrimary) return;
      // The menu is portaled out of the row but its events still bubble here through React: a
      // press on the scrim is never a press on the message behind it.
      if (!e.currentTarget.contains(e.target as Node)) return;
      // "Select text" handed this message to the browser's own selection: no gesture on it.
      if (e.currentTarget.hasAttribute('data-pg-select')) return;
      // A control inside the message (a link, a chip, a button) keeps its own press.
      const control = (e.target as Element).closest('a, button, input, textarea, select, audio, video, [role="button"], [role="slider"]');
      if (control && !(pressOk && control.matches(pressOk) && e.currentTarget.contains(control))) return;
      end();
      const row = e.currentTarget;
      rowRef.current = row;
      blockRef.current = pressedBlock(e.target as Element, row);
      const { clientX: x, clientY: y, pointerId: id } = e;
      press.current = {
        id, x, y, row, mode: null, armed: false, fired: false,
        timer: window.setTimeout(() => {
          const p = press.current;
          if (!p || p.mode) return;
          p.fired = true;
          buzz();
          // The keyboard goes down for the menu, as in the reference.
          (document.activeElement as HTMLElement | null)?.blur?.();
          setOpen(true);
        }, LONG_PRESS_MS),
      };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const p = press.current;
      if (!p || e.pointerId !== p.id || p.fired) return;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      if (!p.mode) {
        p.mode = swipeIntent(dx, dy);
        if (!p.mode) return;
        window.clearTimeout(p.timer);
        if (p.mode === 'scroll' || !replyRef.current) { end(); return; }
        // Where the finger is on the row: a post taller than the screen shows its arrow there.
        p.row.style.setProperty('--pg-press-y', `${p.y - p.row.getBoundingClientRect().top}px`);
        try { p.row.setPointerCapture(p.id); } catch { /* released already */ }
      }
      const off = swipeOffset(-dx - SWIPE_SLOP_PX);
      place(p.row, off, false);
      const armed = off >= SWIPE_REPLY_PX;
      if (armed && !p.armed) haptic('selection');
      p.armed = armed;
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const p = press.current;
      if (!p || e.pointerId !== p.id) return;
      const reply = p.mode === 'swipe' && p.armed;
      if (p.mode === 'swipe') reset(p.row);
      // The click that ends a long press or a swipe opens nothing under the finger.
      if (p.fired || p.mode === 'swipe') {
        const row = p.row;
        const swallow = (ev: Event) => { ev.preventDefault(); ev.stopPropagation(); };
        row.addEventListener('click', swallow, { capture: true, once: true });
        window.setTimeout(() => row.removeEventListener('click', swallow, { capture: true }), 400);
      }
      end();
      if (reply) {
        replyRef.current?.();
        if (!ownFocus) focusComposerOf(p.row);
      }
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => {
      const p = press.current;
      if (!p || e.pointerId !== p.id) return;
      if (p.mode === 'swipe') reset(p.row);
      end();
    },
    // iOS's own long-press menu (copy, look up) would open over ours.
    onContextMenu: (e: ReactMouseEvent<HTMLElement>) => { if (!e.currentTarget.hasAttribute('data-pg-select')) e.preventDefault(); },
  };
  return { rowProps, open, setOpen, row: rowRef, block: blockRef };
}

/** The reply arrow the swipe reveals at the message's right edge. Drawn only on the phone. */
export function SwipeReplyMark() {
  return <span className="pg-swipe-reply" aria-hidden="true"><PgIcon name="reply" size={18} /></span>;
}

/** The side of the screen a message sits on: his own on the right, an answer on the left. */
export type MenuSide = 'start' | 'end';

/**
 * The long press's menu: the screen dims and blurs (the sheet's own backdrop), the pressed
 * message's words stay where the message was, and the actions open right under them, one row each.
 */
export function PhoneMessageMenu({ anchor, side, excerpt, lift, actions, rate, onClose, testId = 'pg-msg-menu' }: {
  anchor: HTMLElement | null;
  side: MenuSide;
  excerpt: string;
  /** Drawn instead of the excerpt bubble: the pressed row itself, lifted (an agenda row, its full text). */
  lift?: ReactNode;
  actions: MessageAction[];
  /** An AI Team member's reply: a Rate row, shown when the member is on this project's roster. */
  rate?: { session: { agent?: string | null; superMirror?: boolean; mode?: string }; run: () => void };
  onClose: () => void;
  testId?: string;
}) {
  const { t } = useI18n();
  const stackRef = useRef<HTMLDivElement | null>(null);
  const [top, setTop] = useState<number | null>(null);
  // A row with its own choices (Later's times) shows them in the menu's place; ‹ goes back.
  const [sub, setSub] = useState<{ action: MessageAction; items: MessageAction[] } | null>(null);
  const rect = anchor?.getBoundingClientRect() ?? null;

  useLayoutEffect(() => {
    const stack = stackRef.current;
    if (!stack) return;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    // Under the header capsules, above the composer's line at the bottom.
    setTop(menuTop(rect?.top ?? vh / 3, stack.offsetHeight, 64, vh - 16));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- measured on open and again when a row's own choices (Later's times) replace the list and change its height
  }, [sub]);

  // The callers pass a fresh onClose each render (a streaming answer renders per token): read it
  // through a ref, so the open menu neither re-takes the focus nor re-binds its key each time.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // THE CLOSE IS A MOTION TOO (owner 2026-12-12: "kapanırken bir animasyon yok"): the menu shrinks
  // back and the dim lifts over MENU_CLOSE_MS, then the caller drops it. A second close meanwhile
  // is the same close.
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const closeTimer = useRef(0);
  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    closeTimer.current = window.setTimeout(() => closeRef.current(), reduce ? 0 : menuCloseMs());
  }, []);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    window.addEventListener('keydown', onKey);
    stackRef.current?.querySelector<HTMLElement>('.pg-msg-row')?.focus({ preventScroll: true });
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const pick = (a: MessageAction) => {
    if (closingRef.current) return;
    if (a.sub) {
      setSub({ action: a, items: typeof a.sub === 'function' ? a.sub() : a.sub });
      requestAnimationFrame(() => stackRef.current?.querySelector<HTMLElement>('.pg-msg-row')?.focus({ preventScroll: true }));
      return;
    }
    close();
    a.run();
    if (a.typing) focusComposerOf(anchor);
  };

  // ONE TAP OUTSIDE CLOSES IT (owner 2026-12-12: "kapatmak istiyorum, kapanmıyor, iki kere üç kere
  // tıklamam gerekiyor"). The scrim closed on `click`, and iOS makes no click of a tap on a plain
  // div that moved a hair or landed while the page was busy: the close now runs on the finger's
  // release when the press began on the scrim. The dim stays hit-testable while the menu folds
  // (phoneChat.css), so the click that may still follow lands on it, ticks its haptic and is the
  // same close, never a tap on the message, link or composer behind.
  const scrimDown = useRef(false);
  const onScrimDown = (e: ReactPointerEvent<HTMLElement>) => { if (e.isPrimary) scrimDown.current = true; };
  const onScrimUp = (e: ReactPointerEvent<HTMLElement>) => {
    if (!scrimDown.current || !e.isPrimary) return;
    scrimDown.current = false;
    e.preventDefault();
    close();
  };

  return createPortal(
    <div className="pg-msg-menu-layer" data-testid={testId} role="dialog" aria-modal="true" aria-label={t('phone.msg.title')} data-closing={closing ? '' : undefined}>
      <div className="phone-agenda-backdrop pg-msg-menu-scrim" data-testid="pg-msg-scrim" data-haptic="light"
        onPointerDown={onScrimDown} onPointerUp={onScrimUp} onPointerCancel={() => { scrimDown.current = false; }} onClick={close} />
      <div
        ref={stackRef}
        className="pg-msg-menu-stack"
        data-side={side}
        style={{ top: top ?? rect?.top ?? 0, visibility: top === null ? 'hidden' : undefined }}
      >
        {lift ?? (excerpt ? <div className="pg-msg-menu-bubble" data-side={side} data-testid="pg-msg-quote">{excerpt}</div> : null)}
        <div className="pg-info-list pg-msg-menu" role="menu" data-sub={sub ? sub.action.key : undefined}>
          {sub ? (
            <>
              <button type="button" role="menuitem" className="pg-info-row pg-msg-row pg-msg-back" data-testid="pg-msg-back" onClick={() => setSub(null)}>
                <PgIcon name="back" size={20} />
                <span className="pg-info-row-l">{sub.action.label}</span>
              </button>
              {sub.items.map((a) => <MenuRow key={a.key} action={a} onPick={pick} />)}
            </>
          ) : (
            <>
              {actions.map((a) => <MenuRow key={a.key} action={a} onPick={pick} />)}
              {rate ? <RateRow session={rate.session} onPick={pick} run={rate.run} /> : null}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function MenuRow({ action, onPick }: { action: MessageAction; onPick: (a: MessageAction) => void }) {
  return (
    <button type="button" role="menuitem" className="pg-info-row pg-msg-row" data-testid={`pg-msg-${action.key}`} data-danger={action.danger ? 'true' : undefined}
      aria-haspopup={action.sub ? 'menu' : undefined} onClick={() => onPick(action)}>
      <PgIcon name={action.icon} size={20} />
      <span className="pg-info-row-l">{action.label}</span>
      {action.hint ? <span className="pg-msg-row-hint">{action.hint}</span> : null}
      {action.sub ? <PgIcon name="forward" size={16} /> : null}
    </button>
  );
}

function RateRow({ session, run, onPick }: { session: { agent?: string | null; superMirror?: boolean; mode?: string }; run: () => void; onPick: (a: MessageAction) => void }) {
  const { t } = useI18n();
  const roster = useAgents();
  if (!ratableSubject(session, roster.data)) return null;
  return <MenuRow action={{ key: 'rate', label: t('phone.msg.rate'), icon: 'star', run }} onPick={onPick} />;
}

/** A message's own words: an answer's rendered markdown, his bubble. (It was `.chat-md`, a class
 *  no message carries, so "Select text" always fell through to the message's FIRST paragraph.) */
const WORDS = '.markdown-body, .chat-msg-user-bubble';
/** A message's blocks: what one long press picks out of an answer. */
const BLOCKS = 'p, li, blockquote, pre, h1, h2, h3, h4, h5, h6, td, th';
/**
 * The block a press landed in, inside the message's own words (the rendered answer or his
 * bubble), when there is more than one block to choose from; null: the message as a whole. The
 * innermost block wins (a paragraph inside a list item is that paragraph).
 */
export function pressedBlock(target: Element | null, row: HTMLElement): HTMLElement | null {
  const body = target?.closest(WORDS);
  if (!target || !body || !row.contains(body)) return null;
  // Counted over the whole message: an answer in sections draws one rendered body per section.
  if (Array.from(row.querySelectorAll(BLOCKS)).filter((b) => b.closest(WORDS)).length < 2) return null;
  const block = target.closest<HTMLElement>(BLOCKS);
  return block && body.contains(block) && block !== body ? block : null;
}
/** The pressed block's words, for the menu's copy and the reply's quote; '' for none. */
export function blockText(block: HTMLElement | null): string {
  return (block?.innerText ?? block?.textContent ?? '').trim();
}

/** How long the menu takes to fold away before it is dropped: the `--pg-dur-pop-out` token
 *  (tokens.css) the fold itself runs on; this number only stands in where no token can be read. */
export const MENU_CLOSE_MS = 170;
export function menuCloseMs(): number {
  const raw = typeof document === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue('--pg-dur-pop-out');
  const ms = parseFloat(raw);
  return Number.isFinite(ms) && ms >= 0 ? ms : MENU_CLOSE_MS;
}

/** The message's words for the menu's copy of it: the text, markdown marks out, a few lines. */
export function messageExcerpt(text: string): string {
  const body = text.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]+/g, '').trim()).filter(Boolean).join('\n');
  return body.length > 280 ? `${body.slice(0, 279)}…` : body;
}

/** A menu row's label and icon, by action. */
/**
 * "Select text" (the reference messenger's pattern): the rows are unselectable so a press can be a
 * gesture; this hands ONE message back to the browser's selection, its words selected, so the
 * selection bar's Copy and Comment work on part of it. A press anywhere outside it ends that.
 */
export function selectMessageText(row: HTMLElement | null, block?: HTMLElement | null): void {
  if (!row) return;
  row.setAttribute('data-pg-select', '');
  // The paragraph he pressed, never the message's first one (owner 2026-12-12: "'Kökü de belli'
  // ile başlayan paragrafı seçmeye çalışıyorum ama ... select text dediğimde de en üsttekini seçiyor").
  const body = (block && row.contains(block) ? block : null) ?? row.querySelector(`${WORDS}, p`) ?? row;
  try {
    const range = document.createRange();
    range.selectNodeContents(body);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  } catch { /* no selection API */ }
  const end = (e: PointerEvent) => {
    if (row.contains(e.target as Node)) return;
    row.removeAttribute('data-pg-select');
    document.removeEventListener('pointerdown', end, true);
  };
  // Armed after this tap, so the tap that chose the row does not end it.
  window.setTimeout(() => document.addEventListener('pointerdown', end, true), 0);
}

export function phoneActionRow(key: 'reply' | 'copy' | 'edit' | 'retry' | 'select', t: (k: string) => string, run: () => void): MessageAction {
  const icon: Record<typeof key, PgIconName> = { reply: 'reply', copy: 'copy', edit: 'compose', retry: 'retry', select: 'select' };
  return { key, label: t(`phone.msg.${key}`), icon: icon[key], run, typing: key === 'reply' };
}
