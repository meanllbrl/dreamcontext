import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createInstanceQueryClient, registerInstanceClient, setInstanceActive } from '../../lib/instanceQueryClient';
import { useChangeFeed } from '../../hooks/useChangeFeed';
import { useI18n } from '../../context/I18nContext';
import { readLayoutPrefs, writeLayoutPrefs } from '../../lib/launcherPrefs';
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
import { PgIcon } from '../phone/glass/icons';
import { usePhoneEdgeBack } from '../phone/usePhoneEdgeBack';
import { useIsNarrowWindow } from '../../hooks/useIsNarrowWindow';
import { PhoneThreadsHome } from './PhoneThreadsHome';
import { PhoneThreadsChat, postText, type RowSubject } from './PhoneThreadsChat';
import type { ThreadRowActions } from './ThreadMessage';
import { writeClipboard } from '../../lib/clipboard';
import { chatHash } from '../../lib/phoneDeepLink';
import { useThreadPanelEdge } from './useThreadPanelEdge';
import { quoteIntoThread } from './threadQuote';
import { unsentClosed, unsentShown, useUnsent, type Unsent } from './threadOutbox';
import { chatOf, globalSlugs, homeModel, placePosts, superInstead, type ThreadsAgentRow, type ThreadsPlace } from './phoneThreadsModel';
import {
  EMPTY_FILTERS, THREAD_OVERLAY_PX, channelDisplay, comesBack, feedInFront, isNewView, localDay, pendingYes, phoneBack, questionStates, phoneChannelChips, sayErrorKey, selectionGone, viewNow,
  type ChannelSel, type FeedFilterState, type FeedPost, type PhoneStep, type ThreadsTarget,
} from './threadsModel';
import '../sleepy/ChatPane.css';
import '../sleepy/chat/composer.css';
import './threads.css';

type Dialog = null | { kind: 'create' } | { kind: 'details'; edit: null | 'name' | 'purpose' };

/**
 * The Threads window (plan threads, W2), the `GlobalTeamInstance` pattern: its own query cache,
 * mounted at its first open and kept; in front while `shown`, every press bumps `nonce` (from
 * another page it comes back to where he left it, pressed again in front it lands on All). Every read goes through the app's `api` client and every write is
 * an owner POST (`hooks/useThreads.ts`), so the owner key rides each `say`, `read` and channel
 * change; without it the server answers 403 `owner_page_only`.
 *
 * Desktop: three columns (drawings 2 and 3): channels, the feed, and the thread on the right.
 * Phone (390 px, telefon A): the feed first, its channels a chip strip on top (the phone home's
 * own `PhoneStrip`), a one-line glass header (44 px back, the Unreads-only bell), posts cut to two
 * lines, the phone chat's box folded to one row until typed in; a thread is the next screen. A
 * needs-yes post waiting on him rides on top as a Yes / No / Open card (C's card). As a tab of the
 * phone's home (`tab`, threads-telefon-slack) it is Slack's phone app: a home, the place he opened
 * from it (a channel, Unreads, All posts, Sent, an agent), and a thread, each a layer over the last. The server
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
  // Where he left Threads before the app closed (a press that names a post wins).
  const [left] = useState(() => (comesBack({ target, wasFront: false }) ? readLayoutPrefs().threadsPlace : null));
  const [sel, setSel] = useState<ChannelSel>(left?.sel ?? 'all');
  const [filters, setFilters] = useState<FeedFilterState>(left?.filters ?? EMPTY_FILTERS);
  // His last message from the channel box: the feed goes to it when it arrives.
  const [sentRef, setSentRef] = useState<string | null>(null);
  const [openRef, setOpenRef] = useState<string | null>(left?.thread ?? null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showArchived, setShowArchived] = useState(left?.archived ?? false);
  const [step, setStep] = useState<PhoneStep>(phone && left?.thread ? 'thread' : 'feed');
  // A phone tab (threads-telefon-slack): Slack's phone home, and the place he opened over it
  // (null: the home). The tablet and the Mac keep their window and select with `sel`.
  const home = phone && tab;
  const [place, setPlace] = useState<ThreadsPlace | null>((home && left?.phone) || null);
  // The thread was opened to answer (a swipe, the menu's Reply): its box takes the focus.
  const [focusBox, setFocusBox] = useState(false);
  // The Yes / No card's answer lives HERE, not in the card: a card unmounted by a thread or a
  // channel never forgets what was sent, and its send's error is never lost. `answered`: posts he
  // answered from the card (hidden before the feed catches up); `held`: the one just answered,
  // kept on the card ("Yes sent") until his OK, so the next waiting post never slides under a tap.
  const yesSay = useThreadSay();
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const [held, setHeld] = useState<{ post: FeedPost; word: YesWord } | null>(null);
  const [yesError, setYesError] = useState<{ ref: string; text: string } | null>(null);

  // A press from another page brings him back to the list, the filter and the thread he
  // left (owner 24 Dec); the scroll places are the feed's and the panel's own (`resumed`).
  // Any other Threads press lands on All, nothing open (the Global team rule, Decision 8). A
  // widget's press (threads-widget T5) then opens its post, or turns Unreads on; a plain press after
  // a widget turned Unreads on turns it off again, so the tab bar opens Threads as before.
  const widgetUnread = useRef(false);
  const opened = useRef(viewNow({ shown: false, nonce: -1 }, { shown, nonce }));
  const pressed = useRef<number | null>(null);
  // The thread he came back to: one that is gone closes by itself, with no error.
  const returnedTo = useRef<string | null>(left?.thread ?? null);
  useLayoutEffect(() => {
    if (pressed.current === nonce) return;
    const wasFront = pressed.current !== null && opened.current.shown;
    pressed.current = nonce;
    setDialog(null);
    const dropWidgetUnread = () => {
      if (!widgetUnread.current) return;
      widgetUnread.current = false;
      setFilters((f) => ({ ...f, unreadOnly: false }));
    };
    if (comesBack({ target, wasFront })) { returnedTo.current = openRef; dropWidgetUnread(); return; }
    setSel('all');
    setHeld(null);
    setPlace(home && target?.kind === 'unread' ? { kind: 'unreads' } : null);
    setFocusBox(false);
    if (target?.kind === 'post') {
      setOpenRef(target.ref);
      setStep(phone ? 'thread' : 'feed');
      return;
    }
    setOpenRef(null);
    setStep('feed');
    if (home) return;
    if (target?.kind === 'unread') {
      widgetUnread.current = true;
      setFilters((f) => ({ ...f, unreadOnly: true }));
    } else dropWidgetUnread();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a press is its nonce; target rides with it
  }, [nonce]);

  const unreadQ = useThreadsUnreadQuery();
  const markSeen = useMarkThreadsSeen();
  const overlayNarrow = useIsNarrowWindow(THREAD_OVERLAY_PX);
  const windowRef = useRef<HTMLDivElement>(null);
  const panelEdge = useThreadPanelEdge(windowRef, !phone && !overlayNarrow);
  // Each opening of Threads (or press on it) is a new view for the feed (its "New" line, the Unreads-only rows
  // held): Threads stays mounted between openings, so the feed is told rather than remounted.
  // Before the paint: the place he left is on screen from the first frame.
  // `visit` counts only the openings that start fresh.
  const [{ epoch: viewEpoch, resumed, visit }, setView] = useState({ epoch: 0, resumed: false, visit: 0 });
  useLayoutEffect(() => {
    if (isNewView(opened.current, { shown, nonce })) {
      // A phone's tab comes forward with no press: an older press's target says nothing about it.
      const back = comesBack({ target: opened.current.nonce === nonce ? null : target, wasFront: opened.current.shown });
      setView((v) => ({ epoch: v.epoch + 1, resumed: back, visit: back ? v.visit : v.visit + 1 }));
    }
    opened.current = viewNow(opened.current, { shown, nonce });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a press is its nonce; target rides with it
  }, [shown, nonce]);
  useEffect(() => {
    writeLayoutPrefs({ threadsPlace: { sel, filters, thread: openRef, archived: showArchived, ...(place ? { phone: place } : {}) } });
  }, [sel, filters, openRef, showArchived, place]);
  const retryUnread = useRetryThreadsUnread();
  const summary = unreadQ.data;
  const channels = useMemo(() => summary?.channels ?? [], [summary]);
  const channel = sel === 'all' ? null : channels.find((c) => c.id === sel) ?? null;
  // A channel that WENT AWAY (it was in a summary this window saw, and is not any more) falls
  // back to All. An id never seen yet is left alone: a channel just created is put in the cache
  // before it is selected (useChannelOp), and a summary still on its way must not undo that.
  // The channel he came back to counts as seen: gone since, it falls back too.
  const seenRef = useRef(new Set<string>(left ? [left.sel, ...(left.phone?.kind === 'channel' ? [left.phone.id] : [])] : []));
  useEffect(() => {
    if (summary && selectionGone(sel, summary.channels, seenRef.current)) setSel('all');
    if (summary && place?.kind === 'channel' && selectionGone(place.id, summary.channels, seenRef.current)) setPlace(null);
    for (const c of channels) seenRef.current.add(c.id);
  }, [sel, place, summary, channels]);

  // In a channel only the toggle shows (drawing 3); Priority, From and Project are All's.
  const effective: FeedFilterState = channel ? { ...EMPTY_FILTERS, unreadOnly: filters.unreadOnly } : filters;
  // The phone tab reads the whole feed (All, no filter): every place is a slice of it.
  const feedQ = useThreadsFeed(home ? 'all' : sel, home ? EMPTY_FILTERS : effective);
  const retryFeed = useRetryThreadsFeed();
  const posts = useMemo(() => feedQ.data?.posts ?? [], [feedQ.data]);
  const failed = feedQ.data?.failed ?? [];
  // Where each question to him stands, read from the WHOLE feed (a filtered one may not hold the
  // newer answer that closed an older question); the same query as the feed when nothing filters it.
  const wholeQ = useThreadsFeed('all', EMPTY_FILTERS);
  const whole = wholeQ.data?.posts ?? posts;
  const questions = useMemo(() => questionStates(whole, answered), [whole, answered]);
  const homeRows = useMemo(() => (home ? homeModel(feedQ.data ? posts : null, summary, questions) : null), [home, feedQ.data, posts, summary, questions]);
  const globals = useMemo(() => globalSlugs(posts), [posts]);
  // The open conversation; kept as last seen when a refresh no longer lists it (never torn away).
  const lastChat = useRef<ThreadsAgentRow | null>(null);
  const chatId = place?.kind === 'agent' ? place.id : null;
  const chatRow = chatId && homeRows
    ? [...homeRows.unreadDms, ...homeRows.dms].find((r) => r.id === chatId) ?? (lastChat.current?.id === chatId ? lastChat.current : null) : null;
  lastChat.current = chatRow;
  // Where he is: the home when the place has nothing to draw (an agent the feed no longer holds).
  const at = place && (place.kind !== 'agent' || chatRow) ? place : null;
  const placeKey = at ? ('id' in at ? `${at.kind}:${at.id}` : at.kind) : '';
  // Unreads keeps what this visit already showed (C2): one visit = one opening of the place.
  const kept = useRef<{ visit: string; refs: Set<string> }>({ visit: '', refs: new Set() });
  const placed = useMemo(() => {
    // Leaving a place ends its visit: the next opening keeps nothing of this one.
    if (!at || at.kind === 'agent') { kept.current = { visit: '', refs: new Set() }; return []; }
    const at1 = `${placeKey}@${visit}`;
    if (kept.current.visit !== at1) kept.current = { visit: at1, refs: new Set() };
    if (at.kind === 'unreads') for (const p of posts) if (p.unread) kept.current.refs.add(p.ref);
    return placePosts(posts, at, kept.current.refs);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `placeKey` is `at`
  }, [posts, placeKey, visit]);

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

  // One Retry for the phone tab: whichever of its two requests failed asks again.
  const retryHome = () => { retryFeed(); if (unreadQ.isError) retryUnread(); };
  // A message that did not go is said wherever he is, unless the box that holds it is in front.
  const unsent = useUnsent();
  const boxPlace = home ? (at?.kind === 'agent' ? `threads-dm:${at.id}` : at && at.kind !== 'unreads' ? `threads-channel:${at.kind === 'channel' ? at.id : 'all'}` : '') : `threads-channel:${sel}`;
  const boxes = [step === 'feed' || !phone ? boxPlace : '', openRef && (step === 'thread' || !phone) ? `threads:${openRef}` : ''];
  // Its box can still be opened: the agent has a row, the channel is there. Until the answers are in, yes.
  const hasBox = (u: Unsent) => {
    if (u.id.startsWith('threads-dm:')) {
      const agent = u.id.slice('threads-dm:'.length);
      return !!home && (!feedQ.data || !homeRows || [...homeRows.unreadDms, ...homeRows.dms].some((r) => r.id === agent));
    }
    if ('ref' in u.place || u.place.channel === null || !summary) return true;
    const { channel: at } = u.place;
    return channels.some((c) => c.id === at && !c.archived);
  };
  const lost = unsent.find((u) => !boxes.includes(u.id) || !hasBox(u));
  useEffect(() => { if (shown) for (const u of unsent) if (boxes.includes(u.id) && hasBox(u)) unsentShown(u.id); });
  const openUnsent = (u: Unsent) => {
    if (u.id.startsWith('threads-dm:')) openPlace({ kind: 'agent', id: u.id.slice('threads-dm:'.length) });
    else if ('ref' in u.place) open(u.place.ref);
    else if (home) openPlace(u.place.channel ? { kind: 'channel', id: u.place.channel } : { kind: 'all' });
    else select(u.place.channel ?? 'all');
  };

  const select = (next: ChannelSel) => {
    setSel(next);
    setOpenRef(null);
    setHeld(null);
    if (phone) setStep('feed');
  };
  const open = (ref: string) => {
    setOpenRef(ref);
    setFocusBox(false);
    if (phone) setStep('thread');
  };
  // Phone tab. A reply and the pencil give a box its focus INSIDE the finger's own event
  // (`flushSync`: the screen is up and the one under it inert before it), or iOS keeps the keyboard down.
  const openToReply = (ref: string) => flushSync(() => { setOpenRef(ref); setFocusBox(true); setStep('thread'); });
  const openPlace = (next: ThreadsPlace) => {
    setPlace(next);
    setStep('feed');
    setOpenRef(null);
    setHeld(null);
  };
  const compose = () => {
    flushSync(() => openPlace({ kind: 'all' }));
    placeLayerRef.current?.querySelector<HTMLTextAreaElement>('.chat-cmp-input')?.focus({ preventScroll: true });
  };
  const actionsOf = (s: RowSubject): ThreadRowActions => {
    const chat = s.author ? chatOf(s.author, s.project, globals) : null;
    // A post with no real agent behind it opens its project's Super: the row says that name.
    const name = chat && chat.slug === null && s.author?.kind !== 'super' ? chat.vault : s.author?.name ?? '';
    return {
      onReply: () => openToReply(s.ref),
      menu: [
        { key: 'reply', label: t('threads.msg.reply'), icon: 'reply', run: () => openToReply(s.ref) },
        { key: 'copy', label: t('threads.msg.copy'), icon: 'copy', run: () => { void writeClipboard(s.text); } },
        ...(chat ? [{ key: 'chat', label: t('threads.msg.chat').replace('{name}', name), icon: 'chats' as const, run: () => { window.location.hash = chatHash(chat.vault, chat.slug); } }] : []),
      ],
    };
  };
  const back = () => {
    const prev = phoneBack(step);
    if (prev === null && home && place) { setPlace(null); return; }
    if (prev === null) { onExit(); return; }
    if (prev === 'feed') setOpenRef(null);
    setStep(prev);
  };
  // A phone tab (owner 12 Dec, Slack's way): a thread comes in over the feed, which stays mounted
  // under it with its scroll, and the home's bar steps away; back, or a finger from the left edge
  // (the chat's own gesture, usePhoneEdgeBack), pulls the feed back and the bar returns.
  // A place (a channel, an agent) keeps the bar.
  const inside = tab && phone && step === 'thread';
  const homeFront = !at && step === 'feed';
  const insideRef = useRef(onInside);
  insideRef.current = onInside;
  useEffect(() => { insideRef.current?.(inside); }, [inside]);
  const homeLayerRef = useRef<HTMLDivElement>(null);
  const placeLayerRef = useRef<HTMLDivElement>(null);
  // The finger from the left edge goes back one screen, pulling back the layer under this one: the
  // place under a thread, else the home.
  const underIsPlace = !!at && step === 'thread';
  usePhoneEdgeBack({ enabled: home && shown && !homeFront && !underIsPlace, hostRef: homeLayerRef, onBack: back });
  usePhoneEdgeBack({ enabled: home && shown && underIsPlace, hostRef: placeLayerRef, onBack: back });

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
        resumed={resumed}
        ownsComposer={!phone}
        sentRef={sentRef}
        onComment={(ref, who, at, selected) => { open(ref); quoteIntoThread(ref, who, at, selected); }}
        questions={questions}
        empty={effective.unreadOnly ? t('threads.feed.noUnread') : t('threads.feed.empty')}
        composer={channel?.archived ? undefined : <ChannelComposer key={channel?.id ?? 'all'} channel={channel ? { id: channel.id, name: channel.name } : null} short={phone} project={project} onSent={setSentRef} />}
      />
    </section>
  );
  const yesCard = home && waiting ? (
    <NeedsYesCard key={waiting.ref} post={waiting} channels={channels}
      sent={held && held.post.ref === waiting.ref ? held.word : null}
      pending={yesSay.isPending}
      error={yesError && yesError.ref === waiting.ref ? yesError.text : null}
      onAnswer={(word) => answerYes(waiting, word)}
      onOpen={() => open(waiting.ref)}
      onDone={() => setHeld(null)} />
  ) : null;
  // The place he opened: an agent's conversation, or the feed itself over its slice of the posts.
  const placeScreen = () => {
    if (!at) return null;
    if (at.kind === 'agent') {
      if (!chatRow) return null;
      const asks = held?.post ?? pendingYes(chatRow.posts, questions);
      return (
        <PhoneThreadsChat key={chatRow.id} row={chatRow} channels={channels} onBack={back} onThread={open}
          onSeen={markSeen.mutateAsync} watching={shown && step === 'feed'} questions={questions} actionsOf={actionsOf}
          yes={{
            post: asks,
            sent: held ? held.word : null,
            pending: yesSay.isPending,
            error: yesError && yesError.ref === asks?.ref ? yesError.text : null,
            onAnswer: answerYes,
            onDone: () => setHeld(null),
          }} />
      );
    }
    const ch = at.kind === 'channel' ? channels.find((c) => c.id === at.id) ?? null : null;
    const head = at.kind === 'channel' ? { title: `# ${ch ? channelDisplay(ch.name) : at.id}`, sub: ch?.purpose || undefined }
      : at.kind === 'unreads' ? { title: t('threads.home.unreads') }
        : at.kind === 'all' ? { title: t('threads.home.allPosts') }
          : { title: t('threads.home.sent'), sub: homeRows?.tiles.onIt ? t('threads.home.onIt').replace('{n}', String(homeRows.tiles.onIt)) : undefined };
    const box = at.kind === 'unreads' || (at.kind === 'channel' && (!ch || ch.archived)) ? null
      : <ChannelComposer key={placeKey} channel={ch ? { id: ch.id, name: ch.name } : null} short project={project} />;
    return (
      <section className="th-main" data-testid="threads-place" data-place={placeKey} aria-label={head.title}>
        <PhoneNavHeader back={{ count: 0, onBack: back }} heading={head} state="idle"
          labels={{ back: t('threads.back'), search: '', closeSearch: '', info: '' }} />
        <ThreadsFeed
          key={placeKey}
          posts={placed}
          channels={channels}
          selectedRef={null}
          onOpen={open}
          failed={failed}
          onRetry={retryHome}
          loading={feedQ.isPending}
          error={feedQ.isError}
          onSeen={markSeen.mutateAsync}
          watching={shown && step === 'feed'}
          viewEpoch={viewEpoch}
          resumed={resumed}
          questions={questions}
          empty={t(at.kind === 'unreads' ? 'threads.feed.noUnread' : at.kind === 'sent' ? 'threads.home.sentEmpty' : 'threads.feed.empty')}
          composer={box}
          actionsOf={(p) => actionsOf({ ref: p.ref, author: p.author, project: p.project, text: postText(p) })}
        />
      </section>
    );
  };
  const thread = openRef ? (
    <ThreadsThreadPanel key={openRef} seed={home ? posts.find((p) => p.ref === openRef) ?? null : null} focusBox={focusBox} threadRef={openRef} channels={channels} phone={phone} project={project} width={panelEdge?.width} edge={panelEdge?.edge} over={panelEdge?.over}
      onGone={openRef === returnedTo.current ? () => { setOpenRef(null); setStep('feed'); } : undefined}
      onClose={() => { if (phone) back(); else setOpenRef(null); }} />
  ) : null;

  // On the phone's home it has its own place under the search; over any other screen it floats.
  const unsentLine = lost ? (
    <div className="th-failed th-unsent" role="alert" data-testid="threads-unsent">
      <div className="th-unsent-tx">
        <span>{t('threads.unsent').replace('{where}', lost.where)}</span>
        {hasBox(lost)
          ? <><span aria-hidden="true">·</span><button type="button" className="th-link" onClick={() => openUnsent(lost)} data-testid="threads-unsent-open">{t('threads.unsent.open')}</button></>
          : lost.text ? <span className="th-unsent-words" data-testid="threads-unsent-words">{lost.text}</span> : null}
      </div>
      <button type="button" className="th-x" aria-label={t('threads.unsent.close')} onClick={() => unsentClosed(lost.id)} data-testid="threads-unsent-close">
        <PgIcon name="close" size={16} />
      </button>
    </div>
  ) : null;
  return (
    <div ref={windowRef} className="threads-window" data-phone={phone ? 'true' : undefined} data-step={phone ? step : undefined} data-tab={tab ? 'true' : undefined} data-testid="threads-window">
      {home && homeRows ? (
        <>
          <div className="th-layer th-layer--home" ref={homeLayerRef} data-shown={homeFront ? 'true' : 'false'}
            inert={!homeFront || undefined} aria-hidden={!homeFront || undefined}>
            <PhoneThreadsHome key={nonce} home={homeRows} posts={posts} channels={channels} card={yesCard} notice={homeFront ? unsentLine : null}
              channelsState={summary ? 'ready' : unreadQ.isError ? 'failed' : 'loading'}
              loading={feedQ.isPending} error={feedQ.isError} failed={failed} onRetry={retryHome}
              onPlace={openPlace} onPost={open} onCompose={compose} onAddChannel={() => setDialog({ kind: 'create' })} />
          </div>
          {at && (
            <div className="th-layer th-layer--place" key={placeKey} ref={placeLayerRef} data-shown={step === 'feed' ? 'true' : 'false'}
              inert={step !== 'feed' || undefined} aria-hidden={step !== 'feed' || undefined}>
              {placeScreen()}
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
      {!(home && homeRows && homeFront) && unsentLine}
      {dialog?.kind === 'create' && (
        <CreateChannelDialog onClose={() => setDialog(null)} onCreated={(id) => { setDialog(null); if (home) openPlace({ kind: 'channel', id }); else select(id); }} />
      )}
      {dialog?.kind === 'details' && channel && (
        <ChannelDetailsDialog channel={channel} postsToday={postsToday} initialEdit={dialog.edit} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}
