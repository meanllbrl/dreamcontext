/**
 * `dreamcontext studio …` (plan studio-video): the agent's side of Studio. Images and videos are
 * assets (boards with `design-role: asset`); every version is numbered, never written over, and
 * indexed in the brain's picture store (`media find` searches them, `--kind image|video`).
 *
 *   studio add <name> --kind image|video [--repo r --dir d --composition id] [--import file] [--tags]
 *   studio list | show <asset> | set <asset> …
 *   studio render <video> [--export] [--wait] [--poster <seconds>]
 *   studio version add <asset> <file>
 *   studio skills list | add <name> --for image|video|audio|all
 *   studio gen propose <asset> [--comment <id>] [--prompt] [--region x,y,w,h] [--model] [--param k=v]
 *   studio gen list <asset>
 *
 * There is NO verb that spends: a generation is only proposed here; the owner approves its cost
 * card in Studio (S3).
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
import { defaultModel, modelById, MODELS } from '../../lib/studio/gen/catalog.js';
import { addProposal, cardOf, readProposals, type Proposal } from '../../lib/studio/gen/proposals.js';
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
const collect = (v: string, prev: string[]): string[] => [...prev, v];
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

async function importVersion(root: string, slug: string, file: string, meta: { from: 'import' | 'add'; prompt?: string; tags?: string[]; comment?: string }): Promise<string> {
  const { row, asset, home } = homeOrThrow(root, slug);
  const abs = checkImport(file, asset.kind);
  const v = await addVersion(home, abs, { from: meta.from, by: 'agent', ...(meta.prompt ? { prompt: meta.prompt } : {}), ...(meta.comment ? { comment: meta.comment } : {}) });
  const tags = meta.tags?.length ? meta.tags : asset.tags;
  const ix = indexVersion(root, { slug, title: row.name, asset, home, version: v, prompt: meta.prompt, tags, captionAllowed: captionOk(root) });
  if (ix.size) await patchStudio(root, slug, { size: ix.size });
  return `${asset.kind === 'video' ? 'r' : 'v'}${v.n}`;
}

function parseRegion(raw: string): { x: number; y: number; w: number; h: number } {
  const n = raw.split(',').map((s) => Number(s.trim()));
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x))) throw new Error('--region is x,y,w,h in the image\'s pixels');
  return { x: n[0]!, y: n[1]!, w: n[2]!, h: n[3]! };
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
    .option('--json', 'Emit JSON')
    .action(run(async (name: string, opts: { kind: string; repo?: string; dir?: string; composition?: string; entry?: string; timeline?: string; import?: string; tags?: string; description?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      if (opts.kind !== 'image' && opts.kind !== 'video') throw new Error('--kind is image or video');
      if (opts.repo && !opts.composition) throw new Error('a video in a project needs --composition <id>');
      if (opts.import) checkImport(opts.import, opts.kind);
      const tags = cleanTags(opts.tags ?? '');
      const slug = await createAssetBoard(root, { name, kind: opts.kind, repo: opts.repo, dir: opts.dir, composition: opts.composition, entry: opts.entry, timeline: opts.timeline, tags, description: opts.description });
      const row = readAsset(root, slug)!;
      let version: string | null = null;
      let problem: string | null = null;
      if (!isProblem(row.asset)) {
        const home = resolveAssetHome(root, slug, row.asset);
        // The file is never dropped in silence: the line names the command that adds it after the fix.
        if (isProblem(home)) problem = `${home.problem}. Fix: ${home.fix}${opts.import ? `. ${opts.import} was not added; after the fix: dreamcontext studio version add ${slug} <file>` : ''}`;
        else if (opts.import) version = await importVersion(root, slug, opts.import, { from: 'import', tags });
      }
      if (opts.json) { console.log(JSON.stringify({ slug, kind: opts.kind, version, problem }, null, 2)); return; }
      console.log(`${chalk.green('✓')} studio:${slug} (${opts.kind})${version ? ` ${version}` : ''} is in the Library`);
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
      for (const v of s.versions) console.log(`  ${s.kind === 'video' ? 'r' : 'v'}${v.n}  ${v.at}  ${v.from ?? ''}${v.prompt ? `  "${v.prompt.slice(0, 60)}"` : ''}`);
      if (s.openComments) console.log(`  ${s.openComments} open comment(s): dreamcontext whiteboard comments list ${s.slug} --ids`);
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
    .action(run(async (slug: string, opts: { repo?: string; dir?: string; composition?: string; entry?: string; timeline?: string; home?: string; tags?: string }) => {
      const root = ensureContextRoot();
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
    .option('--comment <id>', 'The comment it answers')
    .action(run(async (slug: string, file: string, opts: { prompt?: string; tags?: string; comment?: string }) => {
      const root = ensureContextRoot();
      const v = await importVersion(root, slug, file, { from: 'add', prompt: opts.prompt, tags: opts.tags ? cleanTags(opts.tags) : undefined, comment: opts.comment });
      console.log(`${chalk.green('✓')} studio:${slug} ${v}`);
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

  const gen = studio.command('gen').description('Generation proposals: the owner approves each cost card in Studio (nothing here spends)');
  gen.command('propose <asset>')
    .description('Propose a generation; its cost card waits in Studio for the owner\'s click')
    .option('--comment <id>', 'Answer a comment: its region becomes the edit\'s reference, its text the instruction')
    .option('--prompt <text>', 'The prompt (or, with --comment, extra instruction)')
    .option('--region <x,y,w,h>', 'A region of the image to change (pixels)')
    .option('--model <id>', `The model: ${MODELS.map((m) => m.id).join(', ')}`)
    .option('--param <k=v>', 'A model parameter (repeatable)', collect, [])
    .option('--ref <file>', 'A reference: v3.png, local:<file> or public:<file> (repeatable)', collect, [])
    .option('--target <t>', 'new-version | new-asset | layer', 'new-version')
    .option('--layer <id>', 'The layer a result goes in (with --target layer)')
    .option('--json', 'Emit JSON')
    .action(run(async (slug: string, opts: { comment?: string; prompt?: string; region?: string; model?: string; param: string[]; ref: string[]; target: string; layer?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const { asset, home } = homeOrThrow(root, slug);
      const params: Record<string, string | number> = {};
      for (const kv of opts.param) {
        const i = kv.indexOf('=');
        if (i < 1) throw new Error('--param is key=value');
        params[kv.slice(0, i)] = kv.slice(i + 1);
      }
      let prompt = opts.prompt ?? '';
      let region = opts.region ? parseRegion(opts.region) : undefined;
      let on: number | undefined;
      const refs = [...opts.ref];
      if (opts.comment) {
        const c = listComments(root, slug).find((x) => x.id === opts.comment);
        if (!c) throw new Error(`no comment '${opts.comment}' on studio:${slug}`);
        on = c.version;
        if (c.w && c.h && !region) region = { x: c.x, y: c.y, w: c.w, h: c.h };
        prompt = region
          ? `Change only the marked region (the second reference image shows it): ${c.text.trim()}${prompt ? ` ${prompt}` : ''}. Keep everything else in the image identical.`
          : `${c.text.trim()}${prompt ? ` ${prompt}` : ''}`;
      }
      if (!prompt.trim()) throw new Error('say what to make: --prompt "<text>" or --comment <id>');
      if (asset.kind === 'image' && (opts.comment || region) && refs.length === 0) {
        const vs = listVersions(home);
        const v = on ? vs.find((x) => x.n === on) : vs[vs.length - 1];
        if (!v) throw new Error('the image has no version to edit yet');
        refs.push(v.name);
      }
      const target = opts.target === 'new-asset' || opts.target === 'layer' ? opts.target : 'new-version';
      const model = opts.model ? modelById(opts.model) : refs.length ? defaultModel('image-edit') : defaultModel(asset.kind === 'video' && target !== 'new-version' ? 'image' : asset.kind);
      if (!model) throw new Error(`unknown model '${opts.model}' (${MODELS.map((m) => m.id).join(', ')})`);
      const input: Omit<Proposal, 'id' | 'state' | 'createdAt' | 'asset'> = {
        target, model: model.id, params, prompt, refs,
        ...(opts.layer ? { layer: opts.layer } : {}), ...(region ? { region } : {}), ...(opts.comment ? { comment: opts.comment } : {}), ...(on ? { on } : {}),
      };
      const p = await addProposal(home, slug, input);
      const card = cardOf(home, slug, p);
      if (opts.json) { console.log(JSON.stringify(card, null, 2)); return; }
      console.log(`${chalk.green('✓')} proposed ${p.id}: ${card.model.label}, ${card.price.qtyLabel}, $${card.price.total.toFixed(4)} (estimate)`);
      console.log(`  ${card.uploads}`);
      console.log('  Nothing is spent until the owner presses the button on its card in Studio.');
      if (opts.comment) console.log(`  reply: dreamcontext whiteboard comments reply ${slug} ${opts.comment} "Proposed ($${card.price.total.toFixed(2)}): approve the card in Studio"`);
    }));
  gen.command('list <asset>')
    .option('--json', 'Emit JSON')
    .action(run((slug: string, opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const { home } = homeOrThrow(root, slug);
      const cards = readProposals(home).map((p) => cardOf(home, slug, p));
      if (opts.json) { console.log(JSON.stringify(cards, null, 2)); return; }
      if (cards.length === 0) { console.log('No proposal yet.'); return; }
      for (const c of cards) console.log(`${c.id}  ${c.state}  ${c.model.label}  $${c.price.total.toFixed(4)}${c.invalid ? chalk.yellow(`  invalid: ${c.invalid}`) : ''}${c.result ? `  → ${c.result.asset ? `studio:${c.result.asset} ` : ''}${c.result.file}` : ''}${c.error ? chalk.red(`  ${c.error}`) : ''}`);
    }));

  // The detached render worker (`startRender` spawns it); not for hands.
  studio.command('__render <asset> <n> <kind>', { hidden: true })
    .action(run(async (slug: string, n: string, kind: string) => {
      const root = ensureContextRoot();
      const res = await runRenderWorker(root, slug, Number(n), kind === 'export' ? 'export' : 'preview', { captionAllowed: captionOk(root) });
      if (!res.ok) { error(res.error ?? 'render failed'); process.exitCode = 1; }
    }));

}
