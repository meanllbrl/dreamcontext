import { useEffect, useMemo, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createInstanceQueryClient, registerInstanceClient, setInstanceActive } from '../../lib/instanceQueryClient';
import { useChangeFeed } from '../../hooks/useChangeFeed';
import { useI18n } from '../../context/I18nContext';
import { useMarkThreadsSeen, useRetryThreadsFeed, useRetryThreadsUnread, useThreadSay, useThreadsFeed, useThreadsUnreadQuery } from '../../hooks/useThreads';
import { ThreadsFeed } from './ThreadsFeed';
import { ThreadsThreadPanel } from './ThreadPanel';
import { ChannelComposer } from './ChannelComposer';
import { dropThreadBucket } from '../agents/agentsChannelHost';
import { ChannelList } from './ChannelList';
import { ChannelHeader, ChannelIntro } from './ChannelHeader';
import { ChannelDetailsDialog, CreateChannelDialog } from './ChannelDialog';
import { FeedFilters } from './FeedFilters';
import { NeedsYesCard, type YesWord } from './NeedsYesCard';
import { PhoneNavHeader } from '../phone/glass/PhoneNavHeader';
import { PhoneStrip } from '../phone/glass/PhoneStrip';
import { GlassButton } from '../phone/glass/GlassButton';
import { usePhoneEdgeBack } from '../phone/usePhoneEdgeBack';
import { useIsNarrowWindow } from '../../hooks/useIsNarrowWindow';
import { PhoneThreadsList } from './PhoneThreadsList';
import { PhoneThreadsChat } from './PhoneThreadsChat';
import { useThreadPanelEdge } from './useThreadPanelEdge';
import { quoteIntoThread } from './threadQuote';
import { superInstead, threadsByAgent, type ThreadsAgentRow } from './phoneThreadsModel';
import {
  EMPTY_FILTERS, THREAD_OVERLAY_PX, feedInFront, isNewView, localDay, pendingYes, phoneBack, questionStates, phoneChannelChips, sayErrorKey, selectionGone,
  type ChannelSel, type FeedFilterState, type FeedPost, type PhoneStep, type ThreadsTarget,
} from './threadsModel';
import '../sleepy/ChatPane.css';
import '../sleepy/chat/composer.css';
import './threads.css';

type Dialog = null | { kind: 'create' } | { kind: 'details'; edit: null | 'name' | 'purpose' };

/**
 * The Threads window (plan threads, W2), the `GlobalTeamInstance` pattern: its own query cache,
 * mounted at its first open and kept; in front while `shown`, every press bumps `nonce` (the
 * column lands on All again). Every read goes through the app's `api` client and every write is
 * an owner POST (`hooks/useThreads.ts`), so the owner key rides each `say`, `read` and channel
 * change; without it the server answers 403 `owner_page_only`.
 *
 * Desktop: three columns (drawings 2 and 3): channels, the feed, and the thread on the right.
 * Phone (390 px, telefon A): the feed first, its channels a chip strip on top (the phone home's
 * own `PhoneStrip`), a one-line glass header (44 px back, the Unreads-only bell), posts cut to two
 * lines, the phone chat's box folded to one row until typed in; a thread is the next screen. A
 * needs-yes post waiting on him rides on top as a Yes / No / Open card (C's card). The server
 * answers the phone view, so a phone only ever sees exposed projects.
 */
export function ThreadsInstance({ shown, nonce, onExit, phone = false, target = null, tab = false, onInside, project = null }: {
  shown: boolean;
  nonce: number;
  /** The window's way back (the phone's back from the channel list, Esc with nothing open). */
  onExit(): void;
  phone?: boolean;
  /** What this press opens (threads-widget T5): a widget's post, or Unreads; null = a plain press. */
  target?: ThreadsTarget | null;
  /** A page of the phone's home (owner 12 Dec): the bar stays, so the feed has no back; the home's
   *  tab page shows and hides it (never `hidden` here: its slide needs it drawn). */
  tab?: boolean;
  /** A thread is open over the feed (a phone tab): the home's bar steps away, Slack's way. */
  onInside?(inside: boolean): void;
  /** The project on screen: the box's project where a post names none (a channel). Its voice
   *  notes are recorded on the Mac under a project, and a phone naming none is refused. */
  project?: string | null;
}) {
  const clientRef = useRef<QueryClient | null>(null);
  if (clientRef.current === null) clientRef.current = createInstanceQueryClient();
  const queryClient = clientRef.current;
  useEffect(() => registerInstanceClient(queryClient), [queryClient]);
  useChangeFeed(queryClient, 'global');
  useEffect(() => { setInstanceActive(queryClient, shown); }, [queryClient, shown]);

  return (
    <div className={`project-instance threads-instance${phone ? (tab ? ' threads-instance--tab' : ' threads-instance--phone') : ''}`} data-instance="threads"
      data-shell="new" data-active={shown ? 'true' : undefined} hidden={tab ? undefined : !shown} inert={tab ? undefined : !shown} data-testid="threads-instance">
      <QueryClientProvider client={queryClient}>
        <ThreadsWindow shown={shown} nonce={nonce} onExit={onExit} phone={phone} target={target} tab={tab} onInside={onInside} project={project} />
      </QueryClientProvider>
    </div>
  );
}

function ThreadsWindow({ shown, nonce, onExit, phone, target, tab = false, onInside, project }: { shown: boolean; nonce: number; onExit(): void; phone: boolean; target: ThreadsTarget | null; tab?: boolean; onInside?(inside: boolean): void; project: string | null }) {
  const { t } = useI18n();
  const [sel, setSel] = useState<ChannelSel>('all');
  const [filters, setFilters] = useState<FeedFilterState>(EMPTY_FILTERS);
  // His last message from the channel box: the feed goes to it when it arrives.
  const [sentRef, setSentRef] = useState<string | null>(null);
  const [openRef, setOpenRef] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [step, setStep] = useState<PhoneStep>('feed');
  // A phone tab (threads-sohbet-listesi D7-D9): WhatsApp's chats screen, one conversation per
  // agent; the conversation open over it (null: the list). The Mac keeps its Slack window.
  const list = phone && tab;
  const [chatId, setChatId] = useState<string | null>(null);
  // The Yes / No card's answer lives HERE, not in the card: a card unmounted by a thread or a
  // channel never forgets what was sent, and its send's error is never lost. `answered`: posts he
  // answered from the card (hidden before the feed catches up); `held`: the one just answered,
  // kept on the card ("Yes sent") until his OK, so the next waiting post never slides under a tap.
  const yesSay = useThreadSay();
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const [held, setHeld] = useState<{ post: FeedPost; word: YesWord } | null>(null);
  const [yesError, setYesError] = useState<{ ref: string; text: string } | null>(null);

  // Every Threads press lands on All again, nothing open (the Global team rule, Decision 8). A
  // widget's press (threads-widget T5) then opens its post, or turns Unreads on; a plain press after
  // a widget turned Unreads on turns it off again, so the tab bar opens Threads as before.
  const widgetUnread = useRef(false);
  useEffect(() => {
    setSel('all');
    setDialog(null);
    setHeld(null);
    setChatId(null);
    if (target?.kind === 'post') {
      setOpenRef(target.ref);
      setStep(phone ? 'thread' : 'feed');
      return;
    }
    setOpenRef(null);
    setStep('feed');
    if (target?.kind === 'unread') {
      widgetUnread.current = true;
      setFilters((f) => ({ ...f, unreadOnly: true }));
    } else if (widgetUnread.current) {
      widgetUnread.current = false;
      setFilters((f) => ({ ...f, unreadOnly: false }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a press is its nonce; target rides with it
  }, [nonce]);

  const unreadQ = useThreadsUnreadQuery();
  const markSeen = useMarkThreadsSeen();
  const overlayNarrow = useIsNarrowWindow(THREAD_OVERLAY_PX);
  const windowRef = useRef<HTMLDivElement>(null);
  const panelEdge = useThreadPanelEdge(windowRef, !phone && !overlayNarrow);
  // Each opening of Threads (or press on it) is a new view for the feed (its "New" line, the Unreads-only rows
  // held): Threads stays mounted between openings, so the feed is told rather than remounted.
  const [viewEpoch, setViewEpoch] = useState(0);
  const opened = useRef({ shown, nonce });
  useEffect(() => {
    if (isNewView(opened.current, { shown, nonce })) setViewEpoch((e) => e + 1);
    opened.current = { shown, nonce };
  }, [shown, nonce]);
  const retryUnread = useRetryThreadsUnread();
  const summary = unreadQ.data;
  const channels = useMemo(() => summary?.channels ?? [], [summary]);
  const channel = sel === 'all' ? null : channels.find((c) => c.id === sel) ?? null;
  // A channel that WENT AWAY (it was in a summary this window saw, and is not any more) falls
  // back to All. An id never seen yet is left alone: a channel just created is put in the cache
  // before it is selected (useChannelOp), and a summary still on its way must not undo that.
  const seenRef = useRef(new Set<string>());
  useEffect(() => {
    if (summary && selectionGone(sel, summary.channels, seenRef.current)) setSel('all');
    for (const c of channels) seenRef.current.add(c.id);
  }, [sel, summary, channels]);

  // In a channel only the toggle shows (drawing 3); Priority, From and Project are All's.
  const effective: FeedFilterState = channel ? { ...EMPTY_FILTERS, unreadOnly: filters.unreadOnly } : filters;
  // The phone list reads the whole feed (All, no filter): it groups and filters it itself.
  const feedQ = useThreadsFeed(list ? 'all' : sel, list ? EMPTY_FILTERS : effective);
  const retryFeed = useRetryThreadsFeed();
  const posts = useMemo(() => feedQ.data?.posts ?? [], [feedQ.data]);
  const failed = feedQ.data?.failed ?? [];
  // Where each question to him stands, read from the WHOLE feed (a filtered one may not hold the
  // newer answer that closed an older question); the same query as the feed when nothing filters it.
  const wholeQ = useThreadsFeed('all', EMPTY_FILTERS);
  const whole = wholeQ.data?.posts ?? posts;
  const questions = useMemo(() => questionStates(whole, answered), [whole, answered]);
  const agentRows = useMemo(() => (list ? threadsByAgent(posts, null, questions).rows : []), [list, posts, questions]);
  // The strip narrows the list to one open channel; a conversation still opens whole.
  const listSel: ChannelSel = channel && !channel.archived ? channel.id : 'all';
  const listRows = useMemo(() => (list && listSel !== 'all' ? threadsByAgent(posts, listSel, questions).rows : agentRows), [list, listSel, posts, agentRows, questions]);
  // The open conversation; kept as last seen when a refresh no longer lists it (never torn away).
  const lastChat = useRef<ThreadsAgentRow | null>(null);
  const chatRow = chatId ? agentRows.find((r) => r.id === chatId) ?? (lastChat.current?.id === chatId ? lastChat.current : null) : null;
  lastChat.current = chatRow;

  // "N posts today" in the details counts the channel's whole feed, whatever the Unread toggle
  // shows (the same query as the feed when the toggle is off, so no second request then).
  const countQ = useThreadsFeed(sel, EMPTY_FILTERS, dialog?.kind === 'details' && !!channel);
  const today = localDay(new Date().toISOString());
  const postsToday = channel ? (countQ.data?.posts ?? []).filter((p) => p.channel === channel.id && localDay(p.at) === today).length : 0;

  // The thread composer's staged chips and draft belong to this window: dropped when it unmounts.
  const bucketsRef = useRef(new Set<string>());
  if (openRef) bucketsRef.current.add(`threads:${openRef}`);
  useEffect(() => () => { for (const id of bucketsRef.current) dropThreadBucket(id); }, []);

  // Esc closes what is on top: a dialog handles its own; then the thread; then the window.
  useEffect(() => {
    if (!shown || phone) return undefined;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || dialog) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('.chat-cmp, input, textarea, [role="menu"], [role="listbox"]')) return;
      if (openRef) { setOpenRef(null); return; }
      onExit();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [shown, phone, dialog, openRef, onExit]);

  const select = (next: ChannelSel) => {
    setSel(next);
    setOpenRef(null);
    setHeld(null);
    if (phone) setStep('feed');
  };
  const open = (ref: string) => {
    setOpenRef(ref);
    if (phone) setStep('thread');
  };
  const back = () => {
    const prev = phoneBack(step);
    if (prev === null && list && chatId) { setChatId(null); return; }
    if (prev === null) { onExit(); return; }
    if (prev === 'feed') setOpenRef(null);
    setStep(prev);
  };
  // A phone tab (owner 12 Dec, Slack's way): a thread comes in over the feed, which stays mounted
  // under it with its scroll, and the home's bar steps away; back, or a finger from the left edge
  // (the chat's own gesture, usePhoneEdgeBack), pulls the feed back and the bar returns.
  const inside = tab && phone && (step === 'thread' || chatRow !== null);
  const listFront = !chatRow && step === 'feed';
  const insideRef = useRef(onInside);
  insideRef.current = onInside;
  useEffect(() => { insideRef.current?.(inside); }, [inside]);
  const feedLayerRef = useRef<HTMLDivElement>(null);
  const chatLayerRef = useRef<HTMLDivElement>(null);
  // The finger from the left edge goes back one screen: the thread to its conversation (the
  // conversation layer stays under it), the conversation to the list.
  usePhoneEdgeBack({ enabled: inside && shown && !(list && chatRow && step === 'thread'), hostRef: feedLayerRef, onBack: back });
  usePhoneEdgeBack({ enabled: !!(list && chatRow && step === 'thread' && shown), hostRef: chatLayerRef, onBack: back });

  const column = (
    <ChannelList summary={summary} failed={unreadQ.isError && !summary} onRetry={retryUnread} sel={sel} onSelect={select}
      onAdd={() => setDialog({ kind: 'create' })} showArchived={showArchived} onToggleArchived={() => setShowArchived((s) => !s)} />
  );
  // A tab's feed stays mounted under a thread: the card stays too, so the way back finds the feed
  // exactly as it was left (no card coming back on top and shifting the list).
  const waiting = phone && (step === 'feed' || tab) ? held?.post ?? pendingYes(posts, questions) : null;
  const answerYes = (post: FeedPost, word: YesWord) => {
    setYesError(null);
    const to = superInstead(post);
    yesSay.mutate({ ref: post.ref, text: t(word === 'yes' ? 'threads.yes.yes' : 'threads.yes.no'), intent: 'job', ...(to ? { mentions: [{ target: to, intent: 'job' as const }] } : {}) }, {
      onSuccess: () => { setAnswered((s) => new Set(s).add(post.ref)); setHeld({ post, word }); },
      onError: (err) => setYesError({ ref: post.ref, text: t(sayErrorKey(err)) }),
    });
  };
  const feed = (
    <section className="th-main" data-testid="threads-main" aria-label={channel ? `# ${channel.name}` : t('threads.all')}>
      {phone ? (
        <>
          <PhoneNavHeader
            back={tab ? null : { count: 0, onBack: back }}
            heading={{ title: t('threads.row'), ...(channel?.archived ? { sub: `# ${channel.name}` } : {}) }}
            state="idle"
            action={(
              <GlassButton icon="bell" label={t('threads.filters.unread')} pressed={filters.unreadOnly}
                className={filters.unreadOnly ? 'th-bell is-on' : 'th-bell'}
                onClick={() => setFilters((f) => ({ ...f, unreadOnly: !f.unreadOnly }))} testId="threads-filter-unread" />
            )}
            labels={{ back: t('threads.back'), search: '', closeSearch: '', info: '' }}
          />
          <div className="th-phonestrip">
            <PhoneStrip items={phoneChannelChips(summary, t('threads.all'))} selected={sel} onSelect={(k) => select(k)}
              label={t('threads.column.label')} onOpenReorder={() => setDialog({ kind: 'create' })}
              reorderLabel={t('threads.addChannel')} reorderIcon="plus" />
          </div>
          {waiting && (
            <NeedsYesCard key={waiting.ref} post={waiting} channels={channels}
              sent={held && held.post.ref === waiting.ref ? held.word : null}
              pending={yesSay.isPending}
              error={yesError && yesError.ref === waiting.ref ? yesError.text : null}
              onAnswer={(word) => answerYes(waiting, word)}
              onOpen={() => open(waiting.ref)}
              onDone={() => setHeld(null)} />
          )}
        </>
      ) : (
        <ChannelHeader channel={channel} onDetails={() => setDialog({ kind: 'details', edit: null })}>
          <FeedFilters value={effective} onChange={setFilters} posts={posts} compact={!!channel} />
        </ChannelHeader>
      )}
      <ThreadsFeed
        key={sel}
        posts={posts}
        channels={channels}
        selectedRef={openRef}
        onOpen={open}
        failed={failed}
        onRetry={retryFeed}
        loading={feedQ.isPending}
        error={feedQ.isError}
        intro={channel ? <ChannelIntro channel={channel} onEdit={() => setDialog({ kind: 'details', edit: 'purpose' })} /> : undefined}
        holdSeen={effective.unreadOnly}
        onSeen={markSeen.mutateAsync}
        watching={feedInFront({ shown, phone, step, openRef, narrow: overlayNarrow || !!panelEdge?.over })}
        viewEpoch={viewEpoch}
        ownsComposer={!phone}
        sentRef={sentRef}
        onComment={(ref, who, at, selected) => { open(ref); quoteIntoThread(ref, who, at, selected); }}
        questions={questions}
        empty={effective.unreadOnly ? t('threads.feed.noUnread') : t('threads.feed.empty')}
        composer={channel?.archived ? undefined : <ChannelComposer key={channel?.id ?? 'all'} channel={channel ? { id: channel.id, name: channel.name } : null} short={phone} project={project} onSent={setSentRef} />}
      />
    </section>
  );
  const thread = openRef ? (
    <ThreadsThreadPanel key={openRef} threadRef={openRef} channels={channels} phone={phone} project={project} width={panelEdge?.width} edge={panelEdge?.edge} over={panelEdge?.over}
      onClose={() => { if (phone) back(); else setOpenRef(null); }} />
  ) : null;

  return (
    <div ref={windowRef} className="threads-window" data-phone={phone ? 'true' : undefined} data-step={phone ? step : undefined} data-tab={tab ? 'true' : undefined} data-testid="threads-window">
      {list ? (
        <>
          <div className="th-layer th-layer--feed" ref={feedLayerRef} data-shown={listFront ? 'true' : 'false'}
            inert={!listFront || undefined} aria-hidden={!listFront || undefined}>
            <PhoneThreadsList rows={listRows} chips={phoneChannelChips(summary, t('threads.all'))} sel={listSel} onSelect={select}
              onAddChannel={() => setDialog({ kind: 'create' })} loading={feedQ.isPending} error={feedQ.isError} failed={failed} onRetry={retryFeed}
              onOpen={(r) => { setChatId(r.id); setStep('feed'); setOpenRef(null); }} now={Date.now()} />
          </div>
          {chatRow && (
            <div className="th-layer th-layer--chat" ref={chatLayerRef} data-shown={step === 'feed' ? 'true' : 'false'}
              inert={step !== 'feed' || undefined} aria-hidden={step !== 'feed' || undefined}>
              <PhoneThreadsChat key={chatRow.id} row={chatRow} channels={channels} onBack={back} onThread={open}
                onSeen={markSeen.mutateAsync} watching={shown && step === 'feed'} questions={questions}
                yes={{
                  post: held?.post ?? pendingYes(chatRow.posts, questions),
                  sent: held ? held.word : null,
                  pending: yesSay.isPending,
                  error: yesError && yesError.ref === (held?.post ?? pendingYes(chatRow.posts, questions))?.ref ? yesError.text : null,
                  onAnswer: answerYes,
                  onDone: () => setHeld(null),
                }} />
            </div>
          )}
          {step === 'thread' && <div className="th-layer th-layer--thread">{thread}</div>}
        </>
      ) : phone ? (
        <>
          {step === 'feed' && feed}
          {step === 'thread' && thread}
        </>
      ) : (
        <>
          {column}
          {feed}
          {thread}
        </>
      )}
      {dialog?.kind === 'create' && (
        <CreateChannelDialog onClose={() => setDialog(null)} onCreated={(id) => { setDialog(null); select(id); }} />
      )}
      {dialog?.kind === 'details' && channel && (
        <ChannelDetailsDialog channel={channel} postsToday={postsToday} initialEdit={dialog.edit} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}
