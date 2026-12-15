import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MarkdownPreview } from '../core/MarkdownPreview';
import { useI18n } from '../../context/I18nContext';
import { useSeenPosts, type SeenItem } from '../../hooks/useSeenPosts';
import { useThreadTargets } from '../../hooks/useThreads';
import { chatHash } from '../../lib/phoneDeepLink';
import { PhoneNavHeader } from '../phone/glass/PhoneNavHeader';
import { GlassButton } from '../phone/glass/GlassButton';
import { useThreadMentions } from './MentionPicker';
import { ThreadSendBox } from './ThreadSendBox';
import { NeedsYesCard, type YesWord } from './NeedsYesCard';
import { threadsBody } from './threadsBody';
import { dayLabel, fileCard, hhmm, kindLabel, replyFoot, unreadSignature, type ChannelSummary, type FeedPost } from './threadsModel';
import { conversationItems, globalSlugs, isOtherSpeaker, replyTarget, unreadMark, type ThreadsAgentRow, type UnreadMark } from './phoneThreadsModel';
import { threadsRowAvatar } from './PhoneThreadsList';

function Body({ md }: { md: string }) {
  const shown = useMemo(() => threadsBody(md), [md]);
  return shown ? <div className="th-text agent-msg-md"><MarkdownPreview content={shown} /></div> : null;
}

/**
 * One agent's conversation on the phone (threads-sohbet-listesi D9, D10; mockup 5 right): its posts
 * as cards on the left, oldest at the top, his own words as his bubbles on the right, a day pill at
 * each day, and ONE "N unread" divider where the unread posts start; it opens there (else at the
 * bottom). A post on screen long enough goes read (the feed's own seen rule), so the row's pill and
 * the tab count drop at once and the Mac shows them read. The box answers the newest post (the
 * thread's own send path); "N replies ›" opens that post's thread; the header's chat button opens
 * the agent's own chat. A post waiting on his yes keeps its Yes / No card.
 */
export function PhoneThreadsChat({ row, channels, onBack, onThread, onSeen, watching, yes }: {
  row: ThreadsAgentRow;
  channels: readonly ChannelSummary[];
  onBack(): void;
  onThread(ref: string): void;
  onSeen(items: SeenItem[]): Promise<unknown> | void;
  /** The conversation is in front of him (not under a thread, Threads not in the background). */
  watching: boolean;
  /** The Yes / No card's state, held by the window (it outlives this screen). */
  yes: {
    post: FeedPost | null;
    sent: YesWord | null;
    pending: boolean;
    error: string | null;
    onAnswer(post: FeedPost, word: YesWord): void;
    onDone(): void;
  };
}) {
  const { t, locale } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // The divider stays where it was when he opened the conversation (posts going read never move it).
  const [pin] = useState<UnreadMark | null>(() => unreadMark(row.posts));
  const items = useMemo(() => conversationItems(row.posts, pin), [row.posts, pin]);
  const globals = useMemo(() => globalSlugs(row.posts), [row.posts]);
  useSeenPosts(scrollRef, watching ? unreadSignature(row.posts) : '', onSeen);

  // Open at the divider, else at the bottom; later, a new post follows only if he was at the bottom.
  const placed = useRef(false);
  const atBottom = useRef(true);
  const lastAt = row.at;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!placed.current) {
      placed.current = true;
      const divider = el.querySelector<HTMLElement>('[data-testid="threads-chat-unread"]');
      if (divider) el.scrollTop = Math.max(0, divider.offsetTop - 12);
      else el.scrollTop = el.scrollHeight;
      return;
    }
    if (atBottom.current) el.scrollTop = el.scrollHeight;
  }, [lastAt]);

  const target = replyTarget(row.posts);
  const targetsQ = useThreadTargets(target?.ref ?? null);
  const [recentKey, setRecentKey] = useState(0);
  const mentions = useThreadMentions(targetsQ.data?.targets, { project: row.vault }, recentKey);
  const now = new Date();
  const waiting = yes.post && row.posts.some((p) => p.ref === yes.post!.ref) ? yes.post : null;

  return (
    <section className="th-main th-pchat" data-testid="threads-chat" aria-label={row.name}>
      <PhoneNavHeader
        back={{ count: 0, onBack }}
        avatar={threadsRowAvatar(row, 36)}
        title={row.name}
        sub={`${row.vault} · ${t('threads.row')}`}
        state="idle"
        action={(
          <GlassButton icon="chats" label={t('threads.chat.open').replace('{name}', row.name)} testId="threads-chat-open"
            onClick={() => { window.location.hash = chatHash(row.vault, row.kind === 'super' ? null : row.slug); }} />
        )}
        labels={{ back: t('threads.back'), search: '', closeSearch: '', info: row.name }}
      />
      {waiting && (
        <NeedsYesCard key={waiting.ref} post={waiting} channels={channels} sent={yes.sent} pending={yes.pending} error={yes.error}
          onAnswer={(word) => yes.onAnswer(waiting, word)} onOpen={() => onThread(waiting.ref)} onDone={yes.onDone} />
      )}
      <div className="th-main-body">
        <div className="th-pchat-stream" ref={scrollRef} data-testid="threads-chat-stream"
          onScroll={() => { const el = scrollRef.current; if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 48; }}>
          <div className="th-pchat-inner">
            {items.map((it) => {
              if (it.kind === 'day') return <div key={it.key} className="th-pday"><span>{dayLabel(it.at, now, t, locale)}</span></div>;
              if (it.kind === 'unread') {
                return (
                  <div key={it.key} className="th-punread" data-testid="threads-chat-unread">
                    <span>{t(it.count === 1 ? 'threads.chat.unreadOne' : 'threads.chat.unreadMany').replace('{n}', String(it.count))}</span>
                  </div>
                );
              }
              if (it.kind === 'mine') {
                const foot = it.post ? replyFoot(it.post) : null;
                return (
                  <div key={it.key} className="th-pbubble th-pbubble--mine" data-testid="threads-chat-mine"
                    data-seen-ref={it.seen?.ref} data-seen-last={it.seen?.last}>
                    <Body md={it.text} />
                    {foot && foot.count > 0 && (
                      <button type="button" className="th-prep" onClick={() => onThread(it.ref)} data-testid="threads-chat-replies">
                        {t(foot.count === 1 ? 'threads.replies.one' : 'threads.replies.many').replace('{n}', String(foot.count))} ›
                      </button>
                    )}
                    <span className="th-ptime">{hhmm(it.at)}</span>
                  </div>
                );
              }
              if (it.kind === 'reply') {
                const other = isOtherSpeaker(row, it.author, it.project, globals);
                return (
                  <div key={it.key} className="th-pbubble th-pbubble--agent" data-testid="threads-chat-reply"
                    data-seen-ref={it.seen?.ref} data-seen-last={it.seen?.last}>
                    {other && <b className="th-pwho">{it.author.name}</b>}
                    <Body md={it.text} />
                    <span className="th-ptime">{hhmm(it.at)}</span>
                  </div>
                );
              }
              const p = it.post;
              const kind = kindLabel(p.postKind, t);
              const foot = replyFoot(p);
              return (
                <article key={it.key} className={`th-pcard${p.unread ? ' is-unread' : ''}${p.priority === 'priority' ? ' is-priority' : ''}`}
                  data-testid="threads-chat-post" data-unread={p.unread ? 'true' : undefined}
                  data-seen-ref={p.unread ? p.ref : undefined} data-seen-last={p.unread ? p.lastId : undefined}>
                  {!p.titleInBody && p.title && <div className="th-pcard-title">{p.title}</div>}
                  <Body md={p.body} />
                  {(p.files ?? []).map((path) => {
                    const f = fileCard(path);
                    return (
                      <div key={path} className="th-file" title={path}>
                        <span className="th-file-ic" aria-hidden="true">
                          <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M4 1.8h5l3 3v9.4H4z" /><path d="M9 1.8v3h3" /></svg>
                        </span>
                        <span className="th-file-txt"><span className="th-fn">{f.name}</span><span className="th-ft">{f.type}</span></span>
                      </div>
                    );
                  })}
                  <div className="th-pcard-foot">
                    {kind && <span className="th-pkind">{kind}</span>}
                    {foot.count > 0 && (
                      <button type="button" className="th-prep" onClick={() => onThread(p.ref)} data-testid="threads-chat-replies">
                        {t(foot.count === 1 ? 'threads.replies.one' : 'threads.replies.many').replace('{n}', String(foot.count))} ›
                      </button>
                    )}
                    <span className="th-ptime">{hhmm(p.at)}</span>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
        {target && (
          <ThreadSendBox place={{ ref: target.ref }} scratchId={`threads:${target.ref}`} title={row.name}
            mentions={mentions} loaded={targetsQ.isSuccess} who={row.name}
            placeholder={t('threads.chat.reply').replace('{name}', row.name)}
            onRecent={() => setRecentKey((k) => k + 1)} testId="threads-chat-composer" />
        )}
      </div>
    </section>
  );
}
