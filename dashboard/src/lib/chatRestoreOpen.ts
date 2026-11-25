/**
 * The new shell opens the window's first project on Chat, once, when its chat tabs are restored
 * (AgentSurface, 6b). The page under that chat cannot be seen until the chat closes, so the shell
 * does not build it at open (Shell's `useCoveredPageHold`): the task board under it was 2.7 MB of
 * data and ~6000 elements, drawn out of sight while the chat's own requests waited behind it
 * (task: the app opens slowly, 2026-11-25).
 *
 * One answer per window (module state, like the flag it replaced): `done` once the restore ran,
 * `opened` whether it put Chat on screen.
 */
let state: { done: boolean; opened: boolean } = { done: false, opened: false };
const listeners = new Set<(opened: boolean) => void>();

/** True once this window's first project has had its restore-time Chat (opened or not). */
export function chatRestoreDone(): boolean {
  return state.done;
}

/** The restore ran: `opened` = it put Chat on screen. Told once; later calls are ignored. */
export function markChatRestoreDone(opened: boolean): void {
  if (state.done) return;
  state = { done: true, opened };
  for (const fn of [...listeners]) fn(opened);
}

/** Hear the restore's answer; called at once when it is already known. Returns the unsubscribe. */
export function onChatRestoreDone(fn: (opened: boolean) => void): () => void {
  if (state.done) {
    fn(state.opened);
    return () => {};
  }
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Tests only. */
export function resetChatRestoreForTests(): void {
  state = { done: false, opened: false };
  listeners.clear();
}
