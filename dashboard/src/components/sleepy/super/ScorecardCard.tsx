import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent, type RefObject, type SyntheticEvent } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { phoneAllows } from '../../../lib/phoneSurface';
import { useScorecard, useScorecardWrite, type ScorecardWrite } from '../../../hooks/useScorecard';
import {
  barTone, checksMet, formatValue, goalChange, goalMoveForRun, latestRateable, localDay, lowerIsBetter,
  askState, nextVerdict, ratingKeyOf, trendWord, TERMINAL, type ScoreCorrection, type ScoreGoal, type ScoreLesson,
  type ScoreRating, type ScoreRun, type ScorecardData,
} from '../../../lib/scorecardModel';
import { memberDrafts, useMemberDrafts, type HeldRun } from './memberDrafts';
import { TodaySection } from './TodaySection';
import './ScorecardCard.css';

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
  /** `section`: the member panel's Scorecard (plan uye-ekrani-jakob r6); `headline`: the head's
   *  "★ 4.3 ↑ from 3.9" line. Both read the same shared query as the full card. */
  variant: 'tile' | 'full' | 'section' | 'headline';
  phone?: boolean;
  /** The panel's member key (`<vault>:<slug>`, memberDrafts): section only. */
  member?: string;
  /** Opens the full card as a panel tab ("All work ›", the learned line): section only. */
  onOpen?: () => void;
}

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
function useSend(slug: string) {
  const { t } = useI18n();
  const write = useScorecardWrite(slug);
  const [error, setError] = useState<string | null>(null);
  const send = (w: ScorecardWrite, onOk?: () => void) => {
    setError(null);
    write.mutate(w, {
      onSuccess: () => onOk?.(),
      onError: (e) => setError((e as Error)?.message || t('scorecard.writeFailed')),
    });
  };
  return { send, error, busy: write.isPending };
}

function WriteError({ error }: { error: string | null }) {
  return error ? <p className="sc-failed sc-write-error" role="alert" data-testid="sc-write-error">{error}</p> : null;
}

/** On and off differ by SHAPE as well as colour (a filled and an outline star), never by hue alone. */
const FILLED = '★';
const EMPTY = '☆';

function Stars({ value, big, label, onRate, disabled, judged }: {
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

export function ScorecardCard({ slug, variant, phone, member, onOpen }: ScorecardCardProps) {
  const { t } = useI18n();
  const q = useScorecard(slug);
  const data = q.data;
  // The head's line says nothing until there is an average (no retry block inside the head).
  if (variant === 'headline') return data ? <ScoreHeadline data={data} /> : null;
  if (variant === 'section') {
    if (!data && q.isError) {
      return (
        <TodaySection id="scorecard" label={t('superStage.member.cards.scorecard')}>
          <p className="member-sec-state" role="status" data-testid="sc-section-error">
            <span className="mcb-muted">{t('scorecard.readFailed')}</span>{' '}
            <button type="button" className="mcb-link" onClick={() => void q.refetch()}>{t('scorecard.tryAgain')}</button>
          </p>
        </TodaySection>
      );
    }
    return data ? <ScoreSection slug={slug} data={data} member={member ?? slug} onOpen={onOpen} phone={!!phone || data.phone} /> : null;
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
  return <ScoreFull slug={slug} data={data} phone={!!phone || data.phone} />;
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

interface Ctx {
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

function ScoreFull({ slug, data, phone }: { slug: string; data: ScorecardData; phone: boolean }) {
  const { t } = useI18n();
  const fresh = useSend(slug);
  const [ref, width] = useWidth();
  const base = `/api/agents/${encodeURIComponent(slug)}/scorecard`;
  const ctx: Ctx = { slug, data, phone, can: (what) => !phone && phoneAllows('POST', `${base}/${what}`) };
  // One column on the phone and on a card narrower than two columns need (unknown width: two, as
  // drawn; the first measure settles it before a paint the eye can catch).
  const oneColumn = phone || (width !== null && width < TWO_COLUMN_MIN_PX);
  return (
    <div ref={ref} className={`mcb-body sc-full${oneColumn ? ' sc-full--one' : ''}${phone ? ' sc-full--phone' : ''}`}
      data-testid="sc-full" data-phone={phone ? 'true' : 'false'} data-columns={oneColumn ? '1' : '2'}>
      {data.damaged && (
        <div className="sc-damaged" role="alert" data-testid="sc-damaged">
          <span>{t('scorecard.damaged')}</span>
          {ctx.can('fresh') && <button type="button" className="mcb-link" disabled={fresh.busy} onClick={() => fresh.send({ kind: 'fresh' })}>{t('scorecard.startFresh')}</button>}
          <WriteError error={fresh.error} />
        </div>
      )}
      {!phone && <GoalBand ctx={ctx} />}
      {oneColumn ? (
        <>
          <Trend ctx={ctx} />
          <Runs ctx={ctx} />
          <Criteria ctx={ctx} />
          <Learned ctx={ctx} />
        </>
      ) : (
        <div className="sc-cols">
          <div className="sc-col sc-col--left">
            <Criteria ctx={ctx} />
            <Learned ctx={ctx} />
          </div>
          <div className="sc-col sc-col--right">
            <Trend ctx={ctx} />
            <Runs ctx={ctx} />
          </div>
        </div>
      )}
    </div>
  );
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
        <span className="mcb-muted">{g.title} · {t('scorecard.target')} {formatValue(g.target ?? 0, g.unit)}</span>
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

function GoalForm({ ctx, current, onDone }: { ctx: Ctx; current: ScoreGoal | null; onDone: () => void }) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  const cands = ctx.data.candidates;
  const [insight, setInsight] = useState(current?.insight ?? cands[0]?.slug ?? '');
  const pick = cands.find((c) => c.slug === insight);
  const [baseline, setBaseline] = useState(current?.baseline !== undefined ? String(current.baseline) : '');
  const [target, setTarget] = useState(current?.target !== undefined ? String(current.target) : '');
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
      {cands.length === 0 ? (
        <p className="mcb-muted">{t('scorecard.noCandidates')}</p>
      ) : (
        <>
          <label className="sc-field">
            <span className="sc-label">{t('scorecard.labCard')}</span>
            <select value={insight} onChange={(e) => setInsight(e.target.value)} data-testid="sc-goal-insight">
              {cands.map((c) => <option key={c.slug} value={c.slug}>{c.title} ({formatValue(c.latest, c.unit)})</option>)}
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

function lessonSource(l: ScoreLesson, data: ScorecardData, locale: string, t: (k: string) => string): string {
  const r = data.card.ratings[l.run];
  const day = new Date(l.at).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  return r ? t('scorecard.fromStars').replace('{n}', String(r.stars)).replace('{date}', day) : t('scorecard.fromNote').replace('{date}', day);
}

/** A held lesson's reason in his words: the risk filter's codes are the server's. */
function heldWhy(flags: readonly string[] | undefined, t: (k: string) => string): string {
  return flags && flags.length > 0 ? t('scorecard.heldWhy') : '';
}

function LessonActions({ ctx, l }: { ctx: Ctx; l: ScoreLesson }) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  const canUndo = phoneAllows('POST', `/api/agents/${encodeURIComponent(ctx.slug)}/scorecard/lessons/${encodeURIComponent(l.id)}/undo`);
  return (
    <>
      {l.status === 'held' && ctx.can('lessons/x/use') && (
        <button type="button" className="mcb-link" data-testid="sc-lesson-use" disabled={w.busy} onClick={() => w.send({ kind: 'use', id: l.id })}>{t('scorecard.useIt')}</button>
      )}
      {(l.status === 'active' || l.status === 'held') && canUndo && (
        <button type="button" className="mcb-link" data-testid="sc-lesson-undo" disabled={w.busy} onClick={() => w.send({ kind: 'undo', id: l.id })}>{t('scorecard.undo')}</button>
      )}
      <WriteError error={w.error} />
    </>
  );
}

function Learned({ ctx }: { ctx: Ctx }) {
  const { t, locale } = useI18n();
  const lessons = ctx.data.card.lessons.filter((l) => l.status === 'active' || l.status === 'held').slice().sort((a, b) => (a.at < b.at ? 1 : -1));
  const chars = ctx.data.ownerBlockChars;
  return (
    <section className="sc-section" data-testid="sc-learned">
      <h4 className="sc-label">{t('scorecard.learned')}</h4>
      {lessons.length === 0 && <p className="mcb-muted sc-empty-line">{t('scorecard.learnedEmpty')}</p>}
      {lessons.map((l) => (
        <div key={l.id} className={`sc-lesson${l.status === 'held' ? ' is-held' : ''}`} data-testid="sc-lesson" data-status={l.status}
          title={l.status === 'held' && l.flags?.length ? l.flags.join(', ') : undefined}>
          <span className="sc-lesson-text">{l.text}</span>
          <span className="sc-lesson-meta mcb-muted">
            {l.status === 'held'
              ? `${t('scorecard.held')}${heldWhy(l.flags, t) ? `: ${heldWhy(l.flags, t)}` : ''}`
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

// Trend ─────────────────────────────────────────────────────────────────────────

function Trend({ ctx }: { ctx: Ctx }) {
  const { t } = useI18n();
  const { average, before, bars } = ctx.data.trend;
  const word = trendWord(average, before);
  return (
    <section className="sc-section sc-trend" data-testid="sc-trend">
      <h4 className="sc-label">{t('scorecard.yourRating')}</h4>
      <div className="sc-trend-row">
        <div className="sc-trend-num">
          {average === null ? (
            <>
              <span className="sc-strong sc-trend-empty">{t('scorecard.noRatings')}</span>
              <span className="mcb-muted">{t('scorecard.firstRating')}</span>
            </>
          ) : (
            <>
              <span className="sc-avg" data-testid="sc-avg">{average.toFixed(1)} ★</span>
              {word && before !== null && (
                <span className={`sc-trend-word is-${word}`} data-testid="sc-trend-word">
                  {t(`scorecard.trend.${word}`).replace('{x}', before.toFixed(1))}
                </span>
              )}
            </>
          )}
        </div>
        <Bars bars={bars} />
      </div>
    </section>
  );
}

// Runs ──────────────────────────────────────────────────────────────────────────

function Runs({ ctx }: { ctx: Ctx }) {
  const { t } = useI18n();
  const runs = ctx.data.runs.filter((r) => r.status !== 'running' && r.status !== 'waiting');
  // No accent "rate this one" row (owner r6, 26 Nov: unrated jobs never pile up as a to-do).
  const firstUnrated: string | null = null;
  return (
    <section className="sc-section" data-testid="sc-runs">
      <h4 className="sc-label">{t('scorecard.recentRuns')}</h4>
      {runs.length === 0 && <p className="mcb-muted">{t('scorecard.noRuns')}</p>}
      {runs.map((r) => <RunRow key={r.key} ctx={ctx} run={r} lead={r.key === firstUnrated} />)}
    </section>
  );
}

type Send = ReturnType<typeof useSend>;

function RunRow({ ctx, run, lead }: { ctx: Ctx; run: ScoreRun; lead: boolean }) {
  const { t, locale } = useI18n();
  const w = useSend(ctx.slug);
  const [open, setOpen] = useState(false);
  const [cleared, setCleared] = useState<{ stars: number; note?: string } | null>(null);
  const r = run.rating;
  const stars = r?.stars ?? 0;
  const expanded = lead || open || !!r || !ctx.phone;
  const low = !!r && r.stars <= 2;
  const goal = ctx.data.goal;
  const move = goal?.here && goal.points && typeof goal.baseline === 'number'
    ? goalMoveForRun(goal.points, run.lastAt, lowerIsBetter(goal)) : null;
  const met = checksMet(run.check);
  const lessons = run.lessons.filter((l) => l.status === 'active' || l.status === 'held');
  const viaSuper = !!run.viaSuper || !!r?.viaSuper;
  const rate = (n: number) => { setCleared(null); w.send({ kind: 'rate', run: run.key, stars: n }); };
  const clear = () => { const was = r ? { stars: r.stars, ...(r.note ? { note: r.note } : {}) } : null; w.send({ kind: 'rate', run: run.key, stars: null }, () => setCleared(was)); };
  const undoClear = () => { if (cleared) w.send({ kind: 'rate', run: run.key, stars: cleared.stars, ...(cleared.note ? { note: cleared.note } : {}) }, () => setCleared(null)); };
  // Past its window an unrated run stops asking but can still be rated here (W3 E2).
  const notRated = !r && !cleared && run.ask !== undefined && run.ask !== 'open';
  return (
    <div className={`sc-run${lead ? ' is-lead' : ''}${low ? ' is-low' : ''}`} data-testid="sc-run" data-run={run.key}
      data-rated={r ? 'true' : 'false'} data-via-super={viaSuper ? 'true' : undefined} data-judged={r?.judged ? 'true' : undefined}>
      <div className="sc-run-top">
        {expanded ? (
          <span className="sc-run-title">
            <span className="sc-strong">{run.title}</span>
            {viaSuper && <span className="sc-run-chip" data-testid="sc-run-super">{t('scorecard.superJob')}</span>}
            <RunSub met={met} move={move} unit={goal?.unit} via={r?.via} />
          </span>
        ) : (
          <button type="button" className="sc-run-title sc-run-open" aria-expanded={false} data-testid="sc-run-open" onClick={() => setOpen(true)}>
            <span className="sc-strong">{run.title}</span>
            {viaSuper && <span className="sc-run-chip" data-testid="sc-run-super">{t('scorecard.superJob')}</span>}
            <RunSub met={met} move={move} unit={goal?.unit} />
          </button>
        )}
        {expanded && <Stars value={stars} big={lead && !r} judged={!!r?.judged} label={r?.judged ? t('scorecard.superRating') : t('scorecard.rateRun')} disabled={w.busy} onRate={rate} />}
        <span className="mcb-muted sc-run-day">{runDay(run.lastAt, locale, t)}</span>
      </div>
      {lead && !r && !cleared && <span className="sc-accent sc-run-cta">{t('scorecard.rateRun')} · {t('scorecard.addNote')}</span>}
      {notRated && !lead && <span className="mcb-muted sc-run-notrated" data-testid="sc-not-rated">{t('scorecard.notRated')}</span>}
      {cleared && !r && <ClearedUndo onUndo={undoClear} busy={w.busy} />}
      {r && <RatedDetail ctx={ctx} run={run} w={w} onClear={clear} lessons={lessons} />}
      <CheckLine ctx={ctx} run={run} w={w} />
      {!r && lessons.map((l) => <RunLesson key={l.id} ctx={ctx} l={l} />)}
      <WriteError error={w.error} />
    </div>
  );
}

function RunSub({ met, move, unit, via }: { met: { met: number; total: number } | null; move: { delta: number; good: boolean } | null; unit?: string | null; via?: ScoreRating['via'] }) {
  const { t } = useI18n();
  const tg = via === 'telegram';
  if (!met && !move && !tg) return null;
  return (
    <span className="mcb-muted sc-run-sub">
      {tg && <span data-testid="sc-from-telegram">{t('scorecard.ratedFromTelegram')}</span>}
      {tg && (met || move) && ' · '}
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
    <div className="sc-run-lesson" data-testid="sc-run-lesson">
      <span className="sc-accent sc-strong">{l.status === 'held' ? t('scorecard.held') : t('scorecard.learnedShort')}</span>
      <span className="sc-lesson-text">{l.text}</span>
      <span className="sc-run-lesson-act"><LessonActions ctx={ctx} l={l} /></span>
    </div>
  );
}

function RatedDetail({ ctx, run, w, onClear, lessons }: { ctx: Ctx; run: ScoreRun; w: Send; onClear: () => void; lessons: ScoreLesson[] }) {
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
          <span><span className="sc-strong">{t('scorecard.yourNote')}</span> “{r.note}”</span>
          <button type="button" className="mcb-link" onClick={edit}>{t('scorecard.edit')}</button>
        </div>
      ) : (
        <button type="button" className="mcb-link sc-add-note" data-testid="sc-add-note" onClick={edit}>{t('scorecard.addNote')}</button>
      )}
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
      {own.map((l) => <RunLesson key={l.id} ctx={ctx} l={l} />)}
      {corrections.map((c) => (
        <Fragment key={c.id}>
          <CorrectionRow ctx={ctx} run={run} c={c} rating={r} w={w} />
          {bySlot(`c:${c.id}`).map((l) => <RunLesson key={l.id} ctx={ctx} l={l} />)}
        </Fragment>
      ))}
      {draft?.state === 'running' && <p className="mcb-muted" data-testid="sc-draft-running">{t('scorecard.drafting')}</p>}
      {draft?.state === 'failed' && (
        <p className="sc-failed" data-testid="sc-draft-failed">
          {t('scorecard.draftFailed')}
          {ctx.can('draft') && <> · <button type="button" className="mcb-link" disabled={w.busy} onClick={() => w.send({ kind: 'draft', run: run.runKey })}>{t('scorecard.tryAgain')}</button></>}
        </p>
      )}
      <button type="button" className="sc-clear mcb-link" data-testid="sc-clear" disabled={w.busy} onClick={onClear}>
        {t('scorecard.clear')}
      </button>
    </div>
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
      <span><span className="sc-strong">{t('scorecard.superNoted')}</span> «{c.note}»</span>
      <span className="mcb-muted"> · {ratedLine(t, rating, 'kept')}</span>
      {d?.state === 'running' && <span className="mcb-muted" data-testid="sc-correction-running"> · {t('scorecard.drafting')}</span>}
      {d?.state === 'failed' && (
        <span className="sc-failed" data-testid="sc-correction-failed">
          {' · '}{t('scorecard.draftFailed')}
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
export function RunStars({ member, sessionKey, request }: {
  member: string; sessionKey: string;
  /** The run's request facts from the history read (absent: an older server, no request row). */
  request?: { eligible: boolean; endedAt: string };
}) {
  const { t } = useI18n();
  const q = useScorecard(member);
  const w = useSend(member);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const [cleared, setCleared] = useState<{ stars: number; note?: string } | null>(null);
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
  const clear = () => { const was = r ? { stars: r.stars, ...(r.note ? { note: r.note } : {}) } : null; w.send({ kind: 'rate', run: sessionKey, stars: null }, () => setCleared(was)); };
  const undoClear = () => { if (cleared) w.send({ kind: 'rate', run: sessionKey, stars: cleared.stars, ...(cleared.note ? { note: cleared.note } : {}) }, () => setCleared(null)); };
  return (
    <div className={`sc-runstars${r || cleared ? '' : ' sc-runstars--quiet'}`} data-testid="run-stars" data-run={sessionKey} data-ask={state}>
      <span className="sc-runstars-row">
        <Stars value={r?.stars ?? 0} judged={!!r?.judged} label={r?.judged ? t('scorecard.superRating') : t('scorecard.rateRun')} disabled={w.busy} onRate={rate} />
        {!r && cleared && <ClearedUndo onUndo={undoClear} busy={w.busy} />}
        {r && <span className="mcb-muted" data-testid="run-stars-rated">{ratedLine(t, r, 'rated')}{r.via === 'telegram' ? ` · ${t('scorecard.fromTelegram')}` : ''}</span>}
        {r && !r.note && !noting && <button type="button" className="mcb-link" data-testid="run-stars-note" onClick={() => setNoting(true)}>{t('scorecard.addNote')}</button>}
      </span>
      {r?.note && <span className="sc-runstars-note">“{r.note}”</span>}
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
          <span className="sc-accent sc-strong">{l.status === 'held' ? t('scorecard.held') : t('scorecard.learnedShort')}</span>
          <span className="sc-lesson-text">{l.text}</span>
          {canUndo(l.id) && <button type="button" className="mcb-link" disabled={w.busy} onClick={() => w.send({ kind: 'undo', id: l.id })}>{t('scorecard.undo')}</button>}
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

/** The head's rating line: "★ 4.3 · up from 3.9 two weeks ago". Nothing before the first rating. */
function ScoreHeadline({ data }: { data: ScorecardData }) {
  const { t } = useI18n();
  const { average, before } = data.trend;
  if (average === null) return null;
  const word = trendWord(average, before);
  return (
    <span className="member-head-rating" data-testid="sc-headline">
      <span className="member-head-star" aria-hidden="true">★</span>
      <span className="member-head-avg" data-testid="sc-headline-avg">{average.toFixed(1)}</span>
      {word && before !== null && (
        <span className={`member-head-trend is-${word}`} data-testid="sc-headline-trend">
          {word === 'up' ? '↑ ' : word === 'down' ? '↓ ' : ''}{t(`scorecard.trend.${word}`).replace('{x}', before.toFixed(1))}
        </span>
      )}
    </span>
  );
}

/** Where a job came from: one of its routines, a job he gave it, or a job the Super handed it. */
export function runOrigin(run: Pick<ScoreRun, 'key' | 'viaSuper'>, slug: string): HeldRun['origin'] {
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
  return t(o === 'routine' ? 'superStage.member.panel.routine' : o === 'super' ? 'superStage.member.forSuper' : 'superStage.member.panel.forYou');
}

/**
 * The member panel's Scorecard (owner r6, 26 Nov: "ben istediğimde rating bırakayım, birikmesin"):
 * no list of unrated jobs and no count. "Rate a job" opens his recent finished jobs; he picks one
 * and rates it in place. A job he rated here stays under the section with its outcome (1-2 stars:
 * the note, then drafting / the lesson / Try again), until he leaves the member. Then the lessons
 * his ratings became and the Lab goal. Every write and its outcome are the full card's own pieces.
 */
function ScoreSection({ slug, data, member, onOpen, phone }: { slug: string; data: ScorecardData; member: string; onOpen?: () => void; phone: boolean }) {
  const { t, locale } = useI18n();
  useMemberDrafts();
  const base = `/api/agents/${encodeURIComponent(slug)}/scorecard`;
  const ctx: Ctx = { slug, data, phone, can: (what) => !phone && phoneAllows('POST', `${base}/${what}`) };
  const canRate = phoneAllows('POST', `${base}/rate`);
  const picking = memberDrafts.picking(member);
  const held = memberDrafts.held(member);
  const finished = rateableRuns(data.runs);
  const lessons = data.card.lessons.filter((l) => l.status === 'active' || l.status === 'held').slice().sort((a, b) => (a.at < b.at ? 1 : -1));
  const g = data.goal;
  const goal = g && g.here && !g.gone && typeof g.latest === 'number' && typeof g.target === 'number' ? g : null;
  const allWork = onOpen ? (
    <button type="button" className="member-sec-link" data-testid="sc-all-work" onClick={onOpen}>{t('superStage.member.panel.allWork')} ›</button>
  ) : undefined;
  if (data.damaged) {
    return (
      <TodaySection id="scorecard" label={t('superStage.member.cards.scorecard')} aside={allWork}>
        <button type="button" className="member-row member-row--line" data-testid="sc-section-damaged" onClick={onOpen}>
          <span className="sc-failed">{t('scorecard.damaged')}</span><span className="member-row-chev" aria-hidden>›</span>
        </button>
      </TodaySection>
    );
  }
  if (finished.length === 0 && lessons.length === 0 && !goal && held.length === 0) return null;
  const pick = (run: ScoreRun) => memberDrafts.hold(member, {
    key: run.key, runKey: run.runKey, title: run.title, origin: runOrigin(run, slug), at: run.lastAt,
  });
  const newest = lessons[0];
  return (
    <TodaySection id="scorecard" label={t('superStage.member.cards.scorecard')} aside={allWork}>
      {held.map((h) => <HeldRow key={h.key} ctx={ctx} member={member} held={h} />)}
      {picking ? (
        <div className="member-pick" data-testid="sc-pick">
          <div className="member-pick-head">
            <span>{t('superStage.member.panel.pickJob')}</span>
            <button type="button" className="mcb-link" data-testid="sc-pick-close" onClick={() => memberDrafts.setPicking(member, false)}>{t('superStage.member.cards.cancel')}</button>
          </div>
          {finished.length === 0 && <p className="mcb-muted member-sec-state">{t('superStage.member.panel.noJobs')}</p>}
          {finished.map((run) => (
            <PickRow key={run.key} ctx={ctx} run={run} origin={originWord(runOrigin(run, slug), t)} when={runDay(run.lastAt, locale, t)}
              onRated={() => { pick(run); memberDrafts.setPicking(member, false); }} />
          ))}
        </div>
      ) : canRate && finished.length > 0 && (
        <button type="button" className="member-rate-btn" data-testid="sc-rate-job" onClick={() => memberDrafts.setPicking(member, true)}>
          <span className="member-rate-glyph" aria-hidden>☆</span>{t('superStage.member.panel.rateJob')}
        </button>
      )}
      {newest && (
        <button type="button" className="member-row member-learned" data-testid="sc-learned-line" onClick={onOpen} disabled={!onOpen}>
          <span className="member-learned-mark" aria-hidden>✦</span>
          <span className="member-row-main">
            <span className="member-row-name">{t('scorecard.learned')} <span className="super-agenda-n">{lessons.length}</span></span>
            <span className="member-row-sub" title={newest.text}>
              {newest.status === 'held' ? `${t('scorecard.held')} · ` : ''}“{newest.text}”
            </span>
          </span>
          {onOpen && <span className="member-row-chev" aria-hidden>›</span>}
        </button>
      )}
      {goal && <GoalMini goal={goal} />}
    </TodaySection>
  );
}

/** The goal in one line and a bar: "Goal · <title>  3,8% → 4,5%". */
function GoalMini({ goal }: { goal: ScoreGoal }) {
  const { t } = useI18n();
  const latest = goal.latest as number;
  const target = goal.target as number;
  const base = typeof goal.baseline === 'number' ? goal.baseline : latest;
  const span = target - base;
  const done = span === 0 ? 1 : Math.max(0, Math.min(1, (latest - base) / span));
  return (
    <div className="member-goal" data-testid="sc-goal-mini">
      <span className="member-goal-row">
        <span className="member-goal-name" title={goal.title ?? goal.insight}>{t('scorecard.goal')} · {goal.title ?? goal.insight}</span>
        <span className="member-goal-num"><span className="sc-strong">{formatValue(latest, goal.unit)}</span> → {formatValue(target, goal.unit)}</span>
      </span>
      <span className="member-goal-bar" aria-hidden="true"><span style={{ width: `${Math.round(done * 100)}%` }} /></span>
    </div>
  );
}

/** One job in "Rate a job": its stars write through the card's writer; once saved it is held. */
function PickRow({ ctx, run, origin, when, onRated }: { ctx: Ctx; run: ScoreRun; origin: string; when: string; onRated: () => void }) {
  const { t } = useI18n();
  const w = useSend(ctx.slug);
  const met = checksMet(run.check);
  const r = run.rating;
  return (
    <div className="member-rate-row" data-testid="sc-pick-row" data-run={run.key} data-rated={r ? 'true' : 'false'}>
      <span className="member-row-main">
        <span className="member-row-name" title={run.title}>{run.title}</span>
        <span className="member-row-sub">
          {origin} · {when}
          {met ? ` · ${t('superStage.member.panel.checks').replace('{n}', String(met.met)).replace('{total}', String(met.total))}` : ''}
        </span>
      </span>
      <Stars value={r?.stars ?? 0} judged={!!r?.judged} label={t('scorecard.rateRun')} disabled={w.busy}
        onRate={(n) => w.send({ kind: 'rate', run: run.key, stars: n }, onRated)} />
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
      {r?.note && <span className="member-rate-note">“{r.note}”</span>}
      {draft?.state === 'running' && <p className="mcb-muted" data-testid="sc-draft-running">{t('scorecard.drafting')}</p>}
      {draft?.state === 'failed' && (
        <p className="sc-failed" data-testid="sc-draft-failed">
          {t('scorecard.draftFailed')}
          {ctx.can('draft') && <> · <button type="button" className="mcb-link" disabled={w.busy} onClick={() => w.send({ kind: 'draft', run: held.runKey })}>{t('scorecard.tryAgain')}</button></>}
        </p>
      )}
      {lessons.map((l) => <RunLesson key={l.id} ctx={ctx} l={l} />)}
      <WriteError error={w.error} />
    </div>
  );
}
