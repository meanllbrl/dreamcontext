import { useI18n } from '../../../context/I18nContext';
import { tr } from '../../../lib/assignToAgent';
import { ScorecardCard } from './ScorecardCard';

/**
 * The Super's Scorecard from its Today (owner 13 Dec: "Today kısmında basit bir yönlendirme,
 * bastığım zaman yeni sekme açılmasın"): one tab in Today's strip, right after Working, built from the strip's own tab
 * (`today-seg-btn`), and the Scorecard drawn IN PLACE of Today's lists with a "‹ Today" back row.
 * Mac and phone draw the same two parts; no panel tab is opened.
 */

/** "★ 4.2 · 5 rated" or "No ratings yet": what the row says under its name. */
export function scoreEntryLine(average: number | null, count: number, rated: (n: string) => string, none: string): string {
  return average === null ? none : `★ ${average.toFixed(1)} · ${rated(String(count))}`;
}

const Chevron = ({ back = false }: { back?: boolean }) => (
  <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={back ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6'} />
  </svg>
);

export function SuperScoreEntry({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className="today-seg-btn today-score-tab" data-testid="today-scorecard-entry" onClick={onOpen} aria-label={t('phone.stage.scorecard')}>
      <span className="today-score-star" aria-hidden="true">★</span>
      {t('phone.stage.scorecard')}
    </button>
  );
}

/** The Scorecard in Today's place: "‹ Today" returns to the lists. */
export function SuperScoreInPlace({ name, phone, onBack }: { name: string; phone?: boolean; onBack: () => void }) {
  const { t } = useI18n();
  return (
    <div className="today-score" data-testid="today-scorecard">
      <button type="button" className="today-score-back" data-testid="today-scorecard-back" onClick={onBack}>
        <Chevron back />{tr(t, 'super.today.title', 'Today')}
      </button>
      <ScorecardCard slug="super" variant="full" phone={phone} name={name} />
    </div>
  );
}
