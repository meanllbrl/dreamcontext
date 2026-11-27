import { useSyncExternalStore } from 'react';

/**
 * Which tab of a member's panel is open (owner 26 Nov, direction A: "Profil sekmeleri"): Overview,
 * Tasks, Routines, Instructions. One store per app session, keyed by the member (`memberKey`), so
 * a presentation, a tab change on the left or a remount never sends him back to Overview; a link
 * inside one tab (an "All N ›") opens another through `setMemberTab`.
 */
export type MemberTab = 'overview' | 'tasks' | 'routines' | 'instructions';
export const MEMBER_TABS: readonly MemberTab[] = ['overview', 'tasks', 'routines', 'instructions'];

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
