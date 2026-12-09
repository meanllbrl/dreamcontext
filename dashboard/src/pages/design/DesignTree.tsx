/**
 * Studio's tree in the window's sidebar, under the open project (the Whiteboard explorer's slot and
 * its rows: `wbx-*`), Direction A's short flat list: Ana sayfa, Seni bekleyen, All, Screens, Images,
 * Videos, Parçalar, then Alanlar (one row per area, no nesting), Archive folded; New flow at the foot.
 */
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRightGlyph, FolderGlyph, GridGlyph, PlusGlyph, BoardGlyph } from '../whiteboards/boardGlyphs';
import { InlineField } from '../whiteboards/BoardExplorer';
import { useI18n } from '../../context/I18nContext';
import { designsOf, fmt, type DesignStateDto, type DesignView } from './designModel';
import { areaName, waitingItems } from './studio/Gallery';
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
  /** "Seni bekleyen": the Library with only what has an open comment. */
  onWaiting: () => void;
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

function CubeGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden><path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5Z" /><path d="M2.5 5 8 8.2 13.5 5M8 8.2v6" /></svg>;
}
function PhoneGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden><rect x="4.5" y="1.8" width="7" height="12.4" rx="1.6" /><path d="M7 12h2" /></svg>;
}
function InboxGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden><path d="M2 9.5 4 3h8l2 6.5V13H2Z" /><path d="M2 9.5h3.5l1 1.5h3l1-1.5H14" /></svg>;
}
function ArchiveGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden><rect x="2" y="3" width="12" height="3" rx=".8" /><path d="M3 6v6.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M6.5 9h3" /></svg>;
}

export function DesignTree({ state, view, go, query, slot, footSlot, nf, onWaiting }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const field = nf.field;
  // The Library's counts (its own read, shared with the Library page's cache).
  const lib = useLibrary('', 'all');
  const counts = lib.data?.counts;
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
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

  // Direction A: a short flat list. Home, Seni bekleyen, the kinds, Parçalar, then one row per area.
  // No nesting, no screen rows, no levels.
  const items = (lib.data?.groups ?? []).flatMap((g) => g.items);
  const waitingN = waitingItems(items).length;
  const designs = designsOf(state);
  const flowBySlug = new Map((state?.flows ?? []).map((f) => [f.slug, f]));
  const folders = lib.data?.folders ?? [];
  const archive = state?.archive ?? [];
  const lit = (filter: 'screen' | 'image' | 'video') => (view.kind === 'library' && view.filter === filter) || (filter === 'screen' && view.kind === 'overview' && view.tab === 'screens');
  const parts = (state?.system?.masters ?? []).filter((m) => m.level !== 'frame' && m.level !== 'screen').length;
  const inArea = (slug: string) => ((view.kind === 'flow' || view.kind === 'canvas') && view.flow === slug) || ((view.kind === 'screen' || view.kind === 'proto') && view.flow === slug);

  const body = (
    <aside className="wbx dsn-tree" data-embedded="" aria-label={t('nav.design')}>
      <div className="wbx-scroll" data-testid="dsn-tree">
        {row('overview', t('std.home'), { icon: <GridGlyph />, current: view.kind === 'overview' && view.tab === 'flows', onClick: () => go({ kind: 'overview', tab: 'flows' }), testId: 'dsn-overview' })}
        {row('waiting', t('std.waiting'), { icon: <InboxGlyph />, count: waitingN || undefined, onClick: onWaiting, testId: 'dsn-waiting' })}
        {row('all', t('std.filter.all'), { icon: <FolderGlyph />, count: counts?.all || undefined, current: view.kind === 'library' && view.filter === 'all', onClick: () => go({ kind: 'library', filter: 'all' }), testId: 'dsn-library' })}
        {row('screens', t('std.filter.screen'), { icon: <PhoneGlyph />, count: counts?.screen || undefined, current: lit('screen'), onClick: () => go({ kind: 'library', filter: 'screen' }), testId: 'dsn-screens' })}
        {row('images', t('std.filter.image'), { icon: <ImageGlyph />, count: counts?.image || undefined, current: lit('image'), onClick: () => go({ kind: 'library', filter: 'image' }), testId: 'dsn-images' })}
        {row('videos', t('std.filter.video'), { icon: <FilmGlyph />, count: counts?.video || undefined, current: lit('video'), onClick: () => go({ kind: 'library', filter: 'video' }), testId: 'dsn-videos' })}
        {state?.system && row('parts', t('std.parts'), { icon: <CubeGlyph />, count: parts || undefined, current: (view.kind === 'overview' && view.tab === 'components') || view.kind === 'component' || view.kind === 'theme', onClick: () => go({ kind: 'overview', tab: 'components' }), testId: 'dsn-parts' })}
        <section className="wbx-sec">
          <div className="wbx-label"><span>{t('std.designs')}</span></div>
          {designs.map((d) => {
            const own = d.sections.map((s) => flowBySlug.get(s.flow)).filter((f): f is NonNullable<typeof f> => !!f);
            const shown = own.filter((f) => hit(f.title) || hit(d.name));
            if (shown.length === 0) return null;
            const flowRow = (f: (typeof own)[number], depth?: number) => row(`f:${f.slug}`, areaName(f.title), {
              icon: <PhoneGlyph />, depth, count: f.openComments > 0 ? f.openComments : f.screenCount, current: inArea(f.slug), testId: `dsn-flow-${f.slug}`,
              title: f.openComments > 0 ? fmt(t('studio.openN'), { n: f.openComments }) : undefined,
              onClick: () => go({ kind: 'flow', flow: f.slug }),
            });
            if (own.length === 1) return flowRow(own[0]);
            const key = `d:${d.id}`;
            const unfolded = isOpen(key) || own.some((f) => inArea(f.slug));
            return [
              row(key, areaName(d.name), {
                icon: <FolderGlyph />, twisty: unfolded, count: d.openComments > 0 ? d.openComments : d.screenCount,
                current: view.kind === 'design' && view.id === d.id, testId: `dsn-design-${d.id}`,
                onClick: () => { if (view.kind === 'design' && view.id === d.id) toggle(key); else { setOpen((s) => new Set(s).add(key)); go({ kind: 'design', id: d.id }); } },
              }),
              ...(unfolded ? shown.map((f) => flowRow(f, 1)) : []),
            ];
          })}
          <NewFlowInput nf={nf} />
          {state && state.flows.length === 0 && !field && <p className="wbx-hint">{t('studio.noFlowsShort')}</p>}
        </section>
        {folders.length > 0 && (
          <section className="wbx-sec">
            <div className="wbx-label"><span>{t('std.folders')}</span></div>
            {folders.filter((f) => hit(f.name)).map((f) => row(`af:${f.name}`, f.name, {
              icon: <FolderGlyph />, count: f.count, current: view.kind === 'folder' && view.name === f.name, testId: `dsn-folder-${f.name}`,
              onClick: () => go({ kind: 'folder', name: f.name }),
            }))}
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
