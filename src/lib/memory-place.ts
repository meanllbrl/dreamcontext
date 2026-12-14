/**
 * Where a new record goes and what it replaces (plan kural-yeri C11, decisions 6 and 7). One pure
 * function used by `learn` and by sleep's tagging pass, so both place a rule the same way:
 *
 * - Layer (decision 6): the layer asked for wins. Unsure (nothing asked): project, except a record whose
 *   every path is under `communication/` or `presentation/`, which goes to the person. A teammate's rule
 *   said "for everyone" is a project rule; the owner is told and his report offers "Kişiye taşı".
 * - Contradictions (decisions 6, 7), for each record the caller names as contradicted:
 *   a person and a project rule on the same path: under `communication/` and `presentation/` the
 *   person's wins, elsewhere the project's (only when the owner speaks: anyone else gets a `contradicts`
 *   link and nothing is superseded); otherwise the owner's words win; both his or neither his: the newer
 *   wins. The loser is superseded (a `supersedes` link from the winner). The caller supersedes only
 *   when its write is in force (`active`); a proposed write keeps the clash as `contradicts` until kept.
 *
 * No permission step anywhere (Q23): nothing here waits for a yes; the caller writes and reports.
 */
import { isPersonRoot, pathCovers } from './memory-paths.js';
import type { MemoryLink, MemoryRecord } from './memory-record.js';

export type PlaceScope = 'project' | 'person' | 'person-global' | 'member';

export interface PlaceInput {
  paths: string[];
  speaker: 'owner' | 'teammate' | 'agent' | 'sleep';
  forEveryone?: boolean;
  unsure?: boolean;
  requestedScope?: PlaceScope;
  text: string;
  at?: string;
  /** Ids of index records the caller (the agent's or sleep's judgment) says this one contradicts. */
  contradicts?: string[];
  /** The project owner's roster slug: a record `learnedBy: person:<it>` is his words. */
  ownerSlug?: string | null;
}

export interface Placement {
  scope: PlaceScope;
  links: MemoryLink[];
  supersedes: string[];
  notifyOwner: boolean;
  moveToPersonOffer: boolean;
  /** Set when a contradicted record wins over this one: write it superseded by that id. */
  supersededBy?: string;
}

type Layer = 'person' | 'project' | 'other';

function layerOfScope(scope: string): Layer {
  if (scope === 'person' || scope === 'person-global' || scope.startsWith('person:')) return 'person';
  if (scope === 'project') return 'project';
  return 'other';
}

/** The paths both records sit on (whole-segment prefix either way). */
function sharedPaths(a: readonly string[], b: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of a) for (const q of b) {
    if (pathCovers(p, q)) out.push(q);
    else if (pathCovers(q, p)) out.push(p);
  }
  return [...new Set(out)];
}

function defaultScope(input: PlaceInput): PlaceScope {
  if (input.requestedScope) return input.requestedScope;
  const paths = input.paths.filter(Boolean);
  return paths.length > 0 && paths.every((p) => isPersonRoot(p)) ? 'person' : 'project';
}

const time = (s: string | undefined): number => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

export function placeRecord(input: PlaceInput, index: readonly MemoryRecord[]): Placement {
  const teammateForAll = input.speaker === 'teammate' && !!input.forEveryone;
  const scope: PlaceScope = teammateForAll || (input.forEveryone && !input.requestedScope) ? 'project' : defaultScope(input);
  const out: Placement = { scope, links: [], supersedes: [], notifyOwner: teammateForAll, moveToPersonOffer: teammateForAll };

  const byId = new Map(index.map((r) => [r.id, r]));
  const now = input.at ?? new Date().toISOString();
  const mine = layerOfScope(scope);
  for (const id of [...new Set(input.contradicts ?? [])]) {
    const r = byId.get(id);
    if (!r || r.status !== 'active') continue;
    let newWins: boolean;
    const theirs = layerOfScope(r.scope);
    const shared = sharedPaths(input.paths, r.paths);
    if (mine !== theirs && mine !== 'other' && theirs !== 'other' && shared.length > 0) {
      // A layer win takes a rule of the other layer out of force: only his own words do that. Anyone
      // else's write across layers records the clash as a link and nothing more.
      if (input.speaker !== 'owner') { out.links.push({ kind: 'contradicts', id: r.id }); continue; }
      // Decision 6: the person's taste wins on how to talk and present; the project's elsewhere.
      const personWins = shared.some((p) => isPersonRoot(p));
      newWins = personWins ? mine === 'person' : mine === 'project';
    } else {
      // Decision 7: his words win; both his or neither his, the newer wins.
      const newOwner = input.speaker === 'owner';
      const oldOwner = !!input.ownerSlug && r.learnedBy === `person:${input.ownerSlug}`;
      newWins = newOwner !== oldOwner ? newOwner : time(now) >= time(r.source.at);
    }
    if (newWins) {
      out.supersedes.push(r.id);
      out.links.push({ kind: 'supersedes', id: r.id });
    } else {
      out.links.push({ kind: 'contradicts', id: r.id });
      if (!out.supersededBy) out.supersededBy = r.id;
    }
  }
  return out;
}
