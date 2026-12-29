/**
 * Which project file may leave the Mac through Telegram, and how it is read (plan "Outbound files").
 *
 * Refused: a path outside every containment root (the project's realpath and its linked repos'
 * realpaths), a symlink, a hardlinked file (`nlink > 1`), anything under a `.git` folder, the
 * secret class (`SAFE_TO_GITIGNORE`: `.env*`, keys, pem, p12, credentials, id_rsa, … plus a few
 * credential dotfiles), a gitignored file outside the working folders (`ignoredButSendable`), a
 * non-regular file, a file over the upload cap. An allowed file is opened O_NOFOLLOW and sent from that fd, whose
 * fstat must be the file that was classified (no swap between check and read).
 */
import type { RoomLang } from './room-lines.js';
import { both } from './both.js';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { SAFE_TO_GITIGNORE } from '../secret-files.js';
import { TG_UPLOAD_MAX_BYTES } from './contract.js';
import { realPath } from '../real-path.js';

export type OutboundRefusal =
  | 'not_absolute' | 'missing' | 'symlink' | 'not_file' | 'hardlink' | 'outside_root'
  | 'git_dir' | 'secret_class' | 'gitignored' | 'too_large' | 'changed' | 'not_media' | 'not_zip' | 'zip_private';

/** Credential files `SAFE_TO_GITIGNORE` does not name (it is about one-click gitignoring). */
const EXTRA_SECRET = /(^|\/)(\.netrc|\.npmrc|\.pypirc|\.pgpass|\.htpasswd|\.git-credentials|[^/]*\.kdbx|[^/]*\.ovpn)$|(^|\/)\.(ssh|gnupg|aws|docker)\//i;

export interface ClassifyOptions {
  /** Containment roots: the project root and its linked repos (realpath'ed here). */
  roots: readonly string[];
  /**
   * Roots where only a MEDIA file may leave (a picture, clip, PDF or zip whose bytes are what its name
   * says, `mediaMagicOk`), the git-ignore rule not applied: the folders a Super shows the owner
   * pictures from that are not the project (owner 2026-11-13, "telegramdan attıklarını"): its linked
   * repos, every git worktree of the project and of those repos, the OS temp folder. Every other
   * rule (symlink, hardlink, `.git`, the secret class, the size cap, containment by realpath) applies.
   */
  mediaRoots?: readonly string[];
  /** The project root whose `_dream_context/tmp/` is exempt from the gitignore rule. */
  projectRoot?: string;
  /** Injectable for tests; defaults to `git check-ignore`. */
  isGitIgnored?: (root: string, rel: string) => boolean;
  maxBytes?: number;
}

export type Classified =
  | { ok: true; real: string; root: string; rel: string; size: number; dev: number; ino: number; mediaOnly?: boolean }
  | { ok: false; reason: OutboundRefusal };

/**
 * True unless git PROVES the path is not ignored (exit 1). Exit 0 (ignored), 128 (not a repo,
 * dubious ownership) and a missing git all refuse: a file leaving the Mac fails closed, unlike
 * `gitIgnoresPath`, whose callers fail toward writing an extra ignore line.
 */
export function gitIgnoredOrUnproven(cwd: string, relPath: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', relPath], { cwd, stdio: ['ignore', 'ignore', 'ignore'] });
    return true;
  } catch (err) {
    return (err as { status?: number | null }).status !== 1;
  }
}

/** Pictures, clips, PDFs and zips: what an agent makes to hand over. A zip is also looked into
 *  ({@link zipRefusal}). */
export const MEDIA_FILE = /\.(png|jpe?g|gif|webp|mp4|m4v|mov|webm|pdf|zip)$/i;
const ZIP_FILE = /\.zip$/i;

/** A file name that holds keys or credentials, whatever folder it is in. */
export const SECRET_NAME_RE = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pgpass|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*credentials.*|.*secrets?\.json|.*\.(?:pem|key|p12|pfx|keychain))$/i;

/**
 * Folders of a brain that never leave it, pictures too. For a file, asked of the INNERMOST brain on
 * the path: a scratch project the agent built under `tmp/` has a `_dream_context/` of its own, and a
 * picture in it is the agent's work (2026-12-23: a report picture there was called a private page),
 * but a copy of somebody's `people/` or `state/` stays closed wherever it lies, in a zip too.
 */
export const PRIVATE_IN_BRAIN = /^(?:people|state(?!\/assets\/)|core|knowledge|inbox|lab|agents|automations|theses|council|apps)\//i;
/**
 * The project's own working folders, git-ignored by design (machine-local), where agents put the
 * pictures they show the owner: an app's data (`_dream_context/apps/<slug>/`, apps/data-dir.ts),
 * a task's assets (`_dream_context/state/assets/`), a child's worktree copy (`.claude/worktrees/`),
 * Studio's pictures and clips (`.studio/<slug>/`, STUDIO_LOCAL_DIR: every image's canonical home,
 * owner 2026-12-14 "bana dosya ve fotoğraf gönderebilmeli").
 * Owner 2026-11-11: the kitup Super opened five screenshots from its app's data on the stage
 * and Telegram got five "(Mac'te)" lines. Only MEDIA files there; everything else in them stays
 * refused, and every other rule (symlink, hardlink, `.git`, the secret class, the size cap,
 * containment by realpath) still applies first.
 */
export const IGNORED_MEDIA_HOMES: readonly string[] = ['_dream_context/apps/', '_dream_context/state/assets/', '.claude/worktrees/', '.studio/'];

/** A git-ignored project path that may still leave: anything under `_dream_context/tmp/`, a
 *  media file under one of `IGNORED_MEDIA_HOMES`. `rel` is the REAL path's, '/'-separated. */
export function ignoredButSendable(rel: string): boolean {
  if (rel.startsWith('_dream_context/tmp/')) return true;
  return MEDIA_FILE.test(rel) && IGNORED_MEDIA_HOMES.some((h) => rel.startsWith(h));
}

function realOrNull(p: string): string | null {
  try { return realPath(p); } catch { return null; }
}

/** The verdict for one path. Pure apart from lstat/realpath and the gitignore probe. */
export function classifyOutbound(path: string, opts: ClassifyOptions): Classified {
  if (!isAbsolute(path)) return { ok: false, reason: 'not_absolute' };
  let st;
  try { st = lstatSync(path); } catch { return { ok: false, reason: 'missing' }; }
  if (st.isSymbolicLink()) return { ok: false, reason: 'symlink' };
  if (!st.isFile()) return { ok: false, reason: 'not_file' };
  if (st.nlink > 1) return { ok: false, reason: 'hardlink' };
  const real = realOrNull(path);
  if (!real) return { ok: false, reason: 'missing' };
  let root: string | null = null;
  for (const r of opts.roots) {
    const rr = realOrNull(r);
    if (rr && (real.startsWith(rr + sep))) { if (!root || rr.length > root.length) root = rr; }
  }
  let mediaOnly = false;
  if (!root) {
    for (const r of opts.mediaRoots ?? []) {
      const rr = realOrNull(r);
      if (rr && rr !== sep && real.startsWith(rr + sep)) { if (!root || rr.length > root.length) root = rr; }
    }
    if (!root) return { ok: false, reason: 'outside_root' };
    if (!MEDIA_FILE.test(real)) return { ok: false, reason: 'not_media' };
    mediaOnly = true;
  }
  const rel = relative(root, real).split(sep).join('/');
  // APFS ignores case by default: `.GIT/config` IS `.git/config`.
  if (rel.split('/').some((seg) => seg.toLowerCase() === '.git')) return { ok: false, reason: 'git_dir' };
  if (SAFE_TO_GITIGNORE.test(rel) || EXTRA_SECRET.test(rel)) return { ok: false, reason: 'secret_class' };
  const projectReal = opts.projectRoot ? realOrNull(opts.projectRoot) : null;
  const working = projectReal !== null && root === projectReal && ignoredButSendable(rel);
  const ignored = opts.isGitIgnored ?? gitIgnoredOrUnproven;
  if (!mediaOnly && !working && ignored(root, rel)) return { ok: false, reason: 'gitignored' };
  const max = opts.maxBytes ?? TG_UPLOAD_MAX_BYTES;
  if (st.size > max) return { ok: false, reason: 'too_large' };
  return { ok: true, real, root, rel, size: st.size, dev: st.dev, ino: st.ino, mediaOnly };
}

export interface OutboundFile { name: string; data: Buffer; rel: string }
/** `entry`: the file inside a zip the refusal is about. */
export interface OutboundRefused { ok: false; reason: OutboundRefusal; entry?: string }

/** Classifies, then reads the file from an O_NOFOLLOW fd that must still be the classified file. */
export function readOutbound(path: string, opts: ClassifyOptions): { ok: true; file: OutboundFile } | OutboundRefused {
  const c = classifyOutbound(resolve(path), opts);
  if (!c.ok) return c;
  let fd: number;
  try { fd = openSync(c.real, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return { ok: false, reason: 'symlink' }; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink > 1 || st.dev !== c.dev || st.ino !== c.ino) return { ok: false, reason: 'changed' };
    const max = opts.maxBytes ?? TG_UPLOAD_MAX_BYTES;
    if (st.size > max) return { ok: false, reason: 'too_large' };
    const data = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, data, off, st.size - off, off);
      if (n <= 0) break;
      off += n;
    }
    const bytes = data.subarray(0, off);
    // A zip is a container: wherever it lies, it is a real one and the names in it may leave too.
    const zip = ZIP_FILE.test(c.real) ? zipRefusal(bytes) : null;
    if (zip) return { ok: false, ...zip };
    // Outside the project only what IS a picture, clip, PDF or zip leaves, by its bytes, not its name.
    if (c.mediaOnly && !mediaMagicOk(c.real, bytes)) return { ok: false, reason: 'not_media' };
    return { ok: true, file: { name: basename(c.real), data: bytes, rel: c.rel } };
  } finally {
    closeSync(fd);
  }
}

/** The file's first bytes are the kind its extension names (PNG, JPEG, GIF, WebP, PDF, an
 *  ISO-BMFF clip: mp4/m4v/mov, WebM, zip). Anything else under a media-only root stays on the Mac. */
export function mediaMagicOk(name: string, b: Buffer): boolean {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const at = (off: number, hex: string): boolean => b.length >= off + hex.length / 2 && b.subarray(off, off + hex.length / 2).toString('hex') === hex;
  switch (ext) {
    case 'png': return at(0, '89504e470d0a1a0a');
    case 'jpg': case 'jpeg': return at(0, 'ffd8ff');
    case 'gif': return at(0, '474946383761') || at(0, '474946383961');
    case 'webp': return at(0, '52494646') && at(8, '57454250');
    case 'pdf': return at(0, '255044462d');
    case 'mp4': case 'm4v': case 'mov': return at(4, '66747970') || at(4, '6d6f6f76') || at(4, '77696465') || at(4, '6d646174');
    case 'webm': return at(0, '1a45dfa3');
    case 'zip': return at(0, '504b0304') || at(0, '504b0506');
    default: return false;
  }
}

/** The names in a zip, from its central directory; null when it has none that reads whole. */
export function zipNames(b: Buffer): string[] | null {
  // The end record is the last thing in the file, before a comment of at most 64 KB.
  let end = b.length - 22;
  const floor = Math.max(0, end - 0xffff);
  while (end >= floor && !(b.readUInt32LE(end) === 0x06054b50 && end + 22 + b.readUInt16LE(end + 20) === b.length)) end--;
  if (end < floor) return null;
  // The directory ends where the end record starts (its written offset is wrong after a prefix).
  let at = end - b.readUInt32LE(end + 12);
  if (at < 0) return null;
  const names: string[] = [];
  while (at < end) {
    if (at + 46 > end || b.readUInt32LE(at) !== 0x02014b50) return null;
    const len = b.readUInt16LE(at + 28);
    if (at + 46 + len > end) return null;
    names.push(b.toString('utf8', at + 46, at + 46 + len));
    at += 46 + len + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  // Every entry it counts was read (16 bits: a larger zip counts past them).
  return at === end && (names.length & 0xffff) === b.readUInt16LE(end + 10) ? names : null;
}

/** May a file of this name inside a zip leave? The rules a file on its own meets, by name alone. */
function privateInZip(name: string): boolean {
  const segs = name.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
  if (segs.some((s) => s.toLowerCase() === '.git')) return true;
  if (segs.some((s, i) => s.toLowerCase() === '_dream_context' && PRIVATE_IN_BRAIN.test(segs.slice(i + 1).join('/')))) return true;
  const rel = segs.join('/');
  return SAFE_TO_GITIGNORE.test(rel) || EXTRA_SECRET.test(rel) || SECRET_NAME_RE.test(segs[segs.length - 1] ?? '');
}

/** Why a `.zip` may not leave: its bytes are no zip, or a file in it is one that never leaves the
 *  Mac (a key or password file, `.git`, a closed folder of a brain). Names only: nothing is unpacked. */
export function zipRefusal(b: Buffer): { reason: 'not_zip' | 'zip_private'; entry?: string } | null {
  const names = mediaMagicOk('.zip', b) ? zipNames(b) : null;
  if (!names) return { reason: 'not_zip' };
  const entry = names.find(privateInZip);
  // eslint-disable-next-line no-control-regex
  return entry === undefined ? null : { reason: 'zip_private', entry: entry.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(-160) };
}

/**
 * Why a file did not leave the Mac, in his words (owner 2026-11-11: never a bare "(Mac'te)").
 * One short clause, no path; the caller adds what HE can do where there is one (a Super's card:
 * ask it to copy the file into `_dream_context/tmp/`, `cards.ts`).
 */
export const REFUSAL_WHY = both<Record<OutboundRefusal, string>>({
  tr: {
    not_absolute: 'yolu geçersiz',
    missing: 'dosya bulunamadı, silinmiş ya da taşınmış olabilir',
    symlink: 'kısayol dosyası, güvenlik için gönderilmez; asıl dosyayı açtır',
    not_file: 'bir dosya değil',
    hardlink: 'başka bir yere bağlı dosya, güvenlik için gönderilmez',
    outside_root: 'proje klasörünün dışında',
    git_dir: 'git klasöründe, gönderilmez',
    secret_class: 'gizli dosya sayılıyor, gönderilmez',
    gitignored: 'yalnız bu Mac\'te tutulan bir klasörde',
    too_large: 'Telegram için çok büyük',
    changed: 'okunurken değişti; tekrar iste',
    not_media: 'resim, video, PDF ya da zip değil, gönderilmez',
    not_zip: 'açılabilir bir zip değil, yeniden ziplenmeli',
    zip_private: "zip'in içinde Mac'ten çıkmayan bir dosya var, onsuz yeniden ziplenmeli",
  },
  en: {
    not_absolute: 'its path is not valid',
    missing: 'the file was not found, it may have been deleted or moved',
    symlink: 'a shortcut file, not sent for safety; have the original opened',
    not_file: 'not a file',
    hardlink: 'a file linked to another place, not sent for safety',
    outside_root: 'outside the project folder',
    git_dir: 'in the git folder, not sent',
    secret_class: 'counts as a secret file, not sent',
    gitignored: 'in a folder kept only on this Mac',
    too_large: 'too large for Telegram',
    changed: 'it changed while being read; ask again',
    not_media: 'not a picture, video, PDF or zip, not sent',
    not_zip: 'not a zip that opens, zip it again',
    zip_private: 'the zip holds a file that never leaves the Mac, zip it again without it',
  },
});

/** "On the Mac: <file> (<why>)": a file that stays there, and why. */
export function onMacLine(name: string, why: string, lang: RoomLang): string {
  return `${both({ tr: "Mac'te", en: 'On the Mac' })[lang]}: ${name} (${why})`;
}

/** The refusal in his words, with the file inside a zip it is about. */
export function refusalWhy(r: Omit<OutboundRefused, 'ok'>, lang: RoomLang): string {
  return `${REFUSAL_WHY[lang][r.reason]}${r.entry ? `: ${r.entry}` : ''}`;
}

/** One line the bot shows instead of a refused file (no path beyond the base name). */
export function refusalLine(name: string, reason: OutboundRefusal, lang: RoomLang, entry?: string): string {
  return onMacLine(name, refusalWhy({ reason, ...(entry ? { entry } : {}) }, lang), lang);
}
