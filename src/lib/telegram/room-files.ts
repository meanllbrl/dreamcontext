/**
 * The files a post into a shared place (a Telegram group, a Slack channel) may carry, read whole
 * before anything is sent: `room say --file` and a routine's result (`automations post --file`)
 * read them through this one rule. Moved out of the room runner so the CLI's routine post uses it
 * too, without loading the room runner.
 */
import { lstatSync, realpathSync } from 'node:fs';
import { basename, extname, relative, resolve, sep } from 'node:path';
import { MEDIA_FILE, readOutbound } from './files.js';
import { quickReadable } from '../whiteboards/quick-readable.js';
import { TG_UPLOAD_MAX_BYTES } from './contract.js';
import type { UploadFile } from './transport.js';

/** The most one `room say` may attach in all (the one send limit, 49 MB). */
export const ROOM_FILES_MAX_BYTES = TG_UPLOAD_MAX_BYTES;
const PHOTO_EXT: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const CONTENT_EXT: Record<string, string> = { ...PHOTO_EXT, '.gif': 'image/gif', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };

/** A file name that holds keys or credentials, whatever folder it is in. */
const SECRET_NAME_RE = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pgpass|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*credentials.*|.*secrets?\.json|.*\.(?:pem|key|p12|pfx|keychain))$/i;

/** Where a group file may come from: the project, the media-only folders of his private chat, and
 *  the brain (whose private pages stay closed). */
export interface RoomFileRules {
  projectRoot: string;
  mediaRoots: readonly string[];
  brain?: string | null;
  isGitIgnored?: (root: string, rel: string) => boolean;
  /** A routine's result (`automations post --file`): a picture, clip or PDF anywhere in the brain
   *  may go (its report folder is often git-ignored), checked by its bytes like any media-only
   *  file. Pages of the brain still follow `quickReadable`. */
  brainMedia?: boolean;
}

/**
 * The files a `room say` names, read whole BEFORE anything is sent (a bad one refuses the say, so
 * nothing half-lands). THE rule of his private chat (`files.ts` `readOutbound`, owner 2026-11-21:
 * "atabilmesi gerektiğini düşünüyorum"): inside the project, or a picture, clip or PDF from the
 * folders a Super's screenshots live in (linked repos, worktrees, the temp folders); never a
 * symlink, a hardlink, `.git`, the secret class or a git-ignored project file. Because others read
 * the group, also never a dot file or a key file by name, never empty, and inside the brain only a
 * page the room may read (`quickReadable`: never `people/`, `lab/`, `inbox/`) or a picture, clip or
 * PDF the Super made under `tmp/` or a task's `state/assets/`; together within Telegram's upload size.
 */
export function readRoomFiles(paths: readonly string[], rules: RoomFileRules): { ok: true; files: { file: UploadFile; photo: boolean; path: string }[] } | { ok: false; message: string } {
  const real = (a: string) => { try { return realpathSync.native(a); } catch { return null; } };
  const brainReal = rules.brain ? real(rules.brain) : null;
  const under = (p: string, r: string) => p === r || p.startsWith(r.endsWith(sep) ? r : r + sep);
  const out: { file: UploadFile; photo: boolean; path: string }[] = [];
  let total = 0;
  for (const raw of paths) {
    const p = resolve(rules.projectRoot, raw);
    const name = basename(p);
    let st;
    try { st = lstatSync(p); } catch { return { ok: false, message: `no such file: ${name}` }; }
    if (st.isSymbolicLink() || !st.isFile()) return { ok: false, message: `not a plain file: ${name}` };
    if (st.size === 0) return { ok: false, message: `${name} is empty` };
    const brainMedia = !!rules.brainMedia && !!brainReal && MEDIA_FILE.test(p) && under(real(p) ?? p, brainReal);
    const r = brainMedia
      ? readOutbound(p, { roots: [], mediaRoots: [brainReal!], maxBytes: ROOM_FILES_MAX_BYTES })
      : readOutbound(p, {
        roots: [rules.projectRoot], projectRoot: rules.projectRoot, mediaRoots: rules.mediaRoots,
        maxBytes: ROOM_FILES_MAX_BYTES, ...(rules.isGitIgnored ? { isGitIgnored: rules.isGitIgnored } : {}),
      });
    if (!r.ok) return { ok: false, message: `${name} may not go to a group (${r.reason})` };
    const at = real(p) ?? p;
    if (basename(at).startsWith('.') || SECRET_NAME_RE.test(basename(at))) return { ok: false, message: `${name} may not go to a group` };
    // Under a dot folder (`.claude/`, `.vscode/`, `.cursor/`: settings, MCP configs) only a picture,
    // clip or PDF, the way his private chat sends a worktree's screenshots.
    if (r.file.rel.split('/').slice(0, -1).some((seg) => seg.startsWith('.')) && !MEDIA_FILE.test(at)) return { ok: false, message: `${name} may not go to a group` };
    // Inside ANY brain (this project's, or a worktree's or a linked repo's copy of `_dream_context/`):
    // only a page the room may read, or a picture, clip or PDF the Super made under `tmp/` or a
    // task's `state/assets/`.
    const segs = (brainReal && under(at, brainReal) ? ['_dream_context', ...relative(brainReal, at).split(sep)] : at.split(sep));
    const bi = segs.lastIndexOf('_dream_context');
    if (bi >= 0) {
      const rel = segs.slice(bi + 1).join('/');
      const made = MEDIA_FILE.test(rel) && (brainMedia || rel.startsWith('tmp/') || rel.startsWith('state/assets/'));
      if (!made && !quickReadable(rel)) return { ok: false, message: `${name} is a private page of the brain` };
    }
    total += r.file.data.length;
    if (total > ROOM_FILES_MAX_BYTES) return { ok: false, message: 'the files are larger than Telegram takes (49 MB in all)' };
    const ext = extname(name).toLowerCase();
    const type = CONTENT_EXT[ext];
    out.push({ file: { name: r.file.name, data: r.file.data, ...(type ? { contentType: type } : {}) }, photo: !!PHOTO_EXT[ext], path: p });
  }
  return { ok: true, files: out };
}
