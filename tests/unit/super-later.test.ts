/**
 * Task bekleyen-sonra (Today: Later). The one Later list lives only in main's record (C1/C2), the
 * server clock decides what waits now (D6), the owner route sets it (C4), the tick only pushes the
 * change (C3), and every server reader goes through the one gate (C5, C11, C13, D9).
 * Fictional project (synthetic fixtures).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-later-home-`);
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { readSuperState, resetSuperIndex, sanitizeLater, sanitizeSuperState, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { _resetSuperInbox, ownerHead, ownerQuestionOpen, superPushMark, superQueueHead, superView, writeSuper } from '../../src/lib/super/inbox.js';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { LATER_MAX_ENTRIES, LATER_MAX_MS, SUPER_STATE_VERSION, emptySuperState, type SuperQueueItem, type SuperState } from '../../src/lib/super/types.js';
import { armLaterTick, laterEntries, laterKeys, onLaterReturned, resetLaterTick, runLaterTick, setLater } from '../../src/lib/super/later.js';
import { needsOwnerItem } from '../../src/lib/super/owner-needs.js';
import { superDigest } from '../../src/lib/super/phone-mirror.js';
import { SUPER_OWNER_HANDLERS } from '../../src/server/routes/super.js';
import { resetWindowControl } from '../../src/lib/window-control.js';

const KEY = 'b2'.repeat(32);
const PAGE = { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const OWNER = { ...PAGE, [OWNER_KEY_HEADER]: KEY };
const SUPER = 'sup-later';
const HOUR = 60 * 60 * 1000;
let dir: string;
let root: string;

beforeEach(() => {
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
  resetWindowControl();
  resetLaterTick();
  setOwnerKey(KEY);
  dir = mkdtempSync(join(tmpdir(), 'super-later-'));
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
});
afterEach(() => { resetLaterTick(); setOwnerKey(null); _resetSuperInbox(); vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

function seed(over: Record<string, unknown> = {}): void {
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER, enabled: true, ...over }));
}
const ask = (id: string, extra: Partial<SuperQueueItem> = {}): SuperQueueItem =>
  ({ id, sessionId: SUPER, kind: 'ask', state: 'escalated', createdAt: 10, ownerText: `Question ${id}`, ...extra });
function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  (out as unknown as { setHeader: () => void }).setHeader = () => {};
  return out;
}
const reqOf = (headers: Record<string, string>) => ({ headers, url: '/', method: 'POST', socket: { remoteAddress: '127.0.0.1' } }) as unknown as IncomingMessage;
async function later(body: Record<string, unknown>, headers: Record<string, string> = OWNER) {
  const r = res();
  await SUPER_OWNER_HANDLERS.later(reqOf(headers), r, root, body, 'main');
  return r;
}

describe('sanitize (C2)', () => {
  const now = 1_000_000_000_000;
  it('keeps well-formed entries, the last write per key, drops bad keys, ranges and day-old ones', () => {
    const out = sanitizeLater([
      { key: 'q:abc', until: now + HOUR, at: now },
      { key: 'q:abc', until: now + 2 * HOUR, at: now },
      { key: 'n:n12', until: now + HOUR, at: now },
      { key: 'agent:rota', until: now + HOUR, at: now },
      { key: 'inb_0123456789ab', until: now + HOUR, at: now },
      { key: 'bogus', until: now + HOUR, at: now },
      { key: 'q:x', until: now, at: now },
      { key: 'q:y', until: now + LATER_MAX_MS + 1, at: now },
      { key: 'q:z', until: now - 25 * HOUR, at: now - 26 * HOUR },
      { key: 'q:w', until: 'soon', at: now },
    ], now);
    // Approval and inbox keys are not record rows (end review r1): never kept.
    expect(out.map((e) => e.key)).toEqual(['q:abc', 'n:n12']);
    expect(out[0].until).toBe(now + 2 * HOUR);
  });

  it('an entry lives only while its row is open (end review r1)', () => {
    const raw = [{ key: 'q:open', until: now + HOUR, at: now }, { key: 'q:shut', until: now + HOUR, at: now }, { key: 'n:n3', until: now + HOUR, at: now }];
    const openKeys = new Set(['q:open']);
    expect(sanitizeLater(raw, now, (k) => openKeys.has(k)).map((e) => e.key)).toEqual(['q:open']);
  });

  it(`at most ${LATER_MAX_ENTRIES}: the earliest until goes first`, () => {
    const raw = Array.from({ length: LATER_MAX_ENTRIES + 3 }, (_, i) => ({ key: `q:k${i}`, until: now + HOUR + (LATER_MAX_ENTRIES + 3 - i) * 1000, at: now }));
    const out = sanitizeLater(raw, now);
    expect(out).toHaveLength(LATER_MAX_ENTRIES);
    expect(out.some((e) => e.key === `q:k${LATER_MAX_ENTRIES + 2}`)).toBe(false);
    expect(out.some((e) => e.key === 'q:k0')).toBe(true);
  });

  it('main keeps later; a member record drops one written by hand', () => {
    const entry = { key: 'q:abc', until: Date.now() + HOUR, at: Date.now() };
    // Its row is open: a Later entry lives only while its row does (end review r1).
    const main = sanitizeSuperState({ ...emptySuperState(), v: SUPER_STATE_VERSION, session: SUPER, queue: [ask('abc')], later: [entry] });
    expect(main.later).toEqual([entry]);
    const member = sanitizeSuperState({ ...emptySuperState(), v: SUPER_STATE_VERSION, member: 'rota', later: [entry] });
    expect(member.later).toBeUndefined();
    expect(laterKeys({ ...member, later: [entry] }).size).toBe(0);
  });
});

describe('setLater and the tick (C3, D6)', () => {
  it('a Waiting line moved to Now, done or removed loses its entry in the same write; every count reads the one list', async () => {
    const now = Date.now();
    seed({ pad: [{ id: 'n1', section: 'waiting', text: 'a', at: now }, { id: 'n2', section: 'waiting', text: 'b', at: now }, { id: 'n3', section: 'waiting', text: 'c', at: now }], padSeq: 3 });
    await setLater(root, 'n:n1', now + HOUR, now);
    await setLater(root, 'n:n2', now + HOUR, now);
    await setLater(root, 'n:n3', now + HOUR, now);
    await writeSuper(root, (s) => { s.pad![0].section = 'now'; s.pad![1].section = 'done'; s.pad = s.pad!.filter((p) => p.id !== 'n3'); });
    const back = await readSuperState(root);
    expect(back.later).toBeUndefined();
    expect(laterEntries(back, now).length).toBe(0);
  });

  it('sets with ONE write on main, survives other writes and a re-read, and clears', async () => {
    seed({ queue: [ask('qa')] });
    const now = Date.now();
    const mark = superPushMark();
    await setLater(root, 'q:qa', now + HOUR, now);
    expect(superPushMark() - mark).toBe(1);
    await writeSuper(root, (s) => { s.pad = [{ id: 'n1', section: 'now', text: 'Acme line', at: now }]; s.padSeq = 1; });
    resetSuperIndex();
    const back = await readSuperState(root);
    expect(back.later).toEqual([{ key: 'q:qa', until: now + HOUR, at: now }]);
    await setLater(root, 'q:qa', null);
    expect((await readSuperState(root)).later).toBeUndefined();
  });

  it('refuses a bad key, a past or too-far time, and a member mirror', async () => {
    seed({ queue: [ask('qa'), { id: 'mm', sessionId: SUPER, kind: 'member', state: 'escalated', createdAt: 5, member: 'rota', of: 'ask', answers: 'qmember1' } as SuperQueueItem] });
    const now = Date.now();
    await expect(setLater(root, 'nope', now + HOUR, now)).rejects.toMatchObject({ code: 'invalid_args' });
    await expect(setLater(root, 'q:qa', now - 1, now)).rejects.toMatchObject({ code: 'invalid_args' });
    await expect(setLater(root, 'q:qa', now + LATER_MAX_MS + 10, now)).rejects.toMatchObject({ code: 'invalid_args' });
    await expect(setLater(root, 'q:mm', now + HOUR, now)).rejects.toMatchObject({ code: 'invalid_args' });
    expect((await readSuperState(root)).later).toBeUndefined();
  });

  it('a tick removes only due entries with one write and tells the sinks; none when nothing is due', async () => {
    seed({ queue: [ask('qa'), ask('qb', { createdAt: 11 })] });
    const now = Date.now();
    await setLater(root, 'q:qa', now + HOUR, now);
    await setLater(root, 'q:qb', now + 3 * HOUR, now);
    const told: string[][] = [];
    onLaterReturned((_r, keys) => { told.push(keys); });
    let mark = superPushMark();
    await runLaterTick(now + 30_000);
    expect(superPushMark()).toBe(mark);
    expect(told).toEqual([]);
    mark = superPushMark();
    await runLaterTick(now + HOUR + 1);
    expect(superPushMark() - mark).toBe(1);
    expect(told).toEqual([['q:qa']]);
    expect((await readSuperState(root)).later?.map((e) => e.key)).toEqual(['q:qb']);
  });

  it('a row past its time is visible from the first read even when no tick ran', async () => {
    seed({ queue: [ask('qa')] });
    const now = Date.now();
    await setLater(root, 'q:qa', now + HOUR, now);
    const s = await readSuperState(root);
    expect(laterKeys(s, now + 1).has('q:qa')).toBe(true);
    expect(laterKeys(s, now + HOUR).has('q:qa')).toBe(false);
    expect(ownerHead(s, now + HOUR)?.id).toBe('qa');
    expect(ownerHead(s, now + 1)).toBeNull();
    // The window's view by the server clock: only entries still in Later travel.
    const view = superView(root, { ...s, later: [{ key: 'q:qa', until: Date.now() - 1, at: now }] });
    expect(view.later).toBeUndefined();
  });

  it('a tick deciding inside the write keeps a fresh Later set after a Bring back now', async () => {
    seed({ queue: [ask('qa')] });
    const now = Date.now();
    await setLater(root, 'q:qa', now + 60_000, now);
    await setLater(root, 'q:qa', null);
    await setLater(root, 'q:qa', now + 2 * HOUR, now);
    armLaterTick(root);
    await runLaterTick(now + 61_000);
    expect((await readSuperState(root)).later?.[0]).toMatchObject({ key: 'q:qa', until: now + 2 * HOUR });
  });
});

describe('the owner route (C4)', () => {
  it('403 without the owner key, 400 for a bad key or time, 200 with the filtered state', async () => {
    seed({ queue: [ask('qa')] });
    const plain = await later({ key: 'q:qa', until: Date.now() + HOUR }, PAGE);
    expect(plain.status).toBe(403);
    expect(plain.json.error).toBe('owner_page_only');
    expect((await later({ key: 'zz', until: Date.now() + HOUR })).status).toBe(400);
    expect((await later({ key: 'q:qa', until: Date.now() - 5 })).status).toBe(400);
    const ok = await later({ key: 'q:qa', until: Date.now() + HOUR });
    expect(ok.status).toBe(200);
    expect((ok.json.state as SuperState).later?.[0].key).toBe('q:qa');
    const back = await later({ key: 'q:qa', clear: true });
    expect((back.json.state as SuperState).later).toBeUndefined();
  });
});

describe('the one gate (C5, C13, D9)', () => {
  const s = (over: Partial<SuperState>): SuperState => ({ ...emptySuperState(), session: SUPER, enabled: true, ...over });
  const now = Date.now();

  it('ownerHead skips a postponed head, superQueueHead stays raw', () => {
    const st = s({ queue: [ask('qa'), ask('qb', { createdAt: 20 })], later: [{ key: 'q:qa', until: now + HOUR, at: now }] });
    expect(superQueueHead(st)?.id).toBe('qa');
    expect(ownerHead(st, now)?.id).toBe('qb');
  });

  it('a postponed ask holds nothing: ownerQuestionOpen is false', () => {
    const st = s({ queue: [ask('qa')], later: [{ key: 'q:qa', until: now + HOUR, at: now }] });
    expect(ownerQuestionOpen(st, now)).toBe(false);
    expect(ownerQuestionOpen(st, now + HOUR)).toBe(true);
  });

  it('needsOwnerItem leaves a postponed row out; the phone digest carries it after the live rows, keyed in later', () => {
    const q = ask('qa');
    expect(needsOwnerItem(q, new Set(['q:qa']))).toBe(false);
    expect(needsOwnerItem(q)).toBe(true);
    const st = s({ queue: [q, ask('qb')], pad: [{ id: 'n3', section: 'waiting', text: 'Acme waits', at: now }], later: [{ key: 'q:qa', until: now + HOUR, at: now }, { key: 'n:n3', until: now + 2 * HOUR, at: now }] });
    const d = superDigest(st, { now });
    // The phone draws qa in its Later group with Bring back (telefon-ajanda-duzen criterion 6).
    expect(d.waiting.map((w) => w.id)).toEqual(['qb', 'qa']);
    expect(d.later).toEqual([{ key: 'q:qa', until: now + HOUR }, { key: 'n:n3', until: now + 2 * HOUR }]);
    expect(superDigest(st, { now: now + 3 * HOUR }).waiting.map((w) => w.id)).toEqual(['qa', 'qb']);
  });
});
