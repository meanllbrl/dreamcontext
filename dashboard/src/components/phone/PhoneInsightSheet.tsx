import { useEffect, useRef } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useLabInsight } from '../../hooks/useLab';
import { formatValue } from '../lab/chartBody';
import { chartEntry } from '../lab/chartRegistry';
import { InsightView } from '../sleepy/chat/InsightView';
import { PhoneSheet, PhoneSheetClose } from '../sleepy/super/PhoneSheet';
import { FilledInsight, InsightChart } from '../whiteboard/widgets/InsightWidget';
import { WidgetWindowChip } from '../whiteboard/widgets/WidgetWindowChip';
import { startInsightRefresh, useInsightRefresh, type RefreshState } from './InsightRefreshButton';
import { LabScope } from './LabScope';
import { ageWords, changeOf, labFoot, PgSpark, type InsightHeadlineView } from './PhoneInsightFace';
import { PgIcon } from './glass/icons';

/**
 * The first paragraph under the insight's `## Meaning` heading (pure), or the body's first plain
 * paragraph when it has none; markdown marks dropped. Never more than 400 characters.
 */
export function meaningParagraph(body: string | null | undefined): string {
  if (!body) return '';
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const at = lines.findIndex((l) => /^#{1,6}\s*(meaning|anlam)\b/i.test(l.trim()));
  const from = at >= 0 ? at + 1 : 0;
  const para: string[] = [];
  for (const raw of lines.slice(from)) {
    const l = raw.trim();
    if (!l) { if (para.length) break; continue; }
    if (/^#{1,6}\s/.test(l)) { if (para.length || at >= 0) break; continue; }
    para.push(l);
  }
  const text = para.join(' ').replace(/[*_`]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();
  return Array.from(text).slice(0, 400).join('');
}

const SERIES = new Set(['number', 'line']);

function SheetChart({ slug, h }: { slug: string; h: InsightHeadlineView }) {
  const { data } = useLabInsight(slug);
  if (data?.cache) {
    if (SERIES.has(data.insight.render)) return <InsightChart detail={data} />;
    if (data.cache.app || data.cache.html || chartEntry(data.insight.render).fit !== 'fill') return <InsightView spec={{ type: 'insight', id: slug, view: 'card' }} />;
    return <FilledInsight detail={data} full />;
  }
  return <PgSpark points={h.points} className="pg-wd-spark--large" />;
}

function Meaning({ slug }: { slug: string }) {
  const { data } = useLabInsight(slug);
  const text = meaningParagraph(data?.meaning);
  return text ? <p className="pg-wi-meaning" data-testid="pg-wi-meaning">{text}</p> : null;
}

/**
 * The tap on an insight widget (insight-widget D5): the Lab card itself in a sheet, in that
 * project's own Lab scope: the number and its change, the Lab chart, when it was last updated,
 * what it means, ↻ Yenile and the date window. `autoRefresh` (the Home Screen ↻ link) starts one
 * refresh as it opens and says the Home Screen copy changes on the iPhone's next redraw.
 */
export function PhoneInsightSheet({ vault, slug, headline, asleep, autoRefresh, onClose, onSettled }: {
  vault: string;
  slug: string;
  headline: InsightHeadlineView;
  asleep: boolean;
  autoRefresh?: boolean;
  onClose: () => void;
  onSettled?: (state: Exclude<RefreshState, 'idle' | 'running'>) => void;
}) {
  const { t, locale } = useI18n();
  const refresh = useInsightRefresh(vault, slug);
  const started = useRef(false);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  useEffect(() => {
    if (!autoRefresh || started.current) return;
    started.current = true;
    startInsightRefresh(vault, slug, { asleep, onSettled: (s) => settled.current?.(s) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the sheet opens
  }, []);
  const ch = changeOf(headline, t);
  const foot = labFoot({ key: '', vault, size: 'large', lab: { slug, title: headline.title, headline } }, refresh, t, locale);
  const freshLine = foot.tone === 'muted' && headline.freshness === 'fresh' && !headline.failing && !headline.manual
    ? t('phone.widgets.insight.updatedAgo').replace('{ago}', ageWords(headline.ageMin, t))
    : foot.text;
  const running = refresh === 'running';
  return (
    <PhoneSheet
      testId="pg-wi-sheet"
      className="pg-wi-sheet"
      label={headline.title}
      onClose={onClose}
      handle={(
        <div className="phone-agenda-head">
          <div className="phone-agenda-titles">
            <h2 className="phone-agenda-title">{headline.title}</h2>
            <p className="pg-wi-sub">{t('phone.widgets.insight.sheetSub').replace('{project}', () => vault)}</p>
          </div>
          <PhoneSheetClose testId="pg-wi-close" label={t('phone.widgets.gallery.close')} onClick={onClose} />
        </div>
      )}
    >
      <LabScope vault={vault}>
        <div className="pg-wi-body">
          <div className="pg-wi-card">
            <div className="pg-wi-fig" data-busy={running || undefined}>
              <b className="pg-wi-value" data-testid="pg-wi-value">{formatValue(headline.value, null)}</b>
              {headline.unit ? <span className="pg-wd-lab-unit">{headline.unit}</span> : null}
              {ch ? <span className="pg-wi-delta pg-wd-lab-change" data-dir={ch.dir}><b>{ch.dir === 'up' ? '▲' : ch.dir === 'down' ? '▼' : '='} {ch.amount}</b></span> : null}
            </div>
            <div className="pg-wi-chart"><SheetChart slug={slug} h={headline} /></div>
          </div>
          <p className="pg-wi-fresh" data-tone={foot.tone} data-testid="pg-wi-fresh">
            {foot.tone === 'muted' ? <i className="pg-wi-dot" aria-hidden="true" /> : null}{freshLine}
          </p>
          {autoRefresh ? <p className="pg-wi-note" data-testid="pg-wi-home-note">{t('phone.widgets.insight.homeNote')}</p> : null}
          <Meaning slug={slug} />
          <div className="pg-wi-actions">
            <button type="button" className="pg-wi-refresh" data-testid="pg-wi-refresh" disabled={running}
              onClick={() => startInsightRefresh(vault, slug, { asleep, onSettled })}>
              {running ? <span className="pg-wd-rf-spin" aria-hidden="true" /> : <PgIcon name="refresh" size={18} stroke={2.2} />}
              {running ? t('phone.widgets.insight.refreshing') : t('phone.widgets.insight.refresh')}
            </button>
            <span className="pg-wi-window"><WidgetWindowChip slug={slug} /></span>
          </div>
        </div>
      </LabScope>
    </PhoneSheet>
  );
}
