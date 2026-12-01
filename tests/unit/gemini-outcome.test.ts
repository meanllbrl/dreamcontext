/**
 * Gemini's one classifier (plan gemini-esitlik D5, criterion 5): the capacity reply and the quota
 * reply are refusals only when the whole reply IS the refusal; a reply that quotes either is
 * success. The bridge's wire never reports one as a finished turn, and the bridge marks a
 * capacity-refused model for 15 minutes (C5).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  GEMINI_CAPACITY_RE, classifyGemini, geminiCapacityReply, geminiFailureKind, geminiQuotaReply,
} from '../../src/lib/agent-runtime/adapters/gemini/outcome.js';
import { capacityUntil } from '../../src/lib/agent-runtime/core/capacity.js';
import { antigravityFailureKind, antigravityQuotaReply, ToWire } from '../../src/lib/t3-bridge/to-wire.js';
import { antigravityQuotaReply as runQuotaReply } from '../../src/lib/t3-bridge/run.js';

const F = JSON.parse(readFileSync(resolve(import.meta.dirname, '../fixtures/gemini/refusals.json'), 'utf-8')) as {
  capacity: { reply: string; model: string; failure: string; failureModel: string };
  quota: { reply: string; resetMs: number; failure: string };
  ok: string;
  signedOut: string;
};
const NOW = Date.UTC(2026, 10, 29, 18, 3);

describe('classifyGemini (D5)', () => {
  it('reads a plain answer as success', () => {
    expect(classifyGemini({ text: F.ok, exitCode: 0 })).toEqual({ kind: 'success' });
  });

  it('reads the 29 Nov capacity sentence as capacity, naming the model the server named', () => {
    expect(classifyGemini({ text: F.capacity.reply, exitCode: 0, model: 'ignored' })).toEqual({ kind: 'capacity', model: F.capacity.model });
    expect(classifyGemini({ text: `${F.capacity.reply}.`, exitCode: 0 })).toEqual({ kind: 'capacity', model: F.capacity.model });
    expect(GEMINI_CAPACITY_RE.exec(F.capacity.reply)?.[1]).toBe(F.capacity.model);
  });

  it('reads the quota reply as a limit with its reset', () => {
    expect(classifyGemini({ text: F.quota.reply, exitCode: 0, now: NOW })).toEqual({ kind: 'limit', resetsAt: NOW + F.quota.resetMs });
    expect(classifyGemini({ text: 'Usage Limit Reached', exitCode: 0 })).toEqual({ kind: 'limit', resetsAt: null });
  });

  it('a reply that quotes either sentence is success', () => {
    const quoting = [
      `The log says "${F.capacity.reply}", which was yesterday; today every turn answered and here is the summary.`,
      `Earlier the account said: ${F.quota.reply} That has passed; the work you asked for is below.`,
      `I changed the retry so that when the server says ${F.capacity.reply} we try the next model.`,
    ];
    for (const text of quoting) expect(classifyGemini({ text, exitCode: 0 }).kind, text).toBe('success');
    expect(classifyGemini({ text: `${'word '.repeat(150)}${F.capacity.reply}`, exitCode: 0 }).kind).toBe('success');
  });

  it('reads the failure forms by their words: capacity, limit, signed out, else an error', () => {
    expect(classifyGemini({ text: F.capacity.failure, exitCode: 1 })).toEqual({ kind: 'capacity', model: F.capacity.failureModel });
    expect(classifyGemini({ text: F.quota.failure, exitCode: 1 })).toEqual({ kind: 'limit', resetsAt: null });
    expect(classifyGemini({ text: F.signedOut, exitCode: 1 })).toEqual({ kind: 'signed-out' });
    expect(classifyGemini({ text: '', stderr: 'network reset', exitCode: 1 })).toEqual({ kind: 'error', text: 'network reset' });
    // A clean exit is judged by its whole reply only: a quota word in an answer is no limit.
    expect(classifyGemini({ text: 'The API quota for this project is 100 requests per minute.', exitCode: 0 }).kind).toBe('success');
  });

  it('the failure kind checks capacity first and keeps the old limit and sign-in words', () => {
    expect(geminiFailureKind(F.capacity.failure)).toBe('capacity');
    expect(geminiFailureKind('429 RESOURCE_EXHAUSTED: quota')).toBe('limit');
    expect(geminiFailureKind('Please sign into your account')).toBe('signed-out');
    expect(geminiFailureKind('assigning the design input failed')).toBeNull();
    expect(antigravityFailureKind(F.capacity.failure)).toBe('capacity');
  });

  it('the two old quota readers are the one classifier now', () => {
    expect(antigravityQuotaReply(F.quota.reply, NOW)).toEqual({ resetsAtMs: NOW + F.quota.resetMs });
    expect(runQuotaReply(F.quota.reply, NOW)).toEqual({ resetsAtMs: NOW + F.quota.resetMs });
    expect(geminiQuotaReply(F.capacity.reply, NOW)).toBeNull();
    expect(geminiCapacityReply(F.quota.reply)).toBeNull();
    expect(runQuotaReply(F.capacity.reply, NOW)).toBeNull();
  });
});

describe('the wire never reports a Gemini refusal reply as a finished turn (criterion 5)', () => {
  const turn = (text: string, model = 'gemini-4-hydrogen-high') => {
    const w = new ToWire({ tool: 'antigravity', model, cwd: '/p', permissionMode: 'auto' });
    w.translate({ type: 'provider_turn.updated', providerTurn: { status: 'running' } } as never, NOW);
    w.translate({ type: 'turn_item.updated', turnItem: { id: 'a', type: 'assistant_message', status: 'completed', streaming: false, text } } as never, NOW);
    return w.translate({ type: 'turn.terminal', status: 'completed', failure: null } as never, NOW).find((f) => f.type === 'result')!;
  };

  it('a capacity reply is an error with dc_capacity, never a limit', () => {
    const r = turn(F.capacity.reply);
    expect([r.is_error, r.subtype]).toEqual([true, 'error_during_execution']);
    expect(r.dc_capacity).toEqual({ model: F.capacity.model });
    expect(r.dc_limit).toBeUndefined();
  });

  it('a quota reply is an error with dc_limit', () => {
    const r = turn(F.quota.reply);
    expect(r.is_error).toBe(true);
    expect(r.dc_limit).toEqual({ resetsAtMs: NOW + F.quota.resetMs });
  });

  it('a reply quoting the capacity sentence is a finished turn', () => {
    const r = turn(`The server said "${F.capacity.reply}" yesterday; today it answered, so nothing needs a retry and the report is below.`);
    expect([r.is_error, r.subtype, r.dc_capacity]).toEqual([false, 'success', undefined]);
  });

  it('a failed turn naming capacity carries dc_capacity', () => {
    const w = new ToWire({ tool: 'antigravity', model: 'gemini-3.8-flash-medium', cwd: '/p', permissionMode: 'auto' });
    w.translate({ type: 'provider_turn.updated', providerTurn: { status: 'running' } } as never, NOW);
    const r = w.translate({ type: 'turn.terminal', status: 'failed', failure: { message: F.capacity.failure } } as never, NOW).find((f) => f.type === 'result')!;
    expect(r.is_error).toBe(true);
    expect(r.dc_capacity).toEqual({ model: F.capacity.failureModel });
    expect(r.dc_limit).toBeUndefined();
  });

  it('Codex is untouched: a reply that looks like a Gemini refusal is a Codex answer', () => {
    const w = new ToWire({ tool: 'codex', model: 'gpt', cwd: '/p', permissionMode: 'auto' });
    w.translate({ type: 'provider_turn.updated', providerTurn: { status: 'running' } } as never, NOW);
    w.translate({ type: 'turn_item.updated', turnItem: { id: 'a', type: 'assistant_message', status: 'completed', streaming: false, text: F.capacity.reply } } as never, NOW);
    const r = w.translate({ type: 'turn.terminal', status: 'completed', failure: null } as never, NOW).find((f) => f.type === 'result')!;
    expect([r.is_error, r.dc_capacity]).toEqual([false, undefined]);
  });
});

describe('the capacity mark (C5)', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-gem-mark-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('marks the exact model id for 15 minutes on that account, never another', async () => {
    const { markCapacity } = await import('../../src/lib/agent-runtime/core/capacity.js');
    expect(markCapacity('gemini', 'primary', F.capacity.model, { home, now: NOW })).not.toBeNull();
    expect(capacityUntil('gemini', 'primary', F.capacity.model, { home, now: NOW })).toBe(NOW + 15 * 60_000);
    expect(capacityUntil('gemini', 'acct-other', F.capacity.model, { home, now: NOW })).toBeNull();
    expect(capacityUntil('gemini', 'primary', 'gemini-3.8-flash-high', { home, now: NOW })).toBeNull();
  });
});
