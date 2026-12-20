/**
 * The OpenRouter launch overlay (plan openrouter-modeller C2, D2, D7, D10).
 *  - the `-c` pairs are the measured ones, the key's variable is always excluded from the shell,
 *    merged with the owner's own excludes;
 *  - the bridge puts the key ONLY in the app-server env, never in launch args;
 *  - a ChatGPT Codex start carries no OpenRouter pair and no key;
 *  - a not-connected model or a missing key is refused before anything opens.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NO_KEY_LINE, isModelMetadataNotice, notConnectedLine, openRouterErrorLine, openRouterLaunch, ownerShellExclude, readShellExclude, statusInError, toolLabelFor,
} from '../../src/lib/openrouter/launch.js';
import { OPENROUTER_KEY_ENV } from '../../src/lib/openrouter/key.js';
import { runT3Headless } from '../../src/lib/t3-bridge/run.js';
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

  const run = async (model: string): Promise<Array<Record<string, unknown>>> => {
    const f = loadFixture('tool_call_read_only_on_request');
    const inner = replayFactory(f.transcript);
    const frames: Array<Record<string, unknown>> = [];
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, OPENROUTER_API_KEY: '' };
    await runT3Headless(
      { cwd: f.workspace, prompt: f.prompt, surface: 'automation', model },
      {
        write: (line: string) => { for (const l of line.split('\n').filter(Boolean)) { try { frames.push(JSON.parse(l)); } catch { /* not a frame */ } } },
        env, home, brain: null, envGate: true, listMcp: () => [],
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
