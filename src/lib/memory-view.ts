/**
 * What the app shows of the new memory (plan hafiza-v2-arayuz C1, C2, C7): readers of V2's own
 * sources, never a copy of their rules.
 *
 *   startView    the snapshot's own measurement (`measureSnapshot` with `fireTriggers: false`, or
 *                the lean sub-agent briefing), mapped to titles and sources. Writes nothing.
 *   recordsView  every record of the fold this Mac's person may see (a person's records only to
 *                that person, alerts by `alertAccess`), with where it reaches the agent.
 *   recordDetail one record with who wrote it and its whole chain (a replaced memory note included).
 *   rulesView    every rule in force or waiting, read through the locator `/api/learned` uses.
 *
 * The numbers are the measurer's (`estimateTokens`, chars / 4), never re-derived from text.
 */
import { homedir } from 'node:os';
import { measureSnapshot, measureSubagentBriefing } from '../cli/commands/snapshot.js';
import { alertAccess, buildCore, CORE_BUDGET_TOKENS, type CoreLine } from './core-builder.js';
import { chainHead, chainOf, loadFold, type Fold, type LiveRecord, type RecordKind } from './records-store.js';
import { personGate, projectOwnerSlug } from './person-gate.js';
import { hasPeopleLayout, listPeople } from './people-store.js';
import { estimateTokens } from './snapshot-budget.js';
import { deriveAll, personalRulesVisible, readStore, visibleStores, type RuleView } from './rules-store.js';

// ─── C1: what the agent reads ───────────────────────────────────────────────

export type StartViewKind = 'session' | 'subagent';

export interface StartSection {
  id: string;
  title: string;
  /** The file it is read from, when one file is the source. */
  source?: string;
  tokens: number;
  /** The ladder shortened it (0 = read whole). */
  demoted: boolean;
  note?: string;
}

export interface StartView {
  total: number;
  budget: number | null;
  /** The ladder shortened at least one section to fit. */
  cut: boolean;
  sections: StartSection[];
  core?: { tokens: number; budget: number; lines: CoreLine[]; didNotFit: number };
}

const SECTION_TITLES: Record<string, { title: string; source?: string }> = {
  header: { title: 'Title and notices' },
  'linked-repos': { title: 'Linked code repos' },
  core: { title: 'Core' },
  soul: { title: 'Soul', source: 'core/0.soul.md' },
  person: { title: 'You' },
  'task-override': { title: 'Task format', source: 'overrides/task.md' },
  memory: { title: 'Memory notes', source: 'core/2.memory.md' },
  'extended-core': { title: 'Extended core files', source: 'core/3-6' },
  awareness: { title: 'Working rules' },
  tasks: { title: 'Tasks', source: 'state/' },
  features: { title: 'Features', source: 'knowledge/features/' },
  'knowledge-index': { title: 'Knowledge index', source: 'knowledge/' },
  bookmarks: { title: 'Bookmarks' },
  apps: { title: 'Apps' },
  changelog: { title: 'Changelog', source: 'core/CHANGELOG.json' },
  releases: { title: 'Releases', source: 'core/RELEASES.json' },
  'connected-projects': { title: 'Connected projects' },
  'people-roster': { title: 'People' },
  federation: { title: 'Federation' },
  'peer-mail': { title: 'Peer mail' },
  marketing: { title: 'Marketing' },
  'migration-waiting': { title: 'Waiting update' },
};

function titleOf(id: string): { title: string; source?: string } {
  return SECTION_TITLES[id] ?? { title: id.split('-').map((w, i) => (i === 0 ? w[0]!.toUpperCase() + w.slice(1) : w)).join(' ') };
}

function personTitle(root: string, gate: string | null): { title: string; source?: string } {
  if (!gate) return { title: 'You' };
  try {
    const p = listPeople(root).find((x) => x.slug === gate);
    return { title: p?.name ? `You · ${p.name}` : 'You', source: `people/${gate}.md` };
  } catch { return { title: 'You', source: `people/${gate}.md` }; }
}

/**
 * The start of a new session of this Mac's person (`session`), or of a dispatched sub-agent
 * (`subagent`, the lean briefing: it builds no core, so `core` is absent). Writes nothing.
 */
export function startView(root: string, view: StartViewKind, home: string = homedir()): StartView {
  if (view === 'subagent') {
    const m = measureSubagentBriefing({ root, form: 'lean' });
    const sections = (m.sections ?? []).filter((s) => s.tokens > 0).map((s) => ({ id: s.id, ...titleOf(s.id), tokens: s.tokens, demoted: s.level !== 0 }));
    return { total: estimateTokens(m.text), budget: m.budgetTokens ?? null, cut: m.demoted.length > 0 || m.clipped.length > 0, sections };
  }
  const m = measureSnapshot(root, { fireTriggers: false });
  let gate: string | null = null;
  try { gate = personGate(root, home); } catch { gate = null; }
  let hidden = 0;
  try { hidden = loadFold(root).fold.supersededBullets.size; } catch { hidden = 0; }
  const sections: StartSection[] = (m.budget.sections ?? []).filter((s) => s.tokens > 0).map((s) => {
    const t = s.id === 'person' ? personTitle(root, gate) : titleOf(s.id);
    const note = s.id === 'memory' && hidden > 0 && m.core ? `${hidden} note${hidden === 1 ? '' : 's'} hidden: a newer record replaced ${hidden === 1 ? 'it' : 'them'}` : undefined;
    return { id: s.id, ...t, tokens: s.tokens, demoted: s.level !== 0, ...(note ? { note } : {}) };
  });
  const out: StartView = {
    total: estimateTokens(m.text),
    budget: m.budgetTokens ?? null,
    cut: m.budget.demoted.length > 0 || m.budget.lastResortIds.length > 0,
    sections,
  };
  if (m.core) {
    out.core = { tokens: m.core.text ? estimateTokens(m.core.text) : 0, budget: CORE_BUDGET_TOKENS, lines: m.core.lines ?? [], didNotFit: m.core.didNotFit ?? 0 };
  }
  return out;
}

// ─── C2: records ────────────────────────────────────────────────────────────

export type RecordRowStatus = 'current' | 'replaced' | 'waiting' | 'answered';
export type RecordReach = 'core' | 'path' | 'asked' | 'sleep';

export interface RecordRow {
  id: string;
  kind: RecordKind;
  text: string;
  status: RecordRowStatus;
  scope: 'project' | 'me';
  reach: RecordReach;
  paths: string[];
  updatedAt: string;
  inCore: boolean;
  /** An open alert this person may answer ("Waiting for you"). */
  forYou: boolean;
  /** Retired: replaced by nothing, with this reason. */
  retired?: string;
}

export interface RecordCounts {
  all: number; fact: number; decision: number; value: number; check: number;
  waiting: number; current: number; replaced: number;
}

export interface HistoryStep {
  id?: string;
  text: string;
  at: string;
  by: string;
  because?: string;
  kind: 'record' | 'bullet';
  /** This step is the record the drawer opened. */
  self?: boolean;
}

export interface RecordDetail extends RecordRow {
  writtenBy: { by: string; name?: string; session?: string; at: string };
  confirms: number;
  confidence: number;
  supersededBy?: string;
  because?: string;
  history: HistoryStep[];
}

/** Who this Mac's person is and how alerts are gated for them (the core's own context). */
interface Viewer {
  gate: string | null;
  ownerSlug: string | null;
  rosterless: boolean;
}

function viewerOf(root: string, home: string, gate?: string | null): Viewer {
  let g: string | null = gate ?? null;
  if (gate === undefined) { try { g = personGate(root, home); } catch { g = null; } }
  let rosterless = true;
  try { rosterless = !hasPeopleLayout(root) || listPeople(root).length === 0; } catch { rosterless = false; }
  let ownerSlug: string | null = null;
  try { ownerSlug = projectOwnerSlug(root); } catch { ownerSlug = null; }
  return { gate: g, ownerSlug, rosterless };
}

/** May this person see the record? A person's record only its own person; an alert by `alertAccess`. */
function visible(r: LiveRecord, v: Viewer): boolean {
  if (r.kind === 'alert') return alertAccess(r, 'interactive', v.gate, { ownerSlug: v.ownerSlug, rosterless: v.rosterless }) !== 'none';
  if (r.scope === 'project') return true;
  return !!v.gate && r.scope === `person:${v.gate}`;
}

function statusOf(r: LiveRecord): RecordRowStatus {
  if (r.status === 'open') return 'waiting';
  if (r.status === 'resolved') return 'answered';
  if (r.status === 'superseded') return 'replaced';
  return 'current';
}

function newest(a: string, b: string): string {
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function rowOf(r: LiveRecord, v: Viewer, coreIds: ReadonlySet<string>): RecordRow {
  const inCore = coreIds.has(r.id);
  const reach: RecordReach = r.kind === 'check' ? 'sleep'
    : r.kind === 'alert' ? 'core'
      : r.paths.length > 0 ? 'path'
        : inCore ? 'core' : 'asked';
  const forYou = r.kind === 'alert' && r.status === 'open'
    && alertAccess(r, 'interactive', v.gate, { ownerSlug: v.ownerSlug, rosterless: v.rosterless }) === 'act';
  return {
    id: r.id,
    kind: r.kind,
    text: r.text,
    status: statusOf(r),
    scope: r.scope === 'project' ? 'project' : 'me',
    reach,
    paths: r.paths,
    updatedAt: newest(r.lastConfirmedAt, r.writtenAt),
    inCore,
    forYou,
    ...(r.status === 'superseded' && !r.supersededBy ? { retired: r.supersededBecause ?? '' } : {}),
  };
}

/** The ids the core of a new session of this person carries (what "In the core" means). */
function coreIdsOf(fold: Fold, v: Viewer): Set<string> {
  try {
    return new Set(buildCore(fold, CORE_BUDGET_TOKENS, 'interactive', v.gate, { ownerSlug: v.ownerSlug, rosterless: v.rosterless }).ids);
  } catch { return new Set(); }
}

function rank(r: RecordRow): number {
  if (r.forYou) return 0;
  if (r.status === 'waiting') return 1;
  if (r.status === 'current') return 2;
  return 3;
}

/**
 * Every record this Mac's person may see (C2), waiting for him first, then the newest. A record
 * another person may not see never leaves here.
 */
export function recordsView(root: string, opts: { home?: string; gate?: string | null } = {}): { rows: RecordRow[]; counts: RecordCounts } {
  const v = viewerOf(root, opts.home ?? homedir(), opts.gate);
  const { fold } = loadFold(root);
  const coreIds = coreIdsOf(fold, v);
  const rows = [...fold.records.values()].filter((r) => visible(r, v)).map((r) => rowOf(r, v, coreIds));
  rows.sort((a, b) => (rank(a) - rank(b)) || (Date.parse(b.updatedAt) - Date.parse(a.updatedAt)) || (a.id < b.id ? -1 : 1));
  const counts: RecordCounts = { all: 0, fact: 0, decision: 0, value: 0, check: 0, waiting: 0, current: 0, replaced: 0 };
  for (const r of rows) {
    if (r.kind === 'alert' && r.status !== 'waiting') continue;
    counts.all += 1;
    if (r.kind !== 'alert') counts[r.kind] += 1;
    if (r.forYou) counts.waiting += 1;
    if (r.status === 'current' || r.status === 'waiting') counts.current += 1;
    if (r.status === 'replaced') counts.replaced += 1;
  }
  return { rows, counts };
}

/** One record with its writer and whole chain, or null when there is none this person may see. */
export function recordDetail(root: string, id: string, opts: { home?: string; gate?: string | null } = {}): RecordDetail | null {
  const home = opts.home ?? homedir();
  const v = viewerOf(root, home, opts.gate);
  const { fold } = loadFold(root);
  const r = fold.records.get(id);
  if (!r || !visible(r, v)) return null;
  const row = rowOf(r, v, coreIdsOf(fold, v));
  const write = fold.events.find((e) => e.ev === 'write' && e.id === id);
  let name: string | undefined;
  if (r.by.startsWith('person:')) {
    try { name = listPeople(root).find((p) => p.slug === r.by.slice('person:'.length))?.name; } catch { name = undefined; }
  }
  const history: HistoryStep[] = [];
  const head = chainHead(fold, id) ?? r;
  const chain = chainOf(fold, head.id).filter((x) => visible(x, v));
  for (const x of chain) {
    history.push({ id: x.id, text: x.text, at: x.writtenAt, by: x.by, ...(x.because ? { because: x.because } : {}), kind: 'record', ...(x.id === id ? { self: true } : {}) });
  }
  const last = chain[chain.length - 1];
  if (last?.supersedes && !fold.records.has(last.supersedes)) {
    const b = fold.supersededBullets.get(last.supersedes);
    const text = last.supersedesText ?? b?.text;
    if (text) history.push({ id: last.supersedes, text, at: b?.at ?? last.writtenAt, by: 'note', kind: 'bullet' });
  }
  return {
    ...row,
    writtenBy: { by: r.by, ...(name ? { name } : {}), ...(write?.session ? { session: write.session } : {}), at: r.writtenAt },
    confirms: r.confirms,
    confidence: r.confidence,
    ...(r.supersededBy ? { supersededBy: r.supersededBy } : {}),
    ...(r.supersededBecause ? { because: r.supersededBecause } : {}),
    history,
  };
}

// ─── C7: rules ──────────────────────────────────────────────────────────────

export type RuleLayer = 'person' | 'person-global' | 'project' | 'member';

export interface RuleRow {
  id: string;
  /** The store's short title of the rule (what a list names it by). */
  headline: string;
  text: string;
  status: 'active' | 'proposed';
  reach: 'always' | 'path' | 'message';
  paths: string[];
  updatedAt: string;
}

export interface RuleGroup { layer: RuleLayer; member?: string; rows: RuleRow[] }

export interface RuleCounts { all: number; person: number; 'person-global': number; project: number; member: number; proposed: number }

function layerOf(v: RuleView): RuleLayer {
  if (v.scope === 'me') return 'person-global';
  return v.scope;
}

/**
 * Every rule in force or waiting for his word, by layer (C7), read through the locator the
 * learned card uses: the project, his personal store where this vault shows it, the gated person's
 * own store (never another person's), every member store. Undone, replaced, moved and invalid
 * rules are not listed.
 */
export function rulesView(root: string, opts: { home?: string; now?: Date } = {}): { groups: RuleGroup[]; counts: RuleCounts } {
  const home = opts.home ?? homedir();
  const now = opts.now ?? new Date();
  const loc = visibleStores(root, home, { personal: personalRulesVisible(root, home).visible });
  const byKey = new Map<string, RuleGroup>();
  const counts: RuleCounts = { all: 0, person: 0, 'person-global': 0, project: 0, member: 0, proposed: 0 };
  for (const ref of loc.refs()) {
    let views: RuleView[];
    try { views = deriveAll(readStore(ref), now); } catch { continue; }
    for (const v of views) {
      if ((v.status !== 'active' && v.status !== 'proposed') || v.moved_to) continue;
      const layer = layerOf(v);
      const key = layer === 'member' ? `member:${v.member ?? ''}` : layer;
      let g = byKey.get(key);
      if (!g) { g = { layer, ...(layer === 'member' && v.member ? { member: v.member } : {}), rows: [] }; byKey.set(key, g); }
      g.rows.push({
        id: v.id,
        headline: v.headline || v.text,
        text: v.text || v.headline,
        status: v.status,
        reach: v.always || v.at_tag === 'always' ? 'always' : v.paths.length > 0 ? 'path' : 'message',
        paths: v.paths,
        updatedAt: v.changed_at,
      });
      counts.all += 1;
      counts[layer] += 1;
      if (v.status === 'proposed') counts.proposed += 1;
    }
  }
  const order: RuleLayer[] = ['person', 'person-global', 'project', 'member'];
  const groups = [...byKey.values()].sort((a, b) => (order.indexOf(a.layer) - order.indexOf(b.layer)) || (a.member ?? '').localeCompare(b.member ?? ''));
  for (const g of groups) g.rows.sort((a, b) => ((a.status === 'proposed' ? 0 : 1) - (b.status === 'proposed' ? 0 : 1)) || (Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
  return { groups, counts };
}
