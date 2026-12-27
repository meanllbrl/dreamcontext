/**
 * A child waiting on the OWNER is never "done", and a child whose background job still runs is
 * never "done" either (task a-super-child-waiting-on-the-owner-or-still-running-is-never-shown-done;
 * Tilki field 2026-10-22: a `gcloud auth login` run card sat under a DONE row with "Waiting on you
 * 0" while a 10-minute exploration script had already flipped the row to done).
 *
 *  - owner-wait.ts reads the owner-only cards (run, secret, checklist) from the child's own text
 *    (cards only: the owner's call, 2026-10-22; prose is not guessed at), and recognises his answer
 *    in the chat's REAL receipt formats (the builders are imported, so a format change breaks
 *    this file, not the field); his own words answer too, the Super's steers never do;
 *  - the registry holds the waits from the frame they arrive in, and its own channel says so;
 *  - the inbox writes an `owner` item at once (no turn end, no sweep), the row rests `waiting`
 *    (no settle window, no `done` item, ever), the Super hears `event=owner` with the line that
 *    tells it to tell him, the item stays his after that turn, and his answer clears it;
 *  - background work (owner 2026-12-03): a turn that ends with its last reply is done even over
 *    open shells, and the done says how many (`background=N`); a stopped, silent or server shell
 *    never counts; only work that already ENDED buys a wait (its owed turn, BACKGROUND_WAKE_MS).
 *
 * Through the REAL registry and inbox, on a fake clock.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-owner-wait-home-`);
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noteHeavyStep,
  BACKGROUND_SILENT_MS, _resetChatRegistry, dropOwnerWait, getChat, onOwnerWaitChange, openBackground, parkBackgroundCount, persistentBackground, registerChat, type ChatHandle,
} from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, sanitizeSuperState } from '../../src/lib/super/store.js';
import { DONE_SETTLE_MS, STALE_SWEEP_MS, emptySuperState, type SuperState } from '../../src/lib/super/types.js';
import {
  BACKGROUND_DONE_LINE, BACKGROUND_WAKE_MS, CUT_LINE, STEP_LEFT_LINE, PARKED_LINE, PARKED_STEP_LINE, backgroundBusy, openShellCount, OWNER_WAIT_LINE, noteChatStarted, noteChildEnding, setCutChildResumer, _resetSuperInbox, _superInboxDrained, attachSuperInbox,
  noteChildParking, reconcileRows, startSuperInbox, superQueueHead, superTurnEnded, syncOwnerDraft, writeSuper, type SuperEventFrame, type SuperInbox,
} from '../../src/lib/super/inbox.js';
import { _resetSuperSends, answeredBy, noteSuperSend, ownerCardsIn, refusalWait, refusalWaitId, stalledWait } from '../../src/lib/super/owner-wait.js';
import { resetWindowControl } from '../../src/lib/window-control.js';
import { superBriefing } from '../../src/server/chat-modes.js';
import { ToWire } from '../../src/lib/t3-bridge/to-wire.js';
import { BACKGROUND_CUT_TEXT, STEP_LEFT_TEXT, readOutbox } from '../../src/lib/super/outbox.js';
import { buildRunReport } from '../../dashboard/src/components/sleepy/chat/runReport.js';
import { buildSubmitMarkdown } from '../../dashboard/src/lib/checklistMarkdown.js';
import { secretReceipt } from '../../src/lib/env-secrets.js';
import { needsOwner, ownerQueueCount, queueHead, superNotepad } from '../../dashboard/src/components/sleepy/super/superHandover.js';

// Every test starts with an EMPTY machine store under this file's own HOME (the receipts, the
// closed-card files, the outbox, the parked tabs): nothing a test leaves on disk reaches the next,
// so the file passes whole and in any order.
beforeEach(() => { rmSync(join(process.env.HOME!, '.dreamcontext'), { recursive: true, force: true }); });

const SUPER = 'sup-1';
let dir: string;
let root: string;

const fence = (o: Record<string, unknown>) => `\`\`\`dream-view\n${JSON.stringify(o)}\n\`\`\``;
const RUN = { type: 'run', id: 'gcloud-login', command: 'gcloud auth login owner@example.com', why: 'it opens a browser and waits for your Google sign-in' };
const SECRET = { type: 'secret', id: 'or-key', title: 'Project AI key', file: '.env', fields: [{ key: 'API_KEY', label: 'Key' }] };
const CHECKLIST = { type: 'checklist', id: 'asc', title: 'App Store Connect key', items: [{ id: '1', text: 'Open Users and Access' }] };
const say = (h: ChatHandle, text: string) => h.observe({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const reg = (sid: string, mode = 'basic'): ChatHandle => registerChat({ sessionId: sid, conversationId: null, vault: 'acme', mode });
const roster = (h: ChatHandle, tasks: Array<{ type?: string; desc: string }>) => h.observe({
  type: 'system', subtype: 'background_tasks_changed',
  tasks: tasks.map((t, i) => ({ task_id: `bg${i}`, task_type: t.type ?? 'local_bash', description: t.desc })),
});
/** The field command (2026-11-22, child 635cf43c): no description, so the roster carries it bare. */
const FIELD_SOL_PANEL = 'for i in 1 2 3 4 5 6 7 8 9 10 11 12; do WB_SOL_OUT=/tmp/wb-sol-panel dreamcontext builder heavy --tail 80 -- node scripts/verify/wb-sol-panel.mjs > tmp/develop/wb-sol/look3.txt 2>&1; rc=$?; [ $rc -ne 75 ] && break; done; echo exit=$rc >> tmp/develop/wb-sol/look3.txt';
const runReport = (command = RUN.command) => buildRunReport(command, { code: 0, tail: 'You are now logged in.', seconds: 21 }, { includeOutput: true });

async function drain(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
    await _superInboxDrained();
  }
}
async function advance(ms: number, step = 5_000): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, left));
    await drain();
  }
}

async function boot(children: string[]) {
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  const kids = Object.fromEntries(children.map((sid) => [sid, { sessionId: sid, brief: `brief of ${sid}`, adopted: false, startedAt: 1, row: 'working' }]));
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER, enabled: true, children: kids }));
  const sup = reg(SUPER, 'super');
  sup.userSent('');
  sup.observe({ type: 'result' });
  const hs = children.map((sid) => { const h = reg(sid); h.userSent('go'); return h; });
  await startSuperInbox([root]);
  const delivered: Array<{ text: string; event: SuperEventFrame }> = [];
  const inbox: SuperInbox = {
    id: `inbox-${Math.random()}`, sessionId: SUPER, attached: () => true, idle: () => true,
    deliver: async (text, event) => { delivered.push({ text, event }); return true; },
  };
  attachSuperInbox(inbox);
  await drain();
  return { sup, hs, delivered };
}

const state = () => readSuperState(root);
const ofKind = async (kind: string, sid?: string) => (await state()).queue.filter((q) => q.kind === kind && (!sid || q.sessionId === sid));

// ─── Pure reading ────────────────────────────────────────────────────────────────

describe('owner-wait: what a child leaves for the owner, and his answer', () => {
  it('reads run, secret and checklist cards from a reply (whole fences only, malformed ones skipped)', () => {
    const text = `PR merged.\n\n${fence(RUN)}\n\n${fence(SECRET)}\n${fence(CHECKLIST)}\n${fence({ type: 'pin', id: 'dev', facts: [] })}`;
    expect(ownerCardsIn(text)).toEqual([
      { kind: 'run', id: 'gcloud-login', line: RUN.why, key: RUN.command },
      { kind: 'secret', id: 'or-key', line: 'Project AI key', key: 'Project AI key' },
      { kind: 'checklist', id: 'asc', line: 'App Store Connect key', key: 'App Store Connect key' },
    ]);
    expect(ownerCardsIn('```dream-view\n{"type":"run","id":"x","command":"ls"')).toEqual([]); // still streaming
    expect(ownerCardsIn(fence({ type: 'run', id: 'bad id!', command: 'ls' }))).toEqual([]);
    expect(ownerCardsIn(fence({ type: 'run', id: 'two', command: 'a\nb' }))).toEqual([]);
    expect(ownerCardsIn(fence({ type: 'secret', id: 'nt' }))).toEqual([]);
    // A run card with no `why` says what it runs.
    expect(ownerCardsIn(fence({ type: 'run', id: 'r', command: 'firebase login' }))[0].line).toBe('run firebase login');
  });

  it('recognises his answer in the chat\'s REAL receipt formats; his own words answer every wait', () => {
    const run = ownerCardsIn(fence(RUN));
    const secret = ownerCardsIn(fence(SECRET));
    const checklist = ownerCardsIn(fence(CHECKLIST));
    expect(answeredBy(runReport(), run)).toEqual(run);
    expect(answeredBy(secretReceipt({ file: '.env', written: [{ key: 'API_KEY', action: 'added', chars: 40, fingerprint: 'abcd1234' }] } as never, 'Project AI key'), secret)).toEqual(secret);
    const spec = { type: 'checklist' as const, id: 'asc', title: 'App Store Connect key', items: [{ id: '1', text: 'Open Users and Access' }] };
    expect(answeredBy(buildSubmitMarkdown(spec, { checked: { 1: true }, notes: {}, files: {} } as never, {}), checklist)).toEqual(checklist);
    // His own words to the child answer every wait (he did it his own way). The Super's steers
    // never reach here: the registry drops the server's noted sends first (registry tests below).
    expect(answeredBy('I signed in from my terminal, go on.', [...run, ...secret])).toEqual([...run, ...secret]);
    // Two run cards open: only the one whose command ran clears.
    const two = ownerCardsIn(`${fence(RUN)}\n${fence({ type: 'run', id: 'fb', command: 'firebase login' })}`);
    expect(answeredBy(runReport('firebase login'), two).map((w) => w.id)).toEqual(['fb']);
  });

  it('a background roster entry: a dev server or a follow is persistent; a script, an agent and a Monitor are jobs', () => {
    expect(persistentBackground({ task_type: 'local_bash', description: 'Start the dev server' })).toBe(true);
    expect(persistentBackground({ task_type: 'local_bash', description: 'npm run dev on port 5173' })).toBe(true);
    expect(persistentBackground({ task_type: 'local_bash', description: 'Start API server' })).toBe(true);
    expect(persistentBackground({ task_type: 'local_bash', description: 'python3 -m http.server 8000' })).toBe(true);
    expect(persistentBackground({ task_type: 'local_bash', description: 'tail -f logs/app.log' })).toBe(true);
    expect(persistentBackground({ task_type: 'local_bash', description: 'npx vitest --watch' })).toBe(true);
    expect(persistentBackground({ task_type: 'local_tool', description: 'watch deploys', persistent: true })).toBe(true);
    expect(persistentBackground({ task_type: 'local_bash', description: 'Run live exploration script' })).toBe(false);
    expect(persistentBackground({ task_type: 'local_bash', description: 'Run server tests' })).toBe(false);
    expect(persistentBackground({ task_type: 'local_agent', description: 'Start the dev server review' })).toBe(false);
    // Field 2026-11-22/23: a Monitor the child waits on, and a bare command whose flag says `--tail`.
    expect(persistentBackground({ task_type: 'monitor', description: 'wb-sol-panel browser check run 2' })).toBe(false);
    expect(persistentBackground({ task_type: 'monitor', description: 'eco round 2: finished runs, errors, guard stops' })).toBe(false);
    expect(persistentBackground({ task_type: 'local_bash', description: FIELD_SOL_PANEL })).toBe(false);
  });

  it('a roster entry\'s command counts by the program it runs, never by a word in a path or flag', () => {
    const job = (command: string) => persistentBackground({ task_type: 'local_bash', description: 'Restart the local thing', command });
    expect(job('cd _dream_context/tmp/super && python3 -m http.server 5188 --bind 127.0.0.1')).toBe(true);
    expect(job('PORT=5173 npm run dev')).toBe(true);
    expect(job('npx vite --port 5173')).toBe(true);
    expect(job('nohup npx http-server dist -p 8080')).toBe(true);
    expect(job('tail -f logs/app.log | grep --line-buffered ERROR')).toBe(true);
    // Field 2026-11-29 review: a server word inside a path or flag is a job.
    expect(job('npx vitest run tests/unit/share-tunnel.test.ts')).toBe(false);
    expect(job('node scripts/verify/fixtures/fake-desktop-server.mjs')).toBe(false);
    expect(job('npx vitest --watch=false tests/unit')).toBe(false);
    expect(job('npx vite build')).toBe(false);
    // A one-shot script whose name only starts like a server's is a job (round-2 review).
    expect(job('npm run dev:migrate')).toBe(false);
    expect(job('yarn start-test')).toBe(false);
    expect(job('npm run dev && echo up')).toBe(true);
    expect(job(FIELD_SOL_PANEL)).toBe(false);
  });

  it('an mcp card is an owner wait; its own report clears only it, never a run or secret wait (task mcp-management)', async () => {
    const { mcpReport } = await import('../../dashboard/src/components/sleepy/chat/mcpRows.js');
    const MCP = { type: 'mcp', id: 'report-sources', why: 'PostHog numbers for the weekly report', servers: ['posthog', 'claude.ai Gmail'] };
    const cards = ownerCardsIn(`${fence(MCP)}\n${fence(RUN)}\n${fence(SECRET)}\n${fence({ type: 'mcp', id: 'other', servers: ['linear'] })}`);
    expect(cards[0]).toEqual({ kind: 'mcp', id: 'report-sources', line: MCP.why, key: 'posthog, claude.ai Gmail' });
    expect(cards[3]).toEqual({ kind: 'mcp', id: 'other', line: 'Connect: linear', key: 'linear' });
    // The card's REAL report formats (mcpRows.ts), connected and skipped.
    expect(answeredBy(mcpReport('connected', MCP.servers), cards).map((w) => w.id)).toEqual(['report-sources']);
    expect(answeredBy(mcpReport('skipped', ['linear'], []), cards).map((w) => w.id)).toEqual(['other']);
    // Malformed: no servers, or more than 8.
    expect(ownerCardsIn(fence({ type: 'mcp', id: 'x', servers: [] }))).toEqual([]);
    expect(ownerCardsIn(fence({ type: 'mcp', id: 'x', servers: Array.from({ length: 9 }, (_, i) => `s${i}`) }))).toEqual([]);
  });

  it('the record keeps an owner item only with a well-formed wait', () => {
    const s = sanitizeSuperState({
      ...emptySuperState(), session: SUPER, enabled: true,
      children: { c1: { sessionId: 'c1', brief: '', adopted: false, startedAt: 1, row: 'waiting' } },
      queue: [
        { id: 'q-ok', sessionId: 'c1', kind: 'owner', state: 'pending', createdAt: 1, wait: { kind: 'run', id: 'gcloud-login' }, ownerText: 'sign in' },
        { id: 'q-nowait', sessionId: 'c1', kind: 'owner', state: 'pending', createdAt: 1 },
        { id: 'q-badkind', sessionId: 'c1', kind: 'owner', state: 'pending', createdAt: 1, wait: { kind: 'shell', id: 'x' } },
        { id: 'q-mcp', sessionId: 'c1', kind: 'owner', state: 'pending', createdAt: 1, wait: { kind: 'mcp', id: 'report-sources', key: 'posthog' }, ownerText: 'connect' },
      ],
    });
    expect(s.queue.map((q) => q.id)).toEqual(['q-ok', 'q-mcp']);
    expect(s.queue[0].wait).toEqual({ kind: 'run', id: 'gcloud-login' });
    expect(s.children.c1.row).toBe('waiting');
  });
});

// ─── The registry ────────────────────────────────────────────────────────────────

describe('the registry holds the waits from the frame they arrive in', () => {
  beforeEach(() => { _resetChatRegistry(); _resetSuperSends(); });

  it('a run card mid-turn is a wait at once, on its own channel; his run report clears it', () => {
    const seen: number[] = [];
    onOwnerWaitChange((e) => seen.push(e.ownerWaits?.length ?? 0));
    const h = reg('c1');
    h.userSent('go');
    say(h, `PR merged. Reading the rollout needs your sign-in.\n\n${fence(RUN)}`);
    expect(getChat('c1')?.ownerWaits).toEqual([{ kind: 'run', id: 'gcloud-login', line: RUN.why, key: RUN.command }]);
    expect(seen).toEqual([1]);
    expect(getChat('c1')?.status).toBe('working');
    h.observe({ type: 'result' });
    // The Super steers the child (the server notes its send): the card stays open.
    noteSuperSend('c1', 'Wait for the owner.');
    h.userSent('Wait for the owner.');
    expect(getChat('c1')?.ownerWaits).toHaveLength(1);
    h.observe({ type: 'result' });
    h.userSent(runReport());
    expect(getChat('c1')?.ownerWaits).toBeUndefined();
    expect(seen).toEqual([1, 0]);
  });

  it('he did it his own way: any message HE writes to the child answers its card', () => {
    const h = reg('c3');
    h.userSent('go');
    say(h, fence(RUN));
    h.observe({ type: 'result' });
    h.userSent('I signed in from my own terminal, go on.');
    expect(getChat('c3')?.ownerWaits).toBeUndefined();
    expect(getChat('c3')?.ownerAnswered).toEqual(['run:gcloud-login']);
    // The same card posted again is a new ask.
    say(h, fence(RUN));
    expect(getChat('c3')?.ownerWaits).toHaveLength(1);
    expect(getChat('c3')?.ownerAnswered).toEqual([]);
  });

  it('counts the roster\'s jobs apart from its servers', () => {
    const h = reg('c4');
    h.userSent('go');
    roster(h, [{ desc: 'Start dev server' }, { desc: 'Run live exploration script' }]);
    expect(getChat('c4')?.backgroundTasks).toBe(2);
    expect(getChat('c4')?.backgroundJobs).toBe(1);
    roster(h, [{ desc: 'Start dev server' }]);
    expect(getChat('c4')?.backgroundJobs).toBeUndefined();
  });

  it('after a restart the record\'s open wait is held again, never closed by its absence; his receipt still clears it', () => {
    const h = reg('c5');
    // The Super resumed it (its own send): nothing of his yet.
    noteSuperSend('c5', 'go on');
    h.userSent('go on');
    h.observe({ type: 'result' });
    const s: SuperState = {
      ...emptySuperState(), session: SUPER, enabled: true,
      children: { c5: { sessionId: 'c5', brief: '', adopted: false, startedAt: 1, row: 'waiting' } },
      queue: [{ id: 'q-1', sessionId: 'c5', kind: 'owner', state: 'escalated', createdAt: 1, wait: { kind: 'run', id: 'gcloud-login', key: RUN.command }, ownerText: RUN.why }],
    };
    // The fresh process holds no wait: the item stays open and the registry adopts it.
    syncOwnerDraft(s, 'c5', getChat('c5'), Date.now());
    expect(s.queue[0].state).toBe('escalated');
    expect(s.children.c5.row).toBe('waiting');
    expect(getChat('c5')?.ownerWaits).toEqual([{ kind: 'run', id: 'gcloud-login', line: RUN.why, key: RUN.command }]);
    h.userSent(runReport());
    syncOwnerDraft(s, 'c5', getChat('c5'), Date.now());
    expect(s.queue[0].state).toBe('done');
  });

  it('after a respawn his run report can come FIRST, before the record is read: the item closes, it is not re-held', () => {
    const h = reg('c7');
    h.userSent(runReport());
    h.observe({ type: 'result' });
    const s: SuperState = {
      ...emptySuperState(), session: SUPER, enabled: true,
      children: { c7: { sessionId: 'c7', brief: '', adopted: false, startedAt: 1, row: 'waiting' } },
      queue: [{ id: 'q-7', sessionId: 'c7', kind: 'owner', state: 'escalated', createdAt: 1, wait: { kind: 'run', id: 'gcloud-login', key: RUN.command }, ownerText: RUN.why }],
    };
    syncOwnerDraft(s, 'c7', getChat('c7'), Date.now());
    expect(s.queue[0].state).toBe('done');
    expect(getChat('c7')?.ownerWaits).toBeUndefined();
  });

  it('after a respawn with two run cards open, his report answers only the one whose command ran (review round 3)', () => {
    const h = reg('c9');
    const ADC = 'gcloud auth application-default login';
    h.userSent(runReport());
    h.observe({ type: 'result' });
    const s: SuperState = {
      ...emptySuperState(), session: SUPER, enabled: true,
      children: { c9: { sessionId: 'c9', brief: '', adopted: false, startedAt: 1, row: 'waiting' } },
      queue: [
        { id: 'q-a', sessionId: 'c9', kind: 'owner', state: 'escalated', createdAt: 1, wait: { kind: 'run', id: 'gcloud-login', key: RUN.command }, ownerText: RUN.why },
        { id: 'q-b', sessionId: 'c9', kind: 'owner', state: 'escalated', createdAt: 1, wait: { kind: 'run', id: 'adc-login', key: ADC }, ownerText: 'application default login' },
      ],
    };
    syncOwnerDraft(s, 'c9', getChat('c9'), Date.now());
    expect(s.queue.map((q) => `${q.id}:${q.state}`)).toEqual(['q-a:done', 'q-b:escalated']);
    expect(getChat('c9')?.ownerWaits?.map((w) => w.id)).toEqual(['adc-login']);
    expect(s.children.c9.row).toBe('waiting');
  });

  it('his words from before a wait was asked do not answer it', () => {
    const h = reg('c10');
    h.userSent('hi, go ahead');
    h.observe({ type: 'result' });
    const s: SuperState = {
      ...emptySuperState(), session: SUPER, enabled: true,
      children: { c10: { sessionId: 'c10', brief: '', adopted: false, startedAt: 1, row: 'waiting' } },
      queue: [{ id: 'q-10', sessionId: 'c10', kind: 'owner', state: 'escalated', createdAt: Date.now() + 60_000, wait: { kind: 'run', id: 'gcloud-login', key: RUN.command }, ownerText: RUN.why }],
    };
    syncOwnerDraft(s, 'c10', getChat('c10'), Date.now());
    expect(s.queue[0].state).toBe('escalated');
  });

  it('the Super closing an owner item (he did it another way) answers its wait: it never comes back', () => {
    const h = reg('c6');
    h.userSent('go');
    say(h, fence(RUN));
    h.observe({ type: 'result' });
    const s: SuperState = {
      ...emptySuperState(), session: SUPER, enabled: true,
      children: { c6: { sessionId: 'c6', brief: '', adopted: false, startedAt: 1, row: 'working' } },
      queue: [],
    };
    syncOwnerDraft(s, 'c6', getChat('c6'), Date.now());
    expect(s.queue.filter((q) => q.kind === 'owner')).toHaveLength(1);
    // `super queue done <item>`: the route drops the wait, then marks the item done.
    dropOwnerWait('c6', 'run', 'gcloud-login');
    s.queue[0].state = 'done';
    syncOwnerDraft(s, 'c6', getChat('c6'), Date.now());
    expect(s.queue.filter((q) => q.kind === 'owner' && q.state !== 'done')).toHaveLength(0);
    expect(getChat('c6')?.ownerWaits).toBeUndefined();
  });
});

// ─── The inbox: queue, row, event, clear ─────────────────────────────────────────

describe('a child waiting on the owner is never done', { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: Date.now() });
    dir = mkdtempSync(join(tmpdir(), 'super-owner-wait-'));
    _resetChatRegistry();
    resetSuperIndex();
    _resetSuperInbox();
    resetWindowControl();
  });
  afterEach(async () => {
    await drain().catch(() => undefined);
    vi.useRealTimers();
    _resetSuperInbox();
    rmSync(dir, { recursive: true, force: true });
  });

  it('the card enters the owner queue the moment it streams, the Super hears event=owner, the row rests waiting; his run clears it and the job finishes normally', async () => {
    const { hs, delivered } = await boot(['c1']);
    const h = hs[0];
    say(h, `PR merged. Reading the rollout needs your Google sign-in.\n\n${fence(RUN)}`);
    await drain();
    // At once: mid-turn, before any turn end or sweep.
    const [item] = await ofKind('owner', 'c1');
    expect(item).toMatchObject({ kind: 'owner', wait: { kind: 'run', id: 'gcloud-login' }, ownerText: RUN.why });
    let s = await state();
    expect(superQueueHead(s)?.id).toBe(item.id);
    // The window's one queue (agenda Waiting on you, the bar, the header dot) holds it.
    expect(needsOwner(item)).toBe(true);
    expect(queueHead(s)?.id).toBe(item.id);
    expect(ownerQueueCount(s)).toBe(1);
    const look = { live: () => 'ready', titleFor: (sid: string) => `job ${sid}`, superTitle: 'Claude' };
    const agenda = superNotepad(s, look);
    expect(agenda.waiting).toEqual([expect.objectContaining({ sid: 'c1', chip: 'needsYou', line: RUN.why })]);
    expect(agenda.done).toEqual([]);
    expect(agenda.now).toEqual([]);
    // The Super's event says it waits on the owner, and tells it to tell him.
    expect(delivered).toHaveLength(1);
    expect(delivered[0].text).toMatch(/child=c1 event=owner wait=run/);
    expect(delivered[0].text).toContain(OWNER_WAIT_LINE);
    expect(delivered[0].text).not.toMatch(/event=done/);
    // What he must do is told, not folded: that turn renders in full in his chat.
    expect((await state()).ownerBatches).toContain(delivered[0].event.batch);
    // That event turn ends: the item stays his.
    superTurnEnded(SUPER);
    await drain();
    expect((await ofKind('owner', 'c1'))[0].state).toBe('escalated');
    // The child's turn ends: waiting at once, no settle window, and never a done, however long.
    h.observe({ type: 'result' });
    await drain();
    s = await state();
    expect(s.children.c1.row).toBe('waiting');
    expect(s.children.c1.settling).toBeUndefined();
    await advance(DONE_SETTLE_MS + 3 * STALE_SWEEP_MS, 10_000);
    expect(await ofKind('done', 'c1')).toHaveLength(0);
    expect((await state()).children.c1.row).toBe('waiting');
    expect(delivered).toHaveLength(1);
    // He presses Run: the card posts its report into the child; the item clears by itself and the child goes on.
    h.userSent(runReport());
    await drain();
    expect((await ofKind('owner', 'c1'))[0].state).toBe('done');
    expect((await state()).children.c1.row).toBe('working');
    expect(ownerQueueCount(await state())).toBe(0);
    say(h, 'Rollout at 100 %.');
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    expect(await ofKind('done', 'c1')).toHaveLength(1);
    expect((await state()).children.c1.row).toBe('done');
  });

  it('a secret card and a checklist each wait until their own receipt', async () => {
    const { hs } = await boot(['c1']);
    const h = hs[0];
    say(h, `Two things only you can do.\n\n${fence(SECRET)}\n${fence(CHECKLIST)}`);
    h.observe({ type: 'result' });
    await drain();
    expect((await ofKind('owner', 'c1')).map((q) => q.wait?.kind)).toEqual(['secret', 'checklist']);
    h.userSent(secretReceipt({ file: '.env', written: [{ key: 'API_KEY', action: 'added', chars: 40, fingerprint: 'abcd1234' }] } as never, 'Project AI key'));
    await drain();
    expect((await ofKind('owner', 'c1')).filter((q) => q.state !== 'done').map((q) => q.wait?.kind)).toEqual(['checklist']);
  });

  // sahip-karti-yerinde K2: a CARD wait outlives the process. Only the owner, or the Super ending
  // the job, closes it (it was closed by any exit before, and a parked child lost its card).
  it('a child PARKED with a card open keeps its item open; the Super hears one `parked`, never `gone`', async () => {
    const { hs, delivered } = await boot(['c1']);
    say(hs[0], fence(RUN));
    hs[0].observe({ type: 'result' });
    await drain();
    noteChildParking('c1');
    hs[0].exited();
    await advance(60_000);
    expect((await ofKind('owner', 'c1')).filter((q) => q.state !== 'done')).toHaveLength(1);
    expect(await ofKind('parked', 'c1')).toHaveLength(1);
    expect(await ofKind('gone', 'c1')).toHaveLength(0);
    expect((await state()).children.c1.row).toBe('waiting');
    expect(delivered.map((d) => d.text).join('\n')).toMatch(/child=c1 event=parked wait=run/);
    expect(delivered.map((d) => d.text).join('\n')).not.toMatch(/event=gone/);
  });

  it('review: PARKED with a card open AND a heavy step: the event names the step and asks for a resume, the child is told', async () => {
    const { hs, delivered } = await boot(['c1']);
    say(hs[0], fence(RUN));
    hs[0].observe({ type: 'result' });
    await drain();
    noteChildParking('c1', { reason: 'memory-critical', step: { id: 'hmy0o578bkiepae', what: 'npm run install:cut' } });
    hs[0].exited();
    await advance(60_000);
    expect((await ofKind('owner', 'c1')).filter((q) => q.state !== 'done')).toHaveLength(1);
    expect(await ofKind('gone', 'c1')).toHaveLength(0);
    const text = delivered.map((d) => d.text).join('\n');
    expect(text).toMatch(/child=c1 event=parked wait=run stopped=low-memory heavy=hmy0o578bkiepae/);
    expect(text).toContain('Its heavy step: npm run install:cut');
    expect(text).toContain(PARKED_STEP_LINE);
    expect(text).not.toContain(PARKED_LINE);
    expect((await readOutbox(root)).some((i) => i.child === 'c1' && i.text === STEP_LEFT_TEXT)).toBe(true);
  });

  // Owner 15 Nov (kart-alta-yapisma-2): a gone child's ▶ Run stood live in Waiting on you after
  // the work was done in another session. A REAL exit leaves nobody to take the result: the card
  // is withdrawn (its record closes `dropped`) and nothing counts it; only a park keeps it (K2).
  it('a child that really exits (no park) says `gone`, and its card is withdrawn: nothing waits on the owner', async () => {
    const { hs, delivered } = await boot(['c1']);
    say(hs[0], fence(RUN));
    hs[0].observe({ type: 'result' });
    await drain();
    expect((await ofKind('owner', 'c1')).filter((q) => q.state !== 'done')).toHaveLength(1);
    hs[0].exited();
    await advance(60_000);
    expect((await ofKind('owner', 'c1')).filter((q) => q.state !== 'done')).toHaveLength(0);
    expect(ownerQueueCount(await state())).toBe(0);
    expect(await ofKind('gone', 'c1')).toHaveLength(1);
    expect((await state()).children.c1.row).toBe('gone');
    expect(getChat('c1')?.ownerWaits ?? []).toHaveLength(0);
    expect(delivered.map((d) => d.text).join('\n')).toMatch(/child=c1 event=gone/);
  });

  it('a child the Super ENDS closes its card item (the end is the one closer besides the owner)', async () => {
    const { hs } = await boot(['c1']);
    say(hs[0], fence(RUN));
    hs[0].observe({ type: 'result' });
    await drain();
    hs[0].exited();
    await advance(60_000);
    await writeSuper(root, (s) => { s.children.c1.endedAt = Date.now(); });
    await reconcileRows(root);
    await drain();
    expect((await ofKind('owner', 'c1')).every((q) => q.state === 'done')).toBe(true);
  });

  it('the Super\'s briefing tells it to surface an owner wait at once', () => {
    const b = superBriefing();
    expect(b).toContain('`event=owner`');
    expect(b).toContain('Tell him\n  at once');
  });
});

describe('a child whose turn ended with shells still open is done, and says so (owner 2026-12-03)', { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: Date.now() });
    dir = mkdtempSync(join(tmpdir(), 'super-owner-wait-'));
    _resetChatRegistry();
    resetSuperIndex();
    _resetSuperInbox();
    resetWindowControl();
  });
  afterEach(async () => {
    await drain().catch(() => undefined);
    vi.useRealTimers();
    _resetSuperInbox();
    rmSync(dir, { recursive: true, force: true });
  });

  const doneTexts = (delivered: Array<{ text: string }>, sid = 'c1') => delivered.map((d) => d.text).filter((t) => new RegExp(`child=${sid}[^\\n]*event=done`).test(t));

  // Field 2026-12-03 (Tilki e387893b): the child wrote its last report at 18:58 UTC over a
  // `tail -f` Monitor it had left open; `super state` read `background` for good, no done came.
  it('the field case: its last reply over an open Monitor is done at the short window, with background=1 and the shell named', async () => {
    const { hs, delivered } = await boot(['c1']);
    hs[0].observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tm1', name: 'Monitor', input: { description: 'token pass (FAIL + DONE)', timeout_ms: 1800000, command: 'tail -n 0 -f /tmp/cds/tokall.log | grep -E --line-buffered "^FAIL|DONE"' } }] } });
    hs[0].observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bb4ww89wu', task_type: 'monitor', description: 'token pass (FAIL + DONE)' }] });
    hs[0].observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tm1', content: 'Monitor started (task bb4ww89wu, expires in 30m unless the source ends first).' }] } });
    say(hs[0], 'Takvim tahtası sadeleşti; rapor yukarıda.');
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(await ofKind('done', 'c1')).toHaveLength(1);
    // Told at once; its row works until that shell closes (owner 2026-12-26).
    expect((await state()).children.c1.row).toBe('working');
    const told = doneTexts(delivered);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/child=c1[^\n]*event=done[^\n]*background=1/);
    expect(told[0]).toContain('Still open in the background: 1 shell: tail -n 0 -f /tmp/cds/tokall.log');
    expect(told[0]).toContain(BACKGROUND_DONE_LINE);
    roster(hs[0], []);
    await advance(BACKGROUND_WAKE_MS + 2 * STALE_SWEEP_MS, 5_000);
    expect((await state()).children.c1.row).toBe('done');
    expect(doneTexts(delivered)).toHaveLength(1);
  });

  it('a job still running buys no wait: done goes, and the turn it wakes later is a second done (nothing lost)', async () => {
    const { hs, delivered } = await boot(['c1']);
    roster(hs[0], [{ desc: 'dreamcontext builder test (moved to background)' }]);
    say(hs[0], 'Testler arka planda koşuyor, sonucu gelince bakacağım.');
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(await ofKind('done', 'c1')).toHaveLength(1);
    expect(doneTexts(delivered)[0]).toMatch(/event=done[^\n]*background=1/);
    // The job ends 5 minutes later; the CLI's notification turn shows and ends.
    await advance(5 * 60_000, 30_000);
    roster(hs[0], []);
    hs[0].observe({ type: 'stream_event', event: { type: 'message_start' } });
    await drain();
    expect((await state()).children.c1.row).toBe('working');
    say(hs[0], 'Testler yeşil, commit ettim.');
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(await ofKind('done', 'c1')).toHaveLength(2);
    const told = doneTexts(delivered);
    expect(told).toHaveLength(2);
    expect(told[1]).not.toMatch(/background=/);
    expect(told[1]).toContain('Testler yeşil');
  });

  // The distinction the old rule served (field 2026-11-08, f1d6800c / 2cdfc88d): work that already
  // ENDED owes a notification turn that shows only 14-21 s later. That one is waited for, never more
  // than BACKGROUND_WAKE_MS: its result is in, and its turn is on the way.
  it('work that ended just before the turn end: the owed turn is waited for, and its end is the done', async () => {
    const { hs, delivered } = await boot(['c1']);
    roster(hs[0], [{ desc: 'Run the unit tests' }, { desc: 'Run the build' }]);
    roster(hs[0], [{ desc: 'Run the unit tests' }]); // one ended mid-turn: its notification is owed
    say(hs[0], 'Build bitti, testler sürüyor.');
    hs[0].observe({ type: 'result' });
    await advance(15_000, 1_000);
    await reconcileRows(root);
    expect(await ofKind('done', 'c1')).toHaveLength(0);
    hs[0].observe({ type: 'stream_event', event: { type: 'message_start' } });
    say(hs[0], 'Build yeşil.');
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(await ofKind('done', 'c1')).toHaveLength(1);
    expect(doneTexts(delivered)[0]).toContain('Build yeşil');
  });

  it('...and no turn follows: done once BACKGROUND_WAKE_MS passes, never held longer', async () => {
    const { hs } = await boot(['c1']);
    roster(hs[0], [{ desc: 'Run live exploration script' }, { desc: 'Run the build' }]);
    roster(hs[0], [{ desc: 'Run live exploration script' }]);
    hs[0].observe({ type: 'result' });
    await advance(BACKGROUND_WAKE_MS - 10_000, 5_000);
    expect(await ofKind('done', 'c1')).toHaveLength(0);
    await advance(STALE_SWEEP_MS + 5_000, 5_000);
    expect(await ofKind('done', 'c1')).toHaveLength(1);
  });

  it('the registry: a roster that shrinks owes a turn, one that grows does not, a turn start pays it, a shrink during a turn still owes', () => {
    const h = reg('w1');
    h.userSent('go');
    roster(h, [{ desc: 'Run tests' }]);
    expect(getChat('w1')?.wakeOwedAt).toBeUndefined();
    h.observe({ type: 'result' });
    roster(h, []);
    expect(getChat('w1')?.wakeOwedAt).toBeDefined();
    h.observe({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Okuyorum.' }] } });
    expect(getChat('w1')?.wakeOwedAt).toBeUndefined();
    roster(h, [{ desc: 'Run tests' }, { desc: 'Run build' }]);
    roster(h, [{ desc: 'Run tests' }]); // one ended mid-turn: its notification may still come after
    h.observe({ type: 'result' });
    expect(getChat('w1')?.wakeOwedAt).toBeDefined();
  });

  it('the registry: a shell the child stopped itself owes no turn and is no background work', () => {
    const h = reg('w2');
    h.userSent('go');
    h.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tb1', name: 'Bash', input: { command: 'bash /tmp/cds/pass2.sh', run_in_background: true } }] } });
    h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'byvsr119g', task_type: 'local_bash', description: 'Run final pass' }] });
    h.observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tb1', content: 'Command running in background with ID: byvsr119g. Output is being written to: /tmp/none/byvsr119g.output' }] } });
    expect(getChat('w2')?.backgroundShells?.[0]).toMatchObject({ id: 'byvsr119g', command: 'bash /tmp/cds/pass2.sh', output: '/tmp/none/byvsr119g.output' });
    h.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'ts1', name: 'TaskStop', input: { task_id: 'byvsr119g' } }] } });
    h.observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'ts1', content: '{"message":"Successfully stopped task: byvsr119g (bash /tmp/cds/pass2.sh)","task_id":"byvsr119g"}' }] } });
    // The roster may still list it (the field: it did): it counts no more.
    const e = getChat('w2')!;
    expect(e.backgroundShells?.[0].stopped).toBe(true);
    expect(openBackground(e)).toEqual([]);
    expect(e.backgroundJobs).toBeUndefined();
    roster(h, []);
    expect(getChat('w2')?.wakeOwedAt).toBeUndefined();
  });

  it('the registry: a shell the server had stopped owes no turn; one past its time limit still does', () => {
    const h = reg('w3');
    h.userSent('go');
    const tasks = [{ task_id: 'b1', task_type: 'local_bash', description: 'Start server' }, { task_id: 'b2', task_type: 'local_bash', description: 'Run tests' }];
    h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks });
    h.observe({ type: 'result' });
    h.stopAsked('b1');
    h.observe({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'stopped' });
    h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: tasks.slice(1) });
    expect(getChat('w3')?.wakeOwedAt).toBeUndefined();
    h.observe({ type: 'system', subtype: 'task_notification', task_id: 'b2', status: 'stopped', summary: 'Background command "Run tests" was stopped after reaching its background time limit' });
    h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    expect(getChat('w3')?.wakeOwedAt).toBeDefined();
  });

  it('openBackground: a shell silent for BACKGROUND_SILENT_MS, a server and a stopped one never count; an agent always does', () => {
    const now = Date.parse('2026-12-03T19:00:00Z');
    const at = (ms: number) => new Date(now - ms).toISOString();
    const mtimes: Record<string, number> = { '/t/fresh.output': now - 60_000, '/t/silent.output': now - BACKGROUND_SILENT_MS - 1 };
    const e = {
      backgroundTasks: 6,
      lastTurn: { endedAt: at(BACKGROUND_SILENT_MS + 60_000), interrupted: false, resultSeq: 1 },
      backgroundShells: [
        { id: 'fresh', type: 'local_bash', command: 'npx vitest run', output: '/t/fresh.output', since: at(30 * 60_000) },
        { id: 'silent', type: 'local_bash', command: 'bash long.sh', output: '/t/silent.output', since: at(30 * 60_000) },
        { id: 'stopped', type: 'local_bash', command: 'bash x.sh', since: at(60_000), stopped: true as const },
        { id: 'server', type: 'local_bash', command: 'npm run dev', since: at(60_000) },
        { id: 'monitor', type: 'monitor', command: 'tail -n 0 -f /t/log', since: at(BACKGROUND_SILENT_MS + 120_000) },
        { id: 'agent', type: 'local_agent', description: 'reviewer', since: at(5 * 60 * 60_000) },
      ],
    };
    expect(openBackground(e, now, (p) => mtimes[p] ?? Number.NaN).map((b) => b.id)).toEqual(['fresh', 'agent']);
    // A Monitor with no output file counts while a turn is recent (its events wake turns).
    const recent = { ...e, lastTurn: { ...e.lastTurn, endedAt: at(60_000) } };
    expect(openBackground(recent, now, (p) => mtimes[p] ?? Number.NaN).map((b) => b.id)).toEqual(['fresh', 'monitor', 'agent']);
  });

  // Review r1: park read the CLI's raw roster, so a finished child over a `tail -f` Monitor or a
  // silent shell was never parked. Park reads the same count, plus a server still up (the page the
  // owner may be looking at was never parked over).
  it('parkBackgroundCount: a follow, a silent or stopped shell keep no done child alive; a job, an agent and a server do', () => {
    const now = Date.parse('2026-12-03T19:00:00Z');
    const at = (ms: number) => new Date(now - ms).toISOString();
    const lastTurn = { endedAt: at(BACKGROUND_SILENT_MS + 60_000), interrupted: false, resultSeq: 1 };
    const mt = (p: string) => (p === '/t/fresh.output' ? now - 60_000 : now - BACKGROUND_SILENT_MS - 1);
    const of = (shells: Array<Record<string, unknown>>) => parkBackgroundCount({ backgroundTasks: shells.length, lastTurn, backgroundShells: shells as never }, shells.length, now, mt);
    expect(of([{ id: 'm', type: 'monitor', command: 'tail -n 0 -f /t/log', since: at(BACKGROUND_SILENT_MS + 120_000) }])).toBe(0);
    expect(of([{ id: 's', type: 'local_bash', command: 'bash long.sh', output: '/t/silent.output', since: at(30 * 60_000) }])).toBe(0);
    expect(of([{ id: 'x', type: 'local_bash', command: 'bash x.sh', since: at(60_000), stopped: true }])).toBe(0);
    expect(of([{ id: 'f', type: 'local_bash', command: 'npx vitest run', output: '/t/fresh.output', since: at(30 * 60_000) }])).toBe(1);
    expect(of([{ id: 'a', type: 'local_agent', description: 'reviewer', since: at(5 * 60 * 60_000) }])).toBe(1);
    expect(of([{ id: 'v', type: 'local_bash', command: 'npm run dev', output: '/t/silent.output', since: at(30 * 60_000) }])).toBe(1);
    // No shells seen through the registry: the raw roster, as before.
    expect(parkBackgroundCount(null, 2)).toBe(2);
    expect(parkBackgroundCount({ backgroundTasks: 1, lastTurn }, 1)).toBe(1);
  });

  it('super state shows the open count, and the row works on after its done went (owner 2026-12-26)', async () => {
    const { hs } = await boot(['c1']);
    roster(hs[0], [{ desc: 'Run the load test' }]);
    hs[0].observe({ type: 'result' });
    const e = getChat('c1');
    expect(openShellCount(e)).toBe(1);
    expect(backgroundBusy(e)).toBe(true);
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(await ofKind('done', 'c1')).toHaveLength(1);
    expect((await state()).children.c1.row).toBe('working');
  });

  // Every tool: a Codex child's background terminal and an Antigravity sub-agent reach the same
  // roster through the bridge (to-wire): the same rule as Claude's.
  it.each([
    ['codex', { id: 'cmd-1', type: 'command_execution', status: 'running', input: 'npm test -- --run' }],
    ['antigravity', { id: 'sub-1', type: 'subagent', subagentId: 'node-1', status: 'running', title: '/root/reviewer', prompt: 'Review it', childThreadId: null, result: null }],
  ] as const)('a %s child whose turn ends over running work is done with background=1, and its wake turn is a second done', async (tool, item) => {
    const { hs, delivered } = await boot(['c1']);
    const w = new ToWire({ tool, model: 'm', cwd: '/p', permissionMode: 'auto', threadId: 'pane-1' });
    const feed = (e: Record<string, unknown>) => { for (const f of w.translate(e as never)) hs[0].observe(f); };
    const turnItem = (extra: Record<string, unknown>) => ({ type: 'turn_item.updated', turnItem: { threadId: 'pane-1', nativeItemRef: null, title: null, ...item, ...extra } });
    feed({ type: 'provider_turn.updated', providerTurn: { status: 'running' } });
    feed(turnItem({}));
    feed({ type: 'turn_item.updated', turnItem: { id: 'msg-1', threadId: 'pane-1', type: 'assistant_message', status: 'completed', streaming: false, text: 'Bekliyorum.' } });
    feed({ type: 'turn.terminal', status: 'completed', failure: null });
    expect(getChat('c1')?.backgroundJobs).toBe(1);
    await advance(DONE_SETTLE_MS + STALE_SWEEP_MS + 5_000, 5_000);
    expect(await ofKind('done', 'c1')).toHaveLength(1);
    expect(doneTexts(delivered)[0]).toMatch(/event=done[^\n]*background=1/);
    feed(turnItem({ status: 'completed', output: 'ok', exitCode: 0, result: 'Looks fine.' }));
    expect(getChat('c1')?.backgroundTasks).toBe(0);
    feed({ type: 'provider_turn.updated', providerTurn: { status: 'running' } });
    feed({ type: 'turn_item.updated', turnItem: { id: 'msg-2', threadId: 'pane-1', type: 'assistant_message', status: 'completed', streaming: false, text: 'Testler yeşil.' } });
    feed({ type: 'turn.terminal', status: 'completed', failure: null });
    await advance(DONE_SETTLE_MS + STALE_SWEEP_MS + 5_000, 5_000);
    expect(await ofKind('done', 'c1')).toHaveLength(2);
  });

  // Field 2026-11-29 (Conor's child 87d96b5e): the mockup's `python3 -m http.server` ran in the
  // background under the description "Restart the local server for the mockup"; the prose read as
  // a job, the finished child's row stayed working for 3 hours and its `done` never came. The
  // command decides: a server left running never holds the row past the quiet bar. The CLI's real
  // order: the call, the roster level, then the call's answer naming the roster id.
  it('a server judged by its command, not its prose: a finished child left serving a mockup is done', async () => {
    const { hs, delivered } = await boot(['c1']);
    const cmd = 'cd _dream_context/tmp/super && python3 -m http.server 5188 --bind 127.0.0.1';
    hs[0].observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: cmd, description: 'Restart the local server for the mockup', run_in_background: true, timeout: 7200000 } }] } });
    hs[0].observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b4r2fewsf', task_type: 'local_bash', description: 'Restart the local server for the mockup' }] });
    expect(getChat('c1')?.backgroundJobs).toBe(1);
    hs[0].observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Command running in background with ID: b4r2fewsf. Output is being written to: /tmp/x/tasks/b4r2fewsf.output.' }] } });
    expect(getChat('c1')?.backgroundJobs).toBeUndefined();
    expect(getChat('c1')?.backgroundTasks).toBe(1);
    say(hs[0], 'Maket hazır. Reviewer PASS.');
    hs[0].observe({ type: 'result' });
    await advance(BACKGROUND_SILENT_MS + DONE_SETTLE_MS + STALE_SWEEP_MS + 30_000, 30_000);
    expect(await ofKind('done', 'c1')).toHaveLength(1);
    expect(delivered.map((d) => d.text).join('\n')).toMatch(/child=c1[^\n]*event=done/);
  });
  // The roster id learned only from `task_started` (no answer line naming it): the same verdict.
  it('a server whose roster id comes only from task_started is not held as a job', () => {
    const h = reg('c9');
    h.userSent('go');
    h.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu3', name: 'Bash', input: { command: 'python3 -m http.server 8000', description: 'Serve the mockup folder locally', run_in_background: true } }] } });
    h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bt9', task_type: 'local_bash', description: 'Serve the mockup folder locally' }] });
    expect(getChat('c9')?.backgroundJobs).toBe(1);
    h.observe({ type: 'system', subtype: 'task_started', task_id: 'bt9', tool_use_id: 'tu3', description: 'Serve the mockup folder locally', task_type: 'local_bash' });
    expect(getChat('c9')?.backgroundJobs).toBeUndefined();
  });
  // Owner 2026-11-23: children ended while their background job ran; the job died with them and
  // each reached him as `gone`. Now: a silent `restarted`, a turn that says the work stopped, and
  // the server reopens it itself.
  it('a child whose process ends over running background work is reopened, never told as gone', async () => {
    const asked: string[] = [];
    setCutChildResumer(async (_key, sid) => { asked.push(sid); return true; });
    const { hs, delivered } = await boot(['c1']);
    await writeSuper(root, (s) => { s.children.c1.awaited = true; });
    roster(hs[0], [{ type: 'monitor', desc: 'browser check run 4' }]);
    say(hs[0], 'Bekliyorum.');
    hs[0].observe({ type: 'result' });
    await advance(60_000);
    hs[0].exited();
    await advance(60_000);
    expect(asked).toEqual(['c1']);
    expect(await ofKind('gone', 'c1')).toHaveLength(0);
    expect(await ofKind('restarted', 'c1')).toHaveLength(1);
    const st = await state();
    expect(st.children.c1.row).toBe('working');
    expect(st.children.c1.resuming).toBeDefined();
    const outbox = await readOutbox(root);
    expect(outbox.some((i) => i.child === 'c1' && i.text === BACKGROUND_CUT_TEXT)).toBe(true);
    const told = delivered.map((d) => d.text).join('\n');
    expect(told).toMatch(/child=c1 event=restarted/);
    // Its turn end was a done over the open job (owner 2026-12-03); the exit is never a `gone`.
    expect(told).toMatch(/child=c1[^\n]*event=done[^\n]*background=1/);
    expect(told).not.toMatch(/child=c1 event=gone/);
  });

  it('a cut child the server cannot reopen is `gone background=cut`: no result, the Super resumes it', async () => {
    setCutChildResumer(async () => false);
    const { hs, delivered } = await boot(['c1']);
    await writeSuper(root, (s) => { s.children.c1.awaited = true; });
    roster(hs[0], [{ desc: 'Run the benchmark judge' }]);
    hs[0].observe({ type: 'result' });
    await advance(30_000);
    hs[0].exited();
    await advance(60_000);
    const gone = await ofKind('gone', 'c1');
    expect(gone).toHaveLength(1);
    expect(gone[0].cut).toBe(true);
    expect((await ofKind('restarted', 'c1')).filter((q) => q.state !== 'done')).toHaveLength(0);
    const text = delivered.map((d) => d.text).join('\n');
    expect(text).toMatch(/child=c1 event=gone background=cut/);
    expect(text).not.toMatch(/child=c1 event=gone[^\n]*awaited=owner/);
    expect(text).toContain(CUT_LINE);
  });

  // Field 2026-12-24: three children parked over a heavy step came to the Super as a bare `gone`.
  it('parked over a heavy step: the gone says why and which step, is no result, and the child hears it on its return', async () => {
    const { hs, delivered } = await boot(['c1']);
    await writeSuper(root, (s) => { s.children.c1.awaited = true; });
    say(hs[0], 'Testler sırada, bitince commit atacağım.');
    hs[0].observe({ type: 'result' });
    await advance(60_000);
    expect((await state()).children.c1.row).toBe('done');
    noteChildParking('c1', { reason: 'memory-critical', step: { id: 'hmy0o578bkiepae', what: 'npm run install:cut' } });
    hs[0].exited();
    await advance(60_000);
    const gone = await ofKind('gone', 'c1');
    expect(gone).toHaveLength(1);
    expect(gone[0].stopped).toEqual({ why: 'low-memory', step: { id: 'hmy0o578bkiepae', what: 'npm run install:cut' } });
    expect(gone[0].afterDone).toBeUndefined();
    const text = delivered.map((d) => d.text).join('\n');
    expect(text).toMatch(/child=c1 event=gone stopped=low-memory heavy=hmy0o578bkiepae/);
    expect(text).not.toMatch(/child=c1 event=gone[^\n]*awaited=owner/);
    expect(text).toContain('Its heavy step: npm run install:cut');
    expect(text).toContain(STEP_LEFT_LINE);
    expect((await state()).children.c1.awaited).toBe(true);
    expect((await readOutbox(root)).some((i) => i.child === 'c1' && i.text === STEP_LEFT_TEXT)).toBe(true);
  });

  it('review: over a silent heavy step, another task\'s wake turn is no plain done', async () => {
    const { hs, delivered } = await boot(['c1']);
    const roster = (...ids: string[]) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: ids.map((id) => ({ task_id: id, task_type: id === 'rev' ? 'local_agent' : 'local_bash', description: id === 'rev' ? 'Reviewer' : 'Wait for the suite' })) });
    hs[0].observe(roster('w', 'rev'));
    // Past the silence bar; the sweep saw the step a moment ago.
    await advance(11 * 60_000, 30_000);
    noteHeavyStep('c1', { at: Date.now(), id: 'hmy0o578bkiepae', shells: [['dreamcontext builder heavy --wait hmy0o578bkiepae']] });
    hs[0].observe(roster('w'));
    say(hs[0], 'Review passed, waiting for the suite.');
    hs[0].observe({ type: 'result' });
    await advance(30_000);
    const text = delivered.map((d) => d.text).join('\n');
    for (const line of text.split('\n').filter((l) => /child=c1 event=done/.test(l))) expect(line).toContain('background=1');
    expect(openShellCount(getChat('c1'))).toBe(1);
  });

  it('parked idle with no heavy step: the reason only, and a finished child stays finished', async () => {
    const { hs, delivered } = await boot(['c1']);
    say(hs[0], 'Bitti.');
    hs[0].observe({ type: 'result' });
    await advance(60_000);
    noteChildParking('c1', { reason: 'super-done', step: null });
    hs[0].exited();
    await advance(60_000);
    const gone = await ofKind('gone', 'c1');
    expect(gone).toHaveLength(1);
    expect(gone[0]).toMatchObject({ stopped: { why: 'idle' }, afterDone: true });
    expect(delivered.map((d) => d.text).join('\n')).not.toContain(STEP_LEFT_LINE);
  });

  it('review 2026-11-23: the owner closing the tab (its end frame) is never a cut, whatever still ran', async () => {
    const asked: string[] = [];
    setCutChildResumer(async (_k, sid) => { asked.push(sid); return true; });
    const { hs } = await boot(['c1']);
    roster(hs[0], [{ desc: 'Run the load test' }]);
    hs[0].observe({ type: 'result' });
    await advance(30_000);
    noteChildEnding('c1');
    hs[0].exited();
    await advance(60_000);
    expect(asked).toEqual([]);
    const gone = await ofKind('gone', 'c1');
    expect(gone).toHaveLength(1);
    expect(gone[0].cut).toBeUndefined();
  });

  it('review 2026-11-23: a child with only a dev server left running is no cut', async () => {
    const asked: string[] = [];
    setCutChildResumer(async (_k, sid) => { asked.push(sid); return true; });
    const { hs } = await boot(['c1']);
    roster(hs[0], [{ desc: 'npm run dev on port 5173' }]);
    hs[0].observe({ type: 'result' });
    await advance(30_000);
    hs[0].exited();
    await advance(60_000);
    expect(asked).toEqual([]);
    expect((await ofKind('gone', 'c1'))[0]?.cut).toBeUndefined();
  });

  it('review 2026-11-23: reopened once, cut again within the hour: `gone background=cut`, no second reopen, never a result', async () => {
    const asked: string[] = [];
    setCutChildResumer(async (_k, sid) => { asked.push(sid); return true; });
    const { hs, delivered } = await boot(['c1']);
    await writeSuper(root, (s) => { s.children.c1.awaited = true; });
    roster(hs[0], [{ desc: 'Run the benchmark' }]);
    hs[0].observe({ type: 'result' });
    await advance(30_000);
    hs[0].exited();
    await advance(60_000);
    expect(asked).toEqual(['c1']);
    // It came back, started the job again, and its process ended again.
    const h2 = reg('c1');
    h2.userSent(BACKGROUND_CUT_TEXT);
    roster(h2, [{ desc: 'Run the benchmark' }]);
    h2.observe({ type: 'result' });
    await advance(30_000);
    h2.exited();
    await advance(60_000);
    expect(asked).toEqual(['c1']);
    const gone = (await ofKind('gone', 'c1')).filter((q) => q.state !== 'done' || q.cut);
    expect(gone).toHaveLength(1);
    expect(gone[0].cut).toBe(true);
    expect(delivered.map((d) => d.text).join('\n')).not.toMatch(/child=c1 event=gone[^\n]*awaited=owner/);
  });

  it('review r2: an end the window asked of an OLD process (a respawn) does not hide a later real cut', async () => {
    const asked: string[] = [];
    setCutChildResumer(async (_k, sid) => { asked.push(sid); return true; });
    const { hs } = await boot(['c1']);
    noteChildEnding('c1');
    await noteChatStarted('c1'); // the respawn's new process
    roster(hs[0], [{ desc: 'Run the load test' }]);
    hs[0].observe({ type: 'result' });
    await advance(30_000);
    hs[0].exited();
    await advance(60_000);
    expect(asked).toEqual(['c1']);
  });

  it('review r2: a finished child is no plain cut, even reopened within the hour', async () => {
    setCutChildResumer(async () => true);
    const { hs } = await boot(['c1']);
    roster(hs[0], [{ desc: 'Run the benchmark' }]);
    hs[0].observe({ type: 'result' });
    await advance(30_000);
    hs[0].exited();
    await advance(60_000);
    // Back, finished its job (its row done), then its process ended with a stale job entry.
    const h2 = reg('c1');
    h2.userSent(BACKGROUND_CUT_TEXT);
    roster(h2, [{ desc: 'Run the benchmark' }]);
    h2.observe({ type: 'result' });
    await writeSuper(root, (s) => { s.children.c1.row = 'done'; delete s.children.c1.resuming; });
    // Its job entry is stale: silent past the bar (owner 2026-12-03), so it is no open work.
    await advance(BACKGROUND_SILENT_MS + 60_000, 60_000);
    h2.exited();
    await advance(60_000);
    expect((await ofKind('gone', 'c1')).some((q) => q.cut)).toBe(false);
  });

  it('a child that exits with nothing running in the background is a plain gone (no resume asked)', async () => {
    const asked: string[] = [];
    setCutChildResumer(async (_k, sid) => { asked.push(sid); return true; });
    const { hs } = await boot(['c1']);
    hs[0].observe({ type: 'result' });
    await advance(30_000);
    hs[0].exited();
    await advance(60_000);
    expect(asked).toEqual([]);
    const gone = await ofKind('gone', 'c1');
    expect(gone).toHaveLength(1);
    expect(gone[0].cut).toBeUndefined();
  });

  it('a dev server does not hold the row past the quiet bar, whatever the reply says (review round 1)', async () => {
    const { hs } = await boot(['c1']);
    roster(hs[0], [{ desc: 'npm run dev on port 5173' }]);
    say(hs[0], 'Started the dev server in the background on :5173; I will check it later.');
    hs[0].observe({ type: 'result' });
    await advance(BACKGROUND_SILENT_MS + STALE_SWEEP_MS + DONE_SETTLE_MS + 5_000, 30_000);
    expect(await ofKind('done', 'c1')).toHaveLength(1);
  });
});

// ─── uye-bildirim W4: waits the server reads, not cards ──────────────────────────

describe('owner-wait: refusal and stalled waits are no cards', () => {
  it('a refusal wait is keyed by the tool and the WHOLE input, carries its fact, and is cut past the cap', () => {
    const w = refusalWait('Bash', 'node scripts/build.mjs --prod', 16_000, { source: 'classifier', category: 'interfere_with_workloads', reason: 'blocked\n  by the check' });
    expect(w).toEqual({
      kind: 'refusal', id: refusalWaitId('Bash', 'node scripts/build.mjs --prod'), line: 'Bash: node scripts/build.mjs --prod', key: 'Bash',
      refusal: { tool: 'Bash', input: 'node scripts/build.mjs --prod', whole: true, source: 'classifier', category: 'interfere_with_workloads', reason: 'blocked by the check' },
    });
    expect(w.id).toMatch(/^rf-[0-9a-f]{16}$/);
    expect(refusalWaitId('Bash', 'a')).not.toBe(refusalWaitId('Edit', 'a'));
    const long = `echo ${'x'.repeat(50)}`;
    const cut = refusalWait('Bash', long, 20, { source: 'rule' });
    expect(cut.refusal).toMatchObject({ input: long.slice(0, 20), whole: false });
    // The id names the whole call, so two long calls that share a head stay two waits.
    expect(cut.id).toBe(refusalWaitId('Bash', long));
    expect(cut.id).not.toBe(refusalWait('Bash', `${long}y`, 20, { source: 'rule' }).id);
    expect(cut.line.length).toBeLessThanOrEqual(160);
    expect(refusalWait('Bash', 'ls', 100, { source: 'unknown', category: 'not a word' }).refusal?.category).toBeUndefined();
  });

  it('a stalled wait names its request and the member\'s last sentence', () => {
    expect(stalledWait('req-1', '  I will wait for the owner.  ')).toEqual({ kind: 'stalled', id: 'st-req-1', line: 'I will wait for the owner.' });
    expect(stalledWait('req-1', '')?.line).toBeTruthy();
    expect(stalledWait('bad id!', 'x')).toBeNull();
  });

  it('a chat text never makes a refusal or a stall, and a receipt never answers one; his own words do', () => {
    expect(ownerCardsIn(fence({ type: 'refusal', id: 'rf-1', tool: 'Bash' }))).toEqual([]);
    expect(ownerCardsIn(fence({ type: 'stalled', id: 'st-1' }))).toEqual([]);
    const open = [refusalWait('Bash', 'ls', 100, { source: 'rule' }), stalledWait('r1', 'stopped')!];
    expect(answeredBy(runReport(), open)).toEqual([]);
    expect(answeredBy('ok, run it', open)).toEqual(open);
  });
});
