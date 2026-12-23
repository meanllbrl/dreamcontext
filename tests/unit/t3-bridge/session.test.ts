/**
 * The bridge session on T3's recorded Codex transcripts: what the chat client receives.
 * Every frame is parsed by the CLIENT's own `parseChatLine`, so these assert what the owner sees.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { parseChatLine } from '../../../dashboard/src/lib/chatProtocol.js';
import type { BridgeSession } from '../../../src/lib/t3-bridge/session.js';
import { isResult, openReplaySession, waitFor } from './replay-harness.js';
import { owedWordsRoute } from '../../../src/lib/t3-bridge/stdio.js';

const open: BridgeSession[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((s) => s.close())); });

const events = (frames: Record<string, unknown>[]) => frames.map((f) => parseChatLine(JSON.stringify(f))!);

describe('t3 bridge session (T3 replay)', () => {
  it('streams text as deltas BEFORE the message completes, then ends the turn with a result', async () => {
    const { session, frames } = await openReplaySession('simple');
    open.push(session);
    await session.send((await import('./replay-harness.js')).loadFixture('simple').prompt);
    await waitFor(() => frames.some(isResult));
    const kinds = events(frames).map((e) => e.kind);
    const firstDelta = kinds.indexOf('text-delta');
    const finalText = kinds.indexOf('assistant-text');
    expect(frames[0]).toMatchObject({ type: 'system', subtype: 'init', dc_tool: 'codex' });
    expect(firstDelta).toBeGreaterThan(-1);
    expect(finalText).toBeGreaterThan(firstDelta);
    const text = frames.filter((f) => f.type === 'assistant').map((f) => JSON.stringify(f)).join('');
    expect(text).toContain('fixture simple ok');
    const result = frames.find(isResult)!;
    expect(result).toMatchObject({ subtype: 'success', is_error: false });
    expect(String(result.session_id)).toMatch(/^[0-9a-f-]{20,}$/);
  });

  it('a hidden turn hands back its text and draws nothing, and the pane is not busy in it', async () => {
    const { session, frames, fixture } = await openReplaySession('simple');
    open.push(session);
    const pending = session.hiddenTurn(fixture.prompt);
    expect(session.busy).toBe(false);
    expect(await pending).toContain('fixture simple ok');
    expect(frames.filter((f) => f.type === 'assistant' || f.type === 'result' || f.type === 'stream_event')).toEqual([]);
  });

  it('asks an approval with the tool name and its input, and resumes on allow', async () => {
    const { session, frames, fixture } = await openReplaySession('tool_call_read_only_on_request', { mode: 'auto' }); // an on-request recording: Auto, where Codex asks (Bypass answers it itself)
    open.push(session);
    await session.send(fixture.prompt);
    await waitFor(() => frames.some((f) => f.type === 'control_request'));
    const ask = frames.find((f) => f.type === 'control_request')!;
    const req = ask.request as { subtype: string; tool_name: string; input: Record<string, unknown> };
    expect(req.subtype).toBe('can_use_tool');
    expect(req.tool_name).toBe('Bash');
    expect(String(req.input.command)).toContain('.codex-probe-write-action.txt');
    const ev = parseChatLine(JSON.stringify(ask))!;
    expect(ev.kind).toBe('permission-request');
    await session.answer(String(ask.request_id), { behavior: 'allow', updatedInput: req.input });
    await waitFor(() => frames.some(isResult));
    expect(frames.some((f) => f.type === 'user' && JSON.stringify(f).includes('tool_result'))).toBe(true);
  });

  it('asks a question as an AskUserQuestion card and maps the answer back to T3 question ids', async () => {
    const { session, frames, fixture } = await openReplaySession('plan_questions', { mode: 'plan' });
    open.push(session);
    await session.send(fixture.prompt);
    await waitFor(() => frames.some((f) => f.type === 'control_request'));
    const ask = frames.find((f) => f.type === 'control_request')!;
    const req = ask.request as { tool_name: string; input: { questions: Array<{ question: string; options: Array<{ label: string }> }> } };
    expect(req.tool_name).toBe('AskUserQuestion');
    expect(req.input.questions.length).toBeGreaterThan(0);
    expect(parseChatLine(JSON.stringify(ask))!.kind).toBe('question');
    const q = req.input.questions[0]!;
    await session.answer(String(ask.request_id), { behavior: 'allow', updatedInput: { questions: req.input.questions, answers: { [q.question]: q.options[0]!.label } } });
    await waitFor(() => frames.some(isResult));
    expect(JSON.stringify(frames.filter((f) => f.type === 'assistant'))).toContain('plan questions fixture complete');
  });

  it('a question turned down WITH a reason: the reason reaches the tool as its next message', async () => {
    // A card the server hands back (card-standalone.ts: it pointed at an example not on it) or
    // the owner's "Unclear? Ask again": the empty answer alone would tell the tool nothing.
    // answer() hands the words back; stdio routes them (owedWordsRoute: Codex steers them in,
    // ACP holds them to the turn's end, since it cannot take a message into a running turn).
    const deny = async (message: string): Promise<string | null> => {
      const { session, frames, fixture } = await openReplaySession('plan_questions', { mode: 'plan' });
      open.push(session);
      await session.send(fixture.prompt);
      await waitFor(() => frames.some((f) => f.type === 'control_request'));
      const ask = frames.find((f) => f.type === 'control_request')!;
      return session.answer(String(ask.request_id), { behavior: 'deny', message });
    };
    expect(await deny('Not shown to the owner: put the example on the card.'))
      .toBe('I did not pick an option. Not shown to the owner: put the example on the card.');
    // A plain dismissal ("Denied", the server's default) owes nothing.
    expect(await deny('Denied')).toBeNull();
  });

  it('owed words: an instance tool holds them while busy, Codex sends them now', () => {
    expect(owedWordsRoute('antigravity', true)).toBe('hold');
    expect(owedWordsRoute('antigravity', false)).toBe('send');
    expect(owedWordsRoute('codex', true)).toBe('send');
  });

  it('interrupts a running turn: the turn ends with an aborted result', async () => {
    const { session, frames, fixture } = await openReplaySession('turn_interrupt');
    open.push(session);
    await session.send(fixture.prompt);
    // The recorded turn is running once Codex acknowledged it (its turn id is known).
    await waitFor(() => session.busy && frames.length > 0);
    await new Promise((r) => setTimeout(r, 800));
    await session.interrupt();
    await waitFor(() => frames.some(isResult));
    expect(frames.find(isResult)).toMatchObject({ is_error: true, terminal_reason: 'aborted' });
  });

  it('draws a plan update as a TodoWrite card', async () => {
    const { session, frames, fixture } = await openReplaySession('todo_list');
    open.push(session);
    await session.send(fixture.prompt);
    await waitFor(() => frames.some(isResult));
    expect(frames.some((f) => JSON.stringify(f).includes('"name":"TodoWrite"'))).toBe(true);
  });

  it('measures context from contextUsage.usedTokens onto the assistant usage', async () => {
    const { session, frames, fixture } = await openReplaySession('todo_list');
    open.push(session);
    await session.send(fixture.prompt);
    await waitFor(() => frames.some(isResult));
    expect(session.wire.contextTokens).toBeGreaterThan(0);
    const result = frames.find(isResult) as { usage: { input_tokens: number } };
    expect(result.usage.input_tokens).toBe(session.wire.contextTokens);
  });
});

describe('t3 bridge card ids', () => {
  it('a card id fits the chat server answer gate (<= 200 chars) and maps back to T3', async () => {
    const { session, frames, fixture } = await openReplaySession('tool_call_read_only_on_request', { paneId: 'pane-ids', mode: 'auto' });
    open.push(session);
    await session.send(fixture.prompt);
    await waitFor(() => frames.some((f) => f.type === 'control_request'));
    const ask = frames.find((f) => f.type === 'control_request')!;
    expect(String(ask.request_id).length).toBeLessThanOrEqual(200);
    expect(String(ask.request_id)).toMatch(/^t3r-\d+$/);
    expect(session.wire.t3RequestId(String(ask.request_id))).toMatch(/^runtime-request:/);
  });
});

describe('t3 bridge secrets', () => {
  it('no environment secret reaches a frame, and T3 writes no provider log of its own', async () => {
    const SECRET = 'sk-fake-test-0000000000000000000000000000';
    const { session, frames, fixture, stateRoot } = await openReplaySession('tool_call_read_only_on_request', {
      paneId: 'pane-secrets', mode: 'auto', env: { OPENAI_API_KEY: SECRET, GITHUB_TOKEN: SECRET },
    });
    open.push(session);
    await session.send(fixture.prompt);
    await waitFor(() => frames.some((f) => f.type === 'control_request'));
    const ask = frames.find((f) => f.type === 'control_request')!;
    await session.answer(String(ask.request_id), { behavior: 'allow' });
    await waitFor(() => frames.some(isResult));
    expect(JSON.stringify(frames)).not.toContain(SECRET);
    const { readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const logs = join(stateRoot, 'logs');
    if (process.platform !== 'win32') expect(statSync(logs).mode & 0o777).toBe(0o700); // Windows has no POSIX mode bits
    expect(readdirSync(join(logs, 'provider'))).toEqual([]);
  });
});

describe('t3 bridge effort', () => {
  it('a live effort switch rides the next turn as reasoningEffort', async () => {
    const { session } = await openReplaySession('simple', { paneId: 'pane-effort' });
    open.push(session);
    session.setEffort('high');
    const policy = session.policy();
    expect(policy.runtimeMode).toBeDefined();
    expect(JSON.stringify((session as unknown as { modelSelection: () => unknown }).modelSelection())).toContain('"value":"high"');
  });
});

describe('t3 bridge turn edges', () => {
  it('a Stop sent the instant after a send still stops the turn', async () => {
    const { session, frames, fixture } = await openReplaySession('turn_interrupt', { paneId: 'pane-fast-stop' });
    open.push(session);
    // As the stdio loop orders them: the send is handled, then the Stop, before Codex reported running.
    await session.send(fixture.prompt);
    await session.interrupt();
    await waitFor(() => frames.some(isResult));
    expect(frames.find(isResult)).toMatchObject({ is_error: true, terminal_reason: 'aborted' });
  });
});
