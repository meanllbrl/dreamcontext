import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { PhoneNavHeader } from '../phone/glass/PhoneNavHeader';
import { GlassButton } from '../phone/glass/GlassButton';
import { PgIcon } from '../phone/glass/icons';
import { rowTimeLabel } from '../phone/PhoneChatList';
import { highlight, queryTokens } from '../sleepy/phoneList';
import { ThreadFace } from './ThreadMessage';
import { channelDisplay, postChannel, rowAuthor, type ChannelSummary, type FeedPost } from './threadsModel';
import { hitSnippet, matchesWords, searchPosts, snippetOf, type HomeChannel, type HomeDm, type HomeModel, type ThreadsPlace } from './phoneThreadsModel';

type Section = 'asks' | 'unread' | 'channels' | 'dms';
const FOLD_KEY = 'dreamcontext-threads-folded';

function readFolded(): ReadonlySet<Section> {
  try { const v: unknown = JSON.parse(localStorage.getItem(FOLD_KEY) ?? '[]'); return new Set(Array.isArray(v) ? v as Section[] : []); } catch { return new Set(); }
}

/** The text with every query word marked (never innerHTML: a post is data). */
function Marked({ text, words }: { text: string; words: readonly string[] }) {
  return <>{highlight(text, words).map((p, i) => (p.hit ? <mark key={i} className="pg-hit">{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}

const Tile = ({ icon, name, line, hot, onPress, testId }: { icon: 'unread' | 'list' | 'sent'; name: string; line: string; hot?: boolean; onPress(): void; testId: string }) => (
  <button type="button" className={`th-tile${hot ? ' is-hot' : ''}`} onClick={onPress} data-testid={testId}>
    <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {icon === 'unread' && <><path d="M4 6h16M4 12h10M4 18h7" /><circle cx="19" cy="16" r="2.5" fill="currentColor" /></>}
      {icon === 'list' && <path d="M4 6h16M4 12h16M4 18h16" />}
      {icon === 'sent' && <><path d="M4 4.5 20.5 12 4 19.5 7 12z" /><path d="M7 12h6" /></>}
    </svg>
    <span className="th-tile-tx"><b>{name}</b><small>{line}</small></span>
  </button>
);

/**
 * The phone's Threads home (threads-telefon-slack, mockups 1, 5 and 6): Slack's phone home. Search on
 * top, the shortcuts (Unreads, All posts, Sent), a row for every question that waits on his yes (a
 * press opens its post, where it is answered), then Unread DMs,
 * Channels and Direct messages, each one press from its place. One unread post has one badge here
 * (`homeModel`). With words in the search it lists the channels, agents and posts that hold them, and
 * a post opens its own thread. Every state of the feed is drawn: loading, failed, empty, no match.
 */
export function PhoneThreadsHome({ home, posts, channels, channelsState, notice, loading, error, failed, onRetry, onPlace, onPost, onCompose, onAddChannel }: {
  home: HomeModel;
  /** The whole feed, for the search. */
  posts: readonly FeedPost[];
  channels: readonly ChannelSummary[];
  /** The channels' own request: "no channels" and "no match" are said only from an answer. */
  channelsState: 'loading' | 'failed' | 'ready';
  /** The line about a message of his that did not go. */
  notice: ReactNode;
  loading: boolean;
  error: boolean;
  failed: readonly string[];
  onRetry(): void;
  onPlace(place: ThreadsPlace): void;
  onPost(ref: string): void;
  onCompose(): void;
  onAddChannel(): void;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState('');
  // The title gives its place to the field once he is in it; only X brings it back, so a press on a
  // row (which takes the focus away) never moves the rows under the finger.
  const [searching, setSearching] = useState(false);
  const [folded, setFolded] = useState(readFolded);
  const inputRef = useRef<HTMLInputElement>(null);
  const words = useMemo(() => queryTokens(query), [query]);
  const now = Date.now();
  const fold = (s: Section) => setFolded((prev) => {
    const next = new Set(prev);
    if (!next.delete(s)) next.add(s);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...next])); } catch { /* private mode: kept for this visit */ }
    return next;
  });
  const stopSearch = () => { setQuery(''); setSearching(false); inputRef.current?.blur(); };

  const dmRow = (d: HomeDm) => (
    <button key={d.id} type="button" className={`th-hrow${d.badge ? ' is-unread' : ''}`} onClick={() => onPlace({ kind: 'agent', id: d.id })} data-testid={`threads-dm-${d.id}`}>
      <ThreadFace author={{ ...rowAuthor(d.face, d.vault, t), name: d.name, ...(d.kind === 'super' ? { gem: true } : {}) }} size={28} />
      <span className="th-hrow-n"><Marked text={d.name} words={words} />{d.kind !== 'super' && <em>{d.vault}</em>}</span>
      {d.asking && <span className="th-hrow-ask">{t('threads.kind.needs-yes')}</span>}
      {d.badge > 0 && <b className="th-hbadge">{d.badge}</b>}
    </button>
  );
  const channelRow = (c: HomeChannel) => (
    <button key={c.id} type="button" className={`th-hrow${c.unread ? ' is-unread' : ''}`} onClick={() => onPlace({ kind: 'channel', id: c.id })} data-testid={`threads-channel-${c.id}`}>
      <span className="th-hrow-hash" aria-hidden="true">#</span>
      <span className="th-hrow-n"><Marked text={c.name} words={words} /></span>
      {c.unread > 0 && <b className="th-hbadge">{c.unread}</b>}
    </button>
  );
  const askRow = (p: FeedPost) => {
    const c = postChannel(p, channels);
    const author = rowAuthor(p.author, p.project, t);
    return (
      <button key={p.ref} type="button" className="th-ask" onClick={() => onPost(p.ref)} data-testid="threads-ask">
        <ThreadFace author={author} />
        <span className="th-ask-t">
          <span className="th-ask-w"><b>{author.name}</b><span>{c ? `#${channelDisplay(c.name)}` : p.project}</span><time>· {rowTimeLabel(Date.parse(p.at), now, t('phone.row.yesterday'), locale)}</time></span>
          <span className="th-ask-q">{p.title.trim() || snippetOf(p).snippet}</span>
        </span>
        <i className="th-ask-o" aria-hidden="true" />
      </button>
    );
  };
  const section = (key: Section, name: ReactNode, rows: ReactNode, add?: ReactNode) => (
    <section className="th-hsec" data-testid={`threads-section-${key}`}>
      <div className="th-hsec-h">
        <button type="button" className="th-hsec-b" aria-expanded={!folded.has(key)} onClick={() => fold(key)}>
          {name}<PgIcon name={folded.has(key) ? 'forward' : 'down'} size={16} />
        </button>
        {add}
      </div>
      {!folded.has(key) && rows}
    </section>
  );

  const channelsFailed = channelsState === 'failed' ? (
    <p className="th-chempty th-chempty--error" role="alert" data-testid="threads-channels-failed">
      {t('threads.column.failed')}{' · '}<button type="button" className="th-link" onClick={onRetry} data-testid="threads-channels-retry">{t('threads.retry')}</button>
    </p>
  ) : null;
  const results = () => {
    const chans = home.channels.filter((c) => matchesWords(`#${c.name}`, words));
    const agents = [...home.unreadDms, ...home.dms].filter((d) => matchesWords(`${d.name} ${d.vault}`, words));
    const found = searchPosts(posts, words, channels);
    if (!chans.length && !agents.length && !found.length) {
      return loading || error || channelsState !== 'ready' ? channelsFailed : <p className="th-empty" data-testid="threads-search-none">{t('threads.home.noMatch')}</p>;
    }
    return (
      <div data-testid="threads-search-results">
        {chans.map(channelRow)}
        {agents.map(dmRow)}
        {channelsFailed}
        {found.length > 0 && (
          <div className="th-rcount" data-testid="threads-search-count">{t(found.length === 1 ? 'threads.home.postsOne' : 'threads.home.postsMany').replace('{n}', String(found.length))}</div>
        )}
        {found.map((p) => {
          const c = postChannel(p, channels);
          const author = rowAuthor(p.author, p.project, t);
          return (
            <button key={p.ref} type="button" className="th-msg th-result" onClick={() => onPost(p.ref)} data-testid="threads-result">
              <ThreadFace author={author} />
              <span className="th-mb">
                <span className="th-who">
                  <b><Marked text={author.name} words={words} /></b>
                  <span className="th-time">{c ? `#${channelDisplay(c.name)} · ` : ''}{rowTimeLabel(Date.parse(p.at), now, t('phone.row.yesterday'), locale)}</span>
                </span>
                {!p.titleInBody && p.title && <span className="th-title"><Marked text={p.title} words={words} /></span>}
                <span className="th-result-b"><Marked text={hitSnippet(p, words)} words={words} /></span>
              </span>
            </button>
          );
        })}
      </div>
    );
  };

  const nothing = !loading && !error && posts.length === 0;
  return (
    <section className="th-main th-home" data-testid="threads-home" aria-label={t('threads.row')}>
      {!searching && (
        <PhoneNavHeader
          back={null}
          heading={{ title: t('threads.row') }}
          state="idle"
          action={<GlassButton icon="compose" label={t('threads.home.compose')} onClick={onCompose} testId="threads-compose" />}
          labels={{ back: t('threads.back'), search: '', closeSearch: '', info: '' }}
        />
      )}
      <div className="th-home-search" data-searching={searching ? 'true' : undefined}>
        <label className="pg-search">
          <PgIcon name="search" size={20} />
          <input ref={inputRef} type="search" value={query} placeholder={t('threads.home.search')} aria-label={t('threads.home.search')}
            onFocus={() => setSearching(true)} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} enterKeyHint="search" data-testid="threads-search" />
        </label>
        {searching && <GlassButton icon="close" label={t('phone.search.clear')} onClick={stopSearch} testId="threads-search-close" />}
      </div>
      {notice}
      <div className="th-home-body" data-testid="threads-home-body">
        {error && (
          <div className="th-failed" role="alert" data-testid="threads-feed-error">
            <span>{t('threads.feed.failed')}</span><span aria-hidden="true">·</span>
            <button type="button" className="th-link" onClick={onRetry} data-testid="threads-feed-error-retry">{t('threads.retry')}</button>
          </div>
        )}
        {failed.map((v) => (
          <div key={v} className="th-failed" role="status" data-testid="threads-failed">
            <span>{t('threads.failed').replace('{project}', v)}</span><span aria-hidden="true">·</span>
            <button type="button" className="th-link" onClick={onRetry} data-testid="threads-failed-retry">{t('threads.retry')}</button>
          </div>
        ))}
        {words.length > 0 ? results() : (
          <>
            <div className="th-tiles">
              <Tile icon="unread" name={t('threads.home.unreads')} hot={!!home.tiles.unread} onPress={() => onPlace({ kind: 'unreads' })} testId="threads-tile-unreads"
                line={home.tiles.unread === null ? '' : home.tiles.unread > 0 ? t('threads.home.unreadsNew').replace('{n}', String(home.tiles.unread)) : t('threads.home.allRead')} />
              <Tile icon="list" name={t('threads.home.allPosts')} onPress={() => onPlace({ kind: 'all' })} testId="threads-tile-all"
                line={home.tiles.today === null ? '' : t('threads.home.today').replace('{n}', String(home.tiles.today))} />
              <Tile icon="sent" name={t('threads.home.sent')} onPress={() => onPlace({ kind: 'sent' })} testId="threads-tile-sent"
                line={home.tiles.onIt === null ? '' : t('threads.home.onIt').replace('{n}', String(home.tiles.onIt))} />
            </div>
            {home.asks.length > 0 && section('asks', <span>{t('threads.kind.needs-yes')}<b className="th-hsec-n">{home.asks.length}</b></span>, home.asks.map(askRow))}
            {home.unreadDms.length > 0 && section('unread', t('threads.home.unreadDms'), home.unreadDms.map(dmRow))}
            {section('channels', t('threads.channels'), home.channels.length
              ? home.channels.map(channelRow)
              : channelsState === 'ready' ? <p className="th-chempty" data-testid="threads-channels-empty">{t('threads.column.empty')}</p> : channelsFailed,
            <button type="button" className="th-hsec-add" aria-label={t('threads.addChannel')} onClick={onAddChannel} data-testid="threads-add-channel"><PgIcon name="plus" size={22} /></button>)}
            {(loading || home.dms.length > 0) && section('dms', t('threads.home.dms'), loading && home.dms.length === 0
              ? [0, 1, 2, 3].map((i) => <div key={i} className="pg-skel-row" aria-hidden="true" data-testid="threads-skeleton"><span className="pg-skel-c" /><span className="pg-skel-b"><i /><i /></span></div>)
              : home.dms.map(dmRow))}
            {nothing && <p className="th-empty" data-testid="threads-home-empty">{t('threads.feed.empty')}</p>}
          </>
        )}
      </div>
    </section>
  );
}
