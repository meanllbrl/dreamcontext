/**
 * Studio's tree in the window's sidebar, under the open project (the Whiteboard explorer's slot and
 * its rows: `wbx-*`): Overview, Flows (flow → group → screen), Components (Theme, Atoms, Molecules,
 * Organisms → folders), Archive; New flow and New folder at the foot. Counts are `design status`'s.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRightGlyph, FolderGlyph, GridGlyph, PlusGlyph, BoardGlyph } from '../whiteboards/boardGlyphs';
import { InlineField } from '../whiteboards/BoardExplorer';
import { useI18n } from '../../context/I18nContext';
import {
  componentTree, fmt, screenTitle, type DesignStateDto, type DesignView, type FolderNode,
} from './designModel';
import { useLibrary } from './studio/studioApi';
import { FilmGlyph, ImageGlyph } from './studio/LibraryPage';
import '../whiteboards/BoardExplorer.css';

interface Props {
  state: DesignStateDto | undefined;
  view: DesignView;
  go: (v: DesignView) => void;
  query: string;
  slot: HTMLElement | null;
  footSlot: HTMLElement | null;
  /** The New flow / New folder field: the page's, so its head button opens the same one. */
  nf: NewFlowField;
}

type FieldState = null | { kind: 'flow'; folder: string | null } | { kind: 'folder' };
export interface NewFlowField { field: FieldState; open: (f: Exclude<FieldState, null>) => void; commit: (value: string) => void; cancel: () => void }

/** Why a flow cannot be started here (a copy key), or null: the ONE predicate every New flow button uses. */
export function newFlowBlocked(state: DesignStateDto | undefined): string | null {
  return state?.system ? null : 'studio.startFirst';
}

/** The field's state: a folder name first leads to the flow's name; a flow name creates it. */
export function useNewFlowField(onNewFlow: (name: string, folder: string | null) => void): NewFlowField {
  const [field, setField] = useState<FieldState>(null);
  const commit = (value: string) => {
    const v = value.trim();
    const f = field;
    setField(null);
    if (!v || !f) return;
    if (f.kind === 'folder') setField({ kind: 'flow', folder: v });
    else onNewFlow(v, f.folder);
  };
  return { field, open: setField, commit, cancel: () => setField(null) };
}

/** The field itself, wherever it is shown (the tree's Flows section, or the head without a sidebar). */
export function NewFlowInput({ nf }: { nf: NewFlowField }) {
  const { t } = useI18n();
  const f = nf.field;
  if (!f) return null;
  return (
    <InlineField
      key={f.kind === 'folder' ? 'folder' : `flow:${f.folder ?? ''}`}
      initial=""
      label={f.kind === 'folder' ? t('studio.newFolder') : t('studio.newFlow')}
      placeholder={f.kind === 'folder' ? t('studio.folderName') : f.folder ? fmt(t('studio.flowIn'), { folder: f.folder }) : t('studio.flowName')}
      onDone={nf.commit}
      onCancel={nf.cancel}
    />
  );
}

const fold = (s: string) => s.toLocaleLowerCase('tr').normalize('NFKD').replace(/\p{M}/gu, '');

function Twisty({ open }: { open: boolean }) {
  return <span className="wbx-twisty" data-open={open ? '' : undefined}><ChevronRightGlyph /></span>;
}

function ThemeGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden><circle cx="8" cy="8" r="5.5" /><path d="M8 2.5v11a5.5 5.5 0 0 0 0-11Z" fill="currentColor" /></svg>;
}
function CubeGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden><path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5Z" /><path d="M2.5 5 8 8.2 13.5 5M8 8.2v6" /></svg>;
}
function PhoneGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden><rect x="4.5" y="1.8" width="7" height="12.4" rx="1.6" /><path d="M7 12h2" /></svg>;
}
function ArchiveGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden><rect x="2" y="3" width="12" height="3" rx=".8" /><path d="M3 6v6.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M6.5 9h3" /></svg>;
}

export function DesignTree({ state, view, go, query, slot, footSlot, nf }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const field = nf.field;
  // The Library's counts (its own read, shared with the Library page's cache).
  const lib = useLibrary('', 'all');
  const counts = lib.data?.counts;
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  // The current place's ancestors open, so the lit row is in sight.
  useEffect(() => {
    const keys: string[] = [];
    if (view.kind === 'flow' || view.kind === 'screen' || view.kind === 'proto') {
      keys.push(`f:${view.flow}`);
      if (view.kind !== 'flow') {
        const g = state?.flows.find((f) => f.slug === view.flow)?.groups.find((x) => x.screens.some((s) => s.key === view.key));
        if (g) keys.push(`g:${view.flow}/${g.name}`);
      }
    }
    if (view.kind === 'component') {
      const m = state?.system?.masters.find((x) => x.name === view.name);
      if (m) {
        keys.push(`l:${m.level}`);
        const parts = (m.folder ?? '').split('/').filter(Boolean);
        for (let i = 1; i <= parts.length; i++) keys.push(`d:${m.level}/${parts.slice(0, i).join('/')}`);
      }
    }
    if (keys.length) setOpen((s) => { const n = new Set(s); for (const k of keys) n.add(k); return n; });
  }, [view, state]);

  if (!slot) return null;
  const q = fold(query.trim());
  const hit = (s: string) => !q || fold(s).includes(q);
  const searching = !!q;
  const isOpen = (k: string) => searching || open.has(k);

  const row = (key: string, label: ReactNode, opts: { icon?: ReactNode; count?: ReactNode; current?: boolean; depth?: number; twisty?: boolean | null; onClick: () => void; testId?: string; title?: string }) => (
    <div key={key} className="wbx-row" data-current={opts.current ? 'true' : undefined} style={opts.depth ? { paddingLeft: opts.depth * 14 } : undefined} data-testid={opts.testId}>
      <button type="button" className="wbx-row-open" aria-current={opts.current ? 'page' : undefined} aria-expanded={opts.twisty === null || opts.twisty === undefined ? undefined : opts.twisty} onClick={opts.onClick} title={opts.title}>
        {opts.twisty !== undefined && opts.twisty !== null && <Twisty open={opts.twisty} />}
        {opts.icon}
        <span className="wbx-name">{label}</span>
        {opts.count !== undefined && <span className="wbx-count">{opts.count}</span>}
      </button>
    </div>
  );

  const flows = (state?.flows ?? []).filter((f) => hit(f.title) || f.groups.some((g) => hit(g.name) || g.screens.some((s) => hit(screenTitle(s)))));
  const flowRows: ReactNode[] = [];
  // A flow in a sidebar folder (its board's explorer group) sits under that folder's row.
  const folders = [...new Set(flows.map((f) => f.group).filter((g): g is string => !!g))].sort((a, b) => a.localeCompare(b));
  const ordered: { f: (typeof flows)[number]; depth: number }[] = [];
  for (const name of folders) {
    const k = `ff:${name}`;
    const inIt = flows.filter((f) => f.group === name);
    flowRows.push(row(k, name, { icon: <FolderGlyph />, count: inIt.length, twisty: isOpen(k), onClick: () => toggle(k) }));
    if (isOpen(k)) for (const f of inIt) ordered.push({ f, depth: 1 });
    flowRows.push(...renderFlows(ordered.splice(0)));
  }
  flowRows.push(...renderFlows(flows.filter((f) => !f.group).map((f) => ({ f, depth: 0 }))));
  function renderFlows(list: { f: (typeof flows)[number]; depth: number }[]): ReactNode[] {
  const flowRows: ReactNode[] = [];
  for (const { f, depth } of list) {
    const fk = `f:${f.slug}`;
    const fOpen = isOpen(fk);
    flowRows.push(row(fk, f.title, {
      depth, icon: <PhoneGlyph />, count: f.screenCount, twisty: fOpen, current: view.kind === 'flow' && view.flow === f.slug, testId: `dsn-flow-${f.slug}`,
      onClick: () => { if (view.kind === 'flow' && view.flow === f.slug) toggle(fk); else { setOpen((s) => new Set(s).add(fk)); go({ kind: 'flow', flow: f.slug }); } },
    }));
    if (!fOpen) continue;
    f.groups.forEach((g, gi) => {
      const gk = `g:${f.slug}/${g.name}`;
      const gOpen = isOpen(gk);
      const screens = g.screens.filter((s) => hit(screenTitle(s)) || hit(g.name) || hit(f.title));
      flowRows.push(row(gk, `${gi + 1} · ${g.name}`, { depth: depth + 1, count: g.screens.length, twisty: gOpen, onClick: () => toggle(gk) }));
      if (!gOpen) return;
      for (const s of screens) {
        const current = (view.kind === 'screen' || view.kind === 'proto') && view.flow === f.slug && view.key === s.key;
        flowRows.push(row(`s:${f.slug}/${s.key}`, screenTitle(s), {
          depth: depth + 2, count: s.commentCount > 0 ? s.commentCount : undefined, current, testId: `dsn-screen-${s.key}`,
          onClick: () => go({ kind: 'screen', flow: f.slug, key: s.key }),
        }));
      }
    });
  }
  return flowRows;
  }

  const tree = componentTree(state?.system?.masters ?? []);
  const folderRows = (level: string, node: FolderNode, depth: number): ReactNode[] => {
    const k = `d:${level}/${node.path}`;
    const o = isOpen(k);
    const out: ReactNode[] = [row(k, node.name, { depth, icon: <FolderGlyph />, count: node.total, twisty: o, onClick: () => toggle(k) })];
    if (!o) return out;
    for (const f of node.folders) out.push(...folderRows(level, f, depth + 1));
    for (const m of node.masters.filter((x) => hit(x.name))) {
      out.push(row(`m:${m.name}`, m.name, { depth: depth + 1, count: m.uses || undefined, current: view.kind === 'component' && view.name === m.name, onClick: () => go({ kind: 'component', name: m.name }) }));
    }
    return out;
  };
  const componentRows: ReactNode[] = [];
  if (state?.system) {
    componentRows.push(row('theme', t('studio.theme'), { icon: <ThemeGlyph />, count: state.system.themes.join(' · ') || undefined, current: view.kind === 'theme', onClick: () => go({ kind: 'theme' }), testId: 'dsn-theme' }));
    for (const l of tree) {
      if (searching && l.total === 0) continue;
      const k = `l:${l.level}`;
      const o = isOpen(k);
      componentRows.push(row(k, t(`studio.level.${l.level}`), { icon: <CubeGlyph />, count: l.total, twisty: o, onClick: () => toggle(k), testId: `dsn-level-${l.level}` }));
      if (!o) continue;
      for (const f of l.folders) componentRows.push(...folderRows(l.level, f, 1));
      for (const m of l.masters.filter((x) => hit(x.name))) {
        componentRows.push(row(`m:${m.name}`, m.name, { depth: 1, count: m.uses || undefined, current: view.kind === 'component' && view.name === m.name, onClick: () => go({ kind: 'component', name: m.name }) }));
      }
    }
  }
  const archive = state?.archive ?? [];

  const body = (
    <aside className="wbx dsn-tree" data-embedded="" aria-label={t('nav.design')}>
      <div className="wbx-scroll" data-testid="dsn-tree">
        {row('overview', t('studio.overview'), { icon: <GridGlyph />, current: view.kind === 'overview', onClick: () => go({ kind: 'overview', tab: 'flows' }), testId: 'dsn-overview' })}
        <section className="wbx-sec">
          <div className="wbx-label"><span>{t('std.library')}</span></div>
          {row('library', t('std.allLibrary'), { icon: <FolderGlyph />, count: counts?.all || undefined, current: view.kind === 'library' && view.filter === 'all', onClick: () => go({ kind: 'library', filter: 'all' }), testId: 'dsn-library' })}
          {row('images', t('std.filter.image'), { icon: <ImageGlyph />, count: counts?.image || undefined, current: (view.kind === 'library' && view.filter === 'image'), onClick: () => go({ kind: 'library', filter: 'image' }), testId: 'dsn-images' })}
          {row('videos', t('std.filter.video'), { icon: <FilmGlyph />, count: counts?.video || undefined, current: (view.kind === 'library' && view.filter === 'video'), onClick: () => go({ kind: 'library', filter: 'video' }), testId: 'dsn-videos' })}
        </section>
        <section className="wbx-sec">
          <div className="wbx-label"><span>{t('studio.flows')}</span></div>
          {flowRows}
          <NewFlowInput nf={nf} />
          {state && state.flows.length === 0 && !field && <p className="wbx-hint">{t('studio.noFlowsShort')}</p>}
        </section>
        {componentRows.length > 0 && (
          <section className="wbx-sec">
            <div className="wbx-label"><span>{t('studio.components')}</span></div>
            {componentRows}
          </section>
        )}
        {archive.length > 0 && (
          <section className="wbx-sec">
            {row('archive', t('studio.archive'), { icon: <ArchiveGlyph />, count: archive.length, twisty: isOpen('archive'), onClick: () => toggle('archive'), testId: 'dsn-archive' })}
            {isOpen('archive') && archive.map((a) => row(`a:${a.slug}`, a.title, { depth: 1, icon: <BoardGlyph />, current: view.kind === 'archive' && view.slug === a.slug, onClick: () => go({ kind: 'archive', slug: a.slug }) }))}
          </section>
        )}
      </div>
    </aside>
  );
  const foot = (
    <div className="wbx-foot" data-testid="dsn-foot">
      <button type="button" className="wbx-foot-btn wbx-foot-btn--primary" disabled={!!newFlowBlocked(state)} title={newFlowBlocked(state) ? t(newFlowBlocked(state)!) : undefined} onClick={() => nf.open({ kind: 'flow', folder: null })}>
        <PlusGlyph /> {t('studio.newFlow')}
      </button>
      <button type="button" className="wbx-foot-btn" disabled={!!newFlowBlocked(state)} title={newFlowBlocked(state) ? t(newFlowBlocked(state)!) : undefined} onClick={() => nf.open({ kind: 'folder' })}>
        <FolderGlyph /> {t('studio.newFolder')}
      </button>
    </div>
  );
  return (
    <>
      {createPortal(body, slot)}
      {footSlot && createPortal(foot, footSlot)}
    </>
  );
}
