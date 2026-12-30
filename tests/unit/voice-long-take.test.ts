/**
 * The phone's long voice take (owner 2026-12-05, rule isme3ydlzb: "ses kaydı kayıp olmamalı …
 * 15 20 dk konuşuyorum"): streamed to the Mac in pieces while it is recorded, kept as a file,
 * cut on silences and transcribed in parts, a failed part retried and never dropped.
 *
 * The proof the brief asks for runs here on a synthetic 20-minute take: every byte arrives
 * through a connection that drops, the parts are cut in pauses and joined in order, a part that
 * fails is retried and, failing for good, is a named gap while the message still goes; the file
 * outlives a restart and every sweep.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, statSync, symlinkSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  openLongTake, appendChunk, readLongRecord, finishLongTake, planParts, joinParts, failedSpans, levelPart,
  voiceNotesDir, deleteLongTake, longTakeStatus, LONG_TAKE_RATE, GARBLE_RESAY_MS, type PartTranscriber,
} from '../../src/lib/voice/longTake.js';
import { findTake, bindTake, voiceTakeBlock, pruneTakes, takesDir } from '../../src/lib/voice/voiceLog.js';
import {
  handleTakeOpen, handleTakeChunk, handleTakeStatus, handleTakeFinish, handleTakeAudio, handleTakeDelete, handleChipTakeKeep,
  setPartTranscriberForTests, TAKE_ROUTE_LIMITS,
} from '../../src/server/routes/agent-voice-take.js';
import { markPhoneSocket } from '../../src/server/phone-origin.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';
import { LiveTakeUpload, LIVE_CHUNK_MS, LIVE_REQUEST_TIMEOUT_MS, pendingLiveTakes, pendingLiveTakeFor, claimLiveTake, releaseLiveTake } from '../../dashboard/src/lib/voice/liveTake.js';
import { voiceTakeRefOfBlocks } from '../../src/lib/transcript-history.js';

const RATE = LONG_TAKE_RATE;
const ROOT = '/vault/a/_dream_context';
let home: string;
let savedHome: string | undefined;
let savedDesktop: string | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-long-take-'));
  savedHome = process.env.HOME;
  savedDesktop = process.env.DREAMCONTEXT_DESKTOP;
  process.env.HOME = home;
  process.env.DREAMCONTEXT_DESKTOP = '1';
});
afterEach(() => {
  process.env.HOME = savedHome;
  if (savedDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedDesktop;
  setPartTranscriberForTests(null);
  rmSync(home, { recursive: true, force: true });
});

/**
 * A synthetic take: "sentences" of 6-11 s of tone (speech-loud) with 0.6-1.2 s of near-silence
 * between them, deterministic. Returns the samples and where each pause is (sample ranges).
 */
function syntheticTake(seconds: number): { pcm: Int16Array; pauses: Array<[number, number]> } {
  const pcm = new Int16Array(seconds * RATE);
  const pauses: Array<[number, number]> = [];
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  let i = 0;
  while (i < pcm.length) {
    const talk = Math.round((6 + rnd() * 5) * RATE);
    for (let k = 0; k < talk && i < pcm.length; k++, i++) pcm[i] = Math.round(9000 * Math.sin((2 * Math.PI * 220 * i) / RATE) * (0.6 + 0.4 * Math.sin(i / 900)));
    const quiet = Math.round((0.6 + rnd() * 0.6) * RATE);
    const from = i;
    for (let k = 0; k < quiet && i < pcm.length; k++, i++) pcm[i] = Math.round((rnd() - 0.5) * 60);
    pauses.push([from, i]);
  }
  return { pcm, pauses };
}

const bytesOf = (pcm: Int16Array) => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);

/** A fake engine: each part (told apart by its audio) gets its own words; the seam words repeat
 *  at the start of the next part, as an overlap heard twice does. */
function fakeEngine(o: { failFirst?: number[]; failAlways?: number[] } = {}) {
  const order = new Map<string, number>();
  const calls: number[] = [];
  const engine: PartTranscriber = async (wav) => {
    const key = createHash('sha1').update(wav).digest('hex');
    if (!order.has(key)) order.set(key, order.size);
    const i = order.get(key)!;
    calls.push(i);
    if (o.failAlways?.includes(i)) return null;
    if (o.failFirst?.includes(i) && calls.filter((c) => c === i).length === 1) return null;
    const head = i === 0 ? [] : [`seam${i - 1}`, `tail${i - 1}`];
    return { text: [...head, `part${i}`, 'words', 'spoken', `seam${i}`, `tail${i}`].join(' '), verdict: 'clean', language: 'tr' };
  };
  return { engine, calls };
}

describe('the cut (planParts) on a 20-minute take', () => {
  const { pcm, pauses } = syntheticTake(20 * 60);
  const plan = planParts(pcm);

  it('makes parts of 2-5 minutes that cover the take end to end, in order', () => {
    expect(plan.length).toBeGreaterThanOrEqual(4);
    expect(plan.length).toBeLessThanOrEqual(10);
    expect(plan[0].startMs).toBe(0);
    expect(plan[plan.length - 1].endMs).toBe(20 * 60 * 1000);
    for (let i = 0; i < plan.length; i++) {
      const len = plan[i].endMs - plan[i].startMs;
      if (i < plan.length - 1) {
        expect(len).toBeGreaterThanOrEqual(120_000);
        expect(len).toBeLessThanOrEqual(300_000);
        expect(plan[i + 1].startMs).toBe(plan[i].endMs);
      }
    }
  });

  it('cuts every seam inside a pause, never mid-sentence', () => {
    for (const p of plan.slice(0, -1)) {
      const cut = p.to;
      expect(pauses.some(([a, b]) => cut >= a && cut <= b), `cut at ${cut / RATE}s`).toBe(true);
    }
  });

  it('hands each later part one second of the part before (the overlap)', () => {
    for (let i = 1; i < plan.length; i++) expect(plan[i - 1].to - plan[i].from).toBe(RATE);
  });

  it('a take under five minutes is one part', () => {
    expect(planParts(syntheticTake(240).pcm)).toHaveLength(1);
  });
});

describe('the join', () => {
  it('drops the words the overlap repeats and keeps the order', () => {
    const text = joinParts([
      { status: 'ok', text: 'bir iki üç dört beş', startMs: 0, endMs: 1 },
      { status: 'ok', text: 'dört beş altı yedi', startMs: 1, endMs: 2 },
    ]);
    expect(text).toBe('bir iki üç dört beş altı yedi');
  });

  it('a failed part is a named gap in place; touching gaps read as one', () => {
    const parts = [
      { status: 'ok' as const, text: 'önce', startMs: 0, endMs: 180_000 },
      { status: 'failed' as const, startMs: 180_000, endMs: 360_000 },
      { status: 'failed' as const, startMs: 360_000, endMs: 540_000 },
      { status: 'ok' as const, text: 'sonra', startMs: 540_000, endMs: 600_000 },
    ];
    expect(joinParts(parts)).toBe('önce [… 3:00–9:00 …] sonra');
    expect(failedSpans(parts)).toEqual([{ startMs: 180_000, endMs: 540_000 }]);
  });
});

describe('the store', () => {
  it('appends idempotently, refuses a gap with what it holds, and keeps a playable WAV', () => {
    const ref = openLongTake({ contextRoot: ROOT, conv: 'chat-1' });
    const a = Buffer.alloc(1000, 1);
    expect(appendChunk(ref, 0, a, ROOT)).toEqual({ ok: true, bytes: 1000 });
    // The same piece again (a lost answer, resent): nothing doubles.
    expect(appendChunk(ref, 0, a, ROOT)).toEqual({ ok: true, bytes: 1000 });
    // A piece that overlaps the end: only its new tail is written.
    expect(appendChunk(ref, 500, Buffer.alloc(1000, 2), ROOT)).toEqual({ ok: true, bytes: 1500 });
    // A piece past the end would leave a hole: refused, with what the Mac holds.
    expect(appendChunk(ref, 4000, Buffer.alloc(10), ROOT)).toEqual({ ok: false, error: 'gap', bytes: 1500 });
    expect(appendChunk(ref, 1500, Buffer.alloc(3), ROOT)).toMatchObject({ ok: false, error: 'odd' });
    // Another project's request never writes into it.
    expect(appendChunk(ref, 1500, Buffer.alloc(10), '/vault/b/_dream_context')).toEqual({ ok: false, error: 'not_yours' });
    const rec = readLongRecord(ref)!;
    const wav = readFileSync(rec.wavPath);
    expect(wav.length).toBe(44 + 1500);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(40)).toBe(1500);
    expect(wav.readUInt32LE(24)).toBe(RATE);
  });

  it('lives under ~/.dreamcontext/voice-notes/<chat>/, folders 0700 and files 0600', () => {
    const ref = openLongTake({ contextRoot: ROOT, conv: 'chat-1' });
    const rec = readLongRecord(ref)!;
    expect(rec.wavPath).toBe(join(voiceNotesDir(home), 'chat-1', `${ref}.wav`));
    expect(statSync(join(voiceNotesDir(home), 'chat-1')).mode & 0o777).toBe(0o700);
    expect(statSync(rec.wavPath).mode & 0o777).toBe(0o600);
    expect(statSync(rec.jsonPath).mode & 0o777).toBe(0o600);
    // A malformed chat id is the shared folder, never a path.
    const other = openLongTake({ contextRoot: ROOT, conv: '../../etc' });
    expect(readLongRecord(other)!.wavPath).toBe(join(voiceNotesDir(home), '_', `${other}.wav`));
  });

  it('a malformed ref joins no path; a symlinked record or audio is never read through', () => {
    for (const bad of ['../x', 'vt_../../etc', `vt_${'g'.repeat(32)}`, 7, null]) expect(readLongRecord(bad)).toBeNull();
    const ref = openLongTake({ contextRoot: ROOT, conv: 'chat-1' });
    const dir = join(voiceNotesDir(home), 'chat-1');
    const outside = join(home, 'secret.wav');
    writeFileSync(outside, 'secret');
    rmSync(join(dir, `${ref}.wav`));
    symlinkSync(outside, join(dir, `${ref}.wav`));
    expect(readLongRecord(ref)).toBeNull();
    // A planted chat folder that is a symlink is skipped too.
    const planted = `vt_${'a'.repeat(32)}`;
    const elsewhere = join(home, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, `${planted}.json`), JSON.stringify({ kind: 'long', ref: planted, contextRoot: ROOT, state: 'done' }));
    symlinkSync(elsewhere, join(voiceNotesDir(home), 'chat-2'));
    expect(readLongRecord(planted)).toBeNull();
  });

  it('only a live take can be thrown away, and only by its own project', () => {
    const ref = openLongTake({ contextRoot: ROOT });
    expect(deleteLongTake(ref, '/vault/b/_dream_context')).toBe(false);
    expect(deleteLongTake(ref, ROOT)).toBe(true);
    expect(readLongRecord(ref)).toBeNull();
  });

  it('levels a quiet part up to the short take\'s peak, at most 6x', () => {
    const quiet = Int16Array.from([0, 1000, -2000, 500]);
    const out = levelPart(quiet);
    expect(out.readInt16LE(4)).toBe(-12000);
    const loud = Int16Array.from([0, 20000]);
    expect(levelPart(loud).readInt16LE(2)).toBeLessThanOrEqual(32767);
  });
});

describe('a 20-minute take, sent in pieces through a connection that drops', () => {
  it('arrives whole, is transcribed in parts, a failed part retried and the rest a named gap', async () => {
    const { pcm } = syntheticTake(20 * 60);
    const ref0 = openLongTake({ contextRoot: ROOT, conv: 'chat-1', ui: 'tr-TR' });
    // The phone side: the real uploader, its fetch a fake Mac that is the real store. Every
    // fifth request never reaches the Mac; every seventh reaches it but its answer is lost.
    let n = 0;
    const fetchImpl = (async (url: string, init?: { method?: string; body?: unknown }) => {
      n += 1;
      if (n % 5 === 0) throw new TypeError('network down');
      const m = /\/take\/(vt_[0-9a-f]{32})\/chunk\?at=(\d+)$/.exec(url);
      if (url.endsWith('/api/agent/voice/take') && init?.method === 'POST') return new Response(JSON.stringify({ ref: ref0 }), { status: 200 });
      if (m) {
        const r = appendChunk(m[1], Number(m[2]), Buffer.from(init!.body as Uint8Array), ROOT);
        if (n % 7 === 0) throw new TypeError('answer lost');
        return new Response(JSON.stringify(r.ok ? { bytes: r.bytes } : { error: r.error, bytes: r.bytes }), { status: r.ok ? 200 : 409 });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    const states: boolean[] = [];
    const u = new LiveTakeUpload({ vault: 'a', conv: 'chat-1', fetchImpl, sleep: async () => {} });
    u.onState = (s) => states.push(s.offline);
    const bytes = bytesOf(pcm);
    const piece = (LIVE_CHUNK_MS / 1000) * RATE * 2;
    for (let at = 0; at < bytes.length; at += piece) u.push(new Uint8Array(bytes.subarray(at, Math.min(bytes.length, at + piece))));
    for (let i = 0; i < 2000 && !u.settled; i++) await new Promise((r) => setImmediate(r));
    expect(u.settled).toBe(true);
    expect(states).toContain(true);
    const rec = readLongRecord(ref0)!;
    expect(rec.bytes).toBe(bytes.length);
    expect(readFileSync(rec.wavPath).subarray(44).equals(bytes)).toBe(true);

    // The Mac: part 1 fails once (retried), part 3 never answers (a gap, the message still goes).
    const { engine, calls } = fakeEngine({ failFirst: [1], failAlways: [3] });
    const done = (await finishLongTake(ref0, { transcribe: engine, wait: async () => {} }))!;
    expect(done.state).toBe('done');
    const parts = done.parts!;
    expect(parts.length).toBeGreaterThanOrEqual(4);
    expect(calls.filter((c) => c === 1)).toHaveLength(2);
    expect(calls.filter((c) => c === 3)).toHaveLength(3);
    expect(parts[1]).toMatchObject({ status: 'ok', tries: 2 });
    expect(parts[3]).toMatchObject({ status: 'failed', tries: 3 });
    const status = longTakeStatus(done) as { text: string; failed: Array<{ startMs: number; endMs: number }> };
    // In order, the seams heard once, the failed part named by its minutes.
    expect(status.text.startsWith('part0 words spoken seam0 tail0 part1')).toBe(true);
    expect(status.text.match(/seam0/g)).toHaveLength(1);
    expect(status.failed).toEqual([{ startMs: parts[3].startMs, endMs: parts[3].endMs }]);
    expect(status.text).toContain('[… ');
    const order = [...status.text.matchAll(/part(\d+)/g)].map((m) => Number(m[1]));
    expect(order).toEqual(parts.map((p, i) => (p.status === 'ok' ? i : -1)).filter((i) => i >= 0));
    expect(done.quality).toBe('suspect');
    expect(done.language).toBe('tr');
  });

  it('the file outlives a restart and every sweep, and the message names it', async () => {
    const { pcm } = syntheticTake(6 * 60);
    const ref = openLongTake({ contextRoot: ROOT, conv: 'chat-1' });
    appendChunk(ref, 0, bytesOf(pcm), ROOT);
    await finishLongTake(ref, { transcribe: fakeEngine().engine, wait: async () => {} });
    // "Restart": nothing in memory, only what is on disk. A week later, after the take sweep.
    const later = Date.now() + 7 * 24 * 60 * 60 * 1000;
    pruneTakes(home, later);
    const found = findTake(ref, home, later)!;
    expect(found.kept).toBe(true);
    expect(found.ms).toBe(6 * 60 * 1000);
    expect(existsSync(found.wavPath)).toBe(true);
    // Sent a week after the Mac wrote it out (the phone locked, a take recovered later): it still
    // binds, the message carries its file (review r1). A second bind is refused.
    const bound = bindTake(ref, 'session-1', ROOT, home, later, readLongRecord(ref)!.text)!;
    expect(bindTake(ref, 'session-2', ROOT, home, later, readLongRecord(ref)!.text)).toBeNull();
    expect(bound.file).toBe(found.wavPath);
    const block = voiceTakeBlock(bound)!;
    expect(block).toBe(`<voice-take ref="${ref}" lang="tr" quality="clean" len="6:00" file="${found.wavPath}"/>`);
    // The transcript replay finds the take again from that block (the phone's bubble plays it).
    expect(voiceTakeRefOfBlocks([{ type: 'text', text: 'his words' }, { type: 'text', text: block }])).toBe(ref);
  });

  it('a transcription a restart cut short goes on from the parts already done', async () => {
    const { pcm } = syntheticTake(12 * 60);
    const ref = openLongTake({ contextRoot: ROOT });
    appendChunk(ref, 0, bytesOf(pcm), ROOT);
    const first = fakeEngine({ failAlways: [] });
    await finishLongTake(ref, { transcribe: first.engine, wait: async () => {} });
    const parts = readLongRecord(ref)!.parts!;
    // As if the Mac stopped after the first part: the rest pending, the take still transcribing.
    const { patchLongRecord } = await import('../../src/lib/voice/longTake.js');
    patchLongRecord(ref, { state: 'transcribing', parts: parts.map((p, i) => (i === 0 ? p : { startMs: p.startMs, endMs: p.endMs, status: 'pending' as const })) });
    const again = fakeEngine();
    const done = (await finishLongTake(ref, { transcribe: again.engine, wait: async () => {} }))!;
    expect(again.calls).toHaveLength(parts.length - 1);
    expect(done.parts!.every((p) => p.status === 'ok')).toBe(true);
  });

  it('a short take nobody understood is "Anlayamadım" (said again); a long one goes with its audio', async () => {
    const garble: PartTranscriber = async () => ({ text: 'ııı', verdict: 'garbled', language: null });
    const short = openLongTake({ contextRoot: ROOT });
    appendChunk(short, 0, bytesOf(syntheticTake(20).pcm), ROOT);
    expect(await finishLongTake(short, { transcribe: garble, wait: async () => {} })).toMatchObject({ garbled: true, state: 'done' });
    const long = openLongTake({ contextRoot: ROOT });
    appendChunk(long, 0, bytesOf(syntheticTake(GARBLE_RESAY_MS / 1000 + 10).pcm), ROOT);
    const done = (await finishLongTake(long, { transcribe: garble, wait: async () => {} }))!;
    expect(done.garbled).toBeUndefined();
    expect(done.text).toMatch(/^\[… 0:00–0:40 …\]$/);
  });
});

// ─── The routes ──────────────────────────────────────────────────────────────────────────

function makeRes() {
  let statusCode = 0;
  let headers: Record<string, unknown> = {};
  const chunks: Buffer[] = [];
  const sink = new PassThrough();
  sink.on('data', (c: Buffer) => { chunks.push(Buffer.from(c)); });
  const res = Object.assign(sink, {
    setHeader() {},
    writeHead(code: number, h?: Record<string, unknown>) { statusCode = code; headers = h ?? {}; return res; },
    get headersSent() { return statusCode !== 0; },
  }) as unknown as ServerResponse;
  const done = new Promise<void>((r) => sink.on('finish', () => r()));
  return { res, done, status: () => statusCode, headers: () => headers, raw: () => Buffer.concat(chunks), body: () => JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}') };
}
function makeReq(method: string, url: string, body: Buffer | string = '', h: Record<string, string> = {}): IncomingMessage {
  const stream = Readable.from([typeof body === 'string' ? Buffer.from(body) : body]) as unknown as IncomingMessage;
  Object.assign(stream, { headers: h, method, url, socket: { remoteAddress: '127.0.0.1' } });
  return stream;
}

describe('the routes', () => {
  it('open, append (a resend and a gap), finish in parts, status, audio by range, and the vault check', async () => {
    setPartTranscriberForTests(fakeEngine().engine);
    const o = makeRes();
    await handleTakeOpen(makeReq('POST', '/api/agent/voice/take', JSON.stringify({ conv: 'chat-9', ui: 'tr' }), { 'content-type': 'application/json' }), o.res, {}, ROOT);
    const ref = o.body().ref as string;
    expect(ref).toMatch(/^vt_[0-9a-f]{32}$/);
    const pcm = bytesOf(syntheticTake(7 * 60).pcm);
    const step = 128_000;
    for (let at = 0; at < pcm.length; at += step) {
      const r = makeRes();
      await handleTakeChunk(makeReq('PUT', `/api/agent/voice/take/${ref}/chunk?at=${at}`, pcm.subarray(at, at + step)), r.res, { ref }, ROOT);
      expect(r.status()).toBe(200);
    }
    const resend = makeRes();
    await handleTakeChunk(makeReq('PUT', `/api/agent/voice/take/${ref}/chunk?at=0`, pcm.subarray(0, step)), resend.res, { ref }, ROOT);
    expect(resend.body()).toEqual({ bytes: pcm.length });
    const gap = makeRes();
    await handleTakeChunk(makeReq('PUT', `/api/agent/voice/take/${ref}/chunk?at=${pcm.length + 2}`, Buffer.alloc(4)), gap.res, { ref }, ROOT);
    expect(gap.status()).toBe(409);
    expect(gap.body()).toMatchObject({ error: 'gap', bytes: pcm.length });
    // Another project names the same ref: nothing is there for it.
    const foreign = makeRes();
    await handleTakeStatus(makeReq('GET', `/api/agent/voice/take/${ref}`), foreign.res, { ref }, '/vault/b/_dream_context');
    expect(foreign.status()).toBe(404);

    const f = makeRes();
    await handleTakeFinish(makeReq('POST', `/api/agent/voice/take/${ref}/finish`), f.res, { ref }, ROOT);
    expect(f.body()).toMatchObject({ ref, state: 'done', ms: 7 * 60 * 1000, failed: [] });
    expect(f.body().parts.total).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(f.body())).not.toContain(home);

    const audio = makeRes();
    await handleTakeAudio(makeReq('GET', `/api/agent/voice/take/${ref}/audio`, '', { range: 'bytes=0-43' }), audio.res, { ref }, ROOT);
    await audio.done;
    expect(audio.status()).toBe(206);
    expect(audio.headers()['Content-Range']).toBe(`bytes 0-43/${pcm.length + 44}`);
    expect(audio.raw().toString('ascii', 0, 4)).toBe('RIFF');
    // A device that holds it asks by its tag and downloads nothing (owner 2026-12-27).
    const tag = String(audio.headers().ETag);
    expect(tag).toMatch(/^W\/"/);
    const again = makeRes();
    await handleTakeAudio(makeReq('GET', `/api/agent/voice/take/${ref}/audio`, '', { 'if-none-match': tag }), again.res, { ref }, ROOT);
    expect(again.status()).toBe(304);

    // A sent voice note is kept: the delete refuses it.
    const del = makeRes();
    await handleTakeDelete(makeReq('DELETE', `/api/agent/voice/take/${ref}`), del.res, { ref }, ROOT);
    expect(del.status()).toBe(409);
    expect(readLongRecord(ref)).not.toBeNull();
  });

  it('a piece over 2 MB is refused while it streams in', async () => {
    const o = makeRes();
    await handleTakeOpen(makeReq('POST', '/api/agent/voice/take', '{}'), o.res, {}, ROOT);
    const ref = o.body().ref as string;
    const big = makeRes();
    await handleTakeChunk(makeReq('PUT', `/api/agent/voice/take/${ref}/chunk?at=0`, Buffer.alloc(2 * 1024 * 1024 + 2)), big.res, { ref }, ROOT);
    expect(big.status()).toBe(413);
    expect(readLongRecord(ref)!.bytes).toBe(0);
  });

  it('a piece whose connection drops mid-body frees its slot: the next pieces still land (owner 2026-12-06)', async () => {
    const o = makeRes();
    await handleTakeOpen(makeReq('POST', '/api/agent/voice/take', '{}'), o.res, {}, ROOT);
    const ref = o.body().ref as string;
    const phoneReq = (body?: Buffer): IncomingMessage => {
      const stream = new PassThrough() as unknown as IncomingMessage;
      const socket = {};
      markPhoneSocket(socket);
      Object.assign(stream, { headers: {}, method: 'PUT', url: `/api/agent/voice/take/${ref}/chunk?at=0`, socket });
      if (body) (stream as unknown as PassThrough).end(body);
      return stream;
    };
    // More dropped pieces than the gate has slots: each one ends when its connection does.
    for (let i = 0; i < TAKE_ROUTE_LIMITS.concurrency + 2; i++) {
      const req = phoneReq();
      const r = makeRes();
      const pending = handleTakeChunk(req, r.res, { ref }, ROOT);
      (req as unknown as PassThrough).write(Buffer.alloc(10));
      (req as unknown as PassThrough).destroy();
      await pending;
    }
    const ok = makeRes();
    await handleTakeChunk(phoneReq(Buffer.alloc(32)), ok.res, { ref }, ROOT);
    expect(ok.status()).toBe(200);
    expect(ok.body()).toEqual({ bytes: 32 });
  });

  it('the phone reaches all six through the route policy, the audio as media', () => {
    for (const k of ['POST /api/agent/voice/take', 'PUT /api/agent/voice/take/:ref/chunk', 'GET /api/agent/voice/take/:ref',
      'POST /api/agent/voice/take/:ref/finish', 'GET /api/agent/voice/take/:ref/audio', 'DELETE /api/agent/voice/take/:ref']) {
      expect(ROUTE_POLICY[k], k).toBeDefined();
    }
    expect(JSON.stringify(ROUTE_POLICY['GET /api/agent/voice/take/:ref/audio'])).toContain('media');
  });
});

describe('the unfinished takes this phone remembers (review r1)', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
  });
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });

  const macWith = (refs: string[]) => {
    let opened = 0;
    return (async (url: string, init?: { method?: string }) => {
      if (url.endsWith('/api/agent/voice/take') && init?.method === 'POST') return new Response(JSON.stringify({ ref: refs[opened++] }), { status: 200 });
      if (/\/finish$/.test(url)) return new Response(JSON.stringify({ state: 'done', bytes: 0, ms: 0 }), { status: 200 });
      if (/\/chunk\?at=/.test(url)) return new Response(JSON.stringify({ bytes: 0 }), { status: 200 });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
  };
  const settle = async (u: LiveTakeUpload) => { for (let i = 0; i < 200 && !u.settled; i++) await new Promise((r) => setImmediate(r)); };
  const A = `vt_${'a'.repeat(32)}`;
  const B = `vt_${'b'.repeat(32)}`;
  // Taken by no uploader here (an open claims its own ref for the page, for good).
  const C = `vt_${'c'.repeat(32)}`;
  const D = `vt_${'d'.repeat(32)}`;

  it('a new take never overwrites or clears an older one still waiting; each clears only its own', async () => {
    const fetchImpl = macWith([A, B]);
    const older = new LiveTakeUpload({ vault: 'v', conv: 'chat-1', fetchImpl, sleep: async () => {} });
    older.push(new Uint8Array(64));
    await settle(older);
    older.halt(); // a reload: the take is left unfinished
    const newer = new LiveTakeUpload({ vault: 'v', conv: 'chat-1', fetchImpl, sleep: async () => {} });
    newer.push(new Uint8Array(64));
    await settle(newer);
    expect(pendingLiveTakes().map((p) => p.ref)).toEqual([A, B]);
    await newer.finish();
    expect(pendingLiveTakes().map((p) => p.ref)).toEqual([A]);
  });

  it('only its own chat offers it, and only one composer', () => {
    store.set('dc-live-take', JSON.stringify([
      { ref: C, vault: 'v', conv: 'chat-1', at: 1 },
      { ref: D, vault: 'v', conv: 'chat-2', at: 2 },
    ]));
    expect(pendingLiveTakeFor('v', 'chat-2')?.ref).toBe(D);
    expect(pendingLiveTakeFor('v', 'chat-3')).toBeNull();
    expect(pendingLiveTakeFor('other', 'chat-1')).toBeNull();
    expect(claimLiveTake(C)).toBe(true);
    // A second composer of the same chat (both mounted): nothing to offer, never a second copy.
    expect(pendingLiveTakeFor('v', 'chat-1')).toBeNull();
    expect(claimLiveTake(C)).toBe(false);
    releaseLiveTake(C);
    expect(pendingLiveTakeFor('v', 'chat-1')?.ref).toBe(C);
    // An earlier single record is read as a list of one.
    store.set('dc-live-take', JSON.stringify({ ref: C, vault: 'v', conv: null, at: 1 }));
    expect(pendingLiveTakes().map((p) => p.ref)).toEqual([C]);
  });
});

describe('a request the tunnel swallows (owner 2026-12-06: "ses kayıtları gönderilmiyor, takılı kalıyor")', () => {
  it('times out and is sent again, so the take is never stuck on "Sending the last…"', async () => {
    const { vi } = await import('vitest');
    vi.useFakeTimers();
    try {
      let chunkCalls = 0;
      const fetchImpl = ((url: string, init?: { method?: string; signal?: AbortSignal }) => {
        if (init?.method === 'POST' && url === '/api/agent/voice/take') {
          return Promise.resolve(new Response(JSON.stringify({ ref: `vt_${'a'.repeat(32)}` }), { status: 200 }));
        }
        if (url.includes('/chunk')) {
          chunkCalls += 1;
          // The first piece's request never answers: only its time limit ends it.
          if (chunkCalls === 1) {
            return new Promise((_, reject) => { init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))); });
          }
          return Promise.resolve(new Response(JSON.stringify({ bytes: 4 }), { status: 200 }));
        }
        return Promise.resolve(new Response('{}', { status: 404 }));
      }) as unknown as typeof fetch;
      const u = new LiveTakeUpload({ vault: 'a', conv: 'c', fetchImpl, sleep: async () => {} });
      u.push(new Uint8Array(4));
      await vi.advanceTimersByTimeAsync(LIVE_REQUEST_TIMEOUT_MS + 10);
      expect(chunkCalls).toBe(2);
      expect(u.settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a voice chip\'s recording kept on the Mac before its words (owner 2026-12-12, rule isme3ydlzb)', () => {
  const wav = (): Buffer => {
    const b = Buffer.alloc(44 + 3200);
    b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + 3200, 4); b.write('WAVE', 8, 'ascii');
    return b;
  };
  it('keeps a WAV by ref, refuses anything else, plays it back, binds with no words of its own and outlives a day', async () => {
    const bad = makeRes();
    await handleChipTakeKeep(makeReq('POST', '/api/agent/voice/chip-take', Buffer.from('not a wav at all, just some bytes here ok')), bad.res, {}, ROOT);
    expect(bad.status()).toBe(400);
    const o = makeRes();
    await handleChipTakeKeep(makeReq('POST', '/api/agent/voice/chip-take', wav()), o.res, {}, ROOT);
    expect(o.status()).toBe(200);
    const ref = o.body().ref as string;
    expect(ref).toMatch(/^vt_[0-9a-f]{32}$/);
    // Two days later (a draft): still found, and played back from this vault only.
    const later = Date.now() + 2 * 24 * 3600_000;
    pruneTakes(undefined, later);
    expect(findTake(ref, undefined, later)?.ref).toBe(ref);
    const a = makeRes();
    await handleTakeAudio(makeReq('GET', `/api/agent/voice/take/${ref}/audio`), a.res, { ref }, ROOT);
    await a.done;
    expect(a.status()).toBe(200);
    expect(a.raw().length).toBe(wav().length);
    // The message naming it binds it once (its words are under the marker, none of its own), pinned.
    const msg = `söz\n\n[Voice 1: ${ref}]\nmerhaba`;
    expect(bindTake(ref, 's1', ROOT, undefined, later, msg, 24 * 3600_000, true)?.session).toBe('s1');
    expect(bindTake(ref, 's2', ROOT, undefined, later, msg, 24 * 3600_000, true)).toBeNull();
    expect(JSON.parse(readFileSync(join(takesDir(), `${ref}.json`), 'utf-8')).pinned).toBe(true);
  });

  it('the phone reaches it through the route policy', () => {
    expect(ROUTE_POLICY['POST /api/agent/voice/chip-take']).toBeDefined();
  });
});
