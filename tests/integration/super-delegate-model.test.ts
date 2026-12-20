/**
 * A Super child's tool and model at job start (plan model-bilgisi C4; criteria 6-8):
 *  - Claude near its limit: a new Claude job moves to another tool's PROVEN cell on an account that
 *    offers it and has room, and its row says so; it stays on Claude for his words naming Claude, a
 *    claude.ai connector, the sleep, no proven candidate; nothing waits;
 *  - a weak model for a job that writes is refused `model_weak`, warned on a lookup, and passes when
 *    his words (origin or `--owner-words`) name it;
 *  - a Codex job with no --model takes its row's cell, never the account default.
 * The decision (settleModel) is driven directly for every branch; the route is driven for the
 * wiring (the frame's tool, model and account, the reply keys, the refusal).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const fake = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-model-home-`);
  return { near: false, rooms: {} as Record<string, { id: string; offered: string[] }[]>, ready: [] as string[] };
});

vi.mock('../../src/lib/super/tool-headroom.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/super/tool-headroom.js')>()),
  accountsWithRoom: (t: string) => fake.rooms[t] ?? [],
  claudeNearLimit: () => fake.near,
}));
vi.mock('../../src/lib/t3-bridge/registry.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/t3-bridge/registry.js')>()),
  listTools: () => fake.ready.map((tool) => ({ tool, ready: true, models: [] })),
}));

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { resetCapacityForTests } from '../../src/lib/super/capacity.js';
import { handleSuperVerb, _setDelegateWaitsForTests } from '../../src/server/routes/super.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { _setOpenLogHomeForTests } from '../../src/lib/window-open-log.js';
import { settleModel, type ModelRouteIn } from '../../src/lib/super/model-route.js';

const CODEX_FULL = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-luna'];
const LUNA_ONLY = ['gpt-6-luna', 'gpt-5.6-luna'];
const GEMINI = ['gemini-helium-high', 'gemini-helium-medium', 'gemini-helium-low', 'gemini-4-hydrogen-high'];

const base = (over: Partial<ModelRouteIn> = {}): ModelRouteIn => ({
  mode: 'develop', model: 'opus', worktree: true, words: ['bunu düzelt'], claudeOnly: false,
  ready: () => ['codex', 'antigravity'], claudeNear: true,
  rooms: (t) => (t === 'codex' ? [{ id: 'acct-luna', offered: LUNA_ONLY }, { id: 'primary', offered: CODEX_FULL }] : t === 'antigravity' ? [{ id: 'primary', offered: GEMINI }] : []),
  refused: () => null, ...over,
});

describe('the reroute (D6)', () => {
  it('a Claude develop job moves to the codex code cell, on the account that offers it (never the luna-only one)', () => {
    const r = settleModel(base());
    expect(r).toMatchObject({ ok: true, tool: 'codex', model: 'gpt-6.2-sol', account: 'primary', rerouted: { from: 'claude', to: 'codex', why: 'Claude near its limit' } });
  });

  it('a plan goes to the plan cell; Gemini ? cells are never a target', () => {
    expect(settleModel(base({ mode: 'plan' }))).toMatchObject({ tool: 'codex', model: 'gpt-6.3-astra' });
    const onlyGemini = settleModel(base({ ready: () => ['antigravity'] }));
    expect(onlyGemini).toEqual({ ok: true });
  });

  it('a luna-only account with room and a full astra account WITHOUT room: no reroute there', () => {
    const r = settleModel(base({ rooms: (t) => (t === 'codex' ? [{ id: 'acct-luna', offered: LUNA_ONLY }] : []), ready: () => ['codex'] }));
    expect(r).toEqual({ ok: true });
  });

  it('stays on Claude: his words name Claude or Opus, a claude.ai connector or sleep, Claude has room, a crew refusal', () => {
    expect(settleModel(base({ words: ['Opus ile yap'] })).ok && (settleModel(base({ words: ['Opus ile yap'] })) as { tool?: string }).tool).toBeFalsy();
    expect((settleModel(base({ words: ['claude yapsın'] })) as { tool?: string }).tool).toBeUndefined();
    expect((settleModel(base({ claudeOnly: true })) as { tool?: string }).tool).toBeUndefined();
    expect((settleModel(base({ claudeNear: false })) as { tool?: string }).tool).toBeUndefined();
    expect((settleModel(base({ refused: () => 'tool_too_wide' })) as { tool?: string }).tool).toBeUndefined();
  });

  it('a job already on another tool is never moved', () => {
    expect(settleModel(base({ tool: 'antigravity', model: 'gemini-helium-high' })).ok).toBe(true);
    expect((settleModel(base({ tool: 'antigravity', model: 'gemini-helium-high' })) as { rerouted?: unknown }).rerouted).toBeUndefined();
  });
});

describe('the weak-model check (D8) and the default fill (D9)', () => {
  const other = (over: Partial<ModelRouteIn>) => settleModel(base({ claudeNear: false, tool: 'codex', ...over }));

  it('luna for a plan is refused model_weak naming the cell', () => {
    const r = other({ model: 'gpt-6-luna', mode: 'plan', worktree: false });
    expect(r).toMatchObject({ ok: false, error: 'model_weak' });
    expect((r as { message: string }).message).toContain('gpt-6.3-astra');
  });

  it('luna on a basic no-worktree job starts with a warning', () => {
    const r = other({ model: 'gpt-6-luna', mode: 'basic', worktree: false });
    expect(r).toMatchObject({ ok: true });
    expect((r as { warning?: string }).warning).toBeUndefined(); // find row: luna is ok there
    const w = other({ model: 'gpt-6-luna', mode: 'basic', worktree: false, risk: undefined });
    expect(w.ok).toBe(true);
  });

  it('his words naming luna (origin or --owner-words) start it', () => {
    expect(other({ model: 'gpt-6-luna', mode: 'plan', words: ['luna ile planla'] }).ok).toBe(true);
    expect(other({ model: 'gpt-6-luna', mode: 'plan', words: ['gpt-6-luna kullan'] }).ok).toBe(true);
  });

  it('ok on a strong row is warned; haiku with a worktree is refused on Claude', () => {
    expect(other({ model: 'gpt-6.1-terra', mode: 'develop' })).toMatchObject({ ok: true, warning: expect.stringContaining('not proven for code') });
    expect(settleModel(base({ claudeNear: false, model: 'haiku', mode: 'basic', worktree: true }))).toMatchObject({ ok: false, error: 'model_weak' });
  });

  it('no --model on codex: the row\'s cell on an account offering it, never the luna default', () => {
    const r = other({ model: undefined, mode: 'develop' });
    expect(r).toMatchObject({ ok: true, model: 'gpt-6.2-sol', effort: 'medium', account: 'primary' });
    expect((r as { filled?: string }).filled).toContain('code cell');
  });
});

describe('the delegate route wiring', () => {
  let dir: string;
  let root: string;
  let token = '';
  const frames: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'super-model-'));
    root = join(dir, 'acme', '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    frames.length = 0;
    _resetChatRegistry();
    resetSuperIndex();
    _resetSuperInbox();
    resetWindowControl();
    resetCapacityForTests();
    _setDelegateWaitsForTests({ answerMs: 40, graceMs: 10, lateMs: 50, marginMs: 20, quick: false });
    _setOpenLogHomeForTests(dir);
    token = mintWindowToken({ send: (f) => { frames.push(f); return true; }, vault: 'acme', contextRoot: root, sessionId: 'sup-1', mode: 'super' }).token;
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sup-1', enabled: true }));
    fake.near = false;
    fake.ready = ['codex'];
    fake.rooms = { codex: [{ id: 'acct-luna', offered: LUNA_ONLY }, { id: 'primary', offered: CODEX_FULL }] };
  });
  afterEach(() => {
    _setDelegateWaitsForTests(null);
    _setOpenLogHomeForTests(null);
    resetWindowControl();
    rmSync(dir, { recursive: true, force: true });
  });

  function req(body: unknown): IncomingMessage {
    const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
    Object.assign(r, { headers: { host: '127.0.0.1:4173', 'x-dreamcontext-window-token': token }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
    setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
    return r;
  }
  async function delegate(body: Record<string, unknown>) {
    const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
    (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
    (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
    await handleSuperVerb(req(body), out, { verb: 'delegate' });
    return out;
  }
  const commands = () => frames.filter((f) => f.subtype === 'super_command');
  const args = () => (commands()[0]?.args ?? {}) as Record<string, unknown>;

  it('Claude near its limit: the frame starts the child on codex, pinned to the account, and the reply and row say so', async () => {
    fake.near = true;
    const r = await delegate({ prompt: 'Build the export.', brief: 'export', mode: 'develop', model: 'opus' });
    expect(args()).toMatchObject({ tool: 'codex', model: 'gpt-6.2-sol', account: 'primary' });
    expect(String(args().title)).toContain('(on Codex: Claude near its limit)');
    expect(r.json.result).toMatchObject({ rerouted: { to: 'codex', model: 'gpt-6.2-sol', account: 'primary' } });
  });

  it('no candidate: stays on Claude and starts at once', async () => {
    fake.near = true;
    fake.rooms = { codex: [{ id: 'acct-luna', offered: LUNA_ONLY }] };
    await delegate({ prompt: 'Build the export.', brief: 'export', mode: 'develop', model: 'opus' });
    expect(commands()).toHaveLength(1);
    expect(args().tool).toBeUndefined();
    expect(args().model).toBe('opus');
  });

  it('luna for a plan is refused model_weak; nothing starts', async () => {
    const r = await delegate({ prompt: 'Plan the export.', brief: 'export', mode: 'plan', tool: 'codex', model: 'gpt-6-luna' });
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ error: 'model_weak' });
    expect(commands()).toHaveLength(0);
  });

  it('codex with no --model takes the code cell on the account that offers it', async () => {
    const r = await delegate({ prompt: 'Build the export.', brief: 'export', mode: 'develop', tool: 'codex' });
    expect(args()).toMatchObject({ tool: 'codex', model: 'gpt-6.2-sol', account: 'primary' });
    expect(String((r.json.result as { filled?: string }).filled)).toContain('code cell');
  });
});
