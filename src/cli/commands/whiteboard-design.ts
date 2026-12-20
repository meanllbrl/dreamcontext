/**
 * `dreamcontext whiteboard design …` (C8, C10, C11): themes, masters and instances on a design
 * board. Every write goes through `mutateWhiteboard` (one lock per call) with the same board-scope
 * asserts as `add`; `--shot` photographs every section a write reached AFTER the lock is released.
 */
import type { Command } from 'commander';
import { closeSync, constants as fsc, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import chalk from 'chalk';
import { ensureContextRoot } from '../../lib/context-path.js';
import { success, info } from '../../lib/format.js';
import { authoredSecretHit } from '../../lib/telegram/render.js';
import { AGENT_SCRATCH_ENV } from '../../lib/automations/types.js';
import { WhiteboardValidationError } from '../../lib/whiteboards/errors.js';
import { listComments } from '../../lib/whiteboards/comments.js';
import { mutateWhiteboard, readWhiteboard, type MutateResult } from '../../lib/whiteboards/store.js';
import { liveElements } from '../../lib/whiteboards/ops.js';
import { boardSections, type BoardSection } from '../../lib/whiteboards/sections.js';
import {
  BoardShotError, measureDesignPages, pickInDesignPage, shootBoard,
  type BoardShots, type MeasureRequest, type MeasureResult, type PickResult, type ShootOptions,
} from '../../lib/whiteboards/board-shots.js';
import {
  BOARD_SOURCE_ID,
  DESIGN_STATES,
  boardDesignRole,
  affectedBy,
  affectedByLibrary,
  boardDesignOf,
  designElementsOf,
  directUses,
  libraryName,
  libraryUsage,
  masterEntryOf,
  parseRef,
  refText,
  useKey,
  designBodyBox,
  designDocument,
  designLayout,
  designPageOf,
  designRoleOf,
  expandUse,
  parseMasterSource,
  pinToFrame,
  printMasterSource,
  resolveTheme,
  themeCss,
  type DesignChange,
  type DesignLevel,
  type DesignMaster,
  type DesignUse,
  DESIGN_LEVELS,
  MASTER_NAME_RE,
  THEME_NAME_RE,
} from '../../lib/whiteboards/design.js';
import {
  PRESET_FALLBACK,
  affectedSections,
  applyFits,
  designProblems,
  fitTargets,
  type FitChange,
  type FitTarget,
  fillStandardKeys,
  inheritedKeys,
  initDesign,
  isDesignBoard,
  markDesign,
  masterUsage,
  notDesignBoard,
  parseThemeFile,
  placeUses,
  relinkAddToLibrary,
  relinkBoard,
  relinkPlan,
  relinkFromLibrary,
  relinkFromLibraryPlan,
  clearThemeSource,
  setThemeSource,
  themeSourcePlan,
  setTokens,
  type RelinkPlan,
  type LibraryRelinkPlan,
  upsertMaster,
  upsertTheme,
} from '../../lib/whiteboards/design-ops.js';
import { chainUsers, cyclingLibraries, designWithLibraries, libraryUsers, loadLibrary, reachLine, type LibraryUser } from '../../lib/whiteboards/design-libraries.js';
import { boardDuplicates, duplicateLines, hasDuplicates, isArchiveBoard, repeatMessage, similarMasters, themeInName } from '../../lib/whiteboards/design-duplicates.js';
import { registerDesignMerge } from './whiteboard-design-merge.js';
import { withRoleBoards } from '../../lib/whiteboards/design-roles.js';
import { keepBeforeUpsert } from '../../lib/whiteboards/design-versions.js';

/** What `whiteboard.ts` lends this group (its module-local guards). */
export interface DesignCliHelpers {
  run: <A extends unknown[]>(fn: (...args: A) => Promise<void> | void) => (...args: A) => Promise<void>;
  assertBoardInScope: (slug: string) => void;
  assertFileInScope: (file: string, flag?: string) => string;
  assertOutDirInScope: (out: string) => string;
  noteOwnWrite: (root: string, slug: string, res: MutateResult, touched: readonly string[]) => void;
}

/** The camera and the picker, swappable by tests (a fake shooter, a fake page). */
export const designShotHooks: {
  shoot: (opts: ShootOptions) => Promise<BoardShots>;
  pick: (opts: Parameters<typeof pickInDesignPage>[0]) => Promise<PickResult>;
  measure: (pages: readonly MeasureRequest[]) => Promise<MeasureResult[]>;
} = { shoot: shootBoard, pick: pickInDesignPage, measure: (pages) => measureDesignPages(pages) };

/** A design source file: at most this big. */
const MAX_DESIGN_FILE = 512 * 1024;

const collect = (v: string, prev: string[]) => [...prev, v];

function readDesignFile(h: DesignCliHelpers, file: string, flag: string): string {
  const path = h.assertFileInScope(file, flag);
  let st;
  try {
    st = lstatSync(path);
  } catch (err) {
    throw new WhiteboardValidationError(`cannot read ${flag} '${file}': ${(err as Error).message}`);
  }
  if (st.isSymbolicLink()) throw new WhiteboardValidationError(`${flag} '${file}' is a symlink; give the file itself`);
  if (!st.isFile()) throw new WhiteboardValidationError(`${flag} '${file}' is not a file`);
  if (st.size > MAX_DESIGN_FILE) throw new WhiteboardValidationError(`${flag} '${file}' is over ${MAX_DESIGN_FILE / 1024} KiB`);
  const text = readFileSync(path, 'utf-8');
  if (authoredSecretHit(text)) throw new WhiteboardValidationError(`${flag} '${file}' holds text that looks like a secret (a key or a token); nothing was written`);
  return text;
}

function parseProps(list: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of list) {
    const i = raw.indexOf('=');
    if (i <= 0) throw new WhiteboardValidationError(`--prop takes key=value (got '${raw}')`);
    out[raw.slice(0, i)] = raw.slice(i + 1);
  }
  return out;
}

function parseLang(raw: string | undefined): 'en' | 'tr' {
  if (raw === undefined || raw === 'en') return 'en';
  if (raw === 'tr') return 'tr';
  throw new WhiteboardValidationError(`--lang is en or tr (got '${raw}')`);
}

/** --lang for a new section's title; absent = the board's own title language. */
function optionalLang(raw: string | undefined): 'en' | 'tr' | undefined {
  return raw === undefined ? undefined : parseLang(raw);
}

function parseLevel(raw: string | undefined): DesignLevel | undefined {
  if (raw === undefined) return undefined;
  if (!(DESIGN_LEVELS as readonly string[]).includes(raw)) throw new WhiteboardValidationError(`--level is one of ${DESIGN_LEVELS.join(', ')} (got '${raw}')`);
  return raw as DesignLevel;
}

/** The board's frontmatter, for the mark gate (read once before the write; the write re-checks under the lock). */
function assertMarked(board: { frontmatter: Record<string, unknown> }, slug: string): void {
  if (!isDesignBoard(board.frontmatter)) throw new WhiteboardValidationError(notDesignBoard(slug));
}

// ─── --shot ──────────────────────────────────────────────────────────────────

interface ShotOpts { shot?: boolean; out?: string; json?: boolean }

function shotDir(h: DesignCliHelpers, slug: string, out: string | undefined): string {
  if (out !== undefined) return h.assertOutDirInScope(out);
  const scratch = process.env[AGENT_SCRATCH_ENV]?.trim();
  const dir = join(scratch || tmpdir(), `dc-design-${slug}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Photograph each section that holds a card the write reached (D11), with reduced motion, after
 * the board lock is released. No browser: the write stands, "shot skipped", exit 0.
 */
async function shootSections(h: DesignCliHelpers, root: string, slug: string, sections: readonly BoardSection[], opts: ShotOpts): Promise<{ files: string[]; skipped?: string; ms: number }> {
  const t0 = Date.now();
  if (!opts.shot || sections.length === 0) return { files: [], ms: 0 };
  const dir = shotDir(h, slug, opts.out);
  const pad = 40;
  const plans = sections.map((s) => {
    const region = { x: s.bbox.x - pad, y: s.bbox.y - pad, w: s.bbox.w + 2 * pad, h: s.bbox.h + 2 * pad };
    return { region, ids: new Set(s.ids), width: Math.round(Math.min(2400, Math.max(1000, region.w))) };
  });
  try {
    const shots = await designShotHooks.shoot({ contextRoot: root, slug, plans, reducedMotion: true });
    const tag = stamp();
    const files = shots.shots.map((s, i) => {
      const name = (sections[i].tag ?? sections[i].id).replace(/[^A-Za-z0-9_-]+/g, '-');
      const file = join(dir, `${name}-${tag}.png`);
      writeFileSync(file, s.png);
      return file;
    });
    return { files, ms: Date.now() - t0 };
  } catch (err) {
    if (err instanceof BoardShotError) return { files: [], skipped: err.message, ms: Date.now() - t0 };
    throw err;
  }
}

function printShots(r: { files: string[]; skipped?: string; ms: number }, opts: ShotOpts): void {
  if (!opts.shot || opts.json) return;
  if (r.skipped) { console.log(chalk.yellow('⚠') + ` shot skipped: ${r.skipped}`); return; }
  if (r.files.length === 0) { console.log(chalk.dim('  shot: no section holds a card this write reached')); return; }
  console.log(`shot ${r.files.length} section${r.files.length === 1 ? '' : 's'} in ${(r.ms / 1000).toFixed(1)}s (read each PNG):`);
  for (const f of r.files) console.log(`  ${f}`);
}

/**
 * The boards a change on library `lib` reaches (D8): a master's users, the shared CSS's users; a
 * token change reaches only the boards taking their themes from it (T1; D3 otherwise).
 */
function libraryReach(root: string, lib: string, change: DesignChange): LibraryUser[] {
  // Atomik zincir: down the whole chain (an atom reaches molecules, organisms and the screens).
  return chainUsers(root, lib, change);
}

/**
 * Atomik zincir: `slug` may name a library only when that library does not already reach `slug`
 * (a chain goes one way: tokens -> atoms -> molecules -> organisms -> screens). Refused before any
 * write, naming the library and the way out.
 */
function assertNoLibraryCycle(root: string, slug: string, libs: Iterable<string>): void {
  const back = cyclingLibraries(root, slug, libs);
  if (back.length) throw new WhiteboardValidationError(`${back.join(', ')} already use${back.length === 1 ? 's' : ''} ${slug} (directly or down its chain): drawing ${back.length === 1 ? 'it' : 'them'} here would be a library cycle. A chain goes one way (tokens -> atoms -> molecules -> organisms -> screens); move the shared part down the chain`);
}

/** The library slugs a master's HTML names (`<dc-use master="lib/x">`), its own board left out. */
function htmlLibraries(html: string, slug: string): string[] {
  return directUses(html).map((raw) => parseRef(raw)?.lib).filter((l): l is string => !!l && l !== slug);
}

/** On one using board: the sections holding a card a library change reaches. */
function usingBoardReach(root: string, userSlug: string, lib: string, change: DesignChange): { ids: string[]; sections: BoardSection[] } {
  const { board } = readWhiteboard(root, userSlug);
  const ids = affectedByLibrary(designWithLibraries(root, board, userSlug), lib, change);
  return affectedSections(board, { ids });
}

// ─── tall screens ────────────────────────────────────────────────────────────

interface FitRun { changes: FitChange[]; measured: number; skipped?: string }

/** Measure targets in a browser; a missing browser is `skipped`, never an error. */
async function measureTargets(targets: readonly FitTarget[]): Promise<{ heights: number[]; skipped?: string }> {
  if (!targets.length) return { heights: [] };
  try {
    const r = await designShotHooks.measure(targets.map((t) => ({ html: t.html, width: t.width, height: t.height })));
    return { heights: r.map((x) => x.height) };
  } catch (err) {
    // Any failure (no browser, a page that hangs, the browser closing) leaves the write standing.
    return { heights: [], skipped: (err as Error).message };
  }
}

/**
 * Grow every screen or frame card among `ids` (null: the whole board) whose content is taller
 * than its device height into one tall frame, and back when it fits (owner, 2026-12-06). Only
 * cards whose page changed since their last measurement are measured.
 */
async function fitCards(h: DesignCliHelpers, root: string, slug: string, ids: readonly string[] | null): Promise<FitRun> {
  const targets = fitTargets(readWhiteboard(root, slug).board, ids).filter((t) => t.storedKey !== t.key);
  if (!targets.length) return { changes: [], measured: 0 };
  const m = await measureTargets(targets);
  if (m.skipped) return { changes: [], measured: 0, skipped: m.skipped };
  let changes: FitChange[] = [];
  const res = await mutateWhiteboard(root, slug, (board) => {
    changes = applyFits(board, targets.map((t, i) => ({ id: t.id, key: t.key, height: m.heights[i] })));
  });
  if (res.changed) h.noteOwnWrite(root, slug, res, [...new Set(changes.flatMap((c) => [c.id, ...c.moved]))]);
  return { changes, measured: targets.length };
}

function fitLines(r: FitRun): string[] {
  const out: string[] = [];
  for (const c of r.changes) {
    if (c.to === c.from) continue;
    const moved = c.moved.length ? `; moved ${c.moved.length} item${c.moved.length === 1 ? '' : 's'} below it in its column` : '';
    out.push(c.to > c.device
      ? chalk.green('↕') + ` ${c.label} (${c.id}) is one tall frame now: content is ${c.to - c.device}px taller than its ${c.device}px device height, drawn ${c.to}px tall${moved}`
      : chalk.green('↕') + ` ${c.label} (${c.id}) fits its device height again (${c.to}px)`);
  }
  if (r.skipped) out.push(chalk.yellow('⚠') + ` screen heights not measured: ${r.skipped}`);
  return out;
}

/**
 * Clipped screens for `design list`: a card whose page changed since its last measurement is
 * measured now (read-only); one whose content is taller than the height it is drawn at is a
 * problem. No browser: `unchecked` names the cards that could not be measured.
 */
async function clippedScreens(board: Parameters<typeof fitTargets>[0], slug: string): Promise<{ problems: { code: string; message: string; ids: string[] }[]; unchecked: string[]; skipped?: string }> {
  const stale = fitTargets(board).filter((t) => t.storedKey !== t.key);
  if (!stale.length) return { problems: [], unchecked: [] };
  const m = await measureTargets(stale);
  if (m.skipped) return { problems: [], unchecked: stale.map((t) => t.id), skipped: m.skipped };
  const problems = stale.flatMap((t, i) => (m.heights[i] > t.current + 1
    ? [{ code: 'clipped-screen', message: `${t.label} (${t.id}): content is ${m.heights[i] - t.current}px taller than the frame, clipped; run \`dreamcontext whiteboard design fit ${slug}\``, ids: [t.id] }]
    : []));
  return { problems, unchecked: [] };
}

/**
 * A write's tail: tall screens, shots, problems, JSON. `libChange` is the change as other boards see it when
 * this board is their library (D8): the reach line, and with --shot every using board's affected
 * sections (one shot run per board, after every lock is released).
 */

async function finishWrite(
  h: DesignCliHelpers, root: string, slug: string, change: DesignChange | { ids: string[] }, opts: ShotOpts,
  json: Record<string, unknown>, lines: string[], libChange?: DesignChange,
): Promise<void> {
  const fit = await fitCards(h, root, slug, affectedSections(readWhiteboard(root, slug).board, change).ids);
  const { board } = readWhiteboard(root, slug);
  const reach = affectedSections(board, change);
  const shots = await shootSections(h, root, slug, reach.sections, opts);
  const users = libChange ? libraryReach(root, slug, libChange) : [];
  const userShots: { slug: string; files: string[]; skipped?: string }[] = [];
  if (opts.shot && libChange) {
    for (const u of users) {
      const r = usingBoardReach(root, u.slug, slug, libChange);
      const s = await shootSections(h, root, u.slug, r.sections, opts);
      userShots.push({ slug: u.slug, files: s.files, ...(s.skipped ? { skipped: s.skipped } : {}) });
    }
  }
  // Style nags (a literal colour or duration) go last, so what breaks a page (a shared class, a
  // missing library) is in the few lines printed.
  const STYLE_NAG = new Set(['literal-color', 'literal-motion']);
  const problems = designProblems(board, designWithLibraries(root, board, slug))
    .map((p, i) => ({ p, i })).sort((x, y) => (+STYLE_NAG.has(x.p.code) - +STYLE_NAG.has(y.p.code)) || x.i - y.i).map((x) => x.p);
  if (opts.json) {
    console.log(JSON.stringify({
      ...json, affected: reach.ids, sections: reach.sections.map((s) => s.id), shots: [...shots.files, ...userShots.flatMap((u) => u.files)],
      fits: fit.changes, ...(fit.skipped ? { fitSkipped: fit.skipped } : {}),
      ...(shots.skipped ? { shotSkipped: shots.skipped } : {}), ...(users.length ? { alsoReaches: users } : {}), problems,
    }, null, 2));
    return;
  }
  for (const l of lines) console.log(l);
  for (const l of fitLines(fit)) console.log(`  ${l}`);
  console.log(chalk.dim(`  reaches ${reach.ids.length} card${reach.ids.length === 1 ? '' : 's'} in ${reach.sections.length} section${reach.sections.length === 1 ? '' : 's'}${reach.sections.length ? `: ${reach.sections.map((s) => s.title || s.id).join(', ')}` : ''}`));
  const line = reachLine(users);
  if (line) console.log(chalk.cyan(`  also reaches (library): ${line}`));
  printShots({ ...shots, files: [...shots.files, ...userShots.flatMap((u) => u.files)] }, opts);
  for (const u of userShots) if (u.skipped) console.log(chalk.yellow('⚠') + ` shot of ${u.slug} skipped: ${u.skipped}`);
  if (problems.length) {
    console.log(chalk.yellow(`  ${problems.length} design problem${problems.length === 1 ? '' : 's'} on the board (design list ${slug}):`));
    for (const p of problems.slice(0, 8)) console.log(`    - ${p.message}`);
    if (problems.length > 8) console.log(`    … ${problems.length - 8} more`);
  }
}

// ─── show --all ──────────────────────────────────────────────────────────────

/**
 * `design show <board> --all --raw --out <dir>`: every master (`<name>.html`, the same text as
 * `show --raw`) and theme (`<name>.theme.json`) of the board, from ONE read. The folder passes the
 * same check as every `--out` folder (never a symlink, a board agent only in its own folders);
 * a file that is already there is overwritten only when it is a plain file, never through a link.
 */
function dumpAll(h: DesignCliHelpers, root: string, slug: string, name: string | undefined, opts: { raw?: boolean; out?: string; expanded?: boolean; json?: boolean }): void {
  if (name !== undefined) throw new WhiteboardValidationError('--all takes no name');
  if (!opts.raw || opts.out === undefined) throw new WhiteboardValidationError('--all writes source files: give --raw --out <dir>');
  if (opts.expanded) throw new WhiteboardValidationError('--all goes with --raw, not --expanded');
  const t0 = Date.now();
  const { board } = readWhiteboard(root, slug);
  const d = boardDesignOf(board.elements, null, slug);
  const dir = h.assertOutDirInScope(opts.out);
  // A file name comes from board content (a hand-edited or synced board is never re-checked on
  // read): only a name the name rule accepts becomes a file, so a file never lands outside `dir`.
  // Every check runs before the first write: a refusal leaves no half-written folder.
  const plan: { name: string; kind: 'master' | 'theme'; file: string; text: string }[] = [];
  const skipped: { name: string; kind: 'master' | 'theme' }[] = [];
  for (const [n, m] of d.masters) {
    if (!MASTER_NAME_RE.test(n)) { skipped.push({ name: n.slice(0, 80), kind: 'master' }); continue; }
    const text = printMasterSource(m.master, m.html);
    plan.push({ name: n, kind: 'master', file: join(dir, `${n}.html`), text: text + (text.endsWith('\n') ? '' : '\n') });
  }
  for (const [n, t] of d.themes) {
    if (!THEME_NAME_RE.test(n)) { skipped.push({ name: n.slice(0, 80), kind: 'theme' }); continue; }
    const { name: _n, ...rest } = t.theme;
    plan.push({ name: n, kind: 'theme', file: join(dir, `${n}.theme.json`), text: JSON.stringify(rest, null, 2) + '\n' });
  }
  for (const p of plan) {
    let st;
    try { st = lstatSync(p.file); } catch { st = null; }
    if (st && (st.isSymbolicLink() || !st.isFile())) throw new WhiteboardValidationError(`--out: '${p.file.slice(dir.length + 1)}' is already there and is not a plain file; nothing was written`);
  }
  const files: { name: string; kind: 'master' | 'theme'; file: string }[] = [];
  for (const p of plan) {
    // O_NOFOLLOW: a link planted after the check is refused, never followed.
    const fd = openSync(p.file, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_TRUNC | fsc.O_NOFOLLOW, 0o644);
    try { writeFileSync(fd, p.text); } finally { closeSync(fd); }
    files.push({ name: p.name, kind: p.kind, file: p.file });
  }
  const masters = files.filter((f) => f.kind === 'master').length;
  const themes = files.length - masters;
  const ms = Date.now() - t0;
  if (opts.json) { console.log(JSON.stringify({ slug, dir, masters, themes, files, skipped, ms }, null, 2)); return; }
  console.log(chalk.green('✓') + ` Wrote ${masters} master${masters === 1 ? '' : 's'} and ${themes} theme${themes === 1 ? '' : 's'} of ${slug} to ${dir} (${ms} ms)`);
  for (const s of skipped) console.log(chalk.yellow('!') + ` Skipped ${s.kind} '${s.name}': not a valid ${s.kind} name (it could not be a file name inside --out)`);
  console.log(chalk.dim(`  Edit one, then: dreamcontext whiteboard design master ${slug} <name> --file ${join(dir, '<name>.html')} --shot`));
}

// ─── the commands ────────────────────────────────────────────────────────────

/**
 * `relink <board> --from-library <from> --to <to>` (C6 takvim): the board's borrowed parts move
 * from one library to another holding equal copies. Read and planned outside the lock, re-planned
 * and written under the board's lock; a name that is not equal on <to> refuses with nothing written.
 */
async function relinkFromLibraryRun(
  h: DesignCliHelpers, slug: string, names: readonly string[],
  opts: { to: string; dryRun?: boolean; fromLibrary?: string } & ShotOpts,
): Promise<void> {
  const from = opts.fromLibrary ?? '';
  const to = opts.to;
  if (!parseRef(`${from}/x`)) throw new WhiteboardValidationError(`--from-library names a board slug (got '${from}')`);
  if (names.length) throw new WhiteboardValidationError('--from-library moves every part borrowed from that library; name no masters');
  h.assertBoardInScope(slug);
  const root = ensureContextRoot();
  const { board } = readWhiteboard(root, slug);
  assertMarked(board, slug);
  const fromRead = readWhiteboard(root, from);
  assertMarked(fromRead.board, from);
  const toRead = readWhiteboard(root, to);
  assertMarked(toRead.board, to);
  assertNoLibraryCycle(root, slug, [to]);
  const fromDesign = boardDesignOf(fromRead.board.elements, null, from);
  const toDesign = boardDesignOf(toRead.board.elements, null, to);
  const plan = relinkFromLibraryPlan(board, slug, from, fromDesign, to, toDesign);
  const report = (p: LibraryRelinkPlan, done = false): string[] => [
    `${chalk.bold(`${slug}: ${from} → ${to}`)}: ${p.names.length} part${p.names.length === 1 ? '' : 's'}`,
    ...p.names.map((r) => `  ${r.class === 'equal' ? chalk.dim('equal   ') : chalk.red(r.class === 'absent' ? 'absent  ' : 'conflict')} ${r.name}${r.direct ? '' : chalk.dim(' (reached)')}`),
    `  ${p.instances.length} use card${p.instances.length === 1 ? '' : 's'} and ${p.masters.length} master${p.masters.length === 1 ? '' : 's'} (${p.masters.map((m) => `${m.name} ×${m.refs}`).join(', ') || 'none'}) ${done ? 'now draw' : 'would draw'} from ${to}`,
    ...p.refused.map((r) => chalk.red(`  refused: ${r}`)),
  ];
  if (opts.dryRun || plan.refused.length) {
    if (opts.json) console.log(JSON.stringify({ dryRun: !!opts.dryRun, ...plan }, null, 2));
    else for (const l of report(plan)) console.log(l);
    if (plan.refused.length) throw new WhiteboardValidationError(`relink refused (${plan.refused.length}); nothing was written`);
    if (!opts.json) console.log(chalk.dim('  Dry run: nothing written. Run it again without --dry-run.'));
    return;
  }
  let changed: string[] = [];
  let final: LibraryRelinkPlan = plan;
  const res = await mutateWhiteboard(root, slug, (b) => {
    assertMarked(b, slug);
    // Under the lock: the libraries as they are now, the board as it is now.
    final = relinkFromLibraryPlan(
      b, slug, from,
      boardDesignOf(readWhiteboard(root, from).board.elements, null, from), to,
      boardDesignOf(readWhiteboard(root, to).board.elements, null, to),
    );
    changed = relinkFromLibrary(b, slug, final);
  });
  h.noteOwnWrite(root, slug, res, changed);
  const lines = [
    ...report(final, true),
    chalk.green('✓') + ` ${slug} now borrows from ${to} instead of ${from}: ${changed.length} card${changed.length === 1 ? '' : 's'} re-pointed`,
  ];
  await finishWrite(h, root, slug, { ids: changed }, opts, { from, to, changed, names: final.names }, lines);
}

export function registerDesignCommands(wb: Command, h: DesignCliHelpers): void {
  const design = wb.command('design')
    .description('Design mode: themes (tokens), masters (agent-written HTML) and instances that change with their master; `design list <board>` first');

  // --- init ---
  design.command('init <slug>')
    .description('Mark a board as a design board and lay out its sections (theme, frames, atoms, components, screens) with the starter themes, frames and atoms; a re-run only fills what is missing, never overwrites. With --theme-from the board takes its themes from that board: no theme section, no note, no preset parts (its parts come from libraries)')
    .option('--preset <starter|none>', 'starter: every preset frame and atom (default without --theme-from); none: themes and sections only (default with --theme-from)')
    .option('--theme-from <board>', 'Take the themes from this design board (atomik zincir: the tokens board, or any board taking its themes from it); same as design theme-source --from')
    .option('--theme-file <file>', 'The project\'s light theme: JSON { "tokens": {…} } (missing standard keys are filled from the preset)')
    .option('--dark-file <file>', 'The project\'s dark theme: JSON { "tokens": {…} } with only what differs; it extends the light theme')
    .option('--theme-name <name>', 'Name of the light theme', 'light')
    .option('--dark-name <name>', 'Name of the dark theme', 'dark')
    .option('--lang <en|tr>', 'Section titles and the "how this board works" note', 'en')
    .option('--shot', 'Photograph every section after the write and print the PNG paths')
    .option('--out <dir>', 'Where --shot writes (default $TMPDIR/dc-design-<board>/)')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, opts: { preset?: string; themeFrom?: string; themeFile?: string; darkFile?: string; themeName: string; darkName: string; lang?: string } & ShotOpts) => {
      h.assertBoardInScope(slug);
      const root = ensureContextRoot();
      const preset = opts.preset ?? (opts.themeFrom ? 'none' : 'starter');
      if (preset !== 'starter' && preset !== 'none') throw new WhiteboardValidationError(`--preset is starter or none (got '${preset}')`);
      if (opts.themeFrom !== undefined) {
        if (!parseRef(`${opts.themeFrom}/x`)) throw new WhiteboardValidationError(`--theme-from names a board slug (got '${opts.themeFrom}')`);
        if (opts.themeFile || opts.darkFile) throw new WhiteboardValidationError('--theme-from and --theme-file/--dark-file go one at a time: the themes live on the source board');
        h.assertBoardInScope(opts.themeFrom);
      }
      const themeFrom = opts.themeFrom;
      const lang = parseLang(opts.lang);
      const light = opts.themeFile ? parseThemeFile(readDesignFile(h, opts.themeFile, '--theme-file'), opts.themeName) : undefined;
      const dark = opts.darkFile ? parseThemeFile(readDesignFile(h, opts.darkFile, '--dark-file'), opts.darkName) : undefined;
      let result: ReturnType<typeof initDesign> | null = null;
      let preMarked = false;
      const res = await mutateWhiteboard(root, slug, (board) => {
        // The source first (checked under the lock), so init lays out no theme section at all.
        if (themeFrom) { preMarked = markDesign(board); setThemeSource(board, themeSourcePlan(board, slug, themeFrom, loadLibrary(root, themeFrom))); }
        result = initDesign(board, { preset: preset as 'starter' | 'none', lang, light, dark });
      });
      const done = result as unknown as ReturnType<typeof initDesign>;
      const r = { ...done, marked: done.marked || preMarked };
      h.noteOwnWrite(root, slug, res, r.created);
      const lines: string[] = [];
      if (!res.changed) lines.push(`${slug} is already a design board with everything init places; nothing written.`);
      else {
        lines.push(chalk.green('✓') + ` ${slug} is a design board${r.marked ? ' (marked now)' : ''}: ${r.created.length} card${r.created.length === 1 ? '' : 's'} placed${themeFrom ? `; themes from ${themeFrom} (no theme section)` : ''}`);
        for (const [name, keys] of Object.entries(r.filled)) lines.push(chalk.dim(`  theme ${name}: filled ${keys.length} standard key${keys.length === 1 ? '' : 's'} from the preset (${keys.slice(0, 12).join(', ')}${keys.length > 12 ? ', …' : ''})`));
      }
      lines.push(chalk.dim(`  Next: dreamcontext whiteboard design list ${slug}`));
      await finishWrite(h, root, slug, { ids: r.created }, opts, { slug, marked: r.marked, created: r.created, filled: r.filled, changed: res.changed }, lines);
    }));

  // --- theme ---
  design.command('theme <slug> <name>')
    .description('Upsert a theme from a JSON file { "scheme", "extends", "default", "tokens" }; missing standard keys it does not inherit are filled from the preset of its scheme')
    .requiredOption('--file <theme.json>', 'The theme file')
    .option('--css <shared.css>', 'The board\'s shared CSS (used from the default theme only)')
    .option('--shot', 'Photograph every section the theme reaches and print the PNG paths')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, name: string, opts: { file: string; css?: string } & ShotOpts) => {
      h.assertBoardInScope(slug);
      const root = ensureContextRoot();
      const theme = parseThemeFile(readDesignFile(h, opts.file, '--file'), name);
      const css = opts.css !== undefined ? readDesignFile(h, opts.css, '--css') : undefined;
      assertMarked(readWhiteboard(root, slug).board, slug);
      let out: { id: string; created: boolean } | null = null;
      let filled: string[] = [];
      const res = await mutateWhiteboard(root, slug, (board) => {
        assertMarked(board, slug);
        const t = { ...theme, tokens: { ...theme.tokens } };
        filled = fillStandardKeys(t, inheritedKeys(boardDesignOf(board.elements), t));
        out = upsertTheme(board, t, css);
      });
      const o = out as unknown as { id: string; created: boolean };
      h.noteOwnWrite(root, slug, res, [o.id]);
      const lines = [chalk.green('✓') + ` ${o.created ? 'Added' : 'Updated'} theme ${chalk.bold(name)} (${o.id}) on ${slug}`];
      if (filled.length) lines.push(chalk.dim(`  filled ${filled.length} standard key${filled.length === 1 ? '' : 's'} from the preset: ${filled.join(', ')}`));
      await finishWrite(h, root, slug, { theme: name }, opts, { id: o.id, created: o.created, filled }, lines, css !== undefined ? { css: true } : { theme: name });
    }));

  // --- token ---
  design.command('token <slug> <pairs...>')
    .description('Set tokens on a theme: key=value … (key= removes it, so it inherits again); the default theme unless --theme')
    .option('--theme <name>', 'The theme to change (default: the board\'s default theme)')
    .option('--shot', 'Photograph every section the change reaches and print the PNG paths')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, pairs: string[], opts: { theme?: string } & ShotOpts) => {
      h.assertBoardInScope(slug);
      const root = ensureContextRoot();
      const parsed: [string, string | null][] = pairs.map((raw) => {
        const i = raw.indexOf('=');
        if (i <= 0) throw new WhiteboardValidationError(`a token is key=value (got '${raw}')`);
        const v = raw.slice(i + 1);
        return [raw.slice(0, i), v === '' ? null : v];
      });
      assertMarked(readWhiteboard(root, slug).board, slug);
      let out: ReturnType<typeof setTokens> | null = null;
      const res = await mutateWhiteboard(root, slug, (board) => {
        assertMarked(board, slug);
        out = setTokens(board, opts.theme, parsed);
      });
      const o = out as unknown as ReturnType<typeof setTokens>;
      h.noteOwnWrite(root, slug, res, [o.id]);
      const lines = [chalk.green('✓') + ` theme ${chalk.bold(o.theme)}: ${parsed.map(([k, v]) => (v === null ? `${k} removed` : `${k}=${v}`)).join(', ')}`];
      if (o.missingBase.length) lines.push(chalk.yellow('⚠') + ` missing base token: theme ${o.theme} extends nothing, so ${o.missingBase.map((k) => `--${k}`).join(', ')} is now undefined where it is read`);
      await finishWrite(h, root, slug, { theme: o.theme }, opts, { id: o.id, theme: o.theme, missingBase: o.missingBase }, lines, { theme: o.theme });
    }));

  // --- master ---
  design.command('master <slug> <name>')
    .description('Upsert a master from an HTML file (an optional first <script type="application/json" data-dc-master> block holds level, props, variants, size, states, ux); every instance changes with it')
    .requiredOption('--file <x.html>', 'The master source')
    .option('--level <atom|molecule|organism|screen|frame>', 'Its level (overrides the meta block; a stored component reads as molecule)')
    .option('--ux <text>', 'How it should feel when used: timing, feedback (atoms and components; overrides the meta block)')
    .option('--title <text>', 'Card title')
    .option('--tag <tag>', 'The section it sits in (default: by level)')
    .option('--lang <en|tr>', 'A new section\'s title language (default: the board\'s titles, else en)')
    .option('--new', 'A NEW master that looks like one that exists (same name stem, a theme in its name, or almost the same HTML) is refused unless you say it really is another part')
    .option('--shot', 'Photograph every section the master reaches and print the PNG paths')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, name: string, opts: { file: string; level?: string; ux?: string; title?: string; tag?: string; lang?: string; new?: boolean } & ShotOpts) => {
      h.assertBoardInScope(slug);
      const root = ensureContextRoot();
      let parsed;
      try { parsed = parseMasterSource(readDesignFile(h, opts.file, '--file')); } catch (err) {
        if (err instanceof WhiteboardValidationError) throw err;
        throw new WhiteboardValidationError((err as Error).message);
      }
      const level = parseLevel(opts.level);
      const master: DesignMaster = { name, ...parsed.meta, ...(level ? { level } : {}), ...(opts.ux !== undefined ? { ux: opts.ux } : {}) };
      const lang = optionalLang(opts.lang);
      const before = readWhiteboard(root, slug).board;
      assertMarked(before, slug);
      assertNoLibraryCycle(root, slug, htmlLibraries(parsed.html, slug));
      // master-tekrar: a NEW master that repeats one (a theme, width, round or page copy) is refused
      // before the write, naming the master to extend instead; --new passes it in one step.
      // Decision 7: on a role board the repeat check reads the whole project's design.
      const known = boardDesignRole(before.frontmatter) ? withRoleBoards(root, designWithLibraries(root, before, slug), slug) : designWithLibraries(root, before, slug);
      if (!known.masters.has(name) && !opts.new && !isArchiveBoard(before.frontmatter)) {
        const why = repeatMessage(slug, name, similarMasters(known, name, parsed.html, master), themeInName(name));
        if (why) throw new WhiteboardValidationError(why);
      }
      let out: ReturnType<typeof upsertMaster> | null = null;
      let kept: number | null = null;
      const res = await mutateWhiteboard(root, slug, (board) => {
        assertMarked(board, slug);
        // Blocker 10: the screen it replaces is kept as a numbered version, never lost.
        kept = keepBeforeUpsert(root, slug, board, { master, html: parsed.html });
        out = upsertMaster(board, master, parsed.html, { title: opts.title, tag: opts.tag, lang });
      });
      const o = out as unknown as ReturnType<typeof upsertMaster>;
      h.noteOwnWrite(root, slug, res, [o.id]);
      const lines = [chalk.green('✓') + ` ${o.created ? 'Added' : 'Updated'} master ${chalk.bold(name)} (${o.id}) on ${slug}`];
      if (kept) lines.push(chalk.dim(`  the screen it replaced is kept as v${kept}: dreamcontext design version list ${slug} ${name}`));
      if (o.oldBox && o.oldBox.h !== o.box.h) lines.push(chalk.dim(`  the card ${o.box.h > o.oldBox.h ? 'grew' : 'shrank'} by its UX footer (${Math.abs(o.box.h - o.oldBox.h)}px)`));
      await finishWrite(h, root, slug, { master: name }, opts, { id: o.id, created: o.created }, lines, { master: name });
    }));

  // --- use ---
  design.command('use <slug> <master>')
    .description('Place instance(s) of a master: --theme light,dark places both side by side; --state hover,pressed places one frozen instance per state (a states sheet)')
    .option('--variant <v>', 'A named prop preset of the master')
    .option('--theme <names>', 'A theme, or several comma-separated (one row each)')
    .option('--prop <k=v>', 'A prop value (repeatable); plain text, always escaped', collect, [])
    .option('--state <states>', `Frozen state(s), comma-separated, one instance each (${DESIGN_STATES.join(', ')})`)
    .option('--size <w,h>', 'The card body size (default: the master\'s size, else by level)')
    .option('--tag <tag>', 'The section it sits in (default: by the master\'s level)')
    .option('--at <x,y>', 'Top-left of the first instance')
    .option('--replace <id>', 'Swap this instance in place (same id, position and size; one theme, one state list)')
    .option('--lang <en|tr>', 'A new section\'s title language (default: the board\'s titles, else en)')
    .option('--shot', 'Photograph the section(s) and print the PNG paths')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, master: string, opts: { variant?: string; theme?: string; prop: string[]; state?: string; size?: string; tag?: string; at?: string; replace?: string; lang?: string } & ShotOpts) => {
      h.assertBoardInScope(slug);
      const root = ensureContextRoot();
      const themes = opts.theme ? opts.theme.split(',').map((t) => t.trim()).filter(Boolean) : [undefined];
      const states = opts.state ? opts.state.split(',').map((s) => s.trim()).filter(Boolean).map((s) => [s]) : [[]];
      const num2 = (raw: string | undefined, flag: string) => {
        if (raw === undefined) return undefined;
        const p = raw.split(',').map((n) => Number(n.trim()));
        if (p.length !== 2 || p.some((n) => !Number.isFinite(n))) throw new WhiteboardValidationError(`${flag} takes two numbers, e.g. 390,844`);
        return p as [number, number];
      };
      const size = num2(opts.size, '--size');
      const at = num2(opts.at, '--at');
      if (size && (size[0] < 40 || size[1] < 40)) throw new WhiteboardValidationError('--size is at least 40,40');
      const ref = parseRef(master);
      if (!ref) throw new WhiteboardValidationError(`'${master}' is not a master name or <library-board>/<master> (a-z, 0-9, -; one /)`);
      const lib = ref.lib && ref.lib !== slug ? ref.lib : undefined;
      // A library is only READ (D10): its own path checks, never this board's scope assert.
      const library = lib ? loadLibrary(root, lib) : undefined;
      assertMarked(readWhiteboard(root, slug).board, slug);
      if (lib) assertNoLibraryCycle(root, slug, [lib]);
      let out: ReturnType<typeof placeUses> | null = null;
      const res = await mutateWhiteboard(root, slug, (board) => {
        assertMarked(board, slug);
        out = placeUses(board, {
          master: ref.master, ...(lib ? { lib, library } : {}), variant: opts.variant, themes, states, props: parseProps(opts.prop),
          ...(size ? { size: { w: size[0], h: size[1] } } : {}), tag: opts.tag, ...(at ? { at: { x: at[0], y: at[1] } } : {}),
          replace: opts.replace, lang: optionalLang(opts.lang), drawn: designWithLibraries(root, board, slug),
        });
      });
      const o = out as unknown as ReturnType<typeof placeUses>;
      h.noteOwnWrite(root, slug, res, o.ids);
      const lines = [chalk.green('✓') + ` ${o.replaced ? 'Replaced' : 'Placed'} ${o.ids.length} instance${o.ids.length === 1 ? '' : 's'} of ${chalk.bold(lib ? `${lib}/${ref.master}` : ref.master)}${opts.variant ? `/${opts.variant}` : ''} on ${slug}: ${o.ids.join(', ')}`];
      if (library?.state === 'ok') lines.push(chalk.dim(`  from library ${library.name}; it draws in ${slug}'s theme, and a change to ${lib}/${ref.master} reaches it`));
      await finishWrite(h, root, slug, { ids: o.ids }, opts, { ids: o.ids, replaced: o.replaced }, lines);
    }));

  // --- list ---
  design.command('list <slug>')
    .description('The board\'s design: themes, masters by level (props, variants, states, uses, sections) and every problem')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const { board } = readWhiteboard(root, slug);
      const marked = isDesignBoard(board.frontmatter);
      const d = designWithLibraries(root, board, slug);
      const usage = masterUsage(d, board);
      const clipped = await clippedScreens(board, slug);
      const problems = [...designProblems(board, d), ...clipped.problems];
      // "From libraries": each library this board reaches, its state and the masters drawn from it.
      const libUse = libraryUsage(d);
      const libraries = [...d.libraries.values()].map((L) => ({
        slug: L.slug, name: libraryName(d, L.slug), state: L.state,
        masters: [...libUse.entries()].filter(([k]) => k.startsWith(`${L.slug}/`)).map(([k, ids]) => ({ name: k.slice(L.slug.length + 1), uses: ids.length })),
      }));
      // Who uses THIS board as a library (D8).
      const usedBy = libraryUsers(root, slug, boardDesignOf(board.elements, null, slug));
      const themes = [...d.themes.values()].map((t) => ({
        name: t.theme.name, id: t.id, scheme: t.theme.scheme ?? 'light', extends: t.theme.extends ?? null,
        default: t.theme.name === d.defaultTheme, tokens: Object.keys(t.theme.tokens ?? {}).length, css: t.css !== undefined,
      }));
      // T1: where the themes above come from, and this board's own theme cards it keeps.
      const themeSource = d.themeSource;
      const ownThemes = themeSource?.borrowed ? [...d.local.themes.keys()] : [];
      const dupes = boardDuplicates(root, slug, board, d, usedBy);
      const masters = [...d.masters.values()].map((m) => ({
        name: m.master.name, id: m.id, level: m.master.level ?? 'component', props: Object.keys(m.master.props ?? {}),
        variants: Object.keys(m.master.variants ?? {}), states: m.master.states ?? [], size: m.master.size ?? null,
        ux: m.master.ux ?? null, uses: usage.get(m.master.name)?.uses ?? 0, sections: usage.get(m.master.name)?.sections ?? [],
        usedBy: usedBy.masters[m.master.name] ?? [],
      }));
      if (opts.json) {
        console.log(JSON.stringify({
          slug, design: marked, defaultTheme: d.defaultTheme, themes, ...(themeSource ? { themeSource, ownThemes } : {}), masters, libraries,
          usedBy: usedBy.boards, ...(usedBy.theme.length ? { themeUsedBy: usedBy.theme } : {}), instances: d.uses.length, problems, possibleDuplicates: dupes,
          ...(clipped.unchecked.length ? { heightsUnchecked: clipped.unchecked, heightsSkipped: clipped.skipped } : {}),
        }, null, 2));
        return;
      }
      if (!marked) console.log(chalk.yellow('⚠') + ` ${slug} is not a design board (run \`dreamcontext whiteboard design init ${slug}\` to make it one).`);
      if (!marked && d.roles.size === 0) return;
      if (themeSource) {
        const state = themeSource.borrowed ? '' : chalk.red(`  ${themeSource.state}: own themes drawn meanwhile`);
        console.log(chalk.bold('Themes from') + ` ${chalk.bold(themeSource.name)} ${chalk.dim(`${themeSource.slug} · card ${themeSource.id}`)}${state}`);
        if (themeSource.borrowed && ownThemes.length) console.log(chalk.dim(`  own theme cards kept, not used: ${ownThemes.join(', ')}`));
      }
      console.log(chalk.bold('Themes') + chalk.dim(`  (default: ${d.defaultTheme ?? 'none'}${themeSource?.borrowed ? `, on ${themeSource.slug}` : ''})`));
      for (const t of themes) console.log(`  ${chalk.bold(t.name)} ${chalk.dim(t.id)}  ${t.scheme}${t.extends ? `, extends ${t.extends}` : ''}, ${t.tokens} tokens${t.css ? ', shared css' : ''}${t.default ? chalk.cyan('  default') : ''}`);
      if (!themes.length) console.log(chalk.dim('  none'));
      for (const level of DESIGN_LEVELS) {
        const list = masters.filter((m) => m.level === level);
        if (!list.length) continue;
        console.log(chalk.bold(`Masters: ${level}s`));
        for (const m of list) {
          const bits = [
            m.props.length ? `props ${m.props.join(', ')}` : null,
            m.variants.length ? `variants ${m.variants.join(', ')}` : null,
            m.states.length ? `states ${m.states.join(', ')}` : null,
            m.size ? `${m.size[0]}x${m.size[1]}` : null,
            `${m.uses} use${m.uses === 1 ? '' : 's'}${m.sections.length ? ` in ${m.sections.join(', ')}` : ''}`,
          ].filter(Boolean);
          console.log(`  ${chalk.bold(m.name)} ${chalk.dim(m.id)}  ${bits.join(' · ')}`);
          if (m.ux) console.log(chalk.dim(`    ux: ${m.ux}`));
          const line = reachLine(m.usedBy);
          if (line) console.log(chalk.cyan(`    used as a library by ${line}`));
        }
      }
      if (libraries.length) {
        console.log(chalk.bold('From libraries'));
        for (const L of libraries) {
          const state = L.state === 'ok' ? '' : chalk.red(`  ${L.state}`);
          const used = L.masters.map((m) => `${m.name} (${m.uses} use${m.uses === 1 ? '' : 's'})`).join(', ');
          console.log(`  ${chalk.bold(L.name)} ${chalk.dim(L.slug)}${state}${used ? `  ${used}` : ''}`);
        }
      }
      if (usedBy.boards.length) console.log(chalk.cyan(`Used as a library by ${reachLine(usedBy.boards)}`));
      if (usedBy.theme.length) console.log(chalk.cyan(`Its themes are used by ${reachLine(usedBy.theme)}`));
      console.log(`${d.uses.length} instance${d.uses.length === 1 ? '' : 's'}`);
      if (problems.length) {
        console.log(chalk.yellow(`Problems (${problems.length}):`));
        for (const p of problems) console.log(`  - ${p.message}${p.ids?.length ? chalk.dim(`  [${p.ids.slice(0, 4).join(', ')}]`) : ''}`);
      } else console.log(chalk.green('No problems.'));
      if (hasDuplicates(dupes)) {
        const n = dupes.groups.length + (dupes.themeNamed.length ? 1 : 0) + (dupes.unused.length ? 1 : 0);
        console.log(chalk.yellow(`Possible duplicates (${n}): one real part is one master; a theme, a width, a round or a page is a variant, a prop or an instance's --theme/--size`));
        for (const l of duplicateLines(dupes)) console.log(l.startsWith('    ') ? chalk.dim(l) : `  - ${l}`);
        if (dupes.groups.length) console.log(chalk.dim('  A merge previews first (nothing is written without --apply); the merged masters are copied to an archive board.'));
      }
      if (clipped.unchecked.length) {
        console.log(chalk.yellow('⚠') + ` ${clipped.unchecked.length} screen card${clipped.unchecked.length === 1 ? '' : 's'} changed since their height was measured and could not be measured now (${clipped.skipped}); a clipped screen may be among them: run \`dreamcontext whiteboard design fit ${slug}\` where a browser is available`);
      }
    }));

  // --- fit ---
  design.command('fit <slug>')
    .description('Make every scrolling screen and frame ONE tall frame: measure each screen/frame card\'s content in a browser, grow the ones taller than their device height (only items below a card in its own column move down), and return the ones that fit to device height')
    .option('--shot', 'Photograph the sections of the cards that changed and print the PNG paths')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, opts: ShotOpts) => {
      h.assertBoardInScope(slug);
      const root = ensureContextRoot();
      assertMarked(readWhiteboard(root, slug).board, slug);
      const fit = await fitCards(h, root, slug, null);
      if (fit.skipped) throw new WhiteboardValidationError(`screen heights could not be measured: ${fit.skipped}`);
      const changed = fit.changes.filter((c) => c.to !== c.from);
      const { board } = readWhiteboard(root, slug);
      const reach = affectedSections(board, { ids: changed.map((c) => c.id) });
      const shots = await shootSections(h, root, slug, reach.sections, opts);
      const total = fitTargets(board).length;
      if (opts.json) {
        console.log(JSON.stringify({ slug, screens: total, measured: fit.measured, fits: fit.changes, shots: shots.files, ...(shots.skipped ? { shotSkipped: shots.skipped } : {}) }, null, 2));
        return;
      }
      for (const l of fitLines(fit)) console.log(l);
      console.log(`${total} screen/frame card${total === 1 ? '' : 's'}: ${fit.measured} measured now, ${changed.length} changed height; none is clipped.`);
      printShots(shots, opts);
    }));

  // --- show ---
  design.command('show <slug> [name]')
    .description('One master or theme: its meta and UX note; --raw prints the source file (edit it, then `design master --file`); --expanded prints the page an instance draws; --all --raw --out <dir> writes every master and theme source in one read')
    .option('--raw', 'The source as a file: the meta block, then the HTML (a theme: its JSON)')
    .option('--all', 'Every master and theme of the board (with --raw --out <dir>): <name>.html per master, <name>.theme.json per theme, one board read')
    .option('--out <dir>', 'With --all: the folder the sources go to (made if missing; never a symlink)')
    .option('--expanded', 'The resolved page (theme tokens + shared CSS + expanded HTML)')
    .option('--variant <v>', 'With --expanded')
    .option('--theme <t>', 'With --expanded')
    .option('--prop <k=v>', 'With --expanded (repeatable)', collect, [])
    .option('--state <s>', 'With --expanded: a state, or several comma-separated')
    .option('--json', 'Machine-readable output')
    .action(h.run((slug: string, name: string | undefined, opts: { raw?: boolean; all?: boolean; out?: string; expanded?: boolean; variant?: string; theme?: string; prop: string[]; state?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      if (opts.all) { dumpAll(h, root, slug, name, opts); return; }
      if (opts.out !== undefined) throw new WhiteboardValidationError('--out goes with --all --raw');
      if (name === undefined) throw new WhiteboardValidationError(`name a master or theme (design list ${slug}), or give --all --raw --out <dir> for every one`);
      const { board } = readWhiteboard(root, slug);
      if (!isDesignBoard(board.frontmatter) && !opts.json && !opts.raw && !opts.expanded) console.log(chalk.yellow('⚠') + ` ${slug} is not a design board.`);
      const ref = parseRef(name);
      const lib = ref?.lib && ref.lib !== slug ? ref.lib : undefined;
      let d = designWithLibraries(root, board, slug);
      if (lib && !d.libraries.has(lib)) d = boardDesignOf(designElementsOf(board), new Map([...d.libraries, [lib, loadLibrary(root, lib)]]), slug);
      if (lib) {
        // A library master (D10: read through this board, drawn in its theme).
        const L = d.libraries.get(lib)!;
        if (L.state !== 'ok') throw new WhiteboardValidationError(`library board '${lib}' ${L.state === 'trashed' ? 'is in the trash' : L.state === 'corrupt' ? 'does not parse' : 'does not exist'}`);
        const le = masterEntryOf(d, `${lib}/${ref!.master}`);
        if (!le) throw new WhiteboardValidationError(`no master named '${ref!.master}' on library '${L.name}' (design list ${lib})`);
        if (opts.raw) { process.stdout.write(printMasterSource(le.master, le.html) + (le.html.endsWith('\n') ? '' : '\n')); return; }
        const use = {
          master: ref!.master, lib, ...(opts.variant ? { variant: opts.variant } : {}), ...(opts.theme ? { theme: opts.theme } : {}),
          ...(opts.state ? { state: opts.state.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
          props: parseProps(opts.prop),
        };
        if (opts.expanded) {
          const page = designPageOf(d, { id: 'show', customData: { dc: { v: 1, kind: 'html', use } } }, PRESET_FALLBACK)!;
          if (opts.json) { console.log(JSON.stringify({ html: designDocument(page), problems: page.problems }, null, 2)); return; }
          console.log(designDocument(page));
          for (const p of page.problems) console.error(`problem: ${p.message}`);
          return;
        }
        const uses = libraryUsage(d).get(`${lib}/${ref!.master}`)?.length ?? 0;
        if (opts.json) { console.log(JSON.stringify({ kind: 'master', library: { slug: lib, name: L.name }, id: le.id, master: le.master, uses }, null, 2)); return; }
        const mm = le.master;
        console.log(`${chalk.bold('master')} ${lib}/${ref!.master} ${chalk.dim(`from library ${L.name}`)}  ${mm.level ?? 'component'}${mm.size ? `, ${mm.size[0]}x${mm.size[1]}` : ''}, ${uses} use${uses === 1 ? '' : 's'} on ${slug}`);
        if (mm.props && Object.keys(mm.props).length) console.log(`  props: ${Object.entries(mm.props).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')}`);
        if (mm.variants && Object.keys(mm.variants).length) console.log(`  variants: ${Object.keys(mm.variants).join(', ')}`);
        if (mm.ux) console.log(`  ux: ${mm.ux}`);
        console.log(chalk.dim(`  It is edited on its library: dreamcontext whiteboard design users ${lib} ${ref!.master}, then design master ${lib} ${ref!.master} --file … --shot`));
        return;
      }
      const m = d.masters.get(name);
      const t = d.themes.get(name);
      if (!m && !t) throw new WhiteboardValidationError(`no master or theme named '${name}' on ${slug} (design list ${slug})`);
      if (t && !m) {
        const r = resolveTheme(d, name, PRESET_FALLBACK);
        if (opts.raw) {
          const { name: _n, ...rest } = t.theme;
          console.log(JSON.stringify(rest, null, 2));
          return;
        }
        if (opts.json) { console.log(JSON.stringify({ kind: 'theme', id: t.id, theme: t.theme, resolved: r.tokens, problems: r.problems }, null, 2)); return; }
        console.log(`${chalk.bold('theme')} ${name} ${chalk.dim(t.id)}  ${r.scheme}${t.theme.extends ? `, extends ${t.theme.extends}` : ''}`);
        console.log(themeCss(r.tokens));
        return;
      }
      const entry = m!;
      if (opts.raw) { process.stdout.write(printMasterSource(entry.master, entry.html) + (entry.html.endsWith('\n') ? '' : '\n')); return; }
      if (opts.expanded) {
        const use = {
          master: name, ...(opts.variant ? { variant: opts.variant } : {}), ...(opts.theme ? { theme: opts.theme } : {}),
          ...(opts.state ? { state: opts.state.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
          props: parseProps(opts.prop),
        };
        const page = designPageOf(d, { id: 'show', customData: { dc: { v: 1, kind: 'html', use } } }, PRESET_FALLBACK)!;
        if (opts.json) { console.log(JSON.stringify({ html: designDocument(page), problems: page.problems }, null, 2)); return; }
        console.log(designDocument(page));
        for (const p of page.problems) console.error(`problem: ${p.message}`);
        return;
      }
      const usage = masterUsage(d, board).get(name);
      if (opts.json) { console.log(JSON.stringify({ kind: 'master', id: entry.id, master: entry.master, uses: usage?.uses ?? 0, sections: usage?.sections ?? [] }, null, 2)); return; }
      const mm = entry.master;
      console.log(`${chalk.bold('master')} ${name} ${chalk.dim(entry.id)}  ${mm.level ?? 'component'}${mm.size ? `, ${mm.size[0]}x${mm.size[1]}` : ''}, ${usage?.uses ?? 0} uses${usage?.sections.length ? ` in ${usage.sections.join(', ')}` : ''}`);
      if (mm.props && Object.keys(mm.props).length) console.log(`  props: ${Object.entries(mm.props).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')}`);
      if (mm.variants && Object.keys(mm.variants).length) console.log(`  variants: ${Object.keys(mm.variants).join(', ')}`);
      console.log(`  states: ${['default', ...(mm.states ?? []).filter((s) => s !== 'default')].join(', ')}`);
      if (mm.ux) console.log(`  ux: ${mm.ux}`);
      console.log(chalk.dim(`  Source: dreamcontext whiteboard design show ${slug} ${name} --raw > ${name}.html; edit; dreamcontext whiteboard design master ${slug} ${name} --file ${name}.html --shot`));
    }));

  // --- users ---
  design.command('users <slug> [master]')
    .description('Who uses this board as a library (D8): the boards, how many of their cards draw each master (nested ones included) and in which sections. Run it before changing a library master')
    .option('--json', 'Machine-readable output')
    .action(h.run((slug: string, master: string | undefined, opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const { board } = readWhiteboard(root, slug);
      const own = boardDesignOf(board.elements, null, slug);
      if (master !== undefined && !own.masters.has(master)) throw new WhiteboardValidationError(`no master named '${master}' on ${slug} (design list ${slug})`);
      const users = libraryUsers(root, slug, own);
      const rows = master !== undefined ? users.masters[master] ?? [] : users.boards;
      const change: DesignChange = master !== undefined ? { master } : { css: true };
      const detail = rows.map((u) => ({ ...u, sections: usingBoardReach(root, u.slug, slug, change).sections.map((s) => s.title || s.id) }));
      if (opts.json) {
        console.log(JSON.stringify({ slug, ...(master !== undefined ? { master } : {}), boards: detail, cards: detail.reduce((n, r) => n + r.cards, 0), ...(master === undefined ? { masters: users.masters, theme: users.theme } : {}) }, null, 2));
        return;
      }
      const what = master !== undefined ? `${slug}/${master}` : slug;
      if (detail.length === 0) { console.log(`No other board uses ${what}: a change stays on ${slug}.`); return; }
      console.log(`${chalk.bold(what)} reaches ${reachLine(detail)}`);
      for (const u of detail) console.log(`  ${chalk.bold(u.name)} ${chalk.dim(u.slug)}  ${u.cards} card${u.cards === 1 ? '' : 's'}${u.sections.length ? ` in ${u.sections.join(', ')}` : ''}`);
      if (master === undefined) {
        // T1: the boards drawing in this board's themes; a token change reaches them.
        if (users.theme.length) console.log(chalk.dim(`  themes: ${reachLine(users.theme)}`));
        for (const [name, list] of Object.entries(users.masters)) console.log(chalk.dim(`  ${name}: ${reachLine(list)}`));
      }
      console.log(chalk.dim(`  A write to it prints this reach; --shot photographs the affected sections of ${slug} and of every board above.`));
    }));

  // --- relink (D15) ---
  design.command('relink <slug> [masters...]')
    .description('Adopt a library: the named masters and every master they reach are copied into --to where it lacks them (an equal one is reused, a different one refuses the run), then this board\'s instances and nested <dc-use> draw from the library. Never deletes a local master; --dry-run first')
    .addHelpText('after', '\nWith --from-library <lib> (no masters): every part this board borrows from <lib> (nested <dc-use master="<lib>/x"> and use cards) is pointed at --to instead, only where --to holds an equal copy (the draw does not change); one that differs refuses the whole call.')
    .requiredOption('--to <library>', 'The library board\'s slug (a design board: design init <library> --preset none)')
    .option('--dry-run', 'Print what would move, match or conflict, and what would change; write nothing')
    .option('--from-library <lib>', 'Point this board\'s borrowed parts from <lib> at --to (each must be equal there); no masters named')
    .option('--lang <en|tr>', 'A new library section\'s title language (default: the library\'s titles, else en)')
    .option('--shot', 'Photograph the changed sections of this board after the write')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, names: string[], opts: { to: string; dryRun?: boolean; lang?: string; fromLibrary?: string } & ShotOpts) => {
      const lib = opts.to;
      if (!parseRef(`${lib}/x`)) throw new WhiteboardValidationError(`--to names a board slug (got '${lib}')`);
      if (opts.fromLibrary !== undefined) { await relinkFromLibraryRun(h, slug, names, opts); return; }
      if (!names.length) throw new WhiteboardValidationError('name the masters to relink, or give --from-library <lib>');
      for (const n of names) if (!parseRef(n) || parseRef(n)!.lib) throw new WhiteboardValidationError(`'${n}' is not a master name of ${slug}`);
      // Both boards may be written (D10): a board agent relinks only into a library it may write.
      h.assertBoardInScope(slug);
      h.assertBoardInScope(lib);
      const root = ensureContextRoot();
      const lang = optionalLang(opts.lang);
      const { board } = readWhiteboard(root, slug);
      assertMarked(board, slug);
      const libRead = readWhiteboard(root, lib);
      assertMarked(libRead.board, lib);
      // The comparison is read and computed outside every lock (D15); each write re-checks under its own.
      // Atomik zincir: the library may not already use this board, and the masters moving into it
      // may use other libraries only when those do not use it (a chain goes one way).
      assertNoLibraryCycle(root, slug, [lib]);
      const cycling = new Set(cyclingLibraries(root, lib, [...boardDesignOf(board.elements, null, slug).masters.values()].flatMap((e) => htmlLibraries(e.html, slug))));
      const plan = relinkPlan(board, slug, names, lib, boardDesignOf(libRead.board.elements, null, lib), cycling);
      // After the write, the closure is reported as planned (copy/reuse before the copy), the counts as done.
      const report = (p: RelinkPlan, done = false): string[] => [
        `${chalk.bold(`${slug} → ${lib}`)}: ${plan.closure.length} master${plan.closure.length === 1 ? '' : 's'}`,
        ...plan.closure.map((r) => `  ${r.class === 'absent' ? chalk.green(done ? 'copied  ' : 'copy    ') : r.class === 'equal' ? chalk.dim('reuse   ') : chalk.red('conflict')} ${r.name}`),
        `  ${p.instances.length} instance${p.instances.length === 1 ? '' : 's'} and ${p.masters.length} master${p.masters.length === 1 ? '' : 's'} (${p.masters.join(', ') || 'none'}) ${done ? 'now draw' : 'would draw'} from ${lib}`,
        ...p.refused.map((r) => chalk.red(`  refused: ${r}`)),
      ];
      if (opts.dryRun || plan.refused.length) {
        if (opts.json) console.log(JSON.stringify({ dryRun: !!opts.dryRun, ...plan }, null, 2));
        else for (const l of report(plan)) console.log(l);
        if (plan.refused.length) throw new WhiteboardValidationError(`relink refused (${plan.refused.length}); nothing was written`);
        if (!opts.json) console.log(chalk.dim(`  Dry run: nothing written. Run it again without --dry-run.`));
        return;
      }
      // Write 1: the library gains what it lacks (a failure here leaves the board as it was).
      let added: string[] = [];
      if (plan.closure.some((r) => r.class === 'absent')) {
        const from = boardDesignOf(board.elements, null, slug);
        const resLib = await mutateWhiteboard(root, lib, (b) => {
          assertMarked(b, lib);
          added = relinkAddToLibrary(b, from, plan, lang);
        });
        h.noteOwnWrite(root, lib, resLib, []);
      }
      // Write 2: the board re-pointed, from its state under the lock (a rerun after a failure here finishes it).
      const libNow = boardDesignOf(readWhiteboard(root, lib).board.elements, null, lib);
      let changed: string[] = [];
      let final: RelinkPlan = plan;
      const res = await mutateWhiteboard(root, slug, (b) => {
        assertMarked(b, slug);
        final = relinkPlan(b, slug, names, lib, libNow, cycling);
        changed = relinkBoard(b, slug, final);
      });
      h.noteOwnWrite(root, slug, res, changed);
      const lines = [
        ...report(final, true),
        chalk.green('✓') + ` Relinked ${slug} to ${lib}: ${added.length} master${added.length === 1 ? '' : 's'} copied${added.length ? ` (${added.join(', ')})` : ''}, ${changed.length} card${changed.length === 1 ? '' : 's'} re-pointed`,
        chalk.dim(`  The local copies stay. Check design list ${slug}, then remove them (whiteboard remove ${slug} <ids>).`),
      ];
      await finishWrite(h, root, slug, { ids: changed }, opts, { lib, added, changed, closure: final.closure }, lines);
    }));

  // --- theme-source (T1, atomik zincir) ---
  design.command('theme-source <slug>')
    .description('Take this board\'s themes (light/dark tokens and the shared CSS) from another design board, as masters come from a library: a token change there redraws every card here. It is a property of the board (frontmatter theme-from), drawn as no card: the board needs no theme section. A source may take its own themes from another board (followed; a cycle is refused). Re-run on an older board to tidy its theme section away. --clear takes them back. No flag: print where they come from')
    .option('--from <board>', 'The board holding the themes (its slug), or any board that takes them from it')
    .option('--clear', 'Stop taking them: the board draws its own themes again (with none, the source\'s are copied in first)')
    .option('--force', 'Accepted for older scripts; a chain of sources is followed now, so nothing needs forcing')
    .option('--dry-run', 'Print what would change; write nothing')
    .option('--lang <en|tr>', 'With --clear: a new theme section\'s title language (default: the board\'s titles, else en)')
    .option('--shot', 'Photograph the changed sections after the write')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, opts: { from?: string; clear?: boolean; force?: boolean; dryRun?: boolean; lang?: string } & ShotOpts) => {
      if (opts.from !== undefined && opts.clear) throw new WhiteboardValidationError('--from and --clear go one at a time');
      if (opts.from !== undefined && !parseRef(`${opts.from}/x`)) throw new WhiteboardValidationError(`--from names a board slug (got '${opts.from}')`);
      const root = ensureContextRoot();
      const lang = optionalLang(opts.lang);
      const { board } = readWhiteboard(root, slug);
      const d = designWithLibraries(root, board, slug);
      const current = d.themeSource;
      if (opts.from === undefined && !opts.clear) {
        if (opts.json) { console.log(JSON.stringify({ slug, themeSource: current }, null, 2)); return; }
        if (!current) console.log(`${slug} draws its own themes (set a source with --from <board>).`);
        else {
          console.log(`${slug} takes its themes from ${chalk.bold(current.name)} ${chalk.dim(current.path.join(' -> '))}${current.borrowed ? '' : chalk.red(`  ${current.state}: its own themes are drawn meanwhile`)}`);
          if (current.id !== BOARD_SOURCE_ID) console.log(chalk.yellow('  an older board: its source is a card in a theme section. Tidy it away: ') + `dreamcontext whiteboard design theme-source ${slug} --from ${current.slug}`);
        }
        return;
      }
      h.assertBoardInScope(slug);
      assertMarked(board, slug);
      if (opts.clear) {
        if (!current) { console.log(opts.json ? JSON.stringify({ slug, removed: [], copied: [] }) : `${slug} has no theme source; nothing written.`); return; }
        const src = loadLibrary(root, current.slug);
        const copy = src.state === 'ok' ? src.design : null;
        if (opts.dryRun) {
          const own = d.local.themes.size;
          const what = own ? `its own ${own} theme${own === 1 ? '' : 's'} (${[...d.local.themes.keys()].join(', ')}) draw again` : copy ? `the themes of ${current.slug} are copied in (${[...copy.themes.keys()].join(', ')})` : 'it draws preset tokens until it gets a theme';
          console.log(opts.json ? JSON.stringify({ dryRun: true, slug, from: current.slug, ownThemes: [...d.local.themes.keys()] }, null, 2) : `Dry run: ${slug} stops taking its themes from ${current.slug}; ${what}. Nothing written.`);
          return;
        }
        let out: ReturnType<typeof clearThemeSource> = { removed: [], copied: [], cleared: false };
        const res = await mutateWhiteboard(root, slug, (b) => {
          assertMarked(b, slug);
          out = clearThemeSource(b, copy, lang);
        });
        h.noteOwnWrite(root, slug, res, out.copied);
        const lines = [chalk.green('✓') + ` ${slug} draws its own themes again (was ${current.slug})${out.copied.length ? `: ${out.copied.length} theme${out.copied.length === 1 ? '' : 's'} copied in from ${current.slug}` : ''}`];
        await finishWrite(h, root, slug, { css: true }, opts, { slug, removed: out.removed, copied: out.copied, cleared: current.slug }, lines);
        return;
      }
      const from = opts.from!;
      h.assertBoardInScope(from);
      // Re-checked under the lock against the source as read then (a cycle that appeared meanwhile).
      const planFor = (b: typeof board) => themeSourcePlan(b, slug, from, loadLibrary(root, from));
      const plan = planFor(board);
      const libName = (loadLibrary(root, from) as { name?: string }).name ?? from;
      const report = (done: boolean): string[] => [
        `${chalk.bold(`${slug} ← ${plan.path.join(' ← ')}`)}: ${done ? 'takes' : 'would take'} its themes and shared CSS from ${libName}`,
        ...plan.shadowed.map((s) => chalk.dim(`  own theme ${s.name}: kept, not used${s.inSource ? (s.differs.length ? `; differs from ${from}'s in ${s.differs.slice(0, 10).join(', ')}${s.differs.length > 10 ? ', …' : ''}` : `; same as ${from}'s`) : `; ${from} has no theme of that name`}`)),
        ...plan.refused.map((r) => chalk.red(`  refused: ${r}`)),
      ];
      if (opts.dryRun || plan.refused.length) {
        if (opts.json) console.log(JSON.stringify({ dryRun: !!opts.dryRun, ...plan }, null, 2));
        else for (const l of report(false)) console.log(l);
        if (plan.refused.length) throw new WhiteboardValidationError(`theme-source refused (${plan.refused.length}); nothing was written`);
        if (!opts.json) console.log(chalk.dim('  Dry run: nothing written. Run it again without --dry-run.'));
        return;
      }
      let out: ReturnType<typeof setThemeSource> = { changed: false, previous: null, tidied: [] };
      const res = await mutateWhiteboard(root, slug, (b) => {
        assertMarked(b, slug);
        out = setThemeSource(b, planFor(b));
      });
      h.noteOwnWrite(root, slug, res, []);
      const lines = [
        ...report(true),
        out.changed ? chalk.green('✓') + ` ${slug} takes its themes from ${from} (frontmatter theme-from; no card on the board)` : `${slug} already takes its themes from ${from}; nothing written.`,
        ...(out.tidied.length ? [chalk.dim(`  tidied the old theme section away: ${out.tidied.length} element${out.tidied.length === 1 ? '' : 's'} (the source card, the stock note, an empty title); own theme cards are kept`)] : []),
        chalk.dim(`  Change tokens on ${plan.path[plan.path.length - 1]} (design token ${plan.path[plan.path.length - 1]} key=value --shot reaches ${slug} too). Own theme cards stay until you remove them.`),
      ];
      const reached = affectedBy(designWithLibraries(root, readWhiteboard(root, slug).board, slug), { css: true });
      await finishWrite(h, root, slug, { ids: reached }, opts, { slug, from, ...out, path: plan.path, shadowed: plan.shadowed }, lines);
    }));

  // --- pick ---
  design.command('pick <slug> <comment>')
    .description('Which part of a design card a comment\'s pin sits on: the master chain under it (e.g. screen > week-grid > lesson-card/done) and a marked crop')
    .option('--out <dir>', 'Where the crop PNG goes (default $TMPDIR/dc-design-<board>/)')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, commentId: string, opts: { out?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const { board } = readWhiteboard(root, slug);
      if (!isDesignBoard(board.frontmatter) && !opts.json) console.log(chalk.yellow('⚠') + ` ${slug} is not a design board.`);
      const c = listComments(root, slug).find((x) => x.id === commentId);
      if (!c) throw new WhiteboardValidationError(`no comment '${commentId}' on ${slug} (comments list ${slug} --ids)`);
      const el = c.elementId ? liveElements(board.elements).find((e) => e.id === c.elementId) : undefined;
      if (!c.elementId) throw new WhiteboardValidationError(`comment ${commentId} is not pinned on a card`);
      if (!el) throw new WhiteboardValidationError(`comment ${commentId} rode on ${c.elementId}, which is no longer on the board`);
      const role = designRoleOf(el);
      if (!role) throw new WhiteboardValidationError(`comment ${commentId} is on ${el.id}, which is not a design card (pick works on themes, masters and instances)`);
      const d = designWithLibraries(root, board, slug);
      const page = designPageOf(d, el, PRESET_FALLBACK)!;
      const w = typeof el.width === 'number' ? el.width : 0;
      const hgt = typeof el.height === 'number' ? el.height : 0;
      const pin = { ox: typeof c.ox === 'number' ? c.ox : c.x - (el.x as number), oy: typeof c.oy === 'number' ? c.oy : c.y - (el.y as number) };
      const point = role === 'theme' ? null : pinToFrame(pin, { width: w, height: hgt }, page.size, !!page.ux);
      const card = { id: el.id, role, label: page.label };
      if (!point) {
        const out = { ...card, picked: page.label, path: [], note: 'the pin is on the card\'s header, footer or outside its frame: the card itself' };
        if (opts.json) { console.log(JSON.stringify(out, null, 2)); return; }
        console.log(`picked: ${page.label} (the card itself: the pin is on its header or outside its frame)`);
        return;
      }
      const lay = designLayout(page.size, designBodyBox({ width: w, height: hgt }, !!page.ux));
      const use: DesignUse = role === 'use' ? ((el.customData as { dc: { use: DesignUse } }).dc.use) : { master: (el.customData as { dc: { master: { name: string } } }).dc.master.name };
      try {
        const r = await designShotHooks.pick({ html: designDocument(page), width: lay.w, height: lay.h, x: point.x, y: point.y });
        const dir = shotDir({ ...h }, slug, opts.out);
        const file = join(dir, `pick-${commentId}-${stamp()}.png`);
        writeFileSync(file, r.crop);
        // D16: a wrapper's `data-dc-use` is `master[/variant]`, its `data-dc-lib` the library it comes
        // from. Both are page text (a master's html can carry them itself): only a value that passes the
        // slug and name rules ever becomes a `design master` line.
        const named = r.uses.map((u, i) => {
          const lib = r.libs?.[i] ?? '';
          return lib && parseRef(`${lib}/${u.split('/')[0]}`) ? `${lib}/${u}` : u;
        });
        const inner = named[named.length - 1] ?? page.label;
        const innerUse = r.uses[r.uses.length - 1];
        const innerLib = r.libs?.[r.libs.length - 1] ?? '';
        const innerRef = innerUse !== undefined ? parseRef(innerLib ? `${innerLib}/${innerUse.split('/')[0]}` : innerUse.split('/')[0]) : null;
        const innerKey = innerRef ? refText(innerRef) : useKey(d, use);
        const innerMaster = innerRef?.master ?? use.master;
        const fixOn = innerRef?.lib && innerRef.lib !== slug ? innerRef.lib : (innerRef ? slug : use.lib ?? slug);
        const ux = masterEntryOf(d, innerKey)?.master.ux;
        if (opts.json) { console.log(JSON.stringify({ ...card, picked: inner, path: r.path, uses: named, point, crop: file, ...(ux ? { ux } : {}) }, null, 2)); return; }
        console.log(`picked: ${chalk.bold(inner)}`);
        console.log(`  path: ${named.join(' > ')}`);
        if (r.path.length) console.log(chalk.dim(`  at: ${r.path[r.path.length - 1]}`));
        if (ux) console.log(`  ux: ${ux}`);
        console.log(`  crop: ${file} (read it to confirm what the pin sits on)`);
        console.log(chalk.dim(`  Fix it at the right level: a token (design token), the master (${fixOn !== slug ? `on its library: design users ${fixOn} ${innerMaster} first, then ` : ''}design master ${fixOn} ${innerMaster} --file … --shot), or this instance's props (design use … --replace ${el.id}). Then reply in text; never resolve.`));
      } catch (err) {
        if (!(err instanceof BoardShotError)) throw err;
        const used = expandUse(d, use).used;
        if (opts.json) { console.log(JSON.stringify({ ...card, picked: null, masters: used, skipped: err.message }, null, 2)); return; }
        console.log(chalk.yellow('⚠') + ` pick skipped: ${err.message}`);
        console.log(`  the card uses: ${used.join(', ')}`);
      }
    }));

  registerDesignMerge(design, h);

  void success; void info; void boardSections;
}
