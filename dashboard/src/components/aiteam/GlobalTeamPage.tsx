import { useI18n } from '../../context/I18nContext';
import { phoneAllows } from '../../lib/phoneSurface';
import { AgentAvatar } from '../agents/AgentAvatar';
import type { WindowMember } from './teamWindowModel';

/**
 * The Global team's own page (Decision 6b): three plain lines (works in every project, stays on
 * this Mac, edited here once), its member cards, "+ New global member".
 */
export function GlobalTeamPage({ members, onSelect, onNew, onClose }: {
  members: readonly WindowMember[];
  onSelect(slug: string): void;
  onNew(): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const canMake = phoneAllows('POST', '/api/launcher/global-agents');
  return (
    <div className="tw-tr" data-testid="tw-global-page">
      <header className="tw-thead">
        <span className="tw-face tw-face--glob" aria-hidden="true"><span className="tw-glob" /></span>
        <div className="tw-id">
          <span className="tw-nm">{t('aiteam.window.globalTitle')}</span>
          <div className="tw-rl">{t('aiteam.window.globalCaption')}</div>
        </div>
        <span className="tw-sp" />
        {canMake && <button type="button" className="tw-btn tw-btn--primary" onClick={onNew} data-testid="tw-global-new">{t('aiteam.window.globalNew')}</button>}
        <button type="button" className="tw-iconbtn" aria-label={t('common.close')} onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" strokeWidth="1.5" fill="none" /></svg>
        </button>
      </header>
      <div className="tw-tbody">
        <div className="tw-col">
          <section className="tw-sect">
            <ul className="tw-explain" data-global-lines>
              <li>{t('aiteam.window.globalLine1')}</li>
              <li>{t('aiteam.window.globalLine2')}</li>
              <li>{t('aiteam.window.globalLine3')}</li>
            </ul>
          </section>
          <section className="tw-sect">
            <div className="tw-sh"><h3 className="tw-h">{t('aiteam.window.globalMembers')}</h3><span className="tw-n">{members.length}</span></div>
            {members.length === 0 ? (
              <p className="tw-empty">{t('aiteam.window.globalEmpty')}</p>
            ) : (
              <div className="tw-gcards">
                {members.map((m) => (
                  <button key={m.slug} type="button" className="tw-card tw-gcard" onClick={() => onSelect(m.slug)} data-slug={m.slug}>
                    <AgentAvatar of="agent" slug={m.slug} title={m.title} hasPhoto={m.hasPhoto} size={32} />
                    <span><b>{m.title}</b><span>{m.role}</span></span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
