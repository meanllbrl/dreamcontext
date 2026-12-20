/**
 * Live links (tunel-paylasim plan r3): one app or one whiteboard shared over its OWN Cloudflare
 * quick tunnel, pointed at its OWN 127.0.0.1 listener, so every share has its own public origin
 * (D1). Shares live in memory only (D3): a quit, a restart or a crash ends every one, and the
 * boot sweep removes what a dead server left behind.
 *
 * States: `starting` (stage `download` | `tunnel` | `probe`), `open`, `closing` (the 60 s grace of
 * an owner close, D13), `broken` (cloudflared died or a stage failed: the row stays so the owner
 * reads "Bağlantı koptu"), then gone. {@link closeShare} works from every state and resolves after
 * the bounded steps 1-4; the teardown (steps 5-7) runs after the grace or at once, never awaited by
 * a caller but {@link closeAllShares}.
 *
 * Secrets: the link's token and the password live here and are handed out ONLY by
 * {@link revealShare} (the owner's page). {@link publicShare} never carries them.
 *
 * Fixed App links (app-sabit-pwa D1, D5, D15): an App share on a Mac that can hold App hosts is
 * `mode: 'fixed'`. Its link is the App's permanent `https://<slug>-<key>.dreamcontext.app/k/<token>`,
 * its token, password verifier, guests and `open` flag live in the App host store (app-hosts.ts),
 * and only an owner act changes `open` (close, reopen); a shutdown, `closeGateway` or
 * `closeSharesFor` never does. A closed fixed share stays listed (`state: 'closed'`) with its link
 * and its people; "Linki yenile" ({@link renewShare}) is the one thing that changes the link. At boot
 * {@link restoreFixedShares} brings every open one back. A Mac with no fixed address (or a full
 * App host cap) opens today's quick link with its one-line reason (D13).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import {
  binDir, ensureCloudflared, probeReachable, QUICK_DNS_GRACE_MS, QUICK_PROBE_BUDGET_MS,
  startQuickTunnel, startWatchdog, type QuickTunnelOptions, type RunningTunnel,
} from '../../lib/handsfree/mac/tunnel.js';
import { AwakeHold, processAwakeHold } from './awake.js';
import { shareVerifier, type AppHostStore } from './app-hosts.js';
import { edgeCopies, type CopyOpenInput, type CopyOpenResult, type CopySource } from '../../lib/shares/edge/publish.js';
import type { CopyState, PublicShareCopy } from '../../lib/shares/edge/contract.js';

export type ShareKind = 'app' | 'board';
/** `closed`: a fixed App link the owner closed; its token, password and guests are kept (D5). */
export type ShareState = 'starting' | 'open' | 'closing' | 'broken' | 'closed';
/** `fixed`: the App's permanent host (app-sabit-pwa D1); `quick`: its own trycloudflare tunnel. */
export type ShareMode = 'quick' | 'fixed';
/** Why an App link is a quick one (D13): no fixed address on this Mac, the per-Mac App host cap, or the App pool full (D11). */
/** Why an App link opened quick (D13). The sheet and the CLI each give every one its own line (tested). */
export const QUICK_REASONS = ['no_fixed_address', 'host_cap', 'edge_full', 'edge_outdated'] as const;
export type QuickReason = typeof QUICK_REASONS[number];
/** A fixed link whose lease is retrying (D13), or whose host the edge's App pool refused (D11). */
export type FixedReason = 'edge_unreachable' | 'edge_full' | 'edge_outdated';
export type ShareStage = 'download' | 'tunnel' | 'probe' | 'copy';
export type CloseReason = 'owner' | 'cli' | 'removed' | 'board_gone' | 'broken' | 'shutdown';
/**
 * What a link's guests may do. A board (wb-paylasim-yetki D1): view, comment, edit. An app
 * (app-link-salt-okur): `view` = "Yalnız görüntüleme" (the gateway refuses a guest's every write
 * and filters its WebSocket), `edit` = "Kullanabilir" (the guest uses the app's page and backend,
 * saves included, tunnel plan D4); a new app link starts at `edit` (owner, 2026-11-26); `comment` is not an app level.
 */
export type ShareAccess = 'view' | 'comment' | 'edit';
export const SHARE_ACCESS: readonly ShareAccess[] = ['view', 'comment', 'edit'];
const APP_ACCESS_MESSAGE = 'An app live link is view (view only) or edit (guests can use the app).';
const ACCESS_RANK: Record<ShareAccess, number> = { view: 0, comment: 1, edit: 2 };
/** True when a link at `access` lets a guest do `need` (Edit includes Comment, A2). */
export function accessAllows(access: ShareAccess, need: 'comment' | 'edit'): boolean {
  return ACCESS_RANK[access] >= ACCESS_RANK[need];
}
export function isShareAccess(v: unknown): v is ShareAccess {
  return v === 'view' || v === 'comment' || v === 'edit';
}

/** One guest session (server-side only; the cookie holds the key alone). */
export interface GuestSession {
  /** Last request (ms). */
  seen: number;
  /** The name the guest gave at their first write (D2), null until then. */
  name: string | null;
}

/** The probe answers this header with the share's per-start nonce (public: proves routing only). */
export { SHARE_PROBE_HEADER, SHARE_PROBE_PATH } from '../../lib/shares/edge/contract.js';
import { SHARE_PROBE_HEADER, SHARE_PROBE_PATH } from '../../lib/shares/edge/contract.js';
import { linkToken } from './link-token.js';
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 200;
/** Download, URL and probe deadlines (C5). */
export const DOWNLOAD_DEADLINE_MS = 120_000;
export const URL_DEADLINE_MS = 30_000;
/** The closed-page grace after an owner close of an open share (D13). */
export const CLOSE_GRACE_MS = 60_000;
/** D20: a copy-backed share's tunnel is restarted at most this often in {@link RESTART_WINDOW_MS}. */
export const RESTART_LIMIT = 5;
export const RESTART_WINDOW_MS = 10 * 60_000;
export const RESTART_RETRY_MS = 5_000;
/** A guest counts as "connected" while its session made a request within this. */
export const PEOPLE_WINDOW_MS = 60_000;

export class ShareError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

/** What a kind resolves a `{vault, slug}` to (synchronously: the D9 reservation needs no await). */
export interface KindTarget {
  /** Shown in the list and on the guest's door pages. */
  name: string;
  /** One live share per key (D9): `app:<hash>`, `board:<project>:<slug>`. */
  key: string;
  /** Held from start to step 2 of the close (C9: an app's runtime lease). Returns its release. */
  hold?: () => () => void;
  /** A board's file, for the copy (plan tahta-uyku-kopya D6). */
  copy?: CopySource;
  /** An app's registry hash (its fixed host is keyed on it, app-sabit-pwa C3). */
  appHash?: string;
}

export interface ShareKindHandler {
  resolve(input: { vault: string; slug: string }): KindTarget;
  /** A guest request with a live session. Never a dashboard handler. */
  serve(share: Share, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> | void;
  /** A guest WebSocket upgrade with a live session and the share's own Origin. */
  upgrade?(share: Share, req: IncomingMessage, sock: Duplex, head: Buffer): void;
}

export interface Share {
  readonly id: string;
  readonly kind: ShareKind;
  readonly mode: ShareMode;
  /** A fixed share's App host key (null for a quick share). */
  readonly appKey: string | null;
  /** An App link opened as a quick one: why (D13); null otherwise. */
  readonly quickReason: QuickReason | null;
  readonly vault: string;
  readonly slug: string;
  readonly name: string;
  readonly key: string;
  readonly ownerName: string | null;
  state: ShareState;
  stage: ShareStage | null;
  error: string | null;
  /** 256 bits, 43 base62 chars (link-token.ts, chat-safe): the link's path credential. */
  readonly token: string;
  /** In memory only (D7); read back only through the owner's reveal. */
  readonly password: string | null;
  readonly passwordDigest: Buffer | null;
  readonly ai: boolean;
  readonly openedAt: string;
  host: string | null;
  origin: string | null;
  /** Mutable only inside a D20 tunnel restart; the probe and the listener read the current value. */
  nonce: string;
  /** Prefix of the cookies an app backend sets for this share's guests (C6). */
  readonly cookiePrefix: string;
  /** Guest sessions: value → its record. LRU order (oldest first). */
  readonly sessions: Map<string, GuestSession>;
  /** The guests' level (G1): written only by the owner page's routes, read per request. */
  access: ShareAccess;
  /** Password door tickets: value → expiry (ms). */
  readonly tickets: Map<string, number>;
  /** Every socket the share's listener accepted. */
  readonly sockets: Set<Duplex>;
  /** Every upstream socket opened for its guests (gateway HTTP and WebSocket pipes). */
  readonly upstream: Set<Duplex>;
  /** Per-kind state (the board viewer's misses). */
  readonly data: Record<string, unknown>;
  listener: Server | null;
  port: number;
  releasePort: (() => void) | null;
  child: ChildProcess | null;
  watchdog: ChildProcess | null;
  readonly abort: AbortController;
  graceTimer: NodeJS.Timeout | null;
  releaseHold: (() => void) | null;
  awake: boolean;
  readonly dir: string;
  teardown: Promise<void> | null;
  /** The owner asked for the copy and the Mac is connected (D13); fixed at open. */
  readonly copyWanted: boolean;
  readonly copySource: CopySource | null;
  /** D7, D23: the first copy failed; the share runs as today with this reason. */
  copyFallback: EdgeErrorCode | null;
  /** The cloudflared binary (a D20 restart starts it again). */
  bin: string | null;
  /** D20: when each tunnel restart started (ms). */
  restarts: number[];
}

type EdgeErrorCode = NonNullable<PublicShareCopy['error']>;

/** What the registry needs from the copy keeper (src/lib/shares/edge/publish.ts). */
export interface ShareEdge {
  connected(): boolean;
  exhausted(): boolean;
  open(input: CopyOpenInput): Promise<CopyOpenResult>;
  revoke(shareId: string): Promise<void>;
  setOrigin(shareId: string, origin: string, nonce: string): Promise<void>;
  status(shareId: string): PublicShareCopy | null;
  serving(shareId: string): boolean;
  fixedLink(token: string): string | null;
  shutdown(): Promise<void>;
}

/** What `GET /api/shares` and `dreamcontext shares list` show: never the link, token or password. */
/** One device of a fixed App link (C7): only chains that came back; never ids or hashes. */
export interface FixedGuest { chain: string; label: string; lastSeen: string }

export interface PublicShare {
  id: string;
  kind: ShareKind;
  /** The link is the App's permanent address (D1); false = today's quick link. */
  fixed: boolean;
  /** `edge_unreachable` on a fixed link whose lease is retrying; a quick App link's {@link QuickReason}. */
  reason?: FixedReason | QuickReason;
  vault: string;
  slug: string;
  name: string;
  state: ShareState;
  stage: ShareStage | null;
  error?: string;
  people: number;
  /** A quick link: the connected guests' names (plain text; shown with the guest label). A fixed link: its devices. */
  guests: string[] | FixedGuest[];
  access: ShareAccess;
  password: boolean;
  /** A fixed link: the plain password is still in memory, so the reveal carries it (D7). */
  passwordShown?: boolean;
  ai: boolean;
  openedAt: string;
  /** The copy (C1-WIRE): `{on: false, state: 'off'}` for every share without one. */
  copy: PublicShareCopy;
}

// ─── Dependencies (real by default; the tests swap them) ────────────────────

export type ListenerStart = (share: Share) => Promise<{ server: Server; port: number; release: () => void }>;

export interface ShareDeps {
  home: string;
  serverPid: number;
  ensureBinary: (o: { signal: AbortSignal; deadlineMs: number }) => Promise<string>;
  startTunnel: (o: QuickTunnelOptions) => Promise<RunningTunnel>;
  probe: (url: string, nonce: string, o: { header: string; path: string; signal: AbortSignal; firstAskAfterMs: number; budgetMs: number }) => Promise<boolean>;
  watchdog: (serverPid: number, tunnelPid: number, bin: string) => ChildProcess | null;
  /** The share listener (listener.ts registers the real one, so this module never imports it). */
  startListener: ListenerStart | null;
  awake: AwakeHold;
  graceMs: number;
  killAfterMs: number;
  now: () => number;
  log: (line: string) => void;
  /** The copy keeper; null where there is none (the tests' default). */
  edge: ShareEdge | null;
}

function realDeps(): ShareDeps {
  return {
    home: homedir(),
    serverPid: process.pid,
    ensureBinary: (o) => ensureCloudflared({ signal: o.signal, deadlineMs: o.deadlineMs }),
    startTunnel: (o) => startQuickTunnel(o),
    probe: (url, nonce, o) => probeReachable(url, nonce, o),
    watchdog: (s, t, b) => { try { return startWatchdog(s, t, b); } catch { return null; } },
    startListener: null,
    awake: processAwakeHold(),
    graceMs: CLOSE_GRACE_MS,
    killAfterMs: 3000,
    now: () => Date.now(),
    log: (l) => console.warn(l),
    edge: edgeCopies,
  };
}

let deps: ShareDeps = realDeps();
const kinds = new Map<ShareKind, ShareKindHandler>();
const shares = new Map<string, Share>();

/** The listener module wires its start here (no import cycle). */
export function setShareListenerStart(start: ListenerStart): void {
  deps.startListener = start;
  realListenerStart = start;
}
let realListenerStart: ListenerStart | null = null;

/** app-kind.ts / board-kind.ts register themselves. */
export function registerShareKind(kind: ShareKind, handler: ShareKindHandler): void {
  kinds.set(kind, handler);
}

export function shareKind(kind: ShareKind): ShareKindHandler | null {
  return kinds.get(kind) ?? null;
}

/** Tests only: swap dependencies (and forget every share without tearing it down). */
export function configureSharesForTests(patch: Partial<ShareDeps> | null): void {
  if (patch === null) { deps = realDeps(); deps.startListener = realListenerStart; shares.clear(); return; }
  // A test never reaches the owner's real Cloudflare account: no copy keeper unless it passes one.
  deps = { ...deps, ...(deps.edge === edgeCopies && !('edge' in patch) ? { edge: null } : {}), ...patch };
}

export function shareDeps(): Readonly<ShareDeps> {
  return deps;
}

export function sharesRoot(home: string = deps.home): string {
  return join(home, '.dreamcontext', 'shares');
}

// ─── Open ───────────────────────────────────────────────────────────────────

export interface OpenInput {
  kind: string;
  vault: string;
  slug: string;
  password?: string | null;
  ai?: boolean;
  ownerName?: string | null;
  access?: unknown;
  /** D13: the board's copy while the Mac sleeps; on by default once connected. */
  copy?: boolean;
}

const digest = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest();

function liveFor(key: string): Share | null {
  for (const s of shares.values()) if (s.key === key && (s.state === 'starting' || s.state === 'open')) return s;
  return null;
}

/**
 * Open a live link: validate, resolve the target and RESERVE it synchronously (D9: a second press
 * while one is starting or open gets that share), then start in the background.
 * `{ share, existing }`; throws {@link ShareError} (400 / 404).
 */
export function openShare(input: OpenInput): { share: Share; existing: boolean } {
  if (input.kind !== 'app' && input.kind !== 'board') throw new ShareError(400, 'bad_kind', 'kind must be app or board.');
  const handler = kinds.get(input.kind);
  if (!handler) throw new ShareError(503, 'kind_unavailable', `Live links for ${input.kind} are not available.`);
  if (typeof input.vault !== 'string' || !input.vault || typeof input.slug !== 'string' || !input.slug) throw new ShareError(400, 'bad_target', 'vault and slug are required.');
  const password = typeof input.password === 'string' && input.password !== '' ? input.password : null;
  if (password !== null && (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX)) {
    throw new ShareError(400, 'weak_password', `The password needs at least ${PASSWORD_MIN} characters.`);
  }
  // A level not given: a board View, an app Kullanabilir (guests use it, saves included; owner, 2026-11-26).
  const access = input.access === undefined || input.access === null ? (input.kind === 'app' ? 'edit' : 'view') : input.access;
  if (!isShareAccess(access)) throw new ShareError(400, 'bad_access', 'access must be view, comment or edit.');
  if (input.kind === 'app' && access === 'comment') throw new ShareError(400, 'bad_access', APP_ACCESS_MESSAGE);
  const target = handler.resolve({ vault: input.vault, slug: input.slug });
  const live = liveFor(target.key);
  if (live) return { share: live, existing: true };
  // An App on a Mac that can hold App hosts: its permanent link (D1); else today's quick link (D13).
  let quickReason: QuickReason | null = null;
  if (input.kind === 'app' && fixed && target.appHash) {
    // A link already handed out comes back as itself, failing or not (D13: never silently swapped);
    // its row then names why it is not reachable yet.
    const handedOut = fixed.hasAddress() && !!fixed.store.byHash(target.appHash)?.share;
    if (handedOut && !fixed.capReached(target.appHash)) {
      const fixedPassword = input.password === undefined ? undefined : password;
      return { share: openFixed(fixed, input, target, target.appHash, fixedPassword, access as AppShareLevel), existing: false };
    }
    if (fixed.capReached(target.appHash)) quickReason = 'host_cap';
    else if (fixed.poolFull()) quickReason = 'edge_full';
    // The live edge has no App hosts yet: a permanent link would never answer, so this opening is quick.
    else if (fixed.edgeOutdated()) quickReason = 'edge_outdated';
    else if (!fixed.available()) quickReason = 'no_fixed_address';
    else {
      const fixedPassword = input.password === undefined ? undefined : password;
      return { share: openFixed(fixed, input, target, target.appHash, fixedPassword, access as AppShareLevel), existing: false };
    }
  }
  const id = randomBytes(9).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x');
  const copyWanted = input.kind === 'board' && input.copy !== false && !!target.copy && !!deps.edge?.connected();
  const share: Share = {
    id, kind: input.kind, mode: 'quick', appKey: null, quickReason,
    vault: input.vault, slug: input.slug, name: target.name, key: target.key,
    ownerName: input.ownerName ?? null,
    state: 'starting', stage: 'download', error: null,
    token: linkToken(),
    password, passwordDigest: password === null ? null : digest(password),
    ai: input.kind === 'app' && input.ai === true,
    openedAt: new Date(deps.now()).toISOString(),
    host: null, origin: null,
    nonce: randomBytes(16).toString('hex'),
    cookiePrefix: `dcs${randomBytes(6).toString('hex')}.`,
    access,
    sessions: new Map(), tickets: new Map(), sockets: new Set(), upstream: new Set(), data: {},
    listener: null, port: 0, releasePort: null, child: null, watchdog: null,
    abort: new AbortController(), graceTimer: null, releaseHold: null, awake: false,
    dir: join(sharesRoot(), id), teardown: null,
    copyWanted, copySource: copyWanted ? target.copy ?? null : null, copyFallback: null, bin: null, restarts: [],
  };
  shares.set(id, share);
  void startShare(share, target).catch((e) => deps.log(`[shares] ${id}: ${(e as Error).message}`));
  return { share, existing: false };
}

// ─── Fixed App links (app-sabit-pwa) ────────────────────────────────────────

type AppShareLevel = 'view' | 'edit';

/** What the registry needs to keep fixed App links (index.ts wires the real ones). */
export interface FixedShareDeps {
  store: AppHostStore;
  /** This Mac can hold an App host now (registered on dreamcontext.app, no own domain, lease not failing). */
  available(): boolean;
  /** This Mac has a dreamcontext.app address at all (registered, no own domain), failing or not. */
  hasAddress(): boolean;
  /** The edge's App pool refused some App host (D11): a NEW App link opens quick with that reason. */
  poolFull(): boolean;
  /** Why the edge refused App `key`'s host (D11), or null. */
  refusal(key: string): string | null;
  /** The other Apps' open fixed shares already fill the per-Mac cap. */
  capReached(appHash: string): boolean;
  /** `https://<slug>-<key>.dreamcontext.app`, or null when this Mac has no slug. */
  originOf(key: string): string | null;
  /** The App's host is live at the edge now. */
  hostLive(key: string): boolean;
  /** The lease is retrying after a failure (D13). */
  retrying(): boolean;
  /** The live dreamcontext.app edge is a build without App hosts (redeploy pending). */
  edgeOutdated(): boolean;
  /** C5 `cutInvalid`: every socket of the App's chains that are no longer valid. */
  cutInvalid(key: string): void;
  /** Every guest socket of the App (its link's level changed); owner sockets stay. */
  cutGuests(key: string): void;
  /** One of C2's recompute events (share open/close/renew). */
  changed(): void;
  /** The registered App of a hash (boot reopen), or null once it is gone. */
  appOf(appHash: string): { vault: string; slug: string } | null;
}

let fixed: FixedShareDeps | null = null;
/** Plain passwords of fixed links, in memory only (D7): the reveal shows them until a restart. */
const fixedPasswords = new Map<string, string>();

/** index.ts hands in the App host store and the keeper's view; null turns fixed links off (tests). */
export function configureFixedShares(next: FixedShareDeps | null): void {
  fixed = next;
  if (!next) fixedPasswords.clear();
}

export function fixedShareId(key: string): string {
  return `fx${key}`;
}

function fixedShare(input: { vault: string; slug: string; name: string; key: string; appKey: string; ownerName: string | null; access: ShareAccess; ai: boolean; state: ShareState; openedAt: number }): Share {
  return {
    id: fixedShareId(input.appKey), kind: 'app', mode: 'fixed', appKey: input.appKey, quickReason: null,
    vault: input.vault, slug: input.slug, name: input.name, key: input.key, ownerName: input.ownerName,
    state: input.state, stage: input.state === 'starting' ? 'tunnel' : null, error: null,
    // The token and the password live in the App host store (D7); the Share object never holds them.
    token: '', password: null, passwordDigest: null,
    ai: input.ai, openedAt: new Date(input.openedAt).toISOString(),
    host: null, origin: null, nonce: '', cookiePrefix: '',
    access: input.access,
    sessions: new Map(), tickets: new Map(), sockets: new Set(), upstream: new Set(), data: {},
    listener: null, port: 0, releasePort: null, child: null, watchdog: null,
    abort: new AbortController(), graceTimer: null, releaseHold: null, awake: false,
    dir: '', teardown: null,
    copyWanted: false, copySource: null, copyFallback: null, bin: null, restarts: [],
  };
}

/** Reserve the App's fixed share synchronously (D9), then open it in the store in the background. */
function openFixed(f: FixedShareDeps, input: OpenInput, target: KindTarget, appHash: string, password: string | null | undefined, access: AppShareLevel): Share {
  const appKey = f.store.ensureKey(appHash);
  const share = fixedShare({
    vault: input.vault, slug: input.slug, name: target.name, key: target.key, appKey,
    ownerName: input.ownerName ?? null, access, ai: input.ai === true, state: 'starting', openedAt: deps.now(),
  });
  const prior = shares.get(share.id);
  if (prior) releaseFixed(prior);
  shares.set(share.id, share);
  void startFixed(f, share, target, password).catch((e) => deps.log(`[shares] ${share.id}: ${(e as Error).message}`));
  return share;
}

async function startFixed(f: FixedShareDeps, share: Share, target: KindTarget, password: string | null | undefined): Promise<void> {
  const key = share.appKey as string;
  try {
    const verifier = typeof password === 'string' ? await shareVerifier(password) : null;
    if (share.state !== 'starting' || shares.get(share.id) !== share) return;
    f.store.openShare(key, { access: share.access === 'view' ? 'view' : 'edit', ai: share.ai });
    // No password field = the link keeps its own (a reopen, D5); null = the owner turned it off.
    if (password !== undefined) {
      f.store.updateShare(key, { passwordVerifier: verifier });
      if (password === null) fixedPasswords.delete(key); else fixedPasswords.set(key, password);
    }
    if (target.hold) share.releaseHold = target.hold();
    deps.awake.acquire(share.id);
    share.awake = true;
    share.state = 'open';
    share.stage = null;
    f.changed();
  } catch (e) {
    if (share.state !== 'starting') return;
    share.state = 'broken';
    share.stage = null;
    share.error = 'start_failed';
    deps.log(`[shares] ${share.id} did not open (${(e as Error).message})`);
  }
}

/** The fixed share's runtime hold and awake hold go; nothing in the store changes. */
function releaseFixed(share: Share): void {
  step(share, 'hold', () => { const r = share.releaseHold; share.releaseHold = null; r?.(); });
  step(share, 'awake', () => { if (share.awake) { share.awake = false; deps.awake.release(share.id); } });
}

/**
 * Close a fixed share. Only the owner (or the CLI) changes `open` (D15): the guests' sessions are
 * paused, their sockets cut at once, and the link, password and people stay. `removed` drops the
 * row (the App's store goes at its removal site); `shutdown` and the rest only let go of the holds.
 */
function closeFixed(share: Share, reason: CloseReason): void {
  releaseFixed(share);
  const f = fixed;
  const key = share.appKey as string;
  if (reason === 'owner' || reason === 'cli') {
    if (share.state === 'broken') { shares.delete(share.id); return; }
    share.state = 'closed';
    share.stage = null;
    if (!f) return;
    try { f.store.closeShare(key); } catch (e) { deps.log(`[shares] ${share.id} close: ${(e as Error).message}`); }
    f.cutInvalid(key);
    f.changed();
    return;
  }
  if (reason === 'removed' || reason === 'board_gone') {
    shares.delete(share.id);
    fixedPasswords.delete(key);
    f?.changed();
  }
}

function fixedOf(id: string): { share: Share; f: FixedShareDeps; key: string } {
  const share = shares.get(id);
  if (!share) throw new ShareError(404, 'not_found', 'No such live link.');
  if (share.mode !== 'fixed' || !fixed) throw new ShareError(409, 'not_fixed', 'Only a permanent App link can do this; a quick link changes at every open.');
  return { share, f: fixed, key: share.appKey as string };
}

function fixedLink(f: FixedShareDeps, key: string): string | null {
  const origin = f.originOf(key);
  const token = f.store.read(key)?.share?.token;
  return origin && token ? `${origin}/k/${token}` : null;
}

/** "Linki yenile" (D5): a new token; every guest session and guest ticket revoked; the password stays. */
export function renewShare(id: string): { link: string } {
  const { f, key } = fixedOf(id);
  f.store.renew(key);
  f.cutInvalid(key);
  f.changed();
  const link = fixedLink(f, key);
  if (!link) throw new ShareError(409, 'no_fixed_address', 'This Mac has no permanent address right now.');
  return { link };
}

/** "Çıkar" (D5): one guest device's session chain and its tickets revoked. False when no such guest chain. */
export function revokeShareGuest(id: string, chain: string): boolean {
  const { f, key } = fixedOf(id);
  const rec = f.store.read(key);
  if (!rec || !rec.sessions.some((s) => s.chain === chain && s.kind === 'guest') && !rec.tickets.some((t) => t.chain === chain && t.kind === 'guest')) return false;
  f.store.revokeChain(key, chain);
  f.cutInvalid(key);
  return true;
}

/** A new password for a fixed link (drawing B "Değiştir"): only its verifier is kept; whoever is in stays in. */
export async function setSharePassword(id: string, password: unknown): Promise<Share> {
  const { share, f, key } = fixedOf(id);
  if (typeof password !== 'string' || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    throw new ShareError(400, 'weak_password', `The password needs at least ${PASSWORD_MIN} characters.`);
  }
  const verifier = await shareVerifier(password);
  f.store.updateShare(key, { passwordVerifier: verifier });
  fixedPasswords.set(key, password);
  return share;
}

/**
 * Boot (D15): every App whose fixed share was open opens again on its own (runtime hold, awake
 * hold, and its host through C2's recompute); a closed one is listed closed. An App no longer
 * registered is skipped (its store goes only at a removal site). Returns how many are open.
 */
export function restoreFixedShares(): number {
  const f = fixed;
  const handler = kinds.get('app');
  if (!f || !handler) return 0;
  let open = 0;
  for (const rec of f.store.list()) {
    if (!rec.share) continue;
    const app = f.appOf(rec.appHash);
    if (!app) continue;
    let target: KindTarget;
    try { target = handler.resolve(app); } catch { continue; }
    const id = fixedShareId(rec.key);
    if (shares.has(id)) continue;
    const share = fixedShare({
      vault: app.vault, slug: app.slug, name: target.name, key: target.key, appKey: rec.key, ownerName: null,
      access: rec.share.access, ai: rec.share.ai, state: rec.share.open ? 'open' : 'closed', openedAt: rec.share.renewedAt,
    });
    shares.set(id, share);
    if (!rec.share.open) continue;
    open++;
    if (target.hold) share.releaseHold = target.hold();
    deps.awake.acquire(share.id);
    share.awake = true;
  }
  f.changed();
  return open;
}

/** The tunnel child's pid file, watchdog and exit hook (the first start and every D20 restart). */
function wireChild(share: Share, child: ChildProcess, bin: string): void {
  share.child = child;
  if (child.pid) {
    try { writeFileSync(join(share.dir, 'pid'), String(child.pid), { mode: 0o600 }); } catch { /* the sweep then skips it */ }
    share.watchdog = deps.watchdog(deps.serverPid, child.pid, bin);
  }
  child.once('exit', () => onChildExit(share, child));
}

/** D7, D23: the copy did not come up; the share runs as today (quick link, caffeinate). */
function fallBack(share: Share, error: EdgeErrorCode): void {
  share.copyFallback = error;
  deps.log(`[shares] ${share.id}: copy unavailable (${error}), quick link`);
}

/** True when the share's guests may be sent to the copy: a record stands behind the fixed link. */
function copyServing(share: Share): boolean {
  return share.copyWanted && share.copyFallback === null && !!deps.edge?.serving(share.id);
}

async function startShare(share: Share, target: KindTarget): Promise<void> {
  const signal = share.abort.signal;
  const alive = (): boolean => share.state === 'starting' && !signal.aborted;
  try {
    mkdirSync(share.dir, { recursive: true, mode: 0o700 });
    if (lstatSync(share.dir).isSymbolicLink()) throw new ShareError(500, 'bad_dir', 'share dir is a symlink');
    if (!deps.startListener) throw new ShareError(500, 'no_listener', 'share listener not wired');
    const l = await deps.startListener(share);
    share.listener = l.server;
    share.port = l.port;
    share.releasePort = l.release;
    if (!alive()) { stopListener(share); return; }
    if (target.hold) share.releaseHold = target.hold();
    share.stage = 'download';
    let bin: string;
    try { bin = await deps.ensureBinary({ signal, deadlineMs: DOWNLOAD_DEADLINE_MS }); }
    catch (e) { throw Object.assign(new Error((e as Error).message), { code: 'download_failed' }); }
    if (!alive()) return;
    share.bin = bin;
    share.stage = 'tunnel';
    let run: RunningTunnel;
    try {
      run = await deps.startTunnel({
        bin, dir: share.dir, port: share.port, signal, timeoutMs: URL_DEADLINE_MS,
        onSpawn: (child) => wireChild(share, child, bin),
      });
    } catch (e) { throw Object.assign(new Error((e as Error).message), { code: 'tunnel_failed' }); }
    if (!alive()) return;
    const u = new URL(run.url);
    share.host = u.host;
    share.origin = u.origin;
    share.stage = 'probe';
    const ok = await deps.probe(run.url, share.nonce, {
      header: SHARE_PROBE_HEADER, path: SHARE_PROBE_PATH, signal, firstAskAfterMs: QUICK_DNS_GRACE_MS, budgetMs: QUICK_PROBE_BUDGET_MS,
    });
    if (!alive()) return;
    if (!ok) throw Object.assign(new Error('the link did not answer in time'), { code: 'probe_failed' });
    // D7: the first copy before the link; a failure falls back to today's link.
    const edge = deps.edge;
    if (share.copyWanted && share.copySource && edge) {
      share.stage = 'copy';
      if (edge.exhausted()) fallBack(share, 'edge_exhausted');
      else {
        const id = share.id;
        const r = await edge.open({
          shareId: id, name: share.name, token: share.token, password: share.password, origin: share.origin as string,
          nonce: share.nonce, source: share.copySource, onGone: () => { void closeShare(id, 'board_gone'); },
        });
        if (!alive()) { void edge.revoke(id); return; }
        if (!r.ok) fallBack(share, r.error);
      }
    }
    share.state = 'open';
    share.stage = null;
    // D14: a copy-backed board needs no caffeinate: its link keeps working while the Mac sleeps.
    if (!copyServing(share)) {
      deps.awake.acquire(share.id);
      share.awake = true;
    }
  } catch (e) {
    if (share.state !== 'starting') return;
    share.error = String((e as { code?: unknown }).code ?? 'start_failed');
    deps.log(`[shares] ${share.id} did not start (${share.error})`);
    await closeShare(share.id, 'broken');
  }
}

function onChildExit(share: Share, child: ChildProcess): void {
  if (share.child !== child) return;
  if (share.state === 'open' && copyServing(share)) {
    // D20: the fixed link outlives any cloudflared exit; the tunnel comes back on a new origin.
    share.child = null;
    void restartTunnel(share);
    return;
  }
  if (share.state === 'starting' || share.state === 'open') {
    if (!share.error) share.error = 'tunnel_exited';
    void closeShare(share.id, 'broken');
  } else if (share.state === 'closing' && share.graceTimer) {
    // The grace just ends: the link is dead either way.
    clearTimeout(share.graceTimer);
    share.graceTimer = null;
    void beginTeardown(share);
  }
}

/**
 * D20: a copy-backed share's quick tunnel exited. It starts again (a new pid file, a new
 * watchdog), and the new origin and a new probe nonce go into the record. Past
 * {@link RESTART_LIMIT} restarts in {@link RESTART_WINDOW_MS} the share closes as `broken`, as
 * today, and its copy is revoked (step 1 of the close).
 */
async function restartTunnel(share: Share): Promise<void> {
  const now = deps.now();
  share.restarts = share.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
  if (share.restarts.length >= RESTART_LIMIT || !share.bin) {
    share.error = 'tunnel_exited';
    void closeShare(share.id, 'broken');
    return;
  }
  share.restarts.push(now);
  step(share, 'watchdog', () => { share.watchdog?.kill('SIGTERM'); share.watchdog = null; });
  const bin = share.bin;
  const signal = share.abort.signal;
  try {
    const run = await deps.startTunnel({ bin, dir: share.dir, port: share.port, signal, timeoutMs: URL_DEADLINE_MS, onSpawn: (child) => wireChild(share, child, bin) });
    if (share.state !== 'open' || signal.aborted) return;
    const u = new URL(run.url);
    share.nonce = randomBytes(16).toString('hex');
    share.host = u.host;
    share.origin = u.origin;
    await deps.probe(run.url, share.nonce, {
      header: SHARE_PROBE_HEADER, path: SHARE_PROBE_PATH, signal, firstAskAfterMs: QUICK_DNS_GRACE_MS, budgetMs: QUICK_PROBE_BUDGET_MS,
    });
    if (share.state !== 'open' || signal.aborted) return;
    // The record names the new origin even when the probe was slow: the Worker probes per request.
    await deps.edge?.setOrigin(share.id, u.origin, share.nonce);
  } catch (e) {
    if (share.state !== 'open' || signal.aborted) return;
    deps.log(`[shares] ${share.id} tunnel restart: ${(e as Error).message}`);
    if (share.child && share.child.exitCode === null && share.child.signalCode === null) return;
    const t = setTimeout(() => { if (share.state === 'open' && !share.child) void restartTunnel(share); }, RESTART_RETRY_MS);
    t.unref?.();
  }
}

// ─── Close ──────────────────────────────────────────────────────────────────

const step = (share: Share, what: string, fn: () => void): void => {
  try { fn(); } catch (e) { deps.log(`[shares] ${share.id} ${what}: ${(e as Error).message}`); }
};

/**
 * Close one share from any state (C5). Resolves after steps 1-4 (bounded, synchronous); the
 * teardown follows after the 60 s grace when an owner or the CLI closes an OPEN share, else at
 * once. A later call during the grace, with any reason, tears down at once.
 */
export function closeShare(id: string, reason: CloseReason): Promise<void> {
  const share = shares.get(id);
  if (!share) return Promise.resolve();
  if (share.mode === 'fixed') { closeFixed(share, reason); return Promise.resolve(); }
  if (share.state === 'broken') {
    // Its teardown already runs; an owner or CLI close dismisses the row.
    if (reason !== 'broken') { if (!share.teardown) void beginTeardown(share); shares.delete(id); }
    return Promise.resolve();
  }
  if (share.state === 'closing') {
    if (share.graceTimer) { clearTimeout(share.graceTimer); share.graceTimer = null; }
    void beginTeardown(share);
    return Promise.resolve();
  }
  const graceful = (reason === 'owner' || reason === 'cli') && share.state === 'open';
  // (1) Every gate refuses this share from here, and its copy's record delete goes out now,
  // before the grace (D15): from then every copy request 401s.
  share.state = reason === 'broken' ? 'broken' : 'closing';
  share.stage = null;
  step(share, 'copy', () => { if (share.copyWanted && deps.edge) void deps.edge.revoke(share.id).catch(() => undefined); });
  // (2) Sessions and door tickets; the app lease (only the closed page is served from now).
  step(share, 'sessions', () => { share.sessions.clear(); share.tickets.clear(); });
  step(share, 'hold', () => { const r = share.releaseHold; share.releaseHold = null; r?.(); });
  // (3) Every socket its listener accepted and every upstream pipe opened for it.
  step(share, 'sockets', () => {
    for (const s of share.sockets) { try { s.destroy(); } catch { /* gone */ } }
    for (const s of share.upstream) { try { s.destroy(); } catch { /* gone */ } }
    share.upstream.clear();
  });
  // (4) A starting share's download is detached and its child killed (startQuickTunnel's abort).
  step(share, 'abort', () => share.abort.abort());
  if (graceful) {
    const t = setTimeout(() => {
      if (share.graceTimer !== t) return; // a stronger close already ran
      share.graceTimer = null;
      void beginTeardown(share).catch((e) => deps.log(`[shares] ${share.id} teardown: ${(e as Error).message}`));
    }, deps.graceMs);
    t.unref?.();
    share.graceTimer = t;
  } else {
    void beginTeardown(share);
  }
  return Promise.resolve();
}

function stopListener(share: Share): void {
  const srv = share.listener;
  share.listener = null;
  step(share, 'listener', () => {
    if (srv) {
      srv.close(() => { /* closed */ });
      srv.closeAllConnections?.();
    }
    for (const s of share.sockets) { try { s.destroy(); } catch { /* gone */ } }
    share.sockets.clear();
  });
  step(share, 'port', () => { const r = share.releasePort; share.releasePort = null; r?.(); });
}

function killChild(share: Share): Promise<void> {
  const child = share.child;
  step(share, 'watchdog', () => { share.watchdog?.kill('SIGTERM'); share.watchdog = null; });
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise<void>((r) => {
    const kill = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(); }, deps.killAfterMs);
    kill.unref?.();
    const finish = (): void => { clearTimeout(kill); r(); };
    child.once('exit', finish);
    try { child.kill('SIGTERM'); } catch { finish(); }
  });
}

/** Steps 5-7, once per share (idempotent). */
function beginTeardown(share: Share): Promise<void> {
  if (share.teardown) return share.teardown;
  if (share.graceTimer) { clearTimeout(share.graceTimer); share.graceTimer = null; }
  share.teardown = (async () => {
    // (5) Listener and port claim, cloudflared (SIGTERM, SIGKILL after 3 s), watchdog.
    stopListener(share);
    await killChild(share).catch(() => undefined);
    // (6) The app lease (if step 2 did not run) and the awake hold.
    step(share, 'hold', () => { const r = share.releaseHold; share.releaseHold = null; r?.(); });
    step(share, 'awake', () => { if (share.awake) { share.awake = false; deps.awake.release(share.id); } });
    // (7) Its dir.
    step(share, 'dir', () => rmSync(share.dir, { recursive: true, force: true }));
    if (share.state !== 'broken' && shares.get(share.id) === share) shares.delete(share.id);
  })();
  return share.teardown;
}

/** Close every share whose target key matches (an app removed, a board deleted). */
export function closeSharesFor(key: string, reason: CloseReason): Promise<void> {
  for (const s of [...shares.values()]) if (s.key === key) void closeShare(s.id, reason);
  return Promise.resolve();
}

/** Close every share and wait for every teardown (server shutdown: bounded by the 3 s SIGKILL). */
export async function closeAllShares(reason: CloseReason): Promise<void> {
  // D15: at shutdown ONE bulk delete of this process's records goes first, before any child is
  // killed, waited for at most 1 s (the desktop shell SIGKILLs the server 1.5 s after quit).
  if (reason === 'shutdown' && deps.edge) await deps.edge.shutdown().catch(() => undefined);
  const all = [...shares.values()];
  for (const s of all) void closeShare(s.id, reason);
  // An owner's "Close all" leaves open shares in their grace (no teardown yet); every other
  // reason has started each teardown synchronously above.
  await Promise.all(all.map((s) => s.teardown ?? Promise.resolve()));
}

// ─── Reads ──────────────────────────────────────────────────────────────────

export function getShare(id: string): Share | null {
  return shares.get(id) ?? null;
}

export function allShares(): Share[] {
  return [...shares.values()];
}

/** The one-live-share key of an app (D9, C10): every share of that app hash. */
export function appShareKey(hash: string): string {
  return `app:${hash}`;
}

/** C10: the app has a share that is starting or open (the shared-live window). */
export function sharedLive(key: string): boolean {
  return liveFor(key) !== null;
}

/** The live share (`starting`/`open`) of a key, for its AI flag; never a closing one. */
export function liveShare(key: string): Share | null {
  return liveFor(key);
}

/**
 * Is the share's AI switch in force? Only at Kullanabilir (`edit`): at Yalnız görüntüleme the link
 * promises "nothing changes", and an agent run or a backend write would break that, so there the
 * switch counts as off whatever was stored (app-link-metin).
 */
export function aiLifted(share: Pick<Share, 'ai' | 'access'> | null): boolean {
  return share !== null && share.ai && share.access === 'edit';
}

export function peopleOf(share: Share, now: number = deps.now()): number {
  let n = 0;
  for (const s of share.sessions.values()) if (now - s.seen < PEOPLE_WINDOW_MS) n++;
  return n;
}

/** The names of the guests connected now (named sessions only), each once, in order. */
export function guestNamesOf(share: Share, now: number = deps.now()): string[] {
  const out: string[] = [];
  for (const s of share.sessions.values()) {
    if (now - s.seen < PEOPLE_WINDOW_MS && s.name && !out.includes(s.name)) out.push(s.name);
  }
  return out;
}

/**
 * Change a link's level (G7; an app link's too, app-link-salt-okur): synchronous, so the next guest gate and every write already
 * waiting for the board lock (G2's recheck) see it. Never the token, password or sessions (A1).
 */
export function setShareAccess(id: string, access: unknown): Share {
  const share = shares.get(id);
  if (!share || (share.state !== 'open' && share.state !== 'starting')) throw new ShareError(404, 'not_open', 'This live link is not open.');
  if (!isShareAccess(access)) throw new ShareError(400, 'bad_access', 'access must be view, comment or edit.');
  if (share.kind === 'app' && access === 'comment') throw new ShareError(400, 'bad_access', APP_ACCESS_MESSAGE);
  const changed = share.kind === 'app' && share.access !== access;
  // A fixed link's level is stored with it (the door and the gateway read it per request).
  if (share.mode === 'fixed' && fixed && share.appKey && share.state === 'open') fixed.store.updateShare(share.appKey, { access: access === 'view' ? 'view' : 'edit' });
  share.access = access;
  // An app link's level changed: every guest pipe opened at the old level (a WebSocket filtered or
  // not, a request on its way) is cut now, so the change applies at once to everyone connected
  // ("Buradaki değişiklik bağlı herkese hemen uygulanır"); their pages reconnect at the new level.
  if (changed) {
    for (const s of share.upstream) { try { s.destroy(); } catch { /* gone */ } }
    share.upstream.clear();
    // A fixed link's guest pipes are tracked by the App host listener, not on the Share.
    if (share.mode === 'fixed' && fixed && share.appKey) fixed.cutGuests(share.appKey);
  }
  return share;
}

/** C1-WIRE `PublicShare.copy`. */
export function copyOf(share: Share): PublicShareCopy {
  if (!share.copyWanted) return { on: false, state: 'off' };
  if (share.copyFallback !== null) return { on: true, state: 'fallback', error: share.copyFallback };
  return deps.edge?.status(share.id) ?? { on: true, state: share.state === 'starting' ? 'starting' : 'off' };
}

const SERVING_STATES: readonly CopyState[] = ['ok', 'pushing', 'budget', 'error'];

/**
 * C1-WIRE: the fixed `https://<worker host>/k/<token>` of a copy-backed share whose copy stands
 * (`ok`, `pushing`, `budget`, `error`), else null. The live viewer moves there when the Mac goes.
 */
export function copyFallbackLink(share: Share): string | null {
  if (share.state !== 'open' || !copyServing(share)) return null;
  if (!SERVING_STATES.includes(copyOf(share).state)) return null;
  return deps.edge?.fixedLink(share.token) ?? null;
}

/** A fixed link's row (C7): its devices (chains that came back), the password set or shown, and D13's reason. */
function publicFixed(share: Share): PublicShare {
  const f = fixed;
  const key = share.appKey as string;
  const rec = f?.store.read(key) ?? null;
  const now = deps.now();
  const guests = f ? f.store.guests(key) : [];
  const down = !!f && share.state === 'open' && !f.hostLive(key);
  const reason: FixedReason | undefined = !down ? undefined : f!.refusal(key) ? 'edge_full' : f!.edgeOutdated() ? 'edge_outdated' : f!.retrying() ? 'edge_unreachable' : undefined;
  return {
    id: share.id, kind: share.kind, fixed: true, ...(reason ? { reason } : {}), vault: share.vault, slug: share.slug, name: share.name,
    state: share.state, stage: share.stage, ...(share.error ? { error: share.error } : {}),
    people: guests.filter((g) => now - g.lastSeen < PEOPLE_WINDOW_MS).length,
    guests: guests.map((g) => ({ chain: g.chain, label: g.label, lastSeen: new Date(g.lastSeen).toISOString() })),
    access: share.access, password: !!rec?.share?.passwordVerifier, passwordShown: fixedPasswords.has(key),
    ai: share.ai, openedAt: share.openedAt, copy: { on: false, state: 'off' },
  };
}

export function publicShare(share: Share): PublicShare {
  if (share.mode === 'fixed') return publicFixed(share);
  return {
    id: share.id, kind: share.kind, fixed: false, ...(share.quickReason ? { reason: share.quickReason } : {}), vault: share.vault, slug: share.slug, name: share.name,
    state: share.state, stage: share.stage, ...(share.error ? { error: share.error } : {}),
    people: peopleOf(share), guests: guestNamesOf(share), access: share.access, password: share.passwordDigest !== null, ai: share.ai, openedAt: share.openedAt,
    copy: copyOf(share),
  };
}

export function listShares(): PublicShare[] {
  return allShares().map(publicShare);
}

/** The owner's reveal: the link (and password) of an OPEN share, else null. */
export function revealShare(id: string): { link: string; password?: string; host?: string } | null {
  const s = shares.get(id);
  if (s?.mode === 'fixed') {
    // The permanent link is the same open or closed (D5); a starting or failed one has none yet.
    if (!fixed || (s.state !== 'open' && s.state !== 'closed')) return null;
    const key = s.appKey as string;
    const link = fixedLink(fixed, key);
    if (!link) return null;
    const pw = fixedPasswords.get(key);
    return { link, host: new URL(link).host, ...(pw !== undefined ? { password: pw } : {}) };
  }
  if (!s || s.state !== 'open' || !s.origin) return null;
  // A copy-backed share hands out the fixed link, never one without a record behind it (D7).
  const copyLink = copyServing(s) ? deps.edge?.fixedLink(s.token) ?? null : null;
  return { link: copyLink ?? `${s.origin}/k/${s.token}`, ...(s.password !== null ? { password: s.password } : {}) };
}

// ─── Boot sweep ─────────────────────────────────────────────────────────────

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/**
 * At boot: remove every `~/.dreamcontext/shares/<id>/` whose recorded cloudflared is not alive
 * (a crashed server's leftovers; its watchdog already ended the process), and stray
 * `.cloudflared-<hex>` download dirs older than 10 minutes. A dir whose process still runs is
 * left alone (another server may own it).
 */
export function sweepShareDirs(home: string = deps.home, alive: (pid: number) => boolean = pidAlive): void {
  const root = sharesRoot(home);
  if (existsSync(root)) {
    for (const name of readdirSync(root)) {
      if (!/^[A-Za-z0-9]{6,32}$/.test(name)) continue;
      const dir = join(root, name);
      try {
        if (lstatSync(dir).isSymbolicLink() || !lstatSync(dir).isDirectory()) continue;
        let pid = 0;
        try { pid = Number(readFileSync(join(dir, 'pid'), 'utf8').trim()); } catch { /* none recorded */ }
        if (Number.isInteger(pid) && pid > 1 && alive(pid)) continue;
        rmSync(dir, { recursive: true, force: true });
      } catch { /* next */ }
    }
  }
  const bins = binDir(home);
  if (existsSync(bins)) {
    for (const name of readdirSync(bins)) {
      if (!/^\.cloudflared-[0-9a-f]{12}$/.test(name)) continue;
      const p = join(bins, name);
      try {
        const st = lstatSync(p);
        if (st.isSymbolicLink() || !st.isDirectory()) continue;
        if (Date.now() - statSync(p).mtimeMs < 10 * 60_000) continue;
        rmSync(p, { recursive: true, force: true });
      } catch { /* next */ }
    }
  }
}
