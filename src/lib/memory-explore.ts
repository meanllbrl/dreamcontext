/**
 * Core as one memory explorer (plan core-tek-ekran C1): every item memory holds for this Mac's
 * person, from the readers that already gate it, as one list the dashboard groups and searches.
 *
 *   records    `recordsView`  (a person's records only to that person, alerts by `alertAccess`)
 *   rules      `rulesView`    (the person layer only behind `personGate`, as everywhere)
 *   documents  `buildKnowledgeIndex` with features (archive pages listed with `browse: false`)
 *   project    an allow-list of core files and each person of the roster
 *
 * Invariant: an item exists only when its source reader returned it for this person; nothing here
 * reads a record or a rule store on its own. Store files never appear.
 */
import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildKnowledgeIndex } from './knowledge-index.js';
import { MEMORY_ROOTS, MEMORY_TREE } from './memory-paths.js';
import { recordsView, rulesView, type RecordRow, type RuleLayer, type RuleRow } from './memory-view.js';
import { hasPeopleLayout, listPeople, peopleJsonPath } from './people-store.js';
import { RECORDS_REL } from './records-store.js';
import { personalRulesVisible, visibleStores } from './rules-store.js';

export type ExploreKind =
  | 'Knowledge' | 'Pattern' | 'Feature'
  | 'Rule' | 'Preference'
  | 'Fact' | 'Decision' | 'Value' | 'Check' | 'Alert'
  | 'Core file' | 'Person';

export type ExploreGroup = 'waiting' | 'generated' | 'rules' | 'facts' | 'project';

export interface ExploreItem {
  /** 'rec:<id>' | 'rule:<id>' | 'doc:<slug>' | 'core:<filename>' | 'person:<slug>' */
  key: string;
  kind: ExploreKind;
  group: ExploreGroup;
  /** False: found by search and from a chat, not listed in its group (archive pages, replaced records). */
  browse: boolean;
  title: string;
  /** The provenance line under the content ("Yours, every project · When drawing a mockup"). */
  sub: string;
  /** The first reach path's root, or 'general'. */
  topic: string;
  topics: string[];
  paths: string[];
  /** A record's or rule's whole text; a document's description and opening. */
  text: string;
  tags: string[];
  updatedAt: string;
  waiting: boolean;
  status?: string;
}

export interface ExploreIndex {
  version: 2;
  items: ExploreItem[];
  counts: Record<ExploreGroup, number>;
  builtMs: number;
}

/** The core files Core shows (D2), with the names he knows them by. */
export const CORE_ALLOW: ReadonlyArray<{ file: string; title: string }> = [
  { file: '0.soul.md', title: 'Soul' },
  { file: '2.memory.md', title: 'Memory notes' },
  { file: '3.style_guide_and_branding.md', title: 'Style guide' },
  { file: '4.tech_stack.md', title: 'Tech stack' },
  { file: '6.system_flow.md', title: 'System flow' },
  { file: 'CHANGELOG.json', title: 'Changelog' },
  { file: 'RELEASES.json', title: 'Releases' },
];

const DOC_TEXT_CHARS = 280;
const TITLE_MAX = 70;

/** A record's title (D4): its first sentence, cut at a word boundary to at most 70 characters. */
export function recordTitle(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const sentence = /^(.+?[.!?])(\s|$)/.exec(flat)?.[1] ?? flat;
  const head = sentence.replace(/^[★⚠️\s]+/u, '').trim() || flat;
  if (head.length <= TITLE_MAX) return head.replace(/[.:;,]$/, '');
  const cut = head.slice(0, TITLE_MAX);
  const space = cut.lastIndexOf(' ');
  return `${(space > 30 ? cut.slice(0, space) : cut).replace(/[\s.,;:(-]+$/, '')}…`;
}

/** "unified-memory-record" → "Unified memory record". */
export function humanise(slug: string): string {
  const last = slug.split('/').pop() ?? slug;
  const words = last.replace(/^\d+[._-]/, '').replace(/[._-]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : slug;
}

function rootsOf(paths: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of paths) {
    const root = p.split('/')[0] ?? '';
    if ((MEMORY_ROOTS as readonly string[]).includes(root) && !out.includes(root)) out.push(root);
  }
  return out;
}

function topicOf(paths: readonly string[]): { topic: string; topics: string[] } {
  const topics = rootsOf(paths);
  return { topic: topics[0] ?? 'general', topics: topics.length > 0 ? topics : ['general'] };
}

/** "When drawing a mockup": the first path's own hint from the tree, else the path. */
function momentOf(paths: readonly string[]): string {
  const p = paths[0];
  if (!p) return '';
  const [root, leaf] = p.split('/');
  const hint = root && leaf ? MEMORY_TREE[root]?.[leaf] : undefined;
  if (hint) return hint[0]!.toUpperCase() + hint.slice(1);
  return root ? `${root[0]!.toUpperCase()}${root.slice(1)}${leaf ? ` · ${leaf}` : ''}` : p;
}

const WHOSE: Record<RuleLayer, string> = {
  person: 'Yours, this project',
  'person-global': 'Yours, every project',
  project: 'Project',
  member: 'Teammate',
};

const KIND_OF_RECORD: Record<RecordRow['kind'], ExploreKind> = {
  fact: 'Fact', decision: 'Decision', value: 'Value', check: 'Check', alert: 'Alert',
};

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function recordItem(r: RecordRow): ExploreItem {
  const waiting = r.kind === 'alert' && r.forYou && r.status === 'waiting';
  const reach = r.status === 'replaced' ? (r.retired !== undefined ? 'Retired' : 'Replaced by a newer record')
    : r.reach === 'core' ? 'Every session' : r.reach === 'sleep' ? 'Checked by sleep' : r.reach === 'path' ? momentOf(r.paths) : 'When a message is about it';
  const status = r.kind === 'alert' ? (r.status === 'waiting' ? (waiting ? 'Waiting for you' : 'Open') : 'Answered') : r.retired !== undefined ? 'Retired' : r.status === 'replaced' ? 'Replaced' : 'Current';
  return {
    key: `rec:${r.id}`,
    kind: KIND_OF_RECORD[r.kind],
    group: waiting ? 'waiting' : 'facts',
    browse: r.status !== 'replaced',
    title: recordTitle(r.text),
    sub: [r.scope === 'me' ? 'Only you' : 'Project', reach, shortDate(r.updatedAt)].filter(Boolean).join(' · '),
    ...topicOf(r.paths),
    paths: r.paths,
    text: r.text,
    tags: [],
    updatedAt: r.updatedAt,
    waiting,
    status,
  };
}

function ruleItem(r: RuleRow, layer: RuleLayer, member?: string): ExploreItem {
  const waiting = r.status === 'proposed';
  const reach = r.reach === 'always' ? 'Every session' : r.reach === 'path' ? momentOf(r.paths) : 'When it fits the message';
  return {
    key: `rule:${r.id}`,
    kind: layer === 'person' || layer === 'person-global' ? 'Preference' : 'Rule',
    group: waiting ? 'waiting' : 'rules',
    browse: true,
    title: recordTitle(r.headline || r.text),
    sub: [`${WHOSE[layer]}${member ? ` (${member})` : ''}`, reach].join(' · '),
    ...topicOf(r.paths),
    paths: r.paths,
    text: r.text,
    tags: [],
    updatedAt: r.updatedAt,
    waiting,
    status: waiting ? 'Proposed' : 'In force',
  };
}

function docKind(slug: string, type?: string): ExploreKind {
  if (type === 'feature' || slug.startsWith('features/')) return 'Feature';
  if (slug.startsWith('patterns/')) return 'Pattern';
  return 'Knowledge';
}

/** A page's opening in plain words: its description, then its first prose. */
function docText(description: string, content: string): string {
  // Only the opening is kept, so stop reading lines once it is there (D13: whole pages cost 80 ms here).
  const want = DOC_TEXT_CHARS - description.length;
  const lines: string[] = [];
  let have = 0;
  let from = 0;
  while (have < want && from < content.length) {
    let to = content.indexOf('\n', from);
    if (to < 0) to = content.length;
    const l = content.slice(from, to).trim();
    from = to + 1;
    if (!l || /^(#|```|---|\||<!--|!\[)/.test(l)) continue;
    lines.push(l);
    have += l.length + 1;
  }
  const prose = lines.join(' ').replace(/[*_`[\]]/g, '').replace(/\s+/g, ' ').trim();
  return [description.trim(), prose].filter(Boolean).join(' · ').slice(0, DOC_TEXT_CHARS);
}

/** A page's frontmatter name, unless it is only its slug (then the slug in words). */
function docTitle(name: string, slug: string): string {
  const n = name.trim();
  const last = slug.split('/').pop() ?? slug;
  return n && n !== slug && n !== last ? n : humanise(slug);
}

function isPlainFile(path: string): boolean {
  try { return lstatSync(path).isFile(); } catch { return false; }
}

function fileSig(path: string): string {
  try { const st = lstatSync(path); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return '-'; }
}

/**
 * The record and rule rows are the slow part of the index (D13): they are kept per vault, home and
 * gate behind the stat signature of every file they read (the records store, each visible rule
 * store, the roster, this Mac's identity, the member stores' folder), so a write through the UI
 * shows on the next read. Which rule stores are visible is worked out once per fill: it asks git
 * who this Mac is, which costs tens of ms a call. A short age bound covers that answer and what a
 * rule's derivation reads from the clock.
 */
const ROWS_MAX_AGE_MS = 30_000;
const rowsMemo = new Map<string, { files: string[]; sig: string; at: number; items: ExploreItem[] }>();

function sigOf(files: readonly string[]): string {
  return files.map((f) => `${f}=${fileSig(f)}`).join('|');
}

function rowFiles(root: string, home: string): string[] {
  const files = [join(root, RECORDS_REL), peopleJsonPath(root), join(home, '.dreamcontext', 'me', 'me.json'), join(root, 'agents')];
  try {
    const loc = visibleStores(root, home, { personal: personalRulesVisible(root, home).visible });
    for (const ref of loc.refs()) files.push(ref.file);
  } catch { files.push('?'); }
  return files;
}

function recordAndRuleItems(root: string, home: string, gate: string | null | undefined): ExploreItem[] {
  const key = `${root}\u0000${home}\u0000${gate === undefined ? '~' : gate ?? ''}`;
  const hit = rowsMemo.get(key);
  if (hit && Date.now() - hit.at < ROWS_MAX_AGE_MS && sigOf(hit.files) === hit.sig) return hit.items;
  const files = rowFiles(root, home);
  const sig = sigOf(files);
  const items: ExploreItem[] = [];
  for (const r of recordsView(root, { home, ...(gate !== undefined ? { gate } : {}) }).rows) items.push(recordItem(r));
  for (const g of rulesView(root, { home }).groups) for (const r of g.rows) items.push(ruleItem(r, g.layer, g.member));
  rowsMemo.set(key, { files, sig, at: Date.now(), items });
  return items;
}

/** Test seam. */
export function resetExploreMemo(): void { rowsMemo.clear(); }

/** Every item Core shows for this Mac's person (C1). */
export function exploreIndex(root: string, opts: { home?: string; gate?: string | null } = {}): ExploreIndex {
  const started = Date.now();
  const home = opts.home ?? homedir();
  const items: ExploreItem[] = [...recordAndRuleItems(root, home, opts.gate)];

  for (const e of buildKnowledgeIndex(root, { includeFeatures: true })) {
    const paths = e.paths ?? [];
    const archive = e.slug.startsWith('archive/');
    items.push({
      key: `doc:${e.slug}`,
      kind: docKind(e.slug, e.type),
      group: 'generated',
      browse: !archive,
      title: docTitle(e.name, e.slug),
      sub: [archive ? 'Archive' : 'Project', paths.length > 0 ? `Reaches the agent ${momentOf(paths).toLowerCase()}` : 'Found when a message is about it'].join(' · '),
      ...topicOf(paths),
      paths,
      text: docText(e.description, e.content),
      tags: e.tags,
      updatedAt: e.mtime ? new Date(e.mtime).toISOString() : '',
      waiting: false,
      ...(e.status ? { status: e.status } : {}),
    });
  }

  for (const c of CORE_ALLOW) {
    if (!isPlainFile(join(root, 'core', c.file))) continue;
    items.push({
      key: `core:${c.file}`, kind: 'Core file', group: 'project', browse: true, title: c.title,
      sub: 'Project core', topic: 'general', topics: ['general'], paths: [], text: '', tags: [], updatedAt: '', waiting: false,
    });
  }

  let people: ReturnType<typeof listPeople> = [];
  try { people = hasPeopleLayout(root) ? listPeople(root) : []; } catch { people = []; }
  for (const p of people) {
    items.push({
      key: `person:${p.slug}`, kind: 'Person', group: 'project', browse: true, title: p.name || humanise(p.slug),
      sub: p.role ? `Person · ${p.role}` : 'Person', topic: 'general', topics: ['general'], paths: [], text: p.role ?? '', tags: [], updatedAt: '', waiting: false,
    });
  }

  const counts: Record<ExploreGroup, number> = { waiting: 0, generated: 0, rules: 0, facts: 0, project: 0 };
  for (const it of items) counts[it.group] += 1;
  return { version: 2, items, counts, builtMs: Date.now() - started };
}
