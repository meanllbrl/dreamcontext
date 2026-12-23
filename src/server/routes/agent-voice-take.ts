/**
 * The phone's live voice take (owner, 2026-12-05, rule isme3ydlzb: a voice message is never
 * lost, whatever its length). The store, the cut and the transcription live in
 * `lib/voice/longTake.ts`; these are its routes:
 *
 *   POST   /api/agent/voice/take                 open a live take        → { ref }
 *   PUT    /api/agent/voice/take/:ref/chunk?at=N append PCM16 at byte N  → { bytes }
 *   GET    /api/agent/voice/take/:ref            what the Mac holds, and the transcript when done
 *   POST   /api/agent/voice/take/:ref/finish     close it and transcribe in parts (answers within
 *                                                ~15 s; a longer job is polled with GET)
 *   GET    /api/agent/voice/take/:ref/audio      the WAV, with byte ranges (iOS plays media only so)
 *   DELETE /api/agent/voice/take/:ref            the owner threw a live take away
 *
 * and, for the desktop app's own microphone only (never the phone):
 *
 *   GET    /api/agent/voice/takes?box=&fresh=1   the unfinished takes this composer may offer
 *   POST   /api/agent/voice/takes/settle         { box }: its chat has a message now
 *   POST   /api/agent/voice/take/:ref/claim      take one for Send or Delete (409: another did)
 *   POST   /api/agent/voice/take/:ref/delivered  its words are in a message: never offered again
 *
 * POSTURE. Desktop-only like every voice route; vault-SCOPED (a take belongs to the vault it was
 * opened in and every route checks it); reached from the phone through the tunnel's route policy
 * (`route-policy.ts`). A ref is 128 random bits and never a path: `longTake.ts` validates it
 * before anything is joined and refuses a symlink in the folder. The phone's per-socket gate
 * bounds a loop (appends are cheap, one disk write each); the total is bounded by
 * `LONG_TAKE_MAX_SECONDS` per take.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { sendJson, sendError, parseJsonBody } from '../middleware.js';
import { isDesktop } from '../desktop.js';
import { isPhoneSocket } from '../phone-origin.js';
import { VoiceGate, MAX_STT_BYTES, PHONE_MAX_STT_BYTES } from '../../lib/voice/limits.js';
import {
  openLongTake, appendChunk, readLongRecord, deleteLongTake, finishLongTake, longTakeStatus,
  longJobRunning, longTakeAudioSize, freeMacTakes, claimMacTake, deliveredMacTake, settleMacBox, msOfBytes, LONG_CHUNK_MAX_BYTES, type PartTranscriber,
} from '../../lib/voice/longTake.js';
import { transcribeWithRetry } from '../../lib/voice/transcribe.js';
import { transcribeCloud } from '../../lib/voice/openrouter.js';
import { resolveDictation } from '../../lib/voice/dictationInstall.js';
import { readVoiceConfig } from '../../lib/voice/config.js';
import { checkPressure } from '../../lib/voice/whisper.js';
import { buildVoiceLexicon } from '../../lib/voice/lexicon.js';
import { findTake, keepTake, logVoiceEvent } from '../../lib/voice/voiceLog.js';

/** A file's size, or null when it is not there. */
function fileSize(path: string): number | null {
  try { return statSync(path).size; } catch { return null; }
}
import { cueAudio } from '../../lib/voice/cue.js';
import type { LongRecord } from '../../lib/voice/longTake.js';

/** How long a garbled answer waits for its cue (pre-rendered on warm), as the short take's does. */
const CUE_WAIT_MS = 1500;

/** What the phone is told, with the "Anlayamadım" cue spoken in the take's language when a short
 *  take nobody understood is said again (the phone plays it, as it does for a short take). */
async function statusBody(rec: LongRecord): Promise<Record<string, unknown>> {
  const body = longTakeStatus(rec);
  if (body.garbled !== true) return body;
  const cue = await Promise.race([
    cueAudio(rec.primary ?? rec.ui ?? 'en').catch(() => null),
    new Promise<null>((r) => { const t = setTimeout(() => r(null), CUE_WAIT_MS); t.unref?.(); }),
  ]);
  return cue && cue.length < 400_000 ? { ...body, cue: { mime: 'audio/wav', b64: cue.toString('base64') } } : body;
}

/** Appends and reads: wide (a backlog after a reconnect goes in a burst), still a ceiling. */
export const TAKE_ROUTE_LIMITS = { concurrency: 4, perWindow: 600, windowMs: 60_000 };
export const takeRouteGate = new VoiceGate(TAKE_ROUTE_LIMITS);

/** How long `finish` waits for the transcript before answering "still working". */
export const FINISH_WAIT_MS = 15_000;

/** Under load, a part waits for the Mac to calm down this long before it counts as failed. */
const PRESSURE_WAIT_MS = 120_000;

/**
 * One part, by the owner's chosen engine: local whisper through the same garble check and
 * retry ladder as a short take, or the cloud when the cloud was chosen. Null when the engine did
 * not answer (the caller retries); an unconfigured engine answers null too, so every part
 * becomes a gap and the message still goes with its audio.
 */
export const transcribePart: PartTranscriber = async (wav, ctx) => {
  const cfg = readVoiceConfig();
  const route = resolveDictation();
  if (route.engine === 'cloud') {
    if (!route.ready) return null;
    const cloud = await transcribeCloud(wav, { language: cfg.sttLanguage });
    return cloud.ok ? { text: cloud.text, verdict: 'clean', language: cfg.sttLanguage || null } : null;
  }
  if (route.engine !== 'local' || !route.install || route.blocked) return null;
  for (const started = Date.now(); ;) {
    const pressure = await checkPressure();
    if (!pressure.pressed) break;
    if (Date.now() - started > PRESSURE_WAIT_MS) return null;
    await new Promise((r) => { const t = setTimeout(r, 5000); t.unref?.(); });
  }
  const ladder = await transcribeWithRetry(wav, {
    cfg, conv: ctx.conv ?? null, ui: ctx.ui, install: route.install, lexicon: buildVoiceLexicon(ctx.contextRoot),
  });
  if (!ladder) return null;
  return { text: ladder.winner.pass.text, verdict: ladder.verdict, language: ladder.winner.pass.language ?? null, primary: ladder.context.primary };
};

/** The transcriber the routes use; swapped by tests. */
let partTranscriber: PartTranscriber = transcribePart;
export function setPartTranscriberForTests(t: PartTranscriber | null): void { partTranscriber = t ?? transcribePart; }

function gated(res: ServerResponse): boolean {
  if (!isDesktop()) { sendError(res, 403, 'desktop_only', 'Voice is only available in the desktop app.'); return false; }
  return true;
}

function withGate<T>(req: IncomingMessage, res: ServerResponse, fn: () => Promise<T>): Promise<T | void> {
  if (!isPhoneSocket(req)) return fn();
  const v = takeRouteGate.acquire();
  if (v !== 'ok') {
    sendJson(res, 429, { error: 'take_busy', message: 'Too many voice requests at once.' });
    return Promise.resolve();
  }
  return fn().finally(() => takeRouteGate.release());
}

/** The body, refused past `max` while it streams in (never buffered whole and then measured). */
function readCapped(req: IncomingMessage, res: ServerResponse, max: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (v: Buffer | null) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        sendError(res, 413, 'too_large', 'That piece of the recording is too large.');
        req.destroy();
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
    // A piece whose connection drops mid-body (the tunnel reconnecting) ends here too. Without
    // this the promise never settled and its slot of the route gate was held for good: four such
    // drops and every later piece got 429, so a voice message sat on "Sending the last 0:04…"
    // until the Mac restarted (owner, 2026-12-06).
    req.on('close', () => finish(null));
  });
}

/** The take, if it exists and belongs to this request's vault; else a 404 is sent. */
function ownTake(res: ServerResponse, ref: string | undefined, contextRoot: string) {
  const rec = readLongRecord(ref);
  if (!rec || rec.contextRoot !== contextRoot) {
    sendError(res, 404, 'unknown_take', 'No such voice recording.');
    return null;
  }
  return rec;
}

/**
 * POST /api/agent/voice/chip-take: a VOICE CHIP's recording (owner 2026-12-12), kept on this Mac
 * the moment the chip is made, before its words: the app's page origin changes every launch, so a
 * copy in the page's own storage does not outlive a restart, and a recording is never lost (rule
 * isme3ydlzb). A WAV, at most the dictation cap (the phone's own, from the phone); stored in the
 * take store with no words (it binds to no message by itself) and played back by its ref.
 */
export async function handleChipTakeKeep(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  if (!gated(res)) return;
  await withGate(req, res, async () => {
    const data = await readCapped(req, res, isPhoneSocket(req) ? PHONE_MAX_STT_BYTES : MAX_STT_BYTES);
    if (!data) return;
    if (data.length < 44 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') {
      sendError(res, 400, 'not_wav', 'A voice recording is sent as a WAV.');
      return;
    }
    const ref = keepTake(data, { kind: 'chip', contextRoot, quality: 'clean', language: 'auto', chars: 0, bytes: data.length });
    if (!ref) { sendError(res, 500, 'write_failed', 'The recording could not be stored on this Mac.'); return; }
    sendJson(res, 200, { ref });
  });
}

export async function handleTakeOpen(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  if (!gated(res)) return;
  await withGate(req, res, async () => {
    const body = (await parseJsonBody(req).catch(() => null)) ?? {};
    let ref: string;
    // Whose recorder it is comes from the socket: only this Mac's own page opens a Mac take.
    const mac = !isPhoneSocket(req) && body.mac === true ? { box: body.box, fresh: body.fresh } : undefined;
    try { ref = openLongTake({ contextRoot, conv: body.conv, ui: body.ui, ...(mac ? { mac } : {}) }); } catch {
      sendError(res, 500, 'write_failed', 'The recording could not be stored on this Mac.');
      return;
    }
    logVoiceEvent({ kind: 'long-take', event: 'open', ref, phone: isPhoneSocket(req) });
    sendJson(res, 200, { ref, bytes: 0 });
  });
}

export async function handleTakeChunk(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!gated(res)) return;
  await withGate(req, res, async () => {
    const at = Number(new URL(req.url || '/', 'http://localhost').searchParams.get('at'));
    const data = await readCapped(req, res, LONG_CHUNK_MAX_BYTES);
    if (!data) return;
    let r;
    try { r = appendChunk(params.ref, at, data, contextRoot); } catch {
      sendError(res, 500, 'write_failed', 'The recording could not be stored on this Mac.');
      return;
    }
    if (r.ok) { sendJson(res, 200, { bytes: r.bytes }); return; }
    if (r.error === 'unknown' || r.error === 'not_yours') { sendError(res, 404, 'unknown_take', 'No such voice recording.'); return; }
    if (r.error === 'too_large') { sendJson(res, 413, { error: 'too_large', message: 'The recording reached its three-hour limit.', bytes: r.bytes }); return; }
    // A gap or an odd offset: the phone resends from what the Mac holds.
    sendJson(res, 409, { error: r.error, bytes: r.bytes ?? 0 });
  });
}

export async function handleTakeStatus(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!gated(res)) return;
  await withGate(req, res, async () => {
    const rec = ownTake(res, params.ref, contextRoot);
    if (!rec) return;
    // Read only. A transcription a restart cut short says `running: false`; the phone then asks
    // `finish` again, which goes on from the parts already done.
    const body = await statusBody(rec);
    sendJson(res, 200, rec.state === 'transcribing' ? { ...body, running: longJobRunning(rec.ref) } : body);
  });
}

export async function handleTakeFinish(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!gated(res)) return;
  await withGate(req, res, async () => {
    const rec = ownTake(res, params.ref, contextRoot);
    if (!rec) return;
    const started = Date.now();
    const job = finishLongTake(rec.ref, { transcribe: partTranscriber }).then((done) => {
      if (done) logVoiceEvent({ kind: 'long-take', event: 'done', ref: done.ref, ms: Date.now() - started, bytes: done.bytes, parts: done.parts?.length ?? 0, failed: done.parts?.filter((p) => p.status === 'failed').length ?? 0, quality: done.quality });
      return done;
    });
    const settled = await Promise.race([
      job,
      new Promise<null>((r) => { const t = setTimeout(() => r(null), FINISH_WAIT_MS); t.unref?.(); }),
    ]);
    const now = settled ?? readLongRecord(rec.ref);
    sendJson(res, 200, now ? await statusBody(now) : { ref: rec.ref, state: 'transcribing' });
  });
}

export async function handleTakeDelete(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!gated(res)) return;
  await withGate(req, res, async () => {
    const rec = ownTake(res, params.ref, contextRoot);
    if (!rec) return;
    if (!deleteLongTake(rec.ref, contextRoot)) { sendError(res, 409, 'not_live', 'A sent voice message is kept.'); return; }
    logVoiceEvent({ kind: 'long-take', event: 'deleted', ref: rec.ref });
    sendJson(res, 200, { ok: true });
  });
}

/** This Mac's own page, never the phone (the tunnel's route policy says so too). */
function macOnly(req: IncomingMessage, res: ServerResponse): boolean {
  if (!gated(res)) return false;
  if (isPhoneSocket(req)) { sendError(res, 403, 'mac_only', 'Only the desktop app has these recordings.'); return false; }
  return true;
}

export async function handleTakesList(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  if (!macOnly(req, res)) return;
  const q = new URL(req.url || '/', 'http://localhost').searchParams;
  const takes = freeMacTakes({ contextRoot, box: q.get('box') ?? undefined, fresh: q.get('fresh') === '1' });
  sendJson(res, 200, { takes: takes.map((t) => ({ ref: t.ref, ms: msOfBytes(t.bytes), state: t.state })) });
}

export async function handleTakesSettle(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  if (!macOnly(req, res)) return;
  const body = (await parseJsonBody(req).catch(() => null)) ?? {};
  settleMacBox(body.box, contextRoot);
  sendJson(res, 200, { ok: true });
}

export async function handleTakeClaim(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!macOnly(req, res)) return;
  const got = claimMacTake(params.ref, contextRoot);
  if (got === 'unknown') { sendError(res, 404, 'unknown_take', 'No such voice recording.'); return; }
  if (got === 'taken') { sendError(res, 409, 'taken', 'Another window has this recording.'); return; }
  sendJson(res, 200, { ok: true });
}

export async function handleTakeDelivered(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!macOnly(req, res)) return;
  if (!deliveredMacTake(params.ref, contextRoot)) { sendError(res, 404, 'unknown_take', 'No such voice recording.'); return; }
  sendJson(res, 200, { ok: true });
}

/**
 * The audio, as a WAV, with single byte ranges: iOS Safari will not play (or seek) a media
 * element whose server ignores `Range`. Private, never cached by an intermediary.
 */
export async function handleTakeAudio(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!gated(res)) return;
  // A voice chip's short take (owner 2026-12-12) lives in the take store, not under voice-notes:
  // its sent bubble plays it by ref the same way, from this vault only.
  const short = readLongRecord(params.ref) ? null : findTake(params.ref);
  const rec = short && short.contextRoot === contextRoot ? { ref: short.ref, wavPath: short.wavPath } : ownTake(res, params.ref, contextRoot);
  if (!rec) return;
  const size = short ? fileSize(rec.wavPath) : longTakeAudioSize(rec.ref);
  if (size === null) { sendError(res, 404, 'unknown_take', 'No such voice recording.'); return; }
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  let start = 0;
  let end = size - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1; } else { start = Math.max(0, size - Number(range[2])); }
    if (!(start <= end) || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
  }
  const headers: Record<string, string | number> = {
    'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
    'Content-Length': end - start + 1,
  };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = createReadStream(rec.wavPath, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}
