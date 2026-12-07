import { useEffect, useMemo, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createInstanceQueryClient, registerInstanceClient, setInstanceActive } from '../../lib/instanceQueryClient';
import { useI18n } from '../../context/I18nContext';
import { useRetryThreadsFeed, useRetryThreadsUnread, useThreadsFeed, useThreadsUnreadQuery } from '../../hooks/useThreads';
import { ThreadsFeed } from './ThreadsFeed';
import { ThreadsThreadPanel } from './ThreadPanel';
import { ChannelComposer } from './ChannelComposer';
import { dropThreadBucket } from '../agents/agentsChannelHost';
import { ThreadsBell } from '../layout/newshell/ThreadsRow';
import { ChannelList } from './ChannelList';
import { ChannelHeader, ChannelIntro } from './ChannelHeader';
import { ChannelDetailsDialog, CreateChannelDialog } from './ChannelDialog';
import { FeedFilters } from './FeedFilters';
import { EMPTY_FILTERS, localDay, phoneBack, selectionGone, type ChannelSel, type FeedFilterState, type PhoneStep } from './threadsModel';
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
 * Phone (390 px): one column at a time, channels, then a feed, then a thread, each with a back
 * button; the server answers the phone view, so a phone only ever sees exposed projects.
 */
export function ThreadsInstance({ shown, nonce, onExit, phone = false }: {
  shown: boolean;
  nonce: number;
  /** The window's way back (the phone's back from the channel list, Esc with nothing open). */
  onExit(): void;
  phone?: boolean;
}) {
  const clientRef = useRef<QueryClient | null>(null);
  if (clientRef.current === null) clientRef.current = createInstanceQueryClient();
  const queryClient = clientRef.current;
  useEffect(() => registerInstanceClient(queryClient), [queryClient]);
  useEffect(() => { setInstanceActive(queryClient, shown); }, [queryClient, shown]);

  return (
    <div className={`project-instance threads-instance${phone ? ' threads-instance--phone' : ''}`} data-instance="threads"
      data-shell="new" data-active={shown ? 'true' : undefined} hidden={!shown} inert={!shown} data-testid="threads-instance">
      <QueryClientProvider client={queryClient}>
        <ThreadsWindow shown={shown} nonce={nonce} onExit={onExit} phone={phone} />
      </QueryClientProvider>
    </div>
  );
}

function ThreadsWindow({ shown, nonce, onExit, phone }: { shown: boolean; nonce: number; onExit(): void; phone: boolean }) {
  const { t } = useI18n();
  const [sel, setSel] = useState<ChannelSel>('all');
  const [filters, setFilters] = useState<FeedFilterState>(EMPTY_FILTERS);
  const [openRef, setOpenRef] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [step, setStep] = useState<PhoneStep>('channels');

  // Every Threads press lands on All again, nothing open (the Global team rule, Decision 8).
  useEffect(() => {
    setSel('all');
    setOpenRef(null);
    setDialog(null);
    setStep('channels');
  }, [nonce]);

  const unreadQ = useThreadsUnreadQuery();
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
  const feedQ = useThreadsFeed(sel, effective);
  const retryFeed = useRetryThreadsFeed();
  const posts = feedQ.data?.posts ?? [];
  const failed = feedQ.data?.failed ?? [];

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
    if (phone) setStep('feed');
  };
  const open = (ref: string) => {
    setOpenRef(ref);
    if (phone) setStep('thread');
  };
  const back = () => {
    const prev = phoneBack(step);
    if (prev === null) { onExit(); return; }
    if (prev === 'feed') setOpenRef(null);
    setStep(prev);
  };

  const column = (
    <ChannelList summary={summary} failed={unreadQ.isError && !summary} onRetry={retryUnread} sel={sel} onSelect={select}
      onAdd={() => setDialog({ kind: 'create' })} showArchived={showArchived} onToggleArchived={() => setShowArchived((s) => !s)} />
  );
  const feed = (
    <section className="th-main" data-testid="threads-main" aria-label={channel ? `# ${channel.name}` : t('threads.all')}>
      {phone && (
        <div className="th-phonebar">
          <button type="button" className="th-back" onClick={back} aria-label={t('threads.back')} data-testid="threads-feed-back">‹</button>
        </div>
      )}
      <ChannelHeader channel={channel} onDetails={() => setDialog({ kind: 'details', edit: null })}>
        <FeedFilters value={effective} onChange={setFilters} posts={posts} compact={!!channel || phone} />
      </ChannelHeader>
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
        empty={effective.unreadOnly ? t('threads.feed.noUnread') : t('threads.feed.empty')}
        composer={channel?.archived ? undefined : <ChannelComposer key={channel?.id ?? 'all'} channel={channel ? { id: channel.id, name: channel.name } : null} />}
      />
    </section>
  );
  const thread = openRef ? (
    <ThreadsThreadPanel key={openRef} threadRef={openRef} channels={channels} phone={phone}
      onClose={() => { if (phone) back(); else setOpenRef(null); }} />
  ) : null;

  return (
    <div className="threads-window" data-phone={phone ? 'true' : undefined} data-step={phone ? step : undefined} data-testid="threads-window">
      {phone ? (
        <>
          {step === 'channels' && (
            <div className="th-phonecol">
              <div className="th-phonebar">
                <button type="button" className="th-back" onClick={back} aria-label={t('threads.back')} data-testid="threads-exit">‹</button>
                <span className="th-phonetitle"><ThreadsBell />{t('threads.row')}</span>
              </div>
              {column}
            </div>
          )}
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
