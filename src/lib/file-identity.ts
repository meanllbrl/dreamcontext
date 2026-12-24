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

/** How far a folder's mtime must lie from the start of a listing before "same mtime" proves
 *  "same names". The clock behind file times moves in steps (about 16 ms on Windows, a few ms on
 *  Linux): a file added in the step the listing was taken in leaves the mtime where it was. Two
 *  steps and a little: a listing of a very large folder is not repeated for longer than it must. */
const FOLDER_SETTLE_MS = 40;

/**
 * The mtime a kept folder listing may be compared by later, or NaN (equal to nothing, so the next
 * call lists again) when the folder changed too close to `listedAt`, the time taken BEFORE its
 * stat and listing. A time ahead of the clock is fine: a later change moves it back to now.
 */
export function settledMtime(mtimeMs: number, listedAt: number): number {
  return Math.abs(listedAt - mtimeMs) > FOLDER_SETTLE_MS ? mtimeMs : NaN;
}
