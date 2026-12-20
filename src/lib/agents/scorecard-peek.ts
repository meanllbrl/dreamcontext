import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { localDir } from '../local-store.js';
import type { Lesson, MemberCard, Rating } from './scorecard.js';

/**
 * The project's scorecard file, read and never written (plan puan-hafiza D8, C4): what the memory
 * index, the hook and the sleep packet read. Unlike the store's own reader it keeps no `.damaged`
 * copy (a reader on a hot path never writes) and it loads nothing of the store, so the hook stays
 * light. A symlink (the file or its folder), a path outside `~/.dreamcontext/local`, a damaged or
 * foreign file: null. Never throws.
 */

export const PROJECT_SCORECARD_FILE = 'agent-scorecards.json';

/** The project's scorecard file path (it may not exist). */
export function projectScorecardPath(projectRoot: string, home: string = homedir()): string {
  return join(localDir(projectRoot, home), PROJECT_SCORECARD_FILE);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Only what a reader of ratings needs, each field of its type. */
function peekNormalize(raw: unknown): MemberCard {
  const c = isObj(raw) ? raw : {};
  const ratings: Record<string, Rating> = {};
  for (const [k, r] of Object.entries(isObj(c.ratings) ? c.ratings : {})) {
    if (isObj(r) && typeof r.stars === 'number' && Number.isFinite(r.stars)) ratings[k] = r as unknown as Rating;
  }
  const lessons = (Array.isArray(c.lessons) ? c.lessons : [])
    .filter((l): l is Lesson => isObj(l) && typeof l.id === 'string' && typeof l.text === 'string' && typeof l.run === 'string');
  return {
    criteria: [], ratings, checks: {}, lessons, goal: null, watch: [], usedQuoteTurns: [], telegramAsks: {},
  };
}

/** Every card of the project's file (members and `super`), or null. */
export function readCardNoWrite(projectRoot: string, home: string = homedir()): { members: Record<string, MemberCard> } | null {
  try {
    const dir = localDir(projectRoot, home);
    const file = join(dir, PROJECT_SCORECARD_FILE);
    const dst = lstatSync(dir);
    if (dst.isSymbolicLink() || !dst.isDirectory()) return null;
    const st = lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const base = realpathSync(join(home, '.dreamcontext', 'local'));
    if (!realpathSync(file).startsWith(base + sep)) return null;
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as { v?: unknown; members?: unknown };
    if (parsed?.v !== 1 || !isObj(parsed.members)) return null;
    const members: Record<string, MemberCard> = {};
    for (const [slug, raw] of Object.entries(parsed.members)) {
      if (/^[a-z0-9][a-z0-9-]*$/.test(slug) && !slug.includes('--') && !slug.endsWith('-')) members[slug] = peekNormalize(raw);
    }
    return { members };
  } catch {
    return null;
  }
}
