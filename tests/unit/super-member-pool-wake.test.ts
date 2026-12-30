/**
 * A job a member's old two-child cap left in its pool (owner 2026-12-25) has nothing to start it:
 * only the member's own turn runs `delegate --from`, and it may have none coming after the update.
 * At the app's start the server queues ONE `pool` event for such a member, which wakes it. The
 * same event wakes a member whose job waits on the project's cap once a slot frees.
 *
 * Scratch HOME and vault only.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-pool-wake-home-`);
});

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { _resetChatRegistry, registerChat } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, superRecordPath } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperId, type SuperPoolItem } from '../../src/lib/super/types.js';
import {
  POOL_LINE, attachSuperInbox, superTurnEnded, REQUEST_LAST_LINE, _resetSuperInbox, _superInboxDrained, setMemberGateForTest, setSuperWaker, startSuperInbox, superBatchText, wakeCause, writeSuper,
} from '../../src/lib/super/inbox.js';
import { createAgent } from '../../src/lib/agents/store.js';

let dir: string;
let root: string;

const job = (id: string, extra: Partial<SuperPoolItem> = {}): SuperPoolItem =>
  ({ id, hash: `hash-${id}`, prompt: `Do ${id}.`, title: id, mode: 'basic', createdAt: Date.now(), ...extra });

function writeMember(pool: SuperPoolItem[]): void {
  const file = superRecordPath(root, 'm:rota');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...emptySuperState(), member: 'rota', session: 'sess-rota', enabled: true, pool }));
}
const rota = () => readSuperState(root, 'm:rota');
type Waker = Parameters<typeof setSuperWaker>[0];
// The reset drops the waker, so a start that should have one sets it after.
const boot = async (waker: Waker = null) => { _resetSuperInbox(); setSuperWaker(waker); resetSuperIndex(); await startSuperInbox([root]); await _superInboxDrained(); };

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'super-pool-wake-')));
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  _resetChatRegistry();
  setMemberGateForTest(() => null);
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sess-main', enabled: true }));
  createAgent(root, { slug: 'rota', title: 'Rota', prompt: 'You keep the routes.' }, { approve: { now: new Date() } });
});
afterEach(async () => {
  await _superInboxDrained();
  setMemberGateForTest(null);
  _resetSuperInbox();
  rmSync(dir, { recursive: true, force: true });
});

describe('a member\'s held pool jobs after a restart', () => {
  it('queue ONE pool event that wakes the member and names what to start', async () => {
    writeMember([job('p-held-1', { held: true }), job('p-later'), job('p-maybe', { held: true, maybeStarted: true }), job('p-held-2', { held: true })]);
    await boot();
    await boot();
    const s = await rota();
    const events = s.queue.filter((q) => q.kind === 'pool');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ sessionId: 'sess-rota', state: 'pending' });
    expect(wakeCause(s)).toBe('child');
    const text = superBatchText(root, s, events, 'b-1');
    expect(text).toContain(`- item=${events[0].id} event=pool waiting=p-held-1,p-held-2\n`);
    expect(text).toContain(POOL_LINE);
    // Nothing held left: the event is moot and wakes nobody.
    expect(wakeCause({ ...s, pool: [job('p-later')] })).toBeNull();
    expect((await readSuperState(root)).queue.filter((q) => q.kind === 'pool')).toEqual([]);
  });

  it('an event still pending from an earlier start reaches the waker at the next one', async () => {
    writeMember([job('p-held', { held: true })]);
    await boot();
    // Older than the child grace, so the wake is due at once.
    const file = superRecordPath(root, 'm:rota');
    const raw = JSON.parse(readFileSync(file, 'utf-8'));
    for (const q of raw.queue) q.createdAt -= 60_000;
    writeFileSync(file, JSON.stringify(raw));
    const woken: string[] = [];
    await boot(async (o) => { woken.push(o.superId); return 'live'; });
    await vi.waitFor(() => expect(woken).toContain('m:rota'), { timeout: 5_000 });
  });

  it('an event a dead server left delivered goes again, never stranded', async () => {
    writeMember([job('p-held', { held: true })]);
    await boot();
    const file = superRecordPath(root, 'm:rota');
    const raw = JSON.parse(readFileSync(file, 'utf-8'));
    for (const q of raw.queue) { q.state = 'delivered'; q.batch = 'b-dead'; }
    writeFileSync(file, JSON.stringify(raw));
    await boot();
    const events = (await rota()).queue.filter((q) => q.kind === 'pool');
    expect(events).toHaveLength(1);
    expect(events[0].state).toBe('pending');
    expect(events[0].batch).toBeUndefined();
  });

  it('the request turn main sends a member names no cap of two', () => {
    expect(REQUEST_LAST_LINE).not.toContain('at most two');
    expect(REQUEST_LAST_LINE).toContain('no child limit of your own');
  });

  it('no held job, or a member that may not run: no event', async () => {
    writeMember([job('p-later')]);
    await boot();
    expect((await rota()).queue).toEqual([]);
    writeMember([job('p-held', { held: true })]);
    setMemberGateForTest(() => 'off');
    await boot();
    expect((await rota()).queue).toEqual([]);
  });
});

describe('a slot frees under the project cap (uye-yer-acildi)', () => {
  /** Main's record with `n` running children (young, unregistered ones count as live). */
  const fill = (n: number) => {
    const children = Object.fromEntries(Array.from({ length: n }, (_, i) => {
      const sid = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      return [sid, { sessionId: sid, brief: `Job ${i}`, adopted: false, startedAt: Date.now(), row: 'done' }];
    }));
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sess-main', enabled: true, children }));
  };
  const poolEvents = async (id: SuperId = 'm:rota') => (await readSuperState(root, id)).queue.filter((q) => q.kind === 'pool');
  /** The member keeps a job while the server runs, as `delegate` does at the cap. */
  const hold = (id: SuperId, rows: SuperPoolItem[]) => writeSuper(root, id, (s) => { s.pool.push(...rows); });
  const ticks = () => new Promise((r) => { setTimeout(r, 250); });
  /** The event's turn is over and nothing was started. */
  const closeEvents = () => writeSuper(root, 'm:rota', (s) => { for (const q of s.queue) if (q.kind === 'pool') q.state = 'done'; });

  beforeEach(() => { process.env.DREAMCONTEXT_SUPER_SWEEP_MS = '30'; });
  afterEach(() => { delete process.env.DREAMCONTEXT_SUPER_SWEEP_MS; });

  it('wakes the member once, with no child of its own running', async () => {
    fill(15);
    writeMember([]);
    await boot();
    await hold('m:rota', [job('p-held', { held: true })]);
    await ticks();
    expect(await poolEvents()).toEqual([]);
    fill(14);
    await vi.waitFor(async () => expect(await poolEvents()).toHaveLength(1), { timeout: 5_000 });
    // Told and left waiting: later ticks and a restart say nothing more about the same job.
    await closeEvents();
    await ticks();
    await boot();
    await ticks();
    expect((await poolEvents()).filter((q) => q.state !== 'done')).toEqual([]);
    expect(await poolEvents('main')).toEqual([]);
  });

  it('a turn that ended on an error does not spend the wake: it comes again after a pause', async () => {
    fill(14);
    writeMember([]);
    await boot();
    const chat = registerChat({ sessionId: 'sess-rota', conversationId: null, vault: 'acme', mode: 'super', bypass: false });
    chat.userSent(''); chat.observe({ type: 'result' });
    let sent = 0;
    attachSuperInbox({ id: 'inbox-rota', sessionId: 'sess-rota', attached: () => true, idle: () => true, deliver: async () => { sent += 1; chat.userSent('go'); return true; } });
    await hold('m:rota', [job('p-held', { held: true })]);
    await vi.waitFor(() => expect(sent).toBe(1), { timeout: 5_000 });
    chat.observe({ type: 'result', is_error: true });
    superTurnEnded('sess-rota', { inboxId: 'inbox-rota' });
    await vi.waitFor(async () => expect((await rota()).pool[0].wakeAfter).toBeGreaterThan(Date.now()), { timeout: 5_000 });
    expect((await rota()).pool[0].woken).toBeUndefined();
    await ticks();
    expect(sent).toBe(1);
    // The pause is over; this turn ends well and starts nothing: said once, never again.
    await writeSuper(root, 'm:rota', (s) => { s.pool[0].wakeAfter = 1; });
    await vi.waitFor(() => expect(sent).toBe(2), { timeout: 5_000 });
    chat.observe({ type: 'result' });
    superTurnEnded('sess-rota', { inboxId: 'inbox-rota' });
    await ticks();
    expect(sent).toBe(2);
    expect((await rota()).pool[0]).toMatchObject({ woken: true });
  });

  it('a job put in the pool by hand, a member that may not run, and main\'s own job wake nobody', async () => {
    fill(3);
    writeMember([]);
    await boot();
    await hold('m:rota', [job('p-hand')]);
    await hold('main', [job('p-main', { held: true })]);
    await ticks();
    expect(await poolEvents()).toEqual([]);
    expect(await poolEvents('main')).toEqual([]);
    setMemberGateForTest(() => 'unapproved');
    await hold('m:rota', [job('p-held', { held: true })]);
    await ticks();
    expect(await poolEvents()).toEqual([]);
  });

  it('one free slot wakes the member that waits longest, not every one', async () => {
    createAgent(root, { slug: 'ege', title: 'Ege', prompt: 'You keep the sea.' }, { approve: { now: new Date() } });
    fill(15);
    writeMember([]);
    const ege = superRecordPath(root, 'm:ege');
    mkdirSync(dirname(ege), { recursive: true });
    writeFileSync(ege, JSON.stringify({ ...emptySuperState(), member: 'ege', session: 'sess-ege', enabled: true }));
    await boot();
    await hold('m:rota', [job('p-new', { held: true })]);
    await hold('m:ege', [job('p-old', { held: true, createdAt: Date.now() - 60_000 })]);
    fill(14);
    await vi.waitFor(async () => expect(await poolEvents('m:ege')).toHaveLength(1), { timeout: 5_000 });
    await ticks();
    expect(await poolEvents()).toEqual([]);
    fill(13);
    await vi.waitFor(async () => expect(await poolEvents()).toHaveLength(1), { timeout: 5_000 });
  });
});
