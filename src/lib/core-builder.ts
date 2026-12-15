/**
 * The always-known core (plan hafiza-yeni-yon D13, contract C8).
 *
 * `buildCore` picks what every session must know before its first token, by importance, until the
 * budget is met and never past it: identity, product, what matters, objectives, always/★★★ rules
 * (when the caller passes them as prose), then the open alerts for this session's person, then the
 * live records by confidence and recency. Nothing in the core is demoted later and nothing about it
 * asks sleep to trim a core file: it is built to fit.
 *
 * Pure and deterministic: the same fold, budget, surface, person and options give the same text and
 * ids, whatever tool prints it (Claude and Codex render the same core). Record ids are shown so an
 * agent can pass `--supersedes <id>`.
 *
 * Who sees what (D11): a person's records and alerts reach only that person's own sessions. A
 * `{for: agents}` alert reaches every session. Only an interactive session of the alert's person
 * may act on it; a child, a member run or an automation sees it read-only. A brain with no roster:
 * every interactive session is the owner's. A roster brain whose gate is closed on this Mac (no
 * person resolved) sees the owner's alerts read-only with the hint that opens the gate.
 */
import { estimateTokens } from './snapshot-budget.js';
import { leaseHeld, type Fold, type LiveRecord } from './records-store.js';

/** The core's own budget, the same for every tool so Claude and Codex read the same text. */
export const CORE_BUDGET_TOKENS = 1000;
/** One record's line is cut here (its full text is one `memory recall` away). */
export const CORE_ITEM_CHARS = 240;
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
}

interface Item { rank: number; line: string; id?: string; group: 'prose' | 'alert' | 'record' }

const GROUP_HEADS: Record<Item['group'], string> = {
  prose: '',
  alert: 'Open alerts (left by sleep; each stays open until its person answers):',
  record: 'What we know now (a changed value: `dreamcontext memory write "<new>" --kind value --supersedes <id> --because "<why>"`):',
};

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

/** How this session may treat an alert: act on it, read it, or not see it at all. */
export function alertAccess(
  r: Pick<LiveRecord, 'alert'>, surface: CoreSurface, person: string | null, o: Pick<CoreOptions, 'ownerSlug' | 'rosterless'> = {},
): 'act' | 'read' | 'none' {
  const target = r.alert?.for ?? 'agents';
  if (target === 'agents') return 'act';
  if (!target.startsWith('person:')) return 'none';
  const slug = target.slice('person:'.length);
  const interactive = surface === 'interactive';
  if (person) {
    if (slug !== person) return 'none';
    return interactive ? 'act' : 'read';
  }
  // No person resolved on this Mac.
  if (o.rosterless) return interactive ? 'act' : 'read';
  if (o.ownerSlug && slug === o.ownerSlug) return 'read';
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

function proseItems(p: CoreProse | undefined): Item[] {
  if (!p) return [];
  const out: Item[] = [];
  const add = (rank: number, label: string, v: string | undefined): void => {
    const t = v ? oneLine(v) : '';
    if (t) out.push({ rank, line: `- ${label}: ${t}`, group: 'prose' });
  };
  add(0, 'Who we are', p.identity);
  add(1, 'Product', p.product);
  for (const w of p.whatMatters ?? []) add(2, 'What matters', w);
  for (const g of p.objectives ?? []) add(3, 'Goal', g);
  for (const r of p.rules ?? []) add(4, 'Rule', r);
  return out;
}

/**
 * The core for one session (C8). Deterministic; `text` is never over `budgetTok` tokens
 * ({@link estimateTokens}); with zero records it is the prose alone ('' when there is none).
 */
export function buildCore(fold: Fold | null, budgetTok: number, surface: CoreSurface, person: string | null, opts: CoreOptions = {}): CoreResult {
  const items: Item[] = [];
  for (const n of opts.notes ?? []) { const t = oneLine(n, 400); if (t) items.push({ rank: -1, line: `- ${t}`, group: 'prose' }); }
  items.push(...proseItems(opts.prose));

  if (fold) {
    const now = opts.now ?? new Date();
    const alerts: Array<{ r: LiveRecord; access: 'act' | 'read' }> = [];
    const records: LiveRecord[] = [];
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
    let hinted = false;
    for (const { r, access } of alerts) {
      const forAgents = (r.alert?.for ?? 'agents') === 'agents';
      const how = access === 'act' && forAgents
        ? ` Any agent may handle it; then \`dreamcontext memory resolve ${r.id}\`.`
        : access === 'act'
        ? ` Tell the person in your first reply (\`dreamcontext memory raise ${r.id}\`); once answered: \`dreamcontext memory resolve ${r.id}\`.`
        : ' (read only here)';
      items.push({ rank: 5, id: r.id, group: 'alert', line: `- \`${r.id}\` ${oneLine(r.text)}${how}` });
      if (access === 'read' && !person && !opts.rosterless && opts.closedGateHint && !hinted) {
        hinted = true;
        items.push({ rank: 5, group: 'alert', line: `- ${oneLine(opts.closedGateHint, 400)}` });
      }
    }
    records.sort(recordOrder);
    for (const r of records) items.push({ rank: 6, id: r.id, group: 'record', line: `- \`${r.id}\` ${oneLine(r.text)}` });
  }
  if (items.length === 0) return { text: '', ids: [] };

  // Greedy by importance (items are already in rank order): each item goes in when the whole
  // section, with its group's heading, still fits; one that does not is skipped and the next tried.
  const maxChars = Math.max(0, budgetTok) * 4;
  // text = [CORE_HEADER, ...lines, ''].join('\n'): header chars + one '\n' per line + each line.
  let chars = CORE_HEADER.length + 1;
  const chosen: Item[] = [];
  const opened = new Set<Item['group']>();
  for (const it of items) {
    const head = GROUP_HEADS[it.group];
    const extra = it.line.length + 1 + (head && !opened.has(it.group) ? head.length + 1 : 0);
    if (chars + extra > maxChars) continue;
    chars += extra;
    chosen.push(it);
    opened.add(it.group);
  }
  // An alert's gate hint alone (its alert did not fit) says nothing.
  const kept = chosen.filter((it, i) => !(it.group === 'alert' && !it.id && !chosen.slice(0, i).some((c) => c.group === 'alert' && c.id)));
  if (kept.length === 0) return { text: '', ids: [] };

  const lines: string[] = [];
  let group: Item['group'] | null = null;
  for (const it of kept) {
    if (it.group !== group) {
      group = it.group;
      const head = GROUP_HEADS[it.group];
      if (head) lines.push(head);
    }
    lines.push(it.line);
  }
  let text = [CORE_HEADER, ...lines, ''].join('\n');
  // The arithmetic above is exact; this guard only keeps the promise if it ever is not.
  while (estimateTokens(text) > budgetTok && lines.length > 0) {
    lines.pop();
    text = lines.length > 0 ? [CORE_HEADER, ...lines, ''].join('\n') : '';
  }
  if (!text) return { text: '', ids: [] };
  const shown = new Set(lines);
  const ids = kept.filter((it) => it.id && shown.has(it.line)).map((it) => it.id!);
  return { text, ids: [...new Set(ids)] };
}
