import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useSeenPosts, type SeenItem } from '../../hooks/useSeenPosts';
import { useRetryThreadTargets, useThreadTargets } from '../../hooks/useThreads';
import { useUnreadLanding } from '../../hooks/useChatScroller';
import { chatHash } from '../../lib/phoneDeepLink';
import { PhoneNavHeader } from '../phone/glass/PhoneNavHeader';
import { GlassButton } from '../phone/glass/GlassButton';
import { useThreadMentions } from './MentionPicker';
import { TargetsError, ThreadSendBox } from './ThreadSendBox';
import { boxAtRest, goingFor, stillGoing, useGoing, useServerHolds } from './threadOutbox';
import { GoingRows } from './GoingRows';
import { sayIdsOf } from './threadsLocal';
import { threadBucketHost } from '../agents/agentsChannelHost';
import { ThreadFace, ThreadPostMessage, type ThreadRowActions } from './ThreadMessage';
import { PostFooter } from './ThreadsFeed';
import { dayLabel, hhmm, ownerAuthor, rowAuthor, unreadSignature, type ChannelSummary, type FeedAuthor, type FeedPost } from './threadsModel';
import { conversationItems, replyName, replyRoute, replyTarget, snippetOf, unreadMark, type ThreadsAgentRow, type UnreadMark } from './phoneThreadsModel';

/** The post each agent's box is writing to, by its draft bucket: it outlives the screen, as the draft does. */
const answering = new Map<string, FeedPost>();

/** What names a post in one line: its title, else its first words. */
const titleOf = (p: FeedPost): string => p.title.trim() || snippetOf(p).snippet;

/** What a row's gestures act on: the post it belongs to, who wrote the row, its words. */
export interface RowSubject { ref: string; author: FeedAuthor | null; project: string; text: string }

/**
 * One agent's direct line on the phone (threads-telefon-slack D3, D4; mockup 6 left): all its posts,
 * those in channels too, his own words and the replies under them, one flat stream of Slack rows, a
 * day divider at each day and ONE red New line where the unread posts start; it opens there (else at
 * the bottom). An inline reply says which post it answers. A press on a row opens that post's thread.
 * A post on screen long enough goes read (the feed's own seen rule), so the badge and the tab count
 * drop at once and the Mac shows them read. The box answers the newest post (the thread's own send
 * path); the header's chat button opens the agent's own chat.
 */
export function PhoneThreadsChat({ row, channels, onBack, onThread, onSeen, watching, actionsOf }: {
  row: ThreadsAgentRow;
  channels: readonly ChannelSummary[];
  onBack(): void;
  onThread(ref: string): void;
  onSeen(items: SeenItem[]): Promise<unknown> | void;
  /** The conversation is in front of him (not under a thread, Threads not in the background). */
  watching: boolean;
  /** A row's swipe and long press. */
  actionsOf(subject: RowSubject): ThreadRowActions;
}) {
  const { t, locale } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // The line stays where it was when he opened the conversation (posts going read never move it).
  const [pin] = useState<UnreadMark | null>(() => unreadMark(row.posts));
  const items = useMemo(() => conversationItems(row.posts, pin), [row.posts, pin]);
  const byRef = useMemo(() => new Map(row.posts.map((p) => [p.ref, p])), [row.posts]);
  useSeenPosts(scrollRef, watching ? unreadSignature(row.posts) : '', onSeen);

  // What he just sent under any of these posts, until the feed holds it.
  const allGoing = useGoing();
  useServerHolds(useMemo(() => sayIdsOf(row.posts.flatMap((p) => p.said ?? [])), [row.posts]), allGoing);
  const going = useMemo(() => row.posts.flatMap((p) => stillGoing(goingFor(allGoing, { ref: p.ref }), sayIdsOf(p.said ?? []))).sort((a, b) => a.at - b.at), [allGoing, row.posts]);
  const goingLast = going.at(-1)?.id ?? null;
  // Open at the line, else at the bottom; later, a new post follows only if he was at the bottom.
  const onScroll = useUnreadLanding(scrollRef, { last: goingLast ?? row.at, sent: goingLast, anchor: pin?.ref ?? null, divider: '[data-testid="threads-chat-unread"]' });

  // The box answers the newest post, but it STAYS on the post it is at until it holds nothing of
  // his (`onRest`, the one place it moves): an answer goes to the post its first letter was written
  // for. The line above the box always says which post that is.
  // Its draft is its own, apart from each thread's box, as in Slack.
  const bucket = `threads-dm:${row.id}`;
  const newest = replyTarget(row.posts);
  const [post, setPost] = useState<FeedPost | null>(() => {
    const free = boxAtRest(bucket, threadBucketHost(bucket) ?? {}, { take: false, press: false });
    return (free ? newest : answering.get(bucket)) ?? newest ?? null;
  });
  if (!post && newest) setPost(newest);
  const target = post ? byRef.get(post.ref) ?? post : newest;
  if (target) answering.set(bucket, target);
  const onRest = () => {
    if (newest) answering.set(bucket, newest);
    if (newest && newest.ref !== target?.ref) setPost(newest);
  };
  const targetsQ = useThreadTargets(target?.ref ?? null);
  const retryTargets = useRetryThreadTargets(target?.ref ?? null);
  const [recentKey, setRecentKey] = useState(0);
  const mentions = useThreadMentions(targetsQ.data?.targets, { project: row.vault }, recentKey);
  // Who the box reaches is the server's answer: another agent he gave a job under that post is named.
  const route = target ? replyRoute(target, targetsQ.data) : null;
  const to = route?.to;
  const who = replyName(row.name, to, targetsQ.data?.replyTo);
  const now = new Date();
  const repliedTo = (ref: string): ReactNode => {
    const p = byRef.get(ref);
    if (!p) return null;
    const [before, after = ''] = t('threads.msg.repliedTo').split('{title}');
    return <div className="th-to">{before}<span>{titleOf(p)}</span>{after}</div>;
  };

  return (
    <section className="th-main th-pchat" data-testid="threads-chat" aria-label={row.name}>
      <PhoneNavHeader
        back={{ count: 0, onBack }}
        avatar={<ThreadFace author={{ ...rowAuthor(row.face, row.vault, t), name: row.name, ...(row.kind === 'super' ? { gem: true } : {}) }} />}
        title={row.name}
        sub={row.vault}
        state="idle"
        action={(
          <GlassButton icon="chats" label={t('threads.chat.open').replace('{name}', row.name)} testId="threads-chat-open"
            onClick={() => { window.location.hash = chatHash(row.vault, row.kind === 'super' ? null : row.slug); }} />
        )}
        labels={{ back: t('threads.back'), search: '', closeSearch: '', info: row.name }}
      />
      <div className="th-main-body">
        <div className="th-pchat-stream" ref={scrollRef} data-testid="threads-chat-stream"
          onScroll={onScroll}>
          <div className="th-pchat-inner">
            {items.map((it) => {
              if (it.kind === 'day') return <div key={it.key} className="th-day"><span>{dayLabel(it.at, now, t, locale)}</span></div>;
              if (it.kind === 'unread') return <div key={it.key} className="th-new" data-testid="threads-chat-unread"><span>{t('threads.new')}</span></div>;
              // A post, the agent's or his own channel message: the feed's row, with its footer.
              const p = it.kind === 'post' ? it.post : it.kind === 'mine' ? it.post : undefined;
              if (p) {
                const seen = it.kind === 'mine' ? it.seen : p.unread ? { ref: p.ref, last: p.lastId } : undefined;
                return (
                  <ThreadPostMessage key={it.key} testId={it.kind === 'mine' ? 'threads-chat-mine' : 'threads-chat-post'}
                    author={rowAuthor(p.author, p.project, t)} at={hhmm(p.at)}
                    title={p.titleInBody ? undefined : p.title} body={p.body} cut={p.cut} attachedProject={p.attachedIn} files={p.files}
                    priority={p.priority === 'priority'}
                    unread={!!seen} seen={seen && { ref: seen.ref, lastId: seen.last }}
                    onOpen={() => onThread(p.ref)}
                    actions={actionsOf({ ref: p.ref, author: p.author, project: p.project, text: postText(p) })}
                    footer={<PostFooter post={p} channels={channels} onOpen={() => onThread(p.ref)} />} />
                );
              }
              if (it.kind === 'post') return null;
              const reply = it.kind === 'reply' ? it : null;
              return (
                <ThreadPostMessage key={it.key} testId={reply ? 'threads-chat-reply' : 'threads-chat-mine'}
                  author={reply ? rowAuthor(reply.author, reply.project, t) : { ...ownerAuthor(byRef.get(it.ref), t), project: byRef.get(it.ref)?.project ?? row.vault }}
                  at={hhmm(it.at)} body={it.text} cut={reply?.cut} files={reply?.files} sub={repliedTo(it.ref)}
                  unread={!!it.seen} seen={it.seen && { ref: it.seen.ref, lastId: it.seen.last }}
                  onOpen={() => onThread(it.ref)}
                  actions={actionsOf({ ref: it.ref, author: reply?.author ?? null, project: reply?.project ?? row.vault, text: it.text })} />
              );
            })}
            <GoingRows rows={going} author={{ ...ownerAuthor(target, t), project: row.vault }} sub={(m) => ('ref' in m.place ? repliedTo(m.place.ref) : null)} />
          </div>
        </div>
        {target && (
          <ThreadSendBox place={{ ref: target.ref }} about={titleOf(target)} project={target.project} scratchId={bucket} title={row.name}
            mentions={mentions} loaded={targetsQ.isSuccess} who={who} to={to} holds={route?.holds}
            placeholder={t('threads.chat.reply').replace('{name}', who)}
            onRecent={() => setRecentKey((k) => k + 1)} next={newest?.ref} onRest={onRest} testId="threads-chat-composer">
            <p className="th-note th-answering" data-testid="threads-chat-answering">{t('threads.chat.answering').replace('{title}', titleOf(target))}</p>
            {targetsQ.isError && <TargetsError onRetry={retryTargets} />}
          </ThreadSendBox>
        )}
      </div>
    </section>
  );
}

/** A post's words as one text (what Copy text puts on the clipboard). */
export function postText(p: Pick<FeedPost, 'title' | 'titleInBody' | 'body'>): string {
  return (p.titleInBody ? p.body : [p.title, p.body].filter(Boolean).join('\n\n')).trim();
}
