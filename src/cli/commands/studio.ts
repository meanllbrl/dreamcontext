/**
 * `dreamcontext studio …` (plan studio-video): the agent's side of Studio. Images and videos are
 * assets (boards with `design-role: asset`); every version is numbered, never written over, and
 * indexed in the brain's picture store (`media find` searches them, `--kind image|video`).
 *
 *   studio add <name> --kind image|video [--repo r --dir d --composition id] [--import file] [--tags]
 *   studio list | show <asset> | set <asset> …
 *   studio render <video> [--export] [--wait] [--poster <seconds>]
 *   studio version add <asset> <file> [--from <n>] [--comment <id,...>] | version current <asset> <n>
 *   studio comments [--all]            open comments across every asset, with second, version, region
 *   studio layer set <video> <layer> <field> <value>
 *   studio folder add|rm <asset> <folder> | folder list
 *   studio skills list | add <name> --for image|video|audio|all
 *
 * Studio has no generator of its own (owner, 9 Dec): the agent makes an image or a video with the
 * owner's skills after his "yap" in chat and files it here as an asset or a new version.
 */
import type { Command } from 'commander';
import { lstatSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import chalk from 'chalk';
import { ensureContextRoot } from '../../lib/context-path.js';
import { error } from '../../lib/format.js';
import { captionAllowed } from '../../lib/media/caption.js';
import { assetBoards, cleanTags, createAssetBoard, isProblem, patchStudio, readAsset, resolveAssetHome, sniffMedia, type StudioKind } from '../../lib/studio/asset.js';
import { addVersion, listVersions } from '../../lib/studio/versions.js';
import { indexVersion } from '../../lib/studio/index.js';
import { assetState } from '../../lib/studio/state.js';
import { readJob, runRenderWorker, startRender } from '../../lib/studio/render.js';
import { addStudioSkill, ownerSkills, SHIPPED_STUDIO_SKILLS, SKILL_KINDS, SKILL_NAME_RE, type SkillKind } from '../../lib/studio/skills.js';
import { currentOf } from '../../lib/studio/state.js';
import { layerState, writeLayerField } from '../../lib/studio/layers.js';
import { fmtTime } from '../../lib/studio/ask.js';
import { cleanFolders } from '../../lib/studio/asset.js';
import { suggestFolder } from '../../lib/studio/family.js';
import { MOVED_TO_RE, movedAssets, movedRefusal, movedScreen } from '../../lib/studio/moved.js';
import { designState } from '../../lib/whiteboards/design-state.js';
import { commentState, type CommentState } from '../../lib/studio/comment-state.js';
import { listComments } from '../../lib/whiteboards/comments.js';
import { resolveRecallMode } from './sleep.js';

function run<A extends unknown[]>(fn: (...args: A) => Promise<void> | void): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (err) {
      error((err as Error).message);
      process.exitCode = 1;
    }
  };
}

const absFromCwd = (p: string): string => (isAbsolute(p) ? p : resolve(process.cwd(), p));
const captionOk = (root: string): boolean => { try { return captionAllowed(resolveRecallMode(root)); } catch { return false; } };

/** An imported file: a plain file (no symlink) whose bytes are what the asset holds. */
function checkImport(file: string, kind: StudioKind): string {
  const abs = absFromCwd(file);
  let st;
  try { st = lstatSync(abs); } catch { throw new Error(`no such file: ${file}`); }
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`refused: ${file} is not a plain file (a symlink or a folder)`);
  if (sniffMedia(abs) !== kind) throw new Error(`refused: ${file} is not ${kind === 'image' ? 'an image (png, jpg, gif, webp)' : 'an mp4 video'} by its bytes`);
  return abs;
}

function homeOrThrow(root: string, slug: string) {
  const row = readAsset(root, slug);
  if (!row) throw new Error(`no Studio asset '${slug}' (dreamcontext studio list)`);
  if (isProblem(row.asset)) throw new Error(`${row.asset.problem}. Fix: ${row.asset.fix}`);
  const home = resolveAssetHome(root, slug, row.asset);
  if (isProblem(home)) throw new Error(`${home.problem}. Fix: ${home.fix}`);
  return { row, asset: row.asset, home };
}

/** C7 studio-yapi: a write to a moved asset is refused with the command that writes its screen. */
function refuseMoved(root: string, slug: string): void {
  const row = readAsset(root, slug);
  if (!row || isProblem(row.asset) || !row.asset.movedTo) return;
  const why = movedRefusal(root, slug, row.asset);
  if (why) throw new Error(why);
}

/** D8 studio-yapi: the folder a new asset with no folder and no family goes in. */
export function defaultFolderOf(kind: StudioKind): string {
  return kind === 'video' ? 'Videos' : 'Images';
}

async function importVersion(root: string, slug: string, file: string, meta: { from: 'import' | 'add'; prompt?: string; tags?: string[]; comments?: string[]; editedFrom?: number }): Promise<string> {
  const { row, asset, home } = homeOrThrow(root, slug);
  const abs = checkImport(file, asset.kind);
  if (meta.editedFrom !== undefined && !listVersions(home).some((x) => x.n === meta.editedFrom)) throw new Error(`studio:${slug} has no ${home.prefix}${meta.editedFrom} to edit from`);
  const v = await addVersion(home, abs, { from: meta.from, by: 'agent', ...(meta.prompt ? { prompt: meta.prompt } : {}), ...(meta.comments?.length ? { comment: meta.comments[0], comments: meta.comments } : {}), ...(meta.editedFrom ? { editedFrom: meta.editedFrom } : {}) });
  // The new version is what he sees next: a pinned older current gives way to it.
  if (asset.current) await patchStudio(root, slug, { current: null });
  const tags = meta.tags?.length ? meta.tags : asset.tags;
  const ix = indexVersion(root, { slug, title: row.name, asset, home, version: v, prompt: meta.prompt, tags, captionAllowed: captionOk(root) });
  if (ix.size) await patchStudio(root, slug, { size: ix.size });
  return `${asset.kind === 'video' ? 'r' : 'v'}${v.n}`;
}

interface CommentRow { asset: string; kind: string; id: string; n: number; author: string; at: string; text: string; t: number | null; version: number | null; region: { x: number; y: number; w: number; h: number } | null; resolved: boolean; state: CommentState['state']; settledBy: number | null }

/** `studio:intro r3 at 0:04.000 box 120×40 at (10, 20)`: where a comment sits, in one line. */
function placeOf(c: CommentRow): string {
  const p = [`studio:${c.asset}`];
  if (c.version) p.push(`${c.kind === 'video' ? 'r' : 'v'}${c.version}`);
  if (c.t !== null) p.push(`at ${fmtTime(c.t)}`);
  if (c.region) p.push(`box ${Math.round(c.region.w)}×${Math.round(c.region.h)} at (${Math.round(c.region.x)}, ${Math.round(c.region.y)})`);
  return p.join(' ');
}

export function registerStudioCommand(program: Command): void {
  const studio = program.command('studio').description('Studio: images and videos with numbered versions, comments by place and second, indexed in the brain (search: media find)');

  studio.command('add <name>')
    .description('Register an image or a video as a Studio asset (and its first version with --import)')
    .requiredOption('--kind <kind>', 'image | video')
    .option('--repo <name>', 'A video\'s Remotion project: a linked repo\'s name, or ~remotion')
    .option('--dir <folder>', 'The project folder inside the repo (relative)')
    .option('--composition <id>', 'The Remotion composition id')
    .option('--entry <file>', 'The Remotion entry file (relative to the project)', undefined)
    .option('--timeline <file>', 'The layer map (timeline.json, relative to the project)')
    .option('--import <file>', 'The first version: an image, or a rendered mp4')
    .option('--tags <list>', 'What it shows, comma separated (helps search)')
    .option('--description <text>', 'One line about it')
    .option('--folder <name>', 'The folder it is filed in (default: the folder its family already sits in, e.g. "Reklam PR1" for "Reklam PR1 · BA kurgusu")')
    .option('--json', 'Emit JSON')
    .action(run(async (name: string, opts: { kind: string; repo?: string; dir?: string; composition?: string; entry?: string; timeline?: string; import?: string; tags?: string; description?: string; folder?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      if (opts.kind !== 'image' && opts.kind !== 'video') throw new Error('--kind is image or video');
      if (opts.repo && !opts.composition) throw new Error('a video in a project needs --composition <id>');
      if (opts.import) checkImport(opts.import, opts.kind);
      const tags = cleanTags(opts.tags ?? '');
      if (opts.folder !== undefined && !cleanFolders([opts.folder]).length) throw new Error('a folder name is 1-60 letters, digits, spaces, dots, dashes or apostrophes');
      // Filed on arrival (owner, 2026-12-09): a named folder, else the one its family sits in.
      // D8 studio-yapi: never on Home loose: no folder and no family = the kind's default folder.
      const moved = movedAssets(root);
      const suggested = opts.folder !== undefined
        ? cleanFolders([opts.folder])[0]
        : suggestFolder(name, assetBoards(root).filter((r) => !moved.has(r.slug)).map((r) => ({ title: r.name, folders: isProblem(r.asset) ? [] : r.asset.folders ?? [] })));
      const defaulted = !suggested;
      const folder = suggested ?? defaultFolderOf(opts.kind);
      const slug = await createAssetBoard(root, { name, kind: opts.kind, repo: opts.repo, dir: opts.dir, composition: opts.composition, entry: opts.entry, timeline: opts.timeline, tags, description: opts.description });
      if (folder) await patchStudio(root, slug, { folders: [folder] });
      const row = readAsset(root, slug)!;
      let version: string | null = null;
      let problem: string | null = null;
      if (!isProblem(row.asset)) {
        const home = resolveAssetHome(root, slug, row.asset);
        // The file is never dropped in silence: the line names the command that adds it after the fix.
        if (isProblem(home)) problem = `${home.problem}. Fix: ${home.fix}${opts.import ? `. ${opts.import} was not added; after the fix: dreamcontext studio version add ${slug} <file>` : ''}`;
        else if (opts.import) version = await importVersion(root, slug, opts.import, { from: 'import', tags });
      }
      if (opts.json) { console.log(JSON.stringify({ slug, kind: opts.kind, version, problem, folder: folder ?? null }, null, 2)); return; }
      console.log(`${chalk.green('✓')} studio:${slug} (${opts.kind})${version ? ` ${version}` : ''} is in the Library${folder ? `, in folder "${folder}"` : ''}`);
      if (defaulted) console.log(`  filed in "${folder}" (no family folder): name its own with --folder "<folder>" or dreamcontext studio folder add ${slug} "<folder>"`);
      if (problem) console.log(chalk.yellow(`  ${problem}`));
      else if (!version) console.log(opts.kind === 'video' && opts.repo ? `  render it: dreamcontext studio render ${slug}` : `  add a version: dreamcontext studio version add ${slug} <file>`);
    }));

  studio.command('list')
    .description('Every Studio asset with its newest version')
    .option('--json', 'Emit JSON')
    .action(run((opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const rows = assetBoards(root).map((r) => {
        if (isProblem(r.asset)) return { slug: r.slug, name: r.name, kind: null, version: null, problem: r.asset.problem };
        const home = resolveAssetHome(root, r.slug, r.asset);
        if (isProblem(home)) return { slug: r.slug, name: r.name, kind: r.asset.kind, version: null, problem: home.problem };
        const vs = listVersions(home);
        const last = vs[vs.length - 1];
        return { slug: r.slug, name: r.name, kind: r.asset.kind, version: last ? `${home.prefix}${last.n}` : null, problem: null };
      });
      if (opts.json) { console.log(JSON.stringify(rows, null, 2)); return; }
      if (rows.length === 0) { console.log('No Studio asset yet: dreamcontext studio add <name> --kind image|video'); return; }
      for (const r of rows) console.log(`studio:${r.slug}  ${r.kind ?? '?'}  ${r.version ?? '-'}  ${r.name}${r.problem ? chalk.yellow(`  (${r.problem})`) : ''}`);
    }));

  studio.command('show <asset>')
    .description('One asset: where it lives, its versions, its render job')
    .option('--json', 'Emit JSON')
    .action(run((slug: string, opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const s = assetState(root, slug);
      if (!s) throw new Error(`no Studio asset '${slug}'`);
      if (opts.json) { console.log(JSON.stringify(s, null, 2)); return; }
      console.log(`studio:${s.slug}  ${s.kind}  ${s.title}`);
      if (s.view !== 'ready') console.log(`  ${s.copy.title}${s.copy.body ? `: ${s.copy.body}` : ''}`);
      if (s.project) console.log(`  project: ${s.project.path} (composition ${s.project.composition})`);
      const pre = s.kind === 'video' ? 'r' : 'v';
      for (const v of s.versions) console.log(`  ${pre}${v.n}${v.n === s.current ? ' (current)' : ''}  ${v.at}  ${v.from ?? ''}${v.editedFrom ? ` edited from ${pre}${v.editedFrom}` : ''}${v.prompt ? `  "${v.prompt.slice(0, 60)}"` : ''}`);
      if (!isProblem(s.asset) && s.asset.folders?.length) console.log(`  folders: ${s.asset.folders.join(', ')}`);
      if (s.openComments) console.log(`  ${s.openComments} open comment(s): dreamcontext studio comments`);
    }));

  studio.command('set <asset>')
    .description('Change where an asset lives (checked whole before it is written)')
    .option('--repo <name>', 'A linked repo\'s name, or ~remotion')
    .option('--dir <folder>', 'The project folder inside the repo')
    .option('--composition <id>', 'The Remotion composition id')
    .option('--entry <file>', 'The Remotion entry file')
    .option('--timeline <file>', 'The layer map (timeline.json)')
    .option('--home <home>', 'local | repo')
    .option('--tags <list>', 'What it shows, comma separated')
    .option('--moved-to <flow/screen>', 'This image is a product screen that moved into its design (its screen is checked); "" clears it')
    .action(run(async (slug: string, opts: { repo?: string; dir?: string; composition?: string; entry?: string; timeline?: string; home?: string; tags?: string; movedTo?: string }) => {
      const root = ensureContextRoot();
      if (opts.movedTo !== undefined) {
        const others = [opts.repo, opts.dir, opts.composition, opts.entry, opts.timeline, opts.home, opts.tags].some((v) => v !== undefined);
        if (others) throw new Error('--moved-to goes alone');
        const to = opts.movedTo.trim();
        if (to) {
          if (!MOVED_TO_RE.test(to)) throw new Error(`--moved-to is <flow>/<screen> (got '${to}')`);
          if (!movedScreen(designState(root), to)) throw new Error(`${to} is not a screen (design links / design status list the screens); write the screen first`);
        }
        await patchStudio(root, slug, { movedTo: to || null });
        console.log(`${chalk.green('✓')} studio:${slug} ${to ? `moved to ${to}: hidden from Home and the Library, opening it opens the screen` : 'is not moved any more'}`);
        return;
      }
      refuseMoved(root, slug);
      const patch: Record<string, unknown> = opts.home === 'local'
        ? { home: 'local', repo: null, dir: null, composition: null, entry: null, timeline: null }
        : { repo: opts.repo, dir: opts.dir, composition: opts.composition, entry: opts.entry, timeline: opts.timeline, ...(opts.repo || opts.home === 'repo' ? { home: 'repo' } : {}) };
      if (opts.tags !== undefined) patch.tags = cleanTags(opts.tags);
      await patchStudio(root, slug, patch);
      console.log(`${chalk.green('✓')} studio:${slug} updated`);
    }));

  studio.command('render <video>')
    .description('Render a new numbered version in the background (half-scale preview; --export full quality)')
    .option('--export', 'Full quality instead of the half-scale preview')
    .option('--wait', 'Wait for it to finish')
    .option('--poster <seconds>', 'The second the poster and Library thumbnail are taken at')
    .action(run(async (slug: string, opts: { export?: boolean; wait?: boolean; poster?: string }) => {
      const root = ensureContextRoot();
      refuseMoved(root, slug);
      if (opts.poster !== undefined) {
        const s = Number(opts.poster);
        if (!Number.isFinite(s) || s < 0) throw new Error('--poster is a second, e.g. 2.5');
        await patchStudio(root, slug, { posterMs: Math.round(s * 1000) });
      }
      const job = await startRender(root, slug, opts.export ? 'export' : 'preview', 'agent');
      console.log(`${chalk.green('✓')} rendering r${job.n} (${job.kind}); Studio shows its progress`);
      if (!opts.wait) return;
      const { home } = homeOrThrow(root, slug);
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000));
        const j = readJob(home);
        if (!j || j.state === 'done') { console.log(`${chalk.green('✓')} r${job.n} is ready`); return; }
        if (j.n !== job.n) { console.log(`${chalk.green('✓')} r${job.n} is ready`); return; }
        if (j.state === 'failed') throw new Error(`render r${job.n} failed: ${j.error ?? 'unknown'}`);
      }
    }));

  const version = studio.command('version').description('Numbered versions (never written over, never deleted)');
  version.command('add <asset> <file>')
    .description('Add a file as the asset\'s next version and index it')
    .option('--prompt <text>', 'The prompt it was made with')
    .option('--tags <list>', 'What it shows, comma separated')
    .option('--comment <ids>', 'The comments it answers (comma-separated ids); every other comment stays open')
    .option('--from <n>', 'The version it edits (default: the current one); recorded as "edited from vN"')
    .action(run(async (slug: string, file: string, opts: { prompt?: string; tags?: string; comment?: string; from?: string }) => {
      const root = ensureContextRoot();
      refuseMoved(root, slug);
      const { asset, home } = homeOrThrow(root, slug);
      let editedFrom: number | undefined;
      if (opts.from !== undefined) {
        const n = Number(String(opts.from).replace(/^[vr]/i, ''));
        if (!Number.isInteger(n) || n < 1) throw new Error('--from is a version number, e.g. 2');
        editedFrom = n;
      } else {
        editedFrom = currentOf(asset, listVersions(home).map((x) => x.n)) ?? undefined;
      }
      const comments = [...new Set((opts.comment ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
      const known = listComments(root, slug);
      const missing = comments.filter((id) => !known.some((c) => c.id === id));
      if (missing.length) throw new Error(`studio:${slug} has no comment ${missing.join(', ')} (dreamcontext studio comments lists them)`);
      const v = await importVersion(root, slug, file, { from: 'add', prompt: opts.prompt, tags: opts.tags ? cleanTags(opts.tags) : undefined, comments, editedFrom });
      console.log(`${chalk.green('✓')} studio:${slug} ${v}${editedFrom ? ` (edited from ${home.prefix}${editedFrom})` : ''}`);
      const asks = new Set(known.filter((c) => comments.includes(c.id) && commentState(c, []).state === 'waiting').map((c) => c.id));
      for (const id of asks) console.log(`  ${id} still waits for the owner's answer: leave it open. He answered in chat: dreamcontext whiteboard comments reply ${slug} ${id} "<his answer>" --owner-answered`);
      for (const id of comments.filter((x) => !asks.has(x))) console.log(`  reply and close it: dreamcontext whiteboard comments reply ${slug} ${id} "${v}'de çözüldü: <what changed>" && dreamcontext whiteboard comments resolve ${slug} ${id}`);
      const rest = known.filter((c) => !c.resolvedAt && !comments.includes(c.id)).length;
      if (rest) console.log(`  ${rest} comment(s) this version does not name stay open: dreamcontext studio comments`);
    }));
  version.command('current <asset> <n>')
    .description('Make a version the current one (what Studio shows first); a newer version added later takes over')
    .action(run(async (slug: string, raw: string) => {
      const root = ensureContextRoot();
      refuseMoved(root, slug);
      const { home } = homeOrThrow(root, slug);
      const n = Number(String(raw).replace(/^[vr]/i, ''));
      const vs = listVersions(home);
      if (!Number.isInteger(n) || !vs.some((x) => x.n === n)) throw new Error(`studio:${slug} has no ${home.prefix}${raw} (it has ${vs.map((x) => `${home.prefix}${x.n}`).join(', ') || 'none'})`);
      const last = vs[vs.length - 1]!.n;
      await patchStudio(root, slug, { current: n === last ? null : n });
      console.log(`${chalk.green('✓')} studio:${slug} shows ${home.prefix}${n}`);
    }));

  studio.command('comments')
    .description('Open comments on every Studio asset, each with its second, version and region')
    .option('--all', 'Resolved ones too')
    .option('--json', 'Emit JSON')
    .action(run((opts: { all?: boolean; json?: boolean }) => {
      const root = ensureContextRoot();
      const rows: CommentRow[] = [];
      for (const r of assetBoards(root)) {
        const kind = isProblem(r.asset) ? 'image' : r.asset.kind;
        const home = isProblem(r.asset) ? r.asset : resolveAssetHome(root, r.slug, r.asset);
        const versions = isProblem(home) ? [] : listVersions(home).map((v) => v.meta);
        listComments(root, r.slug).forEach((c, i) => {
          if (c.resolvedAt && !opts.all) return;
          const st = commentState(c, versions);
          rows.push({ asset: r.slug, kind, id: c.id, n: i + 1, author: c.author, at: c.at, text: c.text, t: typeof c.t === 'number' ? c.t : null, version: c.version ?? null, region: c.w && c.h ? { x: c.x, y: c.y, w: c.w, h: c.h } : null, resolved: Boolean(c.resolvedAt), state: st.state, settledBy: st.state === 'done' ? st.by : null });
        });
      }
      if (opts.json) { console.log(JSON.stringify(rows, null, 2)); return; }
      if (rows.length === 0) { console.log(opts.all ? 'No comment on any Studio asset.' : 'No open comment on any Studio asset.'); return; }
      for (const c of rows) console.log(`${placeOf(c)}  ${chalk.dim(c.id)}${c.resolved ? chalk.green(' resolved') : c.state === 'done' ? chalk.green(` done in ${c.kind === 'video' ? 'r' : 'v'}${c.settledBy}, not closed`) : c.state === 'waiting' ? chalk.yellow(" waiting for the owner's answer") : ''}  ${chalk.bold(c.author)}: ${c.text.replace(/\s+/g, ' ').slice(0, 160)}`);
      console.log(chalk.dim('  frames and crops: dreamcontext whiteboard comments list <asset> --ids <id,...>'));
    }));

  const layer = studio.command('layer').description('A video\'s layers (its timeline.json map)');
  layer.command('set <video> <layer> <field> <value>')
    .description('Set one field of a layer: hidden | muted (true/false), volume (0-1), src (a file under public/); only a map with "drives": true')
    .action(run(async (slug: string, id: string, field: string, raw: string) => {
      const root = ensureContextRoot();
      const { asset, home } = homeOrThrow(root, slug);
      if (asset.kind !== 'video') throw new Error('only a video has layers');
      const value: unknown = field === 'hidden' || field === 'muted' ? (raw === 'true' ? true : raw === 'false' ? false : raw) : field === 'volume' ? Number(raw) : raw;
      await writeLayerField(home, id, field, value);
      const st = layerState(home, slug);
      console.log(`${chalk.green('✓')} studio:${slug} layer ${id} ${field} = ${raw}${st.view === 'writable' ? '; it shows in the next render' : ''}`);
    }));

  const folder = studio.command('folder').description('Folders: an asset can sit in several (the left list in Studio)');
  folder.command('add <asset> <name>')
    .description('File an asset in a folder (made on first use)')
    .action(run(async (slug: string, name: string) => {
      const root = ensureContextRoot();
      refuseMoved(root, slug);
      const { asset } = homeOrThrow(root, slug);
      const clean = cleanFolders([name]);
      if (!clean.length) throw new Error('a folder name is 1-60 letters, digits, spaces, dots, dashes or apostrophes');
      await patchStudio(root, slug, { folders: cleanFolders([...(asset.folders ?? []), clean[0]]) });
      console.log(`${chalk.green('✓')} studio:${slug} is in "${clean[0]}"`);
    }));
  folder.command('rm <asset> <name>')
    .description('Take an asset out of a folder (the asset stays)')
    .action(run(async (slug: string, name: string) => {
      const root = ensureContextRoot();
      refuseMoved(root, slug);
      const { asset } = homeOrThrow(root, slug);
      const left = (asset.folders ?? []).filter((f) => f.toLowerCase() !== name.trim().toLowerCase());
      await patchStudio(root, slug, { folders: left.length ? left : null });
      console.log(`${chalk.green('✓')} studio:${slug} is out of "${name.trim()}"`);
    }));
  folder.command('list')
    .option('--json', 'Emit JSON')
    .action(run((opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const by = new Map<string, string[]>();
      const moved = movedAssets(root);
      for (const r of assetBoards(root)) if (!isProblem(r.asset) && !moved.has(r.slug)) for (const f of r.asset.folders ?? []) by.set(f, [...(by.get(f) ?? []), r.slug]);
      const rows = [...by].map(([name, assets]) => ({ name, assets })).sort((a, b) => a.name.localeCompare(b.name, 'tr'));
      if (opts.json) { console.log(JSON.stringify(rows, null, 2)); return; }
      if (rows.length === 0) { console.log('No folder yet: dreamcontext studio folder add <asset> "<folder>"'); return; }
      for (const r of rows) console.log(`${chalk.bold(r.name)}  ${r.assets.map((a) => `studio:${a}`).join(', ')}`);
    }));

  const skills = studio.command('skills').description('The skills Studio\'s agent reads, per kind');
  skills.command('list')
    .option('--json', 'Emit JSON')
    .action(run((opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const all = [...SHIPPED_STUDIO_SKILLS.map((s) => ({ ...s, shipped: true })), ...ownerSkills(root).map((s) => ({ ...s, shipped: false }))];
      if (opts.json) { console.log(JSON.stringify(all, null, 2)); return; }
      for (const s of all) console.log(`${s.name}  for ${s.for}${s.shipped ? chalk.dim('  (shipped)') : ''}`);
    }));
  skills.command('add <name>')
    .description('Add one of your skills to Studio\'s pointer for a kind of work')
    .requiredOption('--for <kind>', SKILL_KINDS.join(' | '))
    .action(run((name: string, opts: { for: string }) => {
      const root = ensureContextRoot();
      if (!SKILL_NAME_RE.test(name)) throw new Error('a skill name is lowercase letters, digits and dashes');
      if (!SKILL_KINDS.includes(opts.for as SkillKind)) throw new Error(`--for is ${SKILL_KINDS.join(', ')}`);
      addStudioSkill(root, name, opts.for as SkillKind);
      console.log(`${chalk.green('✓')} ${name} is read for ${opts.for} work in Studio`);
    }));

  // The detached render worker (`startRender` spawns it); not for hands.
  studio.command('__render <asset> <n> <kind>', { hidden: true })
    .action(run(async (slug: string, n: string, kind: string) => {
      const root = ensureContextRoot();
      const res = await runRenderWorker(root, slug, Number(n), kind === 'export' ? 'export' : 'preview', { captionAllowed: captionOk(root) });
      if (!res.ok) { error(res.error ?? 'render failed'); process.exitCode = 1; }
    }));

}
