import type { LiveChatWire, LiveChatsWire, SuperChatWire } from '../handsfree/macContract';
import { foldCase, openRows, queryTokens, superRowFor, type OpenRow } from './phoneList';
import type { StackTab } from './phoneStack';
import { superAgentName } from '../../lib/agentName';
import { messageLine } from '../../../../src/lib/message-preview.js';

/**
 * Every chat row over the chosen projects, for a device shell's drawer and the phone's chat
 * screen (swipe, waiting toast, the drawer toggle's count). Pure: every rule here is tested without
 * React (phone-home.test.ts, device-shell.test.ts).
 *
 * - The project the phone is in contributes its open tabs and the Mac's running chats, each once.
 * - Every other chosen project contributes the Mac's running chats (from the one `live-chats`
 *   answer, which already spans the chosen projects) and the tabs this window has mounted there.
 * - A handed-over project also contributes its ONE Super row (`superRowFor`): the Super Agent and
 *   the owner's chats live side by side. A tab holding the Super's conversation or one of its
 *   children's is the Super's, never one of the owner's rows.
 *
 * Past chats are not rows: History lists them.
 */

export const HOME_SECTIONS = ['waiting', 'working', 'idle'] as const;
export type HomeSection = typeof HOME_SECTIONS[number];

export type HomeRow =
  | { key: string; vault: string; section: HomeSection; title: string; line: string; updatedAt: number | null; kind: 'open'; row: OpenRow }
  | { key: string; vault: string; section: HomeSection; title: string; line: string; updatedAt: number | null; kind: 'super'; row: SuperChatWire };

const sectionOf = (dot: string): HomeSection => (dot === 'asking' ? 'waiting' : dot === 'working' || dot === 'starting' ? 'working' : 'idle');
const liveSection = (state: LiveChatWire['state']): HomeSection => (state === 'asking' ? 'waiting' : state === 'working' ? 'working' : 'idle');

export interface HomeInput {
  /** The project this phone is in, and its open tabs. */
  vault: string;
  tabs: readonly StackTab[];
  /** Other projects this window has mounted, and their open tabs (the new shell's drawer). */
  otherTabs?: Readonly<Record<string, readonly StackTab[] | undefined>>;
  /** The chosen projects, in their order. */
  projects: readonly string[];
  live: LiveChatsWire | undefined;
  /** A conversation that is a Super's (an AI Team member's, or one this phone opened as a Super
   *  mirror): a tab holding it is that Super's chat, never one of the owner's rows. Main's own
   *  Super is known from its row; a member's chat is its member row. */
  superHeld?: (conversationId: string) => boolean;
}

/**
 * The conversation a row opens, as `vault<TAB>conversationId`, so the phone can read its tail into
 * the kept store before the tap (super/superKept.ts `prefetchMemberTails`); '' when there is none
 * to read ahead: a Codex or Antigravity chat (its history read names its tool; the tap reads it).
 */
export function chatTailOf(r: HomeRow): string {
  if (r.kind === 'super') return r.row.tool || !r.row.conversationId ? '' : `${r.vault}\t${r.row.conversationId}`;
  const o = r.row;
  if (o.kind === 'mac') return o.chat.tool || !o.chat.conversationId ? '' : `${r.vault}\t${o.chat.conversationId}`;
  const id = o.cids?.[0];
  return id ? `${r.vault}\t${id}` : '';
}

/** Every row of every chosen project, in section order (waiting → working → idle);
 *  within a section the active project's rows first, then each project in its order. */
export function homeRows(i: HomeInput): HomeRow[] {
  const chats = i.live?.chats ?? [];
  const draining = i.live?.draining ?? [];
  const rows: HomeRow[] = [];
  const order = [i.vault, ...i.projects.filter((p) => p !== i.vault)];
  for (const vault of order) {
    const superRow = superRowFor(i.live, vault);
    if (superRow) {
      rows.push({
        key: `super:${vault}`, vault, kind: 'super', row: superRow, title: '', line: superRow.lastLine ?? '',
        // The server's row state (its chat's own, raised by the record's facts, phone-mirror.ts
        // `superRowState`): a question waits on him even while the Mac runs no Super chat.
        section: liveSection(superRow.state), updatedAt: superRow.updatedAt,
      });
    }
    // Every conversation the Super owns, live or ended (`childIds`: the record's children and its
    // pruned `formerChildren`, minus an adopted chat it ended, which is the owner's again). The
    // same set the Mac's chat window hides (`superOwnedIds`) and the phone's History reads, so a
    // child that finished never comes back as one of the owner's rows (owner 2026-12-08).
    const theirs = new Set(superRow ? [superRow.conversationId, ...(superRow.runningIds ?? []), ...(superRow.childIds ?? [])] : []);
    const isSuper = (id: string | undefined) => !!id && (theirs.has(id) || !!i.superHeld?.(id));
    const held = (t: StackTab) => isSuper(t.claudeId) || isSuper(t.altClaudeId);
    const tabs = (vault === i.vault ? i.tabs : (i.otherTabs?.[vault] ?? [])).filter((t) => !held(t));
    const live = theirs.size ? chats.filter((c) => c.vault !== vault || !theirs.has(c.conversationId)) : chats;
    for (const r of openRows({ tabs, live, draining, vault })) {
      rows.push({
        key: `${vault}:${r.key}`, vault, kind: 'open', row: r, title: r.title ?? '',
        line: r.kind === 'mac' ? r.lastLine : '', section: sectionOf(r.dot),
        updatedAt: r.kind === 'mac' ? r.chat.updatedAt : null,
      });
    }
  }
  // Stable: within a section the projects keep their order and each project its own.
  return rows.sort((a, b) => HOME_SECTIONS.indexOf(a.section) - HOME_SECTIONS.indexOf(b.section));
}

/**
 * The home row a notification about `conversationId` lands on (owner 2026-12-11: a tap opened a
 * duplicate session instead of the chat it was about). A tap lands EXACTLY like a tap on that
 * row of the list, never a path of its own:
 *   • the Super's own conversation, or any of its children (a child's permission is allowed or
 *     denied in the Super's chat) → that project's Super row (its mirror, never a resumed fork);
 *   • a tab here holding it (live or roster id) → that tab;
 *   • a chat the Mac runs → its row (adopted, as the list does).
 * Null when no row holds it (an ended chat the Mac no longer runs). Matched case-blind. Pure.
 */
export function linkedHomeRow(rows: readonly HomeRow[], vault: string, conversationId: string): HomeRow | null {
  const want = conversationId.toLowerCase();
  const same = (id: string | null | undefined) => !!id && id.toLowerCase() === want;
  for (const r of rows) {
    if (r.vault !== vault) continue;
    if (r.kind === 'super') {
      const s = r.row;
      if (same(s.conversationId) || (s.runningIds ?? []).some(same) || (s.childIds ?? []).some(same)) return r;
    } else if (r.row.kind === 'tab') {
      if ((r.row.cids ?? []).some(same)) return r;
    } else if (same(r.row.chat.conversationId)) return r;
  }
  return null;
}

/** The OPEN rows a swipe moves through, in the list's order across projects. A stopped chat starts
 *  on the Mac when it opens, so only a tap opens it, never a swipe past it. */
export function swipeRows(rows: readonly HomeRow[]): HomeRow[] {
  return rows.filter((r) => !(r.kind === 'super' ? !r.row.live : r.row.kind === 'mac' && r.row.chat.stopped));
}

/**
 * The open chat next to `currentKey` in the list's order: `1` the next (a swipe left), `-1` the
 * previous (a swipe right). Null at either end, or when the current chat is not in the list.
 */
export function swipeTarget(rows: readonly HomeRow[], currentKey: string | null, dir: 1 | -1): HomeRow | null {
  const open = swipeRows(rows);
  const at = open.findIndex((r) => r.key === currentKey);
  if (at < 0) return null;
  return open[at + dir] ?? null;
}

/**
 * The one-line toast: the newest chat that STARTED waiting since the last look (`seen`: the keys
 * that were waiting then), never the one on screen. Null when none did.
 */
export function newlyWaiting(rows: readonly HomeRow[], seen: ReadonlySet<string>, currentKey: string | null): HomeRow | null {
  const fresh = rows.filter((r) => r.section === 'waiting' && r.key !== currentKey && !seen.has(r.key));
  return fresh.length ? fresh[fresh.length - 1] : null;
}

// ─── The phone's liquid-glass list (plan pwa-liquid-glass C2, D6, D7, D11) ─────────────────────

/** An AI Team member's chat on the phone list (`live-chats` `members`, `SuperMemberSummary`).
 *  Phone-only: `HomeRow` and its other consumers never see it. Opens with the `member` intent. */
export interface MemberRow {
  kind: 'member';
  key: string;
  vault: string;
  slug: string;
  name: string;
  line: string;
  updatedAt: number | null;
  unread: number;
  state: 'asking' | 'working' | 'idle';
  section: HomeSection;
  /** Its profile photo's stamp; absent = it has none. */
  photo?: number;
  /** Never talked to, but its routine ran: how that run ended (its time is the row's). */
  lastRun?: 'finished' | 'failed';
}

export type PhoneRow = HomeRow | MemberRow;

/** One member as the phone reads it: the wire's summary, plus its name when the roster gave one. */
export interface PhoneMemberInput {
  slug: string;
  title?: string;
  asking?: boolean;
  approval?: boolean;
  unread?: number;
  ownerWorking?: number;
  superOnly?: boolean;
  enabled?: boolean;
  lastAt?: number;
  lastLine?: string;
  lastRun?: { at: number; ok: boolean };
  photo?: number;
}

const memberState = (m: PhoneMemberInput): MemberRow['state'] =>
  (m.asking || m.approval ? 'asking' : (m.ownerWorking ?? 0) > 0 ? 'working' : 'idle');

/** A member's display name: the roster's title, else its slug with the dashes as spaces. */
export function memberName(m: Pick<PhoneMemberInput, 'slug' | 'title'>): string {
  const t = m.title?.trim();
  if (t) return t;
  const s = m.slug.replace(/-+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : m.slug;
}

/** The time a row sorts by (null: no time anywhere). */
export function rowTime(r: PhoneRow): number | null {
  return typeof r.updatedAt === 'number' && r.updatedAt > 0 ? r.updatedAt : null;
}

/**
 * The All list (D6): every row of every chosen project plus each project's members, newest
 * activity first. A tab row that holds a chat the Mac runs takes that chat's time and last line
 * (the `there` match of `openRows`), one the Mac does not run its transcript's (`live.tails`); a
 * Super row keeps its wire time; a member row its `lastAt` and last line, or its routine's last run. A row with no time anywhere sorts after every dated row, in its old order.
 * A disabled member is no chat; nor is one whose only work is the Super's and who never worked.
 */
export function activityRows(
  rows: readonly HomeRow[],
  live: Pick<LiveChatsWire, 'chats' | 'tails'> | undefined,
  members: ReadonlyArray<{ vault: string; members: readonly PhoneMemberInput[] }> = [],
): PhoneRow[] {
  const chats = live?.chats ?? [];
  const out: PhoneRow[] = rows.map((r) => {
    if (r.kind !== 'open' || r.row.kind !== 'tab' || !r.row.cids?.length) return r;
    const cids = r.row.cids;
    const there = chats.find((c) => cids.includes(c.conversationId));
    if (!there) {
      const tail = cids.map((id) => live?.tails?.[id]).find((x) => x?.lastLine || x?.updatedAt);
      return tail ? { ...r, updatedAt: tail.updatedAt ?? r.updatedAt, line: tail.lastLine ?? r.line } : r;
    }
    // An untitled tab (just opened on the Mac's running chat) says the chat's own title.
    const title = r.title.trim() || there.title?.trim() || r.title;
    return { ...r, title, updatedAt: there.updatedAt ?? r.updatedAt, line: there.lastLine ?? r.line };
  });
  for (const { vault, members: list } of members) {
    for (const m of list) {
      if (m.enabled === false) continue;
      if (m.superOnly && !(m.lastAt && m.lastAt > 0) && !m.asking && !m.approval) continue;
      const state = memberState(m);
      const ran = !m.lastLine && m.lastRun && m.lastRun.at > 0 ? m.lastRun : null;
      out.push({
        kind: 'member', key: `member:${vault}:${m.slug}`, vault, slug: m.slug, name: memberName(m),
        line: m.lastLine ?? '', updatedAt: ran ? ran.at : m.lastAt && m.lastAt > 0 ? m.lastAt : null,
        unread: Math.max(0, m.unread ?? 0), state,
        section: state === 'asking' ? 'waiting' : state === 'working' ? 'working' : 'idle',
        ...(typeof m.photo === 'number' ? { photo: m.photo } : {}),
        ...(ran ? { lastRun: ran.ok ? 'finished' as const : 'failed' as const } : {}),
      });
    }
  }
  const indexed = out.map((r, i) => ({ r, i, t: rowTime(r) }));
  indexed.sort((a, b) => {
    if (a.t !== null && b.t !== null) return b.t - a.t || a.i - b.i;
    if (a.t !== null) return -1;
    if (b.t !== null) return 1;
    return a.i - b.i;
  });
  return indexed.map((x) => x.r);
}

/** The rows of one project tab (D8), or every row for `null` (All). */
export function rowsOf(rows: readonly PhoneRow[], vault: string | null): PhoneRow[] {
  return vault === null ? [...rows] : rows.filter((r) => r.vault === vault);
}

/** Each project's chats waiting on the owner (D7): a chip draws its count, zero draws nothing. */
export function projectWaiting(rows: readonly PhoneRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) if (r.section === 'waiting') out[r.vault] = (out[r.vault] ?? 0) + 1;
  return out;
}

/**
 * A phone row's end mark (2026-12-11): what it waits on, whether it works, how many replies he has
 * not read. The SAME facts the Mac's side menu draws (`drawerModel` `RowMark`): the Super's from
 * the server's row facts and read line, a member's from its summary, a tab's from its `attention`
 * flag (the drawer's `flagged`). One rule, so the two lists never disagree. Pure.
 */
export function phoneRowMark(r: PhoneRow): { state: 'asking' | 'working' | 'idle'; unread: number } {
  const state = r.section === 'waiting' ? 'asking' : r.section === 'working' ? 'working' : 'idle';
  const unread = r.kind === 'member' ? r.unread
    : r.kind === 'super' ? Math.max(0, r.row.unread ?? 0)
      : r.row.kind === 'tab' && r.row.attention ? 1 : 0;
  return { state, unread };
}

/**
 * What a row with no words says instead (2026-12-23: never a name alone): its routine's last run,
 * else that nothing was said yet. Null when it has a line, when its state word already speaks, or
 * when the Mac did not say so: an older server (no `tails`) knows no line of a restored chat, and a
 * tab with neither a running chat nor a tail is one the Mac would not read out.
 */
export function phoneRowNote(r: PhoneRow, live: Partial<Pick<LiveChatsWire, 'chats' | 'tails'>> | undefined): 'run-finished' | 'run-failed' | 'none' | null {
  if (r.line.trim() || r.section !== 'idle') return null;
  if (r.kind === 'member') return r.lastRun === 'finished' ? 'run-finished' : r.lastRun === 'failed' ? 'run-failed' : 'none';
  const cids = r.kind === 'open' && r.row.kind === 'tab' ? r.row.cids ?? [] : null;
  if (cids && !cids.length) return 'none';
  if (!live?.tails) return null;
  if (cids && !cids.some((id) => live.tails?.[id] || live.chats?.some((c) => c.conversationId === id))) return null;
  return 'none';
}

/** The title a phone row shows: a project's main agent is the project (`lib/agentName.ts`). */
export function phoneRowTitle(r: PhoneRow, untitled = 'New chat'): string {
  if (r.kind === 'member') return r.name;
  if (r.kind === 'super') return superAgentName(r.vault);
  return messageLine(r.title, 200) || untitled;
}

/** The rows whose title, last line or project hold every word of `q` (D11), in their order. */
export function searchRows(rows: readonly PhoneRow[], q: string): PhoneRow[] {
  const words = queryTokens(q);
  if (!words.length) return [...rows];
  return rows.filter((r) => {
    const hay = foldCase(`${phoneRowTitle(r)} ${r.line} ${r.vault}`);
    return words.every((w) => hay.includes(w));
  });
}
