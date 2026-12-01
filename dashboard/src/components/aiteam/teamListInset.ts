import { useSyncExternalStore } from 'react';

/**
 * How far the Team list pushes the chat in (plan ekip-penceresi-v2, C2): ONE value per project,
 * written by the Team window while its list is docked at the left of the chat area, read by the
 * chat surface (its page is measured as `content - inset`, so the stage never lays out under the
 * list). 0 = no list. Keyed by the project so another instance's surface never moves.
 */
const insets = new Map<string, number>();
const listeners = new Set<() => void>();

export function setTeamListInset(vault: string, px: number): void {
  const next = Math.max(0, Math.round(px));
  if ((insets.get(vault) ?? 0) === next) return;
  if (next === 0) insets.delete(vault);
  else insets.set(vault, next);
  for (const l of [...listeners]) l();
}

export function teamListInset(vault: string): number {
  return insets.get(vault) ?? 0;
}

export function useTeamListInset(vault: string): number {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    () => teamListInset(vault),
    () => 0,
  );
}
