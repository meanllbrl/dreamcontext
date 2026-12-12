import { useEffect, useRef, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import type { PadStatus } from '../../../lib/superTypes';
import { askVerb, type AgendaEntry, type HoverAction, type RowActions } from './agendaGroups';
import { highlightParts } from './agendaSearch';
import { PhoneMessageMenu, SwipeReplyMark, usePhoneMessageGestures, type MessageAction } from '../chat/PhoneMessageActions';

/** How long a touch holds the status circle before its five statuses open. */
export const LONG_PRESS_MS = 500;

/** A line's status as a 16px circle (owner 14 Nov: five statuses, the Günlük app's marks). */
export function StatusGlyph({ status }: { status: PadStatus }) {
  return (
    <svg className="agenda-glyph" data-status={status} width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      {status === 'not-started' && <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />}
      {status === 'in-progress' && (
        <>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8 3.5a4.5 4.5 0 0 1 0 9z" fill="currentColor" />
        </>
      )}
      {status === 'almost-done' && (
        <>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8 3.5A4.5 4.5 0 1 1 3.5 8H8z" fill="currentColor" />
        </>
      )}
      {status === 'waiting' && (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="M6.25 5.25v5.5M9.75 5.25v5.5" stroke="var(--color-bg-elevated)" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {status === 'done' && <CheckDisc />}
    </svg>
  );
}

function CheckDisc() {
  return (
    <>
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path d="m5 8.2 2 2 4-4.4" fill="none" stroke="var(--color-bg-elevated)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </>
  );
}

/** The mark of a row that is not an agenda line: a question, or a plain dot for everything else. */
export function KindGlyph({ entry }: { entry: AgendaEntry }) {
  const question = entry.kind === 'question' || entry.kind === 'approval';
  if (entry.kind === 'line') {
    return <svg className="agenda-glyph" data-status="archived" width="16" height="16" viewBox="0 0 16 16" aria-hidden><CheckDisc /></svg>;
  }
  return (
    <svg className="agenda-glyph" data-kind={entry.kind} data-chip={entry.row?.chip} width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      {question
        ? <path d="M6.3 6.2a1.8 1.8 0 1 1 2.5 1.6c-.5.2-.8.6-.8 1.1v.4M8 11.4v.1" fill="none" stroke="var(--color-bg-elevated)" strokeWidth="1.5" strokeLinecap="round" />
        : <path d="M8 4.6v4.2M8 11.2v.1" fill="none" stroke="var(--color-bg-elevated)" strokeWidth="1.6" strokeLinecap="round" />}
    </svg>
  );
}

export function AskIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M3 3.5h10v7H7.5L4.5 13v-2.5H3z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

/** ↩: the reference action (owner 27 Nov, direction A). */
export function ReplyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M6.5 4 3 7.5 6.5 11M3.5 7.5h6a3.5 3.5 0 0 1 3.5 3.5v1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The Today column's small icons (D3): each action's word is its tooltip and label. */
export function StripIcon({ of }: { of: Exclude<HoverAction, 'ask'> | 'steps' }) {
  const p = { stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      {of === 'more' && <><circle cx="3.5" cy="8" r="1.2" fill="currentColor" /><circle cx="8" cy="8" r="1.2" fill="currentColor" /><circle cx="12.5" cy="8" r="1.2" fill="currentColor" /></>}
      {of === 'later' && <><circle cx="8" cy="8" r="5.75" {...p} /><path d="M8 5v3.2l2 1.3" {...p} /></>}
      {of === 'bringBack' && <path d="M8 13V3.5M4 7.5 8 3.5l4 4" {...p} />}
      {of === 'notNeeded' && <path d="m4.5 4.5 7 7m0-7-7 7" {...p} />}
      {of === 'steps' && <path d="M6 4.5h7M6 8h7M6 11.5h7M3 4.5h.01M3 8h.01M3 11.5h.01" {...p} />}
    </svg>
  );
}

/**
 * The Today row's right gutter (D3, owner 27 Nov "başlık sıkışıyor"): the time, with ↩ in its
 * place on hover, and the row's other actions as small icons. Every button keeps its place at
 * rest (only its opacity changes), so hover never moves the title, covers it or grows the
 * row: the other icons sit at the right end of the grey line, or, on a row with no grey line, in an
 * empty band under the title (r9), so no hover button ever covers the title.
 */
export function RowGutter({ time, ask, strip, testId = 'today-gutter' }: {
  time: string;
  /** ↩, absent = none (nothing true to point at, or the chat is closed). */
  ask?: { verb: 'answer' | 'write'; onAsk: (anchor: HTMLElement) => void; testId: string };
  strip?: Array<{ key: string; icon: Exclude<HoverAction, 'ask'> | 'steps'; label: string; testId: string; onClick: (anchor: HTMLElement) => void; expanded?: boolean; menu?: boolean }>;
  testId?: string;
}) {
  const { t } = useI18n();
  const askTitle = ask ? t(`super.agenda.${ask.verb}Title`) : '';
  return (
    <span className="today-gut" data-testid={testId}>
      <span className="today-gut-a" data-ask={ask ? 'true' : undefined}>
        <span className="agenda-time today-time">{time}</span>
        {ask && (
          <button type="button" className="today-icon today-ask" data-testid={ask.testId} data-verb={ask.verb} title={askTitle} aria-label={askTitle} onClick={(ev) => ask.onAsk(ev.currentTarget)}>
            <ReplyIcon />
          </button>
        )}
      </span>
      {strip && strip.length > 0 && (
        <span className="today-strip" data-testid="today-strip">
          {strip.map((b) => (
            <button key={b.key} type="button" className="today-icon" data-action={b.key} data-testid={b.testId} title={b.label} aria-label={b.label}
              aria-haspopup={b.menu ? 'menu' : undefined} aria-expanded={b.expanded} onClick={(ev) => b.onClick(ev.currentTarget)}>
              <StripIcon of={b.icon} />
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/**
 * A row on the phone's agenda sheet (telefon-ajanda-duzen C1, C2): no buttons on the row. The time
 * moves into the grey second line; a swipe left writes about the row (its About chip), a long press
 * lifts it and opens its own menu (the chat's message gestures and menu).
 */
export interface AgendaTouch {
  /** The long press's menu, in phoneRowMenu's order. Empty: the hold opens nothing. */
  menu: MessageAction[];
  /** A swipe left past the arm point: its About chip into the composer. Absent: no swipe. */
  onSwipe?: () => void;
  /** Where the row came from, said in the second line when it has no line of its own ("From Super"). */
  source?: string;
}

/** `column`: the Super page's Today column (Yön 2): flat rows, a second line, the time on the right. */
export type AgendaSize = 'small' | 'medium' | 'large' | 'wide' | 'full' | 'column';

/**
 * One agenda row at any size. Everything it may do comes from `actions` (rowActions, C8): it
 * decides nothing itself. The mark, the row's press and the hover actions are siblings, never
 * nested buttons. Hover shows Ask over the time (small, medium: a round icon button with a
 * tooltip; large up: labelled); Done and the rest live in the row's detail (owner 2026-11-17).
 * The Today column draws them in the row's gutter instead (RowGutter, owner 27 Nov).
 */
export function AgendaRowView({ entry, actions, size, menuOpen, label, mark, line, chips, time, selected, threadOn, onPress, onMenu, onMarkMenu, onHover, testId, lead, touch }: {
  entry: AgendaEntry;
  /** The phone sheet's row (C1): no gutter, no hover buttons; gestures instead. Absent: the Mac's row. */
  touch?: AgendaTouch;
  /** Drawn in the mark's place when the row has no status circle (an AI Team member's photo). */
  lead?: ReactNode;
  actions: RowActions;
  size: AgendaSize;
  /** Later's menu is open from this row: its icon stays shown while the mouse is in the menu. */
  menuOpen?: boolean;
  /** The row's words. */
  label: string;
  /** The search being typed: its match in the words is lightly marked. */
  mark?: string;
  /** A second line (a question's own words, an allowed-and-waiting note). */
  line?: ReactNode;
  chips?: ReactNode;
  /** The row's time, already formatted ('' = none). */
  time: string;
  selected?: boolean;
  /** The Super chat shows this row's thread (ajanda-filtre C5): the row stays highlighted. */
  threadOn?: boolean;
  /** Absent = the row is not pressable (drawn as plain text). */
  onPress?: () => void;
  /** The status circle (only when `actions.menu`). */
  onMenu?: (anchor: HTMLElement) => void;
  /** The circle's right click, or a long press on a touch screen (the Today column: a click ticks
   *  it Done, the five statuses stay here). */
  onMarkMenu?: (anchor: HTMLElement) => void;
  /** One hover action; absent handler = that action is not drawn. It gets its own button (Later's
   *  menu opens under it). */
  onHover: Partial<Record<HoverAction, (anchor: HTMLElement) => void>>;
  testId?: string;
}) {
  const { t } = useI18n();
  // A touch screen has no right click: holding the circle LONG_PRESS_MS opens the same five
  // statuses, and the click that follows the hold does not tick it Done.
  const press = useRef<{ timer: number | null; fired: boolean }>({ timer: null, fired: false });
  const clearPress = () => { if (press.current.timer !== null) { window.clearTimeout(press.current.timer); press.current.timer = null; } };
  useEffect(() => () => clearPress(), []);
  const r = entry.row;
  const status = r?.status;
  const hover = actions.hover.filter((a) => !!onHover[a]);
  // Small and medium draw the round icon buttons (their names on hover): the medium list column
  // is too narrow for worded buttons and the line's name (measured on the stage, 15 Nov).
  const compact = size === 'small' || size === 'medium';
  const hit = mark ? highlightParts(label, mark) : null;
  // The Today column (D3): the time and every hover action live in the row's own gutter.
  const col = size === 'column' && !touch;
  const gestures = usePhoneMessageGestures({ enabled: !!touch && (touch.menu.length > 0 || !!touch.onSwipe), onReply: touch?.onSwipe, pressOk: '.super-agenda-row-btn' });
  // A menu whose items left while it was open (a push answered the row) closes for good, never
  // re-opening by itself when items come back.
  const menuGone = !!touch && touch.menu.length === 0 && gestures.open;
  const { setOpen } = gestures;
  useEffect(() => { if (menuGone) setOpen(false); }, [menuGone, setOpen]);
  // The phone's second line: what the row says of itself (its chips, its line, else where it came
  // from), then its time; the separators are drawn by the stylesheet between what is there.
  const touchMeta = touch && (
    <span className="super-agenda-line today-touch-meta" data-testid="phone-agenda-meta">
      {chips}
      {line ? <span>{line}</span> : touch.source ? <span>{touch.source}</span> : null}
      {time ? <span className="agenda-time">{time}</span> : null}
    </span>
  );
  const body = touch ? (
    <>
      <span className="super-agenda-name">{hit ? <>{hit.before}<mark className="agenda-hit" data-testid="super-agenda-hit">{hit.hit}</mark>{hit.after}</> : label}</span>
      {touchMeta}
    </>
  ) : (
    <>
      <span className="super-agenda-name" title={label}>{hit ? <>{hit.before}<mark className="agenda-hit" data-testid="super-agenda-hit">{hit.hit}</mark>{hit.after}</> : label}</span>
      {chips && size !== 'small' && size !== 'medium' && <span className="super-agenda-meta">{chips}</span>}
      {time && size !== 'small' && !col && <span className="agenda-time">{time}</span>}
      {line && size !== 'small' && size !== 'medium' && <span className="super-agenda-line">{line}</span>}
    </>
  );
  const verb = askVerb(entry);
  const word = (a: HoverAction) => (a === 'ask' ? t(`super.agenda.${verb}`) : a === 'later' ? t('super.today.later') : a === 'bringBack' ? t('super.today.bringBack') : a === 'more' ? t('super.agenda.rowMore') : t('super.agenda.owed.drop'));
  const title = (a: HoverAction) => (a === 'ask' ? t(`super.agenda.${verb}Title`) : a === 'later' ? t('super.today.laterTitle') : a === 'bringBack' ? t('super.today.bringBack') : a === 'more' ? t('super.agenda.rowMoreTitle') : t('super.agenda.owed.dropTitle'));
  const testIdOf = (a: HoverAction) => (a === 'ask' ? 'super-agenda-about' : a === 'later' ? 'today-later' : a === 'bringBack' ? 'today-bring-back' : a === 'more' ? 'super-agenda-row-more' : 'super-agenda-owed-drop');
  return (
    <div
      className="super-agenda-row"
      data-row={entry.key}
      data-testid={testId ?? 'super-agenda-row'}
      data-state={r?.section ?? 'waiting'}
      data-kind={entry.kind === 'line' ? 'note' : entry.kind}
      data-group={entry.group}
      data-live={entry.kind === 'line' ? (entry.live ? 'true' : 'false') : undefined}
      data-status={status}
      data-chip={r?.chip ?? undefined}
      data-auto={r?.auto ? 'true' : undefined}
      data-stale={r?.stale ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      data-thread={threadOn ? 'on' : undefined}
      data-hover={hover.length ? hover.join(' ') : undefined}
      data-member={lead ? entry.row?.member : undefined}
      data-touch={touch ? 'true' : undefined}
      {...gestures.rowProps}
    >
      {touch?.onSwipe && <SwipeReplyMark />}
      {actions.mark === 'status' && status && actions.menu && onMenu
        ? (
          <button
            type="button"
            className="agenda-mark"
            data-testid="super-agenda-status"
            data-status={status}
            aria-haspopup="menu"
            aria-label={`${t('super.agenda.statusTitle')}: ${t(`super.agenda.status.${status}`)}`}
            title={t(`super.agenda.status.${status}`)}
            onClick={(e) => {
              if (press.current.fired) { press.current.fired = false; return; }
              onMenu(e.currentTarget);
            }}
            onContextMenu={onMarkMenu ? (e) => { e.preventDefault(); if (press.current.timer !== null) press.current.fired = true; clearPress(); onMarkMenu(e.currentTarget); } : undefined}
            onPointerDown={onMarkMenu ? (e) => {
              press.current.fired = false;
              if (e.pointerType === 'mouse') return;
              const el = e.currentTarget;
              clearPress();
              press.current.fired = false;
              press.current.timer = window.setTimeout(() => { press.current.timer = null; press.current.fired = true; onMarkMenu(el); }, LONG_PRESS_MS);
            } : undefined}
            onPointerUp={onMarkMenu ? clearPress : undefined}
            onPointerLeave={onMarkMenu ? clearPress : undefined}
            onPointerCancel={onMarkMenu ? clearPress : undefined}
          >
            <StatusGlyph status={status} />
          </button>
        )
        : (
          <span className="agenda-mark" data-static="true" title={status && actions.mark === 'status' ? t(`super.agenda.status.${status}`) : undefined}>
            {actions.mark === 'status' && status ? <StatusGlyph status={status} /> : lead ?? <KindGlyph entry={entry} />}
          </span>
        )}
      {onPress
        ? <button type="button" className="super-agenda-row-btn" onClick={onPress} aria-expanded={actions.press === 'detail' ? !!selected : undefined} aria-pressed={actions.press === 'thread' ? !!threadOn : undefined}>{body}</button>
        : <div className="super-agenda-row-btn">{body}</div>}
      {col && (
        <RowGutter
          time={time}
          ask={hover.includes('ask') ? { verb, onAsk: (el) => onHover.ask?.(el), testId: testIdOf('ask') } : undefined}
          strip={hover.filter((a): a is Exclude<HoverAction, 'ask'> => a !== 'ask').map((a) => ({
            key: a, icon: a, label: title(a), testId: testIdOf(a), onClick: (el: HTMLElement) => onHover[a]?.(el),
            menu: a === 'later', expanded: a === 'more' ? !!selected : a === 'later' ? !!menuOpen : undefined,
          }))}
        />
      )}
      {touch && gestures.open && touch.menu.length > 0 && (
        <PhoneMessageMenu
          testId="phone-agenda-menu"
          anchor={gestures.row.current}
          side="start"
          excerpt=""
          lift={(
            <div className="pg-agenda-lift" data-testid="phone-agenda-lift" data-status={status}>
              <span className="agenda-mark" data-static="true">{actions.mark === 'status' && status ? <StatusGlyph status={status} /> : lead ?? <KindGlyph entry={entry} />}</span>
              <span className="pg-agenda-lift-tx"><span className="super-agenda-name">{label}</span>{touchMeta}</span>
            </div>
          )}
          actions={touch.menu}
          onClose={() => gestures.setOpen(false)}
        />
      )}
      {!col && !touch && hover.length > 0 && (
        <span className="agenda-hover" data-compact={compact ? 'true' : undefined}>
          {hover.map((a) => (
            <button
              key={a}
              type="button"
              className="agenda-hover-btn"
              data-action={a}
              data-testid={testIdOf(a)}
              title={title(a)}
              aria-label={title(a)}
              aria-haspopup={a === 'later' ? 'menu' : undefined}
              aria-expanded={a === 'more' ? !!selected : undefined}
              onClick={(ev) => onHover[a]?.(ev.currentTarget)}
            >
              {a === 'ask' && <AskIcon />}
              {(!compact || a !== 'ask') && <span>{word(a)}</span>}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}
