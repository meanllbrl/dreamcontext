/**
 * A per-call MCP tool limit on every Claude session dreamcontext starts (slowness audit, unit 8):
 * a hung server ends its call, never the session. The default lives in the launcher's PROCESS
 * env, the lowest place Claude Code reads it, so a limit the owner set in any Claude settings
 * file or his shell profile wins on its own; the `--settings` file never carries it.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeCommand } from '../../src/lib/claude-launch.js';
import {
  DEFAULT_MCP_TOOL_TIMEOUT_MS, MCP_TOOL_TIMEOUT_ENV, applyMcpToolTimeoutDefault, parseTimeoutMs, serverToolTimeoutSec,
} from '../../src/lib/mcp-timeout.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'mcp-timeout-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('the limit', () => {
  it('is five minutes', () => {
    expect(DEFAULT_MCP_TOOL_TIMEOUT_MS).toBe(300_000);
  });

  it('reads only a whole number of at least one second and at most 9 digits, as Claude Code does', () => {
    expect(parseTimeoutMs('1000')).toBe(1000);
    expect(parseTimeoutMs(' 60000 ')).toBe(60_000);
    expect(parseTimeoutMs(120_000)).toBe(120_000);
    for (const bad of ['999', '0', '-5', '1e6', '5m', '', 'abc', '1000000000', null, undefined, {}, 1.5]) expect(parseTimeoutMs(bad)).toBeNull();
  });

  it('the default joins an env that has none; the owner\'s own valid value stays; an unusable one is replaced', () => {
    const none: NodeJS.ProcessEnv = { PATH: '/bin' };
    expect(applyMcpToolTimeoutDefault(none)).toBe(300_000);
    expect(none).toEqual({ PATH: '/bin', MCP_TOOL_TIMEOUT: '300000' });
    const own: NodeJS.ProcessEnv = { MCP_TOOL_TIMEOUT: '1800000' };
    expect(applyMcpToolTimeoutDefault(own)).toBe(1_800_000);
    expect(own.MCP_TOOL_TIMEOUT).toBe('1800000');
    // Claude Code would ignore `5m` and wait for hours: it gets a limit it reads.
    const bad: NodeJS.ProcessEnv = { MCP_TOOL_TIMEOUT: '5m' };
    expect(applyMcpToolTimeoutDefault(bad)).toBe(300_000);
    expect(bad.MCP_TOOL_TIMEOUT).toBe('300000');
  });

  it('a server\'s own timeout reaches Codex in seconds, rounded up; none leaves Codex its default', () => {
    expect(serverToolTimeoutSec({ command: 'x', timeout: 900_000 })).toBe(900);
    expect(serverToolTimeoutSec({ command: 'x', timeout: '1500' })).toBe(2);
    expect(serverToolTimeoutSec({ command: 'x' })).toBeNull();
    expect(serverToolTimeoutSec({ command: 'x', timeout: 10 })).toBeNull();
  });
});

describe('every Claude the launcher starts inherits it', () => {
  it('loading the launcher gives its own process env a usable limit, which every spawn passes on', () => {
    expect(parseTimeoutMs(process.env[MCP_TOOL_TIMEOUT_ENV])).not.toBeNull();
  });

  it('the --settings file never carries it, so any Claude settings level the owner uses outranks the default', () => {
    const cmd = claudeCommand('flag', ['-p', 'x'], { home, bin: 'word', settings: { model: 'opus' } });
    const file = JSON.parse(readFileSync(cmd.settingsPath!, 'utf8')) as { env?: unknown; model?: string };
    expect(file.env).toBeUndefined();
    expect(file.model).toBe('opus');
    // A caller that names its own limit keeps it, as it always did.
    const named = claudeCommand('flag', ['-p', 'x'], { home, bin: 'word', settings: { env: { MCP_TOOL_TIMEOUT: '42000' } } });
    expect((JSON.parse(readFileSync(named.settingsPath!, 'utf8')) as { env: Record<string, string> }).env).toEqual({ MCP_TOOL_TIMEOUT: '42000' });
  });
});
