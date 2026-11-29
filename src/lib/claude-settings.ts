import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Toggle Claude Code's native auto-memory in `<projectRoot>/.claude/settings.json`.
 *
 * Claude Code v2.1.59+ auto-loads/writes a `MEMORY.md` per project; the documented
 * kill-switch is the `autoMemoryEnabled` setting. dreamcontext disables it by default
 * so it is the single source of project memory (two competing memory systems dilute
 * recall). `disable === true` writes `autoMemoryEnabled: false`; `false` writes `true`.
 *
 * Idempotent: returns `true` only when the file content actually changed. Preserves
 * every other key in the settings file (e.g. hooks). Server-safe — this module imports
 * no interactive deps, so server routes may import it (see control-plane-api.md).
 */
export function applyClaudeAutoMemory(projectRoot: string, disable: boolean): boolean {
  const settingsPath = join(projectRoot, '.claude', 'settings.json');

  const settings = readClaudeSettings(settingsPath);

  const desired = !disable; // autoMemoryEnabled is the inverse of "disable native memory"
  if (settings.autoMemoryEnabled === desired) return false;

  settings.autoMemoryEnabled = desired;
  writeClaudeSettings(settingsPath, settings);
  return true;
}

// ─── The hands-free store's deny rules (D12) ───────────────────────────────

/** Claude Code permission rules that keep every session in a dreamcontext project out of the
 *  hands-free Mac store (the Mac's identity, the lease credentials, the paired phones). The
 *  PreToolUse write gate covers writes too; these add the Read floor without a hook per Read. */
export const HANDSFREE_DENY_RULES = [
  'Read(~/.dreamcontext/handsfree-mac/**)',
  'Edit(~/.dreamcontext/handsfree-mac/**)',
] as const;

export type DenyRulesResult = 'added' | 'unchanged' | 'unparseable';

/**
 * Merge {@link HANDSFREE_DENY_RULES} into `permissions.deny` of `<projectRoot>/.claude/settings.json`.
 * Never removes the user's own entries, keeps every other key, and REFUSES (writes nothing) when
 * the file exists but does not parse or its `permissions`/`deny` have the wrong shape: writing
 * over a hand-edited file would lose it.
 */
export function applyHandsfreeDenyRules(projectRoot: string): DenyRulesResult {
  const settingsPath = join(projectRoot, '.claude', 'settings.json');
  let settings: Record<string, unknown> = {};
  if (existsSync(settingsPath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'unparseable';
      settings = parsed as Record<string, unknown>;
    } catch {
      return 'unparseable';
    }
  }
  const perms = settings.permissions;
  if (perms !== undefined && (!perms || typeof perms !== 'object' || Array.isArray(perms))) return 'unparseable';
  const p = (perms ?? {}) as Record<string, unknown>;
  if (p.deny !== undefined && (!Array.isArray(p.deny) || !p.deny.every((r) => typeof r === 'string'))) return 'unparseable';
  const deny = (p.deny ?? []) as string[];
  const missing = HANDSFREE_DENY_RULES.filter((r) => !deny.includes(r));
  if (!missing.length) return 'unchanged';
  settings.permissions = { ...p, deny: [...deny, ...missing] };
  writeClaudeSettings(settingsPath, settings);
  return 'added';
}

// ─── Shared read/write ──────────────────────────────────────────────────────

function readClaudeSettings(settingsPath: string): Record<string, unknown> {
  if (!existsSync(settingsPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to empty
  }
  return {};
}

function writeClaudeSettings(settingsPath: string, settings: Record<string, unknown>): void {
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf-8');
}

// ─── statusLine registration (pack-shipped) ─────────────────────────────────

export interface StatusLineSetting {
  type: 'command';
  command: string;
  padding?: number;
}

export type StatusLineApplyResult = 'installed' | 'refreshed' | 'unchanged' | 'conflict';

/**
 * Register a pack-shipped statusLine in `<projectRoot>/.claude/settings.json`.
 *
 * Ownership policy — a user's own statusLine is NEVER clobbered:
 *  - no statusLine present            → write ours, 'installed'
 *  - present and identical            → 'unchanged'
 *  - present and ours (same script)   → overwrite (refresh on update), 'refreshed'
 *  - present and foreign              → leave it, 'conflict' (caller warns)
 *
 * "Ours" is detected by the script basename appearing in the existing command —
 * robust across `node .claude/x.cjs` vs an absolute-path variant.
 */
export function applyClaudeStatusLine(
  projectRoot: string,
  statusLine: StatusLineSetting,
): StatusLineApplyResult {
  const settingsPath = join(projectRoot, '.claude', 'settings.json');
  const settings = readClaudeSettings(settingsPath);

  const existing = settings.statusLine as Record<string, unknown> | undefined;
  if (existing && typeof existing === 'object') {
    const existingCmd = typeof existing.command === 'string' ? existing.command : '';
    if (JSON.stringify(existing) === JSON.stringify(statusLine)) return 'unchanged';
    const script = scriptBasename(statusLine.command);
    if (!script || !existingCmd.includes(script)) return 'conflict';
    settings.statusLine = statusLine;
    writeClaudeSettings(settingsPath, settings);
    return 'refreshed';
  }

  settings.statusLine = statusLine;
  writeClaudeSettings(settingsPath, settings);
  return 'installed';
}

/**
 * Remove a pack-shipped statusLine on uninstall — only when the registered
 * command still references the pack's script (never removes a foreign one).
 * Returns true when the setting was removed.
 */
export function removeClaudeStatusLine(projectRoot: string, command: string): boolean {
  const settingsPath = join(projectRoot, '.claude', 'settings.json');
  const settings = readClaudeSettings(settingsPath);

  const existing = settings.statusLine as Record<string, unknown> | undefined;
  if (!existing || typeof existing !== 'object') return false;
  const existingCmd = typeof existing.command === 'string' ? existing.command : '';
  const script = scriptBasename(command);
  if (!script || !existingCmd.includes(script)) return false;

  delete settings.statusLine;
  writeClaudeSettings(settingsPath, settings);
  return true;
}

/** Last path segment of the script a statusLine command runs (e.g. "statusline-goalskill.cjs"). */
function scriptBasename(command: string): string | null {
  const parts = command.trim().split(/\s+/);
  const scriptArg = parts.find((p) => /\.(cjs|mjs|js|sh|py)$/.test(p));
  if (!scriptArg) return null;
  const segs = scriptArg.split('/');
  return segs[segs.length - 1] || null;
}
