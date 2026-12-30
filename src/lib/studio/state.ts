/**
 * What Studio's screens draw (plan studio-video C7, C8): the Library (every asset and every Design
 * screen in one grid, grouped by date, searched by the picture store's own BM25) and one asset
 * (its versions, its render job, its view state and that state's copy). Pure reads.
 */
import { listWhiteboards, type WhiteboardSummary } from '../whiteboards/store.js';
import { openCommentCount } from '../whiteboards/comments.js';
import { designState, designStateInSlices, type DesignState } from '../whiteboards/design-state.js';
import { runInSlices, runSteps, type Steps } from '../slices.js';
import { listRecords } from '../media/store.js';
import { mediaSearch } from '../media/recall.js';
import { assetBoards, isProblem, readAsset, resolveAssetHome, type AssetHome, type AssetRow, type StudioAsset, type StudioProblem } from './asset.js';
import { movedAssets, movedScreen } from './moved.js';
import { listVersions, versionRecords, type VersionMeta } from './versions.js';
import { readJob, type RenderJob } from './render.js';
import { assetCopy, assetView, libraryCopy, libraryView, type AssetView, type LibraryView, type ViewCopy } from './view.js';
import { indexName, posterName } from './index.js';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type LibraryKind = 'all' | 'screen' | 'image' | 'video';

export interface LibraryItem {
  kind: 'screen' | 'image' | 'video';
  /** Asset slug, or `flow:<slug>` + screen key for a Design screen. */
  slug: string;
  screen?: { flow: string; key: string };
  title: string;
  /** The poster's URL (an asset with a version), else null (a screen or an empty asset). */
  thumb: string | null;
  when: string;
  openComments: number;
  version: number | null;
  /** The folders it sits in (assets only; a screen sits in its area). */
  folders?: string[];
  tags?: string[];
  problem?: string;
}

export interface LibraryState {
  view: LibraryView;
  copy: ViewCopy;
  query: string;
  kind: LibraryKind;
  counts: { all: number; screen: number; image: number; video: number };
  groups: { label: string; items: LibraryItem[] }[];
  /** Every folder with how many assets sit in it (the left list under Alanlar), by name. */
  folders: { name: string; count: number }[];
  /** The folder filter applied, or null. */
  folder: string | null;
  /** Only items with an open comment ("yorumu açık"). */
  open: boolean;
}

const DAY = 86_400_000;

/** "This week", "Last week", "Earlier this month", then the month's name. */
export function dateGroup(iso: string, now: Date = new Date()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'Earlier';
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const dow = (start.getDay() + 6) % 7; // Monday first
  const weekStart = start.getTime() - dow * DAY;
  if (t >= weekStart) return 'This week';
  if (t >= weekStart - 7 * DAY) return 'Last week';
  const d = new Date(t);
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return 'Earlier this month';
  return d.toLocaleString('en-US', { month: 'long', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

/** A poster's file time (ms), its URL's `t`: a new poster is a new URL, so the old one can be kept for good. Null: none. */
export function posterStamp(file: string): number | null {
  try { return Math.round(statSync(file).mtimeMs); } catch { return null; }
}

function* assetItems(contextRoot: string, boards: readonly WhiteboardSummary[], state: DesignState | null): Steps<LibraryItem[]> {
  // C7 studio-yapi: a moved image lives on as its design screen; it is listed nowhere while that screen exists.
  const rows = assetBoards(contextRoot, boards);
  let moved = new Map<string, unknown>();
  try { if (state) moved = movedAssets(contextRoot, state, rows); } catch { /* no design: nothing hidden */ }
  const out: LibraryItem[] = [];
  for (const row of rows) {
    if (moved.has(row.slug)) continue;
    yield;
    out.push(assetItem(contextRoot, row));
  }
  return out;
}

function assetItem(contextRoot: string, row: AssetRow): LibraryItem {
  const meta = isProblem(row.asset) ? {} : { ...(row.asset.folders?.length ? { folders: row.asset.folders } : {}), ...(row.asset.tags?.length ? { tags: row.asset.tags } : {}) };
  const note = !isProblem(row.asset) && row.asset.movedTo ? { problem: `moved screen not found: ${row.asset.movedTo}` } : {};
  const base = { slug: row.slug, title: row.name, openComments: openCommentCount(contextRoot, row.slug), ...meta, ...note };
  if (isProblem(row.asset)) return { ...base, kind: 'image' as const, thumb: null, when: row.updatedAt, version: null, problem: row.asset.problem };
  const home = resolveAssetHome(contextRoot, row.slug, row.asset);
  if (isProblem(home)) return { ...base, kind: row.asset.kind, thumb: null, when: row.updatedAt, version: null, problem: home.problem };
  const versions = listVersions(home);
  const pinned = currentOf(row.asset, versions.map((v) => v.n));
  const last = versions.find((v) => v.n === pinned) ?? versions[versions.length - 1];
  const posterAt = last ? posterStamp(join(home.local, posterName(home, last.n))) : null;
  return {
    ...base,
    kind: row.asset.kind,
    thumb: last && posterAt ? `/api/studio/assets/${encodeURIComponent(row.slug)}/thumb/${last.n}?t=${posterAt}` : null,
    when: versions[versions.length - 1]?.meta.at || row.updatedAt,
    version: last?.n ?? null,
  };
}

function screenItems(boards: readonly WhiteboardSummary[], state: DesignState | null): LibraryItem[] {
  if (!state) return [];
  const updated = new Map(boards.map((b) => [b.slug, b.updatedAt]));
  const out: LibraryItem[] = [];
  for (const f of state.flows) {
    for (const g of f.groups) for (const s of g.screens) {
      out.push({
        kind: 'screen', slug: `flow:${f.slug}:${s.key}`, screen: { flow: f.slug, key: s.key },
        // C3 takvim: the owner's plain title when the screen has one (and it is what a search finds).
        title: s.title ?? `${s.variant ? `${s.master} · ${s.variant}` : s.master}`, thumb: null,
        when: updated.get(f.slug) ?? '', openComments: s.commentCount, version: null,
      });
    }
  }
  return out;
}

/** The Library: search, kind chip, date groups. An empty query lists newest first. */
export function libraryState(contextRoot: string, opts: LibraryOptions = {}): LibraryState {
  return runSteps(librarySteps(contextRoot, opts));
}

/** {@link libraryState} for the server: the same answer, other requests let in between boards. */
export async function libraryStateInSlices(contextRoot: string, opts: LibraryOptions = {}): Promise<LibraryState> {
  // Leaves every board read and the design state current, so the pass below finds both.
  await designStateInSlices(contextRoot).catch(() => undefined);
  return runInSlices(librarySteps(contextRoot, opts));
}

export interface LibraryOptions { q?: string; kind?: LibraryKind; folder?: string | null; open?: boolean; now?: Date }

function* librarySteps(contextRoot: string, opts: LibraryOptions): Steps<LibraryState> {
  const q = (opts.q ?? '').trim().slice(0, 200);
  const kind = opts.kind ?? 'all';
  const folder = opts.folder?.trim() ? opts.folder.trim() : null;
  const open = opts.open === true;
  let state: DesignState | null = null;
  try { state = designState(contextRoot); } catch { /* no design: no screens, nothing hidden */ }
  yield;
  const boards = listWhiteboards(contextRoot);
  let all = [...yield* assetItems(contextRoot, boards, state), ...screenItems(boards, state)];
  const folderCount = new Map<string, number>();
  for (const i of all) for (const f of i.folders ?? []) folderCount.set(f, (folderCount.get(f) ?? 0) + 1);
  const folders = [...folderCount].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  if (folder) { const fl = folder.toLocaleLowerCase('tr'); all = all.filter((i) => (i.folders ?? []).some((f) => f.toLocaleLowerCase('tr') === fl)); }
  if (open) all = all.filter((i) => i.openComments > 0);
  const counts = {
    all: all.length,
    screen: all.filter((i) => i.kind === 'screen').length,
    image: all.filter((i) => i.kind === 'image').length,
    video: all.filter((i) => i.kind === 'video').length,
  };
  let items = kind === 'all' ? all : all.filter((i) => i.kind === kind);
  if (q) {
    const words = q.toLocaleLowerCase('tr').split(/\s+/).filter(Boolean);
    const byName = new Set(items.filter((i) => words.every((w) => i.title.toLocaleLowerCase('tr').includes(w) || i.slug.includes(w))).map((i) => i.slug));
    // What a picture SHOWS: the brain's picture search over the Studio records (caption, prompt, tags).
    const records = listRecords(contextRoot).filter((r) => r.asset);
    const hits = mediaSearch(contextRoot, q, { topK: 50, intent: true, records });
    const rank = new Map<string, number>();
    hits.forEach((h, i) => { if (h.record.asset && !rank.has(h.record.asset.slug)) rank.set(h.record.asset.slug, i); });
    items = items
      .filter((i) => byName.has(i.slug) || rank.has(i.slug))
      .sort((a, b) => (byName.has(b.slug) ? 1 : 0) - (byName.has(a.slug) ? 1 : 0) || (rank.get(a.slug) ?? 99) - (rank.get(b.slug) ?? 99));
  } else {
    items = [...items].sort((a, b) => b.when.localeCompare(a.when));
  }
  const groups: { label: string; items: LibraryItem[] }[] = [];
  if (q) {
    if (items.length) groups.push({ label: 'Results', items });
  } else {
    for (const it of items) {
      const label = dateGroup(it.when, opts.now);
      const g = groups.find((x) => x.label === label);
      if (g) g.items.push(it); else groups.push({ label, items: [it] });
    }
  }
  const kindTotal = kind === 'all' ? counts.all : counts[kind];
  const view = libraryView({ total: counts.all, kindTotal, shown: items.length, query: q, kind });
  return { view, copy: libraryCopy(view, kind, q), query: q, kind, counts, groups, folders, folder, open };
}

export interface AssetVersionRow extends VersionMeta { url: string; poster: string | null }

export interface AssetState {
  slug: string;
  title: string;
  kind: 'image' | 'video';
  view: AssetView;
  copy: ViewCopy;
  asset: StudioAsset | StudioProblem;
  /** A repo video: what Render runs (shown in its menu, S2). Dropped on the phone. */
  project?: { path: string; composition: string };
  versions: AssetVersionRow[];
  failed: VersionMeta[];
  job: RenderJob | null;
  canRender: boolean;
  openComments: number;
  /** The version shown as current: the one `studio version current` set, else the newest; null with none. */
  current: number | null;
  /** C7 studio-yapi: the design screen this image moved to, when it still exists (opening it opens the screen). */
  moved?: { flow: string; key: string };
}

export function assetHomeOf(contextRoot: string, slug: string): { row: NonNullable<ReturnType<typeof readAsset>>; asset: StudioAsset; home: AssetHome } | { problem: StudioProblem; row: ReturnType<typeof readAsset> } {
  const row = readAsset(contextRoot, slug);
  if (!row) return { problem: { problem: `no Studio asset '${slug}'`, fix: 'dreamcontext studio list' }, row: null };
  if (isProblem(row.asset)) return { problem: row.asset, row };
  const home = resolveAssetHome(contextRoot, slug, row.asset);
  if (isProblem(home)) return { problem: home, row };
  return { row, asset: row.asset, home };
}

/** One asset as its screen draws it. Null when there is no such asset. */
export function assetState(contextRoot: string, slug: string, opts: { phone?: boolean } = {}): AssetState | null {
  const out = assetStateOf(contextRoot, slug, opts);
  if (!out || isProblem(out.asset) || !out.asset.movedTo) return out;
  let hit: { flow: string; key: string } | null = null;
  try { hit = movedScreen(designState(contextRoot), out.asset.movedTo); } catch { hit = null; }
  return hit ? { ...out, moved: hit } : out;
}

function assetStateOf(contextRoot: string, slug: string, opts: { phone?: boolean }): AssetState | null {
  const r = assetHomeOf(contextRoot, slug);
  if (!r.row) return null;
  const row = r.row;
  const enc = encodeURIComponent(slug);
  if ('problem' in r) {
    const kind = isProblem(row.asset) ? 'image' : row.asset.kind;
    const view = assetView({ problem: true, versions: 0, job: null });
    return { slug, title: row.name, kind, view, copy: assetCopy(view, { kind, problem: r.problem.problem, fix: r.problem.fix }), asset: row.asset, versions: [], failed: [], job: null, canRender: false, openComments: openCommentCount(contextRoot, slug), current: null };
  }
  const { asset, home } = r;
  const versions = listVersions(home).map((v) => ({
    ...v.meta,
    url: `/api/studio/assets/${enc}/v/${v.n}`,
    poster: ((t) => (t ? `/api/studio/assets/${enc}/thumb/${v.n}?t=${t}` : null))(posterStamp(join(home.local, posterName(home, v.n)))),
  }));
  const failed = versionRecords(home).filter((m) => m.state === 'failed');
  const job = asset.kind === 'video' ? readJob(home) : null;
  const canRender = asset.kind === 'video' && asset.home === 'repo' && !opts.phone;
  const jobState = job && job.state !== 'done' ? job.state : null;
  const view = assetView({ problem: false, versions: versions.length, job: jobState });
  const copy = assetCopy(view, { kind: asset.kind, progress: job?.progress, n: job?.n, error: job?.error, canRender });
  return {
    slug, title: row.name, kind: asset.kind, view, copy, asset, versions, failed, job, canRender,
    openComments: openCommentCount(contextRoot, slug),
    current: currentOf(asset, versions.map((v) => v.n)),
    ...(home.project && !opts.phone ? { project: { path: home.project, composition: home.composition ?? '' } } : {}),
  };
}

/** The current version: the pinned one while it still exists, else the newest. */
export function currentOf(asset: StudioAsset, ns: number[]): number | null {
  if (asset.current && ns.includes(asset.current)) return asset.current;
  return ns.length ? ns[ns.length - 1]! : null;
}

export { indexName };
