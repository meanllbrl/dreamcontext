import { useMemo, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { PhoneNavHeader } from '../phone/glass/PhoneNavHeader';
import { PhoneStrip } from '../phone/glass/PhoneStrip';
import { GlassButton } from '../phone/glass/GlassButton';
import { PhoneAvatar, PhoneChatRow } from '../phone/glass/PhoneChatRow';
import { PgIcon } from '../phone/glass/icons';
import { rowTimeLabel } from '../phone/PhoneChatList';
import { memberPictureUrl, superPictureUrl } from '../phone/phonePictures';
import { memberPictureKey, superPictureKey } from '../phone/keptPictures';
import { queryTokens } from '../sleepy/phoneList';
import { filterRows, type ThreadsAgentRow } from './phoneThreadsModel';

const ALL = 'all';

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
 * A large title with the Unreads bell, a search over name, title and body, the project strip, and
 * one row per agent (photo, name · project on All, time, the newest post in two lines, the unread
 * pill). A post waiting on his yes puts its row on top with the Chats list's waiting word and dot.
 */
export function PhoneThreadsList({ rows, loading, error, failed, onRetry, onOpen, now }: {
  rows: readonly ThreadsAgentRow[];
  loading: boolean;
  error: boolean;
  failed: readonly string[];
  onRetry(): void;
  onOpen(row: ThreadsAgentRow): void;
  now: number;
}) {
  const { t, locale } = useI18n();
  const [project, setProject] = useState<string>(ALL);
  const [query, setQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const projects = useMemo(() => {
    const unread = new Map<string, number>();
    for (const r of rows) unread.set(r.vault, (unread.get(r.vault) ?? 0) + r.unread);
    return [...unread.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [rows]);
  const allUnread = rows.reduce((s, r) => s + r.unread, 0);
  const sel = project === ALL || projects.some(([p]) => p === project) ? project : ALL;
  const words = queryTokens(query);
  const shown = filterRows(rows, sel === ALL ? null : sel, words).filter((r) => !unreadOnly || r.unread > 0 || r.asking);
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
        {projects.length > 1 && (
          <div className="th-phonestrip">
            <PhoneStrip label={t('phone.strip.label')} selected={sel} onSelect={setProject}
              items={[{ key: ALL, label: t('threads.all'), ...(allUnread > 0 ? { count: allUnread } : {}) }, ...projects.map(([p, n]) => ({ key: p, label: p, ...(n > 0 ? { count: n } : {}) }))]} />
          </div>
        )}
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
            {...(sel === ALL && r.kind !== 'super' ? { project: r.vault } : {})}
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
