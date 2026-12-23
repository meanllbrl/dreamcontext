import type { ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import type { LiveChatsWire } from '../handsfree/macContract';
import { highlight, queryTokens } from '../sleepy/phoneList';
import { phoneRowMark, phoneRowNote, phoneRowTitle, type PhoneRow } from '../sleepy/phoneHome';
import { PhoneAvatar, PhoneChatRow } from './glass/PhoneChatRow';
import { memberPictureUrl, superPictureUrl } from './phonePictures';
import { memberPictureKey, superPictureKey } from './keptPictures';
import { messageLine } from '../../../../src/lib/message-preview.js';

/** One past chat the header search found ("Earlier chats", D11). */
export interface EarlierHit { id: string; vault: string; title: string; preview: string; updatedAt: number }

export interface EarlierState {
  loading: boolean;
  hits: readonly EarlierHit[];
  /** Projects whose search failed: one quiet line each. */
  failed: readonly string[];
}

/**
 * The row's time (pwa-01 `chat-row`): HH:MM today, the word for yesterday, a short weekday this
 * week, else the day and month. Pure, the clock passed in (tested without a browser).
 */
export function rowTimeLabel(ts: number | null, now: number, yesterday: string, locale = 'en'): string {
  if (typeof ts !== 'number' || !(ts > 0)) return '';
  const d = new Date(ts);
  const n = new Date(now);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 86_400_000);
  if (diff <= 0) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (diff === 1) return yesterday;
  try {
    if (diff < 7) return d.toLocaleDateString(locale, { weekday: 'short' });
    return d.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  } catch {
    return `${d.getDate()}.${d.getMonth() + 1}`;
  }
}

/** The text with every query word marked (the phone list's own highlight, never innerHTML). */
function Marked({ text, words }: { text: string; words: readonly string[] }) {
  if (!words.length) return <>{text}</>;
  return <>{highlight(text, words).map((p, i) => (p.hit ? <mark key={i} className="pg-hit">{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}

/** A row's picture: the list draws it, and the tapped chat's header draws the same one while it
 *  lands (PhoneChatOpening), so the face never changes between the two. */
export function rowAvatar(r: PhoneRow, title: string, logos?: Record<string, number>, size?: number): ReactNode {
  return (
    <PhoneAvatar
      kind={r.kind === 'super' ? 'super' : r.kind === 'member' ? 'member' : 'chat'}
      initial={title}
      src={r.kind === 'super' ? superPictureUrl({ logos }, r.vault) : r.kind === 'member' ? memberPictureUrl(r.vault, r.slug, r.photo) : null}
      keep={r.kind === 'super' ? superPictureKey(r.vault) : r.kind === 'member' ? memberPictureKey(r.vault, r.slug) : null}
      {...(size ? { size } : {})}
    />
  );
}

/**
 * The phone's chat list (pwa-02 `all-chats`, pwa-03 `project-tab`): the rows newest first, each a
 * `PhoneChatRow`; a project name beside the title only on All. Loading = skeleton rows of the
 * real height; empty only after an answered, empty read (an error is never drawn as empty). While
 * searching, "Earlier chats" lists past chats under the hits.
 */
export function PhoneChatList({
  rows, live, logos, showProject, loading, query, earlier, now, opening, onOpen, onClose, onOpenSession,
}: {
  rows: readonly PhoneRow[];
  /** The Mac's live read, for a row with no words (`phoneRowNote`). */
  live?: Pick<LiveChatsWire, 'chats' | 'tails'>;
  /** Each project's logo stamp (the Super rows' pictures). */
  logos?: Record<string, number>;
  showProject: boolean;
  loading: boolean;
  query: string;
  earlier?: EarlierState | null;
  now: number;
  /** The row just tapped, marked until its chat is on screen. */
  opening?: string | null;
  onOpen: (row: PhoneRow) => void;
  onClose: (row: PhoneRow) => void;
  onOpenSession: (vault: string, id: string) => void;
}) {
  const { t, locale } = useI18n();
  const words = queryTokens(query);
  const searching = words.length > 0;
  const untitled = t('phone.row.untitled');
  // A project's main agent is named by its project: its row never adds the project beside it.
  if (loading && !rows.length && !searching) {
    return (
      <div className="pg-list" data-testid="pg-list-loading" aria-busy="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="pg-skel-row" aria-hidden="true"><span className="pg-skel-c" /><span className="pg-skel-b"><i /><i /></span></div>
        ))}
      </div>
    );
  }
  if (!rows.length && !searching) {
    return (
      <div className="pg-list pg-list--empty" data-testid="pg-list-empty">
        <div className="pg-empty">
          <b>{t('phone.empty.title')}</b>
          <p>{t('phone.empty.body')}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="pg-list" data-testid="pg-list">
      {rows.map((r) => {
        const title = phoneRowTitle(r, untitled);
        const { state, unread } = phoneRowMark(r);
        const tab = r.kind === 'open' && r.row.kind === 'tab';
        const note = phoneRowNote(r, live);
        return (
          <PhoneChatRow
            key={r.key}
            testId={`pg-row-${r.key}`}
            avatar={rowAvatar(r, title, logos)}
            name={<Marked text={title} words={words} />}
            {...(showProject && r.kind !== 'super' ? { project: r.vault } : {})}
            time={rowTimeLabel(r.updatedAt, now, t('phone.row.yesterday'), locale)}
            line={note === 'none' ? <span className="pg-chat-row-none">{t('phone.row.none')}</span>
              : note ? t(note === 'run-finished' ? 'phone.row.runFinished' : 'phone.row.runFailed')
                : <Marked text={messageLine(r.line, 300)} words={words} />}
            state={state}
            stateWord={state === 'asking' ? t('phone.row.asking') : state === 'working' ? t('phone.row.working') : undefined}
            unread={unread}
            highlight={opening === r.key}
            onOpen={() => onOpen(r)}
            {...(tab ? { onClose: () => onClose(r), closeLabel: t('phone.row.close') } : {})}
          />
        );
      })}
      {searching && !rows.length ? <p className="pg-list-note" data-testid="pg-search-none">{t('phone.search.none')}</p> : null}
      {searching && earlier ? (
        <section className="pg-earlier" data-testid="pg-earlier">
          <h3 className="pg-section-h">{t('phone.search.earlier')}</h3>
          {earlier.hits.map((h) => (
            <PhoneChatRow
              key={`${h.vault}:${h.id}`}
              testId={`pg-earlier-${h.id}`}
              avatar={<PhoneAvatar kind="chat" />}
              name={<Marked text={h.title.trim() || untitled} words={words} />}
              project={h.vault}
              time={rowTimeLabel(h.updatedAt, now, t('phone.row.yesterday'), locale)}
              line={<Marked text={h.preview} words={words} />}
              state="idle"
              onOpen={() => onOpenSession(h.vault, h.id)}
            />
          ))}
          {earlier.loading ? <div className="pg-skel-row" aria-hidden="true"><span className="pg-skel-c" /><span className="pg-skel-b"><i /><i /></span></div> : null}
          {earlier.failed.map((v) => (
            <p key={v} className="pg-list-note" data-testid="pg-earlier-failed">{t('phone.search.failed').replace('{project}', () => v)}</p>
          ))}
        </section>
      ) : null}
    </div>
  );
}
