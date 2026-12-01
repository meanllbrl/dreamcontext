/**
 * Unit tests for agent-chat.ts's transcript-history replay (`parseTranscriptHistory`) and
 * the client control-id gate (`sanitizeControlId`) — task_nQb0y85X follow-up work (resumed
 * chats replay their transcript; rewind targets a user entry's transcript uuid). Fixture
 * lines mirror real `~/.claude/projects/<slug>/<uuid>.jsonl` entries observed on CLI
 * 2.1.218 (session scratchpad spikes, 2026-07-24).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  parseTranscriptHistory, sanitizeControlId, sanitizeSubagentId, handleAgentChatHistory,
} from '../../src/server/routes/agent-chat.js';

const U1 = '13b74217-a64f-4902-a275-2a4c3dd2d67d';
const U2 = '6f345b66-c54e-4978-9011-b6d0f3225b6f';

const jsonl = (entries: unknown[]) => entries.map((e) => JSON.stringify(e)).join('\n') + '\n';

describe('parseTranscriptHistory', () => {
  it('replays user text, assistant text/thinking, and merged tool_use+tool_result in order', () => {
    const raw = jsonl([
      { type: 'user', uuid: U1, message: { role: 'user', content: [{ type: 'text', text: 'Write hi to /tmp/x.txt' }] } },
      { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'plan', signature: 's' }] } },
      { type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_01', name: 'Write', input: { file_path: '/tmp/x.txt' } }] } },
      { type: 'user', uuid: U2, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: 'wrote 2 bytes', is_error: false }] } },
      { type: 'assistant', uuid: 'a3', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
    ]);
    expect(parseTranscriptHistory(raw)).toEqual([
      { kind: 'user', uuid: U1, text: 'Write hi to /tmp/x.txt' },
      { kind: 'thinking', text: 'plan' },
      { kind: 'tool', toolUseId: 'toolu_01', name: 'Write', input: { file_path: '/tmp/x.txt' }, status: 'done', result: 'wrote 2 bytes' },
      { kind: 'text', text: 'Done.' },
    ]);
  });

  it('an is_error tool_result flips the merged card to error', () => {
    const raw = jsonl([
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_02', name: 'Bash', input: { command: 'false' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_02', content: 'exit 1', is_error: true }] } },
    ]);
    const [tool] = parseTranscriptHistory(raw);
    expect(tool).toMatchObject({ kind: 'tool', toolUseId: 'toolu_02', status: 'error', result: 'exit 1' });
  });

  it('skips what a human never typed: meta/synthetic entries and <…>-wrapped command/reminder stubs', () => {
    const raw = jsonl([
      { type: 'user', uuid: 'm1', isMeta: true, message: { role: 'user', content: 'Caveat: the messages below…' } },
      { type: 'user', uuid: 'm2', isSynthetic: true, message: { role: 'user', content: [{ type: 'text', text: '[Your previous response had no visible output.]' }] } },
      { type: 'user', uuid: 'm3', message: { role: 'user', content: '<local-command-stdout>Set model to sonnet</local-command-stdout>' } },
      { type: 'user', uuid: 'm4', message: { role: 'user', content: [{ type: 'text', text: '<command-name>/effort</command-name>' }] } },
      { type: 'user', uuid: U1, message: { role: 'user', content: 'a real question' } },
    ]);
    expect(parseTranscriptHistory(raw)).toEqual([{ kind: 'user', uuid: U1, text: 'a real question' }]);
  });

  it("skips a SUB-AGENT's inlined turns (isSidechain) — a resumed chat must not replay another agent's tool calls as its own", () => {
    // CLI 2.1.220 keeps sub-agent turns in `<uuid>/subagents/agent-<taskId>.jsonl`, so a
    // current main transcript has none of these; an OLDER CLI inlined them, and replaying one
    // would reproduce on resume exactly the leak the live stream path had.
    const raw = jsonl([
      { type: 'user', uuid: U1, message: { role: 'user', content: 'audit the repo with 3 agents' } },
      { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: "I'll start by listing the files." }] } },
      { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_sub', name: 'Bash', input: { command: 'ls' } }] } },
      { type: 'user', isSidechain: true, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_sub', content: 'a.ts' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'All three agents finished.' }] } },
    ]);
    expect(parseTranscriptHistory(raw)).toEqual([
      { kind: 'user', uuid: U1, text: 'audit the repo with 3 agents' },
      { kind: 'text', text: 'All three agents finished.' },
    ]);
  });

  it('tolerates foreign entry types, malformed lines, and blank lines (an append-only log written by another program)', () => {
    const raw = [
      JSON.stringify({ type: 'summary', summary: 'A chat about x', leafUuid: 'x' }),
      JSON.stringify({ type: 'file-history-snapshot', messageId: 'x', snapshot: {} }),
      '{ not json',
      '',
      JSON.stringify({ type: 'user', uuid: U1, message: { role: 'user', content: 'hello' } }),
    ].join('\n');
    expect(parseTranscriptHistory(raw)).toEqual([{ kind: 'user', uuid: U1, text: 'hello' }]);
  });

  it('replays a STEERED owner message: the CLI stores a mid-turn user frame as a queued_command attachment (measured on claude 2.1.304)', () => {
    // The shape a real steered stream-json session wrote (plan r4 E7): the event turn's user
    // entry, a tool round, then the owner's folded message as an attachment, then one reply.
    const raw = jsonl([
      { type: 'user', uuid: U1, message: { role: 'user', content: [{ type: 'text', text: '[super events] batch=b-1 items=1\n- item=q-1 child=c1 event=done status=idle' }] } },
      { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_09', name: 'Bash', input: { command: 'dreamcontext super brief c1 "x"' } }] } },
      { type: 'user', uuid: 'u2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_09', content: 'ok' }] } },
      { type: 'attachment', uuid: U2, attachment: { type: 'queued_command', prompt: [{ type: 'text', text: 'Also check the login page' }], source_uuid: 's', delivery_id: 'd' } },
      { type: 'queue-operation', operation: 'remove', content: 'Also check the login page' },
      { type: 'attachment', uuid: 'x1', attachment: { type: 'queued_command', prompt: '<cross-session-message from="x">hi</cross-session-message>' } },
      { type: 'attachment', uuid: 'x2', attachment: { type: 'queued_command', prompt: [{ type: 'text', text: '[delegated-session event] session=s vault=v status=idle' }] } },
      { type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }] } },
    ]);
    const items = parseTranscriptHistory(raw);
    expect(items.filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text)).toEqual([
      '[super events] batch=b-1 items=1\n- item=q-1 child=c1 event=done status=idle',
      'Also check the login page',
      '[delegated-session event] session=s vault=v status=idle',
    ]);
    // Order kept: the steered message sits after the tool round and before the reply.
    expect(items.map((i) => i.kind)).toEqual(['user', 'tool', 'user', 'user', 'text']);
    expect(items[2]).toEqual({ kind: 'user', uuid: U2, text: 'Also check the login page' });
  });

  it('truncates oversized tool results instead of shipping hundreds of KB into the seed payload', () => {
    const raw = jsonl([
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_03', name: 'Read', input: {} }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_03', content: 'x'.repeat(20000) }] } },
    ]);
    const [tool] = parseTranscriptHistory(raw);
    expect(typeof tool.result).toBe('string');
    expect((tool.result as string).length).toBeLessThan(5000);
    expect(tool.result as string).toContain('[truncated]');
  });

  it('caps the replay at the transcript TAIL (the last 500 items), never the head', () => {
    const entries = Array.from({ length: 600 }, (_, i) => (
      { type: 'user', uuid: U1, message: { role: 'user', content: `message ${i}` } }
    ));
    const items = parseTranscriptHistory(jsonl(entries));
    expect(items).toHaveLength(500);
    expect(items[0].text).toBe('message 100');
    expect(items[499].text).toBe('message 599');
  });

  it('carries each row\'s own time (a tool\'s start and its result\'s), and none when the row has none', () => {
    const at = (s: number) => new Date(Date.UTC(2026, 8, 27, 10, 0, s)).toISOString();
    const raw = jsonl([
      { type: 'user', uuid: U1, timestamp: at(0), message: { role: 'user', content: 'develop it' } },
      { type: 'assistant', uuid: 'a1', timestamp: at(5), message: { role: 'assistant', content: [
        { type: 'text', text: 'Launching.' }, { type: 'tool_use', id: 'toolu_01', name: 'Bash', input: { command: 'ls' } },
      ] } },
      { type: 'user', uuid: U2, timestamp: at(9), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: 'ok' }] } },
      { type: 'assistant', uuid: 'a2', timestamp: 'not a time', message: { role: 'assistant', content: [{ type: 'text', text: 'Undated.' }] } },
    ]);
    const items = parseTranscriptHistory(raw);
    expect(items.map((i) => [i.kind, i.at, i.endAt])).toEqual([
      ['user', Date.parse(at(0)), undefined],
      ['text', Date.parse(at(5)), undefined],
      ['tool', Date.parse(at(5)), Date.parse(at(9))],
      ['text', undefined, undefined],
    ]);
    expect('at' in items[3]).toBe(false);
  });
});

describe('sanitizeControlId', () => {
  it('passes short token-charset ids through verbatim (they must round-trip for ack matching)', () => {
    expect(sanitizeControlId('sm-chat-1-2')).toBe('sm-chat-1-2');
    expect(sanitizeControlId('rw_ABC-123')).toBe('rw_ABC-123');
  });

  it('rejects everything else to empty (whitespace, injection chars, oversized, non-strings)', () => {
    expect(sanitizeControlId('has space')).toBe('');
    expect(sanitizeControlId('quote"inject')).toBe('');
    expect(sanitizeControlId('x'.repeat(65))).toBe('');
    expect(sanitizeControlId('')).toBe('');
    expect(sanitizeControlId(42)).toBe('');
    expect(sanitizeControlId(undefined)).toBe('');
  });
});

// ─── sanitizeSubagentId (state-9 drill-in follow-up) ────────────────────────────────

describe('sanitizeSubagentId', () => {
  it('passes a task-id-shaped token through verbatim', () => {
    expect(sanitizeSubagentId('ab12cd34')).toBe('ab12cd34');
    expect(sanitizeSubagentId('AB12-cd34')).toBe('AB12-cd34');
  });

  it('rejects traversal and other unsafe input to empty', () => {
    expect(sanitizeSubagentId('../escape')).toBe('');
    expect(sanitizeSubagentId('a/b')).toBe('');
    expect(sanitizeSubagentId('a\0b')).toBe('');
    expect(sanitizeSubagentId('has space')).toBe('');
    expect(sanitizeSubagentId('x'.repeat(129))).toBe('');
    expect(sanitizeSubagentId('')).toBe('');
    expect(sanitizeSubagentId(null)).toBe('');
  });
});

// ─── handleAgentChatHistory — subagent sidechain drill-in ──────────────────────────
//
// Claude Code writes each dispatched sub-agent's own turns to
// `~/.claude/projects/<slug>/<conversationUuid>/subagents/agent-<taskId>.jsonl` (spike-
// verified, CLI 2.1.218). These tests fake that layout under a scratch HOME and drive the
// real handler end-to-end (not just the pure parser) to prove the server-side derivation.

function makeRes(): { res: ServerResponse; status: () => number; body: () => any } {
  let statusCode = 0;
  let responseBody: unknown = null;
  const res = {
    writeHead(code: number) { statusCode = code; },
    end(data: string) { try { responseBody = JSON.parse(data); } catch { responseBody = data; } },
    setHeader() {},
  } as unknown as ServerResponse;
  return { res, status: () => statusCode, body: () => responseBody as any };
}

function makeReq(url: string): IncomingMessage {
  return { url, headers: {} } as unknown as IncomingMessage;
}

describe('handleAgentChatHistory — subagent param (sidechain transcript)', () => {
  const CONVERSATION = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
  const TASK_ID = 'task-42';
  let tmpHome: string;
  let originalHome: string | undefined;
  let contextRoot: string;

  beforeEach(() => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    tmpHome = join(tmpdir(), `dc-chat-history-subagent-${stamp}`);
    const projectDir = join(tmpHome, '.claude', 'projects', 'my-slug');
    mkdirSync(projectDir, { recursive: true });
    // The parent conversation's own transcript — its EXISTENCE + filename is what the
    // sidechain path derives from (findFirstTranscriptPath + basename), never a
    // client-supplied path.
    writeFileSync(join(projectDir, `${CONVERSATION}.jsonl`), '{"type":"user","message":{"role":"user","content":"hi"}}\n', 'utf-8');

    const subagentsDir = join(projectDir, CONVERSATION, 'subagents');
    mkdirSync(subagentsDir, { recursive: true });
    const sidechainLines = [
      // Plain-STRING user content (not an array) — the shape the finding flagged;
      // parseTranscriptHistory must already tolerate this (verified below).
      { type: 'user', uuid: 'sc1', isSidechain: true, agentId: TASK_ID, message: { role: 'user', content: 'Plain string sub-agent instruction' } },
      // An 'attachment' sidechain entry — must be skipped, not just ignored-with-a-warning.
      { type: 'attachment', uuid: 'sc2', isSidechain: true, agentId: TASK_ID, message: { role: 'user', content: 'ignored binary attachment' } },
      { type: 'assistant', uuid: 'sc3', isSidechain: true, agentId: TASK_ID, message: { role: 'assistant', content: [{ type: 'text', text: 'Sub-agent reply' }] } },
    ];
    writeFileSync(
      join(subagentsDir, `agent-${TASK_ID}.jsonl`),
      sidechainLines.map((l) => JSON.stringify(l)).join('\n') + '\n',
      'utf-8',
    );

    contextRoot = join(tmpHome, 'vault', '_dream_context');
    originalHome = process.env.HOME;
    process.env.HOME = tmpHome;
    process.env.DREAMCONTEXT_DESKTOP = '1';
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    delete process.env.DREAMCONTEXT_DESKTOP;
    rmSync(tmpHome, { recursive: true, force: true });
  });

  it('replays the derived sidechain transcript, tolerating plain-string user content and skipping attachment entries', async () => {
    const { res, status, body } = makeRes();
    await handleAgentChatHistory(
      makeReq(`/api/agent/chat-history?claudeId=${CONVERSATION}&subagent=${TASK_ID}`),
      res, {}, contextRoot,
    );
    expect(status()).toBe(200);
    expect(body().items).toEqual([
      { kind: 'user', uuid: 'sc1', text: 'Plain string sub-agent instruction' },
      { kind: 'text', text: 'Sub-agent reply' },
    ]);
  });

  it('returns items:[] when the sidechain file does not exist yet (not-flushed degrade path)', async () => {
    const { res, status, body } = makeRes();
    await handleAgentChatHistory(
      makeReq(`/api/agent/chat-history?claudeId=${CONVERSATION}&subagent=never-ran`),
      res, {}, contextRoot,
    );
    expect(status()).toBe(200);
    expect(body().items).toEqual([]);
  });

  // A Codex/Antigravity chat's sub-agent (TABLO row 41): the bridge's own step log, by thread.
  const BRIDGE_THREAD = '0b1c2d3e-4f50-4617-8899-aabbccddeeff';
  function bridgeRollout(): void {
    const dir = join(tmpHome, '.codex', 'sessions', '2026', '11', '02');
    mkdirSync(dir, { recursive: true });
    const meta = { type: 'session_meta', payload: { id: BRIDGE_THREAD, cwd: join(tmpHome, 'vault') } };
    const said = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'the parent chat' }] } };
    writeFileSync(join(dir, `rollout-2026-11-02T01-00-00-${BRIDGE_THREAD}.jsonl`), `${JSON.stringify(meta)}\n${JSON.stringify(said)}\n`);
  }

  it("serves a bridge sub-agent's own steps, for its own project only", async () => {
    const { appendSubagentStep } = await import('../../src/lib/t3-bridge/subagent-log.js');
    mkdirSync(join(tmpHome, 'vault'), { recursive: true });
    appendSubagentStep(tmpHome, BRIDGE_THREAD, join(tmpHome, 'vault'), 't3-abc', { type: 'assistant', message: { content: [{ type: 'text', text: 'the sub-agent said' }] } });
    const { res, body } = makeRes();
    await handleAgentChatHistory(makeReq(`/api/agent/chat-history?claudeId=${BRIDGE_THREAD}&subagent=t3-abc`), res, {}, contextRoot);
    expect(body().items).toEqual([expect.objectContaining({ kind: 'text', text: 'the sub-agent said' })]);
    const other = makeRes();
    await handleAgentChatHistory(makeReq(`/api/agent/chat-history?claudeId=${BRIDGE_THREAD}&subagent=t3-abc`), other.res, {}, join(tmpHome, 'elsewhere', '_dream_context'));
    expect(other.body().items).toEqual([]);
  });

  it('a bridge sub-agent with no steps logged shows nothing, never the parent chat', async () => {
    bridgeRollout();
    const { res, body } = makeRes();
    await handleAgentChatHistory(makeReq(`/api/agent/chat-history?claudeId=${BRIDGE_THREAD}&subagent=t3-none`), res, {}, contextRoot);
    expect(body().items).toEqual([]);
  });

  it('returns the PARENT transcript (unaffected) when no subagent param is given', async () => {
    const { res, status, body } = makeRes();
    await handleAgentChatHistory(makeReq(`/api/agent/chat-history?claudeId=${CONVERSATION}`), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body().items).toEqual([{ kind: 'user', text: 'hi' }]);
  });

  // Plan canli-veri-katmani C4: a poll that names the rev it holds gets `unchanged`, no items.
  it('answers unchanged for the current rev, new items once the transcript grows', async () => {
    const url = `/api/agent/chat-history?claudeId=${CONVERSATION}`;
    const first = makeRes();
    await handleAgentChatHistory(makeReq(url), first.res, {}, contextRoot);
    const rev = first.body().rev as string;
    expect(rev).toMatch(/^[0-9a-f]+:[0-9]+:[0-9]+:[0-9]+$/);
    const same = makeRes();
    await handleAgentChatHistory(makeReq(`${url}&since=${rev}`), same.res, {}, contextRoot);
    expect(same.body()).toEqual({ items: [], unchanged: true, rev });
    appendFileSync(join(tmpHome, '.claude', 'projects', 'my-slug', `${CONVERSATION}.jsonl`), '{"type":"assistant","message":{"content":[{"type":"text","text":"yo"}]}}\n');
    const grown = makeRes();
    await handleAgentChatHistory(makeReq(`${url}&since=${rev}`), grown.res, {}, contextRoot);
    expect(grown.body().unchanged).toBeUndefined();
    expect(grown.body().items).toEqual([{ kind: 'user', text: 'hi' }, { kind: 'text', text: 'yo' }]);
    expect(grown.body().rev).not.toBe(rev);
    // A malformed since is no rev: the full answer.
    const bad = makeRes();
    await handleAgentChatHistory(makeReq(`${url}&since=../x`), bad.res, {}, contextRoot);
    expect(bad.body().items).toHaveLength(2);
  });

  it('the sub-agent drill-in answers unchanged for its own rev', async () => {
    const url = `/api/agent/chat-history?claudeId=${CONVERSATION}&subagent=${TASK_ID}`;
    const first = makeRes();
    await handleAgentChatHistory(makeReq(url), first.res, {}, contextRoot);
    const rev = first.body().rev as string;
    const same = makeRes();
    await handleAgentChatHistory(makeReq(`${url}&since=${rev}`), same.res, {}, contextRoot);
    expect(same.body()).toEqual({ items: [], unchanged: true, rev });
  });
});

describe('earlier=<ms>: the conversations a handoff chain took over (ajanda-baglar)', () => {
  const HOME0 = process.env.HOME;
  let home = '';
  let ctx = '';
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  const C = '33333333-3333-4333-8333-333333333333';
  const line = (uuid: string, text: string, iso: string) => ({ type: 'user', uuid, timestamp: iso, message: { role: 'user', content: text } });
  beforeEach(() => {
    home = join(tmpdir(), `chat-earlier-${process.pid}-${Date.now()}`);
    const proj = join(home, '.claude', 'projects', '-x');
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, `${A}.jsonl`), jsonl([line('a1', 'first conversation', '2026-11-26T01:00:00.000Z')]));
    writeFileSync(join(proj, `${B}.jsonl`), jsonl([line('b1', 'second conversation', '2026-11-26T08:00:00.000Z')]));
    writeFileSync(join(proj, `${C}.jsonl`), jsonl([line('c1', 'third conversation', '2026-11-26T15:00:00.000Z')]));
    ctx = join(home, 'vault', '_dream_context');
    mkdirSync(join(ctx, 'state'), { recursive: true });
    writeFileSync(join(ctx, 'state', '.handoff-log.jsonl'), [
      { fromSession: A, toSession: B, at: 'x', consumedAt: 'x', title: '', contextTokens: null },
      { fromSession: B, toSession: C, at: 'x', consumedAt: 'x', title: '', contextTokens: null },
      { fromSession: C, toSession: C, at: 'x', consumedAt: 'x', title: '', contextTokens: null },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    process.env.HOME = home;
    process.env.DREAMCONTEXT_DESKTOP = '1';
  });
  afterEach(() => { process.env.HOME = HOME0; delete process.env.DREAMCONTEXT_DESKTOP; rmSync(home, { recursive: true, force: true }); });

  async function get(q: string): Promise<{ items: Array<{ text?: string }> }> {
    let body = '';
    const res = { writeHead: () => res, setHeader: () => undefined, end: (b?: string) => { body = b ?? ''; } } as unknown as ServerResponse;
    const req = { url: `/api/agent/chat-history?${q}`, headers: { host: '127.0.0.1' }, socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage;
    await handleAgentChatHistory(req, res, {}, ctx);
    return JSON.parse(body || '{}');
  }

  it('walks back only as far as the time asked for, oldest first, never the conversation itself', async () => {
    const one = await get(`claudeId=${C}&earlier=${Date.parse('2026-11-26T09:00:00.000Z')}`);
    expect(one.items.map((i) => i.text)).toEqual(['second conversation']);
    const two = await get(`claudeId=${C}&earlier=${Date.parse('2026-11-26T02:00:00.000Z')}`);
    expect(two.items.map((i) => i.text)).toEqual(['first conversation', 'second conversation']);
    // The start of the chain: nothing earlier.
    expect((await get(`claudeId=${A}&earlier=1`)).items).toEqual([]);
    // Without earlier=, the conversation itself as before.
    expect((await get(`claudeId=${C}`)).items.map((i) => i.text)).toEqual(['third conversation']);
    // A malformed time reads nothing.
    expect((await get(`claudeId=${C}&earlier=abc`)).items).toEqual([]);
  });

  it('every word of a long conversation, past the 500-row cap, and its own words before `before`', async () => {
    const proj = join(home, '.claude', 'projects', '-x');
    const t0 = Date.parse('2026-11-26T08:00:00.000Z');
    const rows: unknown[] = [line('b0', 'the very first ask', new Date(t0).toISOString())];
    // 700 tool rows after it: the plain history keeps only the newest 500 rows.
    for (let i = 0; i < 700; i++) {
      rows.push({ type: 'assistant', timestamp: new Date(t0 + 1000 + i).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: `tu${i}`, name: 'Bash', input: {} }] } });
    }
    writeFileSync(join(proj, `${B}.jsonl`), jsonl(rows));
    writeFileSync(join(proj, `${C}.jsonl`), jsonl(rows.map((r) => ({ ...(r as object) }))));
    expect((await get(`claudeId=${B}`)).items.some((i) => i.text === 'the very first ask')).toBe(false);
    // From the conversation after it, asked for a time before both: its own first ask and its
    // predecessor's (past that one's cap), back to the conversation that holds the time.
    const fromC = await get(`claudeId=${C}&earlier=${t0 - 1}&before=${t0 + 900}`);
    expect(fromC.items.map((i) => i.text)).toEqual(['first conversation', 'the very first ask', 'the very first ask']);
    // A time its own words already reach: no walk.
    expect((await get(`claudeId=${C}&earlier=${t0}&before=${t0 + 900}`)).items.map((i) => i.text)).toEqual(['the very first ask']);
    expect(fromC.items.every((i) => (i as { kind?: string }).kind === 'user' || (i as { kind?: string }).kind === 'text')).toBe(true);
    // Its own words before `before` only.
    const own = await get(`claudeId=${B}&earlier=${t0}&before=${t0 + 900}`);
    expect(own.items.map((i) => i.text)).toEqual(['the very first ask']);
    // Nothing it holds is before `before`, and it began at the time asked: nothing to add.
    expect((await get(`claudeId=${B}&earlier=${t0}&before=${t0}`)).items).toEqual([]);
  });
});
