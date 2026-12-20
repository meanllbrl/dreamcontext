/**
 * The always-known core (plan hafiza-yeni-yon D13, contract C8).
 *
 * `buildCore` picks what every session must know before its first token, by importance, until the
 * budget is met and never past it: identity, product, what matters, objectives, always/★★★ rules
 * (when the caller passes them as prose), then the open alerts for this session's person, then the
 * live records by confidence and recency. Nothing in the core is demoted later and nothing about it
 * asks sleep to trim a core file: it is built to fit.
 *
 * Alerts get a bounded share of the core ({@link CORE_ALERT_SHARE}): the oldest open ones are listed,
 * the rest are one count line, so unanswered alerts piling up never push the live records out.
 *
 * Pure and deterministic: the same fold, budget, surface, person and options give the same text and
 * ids, whatever tool prints it (Claude and Codex render the same core). Record ids are shown so an
 * agent can pass `--supersedes <id>`.
 *
 * Who sees what (D11): a person's records reach only that person's own sessions. Who may act on an
 * alert is decided by `mayActOnAlert` (memory-place.ts, the rule `memory raise|resolve` enforces),
 * never by a copy here: `person:owner` is the roster's owner, a brain with no roster makes every
 * interactive session the owner's, a teammate never answers for him. A session sees an alert when an
 * interactive chat of its person could act on it, or, with this Mac's gate closed, when it is the
 * owner's (read only, with the hint that opens the gate).
 */
import { estimateTokens } from './snapshot-budget.js';
import { leaseHeld, type Fold, type LiveRecord } from './records-store.js';
import { CLOSED_GATE_HINT, OWNER_ALERT_TARGET, mayActOnAlert, type AlertGateCtx } from './memory-place.js';

/** The core's own budget, the same for every tool so Claude and Codex read the same text. */
export const CORE_BUDGET_TOKENS = 1000;
/** One record's line is cut here (its full text is one `memory recall` away). */
export const CORE_ITEM_CHARS = 240;
/** The most of the core's characters open alerts may take; the rest stays for the records. */
export const CORE_ALERT_SHARE = 0.35;
export const CORE_HEADER = '## Core (always known)\n';

/** Who the session is: an interactive chat of a person, or a surface that only reads. */
export type CoreSurface = 'interactive' | 'child' | 'member' | 'automation';

/** Prose the caller wants in the core ahead of the records (zero records: the core is this alone). */
export interface CoreProse {
  identity?: string;
  product?: string;
  whatMatters?: string[];
  objectives?: string[];
  /** Always / ★★★ rules, one line each. */
  rules?: string[];
}

export interface CoreOptions {
  prose?: CoreProse;
  /** The lease check's clock (an alert raised in another live session is not opened again here). */
  now?: Date;
  /** This session: its own raise never hides an alert from it. */
  sessionId?: string | null;
  /** The roster's owner slug (`projectOwnerSlug`), or null. */
  ownerSlug?: string | null;
  /** True when the brain has no roster: every interactive session is the owner's. */
  rosterless?: boolean;
  /** The line that tells a closed-gate Mac how to open it (`closedGateLine`), shown with read-only owner alerts. */
  closedGateHint?: string | null;
  /** Answers whether a session this Mac can see has ended (its transcript); else the lease expires by time. */
  sessionEnded?: (sid: string) => boolean | null;
  /** Lines shown first (a damaged store's note). */
  notes?: string[];
}

export interface CoreResult {
  /** The rendered section ('' when nothing goes in). Never over the budget. */
  text: string;
  /** The record and alert ids the text carries (per-message recall skips them). */
  ids: string[];
  /** The rendered alert and record lines, in order (the app's "What the agent reads" draws them). */
  lines?: CoreLine[];
  /** Live in-scope records left out because the budget was full (they reach the agent when a message is about them). */
  didNotFit?: number;
}

/** One alert or record line of the built core: its id, its one-line text, and whether it is an alert. */
export interface CoreLine { id: string; text: string; alert: boolean }

const ALERT_HEAD = 'Open alerts (left by sleep; each stays open until answered). Yours: ask in your first reply '
  + '(`dreamcontext memory raise <id>`), then `dreamcontext memory resolve <id>` once answered:';
const RECORD_HEAD = 'What we know now (a changed value: `dreamcontext memory write "<new>" --kind value --supersedes <id> --because "<why>"`):';

/** The count line for alerts past the core's alert share. Says where they are: no command lists them. */
export function moreAlertsLine(n: number): string {
  return `- ${n} more open alert${n === 1 ? '' : 's'} wait${n === 1 ? 's' : ''} in \`_dream_context/core/records.jsonl\`; each comes up here as the ones above are answered.`;
}

function oneLine(s: string, max: number = CORE_ITEM_CHARS): string {
  const t = s.split('\n').map((l) => l.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

const time = (s: string | undefined): number => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

function gateCtx(person: string | null, o: Pick<CoreOptions, 'ownerSlug' | 'rosterless' | 'closedGateHint'>): AlertGateCtx {
  return { roster: !o.rosterless, gate: person, ownerSlug: o.ownerSlug ?? null, closedHint: o.closedGateHint ?? null };
}

/**
 * How this session may treat an alert: act on it, read it, or not see it. Acting is exactly
 * `mayActOnAlert`; seeing is "an interactive chat of this person could act on it", plus the owner's
 * alerts read-only on a Mac whose gate is closed.
 */
export function alertAccess(
  r: Pick<LiveRecord, 'alert'>, surface: CoreSurface, person: string | null,
  o: Pick<CoreOptions, 'ownerSlug' | 'rosterless' | 'closedGateHint'> = {},
): 'act' | 'read' | 'none' {
  const target = r.alert?.for ?? 'agents';
  const ctx = gateCtx(person, o);
  const interactive = surface === 'interactive';
  const asChat = mayActOnAlert(target, { interactive: true, why: 'an interactive chat' }, ctx).ok;
  if (asChat) {
    return mayActOnAlert(target, { interactive, why: interactive ? 'an interactive chat' : `a ${surface} session` }, ctx).ok ? 'act' : 'read';
  }
  // A closed gate on a roster brain: the owner's alerts are read here, never answered.
  if (ctx.roster && !ctx.gate && (target === OWNER_ALERT_TARGET || (!!ctx.ownerSlug && target === `person:${ctx.ownerSlug}`))) return 'read';
  return 'none';
}

/** True when a record's scope lets this person see it. */
function inScope(r: LiveRecord, person: string | null): boolean {
  if (r.scope === 'project') return true;
  if (r.scope.startsWith('person:')) return !!person && r.scope === `person:${person}`;
  return false;
}

/** Order of live records: confidence, then the newest confirmation, then the id. */
function recordOrder(a: LiveRecord, b: LiveRecord): number {
  if (a.confidence !== b.confidence) return b.confidence - a.confidence;
  const t = time(b.lastConfirmedAt) - time(a.lastConfirmedAt);
  if (t !== 0) return t;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function proseLines(p: CoreProse | undefined, notes: readonly string[]): string[] {
  const out: string[] = [];
  for (const n of notes) { const t = oneLine(n, 400); if (t) out.push(`- ${t}`); }
  if (!p) return out;
  const add = (label: string, v: string | undefined): void => {
    const t = v ? oneLine(v) : '';
    if (t) out.push(`- ${label}: ${t}`);
  };
  add('Who we are', p.identity);
  add('Product', p.product);
  for (const w of p.whatMatters ?? []) add('What matters', w);
  for (const g of p.objectives ?? []) add('Goal', g);
  for (const r of p.rules ?? []) add('Rule', r);
  return out;
}

/**
 * The core for one session (C8). Deterministic; `text` is never over `budgetTok` tokens
 * ({@link estimateTokens}); with zero records it is the prose alone ('' when there is none).
 */
export function buildCore(fold: Fold | null, budgetTok: number, surface: CoreSurface, person: string | null, opts: CoreOptions = {}): CoreResult {
  const prose = proseLines(opts.prose, opts.notes ?? []);
  const alerts: Array<{ r: LiveRecord; access: 'act' | 'read' }> = [];
  const records: LiveRecord[] = [];
  if (fold) {
    const now = opts.now ?? new Date();
    for (const r of fold.records.values()) {
      if (r.kind === 'alert') {
        if (r.status !== 'open') continue;
        const access = alertAccess(r, surface, person, opts);
        if (access === 'none') continue;
        // Raised in another live session of the same person: that session holds it (D11 lease).
        if (r.raised && r.raised.session !== opts.sessionId && leaseHeld(r, now, opts.sessionEnded)) continue;
        alerts.push({ r, access });
      } else if (r.kind !== 'check' && r.status === 'live' && inScope(r, person)) {
        records.push(r);
      }
    }
    alerts.sort((a, b) => (time(a.r.writtenAt) - time(b.r.writtenAt)) || (a.r.id < b.r.id ? -1 : a.r.id > b.r.id ? 1 : 0));
    records.sort(recordOrder);
  }
  if (prose.length === 0 && alerts.length === 0 && records.length === 0) return { text: '', ids: [], lines: [], didNotFit: 0 };

  // text = [CORE_HEADER, ...lines, ''].join('\n'): its length is the header, one '\n' per line, and each line.
  const maxChars = Math.max(0, budgetTok) * 4;
  let chars = CORE_HEADER.length + 1;
  const cost = (line: string): number => line.length + 1;

  // 1. Prose (the caller's identity, product, goals): first, as far as it fits.
  const proseOut: string[] = [];
  for (const l of prose) if (chars + cost(l) <= maxChars) { proseOut.push(l); chars += cost(l); }

  // 2. Alerts, oldest first, inside their share; the rest become one count line.
  const alertOut: string[] = [];
  const alertIds: string[] = [];
  const alertLines: CoreLine[] = [];
  if (alerts.length > 0) {
    const cap = Math.min(maxChars - chars, Math.floor(maxChars * CORE_ALERT_SHARE));
    const closedGateRead = alerts.some((a) => a.access === 'read' && !person && !opts.rosterless);
    const hint = closedGateRead ? `- ${oneLine(opts.closedGateHint ?? CLOSED_GATE_HINT, 400)}` : null;
    let used = cost(ALERT_HEAD) + (hint ? cost(hint) : 0);
    let shown = 0;
    for (let i = 0; i < alerts.length; i++) {
      const { r, access } = alerts[i]!;
      const tag = (r.alert?.for ?? 'agents') === 'agents' ? ' (any agent may handle it)' : access === 'read' ? ' (read only here)' : '';
      const line = `- \`${r.id}\` ${oneLine(r.text)}${tag}`;
      const rest = alerts.length - (i + 1);
      const need = used + cost(line) + (rest > 0 ? cost(moreAlertsLine(rest)) : 0);
      if (need > cap) break;
      used += cost(line);
      alertOut.push(line);
      alertIds.push(r.id);
      alertLines.push({ id: r.id, text: oneLine(r.text), alert: true });
      shown += 1;
    }
    const more = alerts.length - shown;
    if (more > 0 && used + cost(moreAlertsLine(more)) <= cap) { alertOut.push(moreAlertsLine(more)); used += cost(moreAlertsLine(more)); }
    if (alertOut.length > 0) {
      if (hint && shown > 0) alertOut.push(hint);
      else if (hint) used -= cost(hint);
      alertOut.unshift(ALERT_HEAD);
      chars += used;
    }
  }

  // 3. Live records fill the rest, by confidence and recency.
  const recordOut: string[] = [];
  const recordIds: string[] = [];
  const recordLines: CoreLine[] = [];
  let didNotFit = 0;
  for (const r of records) {
    const line = `- \`${r.id}\` ${oneLine(r.text)}`;
    const extra = cost(line) + (recordOut.length === 0 ? cost(RECORD_HEAD) : 0);
    if (chars + extra > maxChars) { didNotFit += 1; continue; }
    chars += extra;
    if (recordOut.length === 0) recordOut.push(RECORD_HEAD);
    recordOut.push(line);
    recordIds.push(r.id);
    recordLines.push({ id: r.id, text: oneLine(r.text), alert: false });
  }

  const lines = [...proseOut, ...alertOut, ...recordOut];
  if (lines.length === 0) return { text: '', ids: [], lines: [], didNotFit };
  const text = [CORE_HEADER, ...lines, ''].join('\n');
  // The arithmetic above is exact; this keeps the promise even if it ever is not.
  if (estimateTokens(text) > budgetTok) return { text: '', ids: [], lines: [], didNotFit: records.length };
  return { text, ids: [...new Set([...alertIds, ...recordIds])], lines: [...alertLines, ...recordLines], didNotFit };
}
