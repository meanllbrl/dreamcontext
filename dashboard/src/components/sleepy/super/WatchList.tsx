import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../../../context/I18nContext';
import { emitInstance, useVault } from '../../../context/VaultContext';
import { unitWithPart } from '../../../lib/labValueFormat';
import { phoneAllows } from '../../../lib/phoneSurface';
import { refreshScorecard, useScorecardWrite, type ScorecardWrite } from '../../../hooks/useScorecard';
import { useLabSyncJob, useStartLabSyncJob } from '../../../hooks/useLab';
import { Sparkline } from '../../lab/Sparkline';
import { formatValue, watchPickable, watchRowState, type ScorecardData, type WatchCandidate, type WatchRowData } from '../../../lib/scorecardModel';
import './WatchList.css';

/**
 * What a member watches besides its main goal (plan uye-insight-izleme C9, owner-approved layout A,
 * 5 Dec): a card of its own under the goal card, "Also watching · N". Each row: the insight's
 * title, its cached value and a small line, when it was synced (stale ones offer Refresh, a failed
 * sync says so, a gone one says it left the Lab, another project's names the project), an "Added by
 * <member>" chip for the ones the member bound itself, and a ⋯ menu (Make it the main goal, Open in
 * Insights, Stop watching). "+ Watch" opens the picker (Watch, or Main goal… for an insight with a
 * single number). The phone reads, never writes.
 *
 * With no goal and nothing watched the card is the one empty band ("+ Watch an insight").
 */

export interface WatchListProps {
  slug: string;
  data: ScorecardData;
  phone: boolean;
  /** The member's first name ("Added by Meta", "Meta can also create one"). */
  name: string;
  /** The goal form, preselected on one insight (owned by ScorecardCard, which knows the goal). */
  goalForm: (insight: string, lede: string, onDone: () => void) => ReactNode;
}

const MONEY: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', TRY: '₺', TL: '₺' };
function valueOf(v: number, unit: string | null): string {
  return formatValue(v, unit ? MONEY[unit.toUpperCase()] ?? unit : unit);
}

/** "09:12" today, else "Dec 3, 09:12", in the window's language. */
export function syncedWord(iso: string, locale: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString(locale, { month: 'short', day: 'numeric' })}, ${time}`;
}

function useWatchSend(slug: string) {
  const { t } = useI18n();
  const write = useScorecardWrite(slug);
  const [error, setError] = useState<string | null>(null);
  const send = (w: ScorecardWrite, onOk?: () => void) => {
    setError(null);
    write.mutate(w, { onSuccess: () => onOk?.(), onError: (e) => setError((e as Error)?.message || t('scorecard.writeFailed')) });
  };
  return { send, error, busy: write.isPending };
}

export function WatchList({ slug, data, phone, name, goalForm }: WatchListProps) {
  const { t } = useI18n();
  const rows = data.watch ?? [];
  const goal = data.goalRow ?? null;
  const canWrite = !phone && phoneAllows('POST', `/api/agents/${encodeURIComponent(slug)}/scorecard/watch`);
  const canGoal = !phone && phoneAllows('POST', `/api/agents/${encodeURIComponent(slug)}/scorecard/goal`);
  const [picking, setPicking] = useState(false);
  const [goalFor, setGoalFor] = useState<string | null>(null);
  const w = useWatchSend(slug);
  const goalTitle = goal ? (goal.title || goal.insight) : null;
  const lede = goalTitle ? t('scorecard.watch.mainLedeMoves').replace('{name}', name).replace('{goal}', goalTitle) : t('scorecard.watch.mainLede').replace('{name}', name);

  if (goalFor && canGoal) {
    return (
      <section className="member-watch-card" data-testid="sc-watch-card" data-state="goal-form">
        {goalForm(goalFor, lede, () => setGoalFor(null))}
      </section>
    );
  }

  const empty = rows.length === 0;
  if (empty && !goal) {
    // The one empty band: watch something, or pick one as the main goal (D16).
    if (!canWrite) return null;
    return (
      <section className="member-watch-card member-watch-card--band" data-testid="sc-watch-card" data-state="empty">
        {picking ? (
          <WatchPicker slug={slug} data={data} canGoal={canGoal} name={name} onGoal={(s) => { setPicking(false); setGoalFor(s); }} onClose={() => setPicking(false)} />
        ) : (
          <>
            <button type="button" className="sc-goal-add" data-testid="sc-watch-empty-add" onClick={() => setPicking(true)}>
              <span className="sc-accent">+ {t('scorecard.watch.addFirst')}</span>
              <span className="mcb-muted"> · {t('scorecard.watch.addFirstHint')}</span>
            </button>
            <p className="mcb-muted mw-hint">{t('scorecard.watch.selfHint').replace('{name}', name)}</p>
          </>
        )}
      </section>
    );
  }
  if (empty && !canWrite) return null;

  return (
    <section className="member-watch-card" data-testid="sc-watch-card" data-state={empty ? 'none' : 'rows'} data-phone={phone ? 'true' : 'false'}
      aria-label={t('scorecard.watch.title')}>
      <div className="mw-head">
        <span className="mw-title">{t('scorecard.watch.title')}{empty ? '' : ` · ${rows.length}`}</span>
        {canWrite && !picking && (
          <button type="button" className="mcb-link mw-add" data-testid="sc-watch-add" onClick={() => setPicking(true)}>+ {t('scorecard.watch.add')}</button>
        )}
      </div>
      {picking && (
        <WatchPicker slug={slug} data={data} canGoal={canGoal} name={name} onGoal={(s) => { setPicking(false); setGoalFor(s); }} onClose={() => setPicking(false)} />
      )}
      {empty && !picking && <p className="mcb-muted mw-hint">{t('scorecard.watch.noneYet').replace('{name}', name)}</p>}
      {rows.length > 0 && (
        <ul className="mw-rows" data-testid="sc-watch-rows">
          {rows.map((r) => (
            <WatchRow key={`${r.project.key}/${r.insight}`} row={r} slug={slug} name={name} phone={phone}
              canWrite={canWrite} canGoal={canGoal && r.here && r.numeric && data.candidates.some((c) => c.slug === r.insight && c.numeric)}
              onStop={() => w.send({ kind: 'watch', insight: r.insight, op: 'remove', project: r.project.key })}
              onGoal={() => setGoalFor(r.insight)} busy={w.busy} />
          ))}
        </ul>
      )}
      {w.error && <p className="sc-failed sc-write-error" role="alert" data-testid="sc-watch-error">{w.error}</p>}
    </section>
  );
}

function WatchRow({ row, slug, name, phone, canWrite, canGoal, onStop, onGoal, busy }: {
  row: WatchRowData; slug: string; name: string; phone: boolean; canWrite: boolean; canGoal: boolean;
  onStop: () => void; onGoal: () => void; busy: boolean;
}) {
  const { t, locale } = useI18n();
  const state = watchRowState(row);
  const title = row.title || row.insight;
  const value = !row.here || row.gone ? null
    : row.numeric && typeof row.latest === 'number' ? unitWithPart(valueOf(row.latest, row.unit), row.part) : null;
  return (
    <li className="mw-row" data-testid="sc-watch-row" data-state={state} data-insight={row.insight} data-by={row.by}>
      <div className="mw-line">
        <span className="mw-name" title={title}>{title}</span>
        <span className="mw-right">
          {row.here && !row.gone && row.points.length >= 2 && <span className="mw-spark" aria-hidden="true"><Sparkline points={row.points} width={56} height={18} color="var(--color-accent)" /></span>}
          {value !== null ? <span className="mw-value" data-testid="sc-watch-value">{value}</span>
            : row.here && !row.gone && state !== 'never' && !(state === 'failed' && !row.fetchedAt) ? <span className="mw-value mw-value--none">{t('scorecard.watch.noNumber')}</span>
              : row.here && !row.gone ? <span className="mw-value mw-value--none">—</span> : null}
          {canWrite && <RowMenu row={row} canGoal={canGoal} onStop={onStop} onGoal={onGoal} busy={busy} />}
        </span>
      </div>
      <div className={`mw-sub${state === 'stale' ? ' is-stale' : state === 'failed' ? ' is-failed' : ''}`} data-testid="sc-watch-sub">
        <SubLine row={row} state={state} slug={slug} phone={phone} locale={locale} />
        {row.by === 'member' && <span className="mw-chip" data-testid="sc-watch-by-member">{t('scorecard.watch.addedBy').replace('{name}', name)}</span>}
      </div>
    </li>
  );
}

function SubLine({ row, state, slug, phone, locale }: { row: WatchRowData; state: ReturnType<typeof watchRowState>; slug: string; phone: boolean; locale: string }) {
  const { t } = useI18n();
  if (!row.here) return <span>{t('scorecard.watch.inProject').replace('{name}', row.project.name || row.project.vault)}</span>;
  if (row.gone) return <span>{t('scorecard.watch.gone')}</span>;
  if (state === 'never') return <span>{t('scorecard.watch.never')}</span>;
  const synced = row.fetchedAt ? syncedWord(row.fetchedAt, locale) : '';
  if (state === 'failed') {
    return (
      <span>
        {t('scorecard.watch.failed')}
        {row.errorAt ? ` ${syncedWord(row.errorAt, locale)}` : ''}
        {synced ? ` · ${t('scorecard.watch.lastValueAt').replace('{time}', synced)}` : ''}
        {!phone && <> · <Refresh slug={slug} insight={row.insight} /></>}
      </span>
    );
  }
  if (state === 'stale') {
    return <span>{t('scorecard.watch.stale').replace('{time}', synced)}{!phone && <> · <Refresh slug={slug} insight={row.insight} /></>}</span>;
  }
  return <span>{t('scorecard.watch.synced').replace('{time}', synced)}</span>;
}

/** Re-read one insight now, as the goal card's "Read now" does; the row redraws when it lands. */
function Refresh({ slug, insight }: { slug: string; insight: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const start = useStartLabSyncJob();
  const job = useLabSyncJob();
  const [reading, setReading] = useState(false);
  const running = job.data?.status === 'running';
  useEffect(() => {
    if (reading && !start.isPending && !running) { setReading(false); refreshScorecard(qc, slug); }
  }, [reading, running, start.isPending, qc, slug]);
  if (!phoneAllows('POST', '/api/lab/sync-jobs')) return null;
  return (
    <>
      <button type="button" className="mcb-link" data-testid="sc-watch-refresh" disabled={reading || running}
        onClick={() => { setReading(true); start.mutate({ force: 'user', slugs: [insight] }, { onError: () => setReading(false) }); }}>
        {reading || running ? t('scorecard.reading') : t('scorecard.watch.refresh')}
      </button>
      {start.error && <span className="mw-refresh-error" role="alert" data-testid="sc-watch-refresh-error"> · {(start.error as Error).message || t('scorecard.writeFailed')}</span>}
    </>
  );
}

function RowMenu({ row, canGoal, onStop, onGoal, busy }: { row: WatchRowData; canGoal: boolean; onStop: () => void; onGoal: () => void; busy: boolean }) {
  const { t } = useI18n();
  const { bus } = useVault();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const here = row.here && !row.gone;
  return (
    <span className="mw-menu-anchor" ref={ref}>
      <button type="button" className="mw-more" aria-expanded={open} aria-label={t('scorecard.watch.more')}
        data-testid="sc-watch-more" onClick={() => setOpen((o) => !o)}>⋯</button>
      {open && (
        <span className="mw-menu" data-testid="sc-watch-menu">
          {canGoal && <button type="button" data-testid="sc-watch-make-goal" onClick={() => { setOpen(false); onGoal(); }}>{t('scorecard.watch.makeGoal')}</button>}
          {here && bus && (
            <button type="button" data-testid="sc-watch-open" onClick={() => { setOpen(false); emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'lab', id: row.insight }); }}>
              {t('scorecard.watch.open')}
            </button>
          )}
          <button type="button" className="is-danger" disabled={busy} data-testid="sc-watch-stop" onClick={() => { setOpen(false); onStop(); }}>{t('scorecard.watch.stop')}</button>
        </span>
      )}
    </span>
  );
}

/** "+ Watch": this project's insights not already watched or the goal; each Watch, and Main goal…
 *  for one with a single number. No insight for it yet? The member can create one itself. */
export function WatchPicker({ slug, data, canGoal, name, onGoal, onClose }: {
  slug: string; data: ScorecardData; canGoal: boolean; name: string; onGoal: (insight: string) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const w = useWatchSend(slug);
  const [q, setQ] = useState('');
  const goal = data.goalRow ? { insight: data.goalRow.insight, here: data.goalRow.here } : null;
  const all = watchPickable(data.candidates, goal, data.watch ?? []);
  const needle = q.trim().toLocaleLowerCase();
  const shown = needle ? all.filter((c) => c.title.toLocaleLowerCase().includes(needle) || c.slug.includes(needle)) : all;
  return (
    <div className="mw-picker" data-testid="sc-watch-picker">
      {data.candidates.length > 0 && (
        <input className="mw-search" type="search" value={q} placeholder={t('scorecard.watch.search')} aria-label={t('scorecard.watch.search')}
          onChange={(e) => setQ(e.target.value)} data-testid="sc-watch-search" />
      )}
      {shown.length === 0 && <p className="mcb-muted mw-hint">{all.length === 0 && data.candidates.length > 0 ? t('scorecard.watch.allWatched') : t('scorecard.watch.noInsights')}</p>}
      {shown.length > 0 && (
        <ul className="mw-pick-rows">
          {shown.map((c) => <PickRow key={c.slug} c={c} canGoal={canGoal} busy={w.busy} onWatch={() => w.send({ kind: 'watch', insight: c.slug, op: 'add' })} onGoal={() => onGoal(c.slug)} />)}
        </ul>
      )}
      <p className="mcb-muted mw-hint">{t('scorecard.watch.selfHint').replace('{name}', name)}</p>
      <span className="sc-form-actions">
        <button type="button" className="mcb-link" data-testid="sc-watch-picker-close" onClick={onClose}>{t('scorecard.watch.done')}</button>
      </span>
      {w.error && <p className="sc-failed sc-write-error" role="alert" data-testid="sc-watch-error">{w.error}</p>}
    </div>
  );
}

function PickRow({ c, canGoal, busy, onWatch, onGoal }: { c: WatchCandidate; canGoal: boolean; busy: boolean; onWatch: () => void; onGoal: () => void }) {
  const { t } = useI18n();
  return (
    <li className="mw-pick" data-testid="sc-watch-pick" data-insight={c.slug}>
      <span className="mw-pick-name">
        <span className="mw-name">{c.title}</span>
        <span className="mcb-muted mw-pick-val">{typeof c.latest === 'number' ? unitWithPart(valueOf(c.latest, c.unit), c.part) : t('scorecard.watch.noNumber')}</span>
      </span>
      <button type="button" className="mcb-link mw-pick-watch" disabled={busy} data-testid="sc-watch-pick-watch" onClick={onWatch}>{t('scorecard.watch.watchBtn')}</button>
      {canGoal && c.numeric
        ? <button type="button" className="mcb-link mw-pick-goal" data-testid="sc-watch-pick-goal" onClick={onGoal}>{t('scorecard.watch.mainGoal')}</button>
        : <span className="mw-pick-goal" aria-hidden="true" />}
    </li>
  );
}
