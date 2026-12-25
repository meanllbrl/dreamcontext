import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { realPath } from './real-path.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface Vault {
  name: string;
  path: string; // resolved absolute path
  /**
   * ISO timestamp of the last time this vault's window was opened from the
   * launcher. Absent for projects registered before this field existed (and for
   * ones never opened) — consumers must treat "missing" as "coldest", never as
   * "now". The Space launcher reads it to place recent projects near the centre.
   */
  lastOpenedAt?: string;
}

export interface VaultRegistry {
  vaults: Vault[];
}

// ─── Errors ───────────────────────────────────────────────────────────────────

export class VaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultError';
  }
}

/** Mirrors `ASSISTANT_VAULT` (src/lib/assistant/home.ts) — kept literal here so this
 *  low-level module imports nothing from the assistant. The resolver-contract test pins both. */
export const RESERVED_ASSISTANT_NAME = '__assistant__';
/** Mirrors `GLOBAL_TEAM_VAULT` (src/lib/global-team/home.ts): the Global team's home, where a
 *  global member talks without a project (plan ekip-penceresi-v2 C5). */
export const RESERVED_GLOBAL_TEAM_NAME = '__global__';

/**
 * THE ONE RESERVED-VAULT TABLE: every hidden machine vault, by its reserved name → its project root.
 * None is ever in `vaults.json`: `addVault` refuses each NAME and each PATH (realpath compare, so a
 * symlink or another name cannot register it), and `resolveVaultContextRoot` refuses both as a
 * `--vault` argument. Who may reach each one is the server's (`resolveRequestVault`, the chat
 * upgrade), never this module's.
 */
export const RESERVED_VAULTS: Readonly<Record<string, (home: string) => string>> = {
  [RESERVED_ASSISTANT_NAME]: (home) => join(home, '.dreamcontext', 'assistant'),
  [RESERVED_GLOBAL_TEAM_NAME]: (home) => join(home, '.dreamcontext', 'global-team'),
};

export function isReservedVaultName(name: unknown): boolean {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(RESERVED_VAULTS, name);
}

/** The reserved name whose home `path` is (or sits inside), else null. Resolved and real paths. */
export function reservedVaultAtPath(path: string, home: string = homedir()): string | null {
  const resolved = resolve(path);
  const realOf = (x: string): string | null => { try { return existsSync(x) ? realPath(x) : null; } catch { return null; } };
  const real = realOf(resolved);
  for (const [name, rootOf] of Object.entries(RESERVED_VAULTS)) {
    const root = rootOf(home);
    if (resolved === root || resolved.startsWith(root + sep)) return name;
    const rootReal = realOf(root);
    if (real && rootReal && (real === rootReal || real.startsWith(rootReal + sep))) return name;
  }
  return null;
}

// ─── Paths ────────────────────────────────────────────────────────────────────

/**
 * Returns the path to the vaults registry file.
 * Accepts an injectable `home` parameter for testability.
 */
export function vaultsFilePath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'vaults.json');
}

// ─── Read ─────────────────────────────────────────────────────────────────────

/**
 * Read the vault registry synchronously.
 * Missing file → [].
 * Malformed JSON → logs + [].
 * Never throws.
 */
export function listVaults(home?: string): Vault[] {
  const filePath = vaultsFilePath(home);
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<VaultRegistry>;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.vaults)) {
      return [];
    }
    return parsed.vaults.filter(
      (v): v is Vault =>
        v !== null &&
        typeof v === 'object' &&
        typeof v.name === 'string' &&
        typeof v.path === 'string',
    );
  } catch {
    console.error('[dreamcontext] vaults.json is malformed — treating registry as empty.');
    return [];
  }
}

// ─── Write ────────────────────────────────────────────────────────────────────

function writeRegistry(filePath: string, registry: VaultRegistry): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(registry, null, 2) + '\n', 'utf-8');
}

// ─── Add ──────────────────────────────────────────────────────────────────────

/**
 * Register a new vault.
 *
 * Validates:
 * - dirPath must exist on disk
 * - dirPath must contain a `_dream_context/` child directory
 * - name must not duplicate an existing vault name
 * - resolved path must not duplicate an existing vault path
 *
 * Throws `VaultError` on any validation failure.
 * Returns the registered `Vault` on success.
 */
/**
 * The registered vault whose folder is `dirPath` (same resolved or real path), the one test
 * `addVault` refuses a second registration by. A caller that finds one lands on ITS name.
 */
export function vaultAtPath(dirPath: string, vaults: readonly Vault[] = listVaults()): Vault | undefined {
  const realOf = (x: string): string => { try { return realPath(x); } catch { return resolve(x); } };
  const resolved = resolve(dirPath);
  const real = realOf(resolved);
  return vaults.find((v) => resolve(v.path) === resolved || realOf(v.path) === real);
}

export function addVault(name: string, dirPath: string, home?: string): Vault {
  const resolved = resolve(dirPath);

  // A hidden vault (the Assistant's, the Global team's) is reached by its one reserved name and
  // must never be registered — registering it would put it in the Launcher, ⌘P, peers and
  // federation. Its PATH is refused too, so it cannot come in under another name.
  if (name === RESERVED_ASSISTANT_NAME) {
    throw new VaultError(`"${name}" is reserved for the dreamcontext Assistant.`);
  }
  if (isReservedVaultName(name)) {
    throw new VaultError(`"${name}" is reserved for dreamcontext.`);
  }
  const reservedAt = reservedVaultAtPath(resolved, home ?? homedir());
  if (reservedAt) {
    throw new VaultError(`${resolved} is dreamcontext's own hidden folder (${reservedAt}), not a project.`);
  }

  // Validate existence
  if (!existsSync(resolved)) {
    throw new VaultError(`Path does not exist: ${resolved}`);
  }

  // Validate _dream_context/ child
  if (!existsSync(join(resolved, '_dream_context'))) {
    throw new VaultError(
      `Path is not a dreamcontext project (no _dream_context/ directory): ${resolved}`,
    );
  }

  const filePath = vaultsFilePath(home);
  const existing = listVaults(home);

  // Duplicate name check
  if (existing.some((v) => v.name === name)) {
    throw new VaultError(`A vault named "${name}" is already registered.`);
  }

  // Duplicate path check (compare resolved paths)
  if (vaultAtPath(resolved, existing)) {
    throw new VaultError(`Path is already registered: ${resolved}`);
  }

  const vault: Vault = { name, path: resolved };
  const registry: VaultRegistry = { vaults: [...existing, vault] };
  writeRegistry(filePath, registry);

  return vault;
}

// ─── Touch ────────────────────────────────────────────────────────────────────

/**
 * Stamp `lastOpenedAt` on a vault — called when its window is opened from the
 * launcher, so the Space view can order projects by recency (recent = near the
 * centre). Idempotent and forgiving: an unknown name is a no-op returning false,
 * and a write failure is swallowed (recency is decoration, never a blocker).
 */
export function touchVault(name: string, home?: string, now: Date = new Date()): boolean {
  const existing = listVaults(home);
  const index = existing.findIndex((v) => v.name === name);
  if (index === -1) return false;

  const updated = existing.map((v, i) =>
    i === index ? { ...v, lastOpenedAt: now.toISOString() } : v,
  );
  try {
    writeRegistry(vaultsFilePath(home), { vaults: updated });
    return true;
  } catch {
    return false;
  }
}

// ─── Resolve ──────────────────────────────────────────────────────────────────

/**
 * Resolve a `--vault` argument (registered name or filesystem path) to the
 * absolute `_dream_context/` context root for that vault.
 *
 * Resolution order:
 * 1. If `arg` matches a registered vault name in `listVaults(home)`, use its path.
 * 2. Otherwise treat `arg` as a filesystem path and `resolve()` it.
 *
 * In both cases the resolved project directory must:
 * - exist on disk
 * - contain a `_dream_context/` child directory
 *
 * Returns `join(resolved, '_dream_context')` on success.
 * Throws `VaultError` on any validation failure.
 *
 * Injectable `home` parameter makes this fully testable without touching the
 * real `~/.dreamcontext/vaults.json`.
 */
export function resolveVaultContextRoot(arg: string, home: string = homedir(), opts: { ownAssistant?: boolean } = {}): string {
  // Explicit early refusal: without it the raw-path fallback below would `resolve()` the
  // reserved name against the cwd. The hidden vault is not a peer, not a federation target
  // and not a `--vault` argument.
  if (arg === RESERVED_ASSISTANT_NAME) {
    throw new VaultError(`"${arg}" is the dreamcontext Assistant, not a project vault.`);
  }
  if (isReservedVaultName(arg)) {
    throw new VaultError(`"${arg}" is dreamcontext's own hidden vault, not a project vault.`);
  }
  const vaults = listVaults(home);

  // Try registered-name match first
  const named = vaults.find((v) => v.name === arg);
  const resolved = named ? named.path : resolve(arg);

  // Its path is refused like its name: `--vault ~/.dreamcontext/assistant` is the same vault.
  const hidden = join(home, '.dreamcontext', 'assistant');
  if (!opts.ownAssistant && (resolved === hidden || resolved.startsWith(hidden + sep)
    || (existsSync(resolved) && existsSync(hidden) && realPath(resolved) === realPath(hidden)))) {
    throw new VaultError(`"${arg}" is the dreamcontext Assistant, not a project vault.`);
  }
  if (reservedVaultAtPath(resolved, home) === RESERVED_GLOBAL_TEAM_NAME) {
    throw new VaultError(`"${arg}" is dreamcontext's own hidden vault, not a project vault.`);
  }

  // Require the directory to exist
  if (!existsSync(resolved)) {
    throw new VaultError(`Vault path does not exist: ${resolved}`);
  }

  // Require _dream_context/ child
  if (!existsSync(join(resolved, '_dream_context'))) {
    throw new VaultError(
      `Path is not a dreamcontext project (no _dream_context/ directory): ${resolved}`,
    );
  }

  return join(resolved, '_dream_context');
}

// ─── Remove ───────────────────────────────────────────────────────────────────

/**
 * Remove a vault by name.
 * Returns true if a vault was removed, false if no vault with that name exists.
 * Never throws.
 */
export function removeVault(name: string, home?: string): boolean {
  const existing = listVaults(home);
  const index = existing.findIndex((v) => v.name === name);
  if (index === -1) return false;

  const remaining = existing.filter((_, i) => i !== index);
  const filePath = vaultsFilePath(home);
  writeRegistry(filePath, { vaults: remaining });
  return true;
}
