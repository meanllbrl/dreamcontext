/**
 * The phone's live voice take: the recording reaches the Mac WHILE it is being made (owner,
 * 2026-12-05, rule isme3ydlzb: "ses kaydı kayıp olmamalı ... 15 20 dk konuşuyorum").
 *
 * Every few seconds the recorder hands this uploader a piece of PCM16 (16 kHz mono). Pieces go
 * out in order, each at its byte offset (`PUT /api/agent/voice/take/:ref/chunk?at=N`), so a retry
 * is harmless and a gap is impossible: the Mac takes only bytes it does not hold yet and refuses
 * one that would skip ahead, answering with what it holds. A failed send waits and tries again,
 * forever, until it lands or the owner throws the take away. Nothing is ever dropped.
 *
 * Pieces not yet on the Mac also sit in this phone's IndexedDB (`dc-phone-live`), and the take's
 * ref in localStorage, so a reload or iOS killing the app in the background loses at most the
 * piece still being recorded: the next launch sends what was left and offers the take
 * ({@link pendingLiveTakes}). The Mac side: `src/lib/voice/longTake.ts`.
 */

export const LIVE_CHUNK_MS = 4000;
export const LIVE_RATE = 16_000;
/** One request's time limit: a piece is ~128 KB, and `finish` answers within ~15 s. */
export const LIVE_REQUEST_TIMEOUT_MS = 30_000;
const LS_KEY = 'dc-live-take';
const DB_NAME = 'dc-phone-live';
const STORE = 'chunks';

type FetchLike = typeof fetch;

/** What the Mac says about a take (`longTakeStatus`). */
export interface LiveTakeStatus {
  ref: string;
  state: 'live' | 'transcribing' | 'done';
  bytes: number;
  ms: number;
  parts?: { total: number; done: number };
  text?: string;
  quality?: string;
  language?: string;
  failed?: Array<{ startMs: number; endMs: number }>;
  /** While transcribing: false when no job runs (a Mac restart cut it); `finish` resumes it. */
  running?: boolean;
  garbled?: boolean;
  heard?: string;
  /** The "Anlayamadım" cue, spoken in the take's language (a garbled short take). */
  cue?: { b64?: string };
}

/** The take this phone left unfinished (a reload, the app killed), as localStorage holds it. */
export interface PendingLiveTake { ref: string; vault: string | null; conv: string | null; at: number }

/** Every take this phone left unfinished, oldest first. One record per take, by its ref: a new
 *  take never overwrites an older one still waiting, and each take removes only its own record
 *  (review r1: a single slot lost the older take for good). An earlier single record is read as
 *  a list of one. */
export function pendingLiveTakes(): PendingLiveTake[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || '[]') as unknown;
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    return list.filter((p): p is PendingLiveTake =>
      !!p && typeof (p as PendingLiveTake).ref === 'string' && /^vt_[0-9a-f]{32}$/.test((p as PendingLiveTake).ref));
  } catch { return []; }
}
function writeLive(list: PendingLiveTake[]): void {
  try { if (list.length) localStorage.setItem(LS_KEY, JSON.stringify(list)); else localStorage.removeItem(LS_KEY); } catch { /* private mode */ }
}
function rememberLive(p: PendingLiveTake): void {
  writeLive([...pendingLiveTakes().filter((q) => q.ref !== p.ref), p]);
}
function forgetLive(ref: string | null): void {
  if (ref) writeLive(pendingLiveTakes().filter((q) => q.ref !== ref));
}

/** The takes a page has adopted to offer: exactly one composer offers a take (review r1: every
 *  mounted chat offered the same take, so it could go twice or into the wrong chat). */
const claimed = new Set<string>();
/** Claim a pending take for one composer; false when another already holds it. */
export function claimLiveTake(ref: string): boolean {
  if (claimed.has(ref)) return false;
  claimed.add(ref);
  return true;
}
export function releaseLiveTake(ref: string): void { claimed.delete(ref); }
/** Said on `window` when a take left mid-recording is on the Mac and free to be offered again. */
export const LIVE_TAKE_RELEASED = 'dc:live-take-released';

/**
 * The unfinished take a composer of chat `conv` in `vault` offers: its own chat's newest one
 * nobody here has claimed yet. A take recorded before its chat had an id (`conv` null) belongs to
 * whichever composer of the vault claims it first, never to two.
 */
export function pendingLiveTakeFor(vault: string | null, conv: string | null): PendingLiveTake | null {
  const mine = pendingLiveTakes().filter((p) => p.vault === vault && !claimed.has(p.ref) && (p.conv === conv || p.conv === null));
  return [...mine].reverse().find((p) => p.conv === conv && p.conv !== null) ?? mine[mine.length - 1] ?? null;
}

// ─── The pieces not yet on the Mac, on this phone ────────────────────────────────────────

let dbOpening: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  if (dbOpening) return dbOpening;
  const f = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!f || typeof f.open !== 'function') return Promise.resolve(null);
  dbOpening = new Promise<IDBDatabase | null>((resolve) => {
    let r: IDBOpenDBRequest;
    try { r = f.open(DB_NAME, 1); } catch { resolve(null); return; }
    r.onupgradeneeded = () => { try { r.result.createObjectStore(STORE, { keyPath: ['ref', 'at'] }); } catch { /* answered below */ } };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
    r.onblocked = () => resolve(null);
  }).then((d) => { if (!d) dbOpening = null; return d; });
  return dbOpening;
}
function idbReq<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
async function savePiece(ref: string, at: number, data: Uint8Array): Promise<void> {
  try { const d = await db(); if (d) await idbReq(d.transaction(STORE, 'readwrite').objectStore(STORE).put({ ref, at, data })); } catch { /* memory still holds it */ }
}
async function dropPiece(ref: string, at: number): Promise<void> {
  try { const d = await db(); if (d) await idbReq(d.transaction(STORE, 'readwrite').objectStore(STORE).delete([ref, at])); } catch { /* quiet */ }
}
async function piecesOf(ref: string): Promise<Array<{ at: number; data: Uint8Array }>> {
  try {
    const d = await db();
    if (!d) return [];
    const all = await idbReq(d.transaction(STORE, 'readonly').objectStore(STORE).getAll(IDBKeyRange.bound([ref, 0], [ref, Number.MAX_SAFE_INTEGER]))) as Array<{ at: number; data: Uint8Array }>;
    return all.sort((a, b) => a.at - b.at);
  } catch { return []; }
}

/** Float samples (-1..1) to PCM16 little-endian bytes. */
export function pcm16Bytes(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out;
}

/** The wait before send attempt n (1-based) after a failure: quick first, never hammering. */
export function backoffMs(n: number): number {
  return Math.min(10_000, 800 * 2 ** Math.max(0, n - 1));
}

function headers(vault: string | null, json = false): Record<string, string> {
  return { ...(vault ? { 'X-Dreamcontext-Vault': vault } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}) };
}

/**
 * One live take's way to the Mac. `push` queues a piece; the queue drains in order on its own.
 * `finish` waits for every piece to land, then asks the Mac to transcribe and polls the result.
 */
export class LiveTakeUpload {
  ref: string | null = null;
  /** Bytes queued so far (the next piece's offset). */
  private queued = 0;
  /** Bytes the Mac confirmed it holds. */
  confirmed = 0;
  private pieces: Array<{ at: number; data: Uint8Array }> = [];
  private draining: Promise<void> | null = null;
  private closed = false;
  /** Stopped waiting (the page went away): nothing deleted, the next launch picks it up. */
  private halted = false;
  /** Its composer went away mid-take (`leave`): nothing more is recorded into it. */
  private left = false;
  private fails = 0;
  private wake: (() => void) | null = null;
  private opening: Promise<string | null> | null = null;
  /** Called whenever the Mac confirms more, or a send fails (the composer's one-line state). */
  onState: ((s: { confirmed: number; queued: number; offline: boolean }) => void) | null = null;

  /**
   * `mac`: the desktop app's own take. Nothing of it is kept in the page (its origin changes every
   * launch, so it would never be found again): the shell keeps what the store has not confirmed
   * (`nativeTape.ts`), and `box` is the chat it is offered to again.
   */
  constructor(private readonly o: {
    vault: string | null; conv: string | null; ui?: string; mac?: { box: string; fresh: boolean };
    fetchImpl?: FetchLike; sleep?: (ms: number) => Promise<void>;
  }) {}

  /** A Mac take already in the store ("Unfinished recording"), to be written out as it stands. */
  static stored(ref: string, bytes: number, o: { vault: string | null; box: string; fetchImpl?: FetchLike; sleep?: (ms: number) => Promise<void> }): LiveTakeUpload {
    const { box, ...rest } = o;
    const u = new LiveTakeUpload({ ...rest, conv: null, mac: { box, fresh: false } });
    u.ref = ref;
    u.queued = u.confirmed = bytes;
    return u;
  }
  private forget(ref: string | null): void { if (!this.o.mac) forgetLive(ref); }

  /** Every request of the take, with a time limit: a request the tunnel swallowed (no answer,
   *  no error) used to hold the send loop for good, so a message sat on "Sending the last 0:04…"
   *  forever (owner, 2026-12-06). Past the limit it counts as failed and is tried again. */
  private get f(): FetchLike {
    const base = this.o.fetchImpl ?? fetch;
    return ((input: RequestInfo | URL, init?: RequestInit) => {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), LIVE_REQUEST_TIMEOUT_MS);
      return base(input, { ...init, signal: c.signal }).finally(() => clearTimeout(t));
    }) as FetchLike;
  }
  private sleep(ms: number): Promise<void> {
    if (this.o.sleep) return this.o.sleep(ms);
    return new Promise((r) => { const t = setTimeout(r, ms); this.wake = () => { clearTimeout(t); r(); }; });
  }
  /** Try again now (the connection came back, the app came to the front). */
  nudge(): void { this.wake?.(); }

  /** Bytes recorded into this take so far (on the Mac or still on their way). */
  get queuedBytes(): number { return this.queued; }

  /** Stop every loop without throwing anything away: the take stays on the Mac and its unsent
   *  pieces on the phone, for the next launch ({@link pendingLiveTakes}). */
  halt(): void { this.halted = true; this.closed = true; this.wake?.(); }

  /** What the Mac holds of this take; 'gone' when it no longer knows it, null when unreachable. */
  async status(): Promise<LiveTakeStatus | 'gone' | null> {
    if (!this.ref) return null;
    try {
      const res = await this.f(`/api/agent/voice/take/${this.ref}`, { headers: headers(this.o.vault) });
      if (res.status === 404) { this.forget(this.ref); return 'gone'; }
      return res.ok ? await res.json() as LiveTakeStatus : null;
    } catch { return null; }
  }

  /** Adopt a take this phone left unfinished: its ref and the pieces still on the phone. */
  static async resume(p: PendingLiveTake, o: { fetchImpl?: FetchLike; sleep?: (ms: number) => Promise<void> } = {}): Promise<LiveTakeUpload> {
    const u = new LiveTakeUpload({ vault: p.vault, conv: p.conv, ...o });
    u.ref = p.ref;
    const left = await piecesOf(p.ref);
    for (const piece of left) u.pieces.push(piece);
    const last = left[left.length - 1];
    u.queued = last ? last.at + last.data.length : 0;
    void u.drain();
    return u;
  }

  private open(): Promise<string | null> {
    if (this.ref) return Promise.resolve(this.ref);
    if (this.opening) return this.opening;
    this.opening = (async () => {
      for (let n = 1; !this.closed; n++) {
        try {
          const res = await this.f('/api/agent/voice/take', {
            method: 'POST', headers: headers(this.o.vault, true),
            body: JSON.stringify({ ...(this.o.conv ? { conv: this.o.conv } : {}), ...(this.o.ui ? { ui: this.o.ui } : {}), ...(this.o.mac ? { mac: true, ...this.o.mac } : {}) }),
          });
          const body = await res.json().catch(() => ({})) as { ref?: string };
          if (res.ok && typeof body.ref === 'string') {
            this.ref = body.ref;
            if (this.o.mac) return body.ref;
            rememberLive({ ref: body.ref, vault: this.o.vault, conv: this.o.conv, at: Date.now() });
            // This page records it: never offered here as an unfinished take of another chat.
            claimed.add(body.ref);
            // Pieces recorded before the ref existed are on the phone from now on too.
            for (const p of this.pieces) void savePiece(body.ref, p.at, p.data);
            return body.ref;
          }
        } catch { /* offline */ }
        this.report(true);
        await this.sleep(backoffMs(n));
      }
      return null;
    })();
    return this.opening;
  }

  /** Open the take in the store now, before its first piece. The ref, or null once given up. */
  begin(): Promise<string | null> { return this.open(); }

  push(data: Uint8Array): void {
    if (this.closed || this.left || data.length === 0) return;
    const piece = { at: this.queued, data };
    this.queued += data.length;
    this.pieces.push(piece);
    if (this.ref && !this.o.mac) void savePiece(this.ref, piece.at, piece.data);
    void this.drain();
  }

  private report(offline: boolean): void {
    this.onState?.({ confirmed: this.confirmed, queued: this.queued, offline });
  }

  private drain(): Promise<void> {
    this.draining ??= this.sendAll();
    return this.draining;
  }
  private async sendAll(): Promise<void> {
    try {
      const ref = await this.open();
      while (ref && !this.closed && this.pieces.length) {
        const piece = this.pieces[0];
        let ok = false;
        try {
          const res = await this.f(`/api/agent/voice/take/${ref}/chunk?at=${piece.at}`, {
            method: 'PUT', headers: { ...headers(this.o.vault), 'Content-Type': 'application/octet-stream' }, body: piece.data as unknown as BodyInit,
          });
          const body = await res.json().catch(() => ({})) as { bytes?: number; error?: string };
          if (res.ok || (res.status === 409 && typeof body.bytes === 'number' && body.bytes >= piece.at + piece.data.length)) {
            ok = true;
            this.confirmed = Math.max(this.confirmed, typeof body.bytes === 'number' ? body.bytes : piece.at + piece.data.length);
          } else if (res.status === 404 || res.status === 413) {
            // The take is gone (deleted on the Mac) or full: nothing more can land; stop here.
            this.closed = true;
            break;
          }
        } catch { /* offline: wait and try again */ }
        if (ok) {
          this.pieces.shift();
          this.fails = 0;
          if (!this.o.mac) void dropPiece(ref, piece.at);
          this.report(false);
        } else {
          this.fails += 1;
          this.report(true);
          await this.sleep(backoffMs(this.fails));
        }
      }
    } finally {
      // In the same tick the loop ends: a piece pushed right after starts a new one.
      this.draining = null;
    }
  }

  /** Every piece is on the Mac. */
  get settled(): boolean { return !!this.ref && this.pieces.length === 0; }

  /**
   * Wait for every piece to land (however long the connection takes to come back), then close
   * the take and poll the transcript. `onProgress` gets the parts done so far.
   */
  async finish(onProgress?: (s: LiveTakeStatus | { state: 'uploading'; confirmed: number; queued: number }) => void): Promise<LiveTakeStatus | null> {
    for (let n = 1; !this.settled; n++) {
      if (this.halted) return null;
      if (this.closed) break;
      onProgress?.({ state: 'uploading', confirmed: this.confirmed, queued: this.queued });
      // The Mac's store is on this machine: the last piece is there in a moment, not in 800 ms.
      if (this.o.mac) { await this.drain(); continue; }
      void this.drain();
      await this.sleep(Math.min(1500, backoffMs(n)));
    }
    const ref = this.ref;
    if (!ref) return null;
    let status: LiveTakeStatus | null = null;
    for (let n = 1; ; n++) {
      if (this.halted) return null;
      try {
        // Close it once; ask `finish` again only when the Mac says no job runs (a restart cut it).
        const res = n === 1 || (status?.state === 'transcribing' && status.running === false)
          ? await this.f(`/api/agent/voice/take/${ref}/finish`, { method: 'POST', headers: headers(this.o.vault) })
          : await this.f(`/api/agent/voice/take/${ref}`, { headers: headers(this.o.vault) });
        if (res.status === 404) { this.forget(ref); return null; }
        if (res.ok) {
          status = await res.json() as LiveTakeStatus;
          onProgress?.(status);
          if (status.state === 'done') break;
        }
      } catch { /* offline: the Mac goes on transcribing; ask again */ }
      await this.sleep(n === 1 ? 1000 : 2000);
    }
    this.forget(ref);
    return status;
  }

  /**
   * The composer recording this take went away mid-take: its chat was left, the page lives on
   * (2026-12-13). `halt()` there lost what had not gone yet, the whole take when it was under
   * {@link LIVE_CHUNK_MS}, and kept the take claimed by this page, so its chat never offered it.
   * Now nothing more is recorded into it, every piece it holds still goes to the Mac (kept on the
   * phone meanwhile), and then its loops stop and the claim is let go: the chat offers it again
   * (send or delete, {@link LIVE_TAKE_RELEASED}). Never sent, never deleted.
   */
  leave(): void {
    if (this.closed || this.left) return;
    this.left = true;
    if (this.queued === 0) { this.halt(); return; }
    void (async () => {
      for (let n = 1; !this.closed && !this.settled; n++) {
        await this.drain();
        if (!this.closed && !this.settled) await this.sleep(backoffMs(n));
      }
      const ref = this.ref;
      this.halt();
      if (!ref) return;
      releaseLiveTake(ref);
      try { globalThis.dispatchEvent?.(new Event(LIVE_TAKE_RELEASED)); } catch { /* no window */ }
    })();
  }

  /** The owner threw it away: nothing more is sent, the Mac drops what it holds. */
  async discard(): Promise<void> {
    this.closed = true;
    this.wake?.();
    const ref = this.ref ?? (this.opening ? await this.opening : null);
    this.forget(ref);
    if (!this.o.mac) for (const p of this.pieces) if (ref) void dropPiece(ref, p.at);
    this.pieces = [];
    if (!ref) return;
    if (this.o.mac) { await deleteMacTake(ref, this.o.vault, this.o); return; }
    try { await this.f(`/api/agent/voice/take/${ref}`, { method: 'DELETE', headers: headers(this.o.vault) }); } catch { /* the Mac keeps an unsent live take; harmless */ }
  }
}

// ─── The desktop app's unfinished recordings, in the store ("Unfinished recording") ──────

/** What the store offers a chat: a take its page lost, whole, held by nobody. */
export interface MacTake { ref: string; ms: number; state: LiveTakeStatus['state'] }
/** Said on `window` when a take of this page was let go: every chat asks the store again. */
export const MAC_TAKE_KEPT = 'dc:mac-take-kept';

type Net = { fetchImpl?: FetchLike; sleep?: (ms: number) => Promise<void> };
async function ask(path: string, vault: string | null, init: RequestInit, net: Net): Promise<Response | null> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), LIVE_REQUEST_TIMEOUT_MS);
  try {
    return await (net.fetchImpl ?? fetch)(path, { ...init, headers: headers(vault, !!init.body), signal: c.signal });
  } catch { return null; } finally { clearTimeout(t); }
}

/** Tell the store what became of a take, a few times: one it did not hear about would come back as
 *  a recording he already sent, or threw away. The status it settled on, or null. */
async function settleTake(path: string, method: string, vault: string | null, net: Net): Promise<number | null> {
  for (let n = 1; n <= 4; n++) {
    const res = await ask(path, vault, { method }, net);
    if (res && (res.ok || [403, 404, 409].includes(res.status))) return res.status;
    await (net.sleep ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms); })))(backoffMs(n));
  }
  return null;
}
/** Drop the store's copy of a take. One already written out is kept as a file and offered no more. */
export async function deleteMacTake(ref: string, vault: string | null, net: Net = {}): Promise<void> {
  const status = await settleTake(`/api/agent/voice/take/${ref}`, 'DELETE', vault, net);
  if (status === 409) await deliveredMacTake(ref, vault, net);
  else if (status !== null) sentClaims.delete(ref);
}
/** Its words reached a message (or it had none): never offered again, the file stays. This page
 *  stops offering it at once, before the store has answered: a second Send would send it twice. */
export async function deliveredMacTake(ref: string, vault: string | null, net: Net = {}): Promise<void> {
  sentClaims.delete(ref);
  await settleTake(`/api/agent/voice/take/${ref}/delivered`, 'POST', vault, net);
}

/** Takes this page claimed with Send or Delete and has not settled yet: the store calls them held,
 *  so only this page can offer them again (its chat was closed, or the send failed). */
const sentClaims = new Map<string, MacTake & { vault: string | null; box: string }>();

/** The unfinished recordings of chat `box`, oldest first. `fresh`: a chat with no message yet. */
export async function listMacTakes(vault: string | null, box: string, fresh: boolean, net: Net = {}): Promise<MacTake[]> {
  const mine = [...sentClaims.values()].filter((c) => c.vault === vault && c.box === box);
  const res = await ask(`/api/agent/voice/takes?box=${encodeURIComponent(box)}${fresh ? '&fresh=1' : ''}`, vault, {}, net);
  const body = res?.ok ? await res.json().catch(() => null) as { takes?: MacTake[] } | null : null;
  const free = Array.isArray(body?.takes) ? body.takes : [];
  return [...mine.filter((m) => !free.some((f) => f.ref === m.ref)), ...free];
}
/** Take it for Send or Delete. False: another window was first. Null: the store did not answer. */
export async function claimMacTake(take: MacTake, vault: string | null, box: string, net: Net = {}): Promise<boolean | null> {
  if (sentClaims.has(take.ref)) return true;
  const res = await ask(`/api/agent/voice/take/${take.ref}/claim`, vault, { method: 'POST' }, net);
  if (!res) return null;
  if (res.ok) { sentClaims.set(take.ref, { ...take, vault, box }); return true; }
  return res.status === 409 || res.status === 404 ? false : null;
}
/** The chat got its first message: only it may offer its takes from here on. */
export function settleMacTakes(vault: string | null, box: string): void {
  void ask('/api/agent/voice/takes/settle', vault, { method: 'POST', body: JSON.stringify({ box }) }, {});
}

/** Where the Mac serves a take's audio (the phone's `<audio>`; cookie auth, `?vault=`). */
export function takeAudioUrl(ref: string, vault: string | null): string {
  return `/api/agent/voice/take/${ref}/audio${vault ? `?vault=${encodeURIComponent(vault)}` : ''}`;
}

/** `m:ss` for the owner. */
export function clockOf(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
