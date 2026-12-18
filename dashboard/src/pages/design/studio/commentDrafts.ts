/**
 * Unsent comment drafts outlive the screen that holds them: a flow's drafts are kept here by flow,
 * so switching to Present (which remounts the stage) or to another screen never loses what was typed.
 * A draft goes only by an explicit discard or when it is posted. The store is the one truth: a post
 * that finishes after the stage was remounted still clears its draft, and the live stage hears it.
 */
export interface KeptDraft { text: string; busy: boolean; error: string | null }

const kept = new Map<string, Record<string, unknown>>();
const listeners = new Map<string, Set<() => void>>();

export function loadDrafts<D extends KeptDraft>(flow: string): Record<string, D> {
  return { ...((kept.get(flow) ?? {}) as Record<string, D>) };
}

/** Sets or (with null) drops one draft and tells every stage showing this flow. */
export function putDraft<D extends KeptDraft>(flow: string, id: string, next: D | null): void {
  const all = { ...(kept.get(flow) ?? {}) };
  if (next) all[id] = next;
  else delete all[id];
  if (Object.keys(all).length === 0) kept.delete(flow);
  else kept.set(flow, all);
  listeners.get(flow)?.forEach((fn) => fn());
}

export function watchDrafts(flow: string, fn: () => void): () => void {
  const set = listeners.get(flow) ?? new Set<() => void>();
  set.add(fn);
  listeners.set(flow, set);
  return () => { set.delete(fn); };
}

/** What Esc does in a composer: typed text is never dropped by it (focus leaves), an empty one closes. */
export function escAction(text: string): 'blur' | 'close' {
  return text.trim() ? 'blur' : 'close';
}

/** The send button shows only while there is an open comment to send. */
export function showSend(openCount: number): boolean {
  return openCount > 0;
}
