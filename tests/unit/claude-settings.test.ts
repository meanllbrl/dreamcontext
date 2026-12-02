import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyClaudeAutoMemory, applyHandsfreeDenyRules, HANDSFREE_DENY_RULES } from '../../src/lib/claude-settings.js';
import {
  readSetupConfig,
  updateSetupConfig,
  writeSetupConfig,
} from '../../src/lib/setup-config.js';

let projectRoot: string;
const settingsPath = () => join(projectRoot, '.claude', 'settings.json');
const readSettings = () => JSON.parse(readFileSync(settingsPath(), 'utf-8'));

beforeEach(() => {
  projectRoot = join(tmpdir(), `nm-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(projectRoot, { recursive: true });
});

afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true });
});

// ─── applyHandsfreeDenyRules (D12) ─────────────────────────────────────────────

describe('applyHandsfreeDenyRules', () => {
  it('adds Read and Edit deny rules for the store, creating the file', () => {
    expect(applyHandsfreeDenyRules(projectRoot)).toBe('added');
    expect(readSettings().permissions.deny).toEqual([...HANDSFREE_DENY_RULES]);
    expect(HANDSFREE_DENY_RULES).toEqual(['Read(~/.dreamcontext/handsfree-mac/**)', 'Edit(~/.dreamcontext/handsfree-mac/**)', 'Bash(*.dreamcontext/handsfree-mac*)', 'Read(~/.dreamcontext/widgets/**)', 'Edit(~/.dreamcontext/widgets/**)']);
  });

  it('app-sabit-pwa C3: the shell cannot name the Mac store (the App host tokens live there), but a source file of that name stays nameable', () => {
    const rule = HANDSFREE_DENY_RULES.find((r) => r.startsWith('Bash('));
    expect(rule).toBe('Bash(*.dreamcontext/handsfree-mac*)');
    const glob = new RegExp(`^${rule!.slice(5, -1).split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    expect(glob.test('cat ~/.dreamcontext/handsfree-mac/app-hosts/abcdefgh.json')).toBe(true);
    expect(glob.test('ls $HOME/.dreamcontext/handsfree-mac')).toBe(true);
    expect(glob.test('npx vitest run tests/unit/handsfree-mac-routes.test.ts')).toBe(false);
  });

  it('merges: keeps the user\'s own rules and other keys, idempotent', () => {
    mkdirSync(join(projectRoot, '.claude'), { recursive: true });
    writeFileSync(settingsPath(), JSON.stringify({ hooks: { X: [] }, permissions: { allow: ['Bash(ls)'], deny: ['Read(./.env)', HANDSFREE_DENY_RULES[0]] } }));
    expect(applyHandsfreeDenyRules(projectRoot)).toBe('added');
    const s = readSettings();
    expect(s.hooks).toEqual({ X: [] });
    expect(s.permissions.allow).toEqual(['Bash(ls)']);
    expect(s.permissions.deny).toEqual(['Read(./.env)', ...HANDSFREE_DENY_RULES]);
    expect(applyHandsfreeDenyRules(projectRoot)).toBe('unchanged');
  });

  it('refuses, writing nothing, when the file does not parse or has the wrong shape', () => {
    mkdirSync(join(projectRoot, '.claude'), { recursive: true });
    for (const body of ['{ not json', '[]', JSON.stringify({ permissions: [] }), JSON.stringify({ permissions: { deny: 'x' } }), JSON.stringify({ permissions: { deny: [1] } })]) {
      writeFileSync(settingsPath(), body);
      expect(applyHandsfreeDenyRules(projectRoot), body).toBe('unparseable');
      expect(readFileSync(settingsPath(), 'utf-8')).toBe(body);
    }
  });
});

// ─── applyClaudeAutoMemory ─────────────────────────────────────────────────────

describe('applyClaudeAutoMemory', () => {
  it('disable=true writes autoMemoryEnabled:false and creates the file', () => {
    const changed = applyClaudeAutoMemory(projectRoot, true);
    expect(changed).toBe(true);
    expect(readSettings().autoMemoryEnabled).toBe(false);
  });

  it('disable=false writes autoMemoryEnabled:true', () => {
    applyClaudeAutoMemory(projectRoot, false);
    expect(readSettings().autoMemoryEnabled).toBe(true);
  });

  it('is idempotent — returns false when already at the desired value', () => {
    expect(applyClaudeAutoMemory(projectRoot, true)).toBe(true);
    expect(applyClaudeAutoMemory(projectRoot, true)).toBe(false);
    expect(readSettings().autoMemoryEnabled).toBe(false);
  });

  it('preserves existing settings keys (e.g. hooks)', () => {
    mkdirSync(join(projectRoot, '.claude'), { recursive: true });
    writeFileSync(
      settingsPath(),
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [] }] }, custom: 42 }),
      'utf-8',
    );
    applyClaudeAutoMemory(projectRoot, true);
    const s = readSettings();
    expect(s.autoMemoryEnabled).toBe(false);
    expect(s.hooks.SessionStart).toBeDefined();
    expect(s.custom).toBe(42);
  });

  it('recovers from a corrupt settings file by overwriting it', () => {
    mkdirSync(join(projectRoot, '.claude'), { recursive: true });
    writeFileSync(settingsPath(), 'not json {{', 'utf-8');
    const changed = applyClaudeAutoMemory(projectRoot, true);
    expect(changed).toBe(true);
    expect(readSettings().autoMemoryEnabled).toBe(false);
  });

  it('does not create .claude when toggling false on a fresh project would be a no-op? (it always reflects desired)', () => {
    // Fresh project, no settings file → desired autoMemoryEnabled:true differs from absent → writes.
    expect(existsSync(settingsPath())).toBe(false);
    const changed = applyClaudeAutoMemory(projectRoot, false);
    expect(changed).toBe(true);
    expect(readSettings().autoMemoryEnabled).toBe(true);
  });
});

// ─── setup-config disableNativeMemory default ──────────────────────────────────

describe('SetupConfig.disableNativeMemory', () => {
  it('defaults to true for a legacy config missing the field', () => {
    mkdirSync(join(projectRoot, '_dream_context', 'state'), { recursive: true });
    writeFileSync(
      join(projectRoot, '_dream_context', 'state', '.config.json'),
      JSON.stringify({ platforms: ['claude'], packs: [], multiProduct: false, setupVersion: '1.0.0' }),
      'utf-8',
    );
    const cfg = readSetupConfig(projectRoot);
    expect(cfg?.disableNativeMemory).toBe(true);
  });

  it('updateSetupConfig persists disableNativeMemory:false', () => {
    updateSetupConfig(projectRoot, { platforms: ['claude'], disableNativeMemory: false });
    expect(readSetupConfig(projectRoot)?.disableNativeMemory).toBe(false);
  });

  it('an unrelated patch preserves a previously-set disableNativeMemory:false', () => {
    updateSetupConfig(projectRoot, { disableNativeMemory: false });
    updateSetupConfig(projectRoot, { packs: ['engineering'] });
    expect(readSetupConfig(projectRoot)?.disableNativeMemory).toBe(false);
  });

  it('round-trips through writeSetupConfig', () => {
    writeSetupConfig(projectRoot, {
      platforms: ['claude'],
      packs: [],
      multiProduct: false,
      setupVersion: '1.0.0',
      disableNativeMemory: false,
    });
    expect(readSetupConfig(projectRoot)?.disableNativeMemory).toBe(false);
  });
});
