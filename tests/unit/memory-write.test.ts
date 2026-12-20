/**
 * `dreamcontext memory write` (plan hafiza-yeni-yon D6, D18, C6; criteria 4 and 6): one live write door.
 * A near-twin of a live record confirms it, a reverted value supersedes the current one, the same
 * subject with a new value supersedes the old, the same source retried is a no-op, and every surface
 * renders the one instruction line from its constant.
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
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastTypedTurn, runMemoryWrite, type MemoryDoorCtx } from '../../src/cli/commands/memory.js';
import { loadFold, resetRecordsMemo, RECORDS_REL } from '../../src/lib/records-store.js';
import { MEMORY_WRITE_LINE } from '../../src/lib/agent-guidance.js';
import { modeBriefing, superBriefing, superMemberBriefing, memberSlotOf } from '../../src/server/chat-modes.js';
import { buildMemberRulesBlock } from '../../src/lib/member-rules-block.js';
import { AGENTS_MD_BODY } from '../../src/lib/install-agents-md.js';
import { recordScopeOf } from '../../src/lib/memory-place.js';

const C6 = 'Learned something lasting (a fact, a decision, a changed value, a confirmed guess)? Write it now: dreamcontext memory write "<one line>" --kind <fact|decision|value>. A changed value: add --supersedes <id> --because "<why>". A rule he states still goes through learn.';

let dir: string;
let root: string;
let home: string;
let turnN = 0;

const AGENT_ENV: NodeJS.ProcessEnv = { CLAUDE_CODE_SESSION_ID: 'sess-1' };

function ctx(over: Partial<MemoryDoorCtx> = {}): MemoryDoorCtx {
  turnN += 1;
  return { root, home, env: AGENT_ENV, gate: null, turn: `u-${turnN}`, now: new Date(Date.UTC(2026, 11, 15, 10, turnN)), ...over };
}

beforeEach(() => {
  resetRecordsMemo();
  turnN = 0;
  dir = mkdtempSync(join(tmpdir(), 'memory-write-'));
  root = join(dir, '_dream_context');
  home = join(dir, 'home');
  mkdirSync(join(root, 'core'), { recursive: true });
  markMemoryV2(root);
  mkdirSync(home, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('memory write: the door (D6, D18)', () => {
  it('writes a new fact with this session and turn, by an agent, in the project', () => {
    const r = runMemoryWrite('The release goes out from main only', { kind: 'fact', paths: 'engineering/release' }, ctx());
    expect(r.code).toBe(0);
    expect(r.json.action).toBe('write');
    expect(r.line).toMatch(/^wrote r-/);
    const rec = loadFold(root).fold.records.get(String(r.json.id))!;
    expect(rec.kind).toBe('fact');
    expect(rec.by).toBe('agent');
    expect(rec.scope).toBe('project');
    expect(rec.paths).toEqual(['engineering/release']);
    const ev = loadFold(root).fold.events.find((e) => e.id === rec.id)!;
    expect(ev.session).toBe('sess-1');
    expect(ev.turn).toBe('u-1');
    expect(existsSync(join(root, RECORDS_REL))).toBe(true);
    // The index key is bumped so the next read sees it.
    expect(existsSync(join(home, '.dreamcontext', 'recall-cache', 'memory-index'))).toBe(true);
  });

  it('a near-twin of a live record confirms it and says so', () => {
    const a = runMemoryWrite('The release goes out from main only', { kind: 'fact' }, ctx());
    const b = runMemoryWrite('the release goes out from main only.', { kind: 'fact' }, ctx());
    expect(b.json.action).toBe('confirm');
    expect(b.json.id).toBe(a.json.id);
    expect(b.line).toContain('confirmed');
    expect(b.line).toContain('nothing new written');
    expect(loadFold(root).fold.records.size).toBe(1);
  });

  it('the same source retried is a no-op', () => {
    const c = ctx();
    const a = runMemoryWrite('The release goes out from main only', { kind: 'fact' }, c);
    const again = runMemoryWrite('The release goes out from main only', { kind: 'fact' }, c);
    expect(again.json.action).toBe('noop');
    expect(again.json.id).toBe(a.json.id);
    const file = runMemoryWrite('Doc grades with Sonnet', { kind: 'fact', source: 'file:knowledge/bench.md' }, ctx());
    const fileAgain = runMemoryWrite('Doc grades with Sonnet', { kind: 'fact', source: 'file:knowledge/bench.md' }, ctx());
    expect(file.json.action).toBe('write');
    expect(fileAgain.json.action).toBe('noop');
  });

  it('a second live record for the same subject supersedes the first (one live value per key)', () => {
    const a = runMemoryWrite('Sleep trigger: 60', { kind: 'value' }, ctx());
    const b = runMemoryWrite('Sleep trigger: 100', { kind: 'value' }, ctx());
    expect(b.json.action).toBe('supersede');
    expect(b.json.target).toBe(a.json.id);
    const f = loadFold(root).fold;
    expect(f.records.get(String(a.json.id))!.status).toBe('superseded');
    expect(f.records.get(String(b.json.id))!.status).toBe('live');
  });

  it('a reverted value supersedes the current one, never confirms the old one', () => {
    const a = runMemoryWrite('Sleep trigger: 60', { kind: 'value' }, ctx());
    const b = runMemoryWrite('Sleep trigger: 100', { kind: 'value' }, ctx());
    const c = runMemoryWrite('Sleep trigger: 60', { kind: 'value' }, ctx());
    expect(c.json.action).toBe('supersede');
    expect(c.json.target).toBe(b.json.id);
    expect(c.json.id).not.toBe(a.json.id);
    const f = loadFold(root).fold;
    const live = [...f.records.values()].filter((r) => r.status === 'live');
    expect(live.map((r) => r.id)).toEqual([c.json.id]);
  });

  it('an explicit supersede needs a reason and a known id, and keeps the reason', () => {
    const a = runMemoryWrite('Per-message e5 is on', { kind: 'decision' }, ctx());
    expect(runMemoryWrite('Per-message e5 is off', { kind: 'decision', supersedes: String(a.json.id) }, ctx()).code).toBe(1);
    expect(runMemoryWrite('Per-message e5 is off', { kind: 'decision', supersedes: 'r-nothere00', because: 'x' }, ctx()).line).toContain('no record r-nothere00');
    const b = runMemoryWrite('Per-message e5 is off', { kind: 'decision', supersedes: String(a.json.id), because: 'it failed its gate on 15 Dec' }, ctx());
    expect(b.json.action).toBe('supersede');
    const old = loadFold(root).fold.records.get(String(a.json.id))!;
    expect(old.status).toBe('superseded');
    expect(old.supersededBecause).toBe('it failed its gate on 15 Dec');
  });

  it('refuses what is not a record: no kind, a bad kind, an empty or long text, an unknown path', () => {
    expect(runMemoryWrite('x y z', {}, ctx()).line).toMatch(/^REFUSED: --kind is required/);
    expect(runMemoryWrite('x y z', { kind: 'rule' }, ctx()).code).toBe(1);
    expect(runMemoryWrite('   ', { kind: 'fact' }, ctx()).code).toBe(1);
    expect(runMemoryWrite('a'.repeat(700), { kind: 'fact' }, ctx()).code).toBe(1);
    expect(runMemoryWrite('A fact', { kind: 'fact', paths: 'cooking/pasta' }, ctx()).line).toContain('unknown event path');
    expect(loadFold(root).fold.records.size).toBe(0);
  });

  it('checks take a period (each by default), alerts a reader (agents by default), sources a ref', () => {
    expect(runMemoryWrite('A fact', { kind: 'fact', every: '3d' }, ctx()).code).toBe(1);
    expect(runMemoryWrite('Look at paywall impact', { kind: 'check', every: 'weekly' }, ctx()).code).toBe(1);
    const c = runMemoryWrite('Look at paywall impact', { kind: 'check', every: '3d' }, ctx());
    expect(loadFold(root).fold.records.get(String(c.json.id))!.every).toBe('3d');
    const each = runMemoryWrite('Check the bench budget', { kind: 'check' }, ctx());
    expect(loadFold(root).fold.records.get(String(each.json.id))!.every).toBe('each');
    expect(runMemoryWrite('A fact', { kind: 'fact', for: 'agents' }, ctx()).code).toBe(1);
    expect(runMemoryWrite('Ask him about X', { kind: 'alert', for: 'person:../x' }, ctx()).code).toBe(1);
    const al = runMemoryWrite('Ask him about X', { kind: 'alert' }, ctx());
    const rec = loadFold(root).fold.records.get(String(al.json.id))!;
    expect(rec.alert).toEqual({ for: 'agents' });
    expect(rec.status).toBe('open');
    expect(runMemoryWrite('A fact', { kind: 'fact', source: 'https://example.com' }, ctx()).code).toBe(1);
    expect(runMemoryWrite('A fact from a commit', { kind: 'fact', source: 'commit:abc1234' }, ctx()).code).toBe(0);
  });

  it('places a record on a person path in that person\'s layer only when the gate names them', () => {
    const p = runMemoryWrite('He reads reports as one page', { kind: 'fact', paths: 'presentation/report' }, ctx({ gate: 'ada' }));
    expect(p.json.scope).toBe('person:ada');
    const q = runMemoryWrite('Reports open with the number', { kind: 'fact', paths: 'presentation/report' }, ctx({ gate: null }));
    expect(q.json.scope).toBe('project');
    expect(recordScopeOf('person', 'bo')).toBe('person:bo');
    expect(recordScopeOf('project', 'bo')).toBe('project');
    expect(recordScopeOf('person', null)).toBe('project');
  });

  it('his own shell writes as him, an agent session as an agent', () => {
    const r = runMemoryWrite('The bench runs at night', { kind: 'fact' }, ctx({ env: {}, gate: 'ada' }));
    expect(loadFold(root).fold.records.get(String(r.json.id))!.by).toBe('person:ada');
  });
});

describe('the answering turn from a transcript', () => {
  it('takes the last line the person typed, never a tool result or a meta line (Claude)', () => {
    const lines = [
      { type: 'user', uuid: 'u-typed', message: { role: 'user', content: 'Sleep trigger is 100 now' } },
      { type: 'assistant', uuid: 'a-1', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } },
      { type: 'user', uuid: 'u-tool', message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } },
      { type: 'user', uuid: 'u-meta', isMeta: true, message: { role: 'user', content: 'caveat' } },
    ].map((o) => JSON.stringify(o)).join('\n');
    expect(lastTypedTurn(`${lines}\n`)).toBe('u-typed');
  });

  it('takes a Codex rollout user message by its time', () => {
    const lines = [
      { timestamp: '2026-12-15T10:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] } },
      { timestamp: '2026-12-15T10:00:05.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [] } },
    ].map((o) => JSON.stringify(o)).join('\n');
    expect(lastTypedTurn(lines)).toBe('u@2026-12-15T10:00:00.000Z');
    expect(lastTypedTurn('not json\n')).toBeNull();
  });
});

describe('MEMORY_WRITE_LINE: one constant, every surface (C6)', () => {
  it('is the contract text, verbatim', () => {
    expect(MEMORY_WRITE_LINE).toBe(C6);
  });

  it('rides the chat modes that work, the Super and a member\'s Super, once each', () => {
    for (const mode of ['plan', 'develop', 'train'] as const) {
      const b = modeBriefing(mode, { worktreeAllowed: true });
      expect(b.split(MEMORY_WRITE_LINE).length - 1, mode).toBe(1);
    }
    expect(superBriefing().split(MEMORY_WRITE_LINE).length - 1).toBe(1);
    const member = superMemberBriefing(memberSlotOf({ slug: 'scout', title: 'Scout' }));
    expect(member.split(MEMORY_WRITE_LINE).length - 1).toBe(1);
  });

  it('rides every member run and chat through its rules block, and the AGENTS.md block', () => {
    expect(buildMemberRulesBlock(root, 'nobody', home)).toBe(MEMORY_WRITE_LINE);
    expect(AGENTS_MD_BODY).toContain(MEMORY_WRITE_LINE);
  });
});
