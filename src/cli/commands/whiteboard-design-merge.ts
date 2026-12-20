/**
 * `dreamcontext whiteboard design merge <board> <keep> <drop…>` (master-tekrar): fold repeated
 * masters into the one that stays. A preview by default; `--apply` writes, in this order, each
 * under its own lock: (1) the folded masters are copied to the archive board, (2) every other
 * board's uses are pointed at the kept master, (3) the home board, in ONE write: the --auto-props
 * fold of the kept master, its own uses pointed and the folded masters removed. A failure at any
 * step leaves every use drawing something and the home board whole; a rerun finishes the job.
 */
import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import chalk from 'chalk';
import { ensureContextRoot } from '../../lib/context-path.js';
import { WhiteboardValidationError } from '../../lib/whiteboards/errors.js';
import { boardDesignOf, parseRef } from '../../lib/whiteboards/design.js';
import { boardLang, isDesignBoard, notDesignBoard } from '../../lib/whiteboards/design-ops.js';
import { designWithLibraries, libraryUsers } from '../../lib/whiteboards/design-libraries.js';
import { ARCHIVE_KEY } from '../../lib/whiteboards/design-duplicates.js';
import { applyRewire, archiveMasters, mergeRefusals, parseMergeMap, planRewire, type BoardRewire, type MergeRequest } from '../../lib/whiteboards/design-merge.js';
import { foldMasters, pageCssOf, type FoldResult } from '../../lib/whiteboards/design-autoprops.js';
import { upsertMaster } from '../../lib/whiteboards/design-ops.js';
import { sameMasterDefinition } from '../../lib/whiteboards/design.js';
import { removeElements } from '../../lib/whiteboards/ops.js';
import { boardName, createWhiteboard, listWhiteboards, mutateWhiteboard, readWhiteboard, resolveWhiteboardPath } from '../../lib/whiteboards/store.js';
import type { DesignCliHelpers } from './whiteboard-design.js';

const collect = (v: string, prev: string[]) => [...prev, v];

interface MergeOpts { map: string[]; apply?: boolean; dryRun?: boolean; archive?: string; autoProps?: boolean; json?: boolean }

/**
 * True when a board that could not be parsed may still name `home` (its raw text holds the slug):
 * it could draw a master being merged, so the merge must wait for it. Unreadable raw = may.
 */
function unreadableMayUse(root: string, slug: string, home: string): boolean {
  let raw: string;
  try { raw = readFileSync(resolveWhiteboardPath(root, slug).file, 'utf-8'); } catch { return true; }
  // A library ref is written `home/x` in html and `"lib": "home"` in an instance (escaped or not).
  const esc = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9-])${esc}/[a-z0-9]|"lib"\\s*:\\s*"${esc}"`).test(raw);
}

/** Every other board that does not parse and may name `home` (see {@link unreadableMayUse}). */
function unreadableUsers(root: string, home: string): string[] {
  const out: string[] = [];
  for (const row of listWhiteboards(root)) {
    if (row.slug === home) continue;
    let bad = !!row.corrupt;
    if (!bad) { try { readWhiteboard(root, row.slug); } catch { bad = true; } }
    if (bad && unreadableMayUse(root, row.slug, home)) out.push(row.slug);
  }
  return out;
}

export function registerDesignMerge(design: Command, h: DesignCliHelpers): void {
  design.command('archive <slug>')
    .description('Mark a design board as an archive (old rounds, options not picked, merged masters): repeats are expected there, so doctor, design list and the design master repeat guard skip it, and design merge on <home> keeps its copies there')
    .option('--of <board>', 'The board whose archive it is')
    .option('--clear', 'Make it an ordinary design board again')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, opts: { of?: string; clear?: boolean; json?: boolean }) => {
      if (!!opts.clear === (opts.of !== undefined)) throw new WhiteboardValidationError('give --of <board> to mark it, or --clear to unmark it');
      h.assertBoardInScope(slug);
      const root = ensureContextRoot();
      if (opts.of !== undefined) {
        if (!parseRef(`${opts.of}/x`)) throw new WhiteboardValidationError(`--of names a board slug (got '${opts.of}')`);
        if (opts.of === slug) throw new WhiteboardValidationError('a board cannot be its own archive');
        readWhiteboard(root, opts.of);
      }
      if (!isDesignBoard(readWhiteboard(root, slug).board.frontmatter)) throw new WhiteboardValidationError(notDesignBoard(slug));
      const res = await mutateWhiteboard(root, slug, (b) => {
        if (!isDesignBoard(b.frontmatter)) throw new WhiteboardValidationError(notDesignBoard(slug));
        const next = { ...b.frontmatter };
        if (opts.clear) delete next[ARCHIVE_KEY]; else next[ARCHIVE_KEY] = opts.of!;
        b.frontmatter = next;
      });
      h.noteOwnWrite(root, slug, res, []);
      if (opts.json) { console.log(JSON.stringify({ slug, archiveOf: opts.clear ? null : opts.of, changed: res.changed }, null, 2)); return; }
      console.log(chalk.green('✓') + (opts.clear ? ` ${slug} is an ordinary design board again` : ` ${slug} is the archive of ${opts.of}: duplicate checks skip it, and design merge on ${opts.of} keeps its copies here`));
    }));

  design.command('merge <slug> <keep> <drops...>')
    .description('Fold repeated masters into the one that stays: every use of a dropped master (on this board and on every board using it as a library) is pointed at <keep> with the matching variant (a -dark/-light copy gets the theme), the dropped masters are copied to an archive board, then removed. Previews by default; --apply writes')
    .option('--map <drop[/variant]=variant>', 'What a dropped master (or one of its variants) becomes on <keep>: a variant of <keep>, or empty for none (repeatable)', collect, [])
    .option('--apply', 'Write it (without it nothing is written: a preview)')
    .option('--dry-run', 'Preview only (the default)')
    .option('--auto-props', 'Masters whose HTML differs fold too: both are read as trees; a text or attribute that differs becomes a prop of <keep>, a part only one side has a show/hide prop, and each folded master becomes a variant that draws it the same. A master that cannot fold is skipped with the reason')
    .option('--archive <board>', 'An existing design board to keep the dropped masters on; it becomes this board\'s archive (marked archive-of <board>, skipped by the duplicate checks). Default: the board already marked archive-of <board>, else a new "<name> · arşiv/archive" board made at --apply')
    .option('--json', 'Machine-readable output')
    .action(h.run(async (slug: string, keep: string, drops: string[], opts: MergeOpts) => {
      for (const n of [keep, ...drops]) if (!parseRef(n) || parseRef(n)!.lib) throw new WhiteboardValidationError(`'${n}' is not a master name of ${slug} (the masters are merged on the board they live on)`);
      h.assertBoardInScope(slug);
      const root = ensureContextRoot();
      const home = readWhiteboard(root, slug).board;
      if (!isDesignBoard(home.frontmatter)) throw new WhiteboardValidationError(notDesignBoard(slug));
      const homeDesign = boardDesignOf(home.elements, null, slug);
      const userMap = parseMergeMap(opts.map, drops);
      // --auto-props: fold the HTML differences into <keep> first; a master that cannot fold is
      // skipped (with its reason) and the merge goes on with the rest.
      let fold: FoldResult | null = null;
      if (opts.autoProps && homeDesign.masters.has(keep) && !drops.includes(keep)) {
        // The fold and its draw check see the libraries, as the board draws them; its CSS guards
        // also read every board that uses this one as a library (their pages draw <keep> too).
        const outerCss: string[] = [];
        for (const u of libraryUsers(root, slug, homeDesign).boards) {
          try { outerCss.push(pageCssOf(designWithLibraries(root, readWhiteboard(root, u.slug).board, u.slug))); } catch { /* an unreadable user refuses the merge at --apply */ }
        }
        fold = foldMasters(designWithLibraries(root, home, slug), keep, drops.filter((d, i) => homeDesign.masters.has(d) && drops.indexOf(d) === i), outerCss.join('\n'));
        const folded = new Set(fold.folded);
        drops = drops.filter((d) => folded.has(d) || !homeDesign.masters.has(d));
        for (const k of Object.keys(userMap)) if (!folded.has(k.split('/')[0])) delete userMap[k];
      }
      const req: MergeRequest = { home: slug, keep, drops, map: { ...(fold?.map ?? {}), ...userMap } };
      const refused = mergeRefusals(homeDesign, req);
      if (fold && drops.length === 0) refused.push(`no master could be folded into '${keep}' (each reason is listed under skipped)`);
      // The archive: --archive (an existing design board), else the board marked archive-of this
      // one, else a new board made at --apply (and marked). Its real slug is what every line names.
      const tr = boardLang(home.elements) === 'tr';
      const newArchiveName = `${boardName(home, slug)} · ${tr ? 'arşiv' : 'archive'}`;
      let archive: string | null = null;
      if (opts.archive !== undefined) {
        if (!parseRef(`${opts.archive}/x`)) throw new WhiteboardValidationError(`--archive names a board slug (got '${opts.archive}')`);
        if (opts.archive === slug) refused.push('the archive board cannot be the board itself');
        else {
          let a;
          try { a = readWhiteboard(root, opts.archive).board; } catch (err) { throw new WhiteboardValidationError(`--archive board '${opts.archive}': ${(err as Error).message} (make it with whiteboard create --design, or leave --archive out)`); }
          if (!isDesignBoard(a.frontmatter)) refused.push(`--archive board '${opts.archive}' is not a design board (design init ${opts.archive} --preset none, or name another)`);
          archive = opts.archive;
        }
      }
      // Every other board that could draw the folded masters: read, never written in a preview.
      // A board that does not parse but names this
      // one may draw a folded master: the merge waits for it.
      const plans: BoardRewire[] = [];
      if (!refused.length) {
        const keepMaster = fold ? fold.master : homeDesign.masters.get(keep)!.master;
        plans.push(planRewire(home, slug, req, keepMaster));
        for (const row of listWhiteboards(root)) {
          if (row.slug === slug) continue;
          let b;
          try { b = row.corrupt ? null : readWhiteboard(root, row.slug).board; } catch { b = null; }
          if (!b) {
            if (unreadableMayUse(root, row.slug, slug)) refused.push(`${row.slug} does not parse and names ${slug}: it may draw a master being merged. Fix that board first`);
            continue;
          }
          if (archive === null && b.frontmatter[ARCHIVE_KEY] === slug) archive = row.slug;
          // Every board is re-pointed by the same rule, archives included: an archived copy that
          // nests a leaving master then draws the kept one, as every live board does. (An archive is
          // exempt only from the duplicate reports and the repeat guard.)
          const p = planRewire(b, row.slug, req, keepMaster);
          if (p.changes.length || p.errors.length) plans.push(p);
        }
      }
      const archiveLabel = archive ?? `a new board "${newArchiveName}"`;
      const errors = [...refused, ...plans.flatMap((p) => p.errors)];
      const changes = plans.flatMap((p) => p.changes);
      const notes = [...new Set(plans.flatMap((p) => p.notes))];
      const preview = !opts.apply || !!opts.dryRun;
      const summary = {
        slug, keep, drops, archive, preview, changes,
        ...(fold ? { autoProps: { folded: fold.folded, skipped: fold.skipped, added: fold.added, variants: fold.variants } } : {}),
        boards: [...new Set(changes.map((c) => c.board))],
        refused: errors, notes,
      };
      let archiveDone: string | null = null;
      let archivedAs: Record<string, string> = {};
      const printPlan = (done: boolean) => {
        console.log(`${chalk.bold(`merge on ${slug}`)}: keep ${chalk.bold(keep)}; fold ${drops.join(', ') || 'none'}`);
        if (fold) {
          const vs = Object.entries(fold.variants);
          console.log(`  auto-props: ${fold.folded.length} folded${fold.added.length ? `; ${keep} ${done ? 'gained' : 'would gain'} ${fold.added.length} prop${fold.added.length === 1 ? '' : 's'} (${fold.added.slice(0, 8).join(', ')}${fold.added.length > 8 ? ', …' : ''})` : ''}`);
          for (const [d, v] of vs) console.log(chalk.dim(`    ${d} -> ${keep}/${v}`));
          for (const s of fold.skipped) console.log(chalk.yellow(`  skipped ${s.drop}: ${s.reason}`));
        }
        const byBoard = new Map<string, typeof changes>();
        for (const c of changes) byBoard.set(c.board, [...(byBoard.get(c.board) ?? []), c]);
        for (const [b, list] of byBoard) {
          console.log(`  ${chalk.bold(b)}: ${list.length} use${list.length === 1 ? '' : 's'} ${done ? 'now draw' : 'would draw'} ${keep}`);
          const groups = new Map<string, number>();
          for (const c of list) { const k = `${c.kind === 'nested' ? `inside ${c.inMaster}: ` : ''}${c.from} -> ${c.to}`; groups.set(k, (groups.get(k) ?? 0) + 1); }
          for (const [k, n] of groups) console.log(chalk.dim(`    ${k}${n > 1 ? `  (x${n})` : ''}`));
        }
        if (!changes.length) console.log(chalk.dim('  no use of the folded masters anywhere: they are only removed'));
        const at = archiveDone ?? archive ?? '<archive>';
        const names = drops.map((d) => (archivedAs[d] && archivedAs[d] !== d ? `${d} (as ${archivedAs[d]})` : d)).join(', ');
        console.log(`  archive: ${names} ${done ? 'copied' : 'copied first'} to ${archiveDone ?? archiveLabel} (restore: design show ${at} <name> --raw, then design master ${slug} <name> --file … --new)`);
        for (const n of notes) console.log(chalk.yellow(`  note: ${n}`));
        for (const e of errors) console.log(chalk.red(`  refused: ${e}`));
      };
      if (preview || errors.length) {
        if (opts.json) console.log(JSON.stringify(summary, null, 2));
        else printPlan(false);
        if (errors.length) throw new WhiteboardValidationError(`merge refused (${errors.length}); nothing was written`);
        if (!opts.json) console.log(chalk.dim(`  Preview: nothing written. Run it again with --apply.`));
        return;
      }
      // Apply. Every board written must be in scope (a board agent merges only what it may write).
      for (const b of summary.boards) h.assertBoardInScope(b);
      // A new archive's slug is not known before it is made: a board agent (one board in scope) is refused here.
      h.assertBoardInScope(archive ?? `${slug}-${tr ? 'arsiv' : 'archive'}`);
      const keepMaster = fold ? fold.master : homeDesign.masters.get(keep)!.master;
      // The home board is written ONCE, last (step 3): the --auto-props fold of <keep>, its own
      // uses re-pointed and the folded masters removed, all in one callback under its lock. A
      // failure before it (archive, another board) leaves the home board untouched. A failure after
      // step 2 and before step 3 leaves other boards pointing at <keep> variants the fold has not
      // added yet: they draw <keep>'s defaults (an unknown variant), never a missing box, and a
      // rerun of the same merge adds them (the fold is deterministic) and finishes the job.
      // (1) The archive, before anything changes; a new one is marked so the next merge finds it.
      const archiveBoard = archive ?? createWhiteboard(root, newArchiveName, tr ? 'Birleştirilen masterlerin kopyaları' : 'Copies of merged masters', { design: true }).slug;
      h.assertBoardInScope(archiveBoard);
      let archived: Record<string, string> = {};
      const when = new Date().toISOString().slice(0, 10);
      const resA = await mutateWhiteboard(root, archiveBoard, (b) => {
        if (!isDesignBoard(b.frontmatter)) throw new WhiteboardValidationError(`archive board '${archiveBoard}' is not a design board`);
        // The named or new archive is this board's archive from now on (a later merge finds it by the mark).
        b.frontmatter = { ...b.frontmatter, [ARCHIVE_KEY]: slug };
        archived = archiveMasters(b, homeDesign, req, when);
      });
      h.noteOwnWrite(root, archiveBoard, resA, []);
      // (2) Every other board, each under its own lock, from its state there.
      const written: Record<string, string[]> = {};
      for (const b of summary.boards) {
        if (b === slug) continue;
        let ids: string[] = [];
        const res = await mutateWhiteboard(root, b, (board) => { ids = applyRewire(board, b, req, keepMaster); });
        h.noteOwnWrite(root, b, res, ids);
        written[b] = ids;
      }
      // (3) The home board, one write: --auto-props folds <keep> first (its own instances draw the
      // same: every new prop defaults to what it drew; refused when a master changed since the
      // read), then its own uses, then the folded masters leave unless something still draws them.
      // Any refusal in here throws before the write: the home board stays as it was.
      let removed: string[] = [];
      const kept: string[] = [];
      const res = await mutateWhiteboard(root, slug, (board) => {
        if (!isDesignBoard(board.frontmatter)) throw new WhiteboardValidationError(notDesignBoard(slug));
        if (fold) {
          const read = boardDesignOf(board.elements, null, slug);
          for (const n of [keep, ...drops]) {
            const was = homeDesign.masters.get(n);
            const is = read.masters.get(n);
            if (!was || !is || !sameMasterDefinition(was, is)) throw new WhiteboardValidationError(`'${n}' changed on ${slug} since this merge read it; nothing was written on ${slug}. Run the merge again`);
          }
          upsertMaster(board, fold.master, fold.html);
        }
        const now = boardDesignOf(board.elements, null, slug);
        const again = mergeRefusals(now, req);
        // A board that stopped parsing since the plan may draw a folded master: nothing leaves.
        for (const u of unreadableUsers(root, slug)) again.push(`${u} does not parse and names ${slug}: fix it, then run the merge again (the other boards are already re-pointed)`);
        if (again.length) throw new WhiteboardValidationError(`merge refused on ${slug}:\n- ${again.join('\n- ')}`);
        written[slug] = applyRewire(board, slug, req, now.masters.get(keep)!.master);
        const after = boardDesignOf(board.elements, null, slug);
        const stillUsed = libraryUsers(root, slug, after);
        const ids: string[] = [];
        for (const d of drops) {
          const users = (stillUsed.masters[d] ?? []).filter((u) => planRewire(readWhiteboard(root, u.slug).board, u.slug, req, keepMaster).changes.length > 0);
          if (users.length) { kept.push(`${d} (still used by ${users.map((u) => u.slug).join(', ')}: run the merge again)`); continue; }
          const e = after.masters.get(d);
          if (e) ids.push(e.id);
        }
        if (ids.length) {
          const r = removeElements(board.elements, { ids });
          board.elements = r.elements;
          removed = drops.filter((d) => ids.includes(after.masters.get(d)?.id ?? ''));
        }
      });
      h.noteOwnWrite(root, slug, res, [...(fold ? [homeDesign.masters.get(keep)!.id] : []), ...(written[slug] ?? [])]);
      if (opts.json) {
        console.log(JSON.stringify({ ...summary, preview: false, archive: archiveBoard, archived, written, removed, kept }, null, 2));
        return;
      }
      archiveDone = archiveBoard;
      archivedAs = archived;
      printPlan(true);
      console.log(chalk.green('✓') + ` Merged into ${keep}: ${Object.values(written).reduce((n, l) => n + l.length, 0)} card${Object.values(written).reduce((n, l) => n + l.length, 0) === 1 ? '' : 's'} re-pointed on ${Object.keys(written).filter((b) => written[b].length).length} board(s); removed ${removed.join(', ') || 'none'}; archived on ${archiveBoard}`);
      for (const k of kept) console.log(chalk.yellow(`  kept: ${k}`));
      console.log(chalk.dim(`  Check: dreamcontext whiteboard design list ${slug}${summary.boards.filter((b) => b !== slug).map((b) => ` · design list ${b}`).join('')}`));
    }));
}
