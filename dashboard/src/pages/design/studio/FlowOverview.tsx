/** Flow navigation stays above the live review. Only empty flows need a landing state. */
import { useI18n } from '../../../context/I18nContext';
import { flowOf, screenTitle, type DesignStateDto, type DesignView, type StateMaster } from '../designModel';

/** The system's parts this flow uses, by folder (no folder last), in the system's order. */
export function partsOfFlow(masters: readonly StateMaster[], flow: string): { folder: string | null; parts: StateMaster[] }[] {
  const out = new Map<string | null, StateMaster[]>();
  for (const m of masters) {
    if (!m.usedIn.some((u) => u.slug === flow)) continue;
    const list = out.get(m.folder) ?? [];
    list.push(m);
    out.set(m.folder, list);
  }
  return [...out.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : 0))
    .map(([folder, parts]) => ({ folder, parts }));
}

export function FlowOverview({ state, flow, go }: { state: DesignStateDto; flow: string; go: (v: DesignView) => void }) {
  const { t } = useI18n();
  const f = flowOf(state, flow);
  if (!f) return <p className="dsn-empty-note">{flow}</p>;
  const parts = partsOfFlow(state.system?.masters ?? [], flow);
  const nParts = parts.reduce((n, g) => n + g.parts.length, 0);
  return <>
    <div className="dsn-seg dsn-flow-nav" role="group" aria-label={f.title}>
      <label className="dsn-seg-btn">
        {t('studio.screens')} <span className="dsn-seg-n">{f.screenCount}</span> ▾
        <select aria-label={t('studio.screens')} data-testid="dsn-flow-tab-screens" value="" disabled={!f.screenCount}
          onChange={e => go({ kind: 'screen', flow, key: e.target.value })}>
          <option value="" disabled>{t('studio.screens')}</option>
          {f.groups.map((group, i) => (
            <optgroup key={i} label={group.name}>
              {group.screens.map(sc => <option key={sc.key} value={sc.key}>
                {sc.step !== null ? sc.step + ' · ' : ''}{screenTitle(sc)}{sc.commentCount ? ' (' + sc.commentCount + ')' : ''}
              </option>)}
            </optgroup>
          ))}
        </select>
      </label>
      <label className="dsn-seg-btn">
        {t('std.parts')} <span className="dsn-seg-n">{nParts}</span> ▾
        <select aria-label={t('std.parts')} data-testid="dsn-flow-tab-parts" value="" disabled={!nParts}
          onChange={e => go({ kind: 'component', name: e.target.value })}>
          <option value="" disabled>{t('std.parts')}</option>
          {parts.map(group => (
            <optgroup key={group.folder ?? ''} label={group.folder ?? t('studio.noFolder')}>
              {group.parts.map(part => <option key={part.name} value={part.name}>{part.name} · {part.usedIn.find(u => u.slug === flow)?.cards ?? 0}</option>)}
            </optgroup>
          ))}
        </select>
      </label>
      <button type="button" className="dsn-seg-btn" disabled={!state.system} onClick={() => go({ kind: 'theme' })} data-testid="dsn-flow-theme">{t('studio.theme')}</button>
    </div>
    {!f.screenCount && <p className="dsn-hint" data-testid="dsn-flow-empty">{t('studio.flowNoScreens')}</p>}
  </>;
}
