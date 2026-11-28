/**
 * A board saves at any size (owner, 2026-11-28), but GitHub refuses any one file over 100 MB on
 * a push, so Sync (send and receive) cannot carry a board past it. The board says so in one line
 * before that happens and once it has. Mirrors `GITHUB_FILE_LIMIT_BYTES` in
 * src/lib/whiteboards/files.ts; `whiteboard-size-notice.test.ts` holds the two together.
 */
export const GITHUB_FILE_LIMIT_BYTES = 100 * 1024 * 1024;
/** From here the board warns: 80% of GitHub's limit. */
export const BOARD_SIZE_WARN_BYTES = 80 * 1024 * 1024;

export interface BoardSizeNotice {
  tone: 'warn' | 'bad';
  key: 'whiteboard.size.near' | 'whiteboard.size.over';
  vars: { mb: number };
}

/** The one line a board of `bytes` shows, or null under the warning size. */
export function boardSizeNotice(bytes: number | null | undefined): BoardSizeNotice | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < BOARD_SIZE_WARN_BYTES) return null;
  // Over the limit rounds up, so a 100.2 MB board never reads "100 MB, over the 100 MB limit".
  const over = bytes > GITHUB_FILE_LIMIT_BYTES;
  const mb = over ? Math.ceil(bytes / (1024 * 1024)) : Math.round(bytes / (1024 * 1024));
  return over
    ? { tone: 'bad', key: 'whiteboard.size.over', vars: { mb } }
    : { tone: 'warn', key: 'whiteboard.size.near', vars: { mb } };
}
