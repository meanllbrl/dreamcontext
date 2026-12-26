/**
 * What a Super works on now is ONE list (owner 2026-12-26: Trinity said two jobs ran and a third
 * waited; its Agenda and Stage on the phone showed none).
 *  - a child whose check waits in the machine's line, or whose background work runs after its turn;
 *  - a thread run of the member, and the message waiting behind it, in this project only;
 *  - a post's message in the member's own queue: running in its turn, else behind what runs;
 *  - his own chat message, once the member has worked on it for a while;
 *  - the window's view and the phone's digest carry the same rows; a main record only its children;
 *  - the phone draws them, a member's as main's, and the number counts none of them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { _resetChatRegistry, noteHeavyStep, registerChat } = await import('../../src/lib/assistant/chat-registry.js');
const { runningShape, runningWork, setMemberRunSource, setWaitingPidsForTest } = await import('../../src/lib/super/running-work.js');
const { digestSentKey, superDigestFor, superDigestFrame } = await import('../../src/lib/super/phone-mirror.js');
const { superView } = await import('../../src/lib/super/inbox.js');
const { resetMemberWork, setTurnWork, wireMemberWork } = await import('../../src/lib/super/member-work.js');
const { emptySuperState } = await import('../../src/lib/super/types.js');
const { memberRuns } = await import('../../src/server/member-runs.js');
const { __clearJobsForTest, __seedJobForTest } = await import('../../src/server/automation-job.js');
const { createAutomation } = await import('../../src/lib/automations/store.js');
const { createAgent } = await import('../../src/lib/agents/store.js');
const { appendThreadEntry } = await import('../../src/lib/automations/threads.js');
const { readSuperDigest } = await import('../../dashboard/src/lib/superTypes.js');
const { agendaWaiting, phoneRunning } = await import('../../dashboard/src/components/phone/PhoneSuperDoors.js');
type SuperState = import('../../src/lib/super/types.js').SuperState;

const NOW = Date.now();
const SUP = 'sess-rota';
const KID = 'kid-1';
let root: string;
let home: string;
const realHome = process.env.HOME;
/** What the bridge or the pump says of a turn it opened (the whole way: super-member-work.test.ts). */
const on = (...refs: string[]) => setTurnWork(SUP, { own: refs });

const rec = (over: Partial<SuperState> = {}): SuperState => ({
  ...emptySuperState(), session: SUP, enabled: true, member: 'rota',
  children: { [KID]: { sessionId: KID, brief: 'Fix the login copy', adopted: false, startedAt: NOW - 60_000, row: 'working' } },
  ...over,
} as SuperState);

const chat = (sessionId: string, mode: 'super' | 'basic' = 'basic') => registerChat({ sessionId, conversationId: sessionId, vault: 'acme', mode });
function idleWithShell() {
  const h = chat(KID);
  h.userSent('go');
  h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'The test waits.' }] } });
  h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b0', task_type: 'local_bash', description: 'builder heavy' }] });
  h.observe({ type: 'result' });
  return h;
}
const RUN = '2026-12-26T09:00:00.000Z';
const said = (text: string, slug = 'digest') => appendThreadEntry(root, slug, { runId: RUN, kind: 'user', text, via: 'dashboard' }).id;
const reply = (id: string, entryId: string, phase: 'waiting' | 'delivering') => __seedJobForTest(root, {
  reply: { id, slug: 'digest', runId: RUN, entryId, status: 'running', phase, reason: null, startedAt: new Date(NOW - 5000).toISOString(), finishedAt: null },
});

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'running-home-'));
  process.env.HOME = home;
  root = join(realpathSync(mkdtempSync(join(tmpdir(), 'running-'))), '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  _resetChatRegistry();
  __clearJobsForTest();
  setMemberRunSource(null);
  resetMemberWork();
  wireMemberWork();
  setWaitingPidsForTest(() => new Set());
});
afterEach(() => {
  process.env.HOME = realHome;
  rmSync(join(root, '..'), { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('a child', () => {
  it('its check in the machine line says so; running, it is background work; working again, its own words do', () => {
    const h = idleWithShell();
    expect(runningWork(root, rec())).toMatchObject([{ key: KID, kind: 'child', step: 'background', lastLine: 'The test waits.' }]);
    noteHeavyStep(KID, { at: Date.now(), what: 'npm test', pid: 4242 });
    setWaitingPidsForTest(() => new Set([4242]));
    expect(runningWork(root, rec())[0].step).toBe('queue');
    setWaitingPidsForTest(() => new Set([1]));
    expect(runningWork(root, rec())[0].step).toBe('background');
    h.userSent('more');
    expect(runningWork(root, rec())[0].step).toBeUndefined();
  });

  it('ended, succeeded and done children are no rows; one just given out is', () => {
    const c = (o: object) => ({ sessionId: 'x', brief: '', adopted: false, startedAt: NOW, ...o });
    const s = rec({ children: { a: c({ row: 'done' }), b: c({ row: 'working', endedAt: NOW }), c: c({ row: 'working', succeededBy: 'd' }), d: c({}) } as never });
    expect(runningWork(root, s, NOW).map((r) => r.key)).toEqual(['d']);
  });
});

describe('a member: its messages and its own turn', () => {
  const job = (id: string, over: object) => ({ id, sessionId: SUP, kind: 'thread-job', state: 'pending', createdAt: NOW - 1000, text: 'fenced', owner: { own: `Words ${id}` }, ...over });

  it('the message its turn carries runs; the next one waits behind it, by his words', () => {
    chat(SUP, 'super').userSent('x');
    on('item:q1');
    const rows = runningWork(root, rec({ children: {}, queue: [job('q1', { state: 'delivered', batch: 'b1', createdAt: NOW - 9000 }), job('q2', {}), job('q0', { state: 'delivered', batch: 'b0' }), job('q3', { state: 'done' })] as never }));
    expect(rows).toEqual([
      { key: 'msg:q2', kind: 'message', title: 'Words q2', startedAt: NOW - 1000, step: 'waits', behind: 'Words q1' },
      { key: 'msg:q1', kind: 'message', title: 'Words q1', startedAt: NOW - 9000 },
    ]);
  });

  it('his chat message is a row after half a minute of work, never over an event turn or an idle chat', () => {
    const h = chat(SUP, 'super');
    const s = rec({ children: {}, owed: [{ id: 'd1', kind: 'msg', ref: 'abc123', seq: 1, at: NOW, gist: 'Make the list bigger', nudges: 0 }] as never });
    expect(runningWork(root, s, NOW + 60_000)).toEqual([]);
    h.userSent('x');
    on('msg:abc123');
    expect(runningWork(root, s, NOW + 5_000)).toEqual([]);
    expect(runningWork(root, s, NOW + 60_000)).toMatchObject([{ key: 'turn:d1', kind: 'turn', title: 'Make the list bigger' }]);
    h.observe({ type: 'result' });
    expect(runningWork(root, s, NOW + 60_000)).toEqual([]);
    h.userSent('an event turn');
    on();
    expect(runningWork(root, s, NOW + 60_000)).toEqual([]);
  });

  it('its turn ended and its own background work runs: the work stays a row with its step, and what waits says behind it', () => {
    const h = chat(SUP, 'super');
    h.userSent('x');
    on('item:q1', 'msg:abc123');
    h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b0', task_type: 'local_bash', description: 'npm test' }] });
    h.observe({ type: 'result' });
    const queue = [job('q1', { kind: 'request', state: 'delivered', batch: 'b0' }), job('q2', {})] as never;
    expect(runningWork(root, rec({ children: {}, queue }))).toMatchObject([{ key: 'msg:q1', step: 'background' }, { key: 'msg:q2', step: 'waits', behind: 'Words q1' }]);
    noteHeavyStep(SUP, { at: Date.now(), what: 'npm test', pid: 77 });
    setWaitingPidsForTest(() => new Set([77]));
    expect(runningWork(root, rec({ children: {}, queue }))[0].step).toBe('queue');
    const owed = [{ id: 'd1', kind: 'msg', ref: 'abc123', seq: 1, at: NOW - 60_000, gist: 'Make the list bigger', nudges: 0, closed: { at: NOW, by: 'mark' } }] as never;
    expect(runningWork(root, rec({ children: {}, owed }))).toMatchObject([{ key: 'turn:d1', step: 'queue' }]);
    h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    // Ended, its result not read yet: still there. No turn ever came to read it: not for ever.
    expect(runningWork(root, rec({ children: {}, owed, queue })).map((r) => r.key).sort()).toEqual(['msg:q1', 'msg:q2', 'turn:d1']);
    expect(runningWork(root, rec({ children: {}, owed, queue }), Date.now() + 200_000).map((r) => r.key)).toEqual(['msg:q2']);
  });

  it('main\'s own record lists its children only', () => {
    chat(SUP, 'super').userSent('x');
    setMemberRunSource(() => [{ key: 'run:x', kind: 'run', title: 'X', startedAt: 1 }]);
    const s = rec({ queue: [job('q2', {})] as never });
    expect(runningWork(root, s).map((r) => r.kind)).toContain('run');
    delete s.member;
    expect(runningWork(root, s).map((r) => r.kind)).toEqual(['child']);
  });
});

describe('a member\'s thread runs (server/member-runs.ts)', () => {
  beforeEach(() => {
    createAgent(root, { slug: 'rota', title: 'Rota', prompt: 'You keep the routes.' }, { approve: { now: new Date() } });
    createAutomation(root, { slug: 'digest', title: 'Daily digest', days: 'daily', at: '18:00', prompt: 'go', agent: 'rota' } as never);
  });

  it('a reply under its routine\'s post runs by his words, the next one waits behind it', () => {
    const a = said('Add Show more');
    const b = said('And a filter');
    __seedJobForTest(root, { run: { id: 'j1', slug: 'digest', status: 'running', parallel: true, runId: RUN, startedAt: NOW - 9000 } as never });
    reply('r1', a, 'delivering');
    reply('r2', b, 'waiting');
    expect(memberRuns(root, 'rota', NOW).map(({ title, step, behind }) => ({ title, step, behind }))).toEqual([
      { title: 'Add Show more', step: undefined, behind: undefined },
      { title: 'And a filter', step: 'waits', behind: 'Add Show more' },
    ]);
  });

  it('a scheduled run has its routine\'s name; another project\'s reply under the same name is no row', () => {
    reply('r9', 'not-in-this-thread', 'waiting');
    expect(memberRuns(root, 'rota', NOW)).toEqual([]);
    __seedJobForTest(root, { run: { id: 'j1', slug: 'digest', status: 'running', parallel: true, runId: RUN, startedAt: NOW - 9000 } as never });
    expect(memberRuns(root, 'rota', NOW).map((r) => r.title)).toEqual(['Daily digest']);
    expect(memberRuns(root, 'someone', NOW)).toEqual([]);
  });
});

describe('the window and the phone read the same list', () => {
  it('the view and the digest carry it; its lines never change the key, a mirror is told all the same', () => {
    const h = idleWithShell();
    setMemberRunSource(() => [{ key: 'run:digest:1', kind: 'run', title: 'Add Show more', startedAt: NOW - 1000 }]);
    const s = rec();
    const d = superDigestFor(root, s);
    expect(d.running.map((r) => [r.key, r.title, r.step])).toEqual([['run:digest:1', 'Add Show more', undefined], [KID, 'Fix the login copy', 'background']]);
    expect(superView(root, s).runningNow?.map((r) => r.key)).toEqual(d.running.map((r) => r.key));
    h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'Step two.' }] } });
    const next = superDigestFor(root, s);
    expect(next.key).toBe(d.key);
    expect(digestSentKey(next)).not.toBe(digestSentKey(d));
    expect(runningShape([{ ...d.running[0], lastLine: 'a' }])).toBe(runningShape([{ ...d.running[0], lastLine: 'b' }]));
  });

  it('the phone draws a member\'s rows, opens only a child, and counts none as waiting on him', () => {
    idleWithShell();
    noteHeavyStep(KID, { at: Date.now(), what: 'npm test', pid: 4242 });
    setWaitingPidsForTest(() => new Set([4242]));
    setMemberRunSource(() => [
      { key: 'run:digest:1', kind: 'run', title: 'Add Show more', startedAt: NOW - 1000 },
      { key: 'run:digest:2', kind: 'run', title: 'And a filter', startedAt: NOW - 500, step: 'waits', behind: 'Add Show more' },
    ]);
    const wire = readSuperDigest(JSON.parse(superDigestFrame(superDigestFor(root, rec({ owed: [{ id: 'd1', kind: 'msg', ref: 'abc123', seq: 1, at: NOW, gist: 'Make the list bigger', nudges: 0 }] as never })))))!;
    const t = (k: string) => (k === 'super.today.waitsBehind' ? 'Waits behind: {title}' : k);
    const { jobs, opens } = phoneRunning(wire, [], t);
    expect(jobs.map((j) => [j.title, j.step?.line])).toEqual([['And a filter', 'Waits behind: Add Show more'], ['Add Show more', undefined], ['Fix the login copy', 'super.today.inQueue']]);
    expect([...opens]).toEqual([KID]);
    expect(agendaWaiting(wire, 'Super')).toBe(0);
    // An older Mac sends no list: the live list's jobs stand in.
    const { running: _r, ...old } = wire;
    expect(phoneRunning(old, [{ conversationId: 'k', title: 'K', state: 'working', startedAt: 1 }], t).jobs.map((j) => j.title)).toEqual(['K']);
  });
});
