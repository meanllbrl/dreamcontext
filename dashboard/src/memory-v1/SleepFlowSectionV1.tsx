import type { JSX } from 'react';
import { FlowDiagram } from '../components/about/FlowDiagram';
import { useSleep, sleepThresholds, sleepRangeLabels } from '../hooks/useSleep';
import { SLEEP_FLOW_SPEC_V1 as SLEEP_FLOW_SPEC } from '../components/about/flow-specs';
import '../components/about/SleepFlowSection.css';

/*
 * Memory V1 (plan hafiza-v2-ayar, lane C): 8a99127b4's components/about/SleepFlowSection.tsx kept
 * whole, renamed only. SleepFlowSection.tsx shows it for a V1 project.
 */

// Each session scores 0–10 as a log-compressed WEIGHTED SUM over novel tokens,
// file changes, tool calls and substance; debt accumulates across sessions until
// reset. The RANGES are no longer written down here — a brain sets its own
// ladder in Settings › Sleep, so they are derived from the same `/api/sleep`
// payload the header tracker levels on (`sleepRangeLabels`). Only the per-level
// note, which is about behaviour rather than numbers, is static.
const DEBT_LEVEL_NOTES: Record<string, string> = {
  'Alert': 'fresh — nothing to consolidate yet',
  'Drowsy': 'consolidation offered',
  'Sleepy': 'advisory note prepended',
  'Must Sleep': 'critical directive prepended',
};

// Each specialist owns a non-overlapping file domain and runs in parallel.
const SPECIALISTS: { name: string; domain: string; always: boolean }[] = [
  {
    name: 'sleep-tasks',
    domain: 'state/*.md — logs progress, bumps statuses, reconciles task bodies and workflow nodes.',
    always: true,
  },
  {
    name: 'sleep-state',
    domain:
      'soul · user · memory · data-structures · CHANGELOG · RELEASES — surgical core-file updates with an anti-bloat sweep.',
    always: true,
  },
  {
    name: 'sleep-product',
    domain: 'knowledge/ (incl. features/ PRDs) — writes and refreshes knowledge files and feature PRDs.',
    always: false,
  },
];

/**
 * "How sleep works" section: the debt → fan-out → converge → reset diagram plus
 * supporting cards. Consumes the shared FlowDiagram engine via SLEEP_FLOW_SPEC.
 */
export function SleepFlowSectionV1(): JSX.Element {
  // Same source as the header tracker: this brain's resolved ladder, not a copy.
  const { data: sleep } = useSleep();
  const debtLevels = sleepRangeLabels(sleepThresholds(sleep));

  return (
    <section className="about-section">
      <p className="about-kicker">How sleep works</p>
      <h2 className="about-h2">It sleeps to remember — like REM, but for your project.</h2>
      <p className="about-section-lead">
        Every session adds <em>sleep debt</em>. When it builds up, one command fans out to
        parallel specialists that fold what changed back into the brain — then resets the meter.
      </p>

      <FlowDiagram spec={SLEEP_FLOW_SPEC} />

      <div className="sleepf-cards">
        <article className="sleepf-card sleepf-card--debt">
          <h3 className="sleepf-card-title">Debt accumulates across sessions</h3>
          <p className="sleepf-card-body">
            Each session scores 0–10 — a weighted blend of the tokens it burned, the files it
            changed, the tools it ran and the substance of what it said, log-compressed so one
            marathon session can't swamp the scale. Those scores add to a running debt total that
            crosses graduated thresholds, so consolidation urgency is never ambiguous.
          </p>
          <ul className="sleepf-debt">
            {debtLevels.map((d) => (
              <li key={d.level} className="sleepf-debt-row">
                <span className="sleepf-debt-level">{d.level}</span>
                <span className="sleepf-debt-range">{d.range}</span>
                <span className="sleepf-debt-note">{DEBT_LEVEL_NOTES[d.level]}</span>
              </li>
            ))}
          </ul>
        </article>

        <article className="sleepf-card">
          <h3 className="sleepf-card-title">Specialists run in parallel</h3>
          <p className="sleepf-card-body">
            <code className="sleepf-cmd">sleep start</code> pins the epoch, then the main agent
            dispatches the specialists together in a single message — each updating a distinct
            knowledge domain, never editing outside it.
          </p>
          <ul className="sleepf-specialists">
            {SPECIALISTS.map((s) => (
              <li key={s.name} className="sleepf-spec-row">
                <code className="sleepf-spec-name">{s.name}</code>
                <span
                  className={`sleepf-spec-badge${s.always ? ' sleepf-spec-badge--always' : ''}`}
                >
                  {s.always ? 'always fires' : 'conditional'}
                </span>
                <span className="sleepf-spec-domain">{s.domain}</span>
              </li>
            ))}
          </ul>
        </article>

        <article className="sleepf-card sleepf-card--done">
          <h3 className="sleepf-card-title">
            <code className="sleepf-cmd">sleep done</code> resets the debt
          </h3>
          <p className="sleepf-card-body">
            Their reports converge into one stitched summary of updated system knowledge. The main
            agent calls <code className="sleepf-cmd">sleep done</code>, which records the
            consolidation and resets the debt to zero — ready for the next cycle.
          </p>
        </article>
      </div>
    </section>
  );
}
