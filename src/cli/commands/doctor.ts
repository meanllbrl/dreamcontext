import { removeOldNpmCopies } from '../../lib/old-npm-cli.js';
import { resolveBrainSyncEnabled, resolveMode } from '../../lib/git-sync/brain-repo.js';
import { readSyncHealth, syncProblems } from '../../lib/git-sync/sync-health.js';
import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import chalk from 'chalk';
import { resolveContextRoot } from '../../lib/context-path.js';
import { formatBytes, readLastClean, tmpSize } from '../../lib/tmp-clean.js';
import { header } from '../../lib/format.js';
import { CHECK_COPY } from '../../lib/onboarding/copy.js';
import { antigravityAgentName, antigravityRuntime } from '../../lib/antigravity-accounts.js';
import { listInstanceAccounts } from '../../lib/instance-accounts.js';
import { findTool } from '../../lib/tool-finder.js';
import { bridgeNode, BRIDGE_MIN_NODE_TEXT } from '../../lib/t3-bridge/node-floor.js';
import type { ReadinessReport } from '../../lib/onboarding/types.js';
import { createTtyDeps, renderReadiness, type TtyDeps } from '../onboarding-tty.js';
import { listUnfencedDataStructures } from '../../lib/data-structures-migration.js';
import { hasTaskOverride, loadTaskOverride, hasCustomStatuses } from '../../lib/overrides.js';
import { DEFAULT_STATUSES, SHIPPED_STATUS_KEYS, isKnown, normalizeStatusKey, parentOf, statusKeys, type StatusDef } from '../../lib/task-status.js';
import { foldAscii } from '../../lib/fold-ascii.js';
import { statusToClickUp, statusFromClickUp } from '../../lib/task-backend/clickup-map.js';
import { SyncLedger } from '../../lib/task-backend/sync-state.js';
import { listObjectives, getObjective, isSafeObjectiveSlug, isCalendarDate, OBJECTIVE_STATUSES } from '../../lib/objectives-store.js';
import { auditFeatureLinks, reconcileFeatureLinks, type LinkAudit } from '../../lib/feature-links.js';
import { buildRoadmapModel } from '../../lib/roadmap-model.js';
import { auditObjectiveLinkLoss } from '../../lib/roadmap-link-audit.js';
import { listVaults, type Vault } from '../../lib/vaults.js';
import { dirname } from 'node:path';
import { listInsights, getInsight, readCache } from '../../lib/lab/store.js';
import { listRejectedLabFiles } from '../../lib/lab/block-library.js';
import { parseFunnelSet, FUNNEL_HISTORY_MAX } from '../../lib/lab/funnel.js';
import { parseMatrixSet, MATRIX_HISTORY_MAX, MATRIX_HISTORY_MAX_BYTES } from '../../lib/lab/matrix.js';
import { parseAppSpec } from '../../lib/lab/app.js';
import { parseDatasetBundle, DATASET_HISTORY_MAX, DATASET_HISTORY_MAX_BYTES } from '../../lib/lab/dataset.js';
import { RENDERS } from '../../lib/lab/types.js';
import { gitignoreCovers } from '../../lib/gitignore.js';
import { inspectJsonArray } from '../../lib/json-file.js';
import { readSetupConfig, isLearningEnabled } from '../../lib/setup-config.js';
import { hasInvalidSleepThresholds } from '../../lib/sleep-consolidation.js';
import { isKnownSleepModel } from '../../lib/sleep-settings.js';
import { invalidRules } from '../../lib/rules-store.js';
import { hasPeopleLayout, listPeople, personFilePath } from '../../lib/people-store.js';
import { resolveActivePerson } from '../../lib/people-resolve.js';
import { readFrontmatter } from '../../lib/frontmatter.js';
import { listTheses, isSafeThesisSlug, thesesDir } from '../../lib/theses/store.js';
import { THESIS_STATUSES, THESIS_KINDS, EVIDENCE_VERDICTS, EVIDENCE_SOURCES } from '../../lib/theses/types.js';
import {
  auditCoreFileSizes, CORE_FILE_CHAR_CEILING, CORE_FILE_LINE_CEILING,
  type CoreFileSizeAudit,
} from '../../lib/core-index.js';
import { measureSnapshot, type SnapshotMeasurement } from './snapshot.js';
import { agentKeyOf, readManifestFrontmatter } from '../../lib/agents/slot.js';
import { strayIdentitySections } from '../../lib/automations/store.js';
import { resolveBudget, HOOK_OUTPUT_MAX_CHARS, SNAPSHOT_DELIVERY_CHAR_LIMIT, HARNESS_PREVIEW_CHARS } from '../../lib/snapshot-budget.js';
import { sessionStartPartsInstalled } from '../../lib/hook-delivery.js';
import { scanContextDelivery } from '../../lib/context-delivery-audit.js';
import type { NeverEvictSectionId } from '../../lib/snapshot-caps.js';
import { listWhiteboards, readWhiteboard } from '../../lib/whiteboards/store.js';
import { boardDuplicates, duplicateLines, hasDuplicates } from '../../lib/whiteboards/design-duplicates.js';
import { buildMemoryIndex } from '../../lib/memory-index.js';
import { memoryVersion } from '../../lib/memory-version.js';
import { folderBytes, memoryBackupRoot, memoryV2PressedAt, readStoredReport } from '../../lib/memory-v2-activate.js';
import { homedir as osHomedir } from 'node:os';
import { readMemoryTags, MEMORY_TAGS_REL } from '../../lib/memory-tags.js';
import { hasRecordsStore, loadFold } from '../../lib/records-store.js';
import { closedGateLine, personGate } from '../../lib/person-gate.js';

/**
 * Remove content that represents documented mentions of placeholder syntax
 * rather than actual unfilled placeholders. Strips:
 *   - fenced code blocks (```...```)
 *   - inline-code spans (`...`)
 *   - double-quoted strings ("...")
 *
 * What remains is plain prose where a bare `{{TOKEN}}`, `(Add your ...)`, or
 * `(To be defined)` is a genuine unfilled stub.
 */
function stripDocumentedMentions(content: string): string {
  // Remove fenced code blocks first (multi-line, greedy across newlines)
  let result = content.replace(/```[\s\S]*?```/g, '');
  // Remove inline-code spans
  result = result.replace(/`[^`]*`/g, '');
  // Remove double-quoted strings (single-line only to avoid runaway matches)
  result = result.replace(/"[^"\n]*"/g, '');
  return result;
}

export interface CheckResult {
  name: string;
  /** `info` is a fact worth reading that needs no action: it never counts as a warning. */
  status: 'ok' | 'info' | 'warn' | 'error';
  message: string;
  /** Stable diagnostic slug (e.g. `doctor/core-file-ceiling`). Derived from `name` when unset. */
  code?: string;
  /** What is broken — file, entity, field. */
  subject?: Record<string, unknown>;
  /** Measured proof — bytes, counts, matched text, unresolved refs. */
  evidence?: Record<string, unknown>;
  /** Concrete repairs to choose from. A consumer repairs by picking one, not by guessing. */
  supportedFixes?: string[];
}

export interface DoctorReport {
  version: 1;
  summary: { ok: number; info?: number; warn: number; error: number };
  checks: Array<CheckResult & { code: string }>;
}

/** Fallback so every reported check carries a stable code even before it is hand-annotated. */
export function deriveCode(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `doctor/${slug || 'check'}`;
}

export function buildDoctorReport(results: CheckResult[]): DoctorReport {
  const checks = results.map((r) => ({ ...r, code: r.code ?? deriveCode(r.name) }));
  return {
    version: 1,
    summary: {
      ok: checks.filter((r) => r.status === 'ok').length,
      info: checks.filter((r) => r.status === 'info').length,
      warn: checks.filter((r) => r.status === 'warn').length,
      error: checks.filter((r) => r.status === 'error').length,
    },
    checks,
  };
}

function checkFile(root: string, relPath: string, label: string, required: boolean): CheckResult {
  const fullPath = join(root, relPath);
  if (!existsSync(fullPath)) {
    return {
      name: label,
      status: required ? 'error' : 'warn',
      message: required ? `Missing: ${relPath}` : `Optional file not found: ${relPath}`,
      code: 'doctor/missing-file',
      subject: { file: relPath },
      supportedFixes: required
        ? [`create ${relPath} with real content`, 'run `dreamcontext init` if the whole scaffold is missing']
        : undefined,
    };
  }

  const stat = statSync(fullPath);
  if (stat.size === 0) {
    return {
      name: label,
      status: 'warn',
      message: `Empty file: ${relPath}`,
      code: 'doctor/empty-file',
      subject: { file: relPath },
      supportedFixes: [`write real content into ${relPath} — an empty file is worse than none`],
    };
  }

  // Check for placeholder content in markdown files.
  // Ignore mentions that appear inside fenced code blocks, inline-code spans,
  // or double-quoted strings — those are documented examples, not real stubs.
  if (relPath.endsWith('.md')) {
    const content = readFileSync(fullPath, 'utf-8');
    const stripped = stripDocumentedMentions(content);
    const markers = ['(Add your', '{{', '(To be defined)'].filter((m) => stripped.includes(m));
    if (markers.length > 0) {
      return {
        name: label,
        status: 'warn',
        message: `Contains placeholder content: ${relPath}`,
        code: 'doctor/placeholder-content',
        subject: { file: relPath },
        evidence: { placeholders: markers },
        supportedFixes: [
          `replace the placeholder text in ${relPath} with real project content`,
          'delete the templated section if there is nothing real to say',
        ],
      };
    }
  }

  return { name: label, status: 'ok', message: relPath };
}

/**
 * Validate a JSON data file: it parses, AND its top-level shape is the one the
 * readers require.
 *
 * Parsing alone is not enough. `core/CHANGELOG.json` and `core/RELEASES.json`
 * are read by `readJsonArray()`, which needs a **bare array** — a vault
 * scaffolded by hand as `{"entries": []}` / `{"releases": []}` parses fine,
 * so a parse-only check reported OK while `core releases add` failed loudly
 * and the snapshot's recent-changelog section came back empty in silence.
 * `expect` closes that gap; the recoverable wrapper shape is a `warn` (readers
 * unwrap it, the next write normalises it) and an unreadable shape is an
 * `error`.
 */
export function checkJson(
  root: string,
  relPath: string,
  label: string,
  expect: 'array' | 'object',
): CheckResult {
  const fullPath = join(root, relPath);
  if (!existsSync(fullPath)) {
    return {
      name: label, status: 'error', message: `Missing: ${relPath}`,
      code: 'doctor/missing-file',
      subject: { file: relPath },
      supportedFixes: [`create ${relPath}`, 'run `dreamcontext init` if the whole scaffold is missing'],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(fullPath, 'utf-8'));
  } catch (err) {
    return {
      name: label, status: 'error', message: `Malformed JSON: ${relPath}`,
      code: 'doctor/malformed-json',
      subject: { file: relPath },
      evidence: { parseError: err instanceof Error ? err.message : String(err) },
      supportedFixes: [`repair the JSON syntax in ${relPath} at the position named by the parse error`],
    };
  }

  if (expect === 'array') {
    const shape = inspectJsonArray(parsed);
    if (shape.kind === 'wrapped') {
      return {
        name: label, status: 'warn',
        message:
          `Wrapped JSON array: ${relPath} holds {"${shape.wrapperKey}": [...]}, not a bare array `
          + '— readers unwrap it and the next write normalises the file, but fix it to be sure',
        code: 'doctor/json-wrapped-array',
        subject: { file: relPath, expected: 'array' },
        evidence: {
          wrapperKey: shape.wrapperKey,
          topLevelKeys: Object.keys(parsed as Record<string, unknown>),
          items: shape.array.length,
        },
        supportedFixes: [
          `rewrite ${relPath} as the bare array under its "${shape.wrapperKey}" key, dropping the wrapper object`,
          `write to it once (e.g. \`dreamcontext core changelog add …\`) — the write normalises ${relPath} in place`,
        ],
      };
    }
    if (shape.kind === 'invalid') {
      return {
        name: label, status: 'error',
        message: `Expected a JSON array in ${relPath}, got ${shape.actual}`,
        code: 'doctor/json-not-array',
        subject: { file: relPath, expected: 'array' },
        evidence: { actual: shape.actual },
        supportedFixes: [
          `rewrite ${relPath} as a bare JSON array ([...]) holding the entries it should have`,
          `reset it to \`[]\` if it holds nothing worth keeping`,
        ],
      };
    }
    return { name: label, status: 'ok', message: relPath };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const actual = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
    return {
      name: label, status: 'error',
      message: `Expected a JSON object in ${relPath}, got ${actual}`,
      code: 'doctor/json-not-object',
      subject: { file: relPath, expected: 'object' },
      evidence: { actual },
      supportedFixes: [`rewrite ${relPath} as a JSON object ({...})`],
    };
  }

  return { name: label, status: 'ok', message: relPath };
}

function checkDirectory(root: string, relPath: string, label: string): CheckResult {
  const fullPath = join(root, relPath);
  if (!existsSync(fullPath)) {
    return {
      name: label, status: 'error', message: `Missing directory: ${relPath}`,
      code: 'doctor/missing-directory',
      subject: { directory: relPath },
      supportedFixes: ['run `dreamcontext init` to scaffold the missing directories'],
    };
  }
  return { name: label, status: 'ok', message: relPath };
}

/**
 * Validate that knowledge/data-structures/ exists and contains at least one .md
 * file (default.md for single-product OR <product>.md for multi-product).
 *
 * Emits migration hints when the OLD core/data-structures/ (or the even-older
 * legacy core/5.data_structures.sql) is still present — both are left in place
 * by the migration so the user deletes them after confirming.
 */
function checkDataStructures(root: string): CheckResult[] {
  const results: CheckResult[] = [];
  const dirRel = 'knowledge/data-structures';
  const dirAbs = join(root, dirRel);
  const oldRel = 'core/data-structures';
  const oldAbs = join(root, oldRel);
  const oldExists = existsSync(oldAbs);
  const legacyRel = 'core/5.data_structures.sql';
  const legacyExists = existsSync(join(root, legacyRel));

  if (!existsSync(dirAbs)) {
    if (oldExists) {
      results.push({
        name: 'Data structures',
        status: 'warn',
        message:
          `Data structures still under ${oldRel}/; new home ${dirRel}/ missing. `
          + `Run a sleep cycle — \`sleep start\` migrates them to ${dirRel}/ (the old dir is left for you to delete).`,
      });
    } else if (legacyExists) {
      results.push({
        name: 'Data structures',
        status: 'warn',
        message:
          `Legacy ${legacyRel} present; ${dirRel}/ missing. `
          + `Run a sleep cycle — sleep-product migrates it to ${dirRel}/default.md.`,
      });
    } else {
      results.push({
        name: 'Data structures',
        status: 'warn',
        message: `Optional directory not found: ${dirRel}`,
      });
    }
    return results;
  }

  let mdCount = 0;
  try {
    mdCount = readdirSync(dirAbs).filter((f) => f.endsWith('.md')).length;
  } catch {
    results.push({
      name: 'Data structures',
      status: 'error',
      message: `Unreadable directory: ${dirRel}`,
    });
    return results;
  }

  if (mdCount === 0) {
    results.push({
      name: 'Data structures',
      status: 'warn',
      message: `${dirRel}/ exists but contains no .md files (expected default.md or <product>.md)`,
    });
  } else {
    results.push({
      name: 'Data structures',
      status: 'ok',
      message: `${dirRel}/ (${mdCount} file${mdCount > 1 ? 's' : ''})`,
    });
  }

  const unfenced = listUnfencedDataStructures(root);
  if (unfenced.length > 0) {
    results.push({
      name: 'Data structures (formatting)',
      status: 'warn',
      message:
        `${unfenced.length} file(s) not \`\`\`sql-fenced (won't render as SQL in the dashboard): ${unfenced.join(', ')}. `
        + 'Run `sleep start` to fence them.',
    });
  }

  if (oldExists) {
    results.push({
      name: 'Data structures (old location)',
      status: 'warn',
      message:
        `Old ${oldRel}/ still present alongside the new ${dirRel}/. `
        + `Migration leaves it in place; delete it once you've confirmed ${dirRel}/ is current.`,
    });
  }
  if (legacyExists) {
    results.push({
      name: 'Data structures (legacy)',
      status: 'warn',
      message:
        `Legacy ${legacyRel} still present. `
        + `Delete it once you've confirmed ${dirRel}/default.md is current.`,
    });
  }

  return results;
}

/**
 * Features are typed knowledge under knowledge/features/ (migration 0.10.7).
 * Non-fatal: PASS when core/features/ is absent or empty (fully migrated, or
 * a brain that never had features). WARN — never error — when *.md files
 * remain, since a partial migration failure must not fail `doctor` outright;
 * it points at `dreamcontext update` to retry the pending migration.
 */
/**
 * Report the two ways a configured sleep setting can end up doing nothing:
 *
 *  - a NON-MONOTONIC threshold ladder, which `resolveSleepThresholds` discards
 *    WHOLE (never half-applies) and falls back to the defaults for. The CLI and
 *    the dashboard both refuse to write one, so reaching this state means the
 *    file was hand-edited or arrived via a merge.
 *  - an UNKNOWN specialist model (only reachable via `--allow-unknown` or a hand
 *    edit). It is not necessarily wrong — it may simply be newer than this build
 *    — but if it does not exist at run time the specialist dies mid-cycle, and
 *    a warning here is far cheaper than that.
 */
function checkSleepSettings(root: string): CheckResult[] {
  const results: CheckResult[] = [];
  const sleep = readSetupConfig(dirname(root))?.sleep;
  if (!sleep) return results;

  if (hasInvalidSleepThresholds(sleep)) {
    const t = sleep.thresholds ?? {};
    results.push({
      name: 'Sleep thresholds',
      status: 'warn',
      message: `Configured thresholds are not strictly increasing `
        + `(drowsy ${t.drowsy ?? 'default'}, sleepy ${t.sleepy ?? 'default'}, must-sleep ${t.mustSleep ?? 'default'}) `
        + '— ALL of them are being ignored and the defaults are in force. '
        + 'Fix with `dreamcontext sleep config set thresholds.<level> <n>` or `sleep config reset thresholds`.',
    });
  }

  for (const [name, entry] of Object.entries(sleep.specialists ?? {})) {
    if (entry?.model && !isKnownSleepModel(entry.model)) {
      results.push({
        name: 'Sleep specialist model',
        status: 'warn',
        message: `${name} is set to "${entry.model}", which this build does not know. `
          + 'If it is newer than this release that is fine; if it does not exist, that specialist will fail '
          + 'mid-cycle. Check with `dreamcontext sleep config`.',
      });
    }
  }

  return results;
}

function checkFeaturesMigrated(root: string): CheckResult {
  const oldRel = 'core/features';
  const oldAbs = join(root, oldRel);
  if (!existsSync(oldAbs)) {
    return { name: 'Features (migration)', status: 'ok', message: 'knowledge/features/' };
  }
  let mdFiles: string[] = [];
  try {
    mdFiles = readdirSync(oldAbs).filter((f) => f.endsWith('.md'));
  } catch {
    return { name: 'Features (migration)', status: 'ok', message: 'knowledge/features/' };
  }
  if (mdFiles.length === 0) {
    return { name: 'Features (migration)', status: 'ok', message: 'knowledge/features/' };
  }
  return {
    name: 'Features (migration)',
    status: 'warn',
    message:
      `${mdFiles.length} feature file(s) remain in ${oldRel}/ — migration incomplete. `
      + 'Run `dreamcontext update` to retry.',
  };
}

/**
 * Validate an optional `_dream_context/overrides/task.md` (task_dlhc0fFQ).
 * Silent when absent (it's opt-in); warns — never silently ignores — on a
 * malformed override (bad frontmatter, unknown field type, duplicate keys).
 */
function checkOverrides(root: string): CheckResult[] {
  if (!hasTaskOverride(root)) return [];
  const rel = 'overrides/task.md';
  const ov = loadTaskOverride(root);
  if (!ov) {
    return [{ name: 'Task override', status: 'warn', message: `${rel}: unreadable` }];
  }
  const results: CheckResult[] = ov.warnings.map((w) => ({
    name: 'Task override',
    status: 'warn' as const,
    message: w,
  }));
  if (ov.warnings.length === 0) {
    const n = ov.customFields.length;
    const declared = ov.statuses.length - SHIPPED_STATUS_KEYS.length;
    results.push({
      name: 'Task override',
      status: 'ok',
      message: `${rel} (${n} custom field${n === 1 ? '' : 's'}${declared > 0 ? `, ${declared} declared status${declared === 1 ? '' : 'es'}` : ''})`,
    });
  }
  results.push(...checkStatusSet(root, ov.statuses));
  return results;
}

/**
 * Status-set health (task_adYgpCxk):
 *  - a task file whose `status` names no key in the set (a typo, or a status
 *    declared on another machine whose override has not been pulled) — each
 *    file named, with the fix;
 *  - ClickUp: every declared status the cached list-status set cannot map
 *    (ClickUp's API cannot create statuses, so this is the ONLY surface that
 *    tells the user to add it in the ClickUp UI);
 *  - PRE-FLIGHT RECLASSIFICATION: how many already-synced tasks would come back
 *    with a DIFFERENT status on the next pull under the current override (a
 *    status the remote cannot carry round-trips as the remote's own value).
 */
function checkStatusSet(root: string, statuses: readonly StatusDef[]): CheckResult[] {
  const results: CheckResult[] = [];
  const stateDir = join(root, 'state');
  const unknown: Array<{ file: string; status: string }> = [];
  const counts = new Map<string, number>();
  if (existsSync(stateDir)) {
    for (const f of readdirSync(stateDir)) {
      if (!f.endsWith('.md')) continue;
      try {
        const { data } = readFrontmatter<Record<string, unknown>>(join(stateDir, f));
        const raw = data.status;
        if (raw === undefined || raw === null || String(raw).trim() === '') continue;
        const key = normalizeStatusKey(raw);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (!isKnown(statuses, key)) unknown.push({ file: `state/${f}`, status: String(raw) });
      } catch { /* unreadable task — other checks own that */ }
    }
  }
  for (const u of unknown) {
    results.push({
      name: 'Task status',
      status: 'warn',
      message:
        `${u.file}: status '${u.status}' is not in this project's status set (${statusKeys(statuses).join(', ')}). `
        + 'Declare it under `statuses:` in overrides/task.md (or pull the teammate\'s override), or fix the value with `dreamcontext tasks status <slug> <key>`.',
    });
  }

  // ClickUp: declared statuses the list cannot carry.
  let cfg: ReturnType<typeof readSetupConfig> = null;
  try { cfg = readSetupConfig(dirname(root)); } catch { /* no config — local backend */ }
  if (cfg?.taskBackend === 'clickup' && hasCustomStatuses(statuses)) {
    let listStatuses: string[] = [];
    // The lenient status view: a diagnosis never moves or waits on a ledger file.
    try { listStatuses = [...(new SyncLedger(root).peekSyncStatus().listStatuses ?? [])]; } catch { /* no ledger yet */ }
    if (listStatuses.length > 0) {
      // A declared status falls back to its PARENT's status, so it always lands.
      // Only a list missing even the parent's spellings is genuinely unmappable.
      const unmapped = statuses.filter((d) => statusToClickUp(d.key, listStatuses, statuses) === null);
      for (const d of unmapped) {
        results.push({
          name: 'Task status',
          status: 'warn',
          message:
            `ClickUp list has no status for '${d.key}' ("${d.label}") or for its parent '${parentOf(statuses, d.key)}' — `
            + `its ${counts.get(d.key) ?? 0} task(s) would push without a status. ClickUp's API cannot create statuses: `
            + `add a matching status in the ClickUp UI (or a \`clickup:\` alias in overrides/task.md), then \`dreamcontext tasks sync --refresh-meta\`.`,
        });
      }
      // The declared statuses that ride as a `dc:<key>` tag under a parent —
      // informational, so the user knows what the ClickUp board will show.
      const carried = statuses.filter(
        (d) => !SHIPPED_STATUS_KEYS.includes(d.key)
          && statusToClickUp(d.key, listStatuses, statuses) !== null
          && !listStatuses.some((ls) => foldAscii(ls) === foldAscii(d.label)),
      );
      for (const d of carried) {
        results.push({
          name: 'Task status',
          status: 'ok',
          message:
            `'${d.key}' ("${d.label}") has no status of its own on the ClickUp list, so it rides as `
            + `\`${parentOf(statuses, d.key)}\` + the \`dc:${d.key.replace(/_/g, '-')}\` tag — it round-trips correctly. `
            + `Add "${d.label}" to the list in the ClickUp UI if you want it visible as its own column.`,
        });
      }
      // PRE-FLIGHT RECLASSIFICATION — two directions, both silent otherwise.
      //
      // (a) LOCAL side: a local status that does not round-trip through the list
      //     (push → the list's spelling → pull → fold back) comes back different.
      let reclassified = 0;
      for (const [key, n] of counts) {
        const pushed = statusToClickUp(key, listStatuses, statuses);
        const back = pushed === null ? null : statusFromClickUp(pushed, statuses);
        if (back !== null && back !== key) reclassified += n;
      }
      if (reclassified > 0) {
        results.push({
          name: 'Task status',
          status: 'warn',
          message:
            `${reclassified} task(s) would be RECLASSIFIED on the next ClickUp pull: their status maps onto a list status that folds back to a different key. `
            + 'Add the missing list statuses (or `clickup:` aliases) before syncing.',
        });
      }
      // (b) REMOTE side, the one that bites an EXISTING list: a list status the
      //     declaration now binds (e.g. the list already had "Cancelled", which
      //     used to fold to `completed`) changes the status every task sitting in
      //     it pulls down as. Desirable, usually — but never silent. The count
      //     cannot be known offline (the ledger stores the local mirror, not each
      //     task's remote raw status), so name the statuses and the exact change.
      for (const listStatus of listStatuses) {
        const before = statusFromClickUp(listStatus, DEFAULT_STATUSES);
        const after = statusFromClickUp(listStatus, statuses);
        if (before === after) continue;
        results.push({
          name: 'Task status',
          status: 'warn',
          message:
            `PRE-FLIGHT: every task currently in the ClickUp status "${listStatus}" will pull down as '${after}' `
            + `instead of '${before}' on the next sync (your \`statuses:\` declaration now binds that name). `
            + `Intended? Then sync. If not, drop the \`clickup:\` alias or rename the list status first — `
            + '`dreamcontext tasks statuses` shows every binding.',
        });
      }
    } else {
      results.push({
        name: 'Task status',
        status: 'warn',
        message: 'ClickUp list statuses are not cached yet — run `dreamcontext tasks sync --refresh-meta` so doctor can check every declared status against the list.',
      });
    }
  }
  return results;
}

/**
 * Validate the OPTIONAL objectives store (core/objectives/ — roadmap feature).
 * Silent when absent; when present, checks slugs, target dates, status
 * overrides, dependency resolution + acyclicity, and that task `objectives:`
 * references resolve (surfaced via the roadmap builder's own warnings).
 */
/** `*.md` names in a directory, symlinks included (fast-glob would follow them). */
/** tmp's size and when it was last cleaned (src/lib/tmp-clean.ts). Over 5 GB is a warning. */
export function checkTmpSize(root: string): CheckResult[] {
  const size = tmpSize(root);
  if (!size) return [];
  const last = readLastClean(root);
  const when = last === null ? 'not cleaned yet' : `last cleaned ${new Date(last).toISOString().slice(0, 10)}`;
  const big = size.bytes > 5 * 1024 ** 3;
  return [{
    name: 'Scratch folder (tmp)',
    status: big ? 'warn' : 'ok',
    message: `_dream_context/tmp/ holds ${formatBytes(size.bytes)} in ${size.files} file(s), ${when}; files older than 14 days that nothing links are removed daily`,
    code: 'doctor/tmp-size',
    subject: { dir: 'tmp' },
    evidence: { bytes: size.bytes, files: size.files, lastCleanAt: last },
    supportedFixes: ['dreamcontext tmp clean --dry-run', 'dreamcontext tmp clean'],
  }];
}

function mdEntries(dir: string): string[] {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
  } catch {
    return [];
  }
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * `doctor agents-split` — every slug the agent split could not (yet) move to the
 * new format, by reason: still legacy (a mismatch is restored to legacy and
 * reads here), a conflicting `agents/<slug>.md`, an unreadable slot, a stray
 * `## Prompt`/`## Pattern` in a split automation (ignored: the agent file
 * wins), and every SKIPPED SYMLINK, legacy or new (a symlinked manifest never
 * reads, runs or splits). Nothing here pins the vault; all of it is advisory.
 */
export function checkAgentsSplit(root: string): CheckResult[] {
  const autoDir = join(root, 'automations');
  const agentsDir = join(root, 'agents');
  const legacy: string[] = [];
  const conflicts: string[] = [];
  const unreadable: string[] = [];
  const stray: string[] = [];
  const symlinks: string[] = [];

  for (const file of mdEntries(autoDir)) {
    const slug = file.slice(0, -3);
    const path = join(autoDir, file);
    if (isSymlink(path)) { symlinks.push(`automations/${file}`); continue; }
    const fm = readManifestFrontmatter(path);
    if (!fm) { unreadable.push(slug); continue; }
    const key = agentKeyOf(fm.data);
    if (key.kind === 'invalid') { unreadable.push(slug); continue; }
    if (key.kind === 'agent') {
      const sections = strayIdentitySections(root, slug);
      if (sections.length > 0) stray.push(`${slug} (${sections.map((h) => `## ${h}`).join(', ')})`);
      continue;
    }
    legacy.push(slug);
    const agentPath = join(agentsDir, file);
    if (isSymlink(agentPath)) { conflicts.push(slug); continue; }
    const agentFm = existsSync(agentPath) ? readManifestFrontmatter(agentPath) : undefined;
    if (agentFm === null || (agentFm && agentFm.data.migrated_from !== fm.data.id)) conflicts.push(slug);
  }
  for (const file of mdEntries(agentsDir)) {
    if (isSymlink(join(agentsDir, file))) symlinks.push(`agents/${file}`);
  }

  const results: CheckResult[] = [];
  if (legacy.length > 0) {
    results.push({
      name: 'Agents split',
      status: 'warn',
      message: `${legacy.length} automation file(s) still in the legacy format (${legacy.join(', ')}) — they work as before; \`dreamcontext update\` splits them`,
    });
  }
  if (conflicts.length > 0) {
    results.push({
      name: 'Agents split',
      status: 'warn',
      message: `agents/<slug>.md conflicts with a legacy automation (${conflicts.join(', ')}) — the legacy file wins until the agent file is moved or removed`,
    });
  }
  if (unreadable.length > 0) {
    results.push({ name: 'Agents split', status: 'warn', message: `unreadable automation file(s): ${unreadable.join(', ')}` });
  }
  if (stray.length > 0) {
    results.push({
      name: 'Agents split',
      status: 'warn',
      message: `stray identity section(s) in split automation(s), ignored (the agent file wins): ${stray.join('; ')}`,
    });
  }
  if (symlinks.length > 0) {
    results.push({
      name: 'Agents split',
      status: 'warn',
      message: `symlinked manifest(s) skipped — they never read, run or split: ${symlinks.join(', ')}`,
    });
  }
  return results;
}

export function checkObjectives(root: string): CheckResult[] {
  const results: CheckResult[] = [];
  const objectives = listObjectives(root);
  let model: ReturnType<typeof buildRoadmapModel>;
  try {
    model = buildRoadmapModel(root);
  } catch (err) {
    return [{
      name: 'Objectives',
      status: 'error',
      message: `Roadmap model failed to build: ${err instanceof Error ? err.message : String(err)}`,
    }];
  }
  // Builder warnings cover: unknown objective refs on tasks, unknown deps, cycles.
  for (const w of model.warnings) {
    results.push({ name: 'Objectives', status: 'warn', message: w });
  }
  if (objectives.length === 0) return results;

  for (const o of objectives) {
    if (!isSafeObjectiveSlug(o.slug)) {
      results.push({
        name: 'Objectives', status: 'warn', message: `Objective slug not kebab-case: ${o.slug}`,
        code: 'doctor/objective-slug', subject: { objective: o.slug },
        supportedFixes: ['rename the objective file to a kebab-case slug'],
      });
    }
    if (o.target_date !== null && !isCalendarDate(o.target_date)) {
      results.push({
        name: 'Objectives', status: 'warn', message: `Objective ${o.slug}: invalid target_date "${o.target_date}"`,
        code: 'doctor/objective-target-date', subject: { objective: o.slug, field: 'target_date' },
        evidence: { target_date: o.target_date },
        supportedFixes: ['set target_date to a YYYY-MM-DD calendar date or null'],
      });
    }
    // A raw status string outside the enum reads back as null; catch hand-edits.
    const raw = readFileSync(o.path, 'utf-8');
    const m = /^status:\s*(\S+)\s*$/m.exec(raw);
    if (m && m[1] !== 'null' && !(OBJECTIVE_STATUSES as readonly string[]).includes(m[1].replace(/['"]/g, ''))) {
      results.push({
        name: 'Objectives',
        status: 'warn',
        message: `Objective ${o.slug}: status "${m[1]}" is not one of ${OBJECTIVE_STATUSES.join('|')} — treated as computed`,
        code: 'doctor/objective-status-enum',
        subject: { objective: o.slug, field: 'status' },
        evidence: { status: m[1], allowed: OBJECTIVE_STATUSES },
        supportedFixes: [`set status to one of ${OBJECTIVE_STATUSES.join('|')}, or null to keep it computed`],
      });
    }
    // A `metric:` block that parses to null (missing label, non-numeric target, or
    // target === baseline) is silently ignored at read time — surface it here so a
    // hand-edited KR that stopped driving progress doesn't fail invisibly.
    if (/^metric:\s*$/m.test(raw) && o.metric === null) {
      results.push({
        name: 'Objectives',
        status: 'warn',
        message: `Objective ${o.slug}: metric block is malformed (needs a label + numeric target ≠ baseline) — ignored, progress falls back to tasks`,
        code: 'doctor/objective-metric-malformed',
        subject: { objective: o.slug, field: 'metric' },
        supportedFixes: ['give the metric block a label and a numeric target different from the baseline', 'remove the metric block to let progress fall back to tasks'],
      });
    }
  }

  // LINK LOSS — `objectives:` lives in the gitignored `state/`, so a stripped
  // link has no history to restore from; the committed board.md does. An
  // objective that lost EVERY recorded link while its tasks still exist is the
  // signature of a pull that dropped the local-only field (2026-07-27: 72 links
  // in one command), not of a PO unlinking work.
  for (const loss of auditObjectiveLinkLoss(root)) {
    results.push({
      name: 'Objectives',
      status: 'warn',
      message:
        `Objective ${loss.objective}: all ${loss.tasks.length} task link(s) recorded in knowledge/roadmap/board.md are ` +
        `gone from the task files, but the tasks still exist (${loss.tasks.slice(0, 3).join(', ')}` +
        `${loss.tasks.length > 3 ? `, +${loss.tasks.length - 3} more` : ''}) — links may have been stripped. ` +
        `Restore with \`dreamcontext tasks objectives <task> ${loss.objective}\`, then re-run \`dreamcontext roadmap\`.`,
      code: 'doctor/objective-links-vanished',
      subject: { objective: loss.objective, field: 'objectives' },
      evidence: { tasks: loss.tasks },
      supportedFixes: [
        `re-link each task: dreamcontext tasks objectives <task> ${loss.objective}`,
        'recover the previous mapping from git: git show HEAD:_dream_context/knowledge/roadmap/board.md',
        'if the unlink was intentional, re-run `dreamcontext roadmap` to refresh the board',
      ],
    });
  }

  if (results.length === 0) {
    const slipping = model.objectives.filter((x) => x.slipping === true).length;
    results.push({
      name: 'Objectives',
      status: 'ok',
      message: `core/objectives/ (${objectives.length} objective(s)${slipping > 0 ? `, ${slipping} slipping` : ''})`,
    });
  }
  return results;
}

/**
 * Validate the OPTIONAL lab (analytics insights) store. Silent when
 * `lab/insights/` is empty. FAILS (self-healing net) when
 * `lab/credentials.json` exists but no governing gitignore covers it — this
 * catches a brain repo bootstrapped before Lab shipped (its gitignore predates
 * the lab entries) and points the user at the fix (`lab credentials set`
 * re-runs the gitignore-first ordering).
 */
/** Backups older than this are listed (info only, never deleted: plan hafiza-v2-ayar Build notes). */
const MEMORY_BACKUP_OLD_MS = 30 * 24 * 60 * 60 * 1000;

function humanSize(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** The mark `core/memory.json` was ever committed in the brain's git history (one bounded git call). */
function markEverInGit(root: string): boolean {
  try {
    const out = execFileSync('git', ['-C', root, 'log', '-1', '--format=%h', '--', 'core/memory.json'], {
      encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000,
    });
    return out.trim().length > 0;
  } catch { return false; }
}

/**
 * The memory version (plan hafiza-v2-ayar C1, D1, D11): a mark that does not read cleanly is an
 * error (the brain stays V2, one way); a move report with no mark is a press that stopped on this
 * Mac (info: press again), another Mac's press that has not finished (info: its report synced, no
 * mark was ever committed), or a mark removed by hand (warning: git once had it); move backups older than 30
 * days are listed with their size (info, nothing is deleted). A plain V1 brain (no mark, no report)
 * gets no line at all, so its doctor output stays as before.
 */
export function checkMemoryVersion(root: string, home: string = osHomedir(), now: number = Date.now()): CheckResult[] {
  const name = 'Memory version';
  const results: CheckResult[] = [];
  const info = memoryVersion(root);
  const report = readStoredReport(root);
  if (info.problem === 'malformed') {
    results.push({
      name, status: 'error', code: 'doctor/memory-mark-malformed',
      message: 'core/memory.json does not read cleanly. The project stays on memory V2 (the move is one way); restore the file from git so it reads {"version": 2, ...} again.',
      subject: { file: 'core/memory.json' },
    });
  } else if (info.problem === 'symlink' || info.problem === 'not-a-file') {
    results.push({
      name, status: 'warn', code: 'doctor/memory-mark-blocked',
      message: 'core/memory.json is a link or not a regular file, so it is ignored (memory V1) and Move to V2 is refused until it is removed.',
      subject: { file: 'core/memory.json' },
    });
  } else if (info.version === 1 && report) {
    if (report.press && memoryV2PressedAt(root)) {
      results.push({
        name, status: 'info', code: 'doctor/memory-move-stopped',
        message: 'A move to memory V2 stopped before it finished; press Move to V2 again (Settings › Memory › Memory search).',
        evidence: { press: report.press, backupDir: report.backupDir },
      });
    } else if (!markEverInGit(root)) {
      // Not this Mac's press and no mark was ever committed: another Mac's press stopped before its
      // mark and its report came here with `state/`. Nothing was removed.
      results.push({
        name, status: 'info', code: 'doctor/memory-move-elsewhere',
        message: 'A move to memory V2 was started on another Mac and has not finished. This project stays on memory V1 until it does; nothing to do here.',
        evidence: { press: report.press },
      });
    } else {
      results.push({
        name, status: 'warn', code: 'doctor/memory-mark-removed',
        message: 'This project has a memory V2 move report but no core/memory.json mark: the mark was removed by hand. The project now runs memory V1; restore core/memory.json from git to return to V2.',
        subject: { file: 'core/memory.json' }, evidence: { press: report.press },
      });
    }
  } else if (info.version === 2) {
    results.push({ name, status: 'ok', message: `V2${info.since ? ` since ${info.since}` : ''}` });
  } else {
    // A plain V1 brain: doctor prints exactly what it printed before memory V2 existed (V1 parity).
    return results;
  }

  // Backup folders older than 30 days (any project's: they share one folder on this Mac).
  try {
    const base = memoryBackupRoot(home);
    if (existsSync(base) && !lstatSync(base).isSymbolicLink()) {
      const old: string[] = [];
      let bytes = 0;
      for (const n of readdirSync(base)) {
        const p = join(base, n);
        let st;
        try { st = lstatSync(p); } catch { continue; }
        if (!st.isDirectory() || st.isSymbolicLink()) continue;
        if (now - st.mtimeMs < MEMORY_BACKUP_OLD_MS) continue;
        old.push(n);
        bytes += folderBytes(p);
      }
      if (old.length > 0) {
        results.push({
          name: 'Memory backups', status: 'info', code: 'doctor/memory-backups-old',
          message: `${old.length} memory move backup${old.length === 1 ? '' : 's'} older than 30 days (${humanSize(bytes)} in all) in ${base}. Nothing is deleted; remove them yourself once you are sure.`,
          evidence: { folders: old, bytes },
        });
      }
    }
  } catch { /* the backups folder cannot be read: nothing to list */ }
  return results;
}

export function checkLab(root: string): CheckResult[] {
  const results: CheckResult[] = [];
  const insights = listInsights(root);

  // The credentials-coverage check runs regardless of whether any insight
  // exists yet — a stale/uncovered credentials.json is a real exposure even
  // with zero manifests.
  const credentialsPath = join(root, 'lab', 'credentials.json');
  if (existsSync(credentialsPath)) {
    const projectRoot = dirname(root);
    const covered = gitignoreCovers(projectRoot, ['_dream_context/lab/credentials.json']);
    if (!covered) {
      results.push({
        name: 'Lab credentials',
        status: 'error',
        message: 'lab/credentials.json exists but is not covered by the root .gitignore — run `dreamcontext lab credentials set <key>` to self-heal the gitignore before this can be trusted.',
      });
    }
  }

  // Files every reader refuses (non-kebab name, symlink, outside lab/insights/)
  // are never read, so they cannot reach the per-insight loop below: report
  // them from their names alone.
  for (const r of listRejectedLabFiles(root, 'insight')) {
    results.push({
      name: 'Lab',
      status: 'warn',
      message: r.reason === 'unsafe-slug'
        ? `Insight slug not kebab-case: ${r.name} (lab/insights/${r.name}.md is skipped until renamed)`
        : `Insight file lab/insights/${r.name}.md is ${r.reason === 'symlink' ? 'a symlink' : 'outside lab/insights/'} and is never read; replace it with a real file`,
    });
  }

  if (insights.length === 0) return results;

  for (const m of insights) {
    if (!(RENDERS as readonly string[]).includes(m.render)) {
      results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: render "${m.render}" is not one of ${RENDERS.join('|')}` });
    }
    if (!m.source) {
      results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: source block is malformed or missing (adapter must be http|script)` });
    }
    for (const t of m.tweaks) {
      if (t.type === 'enum' && (!t.options || t.options.length === 0)) {
        results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: enum tweak "${t.key}" declares no options` });
      }
    }
    if (m.binding) {
      const objective = getObjective(root, m.binding.objective);
      if (!objective) {
        results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: binding.objective "${m.binding.objective}" does not resolve` });
      }
    }
    // Funnel cache shape: a synced funnel insight's cache.funnel must re-validate
    // cleanly. Cap violations in a STORED set mean the cache was hand-edited or
    // written by an older build — warn so the next sync (which re-caps) is run.
    if (m.render === 'funnel') {
      const cache = readCache(root, m.slug);
      if (cache?.funnel) {
        try {
          const reparsed = parseFunnelSet(cache.funnel.set);
          for (const notice of reparsed.notices) {
            results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: funnel cache violates a cap — ${notice} Re-run \`dreamcontext lab sync ${m.slug} --force\`.` });
          }
        } catch (err) {
          results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: funnel cache is not a valid funnel-set (${(err as Error).message})` });
        }
        if (Array.isArray(cache.funnelHistory) && cache.funnelHistory.length > FUNNEL_HISTORY_MAX) {
          results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: funnelHistory has ${cache.funnelHistory.length} snapshots (cap ${FUNNEL_HISTORY_MAX})` });
        }
      }
    }
    // Matrix cache shape: same contract as the funnel block — a stored matrix
    // must re-validate cleanly, and its history must honor BOTH caps.
    if (m.render === 'breakdown') {
      const cache = readCache(root, m.slug);
      if (cache?.matrix) {
        try {
          const reparsed = parseMatrixSet(cache.matrix.set);
          for (const notice of reparsed.notices) {
            results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: matrix cache violates a cap — ${notice} Re-run \`dreamcontext lab sync ${m.slug} --force\`.` });
          }
        } catch (err) {
          results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: matrix cache is not a valid matrix/v1 payload (${(err as Error).message})` });
        }
        if (Array.isArray(cache.matrixHistory)) {
          if (cache.matrixHistory.length > MATRIX_HISTORY_MAX) {
            results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: matrixHistory has ${cache.matrixHistory.length} snapshots (cap ${MATRIX_HISTORY_MAX})` });
          }
          const bytes = JSON.stringify(cache.matrixHistory).length;
          if (bytes > MATRIX_HISTORY_MAX_BYTES) {
            results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: matrixHistory is ${bytes} bytes (cap ${MATRIX_HISTORY_MAX_BYTES})` });
          }
        }
      }
    }
    // App cache shape: same contract as the funnel/matrix blocks — a stored
    // app spec and dataset bundle must each re-validate cleanly, and the
    // dataset history must honor BOTH caps. The app+html cross-check below is
    // RENDER-AGNOSTIC (not gated on `m.render === 'app'`): sync.ts rejects a
    // script returning both bodies going forward, so a stored cache with both
    // predates that guard or was hand-edited — either way it's worth a warn
    // regardless of what the manifest's `render` currently says.
    {
      const cache = readCache(root, m.slug);
      if (m.render === 'app') {
        if (cache?.app) {
          try {
            const reparsed = parseAppSpec(cache.app.spec);
            for (const notice of reparsed.notices) {
              results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: app cache violates a cap — ${notice} Re-run \`dreamcontext lab sync ${m.slug} --force\`.` });
            }
          } catch (err) {
            results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: app cache is not a valid app/v1 spec (${(err as Error).message})` });
          }
        }
        if (cache?.datasets) {
          try {
            const reparsed = parseDatasetBundle(cache.datasets.bundle);
            for (const notice of reparsed.notices) {
              results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: dataset cache violates a cap — ${notice} Re-run \`dreamcontext lab sync ${m.slug} --force\`.` });
            }
          } catch (err) {
            results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: dataset cache is not a valid dataset/v1 bundle (${(err as Error).message})` });
          }
          if (Array.isArray(cache.datasetHistory)) {
            if (cache.datasetHistory.length > DATASET_HISTORY_MAX) {
              results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: datasetHistory has ${cache.datasetHistory.length} snapshots (cap ${DATASET_HISTORY_MAX})` });
            }
            const bytes = JSON.stringify(cache.datasetHistory).length;
            if (bytes > DATASET_HISTORY_MAX_BYTES) {
              results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: datasetHistory is ${bytes} bytes (cap ${DATASET_HISTORY_MAX_BYTES})` });
            }
          }
        }
      }
      if (cache?.app && cache?.html) {
        results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: cache carries BOTH an \`app\` body and an \`html\` body — one insight declares one body contract. Re-run \`dreamcontext lab sync ${m.slug} --force\`.` });
      }
    }
    // A manifest that declares credentials_used but whose key is absent from
    // credentials.json can't sync — warn (not fail: not every insight has
    // synced yet, and this is fixable without touching gitignore state).
    if (m.credentials_used.length > 0) {
      const creds = existsSync(credentialsPath)
        ? (() => { try { return JSON.parse(readFileSync(credentialsPath, 'utf-8')); } catch { return {}; } })()
        : {};
      for (const key of m.credentials_used) {
        if (!(key in creds)) {
          results.push({ name: 'Lab', status: 'warn', message: `Insight ${m.slug}: credentials_used key "${key}" is absent from lab/credentials.json — run \`dreamcontext lab credentials set ${key}\`` });
        }
      }
    }
  }

  if (results.length === 0) {
    results.push({ name: 'Lab', status: 'ok', message: `lab/insights/ (${insights.length} insight(s))` });
  }
  return results;
}

/**
 * His rules that are NOT delivered: an invalid rule (a <tag> in it, empty text) or a store that
 * cannot be read. Said out loud so no rule of his is lost quietly; silent when every rule is fine.
 */
export function checkRules(root: string, home?: string): CheckResult[] {
  let found: ReturnType<typeof invalidRules>;
  try { found = invalidRules(root, home); } catch (e) {
    return [{ name: 'Rules', status: 'warn', message: `could not read the rules stores: ${(e as Error).message}` }];
  }
  const out: CheckResult[] = [];
  for (const r of found.rules) {
    const where = r.member ? `member ${r.member}` : r.scope === 'me' ? 'his preferences' : 'this project';
    out.push({
      name: 'Rules', status: 'warn', code: 'doctor/rule-not-delivered', subject: { id: r.id, scope: r.scope, ...(r.member ? { member: r.member } : {}) },
      message: `rule ${r.id} (${where}) is NOT delivered to agents: ${r.reason}. Fix it with \`dreamcontext learn edit ${r.id}\``,
    });
  }
  for (const u of found.unreadable) {
    out.push({ name: 'Rules', status: 'warn', code: 'doctor/rules-store-unreadable', message: `rules store ${u} cannot be read: none of its rules is delivered` });
  }
  return out;
}

/**
 * Validate the OPTIONAL theses (proactive learning layer) store. Silent when
 * the layer is disabled AND `theses/` has never been created — a fresh
 * project makes zero doctor noise for an opt-in layer nobody has touched yet.
 * Once files exist on disk (even with the layer since toggled off), their
 * referential integrity is still worth catching — data doesn't vanish when
 * the switch flips. Warn-never-fatal, mirroring `checkLab`: a malformed or
 * hand-edited thesis degrades to a warning, never breaks `doctor`.
 */
export function checkTheses(root: string): CheckResult[] {
  const results: CheckResult[] = [];
  const enabled = isLearningEnabled(readSetupConfig(dirname(root)));
  if (!enabled && !existsSync(thesesDir(root))) return results;

  const theses = listTheses(root);
  if (theses.length === 0) return results;

  for (const m of theses) {
    if (!isSafeThesisSlug(m.slug)) {
      results.push({ name: 'Theses', status: 'warn', message: `Thesis slug not kebab-case: ${m.slug}` });
    }

    // Raw frontmatter — the store's LENIENT reader silently coerces a bad
    // status/kind to a safe default and drops an unrecognised evidence
    // verdict, so a hand-edited/malformed value never surfaces via the
    // parsed manifest. Read it directly here to catch those cases.
    let raw: Record<string, unknown> = {};
    try {
      raw = readFrontmatter<Record<string, unknown>>(m.path).data;
    } catch {
      results.push({ name: 'Theses', status: 'warn', message: `Thesis ${m.slug}: frontmatter unreadable` });
      continue;
    }

    const rawStatus = typeof raw.status === 'string' ? raw.status.trim() : '';
    if (rawStatus && !(THESIS_STATUSES as readonly string[]).includes(rawStatus)) {
      results.push({
        name: 'Theses',
        status: 'warn',
        message: `Thesis ${m.slug}: status "${rawStatus}" is not one of ${THESIS_STATUSES.join('|')} — treated as draft`,
      });
    }
    const rawKind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
    if (rawKind && !(THESIS_KINDS as readonly string[]).includes(rawKind)) {
      results.push({
        name: 'Theses',
        status: 'warn',
        message: `Thesis ${m.slug}: kind "${rawKind}" is not one of ${THESIS_KINDS.join('|')} — treated as observational`,
      });
    }

    for (const slug of m.insights) {
      if (!getInsight(root, slug)) {
        results.push({ name: 'Theses', status: 'warn', message: `Thesis ${m.slug}: linked insight "${slug}" does not resolve` });
      }
    }
    for (const slug of m.objectives) {
      if (!getObjective(root, slug)) {
        results.push({ name: 'Theses', status: 'warn', message: `Thesis ${m.slug}: linked objective "${slug}" does not resolve` });
      }
    }
    for (const slug of m.related_tasks) {
      if (!existsSync(join(root, 'state', `${slug}.md`))) {
        results.push({ name: 'Theses', status: 'warn', message: `Thesis ${m.slug}: linked task "${slug}" does not resolve` });
      }
    }

    const rawEvidence = Array.isArray(raw.evidence) ? raw.evidence : [];
    for (const e of rawEvidence) {
      if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
      const r = e as Record<string, unknown>;
      const verdict = typeof r.verdict === 'string' ? r.verdict.trim() : '';
      if (verdict && !(EVIDENCE_VERDICTS as readonly string[]).includes(verdict)) {
        results.push({
          name: 'Theses',
          status: 'warn',
          message: `Thesis ${m.slug}: evidence verdict "${verdict}" is not one of ${EVIDENCE_VERDICTS.join('|')} — entry dropped from the derived ledger`,
        });
      }
      const source = typeof r.source === 'string' ? r.source.trim() : '';
      if (source && !(EVIDENCE_SOURCES as readonly string[]).includes(source)) {
        results.push({
          name: 'Theses',
          status: 'warn',
          message: `Thesis ${m.slug}: evidence source "${source}" is not one of ${EVIDENCE_SOURCES.join('|')} — treated as external`,
        });
      }
    }

    const rawConfidence = typeof raw.confidence === 'number' ? raw.confidence : null;
    if (rawConfidence !== null && Math.abs(rawConfidence - m.confidence) > 0.001) {
      results.push({
        name: 'Theses',
        status: 'warn',
        message: `Thesis ${m.slug}: persisted confidence ${rawConfidence.toFixed(3)} drifted from the evidence-derived ${m.confidence.toFixed(3)} — self-heals on the next store write (evidence was likely hand-edited)`,
      });
    }

    if (m.status === 'open' && m.predictions.length === 0) {
      results.push({ name: 'Theses', status: 'warn', message: `Thesis ${m.slug}: status is open with zero pre-registered predictions` });
    }
    if (m.blocked_on_instrumentation && !m.blocked_metric) {
      results.push({ name: 'Theses', status: 'warn', message: `Thesis ${m.slug}: blocked_on_instrumentation is set but blocked_metric is empty` });
    }
  }

  if (results.length === 0) {
    results.push({ name: 'Theses', status: 'ok', message: `theses/ (${theses.length} thesis(es))` });
  }
  return results;
}

// ─── Snapshot health ───────────────────────────────────────────────────────

/**
 * Group digits so a size reads at a glance. Duplicated (one line) from
 * `snapshot-compress.ts` rather than exported from it: that copy is private to
 * the compressor's provenance footer, and a shared formatting util is not worth
 * a new module boundary.
 */
function withThousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The never-evict tier, as a runtime list.
 *
 * Typed `Record<NeverEvictSectionId, true>` on purpose: a section added to (or
 * removed from) the union in `snapshot-caps.ts` without updating this list is a
 * COMPILE error, so the message below can never name a tier that no longer
 * matches the snapshot builder.
 */
const NEVER_EVICT_SECTIONS: Record<NeverEvictSectionId, true> = {
  header: true,
  'linked-repos': true,
  soul: true,
  person: true,
  'task-override': true,
  'product-and-nudge': true,
  'migration-waiting': true,
  awareness: true,
  marketing: true,
  'peer-mail': true,
  federation: true,
};

/**
 * The people-first layout, end to end: is there a user constitution at all, is
 * the roster readable, does every roster entry have its file, and does THIS
 * machine know who it is?
 *
 * The matrix, and why each row is the severity it is:
 *   - ERROR: neither `people/people.json` nor `core/1.user.md` — the vault has no
 *     user constitution at all, so every session starts knowing nothing about
 *     the person.
 *   - ERROR: a roster that parses to ZERO people. An empty roster is
 *     unrepresentable state, not a valid solo vault: nothing can resolve against
 *     it, and it is indistinguishable from a half-finished migration.
 *   - ERROR: a roster slug with no `people/<slug>.md`, naming each missing file —
 *     that person's constitution is the thing the snapshot renders verbatim, and
 *     its absence is silent everywhere else.
 *   - WARN + exit 0: `core/1.user.md` still present, with or without `people/`.
 *     This is D15's migration window (CLI upgraded, project not yet updated). A
 *     vault in it is working correctly, so hard-failing here would break `doctor`
 *     in CI on a healthy project.
 *   - WARN (multi-person only): the active person is unresolved on this machine,
 *     printing the resolution SOURCE so an unexpected identity is self-diagnosing.
 *
 * `readPeople` THROWS on a present-but-unparseable roster (D17). That throw is
 * caught here and reported as an error like any other: `doctor` is the tool
 * people run *because* something is wrong, so it must never die with a stack
 * trace on the very file it is diagnosing.
 */
export function checkPeople(root: string): CheckResult[] {
  const NAME = 'People';
  const results: CheckResult[] = [];
  const hasLegacyUser = existsSync(join(root, 'core', '1.user.md'));
  const retiredLayoutWarning: CheckResult = {
    name: NAME,
    status: 'warn',
    message: 'core/1.user.md — retired layout — run `dreamcontext update` to migrate to people/',
  };

  if (!hasPeopleLayout(root)) {
    if (!hasLegacyUser) {
      return [{
        name: NAME,
        status: 'error',
        message:
          'Missing: people/people.json AND core/1.user.md — this vault has no user constitution at all. '
          + 'Run `dreamcontext update` to migrate a legacy vault, or '
          + '`dreamcontext people add "<Your Name>" --email <email>` to create one.',
      }];
    }
    return [retiredLayoutWarning];
  }

  let roster: Array<{ slug: string; name: string }>;
  try {
    roster = listPeople(root);
  } catch (err) {
    results.push({
      name: NAME,
      status: 'error',
      message: `people/people.json could not be read: ${errorText(err)}`,
    });
    if (hasLegacyUser) results.push(retiredLayoutWarning);
    return results;
  }

  if (roster.length === 0) {
    results.push({
      name: NAME,
      status: 'error',
      message:
        'people/people.json lists no people — an empty roster is unrepresentable state, not a solo '
        + 'vault. Add yourself: `dreamcontext people add "<Your Name>" --email <email>`.',
    });
  } else {
    const missing = roster.filter((p) => !existsSync(personFilePath(root, p.slug)));
    if (missing.length > 0) {
      results.push({
        name: NAME,
        status: 'error',
        message:
          `Missing ${missing.length} person constitution${missing.length === 1 ? '' : 's'}: `
          + `${missing.map((p) => `people/${p.slug}.md`).join(', ')} — every roster entry needs its file `
          + '(re-create it with `dreamcontext people add "<Name>"`, which never overwrites existing prose).',
      });
    } else {
      results.push({
        name: NAME,
        status: 'ok',
        message: `people/ (${roster.length} person${roster.length === 1 ? '' : 's'}), each with a constitution`,
      });
    }

    // Only multi-person vaults can be genuinely ambiguous: a solo roster is
    // trivially implied, so an "unresolved" warning there would be noise.
    if (roster.length > 1) {
      const active = resolveActivePerson(root);
      results.push(active.slug
        ? {
            name: NAME,
            status: 'ok',
            message: `Active person: ${active.name} (\`person:${active.slug}\`, source: ${active.source})`,
          }
        : {
            name: NAME,
            status: 'warn',
            message:
              `Active person unresolved on this machine (source: ${active.source}) — ${active.reason}. `
              + 'The snapshot renders no constitution until you run '
              + '`dreamcontext people whoami --set <slug>` or add this machine\'s git email to a person.',
          });
    }
  }

  if (hasLegacyUser) results.push(retiredLayoutWarning);
  return results;
}

/**
 * Anti-bloat ceilings for the constitution-class core files.
 *
 * Reports BOTH axes, chars first, because the line ceiling the skill has always
 * stated is not a usable size proxy on its own: measured on this repo,
 * `core/0.soul.md` is 69 lines but 13,573 chars and `core/2.memory.md` is 165
 * lines / 92,249 chars — a line-only check calls the two worst offenders fine.
 *
 * The remedy text is TIER-AWARE (`audit.alwaysLoaded`). Files 0–2 and the active
 * `people/*.md` render verbatim, so their chars are a per-session bill. Extended
 * files (3+) are one index line in the snapshot no matter their size — telling
 * the user those are billed every session is simply false, and it was: the
 * warning drove an extraction plan for two files that together cost 297 chars
 * per session against 27,005 on disk.
 */
export function checkCoreFileSizes(root: string): CheckResult[] {
  const NAME = 'Core file size';
  let audits: CoreFileSizeAudit[];
  try {
    audits = auditCoreFileSizes(root);
  } catch (err) {
    return [{ name: NAME, status: 'warn', message: `Could not measure core files: ${errorText(err)}` }];
  }
  if (audits.length === 0) return [];

  const over = audits.filter((a) => a.overChars || a.overLines);
  if (over.length === 0) {
    return [{
      name: NAME,
      status: 'ok',
      message:
        `core/ (${audits.length} file${audits.length === 1 ? '' : 's'}) within the `
        + `${withThousands(CORE_FILE_CHAR_CEILING)}-char / ${CORE_FILE_LINE_CEILING}-line ceilings`,
    }];
  }

  return over.map((a) => {
    const exceeded: string[] = [];
    if (a.overChars) exceeded.push(`${withThousands(CORE_FILE_CHAR_CEILING)}-char`);
    if (a.overLines) exceeded.push(`${CORE_FILE_LINE_CEILING}-line`);
    // Only the verbatim tier is billed per session. Saying so about an extended
    // file (3+) overstates the cost by two orders of magnitude — the snapshot
    // carries ~150 chars of index for it however big it gets — and pushes the
    // user to gut a file that was never the problem.
    const cost = a.alwaysLoaded
      ? 'The SessionStart snapshot pays this every session; '
        + 'extract detail to knowledge/ and keep a summary + reference.'
      : 'Read on demand — the snapshot carries only a one-line summary, so this '
        + 'costs nothing per session; it costs when the agent opens it.';
    return {
      name: NAME,
      status: 'warn' as const,
      message:
        `${a.relPath}: ${withThousands(a.chars)} chars / ${withThousands(a.lines)} lines — over the `
        + `${exceeded.join(' and ')} ceiling. ${cost}`,
      code: 'doctor/core-file-ceiling',
      subject: { file: a.relPath },
      evidence: {
        chars: a.chars,
        lines: a.lines,
        charCeiling: CORE_FILE_CHAR_CEILING,
        lineCeiling: CORE_FILE_LINE_CEILING,
        alwaysLoaded: a.alwaysLoaded,
      },
      supportedFixes: [`extract detail from ${a.relPath} to knowledge/ and keep a summary + reference`],
    };
  });
}

/**
 * Does the rendered snapshot actually reach the agent?
 *
 * One hook carries at most HARNESS_PERSIST_CHAR_LIMIT chars, so what a project can receive depends
 * on whether its settings hold the part hooks: past that, the tail of the snapshot does not arrive.
 * The failure is invisible from the outside, because the snapshot prints fine on the terminal.
 *
 * Measures with `fireTriggers: false`: rendering the snapshot is the only write
 * in that whole path (a matched contextual reminder consumes one of its finite
 * firings), and a health check must not spend one.
 */
export function checkSnapshotSize(root: string): CheckResult[] {
  const NAME = 'Snapshot size';
  const partsInstalled = sessionStartPartsInstalled(dirname(root));
  const limit = partsInstalled ? SNAPSHOT_DELIVERY_CHAR_LIMIT : HOOK_OUTPUT_MAX_CHARS;
  let measured: SnapshotMeasurement;
  try {
    measured = measureSnapshot(root, { fireTriggers: false, singleHook: !partsInstalled });
  } catch (err) {
    return [{
      name: NAME,
      status: 'warn',
      message: `Could not render the snapshot to measure it: ${errorText(err)}`,
    }];
  }

  const chars = measured.text.length;
  const { neverEvictChars } = measured.budget;
  const pct = Math.round((chars / limit) * 100);
  const missingParts: CheckResult[] = partsInstalled ? [] : [{
    name: NAME,
    status: 'warn',
    message:
      'This project\'s .claude/settings.json has no session-start part hooks, so one hook carries the '
      + `snapshot and it gets ${withThousands(limit)} chars. Run \`dreamcontext update\`.`,
    code: 'doctor/snapshot-parts-missing',
    evidence: { limit },
    supportedFixes: ['run `dreamcontext update` to install the part hooks'],
  }];

  // BudgetResult does not carry the budget it ran against, so resolve it here
  // exactly as the snapshot does. `null` means the ladder is switched OFF.
  const budgetTokens = resolveBudget(process.env.DREAMCONTEXT_SNAPSHOT_BUDGET);
  const ladderOff = budgetTokens === null;
  const budgetChars = ladderOff
    ? Math.floor(limit * 0.9)
    : Math.min(budgetTokens * 4, limit);

  // The one state the ladder genuinely cannot fix: the pinned tier alone busts
  // the limit, so no amount of demotion helps. Everything else is a warning.
  if (neverEvictChars > limit) {
    return [...missingParts, {
      name: NAME,
      status: 'error',
      message:
        `Never-evict tier is ${withThousands(neverEvictChars)} chars — past the `
        + `${withThousands(limit)} chars the session hooks can carry on its own, so the demotion `
        + `ladder cannot fix this. The never-evict sections (${Object.keys(NEVER_EVICT_SECTIONS).join(', ')}) `
        + 'are pinned by design; the usual cause is an oversized core/0.soul.md or people/<active>.md, which '
        + 'both render verbatim and must be slimmed by moving content OUT — conditional "when X, do Y" '
        + 'rules into knowledge/patterns, and anything that is not about the person out of that person\'s '
        + 'constitution. '
        + 'Otherwise check overrides/task.md and state/.sleep.json (contextual reminders, automations) '
        + 'for an oversized block.',
      code: 'doctor/snapshot-never-evict-overflow',
      subject: { tier: 'never-evict', sections: Object.keys(NEVER_EVICT_SECTIONS) },
      evidence: { neverEvictChars, harnessLimit: limit },
      supportedFixes: [
        'slim core/0.soul.md — move conditional "when X, do Y" rules into knowledge/patterns',
        'slim people/<active>.md — move anything not about the person out of the constitution',
        'check overrides/task.md and state/.sleep.json for an oversized block',
      ],
    }];
  }

  if (chars > limit) {
    // A disabled ladder renders everything at full size by design. Blaming the
    // core files for that would send the user to trim files that are fine.
    const message = ladderOff
      ? `Snapshot renders at ${withThousands(chars)} chars — over the `
        + `${withThousands(limit)} chars the session hooks can carry, but DREAMCONTEXT_SNAPSHOT_BUDGET `
        + 'is set to off, so the demotion ladder is disabled. Unset it to restore the budgeted render '
        + 'before reading this as core-file bloat.'
      : `Snapshot renders at ${withThousands(chars)} chars — over the `
        + `${withThousands(limit)} chars the session hooks can carry, so its tail does not reach the agent. `
        + `Never-evict tier: ${withThousands(neverEvictChars)} chars. Trim the core `
        + 'files flagged above — extract detail to knowledge/.';
    return [...missingParts, {
      name: NAME, status: 'warn', message,
      code: 'doctor/snapshot-over-harness-limit',
      evidence: { chars, harnessLimit: limit, neverEvictChars, ladderOff },
      supportedFixes: ladderOff
        ? ['unset DREAMCONTEXT_SNAPSHOT_BUDGET to restore the budgeted render']
        : ['trim the core files flagged by doctor/core-file-ceiling — extract detail to knowledge/'],
    }];
  }

  if (chars > budgetChars) {
    const message = ladderOff
      ? `Snapshot renders at ${withThousands(chars)} chars — ${pct}% of the `
        + `${withThousands(limit)} chars the session hooks can carry, with little headroom left. `
        + '(DREAMCONTEXT_SNAPSHOT_BUDGET is off, so the demotion ladder is disabled.)'
      : `Snapshot renders at ${withThousands(chars)} chars — past the ladder's `
        + `${withThousands(budgetChars)}-char target (${withThousands(budgetTokens)} tok x 4), so sections `
        + 'are already demoting, though it still arrives whole under the '
        + `${withThousands(limit)} chars the session hooks can carry.`;
    // Info, not a warning: the ladder demoting sections is its job, and the snapshot still arrives
    // whole. A warning here pushed the state specialist to archive live decisions (audit SL-5).
    return [...missingParts, {
      name: NAME, status: ladderOff ? 'warn' : 'info', message,
      code: 'doctor/snapshot-over-budget',
      evidence: { chars, budgetChars, harnessLimit: limit, ladderOff },
    }];
  }

  return [...missingParts, {
    name: NAME,
    status: 'ok',
    message:
      `Snapshot size — ${withThousands(chars)} chars `
      + `(${pct}% of the ${withThousands(limit)} chars the session hooks can carry)`,
  }];
}

/** The Node floor the package declares (`engines.node`), mirrored here because dist has no package.json. */
export const NODE_ENGINES_FLOOR = [22, 16, 0] as const;

/**
 * Hooks and every CLI start run on whatever Node the shebang finds. Below the floor the bundle
 * still runs but `module.enableCompileCache` is a no-op, so each start is ~110 ms slower
 * (audit SP-2: `--version` 290 ms on Node 20.19 vs 168 ms on 22.16).
 */
export function checkNodeVersion(version: string = process.versions.node, execPath: string = process.execPath): CheckResult {
  const NAME = 'Node version';
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  const floorText = NODE_ENGINES_FLOOR.join('.');
  if (!m) return { name: NAME, status: 'ok', message: `Node version — ${version} (could not compare with the ${floorText} floor)` };
  const v = [Number(m[1]), Number(m[2]), Number(m[3])];
  const below = v[0] - NODE_ENGINES_FLOOR[0] || v[1] - NODE_ENGINES_FLOOR[1] || v[2] - NODE_ENGINES_FLOOR[2];
  if (below >= 0) return { name: NAME, status: 'ok', message: `Node version — ${version} (floor ${floorText})` };
  return {
    name: NAME, status: 'warn',
    message:
      `Node ${version} runs dreamcontext, but the package needs ${floorText}+. It still works, but every hook and CLI start is `
      + 'about 110 ms slower (the compile cache is off), and a hook fires on most tool calls. '
      + `Switch the default Node to ${floorText}+ and reinstall the global CLI (running: ${execPath}).`,
    code: 'doctor/node-below-floor',
    subject: { node: version },
    evidence: { running: version, floor: floorText, execPath },
    supportedFixes: [`make Node ${floorText}+ the default (e.g. \`nvm alias default 22.16.0\`), then reinstall the global CLI`],
  };
}

/** The whole-project sync (C9): one line per problem with the command that settles it, the held
 *  files as information. Nothing on a healthy project, nothing with cloud sync off. */
export function checkBrainSync(root: string, now: number = Date.now()): CheckResult[] {
  const NAME = 'Brain sync';
  try {
    const projectRoot = dirname(root);
    const cfg = readSetupConfig(projectRoot);
    if (resolveMode(cfg) !== 'full-repo' || !resolveBrainSyncEnabled(projectRoot, cfg).enabled) return [];
    const h = readSyncHealth(projectRoot, now);
    const out: CheckResult[] = syncProblems(h, now).map((p) => ({
      name: NAME, status: 'warn' as const, code: `doctor/brain-sync-${p.code}`, message: `Brain sync: ${p.text} Fix: ${p.fix}`, supportedFixes: [p.fix],
    }));
    if (h.held?.count) {
      out.push({ name: NAME, status: 'info', code: 'doctor/brain-sync-held', message: `Brain sync: ${h.held.count} file${h.held.count === 1 ? '' : 's'} two people changed at the same place, settled at the next sleep.`, evidence: { held: h.held.count, oldest: h.held.oldest, keptOut: h.held.keptOut } });
    }
    return out;
  } catch { return []; }
}

/** Days after which a queued write counts as stuck rather than in flight. */
const QUEUE_STALE_DAYS = 3;

/**
 * The offline write-ahead queue of the task mirror. Ops pile up when the remote cannot be reached
 * or refuses the token, and the remote board goes stale without any sign (audit SL-7).
 */
export function checkTaskSyncQueue(root: string, now: number = Date.now()): CheckResult[] {
  const NAME = 'Task sync queue';
  let ops: Array<{ slug?: string; ts?: number }>;
  try {
    ops = [...new SyncLedger(root).peekQueue()];
  } catch {
    return [];
  }
  if (!Array.isArray(ops)) return [];
  ops = ops.filter((o) => o && typeof o === 'object');
  if (ops.length === 0) return [];
  const stamps = ops.map((o) => o.ts).filter((t): t is number => typeof t === 'number' && t > 0);
  const oldest = stamps.length ? Math.min(...stamps) : null;
  const ageDays = oldest === null ? 0 : Math.max(0, Math.floor((now - oldest) / 86_400_000));
  const slugs = new Set(ops.map((o) => o.slug)).size;
  const since = oldest === null ? 'an unknown date' : new Date(oldest).toISOString().slice(0, 10);
  const stale = ageDays >= QUEUE_STALE_DAYS;
  return [{
    name: NAME,
    status: stale ? 'warn' : 'info',
    message: stale
      ? `Task sync queue — ${ops.length} op(s) on ${slugs} task(s) have waited since ${since} (${ageDays} days). `
        + 'The remote board is stale for them: check the task backend sign-in or token (`dreamcontext tasks sync`).'
      : `Task sync queue — ${ops.length} op(s) on ${slugs} task(s) waiting to reach the remote board (oldest ${since}).`,
    code: 'doctor/task-sync-queue',
    evidence: { ops: ops.length, tasks: slugs, oldestTs: oldest, ageDays },
    ...(stale ? { supportedFixes: ['renew the task backend token, then run `dreamcontext tasks sync`'] } : {}),
  }];
}

/**
 * Did the context actually arrive? The size check above is arithmetic; this one reads what the
 * harness recorded in the project's own recent transcripts, so a limit that moved in a new Claude
 * Code shows up here the first day, as a count, rather than as an agent that seems to know less.
 */
export function checkContextDelivery(root: string): CheckResult[] {
  const NAME = 'Context delivery';
  const audit = scanContextDelivery(dirname(root));
  if (audit.sessions === 0) return [{ name: NAME, status: 'ok', message: 'Context delivery — no recent sessions to read' }];
  const bad = Object.entries(audit.previews);
  const missing = audit.missingParts;
  if (bad.length === 0 && missing === 0) {
    return [{
      name: NAME,
      status: 'ok',
      message: `Context delivery — whole in the last ${audit.sessions} session(s), ${audit.subagents} sub-agent(s)`,
    }];
  }
  const fell = bad.map(([event, count]) => `${event} ${count}x`).join(', ');
  const parts = [
    fell ? `the harness replaced hook output with a ${withThousands(HARNESS_PREVIEW_CHARS)}-char preview (${fell})` : '',
    missing ? `${missing} session(s) lost a snapshot part` : '',
  ].filter(Boolean).join('; ');
  return [{
    name: NAME,
    status: 'warn',
    message:
      `In the last ${audit.sessions} session(s), ${audit.subagents} sub-agent(s), ${parts}. The agent worked without it. `
      + 'Run `dreamcontext update`; if this is a new Claude Code, measure the limit again: '
      + '`node scripts/verify/hook-limit.mjs`, then HARNESS_PERSIST_CHAR_LIMIT.',
    code: 'doctor/context-preview-fallback',
    evidence: { ...audit },
    supportedFixes: ['run `dreamcontext update`', 're-measure HARNESS_PERSIST_CHAR_LIMIT'],
  }];
}


/**
 * Task↔feature link integrity: every `task.related_feature` must resolve to a
 * real feature (canonical slug) whose `related_tasks` lists the task back, and
 * every `related_tasks` entry must be a live task pointing here. Deterministic
 * drift is fixable in one shot with `doctor --heal-links`.
 */
/**
 * Two registered projects syncing against the SAME remote task container (#184/#177).
 *
 * A shared container has no per-project scoping, so each project pulls the other's
 * tasks into its own brain as ordinary local tasks — same frontmatter, no field
 * saying whose work they describe. A `completed` task then reads as evidence that
 * THIS project has the capability, when the work actually landed in a sibling repo.
 * Reported live: a sleep specialist read one and concluded "already done", nearly
 * dropping a whole work group. Nothing else surfaces this, so doctor names it.
 */
export function checkSharedTaskContainer(root: string): CheckResult[] {
  const NAME = 'Task backend scoping';
  let vaults: Vault[];
  try {
    vaults = listVaults();
  } catch {
    return []; // no registry (single-project install) — nothing to compare
  }
  if (vaults.length < 2) return [];

  const here = dirname(root);
  const containerOf = (projectRoot: string): { key: string; label: string } | null => {
    try {
      const cfg = readSetupConfig(projectRoot);
      if (cfg?.clickup?.listId) return { key: `clickup:${cfg.clickup.listId}`, label: `ClickUp list ${cfg.clickup.listId}` };
      if (cfg?.github?.owner && cfg?.github?.repo) return { key: `github:${cfg.github.owner}/${cfg.github.repo}`, label: `GitHub repo ${cfg.github.owner}/${cfg.github.repo}` };
    } catch { /* unreadable config — not this check's problem */ }
    return null;
  };

  const mine = containerOf(here);
  if (!mine) return [];

  const siblings = vaults
    .filter((v) => v.path !== here)
    .filter((v) => containerOf(v.path)?.key === mine.key)
    .map((v) => v.name);
  if (siblings.length === 0) {
    return [{ name: NAME, status: 'ok', message: `${mine.label} is not shared with another registered project.` }];
  }
  return [{
    name: NAME,
    status: 'warn',
    message:
      `${mine.label} is ALSO the sync target of: ${siblings.join(', ')}. ` +
      `Synced tasks carry no field saying which project's work they describe, so a ` +
      `'completed' task here may describe work done in a sibling — verify against this ` +
      `project's source before trusting it. Give each project its own list/repo, or scope ` +
      `the shared one per project.`,
  }];
}

function checkTaskFeatureLinks(root: string): CheckResult[] {
  const results: CheckResult[] = [];
  let audit: LinkAudit;
  try {
    audit = auditFeatureLinks(root);
  } catch (err) {
    return [{
      name: 'Task↔feature links',
      status: 'error',
      message: `Link audit failed: ${err instanceof Error ? err.message : String(err)}`,
    }];
  }
  const warnAll = (messages: string[]) => {
    for (const message of messages) results.push({ name: 'Task↔feature links', status: 'warn', message, code: 'doctor/link-drift' });
  };
  warnAll(audit.ghostFeatureRefs.map((g) => g.candidates
    ? `task '${g.task}' → related_feature '${g.feature}' is ambiguous across ${g.candidates.length} features (${g.candidates.join(', ')}) — qualify it: dreamcontext tasks feature ${g.task} <folder/slug>`
    : `task '${g.task}' → related_feature '${g.feature}' does not exist (fix: dreamcontext tasks feature ${g.task} <feature|clear>)`));
  warnAll(audit.conflictingClaims.map((c) => `task '${c.task}' is listed in related_tasks of ${c.features.length} features (${c.features.join(', ')}) but claims none (fix: dreamcontext tasks feature ${c.task} <feature>)`));
  warnAll(audit.ghostTaskRefs.map((g) => `feature '${g.feature}' lists unknown task '${g.task}' in related_tasks`));
  warnAll(audit.foreignClaims.map((f) => `feature '${f.feature}' lists task '${f.task}' which belongs to '${f.actual}'`));
  warnAll(audit.missingBackRefs.map((m) => `feature '${m.feature}' lists task '${m.task}' but the task's related_feature is empty`));
  warnAll(audit.missingMemberships.map((m) => `task '${m.task}' → feature '${m.feature}' but the feature's related_tasks misses it`));
  warnAll(audit.nonCanonicalFeatureRefs.map((n) => `task '${n.task}' → related_feature '${n.from}' should be the canonical slug '${n.to}'`));
  if (results.length === 0) {
    results.push({ name: 'Task↔feature links', status: 'ok', message: 'task.related_feature ↔ feature.related_tasks are consistent' });
  } else {
    const healable = results.length - audit.ghostFeatureRefs.length - audit.conflictingClaims.length;
    if (healable > 0) {
      results.push({
        name: 'Task↔feature links', status: 'warn',
        message: `${healable} of the above are deterministic — fix them all: dreamcontext doctor --heal-links`,
        code: 'doctor/link-drift-healable',
        evidence: { healable },
        supportedFixes: ['dreamcontext doctor --heal-links'],
      });
    }
  }
  return results;
}

/**
 * Design boards whose masters repeat one part (master-tekrar): one warning per board, naming the
 * groups, the theme-named masters and the unused ones, with the merge preview to run. No design
 * board: no line.
 */
export function checkDesignDuplicates(root: string): CheckResult[] {
  let rows;
  try { rows = listWhiteboards(root).filter((r) => r.kind === 'design' && !r.corrupt); } catch { return []; }
  if (!rows.length) return [];
  const out: CheckResult[] = [];
  for (const row of rows) {
    let report;
    try { report = boardDuplicates(root, row.slug, readWhiteboard(root, row.slug).board); } catch { continue; }
    if (!hasDuplicates(report)) continue;
    const masters = report.groups.reduce((n, g) => n + g.masters.length, 0);
    out.push({
      name: `Design duplicates: ${row.slug}`,
      status: 'warn',
      code: 'doctor/design-duplicates',
      message: `${row.slug}: ${report.groups.length} possible duplicate group(s) over ${masters} masters, ${report.themeNamed.length} with a theme in the name, ${report.unused.length} unused. One real part is one master.\n    ${duplicateLines(report).join('\n    ')}`,
      subject: { board: row.slug },
      evidence: { groups: report.groups, themeNamed: report.themeNamed, unused: report.unused },
      supportedFixes: [`dreamcontext whiteboard design list ${row.slug}`, ...report.groups.slice(0, 3).map((g) => g.merge)],
    });
  }
  if (!out.length) out.push({ name: 'Design duplicates', status: 'ok', code: 'doctor/design-duplicates', message: `${rows.length} design board(s): no repeated masters` });
  return out;
}

/**
 * The machine report as doctor checks (machine scope only): ok stays ok, a required check
 * that is not done is an error, anything else not done is a warning. Codes are
 * `doctor/machine-<id>`; a manual fix travels as the supported fix.
 */
/**
 * Antigravity, as far as this machine can say without a chat. The sign-in file proves a sign-in
 * happened, not that it still works, and nothing here sees whether context reaches the model, so
 * the row says what it did not check. It is the app's answer too: T3's install record and folders,
 * never this terminal's PATH alone. Not installed is no fault: the tool is opt-in.
 */
export function checkAntigravity(o: { home?: string; node?: string | null; path?: string; loginPath?: (() => string | null) | null } = {}): CheckResult {
  const name = 'Antigravity';
  const code = 'doctor/machine-antigravity';
  const notChecked = 'not checked without a live chat: whether the sign-in still works, and whether context reaches the model';
  const rt = antigravityRuntime(o.home ? { home: o.home } : {});
  const onPath = rt.intact === null ? findTool([antigravityAgentName()], { ...(o.home ? { home: o.home } : {}), ...(o.path === undefined ? {} : { path: o.path }), ...(o.loginPath === undefined ? {} : { loginPath: o.loginPath }) }) : null;
  if (rt.intact === false) return { name, status: 'warn', code, message: 'Antigravity: the install is damaged. Install it again from the model picker.' };
  if (rt.intact === null && !onPath) return { name, status: 'ok', code, message: 'Antigravity: not installed (optional)' };
  const label = rt.version ? `Antigravity ${rt.version}` : 'Antigravity';
  if ((o.node === undefined ? bridgeNode() : o.node) === null) return { name, status: 'warn', code, message: `${label}: needs Node ${BRIDGE_MIN_NODE_TEXT} or newer to run` };
  if (!listInstanceAccounts('antigravity', o.home).some((a) => a.signedIn)) return { name, status: 'warn', code, message: `${label}: signed out. Sign in from the model picker.` };
  return { name, status: 'ok', code, message: `${label}: installed, a sign-in is on file; ${notChecked}` };
}

export function machineToDoctorResults(report: ReadinessReport): CheckResult[] {
  return report.checks
    .filter((c) => c.scopes.includes('machine'))
    .map((c): CheckResult => {
      const done = c.status === 'ok' || c.status === 'unknown';
      return {
        name: CHECK_COPY[c.id].title,
        status: done ? 'ok' : c.tier === 'required' ? 'error' : 'warn',
        message: `${CHECK_COPY[c.id].title}: ${c.status === 'unknown' ? 'not checked' : done ? 'ready' : c.status}`,
        code: `doctor/machine-${c.id}`,
        subject: { check: c.id },
        ...(c.fix?.manual ? { supportedFixes: [c.fix.manual] } : {}),
      };
    });
}

/**
 * `doctor --machine`: works outside a project. First runs any `git init` left pending by
 * an earlier setup, then reports this machine. Returns the exit code (1 when a required
 * check is not done).
 */
export async function runDoctorMachine(
  opts: { json?: boolean },
  deps: TtyDeps = createTtyDeps(),
): Promise<number> {
  const pending = deps.runPendingGitInits();
  const machine = await deps.probe();
  const antigravity = checkAntigravity();
  if (opts.json) {
    deps.print(JSON.stringify({ version: 1, machine, antigravity }, null, 2));
    return machine.ready ? 0 : 1;
  }
  deps.print(header('Doctor: this machine'));
  for (const p of pending) deps.print(`  ${chalk.green('✓')} Set up Git in ${p}`);
  for (const line of renderReadiness(machine)) deps.print(line);
  deps.print(`  ${antigravity.status === 'ok' ? chalk.cyan('ℹ') : chalk.yellow('⚠')} ${antigravity.message}`);
  const results = [...machineToDoctorResults(machine), antigravity];
  const errors = results.filter((r) => r.status === 'error').length;
  const warnings = results.filter((r) => r.status === 'warn').length;
  deps.print('');
  if (errors > 0) deps.print(`  ${chalk.red(`${errors} required item${errors > 1 ? 's' : ''} missing`)}. ${chalk.cyan('ℹ')} Next: dreamcontext setup`);
  else if (warnings > 0) deps.print(`  ${chalk.green('Ready')}, ${chalk.yellow(`${warnings} recommended item${warnings > 1 ? 's' : ''} to add`)}`);
  else deps.print(`  ${chalk.green('Ready')}`);
  return machine.ready ? 0 : 1;
}

/**
 * Memory v5 index health (plan decision 3, C1, C3): malformed or unknown tag values and unknown
 * event paths (kept, never delivered by event), orphan sidecar tags (an id no record has: a bullet
 * edited so its id changed; sleep re-attaches it), and one line when this person's rule store
 * exists but the person gate is closed. Orphans are listed only for files this machine indexes
 * under the gate: another person's file entries are never read, listed or touched. Silent (no
 * result) when there is nothing to say, so an untagged vault's report is unchanged.
 */
export function checkMemoryIndex(root: string, home?: string): CheckResult[] {
  const NAME = 'Memory index';
  const results: CheckResult[] = [];
  let gate: string | null = null;
  try { gate = personGate(root, home); } catch { gate = null; }
  try {
    const line = closedGateLine(root, home);
    if (line) results.push({ name: NAME, status: 'warn', message: line, code: 'doctor/memory-person-gate-closed' });
  } catch { /* no line */ }
  let ids = new Set<string>();
  try {
    const { records, notes } = buildMemoryIndex(root, { gate, ...(home ? { home } : {}) });
    ids = new Set(records.map((r) => r.id));
    if (notes.length > 0) {
      results.push({
        name: NAME,
        status: 'warn',
        message: `${notes.length} index note${notes.length > 1 ? 's' : ''}: ${notes.slice(0, 5).join('; ')}${notes.length > 5 ? `; … ${notes.length - 5} more (dreamcontext memory index --json)` : ''}`,
        code: 'doctor/memory-index-notes',
        evidence: { notes },
        supportedFixes: ['dreamcontext memory index --json', 'the next sleep re-tags the records named here'],
      });
    }
  } catch (e) {
    results.push({ name: NAME, status: 'warn', message: `the memory index could not be built: ${errorText(e)}`, code: 'doctor/memory-index-notes' });
    return results;
  }
  try {
    // A bullet a record took the place of (the move to V2, `memory write --supersedes`) is gone on
    // purpose: its tag is carried by that record (`guide` reads it through the chain), not an orphan.
    let carried = new Set<string>();
    try { if (hasRecordsStore(root)) carried = new Set(loadFold(root).fold.supersededBullets.keys()); } catch { carried = new Set(); }
    const orphans = [...readMemoryTags(root, gate).entries()]
      .filter(([id, tag]) => !tag.removed && !ids.has(id) && !carried.has(id))
      .map(([id, tag]) => `${id} (${tag.file})`);
    if (orphans.length > 0) {
      results.push({
        name: NAME,
        status: 'warn',
        message: `${orphans.length} tag${orphans.length > 1 ? 's' : ''} in ${MEMORY_TAGS_REL} name${orphans.length > 1 ? '' : 's'} no bullet (its text changed): ${orphans.slice(0, 5).join(', ')}${orphans.length > 5 ? ', …' : ''}`,
        code: 'doctor/memory-orphan-tags',
        subject: { file: MEMORY_TAGS_REL },
        evidence: { orphans },
        supportedFixes: ['dreamcontext memory tag <id> --remove (retires the tag; the rewritten bullet is tagged under its own id)'],
      });
    }
  } catch { /* an unreadable sidecar is one index note already */ }
  return results;
}

export function registerDoctorCommand(program: Command): void {
  program
    .command('doctor')
    .description('Validate _dream_context/ structure and report issues')
    .option('--heal-links', 'Apply the deterministic task↔feature link fixes (adopt back-refs, drop ghost/foreign related_tasks entries, canonicalize slugs) before running the checks')
    .option('--json', 'Emit a machine-readable diagnostic report: every check carries a stable code, plus subject/evidence/supportedFixes where annotated')
    .option('--machine', "Check this machine instead (Node.js, Claude and its sign-in, Git, GitHub); works outside a project")
    .option('--remove-old-npm', "Mac app: list npm copies of dreamcontext older than the app's; with --yes, put the app's own command in place, check it in a fresh shell, then remove them")
    .option('-y, --yes', 'With --remove-old-npm: do it')
    .action(async (opts: { healLinks?: boolean; json?: boolean; machine?: boolean; removeOldNpm?: boolean; yes?: boolean }) => {
      if (opts.removeOldNpm) {
        process.exitCode = removeOldNpmCopies({ yes: !!opts.yes });
        return;
      }
      if (opts.machine) {
        const code = await runDoctorMachine({ json: opts.json });
        if (code !== 0) process.exit(code);
        return;
      }
      const root = resolveContextRoot();
      if (!root) {
        if (opts.json) {
          console.log(JSON.stringify({ version: 1, error: '_dream_context/ not found — run `dreamcontext init` to create it' }, null, 2));
        } else {
          console.log(chalk.red('✗') + ' _dream_context/ not found. Run `dreamcontext init` to create it.');
        }
        process.exit(1);
      }

      if (!opts.json) console.log(header('Doctor'));

      let heal: Record<string, unknown> | undefined;
      if (opts.healLinks) {
        const report = reconcileFeatureLinks(root);
        const fixed =
          report.adopted.length + report.canonicalized.length + report.membershipsAdded.length
          + report.ghostTaskRefsDropped.length + report.foreignClaimsDropped.length;
        if (opts.json) {
          heal = {
            adopted: report.adopted.length,
            canonicalized: report.canonicalized.length,
            membershipsAdded: report.membershipsAdded.length,
            ghostTaskRefsDropped: report.ghostTaskRefsDropped.length,
            foreignClaimsDropped: report.foreignClaimsDropped.length,
            unresolved: report.unresolved,
          };
        } else {
          console.log(chalk.bold('  Link heal'));
          for (const a of report.adopted) console.log(chalk.green('  ✓') + ` ${a.task} → related_feature: ${a.feature} (adopted from the feature's related_tasks)`);
          for (const c of report.canonicalized) console.log(chalk.green('  ✓') + ` ${c.task}: related_feature '${c.from}' → '${c.to}' (canonical slug)`);
          for (const m of report.membershipsAdded) console.log(chalk.green('  ✓') + ` ${m.feature}: related_tasks += ${m.task}`);
          for (const g of report.ghostTaskRefsDropped) console.log(chalk.green('  ✓') + ` ${g.feature}: dropped ghost task '${g.task}' from related_tasks`);
          for (const f of report.foreignClaimsDropped) console.log(chalk.green('  ✓') + ` ${f.feature}: dropped '${f.task}' (belongs to ${f.actual})`);
          for (const u of report.unresolved) console.log(chalk.yellow('  ⚠') + ` ${u}`);
          if (fixed === 0 && report.unresolved.length === 0) console.log(chalk.dim('  nothing to heal — links already consistent'));
          console.log();
        }
      }

      const results: CheckResult[] = [
        // Directories
        checkDirectory(root, 'core', 'Core directory'),
        checkFeaturesMigrated(root),
        checkDirectory(root, 'knowledge', 'Knowledge directory'),
        checkDirectory(root, 'state', 'State directory'),

        // Required core files
        checkFile(root, 'core/0.soul.md', 'Soul file', true),
        // Slot 1's replacement, in place: the user constitution moved to
        // people/, and the legacy file became a warning rather than a
        // requirement (see checkPeople for the full matrix).
        ...checkPeople(root),
        checkFile(root, 'core/2.memory.md', 'Memory file', true),

        // JSON files
        checkJson(root, 'core/CHANGELOG.json', 'Changelog', 'array'),
        checkJson(root, 'core/RELEASES.json', 'Releases', 'array'),

        // Optional extended core files
        checkFile(root, 'core/3.style_guide_and_branding.md', 'Style guide', false),
        checkFile(root, 'core/4.tech_stack.md', 'Tech stack', false),
        ...checkDataStructures(root),
        ...checkOverrides(root),
        ...checkObjectives(root),
        ...checkAgentsSplit(root),
        ...checkTaskFeatureLinks(root),
        ...checkSharedTaskContainer(root),
        ...checkLab(root),
        ...checkMemoryVersion(root),
        ...checkTheses(root),
        ...checkRules(root),
        checkAntigravity(),

        // Snapshot health. Core files FIRST so the snapshot-size message's
        // "trim the core files flagged above" points at lines already printed.
        ...checkCoreFileSizes(root),
        ...checkSnapshotSize(root),
        ...checkContextDelivery(root),
        ...checkTmpSize(root),
        checkNodeVersion(),
        ...checkTaskSyncQueue(root),
        ...checkBrainSync(root),
        ...checkDesignDuplicates(root),
        ...checkMemoryIndex(root),

        // Taxonomy vocabulary (non-fatal: absent means DEFAULT_VOCABULARY used)
        ...(!existsSync(join(root, 'core', 'taxonomy.json'))
          ? [{
              name: 'Taxonomy vocabulary',
              status: 'warn' as const,
              message: 'core/taxonomy.json not found — run `dreamcontext taxonomy init` to scaffold it',
              code: 'doctor/taxonomy-missing',
              subject: { file: 'core/taxonomy.json' },
              supportedFixes: ['dreamcontext taxonomy init'],
            }]
          : [checkJson(root, 'core/taxonomy.json', 'Taxonomy vocabulary', 'object')]),

        // Sleep state (optional — created on first Stop hook)
        ...(existsSync(join(root, 'state', '.sleep.json'))
          ? [checkJson(root, 'state/.sleep.json', 'Sleep state', 'object')]
          : []),
        ...(existsSync(join(root, 'state', '.platforms.json'))
          ? [checkJson(root, 'state/.platforms.json', 'Platform defaults', 'object')]
          : []),
      ];

      // Sleep SETTINGS checks — a setting that is silently ignored is worse than
      // no setting at all, so both ways that can happen are reported here.
      results.push(...checkSleepSettings(root));

      // Sleep state specific check: detect corruption
      const sleepPath = join(root, 'state', '.sleep.json');
      if (existsSync(sleepPath)) {
        try {
          const parsed = JSON.parse(readFileSync(sleepPath, 'utf-8'));
          if (typeof parsed.debt !== 'number' || parsed.debt < 0) {
            results.push({ name: 'Sleep debt', status: 'warn', message: 'Invalid debt value in .sleep.json' });
          }
          if (parsed.sessions && !Array.isArray(parsed.sessions)) {
            results.push({ name: 'Sleep sessions', status: 'error', message: 'sessions field is not an array in .sleep.json' });
          }
        } catch {
          // Already caught by checkJson above
        }
      }

      if (opts.json) {
        const report: DoctorReport & { heal?: Record<string, unknown> } = buildDoctorReport(results);
        if (heal) report.heal = heal;
        console.log(JSON.stringify(report, null, 2));
        if (report.summary.error > 0) process.exit(1);
        return;
      }

      const icons = { ok: chalk.green('✓'), info: chalk.cyan('ℹ'), warn: chalk.yellow('⚠'), error: chalk.red('✗') };
      const errors = results.filter(r => r.status === 'error');
      const warnings = results.filter(r => r.status === 'warn');
      const ok = results.filter(r => r.status === 'ok' || r.status === 'info');

      for (const r of results) {
        console.log(`  ${icons[r.status]} ${r.message}`);
      }

      console.log();
      const summary: string[] = [];
      if (ok.length > 0) summary.push(chalk.green(`${ok.length} ok`));
      if (warnings.length > 0) summary.push(chalk.yellow(`${warnings.length} warning${warnings.length > 1 ? 's' : ''}`));
      if (errors.length > 0) summary.push(chalk.red(`${errors.length} error${errors.length > 1 ? 's' : ''}`));
      console.log(`  ${summary.join(', ')}`);
      console.log(`  ${chalk.cyan('ℹ')} This machine's tools and sign-ins: dreamcontext doctor --machine`);

      if (errors.length > 0) {
        process.exit(1);
      }
    });
}
