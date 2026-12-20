import { useSyncExternalStore } from 'react';
import { registerUnsentSource } from '../../../lib/unsentText';

/**
 * What the owner is doing in a member's panel that a refetch, a presentation, a tab or the narrow
 * switch must never lose (plan uye-ekrani-jakob 6d, r6): the jobs he rated from "Rate a job" in
 * this visit (their outcome stays under them: drafting, the lesson, Undo) and the note he is
 * typing. One store for the app session, keyed `<vault>:<slug>` (`:<run>` for a note), so a
 * remount (the panel switching tabs, the column re-planned) reads the same thing back.
 *
 * Leaving the member clears what he rated there (`leave`); a note's unsaved text stays until he
 * comes back, and keeps its row held. Pure state + a tiny subscription; no React beyond the hook.
 */

export interface HeldRun { key: string; runKey: string; title: string; origin: 'routine' | 'you' | 'super' | 'chat' | 'general'; at: string }
interface Note { text: string; focused: boolean }

const held = new Map<string, HeldRun[]>();
const notes = new Map<string, Note>();
/** A note with words in it lives only here: a reload the window starts on its own (a newer build,
 *  `stalePageReload.ts`) waits for it. */
registerUnsentSource(() => { for (const n of notes.values()) if (n.text.trim()) return true; return false; });
const picking = new Set<string>();
/** Members whose "Leave <name> a note" box is on screen. */
const boxes = new Set<string>();
const subs = new Set<() => void>();
let version = 0;

const emit = () => { version++; for (const s of subs) s(); };

export const memberKey = (vault: string, slug: string) => `${vault}:${slug}`;
const noteKey = (member: string, run: string) => `${member}:${run}`;
/** The note box's draft key: never a run key (a run key always holds `::`). */
export const FREE_NOTE = '~note';

export const memberDrafts = {
  subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn); }; },
  version: () => version,
  /** The jobs he rated in this visit, oldest first, plus every job whose note still holds text. */
  held(member: string): HeldRun[] { return held.get(member) ?? []; },
  hold(member: string, run: HeldRun) {
    const list = held.get(member) ?? [];
    if (list.some((r) => r.key === run.key)) return;
    held.set(member, [...list, run]);
    emit();
  },
  note(member: string, run: string): Note { return notes.get(noteKey(member, run)) ?? { text: '', focused: false }; },
  setNote(member: string, run: string, patch: Partial<Note>) {
    const k = noteKey(member, run);
    const next = { ...(notes.get(k) ?? { text: '', focused: false }), ...patch };
    if (!next.text && !next.focused) notes.delete(k); else notes.set(k, next);
    emit();
  },
  clearNote(member: string, run: string) { if (notes.delete(noteKey(member, run))) emit(); },
  /**
   * A run's note field is no longer drawn: its focus goes (no blur fires on an unmount); a SETTLED
   * run (re-rated 3+ stars, or a note saved from elsewhere) drops its draft too, so a note with no
   * field on screen never holds the panel.
   */
  fieldGone(member: string, run: string, settled: boolean) {
    const k = noteKey(member, run);
    const n = notes.get(k);
    if (!n) return;
    if (settled) notes.delete(k);
    else if (n.focused) notes.set(k, { ...n, focused: false });
    else return;
    emit();
  },
  /** Is the "Rate a job" list open in this member's panel? */
  picking(member: string): boolean { return picking.has(member); },
  setPicking(member: string, on: boolean) {
    if (on === picking.has(member)) return;
    if (on) picking.add(member); else picking.delete(member);
    emit();
  },
  /** The note box is on screen (mount) or gone (unmount: its focus goes, its text stays). */
  boxDrawn(member: string, on: boolean) {
    if (on === boxes.has(member)) return;
    if (on) boxes.add(member); else { boxes.delete(member); memberDrafts.fieldGone(member, FREE_NOTE, false); }
    emit();
  },
  /**
   * The panel stays on the member's tab while a note of THIS member has text or focus and its row
   * is drawn (a held run, or the note box): a presentation arriving meanwhile waits with its dot.
   */
  holdsPanel(member: string): boolean {
    const rows = new Set((held.get(member) ?? []).map((r) => r.key));
    if (boxes.has(member)) rows.add(FREE_NOTE);
    for (const [k, n] of notes) {
      if (!k.startsWith(`${member}:`)) continue;
      if ((n.text.trim() || n.focused) && rows.has(k.slice(member.length + 1))) return true;
    }
    return false;
  },
  /** He left the member: what he rated there is let go; a note with text keeps its row (never its focus). */
  leave(member: string) {
    const keep = (held.get(member) ?? []).filter((r) => !!notes.get(noteKey(member, r.key))?.text.trim());
    if (keep.length) held.set(member, keep); else held.delete(member);
    picking.delete(member);
    for (const [k, n] of [...notes]) {
      if (!k.startsWith(`${member}:`)) continue;
      if (!n.text.trim()) notes.delete(k); else if (n.focused) notes.set(k, { ...n, focused: false });
    }
    emit();
  },
  /** Tests only. */
  reset() { held.clear(); notes.clear(); picking.clear(); boxes.clear(); emit(); },
};

/** Re-render only when this member's panel hold flips (not on every keystroke of a note). */
export function useHoldsPanel(member: string | null): boolean {
  const get = () => (member ? memberDrafts.holdsPanel(member) : false);
  return useSyncExternalStore(memberDrafts.subscribe, get, get);
}

/** Re-render on any change of the store. */
export function useMemberDrafts(): number {
  return useSyncExternalStore(memberDrafts.subscribe, memberDrafts.version, memberDrafts.version);
}
