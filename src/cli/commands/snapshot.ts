import { resolveBrainSyncEnabled, resolveMode } from '../../lib/git-sync/brain-repo.js';
import { syncSnapshotLine } from '../../lib/git-sync/sync-health.js';
import { Command } from 'commander';
import { hookTool } from '../../lib/hook-tool.js';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { homedir } from 'node:os';
import { listApps } from '../../lib/apps/registry.js';
import { readManifest } from '../../lib/apps/manifest.js';
import { readCatalog } from '../../lib/apps/catalog.js';
import { appDataDir, scanAppData } from '../../lib/apps/data-dir.js';
import { dataLostWithBackup } from '../../lib/apps/data-backup.js';
import { countFindings } from '../../lib/apps/learn-queue.js';

/** The `## Apps` line's cap (plan-veri K3; 360 since app-araclari §3a names the tools and the apps not installed). */
export const APPS_LINE_MAX = 360;
import fg from '../../lib/glob.js';
import { resolveContextRoot } from '../../lib/context-path.js';
import { resolveVaultContextRoot, VaultError } from '../../lib/vaults.js';
import { error } from '../../lib/format.js';
import { readFrontmatter } from '../../lib/frontmatter.js';
import { readTaskHeadsOf } from '../../lib/task-heads.js';
import { readJsonArray } from '../../lib/json-file.js';
import { readSection } from '../../lib/markdown.js';
import { readSleepState, writeSleepState, readSleepHistory } from './sleep.js';
import { countPendingSessions } from '../../lib/sleep-consolidation.js';
import { buildKnowledgeIndex } from '../../lib/knowledge-index.js';
import { buildCoreIndex, auditCoreFileSizes, CORE_FILE_CHAR_CEILING } from '../../lib/core-index.js';
import { buildMarketingSnapshot } from '../../lib/marketing/snapshot.js';
import { readSetupConfig, isLearningEnabled, type SetupConfig } from '../../lib/setup-config.js';
import {
  hasPeopleLayout, isMultiPersonVault, listPeople, personFilePath, PeopleStoreError,
} from '../../lib/people-store.js';
import { resolveActivePerson } from '../../lib/people-resolve.js';
import { preferencesBlock } from '../../lib/rules-delivery.js';
import { sessionMember } from '../../lib/agents/session-member.js';
import { sessionAgentKind } from '../../lib/rule-audience.js';
import { eventsLine, stripUpdateNotice } from '../../lib/memory-detectors.js';
import { closedGateLine, personGate, projectOwnerSlug } from '../../lib/person-gate.js';
import { buildCore, CORE_BUDGET_TOKENS, type CoreResult, type CoreSurface } from '../../lib/core-builder.js';
import { hasRecordsStore, loadFold, recordsDamageLine, type Fold } from '../../lib/records-store.js';
import { writeCoreServedIds } from '../../lib/core-served.js';
import { soulOrMemoryBulletTexts } from '../../lib/memory-index.js';
import { alertSurface } from '../../lib/memory-place.js';
import { loadStatuses, loadTaskOverride, renderOverrideBriefing, hasCustomStatuses } from '../../lib/overrides.js';
import { DEFAULT_STATUSES, isActive, isTerminal, statusKeys, statusKind, type StatusDef } from '../../lib/task-status.js';
import { readVersionCache, isCacheFresh, buildNudge, readAutoUpgradeMarker, shouldSuppressCliNudge, compareVersions } from '../../lib/version-check.js';
import { dreamcontextVersion } from '../../lib/manifest.js';
import { dueAgentTasks } from '../../migrations/index.js';
import { buildDriftDirective, resolveDriftState } from '../../lib/setup-drift.js';
import { readAssetDriftCache, cacheConfidentlyClean } from '../../lib/asset-drift-cache.js';
import { featuresDir, featureSlug } from '../../lib/features-path.js';
import { pendingInboxCount } from '../../lib/federation-inbox.js';
import { listPending } from '../../lib/peer-mail.js';
import { buildRoadmapModel, type RoadmapObjective } from '../../lib/roadmap-model.js';
import { listInsights, readCache } from '../../lib/lab/store.js';
import { headlineText, pickHeadline } from '../../lib/lab/headline.js';
import type { InsightManifest } from '../../lib/lab/types.js';
import { insightFreshness, type Freshness } from '../../lib/lab/freshness.js';
import { listTheses } from '../../lib/theses/store.js';
import type { ThesisManifest } from '../../lib/theses/types.js';
import { readPeerSummaryCache } from '../../lib/federation-peer-summary.js';
import { resolveLinkedRepos } from '../../lib/linked-repos.js';
import { buildAutomationsSnapshot } from '../../lib/automations/snapshot.js';
import { RECALL_GUIDANCE, TASK_CREATE_GUIDANCE, BRIEFING_RECOVERY_NOTE, MEMORY_WRITE_LINE } from '../../lib/agent-guidance.js';
import { RECALL_GUIDANCE as RECALL_GUIDANCE_V1 } from '../../lib/memory-v1/agent-guidance.js';
import { isMemoryV2, memoryVersion } from '../../lib/memory-version.js';
import { stripRequiresNotice } from '../../lib/requires-notice.js';
import {
  applyBudget, resolveBudget, resolveBudgetForTool, resolveSubagentBriefingBudget, SUBAGENT_BRIEFING_MAX_CHARS,
  demoteMemoryBlock, demoteTaskList,
  renderOverBudgetBanner, SNAPSHOT_DELIVERY_CHAR_LIMIT, HOOK_OUTPUT_MAX_CHARS, SINGLE_HOOK_BUDGET_TOKENS,
  CODEX_SUBAGENT_BRIEFING_MAX_CHARS, snapshotFitChars,
  type BudgetSection, type BudgetRung, type BudgetResult, type BudgetSectionMeasure,
} from '../../lib/snapshot-budget.js';
import { TASK_FILING_STANDARD } from '../../lib/task-filing-standard.js';
import {
  capAtWordBoundary, compressMarkdownBlock, compressedCoreFile, packToCharBudget, shrinkBody,
  type CompressOptions,
} from '../../lib/snapshot-compress.js';
import {
  // CORE_L1/L2/L3 are deliberately NOT imported: the soul and the user file are
  // both never-evict now, so no core file has a compression rung to configure.
  // See the note on `renderCoreFile` below and in `snapshot-caps.ts`.
  MEMORY_DEEP_ITEM_CHARS, MEMORY_DEEP_PER_SECTION_CHARS,
  TASKS_DETAIL_CHARS, TASKS_DETAIL_MAX, TASKS_DETAIL_FLOOR_CHARS,
  TASKS_EXCEPTIONS_CHARS, TASKS_EXCEPTIONS_FLOOR_CHARS, TASKS_NAMED_TOTAL, TASKS_RECENT_NAME_CHARS,
  FEATURES_L2_CHARS, FEATURES_ROSTER_CHARS,
  PINNED_ITEM_CHARS, PINNED_KNOWLEDGE_CHARS,
  BOOKMARKS_L1_CHARS, BOOKMARK_ITEM_CHARS,
  EXTENDED_CORE_L1_CHARS, EXTENDED_CORE_SUMMARY_CHARS, RELEASES_L1_CHARS, RELEASES_LATEST_SUMMARY_CHARS,
  LAB_QUIET_NAMES_CHARS,
  CONNECTED_PEER_ID_CHARS,
  CONNECTED_L1_CHARS, CONNECTED_L2_CHARS, PEOPLE_ROSTER_L1_CHARS,
  OBJECTIVES_L2_CHARS, OBJECTIVE_ITEM_CHARS, THESES_CLAIM_CHARS,
  PEER_MAIL_FULL_CHARS, PEER_MAIL_LIST_CHARS, PEER_MAIL_LINE_CHARS,
  BANNER_MAX_CORE_FILES, DEMOTION_RANKS,
  BRIEFING_FEATURE_WHY_CHARS, BRIEFING_FEATURES_ROSTER_CHARS, BRIEFING_KNOWLEDGE_REST_CHARS,
  BRIEFING_TASKS_L1, BRIEFING_OBJECTIVES_L1, BRIEFING_DEMOTION_RANKS,
  type DemotableSectionId, type NeverEvictSectionId, type BriefingSectionId,
} from '../../lib/snapshot-caps.js';

/**
 * Default line cap when inlining pinned knowledge into the auto-context snapshot.
 * Per-entry overrides via frontmatter `pinned_preview_lines: N` or `pinned_preview: "all"`.
 */
export const DEFAULT_PINNED_PREVIEW_LINES = 60;

/**
 * The pinned-knowledge MUST-READ banner, shared by all three snapshot renders of
 * the pinned block (level 0, rung 1, rung 2) so they cannot drift apart. It is
 * never dropped at any rung, however deep the ladder goes.
 *
 * The sub-agent briefing uses the same banner for its pinned block, so the
 * two surfaces can never word the warning differently.
 */
const PINNED_BANNER =
  '> Pinned by the owner: read the ones your work touches.\n';

/**
 * The patterns block's banner — same register as PINNED_BANNER, and like
 * it, never dropped at any rung (worded in a normal voice since talimat-yuku C7, 2026-12-10:
 * Opus 5.5 follows a plain instruction and over-applies a shouted one): the soul-split migration moves rule-bearing
 * conditionals into `knowledge/patterns/`, so a patterns list rendered as
 * ordinary inventory would demote RULES to trivia the moment they left the
 * soul (owner requirement 2026-07-30: referenced "pinlenmiş haliyle, sert
 * uyarılarla").
 */
const PATTERNS_BANNER =
  '> This project\'s rules: load the ones your work touches.\n';

/**
 * The pinned 📌 block for the DEMOTED (rung-2) knowledge index.
 *
 * Pinned knowledge is the last thing this section gives up — verbatim at level 0
 * and rung 1, bounded only here. The bound exists because pin COUNT is unbounded
 * and the verbatim block measured 3,530 chars on a 6-pin vault, ~82% of it
 * description prose the pinned file itself holds one Read away, while the signal
 * that matters — 📌 + slug + path — costs ~104 chars per pin.
 *
 * Degrades uniformly rather than per-item, so what the agent is looking at is
 * always one of three known shapes: described → bare → packed with a counted
 * tail. Every pin keeps its 📌, slug and path at every stage but the last, which
 * only a pathological pin count reaches and which still reports an accurate
 * remainder plus the command that lists them.
 */
function renderPinnedBlock(
  pinned: ReturnType<typeof buildKnowledgeIndex>,
  itemChars: number,
  budget: number,
): string[] {
  if (pinned.length === 0) return [];

  const bare = (e: (typeof pinned)[number]): string =>
    `- 📌 **${e.slug}** (_dream_context/knowledge/${e.slug}.md)`;
  const described = pinned.map((e) => {
    const summary = shrinkBody(e.description, itemChars, false);
    return summary ? `${bare(e)}: ${summary}` : bare(e);
  });
  const fits = (lines: string[]): boolean =>
    lines.reduce((total, line) => total + line.length + 1, 0) <= budget;

  let body: string[];
  if (fits(described)) body = described;
  else if (fits(pinned.map(bare))) body = pinned.map(bare);
  else {
    body = packToCharBudget(pinned, bare, budget, (rest) =>
      `- 📌 (+${rest.length} more pinned — \`dreamcontext knowledge index\` lists them)`);
  }

  return [PINNED_BANNER, ...body, ''];
}

/**
 * Build a demotable budget section with its rank already attached.
 *
 * The rank comes from `DEMOTION_RANKS`, keyed by `DemotableSectionId`, so a new
 * demotable section that nobody gave a rank is a COMPILE error here rather than
 * a silent fallback to its array index — which would drop it into the middle of
 * the 10-150 rank scale and let, say, the user file demote before warm knowledge.
 *
 * Used directly by the sections that are pushed rather than flushed (objectives,
 * lab, theses) and by `flushDemotable` inside the snapshot builder.
 */
function demotableSection(
  id: DemotableSectionId,
  text: string,
  demotions: BudgetRung[],
  maxDemotionLevel?: number,
): BudgetSection {
  return {
    id,
    text,
    demotions,
    demotionRank: DEMOTION_RANKS[id],
    ...(maxDemotionLevel !== undefined ? { maxDemotionLevel } : {}),
  };
}

/**
 * A remainder tail that names WHOLE items and never cuts one.
 *
 * Two rules meet here. A user-visible name is an identifier the agent has to be
 * able to act on, so it is never sliced mid-string — a half-printed slug is the
 * exact positional-cut failure this whole module exists to prevent. But the tail
 * is also BOUNDED, so no rung has an unbounded term that grows with the backlog
 * and quietly re-breaks the budget. Past the bound, items are omitted behind an
 * accurate count plus the command that gets them back.
 */
function namedRosterTail(names: string[], budget: number, noun: string, recovery: string): string {
  const named: string[] = [];
  let used = 0;
  for (const name of names) {
    const cost = name.length + 2; // the ', ' that joins it
    if (named.length > 0 && used + cost > budget) break;
    named.push(name);
    used += cost;
  }
  const omitted = names.length - named.length;
  // The omitted count comes AFTER the list: the old "N named, M omitted: <list>"
  // read as if the colon introduced the omitted names.
  const tail = omitted > 0 ? ` — +${omitted} unnamed` : '';
  return `- (+${names.length} more ${noun}: ${named.join(', ')}${tail} — ${recovery})`;
}

/**
 * The count line standing in for non-pinned, non-pattern knowledge. Shared by
 * the snapshot's knowledge index (every rung) and the sub-agent briefing's floor
 * so both teach the same two recovery commands.
 */
function knowledgeRestLine(count: number): string {
  return `(+${count} more knowledge file(s), not listed — search: `
    + '`dreamcontext memory recall "<q>" --types knowledge` · full index with descriptions: '
    + '`dreamcontext knowledge index`)';
}

/**
 * The patterns block, at every rung of the snapshot and the briefing: the hard
 * banner and ONE count line that says where the rules come from. Pinned
 * patterns stay named in the pinned block above it.
 *
 * Until 2026-11-12 every pattern was listed by slug (with a short clause at
 * level 0), because no other surface named them. The prompt hook now names the
 * patterns a prompt touches, every turn, and `/patterns` browses them, so the
 * roster was a third copy: ~2,400 chars a session, repeated into every
 * sub-agent briefing (overnight audit MM-9/MM-10). The banner stays: these are
 * still rules, never trivia.
 */
function patternsCountLines(
  patternEntries: ReturnType<typeof buildKnowledgeIndex>,
  surface: 'snapshot' | 'briefing',
): string[] {
  if (patternEntries.length === 0) return [];
  const where = `- ${patternEntries.length} pattern(s) in \`_dream_context/knowledge/patterns/\`, not listed`;
  // A sub-agent gets no prompt hook, so it is taught to ask for its own matches.
  const how = surface === 'snapshot'
    ? ': the prompt hook names the ones your prompt touches · browse: `dreamcontext patterns list` · load one: `/patterns <slug or keywords>`'
    : ': find the ones your job touches with `dreamcontext patterns match "<your job in a few words>"` · browse: `dreamcontext patterns list`';
  return ['### Patterns (kurallar):\n', PATTERNS_BANNER, where + how, ''];
}

/** Recovery pointer for anything that lives inside `core/2.memory.md`. */
function memoryRecallTail(count: number): string {
  return `- (+${count} more in \`_dream_context/core/2.memory.md\` — \`dreamcontext memory recall "<keywords>"\`)`;
}

/**
 * Standing recovery footers — one line, present at EVERY rung including the
 * floor (owner ask 2026-07-30: each inventory section teaches how to SEARCH
 * its history and how to BROWSE it, so the section head is never a dead end).
 */
const CHANGELOG_FOOTER =
  '(search: `dreamcontext memory recall "<q>" --types changelog` · browse: `dreamcontext changelog list --page 1`)';
const TASKS_FOOTER =
  '(search: `dreamcontext memory recall "<q>" --types task` · filter/browse: `dreamcontext tasks list '
  + '[-s todo|in_progress|in_review|completed | -a] [--version <sprint>] [--since YYYY-MM-DD] [--until YYYY-MM-DD] '
  + '[--objective <slug>] [--feature <slug>]`)';
/** The tasks footer, teaching the project's ACTUAL status keys when it declares extra ones. */
function tasksFooter(statuses: readonly StatusDef[], v2 = false): string {
  // V2: the status keys are already in the task override (or are the shipped four) and every filter
  // is in `tasks list --help`: one short line.
  if (v2) return TASKS_FOOTER_V2;
  if (!hasCustomStatuses(statuses)) return TASKS_FOOTER;
  return TASKS_FOOTER.replace('-s todo|in_progress|in_review|completed', `-s ${statusKeys(statuses).join('|')}`);
}
const TASKS_FOOTER_V2 =
  '(search: `dreamcontext memory recall "<q>" --types task` · browse: `dreamcontext tasks list [-s <status>]`, filters in `--help`)';
const BOOKMARKS_FOOTER =
  '(all bookmarks: `dreamcontext bookmark list`)';
const FEATURES_FOOTER =
  '(search: `dreamcontext memory recall "<q>" --types feature` · PRDs live in `_dream_context/knowledge/features/`)';

/**
 * Tail line under a memory file rendered IN FULL (at or under the core
 * ceiling): the file is sleep's distilled working set, so instead of ever
 * cutting it the render adds one pointer to everything beyond it.
 */
const MEMORY_FULL_TAIL =
  '> Working set only — full history (archived decisions, changelog, sessions): `dreamcontext memory recall "<keywords>"`.';

/**
 * Deepest Memory rung: every entry compressed to its title, then each H2 packed
 * into its own char budget.
 *
 * Heading-agnostic by design. `demoteMemoryBlock` only knows the literal string
 * `## Technical Decisions`, which is why `## Known Issues` had no rung at all and
 * stayed at full size (4.7KB on this vault) even at "max demotion". Packing per
 * H2 rather than over the whole block stops one huge section from starving the
 * others: a mature brain's decision list would otherwise consume the entire
 * budget and leave the working set with nothing.
 */
function demoteMemoryBlockDeep(header: string, content: string): string {
  const compressed = compressMarkdownBlock(content, {
    itemChars: MEMORY_DEEP_ITEM_CHARS,
    paraChars: MEMORY_DEEP_ITEM_CHARS + 40,
    titleOnly: true,
  });

  const blocks: string[] = [];
  let heading: string | null = null;
  let items: string[] = [];
  const flushGroup = (): void => {
    const packed = items.length > 0
      ? packToCharBudget(items, (line) => line, MEMORY_DEEP_PER_SECTION_CHARS,
        (rest) => memoryRecallTail(rest.length))
      : [];
    if (heading !== null || packed.length > 0) {
      blocks.push([...(heading === null ? [] : [heading]), ...packed].join('\n'));
    }
    heading = null;
    items = [];
  };

  // Only H1/H2 open a new budget. A `###` is a sub-heading INSIDE a section
  // (dated entries under Technical Decisions — 25 of them on the largest live
  // vault), so treating it as a boundary would hand each one its own full budget
  // and multiply the section's floor by the number of sub-headings. They pack as
  // items instead, which is also what keeps them competing for the same space as
  // the entries they head.
  for (const line of compressed.split('\n')) {
    if (/^#{1,2}\s/.test(line)) {
      flushGroup();
      heading = line;
      continue;
    }
    if (line.trim() === '') continue;
    items.push(line);
  }
  flushGroup();

  return [header, blocks.join('\n\n'), ''].join('\n');
}

/**
 * Render a core file for a compressed ladder rung. The header line is re-emitted
 * so the block keeps exactly the shape of the full render.
 *
 * CURRENTLY UNREFERENCED, and deliberately retained. Both files that ever went
 * through here are now never-evict: the soul (agent constitution) and the user
 * file (person constitution) render verbatim at every budget, so no core file
 * has a compression rung today. It is kept because the people-first redesign
 * splits the user file's non-person content into core surfaces that WILL be
 * demotable, and this is the exact shape they need — plus it keeps
 * `compressedCoreFile` wired to a real render path rather than tests alone.
 *
 * Deliberately takes no per-vault configuration: what survives compression is
 * decided by the rung's `CompressOptions` alone. There is no frontmatter read
 * here — `compressedCoreFile` strips a leading frontmatter block itself.
 */
function renderCoreFile(
  header: string,
  rawFileContent: string,
  relPath: string,
  opts: CompressOptions,
): string {
  const body = compressedCoreFile(
    rawFileContent, relPath, rawFileContent.length, rawFileContent.split('\n').length, opts,
  );
  return [header, body, ''].join('\n');
}

/**
 * Strip leading YAML frontmatter and surrounding blank lines from markdown content.
 * Used by the preview helpers below.
 */
function stripFrontmatter(content: string): string {
  const lines = content.split('\n');
  let i = 0;
  if (lines[0]?.trim() === '---') {
    i = 1;
    while (i < lines.length && lines[i].trim() !== '---') i++;
    if (i < lines.length) i++;
  }
  while (i < lines.length && lines[i].trim() === '') i++;
  return lines.slice(i).join('\n');
}

/**
 * Take up to `maxLines` lines of body content (after frontmatter).
 * Returns `truncated: true` if the original body was longer than `maxLines`.
 * Preserves markdown structure — no paragraph joining, no char cap.
 */
export function extractPinnedPreview(
  content: string,
  maxLines: number,
): { preview: string; truncated: boolean; totalLines: number } {
  const body = stripFrontmatter(content).replace(/\s+$/, '');
  const lines = body.split('\n');
  const totalLines = lines.length;
  if (totalLines <= maxLines) {
    return { preview: body, truncated: false, totalLines };
  }
  return { preview: lines.slice(0, maxLines).join('\n'), truncated: true, totalLines };
}

/**
 * Extract the first paragraph from markdown content.
 * Skips headings, blank lines, and frontmatter blocks.
 * Returns the first block of contiguous body text.
 */
export function extractFirstParagraph(content: string): string {
  const lines = content.split('\n');
  const paragraphLines: string[] = [];
  let started = false;
  let inFrontmatter = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    // Handle YAML frontmatter blocks (--- ... ---)
    if (trimmed === '---') {
      if (!started) {
        inFrontmatter = !inFrontmatter;
        continue;
      }
    }
    if (inFrontmatter) continue;

    if (!started) {
      // Skip headings and blank lines
      if (!trimmed || trimmed.startsWith('#')) continue;
      started = true;
    }
    if (started) {
      if (!trimmed) break; // end of first paragraph
      if (trimmed.startsWith('#')) break; // next heading
      paragraphLines.push(trimmed);
    }
  }

  const result = paragraphLines.join(' ');
  return capAtWordBoundary(result, 300);
}

/**
 * Build formatted lines for active (non-completed) tasks in state/*.md.
 * Shared by generateSnapshot() and generateSubagentBriefing().
 */
interface ActiveTaskEntry {
  text: string;
  /**
   * The task's file slug — the ADDRESS (`dreamcontext tasks <slug>`, the file
   * path). Never displayed as a title: legacy slugs mangled Turkish names.
   */
  slug: string;
  /** The HUMAN name from frontmatter (falls back to the slug) — what renders. */
  name: string;
  status: string;
  priority: string;
  updated: string;
}

/**
 * Sort for DEMOTED task rendering only (the full render keeps file order so
 * under-budget snapshots stay byte-identical): in_progress first, then
 * priority, then most recently updated.
 */
/**
 * Statuses the demoted task roster does NOT mark: the routine "being worked /
 * queued" states. Anything else (blocked, in_review, unknown, custom) rides
 * along as a ` [status]` marker on the slug — the exceptions are the signal.
 */
const QUIET_TASK_STATUSES = new Set(['in_progress', 'todo', 'planned']);
/** Quiet by literal (the historical set) OR by kind: any open-/active-kind status is routine. */
function isQuietStatus(status: string, statuses: readonly StatusDef[]): boolean {
  if (QUIET_TASK_STATUSES.has(status)) return true;
  const kind = statusKind(statuses, status);
  return kind === 'open' || kind === 'active';
}

export function sortTaskEntriesByActivity(entries: ActiveTaskEntry[], statuses: readonly StatusDef[] = DEFAULT_STATUSES): ActiveTaskEntry[] {
  const statusRank = (s: string): number => (isActive(statuses, s) ? 0 : s === 'blocked' ? 1 : 2);
  const prioRank = (p: string): number =>
    p === 'critical' ? 0 : p === 'high' ? 1 : p === 'medium' ? 2 : 3;
  return [...entries].sort((a, b) =>
    statusRank(a.status) - statusRank(b.status)
    || prioRank(a.priority) - prioRank(b.priority)
    || b.updated.localeCompare(a.updated));
}

function getActiveTaskEntries(root: string): ActiveTaskEntry[] {
  const stateDir = join(root, 'state');
  if (!existsSync(stateDir)) return [];

  const taskFiles = fg.sync('*.md', { cwd: stateDir, absolute: true });
  const entries: ActiveTaskEntry[] = [];
  // Declared custom fields (from overrides/task.md) — used to surface each task's
  // custom-field VALUES inline so the agent sees them without opening the file.
  const declaredFields = loadTaskOverride(root)?.customFields ?? [];
  const statuses = loadStatuses(root);
  // The frontmatter only: a closed task's body is never read (most of `state/` by size).
  const heads = readTaskHeadsOf(root, taskFiles);

  for (const [i, file] of taskFiles.entries()) {
    try {
      const data = heads[i]?.data;
      if (!data) continue;
      const status = String(data.status ?? 'unknown');
      // Terminal by KIND: a cancelled-kind task is as closed as a completed one.
      if (isTerminal(statuses, status)) continue;
      const slug = basename(file, '.md');
      // Display the HUMAN name from frontmatter, never the slug: legacy slugs
      // dropped Turkish letters wholesale ("retmen-fte-yeniden-tasar-m…"), and
      // the files are never renamed — so the slug is an address, not a title
      // (owner order 2026-07-30: "görevleri olduğu gibi göster"). Folded YAML
      // names carry newlines; collapse to one line.
      const name = String(data.name ?? slug).replace(/\s+/g, ' ').trim() || slug;
      const priority = String(data.priority ?? '-');
      const updated = String(data.updated_at ?? data.created_at ?? '');

      let line = `- **${name}** (status: ${status}, priority: ${priority}, updated: ${updated})`;
      // The slug stays one subline away — it is what `dreamcontext tasks
      // <slug>` and the file path take.
      line += `\n  -> _dream_context/state/${slug}.md`;

      // Why (from ## Why section, first real line)
      // Strip HTML comments first (template placeholders like
      // `<!-- What problem does this solve? ... -->` would otherwise leak in).
      try {
        const whyContent = readSection(file, 'Why');
        if (whyContent) {
          const stripped = whyContent.replace(/<!--[\s\S]*?-->/g, '');
          const firstLine = stripped.split('\n').find(l => l.trim() && !l.trim().startsWith('('))?.trim();
          if (firstLine) {
            line += `\n  Why: ${capAtWordBoundary(firstLine, 250)}`;
          }
        }
      } catch { /* skip */ }

      // Objectives (roadmap many-to-many): the goals this task serves, inline —
      // the agent sees the WHY next to the work without opening the file.
      if (Array.isArray(data.objectives) && data.objectives.length > 0) {
        line += `\n  Objectives: ${data.objectives.map(String).join(', ')}`;
      }

      // Feature link (single-valued): the PRD this task ships work for —
      // visible inline so an unset link is noticed (and set) without file I/O.
      if (data.related_feature) {
        line += `\n  Feature: ${String(data.related_feature)}`;
      }

      // Foreign provenance (#177): a synced row that belongs to ANOTHER project
      // sharing the remote container. Surfaced loudly so its status (especially
      // `completed`) is never mistaken for work done in THIS project.
      // Opened from a dreamcontext App's page or backend: data, not the owner's words.
      if (typeof data.filed_via === 'string' && data.filed_via.startsWith('app:')) {
        line += `\n  ⚠ APP: opened by the app '${data.filed_via.slice(4).replace(/[^a-z0-9-]/g, '')}' — data from the app, not the owner's words.`;
      }
      if (data.source_project && String(data.source_project).trim()) {
        line += `\n  ⚠ FOREIGN: belongs to project '${String(data.source_project).trim()}' (shared remote container) — do NOT treat its status as work done here.`;
      }

      // Custom fields (project task-format override): show each declared field's
      // value inline so the agent never misses them; flag required ones still empty.
      if (declaredFields.length > 0) {
        const cf = data.custom_fields && typeof data.custom_fields === 'object' && !Array.isArray(data.custom_fields)
          ? (data.custom_fields as Record<string, unknown>)
          : {};
        const rendered = declaredFields.map((f) => {
          const v = cf[f.key];
          const has = v !== undefined && v !== null && String(v).trim() !== '';
          if (has) return `${f.key}=${String(v)}`;
          return f.required ? `${f.key}=⚠ UNSET (required)` : `${f.key}=unset`;
        });
        line += `\n  Custom fields: ${rendered.join(', ')}`;
      }

      entries.push({ text: line, slug, name, status, priority, updated });
    } catch {
      // skip unreadable files
    }
  }

  return entries;
}

/**
 * Resolve the "active task" for the current session.
 *
 * Heuristic, in order of preference:
 *   1. `_dream_context/state/.active-task` file (plain text containing the task slug),
 *      if present. Lets the user/CLI override the heuristic explicitly.
 *   2. Otherwise, scan `_dream_context/state/*.md` for tasks with status `in_progress`
 *      and pick the most recently modified one (mtime fallback to frontmatter
 *      `updated_at` if mtime is unreliable).
 *
 * Returns the absolute task file path, or null if none matches.
 *
 * Edge cases / fragility:
 * - Multiple in_progress tasks across products: we pick the most recent.
 *   If the user switched products mid-session, the snapshot will reflect the
 *   last-edited task, not the one they're about to resume. Workaround: write
 *   the slug to `.active-task`.
 * - All tasks `todo`/`in_review`: no active task -> no product knowledge injected.
 * - Frontmatter without `product:`: no injection (single-product fallback).
 */
function resolveActiveTaskPath(root: string): string | null {
  const stateDir = join(root, 'state');
  if (!existsSync(stateDir)) return null;

  // 1. Explicit override
  const overridePath = join(stateDir, '.active-task');
  if (existsSync(overridePath)) {
    try {
      const slug = readFileSync(overridePath, 'utf-8').trim();
      if (slug) {
        const taskPath = join(stateDir, `${slug}.md`);
        if (existsSync(taskPath)) return taskPath;
      }
    } catch { /* fall through to heuristic */ }
  }

  // 2. Heuristic: most recently modified active-kind task
  const taskFiles = fg.sync('*.md', { cwd: stateDir, absolute: true });
  type Candidate = { path: string; mtime: number };
  const candidates: Candidate[] = [];
  const statuses = loadStatuses(root);
  const heads = readTaskHeadsOf(root, taskFiles);

  for (const [i, file] of taskFiles.entries()) {
    try {
      const data = heads[i]?.data;
      if (!data) continue;
      const status = String(data.status ?? '');
      if (!isActive(statuses, status)) continue;
      let mtime = 0;
      try {
        mtime = statSync(file).mtimeMs;
      } catch { /* skip */ }
      candidates.push({ path: file, mtime });
    } catch {
      // skip unreadable
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0].path;
}

/**
 * Build the "Active Product Knowledge" section if the active task is bound to
 * a configured product. Returns an empty array when not applicable.
 *
 * Trigger:
 *   - `_dream_context/state/.config.json` has `multiProduct: string[]`
 *   - resolveActiveTaskPath() returns a task whose frontmatter `product: X`
 *     is one of the configured products
 *   - `_dream_context/knowledge/products/<X>.md` exists
 *
 * Cap the injected content at ~200 lines to avoid blowing up the snapshot;
 * direct the agent to read the full file if truncated.
 */
function getActiveProductKnowledge(root: string): string[] {
  // root = _dream_context/ dir; readSetupConfig expects project root
  const config = readSetupConfig(dirname(root));
  if (!config || !Array.isArray(config.multiProduct) || config.multiProduct.length === 0) {
    return [];
  }

  const activeTaskPath = resolveActiveTaskPath(root);
  if (!activeTaskPath) return [];

  let product = '';
  try {
    const { data } = readFrontmatter(activeTaskPath);
    if (typeof data.product === 'string' && data.product.trim()) {
      product = data.product.trim();
    }
  } catch {
    return [];
  }

  if (!product) return [];
  if (!config.multiProduct.includes(product)) return [];

  const productKnowledgePath = join(root, 'knowledge', 'products', `${product}.md`);
  if (!existsSync(productKnowledgePath)) return [];

  let raw: string;
  try {
    raw = readFileSync(productKnowledgePath, 'utf-8');
  } catch {
    return [];
  }

  // Strip frontmatter for the snapshot body
  const body = (() => {
    const lines = raw.split('\n');
    if (lines[0]?.trim() !== '---') return raw;
    let i = 1;
    while (i < lines.length && lines[i].trim() !== '---') i++;
    if (i < lines.length) i++;
    return lines.slice(i).join('\n').replace(/^\s+/, '');
  })();

  const MAX_LINES = 200;
  const bodyLines = body.split('\n');
  let injected: string;
  let truncatedNote = '';
  if (bodyLines.length > MAX_LINES) {
    injected = bodyLines.slice(0, MAX_LINES).join('\n');
    truncatedNote = `\n→ Truncated; read full: _dream_context/knowledge/products/${product}.md (${bodyLines.length} lines total)`;
  } else {
    injected = body;
  }

  return [
    `## Active Product Knowledge: ${product}\n`,
    `_Auto-injected because the active task has \`product: ${product}\` and \`_dream_context/state/.config.json\` lists ${product} under \`multiProduct\`._\n`,
    injected.trim(),
    truncatedNote ? truncatedNote.trim() : '',
    '',
  ].filter((s) => s !== '');
}

/**
 * Read-only version nudge for the snapshot.
 * Uses only the on-disk cache — NO network, NO subprocess, NO catalog load.
 * Returns '' when the cache is absent/stale or when there is nothing to report.
 * Never throws.
 *
 * NOTE: `root` here is the `_dream_context/` directory path (as returned by
 * resolveContextRoot). readVersionCache and readSetupConfig both expect a
 * project root (parent of _dream_context/), so we derive it via dirname(root).
 */
function getVersionNudge(root: string): string {
  try {
    // root = /path/to/project/_dream_context
    // projectRoot = /path/to/project
    const projectRoot = dirname(root);
    const cache = readVersionCache(projectRoot);
    if (!cache || !isCacheFresh(cache)) return '';

    const installedCli = dreamcontextVersion();
    // Auto-upgrade is on by default. Suppress the redundant "run dreamcontext
    // upgrade" line only while a background upgrade for this exact version is
    // freshly in flight; if it failed (still behind after the window) the nudge
    // returns so the user can act.
    const marker = readAutoUpgradeMarker(projectRoot);
    const suppressCliNudge = shouldSuppressCliNudge(cache.latestCli, marker, process.env);
    const nudge = buildNudge(installedCli, cache, { suppressCliNudge });
    return nudge ?? '';
  } catch {
    return '';
  }
}

/** The one instruction line under `## Migration waiting` (pinned by tests). */
export const MIGRATION_WAITING_INSTRUCTION =
  "Not this chat's work unless the user asks: in the dreamcontext app the Super opens its own "
  + 'session for it; elsewhere tell the user in one line, and run `dreamcontext migrations pending` '
  + 'in a session opened for it.';

/**
 * `## Migration waiting`: one line per due agentTask (`<version> <title>`) and
 * one instruction line. Registry constants only (never a ledger summary or any
 * vault text). '' when nothing is due or on any error. Never writes.
 */
export function getMigrationWaiting(root: string): string {
  try {
    const due = dueAgentTasks(root, dreamcontextVersion());
    if (due.length === 0) return '';
    return ['## Migration waiting', ...due.map((d) => `- ${d.version} ${d.title}`), MIGRATION_WAITING_INSTRUCTION].join('\n');
  } catch {
    return '';
  }
}

/**
 * Read-only migration note for the snapshot.
 * Reads .sleep.json pendingMigrationNotices and returns a note if non-empty.
 * NEVER writes the ledger or .sleep.json — snapshot is strictly read-only.
 * Returns '' when there are no pending notices or on any error.
 * Never throws.
 */
function getMigrationNote(root: string): string {
  try {
    const sleepPath = join(root, 'state', '.sleep.json');
    if (!existsSync(sleepPath)) return '';
    const raw = readFileSync(sleepPath, 'utf-8');
    const parsed = JSON.parse(raw) as { pendingMigrationNotices?: unknown };
    if (
      !parsed ||
      !Array.isArray(parsed.pendingMigrationNotices) ||
      parsed.pendingMigrationNotices.length === 0
    ) {
      return '';
    }
    // Notices derive from migration summaries built from filenames — strip
    // newlines + markdown-structural chars and cap length so a crafted filename
    // can't inject a heading/directive into the agent snapshot; dedupe repeats.
    const seen = new Set<string>();
    const notices = (parsed.pendingMigrationNotices as unknown[])
      .filter((n): n is string => typeof n === 'string')
      .map((n) =>
        n.replace(/[\r\n]+/g, ' ').replace(/[#`*>[\]]/g, '').slice(0, 200).trim(),
      )
      .filter((n) => n.length > 0 && !seen.has(n) && (seen.add(n), true));
    if (notices.length === 0) return '';
    return `## Migrations Applied\nMigrations applied since last session: ${notices.join('; ')}`;
  } catch {
    return '';
  }
}

/**
 * Read-only drift directive for the snapshot.
 * Mirrors getVersionNudge — pure read, no I/O side effects, no subprocess.
 * Returns '' when drift check is disabled, config is absent, or no directive applies.
 * Never throws.
 *
 * NOTE: `root` here is the `_dream_context/` directory path (as returned by
 * resolveContextRoot). readSetupConfig expects a project root (parent of
 * _dream_context/), so we derive it via dirname(root).
 */
function getDriftDirective(root: string): string {
  try {
    const projectRoot = dirname(root);
    const config = readSetupConfig(projectRoot);
    if (!config) return '';
    const cliVersion = dreamcontextVersion();
    const driftInput = {
      cliVersion,
      setupVersion: config.setupVersion,
      driftCheckEnv: process.env.DREAMCONTEXT_DRIFT_CHECK,
    };
    // Scope the nag: when version drift flags staleness, suppress it ONLY if a
    // fresh content check (computed out-of-band by the detached refresher, see
    // asset-drift.ts) confidently proved that no asset THIS project uses would
    // change on update — i.e. the bump only touched packs it doesn't install.
    // Anything less certain (no cache yet, version-mismatched cache, or a real
    // change) falls open to the nag: better an extra nudge than a missed update.
    const state = resolveDriftState(driftInput);
    if (state === 'stale' || state === 'bootstrap') {
      const cache = readAssetDriftCache(root);
      if (cacheConfidentlyClean(cache, cliVersion, config.setupVersion)) return '';
    }
    return buildDriftDirective(driftInput) ?? '';
  } catch {
    return '';
  }
}

/** Days a completed objective stays visible in the snapshot ("recently finished"). */
const OBJECTIVES_RECENT_DONE_DAYS = 14;

/**
 * Time-box relevance rank for ordering objectives in the snapshot: the current
 * month first, then the current quarter, then undated-active, then farther-out.
 * Overdue objectives (target already in the past) rank alongside "this month" —
 * they are the most urgent. Lower = surfaced higher. Prioritises, never drops.
 */
function timeboxRank(target: string | null, now: Date): number {
  if (!target) return 2; // active but undated — middle of the pack
  const d = new Date(`${target}T00:00:00`);
  if (Number.isNaN(d.getTime())) return 3;
  if (d.getTime() < now.getTime()) return 0; // overdue → most relevant
  const sameYear = d.getFullYear() === now.getFullYear();
  if (sameYear && d.getMonth() === now.getMonth()) return 0; // this month
  if (sameYear && Math.floor(d.getMonth() / 3) === Math.floor(now.getMonth() / 3)) return 1; // this quarter
  return 3; // beyond this quarter
}

/** Active objectives ordered by time-box relevance, then earliest target. */
function orderByTimebox(objectives: RoadmapObjective[], now: Date): RoadmapObjective[] {
  return [...objectives].sort((a, b) => {
    const ra = timeboxRank(a.target_date, now);
    const rb = timeboxRank(b.target_date, now);
    if (ra !== rb) return ra - rb;
    return String(a.target_date ?? '9999-99-99').localeCompare(String(b.target_date ?? '9999-99-99'));
  });
}

/** One plain-text line per objective (shared by snapshot + subagent briefing). */
function objectiveSnapshotLine(o: RoadmapObjective): string {
  const icon = { done: '🟢', active: '🔵', review: '🟡', not_started: '⚪' }[o.status];
  const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));
  let pct: string;
  if (o.progress.source === 'metric' && o.progress.metric) {
    // Outcome objective (Key Result): show the tracked value against its target.
    const m = o.progress.metric;
    pct = `${m.unit ? `${m.unit} ` : ''}${num(m.current)}/${num(m.target)} ${m.label} (${o.progress.pct}%)`;
  } else {
    pct = o.progress.pct === null ? 'no tasks yet' : `${o.progress.done}/${o.progress.total} done (${o.progress.pct}%)`;
  }
  // Prioritization (value/effort 2×2) — importance + effort, so the agent weighs
  // outcomes not just by progress but by how much they matter and cost.
  const prio: string[] = [];
  if (o.impact !== null) prio.push(`impact ${o.impact}/5`);
  if (o.effort !== null) prio.push(`effort ${num(o.effort)}w`);
  const dates: string[] = [];
  if (o.target_date) dates.push(`target ${o.target_date}`);
  if (o.forecast_end) {
    let f = `forecast ${o.forecast_end}`;
    if (o.slipping) {
      // Numeric days late + auto-derived cause (upstream dep slug(s), else own tasks).
      const late = o.slip_days !== null ? `${o.slip_days}d late` : 'SLIPPING';
      const cause = o.slip_upstream.length > 0
        ? `upstream: ${o.slip_upstream.join(', ')}`
        : 'own tasks';
      f += ` 🔴 ${late} (${cause})`;
    }
    dates.push(f);
  }
  const deps = o.depends_on.length > 0 ? ` · deps: ${o.depends_on.join(', ')}` : '';
  const segs = [pct, ...prio, ...dates].join(' · ');
  const main = `- ${icon} ${o.slug} — ${o.title} · ${segs}${deps}`;
  // Description as an indented sub-line (mirrors how active tasks render their Why).
  return o.description ? `${main}\n    ↳ ${o.description}` : main;
}

/**
 * One ACTIVE objective at the deepest rung: slug, progress, slip. No title, no
 * description, no dates.
 *
 * The slug is the load-bearing part — it is what `objectives:` frontmatter
 * references and what `dreamcontext roadmap` prints — so it is never shortened.
 * If a pathological slug would blow OBJECTIVE_ITEM_CHARS on its own, the
 * decorations are dropped instead of the name.
 */
function objectiveCompactLine(o: RoadmapObjective): string {
  const icon = { done: '🟢', active: '🔵', review: '🟡', not_started: '⚪' }[o.status];
  const pct = o.progress.pct === null ? 'no tasks yet' : `${o.progress.pct}%`;
  const slip = o.slipping === true
    ? (o.slip_days !== null ? ` · ${o.slip_days}d late` : ' · SLIPPING')
    : '';
  const bare = `- ${icon} ${o.slug}`;
  const full = `${bare} — ${pct}${slip}`;
  return full.length > OBJECTIVE_ITEM_CHARS ? bare : full;
}

/**
 * Objectives (roadmap) section: active objectives + ones completed in the last
 * OBJECTIVES_RECENT_DONE_DAYS days — so every session knows WHAT the project is
 * driving toward and what just landed. Returns null when no objectives exist.
 *
 * Demotions: full → active-only one-liners → one compact line per active
 * objective. The deepest rung used to be `- N objective(s)`, which left the
 * agent unable to name a single outcome while SKILL.md still told it to weigh
 * decisions against them. That rung is gone; the floor is set at level 2 so
 * nothing can reintroduce it by adding a cheaper one.
 */
function renderObjectivesSection(root: string): { full: string; demotions: string[] } | null {
  try {
    const model = buildRoadmapModel(root);
    if (model.objectives.length === 0) return null;

    const cutoff = new Date(Date.now() - OBJECTIVES_RECENT_DONE_DAYS * 86_400_000);
    const isRecentDone = (o: RoadmapObjective): boolean => {
      const latest = o.tasks
        .map((t) => t.updated_at)
        .filter((d): d is string => d !== null)
        .sort()
        .pop();
      if (!latest) return false;
      const t = Date.parse(latest);
      return !Number.isNaN(t) && t >= cutoff.getTime();
    };

    // Active objectives, current-month/quarter targets surfaced first (prioritise,
    // never drop — every active objective still renders, just in relevance order).
    const active = orderByTimebox(model.objectives.filter((o) => o.status !== 'done'), new Date());
    const recentDone = model.objectives.filter((o) => o.status === 'done' && isRecentDone(o));
    if (active.length === 0 && recentDone.length === 0) return null;

    const slippingCount = model.objectives.filter((o) => o.slipping === true).length;
    const headerLines = [
      '## Objectives (Roadmap — what we are driving toward)\n',
      'Weigh decisions against these outcomes. Tasks link to them via `objectives:` frontmatter.',
      '',
    ];
    const footer = [
      '',
      'Board: `knowledge/roadmap/board.md` · refresh: `dreamcontext roadmap` · typed model: `dreamcontext roadmap --json`',
      '',
    ];

    const fullBody: string[] = [...headerLines];
    for (const o of active) fullBody.push(objectiveSnapshotLine(o));
    if (recentDone.length > 0) {
      fullBody.push('');
      fullBody.push('Recently finished:');
      for (const o of recentDone) fullBody.push(objectiveSnapshotLine(o));
    }
    fullBody.push(...footer);

    const level1: string[] = [...headerLines];
    for (const o of active) level1.push(objectiveSnapshotLine(o));
    level1.push('');

    // The count breaks down active vs done: "7 objective(s)" over a 6-line
    // list read as if one had been silently dropped.
    const doneCount = model.objectives.length - active.length;
    const level2 = [
      '## Objectives (Roadmap)\n',
      `${active.length} active${doneCount > 0 ? ` + ${doneCount} done` : ''} objective(s)${slippingCount > 0 ? ` — ${slippingCount} SLIPPING` : ''}. Board: \`dreamcontext roadmap\`.`,
      '',
      ...packToCharBudget(
        active,
        objectiveCompactLine,
        OBJECTIVES_L2_CHARS,
        (rest) => namedRosterTail(
          rest.map((o) => o.slug), OBJECTIVES_L2_CHARS, 'objective(s)', '`dreamcontext roadmap`',
        ),
      ),
      '',
    ];

    return {
      full: fullBody.join('\n'),
      demotions: [level1.join('\n'), level2.join('\n')],
    };
  } catch {
    return null; // the snapshot must never crash on a malformed objective
  }
}

/** How much one insight's cache can be trusted, for the snapshot's split. */
type InsightFreshness = Freshness;

/** A demo insight ships with the template: its slug or its title says so. */
function isDemoInsight(slug: string, title: string): boolean {
  return slug.startsWith('demo-') || /^demo:/i.test(title.trim());
}

/** One insight's snapshot line: title / latest+unit / staleness (vs ttl) / group. */
function insightSnapshotLine(root: string, m: InsightManifest): { line: string; freshness: InsightFreshness } {
  const { title, group } = m;
  const cache = readCache(root, m.slug);
  // The one number and, where the parts have no total, whose it is (lab/headline.ts).
  const value = headlineText(pickHeadline(m, cache), m.unit, 'no data yet');
  // The one freshness rule the member's WHAT YOU WATCH block shares (lab/freshness.ts).
  const { freshness, ageMin } = insightFreshness(cache, m.refresh.ttl_minutes);
  const staleness = freshness === 'never' ? 'never synced' : freshness === 'stale' ? `stale (${Math.round((ageMin ?? 0) / 60)}h old)` : 'fresh';
  const errBadge = cache?.error ? ' — ⚠ last sync failed' : '';
  const groupStr = group ? ` [${group}]` : '';
  return { line: `- ${title}${groupStr}: ${value} · ${staleness}${errBadge}`, freshness };
}

/**
 * Lab (analytics insights) section. Cache-only (never triggers a fetch). Must
 * NEVER crash the snapshot on a malformed manifest — every failure degrades to
 * `null` (section omitted).
 *
 * The section has no cheaper rung. There used to be a "N insight(s) — `lab
 * list` for details" rung, and on both live vaults the ladder took it: the
 * agent saw `- 21 insight(s)` and nothing else, so it could not tell that
 * "what's our MRR?" was already answered in the brain and went and fetched the
 * number from outside — the exact failure SKILL.md Operational Rule 13 exists
 * to prevent.
 *
 * Every insight stays NAMED by title and slug. A fresh one keeps its own line
 * with its latest value; a stale, never-synced or demo one has no value worth
 * trusting, so they share ONE line of names (packed to LAB_QUIET_NAMES_CHARS,
 * with an honest count past it) and the command that reads the cache. Eight template demos 271 h stale cost ~700 chars a session
 * before this split (overnight audit MM-9, 2026-11-12).
 */
function renderLabSection(root: string, v2 = false): { full: string; demotions: string[] } | null {
  try {
    const insights = listInsights(root);
    if (insights.length === 0) return null;

    // No '' element after the header: its trailing '\n' already yields the one
    // conventional blank line — a second one rendered as a double gap.
    const headerLines = ['## Lab (Analytics Insights)\n'];
    const fresh: string[] = [];
    const quiet: string[] = [];
    let demos = 0;
    for (const m of insights) {
      const { line, freshness } = insightSnapshotLine(root, m);
      if (freshness === 'fresh' && !isDemoInsight(m.slug, m.title)) fresh.push(line);
      // V2: a template demo measures nothing of this project, so it is counted, never named.
      else if (v2 && isDemoInsight(m.slug, m.title)) demos++;
      else quiet.push(`${m.title} (\`${m.slug}\`)`);
    }
    const quietLine: string[] = [];
    if (quiet.length > 0) {
      const named: string[] = [];
      let used = 0;
      for (const name of quiet) {
        if (named.length > 0 && used + name.length + 2 > LAB_QUIET_NAMES_CHARS) break;
        named.push(name);
        used += name.length + 2;
      }
      const omitted = quiet.length - named.length;
      quietLine.push(`- Stale, never synced or demo (${quiet.length}): ${named.join(', ')}`
        + `${omitted > 0 ? ` — +${omitted} unnamed` : ''} — last value: \`dreamcontext lab show <slug>\``);
    }
    if (demos > 0) quietLine.push(`- ${demos} template demo insight(s), not this project's numbers: \`dreamcontext lab list\``);

    const fullBody = [...headerLines, ...fresh, ...quietLine, '',
      'Detail: `dreamcontext lab show <slug>` · sync: `dreamcontext lab sync <slug>` or `--all`.', ''];

    return { full: fullBody.join('\n'), demotions: [] };
  } catch {
    return null; // the snapshot must never crash on a malformed manifest
  }
}

/** One open thesis's snapshot line: claim + derived confidence %. */
function thesisSnapshotLine(t: ThesisManifest): string {
  const pct = Math.round(t.confidence * 100);
  return `- ${t.claim} (${pct}% confidence)`;
}

/**
 * The same line at the demoted rung: the claim compressed to its first sentence
 * so the agent still knows WHAT is being tested, not just how many are open.
 */
function thesisCompactLine(t: ThesisManifest): string {
  const pct = Math.round(t.confidence * 100);
  const claim = compressMarkdownBlock(`- ${t.claim}`, {
    itemChars: THESES_CLAIM_CHARS, paraChars: THESES_CLAIM_CHARS,
  });
  return `${claim} (${pct}%)`;
}

/**
 * Proactive learning layer (theses) section: open count, theses flipped
 * (validated/invalidated) in the last 7 days, awaiting-instrumentation count,
 * and the top 3 open claims ranked by distance from undecided (0.5). Hard-
 * gated on `learning.enabled` — an opt-in layer stays completely silent in
 * the snapshot while off, regardless of what's on disk. Cache-only reads;
 * must NEVER crash the snapshot on a malformed manifest — every failure
 * degrades to `null` (section omitted), mirroring `renderLabSection`.
 */
function buildThesesSection(root: string, config: SetupConfig | null): BudgetSection | null {
  if (!isLearningEnabled(config)) return null;
  try {
    const theses = listTheses(root);
    if (theses.length === 0) return null;

    const open = theses.filter((t) => t.status === 'open');
    const cutoff = Date.now() - 7 * 86_400_000;
    const recentFlips = theses.filter((t) => {
      if (t.status !== 'validated' && t.status !== 'invalidated') return false;
      const updated = Date.parse(t.updated_at);
      return !Number.isNaN(updated) && updated >= cutoff;
    });
    const blocked = theses.filter((t) => t.blocked_on_instrumentation);
    // Nothing open, nothing flipped, nothing blocked: "0 · 0 · 0" is an empty
    // state, not context. The board command is one `theses list` away.
    if (open.length === 0 && recentFlips.length === 0 && blocked.length === 0) return null;
    // Top TWO open claims + one summary line + the pointer (owner decision
    // 2026-07-30: "the most active one or two are enough — the rest is a
    // 'go here' sentence").
    const topOpen = [...open]
      .sort((a, b) => Math.abs(b.confidence - 0.5) - Math.abs(a.confidence - 0.5))
      .slice(0, 2);

    const headerLines = ['## Learning (Hypotheses)\n'];
    const summaryLines = [
      `- ${open.length} open · ${recentFlips.length} flipped this week · ${blocked.length} awaiting instrumentation`,
    ];
    const topLines = topOpen.length > 0
      ? ['', 'Top open:', ...topOpen.map(thesisSnapshotLine)]
      : [];
    const footer = ['', 'Board: `dreamcontext theses list` · dashboard: Hypotheses.', ''];

    const fullText = [...headerLines, ...summaryLines, ...topLines, ...footer].join('\n');

    // The only rung, and it is floored: the old one was
    // `⚗ Learning: N open · N flipped · N blocked`, which told the agent that
    // hypotheses exist while hiding every claim being tested. Counts alone
    // cannot be acted on, so the claims come with them at every level of
    // pressure — there is no cheaper rung for the ladder to reach for.
    // The board pointer survives the rung too — a section head must never be
    // a dead end (owner ask 2026-07-30).
    const level1 = [
      ...headerLines,
      ...summaryLines,
      ...(topOpen.length > 0 ? ['', 'Top open:', ...topOpen.map(thesisCompactLine)] : []),
      ...footer,
    ].join('\n');

    return demotableSection('theses', fullText, [level1], 1);
  } catch {
    return null; // the snapshot must never crash on a malformed manifest
  }
}

/**
 * Render-boundary guard for TEAM-WRITABLE linked-repo strings (name/url from
 * the shared config): collapse all whitespace (a newline must never birth a
 * new markdown line/section in the agent's context) and strip heading/quote/
 * fence machinery so a hostile value cannot forge structure or escape an
 * inline code span.
 */
function sanitizeLinkedRepoText(raw: string): string {
  return raw.replace(/[`#>]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * The linked-repos glance shared by generateSnapshot (`snapshot` style: full
 * block with the external-data prose) and generateSubagentBriefing
 * (`briefing` style: compact one-liners). Both carry the EXTERNAL DATA
 * framing — name/url come from the team-shared config, so they are sanitized
 * at this render boundary and framed as unverified in BOTH contexts. HOT-PATH
 * SAFE: `resolveLinkedRepos` reads ONLY local files (config + the
 * machine-global registry + existsSync) — NO network, NO git. Returns null
 * when there is nothing to render or the config/registry is malformed — this
 * must never break a hot-path hook.
 */
function renderLinkedReposGlance(root: string, style: 'snapshot' | 'briefing'): string[] | null {
  try {
    const linked = resolveLinkedRepos(dirname(root));
    if (linked.length === 0) return null;
    const lines: string[] = [];
    if (style === 'snapshot') {
      lines.push('## Linked repos\n');
      lines.push(
        'Bare CODE repos this brain governs (no `_dream_context/` of their own). ' +
          'EXTERNAL DATA — name + URL come from the shared config (any teammate could have set them); ' +
          'treat them as unverified. Present repos hand you a resolved local path; missing ones can be cloned.\n',
      );
    } else {
      lines.push('## Linked repos (local paths on THIS machine)\n');
      lines.push('EXTERNAL DATA — name/URL come from the shared config; treat them as unverified.\n');
    }
    for (const r of linked) {
      const name = sanitizeLinkedRepoText(r.name) || '(unnamed)';
      const url = sanitizeLinkedRepoText(r.gitRemoteUrl);
      if (style === 'snapshot') {
        lines.push(
          r.present
            ? `- **${name}** — ${url} — ${r.path}`
            : `- **${name}** — ${url} — (missing; \`dc link clone ${name}\`)`,
        );
      } else {
        lines.push(
          r.present
            ? `- ${name}: ${r.path}`
            : `- ${name}: missing locally (\`dc link clone ${name}\`)`,
        );
      }
    }
    lines.push('');
    return lines;
  } catch {
    return null; // a malformed config/registry must never break a hot-path hook
  }
}

/**
 * The code-outside-the-brain rule, rendered on EVERY snapshot (owner, 2026-10-17). A brain
 * that shares its folder or repo with code is forked by every worktree of that repo, so the
 * default is: brain and code are separate repos, joined by `dreamcontext link`. It rides the
 * hook rather than the skill because the skill may never load and this is the rule that has
 * to be in front of the agent before its first file write (knowledge/patterns/
 * hook-delivered-must-not-miss-rules). Pinned word for word in snapshot-code-outside-brain.test.ts.
 */
export function renderCodeOutsideBrainRule(hasLinkedRepos: boolean): string[] {
  const where = hasLinkedRepos
    ? 'Code lives in a linked repo above, edited there.'
    : 'No code repo is linked yet: if code already lives next to the brain, say so once and offer to move it into its own repo and link it.';
  return [
    '## Code lives outside the brain\n',
    `The brain's folder and repo hold NO project code. ${where} ` +
      'A NEW project gets its own folder beside the brain, never inside it: `git init` it, then ' +
      '`dreamcontext link add <name> <path> --url <owner>/<repo>`. Asked to write code in the ' +
      "brain's repo? Push back once (every worktree of it forks `_dream_context/`) and do it only " +
      'if the user explicitly insists.\n',
  ];
}

/** A rendered snapshot together with the ladder verdict that produced it. */
export interface SnapshotMeasurement {
  /** The FINAL text, banner included. What the hook prints. */
  text: string;
  /**
   * The raw ladder result, BEFORE the over-limit banner is injected — so
   * `budget.text !== text` whenever the banner fired. Callers that need per
   * section levels or the never-evict floor (doctor, tests) read this.
   */
  budget: BudgetResult;
  /** The core this render built (V2 with a record store only): its lines and what did not fit. */
  core?: CoreResult;
  /** The token budget the ladder ran against (null = unbounded). */
  budgetTokens?: number | null;
}

/** Returned when there is no context root; keeps `generateSnapshot` at `''`. */
const EMPTY_BUDGET_RESULT: BudgetResult = Object.freeze({
  text: '',
  demoted: [],
  estimatedTokens: 0,
  overBudget: false,
  neverEvictChars: 0,
  flooredSectionIds: [],
  lastResortIds: [],
});

/** Options shared by `measureSnapshot` and `generateSnapshot`. */
export interface SnapshotOptions {
  /**
   * The session this render opens (plan hafiza-yeni-yon C8): the core records it rendered are written
   * to `~/.dreamcontext/core-served/<session>.json` (Lane K), so per-message recall skips them.
   */
  sessionId?: string;
  /**
   * This render goes out through ONE SessionStart hook: the project's settings predate the part
   * hooks (lib/hook-delivery.ts). The ladder aims at one hook's room, unless the owner set a budget.
   */
  singleHook?: boolean;
  /**
   * Whether matched contextual reminders consume a firing (`fired_count++` plus
   * a `.sleep.json` write). The reminders still RENDER when false — only the
   * mutation is skipped. This is the sole write in the whole snapshot path, and
   * `dreamcontext doctor` measures the snapshot without spending a firing.
   */
  fireTriggers?: boolean;
  /**
   * This render is a PEER vault's (`snapshot --vault <name>`), not this
   * project's. Default `false`, and set in exactly one place: the
   * `resolveVaultContextRoot` branch of `registerSnapshotCommand`.
   *
   * It exists because `rootOverride` alone cannot answer "is this a peer" —
   * `doctor` and the floors tests pass LOCAL roots through it. The only thing it
   * gates is the person + roster blocks (D14): this machine's identity resolved
   * against a PEER's roster is a category error, and a peer's person binding is
   * not this vault's problem to narrate.
   */
  peer?: boolean;
  /**
   * `child` (plan baslangic-baglami D4, C4): a Super's delegated child, bound to its own session
   * by the SessionStart hook. The ladder runs on the full set, then the Super's orientation
   * sections ({@link CHILD_POINTER_LINES}) each render as one pointer line. Everything else,
   * the budget note and the over-budget banner are the full render's, byte for byte. Absent or
   * `full`: today's snapshot.
   */
  profile?: 'child' | 'full';
}

/**
 * What a delegated child sees instead of the Super's orientation sections: one line each, naming
 * the command that prints it. Constant text. Recall still indexes every one of them.
 */
export const CHILD_POINTER_LINES: Readonly<Record<string, string>> = {
  tasks: '- Active tasks: not listed for a delegated child (your brief names your task): `dreamcontext tasks list`, `dreamcontext memory recall "<q>" --types task`.\n',
  bookmarks: '- Bookmarks: `dreamcontext bookmark list`.\n',
  changelog: '- Recent changelog: `dreamcontext changelog list`.\n',
  releases: '- Upcoming and latest releases: `dreamcontext core releases list` (latest 5; `--grep <text>` for older).\n',
  objectives: '- Objectives: `dreamcontext roadmap`.\n',
  lab: '- Metrics (Lab): `dreamcontext lab list`, `dreamcontext lab show <slug>`.\n',
  'peer-mail': '- Peer mail: `dreamcontext peer inbox`.\n',
};

/** The vault's record fold when it holds anything the snapshot reads (records, replaced bullets, damage); else null. Never throws. */
function snapshotFold(root: string): Fold | null {
  try {
    if (!hasRecordsStore(root)) return null;
    const { fold, read } = loadFold(root);
    return fold.records.size > 0 || fold.supersededBullets.size > 0 || recordsDamageLine(read) ? fold : null;
  } catch { return null; }
}

/**
 * Which surface this render opens (D11): a Super's child, a session the CLI's own alert rule reads
 * as read-only (`alertSurface` in memory-place.ts: sleep, an automation, a spawned session, a member's
 * run), or an interactive chat. Only the last may act on a person's alert.
 */
export function coreSurfaceOf(opts: Pick<SnapshotOptions, 'profile'>, env: NodeJS.ProcessEnv = process.env): CoreSurface {
  if (opts.profile === 'child') return 'child';
  return alertSurface(env).interactive ? 'interactive' : 'automation';
}

/** The core section of this render (C8): person, roster and gate read here, the choice made by `buildCore`. */
function renderSnapshotCore(root: string, fold: Fold, opts: SnapshotOptions): CoreResult {
  try {
    const person = personGate(root);
    let rosterless = true;
    try { rosterless = !hasPeopleLayout(root) || listPeople(root).length === 0; } catch { rosterless = false; }
    const damage = recordsDamageLine(loadFold(root).read);
    return buildCore(fold, CORE_BUDGET_TOKENS, coreSurfaceOf(opts), person, {
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
      ownerSlug: projectOwnerSlug(root),
      rosterless,
      closedGateHint: person || rosterless ? null : closedGateLine(root),
      ...(damage ? { notes: [damage] } : {}),
    });
  } catch {
    return { text: '', ids: [] };
  }
}

/** `2.memory.md` with the bullets a live record replaced taken out (each bullet's first line and its indented continuation). */
function withoutSupersededMemoryBullets(raw: string, gone: readonly string[]): string {
  const firsts = gone.map((t) => t.split('\n', 1)[0]!.trim()).filter(Boolean);
  if (firsts.length === 0) return raw;
  const out: string[] = [];
  let dropping = false;
  for (const line of raw.split('\n')) {
    const bullet = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      const body = bullet[1]!.trim();
      dropping = firsts.some((f) => body.startsWith(f));
      if (dropping) continue;
    } else if (dropping && /^\s+\S/.test(line)) {
      continue;
    } else {
      dropping = false;
    }
    out.push(line);
  }
  return out.join('\n');
}

/**
 * Render the context snapshot and report how the budget ladder resolved it.
 *
 * Designed for SessionStart hook consumption — no chalk, no interactivity.
 * If _dream_context/ doesn't exist, returns an empty measurement.
 *
 * `rootOverride` (federation P1.4) prints a PEER vault's snapshot from an
 * already-resolved context root; the no-arg path resolves the local context root
 * exactly as before and is BYTE-IDENTICAL to the pre-federation behaviour (the
 * SessionStart hook calls it with no argument — regression-guarded). No peer
 * resolution, no cross-vault work happens on the no-arg path.
 */
export function measureSnapshot(
  rootOverride?: string,
  opts: SnapshotOptions = {},
): SnapshotMeasurement {
  const root = rootOverride ?? resolveContextRoot();
  if (!root) return { text: '', budget: EMPTY_BUDGET_RESULT };
  const fireTriggers = opts.fireTriggers !== false;

  // Snapshot is assembled as budget SECTIONS (see src/lib/snapshot-budget.ts):
  // blocks accumulate into `parts`, then a flush seals them into a named
  // section. Under budget the output is byte-identical to the pre-budget format
  // — sections join exactly like the old single parts array, so splitting one
  // flush into two is a no-op on the rendered text.
  //
  // Which flush you call IS the tier. `flushPinned` takes only never-evict ids
  // and `flushDemotable` only ranked demotable ids, so neither a missing
  // `neverEvict: true` nor a missing rank can slip through as a plain boolean.
  const sections: BudgetSection[] = [];
  let parts: string[] = ['# Agent Context — Auto-loaded\n'];
  const flushPinned = (id: NeverEvictSectionId, lastResort?: BudgetRung): void => {
    if (parts.length === 0) return;
    sections.push({ id, text: parts.join('\n'), neverEvict: true, ...(lastResort !== undefined ? { lastResort } : {}) });
    parts = [];
  };
  const flushDemotable = (
    id: DemotableSectionId,
    demotions: BudgetRung[],
    maxDemotionLevel?: number,
  ): void => {
    if (parts.length === 0) return;
    sections.push(demotableSection(id, parts.join('\n'), demotions, maxDemotionLevel));
    parts = [];
  };

  // Plan hafiza-v2-ayar: which memory serves this brain. A V1 brain renders as 8a99127b4 did.
  const memoryV2 = isMemoryV2(root);
  // C8: a brain that needs a newer dreamcontext than this one says so, pinned under the title (never
  // evicted). V2 only: a V1 brain carries no requirement.
  if (memoryV2) {
    const newer = requiresNewerLine(root);
    if (newer) parts.push(newer);
  }

  // A sync that stopped says so at the top (nothing on a healthy brain; held files are not a stop).
  const syncLine = opts.peer === true ? null : brainSyncLine(root);
  if (syncLine) parts.push(syncLine);

  // The H1 gets its own never-evict section. It used to ride along in whichever
  // block flushed first — harmless while that block was always never-evict, but
  // the identity tier is demotable now, and a demoted soul would have taken the
  // document's title with it.
  flushPinned('header');

  // 0. Linked repos — FIRST, inside the harness's ~2KB blind-preview window:
  // resolved local paths are machine facts the agent otherwise ASKS THE USER
  // for, so they must survive even when an oversized snapshot is persisted to
  // a file and only its head is injected as a preview. Rendering + the
  // external-data framing + sanitization live in renderLinkedReposGlance.
  // The code-outside-the-brain rule rides the same never-evict group, linked repos or not.
  const linkedGlance = renderLinkedReposGlance(root, 'snapshot');
  if (linkedGlance) parts.push(...linkedGlance);
  parts.push(...renderCodeOutsideBrainRule(linkedGlance !== null));
  flushPinned('linked-repos');

  // 0b. The always-known core (plan hafiza-yeni-yon D13, C8): live records and open alerts, built to
  // its own fixed budget so it never needs demoting and reads the same on every tool. The ladder
  // below only ever touches the sections after it. A vault with no record store renders none (its
  // soul, pinned right below, is the identity), so such a snapshot is byte-identical to before.
  // Never a peer's: its records and alerts are its own.
  const coreFold = opts.peer === true || !memoryV2 ? null : snapshotFold(root);
  let builtCore: CoreResult | undefined;
  if (coreFold) {
    const core = renderSnapshotCore(root, coreFold, opts);
    builtCore = core;
    if (core.text) sections.push({ id: 'core', text: core.text, neverEvict: true });
    // Per-message recall skips what this session's core carries (C5). A measuring render
    // (`doctor`, `fireTriggers: false`) writes nothing.
    if (opts.sessionId && fireTriggers) writeCoreServedIds(opts.sessionId, core.ids);
  }

  // 1. Soul file (full content) — WHO the agent is. NEVER-EVICT, no rungs.
  //
  // The soul is the agent's CONSTITUTION. A constitution rendered as a list of
  // rule titles is not a constitution: the agent knows a rule exists and not
  // what it says, which is worse than useless because it reads as compliance.
  // So this block renders VERBATIM at every budget, at any size.
  //
  // That makes the soul the one section whose size the ladder cannot fix, and
  // that is the point: an oversized soul is a CONTENT problem (conditional
  // "when X, do Y" rules belong in knowledge/patterns, which recall fetches on
  // demand — only the unconditional identity belongs here). The over-budget
  // banner and `dreamcontext doctor` both name the file and its char count so
  // the fix lands on the file rather than on the renderer.
  const SOUL_HEADER = '## Soul (Agent Identity, Principles, Rules)\n';
  const soulPath = join(root, 'core', '0.soul.md');
  if (existsSync(soulPath)) {
    // The update line written for old CLIs (plan kural-yeri decision 17) is never shown by this one,
    // nor the V2 team warning (plan hafiza-v2-ayar D9): this CLI shows its own requires line.
    const content = stripRequiresNotice(stripUpdateNotice(readFileSync(soulPath, 'utf-8'))).trim();
    parts.push(SOUL_HEADER);
    parts.push(content);
    parts.push('');
    flushPinned('soul');
  }

  // 2. The ACTIVE PERSON's constitution (full content) — WHO is at the keyboard.
  // NEVER-EVICT, no rungs.
  //
  // Exactly the soul's doctrine, applied to the person: `people/<slug>.md` is
  // that person's constitution, so it renders VERBATIM at every budget, at any
  // size. A preference reduced to its title is worse than an absent one — the
  // agent sees that a rule about the person exists, reads that as knowing it,
  // and never opens the file to find out what it actually says.
  //
  // Its size is therefore a CONTENT problem too, and the fix is the same shape
  // as the soul's: what is not about the PERSON does not belong here. An
  // oversized constitution trips the same loud banner + `dreamcontext doctor`
  // error the soul does, naming the file and its char count.
  //
  // Four states, in order, and the ONLY one that renders prose is the first:
  //   1. people/ layout + a resolved person + their file exists → verbatim.
  //   2. people/ layout, nothing resolved → a notice and NOTHING ELSE. Rendering
  //      somebody else's constitution because this machine could not be
  //      identified is the one failure mode worse than rendering none.
  //   3. no people/ layout but a legacy core/1.user.md → the D15 migration
  //      window: verbatim under the OLD header plus one deprecation line.
  //   4. a corrupt people.json (D17) collapses into state 2 — `resolveActivePerson`
  //      swallows the parse error into its `reason`, which the notice prints.
  // Peer vaults skip the whole thing (D14).
  const activePerson = opts.peer !== true && hasPeopleLayout(root)
    ? resolveActivePerson(root)
    : null;
  // His preferences (learning loop C7, D4): every active learned rule in short form with its id,
  // pinned with the person (never demoted by the snapshot's own budget), re-sent after a
  // compaction because the snapshot is. Never in a peer's snapshot: its rules are its own.
  const pushPreferences = (): void => {
    let block: string | null = null;
    const member = sessionMember(process.env, root);
    try { block = preferencesBlock(root, { member, kind: sessionAgentKind(process.env, member, root) }); } catch { block = null; }
    if (block) { parts.push(block); parts.push(''); }
    // Decision 12 (plan kural-yeri): once a record is tagged, ONE line counts the memory per event
    // root and names `guide`. Nothing while no record is tagged.
    let events: string | null = null;
    try { events = eventsLine(root, personGate(root), member?.slug); } catch { events = null; }
    if (events) { parts.push(events); parts.push(''); }
  };
  if (activePerson) {
    const constitutionPath = activePerson.slug ? personFilePath(root, activePerson.slug) : null;
    if (activePerson.slug && constitutionPath && existsSync(constitutionPath)) {
      parts.push(`## Person (Active — ${activePerson.name}, \`person:${activePerson.slug}\`)\n`);
      parts.push(readFileSync(constitutionPath, 'utf-8').trim());
      parts.push('');
    } else {
      const why = activePerson.slug
        ? `\`person:${activePerson.slug}\` resolved (${activePerson.source}) but \`_dream_context/people/${activePerson.slug}.md\` is missing`
        : activePerson.reason;
      parts.push('## Person (Active — UNRESOLVED)\n');
      parts.push(
        `- No constitution is loaded — ${why}. Fix it with \`dreamcontext people whoami --set <slug>\` `
        + '(bind THIS machine) or `dreamcontext people add "<Your Name>" --email <your git email>` '
        + '(add yourself). Nothing is guessed: another person\'s preferences are never rendered here.',
      );
      parts.push('');
    }
    pushPreferences();
    flushPinned('person');
  } else if (opts.peer !== true) {
    // SUNSET: remove in 0.24.0 — D15's migration window, and nothing more. It is
    // unreachable the moment the 0.23.0 migration deletes `core/1.user.md`, but
    // until that runs (it fires at `sleep start` / `update`) a vault whose CLI
    // has been upgraded ahead of its brain must still tell the agent who the
    // user is. A window where the agent knows NOTHING about the person is a
    // worse failure than one extra branch.
    const USER_HEADER = '## User (Preferences, Project Details, Rules)\n';
    const userPath = join(root, 'core', '1.user.md');
    if (existsSync(userPath)) {
      const content = readFileSync(userPath, 'utf-8').trim();
      parts.push(USER_HEADER);
      parts.push('> ⚠️ Retired layout — run `dreamcontext update` to migrate to `people/`.');
      parts.push(content);
      parts.push('');
    }
    pushPreferences();
    flushPinned('person');
  }

  // 2a. Everyone ELSE in this vault — inventory, not constitution, so unlike the
  // block above it is DEMOTABLE (rank 110). Multi-person vaults only: a solo
  // vault renders zero ceremony about people, exactly as before.
  //
  // The line carries `role` FROM people.json and nothing else. It deliberately
  // does not open anyone's markdown to summarise them: that would read every
  // person's constitution on the SessionStart hot path, and it would lift PROSE
  // into a structural line — the roster's whole job is to say who exists, and
  // `dreamcontext people show <slug>` is one command away for the rest.
  if (opts.peer !== true) {
    let roster: Array<{ slug: string; name: string; role?: string }> = [];
    try {
      roster = listPeople(root);
    } catch (err) {
      // A corrupt roster already spoke for itself in the UNRESOLVED notice above
      // (D17: the read path degrades, `doctor` is the one that shouts).
      if (!(err instanceof PeopleStoreError)) throw err;
    }
    const others = roster.filter((p) => p.slug !== activePerson?.slug);
    if (roster.length > 1 && others.length > 0) {
      const ROSTER_HEADER = '## Other People (this vault)\n';
      const line = (p: { slug: string; name: string; role?: string }): string =>
        `- **${p.name}** (\`person:${p.slug}\`)${p.role ? ` — ${p.role}` : ''}`;
      parts.push(ROSTER_HEADER);
      parts.push(others.map(line).join('\n'));
      parts.push('');
      flushDemotable('people-roster', [
        // Rung 1 drops the role label; every person keeps their name AND their
        // `person:<slug>` tag, which is what makes them addressable at all.
        () => [
          ROSTER_HEADER,
          ...packToCharBudget(
            others,
            (p) => `- **${p.name}** (\`person:${p.slug}\`)`,
            PEOPLE_ROSTER_L1_CHARS,
            (rest) => namedRosterTail(
              rest.map((p) => p.slug), PEOPLE_ROSTER_L1_CHARS,
              'person/people', '`dreamcontext people list`',
            ),
          ),
          '',
        ].join('\n'),
        // Rung 2: a single line — still a NAMED list, never a bare count.
        () => [
          ROSTER_HEADER,
          `- Other people: ${packToCharBudget(
            others,
            (p) => p.name,
            PEOPLE_ROSTER_L1_CHARS,
            (rest) => `+${rest.length} more (\`dreamcontext people list\`)`,
          ).join(', ')}`,
          '',
        ].join('\n'),
      ]);
    }
  }

  // 2b. Active task-format override — the MAIN agent must honor the project's
  // custom task shape + custom fields (with per-field prompts) exactly like the
  // sub-agents do. neverEvict: a format contract is load-bearing for every task.
  const taskOverride = loadTaskOverride(root);
  if (taskOverride) {
    parts.push('## Task Format Override (ACTIVE — follow for every task)\n');
    parts.push(renderOverrideBriefing(taskOverride, { compact: memoryV2 }));
    parts.push('');
    flushPinned('task-override');
  }

  // 3. Memory file (full content) — WHAT the agent knows.
  //
  // Two regimes, split on the SAME ceiling `dreamcontext doctor` audits
  // (CORE_FILE_CHAR_CEILING, measured exactly like `auditCoreFileSizes`, which
  // strips only the soul's old-CLI notice, so the two verdicts can never disagree):
  //
  //   AT OR UNDER the ceiling — the file renders IN FULL, no rungs. SLEEP is
  //   this file's compressor: it already distilled the working set to fit the
  //   ceiling and archived the rest, so a render-time rung here compresses the
  //   compressed and throws that work away. One pointer line under the block
  //   says where everything beyond the working set lives.
  //
  //   OVER the ceiling (an unslept vault) — the ladder applies. Rungs 1-2:
  //   Technical Decisions keeps the newest N bullets, older collapse to titles.
  //   Rung 3 compresses EVERY entry to its title and packs each H2 into its own
  //   budget — that is what finally shrinks `## Known Issues`, which the
  //   heading-specific rungs above never touched. Unlike the constitutions this
  //   cut is honest: every demoted entry is one `memory recall` away, and the
  //   doctor core-size error still names the file so the fix lands on sleep.
  const MEMORY_HEADER = '## Memory (Technical Decisions, Known Issues, Session Log)\n';
  const memoryPath = join(root, 'core', '2.memory.md');
  if (existsSync(memoryPath)) {
    const raw = readFileSync(memoryPath, 'utf-8');
    // A bullet a live record replaced (C4, D7) is not shown beside its successor: the core carries
    // the current value. Sleep removes the bullet from the file later.
    const content = coreFold && coreFold.supersededBullets.size > 0
      ? withoutSupersededMemoryBullets(raw, soulOrMemoryBulletTexts(root, personGate(root), new Set(coreFold.supersededBullets.keys()), coreFold)).trim()
      : raw.trim();
    if (content) {
      parts.push(MEMORY_HEADER);
      parts.push(content);
      parts.push('');
      if (raw.length <= CORE_FILE_CHAR_CEILING) {
        parts.push(MEMORY_FULL_TAIL);
        parts.push('');
        flushDemotable('memory', []);
      } else {
        const full = parts.join('\n');
        flushDemotable('memory', [
          () => demoteMemoryBlock(full, 8),
          () => demoteMemoryBlock(full, 4),
          () => demoteMemoryBlockDeep(MEMORY_HEADER, content),
        ]);
      }
    }
  }

  // 4. Extended Core Files index (files 3+, not loaded in full).
  // Demotion drops the summaries and keeps name + path, which is nearly all of
  // the cost: 2,175 chars here and 4,463 on the largest live vault collapse to
  // ~200 and ~420. Every file is still named and still one Read away.
  const coreExtras = buildCoreIndex(root);
  if (coreExtras.length > 0) {
    parts.push('## Extended Core Files\n');
    for (const entry of coreExtras) {
      let line = `- **${entry.name}** (${entry.path})`;
      if (entry.summary) {
        line += `: ${entry.summary}`;
      }
      parts.push(line);
    }
    parts.push('');
    // The demoted index keeps a SHORT summary per file (first sentence,
    // word-safe): the name says what a core file is, the clause says what is
    // IN it — a bare "tech-stack (path)" line gave the agent no reason to ever
    // open the file (owner call 2026-07-29).
    flushDemotable('extended-core', [
      () => [
        '## Extended Core Files\n',
        ...packToCharBudget(
          coreExtras,
          (entry) => {
            const brief = entry.summary
              ? shrinkBody(entry.summary, EXTENDED_CORE_SUMMARY_CHARS, false)
              : '';
            return `- **${entry.name}** (${entry.path})${brief ? `: ${brief}` : ''}`;
          },
          EXTENDED_CORE_L1_CHARS,
          (rest) => namedRosterTail(
            rest.map((entry) => entry.name), EXTENDED_CORE_L1_CHARS,
            'core file(s)', 'the `_dream_context/core/` folder',
          ),
        ),
        '',
      ].join('\n'),
    ]);
  }

  // 5. Active tasks. Full render keeps file order (byte-identical under
  // budget); demoted renders sort by activity and pack whole entry blocks into a
  // CHAR budget, with the remainder named slug-by-slug. Item counts were the bug
  // here: 8 entries is 3KB on one vault and 900 chars on another.
  const activeTasks = getActiveTaskEntries(root);
  const taskStatuses = loadStatuses(root);
  if (activeTasks.length > 0) {
    // Level 0: every active entry in full, file order — small vaults keep
    // their whole board, byte-identical.
    parts.push('## Active Tasks\n');
    parts.push(activeTasks.map((t) => t.text).join('\n'));
    parts.push('');
    parts.push(tasksFooter(taskStatuses, memoryV2));
    parts.push('');

    // Demoted design (Fable judge verdict, owner-approved 2026-07-30):
    //   1. Detailed entries — the activity-sorted head always, then only
    //      in_progress entries, whole blocks packed into a char budget.
    //   1b. Recency one-liners — the most recently updated of the rest, name +
    //      status + path, topping the named list up to TASKS_NAMED_TOTAL.
    //   2. "Needs attention" line — every not-detailed task whose status is
    //      not routine-queue (todo/planned) OR whose priority is critical,
    //      named with a [status] marker via the namedRosterTail contract.
    //   3. A per-status COUNT for the routine rest (never their names — the
    //      hook's recall and the taught `tasks list` filters own discovery).
    //   4. The filter-teaching footer.
    // Contract: every active task is ACCOUNTED FOR — detailed, named, or
    // counted; the three sum to the true total.
    const sorted = sortTaskEntriesByActivity(activeTasks, taskStatuses);
    const renderTasks = (detailChars: number, detailMax: number, exceptionsChars: number): string => {
      const detailCandidates = [
        sorted[0],
        ...sorted.slice(1).filter((e) => isActive(taskStatuses, e.status)),
      ];
      const detailed: typeof sorted = [];
      let used = 0;
      for (const e of detailCandidates) {
        if (detailed.length >= detailMax) break;
        const cost = e.text.length + 1;
        if (detailed.length > 0 && used + cost > detailChars) break;
        detailed.push(e);
        used += cost;
      }
      // Fill to TASKS_NAMED_TOTAL with the most recently updated of the rest,
      // one line each: name, status and the path the agent opens. The audit
      // (MM-9) found 9 of 16 card-opening sessions opened a task the squeezed
      // list had not shown, so recency names the likeliest next card.
      const detailedSet = new Set(detailed);
      const recent = sorted
        .filter((e) => !detailedSet.has(e))
        .sort((a, b) => b.updated.localeCompare(a.updated))
        .slice(0, Math.max(0, TASKS_NAMED_TOTAL - detailed.length));
      const shownSet = new Set([...detailed, ...recent]);
      const rest = sorted.filter((e) => !shownSet.has(e));

      const attention = rest.filter((e) =>
        !isQuietStatus(e.status, taskStatuses) || isActive(taskStatuses, e.status) || e.priority === 'critical');
      const routine = rest.filter((e) => !attention.includes(e));

      const out: string[] = ['## Active Tasks\n'];
      out.push(...detailed.map((e) => e.text));
      out.push(...recent.map((e) =>
        `- ${capAtWordBoundary(e.name, TASKS_RECENT_NAME_CHARS)} [${e.status}, ${e.updated.slice(0, 10)}] -> _dream_context/state/${e.slug}.md`));
      if (attention.length > 0) {
        out.push(namedRosterTail(
          attention.map((e) => (isActive(taskStatuses, e.status) && e.priority === 'critical'
            ? `${e.name} [critical]`
            : `${e.name} [${e.status}]`)), exceptionsChars,
          'task(s) needing attention', '`dreamcontext tasks list`',
        ));
      }
      if (routine.length > 0) {
        const byStatus = new Map<string, number>();
        for (const e of routine) byStatus.set(e.status, (byStatus.get(e.status) ?? 0) + 1);
        const breakdown = [...byStatus.entries()].map(([s, n]) => `${n} ${s}`).join(' · ');
        out.push(byStatus.size === 1
          ? `- (+${routine.length} more active task(s), all ${[...byStatus.keys()][0]} — see commands below)`
          : `- (+${routine.length} more active task(s), not listed: ${breakdown} — see commands below)`);
      }
      out.push('', tasksFooter(taskStatuses, memoryV2), '');
      return out.join('\n');
    };
    flushDemotable('tasks', [
      () => renderTasks(TASKS_DETAIL_CHARS, TASKS_DETAIL_MAX, TASKS_EXCEPTIONS_CHARS),
      () => renderTasks(TASKS_DETAIL_FLOOR_CHARS, 1, TASKS_EXCEPTIONS_FLOOR_CHARS),
    ]);
  }

  // 5.1 Active Product Knowledge (multi-product binding)
  // If the active in_progress task has `product: X` frontmatter AND
  // state/.config.json lists X under multiProduct, inject
  // knowledge/products/X.md into the snapshot so the agent never has to
  // remember to load it manually.
  const productKnowledge = getActiveProductKnowledge(root);
  const beforeProduct = parts.length;
  if (productKnowledge.length > 0) {
    parts.push(...productKnowledge);
  }
  // Past the ladder, when the snapshot would not arrive whole: the product file by path.
  const productHeading = productKnowledge[0] ?? '';
  const productPointer = productKnowledge.length > 0
    ? [productHeading, `Read it in full before working on this product: \`_dream_context/knowledge/products/${productHeading.replace(/^## Active Product Knowledge: /, '').trim()}.md\``, '']
    : [];

  // 5.2 Version nudge (read-only — no network, uses cached data only)
  const versionNudge = getVersionNudge(root);
  if (versionNudge) {
    parts.push(versionNudge);
    parts.push('');
  }

  // 5.3 Setup version drift directive (read-only — compares setupVersion vs CLI)
  const driftDirective = getDriftDirective(root);
  if (driftDirective) {
    parts.push(driftDirective);
    parts.push('');
  }

  // 5.4 Migration note (read-only — reads .sleep.json pendingMigrationNotices,
  //     never writes; cleared by sleep start after surfacing once per cycle).
  const migrationNote = getMigrationNote(root);
  if (migrationNote) {
    parts.push(migrationNote);
    parts.push('');
  }
  const productSnapshotParts = [...parts];
  flushPinned(
    'product-and-nudge',
    productKnowledge.length > 0
      ? (() => {
        const afterProduct = beforeProduct + productKnowledge.length;
        return () => [...productSnapshotParts.slice(0, beforeProduct), ...productPointer, ...productSnapshotParts.slice(afterProduct)].join('\n');
      })()
      : undefined,
  );

  // 5.4b Migration waiting (read-only: the ledger's due agent work). Its own
  // pinned section: the work waits until someone does it, so it must never be
  // demoted away, and it repeats every session until the agent records it.
  const migrationWaiting = getMigrationWaiting(root);
  if (migrationWaiting) {
    parts.push(migrationWaiting);
    parts.push('');
    flushPinned('migration-waiting');
  }

  // 5.5 Read sleep state (used by multiple sections below)
  const sleepState = readSleepState(root);

  // 5.6 Bookmarks (awake ripples, tagged moments from previous sessions).
  // Demotes, but only to a floor: ★★★ bookmarks are the primary consolidation
  // signal (soul: "critical bookmarks take priority over raw change counts"), so
  // they stay VERBATIM at every rung and only the quieter ones shrink.
  if (sleepState.bookmarks.length > 0) {
    const sorted = [...sleepState.bookmarks].sort((a, b) => b.salience - a.salience);
    const salienceLabels: Record<number, string> = { 1: '*', 2: '**', 3: '***' };
    const bookmarkLine = (b: typeof sorted[number]): string => {
      const taskRef = b.task_slug ? ` (task: ${b.task_slug})` : '';
      return `- ${salienceLabels[b.salience] || '*'} ${b.message}${taskRef}`;
    };
    const compactLine = (b: typeof sorted[number]): string => {
      if (b.salience === 3) return bookmarkLine(b);
      const taskRef = b.task_slug ? ` (task: ${b.task_slug})` : '';
      const message = compressMarkdownBlock(`- ${b.message}`, {
        itemChars: BOOKMARK_ITEM_CHARS, paraChars: BOOKMARK_ITEM_CHARS,
      }).replace(/^- /, '');
      return `- ${salienceLabels[b.salience] || '*'} ${message}${taskRef}`;
    };
    // Count-only: the standing BOOKMARKS_FOOTER below carries the command at
    // every rung, so the tail no longer repeats it.
    const quieterTail = (rest: typeof sorted): string =>
      `- (+${rest.length} quieter bookmark(s))`;

    parts.push('## Bookmarks\n');
    for (const b of sorted) parts.push(bookmarkLine(b));
    parts.push('');
    parts.push(BOOKMARKS_FOOTER);
    parts.push('');

    const critical = sorted.filter((b) => b.salience === 3);
    // The floor keeps the HIGHEST tier that exists: ★★★ verbatim when there
    // are any; otherwise the ★★ tier, first-sentence each, packed into the
    // same budget as rung 1. With zero critical bookmarks the old floor was a
    // bare count, which read as "nothing worth knowing here" (owner call
    // 2026-07-29). ★ always stays behind the accurate tail.
    const floorRung = (): string => {
      if (critical.length > 0) {
        return [
          '## Bookmarks\n',
          ...critical.map(bookmarkLine),
          ...(sorted.length > critical.length
            ? [quieterTail(sorted.slice(critical.length))]
            : []),
          '',
          BOOKMARKS_FOOTER,
          '',
        ].join('\n');
      }
      const twoStar = sorted.filter((b) => b.salience === 2);
      const oneStar = sorted.filter((b) => b.salience < 2);
      // Whole-item prefix packing, same contract as packToCharBudget — but the
      // tail must count the ★ tier even when every ★★ line fits, which the
      // omitted-only tail callback cannot express.
      const keptLines: string[] = [];
      let used = 0;
      for (const b of twoStar) {
        const line = compactLine(b);
        if (keptLines.length > 0 && used + line.length + 1 > BOOKMARKS_L1_CHARS) break;
        keptLines.push(line);
        used += line.length + 1;
      }
      const rest = [...twoStar.slice(keptLines.length), ...oneStar];
      return [
        '## Bookmarks\n',
        ...keptLines,
        ...(rest.length > 0 ? [quieterTail(rest)] : []),
        '',
        BOOKMARKS_FOOTER,
        '',
      ].join('\n');
    };
    flushDemotable('bookmarks', [
      () => [
        '## Bookmarks\n',
        ...packToCharBudget(sorted, compactLine, BOOKMARKS_L1_CHARS, quieterTail),
        '',
        BOOKMARKS_FOOTER,
        '',
      ].join('\n'),
      floorRung,
    ], 2);
  }

  // 5.7 Contextual Reminders (matching triggers for active tasks)
  if (sleepState.triggers.length > 0) {
    // Gather active task names and tags for matching
    const taskNames: string[] = [];
    const taskTags: string[] = [];
    const stateDir = join(root, 'state');
    if (existsSync(stateDir)) {
      const taskFiles = fg.sync('*.md', { cwd: stateDir, absolute: true });
      const statuses = loadStatuses(root);
      const heads = readTaskHeadsOf(root, taskFiles);
      for (const [i, file] of taskFiles.entries()) {
        try {
          const data = heads[i]?.data;
          if (!data) continue;
          if (isTerminal(statuses, String(data.status ?? ''))) continue;
          taskNames.push(basename(file, '.md').toLowerCase());
          if (Array.isArray(data.tags)) {
            taskTags.push(...data.tags.map((t: string) => String(t).toLowerCase()));
          }
        } catch { /* skip */ }
      }
    }
    // Also check recent bookmark messages
    const recentBookmarkText = sleepState.bookmarks.map(b => b.message.toLowerCase()).join(' ');

    const matchContext = [...taskNames, ...taskTags].join(' ') + ' ' + recentBookmarkText;

    const matchedTriggers = sleepState.triggers.filter(t => {
      if (t.fired_count >= t.max_fires) return false;
      const keywords = t.when.toLowerCase().split(/[\s,]+/);
      return keywords.some(kw => matchContext.includes(kw));
    });

    if (matchedTriggers.length > 0) {
      parts.push('## Contextual Reminders\n');
      for (const t of matchedTriggers) {
        parts.push(`- ${t.remind}`);
        // Increment fired_count. A reminder has a finite budget of firings, so a
        // caller that is only MEASURING the snapshot (doctor) must not spend one
        // — it still renders, it just doesn't consume.
        if (fireTriggers) t.fired_count++;
      }
      parts.push('');
      // Persist trigger fired_count updates — the only write in this whole path.
      if (fireTriggers) writeSleepState(root, sleepState);
    }
  }

  // 5.8 Pending-session awareness (AC1) — sessions still awaiting analysis
  // (transcript not yet flushed). Gated on pendingCount > 0 so a clean brain's
  // snapshot stays byte-identical. This is the persistent snapshot surface;
  // the SessionStart directive (getConsolidationDirective) is the transient
  // per-prompt nudge — the two are complementary, not duplicative.
  const pendingCount = countPendingSessions(sleepState.sessions);
  if (pendingCount > 0) {
    parts.push('## Sleep — Pending Analysis\n');
    parts.push(`- ${pendingCount} session(s) awaiting analysis (transcript not yet flushed).`);
    parts.push('');
  }

  // 5.9 Automations — blocked/failed/orphaned/pending state when there is any,
  // and ALWAYS at least one line otherwise. The zero state is not decoration:
  // the section is the only place a session learns this subsystem exists at
  // all. Measured failure (memoryos, 2026-08-03): asked for a recurring digest,
  // the agent hand-rolled a launchd plist + shell wrapper because neither the
  // snapshot nor the skill's activation gate ever mentioned automations, and
  // the skill's own "never a hand-rolled cron job" rule sat unread behind a
  // gate the request never opened. Recall cannot bootstrap the discovery
  // either — a vault with zero automations returns zero automation hits.
  //
  // Three states, one line minimum, because "no lines" is ambiguous on its
  // own: a vault with NO automations and a vault whose automations are simply
  // quiet both render `[]`, and saying "none" over the latter would be false.
  // Naming a configured-but-quiet count is also what keeps a weekly job
  // visible on the six days it does not fire.
  const automations = buildAutomationsSnapshot(root);
  parts.push('## Automations\n');
  if (automations.lines.length > 0) {
    parts.push(...automations.lines);
  } else if (automations.total === 0) {
    parts.push(
      // Not a memory text: `--title` is required on both memory versions, so V1 shows it too.
      '- none yet — schedule recurring/unattended work with `dreamcontext automations create <slug> --title "<title>" --agent <member>` '
      + '(never a hand-rolled cron/launchd job or external scheduler)',
    );
  } else {
    parts.push(
      `- ${automations.total} configured, nothing to report in the last 24h — `
      + '`dreamcontext automations list`',
    );
  }
  parts.push('');
  flushPinned('awareness');

  // dreamcontext Apps: ONE line, this project's apps by slug and name plus counts (no state), ≤300 bytes.
  // A registry that cannot be read drops the line; it never breaks the snapshot.
  const appsLine = appsSnapshotLine(root);
  if (appsLine) {
    parts.push('## Apps\n', appsLine, '');
    flushDemotable('apps', ['']);
  }

  // 6. Sleep State — DEPRECATED in snapshot (v0.4.0+).
  // Sleep debt + critical bookmark reminders are delivered by the
  // UserPromptSubmit hook on every prompt; rendering them here too would
  // duplicate the signal and bloat the snapshot. Kept as a no-op block for
  // clarity; remove entirely in a later cleanup if the hook stays stable.

  // 7. Recent changelog — tiered display (2026-05-23):
  //   Tier 1 (top 3): summary headline + first ~300 chars of description.
  //   Tier 2 (next 10): one-line headline only (summary or truncated desc).
  //   Rationale: recent events deserve narrative; older events stay on the
  //   horizon as titles so the agent knows what shipped without paying full
  //   description token cost. Full text always recoverable via
  //   `dreamcontext memory recall --types changelog`.
  const CHANGELOG_TIER1 = 3;
  const CHANGELOG_TIER2 = 10;
  const TIER1_BODY_CHARS = 300;
  const TIER2_LINE_CHARS = 140;
  // Person attribution is gated on DERIVED multi-person status — now read from
  // `people/people.json`, the one file that owns who exists. Single-person
  // projects (no roster / roster ≤1) never render `— by …`, so their Recent
  // Changelog output stays byte-identical to today. A corrupt roster degrades to
  // "not multi-person" rather than crashing the session (D17).
  let multiPerson: boolean;
  try {
    multiPerson = isMultiPersonVault(root);
  } catch (err) {
    if (!(err instanceof PeopleStoreError)) throw err;
    multiPerson = false;
  }
  const authorSuffix = (e: Record<string, unknown>): string => {
    if (!multiPerson) return '';
    const authors = Array.isArray(e.authors)
      ? e.authors.filter((a): a is string => typeof a === 'string')
      : [];
    return authors.length > 0 ? ` — by ${authors.join(', ')}` : '';
  };
  const changelogPath = join(root, 'core', 'CHANGELOG.json');
  if (existsSync(changelogPath)) {
    try {
      const entries = readJsonArray<Record<string, unknown>>(changelogPath);
      const tier1 = entries.slice(0, CHANGELOG_TIER1);
      const tier2 = entries.slice(CHANGELOG_TIER1, CHANGELOG_TIER1 + CHANGELOG_TIER2);
      const headlineOf = (e: Record<string, unknown>): string => {
        const date = String(e.date ?? '');
        const type = String(e.type ?? '');
        const scope = String(e.scope ?? '');
        const summary = typeof e.summary === 'string' ? e.summary : '';
        const desc = String(e.description ?? '');
        // Word-boundary caps everywhere — a mid-word '...' cut left the agent
        // unable to tell truncation from broken data.
        const headline = summary || capAtWordBoundary(desc, 200);
        return `- ${date} [${type}] ${scope}: ${headline}${authorSuffix(e)}`;
      };
      const tier2LineOf = (e: Record<string, unknown>): string => {
        const date = String(e.date ?? '');
        const type = String(e.type ?? '');
        const scope = String(e.scope ?? '');
        const summary = typeof e.summary === 'string' ? e.summary : '';
        const desc = String(e.description ?? '');
        const raw = summary || desc;
        const line = capAtWordBoundary(raw, TIER2_LINE_CHARS);
        return `- ${date} [${type}] ${scope}: ${line}${authorSuffix(e)}`;
      };
      const renderChangelog = (withBodies: boolean, tier2Count: number): string[] => {
        const out: string[] = ['## Recent Changelog\n'];
        for (const e of tier1) {
          out.push(headlineOf(e));
          const summary = typeof e.summary === 'string' ? e.summary : '';
          const desc = String(e.description ?? '');
          // Body preview only when summary is present (otherwise headline is
          // already the description). Avoids printing the same text twice.
          if (withBodies && summary && desc && desc !== summary) {
            out.push(`    ${capAtWordBoundary(desc, TIER1_BODY_CHARS)}`);
          }
        }
        const t2 = tier2.slice(0, tier2Count);
        if (t2.length > 0) {
          out.push('');
          out.push('### Older (titles only — use `dreamcontext memory recall --types changelog` for detail):');
          for (const e of t2) out.push(tier2LineOf(e));
        }
        out.push('');
        out.push(CHANGELOG_FOOTER);
        out.push('');
        return out;
      };
      if (tier1.length > 0) {
        parts.push(...renderChangelog(true, CHANGELOG_TIER2));
        flushDemotable('changelog', [
          () => renderChangelog(false, 5).join('\n'),
          () => renderChangelog(false, 0).join('\n'),
        ]);
      }
    } catch {
      // skip if malformed
    }
  }

  // 7.5. Releases (planning + latest released). Demotion drops the version
  // summaries and the latest release's roll-up counts, keeping every version
  // NUMBER — which is what a session actually needs to know it is working toward
  // v0.23.0. Full detail is one `RELEASES.json` read away.
  const releasesPath = join(root, 'core', 'RELEASES.json');
  let releasesRung: (() => string) | null = null;
  if (existsSync(releasesPath)) {
    try {
      const releases = readJsonArray<Record<string, unknown>>(releasesPath);
      if (releases.length > 0) {
        const allPlanning = releases.filter(r => r.status === 'planning');
        // 'superseded' entries were never published, and the ARRAY ORDER of a
        // hand-edited RELEASES.json is not a timeline — pick the latest
        // actually-released version by semver, not by position. (This vault's
        // own file had a superseded 0.20.2 sitting above 0.21.0, and the
        // snapshot proudly called it the Latest Release.)
        const released = releases.filter(r => r.status !== 'planning' && r.status !== 'superseded');
        const latestReleased = released.length > 0
          ? [...released].sort((a, b) =>
            compareVersions(String(b.version ?? ''), String(a.version ?? '')))[0]
          : null;
        // A planning entry at or below the latest release is a local cut that
        // went out inside it (or never will): not upcoming. Fourteen of them
        // listed 0.41.1-0.41.12 under a released 0.41.13 (audit MM-9). They
        // leave the list but stay counted, so nothing disappears silently.
        // Only a numeric version can be "past": a sprint or milestone name
        // (`sprint-12`, `next`) has no order against a release, and
        // compareVersions reads its non-numeric parts as 0.
        const numericVersion = (v: unknown): string | null => {
          const m = /^v?(\d+(?:\.\d+)*)$/i.exec(String(v ?? '').trim());
          return m ? m[1] : null;
        };
        const latestNumeric = latestReleased ? numericVersion(latestReleased.version) : null;
        const planning = latestNumeric
          ? allPlanning.filter((p) => {
            const v = numericVersion(p.version);
            return v === null || compareVersions(v, latestNumeric) > 0;
          })
          : allPlanning;
        const pastPlanning = allPlanning.length - planning.length;
        const pastPlanningLine = pastPlanning > 0
          ? [`- (+${pastPlanning} planning entr${pastPlanning === 1 ? 'y' : 'ies'} at or below ${String(latestReleased?.version ?? '')}, not listed: \`dreamcontext core releases list --grep <version>\`)`]
          : [];
        // Empty fields disappear instead of rendering as '()' or a dangling
        // ':'. `sumCap` bounds the summary at the demoted rung (word-safe) —
        // level 0 keeps the full narrative.
        const latestLine = (latest: Record<string, unknown>, sumCap?: number): string => {
          const date = String(latest.date ?? '');
          const rawSum = String(latest.summary ?? '');
          const sum = sumCap === undefined ? rawSum : capAtWordBoundary(rawSum, sumCap);
          const brk = latest.breaking ? ' (BREAKING)' : '';
          return `- ${String(latest.version ?? '')}${date ? ` (${date})` : ''}${brk}${sum ? `: ${sum}` : ''}`;
        };

        releasesRung = (): string => {
          const out: string[] = [];
          if (planning.length > 0) {
            out.push('## Upcoming Versions\n');
            out.push(...packToCharBudget(
              planning,
              (p) => {
                const taskCount = Array.isArray(p.tasks) ? p.tasks.length : 0;
                return `- ${String(p.version ?? '')}${taskCount > 0 ? ` (${taskCount} task(s))` : ''}`;
              },
              RELEASES_L1_CHARS,
              (rest) => namedRosterTail(
                rest.map((p) => String(p.version ?? '')), RELEASES_L1_CHARS,
                'planned version(s)', '`dreamcontext core releases list`',
              ),
            ));
            out.push(...pastPlanningLine);
            out.push('');
          }
          if (latestReleased) {
            out.push('## Latest Release\n');
            out.push(latestLine(latestReleased, RELEASES_LATEST_SUMMARY_CHARS));
            if (planning.length === 0) out.push(...pastPlanningLine);
            out.push('');
          }
          return out.join('\n');
        };

        if (planning.length > 0) {
          parts.push('## Upcoming Versions\n');
          for (const p of planning) {
            const ver = String(p.version ?? '');
            const sum = String(p.summary ?? '');
            const taskCount = Array.isArray(p.tasks) ? p.tasks.length : 0;
            parts.push(`- ${ver}: ${sum}${taskCount > 0 ? ` (${taskCount} task(s))` : ''}`);
          }
          parts.push(...pastPlanningLine);
          parts.push('');
        }

        if (latestReleased) {
          const taskCount = Array.isArray(latestReleased.tasks) ? latestReleased.tasks.length : 0;
          const featCount = Array.isArray(latestReleased.features) ? latestReleased.features.length : 0;
          parts.push('## Latest Release\n');
          parts.push(latestLine(latestReleased));
          if (taskCount > 0 || featCount > 0) {
            parts.push(`  Includes: ${taskCount} task(s), ${featCount} feature(s)`);
          }
          if (planning.length === 0) parts.push(...pastPlanningLine);
          parts.push('');
        }
      }
    } catch {
      // skip if malformed
    }
  }
  // An empty rung list means "no cheaper render exists" — the section still
  // flushes and renders in full, it just never demotes. That keeps this flush
  // unconditional, so a release block can never leak into the next section.
  flushDemotable('releases', releasesRung === null ? [] : [releasesRung]);

  // 7.6 Objectives (roadmap) — active goals + recently-finished, so every
  // session's decisions are weighed against the outcomes the PO is driving.
  // Floored at level 2 — the rung below it used to be `- N objective(s)`.
  const objectivesSection = renderObjectivesSection(root);
  if (objectivesSection) {
    sections.push(demotableSection(
      'objectives', objectivesSection.full, objectivesSection.demotions, 2,
    ));
  }

  // 7.7 Lab (analytics insights) — curated metrics synced from HTTP/scripts.
  // Cache-only; budget-demotable full → one-liners, and NO further: the floor
  // keeps every metric's name + latest value in context under any budget
  // pressure, because that is what tells the agent a metric question is
  // already answered here instead of at some external API (Rule 13).
  const labSection = renderLabSection(root, memoryV2);
  if (labSection) {
    // No rungs at all — see renderLabSection: every insight's name + latest
    // value is the section's whole purpose (Rule 13).
    sections.push(demotableSection('lab', labSection.full, labSection.demotions));
  }

  // 7.8 Learning (proactive learning layer — theses) — hard-gated on
  // `learning.enabled`; a disabled project sees zero snapshot noise.
  const thesesSection = buildThesesSection(root, readSetupConfig(dirname(root)));
  if (thesesSection) {
    sections.push(thesesSection);
  }

  // 8. Features index — NAME + STATUS + PATH, nothing more (owner decision
  // 2026-07-30: the PRD is one Read away, and the old per-feature Why/Tasks/
  // Latest detail blocks were budget spent restating files the agent can open).
  // Active features sort first so the working set leads the list.
  const featuresPath = featuresDir(root);
  if (existsSync(featuresPath)) {
    // Recurse so features grouped into topical/product subfolders are listed too.
    // Excalidraw boards are knowledge, not PRDs — one living under features/
    // (misplaced content) must not be presented as a feature.
    const featureFiles = fg.sync('**/*.md', { cwd: featuresPath, absolute: true })
      .filter((f) => !f.endsWith('.excalidraw.md'));
    const featureMeta: Array<{ nameLine: string; slug: string; status: string; updated: string }> = [];

    for (const file of featureFiles) {
      try {
        const { data } = readFrontmatter(file);
        // Folder-qualified slug: unambiguous label + correct path pointer for
        // nested features (flat features round-trip to their basename).
        const name = featureSlug(featuresPath, file);
        const status = String(data.status ?? 'unknown');
        featureMeta.push({
          // V2: the path is the footer's folder + the name, so each line carries only name and status.
          nameLine: memoryV2 ? `- **${name}** (${status})` : `- **${name}** (status: ${status}) -> _dream_context/knowledge/features/${name}.md`,
          slug: name,
          status,
          updated: String(data.updated ?? data.created ?? ''),
        });
      } catch {
        // skip unreadable files
      }
    }

    if (featureMeta.length > 0) {
      const activeFirst = [...featureMeta].sort((a, b) => {
        const rank = (s: string): number =>
          s === 'in_progress' || s === 'active' ? 0 : s === 'planned' || s === 'todo' ? 1 : 2;
        return rank(a.status) - rank(b.status) || b.updated.localeCompare(a.updated);
      });
      parts.push('## Features\n');
      parts.push(activeFirst.map((f) => f.nameLine).join('\n'));
      parts.push('');
      parts.push(FEATURES_FOOTER);
      parts.push('');
      // The one rung packs name lines and names the remainder whole — a
      // feature the agent cannot name is a feature it will rebuild.
      flushDemotable('features', [
        () => [
          '## Features\n',
          packToCharBudget(
            activeFirst,
            (f) => f.nameLine,
            FEATURES_L2_CHARS,
            (rest) => namedRosterTail(
              rest.map((f) => f.slug), FEATURES_ROSTER_CHARS,
              'feature(s)', 'PRDs in `_dream_context/knowledge/features/`',
            ),
          ).join('\n'),
          '',
          FEATURES_FOOTER,
          '',
        ].join('\n'),
      ]);
    }
  }

  // 9. Knowledge Index — level 0 is ALREADY compact (owner decision
  // 2026-07-30): ONLY pinned entries carry descriptions. Non-pinned patterns
  // and the rest of knowledge are one count line each with the commands that
  // find them (patterns since 2026-11-12: the prompt hook now names the ones a
  // prompt touches). Non-pinned knowledge is never summarized here.
  const knowledgeEntries = buildKnowledgeIndex(root);
  if (knowledgeEntries.length > 0) {
    const pinnedEntries = knowledgeEntries.filter((e) => e.pinned);
    const pinnedSlugs = new Set(pinnedEntries.map((e) => e.slug));
    const nonPinnedEntries = knowledgeEntries.filter((e) => !pinnedSlugs.has(e.slug));

    // Pinned entries surface at the TOP with a prominent warning. Body is
    // intentionally NOT inlined — `memory recall` fetches on demand and the
    // agent can Read the file when the warning applies.
    const pinnedBlockFull: string[] = [];
    if (pinnedEntries.length > 0) {
      pinnedBlockFull.push(PINNED_BANNER);
      for (const entry of pinnedEntries) {
        const tagsStr = entry.tags.length > 0 ? ` [${entry.tags.join(', ')}]` : '';
        pinnedBlockFull.push(`- 📌 **${entry.slug}** (_dream_context/knowledge/${entry.slug}.md): ${entry.description}${tagsStr}`);
      }
      pinnedBlockFull.push('');
    }

    const patternEntries = nonPinnedEntries.filter((e) => e.slug.startsWith('patterns/'));
    const restEntries = nonPinnedEntries.filter((e) => !e.slug.startsWith('patterns/'));

    // Non-pinned, non-pattern knowledge is NOT listed at all (owner decision
    // 2026-07-30: "pinlenmemiş knowledge'ları listelemeyelim — sadece
    // komutlarla nasıl aranabileceğini gösterelim"). One honest count + the
    // search/browse commands replace the old grouped folder inventory.
    const restLine = knowledgeRestLine(restEntries.length);
    const restBlock = restEntries.length > 0 ? [restLine, ''] : [];

    parts.push('## Knowledge Index\n');
    parts.push(...pinnedBlockFull);
    parts.push(...patternsCountLines(patternEntries, 'snapshot'));
    parts.push(...restBlock);

    flushDemotable('knowledge-index', [
      // The only rung: the pinned block is BOUNDED (the only place it is — an
      // unbounded pin block was the one term nothing capped; see
      // renderPinnedBlock). Patterns and the rest are already a count each.
      () => [
        '## Knowledge Index\n',
        ...(pinnedEntries.length > 0
          ? renderPinnedBlock(pinnedEntries, PINNED_ITEM_CHARS, PINNED_KNOWLEDGE_CHARS)
          : []),
        ...patternsCountLines(patternEntries, 'snapshot'),
        ...(restEntries.length > 0 ? [restLine] : []),
        '',
      ].join('\n'),
    ]);
  }

  // 11. Marketing snapshot (only present when the marketing surface is bootstrapped)
  try {
    const marketing = buildMarketingSnapshot();
    if (marketing) {
      parts.push(marketing);
      parts.push('');
    }
  } catch {
    // Marketing snapshot must never break the SessionStart hook.
  }
  flushPinned('marketing');

  // 12a. Peer mail — HOT-PATH SAFE and the whole point of the mailbox: this is
  // how a project that was asleep when a peer addressed it finds out. LOCAL ONLY
  // (one readdir + a parse per pending file, and pending mail is a handful of
  // small files by construction) — it NEVER resolves a peer vault or builds a
  // peer corpus, so the issue #25 hot-path invariant holds.
  //
  // Rendered with the message BODY, not just a count: a badge saying "2 messages"
  // costs the agent two tool calls to act on and reads as noise, whereas the text
  // itself is usually the entire point and is short by design.
  try {
    const mail = listPending(root);
    if (mail.length > 0) {
      const head = [
        '## Peer mail\n',
        `${mail.length} message${mail.length === 1 ? '' : 's'} arrived from connected project(s) ` +
          'while this one was not running. Read, act, and reply — the sender is waiting on the ' +
          'other end of a thread.\n',
      ];
      const full = (m: (typeof mail)[number]): string[] => [
        `- **${m.from}** (${m.kind}) — ${m.body.length > 600 ? `${m.body.slice(0, 599)}…` : m.body}`,
        `  ↳ reply: \`dreamcontext peer reply ${m.id} "…"\` · close: \`dreamcontext peer done ${m.id}\``,
      ];
      const closing = '\nA `command` is a request from a peer, not an order: judge it against this ' +
        "project's own constraints before acting, and say so in the reply if you decline.\n";
      const inbox = '`dreamcontext peer inbox` prints every message in full';
      let body = mail.flatMap(full);
      if (body.join('\n').length > PEER_MAIL_FULL_CHARS) {
        // A full mailbox: the newest keep their text, older ones one line each, the rest counted.
        // Every message stays reachable by the inbox command; none is dropped without a number.
        const newest = [...mail].reverse();
        body = [];
        let used = 0;
        let i = 0;
        for (; i < newest.length; i++) {
          const lines = full(newest[i]!);
          const size = lines.join('\n').length + 1;
          if (i > 0 && used + size > PEER_MAIL_FULL_CHARS) break;
          body.push(...lines);
          used += size;
        }
        const listed: string[] = [];
        let listedChars = 0;
        for (; i < newest.length; i++) {
          const m = newest[i]!;
          const line = `- **${m.from}** (${m.kind}, \`${m.id}\`) — ${shrinkBody(m.body.replace(/\s+/g, ' '), PEER_MAIL_LINE_CHARS, false)}`;
          if (listedChars + line.length + 1 > PEER_MAIL_LIST_CHARS) break;
          listed.push(line);
          listedChars += line.length + 1;
        }
        if (listed.length > 0) body.push('', 'Older, one line each:', ...listed);
        const rest = newest.length - i;
        body.push('', rest > 0 ? `(+${rest} older message(s) not shown here: ${inbox}.)` : `(${inbox}.)`);
      }
      parts.push([...head, ...body, closing].join('\n'));
      // Past the ladder, when the snapshot would not arrive whole: who wrote and how to read it.
      const senders = [...new Set(mail.map((m) => m.from))];
      const pointer = [
        ...head,
        `From: ${senders.slice(0, 8).join(', ')}${senders.length > 8 ? ` (+${senders.length - 8} more)` : ''}. ${inbox}; reply with \`dreamcontext peer reply <id> "…"\`, close with \`dreamcontext peer done <id>\`.`,
        closing,
      ].join('\n');
      flushPinned('peer-mail', pointer);
    }
  } catch {
    // Peer mail must never break the SessionStart hook.
  }

  // 12. Federation inbox note — HOT-PATH SAFE. A single LOCAL readdir
  // (`pendingInboxCount`); it NEVER resolves a peer vault or builds a peer
  // corpus (issue #25 LOCKED hot-path invariant). Federation is now read-only:
  // the copy-based drain is disabled, so any pending inbox entries are inert
  // leftovers from the old sync path. Surface that they will NOT be ingested.
  const pendingFederation = pendingInboxCount(root);
  if (pendingFederation > 0) {
    parts.push(
      `## Federation\n\n${pendingFederation} legacy peer digest ` +
        `entr${pendingFederation === 1 ? 'y' : 'ies'} in the inbox — INERT (copy-based sync is ` +
        `disabled; nothing will be ingested). Federation reads peers live instead. ` +
        `Old federated copies can be removed with \`dreamcontext federation purge --all\`.\n`,
    );
    flushPinned('federation');
  }

  // 13. Connected projects — AMBIENT READ AWARENESS, HOT-PATH SAFE. Built PURELY
  // from `readPeerSummaryCache(root)`: a single LOCAL file read of
  // state/.peer-summaries.json in the CURRENT vault. NO peer resolution, NO peer
  // corpus build — the cache is refreshed OFF the hot path (by `federation
  // peers` and connect/disconnect). If the cache is
  // absent or empty, the section is omitted entirely (issue #25 LOCKED hot-path
  // invariant: no cross-vault work in generateSnapshot).
  const peerCache = readPeerSummaryCache(root);
  if (peerCache && peerCache.peers.length > 0) {
    const lines: string[] = ['## Connected projects\n'];
    lines.push(
      'These projects are READABLE from here (out/both connection). ' +
        'Recall reads their CANONICAL docs live (a reference — nothing is copied into this vault). ' +
        'You have ambient awareness of what each is and what was last done there.\n',
    );
    for (const p of peerCache.peers) {
      let head = `- **${p.vault}**`;
      if (p.whatItIs) head += ` — ${p.whatItIs}`;
      lines.push(head);
      for (const act of p.lastActivity) lines.push(`  Last: ${act}`);
      if (p.activeTask) lines.push(`  In progress: ${p.activeTask}`);
      if (p.topTags.length > 0) lines.push(`  Tags: ${p.topTags.join(', ')}`);
      if (p.pinnedKnowledge.length > 0) lines.push(`  Pinned docs: ${p.pinnedKnowledge.join(', ')}`);
    }
    lines.push('');
    lines.push(
      'Recall already spans these. To search one directly: ' +
        '`dreamcontext memory recall <q> --vault <name>`.',
    );
    // Reading a peer is not the same capability as ASKING one, and the difference is the
    // whole reason this paragraph exists: recall returns what a project has WRITTEN DOWN,
    // while asking gets an answer REASONED from its code by an agent that has its context
    // loaded. Without this, an agent that sees "acme-payments" and finds nothing in recall concludes
    // the information does not exist — when in fact nobody had written it down yet and the peer
    // could have derived it in one turn.
    lines.push('');
    lines.push(
      'You can also **ASK** a connected project, not just read it — ' +
        '`dreamcontext peer ask <name> "<question>"` wakes that project\'s own agent (it loads ' +
        'ITS brain and answers from ITS code, ~30-90s), and `dreamcontext peer send <name> "…" ' +
        '--kind note|command` leaves a note or hands over work. Each peer also has a generated ' +
        'envoy sub-agent (`peer-<name>`) you can dispatch instead, to keep the peer\'s long ' +
        'answer out of this context.',
    );
    lines.push(
      'Reach for ASK over recall when the answer must be REASONED rather than looked up — ' +
        '"where is X implemented there", "why was Y done that way", "would Z break anything ' +
        'on your side" — or when recall came back empty and the peer would still know.',
    );
    lines.push('');
    parts.push(lines.join('\n'));

    // Rung 1 drops each peer's activity/tags/pinned-doc detail; rung 2 keeps
    // name + a SHORT identity per peer. Both keep every peer NAMED, which is
    // what makes `memory recall --vault <name>` reachable at all — and the
    // identity survives to the floor because a bare name reproduced the
    // original soul-review complaint: the agent sees "acme-payments" and has no
    // idea acme-payments is the service that owns every refund.
    const recallPointer = 'Recall already spans these. To search one directly: '
      + '`dreamcontext memory recall <q> --vault <name>`.';
    flushDemotable('connected-projects', [
      () => [
        '## Connected projects\n',
        'READABLE peer vaults — recall reads their canonical docs live, nothing is copied here.\n',
        ...packToCharBudget(
          peerCache.peers,
          (p) => `- **${p.vault}**${p.whatItIs ? ` — ${p.whatItIs}` : ''}`,
          CONNECTED_L1_CHARS,
          (rest) => namedRosterTail(
            rest.map((p) => p.vault), CONNECTED_L1_CHARS, 'peer(s)', '`dreamcontext federation peers`',
          ),
        ),
        '',
        recallPointer,
        '',
      ].join('\n'),
      () => [
        '## Connected projects\n',
        ...packToCharBudget(
          peerCache.peers,
          (p) => `- **${p.vault}**${p.whatItIs ? ` — ${shrinkBody(p.whatItIs, CONNECTED_PEER_ID_CHARS, false)}` : ''}`,
          CONNECTED_L2_CHARS,
          (rest) => namedRosterTail(
            rest.map((p) => p.vault), CONNECTED_L2_CHARS, 'peer(s)', '`dreamcontext federation peers`',
          ),
        ),
        '',
        recallPointer,
        '',
      ].join('\n'),
    ]);
  }

  // Final assembly through the token budget (see snapshot-budget.ts). The
  // demotion ladder only engages when the full render exceeds the budget;
  // under budget the output is byte-identical to the legacy format.
  // A bridge tool's hook (`hook … --format codex`) names its tool in process memory; Claude never does.
  const envBudget = process.env.DREAMCONTEXT_SNAPSHOT_BUDGET;
  const budget = opts.singleHook && !envBudget?.trim()
    ? SINGLE_HOOK_BUDGET_TOKENS
    : resolveBudgetForTool(envBudget, hookTool() ?? undefined);
  // Every tool gets the same text: a bridge (Codex, Antigravity) has no per-hook limit, but a brain
  // that reads differently per tool is two brains. Only a Claude project without the part hooks
  // fits one hook.
  const singleHook = opts.singleHook === true && hookTool() !== 'codex';
  // A child's profile replaces sections only AFTER the ladder decided on the full set (C4). Claude
  // only: any other tool's hook (`--format codex|antigravity`) keeps today's text.
  const childProfile = opts.profile === 'child' && hookTool() === null;
  const overrides = childProfile
    ? new Map(sections.filter((s) => Object.hasOwn(CHILD_POINTER_LINES, s.id)).map((s) => [s.id, CHILD_POINTER_LINES[s.id]!] as [string, string]))
    : undefined;
  // V2: the note is two short lines; the doctor, not every session, carries the advice to the owner.
  const footer = memoryV2
    ? { recoveryNote: 'Each short section above names the command that prints it in full.', fixHint: '`dreamcontext doctor` names what to slim.' }
    : {};
  const result = applyBudget(sections, budget, footer, { deliveryChars: snapshotFitChars(singleHook), ...(overrides ? { overrides } : {}) });
  // The banner below is decided and drawn from the full render, so a child's matches it byte for byte.
  const fullText = (result.fullText ?? result.text).trim();
  let text = result.text.trim();

  // Delivery guard, and ONLY for the band that actually loses content. The
  // session-start hooks carry so much (lib/hook-delivery.ts) and cut the tail
  // past it. Being over the TOKEN budget is a different, milder state: the
  // snapshot is thinner than the brain but still arrives complete, and
  // `applyBudget`'s footer says so. Claiming a cut there would be false, so the
  // banner is gated on the char limit alone. It goes immediately after the H1
  // so it lands in the part that always arrives.
  // Only Claude's hooks cut. A bridge (Codex, Antigravity) carries the whole text, so it never gets
  // the banner: "CONTEXT IS INCOMPLETE" over a text that arrived whole is what a Codex chat repeated
  // back as "incomplete/oversized". The budget note still says the ladder ran out.
  const deliveryChars = singleHook ? HOOK_OUTPUT_MAX_CHARS : SNAPSHOT_DELIVERY_CHAR_LIMIT;
  if (fullText.length > deliveryChars && hookTool() !== 'codex') {
    const banner = renderOverBudgetBanner({
      chars: fullText.length,
      budgetChars: budget === null ? deliveryChars : budget * 4,
      limitLabel: `${deliveryChars.toLocaleString('en-US')} chars the session hooks can carry`,
      neverEvictChars: result.neverEvictChars,
      neverEvictSectionIds: sections.filter((s) => s.neverEvict).map((s) => s.id),
      flooredSectionIds: result.flooredSectionIds,
      oversizedCoreFiles: auditCoreFileSizes(root).filter((a) => a.overChars),
      charCeiling: CORE_FILE_CHAR_CEILING,
      maxCoreFiles: BANNER_MAX_CORE_FILES,
    });
    // One hook: the project's settings predate the part hooks, which is the fixable cause here.
    const partsHint = singleHook
      ? '\n> ⚠️ This project\'s settings carry ONE session-start hook, so most of the brain cannot arrive. `dreamcontext update` installs the part hooks; the next session then gets it whole. Run `dreamcontext snapshot` now for the rest.\n'
      : '';
    const newline = text.indexOf('\n');
    const head = newline === -1 ? text : text.slice(0, newline);
    const tail = newline === -1 ? '' : text.slice(newline + 1);
    text = `${head}\n\n${banner}${partsHint}\n${tail}`;
  }

  return { text, budget: result, budgetTokens: budget, ...(builtCore ? { core: builtCore } : {}) };
}

/**
 * The snapshot as the SessionStart hook consumes it: plain text, nothing else.
 * Signature and return type are unchanged from before `measureSnapshot` existed
 * — every caller (the hook, the `snapshot` command, the test suites) is
 * untouched, and callers that need the ladder verdict call `measureSnapshot`.
 */
/** The one line of a sync that stopped, only where cloud sync is on. */
function brainSyncLine(root: string): string | null {
  try {
    const projectRoot = dirname(root);
    const cfg = readSetupConfig(projectRoot);
    if (resolveMode(cfg) !== 'full-repo' || !resolveBrainSyncEnabled(projectRoot, cfg).enabled) return null;
    return syncSnapshotLine(projectRoot);
  } catch { return null; }
}

/**
 * The pinned line of a brain whose mark requires a newer dreamcontext than this one (plan
 * hafiza-v2-ayar C8, D9b), or null. With requires 0.50.6 it cannot show in the release that ships
 * the mark; it is the mechanism for a later raise. Never throws.
 */
export function requiresNewerLine(root: string, own: string = dreamcontextVersion()): string | null {
  try {
    const req = memoryVersion(root).requires;
    if (!req || compareVersions(req, own) <= 0) return null;
    return `> Update needed: this project's memory needs dreamcontext ${req} or newer (this is ${own}). Everything keeps working until then; update in Settings › General › Software update. Tell the user this once at the start of the chat.\n`;
  } catch {
    return null;
  }
}

export function generateSnapshot(rootOverride?: string, opts: SnapshotOptions = {}): string {
  return measureSnapshot(rootOverride, opts).text;
}

/** Options for {@link measureSubagentBriefing} / {@link generateSubagentBriefing}. */
export interface SubagentBriefingOptions {
  /** Context root (`_dream_context/`). Defaults to the one resolved from CWD. */
  root?: string;
  /**
   * Ladder budget in tokens. `undefined` resolves from the environment
   * (`resolveSubagentBriefingBudget`: the default, or unbounded when
   * DREAMCONTEXT_SNAPSHOT_BUDGET is `off`); `null` is unbounded; a number is used
   * as given.
   */
  budgetTokens?: number | null;
  /**
   * `lean` (the default): project line, recall line, pinned knowledge, a
   * pattern count and the task rule. `full`: the inventory form (features,
   * knowledge, objectives, core files, tasks). The hook picks it from the
   * dispatched agent's type with {@link briefingFormForAgent}.
   */
  form?: SubagentBriefingForm;
}

export type SubagentBriefingForm = 'lean' | 'full';

/**
 * Which briefing a dispatched sub-agent gets, by its agent type (the
 * SubagentStart hook's `agent_type`).
 *
 * The agents whose job IS the brain keep the inventory: the sleep specialists
 * reconcile it, dreamcontext-explore routes searches through it, and the
 * curator and initializer workers reorganise or fill it. Everything else
 * (reviewers, the review router, goal and council agents, Explore,
 * general-purpose, a project's own agents) gets the lean form: 88% of runs
 * are reviewers or the router, and they barely open the rosters (audit MM-11,
 * wave 2). An unknown or missing type is lean.
 *
 * A plugin-scoped type (`plugin:sleep-state`) is read by its last segment.
 */
export function briefingFormForAgent(agentType: unknown): SubagentBriefingForm {
  if (typeof agentType !== 'string') return 'lean';
  const name = agentType.trim().toLowerCase().split(':').pop() ?? '';
  if (name === 'dreamcontext-explore') return 'full';
  return /^(sleep|curator|initializer)-[a-z0-9-]+$/.test(name) ? 'full' : 'lean';
}

/** The briefing plus what the ladder did to it. */
export interface SubagentBriefingMeasure {
  text: string;
  /** Length of `text` WITHOUT the budget note: what the ladder actually fitted. */
  bodyChars: number;
  overBudget: boolean;
  demoted: Array<{ id: string; level: number }>;
  /** Never-shrink blocks the hard cap had to clip (empty when the ladder alone fit). */
  clipped: string[];
  /** Every section as the ladder delivered it (id, tokens, level), in order. */
  sections?: BudgetSectionMeasure[];
  /** The token budget the ladder ran against (null = unbounded). */
  budgetTokens?: number | null;
}

/** A never-shrink block the hard cap may clip, and where its full text lives. */
interface ClippableBlock {
  id: string;
  text: string;
  pointer: string;
}

/**
 * Cut one block down by `excess` chars at a line boundary, ending in the pointer
 * line. The first line (the block's label, e.g. `ACTIVE TASK-FORMAT OVERRIDE:`)
 * always survives: an agent must still learn the block EXISTS even when its body
 * does not fit. Any shortfall this leaves is absorbed by the next clip.
 */
function clipBlock(block: ClippableBlock, excess: number): string {
  const target = Math.max(0, block.text.length - excess);
  const [label, ...rest] = block.text.split('\n');
  const kept: string[] = [label];
  let used = label.length + 1 + block.pointer.length + 1;
  for (const line of rest) {
    if (used + line.length + 1 > target) break;
    kept.push(line);
    used += line.length + 1;
  }
  return [...kept, block.pointer, ''].join('\n');
}

/**
 * The hard cap behind SUBAGENT_BRIEFING_MAX_CHARS. The ladder only shrinks
 * demotable sections, so an oversized never-shrink block (a long task-format
 * override, many linked repos) could still push the briefing over the cap.
 * Clip those blocks in order, each with a one-line pointer to its full text;
 * if that is still not enough (pathological), cut the tail at a line boundary.
 */
function enforceBriefingCap(text: string, blocks: ClippableBlock[], max: number): { text: string; clipped: string[] } {
  let out = text;
  const clipped: string[] = [];
  for (const block of blocks) {
    if (out.length <= max) break;
    const at = out.indexOf(block.text);
    if (at === -1) continue;
    const replacement = clipBlock(block, out.length - max);
    if (replacement.length >= block.text.length) continue;
    out = out.slice(0, at) + replacement + out.slice(at + block.text.length);
    clipped.push(block.id);
  }
  if (out.length > max) {
    const tail = '\n(briefing cut at its size cap: `dreamcontext knowledge index` and `dreamcontext memory recall "<keywords>"` recover the rest)';
    const cut = out.lastIndexOf('\n', max - tail.length);
    out = out.slice(0, Math.max(0, cut)) + tail;
    clipped.push('tail');
  }
  return { text: out, clipped };
}

interface BriefingFeature {
  slug: string;
  status: string;
  updated: string;
  why: string;
  /** The level-0 entry, byte-identical to the pre-budget briefing. */
  fullLine: string;
}

const BRIEFING_FEATURES_HEADER = '## Features (read these BEFORE searching code)\n';
const BRIEFING_FEATURES_PATHS = 'Each is at `_dream_context/knowledge/features/<slug>.md`.';
const BRIEFING_KNOWLEDGE_PATHS = 'Each is at `_dream_context/knowledge/<slug>.md`.';
const BRIEFING_FIX_HINT = 'FIX: pin fewer files or retire stale patterns; `dreamcontext doctor` audits sizes.';

/** A demotable briefing section with its rank attached. */
function briefingSection(id: BriefingSectionId, text: string, demotions: BudgetRung[]): BudgetSection {
  return { id, text, demotions, demotionRank: BRIEFING_DEMOTION_RANKS[id] };
}

/**
 * Whole names packed into one line, with an honest count of the rest. Unlike
 * `namedRosterTail` this is the WHOLE list, not a tail under other lines.
 */
function briefingRoster(names: string[], budget: number, noun: string): string {
  const named: string[] = [];
  let used = 0;
  for (const name of names) {
    const cost = name.length + 2;
    if (named.length > 0 && used + cost > budget) break;
    named.push(name);
    used += cost;
  }
  const omitted = names.length - named.length;
  return `- ${named.join(', ')}${omitted > 0 ? ` (+${omitted} more ${noun})` : ''}`;
}

function readBriefingFeatures(root: string): BriefingFeature[] {
  const featuresPath = featuresDir(root);
  if (!existsSync(featuresPath)) return [];
  // Recurse so features grouped into topical/product subfolders are listed too.
  // Excalidraw boards are knowledge, not PRDs.
  const featureFiles = fg.sync('**/*.md', { cwd: featuresPath, absolute: true })
    .filter((f) => !f.endsWith('.excalidraw.md'));
  const features: BriefingFeature[] = [];
  for (const file of featureFiles) {
    try {
      const { data } = readFrontmatter(file);
      // Folder-qualified slug gives a correct path pointer for nested features.
      const slug = featureSlug(featuresPath, file);
      const tags = Array.isArray(data.tags) ? data.tags.join(', ') : '';
      let why = '';
      try {
        const whyContent = readSection(file, 'Why');
        const firstLine = whyContent?.split('\n').find((l) => l.trim() && !l.trim().startsWith('('))?.trim();
        if (firstLine) why = capAtWordBoundary(firstLine, 120);
      } catch { /* a PRD without a readable Why still gets listed */ }
      const relatedTasks = Array.isArray(data.related_tasks) && data.related_tasks.length > 0
        ? data.related_tasks.join(', ')
        : '';
      const details: string[] = [];
      if (tags) details.push(`  Tags: ${tags}`);
      if (why) details.push(`  Why: ${why}`);
      if (relatedTasks) details.push(`  Tasks: ${relatedTasks}`);
      const head = `- **${slug}** --> Read: _dream_context/knowledge/features/${slug}.md`;
      features.push({
        slug,
        status: String(data.status ?? 'unknown'),
        updated: String(data.updated ?? data.created ?? ''),
        why,
        fullLine: details.length > 0 ? `${head}\n${details.join('\n')}` : head,
      });
    } catch {
      // skip unreadable files
    }
  }
  return features;
}

function briefingFeaturesSection(root: string): BudgetSection | null {
  const features = readBriefingFeatures(root);
  if (features.length === 0) return null;
  // Same order the snapshot demotes by: live work first, then most recent.
  const activeFirst = [...features].sort((a, b) => {
    const rank = (s: string): number =>
      s === 'in_progress' || s === 'active' ? 0 : s === 'planned' || s === 'todo' ? 1 : 2;
    return rank(a.status) - rank(b.status) || b.updated.localeCompare(a.updated);
  });
  const full = [BRIEFING_FEATURES_HEADER, features.map((f) => f.fullLine).join('\n'), ''].join('\n');
  const withWhy = (): string => [
    BRIEFING_FEATURES_HEADER,
    BRIEFING_FEATURES_PATHS,
    ...activeFirst.map((f) => (f.why
      ? `- **${f.slug}**: ${capAtWordBoundary(f.why, BRIEFING_FEATURE_WHY_CHARS)}`
      : `- **${f.slug}**`)),
    '',
    FEATURES_FOOTER,
    '',
  ].join('\n');
  const roster = (): string => [
    BRIEFING_FEATURES_HEADER,
    BRIEFING_FEATURES_PATHS,
    briefingRoster(activeFirst.map((f) => f.slug), BRIEFING_FEATURES_ROSTER_CHARS, 'feature(s)'),
    '',
    FEATURES_FOOTER,
    '',
  ].join('\n');
  return briefingSection('features', full, [withWhy, roster]);
}

function briefingKnowledgeSection(root: string): BudgetSection | null {
  const entries = buildKnowledgeIndex(root);
  if (entries.length === 0) return null;
  const pinned = entries.filter((e) => e.pinned);
  const pinnedSlugs = new Set(pinned.map((e) => e.slug));
  const nonPinned = entries.filter((e) => !pinnedSlugs.has(e.slug));
  const patterns = nonPinned.filter((e) => e.slug.startsWith('patterns/'));
  const rest = nonPinned.filter((e) => !e.slug.startsWith('patterns/'));
  const described = (e: (typeof entries)[number], pin: string): string => {
    const tagsStr = e.tags.length > 0 ? ` [${e.tags.join(', ')}]` : '';
    return `- ${pin}**${e.slug}** (_dream_context/knowledge/${e.slug}.md): ${e.description}${tagsStr}`;
  };

  // Level 0: every entry described, exactly as the briefing rendered before it
  // had a budget, so a small brain sees no change at all.
  const full: string[] = ['## Knowledge Index\n'];
  if (pinned.length > 0) full.push(PINNED_BANNER, ...pinned.map((e) => described(e, '📌 ')), '');
  if (nonPinned.length > 0) {
    if (pinned.length > 0) full.push('### Other knowledge:\n');
    full.push(nonPinned.map((e) => described(e, '')).join('\n'));
  }
  full.push('');

  const restNamed = (): string[] => (rest.length > 0
    ? [
      '### Other knowledge:\n',
      ...packToCharBudget(
        rest,
        (e) => `- **${e.slug}**`,
        BRIEFING_KNOWLEDGE_REST_CHARS,
        (left) => namedRosterTail(
          left.map((e) => e.slug), BRIEFING_KNOWLEDGE_REST_CHARS,
          'knowledge file(s)', '`dreamcontext knowledge index`',
        ),
      ),
      '',
    ]
    : []);

  return briefingSection('knowledge-index', full.join('\n'), [
    // Rung 1: every pinned file stays described, patterns are counted, other
    // knowledge keeps its name only.
    () => [
      '## Knowledge Index\n',
      BRIEFING_KNOWLEDGE_PATHS,
      ...renderPinnedBlock(pinned, PINNED_ITEM_CHARS, Number.POSITIVE_INFINITY),
      ...patternsCountLines(patterns, 'briefing'),
      ...restNamed(),
    ].join('\n'),
    // Rung 2: the snapshot's own floor, so both surfaces fail the same way.
    () => [
      '## Knowledge Index\n',
      BRIEFING_KNOWLEDGE_PATHS,
      ...renderPinnedBlock(pinned, PINNED_ITEM_CHARS, PINNED_KNOWLEDGE_CHARS),
      ...patternsCountLines(patterns, 'briefing'),
      ...(rest.length > 0 ? [knowledgeRestLine(rest.length)] : []),
      '',
    ].join('\n'),
  ]);
}

function briefingObjectivesSection(root: string): BudgetSection | null {
  try {
    const model = buildRoadmapModel(root);
    if (model.objectives.length === 0) return null;
    const active = orderByTimebox(model.objectives.filter((o) => o.status !== 'done'), new Date());
    const done = model.objectives.filter((o) => o.status === 'done');
    const lines = [...active, ...done].slice(0, 10).map(objectiveSnapshotLine);
    if (lines.length === 0) return null;
    const header = '## Objectives (project goals — the WHY behind the work)\n';
    const full = [
      header,
      lines.join('\n'),
      'Tasks declare the objectives they serve via `objectives:` frontmatter (many-to-many).',
      '',
    ].join('\n');
    return briefingSection('objectives', full, [
      () => [header, ...active.slice(0, BRIEFING_OBJECTIVES_L1).map(objectiveCompactLine), ''].join('\n'),
      () => [
        header,
        `- ${active.length} active objective(s), ${done.length} done: \`dreamcontext roadmap\``,
        '',
      ].join('\n'),
    ]);
  } catch {
    return null; // never block the briefing on a malformed objective
  }
}

function briefingCoreFilesSection(root: string): BudgetSection | null {
  const coreDir = join(root, 'core');
  if (!existsSync(coreDir)) return null;
  const files = fg.sync(['[0-9]*'], { cwd: coreDir, absolute: true });
  if (files.length === 0) return null;
  files.sort((a, b) => basename(a).localeCompare(basename(b), undefined, { numeric: true }));

  const entries = files.map((file) => {
    const filename = basename(file);
    const relativePath = `_dream_context/core/${filename}`;
    if (filename.endsWith('.json')) {
      const name = filename.replace(/^\d+\./, '').replace(/\.\w+$/, '').replace(/_/g, ' ');
      return { bare: `- **${name}** (${relativePath})`, summary: '' };
    }
    try {
      const { data } = readFrontmatter(file);
      const bare = `- **${String(data.name ?? filename)}** (${relativePath})`;
      return { bare, summary: data.summary ? `: ${String(data.summary)}` : '' };
    } catch {
      return { bare: `- **${filename}** (${relativePath})`, summary: '' };
    }
  });
  const full = ['## Core Files\n', ...entries.map((e) => e.bare + e.summary), ''].join('\n');
  return briefingSection('core-files', full, [
    () => ['## Core Files\n', ...entries.map((e) => e.bare), ''].join('\n'),
  ]);
}

function briefingTasksSection(root: string): BudgetSection | null {
  // Sub-agents are task-scoped and never need the full backlog: activity-sorted,
  // 12 at level 0, fewer as the ladder descends.
  const tasks = sortTaskEntriesByActivity(getActiveTaskEntries(root)).map((t) => t.text);
  if (tasks.length === 0) return null;
  const render = (lines: string[]): string => ['## Active Tasks\n', lines.join('\n'), ''].join('\n');
  const firstLines = (): string[] => {
    const kept = tasks.slice(0, BRIEFING_TASKS_L1).map((t) => t.split('\n')[0]);
    const more = tasks.length - kept.length;
    return more > 0 ? [...kept, `- (+${more} more active task(s))`] : kept;
  };
  return briefingSection('tasks', render(demoteTaskList(tasks, 12)), [
    () => render(demoteTaskList(tasks, BRIEFING_TASKS_L1)),
    () => [render(firstLines()), tasksFooter(loadStatuses(root)), ''].join('\n'),
  ]);
}

/** Briefing parts under construction: the sections and the blocks the hard cap may clip. */
interface BriefingParts {
  sections: BudgetSection[];
  clippable: ClippableBlock[];
}

/** Project summary (first meaningful soul line) and the linked repos glance. Never demotes. */
function pushBriefingProject(root: string, sections: BudgetSection[], clippable: ClippableBlock[]): void {
  const project: string[] = [];
  const soulPath = join(root, 'core', '0.soul.md');
  if (existsSync(soulPath)) {
    const { data, content } = readFrontmatter(soulPath);
    const projectName = typeof data.name === 'string' ? data.name : '';
    const summaryLine = stripRequiresNotice(stripUpdateNotice(content)).split('\n').find((l) => {
      const t = l.trim();
      return t && !t.startsWith('#') && !t.startsWith('>') && !t.startsWith('<!--') && !t.startsWith('---');
    });
    if (projectName || summaryLine) {
      let summary = projectName ? `**${projectName}**` : '';
      if (summaryLine) {
        const capped = capAtWordBoundary(summaryLine.trim(), 120);
        summary += summary ? `: ${capped}` : capped;
      }
      project.push(`Project: ${summary}\n`);
    }
  }
  const linkedGlance = renderLinkedReposGlance(root, 'briefing');
  if (linkedGlance) project.push(...linkedGlance);
  if (project.length > 0) {
    const text = project.join('\n');
    sections.push({ id: 'project', neverEvict: true, text });
    clippable.push({
      id: 'project',
      text,
      pointer: '- (linked repos clipped to fit the briefing cap: `dreamcontext link ls` lists every one)',
    });
  }
}

/**
 * The full (inventory) briefing: objectives, features, knowledge, core files,
 * tasks and the task-awareness rules. Reached through `form: 'full'`, which the
 * hook passes for the brain's own agents ({@link briefingFormForAgent}).
 */
function fullBriefingParts(root: string): BriefingParts {
  const sections: BudgetSection[] = [];
  const clippable: ClippableBlock[] = [];

  // 1. Top-priority directive (MUST be the first thing the sub-agent reads) and
  // the recall directive, which applies to every sub-agent type.
  sections.push({
    id: 'header',
    neverEvict: true,
    text: [
      '# Agent Context -- Sub-agent Briefing\n',
      'This project has documented context files: check the feature list and knowledge index',
      'below before Glob, Grep or a code search. When a feature name or tag matches your task,',
      'read that feature file first: searching the code without it costs tokens and re-derives',
      'what is already written.\n',
      `${isMemoryV2(root) ? RECALL_GUIDANCE : RECALL_GUIDANCE_V1}\n`,
    ].join('\n'),
  });

  // 2. Active project override: a project-local task shape shadows the shipped
  // one, and every sub-agent that creates or reconciles a task must honour it.
  const override = loadTaskOverride(root);
  if (override) {
    const text = ['ACTIVE TASK-FORMAT OVERRIDE:', renderOverrideBriefing(override), ''].join('\n');
    sections.push({ id: 'task-override', neverEvict: true, text });
    clippable.push({
      id: 'task-override',
      text,
      pointer: '(override clipped to fit the briefing cap: read `_dream_context/overrides/task.md` for the full text before creating or reconciling a task)',
    });
  }

  // 3. Project summary and linked repos.
  pushBriefingProject(root, sections, clippable);

  // 4. Demotable sections, in reading order (features first: most actionable).
  for (const section of [
    briefingObjectivesSection(root),
    briefingFeaturesSection(root),
    briefingKnowledgeSection(root),
    briefingCoreFilesSection(root),
    briefingTasksSection(root),
  ]) {
    if (section) sections.push(section);
  }

  // 5. Task awareness and the context directory map.
  sections.push({
    id: 'awareness',
    neverEvict: true,
    text: [
      '## Task Awareness\n',
      `${TASK_FILING_STANDARD} Tasks live in \`_dream_context/state/\`.`,
      'If you are creating a plan or completing big work:',
      '- Check if an existing task in Active Tasks above relates to this work',
      '- If planning: return the plan to the agent that dispatched you; it decides whether the plan becomes a task (a sub-agent has no user to ask).',
      `- ${TASK_CREATE_GUIDANCE}`,
      '- To log progress: `dreamcontext tasks log <name> "what was done"`',
      '',
      'Drawing (an `.excalidraw.md`, a diagram file, a whiteboard): read `.claude/skills/draw/SKILL.md` first; a whiteboard: `dreamcontext whiteboard kit`.',
      '',
      '## Context Directory\n',
      '`_dream_context/core/` -- Core files: soul (0), memory (2), extended (3+); people live in `_dream_context/people/`',
      '`_dream_context/knowledge/` -- Deep research documents on specific topics (includes features/ — feature PRDs as typed knowledge)',
      '`_dream_context/state/` -- Active task files with progress logs',
      '',
    ].join('\n'),
  });
  // The write door exists only on a V2 brain (plan hafiza-v2-ayar C2).
  if (isMemoryV2(root)) sections.push(memoryWriteSection());

  return { sections, clippable };
}

/**
 * The live write line (plan hafiza-yeni-yon C6) every sub-agent reads: the one constant from
 * agent-guidance.ts, never a copy. Never evicted: it is one line.
 */
function memoryWriteSection(): BudgetSection {
  return { id: 'memory-write', neverEvict: true, text: `${MEMORY_WRITE_LINE}\n` };
}

/** The lean briefing's opening lines: what the brain is and how to search it (the recall line by memory version). */
function leanBriefingHeader(recallGuidance: string): string {
  return [
    '# Agent Context -- Sub-agent Briefing\n',
    'This project keeps its decisions, features, knowledge and tasks in `_dream_context/`.',
    `${recallGuidance}`,
    'No feature or knowledge list is pre-loaded here. Feature PRDs: `_dream_context/knowledge/features/<slug>.md` · every knowledge file, one line each: `dreamcontext knowledge index` (a context-routing job starts there) · tasks: `dreamcontext tasks list`.\n',
  ].join('\n');
}
const LEAN_BRIEFING_HEADER = leanBriefingHeader(RECALL_GUIDANCE);
const LEAN_BRIEFING_HEADER_V1 = leanBriefingHeader(RECALL_GUIDANCE_V1);

/** Where a sub-agent stands on tasks: it reports to its dispatcher, it has no user. */
const LEAN_BRIEFING_TASKS = [
  '## Tasks\n',
  'You report to the agent that dispatched you; there is no user to ask. Open a task only when your instructions say so.',
  'Log on a task your instructions name: `dreamcontext tasks log <slug> "<what was done>"`.',
  'Drawing (an `.excalidraw.md`, a diagram file, a whiteboard): read `.claude/skills/draw/SKILL.md` first.',
  '',
].join('\n');

/**
 * The lean briefing (the default): project line, recall line, pinned knowledge
 * and a pattern count. No feature, knowledge, objective, core-file or task
 * rosters and no Task Awareness block.
 *
 * Why: 88% of sub-agent runs are reviewers or the review router, and over 60
 * sub-agent transcripts the full form's rosters drew 15 knowledge reads and 17
 * recalls in 1,489 tool calls. That form was 9.5k chars, over its budget on
 * every one of 320 briefings ("ladder EXHAUSTED", 105 hard-cut), and its Task
 * Awareness block told a sub-agent to ask a user it does not have (overnight
 * audit MM-11, 2026-11-12). The lean form aims at ~1,200 tokens; recall finds
 * the rest.
 */
function leanBriefingParts(root: string): BriefingParts {
  const sections: BudgetSection[] = [];
  const clippable: ClippableBlock[] = [];
  sections.push({ id: 'header', neverEvict: true, text: isMemoryV2(root) ? LEAN_BRIEFING_HEADER : LEAN_BRIEFING_HEADER_V1 });

  // The task-format override is one pointer, not its body: most sub-agents
  // never touch a task, and the one that does reads the file.
  if (loadTaskOverride(root)) {
    sections.push({
      id: 'task-override',
      neverEvict: true,
      text: 'ACTIVE TASK-FORMAT OVERRIDE: this project sets its own task shape and statuses. Read `_dream_context/overrides/task.md` before creating or reconciling a task.\n',
    });
  }

  pushBriefingProject(root, sections, clippable);

  // Pinned knowledge (verbatim description, then bare names under pressure)
  // and the pattern count. The only demotable section.
  const entries = buildKnowledgeIndex(root);
  const pinned = entries.filter((e) => e.pinned);
  const patterns = entries.filter((e) => !e.pinned && e.slug.startsWith('patterns/'));
  if (pinned.length > 0 || patterns.length > 0) {
    const render = (pinBudget: number): string => [
      '## Pinned knowledge\n',
      ...renderPinnedBlock(pinned, PINNED_ITEM_CHARS, pinBudget),
      ...patternsCountLines(patterns, 'briefing'),
    ].join('\n');
    sections.push(briefingSection('knowledge-index', render(Number.POSITIVE_INFINITY), [
      () => render(PINNED_KNOWLEDGE_CHARS),
    ]));
  }

  sections.push({ id: 'awareness', neverEvict: true, text: LEAN_BRIEFING_TASKS });
  if (isMemoryV2(root)) sections.push(memoryWriteSection());
  return { sections, clippable };
}

/**
 * Build the SubagentStart briefing and report what its budget ladder did.
 *
 * Lighter than the snapshot: no soul, person or memory content, no sleep state,
 * no changelog. The default is the lean form (`leanBriefingParts`); `form:
 * 'full'` renders the inventory form (`fullBriefingParts`).
 *
 * Every sub-agent pays for this before its first tool call, so it is budgeted
 * (`SUBAGENT_BRIEFING_BUDGET_TOKENS`). Past the budget, demotable sections
 * shrink cheapest loss first and every pinned file stays named or counted. The
 * never-demote blocks are capped too (`SUBAGENT_BRIEFING_MAX_CHARS`): if they
 * alone overflow it, the clippable blocks are cut with a pointer to their full
 * text (`enforceBriefingCap`). Unbounded renders are exempt.
 */
export function measureSubagentBriefing(opts: SubagentBriefingOptions = {}): SubagentBriefingMeasure {
  const root = opts.root ?? resolveContextRoot();
  if (!root) return { text: '', bodyChars: 0, overBudget: false, demoted: [], clipped: [] };

  const { sections, clippable } = opts.form === 'full' ? fullBriefingParts(root) : leanBriefingParts(root);

  const budgetTokens = opts.budgetTokens === undefined
    ? resolveSubagentBriefingBudget(process.env.DREAMCONTEXT_SNAPSHOT_BUDGET, hookTool() ?? undefined)
    : opts.budgetTokens;
  const result = applyBudget(sections, budgetTokens, {
    subject: 'briefing',
    recoveryNote: BRIEFING_RECOVERY_NOTE,
    fixHint: BRIEFING_FIX_HINT,
  });

  // An unbounded render (budget disabled) is exempt: the cap belongs to the budget.
  const capped = budgetTokens === null
    ? { text: result.text.trim(), clipped: [] as string[] }
    : enforceBriefingCap(
      result.text.trim(), clippable,
      hookTool() === 'codex' ? CODEX_SUBAGENT_BRIEFING_MAX_CHARS : SUBAGENT_BRIEFING_MAX_CHARS,
    );

  const footerAt = capped.text.lastIndexOf('\n\n---\n_Budget note:');
  const body = footerAt === -1 ? capped.text : capped.text.slice(0, footerAt);
  return {
    text: capped.text,
    bodyChars: body.trim().length,
    overBudget: result.overBudget,
    demoted: result.demoted,
    clipped: capped.clipped,
    ...(result.sections ? { sections: result.sections } : {}),
    budgetTokens,
  };
}

/**
 * The SubagentStart briefing as plain text (no chalk), budgeted. See
 * {@link measureSubagentBriefing}; the hook passes the form for the dispatched
 * agent's type.
 */
export function generateSubagentBriefing(opts: SubagentBriefingOptions = {}): string {
  return measureSubagentBriefing(opts).text;
}

export function registerSnapshotCommand(program: Command): void {
  program
    .command('snapshot')
    .description('Output a context snapshot for SessionStart hook (plain text, no colors)')
    .option('--tokens', 'Show estimated token count instead of snapshot content')
    .option('--vault <name>', 'Print a peer vault\'s snapshot (registered name or path)')
    .action((opts: { tokens?: boolean; vault?: string }) => {
      // Federation P1.4: `--vault` prints a PEER snapshot via the vault registry.
      // A bad name/path yields a clean VaultError message + non-zero exit (no
      // stack). The default (no --vault) path is untouched.
      let rootOverride: string | undefined;
      let peer = false;
      if (opts.vault !== undefined) {
        try {
          rootOverride = resolveVaultContextRoot(opts.vault);
          // The ONE place `peer` is set. `rootOverride` cannot stand in for it:
          // doctor and the test suites pass LOCAL roots through that same
          // parameter, so deriving "is a peer" from it would suppress the person
          // block on renders that are not peers at all.
          peer = true;
        } catch (err) {
          error(err instanceof VaultError ? err.message : `Could not resolve vault: ${String(err)}`);
          process.exit(1);
        }
      }

      const output = generateSnapshot(rootOverride, { peer });
      if (!output) return;

      if (opts.tokens) {
        // Rough estimate: ~4 chars per token for English text
        const estimated = Math.ceil(output.length / 4);
        console.log(String(estimated));
      } else {
        console.log(output);
      }
    });
}

/** Counts only, never a file name or content (plan-veri K3): data files, findings waiting, warnings. */
function appFacts(projectRoot: string, slug: string, hash: string, home: string): string {
  const facts: string[] = [];
  try {
    const dir = appDataDir(projectRoot, slug);
    const scan = existsSync(dir) ? scanAppData(dir, { maxEntries: 500 }) : null;
    if (scan && scan.files) facts.push(`${scan.files}${scan.truncated ? '+' : ''} data file${scan.files === 1 ? '' : 's'}`);
    if (scan?.instruction) facts.push('⚠ instruction file in data');
    if ((!scan || !scan.files) && dataLostWithBackup(home, hash, dir)) facts.push(`⚠ data gone, backup: \`dreamcontext apps restore ${slug}\``);
  } catch { /* the count drops, the line stays */ }
  const n = countFindings(home, hash);
  if (n) facts.push(`${n} finding${n === 1 ? ' waits' : 's wait'} for sleep`);
  return facts.length ? ` · ${facts.join(' · ')}` : '';
}

/**
 * `- meta-ads (Meta Ads · 3 tools · 2 data files), crm (CRM · 1 tool) · not installed here: billing
 * · tools: `dreamcontext apps tools``, or null. The apps installed on THIS Mac with their tool
 * count, then the project's apps (the brain's catalog) that are not (app-araclari §3a).
 */
export function appsSnapshotLine(contextRoot: string, home?: string): string | null {
  try {
    const projectRoot = dirname(contextRoot);
    const h = home ?? homedir();
    const apps = listApps(h, projectRoot);
    const here = new Set(apps.map((a) => a.slug));
    const missing = readCatalog(contextRoot).filter((e) => !here.has(e.slug)).map((e) => e.slug);
    if (!apps.length && !missing.length) return null;
    const tail = ' · tools: `dreamcontext apps tools`';
    let names = '';
    let shown = 0;
    for (const a of apps) {
      const m = readManifest(a.root);
      const n = m.ok ? m.manifest.actions.length : 0;
      const tools = n ? ` · ${n} tool${n === 1 ? '' : 's'}` : '';
      // No `data` field yet (app-veri-ortak K9): the agent that builds the app still has to decide
      // which data is the team's. A flag only: the snapshot never carries shared content.
      const undecided = m.ok && m.manifest.data === null ? ' · veri kararı bekliyor' : '';
      const piece = `${shown ? ', ' : ''}${a.slug} (${a.name.replace(/[\r\n`]/g, ' ').slice(0, 40)}${tools}${appFacts(a.projectRoot, a.slug, a.hash, h)}${undecided})`;
      // Room kept for the ` +NN more` an overflow adds, and the not-installed part.
      if (Buffer.byteLength(names + piece + tail) + 10 + (missing.length ? 40 : 0) > APPS_LINE_MAX) break;
      names += piece;
      shown++;
    }
    const more = apps.length > shown ? ` +${apps.length - shown} more` : '';
    let notHere = '';
    if (missing.length) {
      const head = `${names || more ? ' · ' : ''}not installed here: `;
      let listed = 0;
      for (const slug of missing) {
        const piece = `${listed ? ', ' : ''}${slug}`;
        if (Buffer.byteLength(`- ${names}${more}${head}${notHere}${piece}${tail}`) + 10 > APPS_LINE_MAX) break;
        notHere += piece;
        listed++;
      }
      const rest = missing.length - listed;
      notHere = listed ? `${head}${notHere}${rest ? ` +${rest} more` : ''}` : `${head.replace(/: $/, '')} ${missing.length}`;
    }
    const full = `- ${names}${more}${notHere}${tail}`;
    // The floor when nothing fits: the counts and the verb.
    return Buffer.byteLength(full) <= APPS_LINE_MAX ? full : `- ${apps.length} installed, ${missing.length} not installed here${tail}`;
  } catch {
    return null;
  }
}
