import { useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { formatValue, unitWithPart } from '../../lib/labValueFormat';
import { Part } from '../../lib/parts';
import { InsightRefreshButton, useInsightRefresh, type RefreshState } from './InsightRefreshButton';
import { LabScope } from './LabScope';
import { superPictureUrl } from './phonePictures';

/**
 * An insight widget's face on the phone's board (insight-widget D2, D3, D6, D12): drawn from the
 * board item's headline alone (so the last-known board shows numbers with the Mac asleep), the
 * large size adds the Lab's own chart from that project's cache. Every state is one rule shared
 * with the Home Screen script: fresh, stale, manual, failing, never synced, gone, hidden, and the
 * ↻ results.
 */

/** `src/lib/lab/widget-headline.ts` `InsightHeadline`, as the board sends it. */
export interface InsightHeadlineView {
  render: string;
  title: string;
  unit: string | null;
  value: number | null;
  /** The part `value` belongs to when the parts have no total; absent from an older Mac. */
  part?: string | null;
  /** There is data, but no single number stands for it. */
  noNumber?: true;
  prev: number | null;
  granularity: 'daily' | 'weekly' | 'monthly' | null;
  points: number[];
  parts?: Array<{ label: string; value: number; share?: number }>;
  freshness: 'fresh' | 'stale' | 'never';
  failing: boolean;
  ageMin: number | null;
  manual: boolean;
  lastOkAt: string | null;
}

export type LabItemView = { slug: string; title: string; headline: InsightHeadlineView | null; gone?: true } | { hidden: true };

export interface LabFaceItem { key: string; vault: string; size: 'small' | 'medium' | 'large'; lab: LabItemView }

type T = (k: string) => string;

/** D12 (pure, the server's `refreshTone`): amber when failing, or stale/never and not manual. */
export function insightTone(h: Pick<InsightHeadlineView, 'failing' | 'freshness' | 'manual'>): 'warn' | 'quiet' {
  if (h.failing) return 'warn';
  return h.freshness !== 'fresh' && !h.manual ? 'warn' : 'quiet';
}

/** D12 (pure): the ↻ shows on every insight face except a gone or hidden one and a fresh small one. */
export function showsRefresh(item: Pick<LabFaceItem, 'size' | 'lab'>): boolean {
  const lab = item.lab;
  if ('hidden' in lab || lab.gone || !lab.headline) return false;
  return !(item.size === 'small' && lab.headline.freshness === 'fresh' && !lab.headline.failing);
}

/** "12 dk önce", "3 sa önce", "3 gün önce" (pure). */
export function ageWords(min: number | null, t: T): string {
  if (min === null || !Number.isFinite(min)) return '';
  const m = Math.max(0, Math.floor(min));
  if (m < 1) return t('phone.widgets.ago.now');
  if (m < 60) return t('phone.widgets.ago.min').replace('{n}', String(m));
  if (m < 48 * 60) return t('phone.widgets.ago.hour').replace('{n}', String(Math.floor(m / 60)));
  return t('phone.widgets.insight.ago.day').replace('{n}', String(Math.floor(m / 1440)));
}

/** "28 Kas" (pure). */
export function shortDate(iso: string | null, locale: string): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return '';
  return new Date(at).toLocaleDateString(locale, { day: 'numeric', month: 'short' }).replace('.', '');
}

/** A time for an insight face's asleep foot (pure, mockup-3): "23:40" (24-hour, every locale)
 *  the same day, else the short date. Empty without a time. */
export function lastSeenAt(iso: string | null, now: number, locale: string): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return '';
  const d = new Date(at);
  return d.toDateString() === new Date(now).toDateString()
    ? d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : shortDate(iso, locale);
}

/** The change line (pure, D3): "▼ 16 geçen hafta", or null without a previous point. */
export function changeOf(h: InsightHeadlineView, t: T): { dir: 'up' | 'down' | 'flat'; amount: string; words: string } | null {
  if (h.value === null || h.prev === null) return null;
  const d = h.value - h.prev;
  const words = h.granularity ? t(`phone.widgets.insight.since.${h.granularity}`) : '';
  return { dir: d > 0 ? 'up' : d < 0 ? 'down' : 'flat', amount: formatValue(Math.abs(Math.round(d * 100) / 100), null), words };
}

/** The face's foot (pure, D6 + D12): the ↻ result first, then the data's own state. */
export function labFoot(item: LabFaceItem, refresh: RefreshState, t: T, locale: string): { text: string; tone: 'muted' | 'warn' | 'ok' | 'busy' } {
  const lab = item.lab;
  if ('hidden' in lab) return { text: '', tone: 'muted' };
  const h = lab.headline;
  const lastOk = h ? shortDate(h.lastOkAt, locale) : '';
  const withDate = (k: string) => (lastOk ? t(`${k}.date`).replace('{date}', lastOk) : t(k));
  if (!lab.gone && h) {
    if (refresh === 'running') return { text: t('phone.widgets.insight.refreshing'), tone: 'busy' };
    if (refresh === 'ok') return { text: t('phone.widgets.insight.updated'), tone: 'ok' };
    if (refresh === 'unchanged') return { text: t('phone.widgets.insight.unchanged'), tone: 'ok' };
    if (refresh === 'failed') return { text: withDate('phone.widgets.insight.failedAgain'), tone: 'warn' };
    if (refresh === 'unreachable') return { text: t('phone.widgets.insight.unreachable'), tone: 'warn' };
  }
  if (lab.gone || !h || h.freshness === 'never') return { text: item.vault, tone: 'muted' };
  const small = item.size === 'small';
  if (h.failing) return { text: small ? t('phone.widgets.insight.failing') : withDate('phone.widgets.insight.failing'), tone: 'warn' };
  const ago = ageWords(h.ageMin, t);
  if (h.manual) return { text: t('phone.widgets.insight.manual').replace('{ago}', ago || lastOk), tone: 'muted' };
  if (h.freshness === 'stale') return { text: t('phone.widgets.insight.stale').replace('{ago}', ago), tone: 'warn' };
  return { text: small ? ago : [item.vault, ago].filter(Boolean).join(' · '), tone: 'muted' };
}

/** A trend as a filled line, drawn to its box (the whole width the face gives it). */
export function PgSpark({ points, className }: { points: number[]; className?: string }) {
  if (points.length < 2) return null;
  const W = 100;
  const H = 40;
  const lo = Math.min(...points);
  const hi = Math.max(...points);
  const span = hi - lo || 1;
  const xy = points.map((v, i) => [(i / (points.length - 1)) * W, H - 2 - ((v - lo) / span) * (H - 4)] as const);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
  const [lx, ly] = xy[xy.length - 1];
  return (
    <span className={`pg-wd-spark${className ? ` ${className}` : ''}`} aria-hidden="true">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <path d={`${line} L${W} ${H} L0 ${H} Z`} className="pg-wd-spark-fill" />
        <path d={line} className="pg-wd-spark-line" vectorEffect="non-scaling-stroke" />
      </svg>
      <i className="pg-wd-spark-dot" style={{ left: `${lx}%`, top: `${(ly / H) * 100}%` }} />
    </span>
  );
}

/** A project's logo (the chat list's own picture), or its first letter when it has none. */
export function ProjectMark({ vault, logos, size = 20, className }: { vault: string; logos?: Record<string, number>; size?: number; className?: string }) {
  const src = superPictureUrl({ logos }, vault);
  const [failed, setFailed] = useState(false);
  const cls = `pg-wd-appmark${className ? ` ${className}` : ''}`;
  if (src && !failed) return <img className={`${cls} pg-wd-logo`} src={src} alt="" width={size} height={size} onError={() => setFailed(true)} />;
  return <span className={cls} style={{ width: size, height: size }} aria-hidden="true">{Array.from(vault)[0]?.toLocaleUpperCase() ?? '·'}</span>;
}

/** The large face's chart until the Lab's own lands (the `insight` part, PhoneInsightChart.tsx):
 *  the headline's parts or its trend. */
export function InsightChartFallback({ h }: { h: InsightHeadlineView }) {
  if (h.parts?.length) return <Parts parts={h.parts} unit={h.unit} />;
  return <PgSpark points={h.points} className="pg-wd-spark--large" />;
}

function Parts({ parts, unit }: { parts: NonNullable<InsightHeadlineView['parts']>; unit: string | null }) {
  const max = Math.max(...parts.map((p) => p.value), 1);
  return (
    <ul className="pg-wd-lab-parts">
      {parts.map((p, i) => (
        <li key={i}>
          <span className="pg-wd-lab-part-l">{p.label}</span>
          <span className="pg-wd-lab-part-bar"><i style={{ width: `${Math.max(2, (p.value / max) * 100)}%` }} /></span>
          <b>{formatValue(p.value, unit)}</b>
        </li>
      ))}
    </ul>
  );
}

export function LabFace({ item, asleep, logos, onSettled }: {
  item: LabFaceItem;
  asleep: boolean;
  logos?: Record<string, number>;
  onSettled?: (state: Exclude<RefreshState, 'idle' | 'running'>) => void;
}) {
  const { t } = useI18n();
  const lab = item.lab;
  const slug = 'hidden' in lab ? '' : lab.slug;
  const refresh = useInsightRefresh(item.vault, slug);
  if ('hidden' in lab) {
    return (
      <>
        <div className="pg-wd-head"><span className="pg-wd-appmark" aria-hidden="true">·</span><span className="pg-wd-title" /></div>
        <p className="pg-wd-note pg-wd-lab-msg" data-testid="pg-wd-lab-hidden"><b>{t('phone.widgets.insight.hidden')}</b><span>{t('phone.widgets.insight.holdRemove')}</span></p>
      </>
    );
  }
  const h = lab.headline;
  const head = (
    <div className="pg-wd-head">
      <ProjectMark vault={item.vault} logos={logos} />
      <span className="pg-wd-title pg-wd-lab-title">{h?.title || lab.title}</span>
      {showsRefresh(item) && h ? <InsightRefreshButton vault={item.vault} slug={lab.slug} tone={insightTone(h)} asleep={asleep} onSettled={onSettled} /> : null}
    </div>
  );
  if (lab.gone || !h) {
    return <>{head}<p className="pg-wd-note pg-wd-lab-msg" data-testid="pg-wd-lab-gone"><b>{t('phone.widgets.insight.gone')}</b><span>{t('phone.widgets.insight.holdRemove')}</span></p></>;
  }
  if (h.noNumber) {
    return <>{head}<p className="pg-wd-note pg-wd-lab-msg" data-testid="pg-wd-lab-nonumber"><b>{t('phone.widgets.insight.noNumber')}</b></p></>;
  }
  if (h.freshness === 'never' || h.value === null) {
    return <>{head}<p className="pg-wd-note pg-wd-lab-msg" data-testid="pg-wd-lab-never"><b>{t('phone.widgets.insight.never')}</b>{item.size === 'small' ? null : <span>{t('phone.widgets.insight.neverBody')}</span>}</p></>;
  }
  const ch = h.render === 'funnel' ? null : changeOf(h, t);
  const lastShare = h.render === 'funnel' ? h.parts?.[h.parts.length - 1]?.share : undefined;
  // Beside the unit where the row is wide; under the number where it is not, so the name is not cut.
  const partBelow = !!h.part && (item.size === 'small' || (item.size === 'medium' && h.points.length >= 2));
  const unit = item.size !== 'small' || (h.unit ?? '').length <= 2 ? h.unit : null;
  const beside = unitWithPart(unit, partBelow ? null : h.part);
  const figure = (
    <div className="pg-wd-lab-fig" data-busy={refresh === 'running' || undefined}>
      <span className="pg-wd-lab-num">
        <b className="pg-wd-lab-value" data-testid="pg-wd-lab-value">{formatValue(h.value, null)}</b>
        {beside ? <span className="pg-wd-lab-unit">{beside}</span> : null}
      </span>
      {partBelow ? <span className="pg-wd-lab-change" data-testid="pg-wd-lab-part">{h.part}</span> : null}
      {ch ? (
        <span className="pg-wd-lab-change" data-dir={ch.dir}>
          <b>{ch.dir === 'up' ? '▲' : ch.dir === 'down' ? '▼' : '='} {ch.amount}</b>{ch.words ? ` ${ch.words}` : ''}
          {item.size === 'large' && h.points.length >= 2 ? ` · ${t('phone.widgets.insight.peak').replace('{n}', formatValue(Math.max(...h.points), null))}` : ''}
        </span>
      ) : lastShare !== undefined ? (
        <span className="pg-wd-lab-change">{t('phone.widgets.insight.funnelEnd').replace('{pct}', String(Math.round(lastShare * 100)))}</span>
      ) : null}
    </div>
  );
  if (item.size === 'small') return <>{head}{figure}</>;
  if (item.size === 'medium') {
    return (
      <>
        {head}
        <div className="pg-wd-lab-mid">
          {figure}
          {h.points.length >= 2 ? <PgSpark points={h.points} /> : null}
        </div>
      </>
    );
  }
  return (
    <>
      {head}
      {figure}
      <LabScope vault={item.vault}><Part of="insight" render={(m) => <m.InsightLargeChart slug={lab.slug} h={h} />} fallback={<InsightChartFallback h={h} />} /></LabScope>
    </>
  );
}

/** The foot line under an insight face, with its tone. */
export function LabFoot({ item }: { item: LabFaceItem }) {
  const { t, locale } = useI18n();
  const slug = 'hidden' in item.lab ? '' : item.lab.slug;
  const refresh = useInsightRefresh(item.vault, slug);
  const f = labFoot(item, refresh, t, locale);
  if (!f.text) return null;
  return <div className="pg-wd-foot" data-tone={f.tone} data-testid="pg-wd-lab-foot">{f.text}</div>;
}
