import { useI18n } from '../../../context/I18nContext';
import type { ReactNode } from 'react';

/**
 * A Review's plain view (onay-paneli, approved drawing A): what it does (the job text), when it
 * runs, and the condition when there is one. Everything else the approval grants (model, output
 * instructions, tools...) stays whole, but folded under "Details": Approve still grants exactly
 * that text, it just is not the first thing he reads.
 */
export function ReviewSummary({ job, when, condition, raw, loadingText }: {
  /** The job text: what it asks of its agent. */
  job: string | null | undefined;
  /** When it runs, as the server words it (`every 4 hours`); absent for a member. */
  when?: string | null;
  /** The condition, drawn by the caller with the one `ConditionScript` every approve door uses. */
  condition: ReactNode;
  /** The full approval text (`field: value` lines); absent until the fresh read lands. */
  raw: string | undefined;
  /** What stands in for the text before it lands (loading or failed). */
  loadingText: string;
}) {
  const { t } = useI18n();
  if (!raw) return <pre className="aiteam-approval-pre super-wait-pre">{loadingText}</pre>;
  const text = job?.trim();
  return (
    <div className="super-wait-sum" data-testid="super-review-summary">
      {text && (
        <section className="super-wait-sec">
          <h4 className="super-wait-sec-label">{t('super.waiting.job')}</h4>
          <p className="super-wait-sec-text">{text}</p>
        </section>
      )}
      {when && (
        <section className="super-wait-sec">
          <h4 className="super-wait-sec-label">{t('super.waiting.when')}</h4>
          <p className="super-wait-sec-text">{when}</p>
        </section>
      )}
      {condition}
      <details className="super-wait-details">
        <summary>{t('super.waiting.details')}</summary>
        <pre className="aiteam-approval-pre super-wait-pre">{raw}</pre>
      </details>
    </div>
  );
}
