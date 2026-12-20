import { migratePostsIgnoreBlocks } from '../lib/automations/sharing.js';
import type { Migration, MigrationStepResult } from './types.js';

/**
 * Migration 0.50.2: Threads posts stay on this Mac (plan threads C1, settled r3-critic-1).
 *
 * Threads posts land at `automations/posts/<author>/<day>-<machineId>.md`. Nothing in the
 * automations ignore block matches that path, so on an install from before Threads a post would
 * be TRACKED and published by brain sync: the owner's reading list, his replies and his hand-offs,
 * on a teammate's machine. The posts writer writes the ignore rule before the first post file, so
 * this step only matters for installs that already had an automations block (or a posts folder):
 * it adds `automations/posts/*\/*` to both governing `.gitignore` files now, at upgrade.
 *
 * No ordering concern (unlike 0.28.0): posts are never negated in phase 1, so the entry is a plain
 * idempotent append. A vault with neither an automations block nor a posts folder is left alone;
 * its first post writes the rule.
 *
 * Deterministic (no agentTask) and idempotent: a second run reports `detected` and writes nothing.
 */
export const migration0502: Migration = {
  version: '0.50.2',
  steps: [
    (root: string): MigrationStepResult => {
      const step = 'threads-posts-ignore';
      const touched = migratePostsIgnoreBlocks(root);
      if (touched.length === 0) {
        return {
          step,
          filesTouched: [],
          summary: 'Threads posts ignore rule already present (or nothing to protect yet) — nothing to do',
          detected: true,
        };
      }
      const added = touched.reduce((n, t) => n + t.added.length, 0);
      return {
        step,
        filesTouched: touched.map((t) => t.path),
        summary: `Added ${added} ignore line${added === 1 ? '' : 's'} so Threads posts never leave this Mac`,
        detected: false,
      };
    },
  ],
};
