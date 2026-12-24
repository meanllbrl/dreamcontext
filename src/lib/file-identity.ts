/**
 * Is an opened file the one that was looked at before the open? `dev` + `ino`, the usual check.
 *
 * On Windows the two calls do not agree on `dev`: a stat by path and a stat of an open handle name
 * the volume differently for the SAME file, so comparing it refused every file. There the file id
 * (`ino`) alone decides.
 */
type FileId = { dev: number | bigint; ino: number | bigint };

export function sameFile(a: FileId, b: FileId, platform: NodeJS.Platform = process.platform): boolean {
  return a.ino === b.ino && (platform === 'win32' || a.dev === b.dev);
}

/** The volume part of a file stamp that is compared across a path stat and a handle stat. */
export function stampDev(st: FileId, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? '' : String(st.dev);
}

/** True when group or others hold any permission bit. Windows has no such bits (every file reads
 *  0666): a folder there is private by the profile's own access list, so this never refuses one. */
export function openToOthers(mode: number, platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32' && (mode & 0o077) !== 0;
}

/** How far an mtime must lie from the start of a read before "same mtime" proves "same content".
 *  The clock behind file times moves in steps (about 16 ms on Windows, a few ms on Linux): a name
 *  added to a folder, or a file rewritten with the same size, in the step the read was taken in
 *  leaves the stamp where it was. Two steps and a little, so little is read twice. */
export const SETTLE_MS = 40;

/**
 * The one rule for every "unchanged since I read it" decided from a file's or a folder's mtime:
 * may a read begun at `readAt` be kept under this mtime? No when the last change is too close to
 * it. `readAt` is taken BEFORE the content is read. A time ahead of the clock is fine: a later
 * change moves it back to now. What it costs: something read within {@link SETTLE_MS} of its last
 * change is read once more at the next look; anything older pays only this comparison.
 */
export function isSettled(mtimeMs: number, readAt: number = Date.now()): boolean {
  return Math.abs(readAt - mtimeMs) > SETTLE_MS;
}

/** {@link isSettled} for a kept number: the mtime to compare by later, or NaN (equal to nothing,
 *  so the next look reads again). */
export function settledMtime(mtimeMs: number, readAt: number = Date.now()): number {
  return isSettled(mtimeMs, readAt) ? mtimeMs : NaN;
}

let looks = 0;
/** {@link isSettled} for a stamp kept as text (a cache key, an ETag, a rev): the mtime, or a value
 *  no other look gives. */
export function mtimeStamp(mtimeMs: number, readAt: number = Date.now()): string {
  return isSettled(mtimeMs, readAt) ? String(mtimeMs) : `${mtimeMs}~${++looks}`;
}
