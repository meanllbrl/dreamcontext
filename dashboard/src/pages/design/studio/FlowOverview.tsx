/**
 * A flow's overview (D10 takvim, approved drawing `takvim-studio-taslak`): Screens | Parts | Theme.
 * Screens are the flow's groups in order, each a row of the same tiles the Home and the Library draw,
 * numbered by step; a long group shows its first tiles and a "+n" that opens the rest. Parts are the
 * system's parts this flow uses, by folder. The board itself opens from "Open in canvas".
 */
import { useState } from 'react';
import { useVault } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import type { LibraryItem } from './studioApi';
import { GalleryTile } from './Gallery';
import { flowOf, screenTitle, type DesignStateDto, type DesignView, type StateFlow, type StateMaster, type StateScreen } from '../designModel';

/** Tiles a closed group shows before its "+n" (the drawing's row). */
export const GROUP_PREVIEW = 4;

/** A screen as a gallery tile: its step and plain title, its open comments as the badge. */
export function screenItem(f: StateFlow, sc: StateScreen): LibraryItem {
  return {
    kind: 'screen', slug: `flow:${f.slug}:${sc.key}`, screen: { flow: f.slug, key: sc.key },
    title: sc.step !== null ? `${sc.step} · ${screenTitle(sc)}` : screenTitle(sc),
    thumb: null, when: '', openComments: sc.commentCount, version: null,
  };
}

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

type Tab = 'screens' | 'parts';

export function FlowOverview({ state, flow, go }: { state: DesignStateDto; flow: string; go: (v: DesignView) => void }) {
  const { t } = useI18n();
  const { vault } = useVault();
  const [tab, setTab] = useState<Tab>('screens');
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const f = flowOf(state, flow);
  if (!f) return <p className="dsn-empty-note">{flow}</p>;
  const parts = partsOfFlow(state.system?.masters ?? [], flow);
  const nParts = parts.reduce((n, g) => n + g.parts.length, 0);
  return (
    <div className="dsn-overview" data-testid="dsn-flow-overview">
      <div className="dsn-seg" role="tablist" aria-label={f.title}>
        <button type="button" role="tab" className="dsn-seg-btn" aria-selected={tab === 'screens'} onClick={() => setTab('screens')} data-testid="dsn-flow-tab-screens">{t('studio.screens')} <span className="dsn-seg-n">{f.screenCount}</span></button>
        <button type="button" role="tab" className="dsn-seg-btn" aria-selected={tab === 'parts'} onClick={() => setTab('parts')} data-testid="dsn-flow-tab-parts">{t('std.parts')} <span className="dsn-seg-n">{nParts}</span></button>
        <button type="button" role="tab" className="dsn-seg-btn" aria-selected={false} disabled={!state.system} onClick={() => go({ kind: 'theme' })}>{t('studio.theme')}</button>
      </div>
      {tab === 'screens' && f.screenCount === 0 && (
        <p className="dsn-hint" data-testid="dsn-flow-empty">{t('studio.flowNoScreens')} <button type="button" className="dsn-link" onClick={() => go({ kind: 'canvas', flow: f.slug })}>{t('studio.openCanvas')}</button></p>
      )}
      {tab === 'screens' && f.groups.map((g, gi) => {
        const all = opened.has(g.name) || g.screens.length <= GROUP_PREVIEW + 1;
        const shown = all ? g.screens : g.screens.slice(0, GROUP_PREVIEW);
        return (
          <section key={`${gi}:${g.name}`} className="dsn-group std-home-sec" data-testid="dsn-flow-group">
            <h3>{g.name} <span className="dsn-meta">{g.screens.length}</span></h3>
            <div className="std-grid">
              {shown.map((sc) => <GalleryTile key={sc.key} it={screenItem(f, sc)} state={state} vault={vault ?? null} onOpen={() => go({ kind: 'screen', flow: f.slug, key: sc.key })} />)}
              {!all && <button type="button" className="dsn-more" onClick={() => setOpened((s) => new Set(s).add(g.name))} data-testid="dsn-flow-more">+{g.screens.length - shown.length}</button>}
            </div>
          </section>
        );
      })}
      {tab === 'parts' && (nParts === 0
        ? <p className="dsn-hint">{t('studio.noPartsHere')}</p>
        : parts.map((g) => (
          <section key={g.folder ?? ''} className="dsn-group">
            <h3>{g.folder ?? t('studio.noFolder')} <span className="dsn-meta">{g.parts.length}</span></h3>
            <div className="dsn-grid dsn-grid--comps">
              {g.parts.map((m) => (
                <button key={m.name} type="button" className="dsn-tile dsn-tile--row" onClick={() => go({ kind: 'component', name: m.name })}>
                  <span className="dsn-tile-title">{m.name}</span>
                  <span className="dsn-tile-sub">{m.usedIn.find((u) => u.slug === flow)?.cards ?? 0} · {f.title}</span>
                </button>
              ))}
            </div>
          </section>
        )))}
    </div>
  );
}
