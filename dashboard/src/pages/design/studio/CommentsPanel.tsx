/**
 * Studio's one comments column (D7 takvim), taken out of the screen page so a screen, a part and
 * the theme list their comments the same way: Open | Resolved, each thread numbered as its pin,
 * resolve, the replies, and one button that sends the open ones to Claude. Narrow, it is the
 * bottom sheet with a peeking head.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useVault } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import type { BoardComment } from '../../../hooks/useBoardComments';
import { openSuperFromPage, sendFromPageAwait, startTrack, useSuperPresence } from '../../../lib/superPageBridge';
import { msgRef } from '../../../lib/superTypes';
import { handOff } from '../../../components/apps/askAgent';
import { studioCommentsMessage, type StudioCommentsKind } from '../../../components/whiteboard/commentsAskLogic';
import { commentSig, readSent, recordFor, keepSent, unsentComments, withSent, readSentTarget, keepSentTarget, sendButtonLabel, TARGET_NAME, type SendTarget, type SentRecord } from '../../../components/whiteboard/commentsSentLogic';
import { commentsLive, commentsTrackKey, parseCommentsTrack, presenceFor, type CommentsTrack } from '../../../components/whiteboard/commentsAskLogic';
import '../../../components/whiteboard/BoardComments.css';
import { useEscCancel } from './useEscCancel';
import { escAction, showSend } from './commentDrafts';
import { fmt } from '../designModel';

/** The one comment icon of every Studio page (neutral, the text colour). */
export function CommentGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden><path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" /></svg>;
}

/** What the send button holds: send what is unsent, whether it is in flight, the plain result line. */
export interface CommentsSender {
  /** Sends the unsent ones of these comments once; a second call while one is in flight does nothing. */
  send: (comments: readonly BoardComment[]) => Promise<void>;
  sending: boolean;
  /** Who would take the comments now (the Super Agent when one is on, else a new Claude chat). */
  target: SendTarget;
  /** Who took the last send. */
  lastTarget: SendTarget;
  /** The result line ("Sent 2 to Super Agent"), or null. */
  sent: string | null;
  /** The open comments not yet sent in their present state (the button's count). */
  pending: (open: readonly BoardComment[]) => BoardComment[];
  /** The batch the Super Agent is on (the whiteboard's own track): working until the work lands, then done. */
  work: { state: 'idle' | 'working' | 'done'; n: number };
  /** One comment's place in that batch (null when it is not in it). */
  of: (c: BoardComment) => 'queued' | 'working' | 'done' | null;
}

const keptStore = (): Storage | null => { try { return window.sessionStorage; } catch { return null; } };
const readTrack = (board: string): CommentsTrack | null => { try { return parseCommentsTrack(keptStore()?.getItem(commentsTrackKey(board))); } catch { return null; } };

/**
 * Sends a board's open comments to Claude (the Super, else a new chat). The one place every Studio
 * surface gets its send state from: in flight it is locked (a ref, so two clicks in one tick cannot
 * both fire), and what was sent stays sent until the comment changes ({@link unsentComments}).
 * `fallback` hands off when no Super takes it (default: a new chat labelled `label`). `kind`: an
 * image or video (`asset`), else a design's screens, parts or theme; `at`: that design view's id
 * (the sent card opens it).
 */
export function useSendComments(board: string, label: string, extra = '', fallback?: (msg: string) => Promise<boolean>, kind: StudioCommentsKind = 'design', at?: string, landedAt?: number | null, screenKeyFor?: (comment: BoardComment) => string | undefined): CommentsSender {
  const { bus, vault } = useVault();
  const { t } = useI18n();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const present = useSuperPresence(bus) !== null;
  const [last, setLast] = useState<SendTarget>(() => readSentTarget(board));
  // The batch's track: the whiteboard's own (commentsAskLogic), kept per board across a reload. Here it
  // ends when the work lands (a new version after the send), not when the replies are written.
  const presence = useSuperPresence(bus);
  const [held$, setHeld] = useState<{ board: string; track: CommentsTrack | null }>(() => ({ board, track: readTrack(board) }));
  const track = held$.board === board ? held$.track : readTrack(board);
  const keepTrack = useCallback((tr: CommentsTrack | null) => {
    try { if (tr) keptStore()?.setItem(commentsTrackKey(board), JSON.stringify(tr)); else keptStore()?.removeItem(commentsTrackKey(board)); } catch { /* lasts this page */ }
    setHeld({ board, track: tr });
  }, [board]);
  const [, tick] = useState(0);
  const landed = !!track && typeof landedAt === 'number' && landedAt > track.sentAt;
  const live = !!track && !landed && commentsLive(track, track.ids, presenceFor({ kind: 'super' }, presence), Date.now());
  useEffect(() => {
    if (!track) return undefined;
    if (!landed && !live) { keepTrack(null); return undefined; }
    if (landed) return undefined;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [track, landed, live, keepTrack]);
  const [, bump] = useState(0);
  const busy = useRef(false);
  // The record is the board's own: it is read again whenever the board changes (one panel can move between flows).
  const held = useRef<{ board: string; rec: SentRecord }>({ board, rec: readSent(board) });
  if (held.current.board !== board) held.current = { board, rec: readSent(board) };
  const rec = held.current.rec;
  const mark = (cs: readonly BoardComment[]) => { const next = withSent(recordFor(held.current, board), cs); keepSent(board, next); held.current = { board, rec: next }; bump((n) => n + 1); };
  const send = async (comments: readonly BoardComment[]) => {
    if (busy.current) return;
    const todo = unsentComments(comments, held.current.rec);
    // A Studio send's own tag (never the board's): the chat draws it as the sent-comments card.
    // A batch reopens on its first unsent screen, even if the reviewer is elsewhere.
    const first = todo[0] && screenKeyFor?.(todo[0]);
    const msg = studioCommentsMessage(kind, board, todo.map((c) => c.id), label, first ? `screen:${board}/${first}` : at);
    if (!msg) return;
    busy.current = true;
    setSending(true);
    try {
      const r = await sendFromPageAwait(bus, msg, { show: false, onceKey: `${board}\u0000${todo.map((c) => `${c.id}:${commentSig(c)}`).join('\u0001')}` });
      if (r.accepted) { keepTrack({ target: { kind: 'super' }, ids: todo.map((c) => c.id), ...startTrack(msgRef(msg), presence, Date.now()) }); mark(todo); setLast('super'); keepSentTarget(board, 'super'); setSent(fmt(t('studio.sentN'), { n: todo.length, to: TARGET_NAME.super })); return; }
      // No Super to take it: the same message starts a new chat, never a dead end.
      const ok = fallback ? await fallback(msg) : vault ? await handOff(bus, vault, `Studio: ${label}`, extra ? `${msg}\n\n${extra}` : msg) : false;
      if (ok) { mark(todo); setLast('chat'); keepSentTarget(board, 'chat'); }
      setSent(ok ? t('std.sentNewChat') : t('studio.notTaken'));
    } catch {
      setSent(t('studio.notTaken'));
    } finally { busy.current = false; setSending(false); }
  };
  const pending = (open: readonly BoardComment[]) => unsentComments(open, rec);
  const work = { state: (live ? 'working' : landed ? 'done' : 'idle') as 'idle' | 'working' | 'done', n: track?.ids.length ?? 0 };
  const of = (c: BoardComment): 'queued' | 'working' | 'done' | null => {
    if (!track || !track.ids.includes(c.id)) return null;
    if (landed) return 'done';
    if (!live) return null;
    // One batch, one new version: every sent comment is worked on together until it lands.
    return 'working';
  };
  return { send, sending, target: present ? 'super' : 'chat', lastTarget: last, sent, pending, work, of };
}

/** The send button and its line, the same on every Studio surface. */
export function SendCommentsButton({ open, send, testId, landedName }: { open: readonly BoardComment[]; send: CommentsSender; testId: string; /** What landed ("v3"), for the done line. */ landedName?: string }) {
  const { t } = useI18n();
  const { bus } = useVault();
  const todo = send.pending(open);
  const name = TARGET_NAME.super;
  // The whiteboard's own status block, reused: the batch is worked on until the new version lands.
  if (send.work.state === 'working' && todo.length === 0) {
    return (
      <div className="dsn-comments-foot" data-testid={`${testId}-status`} data-state="working">
        <div className="wbc-cask" style={{ margin: 0 }}>
          <div className="wbc-cask-btn wbc-cask-btn--ghost" role="status"><span className="wbc-cask-spin" aria-hidden />{fmt(t('studio.working'), { name, n: send.work.n })}</div>
          <p className="wbc-cask-note">{t('studio.noteWorking')}{' '}
            <button type="button" className="wbc-cask-link" onClick={() => openSuperFromPage(bus)}>{fmt(t('board.comments.openChat'), { name })}</button>
          </p>
        </div>
      </div>
    );
  }
  if (send.work.state === 'done' && todo.length === 0) {
    return (
      <div className="dsn-comments-foot" data-testid={`${testId}-status`} data-state="done">
        <div className="wbc-cask" style={{ margin: 0 }}>
          <div className="wbc-cask-btn wbc-cask-btn--off" role="status">✓ {fmt(t('studio.landed'), { n: send.work.n, v: landedName ?? t('studio.newVersion') })}</div>
        </div>
      </div>
    );
  }
  if (!showSend(open.length)) return null;
  const done = todo.length === 0;
  const label = sendButtonLabel(t, { sending: send.sending, done, count: todo.length, target: done ? send.lastTarget : send.target });
  return (
    <div className="dsn-comments-foot">
      <button type="button" className="dsn-btn dsn-btn--primary dsn-btn--block" disabled={todo.length === 0 || send.sending} data-sent={done ? '' : undefined} onClick={() => void send.send(open)} data-testid={testId}>{label}</button>
      <p className="dsn-hint">{send.sent ?? t('studio.answersHint')}</p>
    </div>
  );
}

/** One thread's place in the batch: queued, working or done (the whiteboard's spinner and check). */
export function ThreadStatus({ s }: { s: 'queued' | 'working' | 'done' | null }) {
  const { t } = useI18n();
  if (!s) return null;
  return <span className="dsn-chip std-thread-status" data-state={s} data-testid={`std-thread-${s}`}>{s === 'done' ? <span aria-hidden>✓</span> : <span className="wbc-cask-spin" aria-hidden />}{t(`studio.thread.${s}`)}</span>;
}

/** A comment being written: its text, whether it is on its way, why the last post failed. */
export interface DraftText { text: string; busy: boolean; error: string | null }

/**
 * The one field a new comment is typed into (a part's specimen, a theme row): Enter posts, Esc
 * drops it, a failed post keeps the text and says so. `style` places it (absolute on a specimen).
 */
export function CommentDraft({ passive = false, draft, onText, onPost, onCancel, style, testId = 'dsn-draft' }: { passive?: boolean; draft: DraftText; onText: (v: string) => void; onPost: () => void; onCancel: () => void; style?: CSSProperties; testId?: string }) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!passive) input.current?.focus(); }, [passive]);
  const [focused, setFocused] = useState(false);
  // Esc never drops typed text (it only leaves the field); an empty composer closes. Discard is the ✕.
  useEscCancel(!passive ? (!draft.text.trim() || focused) : (!!draft.text && focused), () => { if (escAction(draft.text) === 'blur') input.current?.blur(); else onCancel(); });
  return (
    <form className="dsn-draft" style={style} data-testid={testId} data-error={draft.error ? '' : undefined} onSubmit={(e) => { e.preventDefault(); onPost(); }}>
      <div className="dsn-draft-row">
        <input name="t" ref={input} placeholder={t('studio.addComment')} aria-label={t('studio.comment')} value={draft.text} disabled={draft.busy}
          onChange={(e) => onText(e.target.value)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          />
        {draft.text && !draft.busy && <button type="button" aria-label={t('studio.discard')} title={t('studio.discard')} data-testid={`${testId}-discard`} onClick={onCancel}>✕</button>}
        <button type="submit" aria-label={t('studio.post')} disabled={draft.busy || !draft.text.trim()}>↑</button>
      </div>
      {draft.error && <p className="dsn-draft-error" role="alert" title={draft.error}>{t('studio.notSent')}</p>}
    </form>
  );
}

export interface CommentsPanelProps {
  /** A flow keeps one composer in the panel as the selected screen changes. */
  composer?: ReactNode;
  flowReview?: boolean;
  open: readonly BoardComment[];
  resolved: readonly BoardComment[];
  focusId: string | null;
  onFocus: (c: BoardComment) => void;
  /** The line under a thread (where it was left). */
  meta: (c: BoardComment) => ReactNode;
  /** A thread left somewhere not shown now (another size, another specimen): drawn faded. */
  other?: (c: BoardComment) => boolean;
  onResolve: (id: string) => void;
  send: CommentsSender;
  narrow: boolean;
  sheetOpen: boolean;
  setSheetOpen: (open: boolean) => void;
  testId?: string;
}

export function CommentsPanel({ composer, flowReview, open, resolved, focusId, onFocus, meta, other, onResolve, send, narrow, sheetOpen, setSheetOpen, testId = 'dsn-comments' }: CommentsPanelProps) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  // A newly focused open thread (one just posted) is shown, never hidden under Resolved.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new focus switches; the owner's own tab click stays
  useEffect(() => { if (focusId && !resolved.some((c) => c.id === focusId)) setFilter('open'); }, [focusId]);
  const list = filter === 'open' ? open : resolved;
  const threads = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const thread = threads.current?.querySelector<HTMLElement>('[data-focus]');
    if (flowReview && thread && focusId && (!narrow || sheetOpen)) thread.scrollIntoView({ block: 'nearest' });
  }, [focusId, filter, narrow, sheetOpen, list.length, flowReview]);
  return (
    <aside className="dsn-comments" data-testid={testId} data-sheet={narrow ? '' : undefined} data-open={narrow ? String(sheetOpen) : undefined}>
      <div className="dsn-comments-head">
        {narrow
          ? <button type="button" className="dsn-sheet-toggle" aria-expanded={sheetOpen} onClick={() => setSheetOpen(!sheetOpen)} title={sheetOpen ? t('studio.hideComments') : t('studio.showComments')} data-testid="dsn-sheet-toggle">
              <span className="dsn-sheet-grip" aria-hidden /><span className="dsn-sheet-title">{t('studio.comments')}</span><span className="dsn-meta">{fmt(t('studio.openN'), { n: open.length })}</span>
            </button>
          : <h3>{t('studio.comments')}</h3>}
        {(!narrow || sheetOpen) && (
          <div className="dsn-seg">
            <button type="button" className="dsn-seg-btn" aria-selected={filter === 'open'} onClick={() => setFilter('open')}>{fmt(t('studio.openN'), { n: open.length })}</button>
            <button type="button" className="dsn-seg-btn" aria-selected={filter === 'resolved'} onClick={() => setFilter('resolved')}>{fmt(t('studio.resolvedN'), { n: resolved.length })}</button>
          </div>
        )}
      </div>
      <div className="dsn-comments-list" ref={threads}>
        {list.length === 0 && <p className="dsn-hint">{filter === 'open' ? t(flowReview ? 'studio.noFlowComments' : 'studio.noOpen') : t('studio.noResolved')}</p>}
        {list.map((c, i) => (
          <article key={c.id} tabIndex={0} onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onFocus(c); } }} className="dsn-thread" data-work={send.of(c) ?? undefined} data-focus={focusId === c.id ? '' : undefined} data-other={other?.(c) ? '' : undefined} onClick={() => onFocus(c)}>
            <div className="dsn-thread-head"><span className="dsn-avatar">{c.author.charAt(0).toUpperCase()}<i>{i + 1}</i></span><b>{c.author}</b><time>{new Date(c.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></div>
            <p>{c.text}</p>
            <div className="dsn-thread-meta">{meta(c)}<ThreadStatus s={send.of(c)} />
              {!c.resolvedAt && <button type="button" className="dsn-link" onClick={(e) => { e.stopPropagation(); onResolve(c.id); }}>{t('studio.resolve')}</button>}
            </div>
            {c.replies.map((r) => (
              <div key={r.id} className="dsn-reply"><b>{r.by === 'agent' ? 'Claude' : r.author}</b><p>{r.text}</p></div>
            ))}
          </article>
        ))}
      </div>
      {composer}
      <SendCommentsButton open={open} send={send} testId="dsn-send-comments" />
    </aside>
  );
}
