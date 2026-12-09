/**
 * Studio (page id `design`; the owner named the tab "Studio", 8 Dec): the project's one design
 * system and its flows. The tree lives in the window's sidebar under the open project (the
 * Whiteboard explorer's slot); the page draws the head bar and the view: overview (Flows | Screens |
 * Components), a screen, the live prototype, a component, the theme, a flow's canvas (the board
 * editor itself, composer included) and the empty state. Approved drawing: `design-sekmesi-8-aralik-jakob`.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useApi, useVault } from '../context/VaultContext';
import { useI18n } from '../context/I18nContext';
import { useFocusTarget, type FocusTarget } from '../hooks/useFocusTarget';
import { readDeviceShell, useIsNewShell } from '../lib/uxMode';
import { useChromeSlots } from '../components/layout/chromeSlots';
import { useChrome } from '../components/layout/WindowChrome';
import { useIsMobile } from '../hooks/useIsMobile';
import { publishPageDetail } from '../lib/pageContext';
import { sendFromPageAwait } from '../lib/superPageBridge';
import { WhiteboardEditor } from '../components/whiteboard/WhiteboardEditor';
import { LoadingSkeleton } from '../components/common/LoadingSkeleton';
import { focusMasterOnOpen } from '../hooks/boardLibraryRecords';
import { DesignTree, NewFlowInput, newFlowBlocked, useNewFlowField, type NewFlowField } from './design/DesignTree';
import { DesignFrame } from './design/DesignFrame';
import { ScreenStage, useBox } from './design/ScreenStage';
import { useDesignState, useSpecimen, useThemes } from './design/useDesign';
import {
  NARROW_PX, OVERVIEW, componentTree, designOfFlow, designsOf, flowOf, fmt, parseViewId, playOrder, screenOf, screenTitle, viewId,
  type DesignStateDto, type DesignView, type LibraryFilter, type StateMaster,
} from './design/designModel';
import { LibraryPage } from './design/studio/LibraryPage';
import { DesignSections, HomePage, areaName, type LibraryPreset } from './design/studio/Gallery';
import { AssetPage } from './design/studio/AssetPage';
import { useAssetTitle } from './design/studio/studioApi';
import './DesignPage.css';
import './design/studio/Studio.css';

export function DesignPage({ focus }: { focus?: FocusTarget } = {}) {
  const api = useApi();
  const { vault, bus, isActive } = useVault();
  const inSidebar = useIsNewShell() && !readDeviceShell();
  const slots = useChromeSlots();
  const chrome = useChrome();
  const { t } = useI18n();
  const phone = useIsMobile();
  // A phone, or a pane narrower than NARROW_PX (a split window): the tree becomes a picker in the
  // head, the prototype fills the screen and the comments are a sheet. Measured, so it follows the pane.
  const [pageRef, pageBox] = useBox<HTMLDivElement>();
  const narrow = phone || (pageBox.w > 0 && pageBox.w < NARROW_PX);
  const [view, setView] = useState<DesignView>(() => parseViewId(focus?.id));
  // The Home's search and the tree's "Seni bekleyen" open the Library with these set.
  const [preset, setPreset] = useState<LibraryPreset | null>(null);
  useFocusTarget(focus, (id) => { setPreset(null); setLibKey((k) => k + 1); setView(parseViewId(id)); });
  // A Library preset (Home's search, "Seni bekleyen") belongs to the one navigation that set it:
  // any other move drops it, so the Library never reopens filtered by an old intent.
  // Every navigation from outside the Library remounts it (libKey), so its filters start clean.
  const [libKey, setLibKey] = useState(0);
  const go = useCallback((v: DesignView) => { setPreset(null); setLibKey((k) => k + 1); setView(v); }, []);
  const onKind = useCallback((filter: LibraryFilter) => setView({ kind: 'library', filter }), []);
  const design = useDesignState();
  const state = design.data;
  const [commenting, setCommenting] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const assetTitle = useAssetTitle(view.kind === 'asset' ? view.slug : null);
  const openLibrary = useCallback((p: Omit<LibraryPreset, 'n'>) => { setPreset((cur) => ({ ...p, n: (cur?.n ?? 0) + 1 })); setLibKey((k) => k + 1); setView({ kind: 'library', filter: 'all' }); }, []);

  useEffect(() => { if (view.kind !== 'proto' && view.kind !== 'screen') setCommenting(false); }, [view.kind]);
  useEffect(() => {
    publishPageDetail(bus, 'design', { page: 'design', view: viewId(view) });
    return () => publishPageDetail(bus, 'design', null);
  }, [bus, view]);

  const sidebarSlot = isActive ? (slots.boards ?? null) : null;
  // The tree (and its New flow field) is drawn only into the sidebar; without one the head shows the field.
  const treeSlot = inSidebar ? sidebarSlot : null;
  const newFlow = async (name: string, folder: string | null) => {
    setError(null);
    try {
      const r = await api.post<{ slug: string }>('/design/flows', folder ? { name, folder } : { name });
      await design.refresh();
      go({ kind: 'flow', flow: r.slug });
    } catch (e) { setError((e as Error).message); }
  };
  const nf = useNewFlowField((n, f) => void newFlow(n, f));
  const startEmpty = async () => {
    setError(null);
    try { await api.post('/design/system', {}); await design.refresh(); go({ kind: 'theme' }); } catch (e) { setError((e as Error).message); }
  };

  const tree = (
    <DesignTree
      state={state} view={view} go={go} query={chrome.sidebarQuery ?? ''}
      slot={treeSlot} footSlot={inSidebar && isActive ? (slots.boardsFoot ?? null) : null}
      nf={nf} onWaiting={() => openLibrary({ waiting: true })}
    />
  );

  if (design.isLoading || !state) {
    return <div className="dsn-page" ref={pageRef}>{tree}{design.isError ? <p className="dsn-empty-note" role="alert">{fmt(t('studio.loadFailed'), { why: (design.error as Error)?.message ?? '' })}</p> : <LoadingSkeleton shape="canvas" label={t('studio.loading')} />}</div>;
  }

  const crumbs = crumbsOf(state, view, vault ?? '', t, assetTitle);
  // No system and no flow: the Design side is empty, but the Library (and an asset) still opens.
  const empty = !state.system && state.flows.length === 0 && view.kind !== 'library' && view.kind !== 'asset';

  return (
    <div className="dsn-page" ref={pageRef} data-narrow={narrow ? '' : undefined}>
      {tree}
      <div className="dsn-card">
        <header className="dsn-head">
          {(!inSidebar || narrow) && <ViewPicker state={state} view={view} go={go} assetTitle={assetTitle} onWaiting={() => openLibrary({ waiting: true })} />}
          <nav className="dsn-crumbs" aria-label={t('studio.whereYouAre')}>
            {crumbs.map((c, i) => (
              <span key={i} className="dsn-crumb" data-last={i === crumbs.length - 1 ? '' : undefined}>
                {c.to ? <button type="button" onClick={() => go(c.to!)}>{c.label}</button> : c.label}
                {i < crumbs.length - 1 && <span className="dsn-crumb-sep">/</span>}
              </span>
            ))}
          </nav>
          <div className="dsn-head-right" ref={setBar}>
            {!treeSlot && <NewFlowInput nf={nf} />}
            <HeadActions s={state} v={view} go={go} nf={nf} />
          </div>
        </header>
        {error && <p className="dsn-error" role="alert">{error}</p>}
        <div className="dsn-body">
          {empty && view.kind !== 'archive' ? <EmptyState onStart={() => void startEmpty()} bus={bus} archive={state.archive} go={go} /> : renderView()}
        </div>
      </div>
    </div>
  );

  function renderView(): ReactNode {
    const s = state!;
    switch (view.kind) {
      case 'overview': return view.tab === 'components'
        ? <div className="dsn-overview"><ComponentsGrid state={s} go={go} /></div>
        : view.tab === 'screens' ? <LibraryPage filter="screen" go={go} />
        : <HomePage state={s} go={go} onSearch={(q) => openLibrary({ q })} onWaiting={() => openLibrary({ waiting: true })} />;
      case 'flow': return <FlowCanvas key={view.flow} slug={view.flow} go={go} state={s} />;
      case 'archive': return <FlowCanvas key={view.slug} slug={view.slug} go={go} state={s} />;
      case 'screen':
      case 'proto':
        return (
          <ScreenStage key={`${view.kind}`} state={s} flow={view.flow} screenKey={view.key} mode={view.kind === 'proto' ? 'proto' : 'page'}
            commenting={commenting} setCommenting={setCommenting} theme={theme} setTheme={setTheme} go={go} barSlot={bar} narrow={narrow} />
        );
      case 'component': return <ComponentPage state={s} name={view.name} go={go} />;
      case 'theme': return <ThemePage state={s} />;
      case 'library': return <LibraryPage key={libKey} filter={view.filter} go={go} preset={preset} onKind={onKind} />;
      case 'asset': return <AssetPage slug={view.slug} go={go} barSlot={bar} narrow={narrow} />;
      case 'design': return <DesignSections state={s} id={view.id} go={go} />;
      case 'folder': return <LibraryPage key={`folder:${view.name}`} filter="all" folder={view.name} go={go} />;
    }
  }
}

// ─── the head bar ────────────────────────────────────────────────────────────

type T = (key: string) => string;
interface Crumb { label: string; to?: DesignView }

/** The design a flow sits in, as a crumb, when it holds more than this one section. */
function designCrumb(s: DesignStateDto, flow: string): Crumb[] {
  const d = designOfFlow(s, flow);
  return d && d.sections.length > 1 ? [{ label: areaName(d.name), to: { kind: 'design', id: d.id } }] : [];
}

function crumbsOf(s: DesignStateDto, v: DesignView, project: string, t: T, assetTitle: string | null): Crumb[] {
  const root: Crumb = { label: t('std.home'), to: OVERVIEW };
  const components: Crumb = { label: t('std.parts'), to: { kind: 'overview', tab: 'components' } };
  void project;
  switch (v.kind) {
    case 'overview': return v.tab === 'components' ? [root, { label: t('std.parts') }] : v.tab === 'screens' ? [root, { label: t('std.filter.screen') }] : [{ label: t('std.home') }];
    case 'flow': return [root, ...designCrumb(s, v.flow), { label: areaName(flowOf(s, v.flow)?.title ?? v.flow) }];
    case 'design': return [root, { label: areaName(designsOf(s).find((d) => d.id === v.id)?.name ?? v.id) }];
    case 'folder': return [root, { label: t('std.folders') }, { label: v.name }];
    case 'archive': return v.slug === s.system?.slug
      ? [components, { label: s.system.title }, { label: t('studio.canvas') }]
      : [{ label: t('studio.archive'), to: OVERVIEW }, { label: s.archive.find((a) => a.slug === v.slug)?.title ?? v.slug }];
    case 'screen':
    case 'proto': {
      const f = screenOf(s, v.flow, v.key);
      const out: Crumb[] = [root, ...designCrumb(s, v.flow), { label: areaName(f?.flow.title ?? v.flow), to: { kind: 'flow', flow: v.flow } }];
      out.push(v.kind === 'proto' ? { label: f ? screenTitle(f.screen) : v.key, to: { kind: 'screen', flow: v.flow, key: v.key } } : { label: f ? screenTitle(f.screen) : v.key });
      return out;
    }
    case 'component': {
      const out: Crumb[] = [components];
      out.push({ label: v.name });
      return out;
    }
    case 'theme': return [components, { label: t('studio.theme') }];
    case 'library': return v.filter === 'all' ? [root, { label: t('std.filter.all') }] : [root, { label: t(`std.filter.${v.filter}`) }];
    case 'asset': return [root, { label: assetTitle ?? v.slug }];
  }
}

function HeadActions({ s, v, go, nf }: { s: DesignStateDto; v: DesignView; go: (v: DesignView) => void; nf: NewFlowField }): ReactNode {
  const { t } = useI18n();
  const blocked = newFlowBlocked(s);
  if (v.kind === 'overview') {
    const first = s.flows[0];
    return <>
      <button type="button" className="dsn-btn" disabled={!first} onClick={() => first && go({ kind: 'flow', flow: first.slug })} title={t('studio.newScreenHint')}>{t('studio.newScreen')}</button>
      <button type="button" className="dsn-btn dsn-btn--primary" disabled={!!blocked} title={blocked ? t(blocked) : undefined} onClick={() => nf.open({ kind: 'flow', folder: null })} data-testid="dsn-new-flow">{t('studio.newFlow')}</button>
    </>;
  }
  if (v.kind === 'flow') {
    const f = flowOf(s, v.flow);
    const order = playOrder(f);
    const withComments = order.find((x) => x.commentCount > 0) ?? order[0];
    return <>
      <button type="button" className="dsn-btn" disabled={!withComments} onClick={() => withComments && go({ kind: 'screen', flow: v.flow, key: withComments.key })}>{t('studio.comment')} {f?.openComments ? <span className="dsn-btn-n">{f.openComments}</span> : null}</button>
      <button type="button" className="dsn-btn dsn-btn--primary" disabled={!order[0]} onClick={() => order[0] && go({ kind: 'proto', flow: v.flow, key: order[0].key })} data-testid="dsn-flow-present">▷ {t('studio.present')}</button>
    </>;
  }
  if (v.kind === 'component') {
    const m = s.system?.masters.find((x) => x.name === v.name);
    return <>
      {m && <span className="dsn-chip">{t(`studio.levelOne.${m.level}`)}</span>}
      {m && <span className="dsn-chip">{fmt(t('studio.variantsStates'), { v: m.variants.length + 1, s: m.states.length + 1 })}</span>}
      {s.system && <OpenCanvas slug={s.system.slug} master={v.name} go={go} />}
    </>;
  }
  if (v.kind === 'theme') return s.system ? <OpenCanvas slug={s.system.slug} go={go} /> : null;
  // Screen and prototype: the stage portals its own controls here (the prototype's ends with the theme).
  return null;
}

/** Opens the board's canvas; with `master`, the canvas lands on that master (as a library link does). */
function OpenCanvas({ slug, master, go }: { slug: string; master?: string; go: (v: DesignView) => void }) {
  const { vault } = useVault();
  const { t } = useI18n();
  const open = () => { if (master) focusMasterOnOpen(vault, slug, master); go({ kind: 'archive', slug }); };
  return <button type="button" className="dsn-btn" onClick={open} data-testid="dsn-open-canvas">{t('studio.openCanvas')}</button>;
}

/**
 * No sidebar or a narrow pane (a phone): the same short flat list as the tree, as one picker (the
 * phone shows it as its own sheet). Home, Seni bekleyen, the kinds, Parçalar, then one row per area.
 */
const WAITING_ID = '__waiting';
function ViewPicker({ state, view, go, assetTitle, onWaiting }: { state: DesignStateDto; view: DesignView; go: (v: DesignView) => void; assetTitle: string | null; onWaiting: () => void }) {
  const { t } = useI18n();
  const main = [
    { id: viewId(OVERVIEW), label: t('std.home') },
    { id: WAITING_ID, label: t('std.waiting') },
    { id: viewId({ kind: 'library', filter: 'screen' }), label: t('std.filter.screen') },
    { id: viewId({ kind: 'library', filter: 'image' }), label: t('std.filter.image') },
    { id: viewId({ kind: 'library', filter: 'video' }), label: t('std.filter.video') },
    { id: viewId({ kind: 'overview', tab: 'components' }), label: t('std.parts') },
  ];
  // The designs, each the way it opens (one section: that section; more: its sections page).
  // A design of several sections lists them under it, so an open section is always a row.
  const areas = designsOf(state).flatMap((d) => d.sections.length === 1
    ? [{ id: viewId({ kind: 'flow', flow: d.sections[0].flow }), label: areaName(d.name) }]
    : [{ id: viewId({ kind: 'design', id: d.id }), label: areaName(d.name) },
      ...d.sections.map((sec) => ({ id: viewId({ kind: 'flow', flow: sec.flow }), label: `\u00a0\u00a0· ${areaName(flowOf(state, sec.flow)?.title ?? sec.flow)}` }))]);
  const current = viewId(view);
  const listed = main.some((o) => o.id === current) || areas.some((o) => o.id === current);
  const shownScreen = view.kind === 'screen' || view.kind === 'proto' ? screenOf(state, view.flow, view.key) : null;
  const label = view.kind === 'asset' ? (assetTitle ?? view.slug)
    : view.kind === 'screen' || view.kind === 'proto' ? (shownScreen ? screenTitle(shownScreen.screen) : view.key)
    : view.kind === 'component' ? view.name
    : view.kind === 'flow' ? areaName(flowOf(state, view.flow)?.title ?? view.flow)
    : view.kind === 'design' ? areaName(designsOf(state).find((d) => d.id === view.id)?.name ?? view.id)
    : view.kind === 'folder' ? view.name
    : view.kind === 'theme' ? t('studio.theme')
    : t('studio.canvas');
  return (
    <select className="dsn-picker" aria-label={t('studio.open')} value={current} onChange={(e) => { if (e.target.value === WAITING_ID) onWaiting(); else go(parseViewId(e.target.value)); }} data-testid="dsn-picker">
      {!listed && <option value={current}>{label}</option>}
      {main.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      {areas.length > 0 && <optgroup label={t('std.designs')}>{areas.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</optgroup>}
    </select>
  );
}

// ─── the overview (a, a2) ────────────────────────────────────────────────────

function plural(t: T, n: number, one: string, many: string): string {
  return n === 1 ? t(one) : fmt(t(many), { n });
}

function ComponentsGrid({ state, go }: { state: DesignStateDto; go: (v: DesignView) => void }) {
  const { t } = useI18n();
  const tree = componentTree(state.system?.masters ?? []);
  return (
    <>
      {state.system && (
        <div className="dsn-grid dsn-grid--comps">
          <button type="button" className="dsn-tile dsn-tile--row" onClick={() => go({ kind: 'theme' })} data-testid="dsn-tile-theme"><span className="dsn-tile-title">{t('studio.theme')}</span><span className="dsn-tile-sub">{state.system.themes.join(' · ')}</span></button>
        </div>
      )}
      {tree.map((l) => l.total > 0 && (
        <section key={l.level} className="dsn-group">
          <h3>{t(`studio.level.${l.level}`)} <span className="dsn-meta">{l.total}</span></h3>
          <div className="dsn-grid dsn-grid--comps">
            {state.system!.masters.filter((m) => m.level === l.level).map((m) => (
              <button key={m.name} type="button" className="dsn-tile dsn-tile--row" onClick={() => go({ kind: 'component', name: m.name })}>
                <span className="dsn-tile-title">{m.name}</span>
                <span className="dsn-tile-sub">{m.folder ? `${m.folder} · ` : ''}{plural(t, m.uses, 'studio.oneUse', 'studio.nUses')}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

// ─── a component (b) and the theme ───────────────────────────────────────────

function ComponentPage({ state, name, go }: { state: DesignStateDto; name: string; go: (v: DesignView) => void }) {
  const { t } = useI18n();
  const m = state.system?.masters.find((x) => x.name === name);
  const themes = state.system?.themes ?? [];
  const [ref, box] = useBox<HTMLDivElement>();
  const first = useSpecimen(name, themes[0] ?? null, state.rev);
  if (!m) return <p className="dsn-empty-note">{fmt(t('studio.noComponent'), { name })}</p>;
  const colW = themes.length > 1 ? Math.max(160, (box.w - 32 - 12) / Math.min(2, themes.length)) : Math.max(160, box.w);
  return (
    <div className="dsn-component">
      <div className="dsn-component-main" ref={ref}>
        <UsedInRow key={m.name} m={m} go={go} />
        {first.data?.ux && <p className="dsn-lede">{first.data.ux}</p>}
        <div className="dsn-specimens" style={{ gridTemplateColumns: `repeat(${Math.min(2, Math.max(1, themes.length))}, minmax(0, 1fr))` }}>
          {themes.slice(0, 2).map((th) => <SpecimenCol key={th} name={name} theme={th} rev={state.rev} w={colW} />)}
        </div>
        {first.data && first.data.tokens.length > 0 && (
          <section className="dsn-sub">
            <h4>{t('studio.tokensItReads')}</h4>
            <div className="dsn-chips">{first.data.tokens.map((k) => <span key={k} className="dsn-chip">{k}</span>)}</div>
          </section>
        )}
      </div>
    </div>
  );
}

const USED_IN_SHOWN = 3;

function UsedInRow({ m, go }: { m: StateMaster; go: (v: DesignView) => void }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const shown = all ? m.usedIn : m.usedIn.slice(0, USED_IN_SHOWN);
  const rest = m.usedIn.length - shown.length;
  return (
    <div className="dsn-usedin" data-testid="dsn-usedin">
      <span className="dsn-usedin-label">{t('studio.usedIn')} <span className="dsn-meta">{m.uses}</span></span>
      {m.usedIn.length === 0 && <span className="dsn-meta">{t('studio.notUsed')}</span>}
      {shown.map((u) => <button key={u.slug} type="button" className="dsn-chip dsn-chip--btn" onClick={() => go({ kind: 'flow', flow: u.slug })}>{u.name} <span className="dsn-meta">{u.cards}</span></button>)}
      {rest > 0 && <button type="button" className="dsn-chip dsn-chip--btn" onClick={() => setAll(true)}>+{rest}</button>}
    </div>
  );
}

function SpecimenCol({ name, theme, rev, w }: { name: string; theme: string; rev: string; w: number }) {
  const { t } = useI18n();
  const spec = useSpecimen(name, theme, rev);
  return (
    <figure className="dsn-specimen" data-scheme={spec.data?.page.scheme}>
      <figcaption>{theme}</figcaption>
      {spec.data ? <DesignFrame page={spec.data.page} width={Math.max(320, Math.round(w))} fitW={w} title={`${name} · ${theme}`} /> : <LoadingSkeleton shape="list" label={t('studio.loading')} />}
    </figure>
  );
}

function ThemePage({ state }: { state: DesignStateDto }) {
  const { t } = useI18n();
  const themes = useThemes(state.rev);
  const data = themes.data;
  if (!data) return <LoadingSkeleton shape="list" label={t('studio.loading')} />;
  const groups = [...new Set(data.rows.map((r) => r.group))];
  return (
    <div className="dsn-theme-page" data-testid="dsn-theme-page">
      <table className="dsn-tokens">
        <thead><tr><th>{t('studio.token')}</th>{data.themes.map((th) => <th key={th.name}>{th.name}{th.extends ? <span className="dsn-meta"> · {fmt(t('studio.fromBase'), { base: th.extends })}</span> : null}</th>)}</tr></thead>
        {groups.map((g) => (
          <tbody key={g}>
            <tr className="dsn-tokens-group"><th colSpan={data.themes.length + 1}>{g}</th></tr>
            {data.rows.filter((r) => r.group === g).map((r) => (
              <tr key={r.key}>
                <td><code>{r.key}</code></td>
                {data.themes.map((th) => {
                  const v = r.values[th.name];
                  return (
                    <td key={th.name} data-inherited={v?.inherited ? '' : undefined} title={v?.inherited ? fmt(t('studio.inheritedFrom'), { base: th.extends ?? t('studio.itsBase') }) : undefined}>
                      {v && /^(#|rgb|hsl|oklch|color-mix)/i.test(v.value) && <span className="dsn-swatch" style={{ background: v.value }} />}
                      <code>{v?.value ?? '—'}</code>{v?.inherited && <span className="dsn-meta"> {t('studio.inherited')}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

// ─── a flow's canvas (c) and the empty state (f) ─────────────────────────────

function FlowCanvas({ slug, go, state }: { slug: string; go: (v: DesignView) => void; state: DesignStateDto }) {
  const { bus } = useVault();
  const onOpen = useCallback((next: string) => {
    if (flowOf(state, next)) { go({ kind: 'flow', flow: next }); return; }
    bus.dispatchEvent(new CustomEvent('dreamcontext-agent-open-page', { detail: { page: 'whiteboards', id: next } }));
  }, [bus, go, state]);
  // A wide flow opens readable (fitted to its width, top first), never at 10%.
  return <div className="dsn-canvas"><WhiteboardEditor slug={slug} onOpen={onOpen} goneNote={null} onGone={() => go(OVERVIEW)} recent={[]} explorerToggle={null} openAt="readable" /></div>;
}

function EmptyState({ onStart, bus, archive, go }: { onStart: () => void; bus: EventTarget; archive: DesignStateDto['archive']; go: (v: DesignView) => void }) {
  const { t } = useI18n();
  const [text, setText] = useState(() => t('studio.empty.prompt'));
  const [note, setNote] = useState<string | null>(null);
  const send = async () => {
    if (!text.trim()) return;
    const r = await sendFromPageAwait(bus, text.trim(), { show: true });
    setNote(r.accepted ? t('studio.sent') : t('studio.notTaken'));
    if (r.accepted) setText('');
  };
  return (
    <div className="dsn-empty" data-testid="dsn-empty">
      <div className="dsn-empty-mid">
        <h2>{t('studio.empty.title')}</h2>
        <p>{t('studio.empty.body')}</p>
        <button type="button" className="dsn-btn" onClick={onStart} data-testid="dsn-start-empty">{t('studio.empty.start')}</button>
        {archive.length > 0 && (
          <div className="dsn-empty-archive" data-testid="dsn-empty-archive">
            <p className="dsn-hint">{t('studio.empty.archive')}</p>
            <div className="dsn-chips">
              {archive.map((a) => <button key={a.slug} type="button" className="dsn-chip dsn-chip--btn" onClick={() => go({ kind: 'archive', slug: a.slug })}>{a.title}</button>)}
            </div>
          </div>
        )}
      </div>
      <form className="dsn-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <span className="dsn-composer-grip" aria-hidden />
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} aria-label={t('studio.askClaude')} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
        <div className="dsn-composer-bar">
          {note && <span className="dsn-meta">{note}</span>}
          <button type="submit" className="dsn-send" disabled={!text.trim()} aria-label={t('studio.send')}>↑</button>
        </div>
      </form>
    </div>
  );
}
