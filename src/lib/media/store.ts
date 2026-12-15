/**
 * The brain's picture records (task hafiza-resimleri-tanir…, owner 30 Nov): one text record per
 * picture the brain should know, so a picture is findable by meaning and a subject's CURRENT
 * picture is known.
 *
 * The root problem was never "a picture has no meaning vector": five drafts of one paywall look
 * alike, and nothing recorded which of them the owner approved. So each record carries a status:
 *
 *   draft       recorded, not approved (the default)
 *   current     the owner approved it as the final picture of its subject(s)
 *   superseded  an earlier picture of a subject that now has a current one (`superseded_by`)
 *
 * A record is `<contextRoot>/media/<id>.md`, id = the first 12 hex of the picture's sha256, so the
 * same bytes are one record (and are described once) wherever they were seen. A current picture is
 * also copied to `media/files/<id>.<ext>`: owner drops live in `tmp/agent-drops/` and are pruned
 * after about 7 days, and the approved one must outlive that. Drafts are never copied.
 *
 * "Current" is never inferred from recency: it is set only by {@link markCurrent}, which the agent
 * calls when the owner approves a picture, or which the sleep scan calls on an explicit approval.
 *
 * Paths: every record read goes through `safeVaultPath` (no symlink, inside the vault) and every
 * write through `safeWriteTarget`; a picture file is read only when it is a regular file reached
 * without a symlink, inside one of {@link pictureRoots}, an image by its magic bytes and at most
 * {@link MAX_PICTURE_BYTES}.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import matter from 'gray-matter';
import { sniffImageType, EXT_BY_IMAGE_TYPE, type ImageMimeType } from '../image-sniff.js';
import { safeVaultPath, safeWriteTarget } from '../vault-read.js';

export const MEDIA_DIR = 'media';
export const MEDIA_FILES_DIR = 'files';
/** The same cap the chat bridge uses for an owner picture. */
export const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
/** Characters of the owner's words kept beside a picture (each sighting appends, up to this). */
export const MAX_CONTEXT_CHARS = 1200;

export type MediaStatus = 'draft' | 'current' | 'superseded';
export type MediaSource = 'owner' | 'agent' | 'file';
export type CaptionBy = 'haiku' | 'agent' | 'words';

export interface MediaRecord {
  id: string;
  /** Absolute path the picture was seen at (it may be gone later; `kept` then holds the copy). */
  picture: string;
  hash: string;
  mime: ImageMimeType;
  taken: string;
  session?: string;
  source: MediaSource;
  subjects: string[];
  status: MediaStatus;
  supersededBy?: string;
  currentAt?: string;
  supersededAt?: string;
  /** Vault-relative copy of a current picture (`media/files/<id>.<ext>`). */
  kept?: string;
  captionBy?: CaptionBy;
  captionUsd?: number;
  caption: string;
  /** The owner's (or agent's) words around the picture where it was seen. */
  context: string;
  /** A Studio asset's index picture (plan studio-video C6): which asset, kind and version it stands for. */
  asset?: MediaAsset;
  /** The prompt a generated version came from (cut to {@link MAX_CONTEXT_CHARS}). */
  prompt?: string;
  /** The asset's tags (at most {@link MAX_TAGS}, each a subject's canonical form). */
  tags?: string[];
  /** A video's length. */
  durationMs?: number;
}

export interface MediaAsset { slug: string; kind: 'image' | 'video'; version: number }
export const MAX_TAGS = 20;
const ASSET_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;

function readAssetField(v: unknown): MediaAsset | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const a = v as Record<string, unknown>;
  if (typeof a.slug !== 'string' || !ASSET_SLUG_RE.test(a.slug)) return undefined;
  if (a.kind !== 'image' && a.kind !== 'video') return undefined;
  if (typeof a.version !== 'number' || !Number.isInteger(a.version) || a.version < 1) return undefined;
  return { slug: a.slug, kind: a.kind, version: a.version };
}

export function cleanRecordTags(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = [...new Set(v.filter((t): t is string => typeof t === 'string').map(normalizeSubject).filter(Boolean))].slice(0, MAX_TAGS);
  return out.length ? out : undefined;
}

const ID_RE = /^[0-9a-f]{12}$/;

/** A subject's canonical form: lower case (Turkish-aware), letters and digits joined by `-`. */
export function normalizeSubject(s: string): string {
  // One name in any case gives one subject: I, İ and ı all fold to i (a Turkish lowercase would make
  // "IQ" `ıq`, an English one would make "İzmir" `i̇zmir`), then the rest lowercases plainly.
  const folded = s.normalize('NFC').replace(/[Iİı]/g, 'i').toLowerCase().normalize('NFC');
  return folded.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+/, '').slice(0, 80).replace(/-+$/, '');
}

/** The folders a picture may be read from: the project, the vault, Claude worktrees, temp. */
export function pictureRoots(contextRoot: string, home: string = homedir()): string[] {
  const roots = [dirname(contextRoot), contextRoot, join(home, '.claude-worktrees'), tmpdir(), '/tmp', '/private/tmp'];
  const out: string[] = [];
  for (const r of roots) {
    try { const real = realpathSync(r); if (!out.includes(real)) out.push(real); } catch { /* absent */ }
  }
  return out;
}

function within(root: string, abs: string): boolean {
  const rel = relative(root, abs);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

export interface PictureFile { abs: string; bytes: Buffer; mime: ImageMimeType; hash: string; id: string }

/**
 * The picture at `path` (absolute, or relative to the project) when it is safe to read: a regular
 * file, no symlink on it, its real path inside a {@link pictureRoots} folder, an image by its bytes,
 * non-empty and at most {@link MAX_PICTURE_BYTES}. Null otherwise. Never throws.
 */
export function readPictureFile(contextRoot: string, path: string, home?: string): PictureFile | null {
  try {
    if (!path || path.includes('\0')) return null;
    const abs = isAbsolute(path) ? resolve(path) : resolve(dirname(contextRoot), path);
    const st = lstatSync(abs);
    if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > MAX_PICTURE_BYTES) return null;
    const real = realpathSync(abs);
    if (!pictureRoots(contextRoot, home).some((r) => within(r, real))) return null;
    const bytes = readFileSync(real);
    const mime = sniffImageType(bytes);
    if (!mime) return null;
    const hash = createHash('sha256').update(bytes).digest('hex');
    return { abs, bytes, mime, hash, id: hash.slice(0, 12) };
  } catch {
    return null;
  }
}

function mediaDir(contextRoot: string): string { return join(contextRoot, MEDIA_DIR); }

function str(v: unknown): string | undefined { return typeof v === 'string' && v ? v : undefined; }

function parseRecord(id: string, raw: string): MediaRecord | null {
  let fm: { data: Record<string, unknown>; content: string };
  try { fm = matter(raw) as unknown as typeof fm; } catch { return null; }
  const d = fm.data;
  const picture = str(d.picture);
  const hash = str(d.hash);
  if (!picture || !hash) return null;
  const status = d.status === 'current' || d.status === 'superseded' ? d.status : 'draft';
  const source = d.source === 'agent' || d.source === 'file' ? d.source : 'owner';
  const body = fm.content;
  const section = (name: string): string => {
    const m = body.match(new RegExp(`^## ${name}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm'));
    return m ? m[1]!.trim() : '';
  };
  const captionBy = d.caption_by === 'haiku' || d.caption_by === 'agent' || d.caption_by === 'words' ? d.caption_by : undefined;
  return {
    id,
    picture,
    hash,
    mime: (str(d.mime) ?? 'image/png') as ImageMimeType,
    taken: str(d.taken) ?? '',
    session: str(d.session),
    source,
    subjects: Array.isArray(d.subjects) ? d.subjects.filter((s): s is string => typeof s === 'string').map(normalizeSubject).filter(Boolean) : [],
    status,
    supersededBy: str(d.superseded_by),
    currentAt: str(d.current_at),
    supersededAt: str(d.superseded_at),
    kept: str(d.kept),
    captionBy,
    captionUsd: typeof d.caption_usd === 'number' ? d.caption_usd : undefined,
    caption: section('Caption'),
    context: section('Words'),
    ...(readAssetField(d.asset) ? { asset: readAssetField(d.asset) } : {}),
    ...(str(d.prompt) ? { prompt: str(d.prompt)!.slice(0, MAX_CONTEXT_CHARS) } : {}),
    ...(cleanRecordTags(d.tags) ? { tags: cleanRecordTags(d.tags) } : {}),
    ...(typeof d.duration_ms === 'number' && Number.isFinite(d.duration_ms) && d.duration_ms >= 0 ? { durationMs: Math.round(d.duration_ms) } : {}),
  };
}

function serialize(r: MediaRecord): string {
  const data: Record<string, unknown> = {
    type: 'media',
    picture: r.picture,
    hash: r.hash,
    mime: r.mime,
    taken: r.taken,
    ...(r.session ? { session: r.session } : {}),
    source: r.source,
    subjects: r.subjects,
    status: r.status,
    ...(r.supersededBy ? { superseded_by: r.supersededBy } : {}),
    ...(r.currentAt ? { current_at: r.currentAt } : {}),
    ...(r.supersededAt ? { superseded_at: r.supersededAt } : {}),
    ...(r.kept ? { kept: r.kept } : {}),
    ...(r.captionBy ? { caption_by: r.captionBy } : {}),
    ...(r.captionUsd !== undefined ? { caption_usd: r.captionUsd } : {}),
    ...(r.asset ? { asset: { slug: r.asset.slug, kind: r.asset.kind, version: r.asset.version } } : {}),
    ...(r.prompt ? { prompt: r.prompt.slice(0, MAX_CONTEXT_CHARS) } : {}),
    ...(r.tags && r.tags.length ? { tags: r.tags.slice(0, MAX_TAGS) } : {}),
    ...(r.durationMs !== undefined ? { duration_ms: r.durationMs } : {}),
  };
  // A line of the text that starts like a section heading would cut the section on read.
  const safe = (t: string): string => t.trim().replace(/^##(?=\s)/gm, '#\u200b#');
  const body = `\n## Caption\n${safe(r.caption)}\n\n## Words\n${safe(r.context)}\n`;
  return matter.stringify(body, data);
}

/** One record by id, or null (missing, unsafe, unparseable). */
export function readRecord(contextRoot: string, id: string): MediaRecord | null {
  if (!ID_RE.test(id)) return null;
  const abs = safeVaultPath(contextRoot, `${MEDIA_DIR}/${id}.md`);
  if (!abs) return null;
  try { return parseRecord(id, readFileSync(abs, 'utf-8')); } catch { return null; }
}

/** Every record, oldest picture first (by `taken`, then id). Unsafe or broken files are skipped. */
export function listRecords(contextRoot: string): MediaRecord[] {
  let names: string[];
  try { names = readdirSync(mediaDir(contextRoot)); } catch { return []; }
  const out: MediaRecord[] = [];
  for (const name of names) {
    const m = name.match(/^([0-9a-f]{12})\.md$/);
    if (!m) continue;
    const r = readRecord(contextRoot, m[1]!);
    if (r) out.push(r);
  }
  return out.sort((a, b) => a.taken.localeCompare(b.taken) || a.id.localeCompare(b.id));
}

/** Write a record atomically. False when the target is unsafe (a symlink on the way). */
export function writeRecord(contextRoot: string, r: MediaRecord): boolean {
  if (!ID_RE.test(r.id)) return false;
  const dir = mediaDir(contextRoot);
  const abs = join(dir, `${r.id}.md`);
  if (!safeWriteTarget(contextRoot, abs)) return false;
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${r.id}.${process.pid}.${Date.now()}.tmp`);
  try {
    writeFileSync(tmp, serialize(r), 'utf-8');
    renameSync(tmp, abs);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* gone */ }
    throw e;
  }
  return true;
}

/**
 * Change a record from its CURRENT state on disk: re-read it, apply `patch`, write. Every write that
 * follows a wait (a model call) goes through here, so it never writes back a copy read before the
 * wait (an approval made meanwhile would be undone). Null when the record is gone or unwritable.
 */
export function updateRecord(contextRoot: string, id: string, patch: (fresh: MediaRecord) => MediaRecord | null): MediaRecord | null {
  const fresh = readRecord(contextRoot, id);
  if (!fresh) return null;
  const next = patch(fresh);
  if (!next) return fresh;
  return writeRecord(contextRoot, next) ? next : null;
}

export interface RecordInput {
  path: string;
  source?: MediaSource;
  session?: string;
  /** Words around the picture (the owner's message, the agent's line that showed it). */
  context?: string;
  subjects?: string[];
  caption?: string;
  captionBy?: CaptionBy;
  /** When it was seen; default now. */
  at?: string;
}

function mergeContext(prev: string, next: string | undefined): string {
  const add = (next ?? '').replace(/\s+/g, ' ').trim();
  if (!add || prev.includes(add)) return prev;
  const joined = prev ? `${prev}\n${add}` : add;
  return joined.length > MAX_CONTEXT_CHARS ? joined.slice(0, MAX_CONTEXT_CHARS) : joined;
}

/**
 * Record a picture (or add a new sighting's words to its record). The same bytes are one record;
 * a second sighting never resets the status, the caption or the first `taken`. Null when the
 * picture is not a safe readable image. Never throws.
 */
export function recordPicture(contextRoot: string, input: RecordInput): { record: MediaRecord; created: boolean } | null {
  const pic = readPictureFile(contextRoot, input.path);
  if (!pic) return null;
  try {
    const subjects = (input.subjects ?? []).map(normalizeSubject).filter(Boolean);
    const prev = readRecord(contextRoot, pic.id);
    if (prev) {
      const next: MediaRecord = {
        ...prev,
        subjects: [...new Set([...prev.subjects, ...subjects])],
        context: mergeContext(prev.context, input.context),
      };
      if (input.caption && (!prev.caption || prev.captionBy === 'words')) {
        next.caption = input.caption.trim();
        next.captionBy = input.captionBy ?? 'agent';
      }
      // A picture last seen at a path that is gone: point the record at where it is now.
      if (!existsSync(prev.picture)) next.picture = pic.abs;
      const changed = JSON.stringify(next) !== JSON.stringify(prev);
      if (changed && !writeRecord(contextRoot, next)) return null;
      return { record: next, created: false };
    }
    const record: MediaRecord = {
      id: pic.id,
      picture: pic.abs,
      hash: pic.hash,
      mime: pic.mime,
      taken: input.at ?? new Date().toISOString(),
      ...(input.session ? { session: input.session } : {}),
      source: input.source ?? 'owner',
      subjects: [...new Set(subjects)],
      status: 'draft',
      caption: (input.caption ?? '').trim(),
      ...(input.caption ? { captionBy: input.captionBy ?? 'agent' } : {}),
      context: mergeContext('', input.context),
    };
    if (!writeRecord(contextRoot, record)) return null;
    return { record, created: true };
  } catch {
    return null;
  }
}

/** A record named by id (or a unique id prefix of at least 6) or by a picture path. */
export function resolveRecord(contextRoot: string, ref: string, opts: { record?: boolean; session?: string } = {}): MediaRecord | null {
  const t = ref.trim();
  if (/^[0-9a-f]{6,12}$/.test(t)) {
    const hits = listRecords(contextRoot).filter((r) => r.id.startsWith(t));
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) return null;
  }
  const pic = readPictureFile(contextRoot, t);
  if (pic) {
    const r = readRecord(contextRoot, pic.id);
    if (r) return r;
    if (opts.record) return recordPicture(contextRoot, { path: t, session: opts.session })?.record ?? null;
    return null;
  }
  // The picture is gone from that path: match the path a record remembers.
  const abs = isAbsolute(t) ? resolve(t) : resolve(dirname(contextRoot), t);
  return listRecords(contextRoot).find((r) => r.picture === abs) ?? null;
}

/** Copy a picture into `media/files/<id>.<ext>`; the vault-relative path, or undefined. */
function keepCopy(contextRoot: string, r: MediaRecord): string | undefined {
  if (r.kept && safeVaultPath(contextRoot, r.kept)) return r.kept;
  const pic = readPictureFile(contextRoot, r.picture);
  if (!pic || pic.id !== r.id) return undefined;
  const rel = `${MEDIA_DIR}/${MEDIA_FILES_DIR}/${r.id}${EXT_BY_IMAGE_TYPE[pic.mime]}`;
  const abs = join(contextRoot, ...rel.split('/'));
  if (!safeWriteTarget(contextRoot, abs)) return undefined;
  try {
    mkdirSync(dirname(abs), { recursive: true });
    copyFileSync(pic.abs, abs);
    return rel;
  } catch {
    return undefined;
  }
}

/** Where to open a record's picture now: the original when it is still there, else the kept copy. */
export function picturePathOf(contextRoot: string, r: MediaRecord): string {
  if (existsSync(r.picture)) return r.picture;
  if (r.kept) {
    const abs = safeVaultPath(contextRoot, r.kept);
    if (abs) return abs;
  }
  return r.picture;
}

export interface MarkCurrentResult {
  current: MediaRecord;
  superseded: MediaRecord[];
  subject: string;
}

/**
 * Make `ref` the CURRENT picture of `subject`: every other record of that subject, and every record
 * named in `drafts`, becomes superseded with a pointer to it. A picture approved again after it was
 * superseded becomes current again (the one that replaced it is then superseded). Throws with a
 * plain sentence when the picture or subject cannot be used.
 */
export function markCurrent(
  contextRoot: string,
  ref: string,
  subjectRaw: string,
  opts: {
    drafts?: string[];
    session?: string;
    now?: Date;
    /**
     * 'subject' (the agent's `media current`, the default): every record that belongs to the subject,
     * plus the named drafts. 'drafts' (the unattended sleep scan): ONLY the named drafts; no other
     * record of the vault is touched, so a subject name two products share never reaches the other.
     */
    sweep?: 'subject' | 'drafts';
  } = {},
): MarkCurrentResult {
  const subject = normalizeSubject(subjectRaw);
  if (!subject) throw new Error('a subject is needed: what the picture shows (e.g. "kitup-funnel-paywall")');
  const cur = resolveRecord(contextRoot, ref, { record: true, session: opts.session });
  if (!cur) throw new Error(`no picture found for "${ref}" (a readable image path, or a record id)`);
  const at = (opts.now ?? new Date()).toISOString();
  const draftIds = new Set<string>();
  for (const d of opts.drafts ?? []) {
    const r = resolveRecord(contextRoot, d, { record: true, session: opts.session });
    if (!r) throw new Error(`no picture found for draft "${d}"`);
    if (r.id !== cur.id) draftIds.add(r.id);
  }
  const next: MediaRecord = {
    ...cur,
    subjects: [...new Set([subject, ...cur.subjects])],
    status: 'current',
    currentAt: at,
    supersededBy: undefined,
    supersededAt: undefined,
  };
  const kept = keepCopy(contextRoot, next);
  if (kept) next.kept = kept;
  if (!writeRecord(contextRoot, next)) throw new Error('the media folder is not writable here (a symlink on the way?)');
  const superseded: MediaRecord[] = [];
  for (const r of listRecords(contextRoot)) {
    if (r.id === cur.id) continue;
    // Only the records that BELONG to this subject (ownsSubject), whatever their status, and the
    // drafts the agent named. Another product's pictures, its final and its superseded drafts (and
    // their pointers) stay as they are.
    const swept = (opts.sweep ?? 'subject') === 'subject' && ownsSubject(r, subject);
    if (!swept && !draftIds.has(r.id)) continue;
    // A superseded picture keeps pointing at the newest current one of this subject.
    const s: MediaRecord = {
      ...r,
      subjects: [...new Set([...r.subjects, subject])],
      status: 'superseded',
      supersededBy: cur.id,
      supersededAt: r.status === 'superseded' && r.supersededAt ? r.supersededAt : at,
    };
    if (JSON.stringify(s) !== JSON.stringify(r) && !writeRecord(contextRoot, s)) continue;
    superseded.push(s);
  }
  return { current: next, superseded, subject };
}

/**
 * The subject a record BELONGS to: its first, most specific one. Status is per subject, so an
 * approval touches only the records that belong to its subject; a record that merely also carries
 * it (a generic "paywall" on another product's picture) is never stamped, unless named in --drafts.
 */
export function ownsSubject(r: MediaRecord, subject: string): boolean {
  return r.subjects[0] === subject;
}

/** True for a one-word subject ("paywall"): too generic to be applied without someone deciding. */
export function genericSubject(subject: string): boolean {
  return !subject.includes('-');
}

/** The current record a superseded one points to, following the chain (bounded), or null. */
export function currentOf(contextRoot: string, r: MediaRecord, byId?: Map<string, MediaRecord>): MediaRecord | null {
  let at: MediaRecord | null = r;
  for (let i = 0; i < 8 && at && at.status === 'superseded' && at.supersededBy; i++) {
    at = byId?.get(at.supersededBy) ?? readRecord(contextRoot, at.supersededBy);
  }
  return at && at.status === 'current' ? at : null;
}

/** Records whose picture is not yet described by a model or the agent. */
export function uncaptioned(contextRoot: string): MediaRecord[] {
  return listRecords(contextRoot).filter((r) => r.captionBy !== 'haiku' && r.captionBy !== 'agent');
}

/** For tests and `media show`: the record file's vault-relative path. */
export function recordRelPath(id: string): string { return `${MEDIA_DIR}/${id}.md`; }
