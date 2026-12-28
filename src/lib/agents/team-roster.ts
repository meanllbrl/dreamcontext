import { createHash } from 'node:crypto';
import { NAME_IS_A_LABEL, nameData } from '../automations/name-data.js';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { listAgentTargets } from './store.js';
import { identityOnly } from './compose.js';
import { nameOf, summaryOf } from './agent-summary.js';
import { foreignOwner } from './owner.js';
import { getAutomation } from '../automations/store.js';
import { approvedTarget, checkApproval, type ApprovalVerdict, type PendingApprovalChange } from '../automations/registry.js';
import { chatSubagents, type ChatSubagents } from '../automations/chat-subagents.js';
import type { AutomationManifest } from '../automations/types.js';
import { wrapUntrusted } from '../assistant/autonomy.js';
import { bm25Search, RECALL_STRONG_SCORE, type CorpusDoc, type RecallHit } from '../recall.js';
import { buildCorpusCached } from '../recall-corpus-cache.js';
import { readVaultHeadSafe } from '../vault-read.js';
import { SUPER_EVENT_PREFIXES, aboutHeads } from '../super/types.js';
import { isCardFeedbackText } from '../chat-view-spec.js';
import { APP_BLOCK_TAGS } from '../owner-turn-text.js';

/**
 * THE PROJECT'S AI TEAM, AS THE SUPER AGENT AND THE CHATS SEE IT (task super-agent-isi-bolerken-
 * once-ai-team-e-bakar-…, plan r8). The owner made standing specialists (a revenue keeper, a funnel
 * QA, a competitor watcher); a job in one's field is that member's job.
 *
 * - The Super Agent gets ONE route: its own `## Your AI Team` block (spawn) or `<super-team>` block
 *   (an owner message, when the team changed since it last saw one), and `super team ask`. No
 *   `--agents`, no generic roster: a sub-agent would run inside its own context and bypass the
 *   member's thread, card and run approval.
 * - An ordinary Chat tab keeps its `--agents` and gets a routing rule (`chatSpawnRoster`): it
 *   suggests the member and calls it on the owner's yes.
 * - A member's state is ONE reading (`memberCallState`), the very steps `super team ask` takes
 *   through `sayToAgent`, so the list and the verb can never disagree.
 *
 * Pure but for the reads (manifests, the machine-local approval registry, the recall corpus).
 * Every function takes `home?` and hands it to `checkApproval` and to the member listing (global agents).
 */

export type MemberState = 'ready' | 'needs-approval' | 'off';

export interface TeamMember {
  slug: string;
  /** The agent's own name (never a bound automation's). */
  title: string;
  /** The head of its prompt, one line: its field. */
  role: string;
  state: MemberState;
  /** The Lab insight slugs its prompt names (a whole word, or a `prefix-*` wildcard). */
  watches: string[];
}

/** Where `super team ask` stands with one member: what `sayToAgent` judges, in its order. */
export interface MemberCall {
  /** `missing`: no such member; `not_owner`: a colleague's member, read-only here (never listed). */
  state: MemberState | 'missing' | 'not_owner';
  manifest: AutomationManifest | null;
  verdict: ApprovalVerdict | null;
  /** Ready on its last approved text while a newer version waits for the owner's card. */
  pending?: PendingApprovalChange | null;
}

/**
 * The member's call state, judged on the SLOT `super team ask` judges (`getAutomation(slug)`: a
 * same-slug automation wins over the agent, as Acme's `doctor`), never the composed target:
 * missing, then turned off, then the RUN approval (a foreign owner first). Throws what
 * `getAutomation` throws; `sayToAgent` turns that into its `say_refused`.
 */
export function memberCallState(contextRoot: string, slug: string, home?: string): MemberCall {
  const manifest = getAutomation(contextRoot, slug, home);
  if (!manifest) return { state: 'missing', manifest: null, verdict: null };
  if (!manifest.enabled) return { state: 'off', manifest, verdict: null };
  // The same question every run asks (`approvedTarget`): a change waiting for the owner's card
  // leaves the member ready on its last approved text, which is what `manifest` then is.
  const view = approvedTarget(dirname(contextRoot), manifest, home, 'run');
  const verdict = view.verdict;
  if (!verdict.approved && verdict.reason === 'not_owner') return { state: 'not_owner', manifest, verdict };
  if (!verdict.approved) return { state: 'needs-approval', manifest, verdict };
  return { state: 'ready', manifest: view.manifest, verdict, pending: view.pending };
}

const STATE_RANK: Record<MemberState, number> = { ready: 0, 'needs-approval': 1, off: 2 };

/** Every insight slug of this project (`lab/insights/<slug>.md`). */
function insightSlugs(contextRoot: string): string[] {
  try {
    return readdirSync(join(contextRoot, 'lab', 'insights'))
      .filter((f) => f.endsWith('.md'))
      .map((f) => f.slice(0, -3));
  } catch { return []; }
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The insights a prompt names: a slug as a whole word, or through `prefix-*` (`mrr-*`). */
export function watchedInsights(prompt: string, slugs: readonly string[]): string[] {
  const prefixes = [...prompt.matchAll(/(?<![A-Za-z0-9_-])([a-z0-9][a-z0-9-]*-)\*/g)].map((m) => m[1]);
  return slugs.filter((slug) =>
    new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(slug)}(?![A-Za-z0-9_-])`).test(prompt)
    || prefixes.some((p) => slug.startsWith(p)));
}

/**
 * The AI Team as the Super Agent can use it: every agent (`listAgentTargets`, the roster's source
 * and order) but the missing and the foreign-owned, ready first, then needs-approval, then off.
 * One unreadable member costs its line, never the list; `onUnread` hears of it (a caller that keeps
 * the list must not keep one with a line missing).
 */
export function collectTeam(contextRoot: string, home?: string, onUnread?: () => void): TeamMember[] {
  let targets: AutomationManifest[] = [];
  try { targets = listAgentTargets(contextRoot, home); } catch { targets = []; onUnread?.(); }
  const slugs = insightSlugs(contextRoot);
  const out: TeamMember[] = [];
  for (const m of targets) {
    try {
      const call = memberCallState(contextRoot, m.slug, home);
      if (call.state === 'missing' || call.state === 'not_owner') continue;
      // A colleague's member is never listed, turned off too: `memberCallState` says `off` before
      // it reaches the owner (sayToAgent's order: disabled before not_owner), so ask the slot here.
      if (call.manifest && foreignOwner(call.manifest)) continue;
      const own = identityOnly(m);
      out.push({ slug: m.slug, title: nameOf(m), role: summaryOf(own), state: call.state, watches: watchedInsights(own.prompt, slugs) });
    } catch { onUnread?.(); /* one unreadable member costs its line */ }
  }
  return out
    .map((member, i) => ({ member, i }))
    .sort((a, b) => STATE_RANK[a.member.state] - STATE_RANK[b.member.state] || a.i - b.i)
    .map(({ member }) => member);
}

/** What the team looks like to the Super: a change to any member's name, field or state is a
 *  new fingerprint (and so a new block for a resumed session). */
export function teamFingerprint(members: readonly TeamMember[]): string {
  const h = createHash('sha256');
  h.update(JSON.stringify(members.map((m) => [m.slug, m.title, m.state, m.role])));
  return h.digest('hex').slice(0, 12);
}

/** The whole block (header, rules and member lines) stays under this; the rest is counted. */
export const TEAM_BLOCK_MAX_CHARS = 2_300;
/** A member's field in the block: shorter than the chat roster's, so more members fit. */
const BLOCK_ROLE_CHARS = 110;

/** The server-written header line of the spawn block; its fingerprint is what a resume reads. */
export const teamBlockHeader = (fp: string): string => `## Your AI Team <!-- fp=${fp} -->`;
const HEADER_RE = /## Your AI Team <!-- fp=([0-9a-f]{12}) -->/;

const STATE_LABEL: Record<MemberState, string> = { ready: 'ready', 'needs-approval': 'needs approval', off: 'off' };

const TEAM_RULES = [
  "The owner's standing specialists. For EVERY job, before you delegate it or answer it yourself: does it fall in one member's",
  'field below? Then a diagnosis, a draft, a send, anything that changes something, or a job across several sources is that',
  "member's job. A small read of ONE source (one chat, one record), changing nothing, is yours when you can reach it.",
  '- ready: `dreamcontext super team ask <slug> "<self-contained ask>" --brief "<line>"`; `--model`/`--effort` for this job',
  '  only; `--light` for a one-source read you cannot reach yourself (read-only tools, cheap model). Never a plain child for',
  '  a member\'s job. Its result comes back as an event (`team=<job> event=done`, with its Answer); `dreamcontext super read',
  '  <team-id>` gives it whole; relay it when the owner waits on it. A follow-up is another `super team ask` to that member.',
  '- the job is a plan from a member\'s post in Threads: add `--post <ref>`. `postJobs` in `super state` is what he already',
  '  told members to do under their posts: never delegate that again; the same work joins it with `--post <ref>`.',
  '- needs approval: still `super team ask` it (the owner gets the approval question); tell him in one line; a plain child',
  '  only if he says so.',
  '- off: tell him once, then the plain way.',
  'A job across fields: each member its part. Nothing fits: the plain way. You no longer call agents as sub-agents: any',
  "earlier `## This project's agents` section does not apply to you.",
];

/**
 * The Super Agent's `## Your AI Team` block, '' when there is no member. The header and rules are
 * the server's; the member lines (a shared brain's text) ride inside ONE `wrapUntrusted` fence, so
 * a member's prompt can neither forge the header nor a rule. Members are named until
 * TEAM_BLOCK_MAX_CHARS; the rest are counted.
 */
export function renderSuperTeamBlock(members: readonly TeamMember[], vault: string): string {
  if (members.length === 0) return '';
  const head = [teamBlockHeader(teamFingerprint(members)), ...TEAM_RULES].join('\n');
  const lineOf = (m: TeamMember): string => {
    const role = m.role.length > BLOCK_ROLE_CHARS ? `${m.role.slice(0, BLOCK_ROLE_CHARS - 1).trimEnd()}…` : m.role;
    return `- \`${m.slug}\` ${m.title} · ${STATE_LABEL[m.state]}: ${role}`;
  };
  const more = (n: number): string => `+${n} more: \`dreamcontext super state\` lists all`;
  const lines: string[] = [];
  const render = (ls: string[]): string => `${head}\n${wrapUntrusted(vault, ls.join('\n'))}`;
  for (let i = 0; i < members.length; i++) {
    const next = [...lines, lineOf(members[i])];
    const rest = members.length - i - 1;
    const candidate = rest > 0 ? [...next, more(rest)] : next;
    if (render(candidate).length > TEAM_BLOCK_MAX_CHARS) {
      // The member does not fit: name the rest by count (at least the first line always rides).
      if (lines.length === 0) { lines.push(lineOf(members[i]).slice(0, 200)); continue; }
      lines.push(more(members.length - i));
      return render(lines);
    }
    lines.push(lineOf(members[i]));
  }
  return render(lines);
}

/** The fingerprint a block's own header carries, or null (a team-less spawn, or no block). */
export function teamBlockFingerprint(block: string): string | null {
  const m = HEADER_RE.exec(block.split('\n', 1)[0] ?? '');
  return m ? m[1] : null;
}

/** The Super's spawn block for this project ('' with no team). A failed read is ''. */
export function superSpawnTeamBlock(contextRoot: string, vault: string, home?: string): string {
  try { return renderSuperTeamBlock(collectTeam(contextRoot, home), vault); } catch { return ''; }
}

/**
 * An ordinary Chat tab's `--agents` and roster (`routing: true`: the routing rule), or today's
 * sub-agent wording byte for byte (`routing: false`: a Super child, an agent's own tab).
 */
export function chatSpawnRoster(contextRoot: string, opts: { exclude?: string; home?: string; routing: boolean; ruleOnly?: boolean }): ChatSubagents | null {
  return chatSubagents(contextRoot, { exclude: opts.exclude, home: opts.home, routing: opts.routing, ...(opts.ruleOnly ? { ruleOnly: true } : {}) });
}

// ─── A resumed or compacted Super: the block on an owner message ──────────────────────

/** The message block's opening tag; a resume reads only a user text block that starts with it. */
export const SUPER_TEAM_TAG_RE = /^<super-team fp=([0-9a-f]{12})>/;
export const EMPTY_TEAM_TEXT = 'Your AI Team is now empty: no member takes jobs any more; do every job the plain way.';

/**
 * The owner message's extra blocks for the Super Agent: `briefText` (SUPER_BRIEF_TEXT, when the
 * caller found it due: lib never imports server code), then `<super-team fp=…>` when the team the
 * Super holds (`teamDelivered`) is not the current one (`fingerprint`). A team that became empty
 * after a non-empty one gets one short line; a team-less Super that never held one gets nothing.
 * A `/` command carries none. `delivered` is what the Super holds once these blocks are written.
 */
export function superOwnerTurnBlocks(i: {
  text: string; briefText: string | null; teamBlock: string; fingerprint: string; teamDelivered: string | null;
}): { blocks: Array<{ type: 'text'; text: string }>; delivered: string | null } {
  if (i.text.startsWith('/')) return { blocks: [], delivered: i.teamDelivered };
  const blocks: Array<{ type: 'text'; text: string }> = [];
  if (i.briefText) blocks.push({ type: 'text', text: i.briefText });
  let delivered = i.teamDelivered;
  if (i.teamBlock && i.fingerprint !== i.teamDelivered) {
    blocks.push({ type: 'text', text: `<super-team fp=${i.fingerprint}>\n${i.teamBlock}\n</super-team>` });
    delivered = i.fingerprint;
  } else if (!i.teamBlock && i.teamDelivered !== null && i.teamDelivered !== i.fingerprint) {
    blocks.push({ type: 'text', text: `<super-team fp=${i.fingerprint}>\n${EMPTY_TEAM_TEXT}\n</super-team>` });
    delivered = i.fingerprint;
  }
  return { blocks, delivered };
}

/**
 * Which team a resumed Super session holds, read from its transcript the way `superBriefState`
 * reads the brief revision: `inPrompt` = the fingerprint in its system-prompt snapshot's header;
 * `delivered` = the last `<super-team fp=…>` an owner message carried since the last compaction,
 * else `inPrompt`. A compaction summary is never delivery, and a tool result quoting a tag is not
 * an owner text block.
 */
export function superTeamState(jsonl: string): { inPrompt: string | null; delivered: string | null } {
  let inPrompt: string | null = null;
  let viaMessage: string | null = null;
  for (const line of jsonl.split('\n')) {
    if (!line.includes('Your AI Team') && !line.includes('super-team') && !line.includes('compact_boundary')) continue;
    let o: { type?: string; subtype?: string; isCompactSummary?: boolean; attachment?: { type?: string }; message?: { content?: unknown } };
    try { o = JSON.parse(line); } catch { continue; }
    if (o.isCompactSummary) continue;
    if (o.type === 'system' && o.subtype === 'compact_boundary') { viaMessage = null; continue; }
    if (o.attachment?.type === 'prompt_snapshot') {
      const m = HEADER_RE.exec(line);
      inPrompt = m ? m[1] : null;
      continue;
    }
    const content = Array.isArray(o.message?.content) ? o.message.content as Array<{ type?: unknown; text?: unknown }> : [];
    if (o.type !== 'user') continue;
    for (const b of content) {
      const m = b?.type === 'text' && typeof b.text === 'string' ? SUPER_TEAM_TAG_RE.exec(b.text) : null;
      if (m) viaMessage = m[1];
    }
  }
  return { inPrompt, delivered: viaMessage ?? inPrompt };
}

/** Recall's own input never matches on the Super's roster: its `<super-team>` blocks are cut. */
export function stripSuperTeamBlocks(prompt: string): string {
  return prompt.includes('<super-team') ? prompt.replace(/<super-team fp=[0-9a-f]{12}>[\s\S]*?<\/super-team>\n?/g, '') : prompt;
}

// ─── Does a job fall in a member's field? ─────────────────────────────────────────────

/**
 * The raw BM25 score the top `agent` hit must reach for a job to count as a member's, calibrated
 * on the eval fixture (Orbit + Ledger, Probe, Lookout, Atlas; tests/unit/team-roster.test.ts holds
 * the cases): "Run the signup funnel test end to end" probe 10.2, "What are competitors running in
 * ads this week?" lookout 9.3, "What's this month's revenue?" ledger 2.6 hint; "Fix the typo in
 * the onboarding title" probe 1.2, "Write the release notes for the onboarding polish" atlas 2.4,
 * a dark-mode toggle (no agent hit) do not. Above the recall block's own gate (2.0).
 */
export const TEAM_FIT_MIN_SCORE = 2.5;
/** A query's share of a long prompt. */
export const FIT_QUERY_CHARS = 2_000;

/** One AI Team match: what the member line reads of an `agent` or `insight` hit (no body). */
export interface TeamHit {
  type: string;
  slug: string;
  title: string;
  score: number;
}

/** The AI Team line's search text for a prompt: the owner's own words, cut; null when under 3 characters. */
export function teamFitQuery(prompt: string): string | null {
  const words = ownerWords(prompt);
  if (!words || words.length < 3) return null;
  return words.slice(0, FIT_QUERY_CHARS);
}

/** The member line's hits for `query`: the corpus top 10, `agent` and `insight` only (the line reads nothing else). */
export function teamHitsOf(query: string, corpus: CorpusDoc[], now?: Date): TeamHit[] {
  return bm25Search(query.slice(0, FIT_QUERY_CHARS), corpus, 10, { ...(now ? { now } : {}), snippets: false })
    .filter((h) => h.doc.type === 'agent' || h.doc.type === 'insight')
    .map((h) => ({ type: h.doc.type, slug: h.doc.slug, title: h.doc.title, score: h.score }));
}

/** Team hits that came over the wire; null when malformed. */
export function teamHitsFromWire(raw: unknown): TeamHit[] | null {
  if (!Array.isArray(raw)) return null;
  const out: TeamHit[] = [];
  for (const h of raw) {
    if (!h || typeof h !== 'object') return null;
    const { type, slug, title, score } = h as Record<string, unknown>;
    if (typeof type !== 'string' || typeof slug !== 'string' || typeof title !== 'string' || typeof score !== 'number') return null;
    out.push({ type, slug, title, score });
  }
  return out;
}

/** The top `agent` hit for `text` over the project's full local corpus (no federation: an
 *  agent-only corpus of four docs flattens IDF), when it is strong enough. */
function topAgentHit(contextRoot: string, text: string): RecallHit | null {
  const hits = bm25Search(text.slice(0, FIT_QUERY_CHARS), buildCorpusCached(contextRoot), 10, { snippets: false });
  const hit = hits.find((h) => h.doc.type === 'agent');
  return hit && hit.score >= TEAM_FIT_MIN_SCORE ? hit : null;
}

/**
 * The READY member whose field a job falls in, or null (`super delegate` warns with it, and still
 * starts the child). `text` is the brief and the head of the prompt.
 */
export function teamFit(contextRoot: string, text: string, home?: string): { slug: string; title: string; role: string } | null {
  try {
    const hit = topAgentHit(contextRoot, text);
    if (!hit) return null;
    const member = collectTeam(contextRoot, home).find((m) => m.slug === hit.doc.slug);
    return member && member.state === 'ready' ? { slug: member.slug, title: member.title, role: member.role } : null;
  } catch { return null; }
}

// ─── The prompt hook's AI TEAM MEMBER line ────────────────────────────────────────────

export type TeamRoute = 'super' | 'offer';

/** `DREAMCONTEXT_TEAM_ROUTE` as the hook reads it: '' and absent (terminals, runs) are off. */
export function teamRouteOf(raw: string | undefined): TeamRoute | null {
  return raw === 'super' || raw === 'offer' ? raw : null;
}

/**
 * The owner's own words in a prompt: the first text block with every reference header
 * (`aboutHeads`: a ↩ reply's quote, an agenda line) cut out, up to the first server-written block
 * (a line opening `<super-`, `<owner-` or `[super `). Null for a server-written Super turn
 * (`[super events]` …, the rotation's `Handoff:` turn): a team result naming a member must never
 * ask that member again.
 */
/** The fixed opening of the server's handoff turn after a rotation's `/clear`
 *  (context-watch.ts `handoffContinuePrompt`): server-written, never the owner's words. */
export const HANDOFF_TURN_PREFIX = 'Handoff: ';

/** The opening every relaunch message of the server shares (super/outbox.ts `RESUME_TEXT`,
 *  `REASK_TEXT`, `FIRST_PROMPT_LEAD`; a drift test pins it). Mirrored here so the prompt hook does
 *  not load the outbox's window and chat modules. */
export const RELAUNCH_PREFIX = '[dreamcontext] The app was restarted';
/** The opening of every note the server writes into a running session on its own (chat-registry's
 *  refused-call turn, heredoc-write.ts, inbox.ts `ALLOW_TURN_HEAD` / `REWRITE_TURN_HEAD`,
 *  review-gate.ts `REVIEW_RERUN_TEXT`; usage-readers.ts `SERVER_TURNS`; a drift test pins them).
 *  Fixed server text with none of his words: searching on it ran a judged recall on the same
 *  instructions every time (14 days: 24 turns, p50 13 s, 6 delivered; an Allow's turn hit the
 *  hook's 120 s cutoff 4 times while the child waited to run what he had just allowed). */
export const SERVER_NOTE_PREFIX = '[dreamcontext server] ';
/** The line put before a lost first job after a relaunch (outbox.ts `FIRST_PROMPT_LEAD`): the job
 *  that follows it is the turn's text. */
export const RELAUNCH_FIRST_LEAD = '[dreamcontext] The app was restarted just after this job was given to you, before it reached you, so nothing of it has run yet. Here it is now:\n\n';
/** The line the server puts ahead of new work for a full session (super/send-rotation.ts `newWorkLead`,
 *  MIRRORED, drift test in prompt-hook-diet.test.ts): the work after it is the turn's text. */
const FULL_SESSION_LEAD_RE = /^\[dreamcontext\] This session is at ~\d+k context tokens\.[^\n]*? A short answer: just answer\.\s*/;
/** A card answer's head (super/answer.ts `superAnswerText`, `superUnclearText`, `superAlreadyText`). */
const CARD_ANSWER_HEAD_RE = /^\[super answer\] item=[A-Za-z0-9_-]{1,64}( unclear| already)?(?=\s|$)/;
/** One `"<question>"="<pick>"` pair of a card answer, with the note he typed after it. */
const CARD_PAIR_RE = /("(?:[^"\\\n]|\\.)*")=("(?:[^"\\\n]|\\.)*")(?: notes: ("(?:[^"\\\n]|\\.)*"))?/g;
/** What he typed on an "Unclear? Ask again" tap (super/answer.ts `unclearMessage`). */
const CARD_UNCLEAR_SAID_RE = / They wrote: "([^\n]*?)"\. Ask again/;

/** A card answer read as a turn: what he typed, and what the card asked and he picked. */
export interface CardAnswer {
  /** The notes he typed (and the words of an "Unclear" tap), one per line; '' when he only tapped. */
  words: string;
  /** Each question with its pick (`question → pick`), one per line; '' when there is none. */
  about: string;
}

/**
 * A tapped card answer (`[super answer] item=<id>`, the Super's own `super ask` answered on the Mac,
 * the phone or Telegram) as a turn, or null for any other prompt. The whole turn used to read as
 * server text (the `[super ` cut), so a card answer got no recall, no patterns and no skill line.
 * The note he typed is his words; the question and the option he picked are what the turn is about
 * (an option label is the asking agent's text, so it reaches the judge fenced, never as his words).
 * A child's escalated question names no question (`"answer"="<pick>"`): its pick alone is the about.
 */
export function cardAnswer(prompt: string): CardAnswer | null {
  if (typeof prompt !== 'string') return null;
  const head = CARD_ANSWER_HEAD_RE.exec(prompt);
  if (!head) return null;
  // Every string in the answer is JSON-escaped, so it holds no newline of its own; the blocks the
  // server adds after it (`<owner-msg>`, `<owner-language>`) start a line with `<`.
  const rest = prompt.slice(head[0].length);
  const cut = /\n\s*</.exec(rest);
  const body = cut ? rest.slice(0, cut.index) : rest;
  const words: string[] = [];
  const about: string[] = [];
  const said = (raw: string | undefined): string => {
    if (!raw) return '';
    try { const v: unknown = JSON.parse(raw); return typeof v === 'string' ? v.trim() : ''; } catch { return ''; }
  };
  if (head[1] === ' unclear') {
    const m = CARD_UNCLEAR_SAID_RE.exec(body);
    if (m?.[1].trim()) words.push(m[1].trim());
  } else if (!head[1]) {
    for (const m of body.matchAll(CARD_PAIR_RE)) {
      const q = said(m[1]);
      const pick = said(m[2]);
      const note = said(m[3]);
      const picked = pick && pick !== '(no answer)' ? pick : '';
      if (q && q !== 'answer') about.push(picked ? `${q} → ${picked}` : q);
      else if (picked) about.push(picked);
      if (note) words.push(note);
    }
  }
  return { words: words.join('\n'), about: about.join('\n') };
}

/** The owner's part of a prompt (before the first server-written block), or null for a server-written turn. */
function ownerPart(prompt: string): string | null {
  prompt = prompt.replace(FULL_SESSION_LEAD_RE, '');
  if (SUPER_EVENT_PREFIXES.some((p) => prompt.startsWith(p)) || prompt.startsWith(HANDOFF_TURN_PREFIX)) return null;
  // A relaunch's continue or re-ask turn is the server's fixed text, the same on every restart:
  // searching on it ran a judged recall p50 ~18 s on each resumed child and picked on the wording.
  // A lost first job keeps its job text, without the lead.
  if (prompt.startsWith(RELAUNCH_FIRST_LEAD)) prompt = prompt.slice(RELAUNCH_FIRST_LEAD.length);
  else if (prompt.startsWith(RELAUNCH_PREFIX)) return null;
  if (prompt.startsWith(SERVER_NOTE_PREFIX)) return null;
  // The server's hidden card-feedback turn (a skipped card, the owner-text gate's "say it again in his
  // language") holds none of his words. Its inner `<owner-text-gate>` line used to be cut as a server
  // block, leaving the bare `<dreamcontext-card-feedback>` tag as the recall query: a full judged
  // recall (p50 ~11 s) on a tag.
  if (isCardFeedbackText(prompt)) return null;
  // A card answer: the notes he typed are his part; the rest of its text is the server's.
  const card = cardAnswer(prompt);
  if (card) return card.words;
  let text = prompt;
  const cut = /(^|\n)(<super-|<owner-|\[super )/.exec(text);
  if (cut) text = text.slice(0, cut.index);
  else {
    // Blocks joined without a newline: the owner-message block always rides the Super's message.
    const at = text.indexOf('<owner-msg');
    if (at >= 0) text = text.slice(0, at);
  }
  return text;
}

export function ownerWords(prompt: string): string | null {
  let text = ownerPart(prompt);
  if (text === null) return null;
  const heads = aboutHeads(text);
  for (const h of [...heads].reverse()) text = text.slice(0, h.at) + text.slice(h.end);
  return text.trim();
}

/**
 * What the owner's turn POINTS AT, from its reference headers (`aboutHeads`): an agenda line's
 * `line:`, a replied message's or a card's `quote:`, a task header's slug as words. Null when there
 * is none or the turn is server-written. The subject of the turn, for recall only (2026-11-20: a short
 * "is this tested, shall we move to the video" under an agenda line recalled nothing once the line
 * was cut). It is what the page showed him, never his instruction: {@link ownerWords} still
 * leaves it out, and the recall judge reads it fenced as data (`<about>`, recall-judge.ts).
 */
export function promptAbout(prompt: string): string | null {
  const card = cardAnswer(prompt);
  if (card) return card.about || null;
  const part = ownerPart(prompt);
  if (part === null) return null;
  // A header inside a block a machine wrote (a task notification's result) is not one he pointed at.
  const text = withoutMachineBlocks(part, '');
  const subjects: string[] = [];
  const heads = aboutHeads(text);
  heads.forEach((h, i) => {
    const block = text.slice(h.at, h.end);
    if (h.kind === 'task') { subjects.push(h.id.replace(/-/g, ' ')); return; }
    const m = /\n(?:line|quote): ([^\n]*)/.exec(block);
    if (!m) {
      // An agenda item with no `line:` (a Telegram reply to it): its subject is the message quoted
      // under the header (`Yanıtlanan mesaj: "…"`, `> …`), up to the next reference.
      const quoted = quotedUnder(text.slice(h.end, heads[i + 1]?.at ?? text.length));
      if (quoted) subjects.push(trimQuote(quoted));
      return;
    }
    try {
      const v: unknown = JSON.parse(m[1]);
      if (typeof v === 'string' && v.trim()) subjects.push(h.kind === 'reply' ? trimQuote(v.trim()) : v.trim());
    } catch { /* aboutHeads already checked the JSON; a bad one is skipped */ }
  });
  return subjects.length ? subjects.join('\n') : null;
}

/** A labelled quoted message (Telegram inbound: `Yanıtlanan mesaj: "…"`, `Alıntı: "…"`), its JSON string. */
const QUOTED_DATA_RE = /(?:^|\n)(?:Yanıtlanan mesaj|Alıntı|İletilen mesaj[^:\n]{0,60}|Replied message|Quote|quote): ("(?:[^"\\\n]|\\.)*")/;

/** The message quoted in a stretch of text: a labelled quote, else its `> ` lines; null when none. */
function quotedUnder(text: string): string | null {
  const m = QUOTED_DATA_RE.exec(text);
  if (m) {
    try {
      const v: unknown = JSON.parse(m[1]);
      if (typeof v === 'string' && v.trim()) return v.trim();
    } catch { /* not a JSON string: read as plain text below */ }
  }
  const lines = text.split('\n').filter((l) => /^\s*>\s?/.test(l)).map((l) => l.replace(/^\s*>\s?/, '').trim()).filter(Boolean);
  return lines.length ? lines.join(' ') : null;
}

/** A long quote keeps this much of its start in the recall search (with {@link trimQuote}'s titles). */
export const RECALL_QUOTE_HEAD_CHARS = 300;

/**
 * A long quoted message trimmed for the recall search: its first {@link RECALL_QUOTE_HEAD_CHARS}
 * characters (cut at a word) and, from the rest, every title it names (a `**bold**` heading, a
 * `` `task-or-feature-slug` ``), so a long Super message does not drown his few words (774-turn
 * replay, 2026-11-20: long replies recalled 39 → 36 with the whole quote in the search).
 */
export function trimQuote(quote: string): string {
  const flat = quote.replace(/\s+/g, ' ').trim();
  if (flat.length <= RECALL_QUOTE_HEAD_CHARS) return flat;
  const cut = flat.lastIndexOf(' ', RECALL_QUOTE_HEAD_CHARS);
  const head = flat.slice(0, cut > RECALL_QUOTE_HEAD_CHARS / 2 ? cut : RECALL_QUOTE_HEAD_CHARS);
  const rest = flat.slice(head.length);
  const named: string[] = [];
  for (const m of rest.matchAll(/\*\*([^*]{2,80})\*\*|`([a-z0-9]+(?:-[a-z0-9]+)+)`/g)) {
    const t = (m[1] ?? m[2]).trim();
    if (t && !named.includes(t) && !head.includes(t)) named.push(t);
    if (named.length >= 8) break;
  }
  return named.length ? `${head} ${named.join(' ')}` : head;
}

/** A recall, pattern or offer needs at least this much of the owner's text to search on. */
export const RECALL_QUERY_MIN_CHARS = 8;

/** Lines the server writes into a child's first message (super.ts DEV_SERVER_LINE, worktreePreamble, outwardLine). */
const SERVER_LINE_RE = /If you start a dev server, pin its url \(a `dream-view` pin\) so the owner sees the site\.|You work in your own git worktree: [^\n]{0,600}?(?:Never push and never merge into another branch\.|Never merge into another branch; push only as the next line says\.|Never merge locally; merge only as the next line says\.)|The server checked that (?:ref [0-9a-z]{6} is the owner's own message; the Super|rule [a-z0-9]{4,24} is his active standing rule; staging only, never production, release, publish or merge\. The Super) passed on this outward step[^\n]{0,2400}?say so in your report\.|The standing rule this step came from is no longer active: do not run it; ask the Super\.|This project delivers on board [a-z0-9-]{1,80}: a job that deploys ends with [^\n]{0,400}?`Board: not updated \(<why>\)`\.|Reference pictures from his messages \(match them exactly unless his words say otherwise\):[^\n]*|End with result screenshots at the reference's width, `result-<n>\.png` beside `ref\/`, and list the pairs in your report\.|^\d+ pictures? (?:was|were) no longer there\.$/gm;
/**
 * Blocks a harness or the app writes into a turn: a finished background task, a dictation tag, and
 * a sub-agent's or teammate's message (`<agent-message>`, its lead line and the harness note after
 * it), the harness's "[SYSTEM NOTIFICATION - NOT USER INPUT]" preamble before a task notification (2026-12:
 * read as his words, every background-task turn got an owner turn's rules and a recall on that preamble),
 * and the rules block the app appends to a child's first prompt or a dispatch
 * (`<dreamcontext-owner-rules>`, rules-delivery.ts DISPATCH_RULES_OPEN: never his words). Searching on a sub-agent's report sent several KB of model text to the judge: those turns ran
 * p50 5 s, p90 35 s, and some hit the hook's 120 s cutoff with nothing delivered.
 */
const MACHINE_BLOCK_RE = /\[SYSTEM NOTIFICATION - NOT USER INPUT\][^\n]*(?:\n(?!\s*\n)(?!<task-notification>)[^\n]*)*|<task-notification>[\s\S]*?(?:<\/task-notification>|$)|<voice-take\b[^>\n]{0,300}>|<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)|(?:Another Claude session sent a message:\s*)?<agent-message\b[\s\S]*?(?:<\/agent-message>|$)|That "other Claude session" is an agent[^\n]*|<dreamcontext-owner-rules>[\s\S]*?(?:<\/dreamcontext-owner-rules>|$)/g;
/** A closed block of the app's own (the browser note, a mode note, …), wherever it stands in the message. Its body
 *  never crosses another opening of the same tag: a tag he only names ahead of the real block keeps his words. */
const APP_BLOCK_RE = new RegExp(`<(${APP_BLOCK_TAGS})(?:\\s[^<>]{0,300})?>(?:(?!<\\1[\\s>])[\\s\\S])*?<\\/\\1>`, 'g');
/** Text minus every block a machine wrote. */
const withoutMachineBlocks = (text: string, by: string): string => text.replace(APP_BLOCK_RE, by).replace(MACHINE_BLOCK_RE, by);
/**
 * The labels Telegram's inbound text gives the message he replied to or quoted (telegram/inbound.ts
 * `inboundTurnText`, MIRRORED there, drift test in prompt-hook-diet.test.ts). That text is the
 * Super's own earlier message, as JSON-quoted data: searching on it sent recall after the reply's
 * subject instead of his words (a two-word "yes, go" searched on ~500 chars of the Super's report).
 * A forwarded message and a caption stay: those are what he brings.
 */
export const TELEGRAM_QUOTED_LABELS = ['Yanıtlanan mesaj', 'Alıntı', 'Başka sohbetten yanıt'] as const;
const TELEGRAM_QUOTED_RE = new RegExp(`(^|\\n)(?:${TELEGRAM_QUOTED_LABELS.join('|')}): "(?:[^"\\\\\\n]|\\\\.)*"`, 'g');
/** Text minus the Telegram quoted blocks above (what he replied to is not what he said). */
export function withoutTelegramQuotes(text: string): string {
  return text.replace(TELEGRAM_QUOTED_RE, '$1').trim();
}
/** The dock's page header (`[On page tasks view="…"]`): where he stood, not what he asked. */
const PAGE_HEADER_RE = /\[On page [^\]\n]*\]/g;
/** An absolute or home path: a file name the turn carries, not a word he searched for. */
const ABS_PATH_RE = /(^|[\s(`'"[])~?\/(?:[^\s/`'")\]]+\/)*[^\s`'")\]]*/g;

/**
 * The owner's own text in a prompt, paths kept: {@link ownerWords} minus every block a machine wrote
 * (a `<task-notification>`, the dev-server and worktree lines of a child's first message, a page
 * header). Null for a turn with nothing of his: a Super event, a handoff, a task notification.
 * The initializer and draw offers read this (they need the path he named); recall reads
 * {@link recallQuery}.
 */
export function promptOwnerText(prompt: string): string | null {
  const words = ownerWords(prompt);
  if (words === null) return null;
  const text = withoutMachineBlocks(words, ' ').replace(SERVER_LINE_RE, '').replace(PAGE_HEADER_RE, ' ').replace(TELEGRAM_QUOTED_RE, '$1').trim();
  return text.length > 0 ? text : null;
}

/**
 * What the prompt hook searches on: {@link promptOwnerText} without paths, whitespace folded. Null
 * when fewer than {@link RECALL_QUERY_MIN_CHARS} chars are left: the turn then gets no recall, peers,
 * patterns, skills gate or offers, only the lines that must always print (audit MM-1: 23-60% of
 * firings were machine turns recalling on a sub-agent's report or the app's wrapper text).
 */
export function recallQuery(prompt: string): string | null {
  const text = promptOwnerText(prompt);
  if (text === null) return null;
  const q = fold(text);
  return q.length >= RECALL_QUERY_MIN_CHARS ? q : null;
}

/** Paths out, whitespace folded: the form every recall query takes. */
function fold(text: string): string {
  return text.replace(ABS_PATH_RE, '$1 ').replace(/\s+/g, ' ').trim();
}

/** At most this much of what a turn points at joins its recall search (a bound on bytes, not on references). */
export const RECALL_ABOUT_MAX_CHARS = 1500;

/** One turn as memory recall reads it (the prompt hook, `judgedPromptRecall`). */
export interface RecallTurn {
  /** His own words, folded ('' when he wrote none beside a reference). The judge's `<turn>`. */
  words: string;
  /** What the turn points at ({@link promptAbout}, folded and bounded), or null. The judge's `<about>`. */
  about: string | null;
  /** What the local search runs on: his words first (a dense query keeps its start), then the about-text. */
  search: string;
}

/**
 * The recall side of a turn: {@link recallQuery}'s words plus the subject the turn points at. Null when
 * the two together are under {@link RECALL_QUERY_MIN_CHARS} or the turn has nothing of his. A short
 * "bu ne" under an agenda line still recalls on that line; patterns, offers and the team line keep
 * reading {@link recallQuery}, his words alone.
 */
export function recallTurn(prompt: string, o: { root?: string } = {}): RecallTurn | null {
  const text = promptOwnerText(prompt);
  let words = text === null ? '' : fold(text);
  let rawAbout = promptAbout(prompt);
  // A turn that hands over a brief file ("Read and follow …/brief.md"): its subject is in the file,
  // so the file's head is what the turn is about, and its path leaves his words.
  if (rawAbout === null && text !== null && o.root) {
    const brief = pointedBrief(text, o.root);
    if (brief) {
      rawAbout = brief.head;
      words = fold(text.split(brief.written).join(' '));
    }
  }
  const aboutFull = rawAbout === null ? '' : fold(rawAbout);
  const about = aboutFull ? aboutFull.slice(0, RECALL_ABOUT_MAX_CHARS) : null;
  const search = about ? (words ? `${words}\n${about}` : about) : words;
  if (search.length < RECALL_QUERY_MIN_CHARS) return null;
  return { words, about, search };
}

/** At most this many bytes of a brief file are read: its head is all a recall search takes. */
export const POINTED_BRIEF_MAX_BYTES = 8 * 1024;
/** A markdown path in a turn (the characters a path in a sentence can hold). */
const MD_PATH_RE = /[^\s`'"()[\]<>«»]+\.md(?![\w-])/g;

/**
 * The brief file a turn hands over to read, when it names one inside this vault: a `.md` whose name
 * holds "brief", or any `.md` under `tmp/super-prompts/` (a Super child's first message). Read through
 * {@link readVaultHeadSafe} (no symlink, realpath inside `root`, at most {@link POINTED_BRIEF_MAX_BYTES}).
 * The path is taken from its `_dream_context/` segment on, so a copy of the brain (a worktree, a clone)
 * reads its own file, never another folder's. Null when none is named or none is readable.
 */
export function pointedBrief(text: string, root: string): { written: string; rel: string; head: string } | null {
  for (const m of text.matchAll(MD_PATH_RE)) {
    const written = m[0];
    const path = written.replace(/\\/g, '/');
    const base = path.slice(path.lastIndexOf('/') + 1);
    if (!/brief/i.test(base) && !/(?:^|\/)tmp\/super-prompts\//.test(path)) continue;
    const at = path.lastIndexOf('_dream_context/');
    const rel = at >= 0 ? path.slice(at + '_dream_context/'.length) : (/^(?:\/|~)/.test(path) ? null : path.replace(/^\.\//, ''));
    if (!rel) continue;
    const raw = readVaultHeadSafe(root, rel, POINTED_BRIEF_MAX_BYTES);
    if (raw === null) continue;
    const head = raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim();
    if (head) return { written, rel, head };
  }
  return null;
}

/**
 * The prompt hook's lines (an app chat only, never a nested hook: the caller checks both): an
 * `agent` hit on the owner's words whose member is callable on this route — `super`: ready by
 * `memberCallState`; `offer`: the roster's identity approval, the door that chat has — and an
 * insight hit such a member watches. Never the chat's own agent (`exclude`). [] for anything else.
 */
export function teamPromptDirectives(i: { prompt: string; contextRoot: string; route: TeamRoute; exclude?: string; home?: string; hits?: readonly TeamHit[] }): string[] {
  const query = teamFitQuery(i.prompt);
  if (query === null) return [];
  // The dashboard server's match of this same query (the hook's warm path), else our own search.
  const hits = i.hits ?? teamHitsOf(query, buildCorpusCached(i.contextRoot));
  const agentHit = hits.find((h) => h.type === 'agent' && h.score >= TEAM_FIT_MIN_SCORE && h.slug !== i.exclude);
  const insightHits = hits.filter((h) => h.type === 'insight' && h.score >= RECALL_STRONG_SCORE);
  if (!agentHit && insightHits.length === 0) return [];
  const callable = callableMembers(i.contextRoot, i.route, i.exclude, i.home);
  const lines: string[] = [];
  const member = agentHit ? callable.find((m) => m.slug === agentHit.slug) : undefined;
  if (member) {
    const how = i.route === 'super'
      ? `a small read of one source changing nothing is yours (or \`--light\`); a diagnosis, draft, send or several sources: \`dreamcontext super team ask ${member.slug} "<the job>"\`, not a child.`
      : 'offer the owner to ask it before you do its job yourself.';
    lines.push(`→ AI TEAM MEMBER \`${member.slug}\` (named, ${NAME_IS_A_LABEL}: ${nameData(member.title)}): this is its field: ${how}`);
  }
  for (const h of insightHits) {
    const w = callable.find((m) => m.watches.includes(h.slug));
    if (w) lines.push(`→ AI Team member \`${w.slug}\` watches this metric (\`${h.slug}\`).`);
  }
  return lines;
}

/** The members a chat on this route can really reach. */
function callableMembers(contextRoot: string, route: TeamRoute, exclude: string | undefined, home?: string): TeamMember[] {
  if (route === 'super') return collectTeam(contextRoot, home).filter((m) => m.state === 'ready' && m.slug !== exclude);
  const slugs = insightSlugs(contextRoot);
  let targets: AutomationManifest[] = [];
  try { targets = listAgentTargets(contextRoot, home); } catch { targets = []; }
  const out: TeamMember[] = [];
  for (const m of targets) {
    if (m.slug === exclude) continue;
    try {
      const view = approvedTarget(dirname(contextRoot), m, home, 'identity');
      if (!view.verdict.approved) continue;
      const own = identityOnly(view.manifest);
      out.push({ slug: m.slug, title: nameOf(m), role: summaryOf(own), state: 'ready', watches: watchedInsights(own.prompt, slugs) });
    } catch { /* unreadable: not callable */ }
  }
  return out;
}
