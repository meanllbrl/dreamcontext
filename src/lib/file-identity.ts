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
