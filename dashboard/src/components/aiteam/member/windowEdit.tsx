import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import { getDraft, sameTarget, subscribeDrafts, draftWriteFailed, type DraftEntry, type DraftFields, type DraftTarget } from '../teamDrafts';

/**
 * The Team window's edit surface (plan ai-team-alt-ekranlar, Decision 5, C9): every section
 * reads and writes its unsaved text through this, never through its own state.
 *
 * `editing` is the ONE form open in the window (its target, and the copy of the fresh read it
 * started from). The text itself lives in `teamDrafts`; the window owns the gate (`startEdit`)
 * and the leave guard.
 */
export interface WindowEditing {
  target: DraftTarget;
  /** The fresh read the form started from; null until the section's read lands (an open request). */
  original: DraftFields | null;
}

export interface EditApi {
  vault: string;
  editing: WindowEditing | null;
  /** Every edit start, one gate (Decision 5c): start, bring the kept form back, or ask. */
  startEdit(target: DraftTarget, original?: DraftFields | null): void;
  /** The section's fresh read landed for a form an open request started. */
  setOriginal(target: DraftTarget, original: DraftFields): void;
  /** Keep typed text. False when the store refused it (the window lands on the kept draft and asks). */
  type(target: DraftTarget, draft: DraftFields, extra?: { whenTouched?: boolean }): boolean;
  /** His Save landed, or his Discard: the entry goes and the form closes. */
  finish(): void;
}

export const EditContext = createContext<EditApi | null>(null);

export function useEdit(): EditApi {
  const api = useContext(EditContext);
  if (!api) throw new Error('useEdit outside MemberEditProvider');
  return api;
}

/** The project's kept draft, live. */
export function useKeptDraft(vault: string): DraftEntry | null {
  return useSyncExternalStore(subscribeDrafts, () => getDraftSnapshot(vault), () => null);
}

// useSyncExternalStore needs a stable snapshot: the parsed entry is cached by its JSON.
const snapshots = new Map<string, { json: string; entry: DraftEntry | null }>();
function getDraftSnapshot(vault: string): DraftEntry | null {
  const entry = getDraft(vault);
  const json = entry ? JSON.stringify(entry) : '';
  const last = snapshots.get(vault);
  if (last && last.json === json) return last.entry;
  snapshots.set(vault, { json, entry });
  return entry;
}

export function useDraftFailed(vault: string): boolean {
  return useSyncExternalStore(subscribeDrafts, () => draftWriteFailed(vault), () => false);
}

/**
 * One section's form: is it open, and the values it shows (the kept text when there is one,
 * else the original it started from).
 */
export function useSectionForm(target: DraftTarget, seed: DraftFields | null): {
  open: boolean;
  values: DraftFields | null;
  original: DraftFields | null;
  kept: DraftEntry | null;
} {
  const edit = useEdit();
  const kept = useKeptDraft(edit.vault);
  return useMemo(() => {
    const open = !!edit.editing && sameTarget(edit.editing.target, target);
    const mine = kept && sameTarget(kept.target, target) ? kept : null;
    const original = mine?.original ?? edit.editing?.original ?? seed;
    return { open, values: open ? (mine?.draft ?? original) : null, original: open ? original : null, kept: mine };
  }, [edit.editing, kept, target.slug, target.section, target.routine, seed]); // eslint-disable-line react-hooks/exhaustive-deps -- the target by value
}
