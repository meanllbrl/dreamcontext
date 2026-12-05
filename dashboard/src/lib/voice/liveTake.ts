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
 * ({@link pendingLiveTake}). The Mac side: `src/lib/voice/longTake.ts`.
 */

export const LIVE_CHUNK_MS = 4000;
export const LIVE_RATE = 16_000;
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
  garbled?: boolean;
  heard?: string;
  /** The "Anlayamadım" cue, spoken in the take's language (a garbled short take). */
  cue?: { b64?: string };
}

/** The take this phone left unfinished (a reload, the app killed), as localStorage holds it. */
export interface PendingLiveTake { ref: string; vault: string | null; conv: string | null; at: number }

export function pendingLiveTake(): PendingLiveTake | null {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null') as PendingLiveTake | null;
    return raw && typeof raw.ref === 'string' && /^vt_[0-9a-f]{32}$/.test(raw.ref) ? raw : null;
  } catch { return null; }
}
function rememberLive(p: PendingLiveTake | null): void {
  try { if (p) localStorage.setItem(LS_KEY, JSON.stringify(p)); else localStorage.removeItem(LS_KEY); } catch { /* private mode */ }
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
  private draining = false;
  private closed = false;
  /** Stopped waiting (the page went away): nothing deleted, the next launch picks it up. */
  private halted = false;
  private fails = 0;
  private wake: (() => void) | null = null;
  private opening: Promise<string | null> | null = null;
  /** Called whenever the Mac confirms more, or a send fails (the composer's one-line state). */
  onState: ((s: { confirmed: number; queued: number; offline: boolean }) => void) | null = null;

  constructor(private readonly o: { vault: string | null; conv: string | null; ui?: string; fetchImpl?: FetchLike; sleep?: (ms: number) => Promise<void> }) {}

  private get f(): FetchLike { return this.o.fetchImpl ?? fetch; }
  private sleep(ms: number): Promise<void> {
    if (this.o.sleep) return this.o.sleep(ms);
    return new Promise((r) => { const t = setTimeout(r, ms); this.wake = () => { clearTimeout(t); r(); }; });
  }
  /** Try again now (the connection came back, the app came to the front). */
  nudge(): void { this.wake?.(); }

  /** Bytes recorded into this take so far (on the Mac or still on their way). */
  get queuedBytes(): number { return this.queued; }

  /** Stop every loop without throwing anything away: the take stays on the Mac and its unsent
   *  pieces on the phone, for the next launch ({@link pendingLiveTake}). */
  halt(): void { this.halted = true; this.closed = true; this.wake?.(); }

  /** What the Mac holds of this take; 'gone' when it no longer knows it, null when unreachable. */
  async status(): Promise<LiveTakeStatus | 'gone' | null> {
    if (!this.ref) return null;
    try {
      const res = await this.f(`/api/agent/voice/take/${this.ref}`, { headers: headers(this.o.vault) });
      if (res.status === 404) { rememberLive(null); return 'gone'; }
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
            body: JSON.stringify({ ...(this.o.conv ? { conv: this.o.conv } : {}), ...(this.o.ui ? { ui: this.o.ui } : {}) }),
          });
          const body = await res.json().catch(() => ({})) as { ref?: string };
          if (res.ok && typeof body.ref === 'string') {
            this.ref = body.ref;
            rememberLive({ ref: body.ref, vault: this.o.vault, conv: this.o.conv, at: Date.now() });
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

  push(data: Uint8Array): void {
    if (this.closed || data.length === 0) return;
    const piece = { at: this.queued, data };
    this.queued += data.length;
    this.pieces.push(piece);
    if (this.ref) void savePiece(this.ref, piece.at, piece.data);
    void this.drain();
  }

  private report(offline: boolean): void {
    this.onState?.({ confirmed: this.confirmed, queued: this.queued, offline });
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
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
          void dropPiece(ref, piece.at);
          this.report(false);
        } else {
          this.fails += 1;
          this.report(true);
          await this.sleep(backoffMs(this.fails));
        }
      }
    } finally {
      this.draining = false;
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
      void this.drain();
      await this.sleep(Math.min(1500, backoffMs(n)));
    }
    const ref = this.ref;
    if (!ref) return null;
    let status: LiveTakeStatus | null = null;
    for (let n = 1; ; n++) {
      if (this.halted) return null;
      try {
        const res = n === 1
          ? await this.f(`/api/agent/voice/take/${ref}/finish`, { method: 'POST', headers: headers(this.o.vault) })
          : await this.f(`/api/agent/voice/take/${ref}`, { headers: headers(this.o.vault) });
        if (res.status === 404) { rememberLive(null); return null; }
        if (res.ok) {
          status = await res.json() as LiveTakeStatus;
          onProgress?.(status);
          if (status.state === 'done') break;
        }
      } catch { /* offline: the Mac goes on transcribing; ask again */ }
      await this.sleep(n === 1 ? 1000 : 2000);
    }
    rememberLive(null);
    return status;
  }

  /** The owner threw it away: nothing more is sent, the Mac drops what it holds. */
  async discard(): Promise<void> {
    this.closed = true;
    this.wake?.();
    const ref = this.ref ?? (this.opening ? await this.opening : null);
    rememberLive(null);
    for (const p of this.pieces) if (ref) void dropPiece(ref, p.at);
    this.pieces = [];
    if (!ref) return;
    try { await this.f(`/api/agent/voice/take/${ref}`, { method: 'DELETE', headers: headers(this.o.vault) }); } catch { /* the Mac keeps an unsent live take; harmless */ }
  }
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
