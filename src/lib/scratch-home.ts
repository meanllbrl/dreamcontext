/**
 * Is this a trial run? The ONE answer: HOME sits in a temp folder. Verify seams are honoured only
 * there, and no tunnel to the outside is opened from there (tunnel.ts).
 *
 * `os.tmpdir()` alone is not enough: on macOS it is `/var/folders/...`, so a scratch HOME made
 * under `/tmp` read as the owner's real machine and opened a real Cloudflare tunnel (2026-12-13).
 */
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { realPath } from './real-path.js';

function real(p: string): string {
  try { return resolve(realPath(p)); } catch { return resolve(p); }
}

export function isScratchHome(home: string = homedir()): boolean {
  const roots = [tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp', '/private/tmp'])];
  const h = real(home);
  // Both spellings of a root: a HOME that does not exist (yet) cannot be resolved, so `/tmp/x`
  // must still match `/tmp` although its real path is `/private/tmp`.
  return roots.flatMap((r) => [resolve(r), real(r)]).some((root) => {
    const rel = relative(root, h);
    return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  });
}
