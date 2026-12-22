/**
 * A step card (K4, Kitup 16-18 Dec 2026): the owner approves an outward step by the card that
 * shows it, never by a word the gate has to guess.
 *
 * Root cause it closes: his tap on a Super card ("Yönetici yetkisiyle birleştir") reached the Super
 * only as text, so the outward gate (outward.ts) read it as a message and found no merge word, or
 * found `--admin`, which no message may grant; and a plain "onay veriyorum" names no step at all.
 * PR 3075 waited ~22 hours until he ran the command himself.
 *
 * `super ask --approve "<command>"`: the server checks the command (`cardCovers`), writes it word for
 * word into the card's body (in his language) and makes the card's FIRST option its approval.
 *
 * His answer is recorded ON the card ONCE, by the server, at the moment it happens, and only from a
 * source the server can prove is his (round 2: an approval is never derived later, never read from
 * chat text the Super could have written):
 *  - his pick on the card through a proven surface (`answerOwnerItem`: the Mac card and bar with the
 *    owner key, his phone; a Telegram callback, `recordStepAnswer`): `by: 'tap'`;
 *  - a plain yes of his own proven words (composer, phone, Telegram text) written while this card is
 *    the ONE question open beside it (inbox.ts `superOwnerOwes` → `recordStepWords`): `by: 'words'`.
 * A later plain no of his takes back an approval no job has used yet.
 * `delegate|pool add|team ask --outward "<the same command>" --card <id>` then passes (`cardGrant`),
 * once per card (`claimStep`). Only a tap grants `--admin`, and only for the PR the card showed.
 */
import { consentOf } from './owner-consent.js';
import { MAX_OUTWARD, cardCovers, type OutwardGrant } from './outward.js';
import type { OwnerLanguage } from './owner-language.js';
import type { OwnerAnswer, SuperAskSpec, SuperQueueItem, SuperState } from './types.js';

/** What a step card holds: the command it showed, its approval label, and his answer once given. */
export interface AskStep {
  command: string;
  /** The card's first option: picking it approves the command. */
  label: string;
  /** His approval, written by the server from his own answer. */
  ok?: { at: number; by: 'tap' | 'words'; ref?: string };
  /** He picked another option, added a condition, or said no: the card grants nothing. */
  no?: true;
  /** A job took the grant (`--card`): one card, one step. */
  used?: number;
}

/** The longest body a card carries (types.ts MAX_ASK_BODY, kept equal by a test). */
const MAX_BODY = 3_000;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** The line the card shows above anything else, in his language: the command he approves, as it
 *  will run (a code span, never translated). */
export function stepBodyLine(label: string, command: string, lang: OwnerLanguage | null = null): string {
  const head = lang === 'Turkish' ? `“${label}” seçersen şu komut çalışır:` : `Runs if you pick “${label}”:`;
  return `${head}\n\n\`${command}\``;
}

export type StepCardResult = { ok: true; spec: SuperAskSpec; step: AskStep } | { ok: false; error: string; message: string };

/** `super ask --approve`: the command checked, the card shaped so his tap can only mean it. Pure. */
export function stepCard(spec: SuperAskSpec, raw: unknown, lang: OwnerLanguage | null = null): StepCardResult {
  const bad = (message: string): StepCardResult => ({ ok: false, error: 'invalid_step', message });
  if (typeof raw !== 'string' || CONTROL_RE.test(raw)) return bad('--approve is one line: the exact command his approval runs');
  const command = raw.trim().replace(/\s+/g, ' ');
  if (!command || command.length > MAX_OUTWARD) return bad(`--approve is 1-${MAX_OUTWARD} characters: the command alone`);
  const v = cardCovers(command);
  if (!v.ok) return { ok: false, error: v.error, message: v.message };
  const q = spec.questions;
  if (q.length !== 1 || q[0].multiSelect || q[0].options.length < 2) {
    return bad('a step card is ONE single-choice question with at least two options; its FIRST option approves the command (e.g. "Birleştir" / "Bekle")');
  }
  const label = q[0].options[0].label;
  // His tap on the first option IS the approval: a first option that reads as a no would turn his
  // "wait" into a yes, and a twin label would make his pick ambiguous.
  if (consentOf(label) === 'deny' || consentOf(label.split(/[\s,.;:!-]+/)[0] ?? '') === 'deny') return bad(`the FIRST option approves the command, so it cannot read as a no («${label}»): put the approval first (e.g. "Birleştir"), the no after it`);
  if (q[0].options.slice(1).some((o) => o.label === label)) return bad('the approval label must be unique on the card');
  // Only the first option approves: another that reads as a yes ("Tamam") would mislead his tap.
  if (q[0].options.slice(1).some((o) => consentOf(o.label) === 'allow')) return bad('only the FIRST option approves the command: the other options cannot read as a yes (e.g. "Bekle", "Sonra")');
  const head = stepBodyLine(label, command, lang);
  const body = spec.body ? `${head}\n\n${spec.body}` : head;
  if ([...body].length > MAX_BODY) return bad(`the card's body with the command is over ${MAX_BODY} characters: shorten its body`);
  return { ok: true, spec: { ...spec, body }, step: { command, label } };
}

/**
 * His answer to a step card through a proven surface, as the server records it: approved, refused,
 * or nothing (null). A `question` answer approves only when a value is exactly the approval label:
 * a pick with a note or a condition beside it ("Birleştir - CI yeşilse"), another option, or a typed
 * text that is no plain yes refuses. A plain yes typed in the card's box is his own words.
 */
export function stepAnswerOf(step: AskStep, answer: OwnerAnswer, now = Date.now()): { ok: NonNullable<AskStep['ok']> } | { no: true } | null {
  if (answer.kind === 'question') {
    const values = Object.values(answer.answers).map((v) => String(v ?? '').trim()).filter(Boolean);
    if (!values.length) return null;
    if (values.length === 1 && values[0] === step.label) return { ok: { at: now, by: 'tap' } };
    // Typed into the card's own box ("Other"): his plain yes counts as his words, anything else no.
    if (values.length === 1 && !values[0].startsWith(`${step.label} `) && consentOf(values[0]) === 'allow') return { ok: { at: now, by: 'words' } };
    return { no: true };
  }
  if (answer.kind === 'ask') {
    const said = consentOf(answer.text);
    return said === 'allow' ? { ok: { at: now, by: 'words' } } : { no: true };
  }
  return null;
}

/** Record his proven answer on a step card (mutates the item; first answer wins). */
export function applyStepAnswer(item: Pick<SuperQueueItem, 'step'>, answer: OwnerAnswer, now = Date.now()): void {
  const st = item.step;
  if (!st || st.ok || st.no) return;
  const said = stepAnswerOf(st, answer, now);
  if (!said) return;
  if ('ok' in said) st.ok = said.ok;
  else st.no = true;
}

/**
 * His own proven words (never a card answer's text, never the Super's) arrived while his questions
 * `beside` were open (inbox.ts `superOwnerOwes`). Recorded once, at intake:
 *  - a plain yes approves a step card only when that card is the ONE question open beside it;
 *  - a plain no refuses that card, or, in a message about nothing (no header) with nothing open
 *    beside it, takes back the one approval of a step card no job used yet.
 * `beside` is what `superStepTargets` read: a message about something else names only that card.
 * Anything else records nothing. Mutates `s`.
 */
export function recordStepWords(s: Pick<SuperState, 'queue'>, words: string, beside: readonly string[], ref: string | undefined, now = Date.now(), plain = true): void {
  const said = consentOf(words);
  if (!said) return;
  // `beside` was read while they were open, at his message's intake; the one his message answers
  // may be closed by that very message before this write lands, so its state is not read again.
  const open = [...new Set(beside)].map((id) => s.queue.find((q) => q.id === id)).filter((q): q is SuperQueueItem => !!q);
  if (open.length === 1) {
    const st = open[0].kind === 'ask' ? open[0].step : undefined;
    if (!st || st.used !== undefined || now <= open[0].createdAt) return;
    if (said === 'allow') { if (!st.ok && !st.no) st.ok = { at: now, by: 'words', ...(ref ? { ref } : {}) }; return; }
    delete st.ok;
    st.no = true;
    return;
  }
  if (said !== 'deny' || open.length || !plain) return;
  // "hayır" after his yes, nothing else open: the one unused approval goes back.
  const live = s.queue.filter((q) => q.kind === 'ask' && q.step?.ok && q.step.used === undefined && q.createdAt < now);
  if (live.length !== 1) return;
  delete live[0].step!.ok;
  live[0].step!.no = true;
}

export type CardGrantResult = { grant: OutwardGrant } | { error: string; message: string };

/** `--outward "<step>" --card <id>`: the grant his recorded approval of that card gives, or why
 *  none. Reads only what the server wrote on the card. Pure. */
export function cardGrant(s: Pick<SuperState, 'queue' | 'children' | 'pool'>, cardId: string, step: string): CardGrantResult {
  const no = (message: string): CardGrantResult => ({ error: 'outward_needs_owner', message });
  const item = s.queue.find((q) => q.id === cardId && q.kind === 'ask');
  if (!item?.step) return no(`no step card ${cardId} in your queue: open one with \`super ask --approve "<the exact command>"\`, and pass it on after he picks its first option`);
  if (item.step.command !== step) return no(`the card showed «${item.step.command}», not this step: pass exactly the command he saw, or open a new card`);
  if (item.step.no) return no('his answer to that card was no plain approval (another option, a no, or a condition beside his pick): do not run it; read his answer, and open a new card once what he asked for holds');
  const ok = item.step.ok;
  if (!ok) return no(`he has not approved it yet: it passes once he picks «${item.step.label}» on the card (or says a plain yes while it is the one question open)`);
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

/** What a grant spends when a job takes it: a step card, or a member's request carrying one. */
export type GrantClaim = { kind: 'card'; id: string } | { kind: 'request'; id: string };

/**
 * Take the grant for one job, inside the record's own locked write (one card, one step: two calls
 * at once never both pass). Returns the stamp, or null when it was already taken. Mutates `s`.
 */
export function claimStep(s: Pick<SuperState, 'queue'>, claim: GrantClaim, now = Date.now()): number | null {
  if (claim.kind === 'card') {
    const q = s.queue.find((x) => x.id === claim.id && x.kind === 'ask');
    if (!q?.step?.ok || q.step.no || q.step.used !== undefined) return null;
    q.step.used = now;
    return now;
  }
  const r = s.queue.find((x) => x.id === claim.id && x.kind === 'request' && x.state !== 'done');
  if (!r?.outward || r.outwardUsed !== undefined) return null;
  r.outwardUsed = now;
  return now;
}

/** A claim whose job was then refused before any record carried it: given back. Mutates `s`. */
export function releaseStep(s: Pick<SuperState, 'queue' | 'children' | 'pool'>, claim: GrantClaim, stamp: number): void {
  if (claim.kind === 'card') {
    const q = s.queue.find((x) => x.id === claim.id && x.kind === 'ask');
    if (q?.step && q.step.used === stamp && !carriesCard(s, claim.id)) delete q.step.used;
    return;
  }
  const r = s.queue.find((x) => x.id === claim.id && x.kind === 'request');
  if (!r?.outward || r.outwardUsed !== stamp) return;
  const step = r.outward.step;
  const carried = Object.values(s.children).some((c) => c.outward?.step === step) || s.pool.some((p) => p.outward?.step === step);
  if (!carried) delete r.outwardUsed;
}
