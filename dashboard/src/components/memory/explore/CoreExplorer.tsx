/**
 * Core on a V2 brain (plan core-tek-ekran): one screen faithful to the approved prototype
 * (`_dream_context/tmp/core-explore/index.html`). Search + All types + All topics on top, the
 * grouped list on the left, the reader on the right; a narrow window opens the reader under the
 * tapped row. Back keeps search, filters and both scrolls; leaving Core and coming back keeps them
 * too (a module store, this window only).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVault } from '../../../context/VaultContext';
import { useFocusTarget, type FocusTarget } from '../../../hooks/useFocusTarget';
import { useIsNarrowWindow } from '../../../hooks/useIsNarrowWindow';
import { useChats, useChatTrace, useExplore } from '../../../hooks/useMemoryView';
import { useRecall } from '../../../hooks/useRecall';
import { RecordDialog } from '../RecordDialog';
import { NewRuleDialog } from '../RuleDialogs';
import { ChatHead } from './ChatTrace';
import { ExploreReader } from './ExploreReader';
import { ExploreRow, GroupHead } from './ExploreList';
import { Icon } from './icons';
import {
  cap, groupItems, indexByKey, KIND_OPTIONS, matchItems, popTrail, pushTrail, searchable, START_KEY,
  type KindFilter, type ListRow, type TrailEntry,
} from './model';
import '../memory.css';
import './explore.css';

interface Saved { vault: string | null; query: string; kind: KindFilter; topic: string; row: ListRow | null; listScroll: number; chatId: string | null }
let saved: Saved | null = null;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

const inField = (el: EventTarget | null) => el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);

export function CoreExplorer({ focus, onNavigate }: { focus?: FocusTarget; onNavigate?: (page: 'knowledge' | 'tasks', id: string) => void }) {
  const { vault, isActive } = useVault();
  const restore = saved && saved.vault === vault ? saved : null;
  const narrow = useIsNarrowWindow(740);
  const [query, setQuery] = useState(restore?.query ?? '');
  const [kind, setKind] = useState<KindFilter>(restore?.kind ?? '');
  const [topic, setTopic] = useState(restore?.topic ?? '');
  const [row, setRow] = useState<ListRow | null>(restore?.row ?? null);
  const [expanded, setExpanded] = useState(!!restore?.row);
  const [trail, setTrail] = useState<TrailEntry[]>([]);
  const [picked, setPicked] = useState<string | null>(restore?.chatId ?? null);
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<'record' | 'rule' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** A key to open once the index holds it (a record just written). */
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const listRef = useRef<HTMLElement>(null);
  const readerRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const pendingScroll = useRef<{ list: number; reader: number } | null>(restore ? { list: restore.listScroll, reader: 0 } : null);

  const explore = useExplore();
  const chats = useChats();
  const chatId = picked && chats.data?.chats.some((c) => c.id === picked) ? picked : chats.data?.current ?? null;
  const traceQ = useChatTrace(chatId);
  const index = explore.data;
  const trace = traceQ.data;
  const byKey = useMemo(() => indexByKey(index), [index]);

  const groups = useMemo(() => groupItems(index, trace), [index, trace]);
  const all = useMemo(() => searchable(index, trace), [index, trace]);
  const filtering = !!(query.trim() || kind || topic);
  const matches = useMemo(() => (filtering ? matchItems(all, query, kind, topic) : []), [filtering, all, query, kind, topic]);

  // Words only inside a document's or task's body arrive a moment later from the agent's own search.
  const debounced = useDebounced(query.trim(), 200);
  const recall = useRecall(filtering && debounced.length > 1 ? debounced : '', ['knowledge', 'feature', 'task'], 12);
  const extra = useMemo(() => {
    if (!debounced || !recall.data) return [];
    const have = new Set(matches.map((m) => m.key));
    const out: ListRow[] = [];
    for (const h of recall.data.hits) {
      const path = h.path.replace(/^_dream_context\//, '');
      let key: string | null = null;
      if (path.startsWith('knowledge/') && path.endsWith('.md')) key = `doc:${path.slice('knowledge/'.length, -3)}`;
      else if (/^state\/[a-z0-9-]+\.md$/.test(path)) key = `task:${path.slice('state/'.length, -3)}`;
      if (!key || have.has(key)) continue;
      have.add(key);
      const it = byKey.get(key);
      if (key.startsWith('doc:') && !it) continue;
      if (it && kind && kind !== 'docs' && it.kind !== kind) continue;
      if (!it && kind && kind !== 'Task') continue;
      if (topic && !(it?.topics ?? ['general']).includes(topic)) continue;
      out.push(it
        ? { id: `m|${key}`, key, kind: it.kind, title: it.title, topic: it.topic, waiting: it.waiting, item: it }
        : { id: `m|${key}`, key, kind: 'Task', title: h.title || key.slice(5), topic: 'general', waiting: false });
    }
    return out;
  }, [debounced, recall.data, matches, byKey, kind, topic]);

  const visible: ListRow[] = filtering ? [...matches, ...extra] : groups.flatMap((g) => g.rows);

  // First open on a wide window: the first row of Used in this chat (else the first row).
  useEffect(() => {
    if (row || narrow || !index) return;
    // A link that opened Core (palette, map, chat, notch) wins over the default.
    if (pendingKey) return;
    // Wait for this chat's list and trace, so the first open lands on Used in this chat.
    if (chats.isLoading) return;
    if (chatId && !trace && traceQ.isLoading) return;
    const chat = groups.find((g) => g.id === 'chat')?.rows ?? [];
    const first = chat.find((r) => r.key !== START_KEY) ?? chat[0] ?? groups.find((g) => g.rows.length)?.rows[0];
    if (first) setRow(first);
  }, [row, narrow, index, groups, pendingKey, chats.isLoading, chatId, trace, traceQ.isLoading]);

  // A row that left the list (a write replaced it) gives way to the first of what is shown.
  useEffect(() => {
    if (!row || !index) return;
    if (row.key.startsWith('task:') || row.key.startsWith('trace:') || row.key === START_KEY) return;
    if (!byKey.has(row.key)) setRow(null);
  }, [row, index, byKey]);

  useEffect(() => () => {
    saved = { vault, query, kind, topic, row, listScroll: listRef.current?.scrollTop ?? 0, chatId: picked };
  });

  useLayoutEffect(() => {
    const p = pendingScroll.current;
    if (!p) return;
    pendingScroll.current = null;
    if (listRef.current) listRef.current.scrollTop = p.list;
    if (readerRef.current) readerRef.current.scrollTop = p.reader;
  });

  const rowFor = useCallback((key: string): ListRow | null => {
    const inView = visible.find((r) => r.key === key);
    if (inView) return inView;
    const it = byKey.get(key);
    if (it) return { id: `x|${key}`, key, kind: it.kind, title: it.title, topic: it.topic, waiting: it.waiting, item: it };
    const t = trace?.items.findIndex((x) => x.key === key) ?? -1;
    if (t >= 0) return all.find((r) => r.key === key) ?? null;
    return null;
  }, [visible, byKey, trace, all]);

  const choose = (r: ListRow) => {
    const again = r.id === row?.id;
    setTrail([]);
    setRow(r);
    setExpanded(narrow ? !(again && expanded) : true);
  };

  const open = (key: string) => {
    let next = rowFor(key);
    if (!next) { setPendingKey(key); return; }
    if (row) setTrail((t) => pushTrail(t, { rowId: row.id, key: row.key, query, kind, topic, listScroll: listRef.current?.scrollTop ?? 0, readerScroll: readerRef.current?.scrollTop ?? 0 }));
    if (!visible.some((v) => v.key === key) && filtering) {
      setQuery(''); setKind(''); setTopic('');
      // The unfiltered list is what shows next: select its row, so a narrow window opens it in place.
      next = groups.flatMap((g) => g.rows).find((r) => r.key === key) ?? next;
    }
    setRow(next);
    setExpanded(true);
    if (readerRef.current) readerRef.current.scrollTop = 0;
    requestAnimationFrame(() => {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(next.id)}"]`);
      // A narrow window reads under the row: bring the row to the top so its reader is in view.
      el?.scrollIntoView({ block: narrow ? 'start' : 'nearest' });
    });
  };

  useEffect(() => {
    if (!pendingKey) return;
    if (byKey.has(pendingKey)) { setPendingKey(null); open(pendingKey); return; }
    // Core lists a fixed set of core files: one the loaded index lacks never arrives, so the default opens.
    if (index && pendingKey.startsWith('core:')) setPendingKey(null);
  });

  const back = () => {
    const { trail: rest, entry } = popTrail(trail);
    if (!entry) return;
    setTrail(rest);
    setQuery(entry.query); setKind(entry.kind); setTopic(entry.topic);
    // The list comes back as it was, so the row keeps the id it had there.
    const was = rowFor(entry.key);
    setRow(was ? { ...was, id: entry.rowId } : row);
    setExpanded(true);
    pendingScroll.current = { list: entry.listScroll, reader: entry.readerScroll };
  };

  const clearAll = () => { setQuery(''); setKind(''); setTopic(''); setTrail([]); };

  // Before the index arrives the target waits in pendingKey, the way open() waits for a key.
  useFocusTarget(focus, (filename) => {
    const r = rowFor(`core:${filename}`);
    if (r) { setRow(r); setExpanded(true); } else setPendingKey(`core:${filename}`);
  });

  useEffect(() => {
    if (!isActive) return undefined;
    const on = (e: KeyboardEvent) => {
      // Keys belong to the top layer: any open dialog (the explorer's or a reader's) takes them first.
      if (dialog || e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      if (e.key === '/' && !inField(e.target)) { e.preventDefault(); searchRef.current?.focus(); return; }
      if (e.key === 'Escape') {
        if (menu) { setMenu(false); return; }
        if (trail.length) back();
        else if (narrow && expanded) setExpanded(false);
        else if (filtering) clearAll();
        return;
      }
      const el = e.target as HTMLElement | null;
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && el?.dataset?.row) {
        const i = visible.findIndex((r) => r.id === el.dataset.row);
        const next = visible[i + (e.key === 'ArrowDown' ? 1 : -1)];
        if (next) {
          e.preventDefault();
          choose(next);
          requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(next.id)}"]`)?.focus());
        }
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  const topics = useMemo(() => [...new Set((index?.items ?? []).flatMap((it) => it.topics))].sort((a, b) => (a === 'general' ? 1 : b === 'general' ? -1 : a.localeCompare(b))), [index]);
  const nav = onNavigate;
  const reader = (r: ListRow) => (
    <ExploreReader key={r.key} row={r} index={index} trace={trace} canBack={trail.length > 0} onBack={back} onOpen={open} narrow={narrow}
      onOpenKnowledge={nav ? (slug) => nav('knowledge', slug) : undefined}
      onOpenTask={nav ? (slug) => nav('tasks', slug) : undefined} />
  );
  const renderRow = (r: ListRow) => {
    const active = r.id === row?.id && (!narrow || expanded);
    return (
      <ExploreRow key={r.id} row={r} active={active} narrow={narrow} onChoose={choose}>
        {narrow && active ? reader(r) : null}
      </ExploreRow>
    );
  };

  let list;
  if (explore.isLoading) list = <p className="cx-note">Loading memory…</p>;
  else if (explore.isError) list = <p className="cx-note">{(explore.error as Error).message}</p>;
  else if (filtering) {
    list = visible.length === 0 ? (
      <div className="cx-blank"><h3>No memories found</h3><button type="button" className="cx-link" onClick={clearAll}>Clear filters</button></div>
    ) : (
      <>
        <GroupHead title={`${visible.length} ${visible.length === 1 ? 'match' : 'matches'}`}>
          <button type="button" className="cx-link" onClick={clearAll}>Clear filters</button>
        </GroupHead>
        {visible.map(renderRow)}
        {recall.isFetching && <p className="cx-note">Searching inside documents and tasks…</p>}
      </>
    );
  } else if ((index?.items.length ?? 0) === 0 && !trace) {
    list = <div className="cx-blank"><h3>Nothing in memory yet</h3><p>As the agents learn facts, rules and documents for this project, they show here.</p></div>;
  } else {
    list = groups.map((g) => (
      <section key={g.id} aria-label={g.title}>
        <GroupHead title={g.title} count={g.id === 'chat' ? Math.max(0, g.rows.length - 1) : g.rows.length} />
        {g.id === 'chat' && (
          <ChatHead chats={chats.data?.chats ?? []} chatId={chatId} onPick={(id) => { setPicked(id); }} trace={trace} failed={traceQ.isError} />
        )}
        {g.rows.map(renderRow)}
      </section>
    ));
    if (!trace && chatId && traceQ.isLoading) list = [<p key="l" className="cx-note">Reading this chat…</p>, ...list];
  }

  // A narrow window opens the reader under its row; a row in no list (opened from a link) opens on top.
  const listed = filtering ? visible : groups.flatMap((g) => g.rows);
  const strayRow = narrow && expanded && row && !explore.isLoading && !listed.some((r) => r.id === row.id) ? renderRow(row) : null;

  return (
    <div className="cx" data-testid="core-explorer">
      <div className="cx-head">
        <label className="cx-find">
          <span className="cx-sym"><Icon name="search" /></span>
          <input ref={searchRef} value={query} onChange={(e) => { setQuery(e.target.value); setTrail([]); }} aria-label="Search memories" placeholder="Search memories" autoComplete="off" />
          {query ? <button type="button" className="cx-x" aria-label="Clear search" onClick={() => { setQuery(''); searchRef.current?.focus(); }}><Icon name="close" /></button> : <kbd>/</kbd>}
        </label>
        <div className="cx-filters">
          <select className={`cx-sel${kind ? ' is-on' : ''}`} aria-label="Memory type" value={kind} onChange={(e) => { setKind(e.target.value as KindFilter); setTrail([]); }}>
            <option value="">All types</option>
            {KIND_OPTIONS.map((g) => (
              <optgroup key={g.group} label={g.group}>{g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>
            ))}
          </select>
          <select className={`cx-sel${topic ? ' is-on' : ''}`} aria-label="Topic" value={topic} onChange={(e) => { setTopic(e.target.value); setTrail([]); }}>
            <option value="">All topics</option>
            {topics.map((t) => <option key={t} value={t}>{cap(t)}</option>)}
          </select>
        </div>
        <div className="cx-new">
          <button type="button" className="mv-btn mv-btn--pri" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}><Icon name="plus" />New</button>
          {menu && (
            <div className="cx-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => { setMenu(false); setDialog('record'); }}>Memory record</button>
              <button type="button" role="menuitem" onClick={() => { setMenu(false); setDialog('rule'); }}>Rule</button>
            </div>
          )}
        </div>
      </div>
      {notice && <div className="mv-ok" role="status" style={{ margin: '8px 0 0' }}>{notice}</div>}
      <div className="cx-main">
        <section ref={listRef} className="cx-list" aria-label="Memories">{strayRow}{list}</section>
        <section ref={readerRef} className="cx-reader" aria-label="Selected memory">
          {!narrow && row && reader(row)}
          {!narrow && !row && index && <div className="cx-blank"><p>Pick a memory on the left to read it whole.</p></div>}
        </section>
      </div>
      {dialog === 'record' && (
        <RecordDialog onClose={() => setDialog(null)} onSaved={(line, id) => {
          setDialog(null); setNotice(line);
          if (id) open(`rec:${id}`);
        }} />
      )}
      {dialog === 'rule' && <NewRuleDialog onClose={() => setDialog(null)} onSaved={(line) => { setDialog(null); setNotice(line); }} />}
    </div>
  );
}
