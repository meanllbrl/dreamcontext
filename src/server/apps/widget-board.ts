/**
 * The phone's Widgets board (widget-ekleme-2 C2, C3, C6, D2-D10): one board over every source,
 * dreamcontext's own widgets (`Waiting on you`, `Now`, per vault) and the App widgets the owner
 * added, in one order, each at its size.
 *
 *   GET  /api/widgets/board                     → { items, homeScreen }
 *   GET  /api/widgets/gallery                   → { sources }
 *   POST /api/widgets/board   { items:[{key,id}] } → board   (reorder; every named item must be on this caller's board)
 *   POST /api/widgets/size    { key, id, size }  → board
 *   POST /api/widgets/dc      { vault, id, on }  → board   (dreamcontext's own widget added or removed)
 *   POST /api/widgets/dc/install { vault }       → { url, expiresAt } | 409 no_fixed_host
 *
 * G0: every route is the Mac's own page or the owner's phone session; a share or live-link
 * socket never. G1: an install (a key goes to a phone) is the owner's page or a KEPT phone.
 * C6: a vault's dreamcontext widgets live only while that vault is registered and (on the phone)
 * exposed; the server's own `contextRoot` is never read. Reads never run an App tool: App faces
 * come from the widget service's last read. No key or key-bearing URL in any JSON but an
 * install answer's one-time URL.
 *
 * Insight widgets (insight-widget D1-D13): one source per (project, Lab insight), keyed
 * `labSourceKey`; the board item carries the insight's headline (`insightHeadline`, the Lab
 * cache's own numbers), a project no longer visible becomes a nameless card, a deleted insight a
 * "gone" card; both are removed by key. `labWidgetTick` keeps the insights on the board synced at
 * their TTL (automatic, never forced, never a manual-only insight).
 *
 *   POST /api/widgets/dc      { lab:{vault,slug}, on:true } | { key, id:'insight', on:false } → board
 *   POST /api/widgets/dc/install { lab:{vault,slug} } → { url, expiresAt }
 *
 * G6, the Home Screen copy of dreamcontext's widgets: `GET /__widget/<waiting|now|summary>.json`
 * on the Mac's phone host with `Authorization: Bearer <key>` and the one-time
 * `GET /__widget/install?t=`, answered by {@link phoneWidgetRows} before the phone gate's session
 * check, with no cookie. Wrong key, unknown id, a removed widget, an unexposed vault or a
 * temporary host all get one identical 404; failures per client IP have their own window here.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { localDesktop } from '../routes/agent-spawn-shared.js';
import { fromOwnerPage, ownerRefusalMessage } from '../routes/assistant.js';
import { fromKeptPhone, fromOwnerPhone } from '../handsfree-auth.js';
import { isMacExposed, isShareSocket, macOnFixedHost, macPublicOrigin } from '../phone-origin.js';
import { listVaults } from '../../lib/vaults.js';
import { listApps, projectOfRecord, type AppRecord } from '../../lib/apps/registry.js';
import { WIDGET_SIZES, type WidgetDoc, type WidgetSize } from '../../lib/apps/widget/doc.js';
import {
  boardSlots, dcEntryForKey, dcLabOf, dcSeeded, dcSourceKey, dcVaultOf, dcVaultRoot, DC_WIDGET_SIZES, isDcWidgetId, isThreadsDc, LAB_WIDGET_ID, labSourceKey,
  isOldCopy, SIGNIN_SCRIPT_V, markDcSeeded, markThreadsSeeded, materializeWidgetMap, newWidgetKey, placeDcWidget, readWidgetStore, reorderNamed, setDcKey, setWidgetSize, threadsSeeded, THREADS_ID,
  THREADS_SIZES, THREADS_SOURCE, unplaceByKey, unplaceDcWidget, type DcWidgetId, type ScriptV, type WidgetEntry, type WidgetStore,
} from '../../lib/apps/widget/store.js';
import type { FaceLook } from '../../lib/threads/widget-rows.js';
import type { AgentFace } from '../../lib/agents/figure.js';
import { agentFaces, agentsWidgetModel, phoneAgentRows, type AgentsWidgetModel, type PhoneAgentRow } from '../../lib/super/phone-agents.js';
import { superSanitizeOpts } from '../../lib/super/inbox.js';
import { mapLimit, roundFaceImage } from './threads-widget-images.js';
import { getInsight, isSafeInsightSlug, listInsights, readCache } from '../../lib/lab/store.js';
import { insightTtlMinutes, lastConfirmedMs } from '../../lib/lab/sync.js';
import { figureLabel, insightFallbackDoc, insightHeadline, labWidgetSizes, type InsightHeadline } from '../../lib/lab/widget-headline.js';
import { autoSyncSlugs } from '../../lib/lab/auto-sync.js';
import type { InsightManifest } from '../../lib/lab/types.js';
import { startLabSyncJob } from '../lab-sync-job.js';
import { phoneScript, phoneScriptName } from '../../lib/apps/widget/phone-script.js';
import { readSuperState, superStatePath } from '../../lib/super/store.js';
import { superDigestFor } from '../../lib/super/phone-mirror.js';
import { agendaRowLabel, agendaRowsFromDigest, dcWidgetDoc } from '../../lib/super/agenda-rows.js';
import { appWidgets, declStates, widgetBoardFace, widgetError } from './widget-service.js';
import { gonePage, installPage, pageLang, sendPage, type PageLang } from './widget-install-page.js';
import { bumpWidgets } from './widget-stamp.js';
import { attachWidgetGrant } from '../handsfree-auth.js';

/** The Super's title as the phone's Agenda names its own rows (C5). */
export const SUPER_TITLE = 'Super Agent';
/** Minutes between the Home Screen copy's reads of dreamcontext's widgets. */
const DC_EVERY = 15;
const TICKET_TTL_MS = 10 * 60_000;
const FAIL_WINDOW_MS = 10 * 60_000;
const FAIL_LIMIT = 30;
/** An insight widget's vault is synced at most this often by the tick (D7). */
const LAB_TICK_MS = 5 * 60_000;
const DC_WORDS: Readonly<Record<DcWidgetId, { title: string; unit: string; empty: string; line: string }>> = {
  waiting: { title: 'Waiting on you', unit: 'waiting', empty: 'Nothing waits on you', line: 'What the Agenda says waits on you' },
  now: { title: 'Now', unit: 'in progress', empty: 'Nothing in progress', line: "What the Super is on now" },
};

// ─── Deps (tests replace them) ──────────────────────────────────────────────

export interface BoardDeps {
  home: () => string;
  apps: () => AppRecord[];
  vaults: () => Array<{ name: string; path: string }>;
  exposed: (name: string) => boolean;
  fixedHost: () => boolean;
  phoneOrigin: () => string | null;
  readSuper: (contextRoot: string) => Promise<{ session: string | null; enabled: boolean } & Parameters<typeof superDigestFor>[1]>;
  superMtime: (contextRoot: string) => number;
  appFace: typeof widgetBoardFace;
  now: () => number;
  /** The agents of these projects as the phone's Chats list shows them (threads-sohbet-listesi C1). */
  agentRows: (vaults: ReadonlyArray<{ name: string; path: string }>) => Promise<PhoneAgentRow[]>;
  /** A face as a round PNG data URI (C3), null when it is not a real contained picture. */
  faceImage: (src: { kind: 'photo'; contextRoot: string; slug: string } | { kind: 'logo'; contextRoot: string }) => Promise<string | null>;
  /** One insight's manifest and headline (contained reads), or null when it is gone. */
  lab: (contextRoot: string, slug: string, now: number) => { manifest: InsightManifest; headline: InsightHeadline } | null;
  /** How many insights a vault has (the picker's project list). */
  labCount: (contextRoot: string) => number;
  /** Start an automatic sync of these insights (never forced). */
  labSync: (contextRoot: string, slugs: string[]) => void;
}

/** One insight's headline from the Lab store (D9): the same cache, `latest` and age as its Lab card. */
export function readLabHeadline(contextRoot: string, slug: string, now: number): { manifest: InsightManifest; headline: InsightHeadline } | null {
  const manifest = getInsight(contextRoot, slug);
  if (!manifest) return null;
  const cache = readCache(contextRoot, slug);
  return { manifest, headline: insightHeadline(manifest, cache, lastConfirmedMs(contextRoot, slug, cache), insightTtlMinutes(manifest), now) };
}

const realDeps: BoardDeps = {
  home: () => homedir(),
  apps: () => listApps(homedir()),
  vaults: () => listVaults(),
  exposed: (name) => isMacExposed(name),
  fixedHost: () => macOnFixedHost(),
  phoneOrigin: () => macPublicOrigin(),
  readSuper: (cr) => readSuperState(cr, 'main'),
  superMtime: (cr) => { try { return statSync(superStatePath(cr)).mtimeMs; } catch { return 0; } },
  appFace: widgetBoardFace,
  now: () => Date.now(),
  agentRows: (vaults) => phoneAgentRows(vaults, { sanitize: superSanitizeOpts() }),
  faceImage: roundFaceImage,
  lab: readLabHeadline,
  labCount: (cr) => listInsights(cr).length,
  labSync: (cr, slugs) => { startLabSyncJob(cr, { slugs }); },
};

let deps: BoardDeps = realDeps;
/**
 * One-time install tickets, tagged: a vault's ticket installs only that vault's source, the Threads
 * ticket only the Threads source, an insight's only that insight's (none can mint another's key).
 * `first`: the widget the owner pressed "Put on iPhone Home Screen" on; the script draws it by default.
 */
type Ticket =
  | { kind: 'vault'; root: string; exp: number; first?: DcWidgetId }
  | { kind: 'threads'; exp: number }
  | { kind: 'lab'; root: string; slug: string; exp: number };
const tickets = new Map<string, Ticket>();
/** When the tick last started a sync per vault root (D7). */
const labTicked = new Map<string, number>();

/** The widgets of a dc entry that are on, in board order (Waiting on you first). */
const dcOn = (entry: WidgetStore[string] | undefined): DcWidgetId[] =>
  (['waiting', 'now'] as const).filter((id) => entry?.widgets?.[id]?.on);
const fails = new Map<string, number[]>();

/** Tests only: replace the deps (null = the real ones) and clear tickets and fails. */
export function setBoardDepsForTests(next: Partial<BoardDeps> | null): void {
  deps = next ? { ...realDeps, ...next } : realDeps;
  tickets.clear();
  fails.clear();
  labTicked.clear();
}

// ─── Who asks, which vaults it sees ─────────────────────────────────────────

type Caller = 'desktop' | 'phone';

/** G0: the Mac's own page (writes: not cross-site) or the owner's phone session; a share socket never. */
function caller(req: IncomingMessage, write: boolean): Caller | null {
  if (isShareSocket(req)) return null;
  if (fromOwnerPhone(req)) return 'phone';
  if (localDesktop(req, write)) return 'desktop';
  return null;
}

/** G0 for a route that also serves the phone (the App widget routes too). */
export function widgetGate(req: IncomingMessage, res: ServerResponse, write: boolean): boolean {
  return gate(req, res, write) !== null;
}

function gate(req: IncomingMessage, res: ServerResponse, write: boolean): Caller | null {
  const c = caller(req, write);
  if (!c) sendError(res, 403, 'forbidden', 'Widgets are the owner\'s: open them in the dreamcontext app on the Mac or the paired phone.');
  return c;
}

/** G1: a key goes to a phone only from the owner's page or a KEPT phone. */
export function ownerInstallGate(req: IncomingMessage, res: ServerResponse): boolean {
  if (isShareSocket(req)) { sendError(res, 403, 'forbidden', 'Not here.'); return false; }
  if (fromOwnerPage(req)) return true;
  if (fromOwnerPhone(req)) {
    if (fromKeptPhone(req)) return true;
    sendError(res, 403, 'not_kept', 'Open dreamcontext from your Home Screen app to do this.');
    return false;
  }
  sendError(res, 403, 'owner_page_only', ownerRefusalMessage(req, 'Only the owner puts a widget on a phone, with a tap in the dreamcontext app.'));
  return false;
}

interface VaultView { name: string; path: string; root: string; contextRoot: string }

/** The vaults this caller sees (C6): registered, and on the phone exposed. */
function visibleVaults(c: Caller | 'rows'): VaultView[] {
  return deps.vaults()
    .filter((v) => c === 'desktop' || deps.exposed(v.name))
    .map((v) => ({ name: v.name, path: v.path, root: dcVaultRoot(v.path), contextRoot: join(v.path, '_dream_context') }));
}

// ─── The board ──────────────────────────────────────────────────────────────

export interface BoardItem {
  source: 'dc' | 'app';
  /** The source key: an App's hash or a vault's dc source key (not secret). */
  key: string;
  /** The vault (project) name. */
  vault: string;
  app?: { hash: string; slug: string; name: string; vault: string; installed: boolean; scriptV: ScriptV | null };
  id: string;
  title: string;
  size: WidgetSize;
  sizes: WidgetSize[];
  state: 'on' | 'changed' | 'stopped' | 'super_off';
  doc: WidgetDoc | null;
  image: string | null;
  fetchedAt: string | null;
  error: { code: string; text: string } | null;
  /** dreamcontext widgets: every row at its full width, and the number. */
  rows?: string[];
  count?: number;
  /** A Home Screen copy holds a key for this source. */
  installed: boolean;
  /** That copy predates the tap link: a tap on it opens Scriptable; adding it again fixes it. */
  oldCopy?: boolean;
  every: number;
  /** The agents widget (threads-sohbet-listesi D1, the old Threads widget's slot and key): its
   *  scope, and its faces (null: the agents could not be read). */
  scope?: 'threads';
  agents?: AgentsWidgetModel | null;
  /** An insight widget: its headline; `gone` = the insight was deleted; `hidden` = its project is
   *  not open to this device (no name, slug, title or number). */
  lab?: { slug: string; title: string; headline: InsightHeadline | null; gone?: true } | { hidden: true };
}

export interface Board { items: BoardItem[]; homeScreen: { dc: 'ok' | 'no_fixed_host' } }

/** `failed`: the Super could not be read; its zeros are not a fact (the Home Screen keeps its last copy). */
interface DcFacts { handed: boolean; enabled: boolean; waiting: string[]; waitingCount: number; now: string[]; failed?: true }

/** One vault's Super read once per request: handed over (ever), on now, its Agenda rows. */
function superReader(): (v: VaultView) => Promise<DcFacts> {
  const cache = new Map<string, Promise<DcFacts>>();
  return (v) => {
    let p = cache.get(v.contextRoot);
    if (!p) {
      p = (async () => {
        try {
          const state = await deps.readSuper(v.contextRoot);
          const rows = agendaRowsFromDigest(superDigestFor(v.contextRoot, state), SUPER_TITLE, deps.now());
          return {
            handed: typeof state.session === 'string' && state.session !== '',
            enabled: state.enabled === true,
            waiting: rows.waiting.map((r) => agendaRowLabel(r, SUPER_TITLE)),
            waitingCount: rows.waitingCount,
            now: rows.now.map((r) => agendaRowLabel(r, SUPER_TITLE)),
          };
        } catch {
          return { handed: false, enabled: false, waiting: [], waitingCount: 0, now: [], failed: true };
        }
      })();
      cache.set(v.contextRoot, p);
    }
    return p;
  };
}

function dcDoc(id: DcWidgetId, f: DcFacts): { doc: WidgetDoc; rows: string[]; count: number } {
  const rows = id === 'waiting' ? f.waiting : f.now;
  const count = id === 'waiting' ? f.waitingCount : f.now.length;
  return { doc: dcWidgetDoc(id, rows, count, DC_WORDS[id]), rows: rows.slice(0, 6), count };
}

const sizeOf = (asked: WidgetSize | undefined, sizes: readonly WidgetSize[]): WidgetSize => (asked && sizes.includes(asked) ? asked : sizes[0]);

/** D3: the first board that finds a vault with its Super on gets `Waiting on you` (medium) and `Now` (small), once. */
async function seed(vaults: readonly VaultView[], facts: (v: VaultView) => Promise<DcFacts>): Promise<void> {
  const home = deps.home();
  if (dcSeeded(home)) return;
  let best: VaultView | null = null;
  let bestAt = -1;
  for (const v of vaults) {
    const f = await facts(v);
    // A Super that cannot be read is not "off": seed later, never the wrong project now.
    if (f.failed) return;
    if (!f.enabled) continue;
    const at = deps.superMtime(v.contextRoot);
    if (at > bestAt) { best = v; bestAt = at; }
  }
  if (!best) return;
  // Now first, so Waiting on you lands on top.
  placeDcWidget(home, best.path, 'now', 'small');
  placeDcWidget(home, best.path, 'waiting', 'medium');
  markDcSeeded(home);
  bumpWidgets();
}

/** threads-widget D8: the first board that sees at least one project puts Threads (medium) on top, once. */
function seedThreads(vaults: readonly VaultView[]): void {
  const home = deps.home();
  if (!vaults.length || threadsSeeded(home)) return;
  placeDcWidget(home, 'threads', THREADS_ID, 'medium');
  markThreadsSeeded(home);
  bumpWidgets();
}

/** The agents widget's words (D5: the old Threads widget's slot, its gallery name now "Agents"). */
export const THREADS_WORDS = { title: 'Agents', line: 'Quick access to your agents', failed: 'Your agents could not be read.' } as const;

/** The agents model of the projects a caller sees (D1-D4); null when they could not be read. */
async function agentsModelFor(vaults: readonly VaultView[]): Promise<AgentsWidgetModel | null> {
  try { return agentsWidgetModel(agentFaces(await deps.agentRows(vaults.map((v) => ({ name: v.name, path: v.path }))))); } catch { return null; }
}

function threadsItem(slotSize: BoardItem['size'] | undefined, entry: WidgetEntry, model: AgentsWidgetModel | null): BoardItem {
  const sizes = [...THREADS_SIZES];
  return {
    source: 'dc', key: THREADS_SOURCE, vault: '', scope: 'threads', id: THREADS_ID, title: THREADS_WORDS.title,
    size: sizeOf(slotSize, sizes), sizes, state: 'on', doc: null, image: null,
    fetchedAt: model ? new Date(deps.now()).toISOString() : null,
    error: model ? null : { code: 'read_failed', text: THREADS_WORDS.failed },
    count: model ? model.faces.reduce((n, f) => n + f.n, 0) : 0, agents: model,
    installed: !!entry.keySha256, oldCopy: isOldCopy(entry, SIGNIN_SCRIPT_V), every: DC_EVERY,
  };
}

/**
 * An App widget sent to the phone before the board existed (the old single `widget`, consent in
 * `on` + `since`, no per-widget map) has no board slot: `boardSlots` reads the map only, while the
 * gallery's `servable` already calls it on, so it showed "Added" and was never on the board (owner
 * 2026-12-12: Halo Lamba and Wallet). Its map is written out once, with the consent it already has
 * (`materializeWidgetMap`: the same step the Mac's App sheet takes on its first open). Only on a
 * read that may write (the phone, the Mac's own page). Exported for the tests.
 */
export function writeLegacyMaps(home: string, apps: readonly AppRecord[]): void {
  const store = readWidgetStore(home);
  for (const rec of apps) {
    const e = store[rec.hash];
    if (!e?.on || e.dc || e.widgets !== undefined) continue;
    try { materializeWidgetMap(home, rec.hash, declStates(appWidgets(rec, e))); } catch { /* the next read tries again */ }
  }
}

export async function buildBoard(c: Caller, opts: { seed?: boolean } = {}): Promise<Board> {
  const vaults = visibleVaults(c);
  const facts = superReader();
  if (opts.seed) {
    try { await seed(vaults, facts); } catch { /* the board still answers */ }
    try { seedThreads(vaults); } catch { /* the board still answers */ }
    try { writeLegacyMaps(deps.home(), deps.apps()); } catch { /* the board still answers */ }
  }
  const home = deps.home();
  const store = readWidgetStore(home);
  const apps = deps.apps();
  const items: BoardItem[] = [];
  for (const slot of boardSlots(store)) {
    const entry = store[slot.source];
    if (entry.dc && isThreadsDc(entry.dc)) {
      // Threads spans every project the caller sees; with none, there is nothing to show.
      if (slot.id !== THREADS_ID || slot.source !== THREADS_SOURCE || !vaults.length) continue;
      items.push(threadsItem(slot.size, entry, await agentsModelFor(vaults)));
      continue;
    }
    const lab = dcLabOf(entry);
    if (lab) {
      if (slot.id !== LAB_WIDGET_ID) continue;
      const base = { source: 'dc' as const, key: slot.source, id: LAB_WIDGET_ID, state: 'on' as const, doc: null, image: null, error: null, installed: !!entry.keySha256, oldCopy: isOldCopy(entry, SIGNIN_SCRIPT_V), every: DC_EVERY };
      const v = vaults.find((x) => x.root === lab.vault);
      if (!v) {
        const size = slot.size ?? 'medium';
        items.push({ ...base, vault: '', title: '', size, sizes: [size], fetchedAt: null, lab: { hidden: true } });
        continue;
      }
      const r = deps.lab(v.contextRoot, lab.slug, deps.now());
      if (!r) {
        const sizes: WidgetSize[] = ['small', 'medium'];
        items.push({ ...base, vault: v.name, title: lab.slug, size: sizeOf(slot.size, sizes), sizes, fetchedAt: null, lab: { slug: lab.slug, title: lab.slug, headline: null, gone: true } });
        continue;
      }
      const sizes = labWidgetSizes(r.manifest.render);
      items.push({ ...base, vault: v.name, title: r.headline.title, size: sizeOf(slot.size, sizes), sizes, fetchedAt: r.headline.lastOkAt, lab: { slug: lab.slug, title: r.headline.title, headline: r.headline } });
      continue;
    }
    const root = dcVaultOf(entry);
    if (root) {
      if (!isDcWidgetId(slot.id)) continue;
      const v = vaults.find((x) => x.root === root);
      if (!v) continue;
      const f = await facts(v);
      const sizes = [...DC_WIDGET_SIZES[slot.id]];
      const d = dcDoc(slot.id, f);
      items.push({
        source: 'dc', key: slot.source, vault: v.name, id: slot.id, title: DC_WORDS[slot.id].title,
        size: sizeOf(slot.size, sizes), sizes, state: f.enabled ? 'on' : 'super_off', doc: d.doc, image: null,
        fetchedAt: new Date(deps.now()).toISOString(), error: null, rows: d.rows, count: d.count,
        installed: !!entry.keySha256, oldCopy: isOldCopy(entry, SIGNIN_SCRIPT_V), every: DC_EVERY,
      });
      continue;
    }
    const rec = apps.find((a) => a.hash === slot.source);
    if (!rec) continue;
    const vault = projectOfRecord(home, rec)?.vault;
    if (!vault || !vaults.some((v) => v.name === vault)) continue;
    const a = appWidgets(rec, entry);
    const w = a?.widgets.find((x) => x.decl.id === slot.id);
    if (!a || !w || w.state === 'off') continue;
    const face = w.state === 'on' ? deps.appFace(rec.hash, w.decl.id) : { fetchedAt: null, doc: null, error: null, image: null };
    const sizes = [...w.decl.sizes];
    items.push({
      source: 'app', key: rec.hash, vault,
      app: { hash: rec.hash, slug: rec.slug, name: a.name, vault, installed: !!entry.keySha256, scriptV: entry.keySha256 ? entry.scriptV ?? 1 : null },
      id: w.decl.id, title: w.decl.title, size: sizeOf(slot.size, sizes), sizes,
      state: rec.stoppedByOwner ? 'stopped' : w.state === 'changed' ? 'changed' : 'on',
      doc: face.doc, image: face.image, fetchedAt: face.fetchedAt, error: face.error,
      installed: !!entry.keySha256, oldCopy: isOldCopy(entry, SIGNIN_SCRIPT_V), every: w.decl.every,
    });
  }
  return { items, homeScreen: { dc: deps.fixedHost() ? 'ok' : 'no_fixed_host' } };
}

// ─── The gallery ────────────────────────────────────────────────────────────

export interface GallerySource {
  source: 'dc' | 'app';
  key: string;
  name: string;
  vault: string;
  slug?: string;
  running?: boolean;
  /** The Threads source: a static row (no count, no scan), the first of the first dreamcontext group. */
  scope?: 'threads';
  widgets: Array<{ id: string; title: string; line: string; sizes: WidgetSize[]; every: number; added: boolean; state?: 'on' | 'changed' | 'off'; doc?: WidgetDoc | null; rows?: string[]; count?: number }>;
}

/** A project the Insight picker offers (D4): visible, with at least one insight. */
export interface InsightProject { vault: string; count: number }

export async function buildGallery(c: Caller, opts: { seed?: boolean } = {}): Promise<{ sources: GallerySource[]; insightProjects: InsightProject[] }> {
  const vaults = visibleVaults(c);
  const facts = superReader();
  const home = deps.home();
  // "Added" must mean on the board: an old App widget gets its board slot before it is listed.
  if (opts.seed) { try { writeLegacyMaps(home, deps.apps()); } catch { /* the gallery still answers */ } }
  const store = readWidgetStore(home);
  const sources: GallerySource[] = [];
  // D9: Threads once, static (no scan when the gallery opens), while the caller sees a project.
  if (vaults.length) {
    sources.push({
      source: 'dc', key: THREADS_SOURCE, scope: 'threads', name: 'dreamcontext', vault: '',
      widgets: [{ id: THREADS_ID, title: THREADS_WORDS.title, line: THREADS_WORDS.line, sizes: [...THREADS_SIZES], every: DC_EVERY, added: !!(isThreadsDc(store[THREADS_SOURCE]?.dc) && store[THREADS_SOURCE]?.widgets?.[THREADS_ID]?.on) }],
    });
  }
  for (const v of vaults) {
    const f = await facts(v);
    if (!f.handed) continue;
    const key = dcSourceKey(v.path);
    const entry = dcVaultOf(store[key]) ? store[key] : undefined;
    sources.push({
      source: 'dc', key, name: 'dreamcontext', vault: v.name,
      widgets: (['waiting', 'now'] as const).map((id) => {
        const d = dcDoc(id, f);
        return { id, title: DC_WORDS[id].title, line: DC_WORDS[id].line, sizes: [...DC_WIDGET_SIZES[id]], every: DC_EVERY, added: !!entry?.widgets?.[id]?.on, doc: d.doc, rows: d.rows, count: d.count };
      }),
    });
  }
  for (const rec of deps.apps()) {
    const vault = projectOfRecord(home, rec)?.vault;
    if (!vault || !vaults.some((v) => v.name === vault)) continue;
    const a = appWidgets(rec, store[rec.hash]?.dc ? undefined : store[rec.hash]);
    if (!a) continue;
    sources.push({
      source: 'app', key: rec.hash, name: a.name, vault, slug: rec.slug, running: !rec.stoppedByOwner,
      widgets: a.widgets.map((w) => ({ id: w.decl.id, title: w.decl.title, line: '', sizes: [...w.decl.sizes], every: w.decl.every, added: w.state !== 'off', state: w.state })),
    });
  }
  const insightProjects: InsightProject[] = [];
  for (const v of vaults) {
    let count = 0;
    try { count = deps.labCount(v.contextRoot); } catch { count = 0; }
    if (count > 0) insightProjects.push({ vault: v.name, count });
  }
  return { sources, insightProjects };
}

// ─── Routes ─────────────────────────────────────────────────────────────────

/** A widget's stored error line is worded for the screen that asked (the phone or the Mac). */
function answer(res: ServerResponse, body: unknown): void {
  const items = (body as { items?: Array<{ error?: { code: string; text: string } | null }> } | null)?.items;
  const out = items ? { ...(body as object), items: items.map((i) => (i.error ? { ...i, error: widgetError(i.error, pageLang(res.req ?? { headers: {} })) } : i)) } : body;
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, out);
}

export async function handleWidgetBoardGet(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const c = gate(req, res, false);
  if (!c) return;
  // The first seed writes the store: only the phone or the Mac's own page (not a cross-site GET).
  answer(res, await buildBoard(c, { seed: c === 'phone' || caller(req, true) !== null }));
}

export async function handleWidgetGalleryGet(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const c = gate(req, res, false);
  if (!c) return;
  answer(res, await buildGallery(c, { seed: c === 'phone' || caller(req, true) !== null }));
}

const KEY_RE = /^[0-9a-f]{16}$/;
const ID_RE = /^[a-z][a-z0-9-]{0,23}$/;

/** `POST /api/widgets/board {items:[{key,id}]}`: every named widget must be on this caller's board, else 403 and nothing written. */
export async function handleWidgetBoardOrder(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const c = gate(req, res, true);
  if (!c) return;
  const body = (await parseJsonBody(req)) ?? {};
  const raw = Array.isArray(body.items) ? body.items : null;
  if (!raw || !raw.length || raw.length > 200) { sendError(res, 400, 'bad_body', 'Send {"items": [{"key": "<source>", "id": "<widget>"}, …]}.'); return; }
  const named: Array<{ source: string; id: string }> = [];
  for (const it of raw) {
    const o = it as Record<string, unknown> | null;
    if (!o || typeof o.key !== 'string' || !KEY_RE.test(o.key) || typeof o.id !== 'string' || !ID_RE.test(o.id)) { sendError(res, 400, 'bad_body', 'Each item is {"key", "id"}.'); return; }
    named.push({ source: o.key, id: o.id });
  }
  const board = await buildBoard(c);
  if (!named.every((n) => board.items.some((i) => i.key === n.source && i.id === n.id))) { sendError(res, 403, 'not_on_board', 'A named widget is not on your board.'); return; }
  if (!reorderNamed(deps.home(), named)) { sendError(res, 409, 'not_on_board', 'A named widget is no longer on.'); return; }
  bumpWidgets();
  answer(res, await buildBoard(c));
}

/** `POST /api/widgets/size {key,id,size}`: only one of the widget's allowed sizes. */
export async function handleWidgetBoardSize(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const c = gate(req, res, true);
  if (!c) return;
  const body = (await parseJsonBody(req)) ?? {};
  const { key, id, size } = body as Record<string, unknown>;
  if (typeof key !== 'string' || !KEY_RE.test(key) || typeof id !== 'string' || !ID_RE.test(id) || typeof size !== 'string' || !(WIDGET_SIZES as readonly string[]).includes(size)) {
    sendError(res, 400, 'bad_body', 'Send {"key", "id", "size": "small"|"medium"|"large"}.');
    return;
  }
  const board = await buildBoard(c);
  const item = board.items.find((i) => i.key === key && i.id === id);
  if (!item) { sendError(res, 403, 'not_on_board', 'That widget is not on your board.'); return; }
  if (!setWidgetSize(deps.home(), key, id, size as WidgetSize, item.sizes)) { sendError(res, 400, 'size_not_allowed', `${item.title} comes in ${item.sizes.join(', ')}.`); return; }
  bumpWidgets();
  answer(res, await buildBoard(c));
}

function vaultOf(c: Caller, name: unknown, res: ServerResponse): VaultView | null {
  const v = typeof name === 'string' ? visibleVaults(c).find((x) => x.name === name) : undefined;
  if (!v) { sendError(res, 403, 'vault_not_shown', 'That project is not open to this device.'); return null; }
  return v;
}

/** `POST /api/widgets/dc {vault, id, on}`: one of dreamcontext's own widgets added (on top) or removed. */
export async function handleDcToggle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const c = gate(req, res, true);
  if (!c) return;
  const body = (await parseJsonBody(req)) ?? {};
  // The Threads widget (threads-widget T3): `{scope:'threads', on}`, no vault.
  if (body.scope !== undefined) {
    if (body.scope !== 'threads' || typeof body.on !== 'boolean') { sendError(res, 400, 'bad_body', 'Send {"scope": "threads", "on": true|false}.'); return; }
    if (body.on) {
      if (!visibleVaults(c).length) { sendError(res, 409, 'no_project', 'No project is open to this device.'); return; }
      const size = typeof body.size === 'string' && (THREADS_SIZES as readonly string[]).includes(body.size) ? (body.size as WidgetSize) : 'medium';
      placeDcWidget(deps.home(), 'threads', THREADS_ID, size);
    } else {
      unplaceDcWidget(deps.home(), 'threads', THREADS_ID);
    }
    bumpWidgets();
    answer(res, await buildBoard(c));
    return;
  }
  // An insight widget is added by project and slug, and removed by its source key (its card may be
  // gone or its project hidden, so it is never looked up by name).
  if (body.lab !== undefined) {
    const lab = body.lab as { vault?: unknown; slug?: unknown } | null;
    if (body.on !== true || !lab || typeof lab !== 'object' || typeof lab.slug !== 'string' || !isSafeInsightSlug(lab.slug)) {
      sendError(res, 400, 'bad_body', 'Send {"lab": {"vault", "slug"}, "on": true}.');
      return;
    }
    const v = vaultOf(c, lab.vault, res);
    if (!v) return;
    const r = deps.lab(v.contextRoot, lab.slug, deps.now());
    if (!r) { sendError(res, 404, 'insight_not_found', 'That insight is not in this project.'); return; }
    placeDcWidget(deps.home(), { lab: { vault: v.path, slug: lab.slug } }, LAB_WIDGET_ID, sizeOf('medium', labWidgetSizes(r.manifest.render)));
    bumpWidgets();
    answer(res, await buildBoard(c));
    return;
  }
  if (typeof body.key === 'string') {
    if (!KEY_RE.test(body.key) || body.id !== LAB_WIDGET_ID || body.on !== false) { sendError(res, 400, 'bad_body', 'Send {"key", "id": "insight", "on": false}.'); return; }
    const board = await buildBoard(c);
    if (!board.items.some((i) => i.key === body.key && i.id === LAB_WIDGET_ID && i.lab)) { sendError(res, 403, 'not_on_board', 'That widget is not on your board.'); return; }
    unplaceByKey(deps.home(), body.key, LAB_WIDGET_ID);
    bumpWidgets();
    answer(res, await buildBoard(c));
    return;
  }
  if (!isDcWidgetId(body.id) || typeof body.on !== 'boolean') { sendError(res, 400, 'bad_body', 'Send {"vault", "id": "waiting"|"now", "on": true|false}.'); return; }
  const v = vaultOf(c, body.vault, res);
  if (!v) return;
  if (body.on) {
    if (!(await superReader()(v)).handed) { sendError(res, 409, 'super_off', 'This project has no Super Agent yet.'); return; }
    const size = typeof body.size === 'string' && (WIDGET_SIZES as readonly string[]).includes(body.size) ? (body.size as WidgetSize) : undefined;
    placeDcWidget(deps.home(), v.path, body.id, size);
  } else {
    unplaceDcWidget(deps.home(), v.path, body.id);
  }
  bumpWidgets();
  answer(res, await buildBoard(c));
}

/**
 * `POST /api/widgets/dc/install {vault, id?}` (G1, D6): a one-time page on the Mac's fixed phone host.
 * `id`: the widget pressed; its Home Screen copy draws that one with an empty Parameter.
 */
export async function handleDcInstall(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const c = caller(req, true);
  if (!c) { sendError(res, 403, 'forbidden', 'Not here.'); return; }
  if (!ownerInstallGate(req, res)) return;
  const body = (await parseJsonBody(req)) ?? {};
  if (body.lab !== undefined) { await labInstall(c, body.lab, res); return; }
  if (body.scope !== undefined) {
    if (body.scope !== 'threads') { sendError(res, 400, 'bad_body', 'Send {"scope": "threads"}.'); return; }
    const entry = readWidgetStore(deps.home())[THREADS_SOURCE];
    if (!isThreadsDc(entry?.dc) || !entry?.on || !entry.widgets?.[THREADS_ID]?.on) { sendError(res, 409, 'widget_off', 'Add the Threads widget first.'); return; }
    if (!visibleVaults(c).length) { sendError(res, 409, 'no_project', 'No project is open to this device.'); return; }
    const origin = deps.phoneOrigin();
    if (!deps.fixedHost() || !origin) { sendError(res, 409, 'no_fixed_host', "Needs your Mac's fixed address. It is on a temporary one now."); return; }
    const now = deps.now();
    for (const [k, t] of tickets) if (t.kind === 'threads' || t.exp <= now) tickets.delete(k);
    const ticket = randomBytes(16).toString('hex');
    tickets.set(ticket, { kind: 'threads', exp: now + TICKET_TTL_MS });
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, { url: `${origin}/__widget/install?t=${ticket}`, expiresAt: new Date(now + TICKET_TTL_MS).toISOString() });
    return;
  }
  const v = vaultOf(c, body.vault, res);
  if (!v) return;
  const entry = readWidgetStore(deps.home())[dcSourceKey(v.path)];
  if (!dcVaultOf(entry) || !entry!.on) { sendError(res, 409, 'widget_off', 'Add one of its widgets first.'); return; }
  if (body.id !== undefined && !isDcWidgetId(body.id)) { sendError(res, 400, 'bad_body', 'Send {"vault", "id": "waiting"|"now"}.'); return; }
  const first = body.id as DcWidgetId | undefined;
  if (first && !dcOn(entry).includes(first)) { sendError(res, 409, 'widget_off', 'Add this widget first.'); return; }
  const origin = deps.phoneOrigin();
  if (!deps.fixedHost() || !origin) { sendError(res, 409, 'no_fixed_host', "Needs your Mac's fixed address. It is on a temporary one now."); return; }
  const now = deps.now();
  for (const [k, t] of tickets) if ((t.kind === 'vault' && t.root === v.root) || t.exp <= now) tickets.delete(k);
  const ticket = randomBytes(16).toString('hex');
  tickets.set(ticket, { kind: 'vault', root: v.root, exp: now + TICKET_TTL_MS, first });
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, { url: `${origin}/__widget/install?t=${ticket}`, expiresAt: new Date(now + TICKET_TTL_MS).toISOString() });
}

/** `POST /api/widgets/dc/install {lab:{vault, slug}}`: one insight's Home Screen copy (I4). */
async function labInstall(c: Caller, raw: unknown, res: ServerResponse): Promise<void> {
  const lab = raw as { vault?: unknown; slug?: unknown } | null;
  if (!lab || typeof lab !== 'object' || typeof lab.slug !== 'string' || !isSafeInsightSlug(lab.slug)) { sendError(res, 400, 'bad_body', 'Send {"lab": {"vault", "slug"}}.'); return; }
  const v = vaultOf(c, lab.vault, res);
  if (!v) return;
  const entry = readWidgetStore(deps.home())[labSourceKey(v.path, lab.slug)];
  if (dcLabOf(entry)?.slug !== lab.slug || !entry!.on || !entry!.widgets?.[LAB_WIDGET_ID]?.on) { sendError(res, 409, 'widget_off', 'Add this widget first.'); return; }
  if (!deps.lab(v.contextRoot, lab.slug, deps.now())) { sendError(res, 404, 'insight_not_found', 'That insight is not in this project.'); return; }
  const origin = deps.phoneOrigin();
  if (!deps.fixedHost() || !origin) { sendError(res, 409, 'no_fixed_host', "Needs your Mac's fixed address. It is on a temporary one now."); return; }
  const now = deps.now();
  for (const [k, t] of tickets) if ((t.kind === 'lab' && t.root === v.root && t.slug === lab.slug) || t.exp <= now) tickets.delete(k);
  const ticket = randomBytes(16).toString('hex');
  tickets.set(ticket, { kind: 'lab', root: v.root, slug: lab.slug, exp: now + TICKET_TTL_MS });
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, { url: `${origin}/__widget/install?t=${ticket}`, expiresAt: new Date(now + TICKET_TTL_MS).toISOString() });
}

// ─── The sync driver (D7, I5) ────────────────────────────────────────────────

/**
 * One pass: for each visible vault with insight widgets on, at most once per 5 minutes, start an
 * AUTOMATIC sync of those insights (TTL and error backoff stay the sync's own gate; a manual-only
 * insight is never named). Nothing runs while dreamcontext is closed.
 */
export function labWidgetTick(): void {
  const store = readWidgetStore(deps.home());
  const byRoot = new Map<string, Set<string>>();
  for (const e of Object.values(store)) {
    const lab = dcLabOf(e);
    if (!lab || !e.on || !e.widgets?.[LAB_WIDGET_ID]?.on || !isSafeInsightSlug(lab.slug)) continue;
    const set = byRoot.get(lab.vault) ?? new Set<string>();
    set.add(lab.slug);
    byRoot.set(lab.vault, set);
  }
  const now = deps.now();
  for (const v of visibleVaults('rows')) {
    const slugs = byRoot.get(v.root);
    if (!slugs?.size) continue;
    if (now - (labTicked.get(v.root) ?? Number.NEGATIVE_INFINITY) < LAB_TICK_MS) continue;
    labTicked.set(v.root, now);
    const auto = autoSyncSlugs(v.contextRoot, [...slugs]);
    // An empty list would start a sync of the WHOLE board: never.
    if (!auto.length) continue;
    try { deps.labSync(v.contextRoot, auto); } catch { /* the next pass tries again */ }
  }
}

let labTimer: NodeJS.Timeout | null = null;

/** With the desktop server: the insight widgets' sync driver, once a minute (each vault ≤ once / 5 min). */
export function startLabWidgetTicker(): void {
  if (labTimer) return;
  labTimer = setInterval(() => { try { labWidgetTick(); } catch { /* next minute */ } }, 60_000);
  labTimer.unref?.();
  try { labWidgetTick(); } catch { /* next minute */ }
}

export function stopLabWidgetTicker(): void {
  if (labTimer) clearInterval(labTimer);
  labTimer = null;
}

// ─── G6: the Home Screen copy on the Mac's phone host ───────────────────────

const JSON_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Type': 'application/json; charset=utf-8' };

function sendRows(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { ...JSON_HEADERS, 'Content-Length': String(Buffer.byteLength(text)) });
  res.end(text);
}

const gone = (res: ServerResponse): void => sendRows(res, 404, { error: 'not_found' });

function blocked(ip: string): boolean {
  const now = deps.now();
  const h = (fails.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
  if (h.length) fails.set(ip, h); else fails.delete(ip);
  return h.length >= FAIL_LIMIT;
}

function failed(ip: string): void {
  const h = fails.get(ip) ?? [];
  h.push(deps.now());
  fails.set(ip, h.slice(-FAIL_LIMIT));
  if (fails.size > 5000) fails.delete(fails.keys().next().value as string);
}

/** The vault a dc entry names, while it is registered and exposed (C6), else null. */
function liveVault(store: WidgetStore, source: string): VaultView | null {
  const vault = dcVaultOf(store[source]);
  if (!vault) return null;
  return visibleVaults('rows').find((v) => v.root === vault && dcSourceKey(v.path) === source) ?? null;
}

// ─── The agents widget's Home Screen answer (threads-sohbet-listesi C2) ───────

/** A face as the Scriptable copy draws it: a round picture key into `imgs`, else the figure, else initials. */
export interface HomeLook { img?: string; figure?: AgentFace; initials: string; tone: number }
/** One face of the Home Screen copy: names and counts only, and the phone link it opens as data. */
export interface HomeAgent { name: string; kind: 'super' | 'member'; n: number; asking: boolean; look: HomeLook; open: string }
export interface HomeAgents { faces: HomeAgent[]; more: number }
/**
 * The answer an older copy of the script still draws (D5, the copy already on his phone): the same
 * agents as faces with their counts, initials only (its own corner paint would bake a colour), no
 * posts. `count` is only its "anything to draw" test: the faces' number, never an unread figure.
 */
export interface HomeThreadsCompat {
  count: number;
  priority: boolean;
  more: number;
  faces: Array<{ who: string; project: string; n: number; priority: boolean; look: { initials: string; tone: number } }>;
  posts: [];
}

/** The answer's ceiling: round pictures are dropped, last face first, until it fits. */
export const THREADS_PAYLOAD_MAX = 640 * 1024;

function initialsTone(who: string): { initials: string; tone: number } {
  const letters = who.trim().split(/\s+/).filter(Boolean).map((w) => Array.from(w).find((ch) => /\p{L}|\p{N}/u.test(ch)) ?? '').filter(Boolean).slice(0, 2).join('');
  let h = 0;
  for (const ch of who) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return { initials: (letters || '?').toLocaleUpperCase(), tone: h % 8 };
}

/**
 * The Home Screen copy of the agents model: no path, no file name, no message text (names and
 * counts only). Photos and logos become keys into `imgs`: ROUND PNGs made on the Mac (C3), so the
 * script never paints a corner. `open` is data the script checks and builds its own link from.
 */
async function homeAgents(model: AgentsWidgetModel, vaults: readonly VaultView[]): Promise<{ agents: HomeAgents; compat: HomeThreadsCompat; imgs: Record<string, string> }> {
  const rootOf = (project: string) => vaults.find((v) => v.name === project)?.contextRoot ?? null;
  const jobs: Array<{ key: string; src: Parameters<BoardDeps['faceImage']>[0] }> = [];
  const look = (l: FaceLook, who: string, project: string): HomeLook => {
    const base = initialsTone(who);
    const cr = rootOf(project);
    const want = (src: Parameters<BoardDeps['faceImage']>[0]): string => { const key = `i${jobs.length}`; jobs.push({ key, src }); return key; };
    if ('photo' in l) return { ...base, ...(l.figure ? { figure: l.figure } : {}), ...(cr ? { img: want({ kind: 'photo', contextRoot: cr, slug: l.photo.slug }) } : {}) };
    if ('figure' in l) return { ...base, figure: l.figure };
    if ('logo' in l) return { ...base, ...(cr ? { img: want({ kind: 'logo', contextRoot: cr }) } : {}) };
    return { initials: l.initials, tone: l.tone };
  };
  const faces: HomeAgent[] = model.faces.map((f) => ({ name: f.name, kind: f.kind, n: f.n, asking: f.asking, look: look(f.look, f.name, f.vault), open: f.open }));
  const made = await mapLimit(jobs, 2, async (j) => ({ key: j.key, uri: await deps.faceImage(j.src) }));
  const imgs: Record<string, string> = {};
  for (const m of made) if (m.uri && m.uri.startsWith('data:image/png;base64,')) imgs[m.key] = m.uri;
  // A face whose picture did not come draws its figure or initials: its key leaves the answer.
  for (const f of faces) if (f.look.img && !imgs[f.look.img]) delete f.look.img;
  const compat: HomeThreadsCompat = {
    count: faces.length, priority: faces.some((f) => f.asking), more: model.more,
    faces: model.faces.slice(0, 8).map((f) => ({ who: f.name, project: f.vault, n: f.n, priority: f.asking, look: initialsTone(f.name) })),
    posts: [],
  };
  return { agents: { faces, more: model.more }, compat, imgs };
}

async function threadsRows(res: ServerResponse, entry: WidgetEntry, asked: string, lang: PageLang): Promise<void> {
  if ((asked !== THREADS_ID && asked !== 'summary') || !deps.fixedHost() || !entry.widgets?.[THREADS_ID]?.on) { gone(res); return; }
  const vaults = visibleVaults('rows');
  if (!vaults.length) { gone(res); return; }
  const widget = { id: THREADS_ID, title: THREADS_WORDS.title, sizes: [...THREADS_SIZES], every: DC_EVERY };
  // `v: 1` stays: the copy already on his phone reads only v1 answers (D5, no step for him).
  const head = { v: 1, kind: 'agents', app: { name: 'dreamcontext' }, widget, every: DC_EVERY };
  const model = await agentsModelFor(vaults);
  // A failed read sends no faces: the script draws its last good copy, never an empty grid.
  if (!model) { sendRows(res, 200, { ...head, fetchedAt: null, agents: null, threads: null, error: widgetError({ code: 'read_failed', text: '' }, lang) }); return; }
  const { agents, compat, imgs } = await homeAgents(model, vaults);
  const body = { ...head, fetchedAt: new Date(deps.now()).toISOString(), agents, threads: compat, imgs };
  const keys = Object.keys(imgs);
  while (keys.length && Buffer.byteLength(JSON.stringify(body)) > THREADS_PAYLOAD_MAX) {
    const k = keys.pop()!;
    delete imgs[k];
    for (const f of agents.faces) if (f.look.img === k) delete f.look.img;
  }
  sendRows(res, 200, body);
}

async function threadsInstall(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
  const lang = pageLang(req);
  const origin = deps.phoneOrigin();
  const entry = readWidgetStore(deps.home())[THREADS_SOURCE];
  if (!isThreadsDc(entry?.dc) || !entry?.on || !entry.widgets?.[THREADS_ID]?.on || !visibleVaults('rows').length || !deps.fixedHost() || !origin) {
    failed(ip); sendPage(res, 410, gonePage(lang), true); return;
  }
  // The script keeps its old name: saved over the copy he has, his widget picks it up with no step.
  const name = 'dreamcontext Threads';
  const key = newWidgetKey();
  let script: string;
  try {
    script = phoneScript({ origin, fixed: true, key, every: DC_EVERY, name, appKey: THREADS_SOURCE, first: THREADS_ID, tap: origin });
  } catch { sendPage(res, 410, gonePage(lang), true); return; }
  if (!setDcKey(deps.home(), 'threads', key)) { sendPage(res, 410, gonePage(lang), true); return; }
  bumpWidgets();
  sendPage(res, 200, installPage({
    what: THREADS_WORDS.title,
    scriptName: phoneScriptName(name),
    script,
    params: [{ id: THREADS_ID, title: THREADS_WORDS.title }],
    first: THREADS_ID,
    lang,
  }), true);
}

/**
 * The phone gate's first look (G6): true = this request was a `/__widget/*` path and is answered.
 * GET only; anything else under `/__widget/` is the same 404.
 */
export function phoneWidgetRows(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
  if (pathname !== '/__widget' && !pathname.startsWith('/__widget/')) return false;
  req.resume();
  void answerRows(req, res, pathname).catch(() => { if (!res.headersSent) gone(res); else res.destroy(); });
  return true;
}

async function answerRows(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  const ipRaw = req.headers['cf-connecting-ip'];
  const ip = typeof ipRaw === 'string' && ipRaw.trim() ? ipRaw.trim() : null;
  if (method !== 'GET' || !ip) { gone(res); return; }
  if (blocked(ip)) { res.setHeader('Retry-After', String(FAIL_WINDOW_MS / 1000)); sendRows(res, 429, { error: 'slow_down' }); return; }
  if (pathname === '/__widget/install') { await installRows(req, res, ip); return; }
  const m = /^\/__widget\/(waiting|now|threads|insight|summary)\.json$/.exec(pathname);
  const key = /^Bearer ([A-Za-z0-9_-]{20,128})$/.exec(String(req.headers.authorization ?? ''))?.[1] ?? '';
  const store = readWidgetStore(deps.home());
  const hit = key ? dcEntryForKey(store, key) : null;
  if (!hit) { failed(ip); gone(res); return; }
  if (!m) { gone(res); return; }
  // A sign-in grant rides every keyed answer, so the widget's tap lands signed in (Safari has its own cookies).
  attachWidgetGrant(res, key);
  // Each key answers only its own source: the Threads key `threads`/`summary`, an insight's key
  // `insight`/`summary`; a vault's key never answers `threads` or `insight`.
  if (isThreadsDc(hit.entry.dc)) { await threadsRows(res, hit.entry, m[1], pageLang(req)); return; }
  const lab = dcLabOf(hit.entry);
  if (lab) { labRows(res, hit.source, hit.entry, lab, m[1]); return; }
  if (m[1] === 'threads' || m[1] === 'insight') { gone(res); return; }
  // summary.json = the first widget that is on (an App's empty Parameter does the same, `pick(null)`).
  const id: DcWidgetId | undefined = m[1] === 'summary' ? dcOn(hit.entry)[0] : (m[1] as DcWidgetId);
  const v = liveVault(store, hit.source);
  if (!v || !id || !deps.fixedHost() || !hit.entry.widgets?.[id]?.on) { gone(res); return; }
  const f = await superReader()(v);
  const widget = { id, title: DC_WORDS[id].title, sizes: [...DC_WIDGET_SIZES[id]], every: DC_EVERY };
  // A failed read sends no doc: the script draws its last good copy, never a false "nothing waits".
  if (f.failed) {
    sendRows(res, 200, { v: 1, app: { name: 'dreamcontext' }, widget, every: DC_EVERY, fetchedAt: null, doc: null, error: widgetError({ code: 'read_failed', text: '' }, pageLang(req)) });
    return;
  }
  sendRows(res, 200, {
    v: 1, app: { name: 'dreamcontext' }, widget, every: DC_EVERY,
    fetchedAt: new Date(deps.now()).toISOString(), doc: dcDoc(id, f).doc,
  });
}

/**
 * An insight source's Home Screen answer (I4, D11): only `insight` or `summary`, only while the
 * entry is on, the host is fixed, the vault visible and the insight there; anything else is the
 * same 404, decided before any Lab file is read. The body is the headline, the source key as `ref`
 * (never the bearer key) and a fallback doc for an older script.
 */
function labRows(res: ServerResponse, source: string, entry: WidgetStore[string], lab: { vault: string; slug: string }, id: string): void {
  if (id !== 'insight' && id !== 'summary') { gone(res); return; }
  if (!entry.on || !entry.widgets?.[LAB_WIDGET_ID]?.on || !deps.fixedHost() || !isSafeInsightSlug(lab.slug)) { gone(res); return; }
  const v = visibleVaults('rows').find((x) => x.root === lab.vault && labSourceKey(x.path, lab.slug) === source);
  if (!v) { gone(res); return; }
  const r = deps.lab(v.contextRoot, lab.slug, deps.now());
  if (!r) { gone(res); return; }
  const h = r.headline;
  sendRows(res, 200, {
    v: 1, app: { name: v.name },
    widget: { id: LAB_WIDGET_ID, title: h.title, sizes: labWidgetSizes(h.render), every: DC_EVERY },
    every: DC_EVERY, fetchedAt: new Date(deps.now()).toISOString(),
    // A script already on a phone draws `unit` beside the number, so the part's name travels there;
    // with no single number it draws the doc, which says so.
    ...(h.noNumber ? {} : { headline: { ...h, unit: figureLabel(h) || null } }), ref: source, doc: insightFallbackDoc(h),
  });
}

async function installRows(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
  const lang = pageLang(req);
  let t = '';
  try { t = new URL(req.url ?? '/', 'http://x').searchParams.get('t') ?? ''; } catch { t = ''; }
  const ticket = /^[0-9a-f]{32}$/.test(t) ? tickets.get(t) : undefined;
  if (ticket) tickets.delete(t);
  if (ticket?.kind === 'threads' && ticket.exp > deps.now()) { await threadsInstall(req, res, ip); return; }
  const origin = deps.phoneOrigin();
  const store = readWidgetStore(deps.home());
  if (ticket?.kind === 'lab') { labInstallRows(res, ip, lang, ticket, store, origin); return; }
  const v = ticket?.kind === 'vault' && ticket.exp > deps.now() ? visibleVaults('rows').find((x) => x.root === ticket.root) ?? null : null;
  const source = v ? dcSourceKey(v.path) : '';
  const entry = v ? store[source] : undefined;
  if (!v || !dcVaultOf(entry) || !entry!.on || !deps.fixedHost() || !origin) { failed(ip); sendPage(res, 410, gonePage(lang), true); return; }
  const many = visibleVaults('rows').filter((x) => dcVaultOf(store[dcSourceKey(x.path)])).length > 1;
  const on = dcOn(entry);
  // The pressed widget, while it is still on; else the script asks the summary (the first one on).
  const first = ticket?.kind === 'vault' && ticket.first && on.includes(ticket.first) ? ticket.first : undefined;
  // A copy made for one widget carries its name, so saving it never turns another widget's copy into it.
  const base = many ? `dreamcontext ${v.name}` : 'dreamcontext';
  const name = first ? `${base} ${DC_WORDS[first].title}` : base;
  const key = newWidgetKey();
  let script: string;
  try {
    script = phoneScript({ origin, fixed: true, key, every: DC_EVERY, name, appKey: source, first, tap: origin });
  } catch { sendPage(res, 410, gonePage(lang), true); return; }
  if (!setDcKey(deps.home(), v.path, key)) { sendPage(res, 410, gonePage(lang), true); return; }
  bumpWidgets();
  sendPage(res, 200, installPage({
    what: on.length === 1 ? DC_WORDS[on[0]].title : 'dreamcontext',
    scriptName: phoneScriptName(name),
    script,
    params: on.map((id) => ({ id, title: DC_WORDS[id].title })),
    first,
    lang,
  }), true);
}

/** An insight ticket's one-time page (I4): re-validated now, then the key is minted and rotated. */
function labInstallRows(res: ServerResponse, ip: string, lang: ReturnType<typeof pageLang>, ticket: Extract<Ticket, { kind: 'lab' }>, store: WidgetStore, origin: string | null): void {
  const v = ticket.exp > deps.now() ? visibleVaults('rows').find((x) => x.root === ticket.root) ?? null : null;
  const source = v ? labSourceKey(v.path, ticket.slug) : '';
  const entry = v ? store[source] : undefined;
  const r = v && dcLabOf(entry)?.slug === ticket.slug && entry!.on && entry!.widgets?.[LAB_WIDGET_ID]?.on ? deps.lab(v.contextRoot, ticket.slug, deps.now()) : null;
  if (!v || !r || !deps.fixedHost() || !origin) { failed(ip); sendPage(res, 410, gonePage(lang), true); return; }
  const name = `${r.headline.title} · ${v.name}`;
  const key = newWidgetKey();
  let script: string;
  try {
    script = phoneScript({ origin, fixed: true, key, every: DC_EVERY, name, appKey: source, first: LAB_WIDGET_ID, tap: origin });
  } catch { sendPage(res, 410, gonePage(lang), true); return; }
  if (!setDcKey(deps.home(), { lab: { vault: v.path, slug: ticket.slug } }, key)) { sendPage(res, 410, gonePage(lang), true); return; }
  bumpWidgets();
  sendPage(res, 200, installPage({ what: r.headline.title, scriptName: phoneScriptName(name), script, params: [], lang }), true);
}
