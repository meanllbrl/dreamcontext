/**
 * `dreamcontext whiteboard design …` (C8, C10, C11): themes, masters and instances on a design
 * board. Every write goes through `mutateWhiteboard` (one lock per call) with the same board-scope
 * asserts as `add`; `--shot` photographs every section a write reached AFTER the lock is released.
 */
import type { Command } from 'commander';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  DESIGN_STATES,
  boardDesignOf,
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
  DESIGN_LEVELS,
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
  masterUsage,
  notDesignBoard,
  parseThemeFile,
  placeUses,
  setTokens,
  upsertMaster,
  upsertTheme,
} from '../../lib/whiteboards/design-ops.js';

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

/** A write's tail: tall screens, shots, problems, JSON. */
async function finishWrite(
  h: DesignCliHelpers, root: string, slug: string, change: DesignChange | { ids: string[] }, opts: ShotOpts,
  json: Record<string, unknown>, lines: string[],
): Promise<void> {
  const fit = await fitCards(h, root, slug, affectedSections(readWhiteboard(root, slug).board, change).ids);
  const { board } = readWhiteboard(root, slug);
  const reach = affectedSections(board, change);
  const shots = await shootSections(h, root, slug, reach.sections, opts);
  const problems = designProblems(board);
  if (opts.json) {
    console.log(JSON.stringify({
      ...json, affected: reach.ids, sections: reach.sections.map((s) => s.id), shots: shots.files, ...(shots.skipped ? { shotSkipped: shots.skipped } : {}),
      fits: fit.changes, ...(fit.skipped ? { fitSkipped: fit.skipped } : {}), problems,
    }, null, 2));
    return;
  }
  for (const l of lines) console.log(l);
  for (const l of fitLines(fit)) console.log(`  ${l}`);
  console.log(chalk.dim(`  reaches ${reach.ids.length} card${reach.ids.length === 1 ? '' : 's'} in ${reach.sections.length} section${reach.sections.length === 1 ? '' : 's'}${reach.sections.length ? `: ${reach.sections.map((s) => s.title || s.id).join(', ')}` : ''}`));
  printShots(shots, opts);
  if (problems.length) {
    console.log(chalk.yellow(`  ${problems.length} design problem${problems.length === 1 ? '' : 's'} on the board (design list ${slug}):`));
    for (const p of problems.slice(0, 8)) console.log(`    - ${p.message}`);
    if (problems.length > 8) console.log(`    … ${problems.length - 8} more`);
  }
}

// ─── the commands ────────────────────────────────────────────────────────────

export function registerDesignCommands(wb: Command, h: DesignCliHelpers): void {
  const design = wb.command('design')
    .description('Design mode: themes (tokens), masters (agent-written HTML) and instances that change with their master; `design list <board>` first');

  // --- init ---
  design.command('init <slug>')
    .description('Mark a board as a design board and lay out its sections (theme, frames, atoms, components, screens) with the starter themes, frames and atoms; a re-run only fills what is missing, never overwrites')
    .option('--preset <starter|none>', 'starter: every preset frame and atom (default); none: themes and sections only', 'starter')
    .option('--theme-file <file>', 'The project\'s light theme: JSON { "tokens": {…} } (missing standard keys are filled from the preset)')
    .option('--dark-file <file>', 'The project\'s dark theme: JSON { "tokens": {…} } with only what differs; it extends the light theme')
    .option('--theme-name <name>', 'Name of the light theme', 'light')
    .option('--dark-name <name>', 'Name of the dark theme', 'dark')
    .option('--lang <en|tr>', 'Section titles and the "how this board works" note', 'en')
    .option('--shot', 'Photograph every section after the write and print the PNG paths')
    .option('--out <dir>', 'Where --shot writes (default $TMPDIR/dc-design-<board>/)')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, opts: { preset: string; themeFile?: string; darkFile?: string; themeName: string; darkName: string; lang?: string } & ShotOpts) => {
      h.assertBoardInScope(slug);
      const root = ensureContextRoot();
      if (opts.preset !== 'starter' && opts.preset !== 'none') throw new WhiteboardValidationError(`--preset is starter or none (got '${opts.preset}')`);
      const lang = parseLang(opts.lang);
      const light = opts.themeFile ? parseThemeFile(readDesignFile(h, opts.themeFile, '--theme-file'), opts.themeName) : undefined;
      const dark = opts.darkFile ? parseThemeFile(readDesignFile(h, opts.darkFile, '--dark-file'), opts.darkName) : undefined;
      let result: ReturnType<typeof initDesign> | null = null;
      const res = await mutateWhiteboard(root, slug, (board) => {
        result = initDesign(board, { preset: opts.preset as 'starter' | 'none', lang, light, dark });
      });
      const r = result as unknown as ReturnType<typeof initDesign>;
      h.noteOwnWrite(root, slug, res, r.created);
      const lines: string[] = [];
      if (!res.changed) lines.push(`${slug} is already a design board with everything init places; nothing written.`);
      else {
        lines.push(chalk.green('✓') + ` ${slug} is a design board${r.marked ? ' (marked now)' : ''}: ${r.created.length} card${r.created.length === 1 ? '' : 's'} placed`);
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
      await finishWrite(h, root, slug, { theme: name }, opts, { id: o.id, created: o.created, filled }, lines);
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
      await finishWrite(h, root, slug, { theme: o.theme }, opts, { id: o.id, theme: o.theme, missingBase: o.missingBase }, lines);
    }));

  // --- master ---
  design.command('master <slug> <name>')
    .description('Upsert a master from an HTML file (an optional first <script type="application/json" data-dc-master> block holds level, props, variants, size, states, ux); every instance changes with it')
    .requiredOption('--file <x.html>', 'The master source')
    .option('--level <atom|component|screen|frame>', 'Its level (overrides the meta block)')
    .option('--ux <text>', 'How it should feel when used: timing, feedback (atoms and components; overrides the meta block)')
    .option('--title <text>', 'Card title')
    .option('--tag <tag>', 'The section it sits in (default: by level)')
    .option('--lang <en|tr>', 'A new section\'s title language (default: the board\'s titles, else en)')
    .option('--shot', 'Photograph every section the master reaches and print the PNG paths')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, name: string, opts: { file: string; level?: string; ux?: string; title?: string; tag?: string; lang?: string } & ShotOpts) => {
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
      assertMarked(readWhiteboard(root, slug).board, slug);
      let out: ReturnType<typeof upsertMaster> | null = null;
      const res = await mutateWhiteboard(root, slug, (board) => {
        assertMarked(board, slug);
        out = upsertMaster(board, master, parsed.html, { title: opts.title, tag: opts.tag, lang });
      });
      const o = out as unknown as ReturnType<typeof upsertMaster>;
      h.noteOwnWrite(root, slug, res, [o.id]);
      const lines = [chalk.green('✓') + ` ${o.created ? 'Added' : 'Updated'} master ${chalk.bold(name)} (${o.id}) on ${slug}`];
      if (o.oldBox && o.oldBox.h !== o.box.h) lines.push(chalk.dim(`  the card ${o.box.h > o.oldBox.h ? 'grew' : 'shrank'} by its UX footer (${Math.abs(o.box.h - o.oldBox.h)}px)`));
      await finishWrite(h, root, slug, { master: name }, opts, { id: o.id, created: o.created }, lines);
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
      assertMarked(readWhiteboard(root, slug).board, slug);
      let out: ReturnType<typeof placeUses> | null = null;
      const res = await mutateWhiteboard(root, slug, (board) => {
        assertMarked(board, slug);
        out = placeUses(board, {
          master, variant: opts.variant, themes, states, props: parseProps(opts.prop),
          ...(size ? { size: { w: size[0], h: size[1] } } : {}), tag: opts.tag, ...(at ? { at: { x: at[0], y: at[1] } } : {}),
          replace: opts.replace, lang: optionalLang(opts.lang),
        });
      });
      const o = out as unknown as ReturnType<typeof placeUses>;
      h.noteOwnWrite(root, slug, res, o.ids);
      const lines = [chalk.green('✓') + ` ${o.replaced ? 'Replaced' : 'Placed'} ${o.ids.length} instance${o.ids.length === 1 ? '' : 's'} of ${chalk.bold(master)}${opts.variant ? `/${opts.variant}` : ''} on ${slug}: ${o.ids.join(', ')}`];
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
      const d = boardDesignOf(board.elements);
      const usage = masterUsage(d, board);
      const clipped = await clippedScreens(board, slug);
      const problems = [...designProblems(board), ...clipped.problems];
      const themes = [...d.themes.values()].map((t) => ({
        name: t.theme.name, id: t.id, scheme: t.theme.scheme ?? 'light', extends: t.theme.extends ?? null,
        default: t.theme.name === d.defaultTheme, tokens: Object.keys(t.theme.tokens ?? {}).length, css: t.css !== undefined,
      }));
      const masters = [...d.masters.values()].map((m) => ({
        name: m.master.name, id: m.id, level: m.master.level ?? 'component', props: Object.keys(m.master.props ?? {}),
        variants: Object.keys(m.master.variants ?? {}), states: m.master.states ?? [], size: m.master.size ?? null,
        ux: m.master.ux ?? null, uses: usage.get(m.master.name)?.uses ?? 0, sections: usage.get(m.master.name)?.sections ?? [],
      }));
      if (opts.json) {
        console.log(JSON.stringify({
          slug, design: marked, defaultTheme: d.defaultTheme, themes, masters, instances: d.uses.length, problems,
          ...(clipped.unchecked.length ? { heightsUnchecked: clipped.unchecked, heightsSkipped: clipped.skipped } : {}),
        }, null, 2));
        return;
      }
      if (!marked) console.log(chalk.yellow('⚠') + ` ${slug} is not a design board (run \`dreamcontext whiteboard design init ${slug}\` to make it one).`);
      if (!marked && d.roles.size === 0) return;
      console.log(chalk.bold('Themes') + chalk.dim(`  (default: ${d.defaultTheme ?? 'none'})`));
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
        }
      }
      console.log(`${d.uses.length} instance${d.uses.length === 1 ? '' : 's'}`);
      if (problems.length) {
        console.log(chalk.yellow(`Problems (${problems.length}):`));
        for (const p of problems) console.log(`  - ${p.message}${p.ids?.length ? chalk.dim(`  [${p.ids.slice(0, 4).join(', ')}]`) : ''}`);
      } else console.log(chalk.green('No problems.'));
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
  design.command('show <slug> <name>')
    .description('One master or theme: its meta and UX note; --raw prints the source file (edit it, then `design master --file`); --expanded prints the page an instance draws')
    .option('--raw', 'The source as a file: the meta block, then the HTML (a theme: its JSON)')
    .option('--expanded', 'The resolved page (theme tokens + shared CSS + expanded HTML)')
    .option('--variant <v>', 'With --expanded')
    .option('--theme <t>', 'With --expanded')
    .option('--prop <k=v>', 'With --expanded (repeatable)', collect, [])
    .option('--state <s>', 'With --expanded: a state, or several comma-separated')
    .option('--json', 'Machine-readable output')
    .action(h.run((slug: string, name: string, opts: { raw?: boolean; expanded?: boolean; variant?: string; theme?: string; prop: string[]; state?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const { board } = readWhiteboard(root, slug);
      if (!isDesignBoard(board.frontmatter) && !opts.json && !opts.raw && !opts.expanded) console.log(chalk.yellow('⚠') + ` ${slug} is not a design board.`);
      const d = boardDesignOf(board.elements);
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
      const d = boardDesignOf(board.elements);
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
      const use = role === 'use' ? ((el.customData as { dc: { use: { master: string } } }).dc.use) : { master: (el.customData as { dc: { master: { name: string } } }).dc.master.name };
      try {
        const r = await designShotHooks.pick({ html: designDocument(page), width: lay.w, height: lay.h, x: point.x, y: point.y });
        const dir = shotDir({ ...h }, slug, opts.out);
        const file = join(dir, `pick-${commentId}-${stamp()}.png`);
        writeFileSync(file, r.crop);
        const inner = r.uses[r.uses.length - 1] ?? page.label;
        const innerMaster = inner.split('/')[0];
        const ux = d.masters.get(innerMaster)?.master.ux;
        if (opts.json) { console.log(JSON.stringify({ ...card, picked: inner, path: r.path, uses: r.uses, point, crop: file, ...(ux ? { ux } : {}) }, null, 2)); return; }
        console.log(`picked: ${chalk.bold(inner)}`);
        console.log(`  path: ${r.uses.join(' > ')}`);
        if (r.path.length) console.log(chalk.dim(`  at: ${r.path[r.path.length - 1]}`));
        if (ux) console.log(`  ux: ${ux}`);
        console.log(`  crop: ${file} (read it to confirm what the pin sits on)`);
        console.log(chalk.dim(`  Fix it at the right level: a token (design token), the master (design master ${slug} ${innerMaster} --file … --shot), or this instance's props (design use … --replace ${el.id}). Then reply in text; never resolve.`));
      } catch (err) {
        if (!(err instanceof BoardShotError)) throw err;
        const used = expandUse(d, use).used;
        if (opts.json) { console.log(JSON.stringify({ ...card, picked: null, masters: used, skipped: err.message }, null, 2)); return; }
        console.log(chalk.yellow('⚠') + ` pick skipped: ${err.message}`);
        console.log(`  the card uses: ${used.join(', ')}`);
      }
    }));

  void success; void info; void boardSections;
}
