import type { JSX } from 'react';
import { FlowDiagram } from './FlowDiagram';
import { useSleep, sleepThresholds, sleepRangeLabels } from '../../hooks/useSleep';
import { SLEEP_FLOW_SPEC } from './flow-specs';
import { useMemoryVersionNumber } from '../../memory-v1/version';
import { SleepFlowSectionV1 } from '../../memory-v1/SleepFlowSectionV1';
import './SleepFlowSection.css';

// The sleep score (D8) counts work no sleep has reviewed yet. The RANGES are not written down
// here: they are shares of this machine's trigger, derived from the same `/api/sleep` payload the
// header tracker levels on (`sleepRangeLabels`). Only the per-level note is static.
const DEBT_LEVEL_NOTES: Record<string, string> = {
  'Alert': 'fresh, nothing to review yet',
  'Drowsy': 'work is piling up',
  'Sleepy': 'a sleep is close',
  'Must Sleep': 'a sleep starts in the background',
};

// The one sleep agent's sections, in the order it works.
const SPECIALISTS: { name: string; domain: string; always: boolean }[] = [
  {
    name: 'Tasks',
    domain: 'state/*.md: places every ask, reconciles task bodies, moves statuses with evidence.',
    always: true,
  },
  {
    name: 'State',
    domain: 'records · soul · memory · CHANGELOG · RELEASES: settles twins and pairs, keeps core files lean.',
    always: true,
  },
  {
    name: 'Product',
    domain: 'knowledge/ (incl. features/ PRDs): writes and refreshes knowledge files and feature PRDs.',
    always: false,
  },
];

/**
 * "How sleep works" section: the score → packet → one agent → review mark diagram plus
 * supporting cards. Consumes the shared FlowDiagram engine via SLEEP_FLOW_SPEC.
 */
export function SleepFlowSection(): JSX.Element {
  // Memory V1 (plan hafiza-v2-ayar): a V1 project keeps 8a99127b4's section.
  return useMemoryVersionNumber() === 2 ? <SleepFlowSectionV2 /> : <SleepFlowSectionV1 />;
}

function SleepFlowSectionV2(): JSX.Element {
  // Same source as the header tracker: the bands of this machine's trigger, not a copy.
  const { data: sleep } = useSleep();
  const debtLevels = sleepRangeLabels(sleepThresholds(sleep));

  return (
    <section className="about-section">
      <p className="about-kicker">How sleep works</p>
      <h2 className="about-h2">It sleeps to remember — like REM, but for your project.</h2>
      <p className="about-section-lead">
        New work raises the <em>sleep score</em>. When it reaches the trigger, one sleep agent
        reviews what changed since the last sleep and folds it back into the brain, then resets the meter.
      </p>

      <FlowDiagram spec={SLEEP_FLOW_SPEC} />

      <div className="sleepf-cards">
        <article className="sleepf-card sleepf-card--debt">
          <h3 className="sleepf-card-title">The score counts unreviewed work</h3>
          <p className="sleepf-card-body">
            Sessions, new memories, changed notes, your own words and checks that are due all add
            to the score, and work a session already wrote down counts less. Every Mac reads the
            same review mark, so work one Mac's sleep reviewed never counts on another.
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
          <h3 className="sleepf-card-title">One agent, no questions</h3>
          <p className="sleepf-card-body">
            <code className="sleepf-cmd">sleep start</code> writes a packet of what code found,
            then one sleep agent reviews it section by section. It never asks you anything: what
            needs you waits as an alert.
          </p>
          <ul className="sleepf-specialists">
            {SPECIALISTS.map((s) => (
              <li key={s.name} className="sleepf-spec-row">
                <code className="sleepf-spec-name">{s.name}</code>
                <span
                  className={`sleepf-spec-badge${s.always ? ' sleepf-spec-badge--always' : ''}`}
                >
                  {s.always ? 'every sleep' : 'when needed'}
                </span>
                <span className="sleepf-spec-domain">{s.domain}</span>
              </li>
            ))}
          </ul>
        </article>

        <article className="sleepf-card sleepf-card--done">
          <h3 className="sleepf-card-title">
            <code className="sleepf-cmd">sleep done</code> writes the review mark
          </h3>
          <p className="sleepf-card-body">
            It records the checks that ran, the alerts raised and the brain commit the sleep
            reviewed, so the score starts again from zero on every Mac.
          </p>
        </article>
      </div>
    </section>
  );
}
