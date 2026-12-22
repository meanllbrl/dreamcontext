/**
 * The learned-rule card's routes (learning loop C9). The chat's `learned` view names a rule id; the
 * card reads the record here and draws its headline, scope, his quote and one action row: Undo for
 * an active rule, Keep and Drop for one waiting for his word. No list route and no page (D12): a
 * rule is otherwise a line of `knowledge/patterns/learned-rules.md` or his preferences file.
 *
 *   GET  /api/learned/:id                      the card's facts
 *   GET  /api/learned/:id?eid=<eid>            the card of one change (old -> new); an unknown eid = the rule card
 *   POST /api/learned/:id/undo|keep|drop       the owner's tap (his page only)
 *   POST /api/learned/:id/revert/:eid          Geri al of that one edit (his page only)
 *
 * The mutating routes take the owner's page only (`refuseUnlessOwnerPage`), like an automation's
 * approval card: an agent's `curl` cannot keep a rule it proposed. The store's own status rules
 * (`applyStatusOp`) decide what each tap may do; a refusal comes back with its reason.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendError, sendJson, parseJsonBody } from '../middleware.js';
import { refuseUnlessOwnerPage } from '../owner-page.js';
import { detectOwnerLanguage } from '../../lib/super/owner-language.js';
import {
  RULE_ID_RE, RulesStoreError, deriveChanges, dropRule, editRule, eventsOf, headlineFrom, keepRule, locateIn, personalRulesVisible, revertEdit, undoMove, undoRule, visibleStores,
  type RuleLocator, type RuleRecord, type RuleView, type StatusChange, type StatusOpts, type StoreRef,
} from '../../lib/rules-store.js';
import { memberActiveRules } from '../../lib/member-rules-block.js';
import { isSafeAutomationSlug } from '../../lib/agents/slot.js';

/** What the card shows: read from the record, never from the block the agent wrote. */
export interface LearnedCardFacts {
  id: string;
  /** `person`: the gated person's own rule in this project ("Your preference, in this project"). */
  scope: 'me' | 'project' | 'member' | 'person';
  /** A member rule's member slug. */
  member: string | null;
  status: RuleView['status'];
  headline: string;
  text: string;
  /** His newest quote and when he said it. */
  quote: { text: string; at: string } | null;
  /** The headline of the rule this one replaced ("eskisinin yerine geçti"); null once undone and the old one is back. */
  replaced: string | null;
  /** The rule an undone rule gave back, when it is in force (or waiting) again. */
  restored: string | null;
  /** His newest words came after the rule was made (`--same`): "this rule was already there, your words were added". */
  again: boolean;
  /** The card's language: his own words' (owner 2026-11-25: a Turkish owner got an English card). */
  lang: 'tr' | 'en';
  /** Who wrote the rule. */
  by: string;
  hot: boolean;
  /** The change a receipt's `eid` names (old -> new), or null: the rule card. */
  change: LearnedChangeFacts | null;
}

/** One run of words, marked when the other side does not hold it. */
export interface DiffSeg { t: string; m: boolean }

/**
 * One change of the rule as its card draws it (plan kural-oneri-kok C-card): old -> new with the
 * words that changed marked, why and his words. Read from {@link deriveChanges}, never from the block.
 */
export interface LearnedChangeFacts {
  eid: string;
  op: 'edit' | 'replace' | 'revert';
  /** Which field the two sides show: the text when it changed, else the headline. */
  field: 'text' | 'headline';
  from: string;
  to: string;
  diff: { from: DiffSeg[]; to: DiffSeg[] };
  why: string;
  quote: { text: string; at: string } | null;
  /** A later edit put this one back (its Geri al ran). */
  reverted: boolean;
  /** Geri al may still undo this edit alone: an edit, not reverted, nothing changed after it. */
  revertable: boolean;
}

const WORDS_CAP = 400;
/** MIRROR of `newEventId` (`src/lib/rules-store.ts`): 12 base-32 characters. */
export const EID_RE = /^[a-z2-7]{12}$/;

/**
 * Word-level diff: a small LCS over whitespace tokens (no dependency). A side over the cap is
 * marked whole, so a huge text never costs a quadratic table.
 */
export function wordDiff(from: string, to: string): { from: DiffSeg[]; to: DiffSeg[] } {
  const a = from.split(/\s+/).filter(Boolean);
  const b = to.split(/\s+/).filter(Boolean);
  const seg = (words: string[], keep: boolean[]): DiffSeg[] => {
    const out: DiffSeg[] = [];
    words.forEach((w, i) => {
      const m = !keep[i];
      const last = out[out.length - 1];
      if (last && last.m === m) last.t += ` ${w}`;
      else out.push({ t: w, m });
    });
    return out;
  };
  if (a.length > WORDS_CAP || b.length > WORDS_CAP) return { from: seg(a, a.map(() => false)), to: seg(b, b.map(() => false)) };
  const n = a.length;
  const m = b.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  }
  const keepA = a.map(() => false);
  const keepB = b.map(() => false);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) { keepA[i] = true; keepB[j] = true; i++; j++; } else if (L[i + 1]![j]! >= L[i]![j + 1]!) i++; else j++;
  }
  return { from: seg(a, keepA), to: seg(b, keepB) };
}

const asText = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The card's change for `eid` on `rec`, or null when `eid` names no change it draws (the rule card then). */
export function changeFacts(rec: RuleRecord, eid: string, locate?: RuleLocator | null): LearnedChangeFacts | null {
  if (!EID_RE.test(eid)) return null;
  const all = deriveChanges(rec, locate);
  const i = all.findIndex((c) => c.eid === eid);
  const c = all[i];
  if (!c || (c.op !== 'edit' && c.op !== 'replace' && c.op !== 'revert')) return null;
  const field: 'text' | 'headline' = c.fields.text ? 'text' : 'headline';
  const d = c.fields[field];
  const from = d ? asText(d.from) : c.delivered.from;
  const to = d ? asText(d.to) : c.delivered.to;
  if (c.op === 'replace' && !from) return null;
  const later = all.slice(i + 1);
  const reverted = later.some((x) => x.op === 'revert' && x.reverts === eid);
  const changedAfter = later.some((x) => x.op === 'edit' || x.op === 'revert' || x.op === 'replace');
  const said = eventsOf(rec).find((e) => e.eid === eid)?.quotes?.find((q) => q.text);
  return {
    eid,
    op: c.op,
    field,
    from,
    to,
    diff: wordDiff(from, to),
    why: c.op === 'revert' ? '' : c.why,
    quote: said ? { text: said.text, at: c.at } : null,
    reverted,
    revertable: c.op === 'edit' && !reverted && !changedAfter,
  };
}

/** His words decide the card's language; the rule's own text when his words do not tell. English otherwise. */
export function cardLanguage(view: RuleView): 'tr' | 'en' {
  const said = view.sayings.map((s) => s.text).filter(Boolean).join('\n');
  const lang = detectOwnerLanguage(said) ?? detectOwnerLanguage(`${view.headline}\n${view.text}`);
  return lang === 'Turkish' ? 'tr' : 'en';
}

/**
 * The card's locator (C1): this project, his personal store when this vault shows it, the gated
 * person's own store (plan kural-yeri C5: never another person's), and every member store on this
 * Mac (each slug checked by `memberStoreRefs`). The CLI builds the same one.
 */
export function cardLocator(contextRoot: string, home?: string): RuleLocator {
  return visibleStores(contextRoot, home, { personal: personalRulesVisible(contextRoot, home).visible });
}

/** Which store holds `id`, and the headline of the rule it replaced, in whichever store that lives. */
export function locateRule(contextRoot: string, id: string, home?: string): { ref: StoreRef; rec: RuleRecord; view: RuleView; replacedHeadline: string | null; replacedView: RuleView | null; locate: RuleLocator } | null {
  const locate = cardLocator(contextRoot, home);
  const found = locateIn(locate, id);
  if (!found) return null;
  const old = found.view.replaces ? locateIn(locate, found.view.replaces) : null;
  // A merge names every rule it replaced (`--replaces` repeated), first one first.
  const also = (found.view.also_replaces ?? []).map((x) => { try { return locateIn(locate, x)?.view.headline ?? null; } catch { return null; } }).filter((h): h is string => !!h);
  const replacedHeadline = old ? [old.view.headline, ...also].join(' + ') : null;
  return { ref: found.ref, rec: found.rec, view: found.view, replacedHeadline, replacedView: old ? old.view : null, locate };
}

/**
 * The card's facts. An undone replacement says ONE thing about the rule it named: "the old one is
 * back" while that rule is in force or waiting again, never also "the old one is kept" (owner
 * 2026-11-25: both lines stood on one card). `restored` is the tap's answer; a later read of an
 * undone rule finds the same from the old rule's own status.
 */
export function learnedCardFacts(view: RuleView, replaced: string | null, restored: RuleView | null = null, replacedView: RuleView | null = null, change: LearnedChangeFacts | null = null): LearnedCardFacts {
  const last = [...view.sayings].reverse().find((s) => s.text);
  const back = restored
    ?? (view.status === 'undone' && replacedView && (replacedView.status === 'active' || replacedView.status === 'proposed') ? replacedView : null);
  return {
    id: view.id,
    scope: view.scope,
    member: view.member ?? null,
    status: view.status,
    headline: view.headline,
    text: view.text,
    quote: last ? { text: last.text, at: last.at } : null,
    replaced: back || view.status === 'undone' ? null : replaced,
    restored: back ? back.headline : null,
    again: !!last && !last.creating,
    lang: cardLanguage(view),
    by: view.created.by,
    hot: view.hot,
    change,
  };
}

function badId(res: ServerResponse, id: string | undefined): boolean {
  if (id && RULE_ID_RE.test(id)) return false;
  sendError(res, 400, 'bad_id', 'Not a rule id.');
  return true;
}

/** One step of a rule's life as Core's reader draws it (plan core-tek-ekran C5): never his quote. */
export interface RuleHistoryStep {
  eid: string;
  at: string;
  op: 'create' | 'replace' | 'edit' | 'revert' | 'same';
  /** The rule's text (else headline) after this step; '' for "said again". */
  text: string;
  why: string;
  /** An edit nothing later changed or reverted: Core offers to put it back. */
  revertable: boolean;
}

/** Every change of `rec`, newest first. */
export function ruleHistory(rec: RuleRecord, locate?: RuleLocator | null): RuleHistoryStep[] {
  const all = deriveChanges(rec, locate);
  return all.map((c, i) => {
    const field = c.fields.text ? 'text' : c.fields.headline ? 'headline' : null;
    const to = field ? asText(c.fields[field]!.to) : c.op === 'same' ? '' : c.delivered.to;
    const later = all.slice(i + 1);
    const reverted = later.some((x) => x.op === 'revert' && x.reverts === c.eid);
    const changedAfter = later.some((x) => x.op === 'edit' || x.op === 'revert' || x.op === 'replace');
    return { eid: c.eid, at: c.at, op: c.op, text: to, why: c.op === 'revert' ? '' : c.why, revertable: c.op === 'edit' && !reverted && !changedAfter };
  }).reverse();
}

function storeError(res: ServerResponse, err: unknown): void {
  if (err instanceof RulesStoreError) {
    sendError(res, err.code === 'unsafe' ? 403 : 409, `store_${err.code}`, err.message);
    return;
  }
  sendError(res, 500, 'learned_failed', 'Failed to read the rule.');
}

export async function handleLearnedGet(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (badId(res, params.id)) return;
  try {
    const found = locateRule(contextRoot, params.id!);
    if (!found) { sendError(res, 404, 'not_found', `No rule ${params.id} here.`); return; }
    // A receipt that named a change draws it; an eid this rule does not hold draws the rule card.
    const eid = new URL(req.url ?? '', 'http://localhost').searchParams.get('eid') ?? '';
    const change = eid ? changeFacts(found.rec, eid, found.locate) : null;
    let history: RuleHistoryStep[] = [];
    try { history = ruleHistory(found.rec, found.locate); } catch { history = []; }
    sendJson(res, 200, { card: learnedCardFacts(found.view, found.replacedHeadline, null, found.replacedView, change), history });
  } catch (err) { storeError(res, err); }
}

/**
 * POST /api/learned/:id/revert/:eid — Geri al of ONE edit (D9): the rule stays in force with that
 * edit put back. His page only, like Undo; the store refuses it once a later change exists.
 */
export async function handleLearnedRevert(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (refuseUnlessOwnerPage(req, res, 'reverts a change of a learned rule')) return;
  if (badId(res, params.id)) return;
  const eid = params.eid ?? '';
  if (!EID_RE.test(eid)) { sendError(res, 400, 'bad_eid', 'Not a change id.'); return; }
  try {
    const body = (await parseJsonBody(req).catch(() => null)) as { sessionId?: unknown } | null;
    const conversation = typeof body?.sessionId === 'string' ? body.sessionId.slice(0, 128) : 'card';
    const found = locateRule(contextRoot, params.id!);
    if (!found) { sendError(res, 404, 'not_found', `No rule ${params.id} here.`); return; }
    const change = revertEdit(found.ref, found.rec.id, eid, { by: 'owner', conversation, owner: true });
    if (!change.ok) { sendError(res, 409, 'refused', change.reason); return; }
    const after = locateRule(contextRoot, found.rec.id);
    const facts = after ? changeFacts(after.rec, eid, after.locate) : null;
    sendJson(res, 200, { card: learnedCardFacts(change.rule, found.replacedHeadline, null, found.replacedView, facts) });
  } catch (err) { storeError(res, err); }
}

type Tap = 'undo' | 'keep' | 'drop';
const TAPS: Record<Tap, (ref: StoreRef, id: string, actor: { by: 'owner'; conversation: string }, opts: StatusOpts) => StatusChange> = {
  undo: undoRule, keep: keepRule, drop: dropRule,
};

function tapHandler(op: Tap) {
  return async (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> => {
    if (refuseUnlessOwnerPage(req, res, op === 'undo' ? 'undoes a learned rule' : op === 'keep' ? 'keeps a learned rule' : 'drops a learned rule')) return;
    if (badId(res, params.id)) return;
    try {
      const body = (await parseJsonBody(req).catch(() => null)) as { sessionId?: unknown } | null;
      const conversation = typeof body?.sessionId === 'string' ? body.sessionId.slice(0, 128) : 'card';
      const found = locateRule(contextRoot, params.id!);
      if (!found) { sendError(res, 404, 'not_found', `No rule ${params.id} here.`); return; }
      // Undo of a moved rule (C12; the one helper `learn undo` uses too): it goes back to its old layer
      // as a fresh record there (an older CLI reads it active too), never switched off. His own page.
      if (op === 'undo') {
        const back = undoMove(contextRoot, found.ref, found.rec, { by: 'owner', conversation, owner: true });
        if (back) {
          if (!back.ok) { sendError(res, 409, 'refused', back.reason); return; }
          sendJson(res, 200, { card: learnedCardFacts(back.rule, null) });
          return;
        }
      }
      // His tap on his own page: the owner's gate (a keep of a flagged member rule is his to make).
      const change = TAPS[op](found.ref, found.rec.id, { by: 'owner', conversation }, { locate: found.locate, gate: { actor: { owner: true }, quote: { text: '', here: true } } });
      if (!change.ok) { sendError(res, 409, 'refused', change.reason); return; }
      sendJson(res, 200, { card: learnedCardFacts(change.rule, found.replacedHeadline, change.restored ?? null, found.replacedView) });
    } catch (err) { storeError(res, err); }
  };
}

export const handleLearnedUndo = tapHandler('undo');
export const handleLearnedKeep = tapHandler('keep');
export const handleLearnedDrop = tapHandler('drop');

/**
 * GET /api/agents/:slug/rules — a member's rules in force (its panel's Learned tab, plan uye-profil
 * A): his corrections of how THIS member works, newest change first, each as the card's facts.
 * Read-only; an undone or waiting rule is not listed (the briefing does not carry it either).
 */
export async function handleMemberRules(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const slug = params.slug ?? '';
  if (!isSafeAutomationSlug(slug)) { sendError(res, 404, 'not_found', `Agent not found: ${slug}`); return; }
  try {
    const rules = memberActiveRules(contextRoot, slug).map((v) => ({ ...learnedCardFacts(v, null), at: v.changed_at }));
    sendJson(res, 200, { rules });
  } catch (err) { storeError(res, err); }
}

/**
 * POST /api/learned/:id/edit `{ text }` — the owner rewrites a rule in place (a member's Learned
 * tab, Edit). His page only; the store's own rule (`editRule`) refuses anyone else on a member rule.
 */
export async function handleLearnedEdit(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (refuseUnlessOwnerPage(req, res, 'edits a learned rule')) return;
  if (badId(res, params.id)) return;
  const body = (await parseJsonBody(req).catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : '';
  if (!text) { sendError(res, 400, 'bad_body', 'Expected { text } with the rule\'s new words.'); return; }
  try {
    const found = locateRule(contextRoot, params.id!);
    if (!found) { sendError(res, 404, 'not_found', `No rule ${params.id} here.`); return; }
    const change = editRule(found.ref, found.rec.id, { text, headline: headlineFrom(text) }, { by: 'owner', conversation: 'card', owner: true });
    // Saving the words it already has writes nothing: the card stays as it is.
    if (!change.ok && change.unchanged) { sendJson(res, 200, { card: learnedCardFacts(change.unchanged, found.replacedHeadline, null, found.replacedView) }); return; }
    if (!change.ok) { sendError(res, 409, 'refused', change.reason); return; }
    sendJson(res, 200, { card: learnedCardFacts(change.rule, found.replacedHeadline, null, found.replacedView) });
  } catch (err) { storeError(res, err); }
}
