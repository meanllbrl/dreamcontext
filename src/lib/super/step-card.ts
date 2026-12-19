/**
 * A step card (K4, Kitup 16-18 Dec 2026): the owner approves an outward step by the card that
 * shows it, never by a word the gate has to guess.
 *
 * Root cause it closes: his tap on a Super card ("Yönetici yetkisiyle birleştir") reached the Super
 * only as text, so the outward gate (outward.ts) read it as a message and found no merge word, or
 * found `--admin`, which no message may grant; and a plain "onay veriyorum" names no step at all.
 * PR 3075 waited ~22 hours until he ran the command himself.
 *
 * `super ask --step "<command>"`: the server checks the command (`cardCovers`), writes it word for
 * word into the card's body and makes the card's FIRST option its approval. What he answers is
 * recorded on the card by the server (`stepAnswerOf`), never by the Super: a tap on that option
 * (`by: 'tap'`), or a plain yes in his own words (`by: 'words'`: typed in the card's box, or a
 * message of his the server recorded while the card was open). `delegate|pool add|team ask
 * --outward "<the same command>" --card <id>` then passes (`cardGrant`), once per card.
 * Only a tap grants `--admin`, and only for the PR the card showed.
 */
import { consentOf } from './owner-consent.js';
import { MAX_OUTWARD, cardCovers, type OutwardGrant } from './outward.js';
import type { OwnerAnswer, SuperAskSpec, SuperQueueItem, SuperState } from './types.js';

/** What a step card holds: the command it showed, its approval label, and his answer once given. */
export interface AskStep {
  command: string;
  /** The card's first option: picking it approves the command. */
  label: string;
  /** His approval, written by the server from his own answer. */
  ok?: { at: number; by: 'tap' | 'words'; ref?: string };
  /** He picked another option, or said no: the card grants nothing. */
  no?: true;
  /** A job took the grant (`--card`): one card, one step. */
  used?: number;
}

/** The longest body a card carries (types.ts MAX_ASK_BODY, kept equal by a test). */
const MAX_BODY = 3_000;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** The line the card shows above anything else: the command he approves, as it will run. */
export function stepBodyLine(label: string, command: string): string {
  return `Runs if you pick “${label}”:\n\n\`${command}\``;
}

export type StepCardResult = { ok: true; spec: SuperAskSpec; step: AskStep } | { ok: false; error: string; message: string };

/** `super ask --step`: the command checked, the card shaped so his tap can only mean it. Pure. */
export function stepCard(spec: SuperAskSpec, raw: unknown): StepCardResult {
  const bad = (message: string): StepCardResult => ({ ok: false, error: 'invalid_step', message });
  if (typeof raw !== 'string' || CONTROL_RE.test(raw)) return bad('--step is one line: the exact command his approval runs');
  const command = raw.trim().replace(/\s+/g, ' ');
  if (!command || command.length > MAX_OUTWARD) return bad(`--step is 1-${MAX_OUTWARD} characters: the command alone`);
  const v = cardCovers(command);
  if (!v.ok) return { ok: false, error: v.error, message: v.message };
  const q = spec.questions;
  if (q.length !== 1 || q[0].multiSelect || q[0].options.length < 2) {
    return bad('a step card is ONE single-choice question with at least two options; its FIRST option approves the command (e.g. "Birleştir" / "Bekle")');
  }
  const label = q[0].options[0].label;
  const head = stepBodyLine(label, command);
  const body = spec.body ? `${head}\n\n${spec.body}` : head;
  if ([...body].length > MAX_BODY) return bad(`the card's body with the command is over ${MAX_BODY} characters: shorten its body`);
  return { ok: true, spec: { ...spec, body }, step: { command, label } };
}

/** His answer to a step card, as the server records it: approved, refused, or nothing (null). */
export function stepAnswerOf(step: AskStep, answer: OwnerAnswer, now = Date.now()): { ok: AskStep['ok'] } | { no: true } | null {
  if (answer.kind === 'question') {
    // The approval label, picked as the answer (never a note or a typed "Other" with its words).
    return Object.values(answer.answers).some((v) => v === step.label) ? { ok: { at: now, by: 'tap' } } : { no: true };
  }
  if (answer.kind === 'ask') {
    const said = consentOf(answer.text);
    return said === 'allow' ? { ok: { at: now, by: 'words' } } : said === 'deny' ? { no: true } : null;
  }
  return null;
}

/** A card answer as every surface writes it into the Super chat (the Mac card, Telegram):
 *  `[super answer] item=<id>` then its `"question"="pick"` pairs. `unclear` / `already` are no pick. */
const ANSWER_HEAD_RE = /^\[super answer\] item=([A-Za-z0-9_-]{1,64})(?: (unclear|already))?[ \t]*\n/;
const PAIR_RE = /("(?:[^"\\]|\\.)*")=("(?:[^"\\]|\\.)*")/g;

/**
 * His card answer arrived as his message (owner text the server classified, inbox.ts
 * `superOwnerOwes`): when it answers a step card, the pick is recorded on it, a tap when it is the
 * approval label, a no for any other pick. The Super's own words never reach here. Mutates `s`.
 */
export function recordStepPick(s: Pick<SuperState, 'queue'>, text: string, now = Date.now()): void {
  const head = ANSWER_HEAD_RE.exec(text);
  if (!head || head[2]) return;
  const item = s.queue.find((q) => q.id === head[1] && q.kind === 'ask');
  if (!item?.step || item.step.ok || item.step.no || now <= item.createdAt) return;
  const picks: string[] = [];
  for (const m of text.slice(head[0].length).matchAll(PAIR_RE)) {
    try { picks.push(String(JSON.parse(m[2])).trim()); } catch { /* unreadable pair: skipped */ }
  }
  if (!picks.length) return;
  if (picks.includes(item.step.label)) item.step.ok = { at: now, by: 'tap' };
  else item.step.no = true;
}

/** The approval a step card holds: his recorded answer, else a plain yes of his in a message the
 *  server recorded while the card was open beside it (`msg` debt `asks`, written at intake). */
export function stepApproval(s: Pick<SuperState, 'owed'>, item: Pick<SuperQueueItem, 'id' | 'createdAt' | 'step'>): AskStep['ok'] | null {
  const st = item.step;
  if (!st || st.no) return null;
  if (st.ok) return st.ok;
  for (const d of s.owed ?? []) {
    if (d.kind !== 'msg' || !d.asks?.includes(item.id) || d.at <= item.createdAt) continue;
    if (consentOf(d.gist) === 'allow') return { at: d.at, by: 'words', ref: d.ref };
  }
  return null;
}

export type CardGrantResult = { grant: OutwardGrant } | { error: string; message: string };

/** `--outward "<step>" --card <id>`: the grant his approval of that card gives, or why none. Pure. */
export function cardGrant(s: Pick<SuperState, 'queue' | 'owed' | 'children' | 'pool'>, cardId: string, step: string): CardGrantResult {
  const no = (message: string): CardGrantResult => ({ error: 'outward_needs_owner', message });
  const item = s.queue.find((q) => q.id === cardId && q.kind === 'ask');
  if (!item?.step) return no(`no step card ${cardId} in your queue: open one with \`super ask --step "<the exact command>"\`, and pass it on after he picks its first option`);
  if (item.step.command !== step) return no(`the card showed «${item.step.command}», not this step: pass exactly the command he saw, or open a new card`);
  if (item.step.no) return no('he did not approve that card (another option, or a no): do not run it');
  const ok = stepApproval(s, item);
  if (!ok) return no(`he has not approved it yet: it passes once he picks «${item.step.label}» on the card (or answers it with a plain yes)`);
  if (item.step.used !== undefined || carriesCard(s, cardId)) return no('that card\'s approval already went to a job: one card, one step; ask him again for another');
  const v = cardCovers(step);
  if (!v.ok) return { error: v.error, message: v.message };
  if (v.merge?.admin && ok.by !== 'tap') return no('--admin passes only on his tap on the card\'s approval option, never on a typed yes: ask him to tap it');
  return { grant: { source: 'card', step, card: cardId, by: ok.by, ...(ok.ref ? { ref: ok.ref } : {}), ...(v.merge ? { merge: v.merge } : {}) } };
}

/** A job of the record already carries this card's grant (a child, a pool row). */
function carriesCard(s: Pick<SuperState, 'children' | 'pool'>, cardId: string): boolean {
  const is = (o: OutwardGrant | undefined) => o?.source === 'card' && o.card === cardId;
  return Object.values(s.children).some((c) => is(c.outward)) || s.pool.some((p) => is(p.outward));
}
