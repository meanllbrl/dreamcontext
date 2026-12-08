/**
 * Studio (page id `design`; the owner named the tab "Studio", 8 Dec): the project's one design
 * system and its flows. The tree lives in the window's sidebar under the open project (the
 * Whiteboard explorer's slot); the page draws the head bar and the view: overview (Flows | Screens |
 * Components), a screen, the live prototype, a component, the theme, a flow's canvas (the board
 * editor itself, composer included) and the empty state. Approved drawing: `design-sekmesi-8-aralik-jakob`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
import { useCardPage, useDesignState, useSpecimen, useThemes } from './design/useDesign';
import {
  NARROW_PX, OVERVIEW, cardFor, componentTree, flowOf, fmt, parseViewId, playOrder, screenOf, screenTitle, viewId,
  type DesignStateDto, type DesignView, type StateMaster, type OverviewTab, type StateFlow, type StateScreen,
} from './design/designModel';
import { LibraryPage } from './design/studio/LibraryPage';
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
  useFocusTarget(focus, (id) => setView(parseViewId(id)));
  const go = useCallback((v: DesignView) => setView(v), []);
  const design = useDesignState();
  const state = design.data;
  const [commenting, setCommenting] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const assetTitle = useAssetTitle(view.kind === 'asset' ? view.slug : null);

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
      nf={nf}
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
          {(!inSidebar || narrow) && <ViewPicker state={state} view={view} go={go} assetTitle={assetTitle} />}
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
      case 'overview': return <Overview state={s} tab={view.tab} go={go} />;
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
      case 'library': return <LibraryPage filter={view.filter} go={go} />;
      case 'asset': return <AssetPage slug={view.slug} go={go} barSlot={bar} narrow={narrow} />;
    }
  }
}

// ─── the head bar ────────────────────────────────────────────────────────────

type T = (key: string) => string;
interface Crumb { label: string; to?: DesignView }

function crumbsOf(s: DesignStateDto, v: DesignView, project: string, t: T, assetTitle: string | null): Crumb[] {
  const root: Crumb = { label: project || t('studio.project'), to: OVERVIEW };
  const components: Crumb = { label: t('studio.components'), to: { kind: 'overview', tab: 'components' } };
  switch (v.kind) {
    case 'overview': return [root, { label: t('nav.design') }];
    case 'flow': return [{ label: flowOf(s, v.flow)?.title ?? v.flow, to: OVERVIEW }, { label: t('studio.canvas') }];
    case 'archive': return v.slug === s.system?.slug
      ? [components, { label: s.system.title }, { label: t('studio.canvas') }]
      : [{ label: t('studio.archive'), to: OVERVIEW }, { label: s.archive.find((a) => a.slug === v.slug)?.title ?? v.slug }];
    case 'screen':
    case 'proto': {
      const f = screenOf(s, v.flow, v.key);
      const out: Crumb[] = [{ label: f?.flow.title ?? v.flow, to: { kind: 'flow', flow: v.flow } }];
      if (f && f.flow.groups.length > 1) out.push({ label: `${f.flow.groups.findIndex((g) => g.name === f.group) + 1} · ${f.group}`, to: { kind: 'flow', flow: v.flow } });
      out.push(v.kind === 'proto' ? { label: f ? screenTitle(f.screen) : v.key, to: { kind: 'screen', flow: v.flow, key: v.key } } : { label: f ? screenTitle(f.screen) : v.key });
      return out;
    }
    case 'component': {
      const m = s.system?.masters.find((x) => x.name === v.name);
      const out: Crumb[] = [components];
      if (m) out.push({ label: t(`studio.level.${m.level}`) }, ...(m.folder ? m.folder.split('/').map((p) => ({ label: p })) : []));
      out.push({ label: v.name });
      return out;
    }
    case 'theme': return [components, { label: t('studio.theme') }];
    case 'library': return v.filter === 'all' ? [root, { label: t('std.library') }] : [root, { label: t('std.library'), to: { kind: 'library', filter: 'all' } }, { label: t(`std.filter.${v.filter}`) }];
    case 'asset': return [{ label: t('std.library'), to: { kind: 'library', filter: 'all' } }, { label: assetTitle ?? v.slug }];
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

/** No sidebar or a narrow pane (a phone): the tree as one picker in the head bar, every place in it. */
function ViewPicker({ state, view, go, assetTitle }: { state: DesignStateDto; view: DesignView; go: (v: DesignView) => void; assetTitle: string | null }) {
  const { t } = useI18n();
  const groups: { key: string; label: string; options: { id: string; label: string }[] }[] = [
    { key: 'overview', label: t('studio.overview'), options: (['flows', 'screens', 'components'] as const).map((tab) => ({ id: viewId({ kind: 'overview', tab }), label: `${t('studio.overview')} · ${t(`studio.${tab}`)}` })) },
    { key: 'library', label: t('std.library'), options: (['all', 'image', 'video'] as const).map((filter) => ({ id: viewId({ kind: 'library', filter }), label: filter === 'all' ? t('std.library') : t(`std.filter.${filter}`) })) },
  ];
  for (const f of state.flows) {
    const options = [{ id: viewId({ kind: 'flow', flow: f.slug }), label: `${f.title} · ${t('studio.canvas')}` }];
    for (const sc of playOrder(f)) options.push({ id: viewId({ kind: 'screen', flow: f.slug, key: sc.key }), label: screenTitle(sc) });
    groups.push({ key: `flow:${f.slug}`, label: f.title, options });
  }
  if (state.system) {
    const options = [{ id: 'theme', label: t('studio.theme') }];
    for (const m of state.system.masters.filter((x) => x.level !== 'screen')) options.push({ id: viewId({ kind: 'component', name: m.name }), label: `${t(`studio.level.${m.level}`)} › ${m.name}` });
    groups.push({ key: 'components', label: t('studio.components'), options });
  }
  if (state.archive.length) groups.push({ key: 'archive', label: t('studio.archive'), options: state.archive.map((a) => ({ id: viewId({ kind: 'archive', slug: a.slug }), label: a.title })) });
  // The place shown even when the list has no row for it (a prototype, the system's own canvas).
  const current = viewId(view);
  const listed = groups.some((g) => g.options.some((o) => o.id === current));
  return (
    <select className="dsn-picker" aria-label={t('studio.open')} value={current} onChange={(e) => go(parseViewId(e.target.value))} data-testid="dsn-picker">
      {!listed && <option value={current}>{view.kind === 'proto' ? `▷ ${screenOf(state, view.flow, view.key) ? screenTitle(screenOf(state, view.flow, view.key)!.screen) : view.key}` : view.kind === 'asset' ? (assetTitle ?? view.slug) : t('studio.canvas')}</option>}
      {groups.map((g) => <optgroup key={g.key} label={g.label}>{g.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</optgroup>)}
    </select>
  );
}

// ─── the overview (a, a2) ────────────────────────────────────────────────────

function Lazy({ children, h }: { children: ReactNode; h: number }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return undefined;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setSeen(true); }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return <div ref={ref} style={{ minHeight: seen ? undefined : h }}>{seen ? children : null}</div>;
}

function Thumb({ flow, screen, rev, w, h }: { flow: string; screen: StateScreen; rev: string; w: number; h: number }) {
  const card = cardFor(screen, 'light');
  const page = useCardPage(flow, card?.id ?? null, rev);
  const viewH = Math.min(page.data?.size?.[1] ?? 844, (page.data?.size?.[0] ?? 390) * 2.2);
  const shown = useMemo(() => (page.data ? { ...page.data, size: [page.data.size?.[0] ?? 390, viewH] as [number, number] } : undefined), [page.data, viewH]);
  return <div className="dsn-thumb" style={{ height: h }}><DesignFrame page={shown} fitW={w} fitH={h} title={screenTitle(screen)} /></div>;
}

function plural(t: T, n: number, one: string, many: string): string {
  return n === 1 ? t(one) : fmt(t(many), { n });
}

function Overview({ state, tab, go }: { state: DesignStateDto; tab: OverviewTab; go: (v: DesignView) => void }) {
  const { t } = useI18n();
  const screens = state.flows.reduce((n, f) => n + f.screenCount, 0);
  const comps = state.system?.masters.filter((m) => m.level !== 'frame' && m.level !== 'screen').length ?? 0;
  const [pressed, setPressed] = useState<string | null>(null);
  const tabs: OverviewTab[] = ['flows', 'screens', 'components'];
  return (
    <div className="dsn-overview">
      <div className="dsn-tabs-row">
        <div className="dsn-seg" role="tablist" aria-label={t('studio.show')}>
          {tabs.map((id) => <button key={id} type="button" role="tab" className="dsn-seg-btn" aria-selected={tab === id} onClick={() => go({ kind: 'overview', tab: id })} data-testid={`dsn-tab-${id}`}>{t(`studio.${id}`)}</button>)}
        </div>
        <span className="dsn-meta">
          {tab === 'components' ? fmt(t('studio.nComponents'), { n: comps }) : `${plural(t, state.flows.length, 'studio.oneFlow', 'studio.nFlows')} · ${plural(t, screens, 'studio.oneScreen', 'studio.nScreens')}`}
        </span>
      </div>
      {tab === 'flows' && (
        <div className="dsn-grid dsn-grid--flows">
          {state.flows.map((f) => <FlowCard key={f.slug} f={f} rev={state.rev} onOpen={() => go({ kind: 'flow', flow: f.slug })} />)}
          {state.flows.length === 0 && <p className="dsn-hint">{t('studio.noFlows')}</p>}
        </div>
      )}
      {tab === 'screens' && state.flows.map((f) => f.groups.map((g, gi) => (
        <section key={`${f.slug}/${g.name}`} className="dsn-group">
          <h3>{f.title} › {f.groups.length > 1 ? `${gi + 1} · ` : ''}{g.name} <span className="dsn-meta">{plural(t, g.screens.length, 'studio.oneScreen', 'studio.nScreens')}</span></h3>
          <div className="dsn-grid dsn-grid--screens">
            {g.screens.map((sc, i) => (
              <button key={sc.key} type="button" className="dsn-tile" data-pressed={pressed === `${f.slug}/${sc.key}` ? '' : undefined}
                onPointerDown={() => setPressed(`${f.slug}/${sc.key}`)} onClick={() => go({ kind: 'screen', flow: f.slug, key: sc.key })} data-testid={`dsn-tile-${sc.key}`}>
                <Lazy h={150}><Thumb flow={f.slug} screen={sc} rev={state.rev} w={180} h={150} /></Lazy>
                {sc.commentCount > 0 && <span className="dsn-badge">{sc.commentCount}</span>}
                <span className="dsn-tile-title">{screenTitle(sc)}</span>
                <span className="dsn-tile-sub">{fmt(t('studio.step'), { n: sc.step ?? i + 1 })}</span>
              </button>
            ))}
          </div>
        </section>
      )))}
      {tab === 'components' && <ComponentsGrid state={state} go={go} />}
    </div>
  );
}

function FlowCard({ f, rev, onOpen }: { f: StateFlow; rev: string; onOpen: () => void }) {
  const { t } = useI18n();
  const first = playOrder(f).slice(0, 3);
  return (
    <button type="button" className="dsn-tile dsn-tile--flow" onClick={onOpen} data-testid={`dsn-flowcard-${f.slug}`}>
      <div className="dsn-flow-thumbs">
        {first.map((sc) => <Lazy key={sc.key} h={120}><Thumb flow={f.slug} screen={sc} rev={rev} w={64} h={120} /></Lazy>)}
      </div>
      {f.openComments > 0 && <span className="dsn-badge">{f.openComments}</span>}
      <span className="dsn-tile-title">{f.title}</span>
      <span className="dsn-tile-sub">{plural(t, f.groups.length, 'studio.oneGroup', 'studio.nGroups')} · {plural(t, f.screenCount, 'studio.oneScreen', 'studio.nScreens')}</span>
    </button>
  );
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
