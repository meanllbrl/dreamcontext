import { Command } from 'commander';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import chalk from 'chalk';
import { ensureContextRoot } from '../../lib/context-path.js';
import { success, error, info } from '../../lib/format.js';
import {
  createWhiteboard,
  renameWhiteboard,
  listWhiteboards,
  mutateWhiteboard,
  nextIndices,
  readWhiteboard,
  boardName,
  DEFAULT_WHITEBOARD,
  renameWhiteboardGroup,
  setWhiteboardGroup,
} from '../../lib/whiteboards/store.js';
import { WhiteboardError, WhiteboardValidationError } from '../../lib/whiteboards/errors.js';
import { addComment, deleteComment, listComments, replyToComment, setCommentResolved, type BoardComment } from '../../lib/whiteboards/comments.js';
import { commentsForAgent, quotedLines, renderCommentsForAgent } from '../../lib/whiteboards/comments-ask.js';
import { pageExists, widgetBox, widgetElementAt, widgetPayloadFor, widgetRefExists } from '../../lib/whiteboards/widget-add.js';
import { AGENT_BOARD_ENV, AGENT_SCRATCH_ENV, AGENT_SELF_ENV } from '../../lib/automations/types.js';
import { agentsOnElements } from '../../lib/whiteboards/agents.js';
import { boardFileRelPath, fileIdFor, imageBox, imageSize, makeImageElement, sniffImageType, writeBoardFile } from '../../lib/whiteboards/files.js';
import { checkWebUrl, foldGroup, isValidRef, isValidTag, parseGroupInput } from '../../lib/whiteboards/validate.js';
import {
  WIDGET_KINDS,
  WIDGET_SIZES,
  DEFAULT_WIDGET_SIZES,
  isWidgetKind,
  isCardColor,
  CARD_COLORS,
  type CardColor,
  isWidgetSize,
  isValidPageRef,
  pageRefKind,
  elementTag,
  type WidgetSize,
} from '../../lib/whiteboards/widgets.js';
import {
  applyUpdate,
  swapPicture,
  describeElement,
  elementBBox,
  formatBBox,
  liveElements,
  moveElements,
  parseMoves,
  shiftMoves,
  prepareImport,
  readImportSource,
  removeElements,
  sourceBBox,
  unionBBox,
  type BBox,
  type ElementMove,
  type ElementView,
} from '../../lib/whiteboards/ops.js';
import {
  assertFree,
  assertGrowthFree,
  GRID_PITCH,
  hasAnchor,
  occupantsOf,
  placeFree,
  tagBBox,
  tagGroups,
  WhiteboardOverlapError,
  type Anchor,
} from '../../lib/whiteboards/layout.js';
import { foldOwnWrite, noteShow, unseenBySession, type SinceLastShow } from '../../lib/whiteboards/seen.js';
import { FOCUS_MAX_IDS, focusBlock, focusLines } from '../../lib/whiteboards/focus.js';
import { MOCKUP_DEFAULT_WIDTH, runMockup, type MockupFile, type MockupPlace } from '../../lib/whiteboards/mockup.js';
import { contentRegion, fitScale, MAX_SIDE, renderScene } from '../../lib/whiteboards/render.js';
import { shootBoard } from '../../lib/whiteboards/board-shots.js';
import { boardExportPlan } from '../../lib/whiteboards/board-export.js';
import { registerDesignCommands } from './whiteboard-design.js';
import { affectedBy, boardDesignOf, type BoardDesign } from '../../lib/whiteboards/design.js';
import { reachLine, usedLibraryMasters } from '../../lib/whiteboards/design-libraries.js';

/** Who loses a removed master or theme (C8): the instances still rendering it, by id. */
function designLosses(before: BoardDesign, removed: readonly string[]): string[] {
  const gone = new Set(removed);
  const out: string[] = [];
  for (const [name, m] of before.masters) {
    if (!gone.has(m.id)) continue;
    const left = affectedBy(before, { master: name }).filter((id) => !gone.has(id) && before.uses.some((u) => u.id === id));
    if (left.length) out.push(`master '${name}' removed: ${left.length} instance${left.length === 1 ? '' : 's'} now draw a missing box (${left.slice(0, 6).join(', ')}${left.length > 6 ? ', …' : ''})`);
  }
  for (const [name, t] of before.themes) {
    if (!gone.has(t.id)) continue;
    const users = before.uses.filter((u) => u.use.theme === name && !gone.has(u.id)).map((u) => u.id);
    const kids = [...before.themes.values()].filter((o) => o.theme.extends === name && !gone.has(o.id)).map((o) => o.theme.name);
    if (users.length || kids.length || name === before.defaultTheme) {
      out.push(`theme '${name}' removed: ${users.length} instance${users.length === 1 ? '' : 's'} fall back to the default theme${kids.length ? `; ${kids.join(', ')} extended it` : ''}${name === before.defaultTheme ? '; it was the default theme' : ''}`);
    }
  }
  return out;
}
import { exportShots, SPLIT_MODES, splitBoard, type Section, type SplitMode } from '../../lib/whiteboards/split.js';
import { auditWarning, buildSpecDrawing, formatPieceList, kitTopics, loadBuilder, noteWarning, readKitReference, readKitTopic } from '../../lib/whiteboards/spec-draw.js';
import type { MutateResult } from '../../lib/whiteboards/store.js';
import type { WhiteboardElement } from '../../lib/whiteboards/widgets.js';
import {
  addPage,
  addSection,
  applyWikiEdit,
  findSectionIndex,
  movePage,
  moveSection,
  removePage,
  removeSection,
  resolveWikiCard,
  wikiCards,
  wikiCardView,
  type WikiCardView,
  type WikiNav,
} from '../../lib/whiteboards/nav.js';
import { realPath } from '../../lib/real-path.js';
import {
  boardSections,
  mockupOf,
  outlineLines,
  resolveSection,
  sectionText,
  SHOW_FULL_MAX,
  type BoardSection,
  type MockupMeta,
} from '../../lib/whiteboards/sections.js';

/**
 * `dreamcontext whiteboard` — the agent's hands on a board. Every write goes through
 * `mutateWhiteboard` (lock, read, merge-safe edit, atomic write), so a CLI edit and a browser
 * save interleave without losing either. `show --json` is how an agent reads back what the
 * user did — which todos they ticked, where they moved things.
 */

const collect = (v: string, prev: string[]): string[] => [...prev, v];

/** The placement flags `add` and `draw` share. */
interface PlaceOpts {
  at?: string;
  below?: string;
  rightOf?: string;
  alignLeft?: string;
  allowOverlap?: boolean;
}

function parsePair(raw: string | undefined, label: string): [number, number] | undefined {
  if (raw === undefined) return undefined;
  const parts = raw.split(',').map((p) => Number(p.trim()));
  if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) {
    throw new WhiteboardValidationError(`${label} must be two numbers, e.g. 100,200 (got '${raw}')`);
  }
  return [parts[0], parts[1]];
}

function parseAt(raw: string | undefined): { x: number; y: number } | undefined {
  const p = parsePair(raw, '--at');
  return p ? { x: p[0], y: p[1] } : undefined;
}

/** `--below` / `--right-of` / `--align-left`: tags checked, and never together with `--at`. */
function parseAnchor(opts: { at?: string; below?: string; rightOf?: string; alignLeft?: string }): Anchor {
  const anchor: Anchor = { below: opts.below, rightOf: opts.rightOf, alignLeft: opts.alignLeft };
  for (const [flag, tag] of [['--below', opts.below], ['--right-of', opts.rightOf], ['--align-left', opts.alignLeft]] as const) {
    if (tag !== undefined && !isValidTag(tag)) throw new WhiteboardValidationError(`invalid tag '${tag}' for ${flag}`);
  }
  if (opts.at !== undefined && hasAnchor(anchor)) {
    throw new WhiteboardValidationError('use --at or --below / --right-of / --align-left, not both');
  }
  if (opts.below !== undefined && opts.rightOf !== undefined) throw new WhiteboardValidationError('use --below or --right-of, not both');
  return anchor;
}

/** The elements a write touched, folded into this session's "last show" note. */
function noteOwnWrite(root: string, slug: string, res: MutateResult, touched: readonly string[]): void {
  foldOwnWrite(root, slug, { before: res.before, rev: res.rev, elements: res.board.elements }, touched);
}

/**
 * The one line after a placing write that tells the agent how to look at what it did. Said
 * here, at the moment it wants to look, because the wrong way to look (a browser on the
 * user's dashboard) is the one within reach.
 */
function lookHint(slug: string, tag: string | undefined, box: BBox | null): string | null {
  if (!tag && !box) return null;
  const dir = process.env[AGENT_SCRATCH_ENV]?.trim() ? `$${AGENT_SCRATCH_ENV}` : process.platform === 'win32' ? tmpdir() : '/tmp';
  const where = tag ? `--tag ${tag}` : `--region ${formatBBox(box!)}`;
  return `  Look at it: dreamcontext whiteboard render ${slug} ${where} --out ${dir}/${slug}${tag ? `-${tag}` : ''}.png (never a browser or the user's dashboard)`;
}

/**
 * `--size s|m|l|xl` is a grid preset (A17); `--size w,h` (back-compat) is a free-form size
 * that leaves `dc.size` unset, so the dashboard shows it at the nearest preset.
 */
function parseSize(raw: string | undefined): WidgetSize | { w: number; h: number } | undefined {
  if (raw !== undefined && isWidgetSize(raw.trim().toLowerCase())) return raw.trim().toLowerCase() as WidgetSize;
  if (raw !== undefined && !raw.includes(',')) {
    throw new WhiteboardValidationError(`--size must be one of ${Object.keys(WIDGET_SIZES).join('|')} or w,h (got '${raw}')`);
  }
  const p = parsePair(raw, '--size');
  if (!p) return undefined;
  if (!(p[0] > 0 && p[1] > 0)) throw new WhiteboardValidationError('--size must be positive (w,h > 0)');
  return { w: p[0], h: p[1] };
}

function readTextOpt(opts: { text?: string; file?: string }): string | undefined {
  if (opts.text !== undefined && opts.file !== undefined) throw new WhiteboardValidationError('use --text or --file, not both');
  if (opts.file !== undefined) return readFileSync(assertFileInScope(opts.file), 'utf-8');
  return opts.text;
}

// ── The board agent's second layer ───────────────────────────────────────────────────────────
// A home-board agent runs with `DREAMCONTEXT_AGENT_BOARD` set and a permission allowlist that
// already limits its writes to its own board. These checks are the CLI's own copy of that
// rule, so a rule that is mis-spelled or widened upstream still cannot reach another board.

/** The board this process is limited to, or null when no board agent is running it. */
function scopedBoard(): string | null {
  const v = process.env[AGENT_BOARD_ENV]?.trim();
  return v ? v : null;
}

/** Refuse a write to any board other than the running agent's own. */
function assertBoardInScope(slug: string): void {
  const home = scopedBoard();
  if (home !== null && slug !== home) {
    throw new WhiteboardValidationError(`this agent acts only on its own board '${home}', not '${slug}'`);
  }
}

/** The real path of `dir`, or null when it is unset or does not resolve. */
function realDir(dir: string | null | undefined): string | null {
  if (!dir) return null;
  try {
    return realPath(dir);
  } catch {
    return null;
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** An element a file the `draw` skill built carries: a string id and an Excalidraw type. A kit spec's blocks carry neither. */
function isExcalidrawElement(e: unknown): boolean {
  const o = e as { id?: unknown; type?: unknown } | null;
  return !!o && typeof o.id === 'string' && o.id.length > 0 && typeof o.type === 'string';
}

/**
 * While a board agent runs, `--file` may come ONLY from its two writable folders: its scratch
 * folder (`$DREAMCONTEXT_AGENT_SCRATCH`) and `<brain>/automations/output/<self>/`. The content
 * lands on a synced board, and the agent's Read deny rules bind Claude's tools, not this child
 * process, so anywhere else in the project (`.env`, `.claude/settings.local.json`) is refused
 * too. A symlink is refused outright, and both sides are compared by real path. Returns the
 * path to read.
 */
function assertFileInScope(file: string, flag = '--file'): string {
  if (scopedBoard() === null) return file;
  const self = process.env[AGENT_SELF_ENV]?.trim();
  const allowed = [
    realDir(process.env[AGENT_SCRATCH_ENV]?.trim()),
    self ? realDir(join(ensureContextRoot(), 'automations', 'output', self)) : null,
  ].filter((d): d is string => d !== null);
  const refuse = (why: string): never => {
    throw new WhiteboardValidationError(
      `${flag} '${file}' ${why}; a board agent may only read files from its scratch folder ($${AGENT_SCRATCH_ENV}) `
      + `or _dream_context/automations/output/${self || '<self>'}/`,
    );
  };
  let real: string;
  try {
    if (lstatSync(file).isSymbolicLink()) refuse('is a symlink');
    real = realPath(file);
  } catch (err) {
    if (err instanceof WhiteboardValidationError) throw err;
    throw new WhiteboardValidationError(`cannot read ${flag} '${file}': ${(err as Error).message}`);
  }
  if (!allowed.some((dir) => isInside(dir, real))) refuse('is outside the folders this agent may read from');
  return real;
}

/** Wrap an action: a whiteboard failure prints its message and exits non-zero. */
function run<A extends unknown[]>(fn: (...args: A) => Promise<void> | void): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (err) {
      // A refused placement is data an agent acts on: under --json it goes to stdout whole.
      if (err instanceof WhiteboardOverlapError && process.argv.includes('--json')) {
        console.log(JSON.stringify(err.toJSON(), null, 2));
        process.exitCode = 1;
        return;
      }
      if (err instanceof WhiteboardError || err instanceof Error) {
        error((err as Error).message);
        process.exitCode = 1;
        return;
      }
      throw err;
    }
  };
}

function viewLines(v: ElementView): string[] {
  const what = v.kind ? `${v.kind}${v.ref ? `:${v.ref}` : ''}${v.design ? ` ${v.design}` : ''}` : v.type;
  const label = v.title ?? v.text ?? v.url ?? '';
  const tag = v.tag ? chalk.cyan(` #${v.tag}`) : '';
  const color = v.color ? chalk.dim(` color:${v.color}`) : '';
  const out = [`  ${chalk.dim(v.id)}  ${chalk.bold(what)}  ${label.split('\n')[0]}${tag}${color}  ${chalk.dim(`@${formatBBox(v.bbox)}`)}`];
  if (v.items) {
    v.items.forEach((it, i) => out.push(`      ${i + 1}. [${it.done ? 'x' : ' '}] ${it.text}  ${chalk.dim(it.id)}`));
  }
  return out;
}

function printView(v: ElementView): void {
  for (const line of viewLines(v)) console.log(line);
}

/** One element as `show --section --json` gives it: today's view, plus a picture's file and mockup source. */
function sectionElementView(el: WhiteboardElement, full: boolean, picturePath: (fileId: string) => string | null): ElementView & { file?: string | null; mockup?: MockupMeta } {
  const v: ElementView & { file?: string | null; mockup?: MockupMeta } = describeElement(el, full);
  if (el.type === 'image' && typeof el.fileId === 'string') v.file = picturePath(el.fileId);
  const m = mockupOf(el);
  if (m) v.mockup = m;
  return v;
}

function countByTag(list: readonly { tag: string | null }[]): Map<string | null, number> {
  const m = new Map<string | null, number>();
  for (const c of list) m.set(c.tag, (m.get(c.tag) ?? 0) + 1);
  return m;
}

function sinceJson(s: SinceLastShow): Record<string, unknown> {
  const tags = new Set([...s.added, ...s.changed, ...s.removed].map((c) => c.tag));
  const [a, c, r] = [countByTag(s.added), countByTag(s.changed), countByTag(s.removed)];
  return {
    lastShow: s.at,
    added: s.added.length,
    changed: s.changed.length,
    removed: s.removed.length,
    byTag: [...tags].map((tag) => ({ tag, added: a.get(tag) ?? 0, changed: c.get(tag) ?? 0, removed: r.get(tag) ?? 0 })),
    ids: { added: s.added.map((x) => x.id), changed: s.changed.map((x) => x.id), removed: s.removed.map((x) => x.id) },
  };
}

function sinceLine(s: SinceLastShow): string {
  const part = (n: number, verb: string, list: readonly { tag: string | null }[]) => {
    if (n === 0) return null;
    const tags = [...countByTag(list).entries()].map(([t, k]) => `${t ? `#${t}` : 'untagged'} ${k}`).join(', ');
    return `${n} ${verb} (${tags})`;
  };
  const parts = [part(s.added.length, 'added', s.added), part(s.changed.length, 'moved or edited', s.changed), part(s.removed.length, 'removed', s.removed)]
    .filter(Boolean)
    .join(', ');
  return `Changed by someone else since your last show (${s.at.slice(0, 16).replace('T', ' ')} UTC): ${parts}. Re-check free space before you place anything.`;
}

function navLines(nav: WikiNav): string[] {
  const out: string[] = [];
  nav.sections.forEach((s, i) => {
    out.push(`  ${i}. ${chalk.bold(s.title)}  ${chalk.dim(s.id)}`);
    s.pages.forEach((p, j) => {
      const label = p.label ? `  ${p.label}` : '';
      out.push(`      ${j}. ${p.ref}${chalk.dim(`  ${pageRefKind(p.ref) === 'knowledge' ? 'knowledge' : pageRefKind(p.ref)}`)}${label}`);
    });
  });
  return out;
}

function printNav(nav: WikiNav): void {
  for (const line of navLines(nav)) console.log(line);
}

function parseIndex(raw: string | undefined, label: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new WhiteboardValidationError(`${label} must be an integer (got '${raw}')`);
  return n;
}

/** Run a list edit on one wiki card under the board's lock; returns the card as written. */
async function editWikiCard(
  root: string,
  slug: string,
  cardId: string | undefined,
  fn: (nav: WikiNav) => WikiNav,
): Promise<WikiCardView> {
  assertBoardInScope(slug);
  let out: WikiCardView | null = null;
  const res = await mutateWhiteboard(root, slug, (board) => {
    const card = resolveWikiCard(board.elements, slug, cardId);
    const i = board.elements.indexOf(card);
    board.elements[i] = applyWikiEdit(card, fn);
    out = wikiCardView(board.elements[i]);
  });
  const card = out as unknown as WikiCardView;
  noteOwnWrite(root, slug, res, [card.id]);
  return card;
}

function cardName(card: WikiCardView): string {
  return card.title ? `wiki card "${card.title}"` : `wiki card ${card.id}`;
}

function registerNavCommands(wb: Command): void {
  const nav = wb
    .command('nav')
    .description('A wiki card\'s list: sections of pages (knowledge slugs or project .md/.pdf/.html paths), stored in the card on the board');
  const cardOpt = '--card <widget-id>';
  const cardHelp = 'The wiki card to edit (may be left out when the board has exactly one)';

  // --- nav list ---
  nav.command('list <slug>', { isDefault: true })
    .description('List a wiki card\'s sections and pages, with their 0-based positions')
    .option(cardOpt, cardHelp)
    .option('--json', 'Machine-readable output')
    .action(run((slug: string, opts: { card?: string; json?: boolean }) => {
      const { board } = readWhiteboard(ensureContextRoot(), slug);
      const card = wikiCardView(resolveWikiCard(board.elements, slug, opts.card));
      if (opts.json) {
        console.log(JSON.stringify({ slug, card }, null, 2));
        return;
      }
      if (card.sections.length === 0) {
        info(`The ${cardName(card)} on ${slug} is empty. Add a section: dreamcontext whiteboard nav add ${slug} --card ${card.id} --section "<title>"`);
        return;
      }
      printNav(card);
    }));

  // --- nav add ---
  nav.command('add <slug>')
    .description('Add a section (--section <title>), or a page to a section (--section <id|title> --page <ref>); a page into a missing section creates it')
    .requiredOption('--section <id|title>', 'Section id or title (a new section\'s title)')
    .option('--page <ref>', 'Knowledge slug or project-relative .md/.pdf/.html path')
    .option('--label <text>', 'Label for the page (default: the page\'s own title)')
    .option('--at <index>', '0-based position to insert at (default: the end)')
    .option(cardOpt, cardHelp)
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, opts: { section: string; page?: string; label?: string; at?: string; card?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const at = parseIndex(opts.at, '--at');
      if (opts.page !== undefined && !isValidPageRef(opts.page)) {
        throw new WhiteboardValidationError(`invalid page ref '${opts.page}' (a knowledge slug, or a project-relative .md/.pdf/.html path with no '..')`);
      }
      if (opts.page === undefined && opts.label !== undefined) throw new WhiteboardValidationError('--label applies to a page (--page <ref>)');
      let created = false;
      const card = await editWikiCard(root, slug, opts.card, (cur) => {
        if (opts.page === undefined) {
          created = true;
          return addSection(cur, opts.section, { at }).nav;
        }
        let next = cur;
        let key = opts.section;
        try {
          findSectionIndex(cur, key);
        } catch (err) {
          if (!(err instanceof WhiteboardValidationError) || !/^no section/.test(err.message)) throw err;
          const added = addSection(cur, opts.section);
          next = added.nav;
          key = added.section.id;
          created = true;
        }
        return addPage(next, key, { ref: opts.page, label: opts.label }, { at });
      });
      const warning = opts.page !== undefined && !pageExists(root, opts.page)
        ? `no page '${opts.page}' exists yet; the card will show it as "not found" until it does`
        : null;
      if (opts.json) {
        if (warning) console.error(`⚠ ${warning}`);
        console.log(JSON.stringify({ slug, card }, null, 2));
        return;
      }
      if (warning) console.log(chalk.yellow('⚠') + ' ' + warning);
      if (opts.page === undefined) success(`Added section ${chalk.bold(opts.section)} to the ${cardName(card)} on ${slug}`);
      else success(`Added ${chalk.bold(opts.page)} to ${created ? 'new ' : ''}section ${chalk.bold(opts.section)} of the ${cardName(card)} on ${slug}`);
      printNav(card);
    }));

  // --- nav remove ---
  nav.command('remove <slug>')
    .description('Remove a section (and its pages), or one page from it with --page')
    .requiredOption('--section <id|title>', 'Section id or title')
    .option('--page <ref|#n>', 'The page\'s ref, or its 0-based position (#n)')
    .option(cardOpt, cardHelp)
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, opts: { section: string; page?: string; card?: string; json?: boolean }) => {
      let removed = '';
      const card = await editWikiCard(ensureContextRoot(), slug, opts.card, (cur) => {
        if (opts.page === undefined) {
          const r = removeSection(cur, opts.section);
          removed = `section ${r.removed.title}`;
          return r.nav;
        }
        const r = removePage(cur, opts.section, opts.page);
        removed = r.removed.ref;
        return r.nav;
      });
      if (opts.json) {
        console.log(JSON.stringify({ slug, removed, card }, null, 2));
        return;
      }
      success(`Removed ${chalk.bold(removed)} from the ${cardName(card)} on ${slug}`);
      if (card.sections.length > 0) printNav(card);
    }));

  // --- nav move ---
  nav.command('move <slug>')
    .description('Reorder: move a section, or a page (--page) within its section or into --to-section, to 0-based --to')
    .requiredOption('--section <id|title>', 'Section id or title')
    .option('--page <ref|#n>', 'The page\'s ref, or its 0-based position (#n)')
    .requiredOption('--to <index>', 'Target 0-based position (negative counts from the end)')
    .option('--to-section <id|title>', 'Move the page into this section')
    .option(cardOpt, cardHelp)
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, opts: { section: string; page?: string; to: string; toSection?: string; card?: string; json?: boolean }) => {
      const to = parseIndex(opts.to, '--to')!;
      if (opts.page === undefined && opts.toSection !== undefined) throw new WhiteboardValidationError('--to-section applies to a page (--page <ref|#n>)');
      const card = await editWikiCard(ensureContextRoot(), slug, opts.card, (cur) => (opts.page === undefined
        ? moveSection(cur, opts.section, to)
        : movePage(cur, opts.section, opts.page, to, opts.toSection)));
      if (opts.json) {
        console.log(JSON.stringify({ slug, card }, null, 2));
        return;
      }
      success(`Moved ${chalk.bold(opts.page ?? opts.section)} on the ${cardName(card)} on ${slug}`);
      printNav(card);
    }));
}

function parseQuad(raw: string, label: string): BBox {
  const parts = raw.split(',').map((p) => Number(p.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new WhiteboardValidationError(`${label} must be four numbers x,y,w,h, e.g. 0,900,2400,1000 (got '${raw}')`);
  }
  if (!(parts[2] > 0 && parts[3] > 0)) throw new WhiteboardValidationError(`${label} needs a positive width and height`);
  return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
}

/**
 * Where `render` may write. Always a `.png`, never through a symlink or onto a folder; while a
 * board agent runs, only inside its scratch folder or `automations/output/<self>/` (the same
 * two folders `--file` may read from).
 */
function assertOutInScope(out: string): string {
  const target = resolve(out);
  if (!/\.png$/i.test(target)) throw new WhiteboardValidationError(`--out must name a .png file (got '${out}')`);
  try {
    const st = lstatSync(target);
    if (st.isSymbolicLink() || !st.isFile()) throw new WhiteboardValidationError(`--out '${out}' exists and is not a plain file`);
  } catch (err) {
    if (err instanceof WhiteboardValidationError) throw err;
  }
  const parent = realDir(dirname(target));
  if (!parent) throw new WhiteboardValidationError(`--out '${out}': its folder does not exist`);
  assertAgentMayWrite(parent, out);
  return join(parent, basename(target));
}

/** While a board agent runs, a picture is written only in its scratch folder or its own output folder. */
function assertAgentMayWrite(parent: string, out: string): void {
  if (scopedBoard() !== null) {
    const self = process.env[AGENT_SELF_ENV]?.trim();
    const allowed = [
      realDir(process.env[AGENT_SCRATCH_ENV]?.trim()),
      self ? realDir(join(ensureContextRoot(), 'automations', 'output', self)) : null,
    ].filter((d): d is string => d !== null);
    if (!allowed.some((dir) => dir === parent || isInside(dir, parent))) {
      throw new WhiteboardValidationError(
        `--out '${out}' is outside the folders this agent may write to; use $${AGENT_SCRATCH_ENV} or _dream_context/automations/output/${self || '<self>'}/`,
      );
    }
  }
}

/**
 * The folder `export --split` writes into: an existing real folder (never a symlink), or a new
 * one made in an existing parent; the same agent scope as a single `--out` file.
 */
function assertOutDirInScope(out: string): string {
  const target = resolve(out);
  if (/\.png$/i.test(target)) throw new WhiteboardValidationError(`--split writes several pictures: --out must name a folder (got '${out}')`);
  let exists = false;
  try {
    const st = lstatSync(target);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new WhiteboardValidationError(`--out '${out}' exists and is not a plain folder`);
    exists = true;
  } catch (err) {
    if (err instanceof WhiteboardValidationError) throw err;
  }
  const parent = realDir(dirname(target));
  if (!parent) throw new WhiteboardValidationError(`--out '${out}': its parent folder does not exist`);
  assertAgentMayWrite(parent, out);
  const dir = join(parent, basename(target));
  if (!exists) mkdirSync(dir);
  return dir;
}

/** A file name piece from a section label: letters, digits and dashes. */
function fileSlug(label: string): string {
  const s = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s.slice(0, 48) || 'part';
}

function registerPlaceAndRender(wb: Command): void {
  // --- place ---
  wb.command('place <slug>')
    .description(`Find free space: a grid-aligned x,y (multiples of ${GRID_PITCH}) where a box of --size covers nothing and keeps 16px clear; read-only`)
    .requiredOption('--size <w,h|s|m|l|xl>', 'The box to place: w,h (e.g. the bbox a draw printed) or a widget size')
    .option('--below <tag>', 'Under the group with this tag, lined up with its left edge')
    .option('--right-of <tag>', 'Right of the group with this tag, lined up with its top')
    .option('--align-left <tag>', 'Line it up with this group\'s left edge (with --below, or alone: the first free slot in its column)')
    .option('--json', 'Machine-readable output')
    .action(run((slug: string, opts: { size: string; below?: string; rightOf?: string; alignLeft?: string; json?: boolean }) => {
      const parsed = parseSize(opts.size)!;
      const [w, h] = typeof parsed === 'string' ? WIDGET_SIZES[parsed] : [parsed.w, parsed.h];
      const anchor = parseAnchor(opts);
      const { board } = readWhiteboard(ensureContextRoot(), slug);
      const pos = placeFree(board.elements, { w, h }, anchor);
      const where = anchor.below ? ` below #${anchor.below}` : anchor.rightOf ? ` right of #${anchor.rightOf}` : '';
      if (opts.json) {
        console.log(JSON.stringify({ slug, x: pos.x, y: pos.y, w, h, at: `${pos.x},${pos.y}`, grid: GRID_PITCH }, null, 2));
        return;
      }
      console.log(`${pos.x},${pos.y}`);
      console.log(chalk.dim(`  A ${w}x${h} box at ${pos.x},${pos.y}${where} covers nothing on ${slug} and sits on the ${GRID_PITCH}px grid.`));
      console.log(chalk.dim(`  This is a read; another session can take the spot before you write. draw/add --at re-check under the board lock,`));
      console.log(chalk.dim(`  and draw/add ${anchor.below ? `--below ${anchor.below}` : anchor.rightOf ? `--right-of ${anchor.rightOf}` : '--below <tag>'} picks the spot under the lock itself.`));
    }));

  // --- render ---
  wb.command('render [slug]')
    .description('LAYOUT CHECK, for your own eyes: a board, a tagged group or a region as a PNG, shapes, arrows and text as laid out, widgets as titled cards, pictures as empty crossed boxes. Never show it to the owner as the board: `whiteboard export` draws the real look')
    .requiredOption('--out <file.png>', 'Where to write the PNG')
    .option('--tag <tag>', 'Frame the group with this tag (outlined in red); everything around it is drawn too, so an overlap shows')
    .option('--section <id>', 'Frame one section (tag:<tag>, #tag or auto:<id>), like --tag')
    .option('--region <x,y,w,h>', 'Draw exactly this board rectangle')
    .option('--band <y0,y1>', 'Draw the board between two y coordinates, full width: walk a tall board in strips')
    .option('--file <path>', 'Render an .excalidraw.md or scene .json instead of a board (e.g. one the `draw` skill just built)')
    .option('--scale <n>', `Output pixels per board unit (default 1, shrunk so the longest side stays within 2000px; at most ${MAX_SIDE}px either way)`)
    .option('--json', 'Machine-readable output')
    .action(run((slug: string | undefined, opts: { out: string; tag?: string; section?: string; region?: string; band?: string; file?: string; scale?: string; json?: boolean }) => {
      if ((slug === undefined) === (opts.file === undefined)) throw new WhiteboardValidationError('name a board <slug> or pass --file <path>, one of the two');
      if ([opts.tag, opts.section, opts.region, opts.band].filter((v) => v !== undefined).length > 1) {
        throw new WhiteboardValidationError('use one of --tag, --section, --region, --band');
      }
      if (opts.tag !== undefined && !isValidTag(opts.tag)) throw new WhiteboardValidationError(`invalid tag '${opts.tag}'`);
      const out = assertOutInScope(opts.out);
      let elements: WhiteboardElement[];
      let name: string;
      if (slug !== undefined) {
        elements = readWhiteboard(ensureContextRoot(), slug).board.elements;
        name = slug;
      } else {
        const file = assertFileInScope(opts.file!);
        elements = readImportSource(readFileSync(file, 'utf-8'), basename(opts.file!));
        name = basename(opts.file!);
      }
      const live = liveElements(elements);
      let region = contentRegion(live);
      let outline: { box: BBox; label: string } | undefined;
      let foreign: ReturnType<typeof occupantsOf> = [];
      if (opts.section !== undefined) {
        // A tag section is today's --tag; an automatic one frames its box.
        const sec = resolveSection(boardSections(live), opts.section, elements);
        if (sec.kind === 'tag') opts.tag = sec.tag!;
        else {
          const box = sec.bbox;
          region = { x: box.x - 120, y: box.y - 120, w: box.w + 240, h: box.h + 240 };
          outline = { box, label: sec.id };
          const own = new Set(sec.ids);
          foreign = occupantsOf(live, box).filter((o) => !own.has(o.id));
        }
      }
      if (opts.tag !== undefined) {
        const box = tagBBox(live, opts.tag);
        region = { x: box.x - 120, y: box.y - 120, w: box.w + 240, h: box.h + 240 };
        outline = { box, label: `#${opts.tag}` };
        foreign = occupantsOf(live, box).filter((o) => o.tag !== opts.tag);
      } else if (opts.region !== undefined) {
        region = parseQuad(opts.region, '--region');
      } else if (opts.band !== undefined) {
        const band = parsePair(opts.band, '--band')!;
        if (!(band[1] > band[0])) throw new WhiteboardValidationError('--band needs y0 < y1');
        region = { x: region.x, y: band[0], w: region.w, h: band[1] - band[0] };
      }
      let scale = fitScale(region);
      if (opts.scale !== undefined) {
        scale = Number(opts.scale);
        if (!(scale > 0 && scale <= 8)) throw new WhiteboardValidationError(`--scale must be a number above 0 and at most 8 (got '${opts.scale}')`);
      }
      scale = Math.min(scale, MAX_SIDE / Math.max(region.w, region.h, 1));
      const r = renderScene(live, { region, scale, outline });
      writeFileSync(out, r.png);
      const rounded = Math.round(scale * 1000) / 1000;
      if (opts.json) {
        console.log(JSON.stringify({
          out, width: r.width, height: r.height, scale: rounded, region, drawn: r.drawn,
          ...(opts.tag !== undefined ? { tag: opts.tag, overlaps: foreign } : outline ? { section: outline.label, overlaps: foreign } : {}),
        }, null, 2));
        return;
      }
      success(`Rendered ${name} → ${out}  ${chalk.dim(`(${r.width}x${r.height}px, scale ${rounded}, ${r.drawn} element${r.drawn === 1 ? '' : 's'}, region ${formatBBox(region)})`)}`);
      if (foreign.length > 0) {
        const counts = new Map<string, number>();
        for (const o of foreign) counts.set(o.tag ? `#${o.tag}` : 'untagged', (counts.get(o.tag ? `#${o.tag}` : 'untagged') ?? 0) + 1);
        const list = [...counts.entries()].map(([t, n]) => `${t} ${n}`).join(', ');
        console.log(chalk.yellow('⚠') + ` ${foreign.length} element${foreign.length === 1 ? '' : 's'} ${opts.tag !== undefined ? `not tagged ${opts.tag}` : `not in ${outline?.label}`} sit inside its box (${list}); \`--json\` lists them.`);
      }
      if (scale < 0.75) console.log(chalk.dim(`  Text is small at scale ${rounded}; render a --band or --region to read it.`));
      console.log(chalk.dim(`  This is a layout check (pictures are empty boxes, widgets only titles), never the board as it looks.`));
      if (slug !== undefined) console.log(chalk.dim(`  To show the owner the board: dreamcontext whiteboard export ${slug} --split tags --out <folder>`));
    }));

  // --- export ---
  wb.command('export <slug>')
    .description('The board as it looks, for the owner: drawn by the app\'s own renderer in a headless browser (its fonts, its pictures, every widget with its content). --split cuts a long board into phone pictures, one per tagged group or named frame, each section whole')
    .requiredOption('--out <file.png|folder>', 'A .png for one picture, or a folder (made when missing) for the pictures --split or a tall --tag makes')
    .option('--split <tags|bands>', 'tags: one picture per tagged group (or named frame), each whole, the rest in bands; bands: the board in reading order, tile by tile')
    .option('--tag <tag>', 'Only this tagged group')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, opts: { out: string; split?: string; tag?: string; json?: boolean }) => {
      if (opts.split !== undefined && !SPLIT_MODES.includes(opts.split as SplitMode)) {
        throw new WhiteboardValidationError(`--split must be one of ${SPLIT_MODES.join(', ')} (got '${opts.split}')`);
      }
      if (opts.tag !== undefined && !isValidTag(opts.tag)) throw new WhiteboardValidationError(`invalid tag '${opts.tag}'`);
      const root = ensureContextRoot();
      const live = liveElements(readWhiteboard(root, slug).board.elements);
      // No --split and no --tag: one overview picture of the board, shrunk to fit one photo.
      const { sections, shots } = boardExportPlan(live, slug, { split: opts.split as SplitMode | undefined, tag: opts.tag });
      if (shots.length === 0) throw new WhiteboardValidationError(`board '${slug}' has nothing to export`);
      // A .png names one picture, anything else a folder; one picture that cannot hold the result says how many it needs.
      const many = !/\.png$/i.test(opts.out);
      if (!many && shots.length > 1) {
        throw new WhiteboardValidationError(`this export is ${shots.length} pictures; give --out a folder instead of '${opts.out}'`);
      }
      const outDir = many ? assertOutDirInScope(opts.out) : null;
      const outFile = many ? null : assertOutInScope(opts.out);
      const digits = Math.max(2, String(shots.length).length);
      const names = shots.map((s, i) => (outDir ? join(outDir, `${slug}-${String(i + 1).padStart(digits, '0')}-${fileSlug(s.label)}.png`) : outFile!));
      if (outDir) {
        for (const file of names) {
          try {
            const st = lstatSync(file);
            if (st.isSymbolicLink() || !st.isFile()) throw new WhiteboardValidationError(`${file} exists and is not a plain file`);
          } catch (err) {
            if (err instanceof WhiteboardValidationError) throw err;
          }
        }
      }
      if (!opts.json) console.log(chalk.dim(`  Drawing ${shots.length} picture${shots.length === 1 ? '' : 's'} with the app's renderer…`));
      const { shots: taken, missingPictures } = await shootBoard({
        contextRoot: root,
        slug,
        markBoard: true,
        plans: shots.map((s) => ({ region: s.region, ids: s.ids ?? null, width: s.width })),
      });
      const files = taken.map((t, i) => {
        writeFileSync(names[i], t.png);
        return { file: names[i], label: shots[i].label, width: t.width, height: t.height, region: shots[i].region };
      });
      // What this export is about: the board, or with --tag only what its sections draw.
      const scoped = opts.tag === undefined ? live : live.filter((el) => sections.some((s) => !s.ids || s.ids.has(String(el.id))));
      const pictureIds = new Set(scoped.filter((el) => el.type === 'image' && typeof el.fileId === 'string').map((el) => el.fileId as string));
      const missing: { fileId: string; why: string }[] = [];
      const unloaded = new Set(missingPictures);
      const drawn = new Set<string>();
      for (const el of scoped) {
        if (el.type !== 'image' || typeof el.fileId !== 'string' || unloaded.has(el.fileId)) continue;
        const b = elementBBox(el);
        const placed = shots.some((s) => (!s.ids || s.ids.has(String(el.id)))
          && b.x < s.region.x + s.region.w && b.x + b.w > s.region.x && b.y < s.region.y + s.region.h && b.y + b.h > s.region.y);
        if (placed) drawn.add(el.fileId);
      }
      for (const id of pictureIds) {
        if (unloaded.has(id)) missing.push({ fileId: id, why: 'its file could not be read from the board' });
        else if (!drawn.has(id)) missing.push({ fileId: id, why: 'it falls in no exported picture' });
      }
      const widgets = scoped.filter((el) => el.type === 'embeddable').length;
      if (opts.json) {
        console.log(JSON.stringify({ slug, kind: 'export', renderer: 'app', files, pictures: { total: pictureIds.size, drawn: drawn.size, missing }, widgets }, null, 2));
        return;
      }
      success(`Exported ${slug} → ${files.length === 1 ? files[0].file : `${files.length} pictures in ${outDir}`}`);
      console.log(`  Pictures: ${drawn.size} of ${pictureIds.size} drawn; widgets: ${widgets}.`);
      for (const m of missing) console.log(chalk.yellow('⚠') + ` picture ${m.fileId.slice(0, 12)} is not in the export: ${m.why}`);
      if (files.length > 1) for (const f of files) console.log(chalk.dim(`  ${basename(f.file)}  ${f.label}  (${f.width}x${f.height}px)`));
      console.log(chalk.dim(`  To show the owner: one ![label](path) per picture in your message; Telegram gets them as albums.`));
    }));
}

export function registerWhiteboardCommand(program: Command): void {
  const wb = program
    .command('whiteboard')
    .description('Read and edit whiteboards: excalidraw boards carrying live widgets (insight, knowledge, task, todo, note, html, web, wiki); draw on them with the `draw` skill');

  /** Folder names by reader order ('tr', case and accents aside), then by exact spelling; 0 only
   *  for the same string, so a caller can go on to the next level. */
  const byFolderName = (a: string, b: string) => a.localeCompare(b, 'tr', { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);

  // --- list ---
  wb.command('list', { isDefault: true })
    .description('List whiteboards, by folder ("Folder", "Folder/Sub-folder", as deep as folders go)')
    .option('-f, --folder <path>', 'Only the boards in this folder and its sub-folders ("Pazarlama" or "Pazarlama/Reklamlar")')
    .option('--json', 'Machine-readable output')
    .action(run((opts: { folder?: string; json?: boolean }) => {
      let boards = listWhiteboards(ensureContextRoot());
      if (opts.folder !== undefined) {
        const key = foldGroup(parseGroupInput(opts.folder) as string);
        boards = boards.filter((b) => b.group && (foldGroup(b.group) === key || foldGroup(b.group).startsWith(`${key}/`)));
      }
      if (opts.json) {
        console.log(JSON.stringify(boards, null, 2));
        return;
      }
      if (boards.length === 0) {
        info(opts.folder !== undefined
          ? `No boards in the folder '${opts.folder}'.`
          : 'No whiteboards yet. Create one: dreamcontext whiteboard create "<name>"');
        return;
      }
      // Grouped as the dashboard's explorer shows them: each folder by name, a sub-folder right
      // under its folder, boards without a folder last.
      const groups = new Map<string, typeof boards>();
      for (const b of boards) {
        const key = b.group ?? '';
        groups.set(key, [...(groups.get(key) ?? []), b]);
      }
      const order = [...groups.keys()].sort((a, b) => {
        if (a === '' || b === '') return a === '' ? 1 : -1;
        const [at, as = ''] = a.split('/');
        const [bt, bs = ''] = b.split('/');
        // Folder first (equal tops compare 0), then the folder's own boards, then its sub-folders by name.
        return byFolderName(at, bt) || (as === bs ? 0 : as === '' ? -1 : bs === '' ? 1 : byFolderName(as, bs));
      });
      const ordered = order.flatMap((k) => groups.get(k) ?? []);
      let lastGroup: string | null = null;
      for (const b of ordered) {
        const g = b.group ?? '';
        const sub = g.includes('/');
        if (groups.size > 1 && g !== lastGroup) {
          console.log(chalk.dim(g ? `${sub ? '  ' : ''}${g}:` : 'No folder:'));
          lastGroup = g;
        }
        const note = b.corrupt ? chalk.red(`  (does not parse: ${b.corrupt})`) : chalk.dim(`  ${b.elements} element${b.elements === 1 ? '' : 's'}`);
        const mark = (b.isDefault ? chalk.cyan('  (default)') : '') + (b.kind === 'design' ? chalk.magenta('  [design]') : '');
        console.log(`${sub ? '    ' : '  '}${chalk.bold(b.name)}  ${chalk.dim(b.slug)}${mark}${note}`);
      }
      if (!boards.some((b) => b.isDefault) && opts.folder === undefined) {
        console.log(chalk.dim(`  The default board "${DEFAULT_WHITEBOARD.name}" (${DEFAULT_WHITEBOARD.slug}) is created the first time the dashboard opens it.`));
      }
    }));

  // --- create ---
  wb.command('create <name>')
    .description('Create a whiteboard (the name is kept verbatim; the slug is derived from it)')
    .option('-d, --description <text>', 'One-line description', '')
    .option('-f, --folder <path>', 'Put it in this folder: "Folder", "Folder/Sub-folder" or deeper (an existing folder\'s spelling wins)')
    .option('-g, --group <name>', 'The same as --folder (the older name)')
    .option('--design', 'Make it a design board (themes, masters, instances: `whiteboard design init` next)')
    .option('--json', 'Machine-readable output')
    .action(run((name: string, opts: { description: string; folder?: string; group?: string; design?: boolean; json?: boolean }) => {
      if (opts.folder !== undefined && opts.group !== undefined) throw new WhiteboardValidationError('give --folder or --group, not both');
      // A new board is "another board" by definition.
      const home = scopedBoard();
      if (home !== null) throw new WhiteboardValidationError(`this agent acts only on its own board '${home}' and cannot create boards`);
      const created = createWhiteboard(ensureContextRoot(), name, opts.description, { group: opts.folder ?? opts.group, by: 'agent', design: opts.design === true });
      if (opts.json) {
        console.log(JSON.stringify(created, null, 2));
        return;
      }
      success(`Created whiteboard ${chalk.bold(name)} → ${created.slug}`);
      console.log(chalk.dim(`  ${created.path}`));
    }));

  // --- rename ---
  wb.command('rename <slug> <name>')
    .description('Rename a whiteboard: the display name changes, the slug (and every link to it) stays')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, name: string, opts: { json?: boolean }) => {
      assertBoardInScope(slug);
      const renamed = await renameWhiteboard(ensureContextRoot(), slug, name);
      if (opts.json) {
        console.log(JSON.stringify(renamed, null, 2));
        return;
      }
      success(`Renamed ${chalk.dim(slug)} → ${chalk.bold(renamed.name)}`);
    }));

  // --- comments ---
  const comments = wb.command('comments').alias('comment')
    .description('The comments on a board (pins with a thread, open or resolved), stored beside it in <slug>.comments.json');

  const numbered = (list: BoardComment[]) => list.map((c, i) => ({ n: i + 1, ...c }));
  // A live-link guest's name is a label, never an identity (wb-paylasim-yetki D2): always "(guest)".
  const who = (m: { author: string; by: BoardComment['by'] }) => (m.by === 'guest' ? `${chalk.bold(m.author)} ${chalk.dim('(guest)')}` : chalk.bold(m.author));
  const printComment = (c: BoardComment & { n: number }) => {
    const state = c.resolvedAt ? chalk.green('resolved') : chalk.yellow('open');
    const on = (c.elementId ? ` on ${c.elementId}` : ` at ${Math.round(c.x)},${Math.round(c.y)}`) + commentPlace(c);
    console.log(`  ${chalk.bold(`#${c.n}`)} ${chalk.dim(c.id)} ${state}${chalk.dim(on)}  ${who(c)} ${chalk.dim(c.at)}`);
    console.log(quotedLines(c.text, '     '));
    if (c.pictures) console.log(chalk.dim(`     ${c.pictures.length} picture(s): list --ids ${c.id} gives their paths`));
    for (const r of c.replies) console.log(`     ${chalk.dim('↳')} ${who(r)} ${chalk.dim(r.at)}:\n${quotedLines(r.text, '       ')}`);
  };
  // A Studio comment's place (blocker 8): its version, its second, its region.
  const commentPlace = (c: BoardComment): string => {
    const p: string[] = [];
    if (c.version) p.push(`on ${typeof c.t === 'number' ? 'r' : 'v'}${c.version}`);
    if (typeof c.t === 'number') p.push(`at ${(c.t / 1000).toFixed(2)}s`);
    if (c.w && c.h) p.push(`box ${Math.round(c.w)}×${Math.round(c.h)}`);
    if (c.size) p.push(`size ${c.size}`);
    return p.length ? `, ${p.join(', ')}` : '';
  };
  /** A comment named by its id or its pin number (#2 or 2). */
  const commentId = (root: string, slug: string, ref: string): string => {
    const m = /^#?(\d+)$/.exec(ref);
    if (!m) return ref;
    const c = listComments(root, slug)[Number(m[1]) - 1];
    if (!c) throw new WhiteboardValidationError(`this board has no comment #${m[1]}`);
    return c.id;
  };

  comments.command('list <slug>', { isDefault: true })
    .description('List a board\'s comments, numbered like their pins (open ones; --all adds the resolved)')
    .option('--all', 'Show resolved comments too')
    .option('--ids <ids>', 'Only these comments (comma-separated ids, open or resolved), with the rules for answering them')
    .option('--json', 'Machine-readable output')
    .action(run((slug: string, opts: { all?: boolean; ids?: string; json?: boolean }) => {
      assertBoardInScope(slug);
      if (opts.ids !== undefined) {
        const ids = opts.ids.split(',').map((s) => s.trim()).filter(Boolean);
        const list = commentsForAgent(ensureContextRoot(), slug, ids);
        console.log(opts.json ? JSON.stringify(list, null, 2) : renderCommentsForAgent(list));
        return;
      }
      const rows = numbered(listComments(ensureContextRoot(), slug)).filter((c) => opts.all || !c.resolvedAt);
      if (opts.json) { console.log(JSON.stringify(rows, null, 2)); return; }
      if (rows.length === 0) { info(opts.all ? 'No comments on this board.' : 'No open comments on this board.'); return; }
      for (const c of rows) printComment(c);
    }));

  comments.command('add <slug> <text>')
    .description('Leave a comment on an element (--element) or at a place on the board (--x and --y)')
    .option('-e, --element <id>', 'The element the pin rides on (it follows the element when it moves)')
    .option('--x <n>', 'Board x of the pin')
    .option('--y <n>', 'Board y of the pin')
    .option('--t <seconds>', 'Studio video: the second it is about')
    .option('--version <n>', 'Studio asset: the version it is about')
    .option('--region <x,y,w,h>', 'Studio asset: a box in the version\'s pixels (sets the place; no --x/--y needed)')
    .option('--as <name>', 'The name shown on the comment', 'Claude')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, text: string, opts: { element?: string; x?: string; y?: string; t?: string; version?: string; region?: string; as: string; json?: boolean }) => {
      assertBoardInScope(slug);
      let region: number[] | null = null;
      if (opts.region !== undefined) {
        region = opts.region.split(',').map((v) => Number(v.trim()));
        if (region.length !== 4 || region.some((v) => !Number.isFinite(v)) || region[2]! <= 0 || region[3]! <= 0) throw new WhiteboardValidationError('--region is x,y,w,h in the version\'s pixels');
      }
      const t = opts.t === undefined ? undefined : Number(opts.t);
      if (t !== undefined && (!Number.isFinite(t) || t < 0)) throw new WhiteboardValidationError('--t is a second, e.g. 4.2');
      const version = opts.version === undefined ? undefined : Number(String(opts.version).replace(/^[vr]/i, ''));
      if (version !== undefined && (!Number.isInteger(version) || version < 1)) throw new WhiteboardValidationError('--version is a version number, e.g. 2');
      const studioPin = region !== null || t !== undefined || version !== undefined;
      if (!opts.element && !region && (opts.x === undefined || opts.y === undefined) && !studioPin) throw new WhiteboardValidationError('give --element <id>, or --x and --y');
      const c = await addComment(ensureContextRoot(), slug, {
        text,
        elementId: opts.element,
        x: region ? region[0] : opts.x === undefined ? (studioPin ? 0 : undefined) : Number(opts.x),
        y: region ? region[1] : opts.y === undefined ? (studioPin ? 0 : undefined) : Number(opts.y),
        ...(region ? { w: region[2], h: region[3] } : {}),
        ...(t !== undefined ? { t: Math.round(t * 1000) } : {}),
        ...(version !== undefined ? { version } : {}),
        author: opts.as,
        by: 'agent',
      });
      if (opts.json) { console.log(JSON.stringify(c, null, 2)); return; }
      success(`Comment ${chalk.dim(c.id)} left on ${chalk.bold(slug)}`);
    }));

  comments.command('reply <slug> <comment> <text>')
    .description('Reply in a comment\'s thread (the comment by id or pin number)')
    .option('--as <name>', 'The name shown on the reply', 'Claude')
    .option('--owner-answered', 'The text notes what the owner answered in chat (your question there no longer waits)')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, ref: string, text: string, opts: { as: string; ownerAnswered?: boolean; json?: boolean }) => {
      assertBoardInScope(slug);
      const root = ensureContextRoot();
      const c = await replyToComment(root, slug, commentId(root, slug, ref), { text, author: opts.as, by: 'agent', ownerAnswer: opts.ownerAnswered });
      if (opts.json) { console.log(JSON.stringify(c, null, 2)); return; }
      success(`Replied on ${chalk.dim(c.id)}`);
    }));

  comments.command('resolve <slug> <comment>')
    .description('Mark a comment resolved (--reopen brings it back)')
    .option('--reopen', 'Reopen a resolved comment')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, ref: string, opts: { reopen?: boolean; json?: boolean }) => {
      assertBoardInScope(slug);
      const root = ensureContextRoot();
      const c = await setCommentResolved(root, slug, commentId(root, slug, ref), !opts.reopen);
      if (opts.json) { console.log(JSON.stringify(c, null, 2)); return; }
      success(`${chalk.dim(c.id)} is ${opts.reopen ? 'open again' : 'resolved'}`);
    }));

  comments.command('delete <slug> <comment>')
    .description('Delete a comment and its thread')
    .action(run(async (slug: string, ref: string) => {
      assertBoardInScope(slug);
      const root = ensureContextRoot();
      const id = commentId(root, slug, ref);
      await deleteComment(root, slug, id);
      success(`Deleted ${chalk.dim(id)}`);
    }));

  // --- group ---
  // --- move ---
  wb.command('move <slug>')
    .description('Move a board into a folder ("Folder", "Folder/Sub-folder" or deeper), or out of every folder with --out. A board the owner placed is refused without --force.')
    .option('-f, --folder <path>', 'The folder to move it into')
    .option('--out', 'Take it out of its folder')
    .option('--force', 'Move it even though the owner placed it (only when the owner asked)')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, opts: { folder?: string; out?: boolean; force?: boolean; json?: boolean }) => {
      if ((opts.folder === undefined) === !opts.out) throw new WhiteboardValidationError('give --folder <path> or --out');
      assertBoardInScope(slug);
      const out = await setWhiteboardGroup(ensureContextRoot(), slug, opts.out ? null : opts.folder, { by: 'agent', force: opts.force });
      if (opts.json) { console.log(JSON.stringify(out, null, 2)); return; }
      success(out.group ? `${chalk.dim(slug)} → folder ${chalk.bold(out.group)}` : `${chalk.dim(slug)} is in no folder now`);
    }));

  const group = wb.command('group').alias('folder')
    .description('The folders boards sit in (frontmatter `group`), a path as deep as you like: "Folder", "Folder/Sub-folder", … `folder` is the same command. A board the owner placed is refused without --force.');

  group.command('list', { isDefault: true })
    .description('List the folders (a sub-folder as "Folder/Sub-folder") and how many boards each holds')
    .option('--json', 'Machine-readable output')
    .action(run((opts: { json?: boolean }) => {
      const counts = new Map<string, string[]>();
      for (const b of listWhiteboards(ensureContextRoot())) {
        if (b.group) counts.set(b.group, [...(counts.get(b.group) ?? []), b.slug]);
      }
      const rows = [...counts].sort(([a], [b]) => byFolderName(a, b))
        .map(([name, boards]) => ({ name, boards }));
      if (opts.json) {
        console.log(JSON.stringify(rows, null, 2));
        return;
      }
      if (rows.length === 0) {
        info('No folders yet. Put a board in one: dreamcontext whiteboard move <slug> --folder "<folder>"');
        return;
      }
      for (const r of rows) console.log(`  ${chalk.bold(r.name)}  ${chalk.dim(`${r.boards.length} board${r.boards.length === 1 ? '' : 's'}: ${r.boards.join(', ')}`)}`);
    }));

  group.command('set <slug> <name>')
    .description('Put a board in a folder, "Folder", "Folder/Sub-folder" or deeper (an existing folder with the same letters keeps its spelling)')
    .option('--force', 'Move it even though the owner placed it (only when the owner asked)')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, name: string, opts: { force?: boolean; json?: boolean }) => {
      assertBoardInScope(slug);
      const out = await setWhiteboardGroup(ensureContextRoot(), slug, name, { by: 'agent', force: opts.force });
      if (opts.json) { console.log(JSON.stringify(out, null, 2)); return; }
      success(`${chalk.dim(slug)} → folder ${chalk.bold(out.group ?? '')}`);
    }));

  group.command('clear <slug>')
    .description('Take a board out of its folder')
    .option('--force', 'Even though the owner placed it (only when the owner asked)')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, opts: { force?: boolean; json?: boolean }) => {
      assertBoardInScope(slug);
      const out = await setWhiteboardGroup(ensureContextRoot(), slug, null, { by: 'agent', force: opts.force });
      if (opts.json) { console.log(JSON.stringify(out, null, 2)); return; }
      success(`${chalk.dim(slug)} is in no folder now`);
    }));

  group.command('rename <from> <to>')
    .description('Rename or move a folder with its sub-folders ("Funnel" -> "Pazarlama/Funnel" makes it a sub-folder); owner-placed boards are skipped without --force')
    .option('--force', 'Also move boards the owner placed (only when the owner asked)')
    .option('--json', 'Machine-readable output')
    .action(run(async (from: string, to: string, opts: { force?: boolean; json?: boolean }) => {
      const home = scopedBoard();
      if (home !== null) throw new WhiteboardValidationError(`this agent acts only on its own board '${home}' and cannot rename a group`);
      const out = await renameWhiteboardGroup(ensureContextRoot(), from, to, { by: 'agent', force: opts.force });
      if (opts.json) { console.log(JSON.stringify(out, null, 2)); return; }
      success(`Folder ${chalk.bold(out.from)} → ${chalk.bold(out.to ?? '')}: ${out.moved.length} board${out.moved.length === 1 ? '' : 's'} moved`);
      for (const f of out.failed) console.log(chalk.yellow(`  ${f.slug}: ${f.reason}`));
      if (out.failed.length > 0) process.exitCode = 1;
    }));

  group.command('delete <folder>')
    .description('Delete a folder, never a board: its boards come out one level (a sub-folder\'s into its parent, a folder\'s to no folder) and its sub-folders become folders')
    .option('--force', 'Also move boards the owner placed (only when the owner asked)')
    .option('--json', 'Machine-readable output')
    .action(run(async (folder: string, opts: { force?: boolean; json?: boolean }) => {
      const home = scopedBoard();
      if (home !== null) throw new WhiteboardValidationError(`this agent acts only on its own board '${home}' and cannot delete a folder`);
      const out = await renameWhiteboardGroup(ensureContextRoot(), folder, null, { by: 'agent', force: opts.force });
      if (opts.json) { console.log(JSON.stringify(out, null, 2)); return; }
      success(`Folder ${chalk.bold(out.from)} deleted: ${out.moved.length} board${out.moved.length === 1 ? '' : 's'} moved out, none deleted`);
      for (const f of out.failed) console.log(chalk.yellow(`  ${f.slug}: ${f.reason}`));
      if (out.failed.length > 0) process.exitCode = 1;
    }));

  // --- show ---
  wb.command('show <slug> [id]')
    .description(`Show a board: its whole listing when it fits ${SHOW_FULL_MAX / 1024} KB, else an outline of its sections (--section <id> for one, --all for everything); one element with <id>. Opens with what changed since this session last ran show`)
    .option('--json', 'Machine-readable output')
    .option('--full', 'Do not truncate note markdown / html payloads')
    .option('--all', 'The whole listing, however big the board is')
    .option('--section <id>', 'Only this section, in full (tag:<tag>, #tag, <tag> or auto:<id>; repeatable)', collect, [])
    .action(run((slug: string, id: string | undefined, opts: { json?: boolean; full?: boolean; all?: boolean; section: string[] }) => {
      const root = ensureContextRoot();
      const { board, rev } = readWhiteboard(root, slug);
      const live = liveElements(board.elements);
      if (id) {
        if (opts.all || opts.section.length > 0) throw new WhiteboardValidationError('show <id> takes no --all or --section');
        const el = live.find((e) => e.id === id);
        if (!el) throw new WhiteboardValidationError(`no live element '${id}' on ${slug}`);
        const view = describeElement(el, !!opts.full);
        if (opts.json) console.log(JSON.stringify(view, null, 2));
        else {
          printView(view);
          if (view.markdown ?? view.html) console.log(view.markdown ?? view.html);
        }
        return;
      }
      if (opts.all && opts.section.length > 0) throw new WhiteboardValidationError('use --all or --section, not both');
      const sections = opts.all ? [] : boardSections(live);
      // Resolved before the show is noted, so a wrong id leaves this session's "last show" alone.
      const picked = opts.section.map((ref) => resolveSection(sections, ref, board.elements));
      const views = live.map((e) => describeElement(e, !!opts.full));
      // A master's line carries how many instances render it (C8).
      if (views.some((v) => v.design?.startsWith('master '))) {
        const d = boardDesignOf(live);
        for (const v of views) {
          const name = v.design?.startsWith('master ') ? /^master (\S+)/.exec(v.design)?.[1] : undefined;
          if (!name) continue;
          const uses = affectedBy(d, { master: name }).filter((x) => d.uses.some((u) => u.id === x)).length;
          v.design = v.design!.replace(/\)$/, `, ${uses} use${uses === 1 ? '' : 's'})`);
        }
      }
      const wikis = wikiCards(live).map((el) => ({ ...wikiCardView(el), size: describeElement(el).size }));
      const groups = tagGroups(live);
      const content = unionBBox(live.map(elementBBox));
      const { since, first } = noteShow(root, slug, rev, board.elements);
      const name = boardName(board, slug);
      const description = typeof board.frontmatter.description === 'string' ? board.frontmatter.description : '';
      const header = chalk.bold(name) + chalk.dim(`  (${slug}, ${views.length} element${views.length === 1 ? '' : 's'}${content ? `, content @${formatBBox(content)}` : ''})`);
      const sinceText = since
        ? chalk.yellow('⚠') + ' ' + sinceLine(since)
        : first ? chalk.dim('  First show of this board in this session; the next show says what anyone else changed in between.')
          : chalk.dim('  Unchanged by anyone else since your last show.');
      const picturePath = (fileId: string) => boardFileRelPath(root, slug, fileId);

      if (picked.length > 0) {
        const unique = picked.filter((s, i) => picked.findIndex((p) => p.id === s.id) === i);
        if (opts.json) {
          const byId = new Map(live.map((e) => [e.id, e]));
          console.log(JSON.stringify({
            slug, name,
            since: since ? sinceJson(since) : null,
            firstShow: first,
            sections: unique.map((s) => ({
              id: s.id, tag: s.tag, title: s.title, count: s.count, bbox: s.bbox,
              elements: s.ids.map((eid) => sectionElementView(byId.get(eid)!, !!opts.full, picturePath)),
            })),
          }, null, 2));
          return;
        }
        const out = [header, sinceText];
        for (const s of unique) out.push(...sectionText(slug, s, live, picturePath));
        out.push(chalk.dim(`  One element whole: show ${slug} <id> --full. Pictures: Read the file path.`));
        console.log(out.join('\n'));
        return;
      }

      // Today's full listing, built whole so its size decides what is printed.
      let full: string;
      if (opts.json) {
        full = JSON.stringify({
          slug,
          name,
          description,
          // The board at a glance: what is where, by tag (`tag: null` = untagged).
          summary: { elements: live.length, content, groups },
          // What changed since this session's last `show` (null: nothing did, or first look).
          since: since ? sinceJson(since) : null,
          firstShow: first,
          elements: views,
          wikis,
          // Who is on this board: `home` agents act only here, the rest are attached.
          agents: agentsOnElements(root, slug, live),
        }, null, 2);
      } else {
        const out = [header];
        if (groups.length > 0) {
          const width = Math.max(...groups.map((g) => (g.tag ? g.tag.length + 1 : 8)));
          for (const g of groups) {
            const gname = g.tag ? `#${g.tag}` : 'untagged';
            out.push(`  ${chalk.cyan(gname.padEnd(width))}  ${String(g.count).padStart(4)} element${g.count === 1 ? ' ' : 's'}  ${chalk.dim(`@${formatBBox(g.bbox)}`)}`);
          }
        }
        out.push(sinceText);
        for (const v of views) out.push(...viewLines(v));
        for (const w of wikis) {
          if (w.sections.length === 0) continue;
          out.push(chalk.bold(cardName(w)) + chalk.dim(`  ${w.id}`));
          out.push(...navLines(w));
        }
        full = out.join('\n');
      }
      if (opts.all || Buffer.byteLength(full) <= SHOW_FULL_MAX) {
        console.log(full);
        return;
      }

      // Too big to list whole: the outline, then the commands for more.
      const more = `dreamcontext whiteboard show ${slug} --section <id> (repeatable) for sections in full; show ${slug} --all for everything; whiteboard focus ${slug} --ids <a,b> for what the owner pointed at`;
      const { lines, listed, folded } = outlineLines(sections);
      if (opts.json) {
        console.log(JSON.stringify({
          slug, name, description,
          summary: { elements: live.length, content },
          since: since ? sinceJson(since) : null,
          firstShow: first,
          outline: true,
          sections: listed.map((s) => ({ id: s.id, tag: s.tag, title: s.title, count: s.count, pictures: s.pictures, widgets: s.widgets, bbox: s.bbox })),
          ...(folded.length > 0 ? { folded: { sections: folded.length, elements: folded.reduce((n, s) => n + s.count, 0), ids: folded.map((s) => s.id) } } : {}),
          more: `show ${slug} --section <id> --json; show ${slug} --all --json`,
        }, null, 2));
        return;
      }
      const kb = Math.round(Buffer.byteLength(full) / 1024);
      console.log([
        header,
        sinceText,
        `Outline: ${sections.length} section${sections.length === 1 ? '' : 's'} (the whole listing is ${kb} KB, so it is not printed):`,
        ...lines,
        chalk.dim(`  More: ${more}.`),
      ].join('\n'));
    }));

  // --- focus ---
  wb.command('focus <slug>')
    .description(`What the owner pointed at, and nothing more: each id in full, the section it sits in, what else touches the box or area (at most ${FOCUS_MAX_IDS} ids). Never counts as a show`)
    .option('--ids <a,b>', 'The selected element ids, comma-separated')
    .option('--box <x,y,w,h>', 'The selection box')
    .option('--area <x,y,w,h>', 'An empty area the owner dragged')
    .option('--json', 'Machine-readable output')
    .action(run((slug: string, opts: { ids?: string; box?: string; area?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const ids = (opts.ids ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const box = opts.box ? parseQuad(opts.box, '--box') : null;
      const area = opts.area ? parseQuad(opts.area, '--area') : null;
      if (ids.length === 0 && !area && !box) throw new WhiteboardValidationError('focus needs --ids, --box or --area');
      const req = { board: slug, ids, box, area };
      if (opts.json) {
        console.log(JSON.stringify({ board: slug, lines: focusLines(root, req) }, null, 2));
        return;
      }
      console.log(focusBlock(root, req, randomBytes(8).toString('hex')));
    }));

  // --- add ---
  wb.command('add <slug> <kind>')
    .description(`Add a widget: ${WIDGET_KINDS.join(' | ')}; or a picture: image --file <png|jpg|gif|webp>`)
    .option('--ref <ref>', 'insight / task slug; for knowledge (a page): a knowledge slug or a project-relative .md/.pdf/.html path; for lab-card: <board>/<card-id>')
    .option('--title <text>', 'Widget title (a wiki card needs one)')
    .option('--text <text>', 'Note markdown or HTML block content')
    .option('--file <path>', 'Read note markdown / HTML block content from a file; for image, the picture (PNG, JPEG, GIF or WebP)')
    .option('--url <url-or-path>', 'Web embed: an https URL, http://localhost[:port], or a .html/.pdf/picture file (project-relative or absolute)')
    .option('--item <text>', 'Todo item (repeatable)', collect, [])
    .option('--at <x,y>', 'Top-left position (default: next free grid slot right of / below existing content); refused when it would cover a live element')
    .option('--below <tag>', 'Place it in the first free grid slot under the group with this tag, lined up with its left edge (decided under the board lock)')
    .option('--right-of <tag>', 'Place it in the first free grid slot right of the group with this tag, lined up with its top')
    .option('--align-left <tag>', 'With --below (or alone): line it up with this group\'s left edge instead')
    .option('--allow-overlap', 'Write it even where it covers live elements')
    .option('--size <s|m|l|xl|w,h>', `Grid size S 180x180, M 376x180, L 376x376, XL 768x376, or free-form w,h (default per kind: ${Object.entries(DEFAULT_WIDGET_SIZES).map(([k, v]) => `${k} ${v}`).join(', ')}; an image comes in at its own shape, longest side 640)`)
    .option('--tag <tag>', 'Group tag, for `remove --tag`')
    .option('--color <color>', `Card tint: ${CARD_COLORS.join(' | ')}`)
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, kind: string, opts: PlaceOpts & {
      ref?: string; title?: string; text?: string; file?: string; url?: string; item: string[];
      size?: string; tag?: string; color?: string; json?: boolean;
    }) => {
      if (kind === 'image') {
        await addImage(slug, opts);
        return;
      }
      if (!isWidgetKind(kind)) throw new WhiteboardValidationError(`unknown widget kind '${kind}' (one of ${WIDGET_KINDS.join(', ')}, image)`);
      assertBoardInScope(slug);
      const root = ensureContextRoot();
      const at = parseAt(opts.at);
      const anchor = parseAnchor(opts);
      const size = parseSize(opts.size);
      const body = readTextOpt(opts);
      if (opts.tag !== undefined && !isValidTag(opts.tag)) throw new WhiteboardValidationError(`invalid tag '${opts.tag}'`);
      if (opts.color !== undefined && !isCardColor(opts.color)) {
        throw new WhiteboardValidationError(`invalid card color '${opts.color}' (one of ${CARD_COLORS.join(', ')})`);
      }

      // The one engine (widget-add.ts): the quick edit adds widgets through it too.
      const payload = widgetPayloadFor(root, kind, {
        ref: opts.ref, title: opts.title, text: body, url: opts.url, items: opts.item,
        tag: opts.tag, size: typeof size === 'string' ? size : undefined, color: opts.color as CardColor | undefined,
      });

      let id = '';
      let box: BBox | null = null;
      const res = await mutateWhiteboard(root, slug, (board) => {
        const free = typeof size === 'object' ? size : undefined;
        const [w, h] = widgetBox(kind, payload, free);
        // Placed on the board this lock just read: a write another session made since your
        // last `show` is in it.
        const pos = at ?? placeFree(board.elements, { w, h }, anchor);
        const [index] = nextIndices(board.elements, 1);
        const el = widgetElementAt(kind, payload, pos, index, free);
        box = elementBBox(el);
        if (!opts.allowOverlap) assertFree(board.elements, box, { slug, what: `add this ${kind} widget` });
        id = el.id;
        board.elements.push(el);
      });
      noteOwnWrite(root, slug, res, [id]);

      // A dangling ref renders "not found" on the board; warn, never fail (the entity may come later).
      const dangling = payload.ref && !widgetRefExists(root, kind, payload.ref);
      const warning = dangling
        ? `no ${kind} '${payload.ref}' exists yet; the widget will show "not found" until it does`
        : kind === 'note' ? noteWarning(payload.markdown ?? '') : null;
      if (opts.json) {
        if (warning) console.error(`⚠ ${warning}`);
        console.log(JSON.stringify({ id, slug, kind }, null, 2));
        return;
      }
      if (warning) console.log(chalk.yellow('⚠') + ' ' + warning);
      success(`Added ${kind} widget ${chalk.bold(id)} to ${slug}${box ? ` @${formatBBox(box)}` : ''}`);
      const look = lookHint(slug, opts.tag, box);
      if (look) console.log(chalk.dim(look));
      if (kind === 'wiki') {
        console.log(chalk.dim(`  Fill it: dreamcontext whiteboard nav add ${slug} --card ${id} --section "<title>" --page <ref>`));
      }
    }));

  /**
   * `add <slug> image --file <path>`: the picture is stored beside the board under its content
   * hash (the same picture twice is one file), then placed as an Excalidraw image element at its
   * own shape. The board is checked first, so a picture is never stored for a missing board.
   */
  async function addImage(slug: string, opts: PlaceOpts & { file?: string; size?: string; tag?: string; json?: boolean }): Promise<void> {
    assertBoardInScope(slug);
    const root = ensureContextRoot();
    if (!opts.file) throw new WhiteboardValidationError('image needs --file <path> (a PNG, JPEG, GIF or WebP picture)');
    if (opts.tag !== undefined && !isValidTag(opts.tag)) throw new WhiteboardValidationError(`invalid tag '${opts.tag}'`);
    const at = parseAt(opts.at);
    const anchor = parseAnchor(opts);
    const size = parseSize(opts.size);
    if (typeof size === 'string') throw new WhiteboardValidationError('an image takes --size w,h (it has no grid size)');
    const bytes = readFileSync(assertFileInScope(opts.file));
    const mime = sniffImageType(bytes);
    if (!mime) throw new WhiteboardValidationError(`'${opts.file}' is not a PNG, JPEG, GIF or WebP picture`);
    const box = size ? { width: size.w, height: size.h } : imageBox(imageSize(bytes, mime));
    // Checked once before the picture is stored, so a refused --at leaves no file behind; the
    // check that decides runs again under the lock.
    const { board: current } = readWhiteboard(root, slug);
    if (at && !opts.allowOverlap) assertFree(current.elements, { x: at.x, y: at.y, w: box.width, h: box.height }, { slug, what: 'add this image' });
    const fileId = fileIdFor(bytes);
    writeBoardFile(root, slug, fileId, bytes);
    let id = '';
    const res = await mutateWhiteboard(root, slug, (board) => {
      const pos = at ?? placeFree(board.elements, { w: box.width, h: box.height }, anchor);
      const [index] = nextIndices(board.elements, 1);
      const el = makeImageElement(fileId, { x: pos.x, y: pos.y, ...box }, index);
      if (opts.tag !== undefined) el.customData = { dcTag: opts.tag };
      if (!opts.allowOverlap) assertFree(board.elements, elementBBox(el), { slug, what: 'add this image' });
      id = el.id;
      board.elements.push(el);
    });
    noteOwnWrite(root, slug, res, [id]);
    const file = boardFileRelPath(root, slug, fileId);
    if (opts.json) {
      console.log(JSON.stringify({ id, slug, kind: 'image', fileId, file }, null, 2));
      return;
    }
    success(`Added image ${chalk.bold(id)} to ${slug}`);
    if (file) console.log(chalk.dim(`  ${file}`));
  }

  // --- update ---
  wb.command('update <slug> [id]')
    .description('Update a widget (or a text element\'s text); --moves <file> moves many elements in one write')
    .option('--title <text>', 'New title')
    .option('--text <text>', 'New note markdown / HTML / text')
    .option('--file <path>', 'Read the new content from a file')
    .option('--url <url-or-path>', 'New web target (https URL, localhost URL or file path)')
    .option('--ref <ref>', 'New insight / task slug, knowledge page ref (slug or project-relative .md/.pdf/.html path), or lab-card <board>/<card-id>')
    .option('--item <text>', 'Append a todo item (repeatable)', collect, [])
    .option('--check <n>', 'Tick todo item n (1-based) or item id (repeatable)', collect, [])
    .option('--uncheck <n>', 'Untick todo item n (1-based) or item id (repeatable)', collect, [])
    .option('--at <x,y>', 'Move to x,y')
    .option('--size <s|m|l|xl|w,h>', 'Resize a widget to a grid size, or any element to w,h')
    .option('--color <color>', `Tint a card: ${CARD_COLORS.join(' | ')}, or none to clear it`)
    .option('--image <file>', 'Swap a picture in place (PNG, JPEG, GIF or WebP): same id, top-left, width and tag; the height follows the new picture\'s shape')
    .option('--allow-overlap', 'With --image: write it even where the taller picture covers a neighbour')
    .option('--moves <file.json>', 'Move many elements in ONE write (no <id>): a JSON array of {"id","x","y"} (to) or {"id","dx","dy"} (by); bound text rides with its box; one unknown id moves nothing')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, id: string | undefined, opts: {
      title?: string; text?: string; file?: string; url?: string; ref?: string; item: string[];
      check: string[]; uncheck: string[]; at?: string; size?: string; color?: string; image?: string; allowOverlap?: boolean; moves?: string; json?: boolean;
    }) => {
      assertBoardInScope(slug);
      if (opts.moves !== undefined) {
        const others = [id, opts.title, opts.text, opts.file, opts.url, opts.ref, opts.at, opts.size, opts.color, opts.image].some((v) => v !== undefined)
          || opts.item.length + opts.check.length + opts.uncheck.length > 0 || !!opts.allowOverlap;
        if (others) throw new WhiteboardValidationError('--moves moves elements and takes no <id> and no other change');
        const moves = parseMoves(readFileSync(assertFileInScope(opts.moves, '--moves'), 'utf-8'));
        await writeMoves(slug, () => moves, { json: opts.json, what: `${moves.length} move${moves.length === 1 ? '' : 's'}` });
        return;
      }
      if (id === undefined) throw new WhiteboardValidationError('update needs an element <id> (or --moves <file> for many)');
      if (opts.image !== undefined) {
        const others = [opts.title, opts.text, opts.file, opts.url, opts.ref, opts.at, opts.size, opts.color].some((v) => v !== undefined)
          || opts.item.length + opts.check.length + opts.uncheck.length > 0;
        if (others) throw new WhiteboardValidationError('--image swaps a picture and takes no other change; run update again for the rest');
        await swapImage(slug, id, opts.image, { allowOverlap: opts.allowOverlap, json: opts.json });
        return;
      }
      if (opts.allowOverlap) throw new WhiteboardValidationError('--allow-overlap goes with --image');
      const update = {
        title: opts.title,
        text: readTextOpt(opts),
        url: opts.url !== undefined ? checkWebUrl(opts.url) : undefined,
        ref: opts.ref,
        addItems: opts.item,
        check: opts.check,
        uncheck: opts.uncheck,
        at: parseAt(opts.at),
        size: parseSize(opts.size),
        color: opts.color as CardColor | 'none' | undefined,
      };
      // The kind-specific check (a knowledge page also takes a path) runs in applyUpdate.
      if (update.ref !== undefined && !isValidRef(update.ref) && !isValidPageRef(update.ref)) {
        throw new WhiteboardValidationError(`invalid ref '${update.ref}'`);
      }
      let view: ElementView | null = null;
      const root = ensureContextRoot();
      const res = await mutateWhiteboard(root, slug, (board) => {
        const i = board.elements.findIndex((e) => e.id === id && e.isDeleted !== true);
        if (i < 0) throw new WhiteboardValidationError(`no live element '${id}' on ${slug}`);
        board.elements[i] = applyUpdate(board.elements[i], update);
        view = describeElement(board.elements[i]);
      });
      noteOwnWrite(root, slug, res, [id]);
      const written = view as ElementView | null;
      const warning = update.text !== undefined && written?.kind === 'note' ? noteWarning(update.text) : null;
      if (opts.json) {
        if (warning) console.error(`⚠ ${warning}`);
        console.log(JSON.stringify(view, null, 2));
        return;
      }
      if (warning) console.log(chalk.yellow('⚠') + ' ' + warning);
      success(`Updated ${id} on ${slug}`);
      if (view) printView(view);
    }));

  /**
   * The batch move both `update --moves` and `shift` use: the moves are computed from the board
   * as the lock reads it, applied in one pass and written once (one lock, one write, one rev).
   */
  async function writeMoves(slug: string, plan: (elements: readonly WhiteboardElement[]) => ElementMove[], opts: { json?: boolean; what: string }): Promise<void> {
    const root = ensureContextRoot();
    let moved: string[] = [];
    let box: BBox | null = null;
    const t0 = Date.now();
    const res = await mutateWhiteboard(root, slug, (board) => {
      const moves = plan(board.elements);
      if (moves.length === 0) return;
      const r = moveElements(board.elements, moves);
      board.elements = r.elements;
      moved = r.moved;
      const set = new Set(moved);
      box = unionBBox(r.elements.filter((e) => set.has(e.id)).map(elementBBox));
    });
    noteOwnWrite(root, slug, res, moved);
    const ms = Date.now() - t0;
    if (opts.json) {
      console.log(JSON.stringify({ slug, moved: moved.length, ids: moved, bbox: box, changed: res.changed, ms }, null, 2));
      return;
    }
    if (moved.length === 0) { console.log(`Nothing to move on ${slug} (${opts.what}); nothing written.`); return; }
    success(`Moved ${moved.length} element${moved.length === 1 ? '' : 's'} on ${slug} in one write (${opts.what}, ${ms} ms)${box ? ` @${formatBBox(box)}` : ''}`);
  }

  // --- shift ---
  wb.command('shift <slug>')
    .description('Make room in ONE write: every element whose top is at or below --below moves by --dy (and/or whose left is at or right of --right-of moves by --dx); bound text rides with its box')
    .option('--below <y>', 'A board y: elements whose top is at or below it move')
    .option('--dy <n>', 'How far they move down (negative = up)')
    .option('--right-of <x>', 'A board x: elements whose left edge is at or right of it move')
    .option('--dx <n>', 'How far they move right (negative = left)')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, opts: { below?: string; dy?: string; rightOf?: string; dx?: string; json?: boolean }) => {
      assertBoardInScope(slug);
      const n = (raw: string | undefined, flag: string): number | undefined => {
        if (raw === undefined) return undefined;
        const v = Number(raw);
        if (raw.trim() === '' || !Number.isFinite(v)) throw new WhiteboardValidationError(`${flag} is a number (got '${raw}')`);
        return v;
      };
      const below = n(opts.below, '--below');
      const dy = n(opts.dy, '--dy');
      const rightOf = n(opts.rightOf, '--right-of');
      const dx = n(opts.dx, '--dx');
      if ((below === undefined) !== (dy === undefined)) throw new WhiteboardValidationError('--below and --dy go together');
      if ((rightOf === undefined) !== (dx === undefined)) throw new WhiteboardValidationError('--right-of and --dx go together');
      if (below === undefined && rightOf === undefined) throw new WhiteboardValidationError('give --below <y> --dy <n>, or --right-of <x> --dx <n>');
      const what = [below !== undefined ? `below y=${below} by dy=${dy}` : null, rightOf !== undefined ? `right of x=${rightOf} by dx=${dx}` : null].filter(Boolean).join(', ');
      await writeMoves(slug, (els) => shiftMoves(els, { below, dy, rightOf, dx }), { json: opts.json, what });
    }));

  /**
   * `update <slug> <id> --image <file>`: the picture is checked and stored by content id first
   * (a refused write leaves at most an unreferenced file), then swapped in one board lock: same
   * id, top-left, width, tag and mockup source; the height follows the new picture's aspect.
   */
  async function swapImage(slug: string, id: string, file: string, opts: { allowOverlap?: boolean; json?: boolean }): Promise<void> {
    const root = ensureContextRoot();
    const bytes = readFileSync(assertFileInScope(file, '--image'));
    const mime = sniffImageType(bytes);
    if (!mime) throw new WhiteboardValidationError(`'${file}' is not a PNG, JPEG, GIF or WebP picture`);
    // The element is checked before the picture is stored, so a wrong id leaves no file behind.
    const current = liveElements(readWhiteboard(root, slug).board.elements).find((e) => e.id === id);
    if (!current) throw new WhiteboardValidationError(`no live element '${id}' on ${slug}`);
    if (current.type !== 'image') throw new WhiteboardValidationError(`'${id}' is a ${current.type}, not a picture; --image swaps pictures only`);
    const fileId = fileIdFor(bytes);
    writeBoardFile(root, slug, fileId, bytes);
    let box: BBox | null = null;
    const res = await mutateWhiteboard(root, slug, (board) => {
      const i = board.elements.findIndex((e) => e.id === id && e.isDeleted !== true);
      if (i < 0) throw new WhiteboardValidationError(`no live element '${id}' on ${slug}`);
      const old = board.elements[i];
      const next = swapPicture(old, fileId, imageSize(bytes, mime));
      box = elementBBox(next);
      if (!opts.allowOverlap) assertGrowthFree(board.elements, elementBBox(old), box, new Set([id]), { slug, what: `swap picture ${id}` });
      board.elements[i] = next;
    });
    noteOwnWrite(root, slug, res, [id]);
    const rel = boardFileRelPath(root, slug, fileId);
    if (opts.json) {
      console.log(JSON.stringify({ id, slug, fileId, file: rel, bbox: box }, null, 2));
      return;
    }
    success(`Swapped picture ${chalk.bold(id)} on ${slug}${box ? ` @${formatBBox(box)}` : ''}`);
    if (rel) console.log(chalk.dim(`  ${rel}`));
  }

  // --- remove ---
  wb.command('remove <slug> [ids...]')
    .description('Remove elements by id or by --tag; prints the removed group\'s bbox (x,y,w,h)')
    .option('--tag <tag>', 'Remove every element carrying this tag')
    .option('--force', 'Remove a design master even when other boards use it as a library (their cards then show a missing box)')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, ids: string[], opts: { tag?: string; force?: boolean; json?: boolean }) => {
      assertBoardInScope(slug);
      if (ids.length === 0 && opts.tag === undefined) throw new WhiteboardValidationError('name element ids or --tag <tag>');
      let result: ReturnType<typeof removeElements> | null = null;
      let losers: string[] = [];
      const root = ensureContextRoot();
      const res = await mutateWhiteboard(root, slug, (board) => {
        const before = boardDesignOf(board.elements);
        result = removeElements(board.elements, { ids, tag: opts.tag });
        // D9: a library master other boards draw is refused without --force, naming its users.
        if (!opts.force) {
          const used = usedLibraryMasters(root, slug, board, result.removed);
          if (used.length) {
            throw new WhiteboardValidationError(`refused: ${used.map((u) => `master '${u.master}' is used as a library by ${reachLine(u.users)}`).join('; ')}. Those cards would show a missing box; re-run with --force to remove it anyway (nothing was removed)`);
          }
        }
        board.elements = result.elements;
        losers = designLosses(before, result.removed);
      });
      const r = result as unknown as ReturnType<typeof removeElements>;
      noteOwnWrite(root, slug, res, r.removed);
      if (opts.json) {
        console.log(JSON.stringify({ removed: r.removed, bbox: r.bbox, ...(losers.length ? { designLosses: losers } : {}) }, null, 2));
        return;
      }
      for (const l of losers) console.log(chalk.yellow('⚠') + ` ${l}`);
      if (r.removed.length === 0) {
        info(`Nothing to remove on ${slug}${opts.tag ? ` tagged '${opts.tag}'` : ''}.`);
        return;
      }
      success(`Removed ${r.removed.length} element${r.removed.length === 1 ? '' : 's'} from ${slug}`);
      if (r.bbox) console.log(`bbox ${formatBBox(r.bbox)}`);
    }));

  // --- mockup ---
  wb.command('mockup <slug> [sources...]')
    .description('Draw HTML screens onto a board as pictures in one step (no browser script of your own): stores each source under whiteboards/<slug>/mockups/<section>/, shoots it, places it (or swaps a picture in place with --replace / --refresh) and prints each PNG path to Read')
    .option('--section <tag>', 'The section (tag) the screens belong to; their stored folder; with --refresh, the section to shoot again')
    .option('--kit <files...>', 'Shared css/js/svg/png/woff2 files the screens load (stored once under mockups/_kit/; link them as ../_kit/<name>)')
    .option('--width <px>', `The screen width in CSS px (default: a swapped picture's own width, else ${MOCKUP_DEFAULT_WIDTH})`)
    .option('--height <px>', 'A fixed height; default: the page\'s own height, at least one screen (844 at phone widths)')
    .option('--at <x,y>', 'Top-left of the first screen (the rest go to its right)')
    .option('--below <tag>', 'Place under the group with this tag')
    .option('--right-of <tag>', 'Place beside the group with this tag')
    .option('--align-left <tag>', 'Line up with this group\'s left edge')
    .option('--replace <id>', 'Swap this picture in place with the one source given')
    .option('--refresh [ids]', 'Shoot the stored sources of these mockup pictures again (comma-separated), or every mockup in --section')
    .option('--allow-overlap', 'Write even where it covers live elements')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, sources: string[], opts: {
      section?: string; kit?: string[]; width?: string; height?: string; at?: string; below?: string; rightOf?: string; alignLeft?: string;
      replace?: string; refresh?: string | boolean; allowOverlap?: boolean; json?: boolean;
    }) => {
      assertBoardInScope(slug);
      const root = ensureContextRoot();
      const num = (raw: string | undefined, flag: string): number | null => {
        if (raw === undefined) return null;
        const n = Number(raw);
        if (!Number.isInteger(n)) throw new WhiteboardValidationError(`${flag} must be a whole number of px (got '${raw}')`);
        return n;
      };
      // Bytes read right after the scope check: the engine never opens a path an agent named.
      const readAll = (files: string[], flag: string): MockupFile[] => files.map((f) => ({ name: basename(f), bytes: readFileSync(assertFileInScope(f, flag)) }));
      const anchor = parseAnchor(opts);
      const at = parseAt(opts.at);
      let place: MockupPlace;
      let tag = opts.section;
      if (opts.refresh !== undefined) {
        if (opts.replace || at || hasAnchor(anchor)) throw new WhiteboardValidationError('--refresh swaps pictures where they are: no --replace, --at or placement flags');
        const ids = typeof opts.refresh === 'string' ? opts.refresh.split(',').map((x) => x.trim()).filter(Boolean) : [];
        if (ids.length === 0 && !opts.section) throw new WhiteboardValidationError('--refresh needs picture ids (--refresh a,b) or --section <id>');
        place = ids.length > 0 ? { refresh: { ids } } : { refresh: { section: opts.section! } };
        tag = 'refresh';
      } else if (opts.replace) {
        if (at || hasAnchor(anchor)) throw new WhiteboardValidationError('--replace keeps the picture where it is: no --at or placement flags');
        place = { replaceId: opts.replace };
        if (!tag) {
          const el = liveElements(readWhiteboard(root, slug).board.elements).find((e) => e.id === opts.replace);
          tag = el ? elementTag(el) ?? undefined : undefined;
          if (!tag) throw new WhiteboardValidationError(`'${opts.replace}' has no tag: name the section its source is stored under (--section <tag>)`);
        }
      } else {
        if (!tag) throw new WhiteboardValidationError('name the section the screens belong to: --section <tag>');
        place = at ? { at } : { anchor };
      }
      const result = await runMockup(root, slug, {
        sources: readAll(sources, 'source'),
        kit: readAll(opts.kit ?? [], '--kit'),
        section: opts.refresh !== undefined ? opts.section ?? null : null,
        place,
        // Not given: the picture's recorded width on --replace/--refresh, else the default.
        width: num(opts.width, '--width'),
        height: num(opts.height, '--height'),
        tag: tag!,
        allowOverlap: !!opts.allowOverlap,
      });
      noteOwnWrite(root, slug, result.res, result.touched);
      if (opts.json) {
        console.log(JSON.stringify({ slug, pictures: result.pictures, skipped: result.skipped }, null, 2));
        return;
      }
      success(`${opts.refresh !== undefined || opts.replace ? 'Swapped' : 'Placed'} ${result.pictures.length} mockup${result.pictures.length === 1 ? '' : 's'} on ${slug}`);
      for (const pic of result.pictures) console.log(`  ${pic.id}  ${pic.src}  ->  ${pic.file ?? '(picture not found)'}`);
      for (const line of result.skipped) console.log(chalk.yellow(`  skipped ${line}`));
      console.log(chalk.dim('  Read each PNG path to see the screen (render draws pictures as placeholders). Edit a screen: change its file, then mockup <slug> <file> --replace <id>, or --refresh <id> after editing the stored copy.'));
    }));

  registerNavCommands(wb);

  // --- kit ---
  registerDesignCommands(wb, { run, assertBoardInScope, assertFileInScope, assertOutDirInScope, noteOwnWrite });

  wb.command('kit')
    .description('How to draw on a whiteboard: the `draw` kit\'s spec types, what goes where, a worked example, for `draw --spec`')
    .option('--json', 'Machine-readable output: the type list and the reference')
    .option('--topic <name>', 'Only one section of the draw references (whiteboards, excalidraw, whiteboard kit), e.g. placing-without-collisions-and-looking-at-the-result; a wrong name lists them all')
    .option('--pieces', 'List the ready-made pieces (flow shapes, architecture, figures, bubbles, wireframe parts, icons) a spec places with { "type": "piece", "name": … }')
    .action(run(async (opts: { json?: boolean; topic?: string; pieces?: boolean }) => {
      if (opts.pieces) {
        const pieces = loadBuilder().pieceCatalog();
        if (opts.json) console.log(JSON.stringify({ pieces }, null, 2));
        else console.log(formatPieceList(pieces));
        return;
      }
      if (opts.topic !== undefined) {
        const text = readKitTopic(opts.topic);
        if (opts.json) console.log(JSON.stringify({ topic: opts.topic, text, topics: kitTopics().map((t) => t.name) }, null, 2));
        else console.log(text.trimEnd());
        return;
      }
      const reference = readKitReference();
      if (opts.json) {
        console.log(JSON.stringify({ types: loadBuilder().SPEC_TYPES, reference }, null, 2));
        return;
      }
      console.log(reference.trimEnd());
    }));

  // --- draw ---
  wb.command('draw <slug>')
    .description('Draw onto a board with the `draw` kit: a JSON spec (--spec; `whiteboard kit` lists the types) or a file the `draw` skill built (--file); refused where it would cover live elements')
    .option('--spec <path>', 'A JSON spec ({ "elements": [ … ] }) built with the `draw` kit\'s own builders; `whiteboard kit` lists the types')
    .option('--file <path>', 'An x.excalidraw.md or scene x.json the `draw` skill already built')
    .option('--at <x,y>', 'Top-left of the imported group (default: right of existing content); refused when the group would cover a live element')
    .option('--below <tag>', 'Place the group in the first free grid slot under the group with this tag, lined up with its left edge (decided under the board lock)')
    .option('--right-of <tag>', 'Place the group in the first free grid slot right of the group with this tag, lined up with its top')
    .option('--align-left <tag>', 'With --below (or alone): line it up with this group\'s left edge instead')
    .option('--allow-overlap', 'Write it even where it covers live elements')
    .option('--tag <tag>', 'Tag every imported element, for `remove --tag`')
    .option('--replace <section>', 'Redraw one section in place, in one write: its elements go, the drawing lands at its old top-left with its tag (an auto: section needs --tag)')
    .option('--json', 'Machine-readable output')
    .action(run(async (slug: string, opts: PlaceOpts & { file?: string; spec?: string; tag?: string; replace?: string; json?: boolean }) => {
      assertBoardInScope(slug);
      if (opts.tag !== undefined && !isValidTag(opts.tag)) throw new WhiteboardValidationError(`invalid tag '${opts.tag}'`);
      if (opts.replace !== undefined && (opts.at !== undefined || hasAnchor(opts))) {
        throw new WhiteboardValidationError('--replace draws where the section was; it takes no --at / --below / --right-of / --align-left');
      }
      if ((opts.file === undefined) === (opts.spec === undefined)) {
        throw new WhiteboardValidationError('draw needs exactly one of --spec <spec.json> (`whiteboard kit` lists the types) or --file <x.excalidraw.md>');
      }
      // A spec is built here, by the kit; a file was built before. Both arrive as the same elements.
      // A picture a spec names is checked before the kit reads it (the agent's scope, a real
      // PNG/JPEG/GIF/WebP), and the CHECKED bytes are what is stored: a file swapped after the
      // check gets another sha1 from the kit, which the board then does not hold, so the import
      // is refused rather than storing what the check never saw.
      const checked = new Map<string, Buffer>();
      const fromSpec = opts.spec !== undefined
        ? buildSpecDrawing(readFileSync(assertFileInScope(opts.spec, '--spec'), 'utf-8'), basename(opts.spec), {
          checkPicture: (path) => {
            const bytes = readFileSync(assertFileInScope(path, 'the picture'));
            if (!sniffImageType(bytes)) throw new WhiteboardValidationError(`'${path}' is not a PNG, JPEG, GIF or WebP picture`);
            checked.set(path, bytes);
          },
        })
        : null;
      const name = basename((opts.spec ?? opts.file) as string);
      const source = fromSpec ? fromSpec.elements : readImportSource(readFileSync(assertFileInScope(opts.file as string), 'utf-8'), name);
      // A kit spec passed to --file used to import nothing and say "✓ Imported 0 elements".
      if (!fromSpec && source.length > 0 && !source.some(isExcalidrawElement)) {
        throw new WhiteboardValidationError(`${name} holds no Excalidraw elements: this looks like a spec, use --spec ${opts.file as string}`);
      }
      const at = parseAt(opts.at);
      const anchor = parseAnchor(opts);
      const size = sourceBBox(source);
      let imported: ReturnType<typeof prepareImport> | null = null;
      const root = ensureContextRoot();
      // --replace: the section and its tag are checked before any picture is stored, and again under the lock.
      const replaceTag = (sec: BoardSection): string => {
        if (sec.kind === 'tag') {
          if (opts.tag !== undefined && opts.tag !== sec.tag) throw new WhiteboardValidationError(`${sec.id} keeps its tag '${sec.tag}'; leave out --tag or pass --tag ${sec.tag}`);
          return sec.tag!;
        }
        if (opts.tag === undefined) throw new WhiteboardValidationError(`${sec.id} is an automatic section with no tag; give the redrawn part one with --tag <tag>`);
        return opts.tag;
      };
      if (opts.replace !== undefined) {
        const els = readWhiteboard(root, slug).board.elements;
        replaceTag(resolveSection(boardSections(els), opts.replace, els));
      }
      let replaced: string[] = [];
      let drawnTag = opts.tag;
      if (fromSpec && fromSpec.pictures.length > 0) {
        // Checked once before the pictures are stored, so a refused --at leaves no file behind; the
        // check that decides runs again under the lock.
        if (at && size && !opts.allowOverlap) {
          assertFree(readWhiteboard(root, slug).board.elements, { x: at.x, y: at.y, w: size.w, h: size.h }, { slug, what: `draw ${name}` });
        }
        for (const bytes of checked.values()) writeBoardFile(root, slug, fileIdFor(bytes), bytes);
      }
      // A picture already beside this board (one `show` handed out) comes back as it was.
      const hasFile = (fileId: string) => boardFileRelPath(root, slug, fileId) !== null;
      const res = await mutateWhiteboard(root, slug, (board) => {
        if (opts.replace !== undefined) {
          // One lock: the section read from this board goes, the drawing takes its old top-left.
          const sec = resolveSection(boardSections(board.elements), opts.replace, board.elements, { exact: true });
          // Only what this session was shown goes: never a shape the owner drew after its last show.
          const unseen = unseenBySession(root, slug, sec.ids, board.elements);
          const again = `dreamcontext whiteboard show ${slug} --section ${sec.id}`;
          if (unseen === null) throw new WhiteboardValidationError(`read ${sec.id} before redrawing it (--replace removes only what you were shown): ${again}`);
          if (unseen.length > 0) {
            throw new WhiteboardValidationError(`${sec.id} changed since your last show (${unseen.length} element${unseen.length === 1 ? '' : 's'} new or edited: ${unseen.slice(0, 8).join(', ')}${unseen.length > 8 ? ', …' : ''}); nothing was removed. Read it again and redraw from that: ${again}`);
          }
          drawnTag = replaceTag(sec);
          const removal = removeElements(board.elements, { ids: sec.ids });
          const gone = new Set(removal.removed);
          replaced = removal.removed;
          imported = prepareImport(source, removal.elements, { at: { x: sec.bbox.x, y: sec.bbox.y }, tag: drawnTag, hasFile });
          if (imported.elements.length === 0) throw new WhiteboardValidationError(`the drawing for ${sec.id} is empty; nothing was removed (to delete the section: whiteboard remove ${slug} --tag <tag>)`);
          if (!opts.allowOverlap && imported.bbox) assertGrowthFree(board.elements, sec.bbox, imported.bbox, gone, { slug, what: `redraw ${sec.id}` });
          board.elements = [...removal.elements, ...imported.elements];
          return;
        }
        // Placed and checked on the board this lock just read, so a section another session
        // drew after your last `show` is seen here, not after the fact.
        const pos = at ?? (hasAnchor(anchor) && size ? placeFree(board.elements, { w: size.w, h: size.h }, anchor) : undefined);
        imported = prepareImport(source, board.elements, { at: pos, tag: opts.tag, hasFile });
        if (!opts.allowOverlap && imported.bbox) assertFree(board.elements, imported.bbox, { slug, what: `draw ${name}` });
        board.elements.push(...imported.elements);
      });
      const r = imported as unknown as ReturnType<typeof prepareImport>;
      noteOwnWrite(root, slug, res, [...r.elements.map((e) => e.id), ...replaced]);
      const warning = fromSpec ? auditWarning(fromSpec.audit) : null;
      if (opts.json) {
        if (warning) console.error(`⚠ ${warning}`);
        console.log(JSON.stringify({
          ids: r.elements.map((e) => e.id), bbox: r.bbox,
          ...(opts.replace !== undefined ? { replaced, tag: drawnTag } : {}),
          ...(fromSpec ? { audit: fromSpec.audit } : {}),
        }, null, 2));
        return;
      }
      success(`${fromSpec ? 'Drew' : 'Imported'} ${r.elements.length} element${r.elements.length === 1 ? '' : 's'} onto ${slug}${opts.replace !== undefined ? ` in place of ${replaced.length} (${opts.replace})` : ''}`);
      if (r.bbox) console.log(`bbox ${formatBBox(r.bbox)}`);
      if (warning) console.log(chalk.yellow('⚠') + ' ' + warning);
      const look = lookHint(slug, drawnTag, r.bbox);
      if (look) console.log(chalk.dim(look));
    }));

  registerPlaceAndRender(wb);
}
