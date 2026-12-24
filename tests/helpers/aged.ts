import { lstatSync, readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

/** Give `path` (a folder: every file in it too) a last change a minute ago, so a cache may keep
 *  what it reads (`isSettled`, src/lib/file-identity.ts) however fast the machine is. */
export function aged(path: string): string {
  const st = lstatSync(path);
  if (st.isSymbolicLink()) return path;
  if (st.isDirectory()) for (const n of readdirSync(path)) aged(join(path, n));
  const at = new Date(Date.now() - 60_000);
  utimesSync(path, at, at);
  return path;
}
