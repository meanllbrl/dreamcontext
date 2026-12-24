import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { RequestError } from '../../api/client';
import { ThreadPostMessage } from './ThreadMessage';
import { useThreadMentions } from './MentionPicker';
import { ThreadSendBox } from './ThreadSendBox';
import { SelectionScope } from '../sleepy/chat/SelectionBar';
import { JumpToLatest } from '../sleepy/chat/JumpToLatest';
import { quoteIntoThread } from './threadQuote';
import { useThreadFollow } from './useThreadFollow';
import { PhoneNavHeader } from '../phone/glass/PhoneNavHeader';
import {
  useMarkThreadRead, useRetryThreadTargets, useThreadDetail, useThreadTargets,
} from '../../hooks/useThreads';
import {
  channelDisplay, handedLine, hhmm, ownerAuthor, ownerWentLine, ownerWentState, postChannel, rowAuthor,
  threadsLines, threadsReplyCount,
  type ChannelSummary, type FeedPost,
} from './threadsModel';
import { superInstead, yesNoMeans } from './phoneThreadsModel';
import './ThreadPanel.css';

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
export function ThreadsThreadPanel({ threadRef, channels, onClose, onGone, phone = false, project = null, width, edge, over = false, seed = null, focusBox = false, ask = null, onAnswered }: {
  threadRef: string;
  /** The project on screen, for a post that names none. */
  project?: string | null;
  channels: readonly ChannelSummary[];
  onClose(): void;
  /** The post no longer exists, and he did not ask for it now (a thread he came back to). */
  onGone?(): void;
  phone?: boolean;
  /** The panel's chosen width and its draggable left edge (desktop, beside the feed). */
  width?: number;
  edge?: ReactNode;
  /** No room beside the feed: laid over it. */
  over?: boolean;
  /** The post as the feed already holds it: drawn on the first frame, its replies fill in. */
  seed?: FeedPost | null;
  /** Opened to answer (a swipe, the menu's Reply): THIS thread's box takes the focus as it mounts,
   *  inside the gesture itself, or iOS keeps the keyboard down. */
  focusBox?: boolean;
  /** The post as the feed holds it, while it still waits on his yes (the phone): Yes and No stand
   *  over the box, and go to the right one before the thread itself has loaded. */
  ask?: FeedPost | null;
  /** The server took his words under this post. */
  onAnswered?: (ref: string) => void;
}) {
  const { t } = useI18n();
  const detailQ = useThreadDetail(threadRef);
  const targetsQ = useThreadTargets(threadRef);
  const retryTargets = useRetryThreadTargets(threadRef);
  const markRead = useMarkThreadRead();
  const detail = detailQ.data ?? null;
  const post = detail?.post ?? seed;
  const panelRef = useRef<HTMLElement>(null);
  // An effect, not a layout effect: the box's own focus listener (it unfolds the row) is on by then.
  // The opener mounts this with `flushSync`, so it still runs inside his gesture.
  useEffect(() => {
    if (focusBox) panelRef.current?.querySelector<HTMLTextAreaElement>('.chat-cmp-input')?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it opens
  }, []);
  const gone = !!onGone && detailQ.error instanceof RequestError && detailQ.error.status === 404;
  useLayoutEffect(() => {
    if (gone) onGone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it is found gone
  }, [gone]);
  // Whom he named lately rises in the picker; bumped after a send so it re-reads them.
  const [recentKey, setRecentKey] = useState(0);
  const mentions = useThreadMentions(targetsQ.data?.targets, { project: post?.project ?? null }, recentKey);

  // Read on open, and again whenever something new lands under it while it is open.
  // The loaded thread's newest entry, never the seed's: a reply he was not shown stays unread.
  const lastId = detail?.post.lastId ?? '';
  const markReadRef = useRef(markRead.mutate);
  markReadRef.current = markRead.mutate;
  useEffect(() => {
    if (!lastId) return;
    markReadRef.current({ ref: threadRef, lastId });
  }, [threadRef, lastId]);

  const lines = useMemo(() => (detail ? threadsLines(detail) : []), [detail]);
  const count = threadsReplyCount(lines);
  const channel = post ? postChannel(post, channels) : null;

  const author = post ? rowAuthor(post.author, post.project, t) : null;
  // His words carry their post's project: a picture in them is read from there.
  const owner = { ...ownerAuthor(post, t), ...(post ? { project: post.project } : {}) };

  // Who a reply that names no one reaches is the SERVER's answer (`replyTo`), never guessed here. One
  // case is named outright on the phone: a post with no real agent behind it, under which he gave no
  // other agent a job, is answered by its project's Super. Yes and No do not wait for the answer: a
  // question that still asks has no word of his under it, so no agent of his either.
  const served = targetsQ.data?.replyTo ?? null;
  const named = post ?? ask;
  const to = phone && named && (ask || targetsQ.isSuccess) && !(served && !served.author) ? superInstead(named) : undefined;
  const replyTo = to ? targetsQ.data?.targets.find((r) => r.target === to) ?? null : served;
  const who = replyTo?.name ?? post?.author.name ?? '';

  // The messages as rows, for the follow and for selected words.
  const said = useMemo(() => {
    const out = new Map<string, { who: string; at: string; own: boolean }>();
    if (!post) return out;
    out.set('post', { who: post.author.name, at: hhmm(post.at), own: false });
    for (const l of lines) {
      if (l.kind === 'owner') out.set(l.key, { who: ownerAuthor(post, t).name, at: hhmm(l.at), own: true });
      else if (l.kind === 'agent') out.set(l.key, { who: post.author.name, at: hhmm(l.at), own: false });
      else if (l.kind === 'reply') out.set(l.key, { who: l.reply.author.name, at: hhmm(l.reply.at), own: l.reply.author.kind === 'owner' });
    }
    return out;
  }, [post, lines, t]);
  const ids = useMemo(() => [...said.keys()], [said]);
  const ownIds = useMemo(() => new Set([...said].filter(([, v]) => v.own).map(([k]) => k)), [said]);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const follow = useThreadFollow(bodyRef, ids, ownIds, detailQ.isPlaceholderData);
  const selection = useMemo(() => ({
    canComment: (id: string | null) => !!id && said.has(id),
    comment: (text: string, id: string | null) => {
      const m = id ? said.get(id) : undefined;
      if (m) quoteIntoThread(threadRef, m.who, m.at, text);
    },
  }), [said, threadRef]);
  const asked = useMemo(() => (phone && post?.postKind === 'needs-yes' ? yesNoMeans(post.body) : null), [phone, post]);

  return (
    <aside ref={panelRef} className="th-thread" data-testid="threads-thread-panel" aria-label={t('threads.panel.title')} style={width ? { width } : undefined} data-over={over ? 'true' : undefined} data-composer-pane={phone ? undefined : ''}>
      {edge}
      {phone ? (
        <PhoneNavHeader
          back={{ count: 0, onBack: onClose }}
          heading={{ title: t('threads.panel.title'), ...(channel ? { sub: `# ${channelDisplay(channel.name)}` } : {}) }}
          state="idle"
          labels={{ back: t('threads.back'), search: '', closeSearch: '', info: '' }}
        />
      ) : (
        <header className="th-head th-head--thread">
          <b>{t('threads.panel.title')}</b>
          {channel && <span className="th-head-topic"># {channelDisplay(channel.name)}</span>}
          <button type="button" className="th-x" onClick={onClose} aria-label={t('threads.panel.close')} data-testid="threads-thread-close">
            <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </header>
      )}
      <div className="th-tfollow">
      <SelectionScope handler={selection}>
      <div className="th-tbody" data-testid="threads-thread-body" ref={bodyRef} onScroll={follow.onScroll}>
        {detailQ.isError && <p className="th-empty" role="status">{t('threads.panel.failed')}</p>}
        {!post && !detailQ.isError && <p className="th-empty" role="status">{t('threads.loading')}</p>}
        {post && author && (
          <>
            <ThreadPostMessage
              testId="threads-thread-post"
              itemId="post"
              author={author}
              at={hhmm(post.at)}
              title={post.titleInBody ? undefined : post.title}
              body={asked ? asked.rest : post.body}
              means={asked}
              attachedProject={post.attachedIn}
              mentions={mentions.rows}
              files={post.files}
              priority={post.priority === 'priority'}
              asks={post.postKind === 'needs-yes'}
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
                  <ThreadPostMessage key={l.key} testId="threads-thread-owner" itemId={l.key}
                    author={owner}
                    at={hhmm(l.at)} body={l.text} mentions={mentions.rows}>
                    {l.went && (
                      <p className={`th-handed th-went is-${ownerWentState(l.went)}`} data-testid="threads-owner-went">
                        <span className="th-handed-dot" aria-hidden="true" />
                        {ownerWentLine(l.went, post.author.name, t)}
                      </p>
                    )}
                  </ThreadPostMessage>
                );
              }
              if (l.kind === 'agent') {
                return (
                  <ThreadPostMessage key={l.key} testId="threads-thread-reply" itemId={l.key}
                    author={author}
                    at={hhmm(l.at)} body={l.text} mentions={mentions.rows}
                    files={l.files} />
                );
              }
              const r = l.reply;
              return (
                <ThreadPostMessage key={l.key} testId="threads-thread-reply" itemId={l.key}
                  author={rowAuthor(r.author, r.project, t)}
                  at={hhmm(r.at)} body={r.text} mentions={mentions.rows}
                  files={r.files} />
              );
            })}
          </>
        )}
      </div>
      </SelectionScope>
      <JumpToLatest shown={!follow.atBottom} below={follow.unseen} testId="threads-thread-jump" onClick={follow.jump} />
      </div>
      <ThreadSendBox place={{ ref: threadRef }} project={post ? post.project || project : null} scratchId={`threads:${threadRef}`} title={post?.author.name ?? ''}
        mentions={mentions} loaded={targetsQ.isSuccess} who={who} to={to} ask={!!ask} onAnswered={onAnswered}
        placeholder={ask ? t('threads.yes.own') : replyTo ? t('threads.panel.replyTo').replace('{name}', replyTo.name) : t(phone ? 'threads.panel.placeholderShort' : 'threads.panel.placeholder')}
        onRecent={() => setRecentKey((k) => k + 1)} testId="threads-composer">
        {targetsQ.isError && (
          <p className="th-note is-error" role="alert" data-testid="threads-targets-error">
            {t('threads.panel.targetsFailed')}
            {' · '}
            <button type="button" className="th-link" onClick={retryTargets} data-testid="threads-targets-retry">{t('threads.retry')}</button>
          </p>
        )}
      </ThreadSendBox>
    </aside>
  );
}
