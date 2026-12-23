import { useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { PhoneNavHeader } from '../phone/glass/PhoneNavHeader';
import { PhoneStrip, type StripItem } from '../phone/glass/PhoneStrip';
import { GlassButton } from '../phone/glass/GlassButton';
import { PhoneAvatar, PhoneChatRow } from '../phone/glass/PhoneChatRow';
import { PgIcon } from '../phone/glass/icons';
import { rowTimeLabel } from '../phone/PhoneChatList';
import { memberPictureUrl, superPictureUrl } from '../phone/phonePictures';
import { memberPictureKey, superPictureKey } from '../phone/keptPictures';
import { queryTokens } from '../sleepy/phoneList';
import { filterRows, type ThreadsAgentRow } from './phoneThreadsModel';

/** A conversation's face: the Chats list's own avatar (the Super = its project's logo, a member
 *  or a run's agent = its photo), so an agent looks the same in Chats, Threads and the widget. */
export function threadsRowAvatar(r: ThreadsAgentRow, size?: number) {
  const logo = r.face.logo;
  const photo = r.face.photo;
  if (r.kind === 'super') {
    return <PhoneAvatar kind="super" initial={r.name} src={superPictureUrl({ logos: logo !== undefined ? { [r.vault]: logo } : {} }, r.vault)} keep={superPictureKey(r.vault)} {...(size ? { size } : {})} />;
  }
  const slug = photo?.slug ?? r.slug ?? '';
  return (
    <PhoneAvatar kind="member" initial={r.name} src={photo ? memberPictureUrl(r.vault, slug, photo.stamp) : null}
      keep={slug ? memberPictureKey(r.vault, slug) : null} {...(size ? { size } : {})} />
  );
}

/**
 * The phone's Threads (threads-sohbet-listesi, D8, D12; mockups 3 and 4): WhatsApp's chats screen.
 * A large title with the Unreads bell, a search over name, project, title and body, the channel strip
 * (All, each open channel, + for a new one), and one row per agent (photo, name · project, time, the newest post in two lines, the unread
 * pill). A post waiting on his yes puts its row on top with the Chats list's waiting word and dot.
 */
export function PhoneThreadsList({ rows, chips, sel, onSelect, onAddChannel, loading, error, failed, onRetry, onOpen, now }: {
  /** The rows of the selected channel (All: every row). */
  rows: readonly ThreadsAgentRow[];
  chips: readonly StripItem[];
  sel: string;
  onSelect(channel: string): void;
  onAddChannel(): void;
  loading: boolean;
  error: boolean;
  failed: readonly string[];
  onRetry(): void;
  onOpen(row: ThreadsAgentRow): void;
  now: number;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const words = queryTokens(query);
  const shown = filterRows(rows, words).filter((r) => !unreadOnly || r.unread > 0 || r.asking);
  return (
    <section className="th-main th-plist" data-testid="threads-list" aria-label={t('threads.row')}>
      <PhoneNavHeader
        back={null}
        heading={{ title: t('threads.row') }}
        state="idle"
        action={(
          <GlassButton icon="bell" label={t('threads.filters.unread')} pressed={unreadOnly}
            className={unreadOnly ? 'th-bell is-on' : 'th-bell'}
            onClick={() => setUnreadOnly((u) => !u)} testId="threads-filter-unread" />
        )}
        labels={{ back: t('threads.back'), search: '', closeSearch: '', info: '' }}
      />
      <div className="th-plist-top">
        <label className="pg-search">
          <PgIcon name="search" size={18} />
          <input type="search" value={query} placeholder={t('threads.list.search')} aria-label={t('threads.list.search')}
            onChange={(e) => setQuery(e.target.value)} enterKeyHint="search" data-testid="threads-list-search" />
        </label>
        <div className="th-phonestrip">
          <PhoneStrip items={chips} selected={sel} onSelect={onSelect} label={t('threads.column.label')}
            onOpenReorder={onAddChannel} reorderLabel={t('threads.addChannel')} reorderIcon="plus" />
        </div>
      </div>
      <div className="pg-list th-plist-rows" data-testid="threads-list-rows">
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
        {loading && rows.length === 0 && [0, 1, 2, 3].map((i) => (
          <div key={i} className="pg-skel-row" aria-hidden="true"><span className="pg-skel-c" /><span className="pg-skel-b"><i /><i /></span></div>
        ))}
        {!loading && !error && shown.length === 0 && (
          <p className="th-empty" data-testid="threads-list-empty">{words.length ? t('phone.search.none') : unreadOnly ? t('threads.feed.noUnread') : t('threads.feed.empty')}</p>
        )}
        {shown.map((r) => (
          <PhoneChatRow
            key={r.id}
            testId={`threads-row-${r.id}`}
            avatar={threadsRowAvatar(r)}
            name={r.name}
            {...(r.kind !== 'super' ? { project: r.vault } : {})}
            time={rowTimeLabel(Date.parse(r.at), now, t('phone.row.yesterday'), locale)}
            line={(
              <span className="th-pline">
                {r.last.file && <span className="th-pline-file" aria-hidden="true"><svg viewBox="0 0 16 16" width={13} height={13} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M4 1.8h5l3 3v9.4H4z" /><path d="M9 1.8v3h3" /></svg></span>}
                {r.last.title && <b>{r.last.title}. </b>}
                {r.last.snippet}
              </span>
            )}
            state={r.asking ? 'asking' : 'idle'}
            {...(r.asking ? { stateWord: t('threads.kind.needs-yes') } : {})}
            unread={r.unread}
            onOpen={() => onOpen(r)}
          />
        ))}
      </div>
    </section>
  );
}
