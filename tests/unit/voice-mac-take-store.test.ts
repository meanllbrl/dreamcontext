/**
 * The desktop app's own unfinished takes in the store: held by a page, let go by the shell's rest
 * file, offered whole, in their own chat, and sent once (task: the Mac recorder, criteria 14, 15, 18).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  openLongTake, appendChunk, readLongRecord, patchLongRecord, deleteLongTake, finishLongTake, takeInRest, freeMacTakes,
  claimMacTake, deliveredMacTake, settleMacBox, restDir, LONG_TAKE_RATE,
} from '../../src/lib/voice/longTake.js';
import { handleTakeOpen, handleTakesList, handleTakeClaim, handleTakeDelivered, handleTakesSettle } from '../../src/server/routes/agent-voice-take.js';
import { markPhoneSocket } from '../../src/server/phone-origin.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';

const ROOT = '/vault/a/_dream_context';
const SECOND = LONG_TAKE_RATE * 2;
let home: string;
let saved: [string | undefined, string | undefined];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-mac-take-'));
  saved = [process.env.HOME, process.env.DREAMCONTEXT_DESKTOP];
  process.env.HOME = home;
  process.env.DREAMCONTEXT_DESKTOP = '1';
});
afterEach(() => {
  process.env.HOME = saved[0];
  if (saved[1] === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = saved[1];
  rmSync(home, { recursive: true, force: true });
});

/** What `write_rest` in mic.rs writes: u32 rate | u32 0 | u64 at | f32 LE. */
function rest(ref: string, at: number, samples: number[] | Float32Array, rate = LONG_TAKE_RATE): string {
  mkdirSync(restDir(), { recursive: true });
  const b = Buffer.alloc(16 + samples.length * 4);
  b.writeUInt32LE(rate, 0);
  b.writeBigUInt64LE(BigInt(at), 8);
  samples.forEach((s: number, i: number) => b.writeFloatLE(s, 16 + i * 4));
  const path = join(restDir(), `${ref}.${at}.f32`);
  writeFileSync(path, b);
  return path;
}
const tone = (seconds: number, level = 0.5, rate = LONG_TAKE_RATE) => new Float32Array(Math.round(seconds * rate)).fill(level);
const open = (box = 'chat-1', fresh = false) => openLongTake({ contextRoot: ROOT, mac: { box, fresh } });
const fill = (ref: string, seconds: number, at = 0) => appendChunk(ref, at, Buffer.alloc(seconds * SECOND, 1), ROOT);
const offered = (box = 'chat-1', fresh = false) => freeMacTakes({ contextRoot: ROOT, box, fresh }).map((t) => t.ref);

describe('the rest file is the release', () => {
  it('a take still held is not offered; its rest makes it whole and offers it', () => {
    const ref = open();
    fill(ref, 2);
    expect(offered()).toEqual([]);
    const path = rest(ref, 2 * SECOND, tone(0.5));
    expect(offered()).toEqual([ref]);
    expect(existsSync(path)).toBe(false);
    const rec = readLongRecord(ref)!;
    expect(rec.bytes).toBe(2.5 * SECOND);
    const wav = readFileSync(rec.wavPath);
    expect(wav.length).toBe(44 + 2.5 * SECOND);
    expect(wav.readInt16LE(44 + 2 * SECOND)).toBe(Math.round(0.5 * 0x7fff));
  });

  it('a rest that comes after the first list is taken in by the next one, by claim, finish and delete', async () => {
    const byList = open('l'); fill(byList, 1);
    expect(offered('l')).toEqual([]);
    rest(byList, SECOND, tone(1));
    expect(offered('l')).toEqual([byList]);

    const byClaim = open('c'); fill(byClaim, 1);
    expect(claimMacTake(byClaim, ROOT)).toBe('taken');
    rest(byClaim, SECOND, tone(1));
    expect(claimMacTake(byClaim, ROOT)).toBe('ok');
    expect(readLongRecord(byClaim)!.bytes).toBe(2 * SECOND);

    const byFinish = open('f'); fill(byFinish, 1);
    rest(byFinish, SECOND, tone(1));
    const heard: number[] = [];
    await finishLongTake(byFinish, { transcribe: async (wav) => { heard.push(wav.length - 44); return { text: 'words', verdict: 'clean', language: 'en' }; } });
    expect(heard).toEqual([2 * SECOND]);

    const byDelete = open('d'); fill(byDelete, 1);
    const path = rest(byDelete, SECOND, tone(1));
    expect(deleteLongTake(byDelete, ROOT)).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  it('bytes already held are skipped, and an empty rest still lets the take go', () => {
    const a = open(); fill(a, 3);
    rest(a, SECOND, tone(1));
    rest(open('other'), 0, []);
    expect(offered()).toEqual([a]);
    expect(readLongRecord(a)!.bytes).toBe(3 * SECOND);
    expect(readdirSync(restDir())).toEqual([]);
  });

  it('two rests of one take (paused, then gone on) go in by their place, whatever order they are read in', () => {
    const ref = open();
    fill(ref, 9);
    rest(ref, 10 * SECOND, tone(1, 0.25));
    rest(ref, 9 * SECOND, tone(1, 0.5));
    takeInRest();
    const wav = readFileSync(readLongRecord(ref)!.wavPath);
    expect(wav.length).toBe(44 + 11 * SECOND);
    expect(wav.readInt16LE(44 + 9 * SECOND)).toBe(Math.round(0.5 * 0x7fff));
    expect(wav.readInt16LE(44 + 10 * SECOND)).toBe(Math.round(0.25 * 0x7fff));
  });

  it('a rest at the device rate lands at 16 kHz with its length kept', () => {
    const ref = open();
    rest(ref, 0, tone(2, 0.5, 48_000), 48_000);
    takeInRest();
    expect(readLongRecord(ref)!.bytes).toBe(2 * SECOND);
  });

  it('one with nothing new lets go of a take already written out; one with its last words opens it again', async () => {
    const transcribe = async () => ({ text: 'words', verdict: 'clean' as const, language: 'en' });
    const same = open('same'); fill(same, 2);
    await finishLongTake(same, { transcribe });
    rest(same, 2 * SECOND, []);
    expect(offered('same')).toEqual([same]);
    expect(readLongRecord(same)!.state).toBe('done');

    const more = open('more'); fill(more, 2);
    await finishLongTake(more, { transcribe });
    rest(more, 2 * SECOND, tone(1));
    expect(offered('more')).toEqual([more]);
    expect(readLongRecord(more)).toMatchObject({ state: 'live', bytes: 3 * SECOND });
  });

  it('while its rest cannot be taken in, a take is not offered, after a restart either', async () => {
    const ref = open(); fill(ref, 2);
    let done: () => void = () => {};
    const job = finishLongTake(ref, { transcribe: () => new Promise((r) => { done = () => r({ text: 'w', verdict: 'clean', language: 'en' }); }) });
    await new Promise((r) => setTimeout(r, 20));
    const path = rest(ref, 2 * SECOND, tone(1));
    patchLongRecord(ref, { held: 'an-earlier-run' });
    expect(offered()).toEqual([]);
    expect(claimMacTake(ref, ROOT)).toBe('taken');
    expect(existsSync(path)).toBe(true);
    done();
    await job;
    expect(offered()).toEqual([ref]);
  });

  it('a rest nobody wants is removed; a foreign name or a link is never read', () => {
    const gone = rest(`vt_${'a'.repeat(32)}`, 0, tone(1));
    const sent = open(); fill(sent, 1);
    deliveredMacTake(sent, ROOT);
    const late = rest(sent, SECOND, tone(1));
    const foreign = join(restDir(), '.half-written.f32');
    writeFileSync(foreign, 'x');
    const linked = open('linked'); fill(linked, 1);
    const secret = join(home, 'secret');
    writeFileSync(secret, Buffer.alloc(4096, 7));
    symlinkSync(secret, join(restDir(), `${linked}.${SECOND}.f32`));
    takeInRest();
    expect([existsSync(gone), existsSync(late), existsSync(foreign), existsSync(secret)]).toEqual([false, false, true, true]);
    expect(readLongRecord(linked)!.bytes).toBe(SECOND);
  });

  it('a record that cannot be read keeps its rest, and a sound that cannot be read is set aside', () => {
    const ref = open(); fill(ref, 1);
    const path = rest(ref, SECOND, tone(1));
    const json = readLongRecord(ref)!.jsonPath;
    const whole = readFileSync(json);
    writeFileSync(json, '{"ref": "vt_');
    takeInRest();
    expect(existsSync(path)).toBe(true);
    writeFileSync(json, whole);
    expect(offered()).toEqual([ref]);
    expect(readLongRecord(ref)!.bytes).toBe(2 * SECOND);
    const odd = open('odd'); fill(odd, 1);
    const bad = rest(odd, SECOND, tone(1), 7);
    expect(offered('odd')).toEqual([odd]);
    expect([existsSync(bad), existsSync(`${bad}.unread`)]).toEqual([false, true]);
  });

  it('a rest folder that is itself a link is not followed', () => {
    const ref = open(); fill(ref, 1);
    const path = rest(ref, SECOND, tone(1));
    const real = join(home, 'elsewhere');
    mkdirSync(real);
    writeFileSync(join(real, `${ref}.${SECOND}.f32`), readFileSync(path));
    rmSync(restDir(), { recursive: true });
    symlinkSync(real, restDir());
    expect(takeInRest().size).toBe(0);
    expect(readLongRecord(ref)!.bytes).toBe(SECOND);
  });
});

describe('offered in its own chat, once', () => {
  const free = (box: string, fresh = false, seconds = 2) => {
    const ref = open(box, fresh);
    fill(ref, seconds);
    rest(ref, seconds * SECOND, []);
    return ref;
  };

  it('only its box, only its project, only from a second up, never a phone\'s', () => {
    const mine = free('thread:abc:1');
    free('short', false, 0);
    const phone = openLongTake({ contextRoot: ROOT, conv: 'chat-1' });
    fill(phone, 5);
    expect(offered('thread:abc:1')).toEqual([mine]);
    expect(offered('chat-1')).toEqual([]);
    expect(offered('short')).toEqual([]);
    expect(freeMacTakes({ contextRoot: '/vault/b/_dream_context', box: 'thread:abc:1' })).toEqual([]);
    expect(claimMacTake(phone, ROOT)).toBe('unknown');
    expect(deliveredMacTake(phone, ROOT)).toBe(false);
  });

  it('a chat that never had a message may be gone: a new empty chat offers it, until that chat has one', () => {
    const ref = free('scratch-1', true);
    expect(offered('scratch-2')).toEqual([]);
    expect(offered('scratch-2', true)).toEqual([ref]);
    settleMacBox('scratch-1', ROOT);
    expect(offered('scratch-2', true)).toEqual([]);
    expect(offered('scratch-1')).toEqual([ref]);
  });

  it('of two that press at once one gets it; delivered, it is never offered again', () => {
    const ref = free('chat-1');
    expect([claimMacTake(ref, ROOT), claimMacTake(ref, ROOT)]).toEqual(['ok', 'taken']);
    expect(offered()).toEqual([]);
    expect(deliveredMacTake(ref, ROOT)).toBe(true);
    expect(existsSync(readLongRecord(ref)!.wavPath)).toBe(true);
    expect(claimMacTake(ref, ROOT)).toBe('taken');
  });

  it('a new run of the server offers what an earlier run\'s page held, found on the disk alone', async () => {
    const ref = open(); fill(ref, 4);
    const sent = open(); fill(sent, 4);
    deliveredMacTake(sent, ROOT);
    expect(offered()).toEqual([]);
    vi.resetModules();
    const next = await import('../../src/lib/voice/longTake.js');
    expect(next.freeMacTakes({ contextRoot: ROOT, box: 'chat-1' }).map((t) => t.ref)).toEqual([ref]);
  });

  it('the first append keeps what the opening said', () => {
    const ref = open('thread:abc', true);
    fill(ref, 1);
    expect(readLongRecord(ref)).toMatchObject({ origin: 'mac', box: 'thread:abc', fresh: true, bytes: SECOND });
    expect(readLongRecord(ref)!.held).toBeTruthy();
  });
});

describe('the routes', () => {
  async function call(handler: typeof handleTakeOpen, o: { body?: unknown; url?: string; ref?: string; phone?: boolean }) {
    const socket = {};
    if (o.phone) markPhoneSocket(socket as never);
    const req = Object.assign(Readable.from(o.body ? [Buffer.from(JSON.stringify(o.body))] : []), { url: o.url ?? '/', headers: { 'content-type': 'application/json' }, method: 'POST', socket });
    let status = 0;
    const chunks: Buffer[] = [];
    const res = Object.assign(new PassThrough(), {
      setHeader() {}, getHeader() { return undefined; },
      writeHead(s: number) { status = s; return this; },
    });
    res.on('data', (c: Buffer) => chunks.push(c));
    await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse, o.ref ? { ref: o.ref } : {}, ROOT);
    await new Promise((r) => setImmediate(r));
    return { status, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') as Record<string, unknown> };
  }

  it('list, claim (409 to the second), delivered, settle', async () => {
    const { body } = await call(handleTakeOpen, { body: { mac: true, box: 'chat-1', fresh: true } });
    const ref = body.ref as string;
    fill(ref, 3);
    rest(ref, 3 * SECOND, []);
    expect((await call(handleTakesList, { url: '/api/agent/voice/takes?box=other&fresh=1' })).body).toEqual({ takes: [{ ref, ms: 3000, state: 'live' }] });
    expect((await call(handleTakesSettle, { body: { box: 'chat-1' } })).status).toBe(200);
    expect((await call(handleTakesList, { url: '/api/agent/voice/takes?box=other&fresh=1' })).body).toEqual({ takes: [] });
    expect((await call(handleTakeClaim, { ref })).status).toBe(200);
    expect((await call(handleTakeClaim, { ref })).status).toBe(409);
    expect((await call(handleTakeDelivered, { ref })).status).toBe(200);
    expect((await call(handleTakeClaim, { ref: `vt_${'b'.repeat(32)}` })).status).toBe(404);
  });

  it('the phone opens no Mac take and reaches none of the four', async () => {
    const { body } = await call(handleTakeOpen, { body: { mac: true, box: 'chat-1' }, phone: true });
    expect(readLongRecord(body.ref as string)!.origin).toBeUndefined();
    for (const h of [handleTakesList, handleTakesSettle, handleTakeClaim, handleTakeDelivered]) {
      expect((await call(h, { ref: body.ref as string, phone: true })).status).toBe(403);
    }
    for (const r of ['GET /api/agent/voice/takes', 'POST /api/agent/voice/takes/settle', 'POST /api/agent/voice/take/:ref/claim', 'POST /api/agent/voice/take/:ref/delivered']) {
      expect(ROUTE_POLICY[r]?.allow, r).toBe(false);
    }
  });
});
