import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ensureContextRoot } from '../context-path.js';
import { readSetupConfig, type SetupConfig } from '../setup-config.js';
import { LocalTaskBackend } from './local.js';
import { createClickUpBackend, type ClickUpBackendDeps } from './clickup.js';
import { createGitHubBackend, type GitHubBackendDeps } from './github.js';
import { SyncLedger, movedCorruptLedgers } from './sync-state.js';
import type { TaskBackend, TaskSyncStatus } from './types.js';

export * from './types.js';
export { LocalTaskBackend, isSafeTaskSlug, readTaskFile } from './local.js';
export { ClickUpTaskBackend, createClickUpBackend, discoverClickUpLists, type DiscoveredList } from './clickup.js';
export { GitHubTaskBackend, createGitHubBackend, discoverGitHubRepos, type DiscoveredRepo, type GitHubBackendDeps } from './github.js';
export { SyncLedger } from './sync-state.js';
export {
  installTaskSyncHooks,
  uninstallTaskSyncHooks,
  hasManagedTaskSyncHooks,
  taskSyncHookScript,
  TASK_SYNC_HOOKS,
} from './git-hooks.js';
export { ensureRemoteBackendGitignore, REMOTE_BACKEND_GITIGNORE_ENTRIES } from './paths.js';

/**
 * Resolve the active task backend for a project.
 *
 * - `contextRoot` is the absolute `_dream_context/` directory; when omitted it
 *   is resolved by walking up from cwd (same as every CLI verb did before).
 * - `config` short-circuits the `.config.json` read (route handlers pass it
 *   when they already loaded it); `undefined` means "read it from disk".
 *
 * `taskBackend` absent or `"local"` → the file-based backend (the default and
 * the pre-#11 behavior). `"clickup"` → the ClickUp remote backend. `"github"`
 * → the GitHub Issues remote backend (same local-mirror pattern). The `deps`
 * shape is shared by the remote backends (adapter/fetchImpl/now/sleep), so the
 * union type stays minimal and non-breaking.
 */
export function getTaskBackend(
  contextRoot?: string,
  config?: SetupConfig | null,
  deps?: ClickUpBackendDeps & GitHubBackendDeps,
): TaskBackend {
  const root = contextRoot ?? ensureContextRoot();
  const cfg = config !== undefined ? config : readSetupConfig(dirname(root));

  if (cfg?.taskBackend === 'clickup') {
    // Mirror reads/writes work offline; only sync() needs token/list (and
    // reports rather than throws when they're missing).
    return createClickUpBackend(root, cfg ?? null, deps);
  }
  if (cfg?.taskBackend === 'github') {
    // Same offline-first mirror pattern; only sync() needs token/repo.
    return createGitHubBackend(root, cfg ?? null, deps);
  }
  return new LocalTaskBackend(join(root, 'state'));
}

/**
 * Lightweight sync status (dashboard badge / doctor). Pure ledger read — no
 * network, safe on any backend (all zeros for local).
 */
export function getTaskSyncStatus(
  contextRoot: string,
  config?: SetupConfig | null,
): TaskSyncStatus {
  const cfg = config !== undefined ? config : readSetupConfig(dirname(contextRoot));
  const ledger = new SyncLedger(contextRoot);
  // Lenient: a status badge never waits on, moves or throws over a ledger file another process is writing.
  const state = ledger.peekSyncStatus();
  const conflictsDir = ledger.conflictsDir();
  const moved = movedCorruptLedgers(contextRoot);
  return {
    backend: cfg?.taskBackend ?? 'local',
    pendingPush: Object.values(state.tasks).filter((t) => t.pendingPush).length,
    queuedOps: ledger.peekQueueLength(),
    conflicts: existsSync(conflictsDir)
      ? readdirSync(conflictsDir).filter((f) => f.endsWith('.md')).length
      : 0,
    watermark: state.watermark,
    ...(moved.length > 0 ? { movedLedgers: moved } : {}),
  };
}
