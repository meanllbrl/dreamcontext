import { useSyncExternalStore } from 'react';

/**
 * Which tab of a member's panel is open (owner 26 Nov, direction A: "Profil sekmeleri"; plan
 * ekip-penceresi-v2 C3: tab 4 is Profile, the member's settings): Overview, Tasks, Routines,
 * Learned (what it follows because of him or the Super, plan uye-profil A), Profile. One store per app session, keyed by the member (`memberKey`), so a presentation, a tab
 * change on the left or a remount never sends him back to Overview; a link inside one tab (an
 * "All N ›") opens another through `setMemberTab`.
 */
/** `files` is Overview's "Files and media" full view (plan uye-medya-gecmisi C4): never a tab of the bar. */
export type MemberTab = 'overview' | 'tasks' | 'routines' | 'learned' | 'profile' | 'files';
export const MEMBER_TABS: readonly MemberTab[] = ['overview', 'tasks', 'routines', 'learned', 'profile'];
/** Pages behind a link, shown in place of the tabs (every place has them). */
export const MEMBER_SUBPAGES: readonly MemberTab[] = ['files'];

/** Where the member's stage is: a project, or the Global team's general chat (no project). */
export type MemberPlace = 'project' | 'global';

/** The tabs a place shows (C4): the general chat has no tasks and no routines of its own. */
export function memberTabsOf(place: MemberPlace = 'project'): readonly MemberTab[] {
  return place === 'global' ? ['overview', 'learned', 'profile'] : MEMBER_TABS;
}

const tabs = new Map<string, MemberTab>();
const listeners = new Set<() => void>();

export function memberTab(member: string): MemberTab {
  return tabs.get(member) ?? 'overview';
}

export function setMemberTab(member: string, tab: MemberTab): void {
  if (memberTab(member) === tab) return;
  tabs.set(member, tab);
  for (const l of [...listeners]) l();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useMemberTab(member: string): MemberTab {
  return useSyncExternalStore(subscribe, () => memberTab(member), () => 'overview');
}

/** Tests: forget every member's tab. */
export function resetMemberTabs(): void {
  tabs.clear();
  for (const l of [...listeners]) l();
}

// ── The panel's open/closed (Decision 5: Telegram's info column) ────────────────────────────────
// One boolean per Mac: the header's info button toggles it, a press on the member's name opens it.
// Never set = the default rule (open when the chat keeps its minimum beside it).

export const PANEL_OPEN_KEY = 'dc.member.panel.open';

function storage(): Storage | null {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

/** His last choice, or null when he never made one. A broken value reads as none. */
export function memberPanelChoice(): boolean | null {
  const raw = storage()?.getItem(PANEL_OPEN_KEY);
  return raw === 'true' ? true : raw === 'false' ? false : null;
}

let panelChoice: boolean | null | undefined;
const panelListeners = new Set<() => void>();

function readPanelChoice(): boolean | null {
  if (panelChoice === undefined) panelChoice = memberPanelChoice();
  return panelChoice;
}

export function setMemberPanelOpen(open: boolean): void {
  panelChoice = open;
  try { storage()?.setItem(PANEL_OPEN_KEY, open ? 'true' : 'false'); } catch { /* a full or refused storage keeps the choice for this run */ }
  for (const l of [...panelListeners]) l();
}

/** The panel is open: his choice, else `fallback` (the width rule the page computes). */
export function panelOpenNow(fallback: boolean): boolean {
  const c = readPanelChoice();
  return c === null ? fallback : c;
}

export function useMemberPanelChoice(): boolean | null {
  return useSyncExternalStore(
    (fn) => { panelListeners.add(fn); return () => { panelListeners.delete(fn); }; },
    readPanelChoice,
    () => null,
  );
}

/** Tests: forget the cached choice (the next read goes to storage again). */
export function resetMemberPanelChoice(): void {
  panelChoice = undefined;
  for (const l of [...panelListeners]) l();
}
