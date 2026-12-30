import { Fragment, useMemo, useRef, type ReactNode } from 'react';
import { useSeenPosts, type SeenItem } from '../../hooks/useSeenPosts';
import { useI18n } from '../../context/I18nContext';
import { ThreadFace, ThreadPostMessage, type ThreadRowActions, type ThreadRowAuthor } from './ThreadMessage';
import {
  channelDisplay, handedLine, hhmm, initials, isHidden, lastReplyLabel, ownerAuthor, postChannel, replyFoot, rowAuthor,
  justSentRef, newLineRef, streamItems, tintSlot, unreadSignature, withSeenHeld, type ChannelSummary, type FeedAuthor, type FeedPost, type FeedReply,
} from './threadsModel';
import { useUnreadLanding } from '../../hooks/useChatScroller';
import { SelectionScope } from '../sleepy/chat/SelectionBar';
import { GoingRows } from './GoingRows';
import { goingFor, stillGoing, useGoing, useServerHolds } from './threadOutbox';
import { sayIdsOf } from './threadsLocal';

/** A Threads author as a row's face and words (pure). */
export function threadRowAuthor(author: FeedAuthor, project: string, t: (k: string) => string): ThreadRowAuthor {
  return rowAuthor(author, project, t);
}

/** A post's footer: "Priority · #engineering", then the replies line. */
export function PostFooter({ post, channels, onOpen }: { post: FeedPost; channels: readonly ChannelSummary[]; onOpen(): void }) {
  const { t, locale } = useI18n();
  const channel = postChannel(post, channels);
  const owner = ownerAuthor(post, t);
  const foot = replyFoot(post, owner.name);
  // Each face in the replies line is its author's own (the same face their row wears).
  const faceOf = (name: string): ThreadRowAuthor => {
    if (name === owner.name) return owner;
    if (name === post.author.name) return rowAuthor(post.author, post.project, t);
    const r = post.replies.find((x): x is FeedReply => !isHidden(x) && x.author.name === name);
    return r ? rowAuthor(r.author, r.project, t) : { name, tint: tintSlot(name), initials: initials(name) };
  };
  const parts: ReactNode[] = [];
  if (post.priority === 'priority') parts.push(<span key="p" className="th-pri" data-testid="threads-post-priority">{t('threads.priority')}</span>);
  if (channel) parts.push(<span key="c">#{channelDisplay(channel.name)}</span>);
  return (
    <>
      {parts.length > 0 && (
        <div className="th-ctx" data-testid="threads-post-ctx">
          {parts.map((p, i) => <Fragment key={i}>{i > 0 && <span aria-hidden="true">·</span>}{p}</Fragment>)}
        </div>
      )}
      {post.author.kind === 'owner' && <OwnerSent post={post} />}
      {foot.count > 0 && (
        <button type="button" className="th-rep" onClick={onOpen} data-testid="threads-post-replies">
          {foot.faces.map((f) => <ThreadFace key={f} author={faceOf(f)} size={20} />)}
          <span className="th-rep-n">{t(foot.count === 1 ? 'threads.replies.one' : 'threads.replies.many').replace('{n}', String(foot.count))}</span>
          {foot.lastAt && <span className="th-rep-l">{lastReplyLabel(foot.lastAt, new Date(), t, locale)}</span>}
        </button>
      )}
    </>
  );
}

/** Under his own channel message: where it went (each hand-off's line), or that it reached no one. */
function OwnerSent({ post }: { post: FeedPost }) {
  const { t } = useI18n();
  const handed = post.handed.filter((h) => !isHidden(h));
  if (handed.length === 0) {
    // Every hand-off went to a project not on this phone: it reached them, the phone hides where.
    const away = post.handed.some((h) => isHidden(h) && !h.failed);
    return (
      <p className={`th-handed th-went is-${away ? 'queued' : 'refused'}`} data-testid="threads-owner-sent">
        <span className="th-handed-dot" aria-hidden="true" />{t(away ? 'threads.went.away' : 'threads.went.nowhere')}
      </p>
    );
  }
  return (
    <>
      {handed.map((h) => !isHidden(h) && (
        <p key={h.id} className={`th-handed th-went is-${h.state === 'answered' ? 'answered' : h.state === 'refused' ? 'refused' : 'queued'}`} data-testid="threads-owner-sent">
          <span className="th-handed-dot" aria-hidden="true" />{handedLine(h, t)}
        </p>
      ))}
    </>
  );
}

/**
 * The Threads feed (plan threads, W2; drawings 2 and 3): oldest at the top, newest at the bottom
 * (format decision), a day divider per day, one red "New" line above the first unread post, the
 * channel intro above the first post, and the standing note at the bottom ("Agents post here…").
 *
 * Every state is drawn: loading; the whole request failed (its own line with Retry, never the
 * empty words); one project could not be read (a line with Retry, the others still show,
 * criterion 14); empty. A new post moves the view to the bottom only when the owner was already
 * there: reading older posts, he stays where he is.
 */
export function ThreadsFeed({ posts, channels, selectedRef, onOpen, failed, onRetry, loading, error = false, intro, empty, composer, holdSeen = false, onSeen, watching = true, viewEpoch = 0, resumed = false, ownsComposer = false, onComment, sentRef = null, place, actionsOf }: {
  posts: readonly FeedPost[];
  channels: readonly ChannelSummary[];
  selectedRef: string | null;
  onOpen(ref: string): void;
  failed: readonly string[];
  onRetry(): void;
  loading: boolean;
  /** The feed request itself failed (server down, a 500, the tunnel dropped). */
  error?: boolean;
  intro?: ReactNode;
  empty: string;
  /** The channel's own message box (`ChannelComposer`); absent (an archived channel): the note bar;
   *  null: neither (the phone tab's Unreads). */
  composer?: ReactNode;
  /** An Unreads-only list: rows he saw here stay (read) until he leaves the view. */
  holdSeen?: boolean;
  /** Rows seen on screen long enough (`useSeenPosts`), in one batch: the caller marks them read.
   *  Absent: nothing is watched. */
  onSeen?(items: SeenItem[]): Promise<unknown> | void;
  /** The feed is in front of him (false: Threads in the background, or a phone thread laid over
   *  the feed, which stays in the DOM there): nothing counts as seen. */
  watching?: boolean;
  /** Bumped each time Threads is opened again: this view's own state starts fresh. */
  viewEpoch?: number;
  /** This opening brings him back from another page: the place and the rows held are as he left them. */
  resumed?: boolean;
  /** The computer's column: the box under the list may grow to half of it. */
  ownsComposer?: boolean;
  /** Comment on selected words of a post: opens its thread with the quote in the box. */
  onComment?(ref: string, who: string, at: string, selected: string): void;
  /** The message he just sent from the box below: the feed goes to it once it is in the list. */
  sentRef?: string | null;
  /** The channel his box here writes in (null = All): what he sends is drawn at the end at once. */
  place?: { channel: string | null };
  /** The phone tab: a row's swipe and long press. */
  actionsOf?(post: FeedPost): ThreadRowActions;
}) {
  const { t, locale } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // One view = one opening of Threads on one channel (`key={sel}` remounts per channel; Threads
  // itself stays mounted, so each opening bumps `viewEpoch`). Its own state starts fresh then:
  // the rows seen, the Unreads-only rows held, and where the "New" line goes.
  const seenRefs = useRef(new Set<string>());
  const held = useRef(new Map<string, FeedPost>());
  const newRef = useRef<string | null>(null);
  const sentBefore = useRef(sentRef);
  const epochRef = useRef(viewEpoch);
  if (epochRef.current !== viewEpoch) {
    epochRef.current = viewEpoch;
    if (!resumed) seenRefs.current.clear();
    if (!resumed) held.current.clear();
    newRef.current = null;
    if (!resumed) sentBefore.current = sentRef;
  }
  // Seen on screen = read (no click): the unread rows in view long enough go read in one batch.
  useSeenPosts(scrollRef, onSeen && watching ? unreadSignature(posts) : '', (batch: SeenItem[]) => {
    for (const i of batch) seenRefs.current.add(i.ref);
    return onSeen?.(batch);
  });
  const shown = useMemo(() => {
    if (!holdSeen) { held.current.clear(); return posts; }
    const out = withSeenHeld(posts, held.current, seenRefs.current);
    for (const p of posts) held.current.set(p.ref, p);
    return out;
  }, [posts, holdSeen, viewEpoch]);
  // The "New" line stays where it was when the view opened (rows going read never move it);
  // a view that opened with nothing unread takes the first unread post that arrives.
  newRef.current = newLineRef(newRef.current, shown);
  const anchor = newRef.current;
  const items = useMemo(() => streamItems(shown, new Date(), t, locale, anchor), [shown, t, locale, anchor]);
  const lastRef = posts.reduce<string>((m, p) => (p.at > m ? p.at : m), '');
  // Each opening lands on the "New" line, else at the newest end, and one that brings him back
  // where he left it; later a new post follows only
  // if he was at the bottom (the one opening, shared with the phone conversation), or it is the
  // message he just sent from the box below.
  const allGoing = useGoing();
  useServerHolds(useMemo(() => sayIdsOf(posts.flatMap((p) => [p, ...(p.said ?? [])])), [posts]), allGoing);
  const channelId = place?.channel;
  const going = useMemo(() => (channelId === undefined ? [] : stillGoing(goingFor(allGoing, { channel: channelId }), sayIdsOf(posts))), [allGoing, channelId, posts]);
  const goingLast = going.at(-1)?.id ?? null;
  // His message and its row on its way are ONE send: the view went to it as he pressed, so the server's
  // copy arriving moves nothing (he may be reading further up by then).
  const drawnGoing = useRef(new Set<string>());
  for (const g of going) drawnGoing.current.add(g.id);
  const sentNow = justSentRef(sentRef, sentBefore.current, posts);
  const sentId = sentNow ? posts.find((p) => p.ref === sentNow)?.sayId : undefined;
  const sent = goingLast ?? (sentId && drawnGoing.current.has(sentId) ? null : sentNow);
  const onScroll = useUnreadLanding(scrollRef, { last: goingLast ?? lastRef, anchor, divider: '[data-testid="threads-new-line"]', epoch: viewEpoch, resume: resumed, sent });
  const selection = useMemo(() => ({
    canComment: (id: string | null) => !!onComment && shown.some((p) => p.ref === id),
    comment: (text: string, id: string | null) => {
      const post = shown.find((p) => p.ref === id);
      if (post) onComment?.(post.ref, post.author.name, hhmm(post.at), text);
    },
  }), [shown, onComment]);
  return (
    <div className="th-main-body" data-composer-pane={ownsComposer ? '' : undefined}>
      <SelectionScope handler={selection}>
      <div className="th-stream" ref={scrollRef} onScroll={onScroll} data-testid="threads-feed">
        <div className="th-stream-inner">
          {error && (
            <div className="th-failed" role="alert" data-testid="threads-feed-error">
              <span>{t('threads.feed.failed')}</span>
              <span aria-hidden="true">·</span>
              <button type="button" className="th-link" onClick={onRetry} data-testid="threads-feed-error-retry">{t('threads.retry')}</button>
            </div>
          )}
          {failed.map((v) => (
            <div key={v} className="th-failed" role="status" data-testid="threads-failed">
              <span>{t('threads.failed').replace('{project}', v)}</span>
              <span aria-hidden="true">·</span>
              <button type="button" className="th-link" onClick={onRetry} data-testid="threads-failed-retry">{t('threads.retry')}</button>
            </div>
          ))}
          {intro}
          {loading && shown.length === 0 && <p className="th-empty" role="status">{t('threads.loading')}</p>}
          {!loading && !error && shown.length === 0 && going.length === 0 && <p className="th-empty" data-testid="threads-feed-empty">{empty}</p>}
          {items.map((it) => {
            if (it.kind === 'day') return <div key={it.key} className="th-day"><span>{it.label}</span></div>;
            if (it.kind === 'new') return <div key={it.key} className="th-new" data-testid="threads-new-line"><span>{t('threads.new')}</span></div>;
            const post = it.post;
            return (
              <ThreadPostMessage
                key={it.key}
                testId="threads-post"
                itemId={post.ref}
                author={threadRowAuthor(post.author, post.project, t)}
                at={hhmm(post.at)}
                title={post.titleInBody ? undefined : post.title}
                body={post.body}
                cut={post.cut}
                attachedProject={post.attachedIn}
                files={post.files}
                priority={post.priority === 'priority'}
                unread={post.unread}
                seen={{ ref: post.ref, lastId: post.lastId }}
                selected={post.ref === selectedRef}
                onOpen={() => onOpen(post.ref)}
                actions={actionsOf?.(post)}
                footer={<PostFooter post={post} channels={channels} onOpen={() => onOpen(post.ref)} />}
              />
            );
          })}
          <GoingRows rows={going} author={ownerAuthor(posts.find((p) => p.ownerName), t)} />
        </div>
      </div>
      </SelectionScope>
      {composer !== undefined ? composer : <div className="th-bar" data-testid="threads-feed-note"><b>{t('threads.note.lead')}</b> {t('threads.note.rest')}</div>}
    </div>
  );
}
