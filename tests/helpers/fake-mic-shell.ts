/**
 * The desktop shell's microphone without a microphone: the rules of `desktop/src-tauri/src/mic.rs`
 * (one open take, shelved by a press elsewhere; samples forgotten only below `ack`; a take let go
 * of ends in one rest file) over samples a test feeds, and the take routes over the real store.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  openLongTake, appendChunk, readLongRecord, deleteLongTake, finishLongTake, freeMacTakes, claimMacTake, deliveredMacTake,
  settleMacBox, restDir,
} from '../../src/lib/voice/longTake.js';
import type { NativeRead, TapePlace } from '../../dashboard/src/lib/voice/nativeMic.js';
import type { TapeShell } from '../../dashboard/src/lib/voice/nativeTape.js';

export const RATE = 16_000;
export const SECOND = RATE * 2;

interface Take {
  id: number; owner?: string; claimed: boolean; rate: number; startedAt: number;
  samples: number[] | Float32Array; gone: number; total: number; recording: boolean; wall: number;
  place: { ref: string; at: number } | null;
}

export class FakeShell implements TapeShell {
  takes = new Map<number, Take>();
  open: Take | null = null;
  rate = RATE;
  /** Says no to the next begin, as a refused microphone does. */
  refuse: string | null = null;
  /** Holds every begin until released. */
  gate: Promise<void> | null = null;
  begins = 0;
  private next = 1;

  constructor(private readonly now: () => number = Date.now) {}

  get listening(): boolean { return [...this.takes.values()].some((t) => t.recording); }
  /** How many samples the shell holds right now, over every take. */
  get held(): number { return [...this.takes.values()].reduce((n, t) => n + t.samples.length, 0); }

  async begin(by: { owner?: string; takeRef?: string; at?: number }): Promise<{ id: number; sinceMs: number }> {
    if (this.gate) await this.gate;
    if (this.refuse) { const e = this.refuse; this.refuse = null; throw new Error(e); }
    this.begins++;
    const o = this.open;
    if (o?.recording && (!o.claimed || o.owner === by.owner)) {
      o.claimed = true;
      o.owner = by.owner;
      return { id: o.id, sinceMs: this.now() - o.startedAt };
    }
    if (o) this.end(o);
    const t: Take = {
      id: this.next++, owner: by.owner, claimed: true, rate: this.rate, startedAt: this.now(), samples: new Float32Array(0), gone: 0,
      total: 0, recording: true, wall: 0, place: by.takeRef ? { ref: by.takeRef, at: by.at ?? 0 } : null,
    };
    this.takes.set(t.id, t);
    this.open = t;
    return { id: t.id, sinceMs: 0 };
  }

  private end(t: Take): void {
    if (!t.recording) return;
    t.recording = false;
    t.wall = this.now() - t.startedAt;
    if (this.open === t) this.open = null;
  }

  /** The input gave nothing and was opened again at another rate (`set_rate` in mic.rs). */
  reopen(rate: number): void { if (this.open && this.open.total === 0) this.open.rate = rate; }

  /** The device delivered this much. */
  feed(samples: Float32Array): void {
    const t = this.open;
    if (!t?.recording) return;
    const all = new Float32Array(t.samples.length + samples.length);
    all.set(t.samples as Float32Array);
    all.set(samples, t.samples.length);
    t.samples = all;
    t.total += samples.length;
  }

  private find(id: number): Take {
    const t = this.takes.get(id);
    if (!t) throw new Error('no such take');
    return t;
  }

  private note(t: Take, p: TapePlace): void {
    if (!p.takeRef || p.ack < t.gone) return;
    const drop = Math.min(p.ack - t.gone, t.samples.length);
    t.samples = (t.samples as Float32Array).slice(drop);
    t.gone += drop;
    if (t.gone === p.ack) t.place = { ref: p.takeRef, at: p.at ?? 0 };
  }

  async read(id: number, from: number, place: TapePlace, stop = false): Promise<NativeRead> {
    const t = this.find(id);
    if (stop) this.end(t);
    this.note(t, place);
    const at = Math.min(Math.max(from, t.gone) - t.gone, t.samples.length);
    return {
      rate: t.rate, openedMs: 20, firstSampleMs: t.total ? 30 : null, wallMs: t.recording ? this.now() - t.startedAt : t.wall,
      ended: !t.recording, from: t.gone + at, samples: (t.samples as Float32Array).slice(at, at + t.rate * 10),
    };
  }

  async keep(id: number, place: TapePlace): Promise<void> {
    const t = this.find(id);
    this.end(t);
    this.note(t, place);
    if (!t.place) throw new Error('the store has no such take yet');
    this.letGo(t);
  }

  async cancel(id: number): Promise<void> {
    const t = this.takes.get(id);
    if (!t) return;
    this.end(t);
    this.takes.delete(id);
  }

  /** `let_go`: the microphone off, the rest in one file, the entry dropped. */
  private letGo(t: Take): void {
    this.end(t);
    if (t.place) {
      const b = Buffer.alloc(16 + t.samples.length * 4);
      b.writeUInt32LE(t.rate, 0);
      b.writeBigUInt64LE(BigInt(t.place.at), 8);
      for (let i = 0; i < t.samples.length; i++) b.writeFloatLE(t.samples[i], 16 + i * 4);
      mkdirSync(restDir(), { recursive: true });
      writeFileSync(join(restDir(), `${t.place.ref}.${t.place.at}.f32`), b);
    }
    this.takes.delete(t.id);
  }

  /** Quit, a closed window, a reload, sixty seconds unread: every take here is let go. */
  quit(): void { for (const t of [...this.takes.values()]) this.letGo(t); }
}

/** The take routes over the real store, as the page's `fetch`. */
export class FakeStore {
  /** No answer at all, as with a server that is gone. */
  down = false;
  calls: string[] = [];
  words = 'the words';
  /** `/stt`: what it answers, one per call, the last one for good. */
  stt: Array<{ status: number; body: unknown }> = [{ status: 200, body: { text: 'the words', take: 'vt_stt' } }];
  sttSizes: number[] = [];

  constructor(private readonly root: string) {}

  fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init.method ?? 'GET';
    const key = `${method} ${url.pathname}`;
    this.calls.push(key);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url.pathname === '/api/agent/voice/stt') {
      this.sttSizes.push((init.body as ArrayBuffer).byteLength);
      const a = this.stt.length > 1 ? this.stt.shift()! : this.stt[0];
      return json(a.status, a.body);
    }
    if (url.pathname === '/api/agent/voice/log') { this.logs.push(JSON.parse(String(init.body))); return json(200, {}); }
    if (this.down) throw new TypeError('fetch failed');
    const root = this.root;
    if (key === 'POST /api/agent/voice/take') {
      const b = JSON.parse(String(init.body)) as { mac?: boolean; box?: string; fresh?: boolean; conv?: string };
      return json(200, { ref: openLongTake({ contextRoot: root, conv: b.conv, ...(b.mac ? { mac: { box: b.box, fresh: b.fresh } } : {}) }), bytes: 0 });
    }
    if (key === 'GET /api/agent/voice/takes') {
      const free = freeMacTakes({ contextRoot: root, box: url.searchParams.get('box') ?? undefined, fresh: url.searchParams.get('fresh') === '1' });
      return json(200, { takes: free.map((t) => ({ ref: t.ref, ms: (t.bytes / SECOND) * 1000, state: t.state })) });
    }
    if (key === 'POST /api/agent/voice/takes/settle') { settleMacBox(JSON.parse(String(init.body)).box, root); return json(200, {}); }
    const m = /^\/api\/agent\/voice\/take\/(vt_[0-9a-f]{32})(?:\/(\w+))?$/.exec(url.pathname);
    if (!m) return json(404, {});
    const [, ref, verb] = m;
    if (verb === 'chunk') {
      const d = init.body as Uint8Array;
      const r = appendChunk(ref, Number(url.searchParams.get('at')), Buffer.from(d.buffer, d.byteOffset, d.byteLength), root);
      if (r.ok) return json(200, { bytes: r.bytes });
      return r.error === 'unknown' ? json(404, {}) : json(r.error === 'too_large' ? 413 : 409, { error: r.error, bytes: r.bytes });
    }
    if (verb === 'claim') { const g = claimMacTake(ref, root); return json(g === 'ok' ? 200 : g === 'taken' ? 409 : 404, {}); }
    if (verb === 'delivered') return json(deliveredMacTake(ref, root) ? 200 : 404, {});
    if (verb === 'finish') await finishLongTake(ref, { transcribe: async () => ({ text: this.words, verdict: 'clean', language: 'en' }) });
    if (method === 'DELETE') return readLongRecord(ref) ? json(deleteLongTake(ref, root) ? 200 : 409, {}) : json(404, {});
    const rec = readLongRecord(ref);
    return rec ? json(200, { ref, state: rec.state, bytes: rec.bytes, ms: (rec.bytes / SECOND) * 1000, text: rec.text }) : json(404, {});
  }) as typeof fetch;

  logs: Array<Record<string, unknown>> = [];
}
