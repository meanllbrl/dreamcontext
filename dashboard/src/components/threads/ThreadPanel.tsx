import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAgentThreadHost } from '../agents/agentsChannelHost';
import { Composer } from '../sleepy/chat/Composer';
import { FALLBACK_MODEL_CONFIG } from '../../lib/agentComposer';
import { readAgentSettings } from '../../lib/agentSettings';
import { useI18n } from '../../context/I18nContext';
import { ThreadPostMessage } from './ThreadMessage';
import { useThreadMentions } from './MentionPicker';
import {
  useMarkThreadRead, useRetryThreadTargets, useThreadDetail, useThreadSay, useThreadTargets,
} from '../../hooks/useThreads';
import {
  bindIntent, channelDisplay, fileCard, rememberMentions, handedLine, hhmm, intentFor, ownerAuthor, ownerWentLine, postChannel, rowAuthor,
  sayErrorKey, sayMentions, threadsLines, threadsReplyCount,
  type ChannelSummary, type HandoffIntent, type PendingIntent,
} from './threadsModel';

/**
 * The thread panel (plan threads, W2; drawings 3 and 4): "Thread # channel", the post, the
 * "N replies" rule, everything under it, and the chat's REAL Composer (never a copy). Its `@`
 * menu offers the thread's targets (`MentionPicker`), and the Send ▾ menu beside the send disc
 * picks the intent: Send (↵) gives the named agent a job, Send as FYI only lets it know.
 * Opening the panel marks the post read, and so does an answer arriving while it is open.
 *
 * What a send carries, on every path: the text, the chosen intent (a plain reply too: the server
 * hands it to the post's author with that intent), and the named targets. An `@word` that names
 * no one here, or any `@word` while the targets are not loaded, stops the send with a note and
 * keeps the draft: a name never falls through to the author.
 */
export function ThreadsThreadPanel({ threadRef, channels, onClose, phone = false }: {
  threadRef: string;
  channels: readonly ChannelSummary[];
  onClose(): void;
  phone?: boolean;
}) {
  const { t } = useI18n();
  const detailQ = useThreadDetail(threadRef);
  const targetsQ = useThreadTargets(threadRef);
  const retryTargets = useRetryThreadTargets(threadRef);
  const markRead = useMarkThreadRead();
  const say = useThreadSay();
  const detail = detailQ.data ?? null;
  const post = detail?.post ?? null;
  // Whom he named lately rises in the picker; bumped after a send so it re-reads them.
  const [recentKey, setRecentKey] = useState(0);
  const mentions = useThreadMentions(targetsQ.data?.targets, { project: post?.project ?? null }, recentKey);

  // Read on open, and again whenever something new lands under it while it is open.
  const lastId = post?.lastId ?? '';
  const markReadRef = useRef(markRead.mutate);
  markReadRef.current = markRead.mutate;
  useEffect(() => {
    if (!lastId) return;
    markReadRef.current({ ref: threadRef, lastId });
  }, [threadRef, lastId]);

  const lines = useMemo(() => (detail ? threadsLines(detail) : []), [detail]);
  const count = threadsReplyCount(lines);
  const channel = post ? postChannel(post, channels) : null;

  // The intent the Send ▾ menu chose, bound to the message it was chosen for (see bindIntent).
  const pendingRef = useRef<PendingIntent | null>(null);
  const live = useRef({ rows: mentions.rows, loaded: targetsQ.isSuccess });
  live.current = { rows: mentions.rows, loaded: targetsQ.isSuccess };
  const hostRef = useRef<ReturnType<typeof useAgentThreadHost> | null>(null);
  const send = useCallback((text: string) => {
    const intent: HandoffIntent = intentFor(text, pendingRef.current, Date.now());
    pendingRef.current = null;
    const { mentions: picked, refused, unknown } = sayMentions(text, live.current.rows, intent, live.current.loaded);
    if (unknown !== undefined || refused) {
      const note = unknown !== undefined
        ? t(live.current.loaded ? 'threads.panel.noOne' : 'threads.panel.targetsNotReady').replace('{name}', unknown)
        : refused?.reason ?? t('threads.panel.unavailable').replace('{name}', refused?.name ?? '');
      hostRef.current?.setNote({ kind: 'error', text: note });
      hostRef.current?.restoreLastSent();
      return;
    }
    say.mutate({ ref: threadRef, text, intent, ...(picked.length > 0 ? { mentions: picked } : {}) }, {
      onSuccess: () => {
        if (picked.length > 0) { rememberMentions(picked.map((m) => m.target)); setRecentKey((k) => k + 1); }
      },
      onError: (err) => {
        hostRef.current?.setNote({ kind: 'error', text: t(sayErrorKey(err)) });
        hostRef.current?.restoreLastSent();
      },
    });
  }, [say, threadRef, t]);
  const composer = useAgentThreadHost({ slug: 'threads', title: post?.author.name ?? '', runId: threadRef }, send, [], { scratchId: `threads:${threadRef}` });
  hostRef.current = composer;
  const [model] = useState(() => readAgentSettings().chatDefaultModel);
  const [effort] = useState(() => readAgentSettings().chatDefaultEffort);

  // The Send ▾ menu.
  const cmpRef = useRef<HTMLDivElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const down = (e: PointerEvent) => { if (cmpRef.current && !cmpRef.current.contains(e.target as Node)) setMenuOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setMenuOpen(false); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key, true); };
  }, [menuOpen]);
  /** Press the Composer's own send disc for this message: the box's assembly (attachments, the
   *  quote, a pending upload) and its clear-on-accept stay the Composer's. The intent is bound to
   *  the draft as it stands now and read back by `send` whenever the Composer delivers it. */
  const sendWith = (intent: HandoffIntent) => {
    setMenuOpen(false);
    pendingRef.current = bindIntent(intent, composer.host.getModel().draft, Date.now());
    const disc = cmpRef.current?.querySelector<HTMLButtonElement>('.chat-cmp-send:not(.is-stop)');
    disc?.click();
  };
  const who = post?.author.name ?? '';
  const author = post ? rowAuthor(post.author, post.project, t) : null;
  const owner = ownerAuthor(post, t);

  return (
    <aside className="th-thread" data-testid="threads-thread-panel" aria-label={t('threads.panel.title')}>
      <header className="th-head th-head--thread">
        {phone && (
          <button type="button" className="th-back" onClick={onClose} aria-label={t('threads.back')} data-testid="threads-thread-back">‹</button>
        )}
        <b>{t('threads.panel.title')}</b>
        {channel && <span className="th-head-topic"># {channelDisplay(channel.name)}</span>}
        {!phone && (
          <button type="button" className="th-x" onClick={onClose} aria-label={t('threads.panel.close')} data-testid="threads-thread-close">
            <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        )}
      </header>
      <div className="th-tbody" data-testid="threads-thread-body">
        {detailQ.isError && <p className="th-empty" role="status">{t('threads.panel.failed')}</p>}
        {!post && !detailQ.isError && <p className="th-empty" role="status">{t('threads.loading')}</p>}
        {post && author && (
          <>
            <ThreadPostMessage
              testId="threads-thread-post"
              author={author}
              at={hhmm(post.at)}
              title={post.titleInBody ? undefined : post.title}
              body={post.body}
              mentions={mentions.rows}
              files={(post.files ?? []).map((path) => ({ path, ...fileCard(path) }))}
              priority={post.priority === 'priority'}
            />
            {count > 0 && (
              <div className="th-rcount" data-testid="threads-thread-count">
                {t(count === 1 ? 'threads.replies.one' : 'threads.replies.many').replace('{n}', String(count))}
              </div>
            )}
            {lines.map((l) => {
              if (l.kind === 'hidden') return <p key={l.key} className="th-hiddenline" data-testid="threads-hidden-line">{l.line}</p>;
              if (l.kind === 'handed') {
                return (
                  <p key={l.key} className={`th-handed is-${l.handed.state}`} data-testid="threads-handed-line">
                    <span className="th-handed-dot" aria-hidden="true" />
                    {handedLine(l.handed, t, targetsQ.data?.targets ?? [])}
                  </p>
                );
              }
              if (l.kind === 'owner') {
                return (
                  <ThreadPostMessage key={l.key} testId="threads-thread-owner"
                    author={owner}
                    at={hhmm(l.at)} body={l.text} mentions={mentions.rows}>
                    {l.went && (
                      <p className={`th-handed th-went is-${l.went.to === 'nowhere' ? 'refused' : l.went.answered ? 'answered' : 'queued'}`} data-testid="threads-owner-went">
                        <span className="th-handed-dot" aria-hidden="true" />
                        {ownerWentLine(l.went, who, t)}
                      </p>
                    )}
                  </ThreadPostMessage>
                );
              }
              if (l.kind === 'agent') {
                return (
                  <ThreadPostMessage key={l.key} testId="threads-thread-reply"
                    author={author}
                    at={hhmm(l.at)} body={l.text} mentions={mentions.rows}
                    files={(l.files ?? []).map((path) => ({ path, ...fileCard(path) }))} />
                );
              }
              const r = l.reply;
              return (
                <ThreadPostMessage key={l.key} testId="threads-thread-reply"
                  author={rowAuthor(r.author, r.project, t)}
                  at={hhmm(r.at)} body={r.text} mentions={mentions.rows}
                  files={(r.files ?? []).map((path) => ({ path, ...fileCard(path) }))} />
              );
            })}
          </>
        )}
      </div>
      <div className="th-cmpwrap chat-pane" ref={cmpRef} data-testid="threads-composer">
        {targetsQ.isError && (
          <p className="th-note is-error" role="alert" data-testid="threads-targets-error">
            {t('threads.panel.targetsFailed')}
            {' · '}
            <button type="button" className="th-link" onClick={retryTargets} data-testid="threads-targets-retry">{t('threads.retry')}</button>
          </p>
        )}
        {menuOpen && (
          <div className="th-popover th-sendmenu" role="menu" data-testid="threads-send-menu">
            <button type="button" role="menuitem" className="th-mi is-on" onClick={() => sendWith('job')} data-testid="threads-send-job">
              <span className="th-mi-txt">
                <span className="th-mi-a">{t('threads.send.job')}</span>
                <span className="th-mi-b">{t('threads.send.jobHelp').replace('{name}', who)}</span>
              </span>
              <span className="th-mi-k">↵ {t('threads.send.enter')}</span>
            </button>
            <button type="button" role="menuitem" className="th-mi" onClick={() => sendWith('fyi')} data-testid="threads-send-fyi">
              <span className="th-mi-txt">
                <span className="th-mi-a">{t('threads.send.fyi')}</span>
                <span className="th-mi-b">{t('threads.send.fyiHelp').replace('{name}', who)}</span>
              </span>
            </button>
          </div>
        )}
        <Composer
          session={composer.host}
          model={model}
          effort={effort}
          modelConfig={FALLBACK_MODEL_CONFIG}
          onModelChange={() => {}}
          onEffortChange={() => {}}
          showModel={false}
          busy={false}
          connected
          idlePlaceholder={t('threads.panel.placeholder')}
          quote={null}
          onClearQuote={() => {}}
          mentions={mentions.mentions}
          renderMentionFace={mentions.renderFace}
          renderMentionRow={mentions.renderRow}
          mentionsLabel={t('threads.mention.label')}
          onSignIn={() => {}}
        />
        <button type="button" className={`th-sendcar${menuOpen ? ' is-open' : ''}`} aria-haspopup="menu" aria-expanded={menuOpen}
          aria-label={t('threads.send.menu')} title={t('threads.send.menu')} onClick={() => setMenuOpen((o) => !o)} data-testid="threads-send-caret">▾</button>
        {composer.note && <p className={`th-note is-${composer.note.kind}`} role={composer.note.kind === 'error' ? 'alert' : undefined} data-testid="threads-composer-note">{composer.note.text}</p>}
      </div>
    </aside>
  );
}
