import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { PhoneSheet, PhoneSheetClose } from '../sleepy/super/PhoneSheet';
import { sharedOf, type SharedItemInput, type SharedLists } from './sharedModel';

/**
 * The phone chat's info sheet (plan pwa-liquid-glass D14, D24): opened by the identity capsule of
 * the glass header. Model (the composer's own model menu, its trigger hidden on the phone), the
 * checkout as a read-only line, and Shared: what this chat's loaded transcript holds, as Media,
 * Files, Voice and Links. Mounted by the chat pane, which holds the session, its items and its
 * checkout; the header in AgentSurface reaches it by one window event per pane action.
 */

/** The header's state word for a tab's status kind (`agentStatus.ts`). */
export function PHONE_CHAT_STATE(kind: string | undefined): 'working' | 'asking' | 'idle' {
  return kind === 'working' ? 'working' : kind === 'asking' ? 'asking' : 'idle';
}

const FIND_EVENT = 'dc-phone-chat-find';
const INFO_EVENT = 'dc-phone-chat-info';
const MODEL_EVENT = 'dc-phone-composer-model';
const SUPER_EVENT = 'dc-phone-super-door';

/** Who the chat is, as the header draws it (the pane does not know its tab's title). */
export interface PhoneChatIdentity { title: string; avatar: 'super' | 'member' | 'chat'; initial: string; picture?: string | null; keep?: string | null }

function fire(name: string, sessionId: string, identity?: PhoneChatIdentity): void {
  if (typeof window === 'undefined' || !sessionId) return;
  window.dispatchEvent(new CustomEvent(name, { detail: { sessionId, ...(identity ? { identity } : {}) } }));
}

/** The header's search: the pane holding `sessionId` opens its find bar (the Mac's ⌘F bar). */
export function openChatFind(sessionId: string): void { fire(FIND_EVENT, sessionId); }
/** The header's identity capsule: the pane holding `sessionId` opens its info sheet. */
export function openChatInfo(sessionId: string, identity: PhoneChatIdentity): void { fire(INFO_EVENT, sessionId, identity); }
/** The info sheet's Model row: the composer of the chat `claudeId` opens its model menu. */
export function openComposerModel(sessionId: string): void { fire(MODEL_EVENT, sessionId); }

/** The header's Agenda button (owner 2026-12-07, direction A): the Super pane `sessionId` opens its
 *  Agenda | Stage sheet. */
export function openSuperDoor(sessionId: string): void { fire(SUPER_EVENT, sessionId); }

// What waits on him in a Super pane, for the header's button: the pane publishes, the header reads.
// `null` = the pane is not a Super on the phone, so the header draws no button.
const superDoors = new Map<string, number>();
const superDoorSubs = new Set<() => void>();
/** The Super pane `sessionId` says how many lines wait on him (`null`: it has no door). */
export function publishSuperDoor(sessionId: string, waiting: number | null): void {
  if (!sessionId) return;
  if ((superDoors.get(sessionId) ?? null) === waiting) return;
  if (waiting === null) superDoors.delete(sessionId); else superDoors.set(sessionId, waiting);
  for (const fn of superDoorSubs) fn();
}
/** What waits in the Super pane `sessionId`, or `null` when it has no door. */
export function superDoorOf(sessionId: string | null | undefined): number | null {
  return sessionId ? superDoors.get(sessionId) ?? null : null;
}
/** Run `fn` whenever a pane publishes; returns the unsubscribe. */
export function onSuperDoor(fn: () => void): () => void {
  superDoorSubs.add(fn);
  return () => { superDoorSubs.delete(fn); };
}
/** The header: what waits in the Super pane `sessionId`, or `null` when it has no door. */
export function useSuperDoor(sessionId: string | null | undefined): number | null {
  return useSyncExternalStore(onSuperDoor, () => superDoorOf(sessionId), () => null);
}

/** Run `cb` when the named pane action is fired for `sessionId`. */
export function usePhonePaneEvent(kind: 'find' | 'info' | 'model' | 'super', sessionId: string, cb: (identity?: PhoneChatIdentity) => void): void {
  const cbRef = useRef(cb);
  cbRef.current = cb;
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const name = kind === 'find' ? FIND_EVENT : kind === 'info' ? INFO_EVENT : kind === 'super' ? SUPER_EVENT : MODEL_EVENT;
    const on = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId?: string; identity?: PhoneChatIdentity }>).detail;
      if (detail?.sessionId && detail.sessionId === sessionId) cbRef.current(detail.identity);
    };
    window.addEventListener(name, on);
    return () => window.removeEventListener(name, on);
  }, [kind, sessionId]);
}

type SharedTab = keyof SharedLists;
const TABS: SharedTab[] = ['media', 'files', 'voice', 'links'];

function baseName(v: string): string {
  const clean = v.replace(/[?#].*$/, '');
  const i = clean.lastIndexOf('/');
  return i >= 0 && i < clean.length - 1 ? clean.slice(i + 1) : clean;
}

export function PhoneChatInfo({ title, avatar, modelLabel, onModel, branch, items, onClose, onShow, onLink }: {
  title: string;
  avatar: ReactNode;
  /** The chat's model as the composer names it; absent when this chat has no model to pick. */
  modelLabel?: string;
  onModel?: () => void;
  /** The checkout line (the Mac's checkout chip), or null when the chat has none. */
  branch: ReactNode | null;
  items: readonly SharedItemInput[];
  onClose: () => void;
  /** A Media, File or Voice entry: back to its message in the thread. */
  onShow: (itemId: string) => void;
  /** A link: opened as the thread opens it. */
  onLink: (url: string) => void;
}) {
  const { t } = useI18n();
  const [view, setView] = useState<'info' | 'shared'>('info');
  const [tab, setTab] = useState<SharedTab>('media');
  const shared = useMemo(() => sharedOf(items), [items]);
  const count = shared.media.length + shared.files.length + shared.voice.length + shared.links.length;
  const list = shared[tab];

  return (
    <PhoneSheet
      testId="pg-chat-info"
      className="pg-info-sheet"
      label={view === 'info' ? t('phone.info.title') : t('phone.info.shared')}
      focusKey={view}
      onClose={onClose}
      handle={(
        <div className="phone-agenda-head">
          {view === 'shared' ? (
            <button type="button" className="phone-agenda-close phone-job-back" aria-label={t('phone.nav.back')} onClick={() => setView('info')} data-testid="pg-info-back">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
            </button>
          ) : null}
          <div className="phone-agenda-titles"><h2 className="phone-agenda-title">{view === 'info' ? t('phone.info.title') : t('phone.info.shared')}</h2></div>
          <PhoneSheetClose testId="pg-info-close" label={t('phone.present.close')} onClick={onClose} />
        </div>
      )}
    >
      {view === 'info' ? (
        <div className="pg-info-body">
          <div className="pg-info-id">
            {avatar}
            <b>{title}</b>
          </div>
          <div className="pg-info-list">
            {onModel ? (
              <button type="button" className="pg-info-row" onClick={() => { onClose(); onModel(); }} data-testid="pg-info-model">
                <span className="pg-info-row-l">{t('phone.info.model')}</span>
                <span className="pg-info-row-v">{modelLabel ?? ''}</span>
                <i className="pg-info-chev" aria-hidden="true" />
              </button>
            ) : null}
            <div className="pg-info-row pg-info-row--static" data-testid="pg-info-branch">
              <span className="pg-info-row-l">{t('phone.info.branch')}</span>
              <span className="pg-info-row-v">{branch ?? t('phone.info.noBranch')}</span>
            </div>
            <button type="button" className="pg-info-row" onClick={() => setView('shared')} data-testid="pg-info-shared">
              <span className="pg-info-row-l">{t('phone.info.shared')}</span>
              <span className="pg-info-row-v">{count > 0 ? String(count) : ''}</span>
              <i className="pg-info-chev" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : (
        <div className="pg-info-body" data-testid="pg-shared">
          <span className="pg-seg pg-shared-seg" role="tablist" aria-label={t('phone.info.shared')}>
            {TABS.map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={`pg-seg-b${tab === k ? ' pg-seg-b--on' : ''}`} onClick={() => setTab(k)} data-testid={`pg-shared-${k}`}>
                {t(`phone.shared.${k}`)}
              </button>
            ))}
          </span>
          {list.length === 0 ? (
            <p className="pg-shared-empty">{t('phone.shared.empty')}</p>
          ) : (
            <ul className="pg-shared-list">
              {list.map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    className="pg-shared-row"
                    onClick={() => { if (tab === 'links') onLink(e.value); else { onClose(); onShow(e.itemId); } }}
                  >
                    <b>{tab === 'links' ? e.value.replace(/^https?:\/\//, '') : tab === 'voice' ? e.value : baseName(e.value)}</b>
                    {tab === 'files' || tab === 'media' ? <small>{e.value}</small> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </PhoneSheet>
  );
}
