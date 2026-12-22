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
 *
 * `memory write` (plan hafiza-yeni-yon D6) places a live record's layer here too, and asks here who may
 * raise or answer an alert (D11).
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

/**
 * A live record's scope from its placement (plan hafiza-yeni-yon C4, D6): a person placement is that
 * person's own record when the gate names them, else the project's (no person layer opens here).
 */
export function recordScopeOf(scope: PlaceScope, gate: string | null): string {
  return scope === 'person' && gate ? `person:${gate}` : 'project';
}

// ─── Alerts: who may raise or answer one (plan hafiza-yeni-yon D11) ─────────

/** An alert for the owner of a brain with no roster: every interactive session there is his. */
export const OWNER_ALERT_TARGET = 'person:owner';

/** Where this process runs, for person alerts: an interactive chat answers them, anything else reads them. */
export interface AlertSurface { interactive: boolean; why: string }

/**
 * The env markers that make a session read-only for person alerts (pinned by tests/unit/alert-raise):
 * sleep, an automation run, a Super's delegated child, any spawned session, a member's run or crew.
 * An untagged Claude or Codex session (and his own shell) is interactive.
 */
export const ALERT_READ_ONLY_MARKERS: ReadonlyArray<{ env: string; why: string; value?: string }> = [
  { env: 'DREAMCONTEXT_AUTO_SLEEP', why: 'a background sleep' },
  { env: 'DREAMCONTEXT_AUTOMATION_RUN', why: 'an automation run' },
  { env: 'DREAMCONTEXT_AUTOMATION_SLUG', why: 'an automation run' },
  { env: 'DREAMCONTEXT_SPAWN_PROFILE', value: 'child', why: 'a delegated child session' },
  { env: 'DREAMCONTEXT_SPAWNED', why: 'a spawned session' },
  { env: 'DREAMCONTEXT_RUN_MEMBER', why: 'a member\'s run' },
  { env: 'DREAMCONTEXT_MEMBER_CREW', why: 'a member\'s run' },
];

export function alertSurface(env: NodeJS.ProcessEnv): AlertSurface {
  for (const m of ALERT_READ_ONLY_MARKERS) {
    const v = (env[m.env] ?? '').trim();
    if (!v || v === '0') continue;
    if (m.value !== undefined && v !== m.value) continue;
    return { interactive: false, why: m.why };
  }
  return { interactive: true, why: 'an interactive chat' };
}

/** What decides who answers a person alert on this Mac. */
export interface AlertGateCtx {
  /** The brain has a roster (`people/people.json` with at least one person). */
  roster: boolean;
  /** This Mac's session person (`personGate`), null when the gate is closed. */
  gate: string | null;
  /** The roster's owner (`projectOwnerSlug`), null when none or several. */
  ownerSlug: string | null;
  /** `closedGateLine` when it has one; a closed gate always gets some hint. */
  closedHint: string | null;
}

export const CLOSED_GATE_HINT = 'This Mac does not know who you are on the roster: run `dreamcontext people whoami --set <your slug>` and add your roster email to ~/.dreamcontext/me/me.json, then answer it.';

/**
 * Whether this session may raise or resolve the alert (D11). `{for: agents}`: any session. A person's
 * alert: only an interactive session of that person; no roster means every interactive session is the
 * owner's; a closed gate reads it only, with the hint; a teammate never answers for him.
 */
export function mayActOnAlert(alertFor: string, surface: AlertSurface, ctx: AlertGateCtx): { ok: true } | { ok: false; why: string } {
  if (alertFor === 'agents') return { ok: true };
  if (!alertFor.startsWith('person:')) return { ok: false, why: `this alert names no one it is for ("${alertFor}")` };
  let slug = alertFor.slice('person:'.length);
  if (!surface.interactive) return { ok: false, why: `read only in ${surface.why}: only the person's own chat answers this alert` };
  if (!ctx.roster) return { ok: true };
  if (slug === 'owner') {
    if (!ctx.ownerSlug) return ctx.gate ? { ok: true } : { ok: false, why: ctx.closedHint ?? CLOSED_GATE_HINT };
    slug = ctx.ownerSlug;
  }
  if (!ctx.gate) return { ok: false, why: ctx.closedHint ?? CLOSED_GATE_HINT };
  if (ctx.gate !== slug) return { ok: false, why: `this alert is for ${slug}: only their own chat answers it` };
  return { ok: true };
}

/**
 * Who a sleep's alert for a person goes to (D11): the owner; with no roster the owner of every
 * interactive session; a roster with no single owner role, the person of the session that ran the
 * sleep, else any agent. `note` is the sleep report's line when it is not the owner.
 */
export function alertAddressee(o: { roster: boolean; ownerSlug: string | null; sleepPerson: string | null }): { for: string; note?: string } {
  if (!o.roster) return { for: OWNER_ALERT_TARGET };
  if (o.ownerSlug) return { for: `person:${o.ownerSlug}` };
  if (o.sleepPerson) return { for: `person:${o.sleepPerson}`, note: `No single owner on the roster: this alert went to ${o.sleepPerson}, whose session ran the sleep.` };
  return { for: 'agents', note: 'No single owner on the roster and no person ran this sleep: this alert went to any agent.' };
}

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
