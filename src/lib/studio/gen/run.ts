/**
 * Running a generation (plan studio-video S3, C9, P2): the ONE place Studio spends money on fal.
 * The route calls {@link startProposal} only for the owner's own click on the cost card (owner key
 * + own page, checked there); this file checks the rest under the proposal lock:
 *
 *   the proposal is `proposed`, it still validates (C9), and the hash of what the card showed
 *   equals the hash of what would run now (model, params, prompt, every reference's bytes, the
 *   region crop, the region, the catalog total). The key is present BEFORE the state changes.
 *
 * The state turns `running` under the lock, so a proposal never runs twice. The call uses the
 * validated copy held in memory and the very bytes that were hashed; fal's request id is written at
 * once, and a job left `running` (the app quit) is only ever polled with that id, never paid again.
 * A failed call is never retried by itself.
 */
import { copyFileSync, constants, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sniffImageType } from '../../image-sniff.js';
import { createAssetBoard, isProblem, readAsset, resolveAssetHome, type AssetHome, type StudioAsset } from '../asset.js';
import { shrink } from '../frames.js';
import { indexVersion } from '../index.js';
import { writeLayerField } from '../layers.js';
import { addVersion, dropTemp, versionExt } from '../versions.js';
import { modelById } from './catalog.js';
import { download, FalError, readFalKey, resultUrl, submit, waitResult, type FetchLike } from './fal.js';
import { checkProposal, GenError, isOwned, mutateProposals, readProposals, shownHash, type Checked, type Proposal } from './proposals.js';

/** A reference larger than this is sent as a shrunk JPEG copy (the hash still covers its own bytes). */
const REF_INLINE_MAX = 4 * 1024 * 1024;

export interface RunDeps {
  fetch?: FetchLike;
  captionAllowed?: boolean;
  /** fal polling (tests pass a no-wait sleep). */
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
}

export interface Started { id: string; state: 'running'; done: Promise<Proposal> }

/** In-flight runs of this process: a poll never starts twice for one proposal. */
const inFlight = new Map<string, Promise<Proposal>>();

function mimeOf(buf: Buffer): string {
  return sniffImageType(buf.subarray(0, 64)) ?? 'image/jpeg';
}

/** A reference as a data URI: its own bytes, or a shrunk JPEG copy of them when large. */
function dataUri(buf: Buffer): string {
  if (buf.length <= REF_INLINE_MAX) return `data:${mimeOf(buf)};base64,${buf.toString('base64')}`;
  const dir = mkdtempSync(join(tmpdir(), 'dc-studio-ref-'));
  try {
    const src = join(dir, 'ref');
    const out = join(dir, 'ref.jpg');
    // The in-memory bytes are what is shrunk: never a second read of the asset's file.
    writeFileSync(src, buf, { flag: 'wx' });
    shrink(src, out, 2048);
    return `data:image/jpeg;base64,${readFileSync(out).toString('base64')}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}


/** fal's input for a checked proposal and the reference bytes. */
export function falInput(c: Checked, bytes: readonly Buffer[]): Record<string, unknown> {
  const input: Record<string, unknown> = { ...c.proposal.params, [c.model.promptField]: c.proposal.prompt };
  if (c.model.refs === 'image_urls') input.image_urls = bytes.map(dataUri);
  else if (c.model.refs === 'image_url' && bytes[0]) input.image_url = dataUri(bytes[0]);
  if (c.model.output === 'image') input.output_format = 'png';
  return input;
}

function assetOf(contextRoot: string, slug: string): { title: string; asset: StudioAsset; home: AssetHome } {
  const row = readAsset(contextRoot, slug);
  if (!row) throw new GenError(404, 'not_found', `no Studio asset '${slug}'`);
  if (isProblem(row.asset)) throw new GenError(409, 'problem', `${row.asset.problem}. Fix: ${row.asset.fix}`);
  const home = resolveAssetHome(contextRoot, slug, row.asset);
  if (isProblem(home)) throw new GenError(409, 'problem', `${home.problem}. Fix: ${home.fix}`);
  return { title: row.name, asset: row.asset, home };
}

async function setState(home: AssetHome, id: string, patch: Partial<Proposal>): Promise<Proposal> {
  return mutateProposals(home, (list) => {
    const p = list.find((x) => x.id === id);
    if (!p) throw new GenError(404, 'not_found', `no proposal '${id}'`);
    Object.assign(p, patch);
    for (const k of Object.keys(patch) as (keyof Proposal)[]) if (patch[k] === undefined) delete p[k];
    return { list, out: { ...p } };
  });
}

/**
 * S3: check and claim a proposal for the owner's click, then run it in the background. Throws
 * GenError (404, 409 not_proposed | changed | no_key, 400 invalid) before anything is spent.
 */
export async function startProposal(contextRoot: string, slug: string, id: string, shown: string, deps: RunDeps = {}): Promise<Started> {
  const { title, asset, home } = assetOf(contextRoot, slug);
  const claimed = await mutateProposals(home, (list) => {
    const p = list.find((x) => x.id === id);
    if (!p) throw new GenError(404, 'not_found', `no proposal '${id}'`);
    if (p.state !== 'proposed') throw new GenError(409, 'not_proposed', `the proposal is ${p.state}`);
    const c = checkProposal(home, p);
    const bytes = c.refFiles.map((r) => readFileSync(r.abs));
    if (typeof shown !== 'string' || shownHash(c, bytes) !== shown) throw new GenError(409, 'changed', 'the proposal changed after its card was drawn; look at it again');
    if (!readFalKey(contextRoot)) throw new GenError(409, 'no_key', 'FAL_KEY is not set for this project');
    p.state = 'running';
    p.startedAt = new Date().toISOString();
    p.usd = c.price.total;
    delete p.error;
    return { list, out: { c, bytes } };
  });
  const done = runClaimed(contextRoot, slug, title, asset, home, claimed.c, claimed.bytes, deps);
  inFlight.set(id, done);
  void done.finally(() => inFlight.delete(id));
  return { id, state: 'running', done };
}

async function runClaimed(contextRoot: string, slug: string, title: string, asset: StudioAsset, home: AssetHome, c: Checked, bytes: readonly Buffer[], deps: RunDeps): Promise<Proposal> {
  const fetchFn = deps.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const id = c.proposal.id;
  const key = readFalKey(contextRoot);
  if (!key) return setState(home, id, { state: 'failed', error: 'FAL_KEY is not set for this project' });
  let requestId: string;
  try {
    const sent = await submit(fetchFn, key, c.model.endpoint, falInput(c, bytes));
    requestId = sent.requestId;
    await setState(home, id, { requestId });
  } catch (e) {
    return setState(home, id, { state: 'failed', error: errText(e) });
  }
  return finish(contextRoot, slug, title, asset, home, c.proposal, c.model.endpoint, c.model.output, requestId, key, fetchFn, deps);
}

function errText(e: unknown): string {
  return (e instanceof FalError || e instanceof GenError ? e.message : `failed: ${(e as Error).message}`).slice(0, 400);
}

async function finish(contextRoot: string, slug: string, title: string, asset: StudioAsset, home: AssetHome, p: Proposal, endpoint: string, output: 'image' | 'video' | 'audio', requestId: string, key: string, fetchFn: FetchLike, deps: RunDeps): Promise<Proposal> {
  const genDir = join(home.local, 'gen');
  mkdirSync(genDir, { recursive: true });
  const part = join(genDir, `${p.id}.download`);
  try {
    const out = await waitResult(fetchFn, key, endpoint, requestId, { sleep: deps.sleep, pollMs: deps.pollMs });
    const url = resultUrl(out);
    if (!url) throw new FalError('bad_answer', 'fal finished without a result file');
    await download(fetchFn, url, part, output);
    const head = readFileSync(part).subarray(0, 64);
    const ext = versionExt(output, head, url.split('?')[0]);
    if (!ext) throw new FalError('bad_answer', `the result is not ${output === 'image' ? 'an image' : output === 'video' ? 'an mp4 video' : 'an audio file'} by its bytes`);
    const file = join(genDir, `${p.id}${ext}`);
    renameSync(part, file);
    const by = isOwned(p.id) ? 'owner' as const : 'agent' as const;
    const meta = { from: 'generate' as const, by, prompt: p.prompt, model: p.model, usd: p.usd, gen: p.id, ...(p.comment ? { comment: p.comment } : {}), ...(p.region ? { region: p.region } : {}) };
    let result: NonNullable<Proposal['result']>;
    let indexed: string | null = null;
    if (p.target === 'layer') {
      if (!home.project) throw new GenError(409, 'problem', 'this video has no project to put a layer file in');
      const pub = join(home.project, 'public', 'studio');
      mkdirSync(pub, { recursive: true });
      const name = `${p.id}${ext}`;
      copyFileSync(file, join(pub, name), constants.COPYFILE_EXCL);
      await writeLayerField(home, p.layer!, 'src', `studio/${name}`);
      result = { file: `public:studio/${name}`, layer: p.layer! };
    } else if (p.target === 'new-asset') {
      const kind = output === 'video' ? 'video' : 'image';
      const newSlug = await createAssetBoard(contextRoot, { name: `${title} (${p.model})`, kind, description: p.prompt.slice(0, 200) });
      const row = readAsset(contextRoot, newSlug);
      if (!row || isProblem(row.asset)) throw new Error('the new asset could not be read back');
      const newAsset = row.asset;
      const newHome = resolveAssetHome(contextRoot, newSlug, row.asset);
      if (isProblem(newHome)) throw new Error(newHome.problem);
      const v = await addVersion(newHome, file, meta);
      indexed = indexQuietly(() => indexVersion(contextRoot, { slug: newSlug, title: row.name, asset: newAsset, home: newHome, version: v, prompt: p.prompt, captionAllowed: deps.captionAllowed ?? false }));
      result = { file: v.name, version: v.n, asset: newSlug };
    } else {
      const v = await addVersion(home, file, meta);
      indexed = indexQuietly(() => indexVersion(contextRoot, { slug, title, asset, home, version: v, prompt: p.prompt, captionAllowed: deps.captionAllowed ?? false }));
      result = { file: v.name, version: v.n };
    }
    // A saved result is done even when its index entry failed: the owner never pays for it twice.
    return setState(home, p.id, { state: 'done', result, error: indexed ?? undefined });
  } catch (e) {
    dropTemp(part);
    // The job is paid and fal holds it under its request id. A read that did not get through (the
    // network, a 5xx, our own wait running out) ends nothing: the job stays `running` and the next
    // look at the panel polls it again, free. Only fal's own failure, or a result Studio refuses,
    // ends it.
    if (stillFetchable(e)) return setState(home, p.id, { error: `${errText(e)}; it is checked again when Studio is open` });
    return setState(home, p.id, { state: 'failed', error: errText(e) });
  }
}

/** Index a saved version; a failure is a note on the done card, never a failed run. */
function indexQuietly(fn: () => unknown): string | null {
  try { fn(); return null; } catch (e) { return `saved, but not indexed for search: ${(e as Error).message}`.slice(0, 400); }
}

/**
 * A failure of reading a paid job (the network, a 5xx, 408/429, our own wait), not of the job
 * itself. A lasting 4xx (an unknown or expired request id, a key of another account, an expired
 * result file) never gets through on a later look either, so it ends the job instead of polling
 * fal forever with a card the owner cannot clear.
 */
function stillFetchable(e: unknown): boolean {
  if (!(e instanceof FalError)) return false;
  if (e.code === 'timeout') return true;
  if (e.code !== 'http') return false;
  const s = e.status;
  return s === undefined || s === 408 || s === 429 || s >= 500;
}

/** fal's request ids: the same shape `submit` accepts, checked again when read back from disk. */
const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,80}$/;
const NO_KEY_WAIT = 'FAL_KEY is gone; the paid result is fetched once it is back';

/**
 * After a restart: a proposal left `running` with fal's request id is polled to its end (never
 * submitted again); one with no request id stopped before fal answered and is marked failed with a
 * note to check fal before running it again.
 */
export async function resumeRunning(contextRoot: string, slug: string, deps: RunDeps = {}): Promise<number> {
  let target;
  try { target = assetOf(contextRoot, slug); } catch { return 0; }
  const { title, asset, home } = target;
  const key = readFalKey(contextRoot);
  let n = 0;
  for (const p of readProposals(home)) {
    if (p.state !== 'running' || inFlight.has(p.id)) continue;
    const startedMs = Date.parse(p.startedAt ?? '');
    // A run claimed a moment ago in another process is still submitting.
    if (!p.requestId && Number.isFinite(startedMs) && Date.now() - startedMs < 60_000) continue;
    if (!p.requestId || !REQUEST_ID_RE.test(p.requestId)) {
      await setState(home, p.id, { state: 'failed', error: 'the app stopped before fal answered; check fal before running it again' });
      continue;
    }
    // A paid job waits for its key to come back; it is never given up for a missing key.
    if (!key) { if (p.error !== NO_KEY_WAIT) await setState(home, p.id, { error: NO_KEY_WAIT }); continue; }
    // A paid job is fetched, never validated again: a newer version or a catalog change since the
    // claim must not abandon what fal already made. Only its model's endpoint and output are needed;
    // its price was fixed when it was claimed.
    const model = modelById(p.model);
    if (!model) { await setState(home, p.id, { state: 'failed', error: `the model '${p.model}' is no longer in Studio's catalog; fetch the result on fal (request ${p.requestId})` }); continue; }
    const fetchFn = deps.fetch ?? (globalThis.fetch as unknown as FetchLike);
    const done = finish(contextRoot, slug, title, asset, home, p, model.endpoint, model.output, p.requestId, key, fetchFn, deps);
    inFlight.set(p.id, done);
    void done.finally(() => inFlight.delete(p.id));
    n++;
  }
  return n;
}

/** The run of a proposal in this process, if any (tests and the CLI's wait). */
export function runningOf(id: string): Promise<Proposal> | null {
  return inFlight.get(id) ?? null;
}
