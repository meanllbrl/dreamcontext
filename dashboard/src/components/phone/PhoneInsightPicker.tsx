import { useMemo, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useLabInsights, type InsightSummary } from '../../hooks/useLab';
import { fold, foldRange } from '../../lib/textFold';
import { unitWithPart } from '../../lib/labValueFormat';
import { formatValue } from '../lab/chartBody';
import { LabScope } from './LabScope';
import { ageWords, ProjectMark, shortDate } from './PhoneInsightFace';
import { PgIcon } from './glass/icons';

/** `GET /api/widgets/gallery` `insightProjects`: visible projects with at least one insight. */
export interface InsightProjectView { vault: string; count: number }

type T = (k: string) => string;

/** The insight step's rows (pure, D4): the search matches title, category and slug with a
 *  Turkish fold; added ones go under "Added"; the rest are grouped by the Lab's category in the
 *  Lab's order, uncategorised last under "Other". */
export function pickerSections(list: readonly InsightSummary[], query: string, added: ReadonlySet<string>): {
  groups: Array<{ category: string | null; rows: InsightSummary[] }>;
  added: InsightSummary[];
  /** Rows still to add (the "N results" header); added ones are counted out. */
  count: number;
  /** Every row the search matched, added ones included ("no match" only at 0). */
  hits: number;
} {
  const q = fold(query.trim());
  const hits = q ? list.filter((i) => [i.title, i.category ?? '', i.slug].some((s) => fold(s).includes(q))) : [...list];
  const groups = new Map<string | null, InsightSummary[]>();
  const done: InsightSummary[] = [];
  for (const i of hits) {
    if (added.has(i.slug)) { done.push(i); continue; }
    const c = i.category?.trim() || null;
    const g = groups.get(c) ?? [];
    g.push(i);
    groups.set(c, g);
  }
  const ordered = [...groups.entries()].sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : 0));
  return { groups: ordered.map(([category, rows]) => ({ category, rows })), added: done, count: hits.length - done.length, hits: hits.length };
}

const RENDER_WORDS = new Set(['number', 'line', 'bar', 'bar_compare', 'stacked', 'pie', 'heatmap', 'breakdown', 'funnel', 'table', 'raw', 'app']);
const GLYPH: Record<string, string> = { number: '#', line: '↗', funnel: '⏷', pie: '◔', table: '▦', raw: '▦', app: '▣' };

function renderWords(r: string, t: T): string {
  return RENDER_WORDS.has(r) ? t(`phone.widgets.insight.render.${r}`) : r;
}

function Marked({ text, query }: { text: string; query: string }) {
  const r = foldRange(text, query);
  if (!r) return <>{text}</>;
  return <>{text.slice(0, r[0])}<mark className="pg-wi-hit">{text.slice(r[0], r[1])}</mark>{text.slice(r[1])}</>;
}

function Row({ i, added, busy, query = '', onAdd }: { i: InsightSummary; added: boolean; busy: boolean; query?: string; onAdd: () => void }) {
  const { t, locale } = useI18n();
  const gran = i.granularity === 'daily' || i.granularity === 'weekly' || i.granularity === 'monthly' ? t(`phone.widgets.insight.gran.${i.granularity}`) : '';
  const failing = !!i.error && (!i.fetchedAt || (i.errorAt ?? '') > i.fetchedAt);
  const warn = failing || (i.stale === true && i.autoSync !== false);
  const age = i.fetchedAt
    ? (failing ? `⚠ ${shortDate(i.fetchedAt, locale)}` : ageWords(i.staleMinutes, t))
    : t('phone.widgets.insight.never');
  return (
    <div className="pg-wg-row pg-wi-row" data-testid={`pg-wi-pick-${i.slug}`}>
      <span className="pg-wi-glyph" aria-hidden="true">{GLYPH[i.render] ?? '▮'}</span>
      <span className="pg-wg-tx">
        <b><Marked text={i.title} query={query} /></b>
        <small>{[renderWords(i.render, t), gran].filter(Boolean).join(' · ')}</small>
      </span>
      <span className="pg-wi-val">
        <b>{i.latest === null ? '—' : formatValue(i.latest, null)}</b>
        <small data-tone={warn ? 'warn' : undefined}>{unitWithPart(i.latestPart, age)}</small>
      </span>
      {added ? (
        <span className="pg-wg-added" data-testid="pg-wg-added"><PgIcon name="check" size={18} />{t('phone.widgets.gallery.added')}</span>
      ) : (
        <button type="button" className="pg-wg-add" disabled={busy} onClick={onAdd} data-testid="pg-wi-add">
          <PgIcon name="plus" size={18} />{t('phone.widgets.gallery.add')}
        </button>
      )}
    </div>
  );
}

function InsightStep({ added, busy, onAdd }: { added: ReadonlySet<string>; busy: string | null; onAdd: (slug: string) => void }) {
  const { t } = useI18n();
  const q = useLabInsights();
  const [query, setQuery] = useState('');
  const s = useMemo(() => pickerSections(q.data ?? [], query, added), [q.data, query, added]);
  return (
    <div className="pg-wi-step" data-testid="pg-wi-insights">
      <label className="pg-wi-search">
        <PgIcon name="search" size={18} />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('phone.widgets.insight.search')}
          aria-label={t('phone.widgets.insight.search')} data-testid="pg-wi-search" autoComplete="off" />
      </label>
      {!q.data ? (
        q.error ? <p className="pg-list-note" role="alert">{t('phone.widgets.failed')}</p> : <p className="pg-wg-quiet">{t('phone.widgets.gallery.loading')}</p>
      ) : (
        <>
          {query.trim() && s.count > 0 ? <h4 className="pg-wi-h" data-testid="pg-wi-count">{t('phone.widgets.insight.results').replace('{n}', String(s.count))}</h4> : null}
          {s.groups.map((g) => (
            <section key={g.category ?? '\u0000'} className="pg-wi-group">
              {!query.trim() ? <h4 className="pg-wi-h">{g.category ?? t('phone.widgets.insight.other')}</h4> : null}
              {g.rows.map((i) => <Row key={i.slug} i={i} added={false} busy={busy !== null} query={query} onAdd={() => onAdd(i.slug)} />)}
            </section>
          ))}
          {s.added.length ? (
            <section className="pg-wi-group" data-testid="pg-wi-added">
              <h4 className="pg-wi-h">{t('phone.widgets.insight.addedH')}</h4>
              {s.added.map((i) => <Row key={i.slug} i={i} added busy onAdd={() => undefined} />)}
            </section>
          ) : null}
          {s.hits === 0 ? <p className="pg-wg-quiet">{t('phone.widgets.insight.noMatch')}</p> : null}
        </>
      )}
    </div>
  );
}

/**
 * Add widget → Insight (insight-widget D4): the project (skipped when there is one), then its
 * insights with a search on top, grouped by the Lab's category; each with its current value and
 * age (amber when stale or failing) and "+ Add", which puts it on top of the board at M and keeps
 * the sheet. The list is that project's own `GET /api/lab`, in its own Lab scope.
 */
export function PhoneInsightPicker({ projects, project, onProject, added, busy, onAdd, logos }: {
  projects: readonly InsightProjectView[];
  logos?: Record<string, number>;
  /** The chosen project, or null on the project step. */
  project: string | null;
  onProject: (vault: string) => void;
  /** `vault\nslug` of every insight already on the board. */
  added: ReadonlySet<string>;
  busy: string | null;
  onAdd: (vault: string, slug: string) => void;
}) {
  const { t } = useI18n();
  const mine = useMemo(() => {
    if (!project) return new Set<string>();
    const pre = `${project}\n`;
    return new Set([...added].filter((k) => k.startsWith(pre)).map((k) => k.slice(pre.length)));
  }, [added, project]);
  if (project) {
    return <LabScope vault={project}><InsightStep added={mine} busy={busy} onAdd={(slug) => onAdd(project, slug)} /></LabScope>;
  }
  return (
    <div className="pg-wi-step" data-testid="pg-wi-projects">
      <div className="pg-info-list pg-wi-projects">
        {projects.map((p) => (
          <button key={p.vault} type="button" className="pg-info-row pg-wi-project" onClick={() => onProject(p.vault)} data-testid={`pg-wi-project-${p.vault}`}>
            <ProjectMark vault={p.vault} logos={logos} size={44} className="pg-wi-plogo" />
            <span className="pg-wg-tx"><b>{p.vault}</b><small>{t('phone.widgets.insight.count').replace('{n}', String(p.count))}</small></span>
            <PgIcon name="forward" size={18} />
          </button>
        ))}
      </div>
      <p className="pg-wg-quiet">{t('phone.widgets.insight.projectsNote')}</p>
    </div>
  );
}
