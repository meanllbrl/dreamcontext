/**
 * The stage full of live jobs (2026-11-26: 15 floating cards, all live chats but the agenda, so
 * `super open web <report>` answered 409 too_many_containers and a plan child's question could
 * never reach the owner). The room-making rule: live chats fold into one floating Running group,
 * never into Others, never an owner-placed card; non-live cards still wait on `super stack`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-stage-fold-home-`);
  process.env.DREAMCONTEXT_DESKTOP = '1';
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry, registerChat } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { MAX_FLOAT, emptySuperState, floatCount, type SuperContainer, type SuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox, containerIdFor, ensureChatContainer, writeSuper } from '../../src/lib/super/inbox.js';
import { RUNNING_GROUP_NAME, RUNNING_GROUP_PREFIX, foldLiveForRoom, liveFoldRoom } from '../../src/lib/super/live.js';
import { TIDY_IDLE_MS, _resetTidy, planTidy } from '../../src/lib/super/tidy.js';
import { resetCapacityForTests, setCapacityFactsForTests } from '../../src/lib/super/capacity.js';
import { handleSuperLayout, handleSuperVerb } from '../../src/server/routes/super.js';
import { deliverSuperResult, mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';

const NOW = 1_800_000_000_000;
const old = () => NOW - TIDY_IDLE_MS - 1;
const idle = () => false;
const chat = (sid: string, place: 'float' | 'others' = 'float', extra: Partial<SuperContainer> = {}): SuperContainer =>
  ({ id: containerIdFor('chat', sid), kind: 'chat', ref: sid, shape: 'tall', place, ...extra });
const pic = (i: number, extra: Partial<SuperContainer> = {}): SuperContainer =>
  ({ id: `image-p${i}`, kind: 'image', ref: `docs/p${i}.png`, shape: 'square', place: 'float', ...extra });
const child = (sid: string, extra: Record<string, unknown> = {}) => ({ sessionId: sid, brief: sid, adopted: false, startedAt: NOW - 3 * 3600_000, ...extra });
const base = (over: Partial<SuperState> = {}): SuperState => ({ ...emptySuperState(), session: 'sup-1', enabled: true, ...over });
const cid = (sid: string) => containerIdFor('chat', sid);

let dir: string;
let root: string;
let token = '';
const CHILD = '12345678-1234-4234-8234-123456789abc';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'super-stage-fold-'));
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
  _resetTidy();
  resetWindowControl();
  resetCapacityForTests();
  setCapacityFactsForTests({ availMemGb: 12, diskFreeGb: 200, load1: 1, totalMemGb: 32, swapUsedGb: 0, swapTotalGb: 4, claudeSessions: 1, heavySteps: 0 });
  token = mintWindowToken({
    send: (frame) => { setImmediate(() => deliverSuperResult(token, frame.id as string, { ok: true, result: { sessionId: CHILD } })); return true; },
    vault: 'acme', contextRoot: root, sessionId: 'sup-1', mode: 'super',
  }).token;
});
afterEach(() => { _resetSuperInbox(); rmSync(dir, { recursive: true, force: true }); });

function write(over: Partial<SuperState>): void {
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sup-1', enabled: true, ...over }));
}
function req(body: unknown, withToken = true): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...(withToken ? { 'x-dreamcontext-window-token': token } : {}) }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  return r;
}
function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}
async function verb(name: string, body: Record<string, unknown> = {}) {
  const out = res();
  await handleSuperVerb(req(body), out, { verb: name });
  return out;
}
async function layout(body: Record<string, unknown>) {
  const out = res();
  await handleSuperLayout(req(body, false), out, {}, root);
  return out;
}

const liveChats = (n: number, extra: (i: number) => Partial<SuperContainer> = () => ({})) =>
  Array.from({ length: n }, (_, i) => chat(`l${i}`, 'float', extra(i)));
const liveKids = (n: number, row = 'working') =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`l${i}`, child(`l${i}`, { row })])) as SuperState['children'];
const agenda: SuperContainer = { id: 'agenda-main', kind: 'agenda', ref: 'main', shape: 'square', place: 'float' } as SuperContainer;

describe('the room-making rule: live chats fold into one Running group (pure)', () => {
  it('frees exactly what is needed, the group floats, no live card goes to Others', () => {
    const s = base({ containers: [agenda, ...liveChats(14)], children: liveKids(14) });
    expect(floatCount(s)).toBe(15);
    expect(liveFoldRoom(s, [], idle)).toBe(13);
    const need = floatCount(s) + 1 - MAX_FLOAT;
    const folded = foldLiveForRoom(s, need, [], idle, NOW);
    expect(folded).toHaveLength(need + 1);
    expect(floatCount(s)).toBe(MAX_FLOAT - 1);
    const g = s.groups.find((x) => x.id.startsWith(RUNNING_GROUP_PREFIX))!;
    expect(g).toMatchObject({ name: RUNNING_GROUP_NAME, place: 'float' });
    expect(s.containers.every((c) => c.place === 'float')).toBe(true);
    // The oldest fold first; the agenda never.
    expect(g.cards).toEqual(folded);
    expect(folded[0]).toBe(cid('l0'));
    expect(folded).not.toContain('agenda-main');
  });

  it('a second fold joins the floating Running group (one card frees one item)', () => {
    const s = base({ containers: liveChats(14), children: liveKids(14) });
    foldLiveForRoom(s, 2, [], idle, NOW);
    const before = floatCount(s);
    expect(foldLiveForRoom(s, 1, [], idle, NOW)).toHaveLength(1);
    expect(floatCount(s)).toBe(before - 1);
    expect(s.groups).toHaveLength(1);
  });

  it('never folds what the owner placed, sized or holds, what the view shows, or a finished job', () => {
    const s = base({
      containers: [
        chat('l0', 'float', { pos: { x: 10, y: 10 } }), chat('l1', 'float', { sizeBy: 'owner', size: 'large' }),
        chat('l2', 'float', { heldAt: NOW }), chat('l3'), chat('l4'), chat('d0'),
      ],
      children: { ...liveKids(5), d0: child('d0', { row: 'done' }) },
      view: { mode: 'half', card: cid('l3') },
    });
    expect(liveFoldRoom(s, [], idle)).toBe(0);
    expect(foldLiveForRoom(s, 1, [], idle, NOW)).toEqual([]);
    expect(s.groups).toEqual([]);
    expect(s.containers.find((c) => c.id === cid('l0'))?.pos).toEqual({ x: 10, y: 10 });
  });

  it('a job that needs the owner keeps its own card longest', () => {
    const s = base({
      containers: liveChats(4),
      children: { ...liveKids(4), l0: child('l0', { row: 'asking' }) },
    });
    const folded = foldLiveForRoom(s, 1, [], idle, NOW);
    expect(folded).toEqual([cid('l1'), cid('l2')]);
  });
});

describe('super open on a stage full of live jobs', () => {
  it('opens the report: live chats fold into Running, every live card still floats, owner-placed ones untouched', async () => {
    const containers = [agenda, ...liveChats(14, (i) => (i === 0 ? { pos: { x: 0.4, y: 0.6 } } : {}))];
    write({ containers, children: liveKids(14) });
    writeFileSync(join(dir, 'acme', 'report.html'), '<h1>plan</h1>');
    const r = await verb('open', { kind: 'web', ref: 'report.html', title: 'Plan', asIs: true });
    expect(r.status).toBe(200);
    const s = await readSuperState(root);
    expect(s.containers.some((c) => c.kind === 'web')).toBe(true);
    expect(floatCount(s)).toBeLessThanOrEqual(MAX_FLOAT);
    // No live job lands in Others.
    const inOthers = new Set(s.groups.filter((g) => g.place === 'others').flatMap((g) => g.cards));
    for (const c of s.containers.filter((k) => k.kind === 'chat')) {
      expect(c.place).toBe('float');
      expect(inOthers.has(c.id)).toBe(false);
    }
    const g = s.groups.find((x) => x.id.startsWith(RUNNING_GROUP_PREFIX));
    expect(g?.place).toBe('float');
    // The owner's placed card stands alone, where he put it.
    const placed = s.containers.find((c) => c.id === cid('l0'))!;
    expect(placed.pos).toEqual({ x: 0.4, y: 0.6 });
    expect(g?.cards).not.toContain(cid('l0'));
  });

  it('a full stage of non-live cards still answers too_many_containers (super stack is the agent\'s step)', async () => {
    write({ containers: Array.from({ length: MAX_FLOAT }, (_, i) => pic(i)) });
    const r = await verb('open', { kind: 'task', ref: 'one-more' });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: 'too_many_containers', limit: 'stage' });
  });
});
