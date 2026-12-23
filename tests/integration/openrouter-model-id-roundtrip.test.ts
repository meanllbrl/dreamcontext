/**
 * C6 (plan openrouter-modeller, criterion 3): an OpenRouter id, base and `:tee`, comes out of every
 * site that checks a model id exactly as it went in: chat start and `set_model` (sanitizeModel), the
 * session record and its reopen, a Super job and child read back from the store, a delegated job's
 * parse, and an AI Team member save; a provider id behaves as before.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sanitizeModel } from '../../src/lib/claude-args.js';
import { restoredLaunch, sanitizeRoster } from '../../src/server/routes/agent-sessions.js';
import { sanitizeSuperState } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { parseJob } from '../../src/lib/super/jobs.js';
import { createAgent, getAgent, updateAgent } from '../../src/lib/agents/store.js';
import { toolFieldsOf } from '../../src/lib/automations/store.js';

const BASE = 'deepseek/deepseek-v4.1-flash-1214';
const TEE = `${BASE}:tee`;
const IDS = [BASE, TEE];
const C1 = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-20T21:00:00Z');

let home: string;
let oldHome: string | undefined;
let projectRoot: string;
let contextRoot: string;

beforeAll(() => {
  oldHome = process.env.HOME;
  home = mkdtempSync(join(tmpdir(), 'dc-or-roundtrip-home-'));
  process.env.HOME = home;
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  const row = (id: string) => ({ id, name: id === TEE ? 'DeepSeek V4.1 Flash 1214 (TEE)' : 'DeepSeek V4.1 Flash 1214', contextLength: 1048576, priceIn: 0.034, priceOut: 0.6, created: 1797206400, addedAt: NOW.toISOString() });
  writeFileSync(join(home, '.dreamcontext', 'openrouter-models.json'), JSON.stringify({ version: 1, models: IDS.map(row) }));
  projectRoot = mkdtempSync(join(tmpdir(), 'dc-or-roundtrip-'));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(contextRoot, { recursive: true });
});

afterAll(() => {
  process.env.HOME = oldHome;
  rmSync(home, { recursive: true, force: true });
  rmSync(projectRoot, { recursive: true, force: true });
});

describe.each(IDS)('%s survives every site unchanged', (id) => {
  it('chat start `?model=` and `set_model` (sanitizeModel)', () => {
    expect(sanitizeModel(id)).toBe(id);
  });

  it('the session record, and the reopen that reads it back', () => {
    const roster = sanitizeRoster({ sessions: [{ sessionId: C1, kind: 'chat', tool: 'codex', model: id, title: 't' }] });
    expect(roster?.[0]?.model).toBe(id);
    const back = restoredLaunch(roster![0]!, emptySuperState(), () => false);
    expect(back.model).toBe(id);
  });

  it('a Super child and a Super job read back from the store', () => {
    const st = sanitizeSuperState({
      ...emptySuperState(), session: 'sup-1', enabled: true,
      children: { [C1]: { sessionId: C1, brief: 'b', adopted: false, startedAt: 1, model: id, tool: 'codex' } },
    });
    expect(st.children[C1]?.model).toBe(id);
    // A child saved on its own record comes back on reopen with that model.
    const back = restoredLaunch({ sessionId: C1, kind: 'chat' } as never, st, () => false);
    expect(back.model).toBe(id);
  });

  it('a delegated job parses with its model', () => {
    const r = parseJob({ prompt: 'do it', mode: 'basic', model: id });
    expect('job' in r && r.job.model).toBe(id);
  });

  it('an AI Team member saved on it keeps it and runs on Codex with no account', () => {
    const slug = `m-${id.endsWith(':tee') ? 'tee' : 'base'}`;
    createAgent(contextRoot, { slug, title: 'Member', prompt: 'A fictional helper for the Acme line.', learning: false }, { approve: { now: NOW, home } });
    updateAgent(contextRoot, slug, { model: id });
    const m = getAgent(contextRoot, slug, home)!;
    expect(m.model).toBe(id);
    expect(m.tool).toBe('codex');
    expect(m.account).toBeUndefined();
    // An unrelated edit keeps it.
    updateAgent(contextRoot, slug, { title: 'Member two' });
    expect(getAgent(contextRoot, slug, home)!.model).toBe(id);
  });
});

describe('a provider id behaves as before', () => {
  it('passes the same sites; a member saved on it keeps its own tool', () => {
    expect(sanitizeModel('gpt-6.3-astra')).toBe('gpt-6.3-astra');
    expect(sanitizeModel('opus')).toBe('opus');
    expect(toolFieldsOf({ model: 'opus' })).toEqual({});
    expect(toolFieldsOf({ model: 'gpt-6.3-astra', tool: 'codex' }).tool).toBe('codex');
    const st = sanitizeSuperState({ ...emptySuperState(), session: 's', enabled: true, children: { [C1]: { sessionId: C1, brief: 'b', adopted: false, startedAt: 1, model: 'opus[1m]' } } });
    expect(st.children[C1]?.model).toBe('opus[1m]');
  });

  it('a not-connected OpenRouter id is refused at a member save, naming how to connect it', () => {
    createAgent(contextRoot, { slug: 'm-none', title: 'Member', prompt: 'A fictional helper for the Acme line.', learning: false }, { approve: { now: NOW, home } });
    expect(() => updateAgent(contextRoot, 'm-none', { model: 'openai/gpt-oss-120b' })).toThrow(/is not connected\. Connect it first: dreamcontext openrouter connect openai\/gpt-oss-120b/);
  });
});
