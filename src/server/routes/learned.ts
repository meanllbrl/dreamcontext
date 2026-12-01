/**
 * The learned-rule card's routes (learning loop C9). The chat's `learned` view names a rule id; the
 * card reads the record here and draws its headline, scope, his quote and one action row: Undo for
 * an active rule, Keep and Drop for one waiting for his word. No list route and no page (D12): a
 * rule is otherwise a line of `knowledge/patterns/learned-rules.md` or his preferences file.
 *
 *   GET  /api/learned/:id                      the card's facts
 *   POST /api/learned/:id/undo|keep|drop       the owner's tap (his page only)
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
  RULE_ID_RE, RulesStoreError, dropRule, editRule, headlineFrom, keepRule, locateIn, personalRulesVisible, undoRule, visibleStores,
  type RuleLocator, type RuleView, type StatusChange, type StatusOpts, type StoreRef,
} from '../../lib/rules-store.js';
import { memberActiveRules } from '../../lib/member-rules-block.js';
import { isSafeAutomationSlug } from '../../lib/agents/slot.js';

/** What the card shows: read from the record, never from the block the agent wrote. */
export interface LearnedCardFacts {
  id: string;
  scope: 'me' | 'project' | 'member';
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
}

/** His words decide the card's language; the rule's own text when his words do not tell. English otherwise. */
export function cardLanguage(view: RuleView): 'tr' | 'en' {
  const said = view.sayings.map((s) => s.text).filter(Boolean).join('\n');
  const lang = detectOwnerLanguage(said) ?? detectOwnerLanguage(`${view.headline}\n${view.text}`);
  return lang === 'Turkish' ? 'tr' : 'en';
}

/**
 * The card's locator (C1): this project, his personal store when this vault shows it, and every
 * member store on this Mac (each slug checked by `memberStoreRefs`). The CLI builds the same one.
 */
export function cardLocator(contextRoot: string, home?: string): RuleLocator {
  return visibleStores(contextRoot, home, { personal: personalRulesVisible(contextRoot, home).visible });
}

/** Which store holds `id`, and the headline of the rule it replaced, in whichever store that lives. */
export function locateRule(contextRoot: string, id: string, home?: string): { ref: StoreRef; view: RuleView; replacedHeadline: string | null; replacedView: RuleView | null; locate: RuleLocator } | null {
  const locate = cardLocator(contextRoot, home);
  const found = locateIn(locate, id);
  if (!found) return null;
  const old = found.view.replaces ? locateIn(locate, found.view.replaces) : null;
  return { ref: found.ref, view: found.view, replacedHeadline: old ? old.view.headline : null, replacedView: old ? old.view : null, locate };
}

/**
 * The card's facts. An undone replacement says ONE thing about the rule it named: "the old one is
 * back" while that rule is in force or waiting again, never also "the old one is kept" (owner
 * 2026-11-25: both lines stood on one card). `restored` is the tap's answer; a later read of an
 * undone rule finds the same from the old rule's own status.
 */
export function learnedCardFacts(view: RuleView, replaced: string | null, restored: RuleView | null = null, replacedView: RuleView | null = null): LearnedCardFacts {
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
  };
}

function badId(res: ServerResponse, id: string | undefined): boolean {
  if (id && RULE_ID_RE.test(id)) return false;
  sendError(res, 400, 'bad_id', 'Not a rule id.');
  return true;
}

function storeError(res: ServerResponse, err: unknown): void {
  if (err instanceof RulesStoreError) {
    sendError(res, err.code === 'unsafe' ? 403 : 409, `store_${err.code}`, err.message);
    return;
  }
  sendError(res, 500, 'learned_failed', 'Failed to read the rule.');
}

export async function handleLearnedGet(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (badId(res, params.id)) return;
  try {
    const found = locateRule(contextRoot, params.id!);
    if (!found) { sendError(res, 404, 'not_found', `No rule ${params.id} here.`); return; }
    sendJson(res, 200, { card: learnedCardFacts(found.view, found.replacedHeadline, null, found.replacedView) });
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
      // His tap on his own page: the owner's gate (a keep of a flagged member rule is his to make).
      const change = TAPS[op](found.ref, params.id!, { by: 'owner', conversation }, { locate: found.locate, gate: { actor: { owner: true }, quote: { text: '', here: true } } });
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
    const change = editRule(found.ref, params.id!, { text, headline: headlineFrom(text) }, { by: 'owner', conversation: 'card', owner: true });
    if (!change.ok) { sendError(res, 409, 'refused', change.reason); return; }
    sendJson(res, 200, { card: learnedCardFacts(change.rule, found.replacedHeadline, null, found.replacedView) });
  } catch (err) { storeError(res, err); }
}
