import { useLabInsight } from '../../hooks/useLab';
import { chartEntry } from '../lab/chartRegistry';
import { FilledInsight, InsightChart } from '../whiteboard/widgets/InsightWidget';
import { InsightChartFallback, type InsightHeadlineView } from './PhoneInsightFace';

const SERIES = new Set(['number', 'line']);

/** The large insight face's chart (moved from PhoneInsightFace.tsx into the `insight` part,
 *  telefon-kucuk-paket C2): the Lab's own (line chart, or the render's body) from that project's
 *  cache; until it is read, the headline's trend or parts. */
export function InsightLargeChart({ slug, h }: { slug: string; h: InsightHeadlineView }) {
  const { data } = useLabInsight(slug);
  if (data && data.cache) {
    if (SERIES.has(data.insight.render)) return <div className="pg-wd-lab-chart"><InsightChart detail={data} /></div>;
    if (chartEntry(data.insight.render).fit === 'fill' && !data.cache.app && !data.cache.html) {
      return <div className="pg-wd-lab-chart"><FilledInsight detail={data} full={false} /></div>;
    }
  }
  return <InsightChartFallback h={h} />;
}
