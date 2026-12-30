/**
 * Studio assets (plan studio-video C1, S1): every image and video in Studio is a whiteboard with
 * `design-role: asset` and a `studio:` block in its frontmatter. The board brings the comment
 * file, its merge, "Send N to Claude", sync and the trash for free; the frontmatter says where the
 * asset's files live, never with an absolute path (a board syncs between Macs).
 *
 *   image  home: local   versions in <project>/.studio/<slug>/v<N>.<ext>
 *   video  home: repo    a Remotion project: `repo` (a linked repo's name or `~remotion`), `dir`
 *                        inside it, `composition`, `entry`; renders in <project dir>/out/studio/<slug>/r<N>.mp4
 *   video  home: local   an imported mp4 with no project: <project>/.studio/<slug>/r<N>.mp4
 *
 * S1: every relative path is resolved on THIS Mac (the linked repo table, `~/remotion`, the project
 * root) and must stay inside its root by `lstat` (no symlink) + `realpath`. Every file Studio
 * serves, reads or uploads comes through {@link resolveAssetFile}.
 */
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { resolveLinkedRepos } from '../linked-repos.js';
import { sniffImageType } from '../image-sniff.js';
import { assetFrontmatter, createWhiteboard, listWhiteboards, mutateWhiteboard, readWhiteboard, type WhiteboardSummary } from '../whiteboards/store.js';
import { DESIGN_ROLE_KEY } from '../whiteboards/design.js';
import { WhiteboardValidationError } from '../whiteboards/errors.js';

export const STUDIO_KEY = 'studio';
export const STUDIO_LOCAL_DIR = '.studio';
export type StudioKind = 'image' | 'video';

export interface StudioAsset {
  kind: StudioKind;
  home: 'local' | 'repo';
  repo?: string;
  dir?: string;
  composition?: string;
  entry?: string;
  timeline?: string;
  /** The asset's own pixel size (comments are clamped to it), once a version is known. */
  size?: [number, number];
  tags?: string[];
  /** The folders the owner (or Claude, asked to) filed it in; an asset can sit in several (wgordr 3). */
  folders?: string[];
  /** The version shown as current (`studio version current`); absent = the newest. */
  current?: number;
  /** The poster second of a video (ms), `studio render --poster`. */
  posterMs?: number;
  /** studio-yapi C7: the design screen this image moved to (`<flow>/<screen>`); the asset stays as its archive. */
  movedTo?: string;
}

export interface StudioProblem { problem: string; fix: string }

export const COMPOSITION_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
export const REMOTION_HOME = '~remotion';
const TAG_RE = /^[\p{L}\p{N} _-]{1,40}$/u;
export const MAX_TAGS = 20;

/** A relative path with no `..`, no absolute start, no NUL: the only shape a synced field may have. */
export function safeRel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim().replace(/\\/g, '/');
  if (!t || t.length > 300 || t.includes('\0') || isAbsolute(t) || /^[A-Za-z]:/.test(t) || t.startsWith('~')) return null;
  const parts = t.split('/').filter((p) => p && p !== '.');
  if (parts.length === 0 || parts.some((p) => p === '..')) return null;
  return parts.join('/');
}

const FOLDER_RE = /^[\p{L}\p{N} ._'-]{1,60}$/u;
export const MAX_FOLDERS = 20;

/** Folder names as written (case kept, trimmed), each once; a bad one is dropped. */
export function cleanFolders(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const out: string[] = [];
  for (const f of list) {
    if (typeof f !== 'string') continue;
    const v = f.trim().replace(/\s+/g, ' ');
    if (v && FOLDER_RE.test(v) && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
    if (out.length >= MAX_FOLDERS) break;
  }
  return out;
}

export function cleanTags(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const out: string[] = [];
  for (const t of list) {
    if (typeof t !== 'string') continue;
    const v = t.trim().toLowerCase();
    if (v && TAG_RE.test(v) && !out.includes(v)) out.push(v);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** The asset a board's frontmatter declares, or what is wrong with it and the command that fixes it. */
export function readStudio(frontmatter: Record<string, unknown> | null | undefined, slug = '<asset>'): StudioAsset | StudioProblem {
  const raw = frontmatter?.[STUDIO_KEY];
  if (frontmatter?.[DESIGN_ROLE_KEY] !== 'asset' || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { problem: 'this board is not a Studio asset', fix: `dreamcontext studio add <name> --kind image|video` };
  }
  const s = raw as Record<string, unknown>;
  if (s.kind !== 'image' && s.kind !== 'video') return { problem: 'the asset has no kind', fix: `dreamcontext studio set ${slug} --kind image|video` };
  const out: StudioAsset = { kind: s.kind, home: s.home === 'repo' ? 'repo' : 'local' };
  if (Array.isArray(s.size) && s.size.length === 2 && s.size.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)) out.size = [s.size[0] as number, s.size[1] as number];
  const tags = cleanTags(s.tags);
  if (tags.length) out.tags = tags;
  const folders = cleanFolders(s.folders);
  if (folders.length) out.folders = folders;
  if (typeof s.current === 'number' && Number.isInteger(s.current) && s.current >= 1) out.current = s.current;
  if (typeof s.posterMs === 'number' && Number.isFinite(s.posterMs) && s.posterMs >= 0) out.posterMs = Math.round(s.posterMs);
  if (typeof s.movedTo === 'string' && /^[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}(?::[a-z0-9][a-z0-9-]{0,63})?$/.test(s.movedTo)) out.movedTo = s.movedTo;
  if (out.home === 'local') return out;
  if (out.kind !== 'video') return { problem: 'only a video lives in a project', fix: `dreamcontext studio set ${slug} --home local` };
  if (typeof s.repo !== 'string' || !(s.repo === REMOTION_HOME || REPO_RE.test(s.repo))) return { problem: 'invalid repo name', fix: `dreamcontext studio set ${slug} --repo <linked repo name | ~remotion>` };
  out.repo = s.repo;
  const dir = s.dir === undefined || s.dir === '' ? null : safeRel(s.dir);
  if (s.dir !== undefined && s.dir !== '' && !dir) return { problem: 'the project folder is not a relative path inside the repo', fix: `dreamcontext studio set ${slug} --dir <folder inside the repo>` };
  if (dir) out.dir = dir;
  if (typeof s.composition !== 'string' || !COMPOSITION_RE.test(s.composition)) return { problem: 'the composition id is missing or invalid', fix: `dreamcontext studio set ${slug} --composition <id>` };
  out.composition = s.composition;
  const entry = s.entry === undefined ? 'src/index.ts' : safeRel(s.entry);
  if (!entry) return { problem: 'the entry file is not a relative path inside the project', fix: `dreamcontext studio set ${slug} --entry src/index.ts` };
  out.entry = entry;
  if (s.timeline !== undefined) {
    const tl = safeRel(s.timeline);
    if (!tl || !tl.endsWith('.json')) return { problem: 'the layer map is not a relative .json path inside the project', fix: `dreamcontext studio set ${slug} --timeline timeline.json` };
    out.timeline = tl;
  }
  return out;
}

export function isProblem(v: unknown): v is StudioProblem {
  return !!v && typeof v === 'object' && 'problem' in v;
}

/** The project folder the vault belongs to (where `.studio/` lives). */
export function projectRootOf(contextRoot: string): string {
  return dirname(contextRoot);
}

/** True when `abs`'s real path is `root` itself or inside it, with no symlink on `abs`. */
export function inside(root: string, abs: string): boolean {
  try {
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) return false;
    const r = realpathSync(root);
    const a = realpathSync(abs);
    if (a === r) return true;
    const rel = relative(r, a);
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}

/** No symlink on any folder from `root` down to `abs` (absent tail folders are fine). */
function noLinkOnPath(root: string, abs: string): boolean {
  const rel = relative(root, abs);
  if (rel.startsWith('..') || isAbsolute(rel)) return false;
  let p = root;
  for (const seg of rel.split(sep).filter(Boolean)) {
    p = join(p, seg);
    try { if (lstatSync(p).isSymbolicLink()) return false; } catch { return true; }
  }
  return true;
}

export interface AssetHome {
  kind: StudioKind;
  /** `<project>/.studio/<slug>` (index images, image versions, a local video's versions). */
  local: string;
  /** Where the numbered versions live. */
  versions: string;
  /** `v` for an image, `r` for a video. */
  prefix: 'v' | 'r';
  /** The Remotion project folder of a repo video. */
  project?: string;
  composition?: string;
  entry?: string;
  timeline?: string;
}

/**
 * Where a slug's files live on this Mac, or the problem and its fix. Nothing is created here
 * except nothing: callers that write make the folders (`ensureDir`).
 */
export function resolveAssetHome(contextRoot: string, slug: string, asset: StudioAsset, opts: { home?: string } = {}): AssetHome | StudioProblem {
  const projectRoot = projectRootOf(contextRoot);
  const local = join(projectRoot, STUDIO_LOCAL_DIR, slug);
  if (!noLinkOnPath(projectRoot, local)) return { problem: `${STUDIO_LOCAL_DIR}/${slug} is a symlink`, fix: `remove the link at ${STUDIO_LOCAL_DIR}/${slug}` };
  const prefix = asset.kind === 'image' ? 'v' as const : 'r' as const;
  if (asset.home === 'local') return { kind: asset.kind, local, versions: local, prefix };
  let repoRoot: string | null = null;
  if (asset.repo === REMOTION_HOME) {
    repoRoot = join(opts.home ?? homedir(), 'remotion');
  } else {
    const hit = resolveLinkedRepos(projectRoot, opts.home).find((r) => r.name === asset.repo);
    if (!hit) return { problem: `no linked repo named '${asset.repo}' in this project`, fix: `dreamcontext link add ${asset.repo} <path>` };
    if (!hit.path) return { problem: `the linked repo '${asset.repo}' is not on this Mac`, fix: `dreamcontext link add ${asset.repo} <path>` };
    repoRoot = hit.path;
  }
  if (!existsSync(repoRoot)) return { problem: `${asset.repo === REMOTION_HOME ? '~/remotion' : asset.repo} is not on this Mac`, fix: `dreamcontext studio set ${slug} --repo <linked repo name | ~remotion>` };
  const project = asset.dir ? join(repoRoot, ...asset.dir.split('/')) : repoRoot;
  if (!inside(repoRoot, project)) return { problem: `the project folder '${asset.dir ?? '.'}' is not a real folder inside ${asset.repo}`, fix: `dreamcontext studio set ${slug} --dir <folder inside the repo>` };
  const entry = join(project, ...(asset.entry ?? 'src/index.ts').split('/'));
  if (!inside(project, entry)) return { problem: `the entry '${asset.entry}' is not a file inside the project`, fix: `dreamcontext studio set ${slug} --entry src/index.ts` };
  const versions = join(project, 'out', 'studio', slug);
  if (!noLinkOnPath(project, versions)) return { problem: 'out/studio is a symlink', fix: `remove the link at out/studio in ${project}` };
  return {
    kind: asset.kind, local, versions, prefix, project, composition: asset.composition, entry,
    ...(asset.timeline ? { timeline: join(project, ...asset.timeline.split('/')) } : {}),
  };
}

export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp'];
export const VIDEO_EXTS = ['.mp4', '.m4v', '.mov', '.webm'];
export const AUDIO_EXTS = ['.mp3', '.m4a', '.wav', '.ogg'];
export const MEDIA_EXTS = [...IMAGE_EXTS, ...VIDEO_EXTS, ...AUDIO_EXTS];

/** An mp4 / mov by its bytes: `ftyp` at offset 4. */
export function sniffVideo(buf: Buffer): boolean {
  return buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp';
}

/** An audio file by its bytes: ID3/MPEG frame, RIFF WAVE, OggS, or an m4a `ftyp`. */
export function sniffAudio(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  if (buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1]! & 0xe0) === 0xe0)) return true;
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') return true;
  if (buf.toString('ascii', 0, 4) === 'OggS') return true;
  return sniffVideo(buf);
}

/** The first `n` bytes of a file (never the whole of a big video), or null. */
export function readHead(abs: string, n: number): Buffer | null {
  let fd: number | null = null;
  try {
    fd = openSync(abs, 'r');
    const buf = Buffer.alloc(n);
    const got = readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } catch {
    return null;
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* closed */ }
  }
}

/** The kind a file's bytes are (image, video, audio) when its extension agrees, else null. */
export function sniffMedia(abs: string): 'image' | 'video' | 'audio' | null {
  const ext = extname(abs).toLowerCase();
  const head = readHead(abs, 64);
  if (!head) return null;
  if (IMAGE_EXTS.includes(ext)) return sniffImageType(head) ? 'image' : null;
  if (VIDEO_EXTS.includes(ext)) return sniffVideo(head) || ext === '.webm' && head[0] === 0x1a ? 'video' : null;
  if (AUDIO_EXTS.includes(ext)) return sniffAudio(head) ? 'audio' : null;
  return null;
}

/**
 * S1: the one gate for every file Studio serves, reads for a layer, or uploads. `rel` is relative to
 * the asset's versions folder (`r5.mp4`), its local folder (`.studio/<slug>/index-r5.jpg` written as
 * `local:index-r5.jpg`) or the project's `public/` (`public:music/a.mp3`). A plain file, no
 * symlink, inside that root, with a media extension and bytes that match it. Null otherwise.
 */
export function resolveAssetFile(home: AssetHome, ref: string): { abs: string; media: 'image' | 'video' | 'audio' } | null {
  let root: string;
  let rest: string;
  if (ref.startsWith('local:')) { root = home.local; rest = ref.slice(6); }
  else if (ref.startsWith('public:')) {
    if (!home.project) return null;
    root = join(home.project, 'public');
    rest = ref.slice(7);
  } else { root = home.versions; rest = ref; }
  const rel = safeRel(rest);
  if (!rel) return null;
  if (!MEDIA_EXTS.includes(extname(rel).toLowerCase())) return null;
  const abs = join(root, ...rel.split('/'));
  try {
    const st = lstatSync(abs);
    if (!st.isFile() || st.isSymbolicLink()) return null;
  } catch {
    return null;
  }
  if (!noLinkOnPath(root, abs) || !inside(root, abs)) return null;
  const media = sniffMedia(abs);
  return media ? { abs, media } : null;
}

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/** `.studio/` is local: added once to the project's `.gitignore` (a missing file is created). */
export function ensureGitignored(contextRoot: string): void {
  const file = join(projectRootOf(contextRoot), '.gitignore');
  try {
    if (existsSync(file)) {
      if (lstatSync(file).isSymbolicLink()) return;
      const text = readFileSync(file, 'utf-8');
      if (/^\/?\.studio\/?\s*$/m.test(text)) return;
      appendFileSync(file, `${text.endsWith('\n') || text === '' ? '' : '\n'}.studio/\n`);
    } else {
      appendFileSync(file, '.studio/\n');
    }
  } catch { /* a read-only project: the folder is still local */ }
}

// ─── boards ───────────────────────────────────────────────────────────────

export interface AssetRow {
  slug: string;
  name: string;
  updatedAt: string;
  asset: StudioAsset | StudioProblem;
  description: string;
}

/**
 * Every asset board (C1), with its studio block read. A board that does not parse is a problem row.
 * `boards`: a list taken in this same tick, so it is not walked again.
 */
export function assetBoards(contextRoot: string, boards: readonly WhiteboardSummary[] = listWhiteboards(contextRoot)): AssetRow[] {
  const rows = boards.filter((b) => b.role === 'asset');
  return rows.map((b) => {
    let asset: StudioAsset | StudioProblem;
    try { asset = readStudio(assetFrontmatter(contextRoot, b.slug) ?? readWhiteboard(contextRoot, b.slug).board.frontmatter, b.slug); }
    catch (e) { asset = { problem: `the asset's board does not read: ${(e as Error).message}`, fix: `open whiteboards/${b.slug}` }; }
    return { slug: b.slug, name: b.name, updatedAt: b.updatedAt, asset, description: b.description };
  });
}

/** One asset by slug: its board's name and studio block, or null (no such asset board). */
export function readAsset(contextRoot: string, slug: string): AssetRow | null {
  let read;
  try { read = readWhiteboard(contextRoot, slug); } catch { return null; }
  if (read.board.frontmatter[DESIGN_ROLE_KEY] !== 'asset') return null;
  const name = typeof read.board.frontmatter.name === 'string' && read.board.frontmatter.name ? read.board.frontmatter.name : slug;
  let updatedAt = '';
  try { updatedAt = listWhiteboards(contextRoot).find((b) => b.slug === slug)?.updatedAt ?? ''; } catch { /* none */ }
  return {
    slug, name, updatedAt,
    asset: readStudio(read.board.frontmatter, slug),
    description: typeof read.board.frontmatter.description === 'string' ? read.board.frontmatter.description : '',
  };
}

export interface NewAssetInput {
  name: string;
  kind: StudioKind;
  repo?: string;
  dir?: string;
  composition?: string;
  entry?: string;
  timeline?: string;
  tags?: string[];
  description?: string;
}

/** The `studio:` block a new asset gets, checked as {@link readStudio} would read it. */
export function studioBlock(input: NewAssetInput): Record<string, unknown> {
  const block: Record<string, unknown> = { kind: input.kind, home: input.repo ? 'repo' : 'local' };
  if (input.repo) {
    if (input.kind !== 'video') throw new WhiteboardValidationError('only a video lives in a project (--repo)');
    block.repo = input.repo;
    if (input.dir) block.dir = input.dir;
    block.composition = input.composition;
    if (input.entry) block.entry = input.entry;
    if (input.timeline) block.timeline = input.timeline;
  }
  const tags = cleanTags(input.tags ?? []);
  if (tags.length) block.tags = tags;
  const check = readStudio({ [DESIGN_ROLE_KEY]: 'asset', [STUDIO_KEY]: block });
  if (isProblem(check)) throw new WhiteboardValidationError(check.problem);
  return block;
}

/** Make an asset board (no version yet). The `studio:` block is checked before the board exists. */
export async function createAssetBoard(contextRoot: string, input: NewAssetInput): Promise<string> {
  const block = studioBlock(input);
  const { slug } = createWhiteboard(contextRoot, input.name, input.description ?? '', { by: 'agent' });
  await mutateWhiteboard(contextRoot, slug, (board) => {
    board.frontmatter = { ...board.frontmatter, [DESIGN_ROLE_KEY]: 'asset', [STUDIO_KEY]: block };
  });
  setAsideEarlier(contextRoot, slug);
  return slug;
}

/**
 * A new asset starts empty. Its slug is free on the board side, but the per-slug folders of an
 * earlier asset under the same slug (trashed, deleted by hand, removed by a sync) can still be on
 * disk: their versions, proposals and render job would show as this asset's. They are moved aside,
 * never deleted, so a restore can still find them.
 */
function setAsideEarlier(contextRoot: string, slug: string): void {
  const row = readAsset(contextRoot, slug);
  if (!row || isProblem(row.asset)) return;
  const home = resolveAssetHome(contextRoot, slug, row.asset);
  const dirs = isProblem(home) ? [join(projectRootOf(contextRoot), STUDIO_LOCAL_DIR, slug)] : [...new Set([home.local, home.versions])];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const d of dirs) {
    try { if (lstatSync(d).isDirectory()) renameSync(d, `${d}.earlier-${stamp}`); } catch { /* not there: nothing to set aside */ }
  }
}

/** Change fields of an asset's `studio:` block (checked whole before it is written). */
export async function patchStudio(contextRoot: string, slug: string, patch: Record<string, unknown>): Promise<StudioAsset> {
  let out: StudioAsset | null = null;
  await mutateWhiteboard(contextRoot, slug, (board) => {
    if (board.frontmatter[DESIGN_ROLE_KEY] !== 'asset') throw new WhiteboardValidationError(`'${slug}' is not a Studio asset`);
    const prev = (board.frontmatter[STUDIO_KEY] ?? {}) as Record<string, unknown>;
    const next: Record<string, unknown> = { ...prev };
    for (const [k, v] of Object.entries(patch)) { if (v === undefined) continue; if (v === null) delete next[k]; else next[k] = v; }
    const check = readStudio({ [DESIGN_ROLE_KEY]: 'asset', [STUDIO_KEY]: next }, slug);
    if (isProblem(check)) throw new WhiteboardValidationError(check.problem);
    out = check;
    board.frontmatter = { ...board.frontmatter, [STUDIO_KEY]: next };
  });
  return out!;
}
