/**
 * Numbered versions (plan studio-video C3): an image's `v<N>.<ext>` and a video's `r<N>.mp4`, each
 * with a `<p><N>.json` beside it (where it came from, prompt, model, cost, which comment). A number
 * is reserved under a lock BEFORE any work (a render, a generation) so two never share one; a
 * failed one keeps its json (`state: failed`) and its number is skipped. Nothing here writes over a
 * version, and nothing deletes one: the version strip goes back to an older one by choosing it.
 */
import { copyFileSync, constants, existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { acquireFileLockWithin, releaseFileLock } from '../file-lock.js';
import { sniffImageType, EXT_BY_IMAGE_TYPE } from '../image-sniff.js';
import { ensureDir, readHead, sniffAudio, sniffVideo, type AssetHome } from './asset.js';

export type VersionState = 'reserved' | 'ready' | 'failed';
export type VersionFrom = 'import' | 'render' | 'generate' | 'add';

export interface VersionMeta {
  n: number;
  state: VersionState;
  at: string;
  from?: VersionFrom;
  by?: 'owner' | 'agent';
  /** A render's kind: a half-scale preview or the full export. */
  render?: 'preview' | 'export';
  /** The version file's name once it is written (`r5.mp4`). */
  file?: string;
  prompt?: string;
  model?: string;
  usd?: number;
  /** The comments it answers (`comment`: the first, as versions before `comments` kept it). */
  comment?: string;
  comments?: string[];
  region?: { x: number; y: number; w: number; h: number };
  /** The version it edits (owner, 9 Dec: a new version edits the previous one, never from scratch). */
  editedFrom?: number;
  size?: [number, number];
  durationMs?: number;
  error?: string;
  note?: string;
}

export interface Version { n: number; file: string; name: string; meta: VersionMeta }

const NUM_RE = (p: string) => new RegExp(`^${p}(\\d{1,6})\\.([a-z0-9]{2,5})$`);

function readMeta(home: AssetHome, n: number): VersionMeta | null {
  const file = join(home.versions, `${home.prefix}${n}.json`);
  try {
    if (lstatSync(file).isSymbolicLink()) return null;
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Partial<VersionMeta>;
    if (!raw || typeof raw !== 'object') return null;
    const state: VersionState = raw.state === 'ready' || raw.state === 'failed' ? raw.state : 'reserved';
    return { ...raw, n, state, at: typeof raw.at === 'string' ? raw.at : '' } as VersionMeta;
  } catch {
    return null;
  }
}

function writeMeta(home: AssetHome, meta: VersionMeta): void {
  ensureDir(home.versions);
  const file = join(home.versions, `${home.prefix}${meta.n}.json`);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(meta, null, 2)}\n`, 'utf-8');
  renameSync(tmp, file);
}

/** Every number used in the folder (a media file or a json), so a failed number is never reused. */
function usedNumbers(home: AssetHome): number[] {
  let names: string[];
  try { names = readdirSync(home.versions); } catch { return []; }
  const re = NUM_RE(home.prefix);
  const out: number[] = [];
  for (const n of names) { const m = re.exec(n); if (m) out.push(Number(m[1])); }
  return out;
}

/** Every version with its media file, oldest first. */
export function listVersions(home: AssetHome): Version[] {
  let names: string[];
  try { names = readdirSync(home.versions); } catch { return []; }
  const re = NUM_RE(home.prefix);
  const out: Version[] = [];
  for (const name of names) {
    const m = re.exec(name);
    if (!m || m[2] === 'json') continue;
    const n = Number(m[1]);
    const abs = join(home.versions, name);
    try { if (!lstatSync(abs).isFile()) continue; } catch { continue; }
    const meta = readMeta(home, n) ?? { n, state: 'ready', at: '' };
    if (meta.state === 'failed') continue;
    out.push({ n, file: abs, name, meta: { ...meta, state: 'ready', file: name } });
  }
  return out.sort((a, b) => a.n - b.n);
}

/** Every version's record, failed and reserved ones included, oldest first. */
export function versionRecords(home: AssetHome): VersionMeta[] {
  const nums = [...new Set(usedNumbers(home))].sort((a, b) => a - b);
  const ready = new Map(listVersions(home).map((v) => [v.n, v.meta]));
  return nums.map((n) => ready.get(n) ?? readMeta(home, n) ?? { n, state: 'reserved', at: '' });
}

async function withVersionLock<T>(home: AssetHome, fn: () => T): Promise<T> {
  ensureDir(home.versions);
  const lock = join(home.versions, '.versions.lock');
  const held = await acquireFileLockWithin(lock, { waitMs: 10_000, staleMs: 60_000, verifyPidLiveness: true });
  if (!held) throw new Error('another version is being numbered; try again in a moment');
  try { return fn(); } finally { releaseFileLock(lock); }
}

/** Reserve the next number (the highest used + 1) under the lock and write its json. */
export async function reserveVersion(home: AssetHome, meta: Omit<VersionMeta, 'n' | 'state' | 'at'> = {}): Promise<number> {
  return withVersionLock(home, () => {
    const n = Math.max(0, ...usedNumbers(home)) + 1;
    const file = join(home.versions, `${home.prefix}${n}.json`);
    writeFileSync(file, `${JSON.stringify({ ...meta, n, state: 'reserved', at: new Date().toISOString() }, null, 2)}\n`, { encoding: 'utf-8', flag: 'wx' });
    return n;
  });
}

/** The extension a version file gets from its bytes, or null when they are not what the asset holds. */
export function versionExt(kind: 'image' | 'video' | 'audio', head: Buffer, srcName = ''): string | null {
  if (kind === 'image') { const t = sniffImageType(head); return t ? EXT_BY_IMAGE_TYPE[t] : null; }
  if (kind === 'video') return sniffVideo(head) ? (extname(srcName).toLowerCase() === '.mov' ? '.mov' : '.mp4') : null;
  if (!sniffAudio(head)) return null;
  const e = extname(srcName).toLowerCase();
  return ['.mp3', '.m4a', '.wav', '.ogg'].includes(e) ? e : '.mp3';
}

/**
 * Write a reserved version's file (never over an existing one: `COPYFILE_EXCL`) and mark it ready.
 * The source's bytes are sniffed first; a file that is not what the asset holds is refused and the
 * number marked failed.
 */
export function commitVersion(home: AssetHome, n: number, src: string, meta: Partial<VersionMeta> = {}): Version {
  const head = readHead(src, 64);
  const ext = head ? versionExt(home.kind, head, src) : null;
  if (!ext) {
    failVersion(home, n, `not ${home.kind === 'image' ? 'an image (png, jpg, gif, webp)' : 'an mp4 video'} by its bytes`);
    throw new Error(`refused: the file is not ${home.kind === 'image' ? 'an image (png, jpg, gif, webp)' : 'an mp4 video'} by its bytes`);
  }
  const name = `${home.prefix}${n}${ext}`;
  const abs = join(home.versions, name);
  // Copied under a name no listing reads, then renamed: a poll during a long copy never shows a
  // half-written file as a version.
  if (existsSync(abs)) throw new Error(`refused: ${name} is already there`);
  const part = join(home.versions, `.${name}.${process.pid}.part`);
  try { copyFileSync(src, part, constants.COPYFILE_EXCL); renameSync(part, abs); } catch (e) { rmSync(part, { force: true }); throw e; }
  const prev = readMeta(home, n) ?? { n, state: 'reserved' as const, at: new Date().toISOString() };
  const next: VersionMeta = { ...prev, ...meta, n, state: 'ready', file: name };
  writeMeta(home, next);
  return { n, file: abs, name, meta: next };
}

/** Mark a reserved number failed (its number is skipped from now on). */
export function failVersion(home: AssetHome, n: number, error: string): void {
  const prev = readMeta(home, n) ?? { n, state: 'reserved' as const, at: new Date().toISOString() };
  if (prev.state === 'ready') return;
  writeMeta(home, { ...prev, state: 'failed', error: error.slice(0, 500) });
}

/** Update a version's record fields (the index adds its size and duration). */
export function patchVersion(home: AssetHome, n: number, patch: Partial<VersionMeta>): void {
  const prev = readMeta(home, n);
  if (!prev) return;
  writeMeta(home, { ...prev, ...patch, n, state: prev.state });
}

/** Reserve + commit in one: an imported file or a generated result becomes the next version. */
export async function addVersion(home: AssetHome, src: string, meta: Omit<VersionMeta, 'n' | 'state' | 'at'> = {}): Promise<Version> {
  const head = readHead(src, 64);
  if (!head || !versionExt(home.kind, head, src)) {
    throw new Error(`refused: the file is not ${home.kind === 'image' ? 'an image (png, jpg, gif, webp)' : 'an mp4 video'} by its bytes`);
  }
  const n = await reserveVersion(home, meta);
  return commitVersion(home, n, src, meta);
}

/** The newest ready version, or null. */
export function latestVersion(home: AssetHome): Version | null {
  const all = listVersions(home);
  return all.length ? all[all.length - 1]! : null;
}

/** A version by number. */
export function versionOf(home: AssetHome, n: number): Version | null {
  return listVersions(home).find((v) => v.n === n) ?? null;
}

/** Remove a half-written temp file (a failed download), never a version. */
export function dropTemp(abs: string): void {
  if (!existsSync(abs)) return;
  try { rmSync(abs, { force: true }); } catch { /* gone */ }
}
