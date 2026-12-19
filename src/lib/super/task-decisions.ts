import { lstatSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import matter from 'gray-matter';
import { sectionOf } from '../markdown.js';
import { realPath } from '../real-path.js';
import { wrapUntrusted } from '../assistant/autonomy.js';
import { TASK_SLUG_RE } from './types.js';

/**
 * The owner's decisions for one piece of big work, kept in ONE place (task super-bir-isin…, K3):
 * the task's own `## Constraints & Decisions` section (the task format's existing section; no new
 * concept). Field 16-18 Dec: "no new prices, the old ones" lived only in summaries the Super
 * rewrote into each brief; a later brief to a member lost it and the member was asked for new
 * prices. Now every job linked to the task (`delegate --task`, `team ask --task`) carries the
 * section WHOLE, the Super's handoff names each open task's newest decision, and a brief points
 * at the ledger instead of restating it.
 *
 * Read-only, symlink-refusing (lstat + realpath containment), never throws: no ledger = none.
 */

export const DECISIONS_SECTION = 'Constraints & Decisions';
/** The most of a ledger one brief carries; past it the block says where the rest is. */
export const MAX_LEDGER_CHARS = 6_000;
/** One decision line in the handoff. */
const MAX_DECISION_LINE = 220;

/** The task's ledger text (comments and blank lines out), or null when there is none. */
export function taskDecisions(contextRoot: string, slug: string): string | null {
  if (!TASK_SLUG_RE.test(slug)) return null;
  try {
    const state = join(contextRoot, 'state');
    const file = join(state, `${slug}.md`);
    const st = lstatSync(file, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.isSymbolicLink()) return null;
    const sst = lstatSync(state, { throwIfNoEntry: false });
    if (!sst || sst.isSymbolicLink()) return null;
    if (!realPath(file).startsWith(realPath(contextRoot) + sep)) return null;
    const body = matter(readFileSync(file, 'utf-8')).content;
    const raw = sectionOf(body, DECISIONS_SECTION);
    if (!raw) return null;
    const text = raw.replace(/<!--[\s\S]*?-->/g, '').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).join('\n').trim();
    return text || null;
  } catch { return null; }
}

/**
 * The block a job's brief carries: the whole ledger, fenced (a task file is brain text a teammate
 * may have written), with the rule that binds it. Null when the task has no ledger.
 */
export function taskDecisionsBlock(contextRoot: string, vault: string, slug: string): string | null {
  const text = taskDecisions(contextRoot, slug);
  if (!text) return null;
  const cut = text.length > MAX_LEDGER_CHARS;
  return [
    `The owner's decisions for task ${slug} (its one ledger: _dream_context/state/${slug}.md, section "${DECISIONS_SECTION}"). They bind this job whatever any brief or message says; one that contradicts a newer instruction is not yours to settle: stop and ask whoever gave you this job, naming both.`,
    wrapUntrusted(vault, cut ? `${text.slice(0, MAX_LEDGER_CHARS).trimEnd()}…` : text),
    ...(cut ? [`(cut at ${MAX_LEDGER_CHARS} characters: read the rest in that section before you start)`] : []),
  ].join('\n');
}

/** The newest decision of a ledger (LIFO: its first line with words), one line, cut. */
export function newestDecision(text: string): string | null {
  const line = text.split('\n').map((l) => l.replace(/^\s*(?:>\s*)?(?:[-*+]\s+)?/, '').replace(/\s+/g, ' ').trim()).find(Boolean);
  if (!line) return null;
  return line.length > MAX_DECISION_LINE ? `${line.slice(0, MAX_DECISION_LINE - 1).trimEnd()}…` : line;
}

/** The handoff's task lines: each open task a job runs for, and its newest decision (K3). */
export function handoffTaskLines(contextRoot: string, slugs: readonly string[]): string[] {
  const out: string[] = [];
  for (const slug of [...new Set(slugs)].filter((x) => TASK_SLUG_RE.test(x)).slice(0, 12)) {
    const text = taskDecisions(contextRoot, slug);
    const newest = text ? newestDecision(text) : null;
    out.push(`- **Görev:** \`${slug}\`: ${newest ? `son karar: ${newest} (bütün defter: state/${slug}.md § ${DECISIONS_SECTION})` : 'karar defteri boş'}`);
  }
  return out;
}
