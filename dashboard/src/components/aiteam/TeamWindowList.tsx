import { useI18n } from '../../context/I18nContext';
import { AgentAvatar } from '../agents/AgentAvatar';
import { MemberMark } from '../layout/newshell/TeamSection';
import { TeamSyncStrip } from './TeamSyncStrip';
import { useCanMakeGlobal } from './NewMemberPage';
import type { WindowGroups, WindowMember, WindowView } from './teamWindowModel';

/**
 * The Team window's left column (Decision 3): search, "<project> N +", its members, "Global
 * team N +" with its caption and members; at the foot "Org chart" and the sync line. A row's end
 * mark is the drawer's own (`MemberMark`), so the marks add up to the Team row's.
 */
export function TeamWindowList({ project, groups, query, onQuery, view, unsaved, draftNew, onSelect, onNew, onGlobal, onOrg, onToast }: {
  project: string;
  groups: WindowGroups;
  query: string;
  onQuery(q: string): void;
  view: WindowView;
  /** The member holding a kept draft: "Unsaved" under its name. */
  unsaved: string | null;
  /** A kept new-member draft: its row at the top of its group. */
  draftNew: 'project' | 'global' | null;
  onSelect(slug: string): void;
  onNew(global: boolean): void;
  onGlobal(): void;
  onOrg(): void;
  onToast(msg: string): void;
}) {
  const { t } = useI18n();
  const canMakeGlobal = useCanMakeGlobal();
  const selected = view.kind === 'member' || view.kind === 'work' ? view.slug : null;
  const newOn = view.kind === 'new';
  const row = (m: WindowMember) => (
    <li key={m.slug}>
      <button type="button" className={`tw-mrow${m.slug === selected ? ' is-cur' : ''}`} aria-current={m.slug === selected ? 'page' : undefined}
        data-testid="manage-members-member" data-slug={m.slug} onClick={() => onSelect(m.slug)}>
        <AgentAvatar of="agent" slug={m.slug} title={m.title} hasPhoto={m.hasPhoto} size={24} />
        <span className="tw-who">
          <span className="tw-who-n">{m.title}</span>
          {m.slug === unsaved
            ? <span className="tw-who-r tw-who-r--draft" data-unsaved>{t('aiteam.window.unsaved')}</span>
            : m.role && <span className="tw-who-r">{m.role}</span>}
        </span>
        <span className="tw-end">{m.ekip && <MemberMark m={m.ekip} />}</span>
      </button>
    </li>
  );
  const draftRow = (global: boolean) => (
    <li key="draft-new">
      <button type="button" className={`tw-mrow tw-mrow--draft${newOn ? ' is-cur' : ''}`} onClick={() => onNew(global)} data-testid="tw-draft-row">
        <span className="tw-face tw-face--new tw-face--sm" aria-hidden="true">+</span>
        <span className="tw-who"><span className="tw-who-n">{t('aiteam.newTeammate')}</span><span className="tw-who-r">{t('aiteam.window.notSaved')}</span></span>
      </button>
    </li>
  );
  return (
    <nav className="tw-tl" aria-label={t('aiteam.window.title')}>
      <input className="tw-find" type="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder={t('aiteam.window.find')} aria-label={t('aiteam.window.find')} data-testid="tw-find" />
      <div className="tw-scroll">
        <div className="tw-grp">
          <span className="tw-grp-t">{project}</span>
          <span className="tw-grp-n">{groups.project.length}</span>
          <button type="button" className="tw-plus" aria-label={t('aiteam.window.newIn').replace('{group}', project)} onClick={() => onNew(false)} data-testid="manage-members-new">+</button>
        </div>
        <ul className="tw-members">
          {draftNew === 'project' && draftRow(false)}
          {groups.project.map(row)}
          {groups.project.length === 0 && draftNew !== 'project' && <li className="tw-gcap">{t('aiteam.window.noMembers')}</li>}
        </ul>
        <div className={`tw-grp${view.kind === 'global' ? ' is-cur' : ''}`}>
          <button type="button" className="tw-grp-t tw-grp-btn" onClick={onGlobal} data-testid="tw-global-group">
            <span className="tw-glob tw-glob--sm" aria-hidden="true" />{t('aiteam.window.globalTitle')}
          </button>
          <span className="tw-grp-n">{groups.global.length}</span>
          {canMakeGlobal && <button type="button" className="tw-plus" aria-label={t('aiteam.window.newIn').replace('{group}', t('aiteam.window.globalTitle'))} onClick={() => onNew(true)} data-testid="tw-global-plus">+</button>}
        </div>
        <div className="tw-gcap">{t('aiteam.window.globalCaption')}</div>
        <ul className="tw-members">
          {draftNew === 'global' && draftRow(true)}
          {groups.global.map(row)}
        </ul>
      </div>
      <button type="button" className={`tw-foot${view.kind === 'org' ? ' is-cur' : ''}`} onClick={onOrg} data-testid="manage-members-org">
        {t('aiteam.page.org')}
      </button>
      <TeamSyncStrip onToast={onToast} />
    </nav>
  );
}
