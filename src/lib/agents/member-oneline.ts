import { AutomationError } from '../automations/types.js';
import { readFileSync } from 'node:fs';
import matter from 'gray-matter';
import { assertRegularFile, rewriteManifestText } from '../automations/store.js';
import { parseManifestFrontmatter, readManifestFrontmatter } from './slot.js';
import { assertOwned } from './owner.js';
import { getAgent } from './store.js';

/**
 * A member's one line "what it does" (plan uye-profil A, owner 28 Nov): the panel's head shows it
 * under the name and role. It is the frontmatter key `summary`, written only by the owner (the
 * Profile's About row) or `agents edit --summary`; never derived from the prompt, which is the
 * member's job text and, for a routine-member, a script's recipe. Unhashed: it changes nothing a
 * run does, so a write needs no re-approval (as `reports_to` and `team`).
 */

/** The longest summary kept: one line in the head, two at most. */
export const SUMMARY_MAX_CHARS = 200;

/** A value read as one clean line, or null when it is empty or not a string. */
export function normalizeSummary(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const line = v.replace(/\s+/g, ' ').trim();
  return line ? line.slice(0, SUMMARY_MAX_CHARS) : null;
}

/** The summary of the manifest at `path` (symlinks and unreadable files read as none). */
export function readMemberSummary(path: string | null | undefined): string | null {
  if (!path) return null;
  return normalizeSummary(readManifestFrontmatter(path)?.data.summary);
}

/** Set (or with null / '' remove) a member's summary. Refused for a member that is not his. */
export function setMemberSummary(contextRoot: string, slug: string, summary: string | null): string | null {
  const agent = getAgent(contextRoot, slug);
  if (!agent) throw new AutomationError(`No agent named "${slug}" in this project.`);
  assertOwned({ owner: agent.owner }, agent.title || slug);
  if (typeof summary === 'string' && summary.replace(/\s+/g, ' ').trim().length > SUMMARY_MAX_CHARS) {
    throw new AutomationError(`A summary is one line of at most ${SUMMARY_MAX_CHARS} characters.`);
  }
  const next = normalizeSummary(summary);
  assertRegularFile(agent.path);
  const { data, content } = parseManifestFrontmatter(readFileSync(agent.path, 'utf-8'));
  const fields: Record<string, unknown> = { ...data };
  if (next) fields.summary = next;
  else delete fields.summary;
  rewriteManifestText(agent.path, matter.stringify(content, fields));
  return readMemberSummary(agent.path);
}
