/**
 * The share-edge store's guard for the owner's own sessions (plan tahta-uyku-kopya D12, G1,
 * criterion 3): setup and update write the six deny entries into the vault's and the user's Claude
 * settings next to the owner's own; `protected` is false while a second vault lacks them and
 * connect's merge makes it true; an unparseable vault file is left untouched and named; the hook
 * refuses shell and file calls naming the store (Claude and Codex formats); the t3 policy hands
 * such a call to the owner.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ensureClaudeHooks } from '../../src/cli/commands/install-skill.js';
import {
  ensureShareEdgeDeny, holdsShareEdgeDeny, mergeShareEdgeDenyFile, SHARE_EDGE_DENY, shareEdgeProtection, userClaudeSettingsPath,
} from '../../src/lib/claude-settings.js';
import { shareEdgeRefusal, shareEdgeTarget } from '../../src/lib/agents/member-file-guard.js';
import { bypassNeedsOwner } from '../../src/lib/t3-bridge/policy.js';

let home: string;
let vaultA: string;
let vaultB: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-edge-guard-')));
  vaultA = join(home, 'proj-a');
  vaultB = join(home, 'proj-b');
  for (const v of [vaultA, vaultB]) mkdirSync(join(v, '_dream_context'), { recursive: true });
});

const settingsOf = (root: string): string => join(root, '.claude', 'settings.json');
const read = (p: string): { permissions?: { deny?: string[] } } => JSON.parse(readFileSync(p, 'utf8'));
const vaults = () => [{ name: 'a', path: join(vaultA, '_dream_context') }, { name: 'b', path: join(vaultB, '_dream_context') }];
const env = { HOME: home } as NodeJS.ProcessEnv;

describe('setup and update write the deny entries', () => {
  it('ensureClaudeHooks puts the six entries in the vault settings and keeps the owner entry', () => {
    mkdirSync(join(vaultA, '.claude'), { recursive: true });
    writeFileSync(settingsOf(vaultA), JSON.stringify({ permissions: { deny: ['Read(./secrets/**)'] } }));
    const r = ensureClaudeHooks(vaultA);
    expect(r.denyAdded).toBe(true);
    const deny = read(settingsOf(vaultA)).permissions?.deny ?? [];
    expect(deny).toContain('Read(./secrets/**)');
    for (const e of SHARE_EDGE_DENY) expect(deny).toContain(e);
    expect(SHARE_EDGE_DENY).toHaveLength(6);
    // A second run adds nothing twice.
    expect(ensureClaudeHooks(vaultA).denyAdded).toBe(false);
    expect((read(settingsOf(vaultA)).permissions?.deny ?? []).filter((e) => e === SHARE_EDGE_DENY[0])).toHaveLength(1);
  });

  it('the user settings get the same entries next to the owner\'s own', () => {
    const user = userClaudeSettingsPath(home, env);
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(user, JSON.stringify({ model: 'opus', permissions: { deny: ['Bash(rm -rf /)'] } }));
    expect(mergeShareEdgeDenyFile(user)).toBe('merged');
    const doc = read(user) as { model?: string; permissions?: { deny?: string[] } };
    expect(doc.model).toBe('opus');
    expect(doc.permissions?.deny).toContain('Bash(rm -rf /)');
    expect(holdsShareEdgeDeny(doc)).toBe(true);
    expect(mergeShareEdgeDenyFile(user)).toBe('unchanged');
  });

  it('CLAUDE_CONFIG_DIR moves the user settings', () => {
    expect(userClaudeSettingsPath(home, { CLAUDE_CONFIG_DIR: join(home, 'cfg') } as NodeJS.ProcessEnv)).toBe(join(home, 'cfg', 'settings.json'));
  });
});

describe('protected (C1-WIRE) over every registered vault', () => {
  it('is false while a second vault lacks the entries, and connect\'s merge makes it true', () => {
    mergeShareEdgeDenyFile(userClaudeSettingsPath(home, env));
    ensureClaudeHooks(vaultA);
    expect(shareEdgeProtection(vaults(), home, env).protected).toBe(false);
    const after = ensureShareEdgeDeny(vaults(), home, env);
    expect(after.protected).toBe(true);
    expect(holdsShareEdgeDeny(read(settingsOf(vaultB)))).toBe(true);
  });

  it('an unparseable vault file is left untouched and named', () => {
    mkdirSync(join(vaultB, '.claude'), { recursive: true });
    writeFileSync(settingsOf(vaultB), '{ not json');
    expect(mergeShareEdgeDenyFile(settingsOf(vaultB))).toBe('unparseable');
    const p = ensureShareEdgeDeny(vaults(), home, env);
    expect(p.protected).toBe(false);
    expect(p.unprotected).toEqual(['b']);
    expect(readFileSync(settingsOf(vaultB), 'utf8')).toBe('{ not json');
  });
});

describe('the hook and the t3 policy refuse calls naming the store', () => {
  it('shareEdgeTarget names Bash commands and file paths under the store', () => {
    expect(shareEdgeTarget('Bash', { command: 'cat ~/.dreamcontext/share-edge/credentials.json' })).toContain('share-edge');
    expect(shareEdgeTarget('Bash', { command: 'echo x > ~/.dreamcontext/share-edge/usage.json' })).not.toBeNull();
    expect(shareEdgeTarget('Read', { file_path: `${home}/.dreamcontext/share-edge/credentials.json` })).not.toBeNull();
    expect(shareEdgeTarget('Glob', { pattern: '~/.dreamcontext/share-edge/*' })).not.toBeNull();
    expect(shareEdgeTarget('Read', { file_path: `${home}/.dreamcontext/grants/x.json` })).toBeNull();
    expect(shareEdgeTarget('Bash', { command: 'npx vitest run tests/unit/edge-copy-worker.test.ts' })).toBeNull();
    expect(shareEdgeRefusal()).toMatch(/Cloudflare key/);
  });

  it('the t3 policy hands a call naming the store to the owner', () => {
    expect(bypassNeedsOwner('Bash', { command: 'cat ~/.dreamcontext/share-edge/credentials.json' }, home)).toBe(true);
    expect(bypassNeedsOwner('Read', { file_path: join(home, '.dreamcontext', 'share-edge', 'credentials.json') }, home)).toBe(true);
    expect(bypassNeedsOwner('Bash', { command: 'ls' }, home)).toBe(false);
  });

  const CLI = join(process.cwd(), 'dist/index.js');
  const askHook = (format: 'claude' | 'codex', payload: object): string => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|DREAMCONTEXT_)/.test(k)));
    const args = [CLI, 'hook', 'pre-tool-use', ...(format === 'codex' ? ['--format', 'codex'] : [])];
    return spawnSync(process.execPath, args, { cwd: home, env: { ...clean, HOME: home }, input: JSON.stringify({ cwd: home, hook_event_name: 'PreToolUse', ...payload }), encoding: 'utf-8', timeout: 60_000 }).stdout;
  };

  it.skipIf(!existsSync(CLI))('the built hook denies a read and a write naming the store, in both formats', () => {
    const calls = [
      { tool_name: 'Bash', tool_input: { command: 'cat ~/.dreamcontext/share-edge/credentials.json' } },
      { tool_name: 'Bash', tool_input: { command: 'printf x > ~/.dreamcontext/share-edge/credentials.json' } },
    ];
    for (const format of ['claude', 'codex'] as const) {
      for (const call of calls) {
        const out = askHook(format, call);
        expect(out, `${format} ${call.tool_input.command}`).toMatch(/deny/i);
        expect(out).toMatch(/share-edge/);
      }
    }
    const file = askHook('claude', { tool_name: 'Read', tool_input: { file_path: join(home, '.dreamcontext', 'share-edge', 'credentials.json') } });
    expect(file).toMatch(/deny/i);
  });
});
