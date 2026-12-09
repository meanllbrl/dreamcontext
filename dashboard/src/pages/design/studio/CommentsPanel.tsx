/**
 * Studio's one comments column (D7 takvim), taken out of the screen page so a screen, a part and
 * the theme list their comments the same way: Open | Resolved, each thread numbered as its pin,
 * resolve, the replies, and one button that sends the open ones to Claude. Narrow, it is the
 * bottom sheet with a peeking head.
 */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useVault } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import type { BoardComment } from '../../../hooks/useBoardComments';
import { sendFromPageAwait } from '../../../lib/superPageBridge';
import { handOff } from '../../../components/apps/askAgent';
import { commentsMessage } from '../../../components/whiteboard/commentsAskLogic';
import { fmt } from '../designModel';

/** The one comment icon of every Studio page (neutral, the text colour). */
export function CommentGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden><path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" /></svg>;
}

/** Sends a board's open comments to Claude (the Super, else a new chat); `sent` says what happened. */
export function useSendComments(board: string, label: string, extra = ''): { send: (ids: string[]) => Promise<void>; sending: boolean; sent: string | null } {
  const { bus, vault } = useVault();
  const { t } = useI18n();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const send = async (ids: string[]) => {
    const msg = commentsMessage(board, ids);
    if (!msg || sending) return;
    setSending(true);
    try {
      const r = await sendFromPageAwait(bus, msg, { show: false });
      if (r.accepted) { setSent(fmt(t('studio.sentN'), { n: ids.length })); return; }
      // No Super to take it: the same message starts a new chat, never a dead end.
      const ok = vault ? await handOff(bus, vault, `Studio: ${label}`, extra ? `${msg}\n\n${extra}` : msg) : false;
      setSent(ok ? t('std.sentNewChat') : t('studio.notTaken'));
    } catch {
      setSent(t('studio.notTaken'));
    } finally { setSending(false); }
  };
  return { send, sending, sent };
}

/** A comment being written: its text, whether it is on its way, why the last post failed. */
export interface DraftText { text: string; busy: boolean; error: string | null }

/**
 * The one field a new comment is typed into (a part's specimen, a theme row): Enter posts, Esc
 * drops it, a failed post keeps the text and says so. `style` places it (absolute on a specimen).
 */
export function CommentDraft({ draft, onText, onPost, onCancel, style, testId = 'dsn-draft' }: { draft: DraftText; onText: (v: string) => void; onPost: () => void; onCancel: () => void; style?: CSSProperties; testId?: string }) {
  const { t } = useI18n();
  return (
    <form className="dsn-draft" style={style} data-testid={testId} data-error={draft.error ? '' : undefined} onSubmit={(e) => { e.preventDefault(); onPost(); }}>
      <div className="dsn-draft-row">
        <input name="t" autoFocus placeholder={t('studio.addComment')} aria-label={t('studio.comment')} value={draft.text} disabled={draft.busy}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }} />
        <button type="submit" aria-label={t('studio.post')} disabled={draft.busy}>↑</button>
      </div>
      {draft.error && <p className="dsn-draft-error" role="alert" title={draft.error}>{t('studio.notSent')}</p>}
    </form>
  );
}

export interface CommentsPanelProps {
  open: readonly BoardComment[];
  resolved: readonly BoardComment[];
  focusId: string | null;
  onFocus: (c: BoardComment) => void;
  /** The line under a thread (where it was left). */
  meta: (c: BoardComment) => ReactNode;
  /** A thread left somewhere not shown now (another size, another specimen): drawn faded. */
  other?: (c: BoardComment) => boolean;
  onResolve: (id: string) => void;
  send: { send: (ids: string[]) => Promise<void>; sending: boolean; sent: string | null };
  narrow: boolean;
  sheetOpen: boolean;
  setSheetOpen: (open: boolean) => void;
  testId?: string;
}

export function CommentsPanel({ open, resolved, focusId, onFocus, meta, other, onResolve, send, narrow, sheetOpen, setSheetOpen, testId = 'dsn-comments' }: CommentsPanelProps) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  // A newly focused open thread (one just posted) is shown, never hidden under Resolved.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new focus switches; the owner's own tab click stays
  useEffect(() => { if (focusId && !resolved.some((c) => c.id === focusId)) setFilter('open'); }, [focusId]);
  const list = filter === 'open' ? open : resolved;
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
      <div className="dsn-comments-list">
        {list.length === 0 && <p className="dsn-hint">{filter === 'open' ? t('studio.noOpen') : t('studio.noResolved')}</p>}
        {list.map((c, i) => (
          <article key={c.id} className="dsn-thread" data-focus={focusId === c.id ? '' : undefined} data-other={other?.(c) ? '' : undefined} onClick={() => onFocus(c)}>
            <div className="dsn-thread-head"><span className="dsn-avatar">{c.author.charAt(0).toUpperCase()}<i>{i + 1}</i></span><b>{c.author}</b><time>{new Date(c.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></div>
            <p>{c.text}</p>
            <div className="dsn-thread-meta">{meta(c)}
              {!c.resolvedAt && <button type="button" className="dsn-link" onClick={(e) => { e.stopPropagation(); onResolve(c.id); }}>{t('studio.resolve')}</button>}
            </div>
            {c.replies.map((r) => (
              <div key={r.id} className="dsn-reply"><b>{r.by === 'agent' ? 'Claude' : r.author}</b><p>{r.text}</p></div>
            ))}
          </article>
        ))}
      </div>
      <div className="dsn-comments-foot">
        <button type="button" className="dsn-btn dsn-btn--primary dsn-btn--block" disabled={open.length === 0 || send.sending} onClick={() => void send.send(open.map((c) => c.id))} data-testid="dsn-send-comments">
          {open.length === 1 ? t('studio.sendOne') : fmt(t('studio.sendN'), { n: open.length })}
        </button>
        <p className="dsn-hint">{send.sent ?? t('studio.answersHint')}</p>
      </div>
    </aside>
  );
}
