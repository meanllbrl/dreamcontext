/**
 * A Super routine's single-use post grant (slack-uye-botlari C5). A Super routine has no runner of
 * its own: the schedule sweep hands its job to the Super's session, and the Super reports with
 * `dreamcontext automations post <slug> <text>`. Only a fire the sweep handed over may reach the
 * routine's outward places (`post`), and only once:
 *
 * - The sweep MINTS one grant per handed-over fire of a routine with an approved `post`:
 *   `~/.dreamcontext/access/<scope>/post-grants/<slug>.<fire ms>.json`, `{ slug, fireIso, exp }`,
 *   0600, live 6 hours. A failed hand-over revokes it.
 * - `automations post` CONSUMES a live grant of that slug by renaming its file to `.used` BEFORE
 *   it sends: the rename is atomic, so of two processes posting at once exactly one wins, and a
 *   second post of the same fire finds nothing. No grant: the Threads entry is written as always
 *   and nothing goes outward.
 *
 * A grant names a routine and a fire, never a token, a channel or a text. Kept risk (r3 security):
 * within a grant's 6 h a turn the Super makes for someone else (a pressed room request) could
 * spend that routine's grant with its own words; it goes once, only to the owner-approved places.
 */
import { lstatSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { accessBase } from '../access/profiles.js';
import { readJsonUnder, scopeOfContextRoot, writeJsonUnder } from '../telegram/config.js';
import { checkApproval } from './registry.js';
import { buildRoutinePosts, type RoutinePlaceResult, type RoutinePostInput } from './routine-posts.js';
import { postOf, type AutomationManifest } from './types.js';
import { causeFromError, causeLine, causeNext } from '../failure-cause.js';

/** How long a handed-over fire may post. */
export const POST_GRANT_TTL_MS = 6 * 3_600_000;

const SCOPE_RE = /^(?:[0-9a-f]{16}|global)$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const FILE_RE = /^([a-z0-9][a-z0-9-]{0,99})\.(\d{1,15})\.json$/;

export interface PostGrant { v: 1; slug: string; fireIso: string; exp: number }

function dirOf(scope: string, home: string): string {
  if (!SCOPE_RE.test(scope)) throw new Error('invalid scope');
  return join(accessBase(home), scope, 'post-grants');
}

function fileOf(scope: string, slug: string, fireIso: string, home: string): string {
  const ms = Date.parse(fireIso);
  if (!SLUG_RE.test(slug) || !Number.isFinite(ms) || ms < 0) throw new Error('invalid grant');
  return join(dirOf(scope, home), `${slug}.${ms}.json`);
}

function isGrant(v: unknown, slug: string): v is PostGrant {
  const g = v as Record<string, unknown> | null;
  return !!g && g.v === 1 && g.slug === slug && typeof g.fireIso === 'string' && Number.isFinite(Date.parse(g.fireIso)) && typeof g.exp === 'number';
}

/** One grant for one handed-over fire (the schedule sweep is the only caller). */
export function mintPostGrant(scope: string, slug: string, fireIso: string, now: number = Date.now(), home: string = homedir()): void {
  const file = fileOf(scope, slug, fireIso, home);
  const grant: PostGrant = { v: 1, slug, fireIso, exp: now + POST_GRANT_TTL_MS };
  writeJsonUnder(accessBase(home), file, grant, home);
  sweepPostGrants(scope, now, home);
}

/** The fire was not handed over after all: its grant goes. */
export function revokePostGrant(scope: string, slug: string, fireIso: string, home: string = homedir()): void {
  try { unlinkSync(fileOf(scope, slug, fireIso, home)); } catch { /* none */ }
}

/**
 * A live grant of this routine taken for one post, or null. The newest fire first; a file that is
 * not a plain file, not ours or expired is skipped (an expired one is removed).
 */
export function consumePostGrant(scope: string, slug: string, now: number = Date.now(), home: string = homedir()): PostGrant | null {
  if (!SLUG_RE.test(slug)) return null;
  const dir = dirOf(scope, home);
  let names: string[];
  try {
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return null;
    names = readdirSync(dir);
  } catch { return null; }
  const mine = names
    .map((n) => ({ n, m: FILE_RE.exec(n) }))
    .filter((x): x is { n: string; m: RegExpExecArray } => !!x.m && x.m[1] === slug)
    .sort((a, b) => Number(b.m[2]) - Number(a.m[2]));
  for (const { n } of mine) {
    const file = join(dir, n);
    const r = readJsonUnder(accessBase(home), file);
    if (!r.ok || !isGrant(r.value, slug)) continue;
    if (r.value.exp <= now) { try { unlinkSync(file); } catch { /* another sweep */ } continue; }
    // The one winner: whoever renames the file first. Anyone else finds it gone.
    try { renameSync(file, `${file.slice(0, -'.json'.length)}.used`); } catch { continue; }
    return r.value;
  }
  return null;
}

/** A grant of this routine already spent for a fire still in its window: a later post of that fire
 *  goes nowhere outward, and is told so (a file in a second post is the usual case). */
export function spentPostGrant(scope: string, slug: string, now: number = Date.now(), home: string = homedir()): boolean {
  if (!SLUG_RE.test(slug)) return false;
  let names: string[];
  try { names = readdirSync(dirOf(scope, home)); } catch { return false; }
  return names.some((n) => {
    const m = /^([a-z0-9][a-z0-9-]{0,99})\.(\d{1,15})\.used$/.exec(n);
    return !!m && m[1] === slug && now - Number(m[2]) <= POST_GRANT_TTL_MS;
  });
}

/** Expired grants and spent ones older than a day go. */
export function sweepPostGrants(scope: string, now: number = Date.now(), home: string = homedir()): void {
  const dir = dirOf(scope, home);
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    const m = /^[a-z0-9][a-z0-9-]{0,99}\.(\d{1,15})\.(json|used)$/.exec(n);
    if (!m) continue;
    const fireMs = Number(m[1]);
    const old = m[2] === 'json' ? now - fireMs > POST_GRANT_TTL_MS * 2 : now - fireMs > 24 * 3_600_000;
    if (old) { try { unlinkSync(join(dir, n)); } catch { /* gone */ } }
  }
}

/**
 * A Super routine's result to its approved outward places, once per handed-over fire: only a
 * `target: super` routine with an approved `post` whose live grant this call spends. Anything else
 * (a member's routine, a turn with no fire) goes nowhere outward and says `none`; a second post of
 * a fire whose result already went says `spent`. A send failure is `failed` (the Threads entry is
 * already written by the caller). `report` says, place by place, what landed (the post's `files`
 * too) and why anything did not.
 */
export async function postSuperRoutineResult(
  contextRoot: string,
  manifest: AutomationManifest,
  text: string,
  opts: Pick<RoutinePostInput, 'home' | 'fetchImpl' | 'slackFetch' | 'log' | 'files'> & { now?: number } = {},
): Promise<{ outcome: 'sent' | 'none' | 'spent' | 'failed'; report: RoutinePlaceResult[]; why?: string }> {
  const none = { outcome: 'none' as const, report: [] };
  const places = postOf(manifest.post ?? []);
  if (manifest.target !== 'super' || places.length === 0) return none;
  const home = opts.home ?? homedir();
  const now = opts.now ?? Date.now();
  if (!checkApproval(dirname(contextRoot), manifest, opts.home, 'run').approved) return none;
  const scope = scopeOfContextRoot(contextRoot);
  const grant = consumePostGrant(scope, manifest.slug, now, home);
  if (!grant) return { outcome: spentPostGrant(scope, manifest.slug, now, home) ? 'spent' : 'none', report: [] };
  const send = buildRoutinePosts({ contextRoot, slug: manifest.slug, title: manifest.title, agent: null, post: places, status: 'ok', summary: text, home, ...(opts.files?.length ? { files: opts.files } : {}), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.slackFetch ? { slackFetch: opts.slackFetch } : {}), ...(opts.log ? { log: opts.log } : {}) });
  if (!send) return none;
  try { return { outcome: 'sent', report: await send() }; } catch (err) {
    // Never a bare "failed": the step, the status or system message, and what to do next.
    const c = causeFromError(err, { what: 'the routine\'s places' });
    return { outcome: 'failed', report: [], why: `${causeLine(c)}. ${causeNext(c)}` };
  }
}
