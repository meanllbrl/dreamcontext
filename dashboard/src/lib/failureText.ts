import { RequestError } from '../api/client';
import { isDesktop } from './desktop';

/** The refusals of a click that needs the owner's own key (ownerPost / the Origin gate). */
const OWNER_REFUSALS = new Set(['owner_key_required', 'owner_page_only']);

/**
 * A route's refusal in the owner's own language: its `error` code picks the words (`err.<code>`
 * in the EN and TR tables), never the route's English `message` (client.ts: a UI matching on
 * a route's wording breaks when the route rewords itself). An unknown code, or a failure that
 * is not a route's refusal, gets the caller's fallback line.
 *
 * In the Mac app an owner-key refusal is the owner's own click refused: this window holds no key
 * the server knows (a shell older than the page, a server it did not start). Only reopening
 * mends that, so he reads the reopen line (`err.owner_reopen`), never "only the Mac app can"
 * (2026-11-09, client.ts ownerPost). A browser tab reads the "only in the Mac app" line.
 */
export function failureText(
  e: unknown,
  t: (key: string) => string,
  fallback: string,
  inApp: boolean = isDesktop(),
): string {
  if (!(e instanceof RequestError) || !e.code) return fallback;
  const key = inApp && OWNER_REFUSALS.has(e.code) ? 'err.owner_reopen' : `err.${e.code}`;
  const text = t(key);
  return text === key ? fallback : text;
}
