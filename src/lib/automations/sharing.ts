import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ensureGitignoreEntries, removeGitignoreEntries } from '../gitignore.js';
import {
  AGENTS_GITIGNORE_ENTRIES,
  AGENTS_GITIGNORE_ENTRIES_ROOT,
  AGENT_RULES_GITIGNORE_ENTRIES,
  AGENT_RULES_GITIGNORE_ENTRIES_ROOT,
  sharedAgentRulesNegations,
  sharedAgentRulesNegationsRoot,
  sharedAgentNegations,
  sharedAgentNegationsRoot,
} from '../agents/types.js';
import {
  AUTOMATIONS_GITIGNORE_ENTRIES,
  AUTOMATIONS_GITIGNORE_ENTRIES_ROOT,
  AUTOMATIONS_POSTS_GITIGNORE_ENTRIES,
  AUTOMATIONS_POSTS_GITIGNORE_ENTRIES_ROOT,
  AutomationError,
  negationIsEffective,
  sharedSlugNegations,
  sharedSlugNegationsRoot,
  shareOrderingProblems,
} from './types.js';

/**
 * The sharing engine — every `.gitignore` mutation for the private-by-default
 * automations feature lives here, in one lane, so no other module needs to
 * reason about ordering or dual-file (brain-relative + project-root-relative)
 * writes.
 *
 * Deliberately does NOT import store.ts (same wave, a sibling task's file):
 * every pure ordering predicate this module needs already lives in the frozen
 * types.ts contract (`negationIsEffective`, `shareOrderingProblems`,
 * `sharedSlugNegations[Root]`), and everything else this module needs to know
 * (which slugs are currently private) arrives as a parameter from the caller.
 */

const SHARE_COMMENT = 'dreamcontext automations — shared (published) automations';
const LOCK_STATE_COMMENT = 'dreamcontext automations — machine-local run state (never commit)';

/** Every negation line this subsystem writes starts with one of these — used
 *  only to LOCATE existing automations negations during a repair or a
 *  `listSharedSlugs` scan, never to validate a slug's shape (that's the
 *  store's job, out of scope here by the hard prohibition above). */
const BRAIN_NEGATION_PREFIX = '!automations/';
const ROOT_NEGATION_PREFIX = '!_dream_context/automations/';
const BRAIN_NEGATION_MANIFEST_RE = /^!automations\/([a-z0-9][a-z0-9-]*)\.md$/;
const ROOT_NEGATION_MANIFEST_RE = /^!_dream_context\/automations\/([a-z0-9][a-z0-9-]*)\.md$/;

export interface ShareResult {
  slug: string;
  shared: boolean;
  added: string[];
  removed: string[];
  /** True iff a broken (missing or misordered) base block was rewritten
   *  before this call's own negations were appended — see F2. */
  repairedOrdering: boolean;
}

export interface ShareOrderingCheck {
  ok: boolean;
  problems: string[];
}

function readGitignoreText(root: string): string {
  const path = join(root, '.gitignore');
  return existsSync(path) ? readFileSync(path, 'utf-8') : '';
}

/** Non-blank, non-comment lines, trimmed — a local duplicate of the same
 *  small filter kept private in types.ts. Not worth an import for four lines,
 *  and it keeps this module's only cross-import the frozen pure predicates it
 *  actually needs (the whole point of hoisting them there). */
function meaningfulLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
}

function slugsFromNegations(text: string, re: RegExp): string[] {
  const slugs: string[] = [];
  for (const line of meaningfulLines(text)) {
    const m = re.exec(line);
    if (m) slugs.push(m[1]);
  }
  return slugs;
}

function assertNonEmptySlug(slug: string): void {
  if (!slug || slug.trim().length === 0) {
    throw new AutomationError('sharing.ts: slug must be a non-empty string.');
  }
}

/**
 * Every ordering fault across BOTH governing `.gitignore` files (brain-relative
 * at `contextRoot`, project-root-relative at `dirname(contextRoot)` — the two
 * topologies the store's manifest-creation path writes so either can govern
 * depending on whether `_dream_context` is itself a git root or a subdirectory
 * of one). `ok: false` means at least one existing negation is silently
 * dropped by git right now (F2) — a share believed to be live is not.
 */
export function assertShareOrdering(contextRoot: string): ShareOrderingCheck {
  const projectRoot = dirname(contextRoot);
  const problems = [
    ...shareOrderingProblems(readGitignoreText(contextRoot), AUTOMATIONS_GITIGNORE_ENTRIES),
    ...shareOrderingProblems(readGitignoreText(projectRoot), AUTOMATIONS_GITIGNORE_ENTRIES_ROOT),
  ];
  return { ok: problems.length === 0, problems };
}

/**
 * Rebuild one `.gitignore`'s automations block into correct order: pulls every
 * base wildcard AND every existing automations negation out of wherever they
 * currently sit (however broken), then re-appends the wildcards first and the
 * SAME negations after — so every previously-shared slug survives the repair,
 * now guaranteed effective. Never invents or drops a negation; only relocates
 * what was already there.
 *
 * EXPORTED for the threads migration (0.28.0): adding a base wildcard to a
 * `.gitignore` that already carries negations is exactly the F2 failure this
 * function exists to prevent — a plain append puts the new wildcard BELOW
 * every existing negation, and git then silently drops all of them. The
 * migration therefore reaches this repair path, the same one
 * `shareAutomation` uses, rather than appending — which is why this is public
 * and not private.
 */
export function repairAutomationsBlock(
  root: string,
  baseEntries: readonly string[],
  negationPrefix: string,
  baseComment: string = LOCK_STATE_COMMENT,
): { removed: string[]; added: string[] } {
  const text = readGitignoreText(root);
  const existingNegations = meaningfulLines(text).filter((l) => l.startsWith(negationPrefix));

  const removed = removeGitignoreEntries(root, [...baseEntries, ...existingNegations]);

  const addedBase = ensureGitignoreEntries(root, [...baseEntries], { comment: baseComment });
  const addedNegations =
    existingNegations.length > 0
      ? ensureGitignoreEntries(root, existingNegations, { comment: SHARE_COMMENT })
      : [];

  return { removed, added: [...addedBase, ...addedNegations] };
}

/**
 * ONE governing `.gitignore`'s threads migration. Returns the lines it wrote,
 * empty when the file was already in its final state.
 *
 * Order of operations is the whole point:
 *   1. If the file carries no automations block at all, do NOTHING. A vault
 *      with no automations must not acquire the block from a migration — the
 *      creation path writes it when the first manifest is created, and
 *      conjuring it here would leave an ignore rule in a repo that never
 *      opted into the feature.
 *   2. Repair FIRST, so the new `automations/threads/*` wildcard lands with
 *      the other wildcards, ABOVE every existing negation. Appending it
 *      instead would sit it below them, and git drops a negation that precedes
 *      its wildcard with no error and no warning (F2).
 *   3. THEN backfill the fourth negation for every slug already shared. Those
 *      slugs were shared under a three-line negation set; the new wildcard
 *      would otherwise make their channel private while the frontmatter still
 *      says `shared: true` — the exact lie this subsystem's ordering rules
 *      exist to prevent, arriving by upgrade rather than by edit.
 */
function migrateThreadIgnoreOneRoot(
  root: string,
  baseEntries: readonly string[],
  negationPrefix: string,
  manifestRe: RegExp,
  threadNegation: (slug: string) => string,
): { path: string; added: string[] } | null {
  const path = join(root, '.gitignore');
  const text = readGitignoreText(root);
  const lines = meaningfulLines(text);
  // The block's signature is its manifest wildcard — the one entry that is
  // always present when the block exists and never present when it does not.
  const manifestWildcard = baseEntries.find((e) => e.endsWith('automations/*.md'));
  if (!manifestWildcard || !lines.includes(manifestWildcard)) return null;

  const sharedSlugs = slugsFromNegations(text, manifestRe);
  const threadsWildcard = baseEntries.find((e) => e.endsWith('automations/threads/*/*')) as string;
  const missingNegations = sharedSlugs.map(threadNegation).filter((l) => !lines.includes(l));
  const needsRepair =
    !lines.includes(threadsWildcard) || shareOrderingProblems(text, baseEntries).length > 0;

  if (!needsRepair && missingNegations.length === 0) return null;

  const added: string[] = [];
  if (needsRepair) added.push(...repairAutomationsBlock(root, baseEntries, negationPrefix).added);
  if (missingNegations.length > 0) {
    added.push(...ensureGitignoreEntries(root, missingNegations, { comment: SHARE_COMMENT }));
  }
  return { path, added };
}

/**
 * The 0.28.0 threads migration, across BOTH governing `.gitignore` files.
 *
 * Lives here rather than in `src/migrations/` because this module's standing
 * rule is that every `.gitignore` mutation for this subsystem happens in one
 * lane — the migration owns WHEN, this owns HOW.
 *
 * Idempotent: a second run finds the wildcard present, the ordering clean and
 * every shared slug negated, and writes nothing.
 */
export function migrateThreadIgnoreBlocks(contextRoot: string): { path: string; added: string[] }[] {
  const projectRoot = dirname(contextRoot);
  const results = [
    migrateThreadIgnoreOneRoot(
      contextRoot,
      AUTOMATIONS_GITIGNORE_ENTRIES,
      BRAIN_NEGATION_PREFIX,
      BRAIN_NEGATION_MANIFEST_RE,
      (slug) => sharedSlugNegations(slug)[3],
    ),
    migrateThreadIgnoreOneRoot(
      projectRoot,
      AUTOMATIONS_GITIGNORE_ENTRIES_ROOT,
      ROOT_NEGATION_PREFIX,
      ROOT_NEGATION_MANIFEST_RE,
      (slug) => sharedSlugNegationsRoot(slug)[3],
    ),
  ];
  return results.filter((r): r is { path: string; added: string[] } => r !== null);
}

const POSTS_COMMENT = 'dreamcontext threads — the owner\'s posts stay on this Mac (never commit)';

/**
 * Threads (plan threads C1, settled r3-critic-1): `automations/posts/*\/*` in BOTH governing
 * `.gitignore` files (brain-relative and project-root-relative), whether or not the vault has an
 * automations block. Never a negation: posts are not shared in phase 1, so the entry has no
 * ordering to keep and a plain idempotent append is the whole job. Returns the lines written.
 * Never throws (a `.gitignore` that is not a regular file is left alone and reported as nothing).
 */
export function ensurePostsIgnore(contextRoot: string): { path: string; added: string[] }[] {
  const out: { path: string; added: string[] }[] = [];
  const roots: [string, readonly string[]][] = [
    [contextRoot, AUTOMATIONS_POSTS_GITIGNORE_ENTRIES],
    [dirname(contextRoot), AUTOMATIONS_POSTS_GITIGNORE_ENTRIES_ROOT],
  ];
  for (const [root, entries] of roots) {
    try {
      const added = ensureGitignoreEntries(root, [...entries], { comment: POSTS_COMMENT });
      if (added.length > 0) out.push({ path: join(root, '.gitignore'), added });
    } catch { /* not a regular file: never written through */ }
  }
  return out;
}

/**
 * The upgrade step for installs from before Threads, the same ordered repair lane as
 * {@link migrateThreadIgnoreBlocks} (this module owns HOW; a migration owns WHEN). A vault with an
 * automations block, or one that already holds a posts folder, gains the posts entry in both
 * files; a vault with neither gains it on its first post (`appendPostEntry`). Idempotent.
 */
export function migratePostsIgnoreBlocks(contextRoot: string): { path: string; added: string[] }[] {
  const brainLines = meaningfulLines(readGitignoreText(contextRoot));
  const rootLines = meaningfulLines(readGitignoreText(dirname(contextRoot)));
  const hasBlock = brainLines.includes('automations/*.md') || rootLines.includes('_dream_context/automations/*.md');
  const hasPosts = existsSync(join(contextRoot, 'automations', 'posts'));
  if (!hasBlock && !hasPosts) return [];
  return ensurePostsIgnore(contextRoot);
}

/**
 * Publish ONE automation: append its three negation lines (manifest, cache
 * record, output directory) to both governing `.gitignore` files, AFTER
 * verifying (and if necessary repairing) that the base wildcard block fully
 * precedes every existing negation.
 *
 * Skipping the repair-first step is exactly how F2 happens: a negation
 * appended below a currently-fine wildcard block can still end up silently
 * ignored later if a prior edit already left the file misordered, or if
 * another slug's stray negation sits above the wildcards. So this always
 * leaves the file in a verified-effective order before adding anything new —
 * never appends into a block already known to be broken.
 */
export function shareAutomation(contextRoot: string, slug: string, opts: { agent?: string } = {}): ShareResult {
  assertNonEmptySlug(slug);
  const projectRoot = dirname(contextRoot);

  const check = assertShareOrdering(contextRoot); // MUST run first — F2.
  const removed: string[] = [];
  const repairAdded: string[] = [];
  let repairedOrdering = false;

  if (!check.ok) {
    // Repair only the file(s) that are actually broken — an already-healthy
    // gitignore is never rewritten just because its sibling is broken.
    if (shareOrderingProblems(readGitignoreText(contextRoot), AUTOMATIONS_GITIGNORE_ENTRIES).length > 0) {
      const r = repairAutomationsBlock(contextRoot, AUTOMATIONS_GITIGNORE_ENTRIES, BRAIN_NEGATION_PREFIX);
      removed.push(...r.removed);
      repairAdded.push(...r.added);
      repairedOrdering = true;
    }
    if (shareOrderingProblems(readGitignoreText(projectRoot), AUTOMATIONS_GITIGNORE_ENTRIES_ROOT).length > 0) {
      const r = repairAutomationsBlock(projectRoot, AUTOMATIONS_GITIGNORE_ENTRIES_ROOT, ROOT_NEGATION_PREFIX);
      removed.push(...r.removed);
      repairAdded.push(...r.added);
      repairedOrdering = true;
    }
  }

  const addedBrain = ensureGitignoreEntries(contextRoot, sharedSlugNegations(slug), { comment: SHARE_COMMENT });
  const addedRoot = ensureGitignoreEntries(projectRoot, sharedSlugNegationsRoot(slug), { comment: SHARE_COMMENT });

  // A shared automation whose agent stays private reaches a teammate with no
  // agent to run as, so sharing it shares the agent it runs as too.
  const agent = opts.agent ? shareAgent(contextRoot, opts.agent) : null;

  return {
    slug,
    shared: true,
    added: [...repairAdded, ...addedBrain, ...addedRoot, ...(agent?.added ?? [])],
    removed: [...removed, ...(agent?.removed ?? [])],
    repairedOrdering: repairedOrdering || (agent?.repairedOrdering ?? false),
  };
}

/**
 * Un-publish ONE automation: remove its three negation lines from both
 * governing `.gitignore` files. Does NOT rewrite git history — anything
 * already committed and pushed under the old negation remains on every
 * machine that pulled it. The caller (the CLI's `unshare` verb) is
 * responsible for warning the user of that in plain language; this function
 * only performs the mechanical removal.
 */
export function unshareAutomation(contextRoot: string, slug: string): ShareResult {
  assertNonEmptySlug(slug);
  const projectRoot = dirname(contextRoot);

  const removedBrain = removeGitignoreEntries(contextRoot, sharedSlugNegations(slug));
  const removedRoot = removeGitignoreEntries(projectRoot, sharedSlugNegationsRoot(slug));

  return {
    slug,
    shared: false,
    added: [],
    removed: [...removedBrain, ...removedRoot],
    repairedOrdering: false,
  };
}

/**
 * Slugs currently negated in EITHER governing `.gitignore`, AND whose
 * negation is actually EFFECTIVE there (`negationIsEffective` — presence
 * alone is not enough, see F2). This is the ground truth of what actually
 * publishes, not what the frontmatter or the mere existence of a negation
 * line claims.
 *
 * Union across the two files, not intersection: only one topology is ever
 * "live" for a given git root, and this module cannot detect which — so the
 * safe direction on ambiguity is to report a slug as shared rather than
 * under-report it as private.
 */
export function listSharedSlugs(contextRoot: string): string[] {
  const projectRoot = dirname(contextRoot);
  const brainText = readGitignoreText(contextRoot);
  const rootText = readGitignoreText(projectRoot);

  const candidates = new Set<string>([
    ...slugsFromNegations(brainText, BRAIN_NEGATION_MANIFEST_RE),
    ...slugsFromNegations(rootText, ROOT_NEGATION_MANIFEST_RE),
  ]);

  const shared: string[] = [];
  for (const slug of candidates) {
    const brainEffective = negationIsEffective(brainText, sharedSlugNegations(slug)[0], AUTOMATIONS_GITIGNORE_ENTRIES);
    const rootEffective = negationIsEffective(
      rootText,
      sharedSlugNegationsRoot(slug)[0],
      AUTOMATIONS_GITIGNORE_ENTRIES_ROOT,
    );
    if (brainEffective || rootEffective) shared.push(slug);
  }
  return shared.sort();
}

/**
 * Auto-repair the UNSAFE drift direction (S3): remove any negation still on
 * disk for a slug whose manifest flag is `false`. Content leaving the machine
 * while the user believes it is private does not fail safe, so this needs no
 * confirmation — unlike the opposite drift (flag true, negation missing),
 * which only warns. Returns every line actually removed so the caller can
 * print it — repair is announced, never silent.
 */
export function pruneStrayNegations(contextRoot: string, privateSlugs: string[]): string[] {
  const projectRoot = dirname(contextRoot);
  const removed: string[] = [];
  for (const slug of privateSlugs) {
    removed.push(...removeGitignoreEntries(contextRoot, sharedSlugNegations(slug)));
    removed.push(...removeGitignoreEntries(projectRoot, sharedSlugNegationsRoot(slug)));
  }
  return removed;
}

// ─── Agents: their own block, their own ordering check ──────────────────────
//
// `agents/*.md` is a separate block, never appended to the automations base list
// (appending a wildcard below existing negations makes `negationIsEffective`
// report every one of them as broken). It has ONE wildcard, so
// `shareOrderingProblems` — which scopes by the base entries' longest common
// prefix, here the whole wildcard — would never flag an agents negation at all.
// The check below is written for this block instead.

const AGENT_SHARE_COMMENT = 'dreamcontext agents — shared (published) agents';
const AGENT_BASE_COMMENT = 'dreamcontext agents — private by default (shared ones are negated below)';
const AGENT_BRAIN_NEGATION_PREFIX = '!agents/';
const AGENT_ROOT_NEGATION_PREFIX = '!_dream_context/agents/';
const AGENT_BRAIN_NEGATION_RE = /^!agents\/([a-z0-9][a-z0-9-]*)\.md$/;
const AGENT_ROOT_NEGATION_RE = /^!_dream_context\/agents\/([a-z0-9][a-z0-9-]*)\.md$/;
const RULES_SUFFIX = '.rules.json';
const AGENT_RULES_BASE_COMMENT = 'dreamcontext agents — member rules, private by default (shared ones are negated below)';
const AGENT_RULES_SHARE_COMMENT = 'dreamcontext agents — shared members\' rules';

/** Every agents negation in `text` that git would silently drop: one with the
 *  agents wildcard at or after it. */
export function agentShareOrderingProblems(text: string, baseEntries: readonly string[], prefix: string, suffix = '.md'): string[] {
  // `.md` negations answer to `agents/*.md`, `.rules.json` ones to the member-rules block.
  const ofBlock = (line: string): boolean => (suffix === '.md' ? line.endsWith('.md') : line.endsWith(suffix));
  return meaningfulLines(text)
    .filter((line) => line.startsWith(prefix) && ofBlock(line))
    .filter((line) => !negationIsEffective(text, line, baseEntries))
    .map((line) => `"${line}" is positioned before its base wildcard and will be silently ignored by git.`);
}

/** The agents-block ordering faults across BOTH governing `.gitignore` files. */
export function assertAgentShareOrdering(contextRoot: string): ShareOrderingCheck {
  const problems = [
    ...agentShareOrderingProblems(readGitignoreText(contextRoot), AGENTS_GITIGNORE_ENTRIES, AGENT_BRAIN_NEGATION_PREFIX),
    ...agentShareOrderingProblems(readGitignoreText(dirname(contextRoot)), AGENTS_GITIGNORE_ENTRIES_ROOT, AGENT_ROOT_NEGATION_PREFIX),
    ...agentShareOrderingProblems(readGitignoreText(contextRoot), AGENT_RULES_GITIGNORE_ENTRIES, AGENT_BRAIN_NEGATION_PREFIX, RULES_SUFFIX),
    ...agentShareOrderingProblems(readGitignoreText(dirname(contextRoot)), AGENT_RULES_GITIGNORE_ENTRIES_ROOT, AGENT_ROOT_NEGATION_PREFIX, RULES_SUFFIX),
  ];
  return { ok: problems.length === 0, problems };
}

/**
 * Publish ONE agent file: repair the agents block first if it is misordered (so
 * a negation is never appended into a block already known to be broken), then
 * append the agent's negation to both governing `.gitignore` files.
 * `.gitignore` only — the `shared` flag is the store's `setAgentShared`.
 */
export function shareAgent(contextRoot: string, slug: string): ShareResult {
  assertNonEmptySlug(slug);
  const projectRoot = dirname(contextRoot);
  const removed: string[] = [];
  const added: string[] = [];
  let repairedOrdering = false;
  const roots: [string, readonly string[], string][] = [
    [contextRoot, AGENTS_GITIGNORE_ENTRIES, AGENT_BRAIN_NEGATION_PREFIX],
    [projectRoot, AGENTS_GITIGNORE_ENTRIES_ROOT, AGENT_ROOT_NEGATION_PREFIX],
  ];
  for (const [root, base, prefix] of roots) {
    if (agentShareOrderingProblems(readGitignoreText(root), base, prefix).length > 0) {
      const r = repairAutomationsBlock(root, base, prefix, AGENT_BASE_COMMENT);
      removed.push(...r.removed);
      added.push(...r.added);
      repairedOrdering = true;
    }
  }
  added.push(...ensureGitignoreEntries(contextRoot, sharedAgentNegations(slug), { comment: AGENT_SHARE_COMMENT }));
  added.push(...ensureGitignoreEntries(projectRoot, sharedAgentNegationsRoot(slug), { comment: AGENT_SHARE_COMMENT }));
  added.push(...shareAgentRules(contextRoot, slug));
  return { slug, shared: true, added, removed, repairedOrdering };
}

/**
 * A shared member's rules travel with it (D1): the member-rules base block exists, and the
 * member's negation sits after it in both governing files. Idempotent (`update` runs it for every
 * member already shared). Returns the lines written.
 */
export function shareAgentRules(contextRoot: string, slug: string): string[] {
  assertNonEmptySlug(slug);
  const projectRoot = dirname(contextRoot);
  const added: string[] = [];
  const roots: [string, readonly string[], string[]][] = [
    [contextRoot, AGENT_RULES_GITIGNORE_ENTRIES, sharedAgentRulesNegations(slug)],
    [projectRoot, AGENT_RULES_GITIGNORE_ENTRIES_ROOT, sharedAgentRulesNegationsRoot(slug)],
  ];
  for (const [root, base, negation] of roots) {
    added.push(...ensureGitignoreEntries(root, [...base], { comment: AGENT_RULES_BASE_COMMENT }));
    const text = readGitignoreText(root);
    if (meaningfulLines(text).includes(negation[0]!) && !negationIsEffective(text, negation[0]!, base)) {
      // Misordered (base after it): move the negation below the base.
      removeGitignoreEntries(root, negation);
    }
    added.push(...ensureGitignoreEntries(root, negation, { comment: AGENT_RULES_SHARE_COMMENT }));
  }
  return added;
}

/** Un-publish ONE agent file. Like `unshareAutomation`, never rewrites history.
 *  Refusing while a SHARED automation still runs as the agent is the caller's
 *  check (it needs the store, which this module does not import). */
export function unshareAgent(contextRoot: string, slug: string): ShareResult {
  assertNonEmptySlug(slug);
  const removed = [
    ...removeGitignoreEntries(contextRoot, sharedAgentNegations(slug)),
    ...removeGitignoreEntries(dirname(contextRoot), sharedAgentNegationsRoot(slug)),
    ...removeGitignoreEntries(contextRoot, sharedAgentRulesNegations(slug)),
    ...removeGitignoreEntries(dirname(contextRoot), sharedAgentRulesNegationsRoot(slug)),
  ];
  return { slug, shared: false, added: [], removed, repairedOrdering: false };
}

/** Agent slugs whose negation is present AND effective in either governing
 *  `.gitignore` — what actually publishes. Union across the two files, as
 *  {@link listSharedSlugs}. */
export function listSharedAgentSlugs(contextRoot: string): string[] {
  const brainText = readGitignoreText(contextRoot);
  const rootText = readGitignoreText(dirname(contextRoot));
  const candidates = new Set<string>([
    ...slugsFromNegations(brainText, AGENT_BRAIN_NEGATION_RE),
    ...slugsFromNegations(rootText, AGENT_ROOT_NEGATION_RE),
  ]);
  const shared: string[] = [];
  for (const slug of candidates) {
    if (
      negationIsEffective(brainText, sharedAgentNegations(slug)[0], AGENTS_GITIGNORE_ENTRIES) ||
      negationIsEffective(rootText, sharedAgentNegationsRoot(slug)[0], AGENTS_GITIGNORE_ENTRIES_ROOT)
    ) {
      shared.push(slug);
    }
  }
  return shared.sort();
}
