/**
 * A job a member's old two-child cap left in its pool (owner 2026-12-25) has nothing to start it:
 * only the member's own turn runs `delegate --from`, and it may have none coming after the update.
 * At the app's start the server queues ONE `pool` event for such a member, which wakes it.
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
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, superRecordPath } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperPoolItem } from '../../src/lib/super/types.js';
import {
  POOL_LINE, REQUEST_LAST_LINE, _resetSuperInbox, _superInboxDrained, setMemberGateForTest, setSuperWaker, startSuperInbox, superBatchText, wakeCause,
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
