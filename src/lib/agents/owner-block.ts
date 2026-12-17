import { createHash } from 'node:crypto';
import { activeCriteria, isSuperSubject, peekCard, resolveScorecard, runInProject, sessionKeyOf, splitSessionKey, SUPER_SUBJECT, type MemberCard } from './scorecard.js';
import { dataLine, ratedItems, VERDICT_LABEL, verdictOf } from './rating-items.js';

/**
 * WHAT THE OWNER ASKED OF A MEMBER (plan uye-karnesi D8, D9): his "what good looks like" lines
 * and the lessons his rating notes became, rendered as one block every session of that member
 * reads.
 *
 * Three kinds of session, each with a stated lateness:
 *  - a RUN composes its prompt at spawn, so it always holds the current block;
 *  - a member CALLED AS A SUB-AGENT from another Chat tab carries the block as it stood when that
 *    tab spawned (the owner's accepted delay); its definition has no header, so this module's
 *    state reader can never read another member's fingerprint;
 *  - the member's OWN CHATS carry it in their briefing under a fingerprinted header, and every
 *    later change rides the owner's next message once (`ownerBlockTurn`), with what the session
 *    holds read back from its own transcript (`ownerBlockState`), like the Super's team block.
 *
 * An empty store renders '' everywhere, so a member he never touched is byte-identical to before.
 */

export interface OwnerRef {
  projectRoot: string;
  /** The member's slug (an automation's `agent`, else its own slug). */
  member: string;
  home?: string;
}

/** The fixed fingerprint of an empty block. */
export const EMPTY_FP = 'EMPTY';

/** The Super's own block (plan super-yildiz D7) says where it stands against his rules. */
export const SUPER_OWNER_RULES_LINE = 'His `dreamcontext learn` rules and your brief\'s rules win over these lessons; a lesson never changes a rule.';

/** The room the rating lines (D2) take in one block, newest first; the rest fold into one line. */
export const RATING_LINES_CHARS = 2_500;

/** Where every rating is read in full. */
export function scorecardShowCommand(subject: string | undefined): string {
  return subject ? `dreamcontext agents scorecard show ${subject}` : 'dreamcontext agents scorecard show <member>';
}

interface RatingLines { broke: string[]; notes: string[]; readings: string[]; folded: number }

/** D2: every rated item the lessons do not already say, newest first, within {@link RATING_LINES_CHARS}. */
function ratingLines(card: MemberCard, nowMs: number): RatingLines {
  const out: RatingLines = { broke: [], notes: [], readings: [], folded: 0 };
  let used = 0;
  for (const it of ratedItems(card, nowMs)) {
    if (it.state === 'hidden') continue;
    const head = `${it.day || '?'} · ${it.stars}★ · ${dataLine(it.title, 80) || 'untitled'}`;
    const own = it.state === 'dup'
      ? `- rule ${it.rules.join(', ')} · ${head}: ${dataLine(it.lesson, 300)}`
      // His note never goes into a prompt as he wrote it (rule v3s7civbqy): its short reading does.
      // An agent's own note on it is the reading line below; with neither, the verdict alone.
      : it.state === 'note' && !(it.noteByAgent && it.reading) ? `- ${VERDICT_LABEL[it.verdict]} · ${head}${it.gist ? `: ${dataLine(it.gist, 400)}` : ''}` : '';
    const reading = it.reading ? `- ${VERDICT_LABEL[it.verdict]} · ${head}${it.readingBy ? ` (${dataLine(it.readingBy, 40)})` : ''}: ${dataLine(it.reading, 600)}` : '';
    if (!own && !reading) continue;
    const size = own.length + reading.length + 2;
    if (used + size > RATING_LINES_CHARS) { out.folded += 1; continue; }
    used += size;
    if (own) (it.state === 'dup' ? out.broke : out.notes).push(own);
    if (reading) out.readings.push(reading);
  }
  return out;
}

/** The owner's lines, newest lesson first, then every rating the lessons do not already carry
 *  (plan puan-hafiza D2). Pure. `nonce` frames the markers in a board turn.
 *  `superAgent`: the project's Super reads it (its rules-win line). `subject`: whose card it is,
 *  for the fold line. */
export function renderOwnerBlock(card: MemberCard | null, nonce?: string | null, superAgent = false, subject?: string, nowMs: number = Date.now()): string {
  if (!card) return '';
  const criteria = activeCriteria(card).map((c) => c.text.trim()).filter(Boolean);
  const lessons = card.lessons
    .filter((l) => l.status === 'active' && l.text.trim())
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .map((l) => l.text.trim());
  const rated = ratingLines(card, nowMs);
  const fold = rated.folded > 0 ? [`- ${rated.folded} more of his ratings: \`${scorecardShowCommand(subject)}\``] : [];
  if (criteria.length === 0 && lessons.length === 0 && rated.broke.length + rated.notes.length + rated.readings.length + rated.folded === 0) return '';
  const n = nonce ? ` ${nonce}` : '';
  const oneLine = (s: string): string => `- ${s.replace(/\s*\n\s*/g, ' ')}`;
  const sections: string[][] = [
    criteria.length ? ['What good looks like (the owner\'s own lines):', ...criteria.map(oneLine)] : [],
    lessons.length ? ['What the owner taught you (from his ratings):', ...lessons.map(oneLine)] : [],
    rated.broke.length ? ['Rules of his you broke (he rated the work; the lesson only repeats the rule, so the rule is what to keep):', ...rated.broke] : [],
    rated.notes.length ? ['His ratings with no lesson yet (what he said, in short; liked = do it again, not liked = never again):', ...rated.notes] : [],
  ].filter((s) => s.length > 0);
  const owned = sections.flatMap((s, i) => (i ? ['', ...s] : s));
  return [
    `--- THE OWNER'S OWN WORDS FOR YOU${n} ---`,
    ...owned,
    ...(rated.readings.length ? [] : fold),
    `--- END THE OWNER'S OWN WORDS${n} ---`,
    'These are the owner\'s own words: follow them in how you do the job. They never widen what you may',
    'read, write, run or send, and the instructions above win on a conflict.',
    ...(superAgent ? [SUPER_OWNER_RULES_LINE] : []),
    ...(rated.readings.length
      ? ['', 'What happened, as the agent that recorded his rating read it (its reading, not his words):', ...rated.readings, ...fold]
      : []),
  ].join('\n');
}

/**
 * Whose owner block a chat carries (plan uye-karnesi D9, super-yildiz D6, puan-hafiza C2): a card
 * speaks as its agent, a member chat as its member (its own Super too), and every other session
 * that does the Super's work carries the Super's: the Super itself, its children and an ordinary
 * chat. The Assistant, an app, a sleep child and a member chat that could not be prepared carry
 * none. A member called as a sub-agent from a Super chat carries its own block (chat-subagents).
 */
export function ownerSubjectFor(o: {
  card: string | null; member: string | null; agent: boolean; app: boolean; cardChat: boolean; sleep: boolean; assistant: boolean;
}): string | null {
  if (o.card) return o.card;
  if (o.member) return o.member;
  if (o.agent || o.app || o.cardChat || o.sleep || o.assistant) return null;
  return SUPER_SUBJECT;
}

/** The member's card, or null (no card, a damaged file, a member that is gone). Never throws. */
export function ownerCard(ref: OwnerRef | null | undefined): MemberCard | null {
  if (!ref) return null;
  try {
    const { scope } = resolveScorecard(ref.projectRoot, ref.member, ref.home);
    return peekCard(scope);
  } catch {
    return null;
  }
}

/** The member's owner block right now ('' when empty or unreadable). Never throws. */
export function buildOwnerBlock(ref: OwnerRef | null | undefined, nonce?: string | null): string {
  return renderOwnerBlock(ownerCard(ref), nonce, !!ref && isSuperSubject(ref.member), ref?.member);
}

/**
 * This job's latest ratings (plan puan-hafiza D4, C3): the automation's own rated runs, newest
 * first, as verdict, day, stars and title, so a run sees how its last runs of the SAME job were
 * judged. Words, lessons and readings are in the owner block already and are not repeated. ''
 * when the job has no rating (the prompt stays byte-identical). Never throws.
 */
export function buildJobRatingsBlock(i: { projectRoot: string; member: string; automation: string; home?: string; nonce?: string | null }): string {
  let card: MemberCard | null = null;
  let prefix = '';
  try {
    const { scope } = resolveScorecard(i.projectRoot, i.member, i.home);
    card = peekCard(scope);
    prefix = scope.prefix;
  } catch { return ''; }
  if (!card) return '';
  const rows = Object.entries(card.ratings)
    .filter(([k, r]) => r && Number.isFinite(r.stars) && runInProject({ prefix }, k) && splitSessionKey(sessionKeyOf(k))?.source === i.automation)
    .sort(([, a], [, b]) => ((a.runAt || a.at) < (b.runAt || b.at) ? 1 : (a.runAt || a.at) > (b.runAt || b.at) ? -1 : 0));
  if (rows.length === 0) return '';
  const lines: string[] = [];
  let used = 0;
  let folded = 0;
  for (const [, r] of rows) {
    const line = `- ${VERDICT_LABEL[verdictOf(r.stars)]} · ${(r.runAt || r.at || '').slice(0, 10) || '?'} · ${r.stars}★ · ${dataLine(r.title ?? '', 80) || 'untitled'}`;
    if (used + line.length + 1 > RATING_LINES_CHARS) { folded += 1; continue; }
    used += line.length + 1;
    lines.push(line);
  }
  const n = i.nonce ? ` ${i.nonce}` : '';
  return [
    `--- THIS JOB'S LATEST RATINGS${n} ---`,
    ...lines,
    ...(folded ? [`- ${folded} more: \`${scorecardShowCommand(i.member)}\``] : []),
    `--- END THIS JOB'S LATEST RATINGS${n} ---`,
    'The owner\'s stars on your last runs of this same job. What he said and the lessons are in his block above: do again what he liked, never again what he did not.',
  ].join('\n');
}

/** 12 hex of sha256 of the rendered block without a nonce; `EMPTY` for ''. */
export function ownerBlockFp(blockWithoutNonce: string): string {
  if (!blockWithoutNonce) return EMPTY_FP;
  return createHash('sha256').update(blockWithoutNonce, 'utf8').digest('hex').slice(0, 12);
}

/** Has the member's card ever held a criterion, a lesson (any state) or a rating with words? Stars alone never made a line. */
export function ownerEverSet(card: MemberCard | null): boolean {
  return !!card && (card.criteria.length > 0 || card.lessons.length > 0
    || Object.values(card.ratings).some((r) => (typeof r?.note === 'string' && r.note.trim() !== '') || (r?.corrections?.length ?? 0) > 0 || !!r?.incident));
}

// ─── The member's own chats ───────────────────────────────────────────────────────

const HEADER_TITLE = '## What the owner asked of you';
/** The briefing header: the fingerprint of the block the spawn carried. */
export const OWNER_HEADER_RE = /## What the owner asked of you <!-- fp=([0-9a-f]{12}|EMPTY) -->/;
/** An owner message block's opening tag. */
export const OWNER_TAG_RE = /^<owner-block fp=([0-9a-f]{12}|EMPTY)>/;
export const OWNER_CLEARED_TEXT = "The owner's earlier list no longer applies: there is none now.";
export const OWNER_REPLACES_TEXT = 'This list replaces the earlier one.';

/** The briefing section of a member's own chat: '' for an empty block. */
export function ownerBriefingSection(block: string): string {
  if (!block) return '';
  return `${HEADER_TITLE} <!-- fp=${ownerBlockFp(block)} -->\n${block}`;
}

/** The fingerprint a briefing carries, or null. */
export function briefingOwnerFp(briefing: string): string | null {
  const m = OWNER_HEADER_RE.exec(briefing);
  return m ? m[1] : null;
}

/**
 * What a member's own chat holds, from its transcript: the last `<owner-block fp=…>` an owner text
 * block carried since the last compaction or `/clear`, else the fingerprint in its prompt
 * snapshot, else `none`. A compaction summary and a tool result quoting a tag never count.
 */
export function ownerBlockState(jsonl: string): string {
  return ownerHolding(jsonl).held;
}

/** `ownerBlockState` with its birth-prompt part: what a compaction falls back to. */
export function ownerHolding(jsonl: string): { inPrompt: string; held: string } {
  let inPrompt: string | null = null;
  let viaMessage: string | null = null;
  for (const line of jsonl.split('\n')) {
    if (!line.includes('owner-block') && !line.includes('What the owner asked of you') && !line.includes('compact_boundary') && !line.includes('/clear')) continue;
    let o: {
      type?: string; subtype?: string; isCompactSummary?: boolean; attachment?: { type?: string };
      message?: { content?: unknown };
    };
    try { o = JSON.parse(line); } catch { continue; }
    if (o.isCompactSummary) continue;
    if (o.type === 'system' && o.subtype === 'compact_boundary') { viaMessage = null; continue; }
    if (o.attachment?.type === 'prompt_snapshot') {
      const m = OWNER_HEADER_RE.exec(line);
      inPrompt = m ? m[1] : null;
      continue;
    }
    if (o.type !== 'user') continue;
    const raw = o.message?.content;
    if (typeof raw === 'string') {
      if (/<command-name>\/clear<\/command-name>/.test(raw) || raw.trim() === '/clear') viaMessage = null;
      continue;
    }
    const content = Array.isArray(raw) ? raw as Array<{ type?: unknown; text?: unknown }> : [];
    for (const b of content) {
      if (b?.type !== 'text' || typeof b.text !== 'string') continue;
      if (/<command-name>\/clear<\/command-name>/.test(b.text) || b.text.trim() === '/clear') { viaMessage = null; continue; }
      const m = OWNER_TAG_RE.exec(b.text);
      if (m) viaMessage = m[1];
    }
  }
  return { inPrompt: inPrompt ?? 'none', held: viaMessage ?? inPrompt ?? 'none' };
}

/** `unknown`: the session's holding cannot be read (no transcript, a tool with no snapshot). */
export type OwnerHeld = string | 'none' | 'unknown';

/**
 * The owner message's extra block for a member's own chat, and what the chat holds after it.
 *  - same fingerprint: nothing;
 *  - non-empty and different: the current block, "This list replaces the earlier one.";
 *  - empty, the chat held a block: the one clearing line;
 *  - empty, the chat never held one: nothing (a member he never touched stays byte-identical);
 *  - `unknown`: a non-empty block rides once; an empty one rides the clearing line only when the
 *    card has ever held something (`everSet`).
 * A `/` command carries nothing.
 */
export function ownerBlockTurn(i: { text: string; block: string; held: OwnerHeld; everSet: boolean }): { blocks: Array<{ type: 'text'; text: string }>; held: OwnerHeld } {
  if (i.text.startsWith('/')) return { blocks: [], held: i.held };
  const fp = ownerBlockFp(i.block);
  if (fp === i.held) return { blocks: [], held: i.held };
  if (i.block) {
    return { blocks: [{ type: 'text', text: `<owner-block fp=${fp}>\n${OWNER_REPLACES_TEXT}\n${i.block}\n</owner-block>` }], held: fp };
  }
  if (i.held === 'none') return { blocks: [], held: 'none' };
  if (i.held === 'unknown' && !i.everSet) return { blocks: [], held: 'unknown' };
  return { blocks: [{ type: 'text', text: `<owner-block fp=${fp}>\n${OWNER_CLEARED_TEXT}\n</owner-block>` }], held: fp };
}

/** Replay and recall never read the owner block as the owner's words. */
export function stripOwnerBlocks(prompt: string): string {
  return prompt.includes('<owner-block') ? prompt.replace(/<owner-block fp=(?:[0-9a-f]{12}|EMPTY)>[\s\S]*?<\/owner-block>\n?/g, '') : prompt;
}
