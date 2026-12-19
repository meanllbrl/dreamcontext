/**
 * `dreamcontext design …` (Design tab, Decision 18): the project's ONE design system and its
 * flows. A verb without a board writes to the system (`design master button --file b.html`);
 * a screen goes to a flow (`design master takvim ders-ekle --file … --level screen`). The writes
 * run the very same core as `dreamcontext whiteboard design` (one implementation, its scope checks
 * and output); this file only picks the board and adds the project-level verbs.
 */
import type { Command } from 'commander';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import chalk from 'chalk';
import { ensureContextRoot } from '../../lib/context-path.js';
import { error } from '../../lib/format.js';
import { WhiteboardError, WhiteboardValidationError } from '../../lib/whiteboards/errors.js';
import { mutateWhiteboard, readWhiteboard } from '../../lib/whiteboards/store.js';
import { DEVICE_LAYOUTS, folderProblem, normalizeLevel, parseMasterSource, printMasterSource, MAX_GROUP_NAME, MAX_STEP, MAX_SCREEN_TITLE, cleanScreenTitle, type DesignMaster, type DeviceLayout } from '../../lib/whiteboards/design.js';
import { foldPlan } from '../../lib/whiteboards/design-devices.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFlow, initSystem, repairDesignRoles, requireSystem, setBoardRole, systemBoard } from '../../lib/whiteboards/design-roles.js';
import { keepBeforeUpsert, listScreenVersions, screenVersion } from '../../lib/whiteboards/design-versions.js';
import { designState, designsOf, stateCounts, OTHER_GROUP } from '../../lib/whiteboards/design-state.js';
import { linkArea, linkPart, linkScreen, parseArea, unlinkArea } from '../../lib/whiteboards/design-link-write.js';
import { areaLabel, areaRows, type AreaRow } from '../../lib/whiteboards/design-areas.js';
import { writePictureScreen } from '../../lib/whiteboards/design-picture-write.js';
import { pictureHtml } from '../../lib/whiteboards/design.js';
import { listWhiteboards, setWhiteboardGroup, topFolder } from '../../lib/whiteboards/store.js';
import { movedProblems } from '../../lib/studio/moved.js';
import { designOf, fitUsesToSize, upsertMaster } from '../../lib/whiteboards/design-ops.js';

function run<A extends unknown[]>(fn: (...args: A) => Promise<void> | void): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (err) {
      if (err instanceof WhiteboardError || err instanceof Error) {
        error((err as Error).message);
        process.exitCode = 1;
        return;
      }
      throw err;
    }
  };
}

/** Run a `whiteboard design` verb with these words (the one implementation of every write). */
async function whiteboardDesign(args: string[]): Promise<void> {
  const { Command: Cmd } = await import('commander');
  const { registerWhiteboardCommand } = await import('./whiteboard.js');
  const p = new Cmd();
  p.exitOverride();
  registerWhiteboardCommand(p);
  await p.parseAsync(['whiteboard', 'design', ...args], { from: 'user' });
}

/** Re-spell the options a verb was given as argv words for `whiteboard design`. */
function flags(opts: Record<string, unknown>, names: readonly [string, string][]): string[] {
  const out: string[] = [];
  for (const [key, flag] of names) {
    const v = opts[key];
    if (v === undefined || v === false) continue;
    if (v === true) out.push(flag);
    else out.push(flag, String(v));
  }
  return out;
}

const SHOT_FLAGS: [string, string][] = [['shot', '--shot'], ['out', '--out'], ['json', '--json']];

/** The level a master source asks for (its --level, else its meta block), best effort. */
function askedLevel(file: string, level: string | undefined): string | undefined {
  if (level !== undefined) return level;
  try {
    const path = resolve(file);
    if (!existsSync(path)) return undefined;
    return parseMasterSource(readFileSync(path, 'utf-8')).meta.level;
  } catch {
    return undefined;
  }
}

function printStatus(root: string, json: boolean): void {
  const base = designState(root);
  // C7 studio-yapi: a moved Studio asset whose screen is gone (assets are read here, not in the cached state).
  const s = { ...base, problems: [...base.problems, ...movedProblems(root, base)] };
  const counts = stateCounts(s);
  if (json) {
    console.log(JSON.stringify({ ...s, counts }, null, 2));
    return;
  }
  if (!s.system) console.log(chalk.yellow('No design system yet.') + chalk.dim(' Start one: dreamcontext design system init'));
  else {
    console.log(`${chalk.bold('Design system')} ${s.system.title} ${chalk.dim(s.system.slug)}`);
    console.log(`  Theme: ${s.system.themes.join(', ') || 'none'}${s.system.defaultTheme ? chalk.dim(` (default ${s.system.defaultTheme})`) : ''}`);
    console.log(`  Atoms ${counts.atoms} · Molecules ${counts.molecules} · Organisms ${counts.organisms}${counts.frames ? ` · Frames ${counts.frames}` : ''}`);
  }
  console.log(`${chalk.bold('Flows')} ${counts.flows} · ${counts.screens} screen${counts.screens === 1 ? '' : 's'}`);
  for (const f of s.flows) {
    console.log(`  ${chalk.bold(f.title)} ${chalk.dim(f.slug)}  ${f.groups.length} group${f.groups.length === 1 ? '' : 's'} · ${f.screenCount} screen${f.screenCount === 1 ? '' : 's'}${f.openComments ? ` · ${f.openComments} open comment${f.openComments === 1 ? '' : 's'}` : ''}`);
    for (const g of f.groups) console.log(chalk.dim(`    ${g.name}: ${g.screens.map((x) => `${x.step ?? '·'} ${x.key}`).join(', ')}`));
  }
  if (s.archive.length) console.log(`${chalk.bold('Archive')} ${s.archive.length}: ${s.archive.map((a) => a.slug).join(', ')}`);
  if (s.problems.length) {
    console.log(chalk.yellow(`Needs attention (${s.problems.length}):`));
    for (const p of s.problems) console.log(`  - ${p.text}`);
  } else console.log(chalk.green('No problems.'));
}

export function registerDesignCommand(program: Command): void {
  const design = program.command('design')
    .description('The project\'s design system and its flows (the Design tab): `design status` first. A verb without a board writes to the system; screens go to a flow');

  design.command('status')
    .description('The system (theme, atoms, molecules, organisms), every flow\'s screens by group and step, the archive and what needs attention; the Design tab shows the same numbers')
    .option('--json', 'Machine-readable output')
    .action(run((opts: { json?: boolean }) => printStatus(ensureContextRoot(), !!opts.json)));

  const system = design.command('system').description('The project\'s one design system board');
  system.command('init')
    .description('Make the project\'s design system: one board with the starter themes and atoms (a second init finds it and writes nothing)')
    .option('--name <name>', 'The board\'s name', 'Design system')
    .option('--preset <starter|none>', 'starter: the preset frames and atoms; none: themes only', 'starter')
    .option('--lang <en|tr>', 'Section titles', 'en')
    .option('--json', 'Machine-readable output')
    .action(run(async (opts: { name: string; preset: string; lang: string; json?: boolean }) => {
      if (opts.preset !== 'starter' && opts.preset !== 'none') throw new WhiteboardValidationError(`--preset is starter or none (got '${opts.preset}')`);
      if (opts.lang !== 'en' && opts.lang !== 'tr') throw new WhiteboardValidationError(`--lang is en or tr (got '${opts.lang}')`);
      const r = await initSystem(ensureContextRoot(), { name: opts.name, preset: opts.preset, lang: opts.lang });
      if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
      if (r.created) console.log(chalk.green('✓') + ` Design system ${chalk.bold(r.slug)} made (${r.cards} cards). Next: dreamcontext design flow create <name>`);
      else console.log(`This project already has its design system: ${chalk.bold(r.slug)}; nothing written.`);
    }));

  const flow = design.command('flow').description('Flows: one board per flow, its screens drawn in the system\'s theme');
  flow.command('create <name>')
    .description('A new flow board taking its theme from the system, as a section of a design (refused without a system)')
    .option('--design <name>', 'The design it is a section of (its folder; made when new). Without it: the project\'s one design')
    .option('--lang <en|tr>', 'Section titles', 'en')
    .option('--json', 'Machine-readable output')
    .action(run(async (name: string, opts: { lang: string; design?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const placed = designFor(root, opts.design, name);
      const r = await createFlow(root, name, { lang: opts.lang === 'tr' ? 'tr' : 'en', folder: placed.design });
      if (opts.json) { console.log(JSON.stringify({ ...r, design: placed.design }, null, 2)); return; }
      console.log(chalk.green('✓') + ` Flow ${chalk.bold(r.slug)} made in ${chalk.bold(placed.design)}${placed.why ? chalk.dim(` (${placed.why})`) : ''}; it draws in ${r.system}'s theme.`);
      console.log(chalk.dim(`  Screens: dreamcontext design master ${r.slug} <screen> --file <x.html> --level screen, then design screen ${r.slug} <screen> --group "<group>" --step 1`));
    }));

  design.command('role <board> <role>')
    .description('Give an existing board its place: system (refused when the project has one) or flow (takes the system\'s theme; a section of a design)')
    .option('--design <name>', 'A flow: the design it is a section of (a board already in a design stays there)')
    .option('--json', 'Machine-readable output')
    .action(run(async (board: string, role: string, opts: { design?: string; json?: boolean }) => {
      if (role !== 'system' && role !== 'flow') throw new WhiteboardValidationError(`role is system or flow (got '${role}')`);
      const root = ensureContextRoot();
      let placed: { design: string; why: string | null } | null = null;
      if (role === 'flow') {
        const row = listWhiteboards(root).find((b) => b.slug === board);
        const top = topFolder(row?.group ?? null);
        if (top && !opts.design) placed = { design: top, why: 'it already sits there' };
        else {
          placed = designFor(root, opts.design, row?.name ?? board, board);
          if (!top || topFolder(placed.design) !== top) await setWhiteboardGroup(root, board, placed.design, { by: 'agent', force: true });
        }
      }
      const r = await setBoardRole(root, board, role);
      if (opts.json) { console.log(JSON.stringify({ board, role, ...r, ...(placed ? { design: placed.design } : {}) }, null, 2)); return; }
      console.log(chalk.green('✓') + ` ${board} is ${role === 'system' ? 'the design system' : `a flow of ${placed!.design}`}${r.changed ? '' : ' (it already was)'}${r.themeFrom ? `; it draws in ${r.themeFrom}'s theme` : ''}.`);
    }));

  design.command('master <boardOrName> [name]')
    .description('Upsert a master from an HTML file. One name: the design system (atoms, molecules, organisms). Board + name: that flow (screens). A reusable part is refused on a flow. A capture of the real app is a picture screen: --picture')
    .option('--file <x.html>', 'The master source (an optional data-dc-master meta block: level, folder, props, variants, size, states, ux, screens, nav)')
    .option('--picture <png>', 'A picture screen (a capture of the real app): its light picture, read at the device\'s density (1170 px = 390 @3). Never with --file')
    .option('--picture-dark <png>', 'The same screen\'s dark picture, of the same pixel size')
    .option('--no-dark', 'Drop the stored dark picture')
    .option('--level <atom|molecule|organism|screen|frame>', 'Its level (overrides the meta block)')
    .option('--ux <text>', 'How it should feel when used')
    .option('--title <text>', 'Card title')
    .option('--tag <tag>', 'The section it sits in')
    .option('--lang <en|tr>', 'A new section\'s title language')
    .option('--new', 'It really is another part, though it looks like one that exists')
    .option('--device <tablet|desktop>', 'This file is the tablet or desktop layout of the screen <name> (one frame with device pills, never a second screen); written as <name>-<device>')
    .option('--shot', 'Photograph every section the master reaches')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(run(async (a: string, b: string | undefined, opts: Record<string, unknown> & { file?: string; level?: string; picture?: string; pictureDark?: string; dark?: boolean }) => {
      const root = ensureContextRoot();
      const pictured = opts.picture !== undefined || opts.pictureDark !== undefined || opts.dark === false;
      if (pictured) {
        if (opts.file !== undefined) throw new WhiteboardValidationError('a screen is a picture (--picture) or HTML (--file), never both');
        if (b === undefined) throw new WhiteboardValidationError(`a picture screen goes on a flow: dreamcontext design master <flow> ${a} --picture <file>`);
        const device = opts.device as string | undefined;
        if (device !== undefined && !(DEVICE_LAYOUTS as readonly string[]).includes(device)) throw new WhiteboardValidationError(`--device is ${DEVICE_LAYOUTS.join(' or ')} (got '${device}')`);
        const r = await writePictureScreen(root, a, b, {
          picture: opts.picture, pictureDark: opts.pictureDark, noDark: opts.dark === false,
          ...(device ? { device: device as DeviceLayout } : {}), ...(opts.title !== undefined ? { title: String(opts.title) } : {}),
        });
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        console.log(chalk.green('✓') + ` ${r.created ? 'Added' : 'Updated'} picture screen ${chalk.bold(r.master)} on ${a}: ${r.px[0]}x${r.px[1]} px @${r.density} = ${r.size[0]}x${r.size[1]}${r.uses.length ? `, ${r.uses.length} card${r.uses.length === 1 ? '' : 's'} placed` : ''}`);
        if (r.dark === 'kept') console.log(chalk.dim(`  dark kept${r.kept ? ` from v${r.kept}` : ''}: pass --picture-dark to update it, or --no-dark`));
        if (r.dark === 'removed') console.log(chalk.dim('  dark picture dropped'));
        if (r.kept) console.log(chalk.dim(`  the screen it replaced is kept as v${r.kept}: dreamcontext design version list ${a} ${r.master}`));
        if (r.outside) console.log(chalk.yellow(`  ${r.outside} link area${r.outside === 1 ? ' falls' : 's fall'} outside the new picture (kept): design links ${a}`));
        return;
      }
      if (opts.file === undefined) throw new WhiteboardValidationError('name the master\'s source: --file <x.html> (or --picture <png> for a capture of the real app)');
      const file: string = opts.file;
      const level = askedLevel(file, opts.level);
      let board: string;
      let name: string;
      if (b === undefined) {
        if (level && normalizeLevel(level) === 'screen') throw new WhiteboardValidationError(`a screen is written to a flow: dreamcontext design master <flow> ${a} --file ${file} --level screen`);
        board = requireSystem(root);
        name = a;
      } else {
        board = a;
        name = b;
      }
      const device = opts.device as string | undefined;
      if (device !== undefined) {
        // Blocker 11: a device layout of one screen, written with its `device` meta so the flow
        // shows it in the screen's own frame.
        if (b === undefined) throw new WhiteboardValidationError(`a device layout belongs to a screen of a flow: dreamcontext design master <flow> ${a} --file ${file} --device ${device}`);
        if (!(DEVICE_LAYOUTS as readonly string[]).includes(device)) throw new WhiteboardValidationError(`--device is ${DEVICE_LAYOUTS.join(' or ')} (got '${device}')`);
        const parsed = parseMasterSource(readFileSync(resolve(file), 'utf-8'));
        const size = parsed.meta.size ?? (device === 'desktop' ? [1440, 900] as [number, number] : [834, 1112] as [number, number]);
        const meta = { ...parsed.meta, level: 'screen' as const, size, device: { of: name, size: device as DeviceLayout } };
        const dir = mkdtempSync(join(tmpdir(), 'dc-device-'));
        const tmp = join(dir, `${name}-${device}.html`);
        try {
          writeFileSync(tmp, printMasterSource({ name: `${name}-${device}`, ...meta }, parsed.html));
          await whiteboardDesign(['master', board, `${name}-${device}`, '--file', tmp, '--new', ...flags(opts, [['ux', '--ux'], ['title', '--title'], ['tag', '--tag'], ['lang', '--lang'], ...SHOT_FLAGS])]);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
        return;
      }
      await whiteboardDesign(['master', board, name, ...flags(opts, [['file', '--file'], ['level', '--level'], ['ux', '--ux'], ['title', '--title'], ['tag', '--tag'], ['lang', '--lang'], ['new', '--new'], ...SHOT_FLAGS])]);
    }));

  design.command('theme <name>')
    .description('Upsert a theme of the design system from a JSON file')
    .requiredOption('--file <theme.json>', 'The theme file')
    .option('--css <shared.css>', 'The system\'s shared CSS (default theme only)')
    .option('--shot', 'Photograph what the theme reaches')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(run(async (name: string, opts: Record<string, unknown>) => {
      const board = requireSystem(ensureContextRoot());
      await whiteboardDesign(['theme', board, name, ...flags(opts, [['file', '--file'], ['css', '--css'], ...SHOT_FLAGS])]);
    }));

  design.command('token <pairs...>')
    .description('Set tokens on the design system\'s theme: key=value … (key= removes it); every flow redraws')
    .option('--theme <name>', 'The theme (default: the system\'s default theme)')
    .option('--shot', 'Photograph what the change reaches')
    .option('--out <dir>', 'Where --shot writes')
    .option('--json', 'Machine-readable output')
    .action(run(async (pairs: string[], opts: Record<string, unknown>) => {
      const board = requireSystem(ensureContextRoot());
      await whiteboardDesign(['token', board, ...pairs, ...flags(opts, [['theme', '--theme'], ...SHOT_FLAGS])]);
    }));

  design.command('folder <master> [folder]')
    .description('Put a system master in a folder of the Design tab\'s tree ("Actions", "Takvim/Sheets"); --clear takes it out')
    .option('--clear', 'No folder')
    .option('--json', 'Machine-readable output')
    .action(run(async (master: string, folder: string | undefined, opts: { clear?: boolean; json?: boolean }) => {
      const root = ensureContextRoot();
      const board = requireSystem(root);
      if (!opts.clear) {
        if (folder === undefined) throw new WhiteboardValidationError('name the folder ("Actions", "Takvim/Sheets"), or --clear');
        const p = folderProblem(folder);
        if (p) throw new WhiteboardValidationError(p);
      }
      await mutateWhiteboard(root, board, (b) => {
        const entry = boardMaster(b, master, board);
        const next: DesignMaster = { ...entry.master };
        if (opts.clear) delete next.folder;
        else next.folder = folder;
        upsertMaster(b, next, entry.html);
      });
      if (opts.json) { console.log(JSON.stringify({ master, folder: opts.clear ? null : folder }, null, 2)); return; }
      console.log(chalk.green('✓') + ` ${master} ${opts.clear ? 'has no folder now' : `is in ${folder}`}`);
    }));

  design.command('screen <flow> <master>')
    .description('Place a screen in its flow: its group and its step (a variant of a screen master is its own screen: --variant)')
    .option('--variant <v>', 'The variant this screen is (default: the master itself)')
    .option('--group <name>', 'The group it sits in (Other when none)')
    .option('--step <n>', `Its order in the group (0-${MAX_STEP})`)
    .option('--title <text>', `Its plain title, shown on its tile, crumbs and page (1-${MAX_SCREEN_TITLE} characters; "" clears it)`)
    .option('--json', 'Machine-readable output')
    .action(run(async (flowSlug: string, master: string, opts: { variant?: string; group?: string; step?: string; title?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const title = opts.title === undefined ? undefined : cleanScreenTitle(opts.title);
      if (title !== undefined && title.length > MAX_SCREEN_TITLE) throw new WhiteboardValidationError(`--title is at most ${MAX_SCREEN_TITLE} characters`);
      const step = opts.step === undefined ? undefined : Number(opts.step);
      if (step !== undefined && (!Number.isInteger(step) || step < 0 || step > MAX_STEP)) throw new WhiteboardValidationError(`--step is a whole number 0-${MAX_STEP}`);
      if (opts.group !== undefined && (!opts.group.trim() || opts.group.length > MAX_GROUP_NAME)) throw new WhiteboardValidationError(`--group is 1-${MAX_GROUP_NAME} characters`);
      const key = opts.variant ?? '*';
      await mutateWhiteboard(root, flowSlug, (b) => {
        const entry = boardMaster(b, master, flowSlug);
        if (opts.variant !== undefined && !(entry.master.variants && Object.prototype.hasOwnProperty.call(entry.master.variants, opts.variant))) {
          throw new WhiteboardValidationError(`'${master}' has no variant '${opts.variant}' (variants: ${Object.keys(entry.master.variants ?? {}).join(', ') || 'none'})`);
        }
        const screens = { ...(entry.master.screens ?? {}) };
        const cur = { ...(screens[key] ?? {}) };
        if (opts.group !== undefined) cur.group = opts.group.trim();
        if (step !== undefined) cur.step = step;
        if (title !== undefined) { if (title) cur.title = title; else delete cur.title; }
        screens[key] = cur;
        upsertMaster(b, { ...entry.master, screens }, entry.html);
      });
      if (opts.json) { console.log(JSON.stringify({ flow: flowSlug, master, variant: opts.variant ?? null, group: opts.group ?? null, step: step ?? null, ...(title !== undefined ? { title: title || null } : {}) }, null, 2)); return; }
      console.log(chalk.green('✓') + ` ${master}${opts.variant ? `:${opts.variant}` : ''} on ${flowSlug}: ${opts.group ?? OTHER_GROUP}${step !== undefined ? ` · step ${step}` : ''}`);
    }));

  design.command('links [flow]')
    .description('Every screen\'s prototype links (data-go) and where each leads, broken ones first; a picture screen\'s link areas by number and box (design link rm --area <n>)')
    .option('--json', 'Machine-readable output')
    .action(run((flowSlug: string | undefined, opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const s = designState(root);
      const flows = flowSlug ? s.flows.filter((f) => f.slug === flowSlug) : s.flows;
      if (flowSlug && !flows.length) throw new WhiteboardValidationError(`no flow '${flowSlug}' (design status lists them)`);
      const rows = flows.flatMap((f) => f.groups.flatMap((g) => g.screens.flatMap((sc) => sc.links.map((l) => ({ flow: f.slug, screen: sc.key, go: l.go, target: l.target, broken: l.broken })))));
      // A picture screen's areas, numbered as design link rm takes them (two areas to one target stay two rows).
      const areas: { flow: string; screen: string; areas: AreaRow[] }[] = [];
      for (const f of flows) {
        let masters;
        try { masters = designOf(readWhiteboard(root, f.slug).board).masters; } catch { continue; }
        for (const [name, e] of masters) if (e.master.picture?.areas?.length) areas.push({ flow: f.slug, screen: name, areas: areaRows(e.master.picture) });
      }
      // One shape: an array of rows; a picture area's row carries its number, box and outside flag.
      if (opts.json) { console.log(JSON.stringify([...rows, ...areas.flatMap((a) => a.areas.map((r) => ({ flow: a.flow, screen: a.screen, area: r.n, box: r.box, go: r.go, outside: r.outside })))], null, 2)); return; }
      for (const a of areas) {
        console.log(chalk.bold(`${a.flow}/${a.screen}`) + chalk.dim(' link areas (picture px):'));
        for (const r of a.areas) console.log(`  ${r.outside ? chalk.yellow('!') : ' '} ${areaLabel(r)}${r.outside ? chalk.yellow('  outside the picture') : ''}`);
      }
      if (!rows.length && areas.length) return;
      if (!rows.length) { console.log('No links yet. A screen links with data-go="<screen>", "<screen>:<variant>", "<flow>/<screen>" or "back".'); return; }
      for (const r of [...rows].sort((a, b) => +b.broken - +a.broken)) {
        const to = r.target === 'back' ? 'back' : r.target ? `${r.target.flow === r.flow ? '' : `${r.target.flow}/`}${r.target.key}` : chalk.red('broken');
        console.log(`${r.broken ? chalk.red('✗') : chalk.green('→')} ${r.flow}/${r.screen}  ${chalk.dim(r.go)}  ${to}`);
      }
    }));

  design.command('repair')
    .description('Give every design board (kind: design) that lost or never had its place (system or flow) that place in writing, as the Design tab already reads it; only adds the key, never deletes')
    .option('--dry', 'Only say what it would write')
    .option('--json', 'Machine-readable output')
    .action(run(async (opts: { dry?: boolean; json?: boolean }) => {
      const r = await repairDesignRoles(ensureContextRoot(), { dry: !!opts.dry });
      if (opts.json) { console.log(JSON.stringify({ dry: !!opts.dry, boards: r }, null, 2)); return; }
      if (!r.length) { console.log('Every design board already has its place; nothing written.'); return; }
      for (const b of r) console.log(`${opts.dry ? chalk.dim('would mark') : chalk.green('✓')} ${b.slug} ${b.role === 'system' ? 'the design system' : 'a flow'}`);
    }));

  const version = design.command('version').description('A screen\'s numbered versions: every write keeps the screen it replaces');
  version.command('list <flow> <screen>')
    .description('The kept versions of one screen, oldest first (the current one is the card on the board)')
    .option('--json', 'Machine-readable output')
    .action(run((flowSlug: string, screen: string, opts: { json?: boolean }) => {
      const all = listScreenVersions(ensureContextRoot(), flowSlug, screen);
      if (opts.json) { console.log(JSON.stringify(all.map((v) => ({ n: v.n, at: v.at, bytes: v.html.length, ...(v.restoredTo ? { restoredTo: v.restoredTo } : {}) })), null, 2)); return; }
      if (!all.length) { console.log(`${screen} on ${flowSlug} has no earlier version yet; the next write keeps the current one as v1.`); return; }
      for (const v of all) console.log(`v${v.n}  ${chalk.dim(v.at)}  ${v.html.length} bytes${v.restoredTo ? chalk.dim(`  (kept when v${v.restoredTo} was restored)`) : ''}`);
      console.log(chalk.dim(`Restore one: dreamcontext design version restore ${flowSlug} ${screen} <n>`));
    }));
  version.command('restore <flow> <screen> <n>')
    .description('Bring a kept version back as the current screen; the current one is kept first, so a restore is undoable')
    .option('--json', 'Machine-readable output')
    .action(run(async (flowSlug: string, screen: string, nRaw: string, opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const n = Number(String(nRaw).replace(/^v/i, ''));
      if (!Number.isInteger(n) || n < 1) throw new WhiteboardValidationError(`<n> is a version number (got '${nRaw}')`);
      const v = screenVersion(root, flowSlug, screen, n);
      let kept: number | null = null;
      await mutateWhiteboard(root, flowSlug, (b) => {
        const cur = boardMaster(b, screen, flowSlug).master;
        let master: DesignMaster = { ...v.master, name: screen };
        let html = v.html;
        // C3 studio-yapi: a picture screen's restore brings its pictures back and keeps its links
        // (areas) and nav mark as they are now.
        if (master.picture && master.size) {
          const picture = { ...master.picture };
          if (cur.picture?.areas?.length) picture.areas = cur.picture.areas; else delete picture.areas;
          master = { ...master, picture, ...(cur.nav !== undefined ? { nav: cur.nav } : {}) };
          html = pictureHtml(picture, master.size!, master.screens?.['*']?.title ?? screen);
        } else if (cur.nav !== undefined) master = { ...master, nav: cur.nav };
        kept = keepBeforeUpsert(root, flowSlug, b, { master, html }, { restoredTo: n });
        upsertMaster(b, master, html);
        if (master.picture && master.size) fitUsesToSize(b, screen, master.size);
      });
      if (opts.json) { console.log(JSON.stringify({ flow: flowSlug, screen, restored: n, kept }, null, 2)); return; }
      console.log(chalk.green('✓') + ` ${screen} on ${flowSlug} is v${n} again${kept ? `; the one it replaced is kept as v${kept}` : ' (it already was)'}`);
    }));

  const devices = design.command('device').description('A screen\'s device layouts in one frame (blocker 11)');
  devices.command('fold <flow>')
    .description('Make every separate desktop or tablet master (ekran-d-x, ekran-t-x) the device layout of its phone twin (ekran-p-x) by name; only adds a device mark, keeps every card and a version; unfold undoes it')
    .option('--dry', 'Only say what it would fold')
    .option('--json', 'Machine-readable output')
    .action(run(async (flowSlug: string, opts: { dry?: boolean; json?: boolean }) => {
      const root = ensureContextRoot();
      let plan: ReturnType<typeof foldPlan> = [];
      if (opts.dry) plan = foldPlan(readWhiteboardBoard(root, flowSlug));
      else {
        await mutateWhiteboard(root, flowSlug, (b) => {
          plan = foldPlan(b);
          for (const f of plan) {
            const entry = boardMaster(b, f.master, flowSlug);
            const next: DesignMaster = { ...entry.master, device: { of: f.of, size: f.size } };
            keepBeforeUpsert(root, flowSlug, b, { master: next, html: entry.html });
            upsertMaster(b, next, entry.html);
          }
        });
      }
      if (opts.json) { console.log(JSON.stringify({ flow: flowSlug, dry: !!opts.dry, folded: plan }, null, 2)); return; }
      if (!plan.length) { console.log(`No separate device masters with a phone twin on ${flowSlug}.`); return; }
      for (const f of plan) console.log(`${opts.dry ? chalk.dim('would fold') : chalk.green('✓')} ${f.master} -> ${f.size} of ${f.of}`);
    }));
  devices.command('unfold <flow> <master>')
    .description('Make a device layout a screen of its own again (undo fold)')
    .action(run(async (flowSlug: string, master: string) => {
      const root = ensureContextRoot();
      await mutateWhiteboard(root, flowSlug, (b) => {
        const entry = boardMaster(b, master, flowSlug);
        if (!entry.master.device) throw new WhiteboardValidationError(`'${master}' is not a device layout`);
        const next: DesignMaster = { ...entry.master };
        delete next.device;
        keepBeforeUpsert(root, flowSlug, b, { master: next, html: entry.html });
        upsertMaster(b, next, entry.html);
      });
      console.log(chalk.green('✓') + ` ${master} is a screen of its own again`);
    }));

  const link = design.command('link').description('Prototype links on a screen (data-go); `design links` lists them');
  link.command('add <board> <master> <selectorOrTarget> [target]')
    .description('Make an element lead to a screen, checked first (a target that is no screen is refused). On a flow screen: <flow> <screen> <selector> <target>; on a picture screen: <flow> <screen> <target> --area x,y,w,h; on a design system part (every screen using it follows): <system> <part> <selector> <flow>/<screen>, --variant <role> for a part whose roles lead to different pages. Selector #id, .class, tag, [attr=value] or text=<its text>; target <screen>, <screen>:<variant>, <flow>/<screen> or back')
    .option('--area <x,y,w,h>', 'A box of a picture screen, in the picture\'s own pixels')
    .option('--layout <desktop|tablet>', 'The area is on the screen\'s desktop or tablet layout')
    .option('--variant <v>', 'On a part with variants: the variant (role) this target is for; default = the part\'s own')
    .option('--item <name>', 'On a part link with --variant: the item\'s name (default: the selector\'s text)')
    .option('--old', 'The target sits in an old section (Eski) on purpose: the item only shows in the old layout')
    .option('--nth <n>', 'Which one, when the selector matches several (1-based)')
    .option('--json', 'Machine-readable output')
    .action(run(async (board: string, master: string, third: string, fourth: string | undefined, opts: { area?: string; layout?: string; variant?: string; item?: string; old?: boolean; nth?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const nth = opts.nth === undefined ? undefined : Number(opts.nth);
      if (opts.layout !== undefined && opts.layout !== 'desktop' && opts.layout !== 'tablet') throw new WhiteboardValidationError(`--layout is desktop or tablet (got '${opts.layout}')`);
      const layout = opts.layout as 'desktop' | 'tablet' | undefined;
      const sys = systemBoard(root);
      let r;
      if (opts.area !== undefined) {
        if (fourth !== undefined) throw new WhiteboardValidationError('--area and a selector cannot go together: design link add <flow> <screen> <target> --area x,y,w,h');
        r = await linkArea(root, board, master, parseArea(opts.area), third, { layout, old: !!opts.old });
      } else {
        if (fourth === undefined) throw new WhiteboardValidationError('name the element and the target: design link add <flow> <screen> <selector> <target> (or <target> --area x,y,w,h on a picture screen)');
        if (board === sys || board === 'system') r = await linkPart(root, master, third, fourth, { variant: opts.variant, item: opts.item, nth, old: !!opts.old });
        else {
          if (opts.variant !== undefined) throw new WhiteboardValidationError('--variant is for a design system part; a flow screen links its own element');
          r = await linkScreen(root, board, master, third, fourth, { nth, old: !!opts.old });
        }
      }
      if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
      const what = r.area !== undefined ? `area ${r.area}` : `<${r.element}>`;
      console.log(chalk.green('✓') + ` ${what} on ${r.board}/${r.master}${r.variant ? ` (${r.variant})` : ''} now leads to ${r.target}${r.replaced && !r.replaced.startsWith('{{') ? chalk.dim(` (was ${r.replaced})`) : ''}${r.kept ? chalk.dim(`; the screen before is kept as v${r.kept}`) : ''}`);
    }));
  link.command('rm <flow> <screen>')
    .description('Remove a link area of a picture screen (its number, as design links lists them)')
    .requiredOption('--area <n>', 'The area\'s number (1-based)')
    .option('--layout <desktop|tablet>', 'The area is on the screen\'s desktop or tablet layout')
    .action(run(async (flowSlug: string, screen: string, opts: { area: string; layout?: string }) => {
      if (opts.layout !== undefined && opts.layout !== 'desktop' && opts.layout !== 'tablet') throw new WhiteboardValidationError(`--layout is desktop or tablet (got '${opts.layout}')`);
      const r = await unlinkArea(ensureContextRoot(), flowSlug, screen, Number(opts.area), { layout: opts.layout as 'desktop' | 'tablet' | undefined });
      const box = `${r.removed.x},${r.removed.y},${r.removed.w},${r.removed.h}`;
      console.log(chalk.green('✓') + ` area ${opts.area} (${box} → ${r.removed.go}) removed from ${flowSlug}/${screen}; the areas after it move up one number`);
      console.log(chalk.dim(`  undo: dreamcontext design link add ${flowSlug} ${screen} ${r.removed.go} --area ${box}${opts.layout ? ` --layout ${opts.layout}` : ''}`));
    }));

  design.command('nav <part>')
    .description('Mark a design system part as navigation (tab bar, side menu, in-page tabs, back header): design status reports it while it leads nowhere; --clear unmarks it')
    .option('--clear', 'Not a navigation part')
    .action(run(async (part: string, opts: { clear?: boolean }) => {
      const root = ensureContextRoot();
      const board = requireSystem(root);
      await mutateWhiteboard(root, board, (b) => {
        const entry = boardMaster(b, part, board);
        const next: DesignMaster = { ...entry.master };
        if (opts.clear) delete next.nav; else next.nav = true;
        upsertMaster(b, next, entry.html);
      });
      console.log(chalk.green('✓') + ` ${part} ${opts.clear ? 'is not a navigation part' : 'is a navigation part: it must lead somewhere (design status)'}`);
    }));

  // Unknown verb: point at the board-level verbs that stay under `whiteboard design`.
  design.on('command:*', (words: string[]) => {
    error(`unknown design verb '${words[0]}'. Board-level verbs (use, list, show, merge, relink, fit…) are under \`dreamcontext whiteboard design\`.`);
    process.exitCode = 1;
  });
}

function boardMaster(b: Parameters<typeof upsertMaster>[0], name: string, slug: string): { master: DesignMaster; html: string } {
  const e = designOf(b).masters.get(name);
  if (!e) throw new WhiteboardValidationError(`no master '${name}' on ${slug} (dreamcontext whiteboard design list ${slug})`);
  return { master: e.master, html: e.html };
}

function readWhiteboardBoard(root: string, slug: string): Parameters<typeof upsertMaster>[0] {
  return readWhiteboard(root, slug).board;
}

/**
 * D7 studio-yapi: the design a flow is a section of: `--design`, else the project's one design
 * (said in the output); several: refused, naming them and the flag; none yet: a new design named
 * after the flow (`first`), as Studio already showed a lone flow, so the next flow joins it.
 */
function designFor(root: string, asked: string | undefined, first: string, skip?: string): { design: string; why: string | null } {
  if (asked !== undefined) {
    const t = asked.trim();
    if (!t) throw new WhiteboardValidationError('--design names a design ("Dreamcontext PWA")');
    return { design: t, why: null };
  }
  const names = [...new Set(designsOf(designState(root).flows.filter((f) => f.slug !== skip)).map((d) => d.folder).filter((f): f is string => !!f))];
  if (names.length === 1) return { design: names[0]!, why: "the project's one design" };
  if (!names.length) {
    const t = first.trim().replace(/\//g, '-');
    if (!t) throw new WhiteboardValidationError('this project has no design yet: name it with --design "<Design>"');
    return { design: t, why: 'the project\'s first design; another one: --design "<Design>"' };
  }
  throw new WhiteboardValidationError(`this project has ${names.length} designs (${names.join(', ')}): say which one with --design "<Design>"`);
}
