/**
 * The Team window's rules, pure (plan ai-team-alt-ekranlar, Decisions 3-11, C4, C10). The
 * React files draw; every decision they act on is made here, so the root vitest (no DOM) can
 * prove it: the list's groups and search, the section order, where an open request lands, the
 * edit gate, the leave guard, the delete dialog's lines, what approving grants and the closer.
 *
 * No React, no CSS imports.
 */

import { rowsWords, type SlotRow } from '../../lib/agentDraft';
import type { DrawerIntent } from '../../lib/drawerIntents';
import type { ManageMembersDetail } from '../../lib/openAgents';
import type { BeginAnswer, DraftEntry, DraftFields, DraftSection, DraftTarget } from './teamDrafts';
import type { EkipMember, TeamRow } from './teamModel';
import { PAGE } from '../sleepy/super/superPage';

/** Search folding: Turkish İ, I and ı all read as i, whatever language the app is in (an English
 *  lower-casing turns İ into i plus a combining dot, a Turkish one turns I into ı). */
export function foldName(s: string): string {
  return s.replace(/[İIı]/g, 'i').toLowerCase();
}

/** A name filter that keeps Turkish names findable in every UI language. `locale` is kept for callers. */
export function filterMembers<T extends { title: string; slug: string }>(members: readonly T[], query: string, _locale = 'tr'): T[] {
  const q = foldName(query.trim());
  if (!q) return [...members];
  return members.filter((m) => foldName(m.title).includes(q) || foldName(m.slug).includes(q));
}

/** One row of the window's left column. `ekip` is the drawer's own data (the row's mark). */
export interface WindowMember {
  slug: string;
  title: string;
  role: string;
  hasPhoto: boolean;
  global: boolean;
  readOnly: boolean;
  ekip: EkipMember | null;
  /** The row's second line (Decision 7): its last reply here, else its newest job line, else its role. */
  line: string;
  /** When it last said or did something here (ISO), for the row's time; null before anything. */
  at: string | null;
}

/** The row's second line (plan ekip-penceresi-v2, Decision 7): the member's last reply line in
 *  this place (server-backed, so it survives an app restart), else its newest job headline, else
 *  its role. Whitespace is collapsed: the row is one line. */
export function rowLine(lastLine: string | null | undefined, headline: string | null | undefined, role: string): string {
  for (const s of [lastLine, headline, role]) {
    const one = (s ?? '').replace(/\s+/g, ' ').trim();
    if (one) return one;
  }
  return '';
}

export interface WindowGroups {
  project: WindowMember[];
  global: WindowMember[];
}

/**
 * The two groups (Decision 3): the project's members, then the Global team. Order is
 * `buildEkip`'s (the drawer's, so the list's marks add up to the Team row's mark); a member the
 * summary does not know yet (just made) follows in the roster's order.
 */
export function windowGroups(ekip: readonly EkipMember[] | null | undefined, roster: readonly TeamRow[]): WindowGroups {
  const bySlug = new Map(roster.map((r) => [r.slug, r] as const));
  const seen = new Set<string>();
  const out: WindowMember[] = [];
  const add = (slug: string, e: EkipMember | null) => {
    const r = bySlug.get(slug);
    if (!r || seen.has(slug)) return;
    seen.add(slug);
    const ms = e?.lastAt ?? 0;
    const at = ms > 0 ? new Date(ms).toISOString() : r.lastAt;
    out.push({
      slug, title: r.title, role: r.role, hasPhoto: r.hasPhoto, global: r.global, readOnly: r.readOnly, ekip: e,
      line: rowLine(e?.lastLine, r.preview, r.role), at,
    });
  };
  for (const e of ekip ?? []) add(e.slug, e);
  for (const r of roster) add(r.slug, null);
  return { project: out.filter((m) => !m.global), global: out.filter((m) => m.global) };
}

export function filterGroups(groups: WindowGroups, query: string, locale = 'tr'): WindowGroups {
  return { project: filterMembers(groups.project, query, locale), global: filterMembers(groups.global, query, locale) };
}

/** A teammate's members (made on another Mac: read-only here), the ones the list can hide. */
export function teammateCount(groups: WindowGroups): number {
  return [...groups.project, ...groups.global].filter((m) => m.readOnly).length;
}

/** The list with the teammates' members left out, when the owner chose that. View only. */
export function withoutTeammates(groups: WindowGroups, hide: boolean): WindowGroups {
  if (!hide) return groups;
  return { project: groups.project.filter((m) => !m.readOnly), global: groups.global.filter((m) => !m.readOnly) };
}

/** The member page's sections, in order (Decision 4). `approval` only when something waits. */
export const SECTION_ORDER = [
  'approval', 'instructions', 'soul', 'model', 'routines', 'learned', 'place', 'telegram', 'permissions', 'learning', 'files', 'delete',
] as const;
export type PageSection = typeof SECTION_ORDER[number];

/** The sections a member page draws: no approval card without a pending item; a global member
 *  has no place to edit (it reports to the owner everywhere); a read-only member has no delete
 *  and no Telegram of its own here. */
export function pageSections(o: { pending: number; global: boolean; readOnly: boolean }): PageSection[] {
  return SECTION_ORDER.filter((s) => {
    if (s === 'approval') return o.pending > 0 && !o.readOnly;
    if (s === 'place') return !o.global && !o.readOnly;
    if (s === 'telegram') return !o.readOnly;
    if (s === 'delete') return !o.readOnly;
    return true;
  });
}

/**
 * The member panel's Profile sections, in order (plan ekip-penceresi-v2 C3): today's page
 * sections without `routines` (the Routines tab holds them) and `learned` (Overview holds it).
 * In the Global team's general chat (`place: 'global'`) the project-bound sections (Telegram,
 * permissions, place) are not drawn: Profile ends with one line saying where they are set.
 */
export type ProfileSection = Exclude<PageSection, 'routines' | 'learned'> | 'projectLine';
export function profileSections(o: { pending: number; global: boolean; readOnly: boolean; place: 'project' | 'global' }): ProfileSection[] {
  const out: ProfileSection[] = [];
  for (const s of pageSections(o)) {
    if (s === 'routines' || s === 'learned') continue;
    if (o.place === 'global' && (s === 'telegram' || s === 'permissions' || s === 'place')) continue;
    if (o.place === 'global' && s === 'delete') out.push('projectLine');
    out.push(s);
  }
  if (o.place === 'global' && !out.includes('projectLine')) out.push('projectLine');
  return out;
}

/** Instructions fold at this many SOURCE lines (Decision 3: "Show all · N lines" is then true). */
export const FOLD_LINES = 12;

/** A text folded at `at` source lines: what shows, how many lines it has, and whether it folds.
 *  A fence cut open by the fold is closed, so the shown part never swallows the page. */
export function foldText(text: string, at = FOLD_LINES): { shown: string; lines: number; folded: boolean } {
  const all = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  if (all.length <= at) return { shown: all.join('\n'), lines: all.length, folded: false };
  const head = all.slice(0, at);
  const fences = head.filter((l) => /^\s*```/.test(l)).length;
  return { shown: head.join('\n') + (fences % 2 === 1 ? '\n```' : ''), lines: all.length, folded: true };
}

// ── The Team window as list + chat (plan ekip-penceresi-v2, C1/C2) ──────────────────────────────

/** The list column's width nobody has dragged (Decision 6). */
export const TEAM_LIST_W = 264;
/** The dragged width's range while names show (uye-listesi-daralt). */
export const TEAM_LIST_MIN = 220;
export const TEAM_LIST_MAX = 420;
/** Photos only (Telegram's folded chat list): the faces column. The server stores any width in
 *  [TEAM_LIST_COMPACT_W, TEAM_LIST_MAX] (`teamListWidth`, launcher-ui.json). */
export const TEAM_LIST_COMPACT_W = 72;
/** A drag released left of this folds the list to photos; between it and the minimum the list
 *  holds at the minimum. */
export const TEAM_LIST_SNAP = 160;
/** One arrow press on the focused edge. */
export const TEAM_LIST_STEP = 16;

/** Does a list this wide fit beside the stage (Decision 6)? Else the list and the chat take turns. */
export function teamListFits(contentWidth: number, listWidth = TEAM_LIST_W): boolean {
  return Math.round(contentWidth) - listWidth >= PAGE.SWITCH_PX;
}

/** The stored width as the list draws it: unset = the default, under the snap = photos only,
 *  else held in [min, max]. */
export function teamListWidthOf(stored: number | null | undefined): number {
  if (typeof stored !== 'number' || !Number.isFinite(stored)) return TEAM_LIST_W;
  if (stored < TEAM_LIST_SNAP) return TEAM_LIST_COMPACT_W;
  return Math.round(Math.min(TEAM_LIST_MAX, Math.max(TEAM_LIST_MIN, stored)));
}

/** Where a drag (or a key press) puts the edge: `x` px from the list's left. */
export function teamListDragWidth(x: number): number {
  return teamListWidthOf(Math.max(0, x));
}

/** One arrow press from `width` (dir -1 = narrower): stepping under the minimum folds the list,
 *  stepping out of the fold opens it at the minimum. */
export function teamListStep(width: number, dir: -1 | 1): number {
  if (width <= TEAM_LIST_COMPACT_W) return dir > 0 ? TEAM_LIST_MIN : TEAM_LIST_COMPACT_W;
  const next = width + dir * TEAM_LIST_STEP;
  return next < TEAM_LIST_MIN ? TEAM_LIST_COMPACT_W : Math.min(TEAM_LIST_MAX, next);
}

/** The list as it lays out in `contentWidth`: the chosen width, narrowed (never under the
 *  minimum) so the stage keeps its two-column width; photos only stay photos. `fits` false =
 *  the list and the chat take turns (the phone's drawer), whatever the chosen width. */
export function teamListLayout(contentWidth: number, stored: number | null | undefined): { width: number; compact: boolean; fits: boolean } {
  const chosen = teamListWidthOf(stored);
  const compact = chosen === TEAM_LIST_COMPACT_W;
  const width = compact ? chosen : Math.max(TEAM_LIST_MIN, Math.min(chosen, Math.round(contentWidth) - PAGE.SWITCH_PX));
  return { width, compact, fits: teamListFits(contentWidth, width) };
}

/** What the window's right side holds (C2): the member's real stage by default, else a page. */
export type TeamSlot =
  | { kind: 'stage'; slug: string }
  | { kind: 'new'; global: boolean; whiteboard?: string }
  | { kind: 'org' }
  | { kind: 'global' }
  | { kind: 'unknown'; slug: string }
  | { kind: 'empty' };

/** Where a request lands (C2's table): the slot, the panel tab to open (with the section to
 *  scroll in), and the edit to start through the gate. */
export interface TeamLanding {
  slot: TeamSlot;
  panel?: { tab: 'overview' | 'routines' | 'profile'; section?: string };
  edit: DraftTarget | null;
}

/** The member last talked to here (Decision 8), per project. */
export function lastTeamKey(vault: string): string {
  return `dc.team.last.${vault}`;
}

/**
 * Where a bare Team open lands (Decision 8): the member last talked to here, else the first one
 * waiting on him, else the first member (project members first), else none (the empty state).
 */
export function landingSlug(members: readonly WindowMember[], last: string | null): string | null {
  if (last && members.some((m) => m.slug === last)) return last;
  const waiting = members.find((m) => !!m.ekip && (m.ekip.asking || m.ekip.approval || (m.ekip.waiting ?? 0) > 0));
  if (waiting) return waiting.slug;
  return (members.find((m) => !m.global) ?? members[0])?.slug ?? null;
}

/**
 * The ONE landing function every Team request goes through (C2): `requestManageMembers`, a
 * queued open, the list's own menu. Null until the roster is read (except create and global,
 * which need no roster).
 */
export function landTeamRequest(detail: ManageMembersDetail, members: readonly WindowMember[] | null, last: string | null): TeamLanding | null {
  if (detail.create) {
    return { slot: { kind: 'new', global: detail.global === true, ...(detail.whiteboard ? { whiteboard: detail.whiteboard } : {}) }, edit: { slug: 'new', section: 'new' } };
  }
  if (detail.section === 'global') return { slot: { kind: 'global' }, edit: null };
  if (members === null) return null;
  if (!detail.slug) {
    const slug = landingSlug(members, last);
    return { slot: slug ? { kind: 'stage', slug } : { kind: 'empty' }, edit: null };
  }
  const slug = detail.slug;
  const member = members.find((m) => m.slug === slug);
  if (!member) return { slot: { kind: 'unknown', slug }, edit: null };
  const slot: TeamSlot = { kind: 'stage', slug };
  if (detail.section === 'work') return { slot, panel: { tab: 'overview' }, edit: null };
  if (member.readOnly) {
    return detail.section ? { slot, panel: { tab: detail.section === 'routines' ? 'routines' : 'profile', section: detail.section }, edit: null } : { slot, edit: null };
  }
  if (detail.section === 'instructions' || detail.section === 'model') {
    return { slot, panel: { tab: 'profile', section: detail.section }, edit: { slug, section: detail.section } };
  }
  if (detail.section === 'routines') {
    const routine = detail.routine ?? (detail.newRoutine ? 'new' : undefined);
    return { slot, panel: { tab: 'routines', section: 'routines' }, edit: routine ? { slug, section: 'routines', routine } : null };
  }
  return { slot, edit: null };
}

/** The kept entry differs from what it started from: there is something to lose. */
export function draftDirty(entry: DraftEntry | null): boolean {
  if (!entry) return false;
  const keys = new Set([...Object.keys(entry.draft), ...Object.keys(entry.original)]);
  for (const k of keys) {
    const a = entry.draft[k];
    const b = entry.original[k];
    if ((typeof a === 'string' ? a.trim() : a) !== (typeof b === 'string' ? b.trim() : b)) return true;
  }
  return entry.whenTouched === true;
}

/**
 * The edit gate's next step (Decision 5c), from the store's answer: start fresh, bring the kept
 * form back, or land on the kept draft and ask before anything replaces it.
 */
export type StartStep = { do: 'start' } | { do: 'resume' } | { do: 'ask'; kept: DraftTarget };

export function startStep(answer: BeginAnswer, kept: DraftEntry | null): StartStep {
  if (answer === 'free') return { do: 'start' };
  if (answer === 'same') return { do: 'resume' };
  // A kept entry with nothing typed yet is no draft to keep: it gives way (Discard is implied).
  if (!draftDirty(kept)) return { do: 'start' };
  return { do: 'ask', kept: kept!.target };
}

/** A kept draft's member keeps an "Unsaved" mark in the list. */
export function unsavedSlug(kept: DraftEntry | null): string | null {
  return kept && draftDirty(kept) && kept.target.slug !== 'new' ? kept.target.slug : null;
}

/** The fields of an identity form each section edits (Save patches only these). */
export const SECTION_FIELDS: Record<Exclude<DraftSection, 'routines' | 'new'>, readonly string[]> = {
  head: ['title'],
  instructions: ['prompt'],
  soul: ['soul'],
  model: ['tool', 'model', 'effort', 'account', 'autonomy'],
  permissions: ['whiteboard', 'boardOnly'],
};

/** Only the section's fields, out of a whole form. */
export function sectionFields(section: keyof typeof SECTION_FIELDS, form: Record<string, unknown>): DraftFields {
  const out: DraftFields = {};
  for (const k of SECTION_FIELDS[section]) {
    const v = form[k];
    if (typeof v === 'string' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/** "Changed since you opened it": the fresh read at Save differs from the kept original. */
export function changedSince(original: DraftFields, fresh: DraftFields): boolean {
  for (const k of Object.keys(original)) {
    const a = original[k];
    const b = fresh[k];
    if ((typeof a === 'string' ? a.trim() : a) !== (typeof b === 'string' ? (b as string).trim() : b)) return true;
  }
  return false;
}

/** The server's delete dry-run (`POST /agents/:slug/delete {withRoutines, dryRun}`). */
export interface DeletePlan {
  slug: string;
  title: string;
  global: boolean;
  routines: Array<{ project: string; slug: string; title: string }>;
  blockers: string[];
}

export interface DeleteLines {
  title: string;
  /** The blocker line with its way out: the dialog's only line, and no Delete button. */
  blocker: string | null;
  goes: string[];
  stays: string[];
  instead: string;
  confirm: string;
}

/** The dialog's words from the server's plan (Decision 8). */
export function deleteLines(plan: DeletePlan, t: (k: string) => string): DeleteLines {
  const name = plan.title;
  const fill = (k: string) => t(k).replace('{name}', name);
  const title = fill('aiteam.window.delete.title');
  if (plan.blockers.length) {
    const key = plan.blockers.includes('read_only') ? 'aiteam.window.delete.blockedReadOnly' : 'aiteam.window.delete.blockedWorking';
    return { title, blocker: fill(key), goes: [], stays: [], instead: '', confirm: '' };
  }
  const goes = [fill('aiteam.window.delete.goesSelf')];
  if (plan.routines.length) {
    const names = plan.global ? plan.routines.map((r) => `${r.title} (${r.project})`).join(', ') : plan.routines.map((r) => r.title).join(', ');
    goes.push(t('aiteam.window.delete.goesRoutines').replace('{n}', String(plan.routines.length)).replace('{names}', () => names));
  }
  goes.push(t('aiteam.window.delete.goesApprovals'));
  if (plan.global) goes.push(t('aiteam.window.delete.goesEveryProject'));
  return {
    title,
    blocker: null,
    goes,
    stays: [t('aiteam.window.delete.stays')],
    instead: fill('aiteam.window.delete.instead'),
    confirm: fill('aiteam.window.delete.confirm'),
  };
}

/** Who is selected after a delete: the next member in its group, else the one before, else none. */
export function nextAfterDelete(group: readonly { slug: string }[], deleted: string): string | null {
  const at = group.findIndex((m) => m.slug === deleted);
  if (at < 0) return group[0]?.slug ?? null;
  return group[at + 1]?.slug ?? group[at - 1]?.slug ?? null;
}

/** One line of "what approving grants" (Decision 7). `added` marks a widening grant. */
export interface GrantLine { key: string; value: string; added?: boolean }

/**
 * What approving grants, from the SAME fresh read Approve sends: the review's `field: value`
 * lines, in the owner's words. Unknown fields are left to "Show everything it gets".
 */
export function grantLines(fields: ReadonlyMap<string, string>, changed: readonly string[] | null, t: (k: string) => string): GrantLine[] {
  const out: GrantLine[] = [];
  const said = (k: string, fallback: string) => { const v = t(k); return v === k ? fallback : v; };
  const pick: Array<[string, string]> = [
    ['scope', 'aiteam.window.grant.scope'],
    ['tool', 'aiteam.window.grant.tool'],
    ['model', 'aiteam.window.grant.model'],
    ['autonomy', 'aiteam.window.grant.autonomy'],
    ['boardOnly', 'aiteam.window.grant.boardOnly'],
    ['schedule', 'aiteam.window.grant.schedule'],
    ['slots', 'aiteam.window.grant.schedule'],
  ];
  const seen = new Set<string>();
  for (const [field, key] of pick) {
    const v = fields.get(field);
    if (v === undefined || v === '' || v === '(none)' || seen.has(key)) continue;
    seen.add(key);
    out.push({ key: said(key, field), value: v.split('\n')[0], ...(changed?.includes(field) ? { added: true } : {}) });
  }
  return out;
}

/** The instructions an approval quotes: the review's prompt (or job) field, whole. */
export function grantInstructions(fields: ReadonlyMap<string, string>): string {
  return fields.get('prompt') ?? fields.get('job') ?? '';
}

/** The shown place `Shell` reports (C10): page, chat open, the item on the page. */
export interface ShownPlace { page: string; chatOpen: boolean; item: string | null }

export function placeKey(p: ShownPlace): string {
  return `${p.page}|${p.chatOpen ? 1 : 0}|${p.item ?? ''}`;
}

/** Does this bus event close the window (C10, input 2)? A landing drawer intent does; a
 *  rename, a close or a move of a chat window does not. Page intents and History picks travel
 *  on their own events, which always close it. */
export function intentCloses(intent: DrawerIntent | null | undefined): boolean {
  if (!intent) return false;
  // The list's own member press (plan ekip-penceresi-v2, C2): its chat opens beside the list.
  if (intent.kind === 'member' && intent.from === 'team-list') return false;
  return intent.kind !== 'rename-window' && intent.kind !== 'close-window' && intent.kind !== 'move-window' && intent.kind !== 'close-chat';
}

/** "5 min ago" for the kept line. */
export function agoWords(at: number, now: number, t: (k: string) => string): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return t('aiteam.window.ago.now');
  const m = Math.round(s / 60);
  if (m < 60) return t('aiteam.window.ago.min').replace('{n}', String(m));
  const h = Math.round(m / 60);
  if (h < 24) return t('aiteam.window.ago.hour').replace('{n}', String(h));
  return t('aiteam.window.ago.day').replace('{n}', String(Math.round(h / 24)));
}

/** The section names the leave question and the kept line use. */
export function sectionWord(target: DraftTarget, t: (k: string) => string): string {
  return t(`aiteam.window.sectionName.${target.section}`);
}

/** Esc inside an open picker, a menu, an expanded trigger or a field with its own Esc is
 *  that layer's, never the window's (Decision 5a); so is every Esc while a modal dialog stands
 *  over the window (the delete dialog, an in-app confirm): the dialog on top owns the keyboard.
 *  Pure over the target's facts. */
export function escBelongsToLayer(facts: { inPopover: boolean; expandedTrigger: boolean; ownEscField: boolean; defaultPrevented: boolean; modalAbove?: boolean }): boolean {
  return facts.defaultPrevented || facts.inPopover || facts.expandedTrigger || facts.ownEscField || facts.modalAbove === true;
}

/** Is a modal dialog (aria-modal) standing over `root`? One in a hidden or inert project, or one
 *  the window itself sits inside (opened from a sheet), is not over it. */
export function hasModalOpen(
  doc: { querySelectorAll(sel: string): ArrayLike<Pick<Element, 'closest' | 'contains'>> },
  root: Node | null = null,
): boolean {
  return Array.from(doc.querySelectorAll('[aria-modal="true"]'))
    .some((m) => !m.closest('[hidden], [inert]') && !(root && m.contains(root)));
}

/** Where a new member goes: a kept "Every project" draft opened where that choice is not offered
 *  goes to this project, and says so (`narrowed`), never silently. */
export function newMemberScope(draftScope: unknown, canChoose: boolean): { scope: 'project' | 'global'; narrowed: boolean } {
  if (draftScope !== 'global') return { scope: 'project', narrowed: false };
  return canChoose ? { scope: 'global', narrowed: false } : { scope: 'project', narrowed: true };
}

/** Fields of a kept draft that are the form's bookkeeping, never his text. */
const KEPT_INTERNAL = new Set(['scope', 'start', 'whiteboard']);

/** A kept draft as text he can read and copy: his words, and a routine's times in words (never
 *  the editor's row data). */
export function keptDraftText(draft: DraftFields): string {
  const out: string[] = [];
  for (const [k, v] of Object.entries(draft)) {
    if (KEPT_INTERNAL.has(k)) continue;
    if (k === 'rows') {
      let rows: SlotRow[] = [];
      try { const parsed = JSON.parse(String(v ?? '[]')); if (Array.isArray(parsed)) rows = parsed as SlotRow[]; } catch { /* unreadable rows: no line */ }
      if (rows.length) out.push(rowsWords(rows));
      continue;
    }
    if (typeof v === 'string' && v.trim()) out.push(v);
  }
  return out.join('\n\n');
}

/** Why the kept draft's target can no longer be written (Decision 5, review r1): the member went,
 *  became read-only, or the routine it edits went. Each gets the same treatment: the text stays
 *  readable and copyable, Discard stays, Save is gone. Null = writable (or not this member's draft).
 *  `routines: null` = the routine list has not loaded: never call a routine gone on an unread list. */
export type KeptBlock = 'removed' | 'readOnly' | 'routineGone';
export function keptUnwritable(
  kept: Pick<DraftEntry, 'target'> | null,
  slug: string,
  member: { readOnly: boolean; routines: readonly string[] | null } | null,
): KeptBlock | null {
  if (!kept || kept.target.slug !== slug || slug === 'new') return null;
  if (!member) return 'removed';
  if (member.readOnly) return 'readOnly';
  const r = kept.target.routine;
  if (kept.target.section === 'routines' && r && r !== 'new' && member.routines && !member.routines.includes(r)) return 'routineGone';
  return null;
}
