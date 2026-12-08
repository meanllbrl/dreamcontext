/**
 * Studio (page id `design`; the owner named the tab "Studio", 8 Dec): the project's one design
 * system and its flows. The tree lives in the window's sidebar under the open project (the
 * Whiteboard explorer's slot); the page draws the head bar and the view: overview (Flows | Screens |
 * Components), a screen, the live prototype, a component, the theme, a flow's canvas (the board
 * editor itself, composer included) and the empty state. Approved drawing: `design-sekmesi-8-aralik-jakob`.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApi, useVault } from '../context/VaultContext';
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
  OVERVIEW, cardFor, componentTree, flowOf, levelLabel, parseViewId, playOrder, screenOf, screenTitle, viewId,
  type DesignStateDto, type DesignView, type OverviewTab, type StateFlow, type StateScreen,
} from './design/designModel';
import './DesignPage.css';

export function DesignPage({ focus }: { focus?: FocusTarget } = {}) {
  const api = useApi();
  const { vault, bus, isActive } = useVault();
  const inSidebar = useIsNewShell() && !readDeviceShell();
  const slots = useChromeSlots();
  const chrome = useChrome();
  const phone = useIsMobile();
  const [view, setView] = useState<DesignView>(() => parseViewId(focus?.id));
  useFocusTarget(focus, (id) => setView(parseViewId(id)));
  const go = useCallback((v: DesignView) => setView(v), []);
  const design = useDesignState();
  const state = design.data;
  const [commenting, setCommenting] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    return <div className="dsn-page">{tree}{design.isError ? <p className="dsn-empty-note" role="alert">Studio could not be read: {(design.error as Error)?.message}</p> : <LoadingSkeleton shape="canvas" label="Loading" />}</div>;
  }

  const crumbs = crumbsOf(state, view, vault ?? '');
  const empty = !state.system && state.flows.length === 0;

  return (
    <div className="dsn-page" data-phone={phone ? '' : undefined}>
      {tree}
      <div className="dsn-card">
        <header className="dsn-head">
          {!inSidebar && <ViewPicker state={state} view={view} go={go} />}
          <nav className="dsn-crumbs" aria-label="Where you are">
            {crumbs.map((c, i) => (
              <span key={i} className="dsn-crumb" data-last={i === crumbs.length - 1 ? '' : undefined}>
                {c.to ? <button type="button" onClick={() => go(c.to!)}>{c.label}</button> : c.label}
                {i < crumbs.length - 1 && <span className="dsn-crumb-sep">/</span>}
              </span>
            ))}
          </nav>
          <div className="dsn-head-right" ref={setBar}>
            {!treeSlot && <NewFlowInput nf={nf} />}
            {headActions(state, view, go, theme, setTheme, nf)}
          </div>
        </header>
        {error && <p className="dsn-error" role="alert">{error}</p>}
        <div className="dsn-body">
          {empty ? <EmptyState onStart={() => void startEmpty()} bus={bus} /> : renderView()}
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
            commenting={commenting} setCommenting={setCommenting} theme={theme} go={go} barSlot={bar} phone={phone} />
        );
      case 'component': return <ComponentPage state={s} name={view.name} go={go} />;
      case 'theme': return <ThemePage state={s} />;
    }
  }
}

// ─── the head bar ────────────────────────────────────────────────────────────

interface Crumb { label: string; to?: DesignView }

function crumbsOf(s: DesignStateDto, v: DesignView, project: string): Crumb[] {
  const root: Crumb = { label: project || 'Project', to: OVERVIEW };
  switch (v.kind) {
    case 'overview': return [root, { label: 'Studio' }];
    case 'flow': return [{ label: flowOf(s, v.flow)?.title ?? v.flow, to: OVERVIEW }, { label: 'Canvas' }];
    case 'archive': return v.slug === s.system?.slug
      ? [{ label: 'Components', to: { kind: 'overview', tab: 'components' } }, { label: s.system.title }, { label: 'Canvas' }]
      : [{ label: 'Archive', to: OVERVIEW }, { label: s.archive.find((a) => a.slug === v.slug)?.title ?? v.slug }];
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
      const out: Crumb[] = [{ label: 'Components', to: { kind: 'overview', tab: 'components' } }];
      if (m) out.push({ label: levelLabel(m.level) }, ...(m.folder ? m.folder.split('/').map((p) => ({ label: p })) : []));
      out.push({ label: v.name });
      return out;
    }
    case 'theme': return [{ label: 'Components', to: { kind: 'overview', tab: 'components' } }, { label: 'Theme' }];
  }
}

function MoonGlyph() {
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden><path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z" /></svg>;
}

function headActions(s: DesignStateDto, v: DesignView, go: (v: DesignView) => void, theme: 'light' | 'dark', setTheme: (t: 'light' | 'dark') => void, nf: NewFlowField): ReactNode {
  const moon = (
    <button type="button" className="dsn-icon-btn dsn-theme" aria-pressed={theme === 'dark'} title={theme === 'dark' ? 'Show the light theme' : 'Show the dark theme'} aria-label="Theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} data-testid="dsn-theme-toggle">
      <MoonGlyph />
    </button>
  );
  if (v.kind === 'overview') {
    const first = s.flows[0];
    return <>
      <button type="button" className="dsn-btn" disabled={!first} onClick={() => first && go({ kind: 'flow', flow: first.slug })} title="Draw a new screen on a flow's canvas: ask Claude there">New screen</button>
      <button type="button" className="dsn-btn dsn-btn--primary" disabled={!!newFlowBlocked(s)} title={newFlowBlocked(s) ?? undefined} onClick={() => nf.open({ kind: 'flow', folder: null })} data-testid="dsn-new-flow">New flow</button>
    </>;
  }
  if (v.kind === 'flow') {
    const f = flowOf(s, v.flow);
    const order = playOrder(f);
    const withComments = order.find((x) => x.commentCount > 0) ?? order[0];
    return <>
      <button type="button" className="dsn-btn" disabled={!withComments} onClick={() => withComments && go({ kind: 'screen', flow: v.flow, key: withComments.key })}>Comment {f?.openComments ? <span className="dsn-btn-n">{f.openComments}</span> : null}</button>
      <button type="button" className="dsn-btn dsn-btn--primary" disabled={!order[0]} onClick={() => order[0] && go({ kind: 'proto', flow: v.flow, key: order[0].key })} data-testid="dsn-flow-present">▷ Present</button>
    </>;
  }
  if (v.kind === 'component') {
    const m = s.system?.masters.find((x) => x.name === v.name);
    return <>
      {m && <span className="dsn-chip">{levelLabel(m.level).replace(/s$/, '')}</span>}
      {m && <span className="dsn-chip">{m.variants.length + 1} variants · {m.states.length + 1} states</span>}
      {s.system && <OpenCanvas slug={s.system.slug} master={v.name} go={go} />}
    </>;
  }
  if (v.kind === 'theme') return s.system ? <OpenCanvas slug={s.system.slug} go={go} /> : null;
  // Screen and prototype: the stage portals its own controls here; the prototype ends with the theme.
  if (v.kind === 'proto') return <span className="dsn-bar-end">{moon}</span>;
  return null;
}

/** Opens the board's canvas; with `master`, the canvas lands on that master (as a library link does). */
function OpenCanvas({ slug, master, go }: { slug: string; master?: string; go: (v: DesignView) => void }) {
  const { vault } = useVault();
  const open = () => { if (master) focusMasterOnOpen(vault, slug, master); go({ kind: 'archive', slug }); };
  return <button type="button" className="dsn-btn" onClick={open}>Open in canvas</button>;
}

/** No sidebar (a device shell, a phone): the tree as one picker in the head bar. */
function ViewPicker({ state, view, go }: { state: DesignStateDto; view: DesignView; go: (v: DesignView) => void }) {
  const options: { id: string; label: string }[] = [{ id: '', label: 'Overview' }];
  for (const f of state.flows) {
    options.push({ id: viewId({ kind: 'flow', flow: f.slug }), label: f.title });
    for (const sc of playOrder(f)) options.push({ id: viewId({ kind: 'screen', flow: f.slug, key: sc.key }), label: `  ${f.title} › ${screenTitle(sc)}` });
  }
  if (state.system) {
    options.push({ id: 'theme', label: 'Theme' });
    for (const m of state.system.masters) options.push({ id: viewId({ kind: 'component', name: m.name }), label: `  ${levelLabel(m.level)} › ${m.name}` });
  }
  return (
    <select className="dsn-picker" aria-label="Open" value={viewId(view)} onChange={(e) => go(parseViewId(e.target.value))}>
      {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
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

function Overview({ state, tab, go }: { state: DesignStateDto; tab: OverviewTab; go: (v: DesignView) => void }) {
  const screens = state.flows.reduce((n, f) => n + f.screenCount, 0);
  const comps = state.system?.masters.filter((m) => m.level !== 'frame').length ?? 0;
  const [pressed, setPressed] = useState<string | null>(null);
  const tabs: { id: OverviewTab; label: string }[] = [{ id: 'flows', label: 'Flows' }, { id: 'screens', label: 'Screens' }, { id: 'components', label: 'Components' }];
  return (
    <div className="dsn-overview">
      <div className="dsn-tabs-row">
        <div className="dsn-seg" role="tablist" aria-label="Show">
          {tabs.map((t) => <button key={t.id} type="button" role="tab" className="dsn-seg-btn" aria-selected={tab === t.id} onClick={() => go({ kind: 'overview', tab: t.id })} data-testid={`dsn-tab-${t.id}`}>{t.label}</button>)}
        </div>
        <span className="dsn-meta">
          {tab === 'components' ? `${comps} components` : `${state.flows.length} flow${state.flows.length === 1 ? '' : 's'} · ${screens} screen${screens === 1 ? '' : 's'}`}
        </span>
      </div>
      {tab === 'flows' && (
        <div className="dsn-grid dsn-grid--flows">
          {state.flows.map((f) => <FlowCard key={f.slug} f={f} rev={state.rev} onOpen={() => go({ kind: 'flow', flow: f.slug })} />)}
          {state.flows.length === 0 && <p className="dsn-hint">No flows yet: New flow starts one.</p>}
        </div>
      )}
      {tab === 'screens' && state.flows.map((f) => f.groups.map((g, gi) => (
        <section key={`${f.slug}/${g.name}`} className="dsn-group">
          <h3>{f.title} › {f.groups.length > 1 ? `${gi + 1} · ` : ''}{g.name} <span className="dsn-meta">{g.screens.length} screens</span></h3>
          <div className="dsn-grid dsn-grid--screens">
            {g.screens.map((sc, i) => (
              <button key={sc.key} type="button" className="dsn-tile" data-pressed={pressed === `${f.slug}/${sc.key}` ? '' : undefined}
                onPointerDown={() => setPressed(`${f.slug}/${sc.key}`)} onClick={() => go({ kind: 'screen', flow: f.slug, key: sc.key })} data-testid={`dsn-tile-${sc.key}`}>
                <Lazy h={150}><Thumb flow={f.slug} screen={sc} rev={state.rev} w={180} h={150} /></Lazy>
                {sc.commentCount > 0 && <span className="dsn-badge">{sc.commentCount}</span>}
                <span className="dsn-tile-title">{screenTitle(sc)}</span>
                <span className="dsn-tile-sub">Step {sc.step ?? i + 1}</span>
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
  const first = playOrder(f).slice(0, 3);
  return (
    <button type="button" className="dsn-tile dsn-tile--flow" onClick={onOpen} data-testid={`dsn-flowcard-${f.slug}`}>
      <div className="dsn-flow-thumbs">
        {first.map((sc) => <Lazy key={sc.key} h={120}><Thumb flow={f.slug} screen={sc} rev={rev} w={64} h={120} /></Lazy>)}
      </div>
      {f.openComments > 0 && <span className="dsn-badge">{f.openComments}</span>}
      <span className="dsn-tile-title">{f.title}</span>
      <span className="dsn-tile-sub">{f.groups.length} group{f.groups.length === 1 ? '' : 's'} · {f.screenCount} screen{f.screenCount === 1 ? '' : 's'}</span>
    </button>
  );
}

function ComponentsGrid({ state, go }: { state: DesignStateDto; go: (v: DesignView) => void }) {
  const tree = componentTree(state.system?.masters ?? []);
  return (
    <>
      {state.system && (
        <div className="dsn-grid dsn-grid--comps">
          <button type="button" className="dsn-tile dsn-tile--row" onClick={() => go({ kind: 'theme' })}><span className="dsn-tile-title">Theme</span><span className="dsn-tile-sub">{state.system.themes.join(' · ')}</span></button>
        </div>
      )}
      {tree.map((l) => l.total > 0 && (
        <section key={l.level} className="dsn-group">
          <h3>{levelLabel(l.level)} <span className="dsn-meta">{l.total}</span></h3>
          <div className="dsn-grid dsn-grid--comps">
            {state.system!.masters.filter((m) => m.level === l.level).map((m) => (
              <button key={m.name} type="button" className="dsn-tile dsn-tile--row" onClick={() => go({ kind: 'component', name: m.name })}>
                <span className="dsn-tile-title">{m.name}</span>
                <span className="dsn-tile-sub">{m.folder ? `${m.folder} · ` : ''}{m.uses} use{m.uses === 1 ? '' : 's'}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

// ─── a component (b) and the theme ───────────────────────────────────────────

function ComponentPage({ state, name }: { state: DesignStateDto; name: string; go: (v: DesignView) => void }) {
  const m = state.system?.masters.find((x) => x.name === name);
  const themes = state.system?.themes ?? [];
  const [ref, box] = useBox<HTMLDivElement>();
  const first = useSpecimen(name, themes[0] ?? null, state.rev);
  if (!m) return <p className="dsn-empty-note">The design system has no component '{name}'.</p>;
  const colW = themes.length > 1 ? Math.max(160, (box.w - 16) / Math.min(2, themes.length)) : Math.max(160, box.w);
  return (
    <div className="dsn-component">
      <div className="dsn-component-main" ref={ref}>
        {first.data?.ux && <p className="dsn-lede">{first.data.ux}</p>}
        <div className="dsn-specimens" style={{ gridTemplateColumns: `repeat(${Math.min(2, Math.max(1, themes.length))}, minmax(0, 1fr))` }}>
          {themes.slice(0, 2).map((t) => <SpecimenCol key={t} name={name} theme={t} rev={state.rev} w={colW} />)}
        </div>
        {first.data && first.data.tokens.length > 0 && (
          <section className="dsn-sub">
            <h4>Tokens it reads</h4>
            <div className="dsn-chips">{first.data.tokens.map((k) => <span key={k} className="dsn-chip">{k}</span>)}</div>
          </section>
        )}
      </div>
      <aside className="dsn-props">
        <h4>Properties</h4>
        <dl>
          <dt>Variant</dt><dd>{['default', ...m.variants].join(', ')}</dd>
          <dt>State</dt><dd>{['default', ...m.states].join(', ')}</dd>
          {first.data && Object.entries(first.data.props).map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v || '—'}</dd></Fragment>)}
        </dl>
        <h4>Used in <span className="dsn-meta">{m.uses}</span></h4>
        <ul className="dsn-used">
          {m.usedIn.map((u) => <li key={u.slug}><span>{u.name}</span><span className="dsn-meta">{u.cards}</span></li>)}
          {m.usedIn.length === 0 && <li className="dsn-meta">Not used on a flow yet</li>}
        </ul>
      </aside>
    </div>
  );
}

function SpecimenCol({ name, theme, rev, w }: { name: string; theme: string; rev: string; w: number }) {
  const spec = useSpecimen(name, theme, rev);
  return (
    <figure className="dsn-specimen" data-scheme={spec.data?.page.scheme}>
      <figcaption>{theme}</figcaption>
      {spec.data ? <DesignFrame page={spec.data.page} width={Math.max(320, Math.round(w))} fitW={w} title={`${name} in ${theme}`} /> : <LoadingSkeleton shape="list" label="Loading" />}
    </figure>
  );
}

function ThemePage({ state }: { state: DesignStateDto }) {
  const themes = useThemes(state.rev);
  const data = themes.data;
  if (!data) return <LoadingSkeleton shape="list" label="Loading" />;
  const groups = [...new Set(data.rows.map((r) => r.group))];
  return (
    <div className="dsn-theme-page">
      <table className="dsn-tokens">
        <thead><tr><th>Token</th>{data.themes.map((t) => <th key={t.name}>{t.name}{t.extends ? <span className="dsn-meta"> · from {t.extends}</span> : null}</th>)}</tr></thead>
        {groups.map((g) => (
          <tbody key={g}>
            <tr className="dsn-tokens-group"><th colSpan={data.themes.length + 1}>{g}</th></tr>
            {data.rows.filter((r) => r.group === g).map((r) => (
              <tr key={r.key}>
                <td><code>{r.key}</code></td>
                {data.themes.map((t) => {
                  const v = r.values[t.name];
                  return (
                    <td key={t.name} data-inherited={v?.inherited ? '' : undefined} title={v?.inherited ? `Inherited from ${t.extends ?? 'its base'}` : undefined}>
                      {v && /^(#|rgb|hsl|oklch|color-mix)/i.test(v.value) && <span className="dsn-swatch" style={{ background: v.value }} />}
                      <code>{v?.value ?? '—'}</code>{v?.inherited && <span className="dsn-meta"> inherited</span>}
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
  return <div className="dsn-canvas"><WhiteboardEditor slug={slug} onOpen={onOpen} goneNote={null} onGone={() => go(OVERVIEW)} recent={[]} explorerToggle={null} /></div>;
}

function EmptyState({ onStart, bus }: { onStart: () => void; bus: EventTarget }) {
  const [text, setText] = useState('Set up a design system for this project');
  const [note, setNote] = useState<string | null>(null);
  const send = async () => {
    if (!text.trim()) return;
    const r = await sendFromPageAwait(bus, text.trim(), { show: true });
    setNote(r.accepted ? 'Sent to Claude' : 'Claude could not take it now');
    if (r.accepted) setText('');
  };
  return (
    <div className="dsn-empty" data-testid="dsn-empty">
      <div className="dsn-empty-mid">
        <h2>No design system yet</h2>
        <p>Ask Claude below to build one from this project: a theme, the parts every screen reuses, and each flow's screens you can click through and comment on.</p>
        <button type="button" className="dsn-btn" onClick={onStart} data-testid="dsn-start-empty">Start empty</button>
      </div>
      <form className="dsn-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <span className="dsn-composer-grip" aria-hidden />
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} aria-label="Ask Claude" onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
        <div className="dsn-composer-bar">
          {note && <span className="dsn-meta">{note}</span>}
          <button type="submit" className="dsn-send" disabled={!text.trim()} aria-label="Send">↑</button>
        </div>
      </form>
    </div>
  );
}

