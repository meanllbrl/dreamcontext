import { useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { LINE_MARKS, QuietLine } from './QuietLine';
import { eventWords, type EventPhrase } from './superEventWords';
import type { SuperEventGroup } from './superHandover';
import { openJobRow } from './superJobsStore';

/**
 * One event turn as one quiet line, on the phone and the Mac (plan r4 D2, D8; owner 2026-12-24,
 * drawing A): "3 jobs reported back". A press opens it. The Mac shows the jobs (a name shows that
 * child beside the centre) and the super agent's own steps at once; the phone lists the jobs first
 * and offers the steps under them. A batch the super agent asked the owner in renders full: this
 * line heads it, nothing is folded. A turn with nothing to tell draws nothing.
 */
export function SuperEventLine({ group, titleFor, phone, expanded, onToggle }: {
  group: SuperEventGroup;
  titleFor: (child: string) => string;
  phone: boolean;
  expanded: boolean;
  onToggle: (anchor: string) => void;
}) {
  const { t } = useI18n();
  const [listed, setListed] = useState(false);
  const words = eventWords(group, titleFor);
  if (!words) return null;
  const say = (p: EventPhrase) => t(p.key).replace('{n}', String(p.fill.n ?? '')).replace('{name}', () => p.fill.name ?? '');
  const hasSteps = expanded || (!group.full && group.folded.length > 0);
  // One job on the phone is already named whole by the line; the Mac's row adds its note and its link.
  const rows = words.jobs.length > (phone ? 1 : 0) ? words.jobs : [];
  const opens = rows.length > 0 || hasSteps;
  // On the Mac the steps open with the line, so an expanded turn is an open one (a remount keeps it).
  const open = listed || (!phone && expanded);
  const press = () => {
    setListed(!open);
    if (!phone && hasSteps && expanded === open) onToggle(group.anchor);
  };
  return (
    <div
      className="super-event-line"
      data-testid="super-event-line"
      data-item-id={group.anchor}
      data-kind={group.kind}
      data-full={group.full ? 'true' : undefined}
      data-expanded={expanded ? 'true' : undefined}
    >
      <QuietLine
        mark={LINE_MARKS[words.icon]}
        text={[words, ...words.notes].map(say).join(', ')}
        tone={words.icon === 'alert' ? 'alert' : undefined}
        testId="super-event-line-toggle"
        {...(opens ? { open, onTap: press } : {})}
      />
      {opens && open && (rows.length > 0 || phone) && (
        <div className="quiet-line-rows" data-testid="super-event-jobs">
          {rows.map((j) => {
            const state = <span className="quiet-line-time">{t(`super.line.state.${j.state}`)}</span>;
            const tone = j.state === 'stuck' || j.state === 'failed' ? 'alert' : undefined;
            const name = (phone ? j.name : j.title) ?? t('super.line.job');
            return phone || !j.title
              ? <div key={j.id} className="quiet-line-row" data-tone={tone}><span className="quiet-line-row-name">{name}</span>{state}</div>
              : (
                <button key={j.id} type="button" className="quiet-line-row" data-tone={tone} data-testid="super-event-job" onClick={() => openJobRow(`c:${j.id}`)}>
                  <span className="quiet-line-row-name">{name}</span>{state}
                </button>
              );
          })}
          {phone && hasSteps && (
            <button type="button" className="quiet-line-row quiet-line-row--act" data-haptic="light" data-testid="super-event-steps" aria-expanded={expanded} onClick={() => onToggle(group.anchor)}>
              {t(expanded ? 'super.line.hideSteps' : 'super.line.showSteps')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
