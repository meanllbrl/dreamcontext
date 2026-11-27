import { useI18n } from '../../context/I18nContext';
import { ScorecardCard } from '../sleepy/super/ScorecardCard';

/**
 * All work (plan ai-team-alt-ekranlar, Decision 10): the member's runs as one list page inside
 * the Team window, crumb "‹ Philip / All work". The body is the scorecard's full view, the same
 * one A's panel tab draws, so the two never differ. A read view: no draft, no leave guard.
 */
export function AllWorkPage({ slug, name, vault, onBack, onClose }: {
  slug: string;
  name: string;
  vault: string;
  onBack(): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  return (
    <div className="tw-tr" data-testid="tw-work-page" data-slug={slug}>
      <header className="tw-thead">
        <nav className="tw-crumb" aria-label={t('aiteam.window.crumb')}>
          <button type="button" className="tw-crumb-back" data-testid="tw-work-back" onClick={onBack}>‹ {name}</button>
          <span className="tw-crumb-sep" aria-hidden="true">/</span>
          <span className="tw-crumb-here" aria-current="page">{t('superStage.member.panel.allWork')}</span>
        </nav>
        <span className="tw-sp" />
        <button type="button" className="tw-iconbtn" aria-label={t('common.close')} onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" strokeWidth="1.5" fill="none" /></svg>
        </button>
      </header>
      <div className="tw-tbody">
        <div className="tw-col tw-col--wide">
          <ScorecardCard slug={slug} variant="full" name={name} member={`${vault}:${slug}`} />
        </div>
      </div>
    </div>
  );
}
