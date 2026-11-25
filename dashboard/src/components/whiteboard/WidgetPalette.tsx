import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { WidgetPayload } from '../../lib/whiteboardWidgets';
import { useLabInsights } from '../../hooks/useLab';
import { useTaskList } from '../../hooks/useTasks';
import { useWhiteboardList } from '../../hooks/useWhiteboards';
import { useWhiteboardPages } from '../../hooks/useWhiteboardPages';
import { AgentPicker, InsightPicker, KnowledgePicker, LabCardPicker, TaskPicker, WebPicker, WhiteboardPicker } from './WidgetPickers';
import {
  DESKTOP_GROUPS, PHONE_GROUPS, hitKey, linkPayload, searchPalette, stepActive,
  type Hit, type HitSection, type Tile, type TileId,
} from './paletteLogic';
import { isValidRefFor, taskTitle } from './widgetModel';
import { useWbText } from './whiteboardHost';

type Stage = 'menu' | 'insight' | 'lab-card' | 'knowledge' | 'task' | 'web' | 'agent' | 'board';

const SECTION_LABEL: Record<HitSection, string> = {
  add: 'Add', boards: 'Boards', pages: 'Pages', work: 'Tasks and insights', create: 'Create', link: 'Pasted link',
};

/**
 * The Add palette (whiteboard Tur 2 §R3, rapor d1/d2/d6): a search box over an icon grid in
 * three groups (Basics, From this project, Advanced). Typing finds tiles, boards, pages, tasks
 * and insights in one list (↑/↓, Enter adds where the palette was opened); a web address offers
 * Embed or Link card. A tile that needs a choice (a task, a page, a board…) opens its picker in
 * place. Opened by "+ Add", a right-click or a double-click on empty board, or `/`.
 *
 * On a phone it is a bottom sheet over the page, with the comment tool in its Review row (the
 * phone toolbar has no slot for it).
 */
export function WidgetPalette({ left, top, phone, onPick, onClose, onCanvasMenu, onNewAgent, onLibrary, onImage, onComment, boardSlug }: {
  left: number;
  top: number;
  phone?: boolean;
  onPick: (payload: WidgetPayload) => void;
  onClose: () => void;
  /** Present only when the palette came from a right-click (there is a menu to fall back to). */
  onCanvasMenu?: () => void;
  /** "New agent" in the agent stage: the canvas opens the create dialog for this board. */
  onNewAgent: () => void;
  /** Excalidraw's shape library, opened from the bottom of the palette (its corner button is gone). */
  onLibrary?: () => void;
  /** The Image tile: Excalidraw's own picture tool (its file picker). */
  onImage: () => void;
  /** The phone's Review › Comment tile: the comment tool. */
  onComment?: () => void;
  /** The board the palette is on: a board link to itself is left out of the board list. */
  boardSlug?: string;
}) {
  const tx = useWbText();
  const [stage, setStage] = useState<Stage>('menu');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const ref = useRef<HTMLDivElement | null>(null);
  const tileLabel = (t: Tile) => tx(`whiteboard.palette.tile.${t.id}`, t.label);

  // Dismiss on Escape and on a press outside. Capture phase, so Excalidraw's own handlers
  // (which would otherwise start a selection box) do not swallow the dismissing press first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (stage !== 'menu') setStage('menu');
      else if (query) setQuery('');
      else onClose();
    };
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [stage, query, onClose]);

  // The search's sources, read only once something is typed (the lists are cached app-wide).
  const typing = query.trim().length > 0;
  const boards = useWhiteboardList({ enabled: typing });
  const tasks = useTaskList();
  const insights = useLabInsights();
  const pages = useWhiteboardPages(typing ? query : '', { limit: 20 });
  const result = useMemo(() => searchPalette(query, {
    boards: (boards.data ?? []).filter((b) => b.slug !== boardSlug && !b.corrupt).map((b) => ({ slug: b.slug, name: b.name, group: b.group })),
    pages: typing ? (pages.data?.pages ?? []).filter((p) => isValidRefFor('knowledge', p.ref)).map((p) => ({ ref: p.ref, title: p.title, where: p.source === 'knowledge' ? tx('whiteboard.kind.knowledge', 'Knowledge') : p.path })) : [],
    tasks: typing ? (tasks.data ?? []).filter((t) => isValidRefFor('task', t.slug)).map((t) => ({ slug: t.slug, title: taskTitle(t), status: t.status })) : [],
    insights: typing ? (insights.data ?? []).filter((i) => isValidRefFor('insight', i.slug)).map((i) => ({ slug: i.slug, title: i.title, meta: i.category ?? undefined })) : [],
  }, { phone: !!phone, tileLabel }), [query, typing, boards.data, pages.data, tasks.data, insights.data, boardSlug, phone]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setActive(result.flat.length ? 0 : -1); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  const runTile = (id: TileId) => {
    switch (id) {
      case 'note': onPick({ v: 1, kind: 'note', title: tx('whiteboard.kind.note', 'Note'), markdown: '' }); return;
      case 'todo': onPick({ v: 1, kind: 'todo', title: tx('whiteboard.kind.todo', 'Todo'), items: [] }); return;
      case 'html': onPick({ v: 1, kind: 'html', title: tx('whiteboard.kind.html', 'HTML block'), html: '' }); return;
      // A wiki card starts empty and is filled from inside it; each one keeps its own list.
      case 'wiki': onPick({ v: 1, kind: 'wiki', title: tx('whiteboard.kind.wiki', 'Wiki'), sections: [] }); return;
      case 'image': onClose(); onImage(); return;
      case 'comment': onClose(); onComment?.(); return;
      case 'embed': setStage('web'); return;
      case 'page': setStage('knowledge'); return;
      default: setStage(id);
    }
  };
  const runHit = (h: Hit) => {
    switch (h.kind) {
      case 'tile': runTile(h.tile.id); return;
      case 'board': onPick({ v: 1, kind: 'board', ref: h.slug, title: h.title }); return;
      case 'page': onPick({ v: 1, kind: 'knowledge', ref: h.ref, title: h.title }); return;
      case 'task': onPick({ v: 1, kind: 'task', ref: h.slug, title: h.title }); return;
      case 'insight': onPick({ v: 1, kind: 'insight', ref: h.slug, title: h.title }); return;
      case 'note': onPick({ v: 1, kind: 'note', title: tx('whiteboard.kind.note', 'Note'), markdown: h.text }); return;
      case 'link': onPick(linkPayload(h.url, h.as, window.location.origin));
    }
  };
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => stepActive(a, result.flat.length, e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const h = result.flat[active];
      if (h) runHit(h);
    }
  };
  // The active row stays in view as ↑/↓ walk it.
  useEffect(() => {
    ref.current?.querySelector('.wb-pal-hit.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const groups = phone ? PHONE_GROUPS : DESKTOP_GROUPS;
  const menu = (
    <>
      <label className="wb-pal-search">
        <SearchIcon />
        <input
          autoFocus={!phone}
          data-testid="wb-palette-search"
          value={query}
          placeholder={tx('whiteboard.palette.searchOrLink', 'Search or paste a link…')}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKey}
          aria-controls="wb-pal-results"
        />
      </label>
      {typing ? (
        <div className="wb-pal-results" id="wb-pal-results" role="listbox">
          {result.sections.map(({ section, hits }) => (
            <div key={section} className="wb-pal-section">
              <p className="wb-pal-heading">{tx(`whiteboard.palette.section.${section}`, SECTION_LABEL[section])}</p>
              {hits.map((h) => {
                const i = result.flat.indexOf(h);
                return <HitRow key={hitKey(h)} hit={h} active={i === active} onHover={() => setActive(i)} onRun={() => runHit(h)} tx={tx} />;
              })}
            </div>
          ))}
        </div>
      ) : (
        <div className="wb-pal-groups">
          {groups.map((g) => (
            <div key={g.group} className="wb-pal-section">
              <p className="wb-pal-heading">{tx(`whiteboard.palette.group.${g.group}`, g.label)}</p>
              <div className="wb-pal-grid" role="menu">
                {g.tiles.map((t) => (
                  <button key={t.id} type="button" role="menuitem" className="wb-pal-tile" data-testid={`wb-tile-${t.id}`} onClick={() => runTile(t.id)}>
                    <span className="wb-pal-icon"><TileIcon id={t.id} /></span>
                    <span className="wb-pal-label">{tileLabel(t)}</span>
                    {t.key && !phone && <kbd className="wb-pal-key">{t.key.toUpperCase()}</kbd>}
                    {t.fresh && <span className="wb-pal-new">{tx('whiteboard.palette.new', 'New')}</span>}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="wb-pal-foot">
        {typing ? (
          <span>{tx('whiteboard.palette.footKeys', '↑↓ choose · Enter adds · Esc closes')}</span>
        ) : (
          <span>{tx('whiteboard.palette.footOpen', 'Double-click the board, or press')} <kbd className="wb-pal-kbd">/</kbd></span>
        )}
        {!typing && (onLibrary || onCanvasMenu) && (
          <span className="wb-pal-foot-links">
            {onLibrary && <button type="button" className="wb-pal-link" onClick={() => { onClose(); onLibrary(); }}>{tx('whiteboard.add.library', 'Library')}</button>}
            {onCanvasMenu && <button type="button" className="wb-pal-link" onClick={onCanvasMenu}>{tx('whiteboard.palette.canvasMenu', 'Canvas menu')}</button>}
          </span>
        )}
      </div>
    </>
  );

  const body = stage === 'menu' ? menu : (
    <>
      <button type="button" className="wb-palette-back" onClick={() => setStage('menu')}>
        ← {tx('whiteboard.palette.back', 'Back')}
      </button>
      {stage === 'insight' && <InsightPicker onPick={onPick} />}
      {stage === 'lab-card' && <LabCardPicker onPick={onPick} />}
      {stage === 'knowledge' && <KnowledgePicker onPick={onPick} />}
      {stage === 'task' && <TaskPicker onPick={onPick} />}
      {stage === 'web' && <WebPicker onPick={onPick} />}
      {stage === 'agent' && <AgentPicker onPick={onPick} onNew={onNewAgent} />}
      {stage === 'board' && <WhiteboardPicker onPick={(slug) => onPick({ v: 1, kind: 'board', ref: slug })} />}
    </>
  );

  if (phone) {
    return createPortal(
      <div className="wb-pal-scrim" data-testid="wb-palette-sheet">
        <div ref={ref} className="wb-palette wb-palette--sheet" role="dialog" aria-label={tx('whiteboard.palette.label', 'Add to board')} onContextMenu={(e) => e.preventDefault()}>
          <span className="wb-pal-grip" aria-hidden />
          {body}
        </div>
      </div>,
      document.body,
    );
  }
  return (
    <div
      ref={ref}
      className="wb-palette wb-palette--grid"
      data-testid="wb-palette"
      style={{ left, top }}
      role="dialog"
      aria-label={tx('whiteboard.palette.label', 'Add to board')}
      onContextMenu={(e) => e.preventDefault()}
    >
      {body}
    </div>
  );
}

function HitRow({ hit, active, onHover, onRun, tx }: { hit: Hit; active: boolean; onHover: () => void; onRun: () => void; tx: (k: string, f: string) => string }) {
  let icon: ReactNode; let title: string; let meta: string | undefined; let tag: string | undefined;
  switch (hit.kind) {
    case 'tile': icon = <TileIcon id={hit.tile.id} />; title = hit.label; tag = hit.tile.key?.toUpperCase(); break;
    case 'board': icon = <TileIcon id="board" />; title = hit.title; meta = hit.meta ? `${tx('whiteboard.palette.in', 'in')} ${hit.meta.split('/').pop()}` : undefined; tag = tx('whiteboard.palette.tag.board', 'Board'); break;
    case 'page': icon = <TileIcon id="page" />; title = hit.title; meta = hit.meta; tag = tx('whiteboard.palette.tag.page', 'Page'); break;
    case 'task': icon = <TileIcon id="task" />; title = hit.title; meta = hit.meta; tag = tx('whiteboard.kind.task', 'Task'); break;
    case 'insight': icon = <TileIcon id="insight" />; title = hit.title; meta = hit.meta; tag = tx('whiteboard.kind.insight', 'Insight'); break;
    case 'note': icon = <TileIcon id="note" />; title = tx('whiteboard.palette.noteStarting', 'Note starting with “{q}”').replace('{q}', hit.text); tag = 'N'; break;
    case 'link': icon = <TileIcon id={hit.as === 'embed' ? 'embed' : 'board'} />; title = hit.as === 'embed' ? tx('whiteboard.palette.linkEmbed', 'Embed the page') : tx('whiteboard.palette.linkCard', 'Link card'); meta = hit.url; break;
  }
  return (
    <button type="button" role="option" aria-selected={active} className={`wb-pal-hit${active ? ' is-active' : ''}`} data-testid={`wb-hit-${hitKey(hit)}`} onMouseMove={onHover} onClick={onRun}>
      <span className="wb-pal-hit-icon">{icon}</span>
      <span className="wb-pal-hit-title">{title}</span>
      {meta && <span className="wb-pal-hit-meta">{meta}</span>}
      {tag && <span className="wb-pal-hit-tag">{tag}</span>}
    </button>
  );
}

function SearchIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>;
}

const ICON_PATHS: Record<TileId, ReactNode> = {
  note: <><path d="M4 2.5h5.5L12 5v8.5H4z" /><path d="M9.5 2.5V5H12M6 8h4M6 10.5h4" /></>,
  todo: <><rect x="2.5" y="3" width="3.5" height="3.5" rx=".6" /><path d="m3.3 4.8.8.8 1.4-1.6M2.5 9.5h3.5v3.5H2.5zM8 4.8h5.5M8 11.2h5.5" /></>,
  image: <><rect x="2.5" y="3" width="11" height="10" rx="1.2" /><circle cx="6" cy="6.5" r="1.1" /><path d="m3 12 3.5-3.5 2.5 2.5 1.5-1.5L13 12" /></>,
  embed: <><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c1.6 1.6 2.2 3.4 2.2 5.5S9.6 11.9 8 13.5C6.4 11.9 5.8 10.1 5.8 8S6.4 4.1 8 2.5" /></>,
  board: <><rect x="2.5" y="3" width="11" height="10" rx="1.2" /><path d="M2.5 6h11M6 6v7" /></>,
  page: <><path d="M4 2.5h5.5L12 5v8.5H4z" /><path d="M9.5 2.5V5H12M6 8.5h4M6 11h2.5" /></>,
  insight: <><path d="M2.5 2.5v11h11" /><path d="m4.5 10.5 3-3.5 2 2 3.5-4.5" /></>,
  'lab-card': <><path d="M6.5 2.5v4L3 13a.7.7 0 0 0 .6 1h8.8a.7.7 0 0 0 .6-1L9.5 6.5v-4M5.5 2.5h5M4.7 10h6.6" /></>,
  task: <><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="m5.5 8 1.8 1.8L10.8 6" /></>,
  html: <><path d="m5.5 5-3 3 3 3M10.5 5l3 3-3 3M9 3.5l-2 9" /></>,
  wiki: <><path d="M8 4.5c-1.5-1.2-3.5-1.5-5.5-1v9c2-.5 4-.2 5.5 1 1.5-1.2 3.5-1.5 5.5-1v-9c-2-.5-4-.2-5.5 1zM8 4.5v9" /></>,
  agent: <><path d="M7 2.5 8.2 6 11.5 7.2 8.2 8.4 7 12 5.8 8.4 2.5 7.2 5.8 6z" /><path d="M12 10.5v3M10.5 12h3" /></>,
  comment: <><path d="M3 3.5h10v7H7.5L4.5 13v-2.5H3z" /></>,
};

export function TileIcon({ id }: { id: TileId }) {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICON_PATHS[id]}
    </svg>
  );
}
