/**
 * Generation proposals (plan studio-video C9): what the agent (or the owner, from the panel) wants
 * generated, waiting for the owner's click on its cost card. One file per asset,
 * `<project>/.studio/<slug>/gen.json`; the agent may write it, a sync may bring it, so the server
 * VALIDATES every proposal on every read (unknown model or parameter, a value out of range, a
 * reference outside S1, a region outside the asset: invalid) and computes its price from the
 * catalog. A price or a `by` written in the file is never read.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { acquireFileLockWithin, releaseFileLock } from '../../file-lock.js';
import { ensureDir, resolveAssetFile, type AssetHome } from '../asset.js';
import { cropRegion, probe } from '../frames.js';
import { latestVersion, versionOf } from '../versions.js';
import { genCopy, type ViewCopy } from '../view.js';
import { cheaperOption, checkParam, defaultsFor, modelById, PRICES_AS_OF, type GenModel, type Price } from './catalog.js';

export type ProposalState = 'proposed' | 'running' | 'done' | 'failed' | 'dismissed';
export type ProposalTarget = 'new-version' | 'new-asset' | 'layer';
export interface Region { x: number; y: number; w: number; h: number }

export interface Proposal {
  id: string;
  asset: string;
  target: ProposalTarget;
  layer?: string;
  model: string;
  params: Record<string, string | number>;
  prompt: string;
  /** S1 references: `v3.png` (a version), `local:…`, `public:…`. The region crop is added by the server. */
  refs: string[];
  region?: Region;
  /** The comment it answers. */
  comment?: string;
  /** The version the region is on (default: the newest). */
  on?: number;
  state: ProposalState;
  createdAt: string;
  requestId?: string;
  startedAt?: string;
  result?: { file: string; version?: number; asset?: string; layer?: string };
  error?: string;
  usd?: number;
}

export class GenError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

const ID_RE = /^g[0-9a-z]{6,24}$/;
const LAYER_RE = /^[a-z0-9_-]{1,64}$/;
export const PROMPT_MAX = 4000;

export const genFile = (home: AssetHome): string => join(home.local, 'gen.json');
export const newProposalId = (): string => `g${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

/** Every proposal of an asset as written (not yet validated), newest last. */
export function readProposals(home: AssetHome): Proposal[] {
  const file = genFile(home);
  try {
    if (lstatSync(file).isSymbolicLink()) return [];
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { proposals?: unknown };
    return Array.isArray(raw.proposals) ? raw.proposals.filter((p): p is Proposal => !!p && typeof p === 'object' && typeof (p as Proposal).id === 'string' && ID_RE.test((p as Proposal).id)) : [];
  } catch {
    return [];
  }
}

function writeProposals(home: AssetHome, list: Proposal[]): void {
  ensureDir(home.local);
  const file = genFile(home);
  const clean = list.map(({ ...p }) => { delete (p as Record<string, unknown>).by; delete (p as Record<string, unknown>).price; return p; });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ proposals: clean }, null, 2)}\n`, 'utf-8');
  renameSync(tmp, file);
}

/** Change the proposal file under its lock. */
export async function mutateProposals<T>(home: AssetHome, fn: (list: Proposal[]) => { list: Proposal[] | null; out: T }): Promise<T> {
  ensureDir(home.local);
  const lock = join(home.local, '.gen.lock');
  const held = await acquireFileLockWithin(lock, { waitMs: 10_000, staleMs: 60_000, verifyPidLiveness: true });
  if (!held) throw new GenError(409, 'busy', 'another change to this asset\'s generations is running; try again');
  try {
    const { list, out } = fn(readProposals(home));
    if (list) writeProposals(home, list);
    return out;
  } finally {
    releaseFileLock(lock);
  }
}

export interface Checked {
  proposal: Proposal;
  model: GenModel;
  /** Absolute files of every reference, the region crop last. */
  refFiles: { ref: string; abs: string }[];
  price: Price;
  /** The asset's size the region is checked against. */
  size: [number, number] | null;
}

/** The asset's pixel size: the version the region is on, from its record. */
function sizeOf(home: AssetHome, on?: number): [number, number] | null {
  const v = on ? versionOf(home, on) : latestVersion(home);
  if (!v) return null;
  if (v.meta.size) return v.meta.size;
  // A version not indexed yet: its size from the file itself.
  try { const p = probe(v.file); return p.width && p.height ? [p.width, p.height] : null; } catch { return null; }
}

/**
 * Validate a proposal against the catalog and S1. Throws GenError(400) with what is wrong. The
 * region's crop is made here (by the server, never taken from the file) and joins the references.
 */
export function checkProposal(home: AssetHome, p: Proposal, opts: { makeCrop?: boolean } = {}): Checked {
  const bad = (m: string) => new GenError(400, 'invalid', m);
  const model = modelById(String(p.model));
  if (!model) throw bad(`unknown model '${String(p.model)}'`);
  if (!['new-version', 'new-asset', 'layer'].includes(p.target)) throw bad('target is new-version, new-asset or layer');
  if (p.target === 'new-version' && model.output !== home.kind) throw bad(`a ${model.output} cannot be a new version of a ${home.kind}`);
  if (p.target === 'layer' && (typeof p.layer !== 'string' || !LAYER_RE.test(p.layer))) throw bad('a layer target names its layer id');
  if (p.target === 'layer' && !home.timeline) throw bad('this video has no layer map to put a result in');
  if (p.target === 'new-asset' && model.output === 'audio') throw bad('a sound is used in a layer, not saved as its own asset');
  if (typeof p.prompt !== 'string' || !p.prompt.trim() || p.prompt.length > PROMPT_MAX) throw bad(`the prompt is 1-${PROMPT_MAX} characters`);
  const params: Record<string, string | number> = defaultsFor(model);
  for (const [k, v] of Object.entries(p.params ?? {})) {
    const spec = model.params[k];
    if (!spec) throw bad(`'${model.id}' has no parameter '${k}'`);
    const ok = checkParam(spec, v);
    if (ok === null) throw bad(`${k} is out of range for ${model.id}`);
    params[k] = ok;
  }
  const refFiles: { ref: string; abs: string }[] = [];
  for (const ref of Array.isArray(p.refs) ? p.refs : []) {
    if (typeof ref !== 'string') throw bad('a reference is a file name');
    const f = resolveAssetFile(home, ref);
    if (!f || f.media !== 'image') throw bad(`reference '${ref}' is not an image of this asset`);
    refFiles.push({ ref, abs: f.abs });
  }
  const size = sizeOf(home, p.on);
  let region: Region | undefined;
  if (p.region !== undefined && p.region !== null) {
    const r = p.region as Partial<Region>;
    const nums = [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n));
    if (!nums || r.x! < 0 || r.y! < 0 || r.w! <= 0 || r.h! <= 0) throw bad('the region is x, y, w, h in the image\'s pixels');
    if (!size) throw bad('the asset has no version with a known size to mark a region on');
    if (r.x! + r.w! > size[0] + 0.5 || r.y! + r.h! > size[1] + 0.5) throw bad('the region is outside the image');
    region = { x: Math.round(r.x!), y: Math.round(r.y!), w: Math.round(r.w!), h: Math.round(r.h!) };
    const v = p.on ? versionOf(home, p.on) : latestVersion(home);
    if (!v) throw bad('no version to crop the region from');
    if (home.kind !== 'image') throw bad('a region is marked on an image');
    const crop = join(home.local, 'gen', `${p.id}-crop.png`);
    if (opts.makeCrop !== false && !existsSync(crop)) { mkdirSync(join(home.local, 'gen'), { recursive: true }); cropRegion(v.file, region, crop); }
    if (existsSync(crop)) refFiles.push({ ref: `local:gen/${p.id}-crop.png`, abs: crop });
  }
  if (refFiles.length < model.refsMin) throw bad(`${model.label} needs ${model.refsMin} reference image${model.refsMin > 1 ? 's' : ''}`);
  if (refFiles.length > model.refsMax) throw bad(`${model.label} takes at most ${model.refsMax} reference image${model.refsMax === 1 ? '' : 's'}`);
  const proposal: Proposal = { ...p, model: model.id, params, prompt: p.prompt, refs: refFiles.filter((r) => !r.ref.startsWith(`local:gen/${p.id}-crop`)).map((r) => r.ref), ...(region ? { region } : {}) };
  delete (proposal as unknown as Record<string, unknown>).by;
  delete (proposal as unknown as Record<string, unknown>).price;
  return { proposal, model, refFiles, price: model.price(params, p.prompt), size };
}

function fileSha(abs: string): string {
  return createHash('sha256').update(readFileSync(abs)).digest('hex');
}

/**
 * S3 (b): the hash of exactly what the card shows: model, validated params, prompt, the content of
 * every reference and of the region crop, the region and the catalog total. A card that changed
 * after the owner saw it does not match.
 */
export function shownHash(c: Checked, bytes?: readonly Buffer[]): string {
  const body = JSON.stringify({
    model: c.model.id,
    params: Object.fromEntries(Object.entries(c.proposal.params).sort(([a], [b]) => a.localeCompare(b))),
    prompt: c.proposal.prompt,
    // The run hashes the very bytes it uploads (read once into memory), never a second read.
    refs: bytes ? bytes.map((b) => createHash('sha256').update(b).digest('hex')) : c.refFiles.map((r) => fileSha(r.abs)),
    region: c.proposal.region ?? null,
    total: c.price.total,
    target: c.proposal.target,
    layer: c.proposal.layer ?? null,
  });
  return createHash('sha256').update(body).digest('hex');
}

// ─── who proposed it ─────────────────────────────────────────────────────────

/** The owner's own proposals (made from the panel) are recorded OUTSIDE the project; any other is the agent's. */
function ownedFile(home = homedir()): string { return join(home, '.dreamcontext', 'studio-owned.json'); }

export function recordOwned(id: string, home?: string): void {
  const file = ownedFile(home);
  let list: string[] = [];
  try { list = JSON.parse(readFileSync(file, 'utf-8')) as string[]; } catch { list = []; }
  if (!Array.isArray(list)) list = [];
  if (!list.includes(id)) list.push(id);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(list.slice(-2000)), 'utf-8');
}

export function isOwned(id: string, home?: string): boolean {
  try { const l = JSON.parse(readFileSync(ownedFile(home), 'utf-8')) as unknown; return Array.isArray(l) && l.includes(id); } catch { return false; }
}

// ─── the card ────────────────────────────────────────────────────────────────

export interface Card {
  id: string;
  state: ProposalState;
  by: 'owner' | 'agent';
  target: ProposalTarget;
  layer?: string;
  model: { id: string; label: string; kind: string };
  params: Record<string, string | number>;
  prompt: string;
  refs: { ref: string; url: string }[];
  region?: Region;
  comment?: string;
  /** The version the region was marked on. */
  on?: number;
  price: Price & { worst: number; asOf: string; estimate: true; cheaper: { id: string; label: string; total: number } | null };
  /** What leaves the Mac: "The image and 1 reference are uploaded to fal". */
  uploads: string;
  uploadCount: number;
  shown: string;
  result?: Proposal['result'];
  error?: string;
  invalid?: string;
  /** The card's state in words, from the C8 table: the dashboard draws it and keeps no copy of its own. */
  copy: ViewCopy;
}

function cardCopy(p: Proposal): ViewCopy {
  return genCopy(p.state === 'dismissed' ? 'idle' : p.state, { result: p.result, error: p.error });
}

export function uploadsLine(refs: readonly { ref: string }[]): string {
  const n = refs.length;
  if (n === 0) return 'Nothing is uploaded: only the prompt goes to fal.';
  const crop = refs.filter((r) => r.ref.includes('-crop.png')).length;
  const own = n - crop;
  const parts: string[] = [];
  if (own > 0) parts.push(own === 1 ? 'The image' : `${own} images`);
  if (crop > 0) parts.push(`${crop} reference${crop > 1 ? 's' : ''} (the region crop)`);
  return `${parts.join(' and ')} ${n === 1 ? 'is' : 'are'} uploaded to fal.`;
}

/** A proposal as its cost card: validated, priced from the catalog, with the hash the owner's click sends back. */
export function cardOf(home: AssetHome, slug: string, p: Proposal): Card {
  const enc = encodeURIComponent(slug);
  const by: 'owner' | 'agent' = isOwned(p.id) ? 'owner' : 'agent';
  try {
    const c = checkProposal(home, p);
    const cheaper = cheaperOption(c.model, c.proposal.params, c.proposal.prompt);
    return {
      id: p.id, state: p.state, by, target: c.proposal.target, ...(c.proposal.layer ? { layer: c.proposal.layer } : {}),
      model: { id: c.model.id, label: c.model.label, kind: c.model.kind },
      params: c.proposal.params, prompt: c.proposal.prompt,
      refs: c.refFiles.map((r) => ({ ref: r.ref, url: `/api/studio/assets/${enc}/file?path=${encodeURIComponent(r.ref)}` })),
      ...(c.proposal.region ? { region: c.proposal.region } : {}),
      ...(p.comment ? { comment: p.comment } : {}),
      ...(typeof p.on === 'number' ? { on: p.on } : {}),
      price: { ...c.price, worst: Math.round(c.price.total * 2 * 10000) / 10000, asOf: PRICES_AS_OF, estimate: true, cheaper },
      uploads: uploadsLine(c.refFiles), uploadCount: c.refFiles.length,
      shown: shownHash(c),
      ...(p.result ? { result: p.result } : {}),
      ...(p.error ? { error: p.error } : {}),
      copy: cardCopy(p),
    };
  } catch (e) {
    const model = modelById(String(p.model));
    return {
      id: p.id, state: p.state, by, target: p.target, model: { id: String(p.model), label: model?.label ?? String(p.model), kind: model?.kind ?? '' },
      params: {}, prompt: typeof p.prompt === 'string' ? p.prompt : '', refs: [],
      price: { unit: 0, unitLabel: '', qty: 0, qtyLabel: '', total: 0, worst: 0, asOf: PRICES_AS_OF, estimate: true, cheaper: null },
      uploads: '', uploadCount: 0, shown: '', invalid: (e as Error).message,
      ...(p.result ? { result: p.result } : {}),
      ...(p.error ? { error: p.error } : {}),
      copy: cardCopy(p),
    };
  }
}

/** A new proposal: validated before it is written (the CLI and the panel share this). */
export async function addProposal(home: AssetHome, slug: string, input: Omit<Proposal, 'id' | 'state' | 'createdAt' | 'asset'>, opts: { owned?: boolean } = {}): Promise<Proposal> {
  const p: Proposal = { ...input, id: newProposalId(), asset: slug, state: 'proposed', createdAt: new Date().toISOString() };
  const c = checkProposal(home, p);
  await mutateProposals(home, (list) => ({ list: [...list, c.proposal], out: undefined }));
  if (opts.owned) recordOwned(p.id);
  return c.proposal;
}

/** Dismiss a proposal that has not run. */
export async function dismissProposal(home: AssetHome, id: string): Promise<Proposal> {
  return mutateProposals(home, (list) => {
    const p = list.find((x) => x.id === id);
    if (!p) throw new GenError(404, 'not_found', `no proposal '${id}'`);
    if (p.state !== 'proposed') throw new GenError(409, 'not_proposed', `the proposal is ${p.state}`);
    p.state = 'dismissed';
    return { list, out: p };
  });
}
