/**
 * Core's explorer, the pure part (plan core-tek-ekran C4): the grouped list, the search, the
 * related memories (D8 reasons only), the Back trail and the three levels (D7). No React here, so
 * every rule the screen follows is unit-tested.
 */
import type { ChatTrace, ExploreIndex, ExploreItem, ExploreKind, TraceItem, TraceLevel, TraceVia } from '../../../hooks/useMemoryView';

export type GroupId = 'waiting' | 'chat' | 'generated' | 'rules' | 'facts' | 'project';

export const GROUP_TITLE: Record<GroupId, string> = {
  waiting: 'Waiting for you',
  chat: 'Used in this chat',
  generated: 'Generated memory',
  rules: 'Rules & Preferences',
  facts: 'Decisions & Facts',
  project: 'Project & people',
};

const ORDER: GroupId[] = ['waiting', 'chat', 'generated', 'rules', 'facts', 'project'];

/** The session-start row of "Used in this chat". */
export const START_KEY = 'start:';

/** One row of the list. `id` is unique on screen (an item can sit in two groups); `key` names the item. */
export interface ListRow {
  id: string;
  key: string;
  kind: string;
  title: string;
  topic: string;
  waiting: boolean;
  item?: ExploreItem;
  trace?: TraceItem;
}

export interface ListGroup { id: GroupId; title: string; rows: ListRow[] }

export const LEVEL_LABEL: Record<TraceLevel, string> = {
  delivered: 'Delivered',
  opened: 'Opened by the agent',
  cited: 'Cited in a reply',
};

export function levelLabel(level: TraceLevel): string {
  return LEVEL_LABEL[level];
}

export const VIA_LABEL: Record<TraceVia, string> = {
  start: 'Session start',
  recall: 'Memory recall',
  rules: 'Your rules for this message',
  'act-rule': 'A rule before an action',
  guide: 'A guide the agent loaded',
  read: 'A file the agent read',
  search: 'A search the agent ran',
};

export function cap(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

/** "~12.4k" / "~380": a token count as the header and rows show it. */
export function tokensLabel(n: number): string {
  if (n >= 10_000) return `~${Math.round(n / 1000)}k`;
  if (n >= 1000) return `~${(n / 1000).toFixed(1)}k`;
  return `~${n}`;
}

function itemRow(group: GroupId, it: ExploreItem): ListRow {
  return { id: `${group}|${it.key}`, key: it.key, kind: it.kind, title: it.title, topic: it.topic, waiting: it.waiting, item: it };
}

/** A trace item as a row: an item the index knows wears the index's title and kind. */
export function traceRow(t: TraceItem, i: number, byKey: Map<string, ExploreItem>): ListRow {
  const it = t.key ? byKey.get(t.key) : undefined;
  const key = t.key ?? `trace:${i}`;
  return {
    id: `chat|${key}`,
    key,
    kind: it?.kind ?? t.kind,
    title: it?.title ?? t.title,
    topic: it?.topic ?? t.topic ?? 'general',
    waiting: false,
    ...(it ? { item: it } : {}),
    trace: t,
  };
}

export function indexByKey(index: ExploreIndex | undefined): Map<string, ExploreItem> {
  return new Map((index?.items ?? []).map((it) => [it.key, it]));
}

/** The six groups in the approved order; Waiting for you only when something waits. */
export function groupItems(index: ExploreIndex | undefined, trace: ChatTrace | undefined): ListGroup[] {
  const byKey = indexByKey(index);
  const rows: Record<GroupId, ListRow[]> = { waiting: [], chat: [], generated: [], rules: [], facts: [], project: [] };
  if (trace) {
    rows.chat.push({ id: `chat|${START_KEY}`, key: START_KEY, kind: 'Session start', title: 'Session start', topic: 'general', waiting: false });
    const seen = new Set<string>();
    trace.items.forEach((t, i) => {
      const r = traceRow(t, i, byKey);
      if (seen.has(r.id)) return;
      seen.add(r.id);
      rows.chat.push(r);
    });
  }
  for (const it of index?.items ?? []) {
    if (!it.browse) continue;
    rows[it.group].push(itemRow(it.group, it));
  }
  // Newest first inside the memory groups; documents keep the index's order (featured, then by name).
  const newest = (a: ListRow, b: ListRow) => (b.item?.updatedAt ?? '').localeCompare(a.item?.updatedAt ?? '');
  rows.rules.sort(newest);
  rows.facts.sort(newest);
  rows.waiting.sort(newest);
  return ORDER.filter((g) => g !== 'waiting' || rows.waiting.length > 0)
    .filter((g) => g !== 'chat' || !!trace)
    .map((g) => ({ id: g, title: GROUP_TITLE[g], rows: rows[g] }));
}

/** Lower case, accents off, the dotless i folded: "Çizim" and "cizim" match, "İngilizce" and "ingilizce" too. */
export function fold(s: string): string {
  return s.toLocaleLowerCase('en-US').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll('ı', 'i');
}

/** The type select's values: '' all, 'docs' all generated, a kind, or 'Replaced' / 'Task'. */
export type KindFilter = '' | 'docs' | ExploreKind | 'Replaced' | 'Task';

export const KIND_OPTIONS: { group: string; options: { value: KindFilter; label: string }[] }[] = [
  { group: 'Generated memory', options: [
    { value: 'docs', label: 'All generated' }, { value: 'Knowledge', label: 'Knowledge' },
    { value: 'Pattern', label: 'Patterns' }, { value: 'Feature', label: 'Features' },
  ] },
  { group: 'Other memories', options: [
    { value: 'Rule', label: 'Rules' }, { value: 'Preference', label: 'Preferences' },
    { value: 'Fact', label: 'Facts' }, { value: 'Decision', label: 'Decisions' },
    { value: 'Value', label: 'Values' }, { value: 'Check', label: 'Checks' },
    { value: 'Alert', label: 'Alerts' }, { value: 'Replaced', label: 'Replaced' },
    { value: 'Task', label: 'Tasks' }, { value: 'Core file', label: 'Core files' }, { value: 'Person', label: 'People' },
  ] },
];

const DOC_KINDS = new Set(['Knowledge', 'Pattern', 'Feature']);
const OLD = new Set(['Replaced', 'Retired']);

function haystack(r: ListRow): string {
  const it = r.item;
  return fold([r.title, r.kind, r.topic, it?.text, it?.sub, it?.status, ...(it?.tags ?? []), ...(it?.topics ?? []), r.trace?.why].filter(Boolean).join(' '));
}

/**
 * Search and filters (D9): every word must match title, text, kind, topic or tags. A query also
 * finds what is not browsed (archive pages, replaced records); the Replaced type lists those.
 */
export function matchItems(rows: ListRow[], query: string, kind: KindFilter, topic: string): ListRow[] {
  const words = fold(query).trim().split(/\s+/).filter(Boolean);
  const out: ListRow[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.key) || r.key === START_KEY) continue;
    const status = r.item?.status ?? '';
    if (kind === 'Replaced') { if (!OLD.has(status)) continue; }
    else if (kind === 'docs') { if (!DOC_KINDS.has(r.kind)) continue; }
    else if (kind && r.kind !== kind) continue;
    if (r.item && !r.item.browse && kind !== 'Replaced' && words.length === 0) continue;
    if (topic && !(r.item?.topics ?? [r.topic]).includes(topic)) continue;
    if (words.length > 0) {
      const hay = haystack(r);
      if (!words.every((w) => hay.includes(w))) continue;
    }
    seen.add(r.key);
    out.push({ ...r, id: `m|${r.key}` });
  }
  return out;
}

/** Every row the search may find: the trace's own rows first (tasks live only there), then every item. */
export function searchable(index: ExploreIndex | undefined, trace: ChatTrace | undefined): ListRow[] {
  const byKey = indexByKey(index);
  const out: ListRow[] = [];
  trace?.items.forEach((t, i) => out.push(traceRow(t, i, byKey)));
  for (const it of index?.items ?? []) out.push(itemRow(it.group, it));
  return out;
}

// ─── Related memories (D8): real links only, each with its reason ───

export interface RelatedDetail {
  /** A record's chain: the ids it replaced (older steps) and the one that replaced it. */
  replaces?: string[];
  replacedBy?: string;
  /** A document's body (its wikilinks and markdown links) and what links to it. */
  body?: string;
  backlinks?: { kind: string; slug: string }[];
}

export interface Related { key: string; reason: string }

/** `[[slug]]`, `[[slug|label]]` and `](knowledge/slug.md)` / `](slug.md)` links of a body. */
export function linksOf(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) out.push(m[1]!.trim());
  for (const m of body.matchAll(/\]\(([^)\s]+?)\.md(?:#[^)]*)?\)/g)) {
    const p = m[1]!.replace(/^(\.\.?\/)+/, '').replace(/^_dream_context\//, '').replace(/^knowledge\//, '');
    out.push(p);
  }
  return out;
}

/** A link target to a document key, when the index holds it (by full slug, then by its last part). */
function docKeyOf(target: string, byKey: Map<string, ExploreItem>, bySlugEnd: Map<string, string>): string | null {
  const t = target.replace(/^\/+/, '');
  if (byKey.has(`doc:${t}`)) return `doc:${t}`;
  return bySlugEnd.get(t.split('/').pop() ?? t) ?? null;
}

export function relatedOf(item: ExploreItem | undefined, key: string, index: ExploreIndex | undefined, trace: ChatTrace | undefined, detail: RelatedDetail = {}): Related[] {
  const byKey = indexByKey(index);
  const out: Related[] = [];
  const seen = new Set<string>([key]);
  const add = (k: string | null | undefined, reason: string) => {
    if (!k || seen.has(k) || !byKey.has(k)) return;
    seen.add(k);
    out.push({ key: k, reason });
  };

  if (detail.replacedBy) add(`rec:${detail.replacedBy}`, 'Replaced by');
  for (const id of detail.replaces ?? []) add(`rec:${id}`, 'Replaces');

  if (key.startsWith('doc:')) {
    const bySlugEnd = new Map<string, string>();
    for (const k of byKey.keys()) if (k.startsWith('doc:')) bySlugEnd.set(k.slice(4).split('/').pop()!, k);
    for (const l of linksOf(detail.body ?? '')) add(docKeyOf(l, byKey, bySlugEnd), 'Links to');
    for (const b of detail.backlinks ?? []) if (b.kind === 'page' || b.kind === 'feature') add(`doc:${b.slug}`, 'Linked from');
  }

  const paths = item?.paths ?? [];
  if (paths.length > 0) {
    const same = (index?.items ?? [])
      .filter((x) => x.key !== key && x.browse && x.paths.some((p) => paths.includes(p)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 6);
    for (const x of same) add(x.key, `Same moment: ${x.paths.find((p) => paths.includes(p))}`);
  }

  const mine = trace?.items.find((t) => t.key === key);
  if (mine) for (const t of trace!.items) if (t !== mine && t.at === mine.at) add(t.key, 'Came in with it');
  return out;
}

// ─── Back (D10): a trail of where he was ───

export interface TrailEntry { rowId: string; key: string; query: string; kind: KindFilter; topic: string; listScroll: number; readerScroll: number }

export function pushTrail(trail: readonly TrailEntry[], entry: TrailEntry): TrailEntry[] {
  return [...trail, entry];
}

export function popTrail(trail: readonly TrailEntry[]): { trail: TrailEntry[]; entry: TrailEntry | null } {
  if (trail.length === 0) return { trail: [], entry: null };
  return { trail: trail.slice(0, -1), entry: trail[trail.length - 1]! };
}

/** "Chat: Core redesign · 14:05" */
export function chatHeading(title: string, updatedAt: string | undefined): string {
  const d = updatedAt ? new Date(updatedAt) : null;
  const time = d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  return [title ? `Chat: ${title}` : 'This chat', time].filter(Boolean).join(' · ');
}

/** HH:MM of an ISO time, '' when unreadable. */
export function clock(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

/** The row's second line: "Kind · Topic", and in this chat "Kind · Level · ~N tokens". */
export function rowSub(r: ListRow): string {
  if (r.key === START_KEY) return '';
  if (r.trace) {
    const load = r.trace.tokens > 0 ? `${tokensLabel(r.trace.tokens)} tokens` : 'in the session start';
    return [r.kind, levelLabel(r.trace.level), load].join(' · ');
  }
  return `${r.kind} · ${cap(r.topic)}`;
}
