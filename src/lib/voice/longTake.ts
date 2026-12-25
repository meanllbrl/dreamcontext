/**
 * THE OWNER'S LONG VOICE MESSAGE (owner, 2026-12-05, rule isme3ydlzb): "ses kaydı kayıp
 * olmamalı ... dosya olarak gitmeli ve saklanmalı ... gerekiyorsa dosyayı 3'e 5'e 10'a bölsün
 * de çevirsin ama kayıp kabul edilemez".
 *
 * Three things the one-shot `/stt` take could not do, and this module does:
 *
 *  1. THE AUDIO REACHES THE MAC WHILE IT IS BEING RECORDED. The phone opens a live take and
 *     appends raw PCM16 (16 kHz mono) every few seconds at a byte offset ({@link appendChunk}).
 *     Offsets make every append idempotent: a chunk sent twice (a retry after a lost answer) is
 *     taken once, a gap is refused with the offset the Mac holds. A dropped connection, a reload
 *     or iOS stopping the microphone loses at most the chunk that had not left the phone yet.
 *  2. THE AUDIO IS KEPT, AS A FILE, FOR GOOD. A live take is a valid WAV from its first chunk
 *     (the header is rewritten on every append), stored under `~/.dreamcontext/voice-notes/<chat>/`,
 *     grouped by the chat it was dictated into. Nothing sweeps this folder: the 24 h / 200 MB
 *     prune of the short-take store (`voiceLog.ts`) never looks here. Outside the brain on
 *     purpose: tens of megabytes of WAV must never ride a brain sync or a git push.
 *  3. A LONG TAKE IS TRANSCRIBED IN PARTS. Cut on silences ({@link planParts}: 2-5 minutes, a
 *     second of overlap), each part through the same garble check and retry ladder as a short
 *     take (`transcribeWithRetry`), retried when it fails, never dropped. A part that still fails
 *     leaves a `[… m:ss–m:ss …]` gap in the text; the message goes anyway, with the audio.
 *
 * Every file is 0600 in 0700 folders: it is the owner's voice.
 */

import {
  closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync,
  writeFileSync, writeSync, chmodSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { wavHeader, wavFromPcm16, resamplePcm16 } from './wav.js';
import { normalizeLanguage } from './languageContext.js';
/** A take ref (the same shape as the short-take store's `TAKE_REF_RE`, kept here so the two
 *  modules do not import each other). */
const TAKE_REF_RE = /^vt_[0-9a-f]{32}$/;

/** The only format a live take carries: PCM16 LE, mono, 16 kHz. */
export const LONG_TAKE_RATE = 16_000;
export const LONG_TAKE_BYTES_PER_SECOND = LONG_TAKE_RATE * 2;
/** Not a practical cap (the brief asks for at least 30 minutes): three hours of speech. */
export const LONG_TAKE_MAX_SECONDS = 3 * 60 * 60;
export const LONG_TAKE_MAX_BYTES = LONG_TAKE_MAX_SECONDS * LONG_TAKE_BYTES_PER_SECOND;
/** One append: the phone sends ~4 s (128 KB); this leaves room for a backlog sent at once. */
export const LONG_CHUNK_MAX_BYTES = 2 * 1024 * 1024;
/** Under this, a take the Mac could not understand at all is "Anlayamadım" (nothing sent, the
 *  owner says it again, the 2026-10-24 rule); from here on it goes with its audio. */
export const GARBLE_RESAY_MS = 30_000;

const CONV_RE = /^[\w-]{1,64}$/;
const BOX_MAX = 200;
/** A composer's key as it may be stored: a thread's holds a colon, so it is no {@link CONV_RE}. */
function boxOf(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 && v.length <= BOX_MAX ? v : undefined;
}
const NO_CONV = '_';

export type LongState = 'live' | 'transcribing' | 'done';
export type PartStatus = 'pending' | 'ok' | 'failed';

export interface LongPart {
  /** What the part covers in the take, for the owner (the cut points, overlap excluded). */
  startMs: number;
  endMs: number;
  status: PartStatus;
  text?: string;
  verdict?: 'clean' | 'suspect' | 'garbled';
  tries?: number;
}

export interface LongRecord {
  ref: string;
  kind: 'long';
  contextRoot: string;
  conv?: string;
  ui?: string;
  openedAt: number;
  /** When the transcript was finished (a short take's `createdAt`: binding counts from it). */
  createdAt: number;
  state: LongState;
  bytes: number;
  parts?: LongPart[];
  text?: string;
  language: string | null;
  primary: string | null;
  quality: 'clean' | 'suspect' | 'garbled';
  passes: number;
  chars: number;
  /** Set when the whole take was not understood and is short enough to say again. */
  garbled?: boolean;
  heard?: string;
  session?: string;
  /** Recorded by the desktop app's own microphone (set from the socket, never from the body). */
  origin?: 'mac';
  /** The composer it was spoken in, as its draft is keyed. Data only: never part of a path. */
  box?: string;
  /** Its chat has no message yet, so a new empty chat may be the one that comes back for it. */
  fresh?: boolean;
  /** The server run whose page holds it; absent (or an earlier run) = free to be offered. */
  held?: string;
  /** Its words reached a message: never offered again. */
  delivered?: boolean;
}

export function voiceNotesDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'voice-notes');
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* best effort */ }
}

/** The folder of one chat's voice notes (a malformed conv is the shared `_` folder). */
function chatDir(conv: string | undefined, home?: string): string {
  return join(voiceNotesDir(home), conv && CONV_RE.test(conv) ? conv : NO_CONV);
}

/**
 * Where a take lives, found by ref alone. Null for a malformed ref (no path is ever joined from
 * one), an unknown take, or a file that is not a plain file (a symlink planted in the folder is
 * not the owner's voice and is never read through).
 */
export function longTakePaths(ref: unknown, home?: string): { dir: string; wav: string; json: string } | null {
  if (typeof ref !== 'string' || !TAKE_REF_RE.test(ref)) return null;
  const root = voiceNotesDir(home);
  let convs: string[];
  try { convs = readdirSync(root); } catch { return null; }
  for (const c of convs) {
    if (c !== NO_CONV && !CONV_RE.test(c)) continue;
    const dir = join(root, c);
    const json = join(dir, `${ref}.json`);
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      if (!lstatSync(json).isFile()) continue;
    } catch { continue; }
    const wav = join(dir, `${ref}.wav`);
    try { if (!lstatSync(wav).isFile()) return null; } catch { /* a take with no audio yet is fine */ }
    return { dir, wav, json };
  }
  return null;
}

/** A long take's record, re-validated (a hand-edited or foreign file is no take). */
export function readLongRecord(ref: unknown, home?: string): (LongRecord & { wavPath: string; jsonPath: string }) | null {
  const p = longTakePaths(ref, home);
  if (!p) return null;
  try {
    const raw = JSON.parse(readFileSync(p.json, 'utf-8')) as Record<string, unknown>;
    if (raw.kind !== 'long' || raw.ref !== ref) return null;
    if (typeof raw.contextRoot !== 'string' || !raw.contextRoot) return null;
    if (raw.state !== 'live' && raw.state !== 'transcribing' && raw.state !== 'done') return null;
    const quality = raw.quality === 'clean' || raw.quality === 'suspect' || raw.quality === 'garbled' ? raw.quality : 'suspect';
    const rec: LongRecord = {
      ref: ref as string,
      kind: 'long',
      contextRoot: raw.contextRoot,
      ...(typeof raw.conv === 'string' && CONV_RE.test(raw.conv) ? { conv: raw.conv } : {}),
      ...(typeof raw.ui === 'string' && normalizeLanguage(raw.ui) ? { ui: normalizeLanguage(raw.ui)! } : {}),
      openedAt: typeof raw.openedAt === 'number' ? raw.openedAt : 0,
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
      state: raw.state,
      bytes: typeof raw.bytes === 'number' && raw.bytes >= 0 ? raw.bytes : 0,
      ...(Array.isArray(raw.parts) ? { parts: raw.parts as LongPart[] } : {}),
      ...(typeof raw.text === 'string' ? { text: raw.text } : {}),
      language: normalizeLanguage(raw.language),
      primary: normalizeLanguage(raw.primary),
      quality,
      passes: 1,
      chars: typeof raw.chars === 'number' ? raw.chars : 0,
      ...(raw.garbled === true ? { garbled: true, heard: typeof raw.heard === 'string' ? raw.heard.slice(0, 200) : '' } : {}),
      ...(typeof raw.session === 'string' && raw.session ? { session: raw.session } : {}),
      ...(raw.origin === 'mac' ? { origin: 'mac' as const } : {}),
      ...(boxOf(raw.box) ? { box: boxOf(raw.box) } : {}),
      ...(raw.fresh === true ? { fresh: true } : {}),
      ...(typeof raw.held === 'string' && raw.held ? { held: raw.held } : {}),
      ...(raw.delivered === true ? { delivered: true } : {}),
    };
    return { ...rec, wavPath: p.wav, jsonPath: p.json };
  } catch {
    return null;
  }
}

/** Written beside and renamed: a crash or a full disk in the middle leaves the last whole record. */
function writeRecord(path: string, rec: LongRecord): void {
  const next = `${path}.next`;
  writeFileSync(next, JSON.stringify(rec, null, 2), { mode: 0o600 });
  renameSync(next, path);
}

/** Merge a patch into a stored record (re-read first, so a concurrent bind is never lost). */
export function patchLongRecord(ref: string, patch: Partial<LongRecord>, home?: string): LongRecord | null {
  const cur = readLongRecord(ref, home);
  if (!cur) return null;
  const { wavPath: _w, jsonPath, ...rec } = cur;
  const next = { ...rec, ...patch } as LongRecord;
  writeRecord(jsonPath, next);
  return next;
}

/** Open a live take: an empty WAV and its record in the chat's folder. Returns the ref. */
export function openLongTake(o: { contextRoot: string; conv?: unknown; ui?: unknown; mac?: { box?: unknown; fresh?: unknown } }, home?: string, now: number = Date.now()): string {
  const conv = typeof o.conv === 'string' && CONV_RE.test(o.conv) ? o.conv : undefined;
  const ui = normalizeLanguage(o.ui) ?? undefined;
  ensureDir(voiceNotesDir(home));
  const dir = chatDir(conv, home);
  ensureDir(dir);
  const ref = `vt_${randomBytes(16).toString('hex')}`;
  writeFileSync(join(dir, `${ref}.wav`), wavHeader(0, LONG_TAKE_RATE), { mode: 0o600 });
  const box = boxOf(o.mac?.box);
  const rec: LongRecord = {
    ref, kind: 'long', contextRoot: o.contextRoot, ...(conv ? { conv } : {}), ...(ui ? { ui } : {}),
    openedAt: now, createdAt: now, state: 'live', bytes: 0,
    language: null, primary: null, quality: 'suspect', passes: 1, chars: 0,
    ...(o.mac ? { origin: 'mac' as const, held: SERVER_RUN, ...(box ? { box } : {}), ...(o.mac.fresh === true ? { fresh: true } : {}) } : {}),
  };
  writeRecord(join(dir, `${ref}.json`), rec);
  if (o.mac) macTakes(home).add(ref);
  return ref;
}

export type AppendResult =
  | { ok: true; bytes: number }
  | { ok: false; error: 'unknown' | 'not_yours' | 'not_live' | 'gap' | 'too_large' | 'odd'; bytes?: number };

/**
 * Append PCM16 at byte offset `at`. Idempotent: bytes the Mac already holds are skipped, only
 * the new tail is written; an offset past the end is a gap and is refused with what is held.
 * Synchronous, so two appends to one take can never interleave.
 */
export function appendChunk(ref: string, at: number, data: Buffer, contextRoot: string, home?: string): AppendResult {
  const rec = readLongRecord(ref, home);
  if (!rec) return { ok: false, error: 'unknown' };
  if (rec.contextRoot !== contextRoot) return { ok: false, error: 'not_yours' };
  if (rec.state !== 'live') return { ok: false, error: 'not_live', bytes: rec.bytes };
  if (!Number.isInteger(at) || at < 0 || at % 2 !== 0 || data.length % 2 !== 0) return { ok: false, error: 'odd', bytes: rec.bytes };
  const held = rec.bytes;
  if (at > held) return { ok: false, error: 'gap', bytes: held };
  const fresh = data.subarray(held - at);
  if (fresh.length === 0) return { ok: true, bytes: held };
  if (held + fresh.length > LONG_TAKE_MAX_BYTES) return { ok: false, error: 'too_large', bytes: held };
  const total = held + fresh.length;
  const fd = openSync(rec.wavPath, 'r+');
  try {
    writeSync(fd, fresh, 0, fresh.length, 44 + held);
    // The header follows every append: the file is a playable WAV at any moment.
    writeSync(fd, wavHeader(total, LONG_TAKE_RATE), 0, 44, 0);
  } finally {
    closeSync(fd);
  }
  patchLongRecord(ref, { bytes: total }, home);
  return { ok: true, bytes: total };
}

/** The owner threw the take away (the recorder's delete). Only a live one, only his vault's. */
export function deleteLongTake(ref: string, contextRoot: string, home?: string): boolean {
  takeInRest(ref, home);
  const rec = readLongRecord(ref, home);
  if (!rec || rec.contextRoot !== contextRoot || rec.state !== 'live') return false;
  rmSync(rec.wavPath, { force: true });
  rmSync(rec.jsonPath, { force: true });
  macTakes(home).delete(ref);
  return true;
}

// ─── The Mac's own takes: held by a page, let go by the shell, offered whole ─────────────
//
// The desktop shell keeps what the store has not confirmed, and writes it to ONE file when the
// page loses the take, however it does (`desktop/src-tauri/src/mic.rs` `let_go`). That file is
// the release: until it is taken in here, nobody is offered the take.

/** This run of the server. A take held by an earlier run is held by nobody. */
export const SERVER_RUN = randomBytes(8).toString('hex');

/** Under this a take left behind is a slip of the finger, not offered. */
export const OFFER_MIN_MS = 1000;

const REST_NAME_RE = /^(vt_[0-9a-f]{32})\.(\d{1,15})\.f32$/;
const REST_HEADER = 16;
/** Three hours at 192 kHz would not fit in memory; a rest is what the store had not confirmed yet. */
const REST_MAX_BYTES = 1024 * 1024 * 1024;

export function restDir(home?: string): string {
  return join(voiceNotesDir(home), 'rest');
}

/** The refs of every Mac take on disk, read once per server run and home, then kept by open and
 *  delete: a composer that mounts must not walk years of voice notes. */
const macIndex = new Map<string, Set<string>>();
function macTakes(home?: string): Set<string> {
  const root = voiceNotesDir(home);
  const known = macIndex.get(root);
  if (known) return known;
  const refs = new Set<string>();
  let convs: string[] = [];
  try { convs = readdirSync(root); } catch { /* no voice notes yet */ }
  for (const c of convs) {
    if (c === 'rest' || (c !== NO_CONV && !CONV_RE.test(c))) continue;
    let files: string[];
    try { files = readdirSync(join(root, c)); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const rec = readLongRecord(f.slice(0, -5), home);
      if (rec?.origin === 'mac' && !rec.delivered) refs.add(rec.ref);
    }
  }
  macIndex.set(root, refs);
  return refs;
}

/** A rest file's samples as 16 kHz PCM16, or null when it is no rest file. */
function restPcm(path: string): Buffer | null {
  const st = lstatSync(path);
  if (!st.isFile() || st.size < REST_HEADER || st.size > REST_MAX_BYTES) return null;
  const raw = readFileSync(path);
  const rate = raw.readUInt32LE(0);
  const n = Math.floor((raw.length - REST_HEADER) / 4);
  if (n === 0) return Buffer.alloc(0);
  if (rate < 8000 || rate > 768_000) return null;
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = raw.readFloatLE(REST_HEADER + i * 4);
    const s = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
    pcm.writeInt16LE(Math.round(s * (s < 0 ? 0x8000 : 0x7fff)), i * 2);
  }
  return resamplePcm16(pcm, rate, LONG_TAKE_RATE);
}

/**
 * Take in what the shell wrote for the takes it let go of: `ref`'s, or everybody's. Runs FIRST in
 * list, claim, finish and delete, every time: a rest can arrive at any moment. With nothing there
 * it costs one directory read. A rest that could not be appended stays for the next time.
 * Returns the takes that still wait for theirs: they are not offered yet.
 */
export function takeInRest(only: string | null = null, home?: string): Set<string> {
  const waiting = new Set<string>();
  const dir = restDir(home);
  let names: string[];
  try {
    if (!lstatSync(dir).isDirectory()) return waiting;
    names = readdirSync(dir);
  } catch { return waiting; }
  const byRef = new Map<string, Array<{ at: number; path: string }>>();
  for (const name of names) {
    const m = REST_NAME_RE.exec(name);
    if (!m || (only && m[1] !== only)) continue;
    byRef.set(m[1], [...(byRef.get(m[1]) ?? []), { at: Number(m[2]), path: join(dir, name) }]);
  }
  for (const [ref, files] of byRef) {
    const drop = () => { for (const f of files) rmSync(f.path, { force: true }); };
    try {
      const rec = readLongRecord(ref, home);
      // Deleted by the owner, or already in a message: the end of it is wanted by nobody. A record
      // that is there and cannot be read is neither.
      if (!rec && longTakePaths(ref, home)) { waiting.add(ref); continue; }
      if (!rec || rec.delivered) { drop(); continue; }
      // A paused take that went on leaves two: the earlier one first.
      files.sort((a, b) => a.at - b.at);
      let whole = true;
      for (const f of files) {
        const pcm = restPcm(f.path);
        // A sound that cannot be read is set aside, never thrown away.
        if (!pcm) {
          if (lstatSync(f.path).isFile()) renameSync(f.path, `${f.path}.unread`); else rmSync(f.path, { force: true });
          continue;
        }
        if (!appendRest(ref, f.at, pcm, rec.contextRoot, home)) { whole = false; break; }
      }
      if (!whole) { waiting.add(ref); continue; }
      patchLongRecord(ref, { held: undefined }, home);
      drop();
    } catch { waiting.add(ref); /* the disk said no: the files stay for the next time */ }
  }
  return waiting;
}

/** One rest at its place. False: not now (a transcription of the take is running). */
function appendRest(ref: string, at: number, pcm: Buffer, contextRoot: string, home?: string): boolean {
  const cur = readLongRecord(ref, home);
  if (!cur) return true;
  const end = Math.min(at + pcm.length, LONG_TAKE_MAX_BYTES);
  if (end <= cur.bytes || at % 2 !== 0) return true;
  if (cur.state !== 'live') {
    // Closed without its last words: it is opened again, so they are written out too.
    if (longJobRunning(ref)) return false;
    patchLongRecord(ref, { state: 'live', parts: undefined, text: undefined, garbled: undefined, heard: undefined }, home);
  }
  // A hole cannot happen (the shell forgets only what is confirmed here), but were there one, the
  // words after it are worth more than the refusal.
  if (at > cur.bytes && !appendChunk(ref, cur.bytes, Buffer.alloc(at - cur.bytes), contextRoot, home).ok) return false;
  return appendChunk(ref, at, pcm.subarray(0, end - at), contextRoot, home).ok;
}

/** Nobody in this run of the server is recording or sending it. */
function isFree(rec: LongRecord): boolean {
  return !rec.held || rec.held !== SERVER_RUN;
}

/**
 * The takes a composer offers ("Unfinished recording"), oldest first: this project's, spoken into
 * this same box, whole and held by nobody. `fresh`: the asker is a chat with no message, so one
 * from a chat that never had any may be its too (that chat may no longer exist to come back to).
 */
export function freeMacTakes(o: { contextRoot: string; box?: string; fresh?: boolean }, home?: string): LongRecord[] {
  const waiting = takeInRest(null, home);
  const out: LongRecord[] = [];
  for (const ref of macTakes(home)) {
    const rec = readLongRecord(ref, home);
    if (!rec || rec.origin !== 'mac' || rec.contextRoot !== o.contextRoot) continue;
    if (rec.delivered || rec.session || waiting.has(ref) || !isFree(rec) || msOfBytes(rec.bytes) < OFFER_MIN_MS) continue;
    if (!(o.box && rec.box === o.box) && !(o.fresh && rec.fresh)) continue;
    out.push(rec);
  }
  return out.sort((a, b) => a.openedAt - b.openedAt);
}

/** Take a free one for Send or Delete. Synchronous, so of two windows exactly one gets it. */
export function claimMacTake(ref: string, contextRoot: string, home?: string): 'ok' | 'taken' | 'unknown' {
  const waiting = takeInRest(ref, home);
  const rec = readLongRecord(ref, home);
  if (!rec || rec.origin !== 'mac' || rec.contextRoot !== contextRoot) return 'unknown';
  if (rec.delivered || waiting.has(ref) || !isFree(rec)) return 'taken';
  patchLongRecord(ref, { held: SERVER_RUN }, home);
  return 'ok';
}

/** Its words are in a message (or it held none): the file stays, the offer ends. */
export function deliveredMacTake(ref: string, contextRoot: string, home?: string): boolean {
  const rec = readLongRecord(ref, home);
  if (!rec || rec.origin !== 'mac' || rec.contextRoot !== contextRoot) return false;
  patchLongRecord(ref, { delivered: true, held: undefined }, home);
  macTakes(home).delete(ref);
  return true;
}

/** This box's chat got its first message: from now on its takes are its own, no new chat's. */
export function settleMacBox(box: unknown, contextRoot: string, home?: string): void {
  const key = boxOf(box);
  if (!key) return;
  for (const ref of macTakes(home)) {
    const rec = readLongRecord(ref, home);
    if (rec?.fresh && rec.box === key && rec.contextRoot === contextRoot) patchLongRecord(ref, { fresh: undefined }, home);
  }
}

export function msOfBytes(bytes: number): number {
  return Math.round((bytes / LONG_TAKE_BYTES_PER_SECOND) * 1000);
}

/** `m:ss` (or `h:mm:ss` past an hour). */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

// ─── Where to cut ────────────────────────────────────────────────────────────────────────

export interface PartPlan {
  /** Samples handed to the engine (overlap included). */
  from: number;
  to: number;
  /** The span the part stands for in the take (cut to cut). */
  startMs: number;
  endMs: number;
}

export interface PlanOptions {
  rate?: number;
  targetS?: number;
  minS?: number;
  maxS?: number;
  overlapS?: number;
}

/**
 * Cut a take into parts of `minS`..`maxS` seconds (about `targetS`), each cut in the quietest
 * moment of its window: a pause between sentences, never mid-word when the take has one. Each
 * part after the first starts `overlapS` before its cut, so a word on the seam is heard whole
 * by one of the two parts ({@link joinParts} drops the repeat). Pure: tested on synthetic audio.
 */
export function planParts(pcm: Int16Array, o: PlanOptions = {}): PartPlan[] {
  const rate = o.rate ?? LONG_TAKE_RATE;
  const targetS = o.targetS ?? 180;
  const minS = o.minS ?? 120;
  const maxS = o.maxS ?? 300;
  const overlapS = o.overlapS ?? 1;
  const n = pcm.length;
  const total = n / rate;
  const toMs = (s: number) => Math.round((s / rate) * 1000);
  if (total <= maxS) return [{ from: 0, to: n, startMs: 0, endMs: toMs(n) }];

  // 50 ms frames, smoothed over 400 ms: a pause has to last, a consonant's gap does not count.
  const frame = Math.round(rate * 0.05);
  const frames = Math.floor(n / frame);
  const energy = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * frame; i < (f + 1) * frame; i++) sum += pcm[i] * pcm[i];
    energy[f] = sum / frame;
  }
  const win = 8;
  const smooth = new Float64Array(frames);
  let acc = 0;
  for (let f = 0; f < frames; f++) {
    acc += energy[f];
    if (f >= win) acc -= energy[f - win];
    smooth[f] = acc / Math.min(win, f + 1);
  }
  const framesPerS = rate / frame;

  const plans: PartPlan[] = [];
  let cut = 0; // sample where the current part's span starts
  while ((n - cut) / rate > maxS) {
    const lo = Math.floor((cut / rate + minS) * framesPerS);
    const hi = Math.min(frames - 1, Math.floor((cut / rate + maxS) * framesPerS));
    const target = (cut / rate + targetS) * framesPerS;
    let quietest = Infinity;
    for (let f = lo; f <= hi; f++) quietest = Math.min(quietest, smooth[f]);
    // Anything within a hair of the quietest moment counts as a pause; of those, the one nearest
    // the target length wins, so parts stay even instead of all running to the window's end.
    const pause = quietest * 1.5 + 1;
    let best = lo;
    let bestDist = Infinity;
    for (let f = lo; f <= hi; f++) {
      if (smooth[f] > pause) continue;
      const d = Math.abs(f - target);
      if (d < bestDist) { bestDist = d; best = f; }
    }
    // The smoothed value at `best` describes the window ending there: cut in its middle.
    const next = Math.max(cut + rate, Math.min(n, (best - win / 2) * frame));
    plans.push({
      from: Math.max(0, Math.round(cut - (plans.length ? overlapS * rate : 0))),
      to: next,
      startMs: toMs(cut), endMs: toMs(next),
    });
    cut = next;
  }
  plans.push({ from: Math.max(0, Math.round(cut - overlapS * rate)), to: n, startMs: toMs(cut), endMs: toMs(n) });
  return plans;
}

const norm = (w: string) => w.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Join the parts' texts in order, dropping the words a part repeats from the end of the one
 * before (the overlap heard twice). A failed part is a `[… m:ss–m:ss …]` gap in place.
 */
export function joinParts(parts: ReadonlyArray<Pick<LongPart, 'status' | 'text' | 'startMs' | 'endMs'>>): string {
  const out: string[] = [];
  let prevWords: string[] = [];
  for (const p of parts) {
    if (p.status !== 'ok' || !p.text?.trim()) {
      if (p.status !== 'ok') { out.push(gapMarker(p.startMs, p.endMs)); prevWords = []; }
      continue;
    }
    let words = p.text.trim().split(/\s+/);
    const tail = prevWords.slice(-12).map(norm);
    const head = words.slice(0, 12).map(norm);
    for (let k = Math.min(tail.length, head.length); k >= 1; k--) {
      // One shared word is a coincidence more often than an overlap; two or more is the seam.
      if (k < 2 && !(tail.length && head.length && tail[tail.length - 1].length > 3)) break;
      if (tail.slice(-k).every((w, i) => w && w === head[i])) { words = words.slice(k); break; }
    }
    if (words.length) out.push(words.join(' '));
    prevWords = p.text.trim().split(/\s+/);
  }
  // Consecutive gaps read as one.
  const merged: string[] = [];
  for (const s of out) {
    const last = merged[merged.length - 1];
    const a = last && GAP_RE.exec(last);
    const b = GAP_RE.exec(s);
    if (a && b) { merged[merged.length - 1] = `[… ${a[1]}–${b[2]} …]`; continue; }
    merged.push(s);
  }
  return merged.join(' ').trim();
}

const GAP_RE = /^\[… ([\d:]+)–([\d:]+) …\]$/;
export function gapMarker(startMs: number, endMs: number): string {
  return `[… ${clock(startMs)}–${clock(endMs)} …]`;
}

/** The spans that could not be written out, merged where they touch. */
export function failedSpans(parts: ReadonlyArray<Pick<LongPart, 'status' | 'startMs' | 'endMs'>>): Array<{ startMs: number; endMs: number }> {
  const out: Array<{ startMs: number; endMs: number }> = [];
  for (const p of parts) {
    if (p.status !== 'failed') continue;
    const last = out[out.length - 1];
    if (last && last.endMs >= p.startMs) last.endMs = Math.max(last.endMs, p.endMs);
    else out.push({ startMs: p.startMs, endMs: p.endMs });
  }
  return out;
}

// ─── Transcribing ────────────────────────────────────────────────────────────────────────

/** A part's level: the phone streams the raw microphone (no gain control, as the short take's
 *  is raw before `normalizeTake`), so each part is brought to the same peak the short take's
 *  WAV gets (0.89 of full scale, at most 6x), before the engine hears it. Pure. */
export function levelPart(pcm: Int16Array): Buffer {
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) { const a = Math.abs(pcm[i]); if (a > peak) peak = a; }
  const gain = peak > 32 ? Math.min(6, (0.89 * 32767) / peak) : 1;
  const out = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm[i] * gain))), i * 2);
  return out;
}

/** One pass over one part, by the owner's chosen engine. `null`: it did not answer (retried). */
export type PartTranscriber = (wav: Buffer, ctx: { conv?: string; ui?: string; contextRoot: string }) =>
  Promise<{ text: string; verdict: 'clean' | 'suspect' | 'garbled'; language: string | null; primary?: string | null } | null>;

/** How often a part that did not answer is tried before it is a gap (the ladder inside each
 *  try already makes a second, re-targeted pass on a garbled or weak result). */
export const PART_TRIES = 3;

const jobs = new Map<string, Promise<LongRecord | null>>();
let queue: Promise<unknown> = Promise.resolve();

/** Is a transcription of this take running in this process? */
export function longJobRunning(ref: string): boolean { return jobs.has(ref); }

/**
 * Close a live take and transcribe it in parts, one take at a time on this Mac (whisper is one
 * model; two long takes at once would only halve each). Joins a job already running. The record
 * is written after every part, so a restart resumes from the parts already done.
 */
export function finishLongTake(
  ref: string,
  deps: { transcribe: PartTranscriber; home?: string; now?: () => number; wait?: (ms: number) => Promise<void> },
): Promise<LongRecord | null> {
  const running = jobs.get(ref);
  if (running) return running;
  takeInRest(ref, deps.home);
  const rec = readLongRecord(ref, deps.home);
  if (!rec) return Promise.resolve(null);
  if (rec.state === 'done') return Promise.resolve(rec);
  if (rec.state === 'live') patchLongRecord(ref, { state: 'transcribing' }, deps.home);
  const job = queue.then(() => runJob(ref, deps)).finally(() => { jobs.delete(ref); });
  queue = job.catch(() => null);
  jobs.set(ref, job);
  return job;
}

async function runJob(
  ref: string,
  deps: { transcribe: PartTranscriber; home?: string; now?: () => number; wait?: (ms: number) => Promise<void> },
): Promise<LongRecord | null> {
  const home = deps.home;
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref?.(); }));
  const rec = readLongRecord(ref, home);
  if (!rec) return null;
  let file: Buffer;
  try { file = readFileSync(rec.wavPath); } catch { file = Buffer.alloc(44); }
  const pcmBuf = file.subarray(44, 44 + rec.bytes - (rec.bytes % 2));
  const pcm = new Int16Array(pcmBuf.buffer.slice(pcmBuf.byteOffset, pcmBuf.byteOffset + pcmBuf.length));
  const plan = planParts(pcm);
  // Parts already done by a run a restart cut short are kept, when the cut points still agree.
  const prior = rec.parts && rec.parts.length === plan.length ? rec.parts : null;
  const parts: LongPart[] = plan.map((p, i) => (prior && prior[i].status !== 'pending' && prior[i].startMs === p.startMs
    ? prior[i] : { startMs: p.startMs, endMs: p.endMs, status: 'pending' as PartStatus }));
  patchLongRecord(ref, { parts }, home);
  let language: string | null = null;
  let primary: string | null = null;
  for (let i = 0; i < plan.length; i++) {
    if (parts[i].status !== 'pending') continue;
    const p = plan[i];
    const wav = wavFromPcm16(levelPart(pcm.subarray(p.from, p.to)), LONG_TAKE_RATE);
    let got: Awaited<ReturnType<PartTranscriber>> = null;
    let tries = 0;
    for (; tries < PART_TRIES && !got; tries++) {
      if (tries) await wait(1500 * tries);
      try { got = await deps.transcribe(wav, { conv: rec.conv, ui: rec.ui, contextRoot: rec.contextRoot }); } catch { got = null; }
    }
    if (got && got.verdict !== 'garbled' && got.text.trim()) {
      parts[i] = { ...parts[i], status: 'ok', text: got.text.trim(), verdict: got.verdict, tries };
      language = language ?? got.language;
      primary = primary ?? got.primary ?? null;
    } else {
      parts[i] = { ...parts[i], status: 'failed', tries, ...(got ? { verdict: got.verdict, text: got.text.slice(0, 200) } : {}) };
    }
    patchLongRecord(ref, { parts }, home);
  }
  const ok = parts.filter((p) => p.status === 'ok');
  const totalMs = msOfBytes(rec.bytes);
  // A short take nobody understood is said again ("Anlayamadım"), as before; a long one goes.
  if (!ok.length && totalMs < GARBLE_RESAY_MS && parts.some((p) => p.verdict === 'garbled')) {
    return patchLongRecord(ref, {
      state: 'done', createdAt: now(), quality: 'garbled', garbled: true,
      heard: parts.map((p) => p.text ?? '').join(' ').trim().slice(0, 200), text: '', chars: 0, language, primary,
    }, home);
  }
  const text = totalMs === 0 ? '' : joinParts(parts);
  const quality = parts.every((p) => p.status === 'ok' && p.verdict === 'clean') ? 'clean' : 'suspect';
  return patchLongRecord(ref, {
    state: 'done', createdAt: now(), text, chars: text.length, quality, language, primary,
  }, home);
}

/** What the phone is told about a take (never a path, never another vault's take). */
export function longTakeStatus(rec: LongRecord): Record<string, unknown> {
  const parts = rec.parts ?? [];
  const base: Record<string, unknown> = {
    ref: rec.ref, state: rec.state, bytes: rec.bytes, ms: msOfBytes(rec.bytes),
    parts: { total: parts.length, done: parts.filter((p) => p.status !== 'pending').length },
  };
  if (rec.state !== 'done') return base;
  if (rec.garbled) return { ...base, garbled: true, heard: rec.heard ?? '' };
  return {
    ...base, text: rec.text ?? '', quality: rec.quality, language: rec.language ?? '',
    failed: failedSpans(parts),
  };
}

/** Is the take's audio file there (and a plain file)? */
export function longTakeAudioSize(ref: string, home?: string): number | null {
  const p = longTakePaths(ref, home);
  if (!p) return null;
  try {
    const st = lstatSync(p.wav);
    return st.isFile() ? statSync(p.wav).size : null;
  } catch { return null; }
}
