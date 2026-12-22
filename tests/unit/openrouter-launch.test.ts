/**
 * The OpenRouter launch overlay (plan openrouter-modeller C2, D2, D7, D10).
 *  - the `-c` pairs are the measured ones, the key's variable is always excluded from the shell,
 *    merged with the owner's own excludes;
 *  - the bridge puts the key ONLY in the app-server env, never in launch args;
 *  - a ChatGPT Codex start carries no OpenRouter pair and no key;
 *  - a not-connected model or a missing key is refused before anything opens.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NO_KEY_LINE, isModelMetadataNotice, notConnectedLine, openRouterErrorLine, openRouterLaunch, ownerShellExclude, readShellExclude, statusInError, toolLabelFor,
} from '../../src/lib/openrouter/launch.js';
import { OPENROUTER_KEY_ENV } from '../../src/lib/openrouter/key.js';
import { runT3Headless } from '../../src/lib/t3-bridge/run.js';
import { runBridgeStdio } from '../../src/lib/t3-bridge/stdio.js';
import { loadFixture, policyFor, replayFactory } from './t3-bridge/replay-harness.js';

const OR_ID = 'deepseek/deepseek-v4.1-flash-1214';
const KEY = 'sk-or-v1-test0123456789abcdef';

describe('openRouterLaunch', () => {
  it('is the measured provider pairs, the context window, and the key excluded from the shell', () => {
    const pairs = openRouterLaunch({ model: OR_ID, contextLength: 1048576 });
    const by = Object.fromEntries(pairs.map((p) => [p.key, p.value]));
    expect(by.model_provider).toBe('"openrouter"');
    expect(by['model_providers.openrouter.base_url']).toBe('"https://openrouter.ai/api/v1"');
    expect(by['model_providers.openrouter.env_key']).toBe(`"${OPENROUTER_KEY_ENV}"`);
    expect(by['model_providers.openrouter.wire_api']).toBe('"responses"');
    expect(by['model_providers.openrouter.http_headers']).toBe('{"HTTP-Referer"="https://dreamcontext.dev","X-Title"="dreamcontext"}');
    expect(by.model_context_window).toBe('1048576');
    expect(by['shell_environment_policy.exclude']).toBe(`["${OPENROUTER_KEY_ENV}"]`);
  });

  it('merges the owner\'s own excludes, once each', () => {
    const pairs = openRouterLaunch({ model: OR_ID, ownerExclude: ['AWS_*', OPENROUTER_KEY_ENV] });
    expect(pairs.find((p) => p.key === 'shell_environment_policy.exclude')!.value).toBe(`["AWS_*","${OPENROUTER_KEY_ENV}"]`);
    expect(pairs.some((p) => p.key === 'model_context_window')).toBe(false);
  });
});

describe('readShellExclude (the owner\'s config.toml)', () => {
  it('reads the table form, one line and many, and the dotted form', () => {
    expect(readShellExclude('[shell_environment_policy]\nexclude = ["AWS_*", "GITHUB_TOKEN"]\n')).toEqual(['AWS_*', 'GITHUB_TOKEN']);
    expect(readShellExclude('model = "x"\n[shell_environment_policy]\ninherit = "core"\nexclude = [\n  "A", # one\n  \'B\',\n]\n[other]\nexclude = ["no"]\n')).toEqual(['A', 'B']);
    expect(readShellExclude('shell_environment_policy.exclude = ["Z"]\n')).toEqual(['Z']);
  });
  it('none set is [], an unknown shape is null', () => {
    expect(readShellExclude('model = "gpt"\n[other]\nexclude = ["x"]\n')).toEqual([]);
    expect(readShellExclude('[shell_environment_policy]\nexclude = "A"\n')).toBeNull();
  });
  it('only the turn\'s own failure is put in OpenRouter words; Stop and bridge lines pass through (r1 edge-cases)', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/t3-bridge/stdio.ts'), 'utf-8');
    expect(src).toMatch(/frame\.dc_turn_failed === true/);
    const wire = readFileSync(join(process.cwd(), 'src/lib/t3-bridge/to-wire.ts'), 'utf-8');
    expect(wire).toMatch(/!ok && event\.status !== 'interrupted' && event\.status !== 'cancelled' \? \{ dc_turn_failed: true \}/);
  });
  it('a comment after the value and the inline table are read; another spelling is null, never none (r1 edge-cases-3)', () => {
    expect(readShellExclude('[shell_environment_policy]\nexclude = ["DATABASE_URL"] # db\n')).toEqual(['DATABASE_URL']);
    expect(readShellExclude('[shell_environment_policy]\nexclude = ["A#1", \'B\'] # two\n')).toEqual(['A#1', 'B']);
    expect(readShellExclude('shell_environment_policy = { inherit = "core", exclude = ["AWS_PROFILE", "DATABASE_URL"] }\n')).toEqual(['AWS_PROFILE', 'DATABASE_URL']);
    expect(readShellExclude('shell_environment_policy = { exclude = ["X"] } # mine\n')).toEqual(['X']);
    expect(readShellExclude('shell_environment_policy = { inherit = "core" }\n')).toEqual([]);
    expect(readShellExclude('shell_environment_policy = { exclude = "X" }\n')).toBeNull();
    expect(readShellExclude('shell_environment_policy = "x"\n')).toBeNull();
  });
  it('reads ~/.codex/config.toml; no file is no exclude', () => {
    const home = mkdtempSync(join(tmpdir(), 'dc-or-cfg-'));
    try {
      expect(ownerShellExclude(home)).toEqual({ exclude: [], unread: false });
      mkdirSync(join(home, '.codex'));
      writeFileSync(join(home, '.codex', 'config.toml'), '[shell_environment_policy]\nexclude = ["SECRET_*"]\n');
      expect(ownerShellExclude(home)).toEqual({ exclude: ['SECRET_*'], unread: false });
      writeFileSync(join(home, '.codex', 'config.toml'), '[shell_environment_policy]\nexclude = 3\n');
      expect(ownerShellExclude(home)).toEqual({ exclude: [], unread: true });
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe('names and lines (D7, D10)', () => {
  it('a Codex run on an OpenRouter id reads "OpenRouter"; any other keeps its label', () => {
    const label = (t: string) => (t === 'codex' ? 'Codex' : t);
    expect(toolLabelFor('codex', OR_ID, label)).toBe('OpenRouter');
    expect(toolLabelFor('codex', 'gpt-6.3-astra', label)).toBe('Codex');
    expect(toolLabelFor('claude', OR_ID, label)).toBe('claude');
  });
  it('maps the status, never passes an upstream body', () => {
    expect(openRouterErrorLine(401, 'X')).toBe('OpenRouter refused the key. Update it in Settings › Voice.');
    expect(openRouterErrorLine(402, 'X')).toBe('OpenRouter credit ran out.');
    expect(openRouterErrorLine(404, 'DeepSeek')).toBe('DeepSeek is no longer on OpenRouter. Pick another model.');
    expect(openRouterErrorLine(429, 'X')).toBe('OpenRouter is rate limiting this model. Try again in a minute.');
    expect(openRouterErrorLine(500, 'X')).toBe('OpenRouter did not answer (500).');
    expect(statusInError('unexpected status 401 Unauthorized: {"error":{"message":"bad key sk-or-v1-xxx"}}')).toBe(401);
    expect(statusInError('stream disconnected')).toBeNull();
    expect(isModelMetadataNotice('Model metadata for `deepseek/x` not found. Defaulting to fallback')).toBe(true);
    expect(notConnectedLine(OR_ID)).toBe(`${OR_ID} is not connected. Connect it in the model picker.`);
    expect(NO_KEY_LINE).not.toContain('—');
  });
});

describe('C2: the bridge puts the key only in the app-server env', () => {
  let home: string;
  let opened: Array<{ settings: Record<string, unknown>; environment: NodeJS.ProcessEnv }>;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'dc-or-launch-'));
    opened = [];
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  const connect = () => writeFileSync(join(home, '.dreamcontext', 'openrouter-models.json'), JSON.stringify({ version: 1, models: [{ id: OR_ID, name: 'DeepSeek V4.1 Flash 1214', contextLength: 1048576, priceIn: 0.034, priceOut: 0.6, created: 1797206400, addedAt: '2026-12-20T00:00:00Z' }] }));
  const withKey = () => writeFileSync(join(home, '.dreamcontext', 'voice.json'), JSON.stringify({ openRouterKey: KEY }));

  const run = async (model: string, takesCatalog?: (file: string) => boolean): Promise<Array<Record<string, unknown>>> => {
    const f = loadFixture('tool_call_read_only_on_request');
    const inner = replayFactory(f.transcript);
    const frames: Array<Record<string, unknown>> = [];
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, OPENROUTER_API_KEY: '' };
    await runT3Headless(
      { cwd: f.workspace, prompt: f.prompt, surface: 'automation', model },
      {
        write: (line: string) => { for (const l of line.split('\n').filter(Boolean)) { try { frames.push(JSON.parse(l)); } catch { /* not a frame */ } } },
        env, home, brain: null, envGate: true, listMcp: () => [], ...(takesCatalog ? { takesCatalog } : {}),
        clientFactory: { open: (o: { settings: unknown; environment: NodeJS.ProcessEnv }) => { opened.push({ settings: o.settings as Record<string, unknown>, environment: { ...o.environment } }); return inner.open(o as never); } } as never,
        runtimePolicyOverride: policyFor(f),
      },
    );
    return frames;
  };

  it('an OpenRouter start: the key in the env under its variable, the pairs in the launch args, the key nowhere else', async () => {
    connect(); withKey();
    const frames = await run(OR_ID);
    expect(opened).toHaveLength(1);
    const { settings, environment } = opened[0]!;
    expect(environment[OPENROUTER_KEY_ENV]).toBe(KEY);
    const args = String(settings.launchArgs ?? '');
    expect(args).toContain('model_provider="openrouter"');
    expect(args).toContain(`shell_environment_policy.exclude=["${OPENROUTER_KEY_ENV}"]`);
    expect(args).toContain('You are DeepSeek V4.1 Flash 1214');
    expect(args).not.toContain(KEY);
    expect(JSON.stringify(frames)).not.toContain(KEY);
    expect(JSON.stringify(frames)).not.toContain('Codex');
  }, 40_000);

  it('the run gets a model list of its own with the real window, only when this Codex reads it', async () => {
    connect(); withKey();
    let row: Record<string, unknown> = {};
    await run(OR_ID, (file) => { row = JSON.parse(readFileSync(file, 'utf-8')).models[0]; return true; });
    expect(row).toMatchObject({ slug: OR_ID, context_window: 1048576, max_context_window: 1048576 });
    expect(String(opened[0]!.settings.launchArgs)).toContain('model_catalog_json=');
    await run(OR_ID, () => false);
    expect(String(opened[1]!.settings.launchArgs)).not.toContain('model_catalog_json');
    expect(String(opened[1]!.settings.launchArgs)).toContain('model_context_window=1048576');
  }, 40_000);

  it('a ChatGPT Codex start carries no OpenRouter pair and no key', async () => {
    connect(); withKey();
    await run('gpt-6.3-astra');
    expect(opened).toHaveLength(1);
    const { settings, environment } = opened[0]!;
    expect(environment[OPENROUTER_KEY_ENV]).toBeUndefined();
    expect(String(settings.launchArgs ?? '')).not.toContain('openrouter');
    expect(JSON.stringify(environment)).not.toContain(KEY);
  }, 40_000);

  it('not connected, or no key: refused before anything opens, in our words', async () => {
    withKey();
    let frames = await run(OR_ID);
    expect(opened).toHaveLength(0);
    expect(frames.find((f) => f.type === 'result')?.result).toBe(notConnectedLine(OR_ID));
    rmSync(join(home, '.dreamcontext', 'voice.json'));
    connect();
    frames = await run(OR_ID);
    expect(opened).toHaveLength(0);
    expect(frames.find((f) => f.type === 'result')?.result).toBe(NO_KEY_LINE);
  }, 40_000);
});

describe('D10 in the bridge: a fake 401 from OpenRouter reads in our words, never its body (criterion 8)', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'dc-or-401-'));
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'openrouter-models.json'), JSON.stringify({ version: 1, models: [{ id: OR_ID, name: 'DeepSeek V4.1 Flash 1214', contextLength: 1048576, priceIn: 0.034, priceOut: 0.6, created: 1797206400, addedAt: '2026-12-20T00:00:00Z' }] }));
    writeFileSync(join(home, '.dreamcontext', 'voice.json'), JSON.stringify({ openRouterKey: KEY }));
  });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  /** The recorded simple turn, ending failed with the error text Codex reports for a 401. */
  function failedTurn(status: number, word: string) {
    const f = loadFixture('simple');
    const entries = (f.transcript.entries as Array<{ type: string; label?: string; frame?: Record<string, unknown> }>)
      .filter((e) => !(e.type === 'emit_inbound' && (e.label === 'item/agentMessage/delta' || e.label === 'thread/tokenUsage/updated'
        || ((e.label === 'item/started' || e.label === 'item/completed') && (e.frame as { params?: { item?: { type?: string } } }).params?.item?.type === 'agentMessage'))))
      // The recorded frames name the recorded model; this run sends the OpenRouter id.
      .map((e) => JSON.parse(JSON.stringify(e).split(f.model).join(OR_ID)) as typeof e)
      .map((e) => {
        if (e.type !== 'emit_inbound' || e.label !== 'turn/completed') return e;
        const params = (e.frame as { params: { turn: Record<string, unknown> } }).params;
        return { ...e, frame: { ...e.frame, params: { ...params, turn: { ...params.turn, items: [], status: 'failed', error: { message: `unexpected status ${status} ${word}: {"error":{"message":"No auth credentials found","key":"sk-or-v1-upstreamleak"}}`, codexErrorInfo: null } } } } };
      });
    return { f, transcript: { ...f.transcript, entries } as typeof f.transcript };
  }

  it.each([[401, 'Unauthorized', 'OpenRouter refused the key. Update it in Settings › Voice.'], [402, 'Payment Required', 'OpenRouter credit ran out.'], [429, 'Too Many Requests', 'OpenRouter is rate limiting this model. Try again in a minute.']])('%i → our line', async (status, word, line) => {
    const { f, transcript } = failedTurn(status, word);
    const frames: Array<Record<string, unknown>> = [];
    await runT3Headless(
      { cwd: f.workspace, prompt: f.prompt, surface: 'automation', model: OR_ID },
      {
        write: (l: string) => { for (const x of l.split('\n').filter(Boolean)) { try { frames.push(JSON.parse(x)); } catch { /* not a frame */ } } },
        env: { PATH: process.env.PATH }, home, brain: null, envGate: true, listMcp: () => [],
        clientFactory: replayFactory(transcript), runtimePolicyOverride: policyFor(f),
      },
    );
    const result = frames.find((x) => x.type === 'result');
    expect(result?.is_error).toBe(true);
    expect(result?.result).toBe(line);
    const all = JSON.stringify(frames);
    expect(all).not.toContain('upstreamleak');
    expect(all).not.toContain('No auth credentials');
    expect(all).not.toContain(KEY);
  }, 40_000);
});

describe('with no level asked: a chat sends the model\'s own default, a headless run sends none', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'dc-or-effort-'));
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'openrouter-models.json'), JSON.stringify({ version: 1, models: [{ id: OR_ID, name: 'DeepSeek V4.1 Flash 1214', contextLength: 1048576, priceIn: 0.034, priceOut: 0.6, created: 1797206400, addedAt: '2026-12-20T00:00:00Z', efforts: ['none', 'low', 'high', 'max'], defaultEffort: 'high' }] }));
    writeFileSync(join(home, '.dreamcontext', 'voice.json'), JSON.stringify({ openRouterKey: KEY }));
  });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  /** The recorded simple turn on the OpenRouter id; the replay refuses a `turn/start` that differs. */
  function recorded() {
    const f = loadFixture('simple');
    const entries = f.transcript.entries.map((e) => JSON.parse(JSON.stringify(e).split(f.model).join(OR_ID)) as typeof e);
    return { f, transcript: { ...f.transcript, entries } as typeof f.transcript };
  }
  const withEffort = (t: ReturnType<typeof recorded>['transcript'], effort: string) => ({
    ...t,
    entries: t.entries.map((e) => {
      const x = e as { type: string; label?: string; frame: { params: Record<string, unknown> } };
      if (x.type !== 'expect_outbound' || x.label !== 'turn/start') return e;
      const c = x.frame.params.collaborationMode as { settings: Record<string, unknown> };
      return { ...x, frame: { ...x.frame, params: { ...x.frame.params, effort, collaborationMode: { ...c, settings: { ...c.settings, reasoning_effort: effort } } } } };
    }),
  }) as typeof t;

  it('headless (sleep, an eval): the turn matches the recorded one, which has no effort', async () => {
    const { f, transcript } = recorded();
    const lines: string[] = [];
    await runT3Headless(
      { cwd: f.workspace, prompt: f.prompt, surface: 'automation', model: OR_ID },
      { write: (l) => lines.push(l), env: { PATH: process.env.PATH }, home, brain: null, envGate: true, listMcp: () => [], takesCatalog: () => false, clientFactory: replayFactory(transcript), runtimePolicyOverride: policyFor(f) },
    );
    expect(JSON.parse(lines[0]!)).toMatchObject({ is_error: false, result: expect.stringContaining('fixture simple ok') });
  }, 40_000);

  it('a chat: the turn carries the default', async () => {
    const { f, transcript } = recorded();
    const input = new PassThrough();
    const out: Array<Record<string, unknown>> = [];
    let buf = '';
    const done = runBridgeStdio(
      { tool: 'codex', cwd: f.workspace, model: OR_ID, sendDefaultEffort: true, mode: 'bypassPermissions', paneId: 'pane-or-effort' },
      {
        input, env: { PATH: process.env.PATH }, home, listMcp: () => [], takesCatalog: () => false,
        clientFactory: replayFactory(withEffort(transcript, 'high')), runtimePolicyOverride: policyFor(f),
        write: (l) => { buf += l; let n; while ((n = buf.indexOf('\n')) >= 0) { out.push(JSON.parse(buf.slice(0, n))); buf = buf.slice(n + 1); } },
      },
    );
    const wait = async (p: () => boolean) => { const e = Date.now() + 15_000; while (!p()) { if (Date.now() > e) throw new Error(`timeout: ${JSON.stringify(out).slice(-400)}`); await new Promise((r) => setTimeout(r, 20)); } };
    await wait(() => out.some((x) => x.dc_ready));
    input.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: f.prompt }] } }) + '\n');
    await wait(() => out.some((x) => x.type === 'result'));
    expect(out.find((x) => x.type === 'result')).toMatchObject({ is_error: false });
    input.end();
    await done;
  }, 40_000);
});
