import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type RefObject, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../../context/I18nContext';
import { unitWithPart } from '../../../lib/labValueFormat';
import { phoneAllows } from '../../../lib/phoneSurface';
import { useQueryClient } from '@tanstack/react-query';
import { refreshScorecard, useScorecard, useScorecardWrite, type ScorecardWrite } from '../../../hooks/useScorecard';
import { useLabSyncJob, useStartLabSyncJob } from '../../../hooks/useLab';
import {
  barTone, checksMet, formatValue, goalChange, goalMoveForRun, latestRateable, localDay, lowerIsBetter,
  askState, lessonIncidentOf, lessonWordsOf, nextVerdict, ruleFlagOf, ratingKeyOf, trendWord, TERMINAL, type ScoreCorrection, type ScoreGoal, type ScoreIncident, type ScoreLesson,
  type ScoreRating, type ScoreReply, type ScoreRun, type ScorecardData,
} from '../../../lib/scorecardModel';
import { FREE_NOTE, memberDrafts, useMemberDrafts, type HeldRun } from './memberDrafts';
import { ReadFailedLine, TodaySection } from './TodaySection';
import { WatchList } from './WatchList';
import './ScorecardCard.css';
import { GlassButton } from '../../phone/glass/GlassButton';

/**
 * A member's Scorecard (plan uye-karnesi D1, approved drawings maket-birlesik + bos-jakob):
 * the stage tile (average, ten bars, "N to rate"; empty: the latest run with grey stars to rate in
 * one tap) and the full card (optional goal band, his lines of good work, the lessons his notes
 * became, the rating trend and the recent runs with stars, notes, checks and lessons). A phone
 * gets one column and only the writes the phone may make (rating, lesson Undo); a card narrower
 * than two columns need gets the same one column with the Mac's controls.
 *
 * Every write says its failure where he tapped, and words he typed are cleared only once saved.
 * A cleared rating offers Undo (stars and note back).
 *
 * W3 (the rating request after every run, owner-approved drawings her-is-puan-*): the chat row
 * under a run asks while `askState` is open; the card reads "Not rated" past the window, marks a
 * rating from Telegram, a job the Super handed the member, the Super's own judged rating (outlined
 * violet stars, "Change") and the corrections the Super noted beside his own note.
 */

export interface ScorecardCardProps {
  slug: string;
  /** `section`: the member panel's Recent jobs; `goal`: Overview's goal card; `notebox`: "Leave
   *  <name> a note"; `headline`: the head's "★ 4.3 · 12 rated" chip. All read the same shared query. */
  variant: 'tile' | 'full' | 'section' | 'headline' | 'goal' | 'notebox';
  /** The member's name (the panel's "What Philip follows", "Leave Philip a note"). */
  name?: string;
  phone?: boolean;
  /** The panel's member key (`<vault>:<slug>`, memberDrafts): section only. */
  member?: string;
  /** Opens the full card as a panel tab ("All work ›", the learned line): section only; on
   *  `headline`, the chip opens the card instead of its ratings list (the Super's head, D8). */
  onOpen?: () => void;
}

/** The project's Super (plan super-yildiz D8): no "What good looks like" and no goal, his lasting
 *  rules live in `learn`. */
export const isSuperCard = (slug: string) => slug === 'super';

/** Below this card width the two columns stack (the phone's order). */
export const TWO_COLUMN_MIN_PX = 620;

const stop = (e: SyntheticEvent) => e.stopPropagation();

/** "Today", "Yesterday", else "Nov 15" in the window's language. */
export function runDay(iso: string, locale: string, t: (k: string) => string, now: Date = new Date()): string {
  const day = localDay(iso);
  if (!day) return '';
  if (day === localDay(now.toISOString())) return t('scorecard.today');
  if (day === localDay(new Date(now.getTime() - 86_400_000).toISOString())) return t('scorecard.yesterday');
  return new Date(iso).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

/** One write and its outcome, held by the place he tapped. `onOk` runs only once it is saved. */
export function useSend(slug: string) {
  const { t } = useI18n();
  const write = useScorecardWrite(slug);
  const [error, setError] = useState<string | null>(null);
  const send = (w: ScorecardWrite, onOk?: (out: unknown) => void) => {
    setError(null);
    write.mutate(w, {
      onSuccess: (out) => onOk?.(out),
      onError: (e) => setError((e as Error)?.message || t('scorecard.writeFailed')),
    });
  };
  return { send, error, busy: write.isPending };
}

export function WriteError({ error }: { error: string | null }) {
  return error ? <p className="sc-failed sc-write-error" role="alert" data-testid="sc-write-error">{error}</p> : null;
}

/** On and off differ by SHAPE as well as colour (a filled and an outline star), never by hue alone. */
const FILLED = '★';
const EMPTY = '☆';

export function Stars({ value, big, label, onRate, disabled, judged }: {
  value: number; big?: boolean; label: string; onRate?: (n: number) => void; disabled?: boolean;
  /** The Super's reading of his words (W3 E12): violet, filled for on and outline for off. */
  judged?: boolean;
}) {
  const { t } = useI18n();
  return (
    <span className={`sc-stars${big ? ' sc-stars--big' : ''}${judged ? ' sc-stars--judged' : ''}`} role={onRate ? 'radiogroup' : 'img'} aria-label={label}
      data-testid="sc-stars" data-value={value} data-judged={judged ? 'true' : undefined} onPointerDown={stop} onClick={stop}>
      {[1, 2, 3, 4, 5].map((n) => (onRate ? (
        <button key={n} type="button" className={`sc-star${n <= value ? ' is-on' : ''}`} role="radio" aria-checked={n === value}
          aria-label={t('scorecard.starN').replace('{n}', String(n))} disabled={disabled} data-testid={`sc-star-${n}`}
          onClick={() => onRate(n)}><span className="sc-glyph" aria-hidden="true">{n <= value ? FILLED : EMPTY}</span></button>
      ) : (
        <span key={n} className={`sc-star${n <= value ? ' is-on' : ''}`} aria-hidden="true"><span className="sc-glyph">{n <= value ? FILLED : EMPTY}</span></span>
      )))}
    </span>
  );
}

/** "Rating cleared · Undo": the stars and note he just cleared, back in one tap. */
function ClearedUndo({ onUndo, busy }: { onUndo: () => void; busy: boolean }) {
  const { t } = useI18n();
  return (
    <span className="sc-cleared mcb-muted" role="status" data-testid="sc-cleared">
      {t('scorecard.cleared')} · <button type="button" className="mcb-link" disabled={busy} data-testid="sc-cleared-undo" onClick={onUndo}>{t('scorecard.undo')}</button>
    </span>
  );
}

export function ScorecardCard({ slug, variant, phone, member, onOpen, name }: ScorecardCardProps) {
  const { t } = useI18n();
  const q = useScorecard(slug);
  const data = q.data;
  // The head's line says nothing until there is an average (no retry block inside the head).
  if (variant === 'headline') return data ? <ScoreHeadline data={data} onOpen={onOpen} /> : null;
  // The goal card and the note box draw nothing until the read lands, and say nothing of a
  // failed read: Recent jobs (the section) carries the one retry line for the card.
  if (variant === 'goal') return data && !data.damaged ? <GoalAndWatch ctx={ctxOf(slug, data, !!phone || data.phone)} name={firstName(name || slug)} /> : null;
  // The Overview's feedback corner: the free Rate entry, then the note box (owner 3 Dec: the panel
  // had no Rate at all once it showed no "Recent jobs").
  if (variant === 'notebox') {
    if (!data || data.damaged) return null;
    const ctx = ctxOf(slug, data, !!phone || data.phone);
    const first = firstName(name || slug);
    return (
      <>
        <RateRow slug={slug} name={first} data={data} phone={ctx.phone} />
        <NoteBox ctx={ctx} member={member ?? slug} name={first} />
      </>
    );
  }
  if (variant === 'section') {
    if (!data && q.isError) {
      return (
        <TodaySection id="scorecard" label={t('superStage.member.panel.recent')}>
          <ReadFailedLine text={t('scorecard.readFailed')} testId="sc-section-error" onRetry={() => void q.refetch()} />
        </TodaySection>
      );
    }
    if (!data) return null;
    const props = { slug, data, member: member ?? slug, name: firstName(name || slug), onOpen, phone: !!phone || data.phone };
    return <ScoreSection {...props} />;
  }
  if (!data && q.isError) {
    return (
      <div className={variant === 'tile' ? 'mcb-tile sc-tile' : 'mcb-body'} data-testid="sc-error" data-ref="scorecard">
        <span className="mcb-muted">{t('scorecard.readFailed')}</span>
        <button type="button" className="mcb-link" onPointerDown={stop} onClick={(e) => { stop(e); void q.refetch(); }}>{t('scorecard.tryAgain')}</button>
      </div>
    );
  }
  if (!data) {
    return (
      <div className={variant === 'tile' ? 'mcb-tile sc-tile' : 'mcb-body'} data-testid="sc-pending" data-ref="scorecard">
        <div className="mcb-ins-skeleton" aria-hidden="true"><span /><span />{variant === 'full' && <span />}</div>
      </div>
    );
  }
  if (variant === 'tile') return <ScoreTile slug={slug} data={data} />;
  return <ScoreFull slug={slug} data={data} phone={!!phone || data.phone} name={firstName(name || slug)} />;
}

// ─── Tile ────────────────────────────────────────────────────────────────────────

function ScoreTile({ slug, data }: { slug: string; data: ScorecardData }) {
  const { t, locale } = useI18n();
  const w = useSend(slug);
  const avg = data.trend.average;
  if (avg === null) {
    const latest = latestRateable(data.runs);
    return (
      <div className="mcb-tile sc-tile" data-testid="member-card-tile" data-ref="scorecard" data-empty="true">
        <span className="sc-tile-head">{t('scorecard.noRatings')}</span>
        {latest ? (
          <>
            <span className="sc-tile-run" title={latest.title}>
              <span className="sc-strong">{latest.title}</span> · {runDay(latest.lastAt, locale, t)}
            </span>
            <span className="sc-tile-rate">
              <Stars value={0} label={t('scorecard.rateRun')} disabled={w.busy}
                onRate={(n) => w.send({ kind: 'rate', run: latest.key, stars: n })} />
              <span className="sc-accent">{t('scorecard.rateIt')}</span>
            </span>
            <WriteError error={w.error} />
          </>
        ) : (
          <span className="mcb-sub">{t('scorecard.rateInChat')}</span>
        )}
      </div>
    );
  }
  return (
    <div className="mcb-tile sc-tile" data-testid="member-card-tile" data-ref="scorecard">
      <span className="sc-tile-row">
        <span className="mcb-big" data-testid="sc-tile-avg">{avg.toFixed(1)} ★</span>
        <Bars bars={data.trend.bars} small />
      </span>
    </div>
  );
}

function Bars({ bars, small }: { bars: number[]; small?: boolean }) {
  // Ten slots always: empty ones keep a 4px baseline, so the first rating never shifts the card.
  const slots = Array.from({ length: 10 }, (_, i) => bars[i - (10 - bars.length)] ?? null);
  return (
    <span className={`sc-bars${small ? ' sc-bars--small' : ''}`} aria-hidden="true" data-testid="sc-bars">
      {slots.map((s, i) => (
        <span key={i} className={`sc-bar${s === null ? ' is-empty' : ` is-${barTone(s)}`}`}
          style={s === null ? undefined : { height: `${(s / 5) * 100}%` }} />
      ))}
    </span>
  );
}

// ─── Full card ───────────────────────────────────────────────────────────────────

export interface Ctx {
  slug: string;
  data: ScorecardData;
  phone: boolean;
  /** A write the Mac's card may make here (never on the phone). */
  can: (what: string) => boolean;
}

/** The card's own width, so the layout follows the card (a large floating card is ~344 px). */
function useWidth(): [RefObject<HTMLDivElement | null>, number | null] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => { for (const e of entries) setWidth(Math.round(e.contentRect.width)); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

// Goal band (D18) ───────────────────────────────────────────────────────────────

function GoalBand({ ctx }: { ctx: Ctx }) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  const [editing, setEditing] = useState(false);
  const g = ctx.data.goal;
  const canSet = ctx.can('goal');
  if (editing && canSet) return <GoalForm ctx={ctx} current={g} onDone={() => setEditing(false)} />;
  if (!g) {
    return canSet ? (
      <button type="button" className="sc-goal-add" data-testid="sc-goal-add" onClick={() => setEditing(true)}>
        <span className="sc-accent">+ {t('scorecard.addGoal')}</span>
        <span className="mcb-muted"> · {t('scorecard.optional')} · {t('scorecard.addGoalHint')}</span>
      </button>
    ) : null;
  }
  if (!g.here) {
    return <div className="sc-goal sc-goal--elsewhere" data-testid="sc-goal-elsewhere">{t('scorecard.goalElsewhere').replace('{name}', g.project.name)}</div>;
  }
  if (g.gone || typeof g.latest !== 'number') {
    return (
      <div className="sc-goal sc-goal--gone" data-testid="sc-goal-gone">
        <span>{t('scorecard.goalGone')}</span>
        {canSet && <button type="button" className="mcb-link" disabled={w.busy} onClick={() => w.send({ kind: 'goalClear' })}>{t('scorecard.remove')}</button>}
        <WriteError error={w.error} />
      </div>
    );
  }
  const change = goalChange(g);
  const lower = lowerIsBetter(g);
  return (
    <div className="sc-goal" data-testid="sc-goal">
      <div className="sc-goal-num">
        <span className="sc-label">{t('scorecard.goal')} <span className="sc-label-soft">· {t('scorecard.optional')}</span></span>
        <span className="sc-goal-value">
          <span className="sc-goal-big">{formatValue(g.latest, g.unit)}</span>
          {change && (
            <span className={`sc-move ${change.good ? 'is-good' : 'is-bad'}`} data-testid="sc-goal-change">
              {change.abs < 0 ? '▼' : '▲'} {change.pct === null ? formatValue(Math.abs(change.abs), g.unit) : `${Math.abs(Math.round(change.pct))}%`}
            </span>
          )}
        </span>
        <span className="mcb-muted">{unitWithPart(g.title, g.part)} · {t('scorecard.target')} {formatValue(g.target ?? 0, g.unit)}</span>
      </div>
      <GoalLine points={g.points ?? []} runs={ctx.data.runs} target={g.target} lower={lower} />
      <div className="sc-goal-src">
        <span className="mcb-muted">{t('scorecard.fromLab')}</span>
        <span className="sc-strong">{g.title ?? g.insight}</span>
        {canSet && (
          <span>
            <button type="button" className="mcb-link" data-testid="sc-goal-change-btn" onClick={() => setEditing(true)}>{t('scorecard.change')}</button>
            {' · '}
            <button type="button" className="mcb-link" data-testid="sc-goal-remove" disabled={w.busy} onClick={() => w.send({ kind: 'goalClear' })}>{t('scorecard.remove')}</button>
          </span>
        )}
        <WriteError error={w.error} />
      </div>
    </div>
  );
}

function GoalLine({ points, runs, target, lower }: { points: Array<{ t: string; v: number }>; runs: ScoreRun[]; target?: number; lower: boolean }) {
  const pts = useMemo(() => points.filter((p) => Number.isFinite(p.v)).slice().sort((a, b) => (a.t < b.t ? -1 : 1)), [points]);
  if (pts.length < 2) return <span className="sc-goal-line" aria-hidden="true" />;
  const W = 400;
  const H = 60;
  const vals = pts.map((p) => p.v).concat(typeof target === 'number' ? [target] : []);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const y = (v: number) => (max === min ? H / 2 : 4 + (1 - (v - min) / (max - min)) * (H - 8));
  const x = (i: number) => (i / (pts.length - 1)) * W;
  const dots = runs.flatMap((r) => {
    const day = localDay(r.lastAt);
    let idx = -1;
    pts.forEach((p, i) => { if (p.t.slice(0, 10) <= day) idx = i; });
    if (idx < 0) return [];
    const mv = goalMoveForRun(pts, r.lastAt, lower);
    return [{ key: r.key, cx: x(idx), cy: y(pts[idx].v), good: mv ? mv.good : null }];
  });
  return (
    <svg className="sc-goal-line" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" data-testid="sc-goal-line">
      {typeof target === 'number' && <line className="sc-goal-target" x1="0" x2={W} y1={y(target)} y2={y(target)} />}
      <polyline className="sc-goal-path" points={pts.map((p, i) => `${x(i)},${y(p.v)}`).join(' ')} />
      {dots.map((d) => <circle key={d.key} className={`sc-goal-dot${d.good === null ? '' : d.good ? ' is-good' : ' is-bad'}`} cx={d.cx} cy={d.cy} r="4" />)}
    </svg>
  );
}

/** A number typed either way: "12.5" or the Turkish "12,5". */
export function parseAmount(s: string): number {
  const v = s.trim().replace(/\s/g, '');
  if (!v) return NaN;
  return Number(/^-?\d+,\d+$/.test(v) ? v.replace(',', '.') : v);
}

export function GoalForm({ ctx, current, onDone, preselect, lede }: {
  ctx: Ctx; current: ScoreGoal | null; onDone: () => void;
  /** The insight the picker or a row's "Make it the main goal" chose (plan uye-insight-izleme C9). */
  preselect?: string;
  /** One line above the fields ("Main goal: … moves to Also watching"). */
  lede?: string;
}) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  // Only an insight with a single number and a dated series can be a goal (D16).
  const cands = useMemo(() => ctx.data.candidates.filter((c): c is typeof c & { latest: number } => c.numeric && typeof c.latest === 'number'), [ctx.data.candidates]);
  // The baseline and target he set belong to the current goal's insight only: another insight
  // (picked here, in the picker or from a watched row) starts empty, its latest as the hint.
  const numbersFor = (slug: string) => (current && slug === current.insight
    ? { baseline: current.baseline !== undefined ? String(current.baseline) : '', target: current.target !== undefined ? String(current.target) : '' }
    : { baseline: '', target: '' });
  const first = preselect ?? current?.insight ?? cands[0]?.slug ?? '';
  const [insight, setInsightRaw] = useState(first);
  const pick = cands.find((c) => c.slug === insight);
  const [baseline, setBaseline] = useState(() => numbersFor(first).baseline);
  const [target, setTarget] = useState(() => numbersFor(first).target);
  const setInsight = (slug: string) => {
    const n = numbersFor(slug);
    setInsightRaw(slug); setBaseline(n.baseline); setTarget(n.target);
  };
  const tNum = parseAmount(target);
  const bNum = baseline.trim() === '' ? (pick?.latest ?? NaN) : parseAmount(baseline);
  const why = !pick ? null
    : target.trim() === '' ? t('scorecard.goalNeedsTarget')
      : !Number.isFinite(tNum) || !Number.isFinite(bNum) ? t('scorecard.goalNotNumber')
        : bNum === tNum ? t('scorecard.goalSame') : null;
  const valid = !!pick && why === null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    // The form closes only once the goal is saved: a refusal keeps what he typed.
    w.send({ kind: 'goal', insight, target: tNum, baseline: baseline.trim() === '' ? null : bNum }, onDone);
  };
  return (
    <form className="sc-goal sc-goal-form" data-testid="sc-goal-form" onSubmit={submit}>
      {lede && <p className="mcb-muted sc-goal-lede" data-testid="sc-goal-lede">{lede}</p>}
      {cands.length === 0 ? (
        <p className="mcb-muted">{t('scorecard.noCandidates')}</p>
      ) : (
        <>
          <label className="sc-field">
            <span className="sc-label">{t('scorecard.labCard')}</span>
            <select value={insight} onChange={(e) => setInsight(e.target.value)} data-testid="sc-goal-insight">
              {cands.map((c) => <option key={c.slug} value={c.slug}>{c.title} ({unitWithPart(formatValue(c.latest, c.unit), c.part)})</option>)}
            </select>
          </label>
          <label className="sc-field">
            <span className="sc-label">{t('scorecard.baseline')}</span>
            <input inputMode="decimal" value={baseline} placeholder={pick ? String(pick.latest) : ''} onChange={(e) => setBaseline(e.target.value)} data-testid="sc-goal-baseline" />
          </label>
          <label className="sc-field">
            <span className="sc-label">{t('scorecard.target')}</span>
            <input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} data-testid="sc-goal-target" />
          </label>
        </>
      )}
      <span className="sc-form-actions">
        <button type="button" className="mcb-link" onClick={onDone}>{t('superStage.member.cards.cancel')}</button>
        {cands.length > 0 && <button type="submit" className="sc-btn" disabled={!valid || w.busy} data-testid="sc-goal-save">{t('scorecard.save')}</button>}
      </span>
      {why && <span className="mcb-muted sc-why" data-testid="sc-goal-why">{why}</span>}
      <WriteError error={w.error} />
    </form>
  );
}

// Criteria ──────────────────────────────────────────────────────────────────────

function Criteria({ ctx }: { ctx: Ctx }) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const active = ctx.data.card.criteria.filter((c) => !c.removedAt);
  const canEdit = ctx.can('criteria');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = text.trim();
    if (!v) return;
    // His line leaves the field only once it is saved.
    w.send({ kind: 'criteria', op: 'add', text: v }, () => setText(''));
  };
  return (
    <section className="sc-section" data-testid="sc-criteria">
      <h4 className="sc-label">{t('scorecard.criteria')}</h4>
      <p className="mcb-muted sc-sub">{t('scorecard.criteriaSub')}</p>
      {active.map((c) => (
        <div key={c.id} className="sc-crit" data-testid="sc-crit">
          <span className="sc-crit-text">{c.text}</span>
          {canEdit && (
            <button type="button" className="sc-x" aria-label={t('scorecard.remove')} title={t('scorecard.remove')} disabled={w.busy}
              onClick={() => w.send({ kind: 'criteria', op: 'remove', id: c.id })}>×</button>
          )}
        </div>
      ))}
      {canEdit && (adding ? (
        <form className="sc-crit-add" onSubmit={submit}>
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <input autoFocus maxLength={200} value={text} onChange={(e) => setText(e.target.value)} data-testid="sc-crit-input"
            placeholder={t('scorecard.criteriaPrompt')} disabled={w.busy} onBlur={() => { if (!text.trim()) setAdding(false); }} />
        </form>
      ) : (
        <button type="button" className="mcb-new sc-crit-new" data-testid="sc-crit-new" onClick={() => setAdding(true)}>+ {t('scorecard.addCriterion')}</button>
      ))}
      <WriteError error={w.error} />
      {active.length === 0 && <p className="mcb-muted sc-example">{t('scorecard.criteriaExample')}</p>}
    </section>
  );
}

// Lessons ───────────────────────────────────────────────────────────────────────

export function lessonSource(l: ScoreLesson, data: ScorecardData, locale: string, t: (k: string) => string): string {
  const r = data.card.ratings[l.run];
  const day = new Date(l.at).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  return r ? t('scorecard.fromStars').replace('{n}', String(r.stars)).replace('{date}', day) : t('scorecard.fromNote').replace('{date}', day);
}

/** The incident line (plan puan-olay-satiri): what happened, labelled with the agent that wrote it,
 *  in the look of the "From your words" line it sits beside. Never his words. */
export function incidentText(inc: ScoreIncident): string {
  return `${inc.jobs?.length ? `${inc.jobs.join(', ')} · ` : ''}${inc.text}`;
}

export function IncidentLine({ inc, className = 'mcb-muted sc-quote' }: { inc?: ScoreIncident; className?: string }) {
  const { t } = useI18n();
  if (!inc) return null;
  return (
    <p className={className} data-testid="sc-incident">
      {t('scorecard.incidentBy').replace('{who}', inc.byName)} {incidentText(inc)}
    </p>
  );
}

/** A held lesson's reason in his words: the risk filter's codes are the server's. */
export function heldWhy(flags: readonly string[] | undefined, t: (k: string) => string, rules?: Readonly<Record<string, string>>): string {
  const f = ruleFlagOf({ flags: flags ? [...flags] : undefined });
  if (f?.kind === 'rule') return rules?.[f.id] ? t('scorecard.heldRule').replace('{rule}', rules[f.id]) : t('scorecard.heldRuleBare');
  return flags && flags.length > 0 ? t('scorecard.heldWhy') : '';
}

/** A Super lesson that only repeats one of his rules: nothing was added (no Use it, no Undo). */
export const isDupLesson = (l: Pick<ScoreLesson, 'flags'>) => ruleFlagOf(l)?.kind === 'dup';

/** A held lesson's line: "Held: <why>". */
export function heldLabel(l: Pick<ScoreLesson, 'flags'>, t: (k: string) => string, rules?: Readonly<Record<string, string>>): string {
  const why = heldWhy(l.flags, t, rules);
  return `${t('scorecard.held')}${why ? `: ${why}` : ''}`;
}

export function LessonActions({ ctx, l }: { ctx: Ctx; l: ScoreLesson }) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  const canUndo = phoneAllows('POST', `/api/agents/${encodeURIComponent(ctx.slug)}/scorecard/lessons/${encodeURIComponent(l.id)}/undo`);
  return (
    <>
      {l.status === 'held' && !isDupLesson(l) && ctx.can('lessons/x/use') && (
        <button type="button" className="mcb-link" data-testid="sc-lesson-use" disabled={w.busy} onClick={() => w.send({ kind: 'use', id: l.id })}>{t('scorecard.useIt')}</button>
      )}
      {(l.status === 'active' || l.status === 'held') && !isDupLesson(l) && canUndo && (
        <button type="button" className="mcb-link" data-testid="sc-lesson-undo" disabled={w.busy} onClick={() => w.send({ kind: 'undo', id: l.id })}>{t('scorecard.undo')}</button>
      )}
      <WriteError error={w.error} />
    </>
  );
}

function Learned({ ctx, only }: { ctx: Ctx; only?: readonly ScoreLesson[] }) {
  const { t, locale } = useI18n();
  const lessons = (only ?? ctx.data.card.lessons).filter((l) => (l.status === 'active' || l.status === 'held') && !isDupLesson(l)).slice().sort((a, b) => (a.at < b.at ? 1 : -1));
  const none = !ctx.data.card.lessons.some((l) => (l.status === 'active' || l.status === 'held') && !isDupLesson(l));
  const chars = ctx.data.ownerBlockChars;
  return (
    <section className="sc-section" data-testid="sc-learned">
      <h4 className="sc-label">{t('scorecard.learned')}</h4>
      {none && <p className="mcb-muted sc-empty-line">{t('scorecard.learnedEmpty')}</p>}
      {lessons.map((l) => (
        <div key={l.id} className={`sc-lesson${l.status === 'held' ? ' is-held' : ''}`} data-testid="sc-lesson" data-status={l.status}
          title={l.status === 'held' && l.flags?.length ? l.flags.join(', ') : undefined}>
          <span className="sc-lesson-text">{l.text}</span>
          {lessonWordsOf(l, ctx.data.card.ratings) && <span className="mcb-muted sc-quote" data-testid="sc-lesson-words">{t('scorecard.fromWords')} «{lessonWordsOf(l, ctx.data.card.ratings)}»</span>}
          <IncidentLine inc={lessonIncidentOf(l, ctx.data.card.ratings)} />
          <span className="sc-lesson-meta mcb-muted">
            {l.status === 'held'
              ? heldLabel(l, t, ctx.data.rules)
              : lessonSource(l, ctx.data, locale, t)}
            {' · '}
            <LessonActions ctx={ctx} l={l} />
          </span>
        </div>
      ))}
      {chars > ctx.data.blockWarnChars && (
        <p className="mcb-muted sc-length" data-testid="sc-length">{t('scorecard.length').replace('{n}', String(chars))}</p>
      )}
    </section>
  );
}

// All work ──────────────────────────────────────────────────────────────────

/** The All-work list's filter chips (plan ai-team-alt-ekranlar, Decision 10). */
export type WorkFilter = 'all' | 'rate' | 'routine' | 'you' | 'chat' | 'general';
export const WORK_FILTERS: readonly WorkFilter[] = ['all', 'rate', 'routine', 'you', 'chat', 'general'];

/** A run "to rate": unrated while its rating request is still open. */
export function toRate(run: Pick<ScoreRun, 'rating' | 'ask'>): boolean {
  return !run.rating && run.ask === 'open';
}

/** The finished runs a chip shows, newest first as the server sends them. */
export function workRuns(runs: readonly ScoreRun[], slug: string, filter: WorkFilter): ScoreRun[] {
  const done = runs.filter((r) => r.status !== 'running' && r.status !== 'waiting');
  if (filter === 'rate') return done.filter(toRate);
  if (filter === 'routine') return done.filter((r) => runOrigin(r, slug) === 'routine');
  if (filter === 'you') return done.filter((r) => runOrigin(r, slug) === 'you');
  if (filter === 'chat' || filter === 'general') return done.filter((r) => r.subject === filter);
  return done;
}

const live = (l: ScoreLesson) => l.status === 'active' || l.status === 'held';

/** A run's lessons: its own and the card's tied to its key (a global member's key has the
 *  project prefix), once each, so a lesson always sits under the row it came from. */
export function rowLessons(run: ScoreRun, data: Pick<ScorecardData, 'card' | 'prefix'>): ScoreLesson[] {
  const keys = new Set([run.key, ratingKeyOf(run.key, data.prefix)]);
  const seen = new Set<string>();
  const out: ScoreLesson[] = [];
  for (const l of [...run.lessons, ...data.card.lessons.filter((x) => keys.has(x.run))]) {
    if (!live(l) || seen.has(l.id)) continue;
    seen.add(l.id);
    out.push(l);
  }
  return out;
}

/**
 * All work (Decision 10, approved drawing kareler/isler.png): the rating, its bars and what good
 * looks like on one line, filter chips, then one row per run (work, checks, when, your rating)
 * with its note and lesson under it. The window's All-work page and A's panel tab both draw this.
 * Every writer of the old full card stays: criteria (Edit), goal, rating, note, clear, checks,
 * lesson Use it / Undo, Start fresh.
 */
function ScoreFull({ slug, data, phone, name }: { slug: string; data: ScorecardData; phone: boolean; name: string }) {
  const { t } = useI18n();
  const fresh = useSend(slug);
  const [ref, width] = useWidth();
  const [filter, setFilter] = useState<WorkFilter>('all');
  const [critOpen, setCritOpen] = useState(false);
  const [goalEdit, setGoalEdit] = useState(false);
  const base = `/api/agents/${encodeURIComponent(slug)}/scorecard`;
  const ctx: Ctx = { slug, data, phone, can: (what) => !phone && phoneAllows('POST', `${base}/${what}`) };
  // One column on the phone and on a card narrower than two columns need (unknown width: two, as
  // drawn; the first measure settles it before a paint the eye can catch).
  const oneColumn = phone || (width !== null && width < TWO_COLUMN_MIN_PX);
  const done = workRuns(data.runs, slug, 'all');
  const shown = workRuns(data.runs, slug, filter);
  const counts = {
    all: done.length, rate: done.filter(toRate).length,
    chat: done.filter((r) => r.subject === 'chat').length, general: done.filter((r) => r.subject === 'general').length,
  };
  // Chat and General show only once there is one (a chip that always reads 0 is noise).
  const filters = WORK_FILTERS.filter((k) => (k !== 'chat' && k !== 'general') || counts[k] > 0);
  const hasCriteria = data.card.criteria.some((c) => !c.removedAt);
  // Lessons whose run is not in the list (older than the page) keep a home under it.
  const inList = new Set(done.flatMap((r) => [r.key, ratingKeyOf(r.key, data.prefix)]));
  const orphans = data.card.lessons.filter((l) => live(l) && !isDupLesson(l) && !inList.has(l.run));
  const noLessons = !data.card.lessons.some((l) => live(l) && !isDupLesson(l));
  const superCard = isSuperCard(slug);
  return (
    <div ref={ref} className={`mcb-body sc-full sc-work${oneColumn ? ' sc-full--one' : ''}${phone ? ' sc-full--phone' : ''}`}
      data-testid="sc-full" data-phone={phone ? 'true' : 'false'} data-columns={oneColumn ? '1' : '2'}>
      {data.damaged && (
        <div className="sc-damaged" role="alert" data-testid="sc-damaged">
          <span>{t('scorecard.damaged')}</span>
          {ctx.can('fresh') && <button type="button" className="mcb-link" disabled={fresh.busy} onClick={() => fresh.send({ kind: 'fresh' })}>{t('scorecard.startFresh')}</button>}
          <WriteError error={fresh.error} />
        </div>
      )}
      <WorkHead ctx={ctx} critOpen={critOpen} onCrit={() => setCritOpen((v) => !v)} goalEditing={goalEdit} onAddGoal={() => setGoalEdit(true)} name={name} />
      {!superCard && (critOpen || !hasCriteria) && <Criteria ctx={ctx} />}
      {!phone && !superCard && (goalEdit && ctx.can('goal')
        ? <GoalForm ctx={ctx} current={data.goal} onDone={() => setGoalEdit(false)} />
        : data.goal ? <GoalBand ctx={ctx} /> : null)}
      {/* The phone has no Overview: its scorecard sheet shows what the member watches, read-only. */}
      {phone && !superCard && (data.watch ?? []).length > 0 && <WatchList slug={slug} data={data} phone name={name} goalForm={() => null} />}
      {done.length > 0 && (
        <div className="sc-filters" role="group" aria-label={t('scorecard.work.filters')} data-testid="sc-filters">
          {filters.map((k) => (
            <button key={k} type="button" className="sc-filter" aria-pressed={filter === k} data-testid={`sc-filter-${k}`} onClick={() => setFilter(k)}>
              {k === 'all' ? t('scorecard.work.all').replace('{n}', String(counts.all))
                : k === 'rate' ? t('scorecard.work.toRate').replace('{n}', String(counts.rate))
                  : k === 'chat' || k === 'general' ? t(`scorecard.work.${k}`).replace('{n}', String(counts[k]))
                    : t(k === 'routine' ? 'superStage.member.panel.routine' : 'superStage.member.panel.forYou')}
            </button>
          ))}
        </div>
      )}
      <section className="sc-section sc-runs" data-testid="sc-runs" aria-label={t('superStage.member.panel.allWork')}>
        {done.length === 0 && <p className="mcb-muted">{t('scorecard.noRuns')}</p>}
        {done.length > 0 && !oneColumn && (
          <div className="sc-wrow sc-wrow--hd" aria-hidden="true">
            <span>{t('scorecard.work.colWork')}</span><span>{t('scorecard.work.colChecks')}</span>
            <span className="sc-wrow-when">{t('scorecard.work.colWhen')}</span><span>{t('scorecard.work.colRating')}</span>
          </div>
        )}
        {done.length > 0 && shown.length === 0 && <p className="mcb-muted" data-testid="sc-work-none">{t('scorecard.work.none')}</p>}
        {shown.map((r) => <WorkRow key={r.key} ctx={ctx} run={r} />)}
      </section>
      {(orphans.length > 0 || noLessons || data.ownerBlockChars > data.blockWarnChars) && <Learned ctx={ctx} only={orphans} />}
    </div>
  );
}

function WorkHead({ ctx, critOpen, onCrit, goalEditing, onAddGoal, name }: { ctx: Ctx; critOpen: boolean; onCrit: () => void; goalEditing: boolean; onAddGoal: () => void; name: string }) {
  const { t } = useI18n();
  const { average, before, bars } = ctx.data.trend;
  const word = trendWord(average, before);
  const crit = ctx.data.card.criteria.filter((c) => !c.removedAt);
  const addGoal = !ctx.phone && !isSuperCard(ctx.slug) && !ctx.data.goal && !goalEditing && ctx.can('goal');
  return (
    <section className="sc-section sc-trend sc-whead" data-testid="sc-trend">
      <div className="sc-trend-num">
        {average === null ? (
          <>
            <span className="sc-strong sc-trend-empty">{t('scorecard.noRatings')}</span>
            <span className="mcb-muted">{t('scorecard.firstRating')}</span>
          </>
        ) : (
          <>
            <span className="sc-avg" data-testid="sc-avg">{average.toFixed(1)} ★</span>
            <span className="mcb-muted sc-whead-sub">
              {t('scorecard.work.lastRuns').replace('{n}', String(bars.length))}
              {word && before !== null && (
                <>
                  {' · '}
                  <span className={`sc-trend-word is-${word}`} data-testid="sc-trend-word">{t(`scorecard.trend.${word}`).replace('{x}', before.toFixed(1))}</span>
                </>
              )}
            </span>
          </>
        )}
      </div>
      <Bars bars={bars} />
      <span className="sc-whead-sp" />
      {(crit.length > 0 || addGoal) && (
        <div className="sc-whead-good">
          {crit.length > 0 && (
            <span data-testid="sc-good-line">
              <span className="mcb-muted">{t('scorecard.work.goodLooks')}</span>{' '}
              <span className="sc-good-text">{crit.map((c) => c.text).join(' · ')}</span>
              {ctx.can('criteria') && (
                <>{' '}<button type="button" className="mcb-link" aria-expanded={critOpen} data-testid="sc-crit-edit" onClick={onCrit}>{t('scorecard.edit')}</button></>
              )}
            </span>
          )}
          {addGoal && <button type="button" className="mcb-link sc-whead-goal" data-testid="sc-goal-add" onClick={onAddGoal}>+ {t('scorecard.addGoal')}</button>}
        </div>
      )}
      <RateButton slug={ctx.slug} name={name} data={ctx.data} phone={ctx.phone} />
    </section>
  );
}

/**
 * The one free "Rate" entry (owner 28 Nov: a Rate button, General by default, a job or a chat reply
 * pickable). Every place that shows a member's score or what it learned draws this same button
 * (the full card's head, the panel's Overview, the Learned tab), so none of them can lose it.
 * `glass`: the glass phone's chat head, where it is one of the head's round glass buttons (the
 * Search beside it: same size, fill and centre line), its name read out instead of written.
 */
export function RateButton({ slug, name, data, phone, testId = 'sc-rate-open', glass = false }: {
  slug: string; name: string; data: ScorecardData; phone: boolean; testId?: string; glass?: boolean;
}) {
  const { t } = useI18n();
  const [rating, setRating] = useState(false);
  const rateBtn = useRef<HTMLButtonElement>(null);
  const canRate = phoneAllows('POST', `/api/agents/${encodeURIComponent(slug)}/scorecard/rate`);
  if (!canRate || data.damaged) return null;
  if (glass) {
    return (
      <span className="sc-rate-anchor sc-rate-anchor--glass">
        <GlassButton icon="star" label={t('scorecard.rate.title').replace('{name}', name)} expanded={rating} testId={testId} onClick={() => setRating((v) => !v)} />
        {rating && <RateDialog slug={slug} name={name} data={data} placement="sheet" onClose={() => setRating(false)} />}
      </span>
    );
  }
  return (
    <span className="sc-rate-anchor">
      <button ref={rateBtn} type="button" className="sc-rate-btn" aria-haspopup="dialog" aria-expanded={rating} data-testid={testId} onClick={() => setRating((v) => !v)}>
        <span aria-hidden="true">✎</span> {t('scorecard.rate.button')}
      </button>
      {rating && <RateDialog slug={slug} name={name} data={data} placement={phone ? 'sheet' : 'popover'} anchor={rateBtn.current} onClose={() => setRating(false)} />}
    </span>
  );
}

type Send = ReturnType<typeof useSend>;

function WorkRow({ ctx, run }: { ctx: Ctx; run: ScoreRun }) {
  const { t, locale } = useI18n();
  const w = useSend(ctx.slug);
  const [open, setOpen] = useState(false);
  const [cleared, setCleared] = useState<{ stars: number; note?: string; reading?: { quote?: string } } | null>(null);
  const r = run.rating;
  const low = !!r && r.stars <= 2;
  const goal = ctx.data.goal;
  const move = goal?.here && goal.points && typeof goal.baseline === 'number'
    ? goalMoveForRun(goal.points, run.lastAt, lowerIsBetter(goal)) : null;
  const met = checksMet(run.check);
  const allMet = !!met && met.total > 0 && met.met === met.total;
  const lessons = rowLessons(run, ctx.data);
  const viaSuper = !!run.viaSuper || !!r?.viaSuper;
  const origin = runOrigin(run, ctx.slug);
  const rate = (n: number) => { setCleared(null); w.send({ kind: 'rate', run: run.key, stars: n }); };
  const clear = () => { const was = r ? { stars: r.stars, ...(r.note ? { note: r.note } : {}), ...(r.note && r.noteBy === 'agent' ? { reading: { quote: r.noteQuote } } : {}) } : null; w.send({ kind: 'rate', run: run.key, stars: null }, () => setCleared(was)); };
  const undoClear = () => { if (cleared) w.send({ kind: 'rate', run: run.key, stars: cleared.stars, ...(cleared.note ? { note: cleared.note } : {}), ...(cleared.reading ? { reading: cleared.reading } : {}) }, () => setCleared(null)); };
  // Past its window an unrated run stops asking but can still be rated here (W3 E2).
  const notRated = !r && !cleared && run.ask !== undefined && run.ask !== 'open';
  const checkDone = run.check?.state === 'done';
  const checks = run.subject ? '' : met ? `${met.met}/${met.total}` : run.check?.state === 'running' ? t('scorecard.checking') : t('scorecard.work.notChecked');
  return (
    <div className={`sc-run sc-wrow-item${low ? ' is-low' : ''}`} data-testid="sc-run" data-run={run.key} data-origin={viaSuper ? 'super' : origin}
      data-rated={r ? 'true' : 'false'} data-via-super={viaSuper ? 'true' : undefined} data-judged={r?.judged ? 'true' : undefined}>
      <div className="sc-wrow">
        <button type="button" className="sc-wrow-work sc-run-open" aria-expanded={open} data-testid="sc-run-open" onClick={() => setOpen((v) => !v)}>
          <span className="sc-strong sc-wrow-title">{run.subject === 'general' ? t('scorecard.subject.general') : run.title}</span>
          <span className="mcb-muted sc-wrow-origin">
            {run.subject ? (
              <>
                <span className="sc-run-chip" data-testid={`sc-run-${run.subject}`}>{t(`scorecard.subject.${run.subject}`)}</span>
                {' '}{run.subject === 'general' ? t('scorecard.subject.generalSub') : timeOf(run.lastAt)}
              </>
            ) : viaSuper ? <span className="sc-run-chip" data-testid="sc-run-super">{t('scorecard.superJob')}</span> : originWord(origin, t)}
          </span>
          <RunSub met={null} move={move} unit={goal?.unit} via={r?.via} fromChat={!!r && r.by !== 'owner' && !r.judged} />
        </button>
        <span className={`sc-wrow-checks${allMet ? ' is-good' : ''}`} data-testid="sc-wrow-checks">{checks}</span>
        <span className="mcb-muted sc-wrow-when">{runDay(run.lastAt, locale, t)}</span>
        <Stars value={r?.stars ?? 0} judged={!!r?.judged} label={r?.judged ? t('scorecard.superRating') : t('scorecard.rateRun')} disabled={w.busy} onRate={rate} />
      </div>
      <div className="sc-wrow-more">
        {notRated && <span className="mcb-muted sc-run-notrated" data-testid="sc-not-rated">{t('scorecard.notRated')}</span>}
        {cleared && !r && <ClearedUndo onUndo={undoClear} busy={w.busy} />}
        {r && <RatedDetail ctx={ctx} run={run} w={w} onClear={clear} lessons={lessons} full={open} />}
        {!run.subject && (open || !checkDone) && <CheckLine ctx={ctx} run={run} w={w} />}
        {!r && lessons.map((l) => <RunLesson key={l.id} ctx={ctx} l={l} />)}
      </div>
      <WriteError error={w.error} />
    </div>
  );
}

function RunSub({ met, move, unit, via, fromChat }: { met: { met: number; total: number } | null; move: { delta: number; good: boolean } | null; unit?: string | null; via?: ScoreRating['via']; fromChat?: boolean }) {
  const { t } = useI18n();
  const tg = via === 'telegram';
  // His words in a chat, recorded for him (plan serbest-puan): the same row, one small mark.
  const chat = !tg && !!fromChat;
  if (!met && !move && !tg && !chat) return null;
  return (
    <span className="mcb-muted sc-run-sub">
      {tg && <span data-testid="sc-from-telegram">{t('scorecard.ratedFromTelegram')}</span>}
      {chat && <span data-testid="sc-from-chat">{t('scorecard.ratedFromChat')}</span>}
      {(tg || chat) && (met || move) && ' · '}
      {met && t('scorecard.checksMet').replace('{n}', String(met.met)).replace('{total}', String(met.total))}
      {met && move && ' · '}
      {move && (
        <span className={move.good ? 'is-good' : 'is-bad'} data-testid="sc-run-goal">
          {t('scorecard.goalMove')} {move.delta < 0 ? '▼' : '▲'} {formatValue(Math.abs(move.delta), unit)}
        </span>
      )}
    </span>
  );
}

function RunLesson({ ctx, l }: { ctx: Ctx; l: ScoreLesson }) {
  const { t } = useI18n();
  return (
    <div className="sc-run-lesson" data-testid="sc-run-lesson" data-status={l.status} title={l.status === 'held' && l.flags?.length ? l.flags.join(', ') : undefined}>
      <span className="sc-accent sc-strong">{l.status === 'held' && !isDupLesson(l) ? heldLabel(l, t, ctx.data.rules) : t('scorecard.learnedShort')}</span>
      <span className="sc-lesson-text" data-testid={isDupLesson(l) ? 'sc-lesson-dup' : undefined}>{isDupLesson(l) ? t('scorecard.heldDup') : l.text}</span>
      <span className="sc-run-lesson-act"><LessonActions ctx={ctx} l={l} /></span>
    </div>
  );
}

function RatedDetail({ ctx, run, w, onClear, lessons, full = true }: { ctx: Ctx; run: ScoreRun; w: Send; onClear: () => void; lessons: ScoreLesson[]; full?: boolean }) {
  const { t } = useI18n();
  const r = run.rating!;
  // Each lesson sits under the words it came from: his note's (no slot) under his note, a
  // correction's (slot c:<id>) under that correction; one whose correction is gone stays at the end.
  const corrections = r.corrections ?? [];
  const bySlot = (slot: string) => lessons.filter((l) => l.slot === slot);
  const placed = new Set(corrections.map((c) => `c:${c.id}`));
  const own = lessons.filter((l) => !l.slot || !placed.has(l.slot));
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const draft = r.draft;
  // The field opens on the note as it is NOW (one added from the chat meanwhile included).
  const edit = () => { setNote(r.note ?? ''); setEditing(true); };
  const save = (e: FormEvent) => {
    e.preventDefault();
    w.send({ kind: 'rate', run: run.key, stars: r.stars, note: note.trim() }, () => setEditing(false));
  };
  return (
    <div className="sc-rated" onPointerDown={stop}>
      {editing ? (
        <form className="sc-note-form" onSubmit={save}>
          <textarea maxLength={2000} rows={2} value={note} onChange={(e) => setNote(e.target.value)} data-testid="sc-note-input"
            placeholder={t('scorecard.notePlaceholder')} />
          <span className="sc-form-actions">
            <button type="button" className="mcb-link" onClick={() => setEditing(false)}>{t('superStage.member.cards.cancel')}</button>
            <button type="submit" className="sc-btn" disabled={w.busy} data-testid="sc-note-save">{t('scorecard.save')}</button>
          </span>
        </form>
      ) : r.note ? (
        <div className="sc-note" data-testid="sc-note">
          <span><span className="sc-strong">{r.noteBy === 'agent' ? t('scorecard.agentNote') : t('scorecard.yourNote')}</span> {r.noteBy === 'agent' ? r.note : `“${r.note}”`}</span>
          <button type="button" className="mcb-link" onClick={edit}>{t('scorecard.edit')}</button>
        </div>
      ) : full ? (
        <button type="button" className="mcb-link sc-add-note" data-testid="sc-add-note" onClick={edit}>{t('scorecard.addNote')}</button>
      ) : null}
      {r.quote && r.judged && (
        <p className="sc-judged-row" data-testid="sc-judged">
          <span><span className="sc-strong">{t('scorecard.superRating')}</span> {t('scorecard.fromYourWords')} «{r.quote}»</span>
          {' · '}
          {/* His tap on the stars above replaces the Super's reading (judged cleared, his words kept). */}
          <button type="button" className="mcb-link" data-testid="sc-judged-change"
            onClick={(e) => (e.currentTarget.closest('.sc-run')?.querySelector<HTMLButtonElement>('button.sc-star[aria-checked="true"]'))?.focus()}>
            {t('scorecard.change')}
          </button>
        </p>
      )}
      {r.quote && !r.judged && <p className="mcb-muted sc-quote" data-testid="sc-quote">{t('scorecard.fromWords')} «{r.quote}»</p>}
      <IncidentLine inc={r.incident} />
      {own.map((l) => <RunLesson key={l.id} ctx={ctx} l={l} />)}
      {corrections.map((c) => (
        <Fragment key={c.id}>
          <CorrectionRow ctx={ctx} run={run} c={c} rating={r} w={w} />
          <IncidentLine inc={c.incident} />
          {bySlot(`c:${c.id}`).map((l) => <RunLesson key={l.id} ctx={ctx} l={l} />)}
        </Fragment>
      ))}
      {draft?.state === 'running' && <p className="mcb-muted" data-testid="sc-draft-running">{t('scorecard.drafting')}</p>}
      {draft?.state === 'failed' && (
        <p className="sc-failed" data-testid="sc-draft-failed" title={draft.lastError}>
          {draftFailedLine(t, draft.lastError)}
          {ctx.can('draft') && <> · <button type="button" className="mcb-link" disabled={w.busy} onClick={() => w.send({ kind: 'draft', run: run.runKey })}>{t('scorecard.tryAgain')}</button></>}
        </p>
      )}
      {full && (
        <span className="sc-rated-acts">
          {ctx.can('move') && <MoveTo ctx={ctx} run={run} />}
          <button type="button" className="sc-clear mcb-link" data-testid="sc-clear" disabled={w.busy} onClick={onClear}>
            {t('scorecard.clear')}
          </button>
        </span>
      )}
    </div>
  );
}

/** Why a lesson could not be drafted, in his words (the job's `lastError`), after the failed line. */
function draftFailedLine(t: (k: string) => string, lastError: string | undefined): string {
  const why = !lastError ? null
    : lastError === 'added words' ? 'added'
    : lastError === 'timed out' ? 'timeout'
    : lastError === 'stopped before it finished' ? 'stopped'
    : lastError === 'unusable answer' ? 'unreadable'
    : lastError === 'claude not signed in' ? 'signin'
    : lastError === 'rate limited' ? 'limited'
    : 'failed';
  return why ? `${t('scorecard.draftFailed')}: ${t(`scorecard.draftWhy.${why}`)}` : t('scorecard.draftFailed');
}

/** "Move to…" (plan serbest-puan §1): a rating he gave the wrong job goes where it belongs, with
 *  its note and lesson. The places are the Rate window's own list. */
function MoveTo({ ctx, run }: { ctx: Ctx; run: ScoreRun }) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState('general');
  const places = rateTargets(ctx.data).filter((p) => p.value !== `run:${run.key}` && !p.rated);
  if (!open) return <button type="button" className="mcb-link" data-testid="sc-move" onClick={() => setOpen(true)}>{t('scorecard.move')}</button>;
  const target = to === 'general' ? 'general' : to.slice(to.indexOf(':') + 1);
  return (
    <form className="sc-move-form" data-testid="sc-move-form" onSubmit={(e) => { e.preventDefault(); w.send({ kind: 'move', from: run.key, to: target }, () => setOpen(false)); }}>
      <label className="sc-field">
        <span className="sc-label">{t('scorecard.move.label')}</span>
        <TargetSelect value={to} onChange={setTo} places={places} testId="sc-move-to" withGeneral={run.subject !== 'general'} />
      </label>
      <span className="sc-form-actions">
        <button type="button" className="mcb-link" onClick={() => setOpen(false)}>{t('superStage.member.cards.cancel')}</button>
        <button type="submit" className="sc-btn" disabled={w.busy || (to === 'general' && run.subject === 'general')} data-testid="sc-move-save">{t('scorecard.move.submit')}</button>
      </span>
      <WriteError error={w.error} />
    </form>
  );
}

/** A clock time ("21:58") for a chat row's line. */
function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** One thing a rating can be about, as the Rate window's and Move's list shows it. */
export interface RateTarget { value: string; group: 'chat' | 'run'; title: string; at: string; rated: boolean; stars?: number }

/** The member's chat replies and finished runs a rating can name, each list newest first. */
export function rateTargets(data: Pick<ScorecardData, 'replies' | 'runs' | 'card'>): RateTarget[] {
  const chats: RateTarget[] = (data.replies ?? []).map((r: ScoreReply) => ({
    value: `run:${r.key}`, group: 'chat', title: r.title, at: r.at, rated: r.rated, stars: data.card.ratings[r.runKey]?.stars,
  }));
  const runs: RateTarget[] = data.runs.filter((r) => !r.subject && r.status !== null && TERMINAL.has(r.status)).map((r) => ({
    value: `run:${r.key}`, group: 'run', title: r.title, at: r.lastAt, rated: !!r.rating, stars: r.rating?.stars,
  }));
  return [...chats, ...runs];
}

function TargetSelect({ value, onChange, places, testId, withGeneral = true, thisReply }: {
  value: string; onChange: (v: string) => void; places: RateTarget[]; testId: string; withGeneral?: boolean; thisReply?: string;
}) {
  const { t, locale } = useI18n();
  const label = (p: RateTarget) => `${p.title} · ${runDay(p.at, locale, t)}${p.group === 'chat' ? ` ${timeOf(p.at)}` : ''}${p.stars ? ` · ${'★'.repeat(p.stars)}` : ''}`;
  const chats = places.filter((p) => p.group === 'chat');
  const runs = places.filter((p) => p.group === 'run');
  return (
    <select className="sc-select" value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId}>
      {thisReply !== undefined && <option value="this">{t('scorecard.rate.thisReply').replace('{title}', thisReply)}</option>}
      {withGeneral && <option value="general">{t('scorecard.rate.general')}</option>}
      {chats.length > 0 && <optgroup label={t('scorecard.rate.chats')}>{chats.map((p) => <option key={p.value} value={p.value}>{label(p)}</option>)}</optgroup>}
      {runs.length > 0 && <optgroup label={t('scorecard.rate.runs')}>{runs.map((p) => <option key={p.value} value={p.value}>{label(p)}</option>)}</optgroup>}
    </select>
  );
}

/**
 * The Rate window (plan serbest-puan, the owner's pick: B made simpler, an App Store "Write a
 * Review"): which job (General by default, or one of its chat replies or runs), five stars, a note
 * that becomes a lesson, one Submit. The Scorecard's Rate button opens it as a popover; a chat
 * reply's Rate opens it as a sheet with that reply chosen.
 */
export function RateDialog({ slug, name, data, placement, onClose, reply, anchor, onRated }: {
  slug: string; name: string; data: ScorecardData; placement: 'popover' | 'sheet'; onClose: () => void;
  /** The button a popover hangs under (read once, when it opens). */
  anchor?: HTMLElement | null;
  /** Opened from a chat reply: that reply, found by its text in its session's transcript. */
  reply?: { sessionId: string; text: string; title: string };
  /** A rating of `reply` was stored under this key (the server's `runKey`). */
  onRated?: (runKey: string) => void;
}) {
  const { t } = useI18n();
  const w = useSend(slug);
  const [about, setAbout] = useState(reply ? 'this' : 'general');
  const [stars, setStars] = useState(0);
  const [note, setNote] = useState('');
  const places = rateTargets(data);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!stars) return;
    const text = note.trim();
    if (about === 'general') w.send({ kind: 'rateNew', about: { general: true }, stars, ...(text ? { note: text } : {}) }, onClose);
    else if (about === 'this' && reply) {
      w.send({ kind: 'rateNew', about: { chat: { sessionId: reply.sessionId, text: reply.text } }, stars, ...(text ? { note: text } : {}) }, (out) => {
        const k = out && typeof out === 'object' ? (out as { runKey?: unknown }).runKey : undefined;
        if (typeof k === 'string') onRated?.(k);
        onClose();
      });
    }
    else w.send({ kind: 'rate', run: about.slice(4), stars, ...(text ? { note: text } : {}) }, onClose);
  };
  const title = t('scorecard.rate.title').replace('{name}', name);
  // Drawn on the page itself (a portal): a card or a chat can sit in a transformed or clipped box,
  // where a fixed window would neither centre on the screen nor stay above its neighbours.
  const [at] = useState<CSSProperties | undefined>(() => {
    if (placement !== 'popover' || !anchor) return undefined;
    const r = anchor.getBoundingClientRect();
    return { top: r.bottom + 8, right: Math.max(16, window.innerWidth - r.right) };
  });
  return createPortal(
    <>
      <div className={`sc-rate-scrim${placement === 'sheet' ? ' is-dim' : ''}`} onClick={onClose} aria-hidden="true" />
      <form className={`sc-rate-dialog sc-rate-dialog--${at ? 'popover' : 'sheet'}`} style={at} role="dialog" aria-modal="true" aria-label={title} data-testid="sc-rate-dialog"
        onSubmit={submit} onPointerDown={stop} onClick={stop}>
        <h3 className="sc-rate-title">{title}</h3>
        <label className="sc-field">
          <span className="sc-label">{t('scorecard.rate.about')}</span>
          <TargetSelect value={about} onChange={setAbout} places={places} testId="sc-rate-about" thisReply={reply ? reply.title : undefined} />
        </label>
        <Stars value={stars} big label={title} disabled={w.busy} onRate={setStars} />
        <textarea className="sc-rate-note" maxLength={2000} rows={3} value={note} onChange={(e) => setNote(e.target.value)} data-testid="sc-rate-note"
          placeholder={t('scorecard.notePlaceholder')} />
        <span className="sc-rate-foot">
          <span className="mcb-muted sc-rate-hint">{t('scorecard.rate.hint').replace('{name}', name)}</span>
          <button type="button" className="mcb-link" onClick={onClose}>{t('superStage.member.cards.cancel')}</button>
          <button type="submit" className="sc-btn" disabled={w.busy || !stars} data-testid="sc-rate-submit">{t('scorecard.rate.submit')}</button>
        </span>
        <WriteError error={w.error} />
      </form>
    </>,
    document.body,
  );
}

/**
 * Whose stars a rating holds, in words (W3 E12): a judged rating is the Super's reading of his words,
 * never "you rated", and one tap of his makes it his. Every rating line says it through this one.
 */
function ratedLine(t: (k: string) => string, r: ScoreRating, kind: 'rated' | 'kept'): string {
  const n = String(r.stars);
  if (kind === 'kept') return t(r.judged ? 'scorecard.keptSuper' : 'scorecard.keptYours').replace('{n}', n);
  return r.judged ? `${t('scorecard.superRated').replace('{n}', n)} · ${t('scorecard.tapToOwn')}` : t('scorecard.youRated').replace('{n}', n);
}

/** W3 E13: his words the Super noted beside his own note; the stars and his note stay as they were. */
function CorrectionRow({ ctx, run, c, rating, w }: { ctx: Ctx; run: ScoreRun; c: ScoreCorrection; rating: ScoreRating; w: Send }) {
  const { t } = useI18n();
  const d = c.draft;
  return (
    <div className="sc-correction" data-testid="sc-correction" data-id={c.id}>
      {c.noteBy === 'agent'
        ? <span><span className="sc-strong">{t('scorecard.agentNote')}</span> {c.note}</span>
        : <span><span className="sc-strong">{t('scorecard.superNoted')}</span> «{c.note}»</span>}
      <span className="mcb-muted"> · {ratedLine(t, rating, 'kept')}</span>
      {d?.state === 'running' && <span className="mcb-muted" data-testid="sc-correction-running"> · {t('scorecard.drafting')}</span>}
      {d?.state === 'failed' && (
        <span className="sc-failed" data-testid="sc-correction-failed" title={d.lastError}>
          {' · '}{draftFailedLine(t, d.lastError)}
          {ctx.can('draft') && <> · <button type="button" className="mcb-link" disabled={w.busy} onClick={() => w.send({ kind: 'draft', run: run.runKey, slot: `c:${c.id}` })}>{t('scorecard.tryAgain')}</button></>}
        </span>
      )}
    </div>
  );
}

function CheckLine({ ctx, run, w }: { ctx: Ctx; run: ScoreRun; w: Send }) {
  const { t } = useI18n();
  const c = run.check;
  const hasCriteria = ctx.data.card.criteria.some((x) => !x.removedAt);
  const canCheck = ctx.can('check');
  const canFlip = ctx.can('verdict');
  if (!c) {
    if (!hasCriteria || !canCheck || run.status !== 'ok') return null;
    return (
      <p className="mcb-muted sc-check" data-testid="sc-check-none">
        {t('scorecard.notChecked')} · <button type="button" className="mcb-link" disabled={w.busy} onClick={() => w.send({ kind: 'check', run: run.runKey })}>{t('scorecard.check')}</button>
      </p>
    );
  }
  if (c.state === 'running') return <p className="mcb-muted sc-check" data-testid="sc-check-running">{t('scorecard.checking')}</p>;
  if (c.state === 'no_text') return <p className="mcb-muted sc-check" data-testid="sc-check-notext">{t('scorecard.noText')}</p>;
  if (c.state === 'failed') {
    return (
      <p className="sc-failed sc-check" data-testid="sc-check-failed" title={c.lastError}>
        {t('scorecard.checkFailed')}
        {canCheck && <> · <button type="button" className="mcb-link" disabled={w.busy} onClick={() => w.send({ kind: 'check', run: run.runKey })}>{t('scorecard.tryAgain')}</button></>}
      </p>
    );
  }
  return (
    <span className="sc-chips" data-testid="sc-chips">
      {c.verdicts.map((v) => {
        const cls = v.met === true ? 'is-met' : v.met === false ? 'is-miss' : 'is-unset';
        const mark = v.met === true ? '✓' : v.met === false ? '✗' : '?';
        return canFlip ? (
          <button key={v.id} type="button" className={`sc-chip ${cls}`} title={v.why ?? v.text} data-testid="sc-chip" data-by={v.by} disabled={w.busy}
            onClick={() => w.send({ kind: 'verdict', run: run.runKey, id: v.id, met: nextVerdict(v.met) })}>{mark} {v.text}</button>
        ) : (
          <span key={v.id} className={`sc-chip ${cls}`} title={v.why ?? v.text} data-testid="sc-chip">{mark} {v.text}</span>
        );
      })}
    </span>
  );
}

// ─── Stars under a run in the member's chat (RunFoot) ────────────────────────────

/**
 * Stars and a note under a finished run in the member's chat (W3 C14); reads the card's shared
 * cache by the run's key, so a run older than the card's run list still draws. An unrated run asks
 * while its request is open (`askState`), and past the window shows nothing; a rating stays.
 */
/** A rating's note: his words in quotes, his agent's reading (owner 2026-12-16) as plain text. */
function NoteText({ r, className }: { r: Pick<ScoreRating, 'note' | 'noteBy'>; className: string }) {
  return <span className={className} data-testid="rating-note" data-by={r.noteBy ?? 'owner'}>{r.noteBy === 'agent' ? r.note : `“${r.note}”`}</span>;
}

export function RunStars({ member, sessionKey, request, reply }: {
  member: string; sessionKey: string;
  /** Under a chat reply (drawing oy-super-yanit): set off from the reply by a dashed rule. */
  reply?: boolean;
  /** The run's request facts from the history read (absent: an older server, no request row). */
  request?: { eligible: boolean; endedAt: string };
}) {
  const { t } = useI18n();
  const q = useScorecard(member);
  const w = useSend(member);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const [cleared, setCleared] = useState<{ stars: number; note?: string; reading?: { quote?: string } } | null>(null);
  const data = q.data;
  if (!data) return null;
  const key = ratingKeyOf(sessionKey, data.prefix);
  const r: ScoreRating | null = data.card.ratings[key] ?? null;
  const state = askState(request, r, Date.now());
  // Quiet stars under every answer he may rate (owner r6, 26 Nov: ChatGPT's feedback under an
  // answer): no words asking, and no 72-hour window on the Mac; the request facts still decide
  // which answers are rateable at all.
  if (!r && !cleared && !request?.eligible) return null;
  const lessons = data.card.lessons.filter((l) => l.run === key && (l.status === 'active' || l.status === 'held'));
  const canUndo = (id: string) => phoneAllows('POST', `/api/agents/${encodeURIComponent(member)}/scorecard/lessons/${encodeURIComponent(id)}/undo`);
  // Stars only: the server keeps the stored note (an absent note never erases it).
  const rate = (n: number) => { setCleared(null); w.send({ kind: 'rate', run: sessionKey, stars: n }); };
  const clear = () => { const was = r ? { stars: r.stars, ...(r.note ? { note: r.note } : {}), ...(r.note && r.noteBy === 'agent' ? { reading: { quote: r.noteQuote } } : {}) } : null; w.send({ kind: 'rate', run: sessionKey, stars: null }, () => setCleared(was)); };
  const undoClear = () => { if (cleared) w.send({ kind: 'rate', run: sessionKey, stars: cleared.stars, ...(cleared.note ? { note: cleared.note } : {}), ...(cleared.reading ? { reading: cleared.reading } : {}) }, () => setCleared(null)); };
  return (
    <div className={`sc-runstars${r || cleared ? '' : ' sc-runstars--quiet'}${reply ? ' sc-runstars--reply' : ''}`} data-testid="run-stars" data-run={sessionKey} data-ask={state}>
      <span className="sc-runstars-row">
        <Stars value={r?.stars ?? 0} judged={!!r?.judged} label={r?.judged ? t('scorecard.superRating') : t('scorecard.rateRun')} disabled={w.busy} onRate={rate} />
        {!r && cleared && <ClearedUndo onUndo={undoClear} busy={w.busy} />}
        {r && <span className="mcb-muted" data-testid="run-stars-rated">{ratedLine(t, r, 'rated')}{r.via === 'telegram' ? ` · ${t('scorecard.fromTelegram')}` : ''}</span>}
        {r && !r.note && !noting && <button type="button" className="mcb-link" data-testid="run-stars-note" onClick={() => setNoting(true)}>{t('scorecard.addNote')}</button>}
      </span>
      {r?.note && <NoteText r={r} className="sc-runstars-note" />}
      {r?.note && r.noteBy === 'agent' && r.noteQuote && <span className="sc-runstars-words" data-testid="run-stars-words">{t('scorecard.yourWords')} «{r.noteQuote}»</span>}
      {noting && r && (
        <form className="sc-note-form" onSubmit={(e) => { e.preventDefault(); w.send({ kind: 'rate', run: sessionKey, stars: r.stars, note: note.trim() }, () => { setNoting(false); setNote(''); }); }}>
          <textarea maxLength={2000} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('scorecard.notePlaceholder')} data-testid="run-stars-note-input" />
          <span className="sc-form-actions">
            <button type="button" className="mcb-link" onClick={() => setNoting(false)}>{t('superStage.member.cards.cancel')}</button>
            <button type="submit" className="sc-btn" disabled={w.busy}>{t('scorecard.save')}</button>
          </span>
        </form>
      )}
      {lessons.map((l) => (
        <span key={l.id} className="sc-run-lesson" data-testid="run-stars-lesson">
          <span className="sc-accent sc-strong">{l.status === 'held' && !isDupLesson(l) ? t('scorecard.held') : t('scorecard.learnedShort')}</span>
          <span className="sc-lesson-text">{isDupLesson(l) ? t('scorecard.heldDup') : l.text}</span>
          {canUndo(l.id) && !isDupLesson(l) && <button type="button" className="mcb-link" disabled={w.busy} onClick={() => w.send({ kind: 'undo', id: l.id })}>{t('scorecard.undo')}</button>}
        </span>
      ))}
      {r && (
        <button type="button" className="mcb-link sc-clear sc-runstars-clear" data-testid="run-stars-clear" disabled={w.busy} onClick={clear}>{t('scorecard.clear')}</button>
      )}
      <WriteError error={w.error} />
    </div>
  );
}

// ─── The member panel (plan uye-ekrani-jakob r6) ─────────────────────────────────

/** The head's rating chip: "★ 4.3 · 12 rated" (its trend in the title). Nothing before the first rating. */
function ScoreHeadline({ data, onOpen }: { data: ScorecardData; onOpen?: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (data.trend.average === null) setOpen(false); }, [data.trend.average]);
  const { average, before, count } = data.trend;
  if (average === null) return null;
  const word = trendWord(average, before);
  const trend = word && before !== null ? t(`scorecard.trend.${word}`).replace('{x}', before.toFixed(1)) : undefined;
  return (
    <>
      <button type="button" ref={btn} className="member-chip member-head-rating sc-head-btn" data-testid="sc-headline" data-trend={word ?? undefined} title={trend}
        aria-haspopup={onOpen ? undefined : 'dialog'} aria-expanded={onOpen ? undefined : open} onClick={() => (onOpen ? onOpen() : setOpen((v) => !v))}>
        <span className="member-head-star" aria-hidden="true">★</span>
        <span className="member-head-avg" data-testid="sc-headline-avg">{average.toFixed(1)}</span>
        <span>· {t('superStage.member.panel.ratedN').replace('{n}', String(count))}</span>
      </button>
      {open && <RatingsList data={data} anchor={btn.current} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Every rating the member got, newest first: stars, his note, which job, when, whose reading. */
export function ratingRows(ratings: Record<string, ScoreRating>): Array<{ key: string; rating: ScoreRating }> {
  return Object.entries(ratings)
    .filter(([, r]) => r && Number.isInteger(r.stars))
    .map(([key, rating]) => ({ key, rating }))
    .sort((a, b) => (Date.parse(b.rating.at) || 0) - (Date.parse(a.rating.at) || 0));
}

function RatingsList({ data, anchor, onClose }: { data: ScorecardData; anchor: HTMLElement | null; onClose: () => void }) {
  const { t, locale } = useI18n();
  const rows = ratingRows(data.card.ratings);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // A narrow screen (a phone) gets the centred sheet: a popover hung from the chip would run off the left edge.
  const [at] = useState<CSSProperties | undefined>(() => {
    if (!anchor || window.innerWidth < 640) return undefined;
    const r = anchor.getBoundingClientRect();
    return { top: r.bottom + 8, right: Math.max(16, window.innerWidth - r.right) };
  });
  const title = t('scorecard.ratings.title');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); return () => anchor?.focus(); }, [anchor]);
  return createPortal(
    <>
      <div className={`sc-rate-scrim${at ? '' : ' is-dim'}`} onClick={onClose} aria-hidden="true" />
      <div ref={box} tabIndex={-1} className={`sc-rate-dialog sc-rate-dialog--${at ? 'popover' : 'sheet'} sc-ratings`} style={at} role="dialog" aria-modal="true" aria-label={title} data-testid="sc-ratings" onPointerDown={stop} onClick={stop}>
        <div className="sc-ratings-head">
          <h3 className="sc-rate-title">{title}</h3>
          <button type="button" className="mcb-link" onClick={onClose}>{t('scorecard.ratings.close')}</button>
        </div>
        {rows.length === 0 ? <p className="mcb-muted" data-testid="sc-ratings-empty">{t('scorecard.ratings.empty')}</p> : (
          <ul className="sc-ratings-list">
            {rows.map(({ key, rating: r }) => (
              <li key={key} className="sc-ratings-row" data-testid="sc-ratings-row">
                <span className="sc-ratings-top">
                  <Stars value={r.stars} judged={!!r.judged} label={ratedLine(t, r, 'rated')} />
                  <span className="mcb-muted">{runDay(r.at, locale, t)}</span>
                </span>
                {(r.note || r.quote) && <span className="sc-ratings-note">{r.note ?? r.quote}</span>}
                <span className="mcb-muted sc-ratings-meta">
                  {r.subject === 'general' ? t('scorecard.subject.general') : r.title}
                  {' · '}{r.judged ? t('scorecard.ratings.judged') : t('scorecard.ratings.own')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>,
    document.body,
  );
}

/** A money unit written as its sign ("USD" reads "$"), so the card says "$29.82". */
export function goalValue(v: number, unit: string | null | undefined): string {
  const sign: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', TRY: '₺', TL: '₺' };
  return formatValue(v, unit ? sign[unit.toUpperCase()] ?? unit : unit);
}

/** How far the goal has come from where it started (0..1), and what is still to go. */
export function goalProgress(g: Pick<ScoreGoal, 'baseline' | 'target' | 'latest'>): { done: number; left: number; reached: boolean } | null {
  if (typeof g.latest !== 'number' || typeof g.target !== 'number') return null;
  const base = typeof g.baseline === 'number' ? g.baseline : g.latest;
  const span = g.target - base;
  const done = span === 0 ? 1 : Math.max(0, Math.min(1, (g.latest - base) / span));
  const lower = g.target < base;
  const reached = lower ? g.latest <= g.target : g.latest >= g.target;
  return { done: reached ? 1 : done, left: reached ? 0 : Math.abs(g.target - g.latest), reached };
}

/** A reading older than this is said in the warning colour ("Last read 21 Nov · 7 days ago"). */
export const GOAL_STALE_DAYS = 2;

/**
 * The goal as Overview's one dominant card (plan uye-profil A, item 2): its name and which way
 * is good, the latest value big with the target beside it, the change since he set it, what is
 * still to go, a bar from where it started, the series with the target dashed, and when it was
 * last read (old readings in the warning colour) with "Read now". A missing, moved or gone goal
 * falls back to the full card's own band (add, "lives in <project>", gone + Remove).
 */
function GoalCard({ ctx }: { ctx: Ctx }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const g = ctx.data.goal;
  const start = useStartLabSyncJob();
  const job = useLabSyncJob();
  const [reading, setReading] = useState(false);
  const running = job.data?.status === 'running';
  useEffect(() => {
    if (reading && !start.isPending && !running) { setReading(false); refreshScorecard(qc, ctx.slug); }
  }, [reading, running, start.isPending, qc, ctx.slug]);
  if (!g || !g.here || g.gone || typeof g.latest !== 'number' || typeof g.target !== 'number') {
    return g || ctx.can('goal') ? <div className="member-goal-card member-goal-card--band" data-testid="sc-goal-card" data-state="band"><GoalBand ctx={ctx} /></div> : null;
  }
  const lower = lowerIsBetter(g);
  const change = goalChange(g);
  const prog = goalProgress(g)!;
  const title = unitWithPart(g.title ?? g.insight, g.part);
  const cut = title.indexOf(' · ');
  const pts = (g.points ?? []).filter((p) => Number.isFinite(p.v)).sort((a, b) => (a.t < b.t ? -1 : 1));
  const lastAt = pts.length > 0 ? pts[pts.length - 1].t : null;
  const days = lastAt ? Math.floor((Date.now() - Date.parse(lastAt)) / 86_400_000) : null;
  const stale = days !== null && days > GOAL_STALE_DAYS;
  const since = g.linkedAt ? new Date(g.linkedAt).toLocaleDateString(locale, { day: 'numeric', month: 'short' }) : null;
  const canRead = !ctx.phone && phoneAllows('POST', '/api/lab/sync-jobs');
  const base = typeof g.baseline === 'number' ? g.baseline : g.latest;
  return (
    <section className="member-goal-card" data-testid="sc-goal-card" data-lower={lower ? 'true' : 'false'} aria-label={title}>
      <div className="mgc-top">
        <span className="mgc-name" title={title}>{cut > 0 ? <><b>{title.slice(0, cut)}</b> · {title.slice(cut + 3)}</> : <b>{title}</b>}</span>
        <span className="mgc-dir" data-testid="sc-goal-dir">{t(lower ? 'scorecard.lowerBetter' : 'scorecard.higherBetter')}</span>
      </div>
      <div className="mgc-big">
        <span className="mgc-value" data-testid="sc-goal-latest">{goalValue(g.latest, g.unit)}</span>
        <span className="mgc-target">{t('scorecard.targetX').replace('{x}', goalValue(g.target, g.unit))}</span>
      </div>
      <div className="mgc-moves">
        {change && (
          <span className={`mgc-delta ${change.good ? 'is-good' : 'is-bad'}`} data-testid="sc-goal-change">
            {change.abs < 0 ? '↓' : '↑'} {change.pct === null ? goalValue(Math.abs(change.abs), g.unit) : `${Math.abs(Math.round(change.pct))}%`}
            {since ? ` ${t('scorecard.sinceDate').replace('{date}', since)}` : ''}
          </span>
        )}
        <span className="mgc-left" data-testid="sc-goal-left">
          {prog.reached ? t('scorecard.targetReached') : t('scorecard.stillToGo').replace('{x}', goalValue(prog.left, g.unit))}
        </span>
      </div>
      <div className="mgc-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(prog.done * 100)}
        aria-label={t('scorecard.ofTheWay').replace('{n}', String(Math.round(prog.done * 100)))}>
        <span style={{ width: `${Math.round(prog.done * 100)}%` }} />
      </div>
      <div className="mgc-bar-l">
        <span>{t('scorecard.startX').replace('{x}', goalValue(base, g.unit))}</span>
        <span>{t('scorecard.ofTheWay').replace('{n}', String(Math.round(prog.done * 100)))}</span>
        <span>{goalValue(g.target, g.unit)}</span>
      </div>
      {pts.length >= 2 && <GoalLine points={pts} runs={[]} target={g.target} lower={lower} />}
      <div className="mgc-foot">
        {lastAt ? (
          <span className={stale ? 'mgc-stale' : undefined} data-testid="sc-goal-read" data-stale={stale ? 'true' : 'false'}>
            {t('scorecard.lastRead').replace('{date}', new Date(lastAt).toLocaleDateString(locale, { day: 'numeric', month: 'short' }))}
            {days !== null && days > 0 ? ` · ${t('scorecard.daysAgo').replace('{n}', String(days))}` : ` · ${t('scorecard.today')}`}
          </span>
        ) : <span />}
        {canRead && (
          <button type="button" className="mcb-link mgc-read" data-testid="sc-goal-read-now" disabled={reading || running}
            onClick={() => { setReading(true); start.mutate({ force: 'user', slugs: [g.insight] }, { onError: () => setReading(false) }); }}>
            {reading || running ? t('scorecard.reading') : t('scorecard.readNow')}
          </button>
        )}
      </div>
      {start.error && <WriteError error={(start.error as Error).message || t('scorecard.writeFailed')} />}
    </section>
  );
}

/**
 * Overview's goal card and, under it, what the member also watches (plan uye-insight-izleme C9,
 * owner layout A). With no goal and nothing watched the watch card's empty band ("+ Watch an
 * insight") stands alone, replacing "+ Add a goal".
 */
function GoalAndWatch({ ctx, name }: { ctx: Ctx; name: string }) {
  const nothing = !ctx.data.goal && (ctx.data.watch ?? []).length === 0;
  return (
    <>
      {!nothing && <GoalCard ctx={ctx} />}
      <WatchList slug={ctx.slug} data={ctx.data} phone={ctx.phone} name={name}
        goalForm={(insight, lede, onDone) => <GoalForm ctx={ctx} current={ctx.data.goal} preselect={insight} lede={lede} onDone={onDone} />} />
    </>
  );
}

/** Where a job came from: one of its routines, a job he gave it, or a job the Super handed it. */
export function runOrigin(run: Pick<ScoreRun, 'key' | 'viaSuper' | 'subject'>, slug: string): HeldRun['origin'] {
  if (run.subject) return run.subject;
  if (run.viaSuper) return 'super';
  const head = run.key.slice(run.key.indexOf('/') >= 0 && run.key.indexOf('/') < run.key.indexOf('::') ? run.key.indexOf('/') + 1 : 0);
  const source = head.split('::')[0];
  return source === slug ? 'you' : 'routine';
}

/** The jobs "Rate a job" offers: finished ones, newest first (rated ones show their stars). */
export function rateableRuns(runs: readonly ScoreRun[], limit = 8): ScoreRun[] {
  return runs.filter((r) => r.status !== null && TERMINAL.has(r.status)).slice(0, limit);
}

function originWord(o: HeldRun['origin'], t: (k: string) => string): string {
  if (o === 'chat' || o === 'general') return t(`scorecard.subject.${o}`);
  return t(o === 'routine' ? 'superStage.member.panel.routine' : o === 'super' ? 'superStage.member.forSuper' : 'superStage.member.panel.forYou');
}

/** The panel's word for the member: its first name ("Philip Ads" -> "Philip"). */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/** How many finished jobs Overview's "Recent jobs" shows; "All work ›" opens the rest. */
export const RECENT_JOBS = 3;

interface SectionProps { slug: string; data: ScorecardData; member: string; name: string; onOpen?: () => void; phone: boolean }

export function ctxOf(slug: string, data: ScorecardData, phone: boolean): Ctx {
  const base = `/api/agents/${encodeURIComponent(slug)}/scorecard`;
  return { slug, data, phone, can: (what) => !phone && phoneAllows('POST', `${base}/${what}`) };
}

/**
 * The panel's Overview part of the scorecard (owner 26 Nov, direction A; plan uye-profil A):
 * "Recent jobs", his last finished jobs with their stars or Rate ("All work ›" opens the full
 * card). What it follows lives on the Learned tab, the goal and the note box are their own
 * variants (`goal`, `notebox`). A job he rates here is held in place
 * with its outcome (1-2 stars: the note, then drafting / the lesson / Try again) until he leaves
 * the member. Every write and its outcome are the full card's own pieces.
 */
function ScoreSection({ slug, data, member, onOpen, phone }: SectionProps) {
  const { t, locale } = useI18n();
  useMemberDrafts();
  const ctx = ctxOf(slug, data, phone);
  const canRate = phoneAllows('POST', `/api/agents/${encodeURIComponent(slug)}/scorecard/rate`);
  const held = memberDrafts.held(member);
  const recent = rateableRuns(data.runs, RECENT_JOBS);
  const allWork = onOpen ? (
    <button type="button" className="member-sec-link" data-testid="sc-all-work" onClick={onOpen}>{t('superStage.member.panel.allWork')} ›</button>
  ) : undefined;
  if (data.damaged) {
    return (
      <TodaySection id="scorecard" label={t('superStage.member.panel.recent')} aside={allWork}>
        <button type="button" className="member-row member-row--line" data-testid="sc-section-damaged" onClick={onOpen}>
          <span className="sc-failed">{t('scorecard.damaged')}</span><span className="member-row-chev" aria-hidden>›</span>
        </button>
      </TodaySection>
    );
  }
  const heldKeys = new Set(held.map((h) => h.key));
  const pick = (run: ScoreRun) => memberDrafts.hold(member, {
    key: run.key, runKey: run.runKey, title: run.title, origin: runOrigin(run, slug), at: run.lastAt,
  });
  return (
    <>
      {(recent.length > 0 || held.length > 0) && (
        <TodaySection id="scorecard" label={t('superStage.member.panel.recent')} aside={allWork}>
          {/* A job he rated here that newer jobs pushed off the list keeps its row on top. */}
          {held.filter((h) => !recent.some((r) => r.key === h.key)).map((h) => <HeldRow key={h.key} ctx={ctx} member={member} held={h} />)}
          {recent.map((run) => (heldKeys.has(run.key)
            ? <HeldRow key={run.key} ctx={ctx} member={member} held={held.find((h) => h.key === run.key)!} />
            : <RecentRow key={run.key} ctx={ctx} run={run} canRate={canRate} origin={originWord(runOrigin(run, slug), t)} when={runDay(run.lastAt, locale, t)} onRated={() => pick(run)} />))}
        </TodaySection>
      )}
    </>
  );
}

/** The phone's member chat head (a member's mirror shows no score area): the same Rate, as a sheet. */
export function MemberRateHead({ slug, name, glass = false }: { slug: string; name: string; glass?: boolean }) {
  const q = useScorecard(slug);
  if (!q.data) return null;
  return <RateButton slug={slug} name={firstName(name || slug)} data={q.data} phone glass={glass} testId="sc-rate-head" />;
}

/** One line on a member's Overview or Learned tab: the ask in words, the Rate button at its end. */
export function RateRow({ slug, name, data, phone }: { slug: string; name: string; data: ScorecardData; phone: boolean }) {
  const { t } = useI18n();
  const canRate = phoneAllows('POST', `/api/agents/${encodeURIComponent(slug)}/scorecard/rate`);
  if (!canRate || data.damaged) return null;
  return (
    <div className="sc-free-rate" data-testid="sc-rate-row">
      <span className="sc-free-rate-ask">{t('scorecard.rate.ask').replace('{name}', name)}</span>
      <RateButton slug={slug} name={name} data={data} phone={phone} />
    </div>
  );
}

/**
 * "Leave <name> a note": one line he wants it to follow from its next job on. It is his own "what
 * good looks like" line (the card's criteria route, owner only), so it joins every session's
 * owner block at once, with no model in between. His text lives in memberDrafts, so a refetch, a
 * tab change or a presentation never loses it, and the panel waits while he types.
 */
function NoteBox({ ctx, member, name }: { ctx: Ctx; member: string; name: string }) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  useMemberDrafts();
  const note = memberDrafts.note(member, FREE_NOTE);
  useEffect(() => {
    memberDrafts.boxDrawn(member, true);
    return () => memberDrafts.boxDrawn(member, false);
  }, [member]);
  if (!ctx.can('criteria')) return null;
  const text = note.text.trim();
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!text) return;
    w.send({ kind: 'criteria', op: 'add', text }, () => memberDrafts.clearNote(member, FREE_NOTE));
  };
  return (
    <form className="member-notebox" data-testid="sc-note-box" onSubmit={save}>
      <textarea rows={1} maxLength={300} value={note.text} data-testid="sc-note-box-input"
        placeholder={t('superStage.member.panel.notePlaceholder').replace('{name}', name)}
        aria-label={t('superStage.member.panel.notePlaceholder').replace('{name}', name)}
        onChange={(e) => memberDrafts.setNote(member, FREE_NOTE, { text: e.target.value })}
        onFocus={() => memberDrafts.setNote(member, FREE_NOTE, { focused: true })}
        onBlur={() => memberDrafts.setNote(member, FREE_NOTE, { focused: false })} />
      <span className="member-notebox-foot">
        <span className="member-notebox-hint">{t('superStage.member.panel.noteHint')}</span>
        <button type="submit" className="sc-btn" disabled={w.busy || !text} data-testid="sc-note-box-save">{t('scorecard.save')}</button>
      </span>
      <WriteError error={w.error} />
    </form>
  );
}

/** Undo on one of his notes: the line leaves what it follows (the criteria route's remove). */
export function NoteUndo({ ctx, id }: { ctx: Ctx; id: string }) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  if (!ctx.can('criteria')) return null;
  return (
    <>
      <button type="button" className="mcb-link" data-testid="sc-note-undo" disabled={w.busy} onClick={() => w.send({ kind: 'criteria', op: 'remove', id })}>{t('scorecard.undo')}</button>
      <WriteError error={w.error} />
    </>
  );
}

/** One of Overview's recent jobs: its stars when rated (a press re-rates), else "Rate", which
 *  opens the stars in place. Once a write is saved the row is held with its outcome. */
function RecentRow({ ctx, run, origin, when, canRate, onRated }: { ctx: Ctx; run: ScoreRun; origin: string; when: string; canRate: boolean; onRated: () => void }) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  const [open, setOpen] = useState(false);
  const met = checksMet(run.check);
  const r = run.rating;
  return (
    <div className="member-rate-row" data-testid="sc-recent-row" data-run={run.key} data-rated={r ? 'true' : 'false'}>
      <span className="member-row-main">
        <span className="member-row-name" title={run.title}>{run.title}</span>
        <span className="member-row-sub">
          {origin} · {when}
          {met ? ` · ${t('superStage.member.panel.checks').replace('{n}', String(met.met)).replace('{total}', String(met.total))}` : ''}
        </span>
      </span>
      {r || open ? (
        <Stars value={r?.stars ?? 0} judged={!!r?.judged} label={t('scorecard.rateRun')} disabled={w.busy || !canRate}
          onRate={canRate ? (n) => w.send({ kind: 'rate', run: run.key, stars: n }, onRated) : undefined} />
      ) : canRate ? (
        <button type="button" className="mcb-link member-rate-link" data-testid="sc-rate" onClick={() => setOpen(true)}>{t('superStage.member.panel.rate')}</button>
      ) : null}
      <WriteError error={w.error} />
    </div>
  );
}

/**
 * A job he rated here, held in place until he leaves the member: its live stars, and for 1-2 stars
 * the note field (his text lives in memberDrafts, so a refetch or a presentation never loses it),
 * then the draft and the lesson exactly as the full card draws them.
 */
function HeldRow({ ctx, member, held }: { ctx: Ctx; member: string; held: HeldRun }) {
  const { t, locale } = useI18n();
  const w = useSend(ctx.slug);
  const run = ctx.data.runs.find((r) => r.key === held.key);
  const r: ScoreRating | null = run?.rating ?? ctx.data.card.ratings[held.key] ?? null;
  const stars = r?.stars ?? 0;
  const note = memberDrafts.note(member, held.key);
  const [dismissed, setDismissed] = useState(false);
  const low = !!r && r.stars <= 2;
  const asking = low && !r?.note && !dismissed;
  // Lessons by the run (as RunStars): a job past the first page still shows its lesson.
  const lessons = ctx.data.card.lessons.filter((l) => l.run === held.key && (l.status === 'active' || l.status === 'held'));
  const draft = r?.draft;
  // The note's draft lives only while its field is drawn (it holds the panel): a re-rate to 3+ stars
  // or a note saved elsewhere drops it; a field that unmounts with focus (no blur fires) lets go of it.
  const settled = !!r && (r.stars > 2 || !!r.note);
  useEffect(() => { if (!asking) memberDrafts.fieldGone(member, held.key, settled); }, [asking, settled, member, held.key]);
  useEffect(() => () => memberDrafts.fieldGone(member, held.key, false), [member, held.key]);
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!r || !note.text.trim()) return;
    w.send({ kind: 'rate', run: held.key, stars: r.stars, note: note.text.trim() }, () => memberDrafts.clearNote(member, held.key));
  };
  return (
    <div className={`member-rate-row member-rate-row--held${low ? ' is-low' : ''}`} data-testid="sc-held-row" data-run={held.key}>
      <span className="member-row-main">
        <span className="member-row-name" title={held.title}>{held.title}</span>
        <span className="member-row-sub">{originWord(held.origin, t)} · {runDay(held.at, locale, t)}</span>
      </span>
      <Stars value={stars} judged={!!r?.judged} label={t('scorecard.rateRun')} disabled={w.busy}
        onRate={(n) => { setDismissed(false); w.send({ kind: 'rate', run: held.key, stars: n }); }} />
      {r && !asking && !draft && lessons.length === 0 && (
        <span className="member-rate-done mcb-muted" data-testid="sc-held-rated">{t('superStage.member.panel.rated').replace('{n}', String(r.stars))}</span>
      )}
      {asking && (
        <form className="sc-note-form member-note" data-testid="sc-held-note" onSubmit={save}>
          <textarea maxLength={2000} rows={2} value={note.text} placeholder={t('scorecard.notePlaceholder')} data-testid="sc-held-note-input"
            onChange={(e) => memberDrafts.setNote(member, held.key, { text: e.target.value })}
            onFocus={() => memberDrafts.setNote(member, held.key, { focused: true })}
            onBlur={() => memberDrafts.setNote(member, held.key, { focused: false })} />
          <span className="sc-form-actions">
            <button type="button" className="mcb-link" data-testid="sc-held-note-cancel"
              onClick={() => { memberDrafts.clearNote(member, held.key); setDismissed(true); }}>{t('superStage.member.cards.cancel')}</button>
            <button type="submit" className="sc-btn" disabled={w.busy || !note.text.trim()} data-testid="sc-held-note-save">{t('scorecard.save')}</button>
          </span>
        </form>
      )}
      {r?.note && <NoteText r={r} className="member-rate-note" />}
      {draft?.state === 'running' && <p className="mcb-muted" data-testid="sc-draft-running">{t('scorecard.drafting')}</p>}
      {draft?.state === 'failed' && (
        <p className="sc-failed" data-testid="sc-draft-failed" title={draft.lastError}>
          {draftFailedLine(t, draft.lastError)}
          {ctx.can('draft') && <> · <button type="button" className="mcb-link" disabled={w.busy} onClick={() => w.send({ kind: 'draft', run: held.runKey })}>{t('scorecard.tryAgain')}</button></>}
        </p>
      )}
      {lessons.map((l) => <RunLesson key={l.id} ctx={ctx} l={l} />)}
      <WriteError error={w.error} />
    </div>
  );
}
