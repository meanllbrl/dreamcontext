import { useRef, useState, type RefObject } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useAgentSync, useOwnerInbox } from '../../hooks/useAgents';
import { AgentAvatar } from '../agents/AgentAvatar';
import { MemberMark } from '../layout/newshell/TeamSection';
import { useStageMenu } from '../sleepy/super/useStageMenu';
import { TeamSyncStrip } from './TeamSyncStrip';
import { useCanMakeGlobal } from './canMakeGlobal';
import { rosterTime } from './teamModel';
import type { WindowGroups, WindowMember } from './teamWindowModel';

/**
 * The Team list (plan ekip-penceresi-v2, C1): Telegram's chat list, docked at the left of the
 * chat. Search and ⋯ on top; "<project> N +", its members; "Global team N +" with "In this
 * project too" and its members. A row: face, name, time at the right, the last line under it and
 * the drawer's own mark (so the marks add up to the Team row's). The brain sync shows in the
 * foot only when a row there waits on his action; the rest is behind ⋯ ("Brain sync").
 */
export function TeamListColumn({
  scope, project, groups, query, onQuery, selected, newOn, orgOn, unsaved, draftNew, compact = false, onSelect, onNew, onOrg, onOpenSearch, onToast,
  teammates, hidingTeammates, onToggleTeammates,
}: {
  /** A project's Team, or the Global team's own window (W2: one group, no caption). */
  scope: 'project' | 'global';
  project: string;
  groups: WindowGroups;
  query: string;
  onQuery(q: string): void;
  /** The member whose chat is on screen (the stage's, never the one asked for). */
  selected: string | null;
  /** The right side shows the new-member form / the org chart. */
  newOn: boolean;
  orgOn: boolean;
  /** The member holding a kept draft: "Unsaved" under its name. */
  unsaved: string | null;
  /** A kept new-member draft: its row at the top of its group. */
  draftNew: 'project' | 'global' | null;
  /** Photos only (uye-listesi-daralt, Telegram's folded list): faces with their marks, a name on
   *  hover, a thin line for each group, search as a magnifier. */
  compact?: boolean;
  onSelect(slug: string): void;
  onNew(global: boolean): void;
  onOrg(): void;
  /** Photos only: the magnifier opens the list with its search. */
  onOpenSearch?(): void;
  onToast(msg: string): void;
  /** How many members belong to a teammate; `groups` already leaves them out when hidden. */
  teammates: number;
  hidingTeammates: boolean;
  onToggleTeammates(): void;
}) {
  const { t } = useI18n();
  const canMakeGlobal = useCanMakeGlobal();
  const sync = useAgentSync().data;
  const inbox = useOwnerInbox().data ?? [];
  const [menu, setMenu] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const now = new Date();
  // The brain sync is a project's: the Global team's hidden home has none to confirm, so the
  // Global window never draws it (its writes are refused there).
  const syncOn = scope === 'project';
  const syncWaits = syncOn && ((sync && !sync.active) || inbox.length > 0);

  const row = (m: WindowMember) => {
    const cur = m.slug === selected;
    const when = rosterTime(m.at, now, t);
    return (
      <li key={m.slug}>
        <button type="button" className={`tw-mrow tw-mrow--chat${cur ? ' is-cur' : ''}`} aria-current={cur ? 'page' : undefined}
          data-testid="manage-members-member" data-slug={m.slug} onClick={() => onSelect(m.slug)}
          title={compact ? (m.slug === unsaved ? `${m.title} · ${t('aiteam.window.unsaved')}` : m.title) : undefined}
          aria-label={compact ? m.title : undefined}>
          {compact
            ? (
              <span className="tw-mface">
                <AgentAvatar of="agent" slug={m.slug} title={m.title} hasPhoto={m.hasPhoto} size={40} />
                {m.ekip && <span className="tw-mface-mark"><MemberMark m={m.ekip} /></span>}
              </span>
            )
            : <AgentAvatar of="agent" slug={m.slug} title={m.title} hasPhoto={m.hasPhoto} size={36} />}
          <span className="tw-who">
            <span className="tw-who-top">
              <span className="tw-who-n">{m.title}</span>
              {when && <span className="tw-who-t">{when}</span>}
            </span>
            <span className="tw-who-bot">
              {m.slug === unsaved
                ? <span className="tw-who-r tw-who-r--draft" data-unsaved>{t('aiteam.window.unsaved')}</span>
                : <span className="tw-who-r" data-line>{m.line}</span>}
              {m.ekip && <span className="tw-end"><MemberMark m={m.ekip} /></span>}
            </span>
          </span>
        </button>
      </li>
    );
  };
  const draftRow = (global: boolean) => (
    <li key="draft-new">
      <button type="button" className={`tw-mrow tw-mrow--chat tw-mrow--draft${newOn ? ' is-cur' : ''}`} onClick={() => onNew(global)} data-testid="tw-draft-row"
        title={compact ? t('aiteam.newTeammate') : undefined} aria-label={compact ? t('aiteam.newTeammate') : undefined}>
        <span className="tw-face tw-face--new tw-face--md" aria-hidden="true">+</span>
        <span className="tw-who"><span className="tw-who-n">{t('aiteam.newTeammate')}</span><span className="tw-who-r">{t('aiteam.window.notSaved')}</span></span>
      </button>
    </li>
  );
  const plus = (global: boolean, label: string, testid: string) => (
    <button type="button" className="tw-plus" aria-label={t('aiteam.window.newIn').replace('{group}', label)} onClick={() => onNew(global)} data-testid={testid}>+</button>
  );
  const globalTitle = t('aiteam.window.globalTitle');
  // No teammate's member here: nothing to hide, no button.
  const hidden = hidingTeammates ? teammates : 0;
  const matesLabel = hidden
    ? t('aiteam.window.matesHidden').replace('{n}', String(hidden))
    : t('aiteam.window.matesHide');
  const matesButton = teammates > 0 && (
    <button type="button" className={`tw-mates${hidden ? ' is-on' : ''}`} onClick={onToggleTeammates} data-testid="tw-mates"
      title={compact ? (hidden ? `${matesLabel} · ${t('aiteam.window.matesShow')}` : matesLabel) : undefined}
      aria-label={compact ? (hidden ? `${matesLabel} · ${t('aiteam.window.matesShow')}` : matesLabel) : undefined}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <path d="M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8z" /><circle cx="8" cy="8" r="1.9" /><path d="M2.8 13.2L13.2 2.8" />
      </svg>
      {compact
        ? hidden > 0 && <span className="tw-mates-n">{hidden}</span>
        : (
          <>
            <span className="tw-mates-t">{matesLabel}</span>
            {hidden
              ? <span className="tw-mates-show">{t('aiteam.window.matesShow')}</span>
              : <span className="tw-mates-n">{teammates}</span>}
          </>
        )}
    </button>
  );

  return (
    <nav className={`tw-tl tw-dock-list${compact ? ' tw-tl--compact' : ''}`} aria-label={t('aiteam.window.title')} data-scope={scope}>
      {/* Photos only: the search is a magnifier that opens the list; the ⋯ waits for the open list. */}
      {compact ? (
        <div className="tw-tl-head">
          <button type="button" className="tw-iconbtn tw-findbtn" title={t('aiteam.window.find')} aria-label={t('aiteam.window.find')}
            onClick={onOpenSearch} data-testid="tw-find-open">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      ) : (
      <div className="tw-tl-head">
        <input className="tw-find" type="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder={t('aiteam.window.find')} aria-label={t('aiteam.window.find')} data-testid="tw-find" />
        {/* The Global team has no org chart and no brain sync (both are a project's): no ⋯ there. */}
        {scope === 'project' && (
          <div className="tw-menu-wrap">
            <button ref={toggleRef} type="button" className="tw-iconbtn" aria-haspopup="menu" aria-expanded={menu}
              aria-label={t('aiteam.window.more')} onClick={() => setMenu((o) => !o)} data-testid="tw-more">⋯</button>
            {menu && <ListMenu menuRef={menuRef} toggleRef={toggleRef} orgOn={orgOn} orgShown={scope === 'project'} syncWaits={syncWaits}
              onClose={() => setMenu(false)}
              onOrg={() => { setMenu(false); onOrg(); }}
              onSync={() => { setMenu(false); setSyncOpen((o) => !o); }} />}
          </div>
        )}
      </div>
      )}
      <div className="tw-scroll">
        {scope === 'project' && (
          <>
            <div className="tw-grp">
              <span className="tw-grp-t">{project}</span>
              <span className="tw-grp-n">{groups.project.length}</span>
              {plus(false, project, 'manage-members-new')}
            </div>
            <ul className="tw-members">
              {draftNew === 'project' && draftRow(false)}
              {groups.project.map(row)}
              {groups.project.length === 0 && draftNew !== 'project' && !hidden && <li className="tw-gcap">{t('aiteam.window.noMembers')}</li>}
            </ul>
          </>
        )}
        <div className="tw-grp" data-testid="tw-global-group">
          <span className="tw-grp-t">{globalTitle}</span>
          <span className="tw-grp-n">{groups.global.length}</span>
          {canMakeGlobal && plus(true, globalTitle, 'tw-global-plus')}
        </div>
        {scope === 'project' && <div className="tw-gcap">{t('aiteam.window.globalHere')}</div>}
        <ul className="tw-members">
          {draftNew === 'global' && draftRow(true)}
          {groups.global.map(row)}
          {groups.global.length === 0 && draftNew !== 'global' && scope === 'global' && <li className="tw-gcap">{t('aiteam.window.globalEmpty')}</li>}
        </ul>
      </div>
      {compact ? null : syncOpen
        ? <div className="tw-tl-foot"><TeamSyncStrip onToast={onToast} initiallyOpen /></div>
        : syncOn && inbox.length > 0 && <div className="tw-tl-foot"><TeamSyncStrip onToast={onToast} needsOnly /></div>}
      {matesButton && <div className="tw-mates-foot">{matesButton}</div>}
    </nav>
  );
}

function ListMenu({ menuRef, toggleRef, orgOn, orgShown, syncWaits, onClose, onOrg, onSync }: {
  menuRef: RefObject<HTMLDivElement | null>;
  toggleRef: RefObject<HTMLButtonElement | null>;
  orgOn: boolean;
  orgShown: boolean;
  syncWaits: boolean;
  onClose(): void;
  onOrg(): void;
  onSync(): void;
}) {
  const { t } = useI18n();
  useStageMenu(menuRef, onClose, () => toggleRef.current);
  return (
    <div ref={menuRef} className="tw-menu" role="menu" data-popover data-testid="tw-menu">
      {orgShown && <button type="button" role="menuitemradio" aria-checked={orgOn} onClick={onOrg} data-testid="manage-members-org">{t('aiteam.page.org')}</button>}
      {syncWaits && <button type="button" role="menuitem" onClick={onSync} data-testid="tw-menu-sync">{t('aiteam.window.brainSync')}</button>}
    </div>
  );
}
