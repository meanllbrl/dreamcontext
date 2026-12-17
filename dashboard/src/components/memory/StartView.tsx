/**
 * What the agent reads (plan hafiza-v2-arayuz C1): the snapshot's own measurement, in read order.
 * The total and every section's tokens are the measurer's numbers; the Core card opens to the very
 * lines `buildCore` wrote, each id opening its record.
 */
import { useState } from 'react';
import { useStartView, type StartSection, type StartViewPayload } from '../../hooks/useMemoryView';
import { IconChevron } from './shared';

const fmt = (n: number) => n.toLocaleString('en-US');

/** Bar shades: the accent, lighter each step; the rest folds into one grey "Lists". */
const SHADES = ['var(--color-accent)', 'color-mix(in srgb, var(--color-accent) 72%, transparent)', 'color-mix(in srgb, var(--color-accent) 50%, transparent)', 'color-mix(in srgb, var(--color-accent) 32%, transparent)', 'color-mix(in srgb, var(--color-accent) 18%, transparent)'];
const NAMED = 4;

function legendOf(sections: StartSection[]): { label: string; tokens: number; color: string }[] {
  const top = [...sections].sort((a, b) => b.tokens - a.tokens).slice(0, NAMED);
  const named = sections.filter((s) => top.includes(s));
  const rest = sections.filter((s) => !top.includes(s)).reduce((n, s) => n + s.tokens, 0);
  const out = named.map((s, i) => ({ label: s.title.split(' · ')[0]!, tokens: s.tokens, color: SHADES[i]! }));
  if (rest > 0) out.push({ label: 'Lists', tokens: rest, color: 'var(--color-border-hover)' });
  return out;
}

function Budget({ d }: { d: StartViewPayload }) {
  const legend = legendOf(d.sections);
  const denom = Math.max(d.budget ?? d.total, d.total, 1);
  return (
    <div className="mv-budget" data-testid="memory-start-budget">
      <div className="mv-budget-num">
        <div><b>{fmt(d.total)}</b>{d.budget ? ` of ${fmt(d.budget)} tokens` : ' tokens'}</div>
        <div style={{ marginTop: 3 }}>{d.cut ? 'some parts shortened to fit' : 'fits, nothing cut'}</div>
      </div>
      <div className="mv-budget-bars">
        <div className="mv-bar" role="img" aria-label={`${fmt(d.total)} of ${fmt(denom)} tokens`}>
          {legend.map((l) => <i key={l.label} style={{ width: `${(l.tokens / denom) * 100}%`, background: l.color }} />)}
        </div>
        <div className="mv-legend">
          {legend.map((l) => <span key={l.label}>{l.label} <b>{fmt(l.tokens)}</b></span>)}
        </div>
      </div>
    </div>
  );
}

function CoreCard({ n, s, core, onRecord }: { n: number; s: StartSection; core: NonNullable<StartViewPayload['core']>; onRecord: (id: string) => void }) {
  const [open, setOpen] = useState(true);
  const alerts = core.lines.filter((l) => l.alert);
  const records = core.lines.filter((l) => !l.alert);
  return (
    <div className="mv-ro" data-open={open ? '' : undefined} data-testid="memory-start-core">
      <button type="button" className="mv-ro-h" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="mv-num">{n}</span>
        <span className="mv-ro-main">
          <span className="mv-ro-t">Core <span className="mv-chip mv-chip--acc">built from records</span></span>
          <span className="mv-ro-s" style={{ display: 'block' }}>Open alerts first, then live records by confidence, until its own {fmt(core.budget)}-token budget is full.</span>
        </span>
        <span className="mv-tok">{fmt(core.tokens || s.tokens)} / {fmt(core.budget)} tok</span>
        <IconChevronSmall />
      </button>
      {open && (
        <div className="mv-ro-b">
          {core.lines.length === 0 && <div className="mv-note">No records yet. The agents write them as they learn; a new one reaches every session from here.</div>}
          {alerts.length > 0 && <div className="mv-ro-sub">Waiting for you ({alerts.length})</div>}
          {alerts.map((l) => <Line key={l.id} id={l.id} text={l.text} onRecord={onRecord} />)}
          {records.length > 0 && <div className="mv-ro-sub">What we know now ({records.length})</div>}
          {records.map((l) => <Line key={l.id} id={l.id} text={l.text} onRecord={onRecord} />)}
          {core.didNotFit > 0 && (
            <div className="mv-note">{fmt(core.didNotFit)} live record{core.didNotFit === 1 ? '' : 's'} did not fit: {core.didNotFit === 1 ? 'it reaches' : 'they reach'} the agent when a message is about {core.didNotFit === 1 ? 'it' : 'them'}.</div>
          )}
        </div>
      )}
    </div>
  );
}

function IconChevronSmall() {
  return <span className="mv-chev"><IconChevron /></span>;
}

function Line({ id, text, onRecord }: { id: string; text: string; onRecord: (id: string) => void }) {
  return (
    <div className="mv-cl">
      <button type="button" className="mv-rid" onClick={() => onRecord(id)} title="Open this record">{id}</button>
      <span>{text}</span>
    </div>
  );
}

function sectionSub(s: StartSection, view: 'session' | 'subagent'): string {
  if (s.id === 'soul') return 'word for word';
  if (s.id === 'person') return view === 'session' ? 'your rules marked always · word for word, only in your sessions' : 'word for word';
  if (s.demoted) return 'shortened to fit';
  return 'as a list';
}

export function StartView({ onRecord, phone }: { onRecord: (id: string) => void; phone?: boolean }) {
  const [view, setView] = useState<'session' | 'subagent'>('session');
  const q = useStartView(view);
  const d = q.data;
  const tabs = (
    <div className="mv-seg" role="group" aria-label="Whose start">
      <button type="button" aria-pressed={view === 'session'} onClick={() => setView('session')}>Your session</button>
      <button type="button" aria-pressed={view === 'subagent'} onClick={() => setView('subagent')}>A sub-agent</button>
    </div>
  );
  const body = (
    <div className={phone ? undefined : 'mv-scroll'} style={phone ? { display: 'flex', flexDirection: 'column', gap: 12 } : undefined}>
      {q.isLoading && <div className="mv-note">Measuring…</div>}
      {q.isError && <div className="mv-err">Could not measure the start: {(q.error as Error).message}</div>}
      {d && <Budget d={d} />}
      {d && d.sections.map((s, i) => {
        if (s.id === 'core' && d.core) return <CoreCard key={s.id} n={i + 1} s={s} core={d.core} onRecord={onRecord} />;
        return (
          <div key={s.id} className="mv-ro" data-testid={`memory-start-${s.id}`}>
            <div className="mv-ro-h" style={{ cursor: 'default' }}>
              <span className="mv-num">{i + 1}</span>
              <span className="mv-ro-main">
                <span className="mv-ro-t">{s.title}</span>
                <span className="mv-ro-s" style={{ display: 'block' }}>
                  {s.source && <code>{s.source}</code>}{s.source ? ' · ' : ''}{sectionSub(s, view)}
                  {s.note && <> · <span className="mv-ro-note">{s.note}</span></>}
                </span>
              </span>
              <span className="mv-tok">{fmt(s.tokens)} tok</span>
            </div>
          </div>
        );
      })}
    </div>
  );
  const sub = view === 'session' ? 'A new session of yours, in this order. Rebuilt at every session start.' : 'What a dispatched sub-agent reads first: a lean briefing, no core.';
  if (phone) {
    return (
      <div className="mv-phone" data-testid="memory-start">
        <div className="mv-note">{sub}</div>
        {tabs}
        {body}
      </div>
    );
  }
  return (
    <section className="mv-card" data-testid="memory-start">
      <div className="mv-dh">
        <div className="mv-dh-text">
          <h2>What the agent reads</h2>
          <div className="mv-sub">{sub}</div>
        </div>
        {tabs}
      </div>
      {body}
    </section>
  );
}
