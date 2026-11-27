/**
 * The Mac side of the edge copy (plan tahta-uyku-kopya D5, D6, D7, D8, D15, D20, D23, G4, G8): it
 * keeps each copy-backed board share's read-only copy in the owner's KV, and takes it away again.
 *
 *   open       the first copy, before the share turns open (D7): images, file index, copy body,
 *              and the record LAST, so a fixed link never points at a record without a copy.
 *   tick       every 5 s per process: each copy's board rev (`whiteboardRev`, a cheap stat), a
 *              trailing 10 s debounce, at most one scene push per 60 s (one per 30 min in budget
 *              mode), the daily TTL refresh, a pending record rewrite (D20), and the pending
 *              revokes, retried with a backoff capped at 60 s for the life of the process.
 *   revoke     step 1 of every close (D15): the record delete goes out at once; the copy body and
 *              the file index follow. A failed delete is kept and retried, never dropped.
 *   shutdown   ONE bulk delete of every record this process owns, waited for at most 1 s (D15).
 *   reconcile  at boot: every orphan key of this install is deleted, records first (D5). A key
 *              whose pid is alive under another boot id belongs to a peer server: never touched.
 *
 * What leaves the Mac is only C1-COPY, built by the guest-view functions at View, and only the
 * pictures that copy draws (G4). The password itself never leaves: the record holds a PBKDF2
 * verifier (D18). The token never leaves either: the record's key is its SHA-256.
 */
import { createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { boardName, readWhiteboard, whiteboardRev } from '../../whiteboards/store.js';
import { IMAGE_TYPES, readBoardFile } from '../../whiteboards/files.js';
import { WhiteboardNotFoundError } from '../../whiteboards/errors.js';
import { guestElements, guestPictureIds, guestScene } from '../../whiteboards/guest-view.js';
import type { Whiteboard } from '../../whiteboards/format.js';
import { CfApi, CfError } from './cloudflare-api.js';
import {
  BUDGET_PUSH_EVERY_MS, copyKey, filesKey, IMAGE_REPUT_AFTER_MS, IMAGE_TTL_S, imageKey, PBKDF2_ITER, RECORD_TTL_S, recordKey,
  type CopyBody, type CopyState, type EdgeError, type EdgeRecord, type FileIndex, type KeyMeta, type PasswordVerifier, type PublicShareCopy,
} from './contract.js';
import { edgeAddress, installId, readCredentials, type EdgeCredentials } from './credentials.js';
import { edgeErrorOf, ensureWorkerCurrent, pidAlive } from './deploy.js';
import { giveBackWrites, inBudgetMode, takeWrites, usageToday, type WriteKind } from './usage.js';

export const REV_TICK_MS = 5_000;
export const DEBOUNCE_MS = 10_000;
export const PUSH_SPACING_MS = 60_000;
/** A board edited without a 10 s pause still reaches the copy once a minute. */
export const MAX_DIRTY_MS = 60_000;
export const REFRESH_EVERY_MS = 24 * 3600_000;
export const REVOKE_BACKOFF_START_MS = 5_000;
export const REVOKE_BACKOFF_MAX_MS = 60_000;
/** A failed push waits before the tick tries it again (doubling up to 5 min); a new origin resets it. */
export const PUSH_BACKOFF_START_MS = 5_000;
export const PUSH_BACKOFF_MAX_MS = 5 * 60_000;
export const SHUTDOWN_DELETE_MS = 1_000;

/** Writes counted by {@link takeWrites} for one call; those that never landed are handed back. */
interface Taken { ok: boolean; budget: boolean; day: string; n: number }

/** Where a copy's board lives (board-kind.ts resolves it). */
export interface CopySource { root: string; slug: string }

export interface CopyOpenInput {
  shareId: string;
  /** The board's name, for the owner's pending-revoke line. */
  name: string;
  token: string;
  password: string | null;
  origin: string;
  nonce: string;
  source: CopySource;
  /** The board is gone: the registry closes the share as `board_gone`. */
  onGone: () => void;
}

export type CopyOpenResult = { ok: true } | { ok: false; error: EdgeError };

export interface EdgeDeps {
  home: string;
  pid: number;
  /** A random id minted once per server process (D5). */
  boot: string;
  now: () => number;
  api: (token: string) => CfApi;
  credentials: (home: string) => EdgeCredentials | null;
  alive: (pid: number) => boolean;
  /** D21: the first open after an update redeploys forward only. */
  ensureWorker: (creds: EdgeCredentials) => Promise<unknown>;
  /** The Worker's `/__edge/health` (D23); resolves its HTTP status, or 0 when it did not answer. */
  health: (url: string) => Promise<{ status: number; text: string }>;
  /** Starts the 5 s tick (tests pass a no-op and call `tick` themselves). */
  startTimer: (fn: () => void, ms: number) => () => void;
  log: (line: string) => void;
}

function realDeps(): EdgeDeps {
  return {
    home: homedir(),
    pid: process.pid,
    boot: randomBytes(16).toString('hex'),
    now: () => Date.now(),
    api: (token) => new CfApi(token),
    credentials: (home) => { try { return readCredentials(home); } catch { return null; } },
    alive: pidAlive,
    ensureWorker: (creds) => ensureWorkerCurrent(creds),
    health: async (url) => {
      try {
        const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3_000) });
        return { status: r.status, text: (await r.text().catch(() => '')).slice(0, 2048) };
      } catch { return { status: 0, text: '' }; }
    },
    startTimer: (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return () => clearInterval(t); },
    log: (l) => console.warn(l),
  };
}

interface Snapshot {
  rev: string;
  body: string;
  savedAt: number;
  index: FileIndex;
  images: Map<string, { bytes: Uint8Array; mime: string }>;
}

interface Copy {
  shareId: string;
  name: string;
  th: string;
  cid: string;
  token: string;
  source: CopySource;
  origin: string;
  nonce: string;
  pw?: PasswordVerifier;
  onGone: () => void;
  state: CopyState;
  savedAt?: number;
  error?: EdgeError;
  busy: boolean;
  pushedRev: string;
  seenRev: string;
  changedAt: number;
  dirtySince: number | null;
  lastPushAt: number;
  refreshedAt: number;
  /** The record must be written again (an origin change not yet written). */
  recordDirty: boolean;
  /** Bumped by every origin change: a put clears `recordDirty` only when it wrote the newest. */
  recordGen: number;
  /** A failed push is not tried by the tick before this time. */
  retryAt: number;
  backoff: number;
  indexJson: string;
  /** Picture sha256 -> when it was last put. */
  images: Map<string, number>;
  /** The board file is gone; the close (and its revoke) is on its way. */
  gone: boolean;
}

interface Pending {
  board: string;
  since: number;
  /** The record key while it still stands (the owner's line shows only these). */
  record: string | null;
  rest: string[];
  nextAt: number;
  backoff: number;
  busy: boolean;
}

const sha256Hex = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
const DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/;

/** The token's record key part (C1-KEYS `th`). */
export const tokenHash = (token: string): string => sha256Hex(token);

/** The next 00:00 UTC after `now` (Cloudflare's daily reset). */
export function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** A PBKDF2-SHA256 verifier the Worker checks (D18): 16-byte salt, hex. */
export function passwordVerifier(password: string, iter: number = PBKDF2_ITER): PasswordVerifier {
  const salt = randomBytes(16);
  return { salt: salt.toString('hex'), iter, hash: pbkdf2Sync(password, salt, iter, 32, 'sha256').toString('hex') };
}

/**
 * C1-COPY (G4): exactly what `/c/<cid>/__share/board` returns, from the same guest-view functions
 * the live share uses (board-kind.ts), at View: no `me`, no owner, no access, no comments, no
 * guest names. Pictures are only those the projected scene draws, from the board's `files/`
 * folder or a scene `dataURL`; one whose bytes cannot be read is left out of `files`.
 */
export function buildCopy(root: string, slug: string, board: Whiteboard, rev: string, savedAt: number): Omit<Snapshot, 'body'> & { copy: CopyBody } {
  const elements = guestScene(board.elements, 'view');
  const files: CopyBody['files'] = [];
  const index: FileIndex = {};
  const images = new Map<string, { bytes: Uint8Array; mime: string }>();
  for (const id of guestPictureIds(guestElements(board.elements))) {
    let bytes: Uint8Array | null = null;
    let mime = '';
    try {
      const f = readBoardFile(root, slug, id);
      bytes = f.bytes; mime = f.mimeType;
    } catch {
      const entry = board.files[id] as { dataURL?: unknown } | undefined;
      const m = typeof entry?.dataURL === 'string' ? DATA_URL.exec(entry.dataURL) : null;
      if (m && m[1] in IMAGE_TYPES) { bytes = Buffer.from(m[2], 'base64'); mime = m[1]; }
    }
    if (!bytes) continue;
    const sha = sha256Hex(bytes);
    files.push({ id, mime });
    index[id] = { sha256: sha, mime };
    images.set(sha, { bytes, mime });
  }
  const copy: CopyBody = { v: 1, name: boardName(board, slug), rev, elements, files, savedAt };
  return { rev, savedAt, index, images, copy };
}

export class EdgeCopies {
  private deps: EdgeDeps;
  private readonly copies = new Map<string, Copy>();
  private readonly opening = new Map<string, { th: string; cid: string; cancelled: boolean; name: string }>();
  private readonly pending = new Map<string, Pending>();
  private stopTimer: (() => void) | null = null;
  private worker: Promise<unknown> | null = null;
  private creds: EdgeCredentials | null | undefined = undefined;
  private exhaustedUntil = 0;
  private lastError: EdgeError | undefined;

  constructor(deps: Partial<EdgeDeps> = {}) {
    this.deps = { ...realDeps(), ...deps };
  }

  /** Tests only. */
  configure(patch: Partial<EdgeDeps>): void {
    this.deps = { ...this.deps, ...patch };
    this.creds = undefined;
  }

  get boot(): string { return this.deps.boot; }

  // ─── connection ───────────────────────────────────────────────────────────

  /** The saved connection, read once and kept until {@link reload}. */
  credentials(): EdgeCredentials | null {
    if (this.creds === undefined) this.creds = this.deps.credentials(this.deps.home);
    return this.creds;
  }

  /** After a connect or a disconnect. */
  reload(): void {
    this.creds = undefined;
    this.worker = null;
  }

  connected(): boolean { return this.credentials() !== null; }

  /** The fixed link of a token, or null without a connection. */
  fixedLink(token: string): string | null {
    const c = this.credentials();
    return c ? `${edgeAddress(c.subdomain)}/k/${token}` : null;
  }

  exhausted(): boolean { return this.deps.now() < this.exhaustedUntil; }

  error(): EdgeError | undefined { return this.exhausted() ? 'edge_exhausted' : this.lastError; }

  private noteError(e: unknown): EdgeError {
    const code = edgeErrorOf(e);
    if (code === 'edge_exhausted' || (e instanceof CfError && e.code === 'edge_exhausted')) this.exhaustedUntil = nextUtcMidnight(this.deps.now());
    this.lastError = code;
    return code;
  }

  /** D23: asks the Worker's health once (opening the sheet). True when it answered. */
  async checkHealth(): Promise<boolean> {
    const c = this.credentials();
    if (!c) return false;
    const r = await this.deps.health(`${edgeAddress(c.subdomain)}/__edge/health`);
    if (r.status === 429 || /\b1027\b/.test(r.text)) { this.exhaustedUntil = nextUtcMidnight(this.deps.now()); return false; }
    if (r.status === 200 && this.lastError === 'edge_exhausted') this.lastError = undefined;
    return r.status === 200;
  }

  private meta(extra: Partial<KeyMeta> = {}): KeyMeta {
    return { inst: installId(this.deps.home), pid: this.deps.pid, boot: this.deps.boot, ...extra };
  }

  private ensureTimer(): void {
    if (this.stopTimer) return;
    this.stopTimer = this.deps.startTimer(() => { void this.tick().catch((e) => this.deps.log(`[edge] tick: ${(e as Error).message}`)); }, REV_TICK_MS);
  }

  private maybeStopTimer(): void {
    if (this.copies.size === 0 && this.pending.size === 0 && this.stopTimer) { this.stopTimer(); this.stopTimer = null; }
  }

  // ─── open ─────────────────────────────────────────────────────────────────

  private snapshot(source: CopySource): Snapshot {
    const { board, rev } = readWhiteboard(source.root, source.slug);
    const now = this.deps.now();
    const b = buildCopy(source.root, source.slug, board, rev, now);
    return { rev, savedAt: now, index: b.index, images: b.images, body: JSON.stringify(b.copy) };
  }

  /** Counts `n` writes before a call; {@link settle} hands back those that did not land. */
  private take(n: number, kind: WriteKind): Taken {
    const r = takeWrites(n, kind, this.deps.home, this.deps.now());
    return { ok: r.ok, budget: inBudgetMode(r.usage), day: r.usage.day, n };
  }

  /** The count keeps only what Cloudflare accepted: the writes of a failed call go back. */
  private settle(t: Taken | null, landed: number): void {
    if (!t || !t.ok || landed >= t.n) return;
    try { giveBackWrites(t.n - landed, t.day, this.deps.home, this.deps.now()); }
    catch (e) { this.deps.log(`[edge] usage give back: ${(e as Error).message}`); }
  }

  /** D7: the first copy. On a failure nothing is left that a link could reach. */
  async open(input: CopyOpenInput): Promise<CopyOpenResult> {
    const creds = this.credentials();
    if (!creds) return { ok: false, error: 'not_connected' };
    if (this.exhausted()) return { ok: false, error: 'edge_exhausted' };
    const th = tokenHash(input.token);
    const cid = randomBytes(16).toString('hex');
    const slot = { th, cid, cancelled: false, name: input.name };
    this.opening.set(input.shareId, slot);
    const api = this.deps.api(creds.token);
    let wroteBody = false;
    let taken: Taken | null = null;
    let landed = 0;
    try {
      if (!this.worker) this.worker = this.deps.ensureWorker(creds).catch((e) => { this.worker = null; throw e; });
      await this.worker;
      const snap = this.snapshot(input.source);
      const now = this.deps.now();
      const imgs = [...snap.images.entries()];
      const t = this.take(3 + imgs.length, 'scene');
      if (!t.ok) return this.failOpen(input.shareId, 'budget', false, creds);
      taken = t;
      for (const [sha, img] of imgs) {
        await api.kvPut(creds.accountId, creds.namespaceId, imageKey(sha), img.bytes, { ttlS: IMAGE_TTL_S, metadata: this.meta({ mime: img.mime }) });
        landed++;
      }
      const indexJson = JSON.stringify(snap.index);
      wroteBody = true;
      await api.kvPut(creds.accountId, creds.namespaceId, filesKey(cid), indexJson, { ttlS: RECORD_TTL_S, metadata: this.meta({ savedAt: snap.savedAt }) });
      landed++;
      await api.kvPut(creds.accountId, creds.namespaceId, copyKey(cid), snap.body, { ttlS: RECORD_TTL_S, metadata: this.meta({ savedAt: snap.savedAt }) });
      landed++;
      const pw = input.password !== null ? passwordVerifier(input.password) : undefined;
      if (slot.cancelled) return this.failOpen(input.shareId, 'not_connected', true, creds);
      await this.putRecord(api, creds, { th, cid, origin: input.origin, nonce: input.nonce, name: input.name, pw });
      landed++;
      if (slot.cancelled) return this.failOpen(input.shareId, 'not_connected', true, creds);
      this.opening.delete(input.shareId);
      this.copies.set(input.shareId, {
        shareId: input.shareId, name: input.name, th, cid, token: input.token, source: input.source,
        origin: input.origin, nonce: input.nonce, ...(pw ? { pw } : {}), onGone: input.onGone,
        state: 'ok', savedAt: snap.savedAt, busy: false,
        pushedRev: snap.rev, seenRev: snap.rev, changedAt: now, dirtySince: null, lastPushAt: now, refreshedAt: now,
        recordDirty: false, recordGen: 0, retryAt: 0, backoff: PUSH_BACKOFF_START_MS,
        indexJson, images: new Map(imgs.map(([sha]) => [sha, now])), gone: false,
      });
      this.ensureTimer();
      return { ok: true };
    } catch (e) {
      if (e instanceof WhiteboardNotFoundError) return this.failOpen(input.shareId, 'cloudflare_unreachable', wroteBody, creds);
      return this.failOpen(input.shareId, this.noteError(e), wroteBody, creds);
    } finally {
      this.settle(taken, landed);
    }
  }

  private failOpen(shareId: string, error: EdgeError, wrote: boolean, creds: EdgeCredentials): CopyOpenResult {
    const slot = this.opening.get(shareId);
    this.opening.delete(shareId);
    if (slot && wrote) this.queueDelete(slot.name, slot.th, slot.cid, creds);
    return { ok: false, error };
  }

  private async putRecord(api: CfApi, creds: EdgeCredentials, r: { th: string; cid: string; origin: string; nonce: string; name: string; pw?: PasswordVerifier }): Promise<void> {
    const now = this.deps.now();
    const record: EdgeRecord = { v: 1, inst: installId(this.deps.home), cid: r.cid, origin: r.origin, probeNonce: r.nonce, name: r.name, ...(r.pw ? { pw: r.pw } : {}), savedAt: now };
    await api.kvPut(creds.accountId, creds.namespaceId, recordKey(r.th), JSON.stringify(record), { ttlS: RECORD_TTL_S, metadata: this.meta({ savedAt: now }) });
  }

  // ─── the timer ────────────────────────────────────────────────────────────

  /** The board is gone: the registry closes the share once, and that close revokes the copy. */
  private gone(c: Copy): void {
    if (c.gone) return;
    c.gone = true;
    try { c.onGone(); } catch (e) { this.deps.log(`[edge] board gone: ${(e as Error).message}`); }
  }

  /** One pass: every copy, then every pending revoke. Never throws. */
  async tick(): Promise<void> {
    const now = this.deps.now();
    const work: Promise<void>[] = [];
    // Cloudflare's daily limit is spent: every push would be refused until 00:00 UTC.
    const exhausted = this.exhausted();
    for (const c of [...this.copies.values()]) {
      if (c.busy || c.gone) continue;
      // The board is read first, so a deleted board closes its share even while pushes wait
      // (spent daily limit, backoff; review r2).
      let rev: string;
      try { rev = whiteboardRev(c.source.root, c.source.slug); }
      catch (e) {
        if (e instanceof WhiteboardNotFoundError) this.gone(c);
        continue;
      }
      if (rev !== c.seenRev) { c.seenRev = rev; c.changedAt = now; c.dirtySince ??= now; }
      if (exhausted || now < c.retryAt) continue;
      const spacing = c.state === 'budget' || inBudgetMode(usageToday(this.deps.home, now)) ? BUDGET_PUSH_EVERY_MS : PUSH_SPACING_MS;
      const settled = now - c.changedAt >= DEBOUNCE_MS || (c.dirtySince !== null && now - c.dirtySince >= MAX_DIRTY_MS);
      const due = c.seenRev !== c.pushedRev && settled && now - c.lastPushAt >= spacing;
      const refresh = now - c.refreshedAt >= REFRESH_EVERY_MS;
      if (due || refresh || c.recordDirty) work.push(this.push(c, { refresh, record: refresh || c.recordDirty, scene: due || refresh }));
    }
    for (const [key, p] of this.pending) if (!p.busy && now >= p.nextAt) work.push(this.retry(key, p));
    await Promise.all(work);
    this.maybeStopTimer();
  }

  private async push(c: Copy, what: { refresh: boolean; record: boolean; scene: boolean }): Promise<void> {
    const creds = this.credentials();
    if (!creds) return;
    c.busy = true;
    const api = this.deps.api(creds.token);
    const now = this.deps.now();
    let recordT: Taken | null = null;
    let recordLanded = 0;
    let sceneT: Taken | null = null;
    let sceneLanded = 0;
    // Any push that does not end well waits its backoff before the tick tries it again.
    let failed = true;
    try {
      if (what.record) {
        const t = this.take(1, 'record');
        if (!t.ok) { c.state = 'budget'; return; }
        recordT = t;
        // The record written is the one current NOW; an origin change during the put bumps
        // `recordGen`, so this put does not mark the newer origin as written (lost update).
        const gen = c.recordGen;
        await this.putRecord(api, creds, { th: c.th, cid: c.cid, origin: c.origin, nonce: c.nonce, name: c.name, pw: c.pw });
        recordLanded = 1;
        if (!this.copies.has(c.shareId)) return;
        if (c.recordGen === gen) c.recordDirty = false;
      }
      if (!what.scene) { failed = false; return; }
      c.state = 'pushing';
      const snap = this.snapshot(c.source);
      const fresh = [...snap.images.entries()].filter(([sha]) => {
        const at = c.images.get(sha);
        return at === undefined || now - at > IMAGE_REPUT_AFTER_MS;
      });
      const indexJson = JSON.stringify(snap.index);
      const indexChanged = indexJson !== c.indexJson || what.refresh;
      const n = 1 + (indexChanged ? 1 : 0) + fresh.length;
      const t = this.take(n, 'scene');
      c.lastPushAt = now;
      if (!t.ok) {
        c.state = 'budget';
        // The refresh's record part is done; the scene waits for tomorrow's refresh (7-day TTL),
        // never a record rewrite every tick.
        if (what.refresh) c.refreshedAt = now;
        return;
      }
      sceneT = t;
      for (const [sha, img] of fresh) {
        await api.kvPut(creds.accountId, creds.namespaceId, imageKey(sha), img.bytes, { ttlS: IMAGE_TTL_S, metadata: this.meta({ mime: img.mime }) });
        sceneLanded++;
        c.images.set(sha, now);
      }
      if (indexChanged) {
        await api.kvPut(creds.accountId, creds.namespaceId, filesKey(c.cid), indexJson, { ttlS: RECORD_TTL_S, metadata: this.meta({ savedAt: snap.savedAt }) });
        sceneLanded++;
      }
      await api.kvPut(creds.accountId, creds.namespaceId, copyKey(c.cid), snap.body, { ttlS: RECORD_TTL_S, metadata: this.meta({ savedAt: snap.savedAt }) });
      sceneLanded++;
      if (!this.copies.has(c.shareId)) return;
      c.indexJson = indexJson;
      c.pushedRev = snap.rev;
      c.dirtySince = c.seenRev === snap.rev ? null : c.dirtySince;
      c.savedAt = snap.savedAt;
      if (what.refresh) c.refreshedAt = now;
      c.state = t.budget ? 'budget' : 'ok';
      delete c.error;
      failed = false;
    } catch (e) {
      if (e instanceof WhiteboardNotFoundError) { this.gone(c); return; }
      c.state = 'error';
      c.error = this.noteError(e);
    } finally {
      c.busy = false;
      this.settle(recordT, recordLanded);
      this.settle(sceneT, sceneLanded);
      if (failed) {
        c.retryAt = now + c.backoff;
        c.backoff = Math.min(PUSH_BACKOFF_MAX_MS, c.backoff * 2);
      } else {
        c.retryAt = 0;
        c.backoff = PUSH_BACKOFF_START_MS;
      }
    }
  }

  /** D20: a restarted tunnel's origin and nonce go into the record (1 write). */
  async setOrigin(shareId: string, origin: string, nonce: string): Promise<void> {
    const c = this.copies.get(shareId);
    if (!c) return;
    c.origin = origin;
    c.nonce = nonce;
    c.recordDirty = true;
    c.recordGen++;
    // A new origin is worth a try at once, whatever an earlier failure's backoff said.
    c.retryAt = 0;
    c.backoff = PUSH_BACKOFF_START_MS;
    if (!c.busy) await this.push(c, { refresh: false, record: true, scene: false });
  }

  // ─── revoke ───────────────────────────────────────────────────────────────

  private queueDelete(board: string, th: string, cid: string, creds: EdgeCredentials | null): Promise<void> {
    const key = recordKey(th);
    const p: Pending = { board, since: this.deps.now(), record: key, rest: [copyKey(cid), filesKey(cid)], nextAt: 0, backoff: REVOKE_BACKOFF_START_MS, busy: false };
    this.pending.set(key, p);
    this.ensureTimer();
    return creds ? this.retry(key, p) : Promise.resolve();
  }

  private async retry(key: string, p: Pending): Promise<void> {
    const creds = this.credentials();
    if (!creds) return;
    p.busy = true;
    const api = this.deps.api(creds.token);
    try {
      if (p.record) { await api.kvDelete(creds.accountId, creds.namespaceId, p.record); p.record = null; }
      if (p.rest.length) { await api.kvBulkDelete(creds.accountId, creds.namespaceId, p.rest); p.rest = []; }
      this.pending.delete(key);
    } catch (e) {
      this.noteError(e);
      p.nextAt = this.deps.now() + p.backoff;
      p.backoff = Math.min(REVOKE_BACKOFF_MAX_MS, p.backoff * 2);
    } finally {
      p.busy = false;
    }
    this.maybeStopTimer();
  }

  /**
   * D15 step 1 of a close: the record delete is sent now (resolves when the first try ends; a
   * failure stays pending). A copy still opening is cancelled and its writes taken back.
   */
  revoke(shareId: string): Promise<void> {
    const slot = this.opening.get(shareId);
    if (slot) { slot.cancelled = true; return Promise.resolve(); }
    const c = this.copies.get(shareId);
    if (!c) return Promise.resolve();
    this.copies.delete(shareId);
    return this.queueDelete(c.name, c.th, c.cid, this.credentials());
  }

  /** The records still standing after their share closed (the sheet's pending line). */
  pendingRevokes(): Array<{ board: string; since: number }> {
    return [...this.pending.values()].filter((p) => p.record !== null).map((p) => ({ board: p.board, since: p.since }));
  }

  status(shareId: string): PublicShareCopy | null {
    const c = this.copies.get(shareId);
    if (!c) return this.opening.has(shareId) ? { on: true, state: 'starting' } : null;
    return { on: true, state: c.state, ...(c.savedAt !== undefined ? { savedAt: c.savedAt } : {}), ...(c.error ? { error: c.error } : {}) };
  }

  /** True when the share's link may be the fixed one (a record stands behind it). */
  serving(shareId: string): boolean {
    return this.copies.has(shareId);
  }

  /** Copies this process holds open (the disconnect check counts them too). */
  openCount(): number { return this.copies.size + this.opening.size; }

  // ─── shutdown and boot ────────────────────────────────────────────────────

  /** D15: ONE bulk delete of every record this process owns, waited for at most 1 s. */
  async shutdown(waitMs: number = SHUTDOWN_DELETE_MS): Promise<void> {
    if (this.stopTimer) { this.stopTimer(); this.stopTimer = null; }
    const keys = new Set<string>();
    for (const c of this.copies.values()) keys.add(recordKey(c.th));
    for (const s of this.opening.values()) { s.cancelled = true; keys.add(recordKey(s.th)); }
    for (const p of this.pending.values()) if (p.record) keys.add(p.record);
    this.copies.clear();
    const creds = this.credentials();
    if (!creds || keys.size === 0) return;
    const send = this.deps.api(creds.token).kvBulkDelete(creds.accountId, creds.namespaceId, [...keys]).catch(() => undefined);
    let t: NodeJS.Timeout | undefined;
    await Promise.race([send, new Promise<void>((r) => { t = setTimeout(r, waitMs); t.unref?.(); })]);
    if (t) clearTimeout(t);
  }

  /**
   * D5, D15: at boot, every orphan key of this install (its pid not alive here, or this very pid
   * under another boot id) is deleted, records first. A peer server's keys and another install's
   * are never touched. Never throws.
   */
  async reconcile(): Promise<number> {
    const creds = this.credentials();
    if (!creds) return 0;
    try {
      const api = this.deps.api(creds.token);
      const inst = installId(this.deps.home);
      const orphan = (m: KeyMeta | undefined): boolean => {
        if (!m || m.inst !== inst || m.boot === this.deps.boot) return false;
        if (m.pid === this.deps.pid) return true;
        return !this.deps.alive(m.pid);
      };
      const records = (await api.kvList(creds.accountId, creds.namespaceId, 't:')).filter((k) => orphan(k.metadata)).map((k) => k.name);
      if (records.length) await api.kvBulkDelete(creds.accountId, creds.namespaceId, records);
      const rest: string[] = [];
      for (const prefix of ['s:', 'f:']) {
        for (const k of await api.kvList(creds.accountId, creds.namespaceId, prefix)) if (orphan(k.metadata)) rest.push(k.name);
      }
      if (rest.length) await api.kvBulkDelete(creds.accountId, creds.namespaceId, rest);
      return records.length;
    } catch (e) {
      this.noteError(e);
      this.deps.log(`[edge] boot reconcile: ${edgeErrorOf(e)}`);
      return 0;
    }
  }

  /** Tests only: forget everything without a call. */
  resetForTests(): void {
    if (this.stopTimer) { this.stopTimer(); this.stopTimer = null; }
    this.copies.clear(); this.opening.clear(); this.pending.clear();
    this.worker = null; this.creds = undefined; this.exhaustedUntil = 0; this.lastError = undefined;
  }
}

/** The process's one copy keeper (the server wires it into the share registry). */
export const edgeCopies = new EdgeCopies();
