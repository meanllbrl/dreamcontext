/**
 * The board writing field's "Hızlı düzenle" decisions (task tahta-hizli-duzenle, plan r4
 * Decisions 1, 8, 12, 16; C1, C3), kept pure so root vitest pins them: which mode the field is
 * in, when a drag over the canvas becomes an empty region, what scope a quick edit sends, and
 * which line the field shows for a job. `BoardSuperField.tsx` and `WhiteboardCanvas.tsx` wire
 * them to the screen.
 */

import { BOOT_DEFAULT_TOOL, isDefaultTool, knownRuntimeTools, wireIdOf } from '../../lib/runtimeTools';

// ── the mode switch (Decision 1: default quick, last pick remembered per machine) ─────────────

export type FieldMode = 'quick' | 'super' | 'member';
export const FIELD_MODE_KEY = 'dreamcontext.whiteboard.fieldMode';
/** The member picked in 'member' mode (its slug; plan tahta-uye-sohbet Decision 11). */
export const FIELD_MEMBER_KEY = 'dreamcontext.whiteboard.fieldMember';

type ModeStore = Pick<Storage, 'getItem' | 'setItem'>;

export function readFieldMode(store: ModeStore | null | undefined): FieldMode {
  try {
    const v = store?.getItem(FIELD_MODE_KEY);
    return v === 'super' || v === 'member' ? v : 'quick';
  } catch { return 'quick'; }
}

export function writeFieldMode(store: ModeStore | null | undefined, mode: FieldMode): void {
  try { store?.setItem(FIELD_MODE_KEY, mode); } catch { /* private mode: the pick lasts this page */ }
}

// ── the quick edit's model (owner 2026-11-12): one pick per machine, every board ─────────────

/** A tool's wire id (`/api/agent-runtime/tools`). */
export type QuickTool = string;
export interface QuickModel { tool: QuickTool; model: string }
export const QUICK_MODEL_KEY = 'dreamcontext.whiteboard.quickModel';
/** Sonnet, as before the picker: fast and cheap for one drawing. */
export const DEFAULT_QUICK_MODEL: QuickModel = { tool: BOOT_DEFAULT_TOOL, model: 'sonnet' };
/**
 * The tool ids a remembered pick may hold before the tool list has arrived (D2: stored data keeps
 * `antigravity` for Gemini). Read once, at mount, so it cannot wait for the route; a tool the list
 * names is accepted too.
 */
export const QUICK_STORED_TOOLS: readonly string[] = [BOOT_DEFAULT_TOOL, 'codex', 'antigravity'];
const quickToolKnown = (tool: unknown): tool is string =>
  typeof tool === 'string' && (QUICK_STORED_TOOLS.includes(tool) || !!knownRuntimeTools().find((t) => wireIdOf(t) === tool));

/** A stored pick's tool, or the default tool when it names none this app knows. */
export function quickToolOf(tool: unknown): QuickTool {
  return quickToolKnown(tool) ? tool : BOOT_DEFAULT_TOOL;
}

/** The remembered pick; anything unreadable is Sonnet. An empty model = that tool's default. */
export function readQuickModel(store: ModeStore | null | undefined): QuickModel {
  try {
    const raw = JSON.parse(store?.getItem(QUICK_MODEL_KEY) ?? 'null') as Partial<QuickModel> | null;
    if (raw && quickToolKnown(raw.tool) && typeof raw.model === 'string' && raw.model.length <= 64) {
      if (isDefaultTool(raw.tool) && !raw.model) return DEFAULT_QUICK_MODEL;
      return { tool: raw.tool, model: raw.model };
    }
  } catch { /* unreadable: the default */ }
  return DEFAULT_QUICK_MODEL;
}

export function writeQuickModel(store: ModeStore | null | undefined, pick: QuickModel): void {
  try { store?.setItem(QUICK_MODEL_KEY, JSON.stringify(pick)); } catch { /* private mode: the pick lasts this page */ }
}

/**
 * Can the quick edit run on this Mac at all (review r1): a signed-in Claude, or a ready Codex or
 * Antigravity. Never the PICKED tool alone: a Claude sign-out with Sonnet still picked must leave
 * the mode, and so the model chip, reachable when another tool could do the edit.
 */
export function quickReady(claudeOk: boolean, tools: ReadonlyArray<{ tool: string; ready: boolean }> | undefined): boolean {
  return claudeOk || !!tools?.some((t) => !isDefaultTool(t.tool) && t.ready);
}

export function readFieldMember(store: ModeStore | null | undefined): string | null {
  try {
    const v = store?.getItem(FIELD_MEMBER_KEY);
    return v && /^[a-z0-9][a-z0-9_-]{0,99}$/i.test(v) ? v : null;
  } catch { return null; }
}

export function writeFieldMember(store: ModeStore | null | undefined, slug: string): void {
  try { store?.setItem(FIELD_MEMBER_KEY, slug); } catch { /* private mode: the pick lasts this page */ }
}

/** The picked member as the box reads it: `loading` while the roster has not answered. */
export type MemberPickState = 'ready' | 'off' | 'waiting' | 'gone' | 'loading';

/** The mode the field really runs: Super's segment needs Super on; quick needs a ready tool
 *  (quickReady). With neither, the pick stands and the send is disabled with the reason.
 *  A member pick (Decision 11) stands while this window can reach member chats (`on`) and the
 *  member is ready, or the roster is still loading; otherwise the box runs Quick (Super when no
 *  quick tool is ready). Derived only: the remembered pick is never written back here. */
export function effectiveMode(picked: FieldMode, superOn: boolean, quickOk: boolean, member: { on: boolean; state: MemberPickState } | null = null): FieldMode {
  if (picked === 'member') {
    if (member?.on && (member.state === 'ready' || member.state === 'loading')) return 'member';
    return !quickOk && superOn ? 'super' : 'quick';
  }
  if (picked === 'super' && !superOn && quickOk) return 'quick';
  if (picked === 'quick' && !quickOk && superOn) return 'super';
  return picked;
}

// ── the empty region (Decision 12) ───────────────────────────────────────────────────────────

/** Scene [x, y, w, h], rounded. */
export type Region = [number, number, number, number];

/** The smallest drag that becomes a region, in SCREEN px each way. */
export const REGION_MIN_PX = 24;
/** A pointer that moved less than this (screen px) was a click. */
export const CLICK_SLOP_PX = 4;

export interface DragEnd {
  /** Scene coordinates where the pointer went down and where it came up. */
  origin: { x: number; y: number };
  end: { x: number; y: number };
  zoom: number;
  tool: string;
  /** Selected after the up settled. */
  selectedCount: number;
  /** The pointer went down on an element (a move, a resize). */
  hitElement: boolean;
}

export type DragOutcome = { kind: 'region'; region: Region } | { kind: 'click' } | { kind: 'none' };

/** What a finished pointer gesture means for the region: a new one, a plain click (clears it), or
 *  nothing (another tool, a shape selected, a move). */
export function dragOutcome(d: DragEnd): DragOutcome {
  if (d.tool !== 'selection' || d.hitElement || d.selectedCount > 0) return { kind: 'none' };
  const zoom = Number.isFinite(d.zoom) && d.zoom > 0 ? d.zoom : 1;
  const dx = Math.abs(d.end.x - d.origin.x) * zoom;
  const dy = Math.abs(d.end.y - d.origin.y) * zoom;
  if (dx < CLICK_SLOP_PX && dy < CLICK_SLOP_PX) return { kind: 'click' };
  if (dx < REGION_MIN_PX || dy < REGION_MIN_PX) return { kind: 'none' };
  const x = Math.min(d.origin.x, d.end.x);
  const y = Math.min(d.origin.y, d.end.y);
  return { kind: 'region', region: [Math.round(x), Math.round(y), Math.round(Math.abs(d.end.x - d.origin.x)), Math.round(Math.abs(d.end.y - d.origin.y))] };
}

/** "Alan · 210×190". */
export function regionChipText(region: Region, t: (key: string) => string): string {
  return t('whiteboard.quick.regionChip').replace('{w}', String(region[2])).replace('{h}', String(region[3]));
}

/** The request's `area` (C1): `{x, y, w, h}`, sizes held to the route's 8..20000. */
export function areaOf(region: Region | null): { x: number; y: number; w: number; h: number } | null {
  if (!region) return null;
  const clamp = (v: number) => Math.min(20000, Math.max(8, v));
  return { x: region[0], y: region[1], w: clamp(region[2]), h: clamp(region[3]) };
}

// ── the scope a quick edit sends (C3: selection + bound text + group members, with identities) ──

export interface ScopeElement {
  id: string;
  type: string;
  version: number;
  versionNonce: number;
  isDeleted?: boolean;
  groupIds?: readonly string[];
  containerId?: string | null;
}

/** The server's cap (QUICK_SCOPE_MAX). The 12-id cap of the Super wire does not apply here. */
export const QUICK_SCOPE_MAX = 150;

export interface QuickScope { ids: string[]; identities: Record<string, string> }

const outerGroup = (el: ScopeElement): string | null => {
  const g = Array.isArray(el.groupIds) ? el.groupIds.filter((x) => typeof x === 'string') : [];
  return g.length ? g[g.length - 1] : null;
};

/** The selection grown the server's one way (`expandScope`): each selected live element, every
 *  member of its outermost group, a text's container, a container's bound text; each with the
 *  identity this page holds (`version:versionNonce`). Null for an empty selection. */
export function quickEditScope(elements: readonly ScopeElement[], selectedIds: readonly string[]): QuickScope | null {
  const live = elements.filter((e) => !e.isDeleted);
  const byId = new Map(live.map((e) => [e.id, e]));
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => { if (!seen.has(id) && byId.has(id)) { seen.add(id); out.push(id); } };
  for (const id of selectedIds) add(id);
  if (out.length === 0) return null;
  const groups = new Set<string>();
  for (const id of [...out]) { const g = outerGroup(byId.get(id)!); if (g) groups.add(g); }
  if (groups.size) for (const el of live) { const g = outerGroup(el); if (g && groups.has(g)) add(el.id); }
  for (const id of [...out]) {
    const el = byId.get(id)!;
    if (el.type === 'text' && typeof el.containerId === 'string') add(el.containerId);
  }
  for (const el of live) if (typeof el.containerId === 'string' && seen.has(el.containerId)) add(el.id);
  const identities: Record<string, string> = {};
  for (const id of out) { const el = byId.get(id)!; identities[id] = `${el.version}:${el.versionNonce}`; }
  return { ids: out, identities };
}

// ── the job, as the field shows it ───────────────────────────────────────────────────────────

export type QuickJobState = 'queued' | 'running' | 'applying' | 'done' | 'failed' | 'stopped';

export interface QuickJobView {
  state: QuickJobState;
  startedAt: string;
  /** A queued job's reason (quick-edit-jobs.ts): the same shapes or area are being edited, or this Mac runs its most. */
  waiting?: 'same' | 'capacity';
  reply?: string;
  notBoard?: boolean;
  outOfScope?: boolean;
  edit?: { id: string; added: number; changed: number; skipped: string[] };
  skipped?: string[];
  elements?: Array<{ id: string } & Record<string, unknown>>;
  /** A failed job's reason; worded here, never the server's prose (review r1). */
  code?: string;
  error?: string;
  /** A refused widget (`code: 'widget'`): its kind, why, and the name it was asked by. */
  refusal?: { kind: string; why: string; name: string };
  /** The answer asked for changes and none could be made. */
  nothing?: boolean;
  /** With `nothing`: the model asked for no change, its reply says why. */
  declined?: boolean;
  /** Asked-for changes that could not be made beside the ones that were. */
  dropped?: number;
}

/** The server's failure codes the field words itself; any other code reads as the generic line. */
const FAIL_CODES = new Set(['spawn', 'timeout', 'limit', 'unreadable', 'too_big', 'refused', 'write', 'unrecorded', 'tool', 'gate']);
export const failKey = (code: string | undefined): string => (code && FAIL_CODES.has(code) ? `whiteboard.quick.err.${code}` : 'whiteboard.quick.failed');

const WIDGET_WHYS = new Set(['not_found', 'web', 'too_long', 'bad']);
const WIDGET_KIND_KEYS = new Set(['insight', 'knowledge', 'task', 'todo', 'note', 'html', 'web', 'wiki', 'lab-card', 'agent', 'board']);

const FILE_WHYS = new Set(['type', 'too_big', 'gone']);

/** A refused picture or file in the owner's words: its name and why. */
export function attachmentRefusalText(r: { why: string; name: string }, t: (key: string) => string): string {
  const why = FILE_WHYS.has(r.why) ? r.why : 'type';
  return t(`whiteboard.quick.err.file.${why}`).replace('{name}', r.name.trim() || '…');
}

/** A refused widget in the owner's words: what it was, the name he asked by, and why. */
export function widgetRefusalText(r: { kind: string; why: string; name: string }, t: (key: string) => string): string {
  const why = WIDGET_WHYS.has(r.why) ? r.why : 'bad';
  const kind = t(WIDGET_KIND_KEYS.has(r.kind) ? `whiteboard.quick.kind.${r.kind}` : 'whiteboard.quick.kind.card');
  const name = r.name.trim() || t('whiteboard.quick.err.widget.noName');
  return t(`whiteboard.quick.err.widget.${why}`).replace('{kind}', kind).replace('{name}', name);
}

/** An undo refusal, in the owner's words (key under whiteboard.quick.*). */
export function undoRefusalKey(code: string): string {
  if (code === 'not_latest') return 'whiteboard.quick.undoNotLatest';
  if (code === 'not_found') return 'whiteboard.quick.undoGone';
  return 'whiteboard.quick.failed';
}

export const isTerminal = (s: QuickJobState): boolean => s === 'done' || s === 'failed' || s === 'stopped';

/** What the field's bottom line shows. */
export type QuickLine =
  | { kind: 'running'; seconds: number }
  | { kind: 'done'; reply: string; editId: string | null; skipped: number; dropped: number }
  | { kind: 'nothing'; reply: string }
  | { kind: 'notBoard'; reply: string }
  | { kind: 'outOfScope'; reply: string }
  | { kind: 'failed'; text: string }
  | { kind: 'stopped' }
  | { kind: 'undone'; skipped: number };

/** A finished job's line. A done edit that wrote nothing and was not refused reads as done with
 *  no Geri al. */
export function lineOfJob(job: QuickJobView, t: (key: string) => string): QuickLine {
  if (job.state === 'stopped') return { kind: 'stopped' };
  if (job.state === 'failed') {
    if (job.code === 'widget' && job.refusal) return { kind: 'failed', text: widgetRefusalText(job.refusal, t) };
    if (job.code === 'attachment' && job.refusal) return { kind: 'failed', text: attachmentRefusalText(job.refusal, t) };
    return { kind: 'failed', text: t(failKey(job.code)) };
  }
  const reply = (job.reply ?? '').trim();
  if (job.notBoard) return { kind: 'notBoard', reply: reply || t('whiteboard.quick.notBoard') };
  if (job.outOfScope) return { kind: 'outOfScope', reply: reply || t('whiteboard.quick.outOfScope') };
  // The model declined (it asked for no change): its reply is the reason. Asked-for changes that
  // could not be made read as the plain line, never the model's sentence (review r1).
  if (job.nothing) return { kind: 'nothing', reply: job.declined && reply ? reply : t('whiteboard.quick.nothing') };
  return { kind: 'done', reply: reply || t('whiteboard.quick.doneDefault'), editId: job.edit?.id ?? null, skipped: (job.edit?.skipped ?? job.skipped ?? []).length, dropped: job.dropped ?? 0 };
}

/** The ids an applied edit ADDED: what it wrote that the scene did not hold before. */
export function addedIds(written: readonly { id: string; isDeleted?: unknown }[], before: ReadonlySet<string>): string[] {
  return written.filter((e) => !before.has(e.id) && e.isDeleted !== true).map((e) => e.id);
}

/** The refusal a start answered with, in the owner's words (key under whiteboard.quick.*). */
export function startRefusalKey(status: number, code: string): string {
  if (code === 'busy' || status === 409) return 'whiteboard.quick.busy';
  if (code === 'rate' || status === 429) return 'whiteboard.quick.rate';
  if (code === 'scope_too_big' || status === 413) return 'whiteboard.quick.tooBig';
  // Only a Claude pick is refused so: the field stays open, another model can be picked.
  if (code === 'no_claude' || status === 412) return 'whiteboard.quick.claudeOut';
  if (status === 404) return 'whiteboard.field.deleted';
  return 'whiteboard.quick.failed';
}
