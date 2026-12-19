/**
 * Alerts (plan hafiza-yeni-yon D11, C4, C6; criterion 11): sleep never asks, it leaves an alert. A
 * person's alert is open until a `resolve`; only an interactive chat of that person raises or answers
 * it; `raise` is a lease that lapses when its chat ends (by time for another Mac's chat); children,
 * member runs, automations and sleep read it only; `{for: agents}` alerts any agent resolves.
 */
import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMemoryRaise, runMemoryResolve, type MemoryDoorCtx } from '../../src/cli/commands/memory.js';
import { loadFold, resetRecordsMemo, writeRecord, RAISE_LEASE_MS } from '../../src/lib/records-store.js';
import {
  ALERT_READ_ONLY_MARKERS, CLOSED_GATE_HINT, OWNER_ALERT_TARGET, alertAddressee, alertSurface, mayActOnAlert,
} from '../../src/lib/memory-place.js';

let dir: string;
let root: string;
let home: string;
const T0 = new Date(Date.UTC(2026, 11, 15, 10, 0));
const at = (min: number): Date => new Date(T0.getTime() + min * 60_000);

const CLAUDE = (sid: string): NodeJS.ProcessEnv => ({ CLAUDE_CODE_SESSION_ID: sid });
const CODEX = (thread: string): NodeJS.ProcessEnv => ({ DREAMCONTEXT_AGENT_TOOL: 'codex', CODEX_THREAD_ID: thread });

function ctx(env: NodeJS.ProcessEnv, over: Partial<MemoryDoorCtx> = {}): MemoryDoorCtx {
  return { root, home, env, gate: null, turn: 'u-1', now: at(1), sessionEnded: () => false, ...over };
}

function seedAlert(id: string, forWho: string, text = 'Three tasks wait for your word to close'): void {
  writeRecord(root, { id, kind: 'alert', text, by: 'sleep', alert: { for: forWho }, run: `run-${id}`, at: T0.toISOString() }, { home });
}

function roster(people: Record<string, { name: string; role?: string; emails?: string[] }>): void {
  mkdirSync(join(root, 'people'), { recursive: true });
  writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({ people }));
}

const rec = (id: string) => loadFold(root).fold.records.get(id)!;

beforeEach(() => {
  resetRecordsMemo();
  dir = mkdtempSync(join(tmpdir(), 'alert-raise-'));
  root = join(dir, '_dream_context');
  home = join(dir, 'home');
  mkdirSync(join(root, 'core'), { recursive: true });
  markMemoryV2(root);
  mkdirSync(home, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('who is interactive (the pinned list)', () => {
  it('an untagged Claude or Codex chat, and his own shell, are interactive', () => {
    expect(alertSurface(CLAUDE('s1')).interactive).toBe(true);
    expect(alertSurface(CODEX('t1')).interactive).toBe(true);
    expect(alertSurface({}).interactive).toBe(true);
    expect(alertSurface({ DREAMCONTEXT_SPAWN_PROFILE: 'full', CLAUDE_CODE_SESSION_ID: 's' }).interactive).toBe(true);
  });

  it('automation, child, member-run, spawned and sleep markers read person alerts only', () => {
    expect(ALERT_READ_ONLY_MARKERS.map((m) => m.env)).toEqual([
      'DREAMCONTEXT_AUTO_SLEEP', 'DREAMCONTEXT_AUTOMATION_RUN', 'DREAMCONTEXT_AUTOMATION_SLUG',
      'DREAMCONTEXT_SPAWN_PROFILE', 'DREAMCONTEXT_SPAWNED', 'DREAMCONTEXT_RUN_MEMBER', 'DREAMCONTEXT_MEMBER_CREW',
    ]);
    for (const env of [
      { DREAMCONTEXT_AUTO_SLEEP: '1' },
      { DREAMCONTEXT_AUTOMATION_RUN: 'run-1' },
      { DREAMCONTEXT_AUTOMATION_SLUG: 'daily-digest' },
      { DREAMCONTEXT_SPAWN_PROFILE: 'child', DREAMCONTEXT_SPAWN_SESSION: 's' },
      { DREAMCONTEXT_SPAWNED: 'develop' },
      { DREAMCONTEXT_RUN_MEMBER: 'scout' },
      { DREAMCONTEXT_MEMBER_CREW: 'scout' },
    ]) {
      expect(alertSurface({ CLAUDE_CODE_SESSION_ID: 's', ...env }).interactive, JSON.stringify(env)).toBe(false);
    }
  });
});

describe('mayActOnAlert and the addressee (D11)', () => {
  const chat = { interactive: true, why: 'an interactive chat' };
  const child = { interactive: false, why: 'a delegated child session' };

  it('an alert for agents: any session', () => {
    expect(mayActOnAlert('agents', child, { roster: true, gate: null, ownerSlug: null, closedHint: null }).ok).toBe(true);
  });

  it('a person alert: only that person\'s interactive chat; no roster = every chat is the owner\'s', () => {
    expect(mayActOnAlert('person:ada', child, { roster: false, gate: null, ownerSlug: null, closedHint: null }).ok).toBe(false);
    expect(mayActOnAlert(OWNER_ALERT_TARGET, chat, { roster: false, gate: null, ownerSlug: null, closedHint: null }).ok).toBe(true);
    expect(mayActOnAlert('person:ada', chat, { roster: true, gate: 'ada', ownerSlug: 'ada', closedHint: null }).ok).toBe(true);
    const mate = mayActOnAlert('person:ada', chat, { roster: true, gate: 'bo', ownerSlug: 'ada', closedHint: null });
    expect(mate.ok).toBe(false);
    const closed = mayActOnAlert('person:ada', chat, { roster: true, gate: null, ownerSlug: 'ada', closedHint: null });
    expect(closed).toEqual({ ok: false, why: CLOSED_GATE_HINT });
    expect(mayActOnAlert('person:owner', chat, { roster: true, gate: 'ada', ownerSlug: 'ada', closedHint: null }).ok).toBe(true);
  });

  it('the addressee: the owner; no roster, the owner of every chat; no owner role, the sleeper, else agents', () => {
    expect(alertAddressee({ roster: false, ownerSlug: null, sleepPerson: null })).toEqual({ for: OWNER_ALERT_TARGET });
    expect(alertAddressee({ roster: true, ownerSlug: 'ada', sleepPerson: 'bo' })).toEqual({ for: 'person:ada' });
    const bo = alertAddressee({ roster: true, ownerSlug: null, sleepPerson: 'bo' });
    expect(bo.for).toBe('person:bo');
    expect(bo.note).toBeTruthy();
    const none = alertAddressee({ roster: true, ownerSlug: null, sleepPerson: null });
    expect(none.for).toBe('agents');
    expect(none.note).toBeTruthy();
  });
});

describe('raise and resolve (criterion 11)', () => {
  it('stays open after a child start and an automation run; one interactive chat raises it', () => {
    seedAlert('alert:held-closes', OWNER_ALERT_TARGET);
    const child = runMemoryRaise('alert:held-closes', ctx({ CLAUDE_CODE_SESSION_ID: 'c1', DREAMCONTEXT_SPAWN_PROFILE: 'child' }));
    expect(child.code).toBe(1);
    expect(runMemoryResolve('alert:held-closes', ctx({ DREAMCONTEXT_AUTOMATION_RUN: 'r1' })).code).toBe(1);
    expect(rec('alert:held-closes').status).toBe('open');
    expect(rec('alert:held-closes').raised).toBeUndefined();

    const s1 = runMemoryRaise('alert:held-closes', ctx(CLAUDE('s1')));
    expect(s1.code).toBe(0);
    expect(s1.json.action).toBe('raise');
    expect(rec('alert:held-closes').raised?.session).toBe('s1');
    expect(runMemoryRaise('alert:held-closes', ctx(CLAUDE('s1'))).json.action).toBe('noop');
    // A second live chat of the same person does not open with the same alert.
    expect(runMemoryRaise('alert:held-closes', ctx(CLAUDE('s2'), { now: at(2) })).code).toBe(1);
  });

  it('raised and ended with no answer: shown again in his next chat', () => {
    seedAlert('alert:held-rules', OWNER_ALERT_TARGET);
    expect(runMemoryRaise('alert:held-rules', ctx(CLAUDE('s1'))).code).toBe(0);
    const next = runMemoryRaise('alert:held-rules', ctx(CLAUDE('s2'), { now: at(5), sessionEnded: (sid) => sid === 's1' }));
    expect(next.code).toBe(0);
    expect(rec('alert:held-rules').raised?.session).toBe('s2');
    expect(rec('alert:held-rules').status).toBe('open');
  });

  it('a lease from another Mac lapses by time', () => {
    seedAlert('alert:x', OWNER_ALERT_TARGET);
    expect(runMemoryRaise('alert:x', ctx(CODEX('t1'))).code).toBe(0);
    const unknown = (): null => null;
    expect(runMemoryRaise('alert:x', ctx(CLAUDE('s9'), { now: at(10), sessionEnded: unknown })).code).toBe(1);
    const later = new Date(at(1).getTime() + RAISE_LEASE_MS + 60_000);
    expect(runMemoryRaise('alert:x', ctx(CLAUDE('s9'), { now: later, sessionEnded: unknown })).code).toBe(0);
  });

  it('resolving records his answering turn; a late write of the same one-time id never reopens it', () => {
    seedAlert('alert:held-closes', OWNER_ALERT_TARGET);
    const r = runMemoryResolve('alert:held-closes', ctx(CLAUDE('s3'), { turn: 'u-answer' }));
    expect(r.code).toBe(0);
    const a = rec('alert:held-closes');
    expect(a.status).toBe('resolved');
    expect(a.resolvedBy?.turn).toBe('u-answer');
    expect(a.resolvedBy?.session).toBe('s3');
    expect(runMemoryResolve('alert:held-closes', ctx(CLAUDE('s3'))).json.action).toBe('noop');
    // A late Mac's migration writes the same fixed id again.
    resetRecordsMemo();
    writeRecord(root, { id: 'alert:held-closes', kind: 'alert', text: 'Three tasks wait for your word to close', by: 'migration', alert: { for: OWNER_ALERT_TARGET }, run: 'late-mac', at: at(30).toISOString() }, { home });
    expect(rec('alert:held-closes').status).toBe('resolved');
  });

  it('two findings on two due runs: two alerts, the second open after the first is resolved', () => {
    seedAlert('alert:check:check:abc:2026-12-12', 'agents', 'Paywall impact moved');
    seedAlert('alert:check:check:abc:2026-12-15', 'agents', 'Paywall impact moved again');
    expect(runMemoryResolve('alert:check:check:abc:2026-12-12', ctx({ CLAUDE_CODE_SESSION_ID: 'c', DREAMCONTEXT_SPAWN_PROFILE: 'child' })).code).toBe(0);
    expect(rec('alert:check:check:abc:2026-12-12').status).toBe('resolved');
    expect(rec('alert:check:check:abc:2026-12-15').status).toBe('open');
    // An alert for agents is never raised.
    expect(runMemoryRaise('alert:check:check:abc:2026-12-15', ctx(CLAUDE('s1'))).json.action).toBe('noop');
  });

  it('a teammate\'s chat neither raises nor resolves the owner\'s alert; a closed gate reads it with the hint', () => {
    roster({ ada: { name: 'Ada', role: 'owner', emails: ['ada@x.io'] }, bo: { name: 'Bo', role: 'engineer', emails: ['bo@x.io'] } });
    seedAlert('alert:y', 'person:ada');
    expect(runMemoryRaise('alert:y', ctx(CLAUDE('s1'), { gate: 'bo' })).code).toBe(1);
    expect(runMemoryResolve('alert:y', ctx(CLAUDE('s1'), { gate: 'bo' })).code).toBe(1);
    const closed = runMemoryResolve('alert:y', ctx(CLAUDE('s1'), { gate: null }));
    expect(closed.code).toBe(1);
    expect(closed.line).toContain('whoami');
    expect(rec('alert:y').status).toBe('open');
    expect(runMemoryRaise('alert:y', ctx(CLAUDE('s1'), { gate: 'ada' })).code).toBe(0);
    expect(runMemoryResolve('alert:y', ctx(CLAUDE('s1'), { gate: 'ada' })).code).toBe(0);
    expect(rec('alert:y').resolvedBy?.by).toBe('person:ada');
  });

  it('a roster with no owner role still delivers: the alert goes to the sleeper and their chat answers it', () => {
    roster({ ada: { name: 'Ada', role: 'designer' }, bo: { name: 'Bo', role: 'engineer' } });
    const to = alertAddressee({ roster: true, ownerSlug: null, sleepPerson: 'bo' });
    seedAlert('alert:z', to.for);
    expect(runMemoryRaise('alert:z', ctx(CLAUDE('s1'), { gate: 'bo' })).code).toBe(0);
  });

  it('refuses what is not an alert, and a raise outside any chat session', () => {
    writeRecord(root, { kind: 'fact', text: 'The bench runs at night', by: 'agent' }, { home });
    const id = [...loadFold(root).fold.records.keys()][0]!;
    expect(runMemoryRaise(id, ctx(CLAUDE('s1'))).line).toContain('not an alert');
    expect(runMemoryResolve('alert:missing', ctx(CLAUDE('s1'))).code).toBe(1);
    seedAlert('alert:shell', OWNER_ALERT_TARGET);
    expect(runMemoryRaise('alert:shell', ctx({})).code).toBe(1);
    // His own shell may still answer it.
    expect(runMemoryResolve('alert:shell', ctx({})).code).toBe(0);
  });
});
