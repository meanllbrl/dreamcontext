/** Children `super resume` (or the server's own reopen) is bringing back right now. */
const resuming = new Map<string, number>();

/** `super resume` brackets its window command with this, so the child's new process is not
 *  taken for the owner reopening it. Counted: two resumes in flight both hold it. */
export function noteResuming(sessionId: string, on: boolean): void {
  const n = (resuming.get(sessionId) ?? 0) + (on ? 1 : -1);
  if (n > 0) resuming.set(sessionId, n); else resuming.delete(sessionId);
}

/** Is a resume of this child still on its way? */
export function isResuming(sessionId: string): boolean { return resuming.has(sessionId); }

/** Tests only. */
export function _resetResuming(): void { resuming.clear(); }
