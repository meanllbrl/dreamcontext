import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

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
  // The shell names the store too (app-sabit-pwa C3: the App host store's tokens and verifiers
  // live there). Narrowed to the store's path, so `src/**/handsfree-mac.ts` stays nameable.
  'Bash(*.dreamcontext/handsfree-mac*)',
  // Phone widget keys (telefon-widget D5): the hash of each App's phone key.
  'Read(~/.dreamcontext/widgets/**)',
  'Edit(~/.dreamcontext/widgets/**)',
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

// ─── The share-edge deny entries (plan tahta-uyku-kopya D12) ─────────────────

/**
 * Closes the owner's Cloudflare store (`~/.dreamcontext/share-edge/`) to Claude Code's own file
 * and shell tools, and the launcher's settings files (`~/.dreamcontext/claude-launch/`) to agent
 * edits. Claude Code applies Read rules to Grep and Glob. Merged beside existing entries, never
 * replacing them, into the user settings, every registered vault's settings and every `flag`
 * start's own `--settings` file (`claude-launch.ts`).
 */
export const SHARE_EDGE_DENY: readonly string[] = [
  'Read(~/.dreamcontext/share-edge/**)',
  'Edit(~/.dreamcontext/share-edge/**)',
  'Write(~/.dreamcontext/share-edge/**)',
  'Bash(*share-edge*)',
  'Edit(~/.dreamcontext/claude-launch/**)',
  'Write(~/.dreamcontext/claude-launch/**)',
];

/** Only on a `flag` start's own file: a hookless session's shell cannot name the launcher folder. */
export const FLAG_EXTRA_DENY: readonly string[] = ['Bash(*.dreamcontext/claude-launch*)'];

export type DenyMergeResult = 'merged' | 'unchanged' | 'unparseable' | 'unwritable';

/** True when `doc.permissions.deny` holds every SHARE_EDGE_DENY entry. */
export function holdsShareEdgeDeny(doc: unknown): boolean {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
  const perms = (doc as Record<string, unknown>).permissions;
  if (!perms || typeof perms !== 'object' || Array.isArray(perms)) return false;
  const deny = (perms as Record<string, unknown>).deny;
  return Array.isArray(deny) && SHARE_EDGE_DENY.every((d) => deny.includes(d));
}

/** `doc` with the deny entries appended (order kept, dedup); the input is not mutated. */
export function mergeShareEdgeDeny(doc: Record<string, unknown>, extra: readonly string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };
  const perms = out.permissions && typeof out.permissions === 'object' && !Array.isArray(out.permissions)
    ? { ...(out.permissions as Record<string, unknown>) } : {};
  const deny = Array.isArray(perms.deny) ? [...(perms.deny as unknown[])] : [];
  for (const d of [...SHARE_EDGE_DENY, ...extra]) if (!deny.includes(d)) deny.push(d);
  perms.deny = deny;
  out.permissions = perms;
  return out;
}

/**
 * Merge the deny entries into one settings file. A missing file is created; a file that does not
 * parse (or is not an object) is LEFT UNTOUCHED and reported as `unparseable`. A symlinked file is
 * resolved through realpath and its target written in place (never renamed over the link); the
 * file is re-read right before the write so a concurrent edit is not lost.
 */
export function mergeShareEdgeDenyFile(settingsPath: string): DenyMergeResult {
  let target = settingsPath;
  let linked = false;
  try { if (lstatSync(settingsPath).isSymbolicLink()) { target = realpathSync(settingsPath); linked = true; } } catch { /* missing: created below */ }
  const read = (): Record<string, unknown> | null | 'bad' => {
    if (!existsSync(target)) return null;
    try {
      const v = JSON.parse(readFileSync(target, 'utf-8')) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : 'bad';
    } catch { return 'bad'; }
  };
  const first = read();
  if (first === 'bad') return 'unparseable';
  if (first && holdsShareEdgeDeny(first)) return 'unchanged';
  const now = read();
  if (now === 'bad') return 'unparseable';
  const text = JSON.stringify(mergeShareEdgeDeny(now ?? {}), null, 2) + '\n';
  try {
    mkdirSync(dirname(target), { recursive: true });
    if (linked || !existsSync(target)) {
      writeFileSync(target, text, 'utf-8');
    } else {
      const tmp = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`;
      writeFileSync(tmp, text, 'utf-8');
      renameSync(tmp, target);
    }
  } catch { return 'unwritable'; }
  return 'merged';
}

/** The Claude Code user settings file (`$CLAUDE_CONFIG_DIR/settings.json` when set). */
export function userClaudeSettingsPath(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.CLAUDE_CONFIG_DIR && env.CLAUDE_CONFIG_DIR.trim() ? env.CLAUDE_CONFIG_DIR : join(home, '.claude');
  return join(dir, 'settings.json');
}

/** A vault's project root (`<root>/.claude/settings.json` is its settings). */
export function vaultProjectRoot(vaultPath: string): string {
  return basename(vaultPath) === '_dream_context' ? dirname(vaultPath) : vaultPath;
}

export interface ShareEdgeProtection {
  /** True when the user settings and every registered vault's settings hold the six entries. */
  protected: boolean;
  /** Registered vaults whose settings do not parse (named to the owner; nothing is written). */
  unprotected: string[];
}

/** Read-only: does every settings source hold the deny entries? A vault whose folder is gone is skipped. */
export function shareEdgeProtection(vaults: ReadonlyArray<{ name: string; path: string }>, home: string = homedir(), env: NodeJS.ProcessEnv = process.env): ShareEdgeProtection {
  const holds = (p: string): boolean | 'bad' => {
    if (!existsSync(p)) return false;
    try { return holdsShareEdgeDeny(JSON.parse(readFileSync(p, 'utf-8'))); } catch { return 'bad'; }
  };
  const unprotected: string[] = [];
  let all = holds(userClaudeSettingsPath(home, env)) === true;
  for (const v of vaults) {
    const root = vaultProjectRoot(v.path);
    if (!existsSync(root)) continue;
    const h = holds(join(root, '.claude', 'settings.json'));
    if (h === 'bad') unprotected.push(v.name);
    if (h !== true) all = false;
  }
  return { protected: all && unprotected.length === 0, unprotected };
}

/**
 * Write the deny entries into the user settings and every registered vault (setup, update and
 * connect), then report the protection state.
 */
export function ensureShareEdgeDeny(vaults: ReadonlyArray<{ name: string; path: string }>, home: string = homedir(), env: NodeJS.ProcessEnv = process.env): ShareEdgeProtection {
  mergeShareEdgeDenyFile(userClaudeSettingsPath(home, env));
  for (const v of vaults) {
    const root = vaultProjectRoot(v.path);
    if (!existsSync(root)) continue;
    mergeShareEdgeDenyFile(join(root, '.claude', 'settings.json'));
  }
  return shareEdgeProtection(vaults, home, env);
}
