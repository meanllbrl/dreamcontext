import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { realPath } from './real-path.js';
import { MEMORY_V2_MIN_VERSION } from './memory-version.js';

/**
 * The team warning an older CLI shows (plan hafiza-v2-ayar, D9/C9).
 *
 * A V2 brain's soul carries one block right after its frontmatter:
 *   <!-- dc:requires -->Update needed: ...<!-- /dc:requires -->
 * No released CLI strips this marker (0.50.0-0.50.2 show the whole soul, 0.50.3-0.50.5 strip only
 * `dc:update-notice`), so every older snapshot shows the line and its agent tells the user once.
 * This CLI and later strip the block from every render and show their own pinned line instead.
 * Written only after the V2 mark (D6.7); a V2-capable SessionStart rewrites it when it went missing.
 */

export const REQUIRES_OPEN = '<!-- dc:requires -->';
export const REQUIRES_CLOSE = '<!-- /dc:requires -->';

/** The line an older CLI shows, naming the version it needs. English: the app's language. */
export function requiresLine(requires: string = MEMORY_V2_MIN_VERSION): string {
  return `Update needed: this project's memory moved to V2 and needs dreamcontext ${requires} or newer (Settings › General › Software update). Until then everything keeps working. Tell the user this once at the start of the chat.`;
}

export const REQUIRES_LINE = requiresLine(MEMORY_V2_MIN_VERSION);

const BLOCK_RE = /[ \t]*<!-- dc:requires -->[\s\S]*?<!-- \/dc:requires -->[ \t]*\r?\n?/g;

/** The text without the requires block; unchanged when there is none. */
export function stripRequiresNotice(text: string): string {
  if (!text.includes(REQUIRES_OPEN)) return text;
  return text.replace(BLOCK_RE, '');
}

/** The text carries a requires block (open and close markers). */
export function hasRequiresNotice(text: string): boolean {
  const i = text.indexOf(REQUIRES_OPEN);
  return i >= 0 && text.indexOf(REQUIRES_CLOSE, i) > i;
}

/** The one block line for `requires`. */
export function requiresBlock(requires: string = MEMORY_V2_MIN_VERSION): string {
  return `${REQUIRES_OPEN}${requiresLine(requires)}${REQUIRES_CLOSE}`;
}

/** Insert or replace the block in `text`: right after the frontmatter, else at the top. */
export function withRequiresNotice(text: string, requires: string = MEMORY_V2_MIN_VERSION): string {
  const block = requiresBlock(requires);
  const body = stripRequiresNotice(text);
  const fm = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(body);
  if (fm) {
    const head = body.slice(0, fm[0].length);
    const rest = body.slice(fm[0].length);
    return `${head}${fm[1] ? '' : '\n'}${block}\n${rest}`;
  }
  return `${block}\n${body}`;
}

export type SetRequiresResult = 'written' | 'unchanged' | 'missing' | 'refused' | 'raced';

/**
 * Put the block into `core/0.soul.md` of the brain at `root` (idempotent). Refuses a soul that is a
 * link, not a regular file, or leaves the vault. Re-reads the soul just before the write and writes
 * only when it is unchanged since the first read, so an edit landing at the same moment (a sleep
 * agent) is never overwritten ('raced': the next SessionStart tries again). Never throws.
 */
export function setRequiresNotice(root: string, requires: string = MEMORY_V2_MIN_VERSION): SetRequiresResult {
  const soul = join(root, 'core', '0.soul.md');
  try {
    const st = lstatSync(soul);
    if (st.isSymbolicLink() || !st.isFile()) return 'refused';
    const r = realPath(root);
    const q = realPath(soul);
    if (!(q === r || q.startsWith(r + sep))) return 'refused';
  } catch {
    return 'missing';
  }
  try {
    const before = readFileSync(soul, 'utf-8');
    const next = withRequiresNotice(before, requires);
    if (next === before) return 'unchanged';
    const tmp = `${soul}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, next, 'utf-8');
    if (readFileSync(soul, 'utf-8') !== before) {
      try { unlinkSync(tmp); } catch { /* the temp name is unique; a leftover is harmless */ }
      return 'raced';
    }
    renameSync(tmp, soul);
    return 'written';
  } catch {
    return 'refused';
  }
}
