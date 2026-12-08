import { isSafeAutomationSlug } from '../agents/slot.js';

/**
 * The SHAPE of a Threads post address, with no store behind it: who may author a post, what a
 * post id looks like, and how a `<vault>:<author>:<postId>` ref splits. A leaf on purpose.
 *
 * `super/store.ts` checks a thread job's ref with `splitRef`, and `super/store.ts` is loaded by
 * almost everything (the test setup, the session hooks). When that check came from
 * `threads/ref.ts`, which reads posts through `automations/threads.ts`, loading the Super store
 * loaded the automation, agent and task stores, the sleep command and git sync with it: ~520
 * modules, every test's `vi.mock` of those arrived too late, and two test files went red. Keep
 * this file free of stores; `threads/ref.ts` and `automations/threads.ts` re-export from it.
 */

/** The project's main Super's author folder. */
export const SUPER_POST_AUTHOR = '_super';

/** The owner's own channel messages (Threads, written only by `sayToChannel` behind the owner proof). */
export const OWNER_POST_AUTHOR = '_owner';

/** May `author` name a posts folder? `_super`, `_owner`, or a safe member slug. */
export function isPostAuthor(author: string): boolean {
  return author === SUPER_POST_AUTHOR || author === OWNER_POST_AUTHOR || isSafeAutomationSlug(author);
}

/** A post id: a full ISO stamp (`Date#toISOString`). */
export const POST_ID_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export function isPostId(s: string): boolean {
  return typeof s === 'string' && POST_ID_PATTERN.test(s) && !Number.isNaN(Date.parse(s));
}

export interface PostRef {
  vault: string;
  author: string;
  postId: string;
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
