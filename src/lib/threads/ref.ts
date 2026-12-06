import { join } from 'node:path';
import { listVaults, type Vault } from '../vaults.js';
import { isPostAuthor, isPostId, isPostRecord, readPostRecord, readThread } from '../automations/threads.js';

/**
 * Threads (plan threads C2): a post's address, `<vault>:<author>:<postId>`.
 *
 * Parsed STRICTLY: the vault is a registered vault name (`listVaults()`, which never holds a
 * reserved vault such as the Global team home), the string is split at its FIRST TWO colons (the
 * ISO stamp after them holds colons of its own), the author is `_super` or a safe slug, and the
 * post id is a full ISO stamp. Anything else is null: a ref never names a path.
 */

export interface PostRef {
  vault: string;
  author: string;
  postId: string;
}

export interface ResolvedPostRef {
  /** The vault's context root (`<project>/_dream_context`). */
  root: string;
  author: string;
  postId: string;
  vault: string;
  /** `post`: a record in `automations/posts/<author>/`. `run`: a legacy run thread
   *  (`automations/threads/<slug>/`, its run id the post id). */
  source: 'post' | 'run';
}

/** `<vault>:<author>:<postId>`. Does not check that it names anything. */
export function formatRef(vault: string, author: string, postId: string): string {
  return `${vault}:${author}:${postId}`;
}

/** The pieces of a ref, without the registry check (the feed builds refs from registered vaults). */
export function splitRef(s: unknown): PostRef | null {
  if (typeof s !== 'string' || s.length > 400 || /[\n\r\0]/.test(s)) return null;
  const a = s.indexOf(':');
  if (a <= 0) return null;
  const b = s.indexOf(':', a + 1);
  if (b <= a + 1) return null;
  const vault = s.slice(0, a);
  const author = s.slice(a + 1, b);
  const postId = s.slice(b + 1);
  if (vault !== vault.trim() || !isPostAuthor(author) || !isPostId(postId)) return null;
  return { vault, author, postId };
}

function registered(name: string, home?: string): Vault | null {
  return listVaults(home).find((v) => v.name === name) ?? null;
}

/** A ref naming a REGISTERED vault, a valid author and a full ISO stamp; else null. */
export function parseRef(s: unknown, home?: string): PostRef | null {
  const p = splitRef(s);
  if (!p) return null;
  return registered(p.vault, home) ? p : null;
}

/**
 * Where a ref's record lives: the registered vault's context root, and whether it is a post
 * record or a legacy run thread. Null when the vault is not registered or the ref names nothing.
 * A run of the same author and stamp wins: a post id never equals a run's fire time unless it is
 * that run's overlay record (the owner's text and hand-off lines under a run post).
 */
export function resolvePostRef(ref: unknown, home?: string): ResolvedPostRef | null {
  const p = splitRef(ref);
  if (!p) return null;
  const v = registered(p.vault, home);
  if (!v) return null;
  const root = join(v.path, '_dream_context');
  // A legacy run post first: its run id is the post id, and the owner's words under it live in an
  // overlay record of the same id in the posts folder (`appendPostEntry`), which must not turn it
  // into a session post. A main Super never has runs.
  if (p.author !== '_super' && runExists(root, p.author, p.postId)) {
    return { root, author: p.author, postId: p.postId, vault: v.name, source: 'run' };
  }
  if (isPostRecord(readPostRecord(root, p.author, p.postId, home))) {
    return { root, author: p.author, postId: p.postId, vault: v.name, source: 'post' };
  }
  return null;
}


function runExists(root: string, slug: string, runId: string): boolean {
  try {
    return readThread(root, slug, { runId, fromDay: dayBefore(runId) }).length > 0;
  } catch {
    return false;
  }
}

/** A run's entries cannot sit in a day file older than the day before its fire (local dates). */
function dayBefore(iso: string): string {
  const d = new Date(Date.parse(iso) - 36 * 60 * 60 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
