import { onRosterChange } from '../assistant/chat-registry.js';

/**
 * Which open job a background task of a member's own session runs for (owner's agent 2026-12-26).
 * Known for certain in one case only: exactly ONE job was open when the task started. The task then
 * keeps that job, by its id, until it ends. With none or several open it is nobody's, and the list
 * shows it under its own name (running-work.ts), as it does until the open jobs are read. A test
 * started again is a new task. In memory only: a member's tasks die with the server that started them.
 */
const jobs = new Map<string, Map<string, string | null>>();

/** The job task `id` of `session` was started for (a row key), or null when nothing says so. */
export const jobOfTask = (session: string, id: string): string | null => jobs.get(session)?.get(id) ?? null;

/** Follow the registry's rosters. `readOpen` tells the keys of the jobs a session has open now,
 *  with every write made before this call in them. */
export function wireMemberWork(readOpen: (session: string, tell: (open: readonly string[]) => void) => void): () => void {
  return onRosterChange((e) => {
    if (e.mode !== 'super') return;
    const before = jobs.get(e.sessionId);
    const now = new Map<string, string | null>();
    const started: string[] = [];
    for (const { id } of e.backgroundShells ?? []) {
      now.set(id, before?.get(id) ?? null);
      // `#0` is a place in the roster, not the task's own id: the next task there would inherit it.
      if (!before?.has(id) && !id.startsWith('#')) started.push(id);
    }
    if (now.size) jobs.set(e.sessionId, now); else jobs.delete(e.sessionId);
    if (started.length) readOpen(e.sessionId, (open) => {
      const tasks = jobs.get(e.sessionId);
      if (open.length === 1) for (const id of started) if (tasks?.has(id)) tasks.set(id, open[0]);
    });
  });
}
export function resetMemberWork(): void { jobs.clear(); }
