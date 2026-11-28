/**
 * A refused tool call in a Super-crew chat (a safety check, a settings rule, auto mode's review,
 * the bridge's unattended deny) is NEVER the owner's card (owner 2026-11-28, guvenlik-karti-yok):
 * the agent itself is told, as ONE server turn after the turn that ended on it, to rewrite the
 * call or do the work another way. A removal, a write into a system folder or a `sudo` stays
 * refused: the agent is told to say so in its own reply, where whoever leads it decides.
 *
 * Driven through the REAL `registerChat().observe()` with recorded Claude Code 2.1.322 streams
 * (tests/fixtures/refusals: auto, dontask, rules, auto-hook) and one SYNTHETIC classifier block.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/dc-refusals-`);
});

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  _resetChatRegistry, bridgeRefusalFrame, crewHandle, getChat, refusalBoundary, refusalSource, refusedCallsText,
  registerChat, registerCrewHandle, setChatPermissionMode, type ChatHandle,
} from '../../src/lib/assistant/chat-registry.js';
import { _resetSuperSends } from '../../src/lib/super/owner-wait.js';

type Frame = Record<string, unknown>;
const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'refusals');
const stream = (name: string): Frame[] => readFileSync(join(FIX, name), 'utf-8').trim().split('\n').map((l) => JSON.parse(l) as Frame);
const tick = () => new Promise((r) => setTimeout(r, 5));

let n = 0;
function open(opts: { crew?: boolean; mode?: string; live?: boolean } = {}): { h: ChatHandle; sid: string; told: string[] } {
  const sid = `11111111-2222-4333-8444-${String(++n).padStart(12, '0')}`;
  const h = registerChat({ sessionId: sid, conversationId: null, vault: 'acme', mode: 'basic', crew: opts.crew ?? true, permissionMode: opts.mode ?? 'auto' });
  const told: string[] = [];
  if (opts.live !== false) registerCrewHandle(sid, { sendServerTurn: (t: string) => { told.push(t); return true; } });
  h.userSent('go');
  return { h, sid, told };
}
/** Replay frames; `waits` = every owner wait the chat holds (must stay empty for a refusal). */
async function replay(frames: Frame[], opts: { crew?: boolean; mode?: string; live?: boolean } = {}) {
  const o = open(opts);
  for (const f of frames) o.h.observe(f);
  await tick();
  return { ...o, waits: getChat(o.sid)?.ownerWaits ?? [] };
}

// ─── Synthetic frames in the measured shapes ────────────────────────────────────────────────

const call = (id: string, command: string, tool = 'Bash'): Frame => ({
  type: 'assistant', parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: tool, input: tool === 'Bash' ? { command, description: 'd' } : { file_path: command } }] },
});
const rejected = (id: string, decision: Record<string, unknown>, kind?: string, text = 'denied'): Frame => ({
  type: 'user', parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', content: text, is_error: true, tool_use_id: id }] },
  tool_result_meta: [{ id, ...(kind ? { non_execution_kind: kind } : {}), permission_decision: { decision: 'reject', ...decision } }],
});
const accepted = (id: string): Frame => ({
  type: 'user', parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', content: 'ok', is_error: false, tool_use_id: id }] },
  tool_result_meta: [{ id, permission_decision: { decision: 'accept', source: 'config', reason_type: 'classifier' } }],
});
const classifierBlock = (id: string, command: string): Frame[] => [
  call(id, command),
  { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: id, decision_reason_type: 'classifier', message: 'blocked by the safety check' },
  rejected(id, { source: 'config', reason_type: 'classifier', classifier_category: 'interfere_with_workloads' }, 'automode-blocked'),
];
const safetyBlock = (id: string, command: string, extra: Record<string, unknown> = {}): Frame[] => [
  call(id, command),
  rejected(id, { source: 'config', reason_type: 'safetyCheck', ...extra }, undefined, 'Permission for this command was denied by a built-in Claude Code safety check, not by the user.'),
];
const result: Frame = { type: 'result', subtype: 'success', is_error: false, result: 'done' };

beforeEach(() => { _resetChatRegistry(); _resetSuperSends(); });

describe('a refused call is never the owner\'s card: the agent is told (guvenlik-karti-yok)', () => {
  it('the field case (a settings rule after an unresolved cd): no wait, one turn to rewrite it', async () => {
    const cmd = 'cd "$TMPDIR/fte-onerilen" && cp export/a.png crop.png && sips -c 1100 1300 crop.png >/dev/null && echo ok';
    const { told, waits } = await replay([call('t1', cmd),
      { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 't1', decision_reason_type: 'rule', message: "cp reads 'export/a.png' after a cd whose target cannot be resolved" },
      rejected('t1', { source: 'config', reason_type: 'rule' }), result], { mode: 'bypassPermissions' });
    expect(waits).toEqual([]);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/^\[dreamcontext server\] Not run: your Bash call was refused/);
    expect(told[0]).toMatch(/the owner gets no card/);
    expect(told[0]).toMatch(/absolute paths instead of `cd X && \.\.\.`/);
    expect(told[0]).toContain('fte-onerilen');
    expect(told[0]).not.toMatch(/This call stays refused, by design/);
  });

  it('every source and shape: classifier, mode, rules, bridge, unknown, a safety check of any command', async () => {
    for (const frames of [
      stream('classifier-block.synthetic.jsonl'),
      [call('t1', 'ls'), rejected('t1', { source: 'mystery', reason_type: 'weird' }), result],
      [bridgeRefusalFrame('Edit', { file_path: '/acme/src/app.ts', old_string: 'a', new_string: 'b' }, 'Denied while nobody was watching', 'call-7'), result],
      [...safetyBlock('t1', 'mapfile -t P < <(cat list.txt); echo "${P[@]}"'), result],
      [...safetyBlock('t1', 'for f in $(cat a); do node "$f"; done'), result],
      [...safetyBlock('t1', 'echo "$(cat k)" >> ~/.zprofile'), result],
    ]) {
      const { told, waits } = await replay(frames);
      expect(waits).toEqual([]);
      expect(told).toHaveLength(1);
    }
    const auto = await replay(stream('dontask.jsonl'), { mode: 'auto' });
    expect(auto.waits).toEqual([]);
    expect(auto.told[0]).toContain('touch probe.txt');
    const rules = await replay(stream('rules.jsonl'), { mode: 'default' });
    expect(rules.waits).toEqual([]);
    expect(rules.told).toHaveLength(1);
    expect(rules.told[0]).toMatch(/2 of your calls were refused/);
    expect(rules.told[0]).toContain('touch rule-denied.txt');
    expect(rules.told[0]).toContain('touch rule-ask.txt');
  });

  it('a removal, a push, sudo or a system path in a refused command: the agent judges it (no word list), and is told it stays refused if so', async () => {
    for (const cmd of ['rm -rf "$ROOT/home"', 'cd build && find . -name "*.o" -delete', 'echo 1 > /etc/hosts', 'sudo launchctl load x.plist', 'git add -A && git commit -m x && git push origin main', 'npm publish --tag beta']) {
      const { told, waits } = await replay([...classifierBlock('r1', cmd), result]);
      expect(waits).toEqual([]);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatch(/First judge it yourself: a call that, in ANY shape \(one plain command included\), removes or discards anything, sends anything off this Mac/);
      expect(told[0]).toMatch(/is NOT rewritten: it stays refused, and you say so in your reply/);
      expect(told[0]).toMatch(/your Super Agent when one started you/);
      expect(told[0]).toMatch(/Never ask anyone to allow it/);
      expect(told[0]).toContain(cmd);
    }
  });

  it('what the code itself knows stays refused (Claude Code\'s removal lock, a file tool into a system folder): told so outright, still no card', async () => {
    for (const frames of [
      [...safetyBlock('r1', 'echo $(cat a)', { circuit_breaker: 'dangerousRemoval' }), result],
      [call('w1', '/etc/hosts', 'Write'), rejected('w1', { source: 'config', reason_type: 'classifier' }, 'automode-blocked'), result],
    ]) {
      const { told, waits } = await replay(frames);
      expect(waits).toEqual([]);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatch(/This call stays refused, by design: do not get around it/);
      expect(told[0]).not.toMatch(/rewrite this call/i);
    }
  });

  it('several refusals in one turn: ONE turn names each call', async () => {
    const { told } = await replay([...classifierBlock('a', 'node s.mjs'), ...classifierBlock('b', 'rm -rf dist'), result]);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/2 of your calls were refused/);
    expect(told[0]).toMatch(/First judge each yourself/);
    expect(told[0]).toContain('The call was: node s.mjs');
    expect(told[0]).toContain('The call was: rm -rf dist');
  });

  it('told even when a later call ran (it may be the workaround); not when the SAME call ran after all', async () => {
    const moved = await replay([...classifierBlock('t1', 'git push origin main'), call('t2', 'git status'), accepted('t2'), result]);
    expect(moved.told).toHaveLength(1);
    expect((await replay([...classifierBlock('t1', 'node a.mjs'), call('t2', 'ls'), accepted('t2'), result])).told).toHaveLength(1);
    expect((await replay([...classifierBlock('t1', 'node a.mjs'), call('t2', 'node a.mjs'), accepted('t2'), result])).told).toEqual([]);
  });

  it('told once per call: the same call refused again in a later turn gets no second turn (no loop)', async () => {
    const { h, sid, told } = open();
    for (const f of [...classifierBlock('t1', 'node a.mjs'), result]) h.observe(f);
    await tick();
    for (const f of [...classifierBlock('t2', 'node a.mjs'), result]) h.observe(f);
    await tick();
    expect(told).toHaveLength(1);
    expect(getChat(sid)?.ownerWaits ?? []).toEqual([]);
  });

  it('no turn and no card: a turn he stopped, a plain chat, no live process, one that cannot hear it', async () => {
    const stopped = open();
    for (const f of classifierBlock('t1', 'node s.mjs')) stopped.h.observe(f);
    stopped.h.stopSettled();
    stopped.h.observe(result);
    await tick();
    expect(stopped.told).toEqual([]);
    expect(getChat(stopped.sid)?.ownerWaits ?? []).toEqual([]);
    const plain = await replay(stream('classifier-block.synthetic.jsonl'), { crew: false });
    expect([plain.told, plain.waits]).toEqual([[], []]);
    const gone = await replay([...classifierBlock('t1', 'node s.mjs'), result], { live: false });
    expect(gone.waits).toEqual([]);
    const deaf = open({ live: false });
    let hears = false;
    const heard: string[] = [];
    registerCrewHandle(deaf.sid, { sendServerTurn: (t: string) => { if (hears) heard.push(t); return hears; } });
    for (const f of [...classifierBlock('t1', 'node s.mjs'), result]) deaf.h.observe(f);
    await tick();
    expect(getChat(deaf.sid)?.ownerWaits ?? []).toEqual([]);
    // Not heard is not told: the same call refused again later is told then.
    hears = true;
    for (const f of [...classifierBlock('t2', 'node s.mjs'), result]) deaf.h.observe(f);
    await tick();
    expect(heard).toHaveLength(1);
  });

  it('nothing to tell: an accept, a hook deny, the decider\'s own no, auto mode\'s "no verdict", a dontAsk or plan envelope', async () => {
    for (const frames of [
      stream('auto.jsonl'), stream('auto-hook.jsonl'),
      [call('t1', 'rm -rf build'), rejected('t1', { source: 'hook', reason_type: 'hook' }), result],
      [call('t1', 'ls'), rejected('t1', { source: 'user', reason_type: 'user_reject' }, 'user-rejected'), result],
      [call('t1', 'ls'), rejected('t1', { source: 'config' }, 'interrupted'), result],
      [call('t1', 'node s.mjs'), rejected('t1', { source: 'config', reason_type: 'classifier' }, 'automode-blocked', 'The server-side auto mode classifier gave no verdict for Bash: a hook changed it.'), result],
    ]) {
      const { told, waits } = await replay(frames);
      expect([told, waits]).toEqual([[], []]);
    }
    for (const mode of ['dontAsk', 'plan']) expect((await replay(stream('dontask.jsonl'), { mode })).told).toEqual([]);
    const live = open({ mode: 'auto' });
    setChatPermissionMode(live.sid, 'dontAsk');
    for (const f of stream('dontask.jsonl')) live.h.observe(f);
    await tick();
    expect(live.told).toEqual([]);
  });
});

describe('refusalBoundary: only what the code itself knows (owner 2026-11-28: no word list)', () => {
  it.each([
    ['Bash', 'rm -rf build', null, null],
    ['Bash', 'git push origin main', null, null],
    ['Bash', 'echo $(cat a)', { circuit_breaker: 'dangerousRemoval' }, 'it removes files'],
    ['Bash', 'echo $(cat a)', { circuitBreaker: 'dangerousRemoval' }, 'it removes files'],
    ['Write', '/etc/hosts', null, 'it writes into a system folder'],
    ['Edit', '/Library/LaunchDaemons/a.plist', null, 'it writes into a system folder'],
    ['Write', '/Users/me/project/a.ts', null, null],
    ['Edit', '/private/tmp/a.ts', null, null],
    ['Write', '/var/folders/x/T/a.txt', null, null],
    ['Read', '/etc/hosts', null, null],
    ['mcp__vercel__deploy', '', null, null],
  ] as const)('%s %s', (tool, text, pd, want) => {
    const input = tool === 'Bash' ? { command: text } : tool.startsWith('mcp__') ? {} : { file_path: text };
    expect(refusalBoundary(tool, input, text, pd as Record<string, unknown> | null)).toBe(want);
  });

  it('the ordinary turn asks the agent to judge: removal, discard, outward, system folder or admin stays refused in any shape', () => {
    const t = refusedCallsText([{ tool: 'Bash', text: 'echo $(cat a)', boundary: null }]);
    expect(t).toMatch(/First judge it yourself: a call that, in ANY shape \(one plain command included\), removes or discards anything, sends anything off this Mac \(a push, publish, deploy, apply, upload, an email, a sync to a remote\), writes into a system folder or runs as the administrator, is NOT rewritten/);
    expect(t).toMatch(/Otherwise rewrite this call in a safer shape/);
  });

  it('an ordinary rewrite turn still forbids routing a removal, an outward step or a rule around the check', () => {
    expect(refusedCallsText([{ tool: 'Bash', text: 'echo $(cat a)', boundary: null }])).toMatch(/Never move a removal, a push, publish, deploy or upload, a secret, a file a safety check protects \(settings, hooks, shell rc files\), or what a settings rule refused into a script or another tool/);
  });

  it('the turn names no tool it cannot print', () => {
    expect(refusedCallsText([{ tool: 'bad tool\n', text: 'x', boundary: null }])).toMatch(/your tool call was refused/);
  });
});

describe('refusalSource — the mapping, total', () => {
  type Row = [string, Record<string, unknown> | null, Record<string, unknown> | null, string, string | null];
  const pd = (o: Record<string, unknown>): Record<string, unknown> => ({ permission_decision: { decision: 'reject', ...o } });
  const rows: Row[] = [
    ['accept', { permission_decision: { decision: 'accept', source: 'config' } }, null, 'auto', null],
    ['nothing', null, null, 'auto', null],
    ['hook', pd({ source: 'hook', reason_type: 'hook' }), null, 'auto', null],
    ['mode in dontAsk', pd({ source: 'config', reason_type: 'mode' }), null, 'dontAsk', null],
    ['mode in plan', pd({ source: 'config', reason_type: 'mode' }), null, 'plan', null],
    ['mode in auto', pd({ source: 'config', reason_type: 'mode' }), null, 'auto', 'mode'],
    ['user', pd({ source: 'user', reason_type: 'user_reject' }), null, 'auto', null],
    ['interrupted', { non_execution_kind: 'interrupted', ...pd({ source: 'config' }) }, null, 'auto', null],
    ['ask rule (user-rejected kind, config source)', { non_execution_kind: 'user-rejected', ...pd({ source: 'config' }) }, { decision_reason_type: 'rule' }, 'default', 'rule'],
    ['deny rule', pd({ source: 'config', reason_type: 'rule' }), null, 'default', 'rule'],
    ['classifier', pd({ source: 'config', reason_type: 'classifier' }), null, 'auto', 'classifier'],
    ['automode-blocked kind alone', { non_execution_kind: 'automode-blocked', ...pd({ source: 'config', reason_type: 'something' }) }, null, 'auto', 'classifier'],
    ['bridge event only', null, { decision_reason_type: 'bridge' }, 'auto', 'bridge'],
    ['event only, unknown', null, { decision_reason_type: 'novel' }, 'auto', 'unknown'],
    ['unknown', pd({ source: 'mystery' }), null, 'auto', 'unknown'],
    // Claude Code 2.1.325's built-in rm check reads `source: config` like a rule: told apart first.
    ['built-in safety check', pd({ source: 'config', reason_type: 'safetyCheck', circuit_breaker: 'dangerousRemoval' }), null, 'bypassPermissions', 'safety'],
    ['safety check, camelCase meta', pd({ source: 'config', reasonType: 'safetyCheck' }), null, 'auto', 'safety'],
    ['safety check, event words only', null, { decision_reason_type: 'novel', message: 'Permission for this command was denied by a built-in Claude Code safety check, not by the user.' }, 'auto', 'safety'],
  ];
  it.each(rows)('%s', (_name, meta, ev, mode, want) => {
    expect(refusalSource(meta, ev, mode)).toBe(want);
  });
});

describe('crew handles', () => {
  it('register, read, and an unregister that removes only its own handle', () => {
    const a = { sendServerTurn: vi.fn(() => true) };
    const b = { sendServerTurn: vi.fn(() => false) };
    expect(crewHandle('s1')).toBeNull();
    const offA = registerCrewHandle('s1', a);
    expect(crewHandle('s1')).toBe(a);
    const offB = registerCrewHandle('s1', b);
    offA();
    expect(crewHandle('s1')).toBe(b);
    expect(crewHandle('s1')?.sendServerTurn('x')).toBe(false);
    offB();
    expect(crewHandle('s1')).toBeNull();
    registerCrewHandle('s2', a);
    _resetChatRegistry();
    expect(crewHandle('s2')).toBeNull();
  });
});
