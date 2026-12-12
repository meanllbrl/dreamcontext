/**
 * The Threads widget's pictures for the Home Screen copy (plan threads-widget T4b, D14): an agent's
 * photo, a project's logo or a post's attached picture, made small on the Mac (120 px JPEG) and
 * sent inline as a data URI, so the Scriptable copy needs no second request and no key-bearing URL.
 *
 * Every file is found ONLY through the resolvers the app already trusts: a member's photo as
 * `GET /api/agents/:slug/photo` resolves it (`resolveMemberPhoto`, global agents included), the
 * logo as the phone's `/api/project-logo` does (`findContainedVaultLogo`), and an attachment as
 * the phone's agent-file route does (`resolveServablePath(contextRoot, path, { grants: false })`:
 * brain-relative, real path inside the project, app data refused). Then the real bytes must be a
 * picture (`imageKind`, magic bytes; an SVG never is) with sane dimensions (`sipsDims`, refused past
 * {@link MAX_SIDE}) before `sips` runs on the approved real path. Results are cached in their own
 * folder (`~/.dreamcontext/cache/threads-widget-img`, 0700, never a symlink), keyed by the real
 * path and its mtime, newest {@link KEEP} kept. Any failure is null: the face falls back to its
 * figure or initials, the chip to the file glyph.
 */
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { getAgent } from '../../lib/agents/store.js';
import { resolveMemberPhoto } from '../../lib/automations/store.js';
import { findContainedVaultLogo } from '../../lib/vault-logo.js';
import { imageKind, sipsConvert, sipsDims } from './widget-image.js';

export const THREADS_IMG_PX = 120;
/** A source past this many pixels on a side is refused before conversion (as App widget images). */
const MAX_SIDE = 12_000;
/** A source file past this size is not read at all. */
const MAX_SOURCE_BYTES = 40 * 1024 * 1024;
/** A made picture past this size is not sent (a 120 px JPEG is a few KB). */
const MAX_OUT_BYTES = 24 * 1024;
const KEEP = 200;

export type ThreadsImageSrc =
  | { kind: 'photo'; contextRoot: string; slug: string }
  | { kind: 'logo'; contextRoot: string }
  | { kind: 'attach'; contextRoot: string; path: string };

export interface ThreadsImageDeps {
  home: () => string;
  /** The phone's file guard (`resolveServablePath` with grants off). */
  servable: (contextRoot: string, path: string) => Promise<string | null>;
  dims: (input: string) => Promise<{ w: number; h: number } | null>;
  convert: (input: string, output: string, quality: number, px: number) => Promise<boolean>;
}

const realDeps: ThreadsImageDeps = {
  home: () => homedir(),
  // Loaded when first needed: the agent-file route's module is large, and only the Home Screen
  // answer needs it.
  servable: async (contextRoot, path) => {
    const { resolveServablePath } = await import('../routes/agent-chat.js');
    const r = resolveServablePath(contextRoot, path, { grants: false });
    return 'abs' in r && !('deny' in r) ? r.abs : null;
  },
  dims: sipsDims,
  convert: sipsConvert,
};

let deps: ThreadsImageDeps = realDeps;
export function setThreadsImageDepsForTests(next: Partial<ThreadsImageDeps> | null): void {
  deps = next ? { ...realDeps, ...next } : realDeps;
}

export function threadsImgDir(home: string): string {
  return join(home, '.dreamcontext', 'cache', 'threads-widget-img');
}

/** The cache folder, made 0700; refused when it (or its parent) is a symlink. */
function ensureDir(home: string): string {
  const parent = join(home, '.dreamcontext', 'cache');
  const dir = threadsImgDir(home);
  for (const d of [parent, dir]) {
    try { if (lstatSync(d).isSymbolicLink()) throw new Error('symlinked cache folder'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (lstatSync(dir).isSymbolicLink() || lstatSync(parent).isSymbolicLink()) throw new Error('symlinked cache folder');
  try { chmodSync(dir, 0o700); } catch { /* best effort */ }
  return dir;
}

/** The real path a source names, through the app's own resolver for that kind, or null. */
async function resolveSource(src: ThreadsImageSrc): Promise<string | null> {
  try {
    if (src.kind === 'photo') {
      const agent = getAgent(src.contextRoot, src.slug);
      return agent ? resolveMemberPhoto(src.contextRoot, agent.slug, agent.photo) : null;
    }
    if (src.kind === 'logo') return findContainedVaultLogo(src.contextRoot)?.path ?? null;
    return await deps.servable(src.contextRoot, src.path);
  } catch {
    return null;
  }
}

function head(path: string, n: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(n);
    const got = readSync(fd, b, 0, n, 0);
    return b.subarray(0, got);
  } finally { closeSync(fd); }
}

/** Keep the newest {@link KEEP} pictures (by mtime); the rest go. */
function prune(dir: string): void {
  try {
    const files = readdirSync(dir).filter((f) => /^[0-9a-f]{64}\.jpg$/.test(f))
      .map((f) => { try { return { f, t: lstatSync(join(dir, f)).mtimeMs }; } catch { return null; } })
      .filter((x): x is { f: string; t: number } => !!x)
      .sort((a, b) => b.t - a.t);
    for (const x of files.slice(KEEP)) rmSync(join(dir, x.f), { force: true });
  } catch { /* nothing to prune */ }
}

/**
 * One picture as `data:image/jpeg;base64,…` (120 px), or null for anything that is not a real,
 * contained picture of sane size. Never throws.
 */
export async function threadsWidgetImage(src: ThreadsImageSrc): Promise<string | null> {
  try {
    const found = await resolveSource(src);
    if (!found) return null;
    const real = realpathSync(found);
    const st = statSync(real);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_SOURCE_BYTES) return null;
    if (!imageKind(head(real, 16))) return null;
    const home = deps.home();
    const dir = ensureDir(home);
    const name = `${createHash('sha256').update(`${real}\0${st.mtimeMs}\0${st.size}`).digest('hex')}.jpg`;
    const out = join(dir, name);
    let have = false;
    try { const o = lstatSync(out); have = o.isFile() && !o.isSymbolicLink(); } catch { have = false; }
    if (!have) {
      const d = await deps.dims(real);
      if (!d || d.w <= 0 || d.h <= 0 || d.w > MAX_SIDE || d.h > MAX_SIDE) return null;
      const tmp = join(dir, `.out-${randomBytes(8).toString('hex')}.jpg`);
      try {
        if (!(await deps.convert(real, tmp, 70, THREADS_IMG_PX))) return null;
        const t = lstatSync(tmp);
        if (!t.isFile() || t.size <= 0 || t.size > MAX_OUT_BYTES) return null;
        chmodSync(tmp, 0o600);
        renameSync(tmp, out);
      } finally {
        rmSync(tmp, { force: true });
      }
      prune(dir);
    }
    const realOut = realpathSync(out);
    if (!realOut.startsWith(realpathSync(dir) + sep)) return null;
    const bytes = readFileSync(realOut);
    if (imageKind(bytes) !== 'jpeg' || bytes.length > MAX_OUT_BYTES) return null;
    return `data:image/jpeg;base64,${bytes.toString('base64')}`;
  } catch {
    return null;
  }
}

/** Run `fn` over `items`, at most `limit` at once (D14: concurrency 2). */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}
