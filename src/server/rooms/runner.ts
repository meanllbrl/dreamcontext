/**
 * The room runner (tg-grup C3, C5, D5-D10; slack-izin-profili C1, C2, D6-D11): one runner for every
 * room of every carrier (a Telegram group, a Slack channel), behind the {@link RoomCarrier} port.
 *
 * The OWNER's own addressed message (his bound carrier id) never meets the room agent: it is a turn
 * of his bot's own Super, as in his private chat (owner 2026-11-21): the same session, permission
 * mode, tools and MCP servers, no card; the result reaches the room through `super room say`.
 *
 * Everybody else is a PERSON with a profile in the owner's own words (slack-izin-profili D7, D8).
 * Their messages are split by person: each person's messages make their own turn and their own
 * resumed room session, so nobody sees what another was told (G3a). Per turn:
 *   1. `silent`: one fixed line per room, then nothing.
 *   2. The scope judge reads the message against the person's lines.
 *   3. A new (`asked`) person, or a question outside the lines: ONE access card to the owner
 *      (Telegram and the Mac); the room hears "<Sahip>'e soruyorum." once per card.
 *   4. Under a refusal line: "Bunu paylaşamıyorum."
 *   5. A change: today's Onayla/Reddet card.
 *   6. Inside the lines: the room agent answers in that person's own session, with that person's
 *      lines and the data tools the owner ticked; its `say` passes the egress judge before it goes
 *      (G1); a fail opens a draft card.
 *
 * G0: a non-owner's words reach a session holding the owner's tools (a Super) ONLY by the owner's
 * yes (izin-genis C5): his press on a card that showed them, a line he typed, or his domain grants.
 * What the yes rests on is kept on the request (`RoomRequest.yes`) and tested again right before the
 * turn goes (`allowed`, `yesStands`). G1b: an answer to a person, with its files, passes ONE check
 * (`judgeAnswer`) before it goes, whoever wrote it; what it does not pass waits on a draft card.
 * One job, one yes (izin-varsayilan C6-C10; Slack threads): a request that starts a job keeps it
 * (`RoomRequest.job`), the scope judge says which one a later message continues, and his press on a
 * card that said so opens it (`openJob`, the only writer). What a job opens is read fresh by
 * `jobOpens`; the judge's number alone lets nothing go.
 * A grant he gives releases what already waited on it (`recheckPerson`), checked again as it goes.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { executeClaudeDetached, parseClaudeJson, type ClaudeExecution, type ClaudeExecOptions } from '../../lib/automations/runner.js';
import { accountEnvFor, resolveConfigDir } from '../../lib/claude-accounts.js';
import { ensureSandbox } from '../../lib/claude-account-sandbox.js';
import { chatSpawnAccount } from '../../lib/automations/account.js';
import { claudeAwarePath } from '../../lib/claude-path.js';
import { cliAwarePath } from '../../lib/automations/cli-path.js';
import { killPortable } from '../../lib/proc.js';
import { AGENT_CHAT_ENV } from '../../lib/automations/types.js';
import { QUICK_RECALL_SCOPE, QUICK_RECALL_SCOPE_ENV, quickBrainRoot, quickBrainToolArgs, quickCliShimDir } from '../../lib/whiteboards/quick-memory.js';
import { readRoomFiles } from '../../lib/telegram/room-files.js';
export { readRoomFiles, ROOM_FILES_MAX_BYTES, type RoomFileRules } from '../../lib/telegram/room-files.js';
import { inboundTurnText, pickInboundMedia, saveInbound } from '../../lib/telegram/inbound.js';
import { markdownImages } from '../../lib/telegram/format.js';
import { superMediaRoots } from '../telegram/media-roots.js';
import { quickReadable } from '../../lib/whiteboards/quick-readable.js';
import { resultLine } from '../../lib/whiteboards/quick-edit.js';
import {
  ROOM_REQUEST_ID_RE, readRoom, removeRoom, roomDirs, roomRecordHolds, scopeOfContextRoot, telegramBase, writeJsonUnder, writeRoom, type RoomFile, type RoomKey, type RoomRequest,
} from '../../lib/telegram/config.js';
import { escapeHtml, redactSecrets } from '../../lib/telegram/format.js';
import type { UploadFile } from '../../lib/telegram/transport.js';
import { voiceAnswer } from '../../lib/telegram/voice-block.js';
import { cardAbout, closedCardHtml, voiceCaptionHtml } from '../../lib/telegram/system-lines.js';
import { speakSummary, type SpeakSummaryResult } from '../voice-speak.js';
import { causeFromError, cleanDetail, voiceFailureWhy } from '../../lib/failure-cause.js';
import { VOICE_DEADLINE_MS } from '../telegram/voice-reply.js';
import { ROOM_SCHEMA, readRoomAnswer, roomSystemPrompt, roomUserMessage, type RoomAnswer } from '../../lib/telegram/room-prompt.js';
import {
  ROOM_LATE_MS, ROOM_LINES, approvedTurnText, asShown, authorLabel, batchWords, consentable, foldBatch, lateFilesTurnText, oneLine, redactPaths, requestIdFrom, roomCard, stripHidden, type RoomLine,
} from '../../lib/telegram/rooms.js';
import { batchLang, keptLang, roomLang, roomSays, type RoomLang } from '../../lib/telegram/room-lines.js';
import { type ButtonRecord } from '../../lib/telegram/contract.js';
import { roomIdentity } from '../telegram/identity.js';
import { appChatRefusal } from '../../lib/apps/chat-store.js';
import { telegramOwnText, type ActiveBinding, type TelegramHub } from '../telegram/hub.js';
import type { SuperId } from '../../lib/super/types.js';
import { memberOfSuperId } from '../../lib/super/store.js';
import { superRoomAsked, type RoomRequestState } from '../../lib/super/inbox.js';
import { knownMcpServers } from '../../lib/super/lean-mcp.js';
import { ACCESS_SCOPE_RE, isMember, isStartId, personOf, readAccess, workspaceOf, writeAccess, type AccessChange, type AccessLine, type PersonStatus } from '../../lib/access/profiles.js';
import { JOB_KEEP_MS, cutText, jobAdds, jobAsks, jobOpens, withJobYes, type JobRoot } from '../../lib/access/job.js';
import {
  checkOf, covers, domainNames, egressVerdict, failedCheck, gateVerdict, isDomainId, isGrantId, judgeLines, lastingGrant, onceOf, openGrants, openNames, reaches, saidNever, scopeLines, writerLines, yesStands,
  type Check, type CutMap, type DomainId, type DomainMap, type GrantId, type MessageDomain, type Yes,
} from '../../lib/access/domains.js';
import { ownerLangOf } from './owner-lang.js';
import { EGRESS_FAILED, SCOPE_FAILED, judgeRoom, type ScopeKind, type ScopeVerdict } from '../../lib/access/judge.js';
import { judgeFiles } from '../../lib/access/judge-files.js';
import {
  CHOICE_LABELS, accessCardButtons, accessCardHtml, accessChoiceLabel, accessShowsWhole, alwaysDoLabel, cardAboutIds, draftCardButtons, draftCardHtml, draftChoiceLabel, draftShowsWhole, jobLineHtml, requestCardButtons, typedPromptHtml, type AccessButtonChoice, type CardLists, type DraftCardView, type JobSay,
} from '../../lib/access/card-text.js';
import { claudeJudge, judged, type AccessJudge } from '../access/judge-run.js';
import {
  CAPTURE_TTL_MS, ROOM_OPEN_CARDS_MAX, cardOffers, claimCard, copyBotOf, getCard, newCardId, openCards, putCard, updateCard, type AccessCard, type CardChoice,
} from '../access/cards.js';
import { RoomRegistry, carrierName, type AgentLink, type CarrierKind, type RoomCarrier, type RoomFileSent, type SlackPostPlace } from './carrier.js';
import { telegramCarrier } from '../telegram/room-carrier.js';

type Obj = Record<string, unknown>;

/** The room agent's model: Claude always (a Codex or Antigravity run cannot deny a read by path),
 *  passed explicitly (project rule: every `claude -p` names its model). */
export const ROOM_MODEL = 'opus';
export const ROOM_EFFORT = 'medium';
/** How long one room turn may take. */
export const ROOM_TIMEOUT_MS = 120_000;
/** The messages whose arrival sign is remembered. */
const SIGNS_MAX = 2000;
/** How long an answered request still takes a follow-up `room say` (its later result). */
export const FOLLOW_UP_KEEP_MS = JOB_KEEP_MS;
/** The most of a person's running jobs the scope judge reads beside their message. */
const JOBS_TEXT_MAX = 12_000;
/** How long the room's recall block may take before the turn goes on without it. */
export const ROOM_RECALL_DEADLINE_MS = 2_500;
/** A person's request he said yes to, while its Super is closed: tried again this often, this long. */
const RETRY_EVERY_MS = 30_000;
const RETRY_FOR_MS = 10 * 60_000;
/** Telegram's typing indicator lasts ~5 s. */
const TYPING_EVERY_MS = 4_000;
/** A group voice note is heard only up to this long / this big. */
const VOICE_MAX_S = 300;
const VOICE_MAX_BYTES = 5 * 1024 * 1024;

/** A data tool's server (`mcp__<server>__<tool>`). */
function serverOfTool(tool: string): string | null {
  const m = /^mcp__([a-z0-9_-]+?)__[A-Za-z0-9_.-]+$/.exec(tool);
  return m ? m[1] : null;
}

/**
 * THE argv of a room turn (G5): read-only search of the brain's shared pages, no settings, no
 * MCP, no slash commands, its answer in the schema; `--resume` the person's own conversation.
 * Never `--no-session-persistence` (the room resumes), never a permission-prompt tool, never any
 * other allowed tool, never `dreamcontext super`. slack-izin-profili D9: the data tools the owner
 * ticked join the ONE `--allowedTools` list by full name (never a server wildcard), and
 * `--mcp-config` names the generated file holding only their servers; nothing ticked, no file.
 */
export function roomAgentArgs(o: { system: string; user: string; brainReal: string; resume: string | null; model?: string; home?: string; tools?: readonly string[]; mcpConfig?: string | null }): string[] {
  const base = quickBrainToolArgs(o.brainReal, o.home);
  const tools = o.mcpConfig ? (o.tools ?? []).filter((t) => serverOfTool(t) !== null) : [];
  if (tools.length) {
    const at = base.indexOf('--disallowedTools');
    base.splice(at < 0 ? base.length : at, 0, ...tools);
  }
  return [
    '-p', o.user,
    '--model', o.model || ROOM_MODEL,
    '--effort', ROOM_EFFORT,
    '--output-format', 'json',
    ...base,
    '--setting-sources', '',
    '--strict-mcp-config',
    ...(tools.length && o.mcpConfig ? ['--mcp-config', o.mcpConfig] : []),
    '--disable-slash-commands',
    '--system-prompt', o.system,
    '--json-schema', JSON.stringify(ROOM_SCHEMA),
    // An app's conversation opens only in Chat (apps-resume-drift): such an id starts fresh here.
    ...(o.resume && !appChatRefusal(o.resume, o.home) ? ['--resume', o.resume] : []),
  ];
}

/** The room's recall block: this vault, quick-readable pages only, each named by its ABSOLUTE
 *  path (the agent works in an empty folder). Bounded by time; '' on anything else. */
export async function roomRecallBlock(root: string, text: string, brainReal: string, deadlineMs = ROOM_RECALL_DEADLINE_MS): Promise<string> {
  const words = text.trim();
  if (!words) return '';
  const work = (async (): Promise<string> => {
    const [{ resolveRecallMode }, { recallGatePasses, renderRecallBlock, selectPromptRecall }] = await Promise.all([
      import('../../cli/commands/sleep.js'),
      import('../../cli/commands/hook.js'),
    ]);
    const mode = resolveRecallMode(root);
    if (mode === 'off') return '';
    const r = await selectPromptRecall(words, root, mode === 'haiku' ? 'raw' : mode);
    // The filter FIRST, on the relative path; only then the absolute path for the agent to read.
    const hits = r.hits.filter((h) => quickReadable(h.doc.relPath));
    if (!recallGatePasses(hits, r.haiku, words)) return '';
    const abs = hits.map((h) => ({ ...h, doc: { ...h.doc, relPath: join(brainReal, h.doc.relPath) } }));
    return renderRecallBlock(abs as typeof hits, r.label).join('\n').trim();
  })().catch(() => '');
  let timer: NodeJS.Timeout | null = null;
  const late = new Promise<string>((resolve) => { timer = setTimeout(() => resolve(''), deadlineMs); timer.unref?.(); });
  try { return await Promise.race([work, late]); } finally { if (timer) clearTimeout(timer); }
}

/** The run's stdout → its answer and its session id; null answer when it has no schema shape. */
export function parseRoomOutput(stdout: string): { answer: RoomAnswer | null; sessionId: string | null; noSession: boolean } {
  let doc: Obj | null = null;
  try { const p = JSON.parse(resultLine(stdout)) as unknown; if (p && typeof p === 'object' && !Array.isArray(p)) doc = p as Obj; } catch { /* not an envelope */ }
  if (!doc) return { answer: null, sessionId: null, noSession: false };
  const sessionId = typeof doc.session_id === 'string' && /^[0-9a-f-]{36}$/i.test(doc.session_id) ? doc.session_id : null;
  const noSession = doc.is_error === true && /no conversation found/i.test(String(doc.result ?? ''));
  if (doc.is_error === true) return { answer: null, sessionId, noSession };
  const candidates: unknown[] = [];
  if (doc.structured_output !== undefined) candidates.push(doc.structured_output);
  if (typeof doc.result === 'string') {
    const t = doc.result.trim().replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/, '').trim();
    try { candidates.push(JSON.parse(t)); } catch { /* not JSON */ }
  }
  for (const c of candidates) { const a = readRoomAnswer(c); if (a) return { answer: a, sessionId, noSession }; }
  return { answer: null, sessionId, noSession };
}

/** Why a room run gave no answer (slack-cevapsiz): written to the server's log every time. */
export type NoAnswerWhy = 'not-started' | 'timeout' | 'no-session' | 'limit' | 'error' | 'bad-output' | 'brain-path';
export interface NoAnswer { why: NoAnswerWhy; exit?: number | null; ms?: number; detail?: string }
export interface RoomRun { answer: RoomAnswer | null; sessionId: string | null; noAnswer: NoAnswer | null }

/**
 * A finished room run read once: its answer, or why there is none. Claude Code says a lost
 * conversation on STDERR with an empty stdout (measured on 2.1.357), so both streams are read:
 * reading only stdout left a person whose conversation was gone unanswered on every question.
 */
export function readRoomRun(r: ClaudeExecution): RoomRun {
  const ms = r.finishedAt.getTime() - r.startedAt.getTime();
  const none = (why: NoAnswerWhy, detail?: string): RoomRun => ({ answer: null, sessionId: null, noAnswer: { why, exit: r.exitCode, ms, ...(detail?.trim() ? { detail: detail.trim() } : {}) } });
  if (!r.spawned) return none('not-started', r.stderrTail);
  if (r.timedOut) return none('timeout');
  const parsed = parseRoomOutput(r.stdout);
  if (parsed.answer) return { answer: parsed.answer, sessionId: parsed.sessionId, noAnswer: null };
  if (parsed.noSession || /no conversation found/i.test(r.stderrTail)) return none('no-session');
  const env = parseClaudeJson(resultLine(r.stdout));
  if (env.limit) return none('limit');
  if ((env.parsed && env.isError) || r.exitCode !== 0) return none('error', r.stderrTail || env.result || env.subtype || '');
  // What it wrote instead is the person's data: only that it had no shape is kept.
  return none('bad-output');
}

/** The one log line of a run with no answer: never the question, a secret or the answer's text. */
export function noAnswerLine(where: { agent: string; room: string }, n: NoAnswer, attempt: number, said: string): string {
  const detail = n.detail ? cleanDetail(n.detail) : '';
  const quotes = said.split('\n').map((l) => l.trim()).some((l) => l.length > 3 && detail.includes(l.slice(0, 24)));
  return `[rooms] no answer: at=${new Date().toISOString()} agent=${where.agent} room=${where.room} why=${n.why} try=${attempt}${n.exit !== undefined ? ` exit=${n.exit}` : ''}${n.ms !== undefined ? ` ms=${n.ms}` : ''}${detail && !quotes ? ` detail="${detail.replace(/"/g, "'")}"` : ''}`;
}

export interface RoomDeps {
  /** Where the line of a run with no answer goes (default: the server's log). */
  log?: (line: string) => void;
  exec?: (args: string[], opts: ClaudeExecOptions) => Promise<ClaudeExecution>;
  /** The brain's real path (default `quickBrainRoot`); null refuses the turn. */
  brain?: (root: string) => string | null;
  memory?: (root: string, text: string, brainReal: string) => Promise<string>;
  /** The run's account env (default: the chat's account sandbox). */
  env?: () => Record<string, string | undefined>;
  timeoutMs?: number;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  /** The CLI the room's shim runs (tests: a fake path). */
  cli?: { execPath: string; entry: string | undefined };
  /** The media-only folders outside the project a `room say` picture may come from: the same ones
   *  as his private chat (default `superMediaRoots`: linked repos, worktrees, the temp folders). */
  fileRoots?: (root: string) => string[] | Promise<string[]>;
  /** The git-ignore probe of the file rule (tests: a folder that is no git repo). */
  isGitIgnored?: (root: string, rel: string) => boolean;
  /** A result's spoken summary → OGG (default: the hub's, else the Mac's voice). */
  speak?: (text: string) => Promise<SpeakSummaryResult>;
  /** The two access judges (slack-izin-profili D10): their own dependency, never `exec`. */
  judge?: AccessJudge;
  /** How a person's request waits for a closed Super (tests: short). */
  retry?: { everyMs: number; forMs: number };
  /** The owner's MCP servers by name (default `knownMcpServers` of the project). */
  mcpServers?: (projectRoot: string) => Map<string, Record<string, unknown>>;
}

type VoiceNote = { file_id?: string; file_size?: number; duration?: number };
/** A person's request waiting on the owner's card (open or held): his own never waits, nor does one
 *  he already said yes to (it only waits for its Super). */
const waitsOnOwner = (q: RoomRequest): boolean => (q.status === 'open' || q.status === 'held') && !q.own && !q.yes;
/** A person's words as the check found them, and the gate's verdict over that. */
interface Scoped { kind: ScopeKind; topic: string; verdict: ScopeVerdict; check: Check; /** The request whose job the whole message continues. */ job?: string }
/** His press on a card with these words: what it opens for this one answer. `unseen`: the phone could
 *  not show him all of them, so it lets the question be answered and stands for nothing else: a
 *  request in it gets a card that shows it whole. `job`: the pressed copy said its yes covers the
 *  whole job. */
interface Pressed { once: MessageDomain[]; topic?: string; unseen?: true; job?: true }
/** What a person's message carries to its answer or to {@link RoomRunner.newRequest}: its check, his
 *  press if a card just had one, and whether it is a question a line he typed covers. */
interface RequestGrant { check: Check; press?: Pressed; line: boolean; /** The request whose job it continues. */ of?: string }
/** A result about to go to a person: its words, its spoken summary and the very bytes of its files. */
interface PersonAnswer { personId: string; label: string; words: string; say: string; spoken?: { title: string; text: string } | null; files?: readonly { name: string; data: Buffer | Uint8Array }[]; once?: readonly MessageDomain[]; topic?: string; /** An answer of a job with his yes: what it opens, read after the judge did. */ opens?: () => MessageDomain[] | null }
/** An answer to a card: done, or saved with the card still open (its draft is checked again first). */
export type CardAnswer = { ok: true; label: string; open?: true } | { ok: false; error: 'stale' | 'invalid' | 'not_saved' };
/** What the pressed copy of a card showed: its lists, whether it showed the draft whole, and whether it
 *  said that its yes covers the job. */
export interface ShownCard extends CardLists { whole?: boolean; job?: boolean }
/** An access card's words as one text, exactly as the message they become carries them. */
const cardWords = (card: Pick<AccessCard, 'words' | 'personLabel'>): string => asShown(batchWords(card.words.map((text) => ({ authorId: 0, author: card.personLabel, text }))));
/** Where each of a card's words was written; a card from before the field has the one thread. */
const placesOf = (card: AccessCard): { thread?: string; msgId?: string }[] => card.places
  ?? card.words.map(() => ({ ...(card.thread ? { thread: card.thread } : {}), ...(card.msgId ? { msgId: card.msgId } : {}) }));
const oneThread = (card: AccessCard): boolean => new Set(placesOf(card).map((x) => x.thread)).size <= 1;
/** Some of a card's words, with their places. */
function sliceCard(card: AccessCard, keep: (thread: string | undefined, i: number) => boolean): AccessCard {
  const places = placesOf(card);
  const at = places.map((x, i) => (keep(x.thread, i) ? i : -1)).filter((i) => i >= 0);
  const thread = places[at[0]]?.thread;
  const { thread: _t, ...rest } = card;
  return { ...rest, ...(thread ? { thread } : {}), words: at.map((i) => card.words[i]), places: at.map((i) => places[i]) };
}
/** The words of a job go; when it was last written in, and what ended it, stay. */
const dropJobWords = (q: RoomRequest): void => { if (q.job) { const { last: _last, ...job } = q.job; q.job = { ...job, asked: '' }; } };
const endJob = (at: number) => (q: RoomRequest): void => { dropJobWords(q); if (q.job) q.job.ended = at; };
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));
const typedLines = (p: { lines: readonly { kind: string; text: string }[] }): string => JSON.stringify(p.lines.map((l) => [l.kind, l.text]));
/** A waiting item of a room, in arrival order: a person's text, their voice note (heard in the
 *  drain), or work an owner's card answer queued behind the room's running turn. */
type Who = { authorId: number; author: string; personId: string; thread?: string; msgId?: string; member?: number | false };
type Pending = (Who & { text: string; context?: string; files?: RoomLine['files']; lang?: RoomLang | null }) | (Who & { voice: VoiceNote }) | { job: () => Promise<void> };

interface RoomState {
  pending: Pending[];
  running: boolean;
  child: ChildProcess | null;
  stopped: boolean;
}

/** Owner-facing results of `room say`. `sent`: the parts this say put in the room; `alreadySent`:
 *  parts an earlier say of it already put there (skipped, never twice); `notSent` with `why`: the
 *  parts the room did not take and the reason; the request stays open for a say of only those parts. `pendingReview`: a non-owner's result went
 *  to the owner as a draft card first (G1b). */
export type RoomSayResult = { ok: true; group: string; sent?: string[]; alreadySent?: string[]; notSent?: string[]; why?: Record<string, string>; pendingReview?: true; /** The voice went as TEXT: why (never a bare "voice sent"). */ voiceAsText?: string } | { ok: false; status: number; error: string; message: string };

/** What `super room post` did: where it landed (its link), and each part that did not go, with why. */
export type RoomPostResult = { ok: true; channel: string; link?: string; sent: string[]; alreadySent?: string[]; notSent?: string[]; why?: Record<string, string>; voiceAsText?: string } | { ok: false; status: number; error: string; message: string };
/** The same message to the same channel in a later turn is taken for a retry this long. */
const POST_AGAIN_MS = 10 * 60_000;
/** One post as remembered here. In memory: a restart also forgets whose turn it was, so a retry after
 *  one is refused until the owner writes again. `open`: parts Slack did not answer. */
interface ChannelPost { turn: string; at: number; busy: boolean; done: boolean; pieces: number; landed: Set<string>; voiceTried?: true; open: Map<string, { what: { text: string } | { file: string }; since: number }>; ts?: string; link?: string }

/** Telegram's limit for one message, after the HTML escape. */
const TG_TEXT_MAX = 4096;

/** `text` escaped and split into messages that each fit Telegram's limit (never inside a
 *  character or an entity): every word goes, a long result full of `&`, `<`, `>` included. */
export function splitEscaped(text: string, max = TG_TEXT_MAX): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of text) {
    const e = escapeHtml(ch);
    if (cur.length + e.length > max) { out.push(cur); cur = ''; }
    cur += e;
  }
  if (cur) out.push(cur);
  return out;
}

/** A local picture written into a result (`![name](path)`) as in his private chat: its path goes
 *  with the files, the markup leaves the text. A web picture stays a link. */
export function picturesOfSay(text: string): { text: string; paths: string[] } {
  const local = markdownImages(text).filter((i) => !i.web).map((i) => i.src);
  if (!local.length) return { text, paths: [] };
  // The markup as `markdownImages` reads it: `<a path with spaces>`, or a path with (balanced) parentheses.
  const rest = text.replace(/!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|((?:[^()\s]|\([^()\s]*\))+))(?:\s+"[^"\n]*")?\s*\)/g, (m: string, a?: string, b?: string) => (/^(?:https?:)?\/\//i.test(a ?? b ?? '') ? m : ''));
  return { text: rest.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim(), paths: [...new Set(local)] };
}

/** The person id of a Telegram sender. */
export const tgPerson = (id: number): string => `tg:${id}`;

/** What a request card showed (its words and summary): Onayla is honoured only while this still matches. */
export function requestHash(req: Pick<RoomRequest, 'words' | 'summary'>): string {
  return createHash('sha256').update(`dreamcontext-room-request-v1\n${req.words}\n${req.summary}`).digest('hex');
}

/** A person as the gate, the judges and the room agent read them (plan izin-domain C5): their
 *  free-text lines and their domain states. A tampered store reads no lines and no domains. */
interface PersonNow { status: PersonStatus; /** What he answered them himself, whatever the Slack team's start gives. */ known: PersonStatus; lines: AccessLine[]; domains: DomainMap; cuts: CutMap; /** When their record began; null = none (never seen, or deleted). */ since: number | null }

/** "Kendim yazayım" waiting on one bot (D11): one slot per bot, 10 minutes. Memory only. */
interface CaptureSlot { cardId: string; scope: string; until: number; timer: NodeJS.Timeout | null }

export class RoomRunner {
  private rooms = new Map<string, RoomState>();
  /** Request ids whose `room say` is being sent now: a second say waits for the first's outcome. */
  private saying = new Set<string>();
  /** One-time posts to a channel, by place and content: what landed and what Slack never answered. */
  private posts = new Map<string, ChannelPost>();
  /** Request ids being offered or delivered right now: their card is on its way, or the owner
   *  pressed Onayla and the turn is being delivered. Such a request already has its answer path. */
  private inFlight = new Set<string>();
  /** The owner's own messages of a room, in arrival order (a voice note is heard first). */
  private ownLine = new Map<string, Promise<void>>();
  /** Every room of every carrier (C1): how a request id finds its room. */
  readonly registry = new RoomRegistry();
  /** "Kendim yazayım" slots, by binding key. */
  private captures = new Map<string, CaptureSlot>();
  /** Scopes whose tampered profiles file the owner was told about (once per process). */
  private tamperTold = new Set<string>();
  private realJudge: AccessJudge | null = null;

  constructor(private readonly hub: TelegramHub, private readonly deps: RoomDeps = {}) {
    // The Telegram groups of every live binding are rooms (the Slack hub adds its own source).
    this.registry.addSource(() => {
      const out: RoomCarrier[] = [];
      for (const ab of this.hub.active.values()) for (const g of ab.binding.groups ?? []) out.push(this.tg(ab, g.chatId));
      return out;
    });
  }

  /** A Telegram group's carrier. */
  tg(ab: ActiveBinding, chatId: number): RoomCarrier { return telegramCarrier(this.hub, ab, chatId); }

  private keyOf(c: RoomCarrier): string { return `${c.agent.key}:${c.key}`; }

  private judge(): AccessJudge {
    if (this.deps.judge) return this.deps.judge;
    this.realJudge ??= claudeJudge({ ...(this.deps.env ? { env: this.deps.env } : {}) });
    return this.realJudge;
  }

  /** Is a turn running for this room (tests). */
  busy(ab: ActiveBinding, chatId: RoomKey): boolean { return !!this.rooms.get(`${ab.key}:${chatId}`)?.running; }

  /** The messages told they arrived, by room and message id. */
  private signs = new Map<string, Promise<boolean>>();

  /**
   * A room message reached its agent: the 👀 on it, before any model runs, whoever wrote it, so no
   * sign means it did not arrive. `late`: its thread hears that too. A reaction that does not land
   * is said in words. Once per message (a failed one may be tried again); a silenced person gets none.
   */
  received(c: RoomCarrier, m: { personId?: string; msgId?: string; thread?: string; lang?: RoomLang | null; late?: boolean }): Promise<boolean> {
    const { msgId } = m;
    if (!msgId || !c.live()) return Promise.resolve(false);
    const key = `${this.keyOf(c)}:${msgId}`;
    const have = this.signs.get(key);
    if (have) return have;
    const says = roomSays(m.lang);
    const sign = (async () => {
      if (m.personId && !c.isOwner(m.personId) && (await this.personNow(c, m.personId)).status === 'silent') return true;
      const landed = await c.react(msgId).catch(() => false);
      if (m.late) return (await c.line(says.arrivedLate, m.thread)) || landed;
      return landed || c.line(says.started, m.thread);
    })().catch(() => false);
    this.signs.set(key, sign);
    if (this.signs.size > SIGNS_MAX) { const first = this.signs.keys().next().value; if (first !== undefined) this.signs.delete(first); }
    void sign.then((ok) => { if (!ok && this.signs.get(key) === sign) this.signs.delete(key); });
    return sign;
  }

  /** One addressed Telegram message (G1 already passed: a permitted group, not a stranger, addressed). */
  onMessage(ab: ActiveBinding, chatId: number, msg: Obj): void {
    const from = msg.from as { id: number; first_name?: string; last_name?: string; username?: string } | undefined;
    const text = typeof msg.text === 'string' ? msg.text : typeof msg.caption === 'string' ? msg.caption : '';
    if (!from) return;
    const c = this.tg(ab, chatId);
    const voice = msg.voice as VoiceNote | undefined;
    const sentAt = Number(msg.edit_date ?? msg.date) * 1000;
    const arrived = { personId: tgPerson(from.id), ...(typeof msg.message_id === 'number' ? { msgId: String(msg.message_id) } : {}), lang: roomLang(text), late: sentAt > 0 && this.hub.now() - sentAt > ROOM_LATE_MS };
    // His own message (his bound Telegram id, never a name): his Super's turn, never the room agent's.
    if (from.id === ab.binding.userId) { void this.received(c, arrived); this.own(c, msg, from); return; }
    const who: Who = { authorId: from.id, author: authorLabel(from), personId: tgPerson(from.id), ...(typeof msg.message_id === 'number' ? { msgId: String(msg.message_id) } : {}) };
    // A member's voice note (a reply to the bot) is heard into the turn (D4); never kept anywhere.
    if (!text.trim() && voice?.file_id) { void this.received(c, arrived); this.queue(c, { ...who, voice }); return; }
    if (!text.trim()) return;
    void this.received(c, arrived);
    const lang = roomLang(text);
    this.noteLang(c, lang);
    this.queue(c, { ...who, text: text.trim(), lang });
  }

  /** The room's language as its last message that told it: what the hub's lines that answer no
   *  message are written in. Telegram only: Slack has no such line. */
  private noteLang(c: RoomCarrier, lang: RoomLang | null): void {
    if (!lang || !c.live()) return;
    try {
      const record = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home);
      if (record.lang === lang) return;
      record.lang = lang;
      writeRoom(c.agent.scope, c.agent.target, record, this.hub.home);
    } catch { /* the language is a nicety: the message itself goes on */ }
  }

  /**
   * One addressed message of any carrier (the Slack hub's way in). The owner's own message goes
   * to his Super as written; anyone else's waits in the room's queue as that person's.
   */
  onRoomMessage(c: RoomCarrier, m: { personId: string; author: string; text: string; thread?: string; authorId?: number; msgId?: string; context?: string; own?: string; files?: RoomLine['files']; late?: Promise<string>; lang?: RoomLang | null; member?: number | false }): void {
    const text = m.text.trim();
    if (!text) return;
    const lang = m.lang !== undefined ? m.lang : roomLang(m.own ?? m.text);
    const context = { lang, ...(m.context?.trim() ? { context: m.context.trim() } : {}), ...(m.files?.length ? { files: m.files } : {}) };
    if (c.isOwner(m.personId)) { this.ownText(c, { authorId: m.authorId ?? 0, author: m.author, text, personId: m.personId, ...(m.thread ? { thread: m.thread } : {}), ...(m.msgId ? { msgId: m.msgId } : {}), ...(m.own?.trim() ? { own: m.own.trim() } : {}), ...(m.late ? { late: m.late } : {}), ...context }); return; }
    this.queue(c, { authorId: m.authorId ?? 0, author: m.author, personId: m.personId, text, ...(m.thread ? { thread: m.thread } : {}), ...(m.msgId ? { msgId: m.msgId } : {}), ...(m.member !== undefined ? { member: m.member } : {}), ...context });
  }

  /**
   * The owner's own addressed message in a bound group = his message in his private chat (owner
   * 2026-11-21): it goes to his bot's own Super (the same session, permission mode, tools and MCP
   * servers), no card and no room agent. Its turn text is built exactly as his private chat builds
   * it (`inboundTurnText`): a forward, a quote, a replied-to message and a caption are labelled
   * data, never his instruction; a picture, a file or a document he sends is saved and named by its
   * path; a voice note is heard. Nothing he sends meets silence. In arrival order per room.
   */
  private own(c: RoomCarrier, msg: Obj, from: { id: number; first_name?: string; last_name?: string; username?: string }): void {
    if (!c.live() || !c.ab) return;
    const ab = c.ab;
    const key = this.keyOf(c);
    const arrivedAt = this.hub.now();
    let lang = roomLang([msg.text, msg.caption].filter((t) => typeof t === 'string').join('\n'));
    this.noteLang(c, lang);
    const next = (this.ownLine.get(key) ?? Promise.resolve()).then(async () => {
      const root = c.agent.root();
      if (!root) { await c.line(roomSays(lang).cannotAnswer); return; }
      const paths: string[] = [];
      let spoken: string | null = null;
      const media = pickInboundMedia(msg);
      if (media && (media.kind === 'voice' || media.kind === 'audio')) {
        const voice = { file_id: media.fileId, file_size: media.fileSize, duration: (msg[media.kind] as VoiceNote | undefined)?.duration };
        if ((voice.duration ?? 0) > VOICE_MAX_S || (voice.file_size ?? 0) > VOICE_MAX_BYTES) { await c.line(roomSays(lang).voiceTooLong); return; }
        c.typing();
        spoken = await this.hear(ab, voice);
        lang = roomLang(spoken) ?? lang;
        this.noteLang(c, lang);
        if (!spoken && !msg.text && !msg.caption) { await c.line(roomSays(lang).cannotAnswer); return; }
      } else if (media) {
        const saved = await saveInbound({ transport: ab.transport, contextRoot: root, media, now: this.hub.now(), lang: lang ?? 'en' });
        if (saved.ok) paths.push(saved.path);
        else { await c.line(saved.line); if (!msg.text && !msg.caption) return; }
      }
      let text = inboundTurnText(msg, paths);
      if (spoken) text = `${spoken}${text ? `\n\n${text}` : ''}`;
      if (!text.trim()) { await c.line(roomSays(lang).cannotAnswer); return; }
      if (!c.live()) return;
      const mid = typeof msg.message_id === 'number' ? { msgId: String(msg.message_id) } : {};
      const ownTyped = telegramOwnText(msg, spoken);
      await this.newRequest(c, [{ authorId: from.id, author: authorLabel(from), text, personId: tgPerson(from.id), lang, ...mid, ...(ownTyped ? { own: ownTyped } : {}) }], '', arrivedAt);
    }).catch(() => c.line(roomSays(lang).cannotAnswer).then(() => undefined));
    this.ownLine.set(key, next);
    void next.finally(() => { if (this.ownLine.get(key) === next) this.ownLine.delete(key); });
  }

  /** The owner's own text in a room of any carrier (Slack: text only), in arrival order. */
  private ownText(c: RoomCarrier, line: RoomLine): void {
    if (!c.live()) return;
    const key = this.keyOf(c);
    const arrivedAt = this.hub.now();
    const next = (this.ownLine.get(key) ?? Promise.resolve()).then(async () => {
      if (!c.live()) return;
      await this.newRequest(c, [line], '', arrivedAt);
    }).catch(() => c.line(roomSays(line.lang).cannotAnswer, line.thread).then(() => undefined));
    this.ownLine.set(key, next);
    void next.finally(() => { if (this.ownLine.get(key) === next) this.ownLine.delete(key); });
  }

  /** A group voice note → its words, through a private temp folder removed at once. Null when it
   *  cannot be heard (too long, no transcriber, a failed download): the message is dropped. */
  private async hear(ab: ActiveBinding, voice: VoiceNote): Promise<string | null> {
    const transcribe = this.hub.deps.transcribeVoice;
    if (!transcribe || !voice.file_id || (voice.duration ?? 0) > VOICE_MAX_S || (voice.file_size ?? 0) > VOICE_MAX_BYTES) return null;
    const dir = mkdtempSync(join(tmpdir(), 'dc-room-voice-'));
    try {
      const file = await ab.transport.getFile(voice.file_id);
      const bytes = await ab.transport.download(file, VOICE_MAX_BYTES);
      const path = join(dir, 'note.ogg');
      writeFileSync(path, bytes, { mode: 0o600 });
      const heard = ((await transcribe(path)) ?? '').trim();
      return heard ? `🎙 ${heard}` : null;
    } catch { return null; } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  private queue(c: RoomCarrier, item: Pending): void {
    if (!('job' in item) && !c.live()) return;
    const key = this.keyOf(c);
    let st = this.rooms.get(key);
    if (!st) { st = { pending: [], running: false, child: null, stopped: false }; this.rooms.set(key, st); }
    st.pending.push(item);
    if (!st.running) void this.drain(c, st);
  }

  /**
   * One person's waiting messages as lines, in arrival order. Voice notes are heard here, inside
   * the room's one drain: one transcription at a time per room, never more audio per turn than one
   * note may hold (VOICE_MAX_S): a note past that waits, with everything after it, for the next
   * turn; a note too long on its own is refused with a line; one that cannot be heard is dropped.
   */
  private async linesOf(c: RoomCarrier, items: Exclude<Pending, { job: unknown }>[], st: RoomState): Promise<{ lines: RoomLine[]; rest: Pending[] }> {
    const lines: RoomLine[] = [];
    let audio = 0;
    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      if (!('voice' in p)) { lines.push(p); continue; }
      if (st.stopped) return { lines, rest: [] };
      // Too long on its own: never heard, and the member is told.
      if ((p.voice.duration ?? 0) > VOICE_MAX_S || (p.voice.file_size ?? 0) > VOICE_MAX_BYTES) { await c.line(roomSays(batchLang(lines)).voiceTooLong, p.thread); continue; }
      const d = p.voice.duration ?? VOICE_MAX_S;
      // Past this turn's audio: it and everything after it wait for the next turn, in order.
      if (audio > 0 && audio + d > VOICE_MAX_S) return { lines, rest: items.slice(i) };
      audio += d;
      const heard = c.ab ? await this.hear(c.ab, p.voice) : null;
      if (!heard) continue;
      const lang = roomLang(heard);
      this.noteLang(c, lang);
      lines.push({ authorId: p.authorId, author: p.author, text: heard, lang, personId: p.personId, ...(p.thread ? { thread: p.thread } : {}), ...(p.msgId ? { msgId: p.msgId } : {}) });
    }
    return { lines, rest: [] };
  }

  /** The room's one drain: queued card work first-come, and each PERSON's waiting messages as
   *  their own turn (G3a): a turn never holds two people's words, nor two threads'. */
  private async drain(c: RoomCarrier, st: RoomState): Promise<void> {
    st.running = true;
    try {
      while (st.pending.length && !st.stopped) {
        const head = st.pending[0];
        if ('job' in head) {
          st.pending.shift();
          await head.job().catch(() => undefined);
          continue;
        }
        if (!c.live()) break;
        const pid = head.personId;
        const mine: Exclude<Pending, { job: unknown }>[] = [];
        st.pending = st.pending.filter((p) => {
          if (!('job' in p) && p.personId === pid && p.thread === head.thread) { mine.push(p); return false; }
          return true;
        });
        const { lines, rest } = await this.linesOf(c, mine, st);
        if (rest.length) st.pending.unshift(...rest);
        if (!lines.length || st.stopped || !c.live()) continue;
        const batch = foldBatch(lines);
        await this.personTurn(c, pid, batch, st).catch(() => c.line(roomSays(batchLang(batch)).cannotAnswer, batch[batch.length - 1]?.thread));
      }
    } finally {
      st.running = false;
      st.child = null;
      if (st.stopped) this.rooms.delete(this.keyOf(c));
      // A job queued while the room stopped answering still runs (a card's profile change is
      // already written; its room output checks `live()` itself).
      else if (st.pending.some((p) => 'job' in p)) {
        st.pending = st.pending.filter((p) => 'job' in p);
        void this.drain(c, st);
      }
    }
  }

  /** The paths this Mac's text must not leak into a room. */
  private privatePaths(root: string, brainReal: string): string[] {
    return [brainReal, root, dirname(root), dirname(brainReal), this.hub.home];
  }

  // ── The owner's language (every card and line HE reads; the asker's lines are `roomSays`) ──

  private async ownerSays(agent: AgentLink): Promise<typeof ROOM_LINES['en']> {
    return ROOM_LINES[await ownerLangOf(agent.superRef())];
  }

  /** The same for a card met again (a tap, an answer): its own agent, else the bot its copy rides. */
  private cardLang(card: Pick<AccessCard, 'bot' | 'copyBot' | 'room'>): RoomLang {
    const agent = this.registry.find(card.bot, card.room)?.agent;
    const ab = this.hub.active.get(copyBotOf(card) as never);
    return ownerLangOf(agent?.superRef() ?? (ab ? this.hub.superOf(ab) : null));
  }

  // ── A person's turn (slack-izin-profili D8) ──

  /** The person as the gate reads them, read now. A tampered store reads everyone `asked`: nothing
   *  is lost (`since` 0), nothing goes unasked. */
  private personAt(scope: string, personId: string): PersonNow & { tamper: boolean } {
    const { person, tamper } = personOf(scope, personId, this.hub.home, this.hub.now());
    if (tamper) return { status: 'asked', known: 'asked', lines: [], domains: {}, cuts: {}, since: 0, tamper: true };
    return { status: person?.status ?? 'asked', known: person?.known ?? 'asked', lines: person?.lines ?? [], domains: person?.domains ?? {}, cuts: person?.cuts ?? {}, since: person?.since ?? null, tamper: false };
  }

  /** The same, and the owner hears once when the store was changed from outside. */
  private async personNow(c: RoomCarrier, personId: string): Promise<PersonNow> {
    const p = this.personAt(c.agent.scope, personId);
    if (p.tamper && !this.tamperTold.has(c.agent.scope)) {
      this.tamperTold.add(c.agent.scope);
      await c.agent.notice('warn', (await this.ownerSays(c.agent)).accessTamper, 'tamper').catch(() => undefined);
    }
    return p;
  }

  /** What a card may offer this person for good. The wide choice never stands on the card of
   *  somebody he never answered himself or of another workspace (D3): his page can still give it. */
  private listsFor(c: RoomCarrier, personId: string, check: Check, p: PersonNow): { grants: GrantId[]; refuses: DomainId[] } {
    return lastingGrant(check, p, { wide: p.known === 'allowed' && (c.ownTeam?.(personId) ?? true) });
  }

  private async personTurn(c: RoomCarrier, personId: string, batch: RoomLine[], st: RoomState): Promise<void> {
    const last = batch[batch.length - 1];
    const thread = last.thread;
    const lang = batchLang(batch);
    const scope = c.agent.scope;
    // The person as seen (a new `asked` record, a fresher label): never a line or a status.
    try { writeAccess(scope, { op: 'seen', person: personId, label: last.author, carrier: c.kind, where: c.title() ?? '', agent: c.agent.target, ...(last.member !== undefined ? { member: last.member } : {}) }, { owner: false, via: 'observed' }, this.hub.home, this.hub.now()); } catch { /* the gate reads them `asked` */ }
    const p = await this.personNow(c, personId);
    if (p.status === 'silent') { await this.silentOnce(c, personId, lang, thread); return; }
    const words = asShown(batchWords(batch));
    // Their earlier message may already wait on a card, in this room or (Slack, slack-uye-botlari
    // D7: ONE access card per person per project) in another one.
    const waits = (): AccessCard | undefined => openCards(scope, this.hub.home, { bot: c.agent.key, room: c.key, person: personId, card: 'access' })[0]
      ?? (c.kind === 'slack' ? openCards(scope, this.hub.home, { person: personId, card: 'access' })[0] : undefined);
    const before = waits();
    const scoped = before && p.status === 'asked' ? null : await this.scopeOf(last.author, p, words, this.jobsOf(c, personId, thread));
    // What he already allowed never waits behind it (izin-genis C6): these words go on their own, and
    // so does what continues a job (izin-varsayilan C7).
    if (before && scoped && (scoped.job || scoped.verdict === 'inside' || (scoped.verdict === 'refused' && scoped.kind === 'info'))) { await this.dispatch(c, personId, batch, p, scoped, st); return; }
    const waiting = waits();
    // He answered it while these words were read: they are a message of their own now.
    if (before && !waiting) { await this.personTurn(c, personId, batch, st); return; }
    if (waiting) {
      if (waiting.bot === c.agent.key && waiting.room === c.key) await this.joinCard(c, waiting.id, p, words, lang, last);
      // Another room's card answers its own room: these words are not kept, so the room is told the
      // owner is being asked and to write here again once he has answered.
      else await c.line(roomSays(lang).askedElsewhere(await c.agent.ownerName()), thread);
      return;
    }
    if (p.status === 'asked') { await this.openAccessCard(c, personId, last.author, [words], scoped!, p, true, lang, thread, last.msgId); return; }
    await this.dispatch(c, personId, batch, p, scoped!, st);
  }

  /** More words of the person whose card is open: kept on it at once, then the check and what the
   *  card offers are read again over ALL its words. */
  private async joinCard(c: RoomCarrier, cardId: string, p: PersonNow, words: string, lang: RoomLang | null, at: { thread?: string; msgId?: string }): Promise<void> {
    const scope = c.agent.scope;
    const { thread, msgId } = at;
    const card = updateCard(scope, cardId, (x) => {
      x.places = [...placesOf(x), { ...(thread ? { thread } : {}), ...(msgId ? { msgId } : {}) }];
      x.words = [...x.words, words]; x.check = failedCheck(); if (lang) x.lang = lang; if (msgId) x.msgId = msgId;
    }, this.hub.home);
    if (!card) return;
    const s = await this.scopeOf(card.personLabel, p, cardWords(card), oneThread(card) ? this.jobsOf(c, card.person, card.thread) : []);
    updateCard(scope, cardId, (x) => {
      if (x.answered || x.words.length !== card.words.length) return;
      x.kind = s.kind; x.topic = s.topic; x.check = s.check;
      if (s.job) x.of = s.job; else delete x.of;
      if (this.aboutJob(c, x.isNew, x.thread, s)) x.job = true; else delete x.job;
      Object.assign(x, this.listsFor(c, x.person, s.check, this.personAt(scope, x.person)));
    }, this.hub.home);
  }

  /** This person's requests of this agent in this thread that started a job, newest first, as many as
   *  the judge may read. One of somebody else, or of another thread, is never offered. */
  private jobsOf(c: RoomCarrier, personId: string, thread?: string): { id: string; asked: string; last?: string }[] {
    if (c.kind !== 'slack' || !thread) return [];
    const now = this.hub.now();
    const out: { id: string; asked: string; last?: string }[] = [];
    let left = JOBS_TEXT_MAX;
    for (const q of [...readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home).requests].reverse()) {
      if (!q.job?.asked || q.status === 'refused' || q.thread !== thread || this.personOf(q) !== personId || now - q.job.touched > JOB_KEEP_MS) continue;
      left -= q.job.asked.length + (q.job.last?.length ?? 0);
      if (left < 0) break;
      out.push({ id: q.id, asked: q.job.asked, ...(q.job.last ? { last: q.job.last } : {}) });
    }
    return out;
  }

  /** Is a first-time card about a job, so that its yes covers the whole of it (C9)? Slack threads only. */
  private aboutJob(c: RoomCarrier, isNew: boolean, thread: string | undefined, s: Pick<Scoped, 'kind' | 'job'>): boolean {
    return isNew && c.kind === 'slack' && !!thread && (s.kind === 'change' || !!s.job);
  }

  /** The scope judge on the person's scope lines (never a domain grant: D9): what it found is the
   *  check, and the code gate decides over it. `jobs`: which of them the message continues, if any;
   *  what a line or a Never refuses continues nothing. */
  private async scopeOf(label: string, p: PersonNow, words: string, jobs: { id: string; asked: string; last?: string }[] = []): Promise<Scoped> {
    const r = await judged(this.judge().scope({ person: label, lines: scopeLines(p), words, ...(jobs.length ? { jobs: jobs.map(({ asked, last }) => ({ asked, ...(last ? { last } : {}) })) } : {}) }), SCOPE_FAILED);
    const check: Check = r.failed ? failedCheck() : { named: r.domains ?? [], refused: r.verdict === 'refused', failed: false, of: checkOf(words, p.lines) };
    const verdict = gateVerdict(r.verdict, check, p);
    const job = r.failed || verdict === 'refused' || !r.job ? undefined : jobs[r.job - 1]?.id;
    return { kind: r.kind, topic: r.topic, verdict, check, ...(job ? { job } : {}) };
  }

  /**
   * An allowed person's message, its verdict known: a request, a refusal, the owner, or an answer.
   * `press`: he just answered a card that showed these words (Always, Just this question, or his own
   * line that now covers them): that is his yes for them, so nothing here asks him a second time.
   */
  private async dispatch(c: RoomCarrier, personId: string, batch: RoomLine[], p: PersonNow, s: Scoped, st: RoomState | null, press?: Pressed): Promise<void> {
    const last = batch[batch.length - 1];
    const line = !press && s.kind === 'info' && s.verdict === 'inside' && !covers(s.check, p);
    const grant: RequestGrant = { check: s.check, line, ...(press ? { press } : {}), ...(s.job ? { of: s.job } : {}) };
    // What continues a job goes to the agent that does it, also when it reads like a question.
    if (s.kind === 'change' || s.job) { await this.newRequest(c, batch, s.topic, undefined, grant); return; }
    if (!press && s.verdict === 'refused') { await c.line(roomSays(batchLang(batch)).cannotShare, last.thread); return; }
    if (!press && s.verdict !== 'inside') {
      await this.openAccessCard(c, personId, last.author, [asShown(batchWords(batch))], s, p, false, batchLang(batch), last.thread, last.msgId);
      return;
    }
    await this.answerTurn(c, personId, batch, p, st, grant);
  }

  /** A silenced person hears the fixed line once per room, then nothing. */
  private async silentOnce(c: RoomCarrier, personId: string, lang: RoomLang | null, thread?: string): Promise<void> {
    const record = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home);
    if ((record.silentTold ?? []).includes(personId)) return;
    record.silentTold = [...(record.silentTold ?? []), personId];
    writeRoom(c.agent.scope, c.agent.target, record, this.hub.home);
    await c.line(roomSays(lang).silent, thread);
  }

  /** The tools the owner ticked for answering people, those whose server he still has, and the
   *  room's generated `mcp.json` holding exactly those servers (0600, beside the cwd). */
  private roomMcp(c: RoomCarrier, root: string, base: string): { tools: string[]; path: string | null } {
    const file = join(base, 'mcp.json');
    const drop = () => { try { rmSync(file, { force: true }); } catch { /* gone */ } };
    const ticked = readAccess(c.agent.scope, this.hub.home);
    if (ticked.tamper || !ticked.store.tools.length) { drop(); return { tools: [], path: null }; }
    let known: Map<string, Record<string, unknown>>;
    try { known = (this.deps.mcpServers ?? ((p: string) => knownMcpServers(p, this.hub.home)))(dirname(root)); } catch { known = new Map(); }
    const tools = ticked.store.tools.filter((t) => { const s = serverOfTool(t); return !!s && known.has(s); });
    if (!tools.length) { drop(); return { tools: [], path: null }; }
    const mcpServers: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const t of tools) { const s = serverOfTool(t)!; mcpServers[s] = known.get(s); }
    writeJsonUnder(telegramBase(this.hub.home), file, { mcpServers }, this.hub.home);
    return { tools, path: file };
  }

  /** The room agent answers ONE person (G3a): their own session, their lines, the ticked tools;
   *  its `say` passes the egress judge (G1); its `request` becomes the Onayla card. */
  private async answerTurn(c: RoomCarrier, personId: string, batch: RoomLine[], p: PersonNow, st: RoomState | null, grant: RequestGrant): Promise<void> {
    const ab = c.agent;
    // What his press opened for this one question: its topic and, by name, the domains he has not
    // given for good. Without the names the agent reads that revenue needs a yes of its own and holds back.
    const opened = openGrants({ named: [...grant.press?.once ?? []], refused: false, failed: false, of: '' }, p).filter(isDomainId);
    const once = [grant.press?.topic ?? '', domainNames(opened, 'tr')].filter(Boolean).join(' · ');
    const last = batch[batch.length - 1];
    const thread = last.thread;
    const lang = batchLang(batch);
    const root = ab.root();
    const brainReal = root ? (this.deps.brain ?? quickBrainRoot)(root) : null;
    const title = c.title();
    // No brain a rule can hold: refused, never a wider envelope or a run in the brain.
    if (!root || title === null) { await c.line(roomSays(lang).cannotAnswer, thread); return; }
    const said = batch.map((l) => l.text).join('\n');
    const failed = (n: NoAnswer, attempt: number) => (this.deps.log ?? ((l: string) => console.warn(l)))(noAnswerLine({ agent: ab.target, room: String(c.key) }, n, attempt, said));
    if (!brainReal) { failed({ why: 'brain-path' }, 1); await this.passOn(c, personId, batch, grant); return; }
    const typing = setInterval(() => { c.typing(); }, TYPING_EVERY_MS);
    typing.unref?.();
    c.typing();
    try {
      const memory = await (this.deps.memory ?? roomRecallBlock)(root, said, brainReal).catch(() => '');
      const who = roomIdentity({ scope: ab.scope, target: ab.target, contextRoot: root, projectName: ab.projectName ?? '' }, this.hub.home);
      const dirs = roomDirs(ab.scope, ab.target, c.key, this.hub.home);
      const mcp = this.roomMcp(c, root, dirs.base);
      const nonce = randomBytes(6).toString('hex');
      const system = roomSystemPrompt({
        ...who,
        roomTitle: title,
        brainReal,
        person: { label: last.author, lines: judgeLines(p), nonce, ...(once ? { once } : {}) },
        ...(mcp.tools.length ? { dataTools: mcp.tools } : {}),
        ...(c.kind === 'slack' ? { slack: true } : {}),
      });
      const user = roomUserMessage(batch, memory, nonce, c.kind === 'telegram' ? c.ab?.binding.userId : undefined);
      let record = readRoom(ab.scope, ab.target, c.key, this.hub.home);
      const resume = record.sessions?.[personId] ?? null;
      const state = st ?? { pending: [], running: true, child: null, stopped: false };
      const gone = () => state.stopped || !c.live();
      // Silenced while a run went on: no new run, no answer, no line.
      const over = async () => gone() || (await this.personNow(c, personId)).status === 'silent';
      let attempt = 0;
      const tryRun = async (from: string | null): Promise<RoomRun> => {
        attempt++;
        const r = await this.spawn(root, dirs, system, user, from, state, brainReal, mcp)
          .catch((e: unknown): RoomRun => ({ answer: null, sessionId: null, noAnswer: { why: 'not-started', detail: (e as Error)?.message ?? '' } }));
        if (r.noAnswer && !gone()) failed(r.noAnswer, attempt);
        return r;
      };
      let run = await tryRun(resume);
      // A conversation the account no longer has: fresh, and that is no failure of the question.
      if (run.noAnswer?.why === 'no-session' && resume && !(await over())) run = await tryRun(null);
      // Anything a second try can fix, tried ONCE more in a fresh conversation (a broken one fails
      // every time). An account at its limit answers no sooner the second time.
      if (run.noAnswer && run.noAnswer.why !== 'limit' && !(await over())) run = await tryRun(null);
      if (await over()) return;
      record = readRoom(ab.scope, ab.target, c.key, this.hub.home);
      if (run.sessionId) { record.sessions = { ...(record.sessions ?? {}), [personId]: run.sessionId }; writeRoom(ab.scope, ab.target, record, this.hub.home); }
      if (!run.answer) { await this.passOn(c, personId, batch, grant); return; }
      const paths = this.privatePaths(root, brainReal);
      if (run.answer.request) {
        await this.newRequest(c, batch, redactPaths(run.answer.request.summary, paths), undefined, grant);
        return;
      }
      const say = redactPaths(run.answer.say, paths).trim();
      if (!say) { failed({ why: 'bad-output' }, attempt); await this.passOn(c, personId, batch, grant); return; }
      await this.releaseToPerson(c, { personId, label: last.author, words: asShown(batchWords(batch)), say, lang, ...(grant.press ? { press: grant.press } : {}), ...(thread ? { thread } : {}) });
    } finally {
      clearInterval(typing);
    }
  }

  /**
   * A question the room agent could not answer goes to the owner's Super as this person's request,
   * by the request's own rules (G0): at once when the owner's press or the granted domains cover
   * it, else behind his Onayla card. The Super's answer passes the same egress judge. A person
   * silenced meanwhile hears nothing.
   */
  private async passOn(c: RoomCarrier, personId: string, batch: RoomLine[], grant: RequestGrant): Promise<void> {
    if (!c.live() || (await this.personNow(c, personId)).status === 'silent') return;
    await this.newRequest(c, batch, (await this.ownerSays(c.agent)).unansweredSummary, undefined, grant, true);
  }

  /**
   * THE check of an answer about to go to a person (izin-genis C2, C4, C6), its files with it: the
   * judge reads the words and the very bytes that go, code adds what nobody could look into, and the
   * person is read AGAIN after that wait, so a permission taken back meanwhile counts. Nothing may
   * wait between its answer and the send. `gone`: silenced or deleted, nothing goes and nobody asks.
   */
  private async judgeAnswer(c: RoomCarrier, o: PersonAnswer): Promise<{ to: 'send' | 'card' | 'gone'; check: Check; why: string }> {
    const before = await this.personNow(c, o.personId);
    const draft = [o.say, o.spoken?.title, o.spoken?.text].filter(Boolean).join('\n\n');
    const read = judgeFiles(o.files ?? [], judgeRoom(o.words, draft));
    const his = await ownerLangOf(c.agent.superRef());
    const lines = judgeLines(before);
    const r = await judged(this.judge().egress({ person: o.label, lines, words: o.words, draft, lang: his, ...(read.content.length ? { files: read.content } : {}), ...(o.topic ? { once: o.topic } : {}) }), EGRESS_FAILED);
    const now = this.personAt(c.agent.scope, o.personId);
    // A typed line changed while the judge read: what it says no longer answers for them.
    const failed = r.failed === true || typedLines(before) !== typedLines(now);
    const check: Check = failed ? failedCheck() : { named: [...new Set<MessageDomain>([...r.domains, ...read.named])], refused: r.refused, failed: false, of: checkOf(draft, now.lines) };
    // Its "inside" holds only for the lines it read, and "Just this question" opens no personal data.
    const pass = r.pass && JSON.stringify(lines) === JSON.stringify(judgeLines(now)) && !(o.topic && check.named.includes('private'));
    const opens = o.opens?.();
    const to = egressVerdict(check, pass, now, o.opens ? opens ?? [] : o.once, now.lines.some((l) => l.kind === 'grant') || (!!o.topic && !o.once?.length), !!opens);
    const says = ROOM_LINES[his];
    // A judge that would pass it says no reason; what stopped it in code is then said in fixed words.
    const stop = (): string => [saidNever(check, now) ? says.whyNever : '', check.named.includes('private') ? says.whyPrivate : '', check.named.includes('secret') && !read.secretIn.length ? says.whyKey : ''].filter(Boolean).join(' ');
    const names = (l: string[]) => l.map((n) => oneLine(basename(n), 80)).join(', ');
    // A judge that failed says so in one fixed sentence: in his words, not the constant's.
    const why = [failed ? says.whyUnchecked : r.why || stop(), read.unread.length ? says.whyUnread(names(read.unread)) : '', read.secretIn.length ? says.whySecret(names(read.secretIn)) : ''].filter(Boolean).join(' · ');
    if (now.since === null || now.status === 'silent') return { to: 'gone', check, why };
    return { to, check, why };
  }

  /** G1: the room agent's `say` to a person: sent when it passes {@link judgeAnswer}, else his draft
   *  card, and the room hears the owner is being asked. */
  private async releaseToPerson(c: RoomCarrier, o: { personId: string; label: string; words: string; say: string; lang: RoomLang | null; press?: Pressed; thread?: string }): Promise<void> {
    // The question he could not read whole is no word of his for the judge.
    const press: Pressed | undefined = o.press?.unseen ? { once: o.press.once } : o.press;
    const v = await this.judgeAnswer(c, { ...o, once: press?.once, ...(press?.topic ? { topic: press.topic } : {}) });
    if (v.to === 'gone') return;
    if (v.to === 'send') { await this.sendLong(c, o.say, o.thread); return; }
    await this.openDraft(c, { personId: o.personId, label: o.label, words: [o.words], draft: o.say, why: v.why, check: v.check, lang: o.lang, ...(press ? { press } : {}), ...(o.thread ? { thread: o.thread } : {}) });
    await c.line(roomSays(o.lang).askingOwner(await c.agent.ownerName()), o.thread);
  }

  private async spawn(
    root: string, dirs: { cwd: string; bin: string }, system: string, user: string, resume: string | null, st: RoomState, brainReal: string, mcp: { tools: string[]; path: string | null },
  ): Promise<RoomRun> {
    const args = roomAgentArgs({ system, user, brainReal, resume, home: this.hub.home, tools: mcp.tools, mcpConfig: mcp.path });
    let env: Record<string, string | undefined>;
    if (this.deps.env) env = this.deps.env();
    else {
      const dir = resolveConfigDir(chatSpawnAccount().id ?? null);
      ensureSandbox(dir);
      env = accountEnvFor(dir);
    }
    // The room's recall runs THIS CLI from the project (a baked absolute path), outside the cwd.
    const shim = quickCliShimDir(dirname(dirs.bin), this.deps.cli?.execPath, this.deps.cli ? this.deps.cli.entry : undefined, dirname(root));
    env = {
      ...env,
      [QUICK_RECALL_SCOPE_ENV]: QUICK_RECALL_SCOPE,
      // No window key and no agent-chat mark: the room is nobody's chat and holds no Super verb.
      DREAMCONTEXT_WINDOW_TOKEN: undefined,
      DREAMCONTEXT_WINDOW_URL: undefined,
      [AGENT_CHAT_ENV]: undefined,
      ...(shim ? { PATH: `${shim}${delimiter}${cliAwarePath(claudeAwarePath())}` } : {}),
    };
    const exec = this.deps.exec ?? executeClaudeDetached;
    const r = await exec(args, {
      cwd: dirs.cwd,
      timeoutMs: this.deps.timeoutMs ?? ROOM_TIMEOUT_MS,
      env,
      guard: 'flag',
      onSpawned: (child) => {
        st.child = child;
        if (st.stopped && child.pid) this.killChild(child);
      },
    });
    st.child = null;
    return readRoomRun(r);
  }

  private killChild(child: ChildProcess): void {
    const pid = child.pid;
    if (!pid) return;
    const kill = this.deps.kill ?? killPortable;
    try { kill(-pid, 'SIGTERM'); } catch { /* gone */ }
    setTimeout(() => { try { kill(-pid, 'SIGKILL'); } catch { /* gone */ } }, 2000).unref?.();
  }

  // ── The owner's access and draft cards (slack-izin-profili C4, D11) ──

  private async openAccessCard(c: RoomCarrier, personId: string, label: string, words: string[], scoped: Scoped, p: PersonNow, isNew: boolean, lang: RoomLang | null, thread?: string, msgId?: string): Promise<void> {
    const scope = c.agent.scope;
    const title = c.title() ?? '';
    // D15: at most this many unanswered people per room; past it, new messages are dropped.
    if (openCards(scope, this.hub.home, { bot: c.agent.key, room: c.key, card: 'access' }).length >= ROOM_OPEN_CARDS_MAX) {
      await c.agent.noticeOnce('warn', (await this.ownerSays(c.agent)).tooManyCards(title), 'waiting').catch(() => undefined);
      return;
    }
    const record = readRoom(scope, c.agent.target, c.key, this.hub.home);
    const first = record.publicNoticed !== true;
    if (first) { record.publicNoticed = true; writeRoom(scope, c.agent.target, record, this.hub.home); }
    const card: AccessCard = {
      id: newCardId(), card: 'access', bot: c.agent.key, target: c.agent.target, room: c.key, roomTitle: title, carrier: c.kind,
      person: personId, personLabel: label, isNew, firstInRoom: first, words, topic: scoped.topic, kind: scoped.kind,
      check: scoped.check, ...this.listsFor(c, personId, scoped.check, p), lang: lang ?? 'en',
      ...(this.aboutJob(c, isNew, thread, scoped) ? { job: true as const } : {}), ...(scoped.job ? { of: scoped.job } : {}),
      places: [{ ...(thread ? { thread } : {}), ...(msgId ? { msgId } : {}) }],
      ...(thread ? { thread } : {}), ...(msgId ? { msgId } : {}), at: this.hub.now(),
    };
    putCard(scope, card, this.hub.home);
    await this.sendCopy(c.agent, card);
    await c.line(roomSays(lang).askingOwner(await c.agent.ownerName()), thread);
  }

  /** A card's Telegram copy: the messages before the last, the last one's text and its buttons. */
  private copyOf(scope: string, card: AccessCard, lang: RoomLang): { before: string[]; html: string; rows: string[][]; choices: AccessButtonChoice[]; whole: boolean; job: boolean } {
    const { grants, refuses } = card;
    const person = personOf(scope, card.person, this.hub.home, this.hub.now()).person;
    const say = this.jobSay(scope, card);
    const job = say !== null;
    if (card.card === 'request') {
      const { messages } = roomCard({ authorLabel: card.personLabel, words: card.words[0] ?? '', summary: card.summary ?? '' }, card.roomTitle, lang);
      const html = messages[messages.length - 1];
      return { before: messages.slice(0, -1), html: say ? `${html}\n${jobLineHtml(CHOICE_LABELS[lang].approve, say, card.personLabel, lang)}` : html, ...requestCardButtons({ grants, lang }), whole: true, job };
    }
    if (card.card === 'draft') {
      // The names stand alone only when they are the whole reason: a failed check, one of his own
      // "never" lines, personal data and a key are said in words.
      const named = !card.check.failed && !card.check.refused && !card.check.named.some((d) => d === 'private' || d === 'secret');
      const view: DraftCardView = {
        personLabel: card.personLabel, roomTitle: card.roomTitle, carrier: carrierName(card.carrier), draft: card.draft ?? '', why: card.why ?? '',
        open: named ? openNames(card.check, person, lang) : '', files: (card.files ?? []).map((f) => basename(f)), voice: card.voice ?? null,
        ...(say ? { job: say } : {}),
      };
      const whole = draftShowsWhole(view, lang);
      return { before: [], html: draftCardHtml(view, lang), ...draftCardButtons({ whole, grants, refuses, lang }), whole, job };
    }
    const names = cardAboutIds(card, person);
    const html = accessCardHtml({ personLabel: card.personLabel, roomTitle: card.roomTitle, carrier: carrierName(card.carrier), isNew: card.isNew, firstInRoom: card.firstInRoom, words: card.words, names, lines: card.isNew ? [] : person?.lines ?? [], ...(say ? { job: say } : {}) }, lang);
    return { before: [], html, ...accessCardButtons({ grants, refuses, isNew: card.isNew, lang, job }), whole: accessShowsWhole(card.words.join('\n')), job };
  }

  /**
   * What the yes of a card says about its job (C9, D12), for this person as they stand now; null: its
   * yes opens no job. Both copies draw their sentence from here, and only a copy that carried it opens
   * anything. A draft of a job that is over says nothing: Send sends that text alone.
   */
  jobSay(scope: string, card: AccessCard): JobSay | null {
    if (!card.job) return null;
    const now = this.hub.now();
    const p = this.personAt(scope, card.person);
    const c = this.registry.find(card.bot, card.room);
    const req = c && card.requestId ? this.requestAt(c, card.requestId) : undefined;
    const root = c ? (req ? this.rootOf(c, req) : card.of ? this.requestAt(c, card.of) : undefined) : undefined;
    if (card.card !== 'draft') return { kind: 'yes', names: jobAsks(root, card.check, p, now) };
    if (!root) return null;
    if (!root.job?.yes) return jobOpens(root, p, 'message', now) ? { kind: 'rest', names: jobAsks(root, card.check, p, now) } : null;
    const names = jobOpens(root, p, 'answer', now) ? jobAdds(root, card.check, p, now) : [];
    return names.length ? { kind: 'adds', names } : null;
  }

  /** What the copy's buttons carry: a press does what THIS copy showed, whatever joins the card later. */
  private copyData(scope: string, card: AccessCard, v: { choices: AccessButtonChoice[]; whole: boolean; job: boolean }): Obj {
    return { cardId: card.id, choices: v.choices, scope, grants: card.grants, refuses: card.refuses, whole: v.whole, job: v.job };
  }

  /**
   * A card's Telegram copy through the agent's copy target (slack-uye-botlari C2 "card addresses"):
   * its message id and, when the copy rides another bot than the card's agent, that bot's key are
   * kept on the card. No copy target: the Mac card alone holds it.
   */
  private async sendCopy(agent: AgentLink, card: AccessCard): Promise<void> {
    try { agent.cardOpened?.(); } catch { /* the card itself is kept */ }
    const ab = agent.copyTarget();
    if (!ab) return;
    try {
      const v = this.copyOf(agent.scope, card, this.cardLang(card));
      for (const m of v.before) await this.hub.send(ab, m);
      const recId = await this.hub.sendButtons(ab, v.html, v.rows, { kind: 'access', requestId: card.id, singleUse: true }, this.copyData(agent.scope, card, v));
      const mid = this.hub.buttonMessageId(recId);
      if (mid !== null) updateCard(agent.scope, card.id, (x) => { x.tg = { messageId: mid }; if (ab.key !== x.bot) x.copyBot = ab.key; }, this.hub.home);
    } catch { /* the Mac copy still holds it */ }
  }

  /** The card's copy with its buttons back (a press used them up and the card is still open). */
  private async redrawCopy(ab: ActiveBinding, scope: string, card: AccessCard, messageId: number): Promise<void> {
    const v = this.copyOf(scope, card, this.cardLang(card));
    await this.hub.editButtons(ab, messageId, v.html, v.rows, { kind: 'access', requestId: card.id, singleUse: true }, this.copyData(scope, card, v)).catch(() => false);
  }

  /** The card's copy becomes one line: how it was answered, and what it was about. */
  private async closeCopy(card: AccessCard, line: string): Promise<void> {
    const ab = this.hub.active.get(copyBotOf(card) as never);
    if (ab && card.tg) await this.hub.closeAnswered(ab, card.tg.messageId, closedCardHtml(line, cardAbout(`${card.personLabel} · ${card.roomTitle}`))).catch(() => false);
  }

  private async openDraft(c: RoomCarrier, d: { personId: string; label: string; words: string[]; draft: string; why: string; check: Check; lang: RoomLang | null; press?: Pressed; thread?: string; requestId?: string; files?: string[]; voice?: { title: string; text: string } | null }): Promise<AccessCard> {
    const scope = c.agent.scope;
    const card: AccessCard = {
      id: newCardId(), card: 'draft', bot: c.agent.key, target: c.agent.target, room: c.key, roomTitle: c.title() ?? '', carrier: c.kind,
      person: d.personId, personLabel: d.label, isNew: false, firstInRoom: false, words: d.words, topic: '', kind: 'info',
      check: d.check, ...this.listsFor(c, d.personId, d.check, this.personAt(scope, d.personId)),
      draft: d.draft, why: d.why, lang: d.lang ?? 'en', ...(d.press?.topic ? { once: d.press.topic } : {}), ...(d.press?.once.length ? { onceDomains: d.press.once } : {}), ...(d.thread ? { thread: d.thread } : {}),
      ...(d.requestId ? { requestId: d.requestId, job: true as const } : {}), ...(d.files?.length ? { files: d.files } : {}), ...(d.voice?.text ? { voice: d.voice } : {}),
      at: this.hub.now(),
    };
    // Only where Send opens something for the rest of the job, and then the card says so.
    if (!this.jobSay(scope, card)) delete card.job;
    putCard(scope, card, this.hub.home);
    await this.sendCopy(c.agent, card);
    return card;
  }

  /**
   * A press on an access, draft or request card's Telegram copy. Reached only past the hub's presser
   * check (G3: the owner, in his private chat, on the message the record was bound to).
   */
  async onAccessButton(ab: ActiveBinding, rec: ButtonRecord & { data?: Obj }, idx: number): Promise<string | null> {
    const cardId = String(rec.data?.cardId ?? '');
    const choices = Array.isArray(rec.data?.choices) ? rec.data.choices as AccessButtonChoice[] : [];
    const choice = choices[idx];
    // The card's own scope (a Slack agent's card may ride the Super's bot of the same project).
    const scope = typeof rec.data?.scope === 'string' && ACCESS_SCOPE_RE.test(rec.data.scope) ? rec.data.scope : ab.scope;
    const card = getCard(scope, cardId, this.hub.home);
    if (!card || copyBotOf(card) !== ab.key || card.answered || !choice) return ROOM_LINES[await (card ? this.cardLang(card) : ownerLangOf(this.hub.superOf(ab)))].cardStale;
    if (choice === 'typed') { await this.startCapture(ab, scope, card, rec.messageId); return null; }
    if (choice === 'cancel') { await this.endCapture(ab, scope, card, rec.messageId); return null; }
    const shown: ShownCard | undefined = Array.isArray(rec.data?.grants) && Array.isArray(rec.data.refuses)
      ? { grants: rec.data.grants.filter(isGrantId), refuses: rec.data.refuses.filter(isDomainId), whole: rec.data.whole !== false, job: rec.data.job === true } : undefined;
    const r = await this.answerCard(scope, cardId, choice, 'telegram', undefined, shown);
    const says = ROOM_LINES[this.cardLang(card)];
    if (r.ok) return r.open ? null : `✓ ${r.label}`;
    if (r.error !== 'not_saved') return says.cardStale;
    await this.redrawCopy(ab, scope, getCard(scope, cardId, this.hub.home) ?? card, rec.messageId);
    await this.hub.reply(ab, says.notSaved).catch(() => undefined);
    return null;
  }

  /** "Kendim yazayım" on Telegram: his next private text or voice note (10 minutes) is the line. */
  private async startCapture(ab: ActiveBinding, scope: string, card: AccessCard, messageId: number): Promise<void> {
    const old = this.captures.get(ab.key);
    if (old?.timer) clearTimeout(old.timer);
    const until = this.hub.now() + CAPTURE_TTL_MS;
    const timer = setTimeout(() => { void this.captureExpired(ab, scope, card.id, messageId); }, CAPTURE_TTL_MS);
    timer.unref?.();
    this.captures.set(ab.key, { cardId: card.id, scope, until, timer });
    updateCard(scope, card.id, (x) => { x.capture = until; }, this.hub.home);
    const p = typedPromptHtml(card.personLabel, await this.cardLang(card));
    await this.hub.editButtons(ab, messageId, p.html, p.rows, { kind: 'access', requestId: card.id, singleUse: true }, { cardId: card.id, choices: p.choices, scope }).catch(() => false);
  }

  /** "Vazgeç", or the 10 minutes ran out: the card is open again with its four choices. */
  private async endCapture(ab: ActiveBinding, scope: string, card: AccessCard, messageId: number): Promise<void> {
    const slot = this.captures.get(ab.key);
    if (slot?.cardId === card.id) { if (slot.timer) clearTimeout(slot.timer); this.captures.delete(ab.key); }
    updateCard(scope, card.id, (x) => { delete x.capture; }, this.hub.home);
    const fresh = getCard(scope, card.id, this.hub.home);
    if (!fresh || fresh.answered) return;
    await this.redrawCopy(ab, scope, fresh, messageId);
  }

  private async captureExpired(ab: ActiveBinding, scope: string, cardId: string, messageId: number): Promise<void> {
    const slot = this.captures.get(ab.key);
    if (slot?.cardId !== cardId) return;
    const card = getCard(scope, cardId, this.hub.home);
    if (card && !card.answered) {
      await this.endCapture(ab, scope, card, messageId);
      await this.hub.notice(ab, 'info', ROOM_LINES[await this.cardLang(card)].accessTypedLate).catch(() => undefined);
    } else this.captures.delete(ab.key);
  }

  /**
   * The owner's private message while "Kendim yazayım" waits (the hub's capture hook: only his own
   * private chat, never a reply to something else, never a command). True when it was taken.
   */
  async onCapture(ab: ActiveBinding, msg: Obj): Promise<boolean> {
    const slot = this.captures.get(ab.key);
    if (!slot) return false;
    if (this.hub.now() > slot.until) { this.captures.delete(ab.key); return false; }
    if (msg.reply_to_message) return false;
    let text = typeof msg.text === 'string' ? msg.text.trim() : '';
    if (text.startsWith('/')) return false;
    const voice = msg.voice as VoiceNote | undefined;
    if (!text && voice?.file_id) text = ((await this.hear(ab, voice)) ?? '').replace(/^🎙\s*/, '').trim();
    if (!text) return false;
    if (slot.timer) clearTimeout(slot.timer);
    this.captures.delete(ab.key);
    const card = getCard(slot.scope, slot.cardId, this.hub.home);
    const r = await this.answerCard(slot.scope, slot.cardId, 'typed', 'telegram', text);
    const lang = await (card ? this.cardLang(card) : ownerLangOf(this.hub.superOf(ab)));
    if (!r.ok) {
      const open = r.error === 'not_saved' ? getCard(slot.scope, slot.cardId, this.hub.home) : null;
      if (open?.tg) await this.redrawCopy(ab, slot.scope, open, open.tg.messageId);
      await this.hub.reply(ab, open ? ROOM_LINES[lang].notSaved : ROOM_LINES[lang].cardStale).catch(() => undefined);
      return true;
    }
    if (card?.tg) await this.hub.closeAnswered(ab, card.tg.messageId, closedCardHtml(`✓ ${CHOICE_LABELS[lang].typed}`, cardAbout(`${card.personLabel} · ${card.roomTitle}`))).catch(() => false);
    return true;
  }

  /** The open "Kendim yazayım" slot of a binding (tests). */
  captureOf(ab: ActiveBinding): string | null { return this.captures.get(ab.key)?.cardId ?? null; }

  /** His press written to the person's profile, whole or an error (never a silent miss). A person
   *  deleted while the card stood is written anew: he just answered about them. */
  private save(scope: string, card: Pick<AccessCard, 'person' | 'personLabel' | 'carrier' | 'roomTitle'>, changes: readonly AccessChange[], via: 'card' | 'typed' = 'card'): boolean {
    try {
      if (!personOf(scope, card.person, this.hub.home).person) writeAccess(scope, { op: 'seen', person: card.person, label: card.personLabel, carrier: card.carrier, where: card.roomTitle }, { owner: false, via: 'observed' }, this.hub.home, this.hub.now());
      return changes.every((x) => writeAccess(scope, x, { owner: true, via }, this.hub.home, this.hub.now()).ok);
    } catch { return false; }
  }

  /** A yes of his on anything of theirs says he answers this person: kept, so it does not hang on the
   *  Slack team's start staying on. Never for somebody silenced. */
  private answeredHim(scope: string, card: Pick<AccessCard, 'person' | 'personLabel' | 'carrier' | 'roomTitle'>): void {
    if (this.personAt(scope, card.person).known === 'asked') this.save(scope, card, [{ op: 'status', person: card.person, status: 'allowed' }]);
  }

  /** A lasting yes: the grants, and the person is answered from now on. */
  private grantAll(scope: string, card: Pick<AccessCard, 'person' | 'personLabel' | 'carrier' | 'roomTitle'>, grants: readonly GrantId[]): boolean {
    const { person } = card;
    return this.save(scope, card, [...grants.map((domain) => ({ op: 'domain' as const, person, domain, state: 'grant' as const })), { op: 'status', person, status: 'allowed' }]);
  }

  /**
   * THE answer to a card, from Telegram (presser-checked) or the Mac (owner key). The first answer
   * wins (`claimCard`); the other copy closes; the profile change is written first (owner proof: the
   * card; a change that cannot be saved leaves the card open), and the room's answer queues behind
   * the room's running turn. `shown`: what the pressed copy showed, which is what is saved; a Mac
   * card whose lists moved meanwhile is stale. Nothing waits between the read and the claim.
   */
  async answerCard(scope: string, cardId: string, choice: CardChoice, via: 'telegram' | 'mac', text?: string, shown?: ShownCard): Promise<CardAnswer> {
    const typed = choice === 'typed' ? (text ?? '').trim() : '';
    if (choice === 'typed' && !typed) return { ok: false, error: 'invalid' };
    const open = getCard(scope, cardId, this.hub.home);
    if (!open || open.answered) return { ok: false, error: 'stale' };
    if (open.card === 'request') return this.answerRequestCard(scope, cardId, choice, via, shown);
    const lists: CardLists = { grants: shown?.grants ?? open.grants, refuses: shown?.refuses ?? open.refuses };
    if (via === 'mac' && ((choice === 'always' && !sameList(lists.grants, open.grants)) || (choice === 'deny' && !sameList(lists.refuses, open.refuses)))) return { ok: false, error: 'stale' };
    if (!cardOffers({ card: open.card, grants: [...lists.grants], refuses: [...lists.refuses] }, choice)) return { ok: false, error: 'stale' };
    const lang = this.cardLang(open);
    const draft = open.card === 'draft';
    // Whether the copy he pressed said its yes covers the job; on the Mac that is the card itself.
    const job = shown?.job === true && (via === 'telegram' || !!this.jobSay(scope, open));
    const whole = via === 'mac' || shown?.whole !== false;
    const { person } = open;
    const refusals = lists.refuses.map((domain) => ({ op: 'domain' as const, person, domain, state: 'refusal' as const }));
    // Plan izin-domain D5: a card grants or refuses DOMAINS, never its topic; only "Kendim yazayım"
    // saves a line (his own words).
    const saved = choice === 'always' ? this.grantAll(scope, open, lists.grants)
      : choice === 'typed' ? this.save(scope, open, [{ op: 'add-line', person, kind: 'grant', text: typed }, { op: 'status', person, status: 'allowed' }], 'typed')
        : choice === 'once' ? this.save(scope, open, [{ op: 'status', person, status: 'allowed' }])
          : choice === 'deny' ? this.save(scope, open, open.isNew ? [{ op: 'status', person, status: 'silent' }] : refusals)
            : true;
    if (!saved) return { ok: false, error: 'not_saved' };
    const label = draft ? draftChoiceLabel(choice as AccessButtonChoice, { ...lists, whole, lang }) : accessChoiceLabel(choice as AccessButtonChoice, { ...lists, isNew: open.isNew, lang, job });
    const c = this.registry.find(open.bot, open.room);
    // A phone copy too long to show the draft whole promised no send: the permission is saved, and
    // the draft goes only when its check passes with it.
    if (draft && choice === 'always' && !whole) {
      if (c) {
        this.queue(c, { job: async () => {
          if (await this.releaseDraft(c, open.id)) return;
          const left = getCard(scope, open.id, this.hub.home);
          const phone = left ? this.hub.active.get(copyBotOf(left) as never) : null;
          if (left && !left.answered && left.tg && phone) await this.redrawCopy(phone, scope, left, left.tg.messageId);
        } });
      }
      this.recheckPerson(scope, person);
      return { ok: true, label, open: true };
    }
    const card = claimCard(scope, cardId, choice, via, this.hub.home, this.hub.now(), { grants: [...lists.grants], refuses: [...lists.refuses] });
    if (!card) return { ok: false, error: 'stale' };
    if (choice === 'send') {
      this.answeredHim(scope, card);
      const req = c && job && this.jobSay(scope, card) ? this.requestAt(c, card.requestId ?? '') : undefined;
      if (c && req) this.openJob(c, req, card.check);
    }
    if (choice === 'deny' && open.isNew) this.endJobs(scope, person);
    if (c) this.queue(c, { job: () => this.afterAnswer(c, card, choice, job) });
    // What else of theirs this permission covers goes too; a lasting no closes what else names it.
    if (choice === 'always') this.recheckPerson(scope, person);
    if (choice === 'deny' && !open.isNew && lists.refuses.length) this.closeRefused(scope, card, lists.refuses);
    // A "Kendim yazayım" waiting on this card on Telegram ends with it.
    for (const [k, slot] of [...this.captures]) if (slot.cardId === card.id) { if (slot.timer) clearTimeout(slot.timer); this.captures.delete(k); }
    // The Mac answered: the Telegram copy closes (a Telegram press closes its own message).
    if (via === 'mac') await this.closeCopy(card, `✓ ${label} (Mac)`);
    // The copy's bot hears his saved line back.
    const ab = this.hub.active.get(copyBotOf(card) as never) ?? null;
    if (choice === 'typed' && !draft && ab) {
      const line = personOf(scope, person, this.hub.home).person?.lines.slice(-1)[0]?.text ?? typed;
      await this.hub.reply(ab, ROOM_LINES[lang].accessSaved(line, card.personLabel)).catch(() => undefined);
    }
    return { ok: true, label };
  }

  /** "Never share X": this person's other waiting drafts that hold X close the same way. */
  private closeRefused(scope: string, from: AccessCard, refuses: readonly DomainId[]): void {
    for (const x of openCards(scope, this.hub.home, { person: from.person, card: 'draft' })) {
      if (x.check.failed || !x.check.named.some((d) => isDomainId(d) && refuses.includes(d))) continue;
      const card = claimCard(scope, x.id, 'drop', 'grant', this.hub.home, this.hub.now());
      if (!card) continue;
      void this.closeCopy(card, `✓ ${draftChoiceLabel('deny', { grants: [], refuses, whole: true, lang: this.cardLang(card) })}`);
      const c = this.registry.find(card.bot, card.room);
      if (c) this.queue(c, { job: () => this.afterAnswer(c, card, 'drop') });
    }
  }

  /** A card's words as the person's messages again, each in its own thread. */
  private batchOf(c: RoomCarrier, card: AccessCard): RoomLine[] {
    const authorId = c.kind === 'telegram' && /^tg:\d+$/.test(card.person) ? Number(card.person.slice(3)) : 0;
    const lang = keptLang(card);
    return placesOf(card).map(({ thread, msgId }, i) => ({ authorId, author: card.personLabel, text: card.words[i], personId: card.person, lang, ...(thread ? { thread } : {}), ...(msgId ? { msgId } : {}) }));
  }

  /** What the room gets once the owner answered (in the room's turn order). */
  private async afterAnswer(c: RoomCarrier, card: AccessCard, choice: CardChoice, job = false): Promise<void> {
    if (!c.live()) return;
    const lang = keptLang(card);
    if (card.card === 'draft') {
      if (choice === 'send' || choice === 'always') await this.sendDraft(c, card);
      else await c.line(roomSays(lang).cannotShare, card.thread);
      return;
    }
    if (!card.words.length) return;
    if (choice === 'deny') {
      if (card.isNew) await this.silentOnce(c, card.person, lang, card.thread);
      else await c.line(roomSays(lang).cannotShare, card.thread);
      return;
    }
    if (oneThread(card)) { await this.answerWords(c, card, choice, job); return; }
    // Words that joined from another thread are a message of their own there: judged again in it, and
    // they take nothing from this press or its job.
    const here = placesOf(card)[0].thread;
    await this.answerWords(c, sliceCard(card, (t) => t === here), choice, job, false);
    await this.inOtherThreads(c, card, here);
  }

  /** A card's words from other threads than `here`, each thread's judged on its own. */
  private async inOtherThreads(c: RoomCarrier, card: AccessCard, here: string | undefined): Promise<void> {
    for (const thread of new Set(placesOf(card).map((x) => x.thread).filter((t) => t !== here))) {
      const part = sliceCard(card, (t) => t === thread);
      const now = await this.personNow(c, card.person);
      if (now.status !== 'allowed') return;
      await this.dispatch(c, card.person, this.batchOf(c, part), now, await this.scopeOf(card.personLabel, now, cardWords(part), this.jobsOf(c, card.person, thread)), null);
    }
  }

  /** The words of one thread, by his answer. `checked`: the card's check is about exactly these. */
  private async answerWords(c: RoomCarrier, card: AccessCard, choice: CardChoice, job: boolean, checked = true): Promise<void> {
    const p = await this.personNow(c, card.person);
    const batch = this.batchOf(c, card);
    const jobs = () => this.jobsOf(c, card.person, card.thread);
    const topic = choice === 'once' ? { topic: card.topic || 'bu soru' } : {};
    // His press approves only the words the card was opened with, and only as far as he could read
    // them (the Mac shows all, the phone cuts a long message). Words the person added while it waited
    // (joined onto the card, never onto its Telegram copy) get none: a request in what he did not
    // see reaches the Super only by his grants or its own card.
    const whole = card.answered?.via !== 'telegram' || accessShowsWhole(card.words[0]);
    const seen = whole && checked && card.words.length <= 1;
    // His press covers the job when the copy he pressed said so and showed him its words; "I'll write
    // it" opens none: his rule decides what comes next (D12).
    const opens = job && whole && choice !== 'typed' ? { job: true as const } : {};
    if (seen && choice !== 'typed') {
      await this.dispatch(c, card.person, batch, p, { kind: card.kind, topic: card.topic, verdict: 'inside', check: card.check, ...(card.of ? { job: card.of } : {}) }, null, { once: onceOf(card.check), ...topic, ...opens });
      return;
    }
    const all = await this.scopeOf(card.personLabel, p, cardWords(card), jobs());
    // "Kendim yazayım": the question is judged again against the line he wrote; when his line
    // covers it (and the card showed every word), his press was the yes for it.
    if (seen) { await this.dispatch(c, card.person, batch, p, all, null, all.verdict === 'inside' ? { once: onceOf(all.check) } : undefined); return; }
    if ((all.verdict === 'inside' && !opens.job) || choice === 'typed') { await this.dispatch(c, card.person, batch, p, all, null); return; }
    // The first words go by his press, the ones that joined are asked about on their own. Cut on the
    // phone, his press opens only the domains the card named.
    const rest = card.words.slice(1);
    const one = sliceCard(card, (_t, i) => i === 0);
    const first = rest.length ? await this.scopeOf(card.personLabel, p, cardWords(one), jobs()) : all;
    const once = onceOf(first.check).filter((d) => whole || (isGrantId(d) && cardAboutIds(card, null).includes(d)));
    await this.dispatch(c, card.person, this.batchOf(c, one), p, first, null, { once, ...(choice === 'once' ? { topic: first.topic || 'bu soru' } : {}), ...(whole ? {} : { unseen: true as const }), ...opens });
    if (!rest.length) return;
    const now = await this.personNow(c, card.person);
    const more = sliceCard(card, (_t, i) => i > 0);
    await this.dispatch(c, card.person, this.batchOf(c, more), now, await this.scopeOf(card.personLabel, now, cardWords(more), jobs()), null);
  }

  /** The files a draft names, read now by the file rule; the reason when the rule refuses them. */
  private async draftFiles(c: RoomCarrier, card: AccessCard): Promise<ReturnType<typeof readRoomFiles>> {
    const root = c.agent.root();
    if (!root) return { ok: false, message: 'no project' } as ReturnType<typeof readRoomFiles>;
    const brainReal = (this.deps.brain ?? quickBrainRoot)(root) ?? root;
    const mediaRoots = await Promise.resolve((this.deps.fileRoots ?? ((r: string) => superMediaRoots(r, this.hub.home)))(root)).catch(() => [] as string[]);
    return readRoomFiles(card.files ?? [], { projectRoot: dirname(root), mediaRoots, brain: brainReal, ...(this.deps.isGitIgnored ? { isGitIgnored: this.deps.isGitIgnored } : {}) });
  }

  /** A draft into its room: exactly the text it showed, its voice and its files (`checked`: the very
   *  files a check just passed; else read now, on his press), then the request closes. */
  private async sendDraft(c: RoomCarrier, card: AccessCard, checked?: ReturnType<typeof readRoomFiles>): Promise<void> {
    const parts: boolean[] = [];
    if (card.draft) parts.push(await this.sendLong(c, card.draft, card.thread));
    if (card.voice?.text) parts.push(!!await this.speakTo(c, card.voice, keptLang(card), card.thread));
    if (card.files?.length) {
      const files = checked ?? await this.draftFiles(c, card);
      if (files.ok) for (const f of files.files) parts.push((await this.fileTo(c, f, keptLang(card), card.thread)).ok);
      else await c.agent.notice('warn', (await this.ownerSays(c.agent)).draftFileKept(files.message), 'part').catch(() => undefined);
    }
    if (card.requestId) {
      const now = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home);
      const cur = now.requests.find((q) => q.id === card.requestId);
      if (cur && cur.status !== 'done') { cur.status = 'done'; cur.words = ''; delete cur.context; writeRoom(c.agent.scope, c.agent.target, now, this.hub.home); }
      if (cur && parts[0]) this.touchJob(c, cur, card.draft);
      await this.promoteHeld(c);
    }
    if (parts.some((x) => !x)) {
      const says = await this.ownerSays(c.agent);
      await c.agent.notice('warn', says.notSentEcho(says.draftPart), 'part').catch(() => undefined);
    }
  }

  // ── What a permission he gave releases (izin-genis C6) ──

  /**
   * After any grant (a card or the People page): what already waits on him for this person, in every
   * room of the scope, goes on if the grant covers it. `covers` over the stored check only PICKS;
   * each one is checked again as it goes, in its room's own order. The rest stays as it is.
   */
  recheckPerson(scope: string, personId: string): void {
    for (const c of [...this.registry.all()]) {
      if (c.agent.scope !== scope || !c.live()) continue;
      const cards = openCards(scope, this.hub.home, { bot: c.agent.key, room: c.key, person: personId }).length > 0;
      const asked = readRoom(scope, c.agent.target, c.key, this.hub.home).requests.some((q) => waitsOnOwner(q) && this.personOf(q) === personId);
      if (cards || asked) this.queue(c, { job: () => this.recheckRoom(c, personId) });
    }
  }

  /**
   * After the Slack team's start opened a row (izin-varsayilan C5): what waits for each member of it goes
   * on as after a grant of their own. Somebody Slack was never asked about, or not lately, is looked up first.
   */
  async recheckTeam(scope: string, startId: string): Promise<void> {
    const team = workspaceOf(startId);
    const c = [...this.registry.all()].find((x) => x.agent.scope === scope && x.memberOf);
    for (const p of Object.values(readAccess(scope, this.hub.home).store.people)) {
      if (workspaceOf(p.id) !== team || isStartId(p.id)) continue;
      if (c && !isMember(p, this.hub.now())) {
        const member = await c.memberOf!(p.id).catch(() => undefined);
        if (member !== undefined) try { writeAccess(scope, { op: 'seen', person: p.id, label: p.label, carrier: p.carrier, where: '', member }, { owner: false, via: 'observed' }, this.hub.home, this.hub.now()); } catch { /* asked as before */ }
      }
      this.recheckPerson(scope, p.id);
    }
  }

  private async recheckRoom(c: RoomCarrier, personId: string): Promise<void> {
    if (!c.live()) return;
    const scope = c.agent.scope;
    for (const card of openCards(scope, this.hub.home, { bot: c.agent.key, room: c.key, person: personId })) {
      // He is writing the rule for it right now, or it is a request (below).
      if (card.card === 'request' || (card.capture ?? 0) > this.hub.now()) continue;
      const opens = this.draftOpens(c, card)?.();
      if (!covers(card.check, this.personAt(scope, personId), opens ?? card.onceDomains, !!opens)) continue;
      if (card.card === 'draft') await this.releaseDraft(c, card.id);
      else await this.releaseQuestion(c, card);
    }
    await this.goOn(c, personId);
    await this.reofferHead(c);
  }

  /** An access card his grant covers: all its words, as the person's lines stand now, then answered. */
  private async releaseQuestion(c: RoomCarrier, card: AccessCard): Promise<void> {
    const scope = c.agent.scope;
    const words = cardWords(card);
    const p = this.personAt(scope, card.person);
    const scoped: Scoped = card.check.of === checkOf(words, p.lines) ? { kind: card.kind, topic: card.topic, verdict: 'inside', check: card.check, ...(card.of ? { job: card.of } : {}) } : await this.scopeOf(card.personLabel, p, words, oneThread(card) ? this.jobsOf(c, card.person, card.thread) : []);
    const now = this.personAt(scope, card.person);
    if (!covers(scoped.check, now) || typedLines(p) !== typedLines(now)) {
      updateCard(scope, card.id, (x) => { if (!x.answered && x.words.length === card.words.length) x.check = scoped.check; }, this.hub.home);
      return;
    }
    const done = claimCard(scope, card.id, 'once', 'grant', this.hub.home, this.hub.now());
    if (!done) return;
    await this.closeCopy(done, ROOM_LINES[this.cardLang(done)].byGrant);
    if (oneThread(done)) { await this.dispatch(c, done.person, this.batchOf(c, done), now, { ...scoped, verdict: 'inside' }, null); return; }
    await this.inOtherThreads(c, done, '');
  }

  /** A draft without his press on it: its files read now, all of it checked again, and exactly those
   *  bytes sent (SG5). False: it stays on its card, which now says what this check found. */
  private async releaseDraft(c: RoomCarrier, cardId: string): Promise<boolean> {
    const scope = c.agent.scope;
    const card = getCard(scope, cardId, this.hub.home);
    if (!card || card.answered || !c.live()) return false;
    const files = card.files?.length ? await this.draftFiles(c, card) : null;
    if (files && !files.ok) return false;
    const v = await this.judgeAnswer(c, {
      personId: card.person, label: card.personLabel, words: card.words.join('\n'), say: card.draft ?? '', spoken: card.voice ?? null, once: card.onceDomains, opens: this.draftOpens(c, card),
      ...(files?.ok ? { files: files.files.map((f) => ({ name: f.file.name, data: f.file.data })) } : {}), ...(card.once ? { topic: card.once } : {}),
    });
    if (v.to !== 'send') {
      if (v.to === 'card') updateCard(scope, cardId, (x) => { if (x.answered) return; x.check = v.check; x.why = v.why; Object.assign(x, this.listsFor(c, x.person, v.check, this.personAt(scope, x.person))); }, this.hub.home);
      return false;
    }
    const done = claimCard(scope, cardId, 'send', 'grant', this.hub.home, this.hub.now());
    if (!done) return false;
    await Promise.all([this.sendDraft(c, done, files ?? undefined), this.closeCopy(done, ROOM_LINES[this.cardLang(done)].byGrant)]);
    return true;
  }

  /** The requests of a room that wait on nobody any more go to their Super: he said yes to them
   *  already, or his grants cover them now (after a grant, and after a start). */
  private async goOn(c: RoomCarrier, personId?: string): Promise<void> {
    const list = () => readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home).requests;
    for (const q of list()) {
      if ((q.status !== 'open' && q.status !== 'held') || q.own || this.inFlight.has(q.id) || this.expired(c, q) || this.beforeItsJob(c, q)) continue;
      const person = this.personOf(q);
      if (personId && person !== personId) continue;
      const p = this.personAt(c.agent.scope, person);
      const opens = this.opensFor(c, q, p);
      if (!q.yes && !covers(q.check ?? failedCheck(), p) && !(opens && covers(q.check ?? failedCheck(), p, opens, true))) continue;
      this.inFlight.add(q.id);
      let yes = false;
      try { yes = await this.allowed(c, q.id); } catch { /* it stays */ } finally { this.inFlight.delete(q.id); }
      if (!yes) continue;
      this.start(c, q.id);
      await this.closeRequestCard(c, q.id);
    }
  }

  /** After a start (or a Slack agent's channels are known): requests with his yes go on. One whose
   *  yes is void now (the file was changed from outside) was never on a card: it gets one. */
  resumeRooms(kind: CarrierKind): void {
    for (const c of [...this.registry.all()]) {
      if (c.kind !== kind || !c.live()) continue;
      this.forgetOldJobs(c);
      const { requests } = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home);
      const head = requests.find((q) => q.status === 'open' && waitsOnOwner(q));
      const unseen = !!head && head.cardMessageId === undefined && !this.offered(c, head.id);
      if (unseen || requests.some((q) => (q.status === 'open' || q.status === 'held') && !q.own && q.yes)) {
        this.queue(c, { job: async () => { await this.goOn(c); if (unseen) await this.reofferHead(c); } });
      }
    }
  }

  /** A request's card that nobody has to press any more, on the Mac and on the phone. */
  private async closeRequestCard(c: RoomCarrier, requestId: string): Promise<void> {
    const done = openCards(c.agent.scope, this.hub.home, { card: 'request', requestId }).map((x) => claimCard(c.agent.scope, x.id, 'approve', 'grant', this.hub.home, this.hub.now())).filter((x): x is AccessCard => x !== null);
    for (const card of done) await this.closeCopy(card, ROOM_LINES[this.cardLang(card)].byGrant);
    const q = this.requestAt(c, requestId);
    if (c.ab && q?.cardMessageId !== undefined && this.hub.hasRequestCard(requestId)) {
      await this.hub.closeAnswered(c.ab, q.cardMessageId, closedCardHtml((await this.ownerSays(c.agent)).byGrant, cardAbout(`${q.authorLabel} · ${c.title() ?? ''}`))).catch(() => false);
    }
  }

  /** A file into a room; a carrier that takes none sends it to the owner privately (D4 Slack). */
  private async fileTo(c: RoomCarrier, f: { file: UploadFile; photo: boolean }, lang: RoomLang | null, thread?: string): Promise<RoomFileSent> {
    if (c.files) return c.file(f, thread, lang).catch(() => ({ ok: false as const }));
    const sent = await c.agent.sendPrivateFile(f.file, f.photo).catch(() => false);
    if (sent) await c.line(roomSays(lang).fileToOwner(await c.agent.ownerName()), thread);
    return { ok: sent };
  }

  // ── Requests (C5, D6, D7, D9) ──

  /** The person a request is from (a Telegram one from before the field: its author's id). */
  private personOf(q: Pick<RoomRequest, 'personId' | 'authorId'>): string { return q.personId ?? tgPerson(q.authorId); }

  private requestAt(c: RoomCarrier, id: string): RoomRequest | undefined {
    return readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home).requests.find((q) => q.id === id);
  }

  // ── One job of one person in one thread (izin-varsayilan C6, C8, C9) ──

  /** The request whose job this one belongs to: itself, or the one it continues, which must be of the
   *  same person and thread (of the same agent: it is the same record). */
  private rootOf(c: RoomCarrier, req: Pick<RoomRequest, 'id' | 'of' | 'thread' | 'personId' | 'authorId'>): RoomRequest | undefined {
    const root = this.requestAt(c, req.of ?? req.id);
    if (!root?.job || root.own) return undefined;
    return root.thread === req.thread && this.personOf(root) === this.personOf(req) ? root : undefined;
  }

  /** What its job opens for the words of a request that continues one; null: nothing. */
  private opensFor(c: RoomCarrier, req: RoomRequest, p: PersonNow): MessageDomain[] | null {
    return req.of ? jobOpens(this.rootOf(c, req), p, 'message', this.hub.now()) : null;
  }

  /** Does the yes of a request still stand, its job read now? */
  private stands(c: RoomCarrier, req: RoomRequest, p: PersonNow): boolean {
    return yesStands(req, p, this.opensFor(c, req, p));
  }

  /** What an answer of a job with his yes may carry, read when it is asked; undefined: the job never had
   *  one (or it is no job), and his grants and the request's own press decide as before. Once it is over it
   *  opens nothing, and the request's own press does not come back. */
  private answerOpens(c: RoomCarrier, req: RoomRequest): (() => MessageDomain[] | null) | undefined {
    if (!this.rootOf(c, req)?.job?.yes) return undefined;
    return () => jobOpens(this.rootOf(c, req), this.personAt(c.agent.scope, this.personOf(req)), 'answer', this.hub.now());
  }

  private draftOpens(c: RoomCarrier, card: AccessCard): (() => MessageDomain[] | null) | undefined {
    const req = card.requestId ? this.requestAt(c, card.requestId) : undefined;
    return req ? this.answerOpens(c, req) : undefined;
  }

  /** What continues a job never reaches the agent before the job itself did; one he pressed does. */
  private beforeItsJob(c: RoomCarrier, req: RoomRequest): boolean {
    const root = req.of && req.yes?.basis !== 'press' ? this.rootOf(c, req) : undefined;
    return !!root && (root.status === 'open' || root.status === 'held');
  }

  /** The last moment of a request: of its job, when it has one. */
  private lastAt(c: RoomCarrier, req: RoomRequest): number {
    return Math.max(req.at, this.rootOf(c, req)?.job?.touched ?? 0);
  }

  private expired(c: RoomCarrier, req: RoomRequest): boolean {
    return this.hub.now() - this.lastAt(c, req) > FOLLOW_UP_KEEP_MS;
  }

  /** THE writer of a job's yes (C9): his press on a card that said so, with what that card named. */
  private openJob(c: RoomCarrier, req: RoomRequest, check: Check): void {
    const root = this.rootOf(c, req);
    if (!root) return;
    const p = this.personAt(c.agent.scope, this.personOf(req));
    this.patchRequest(c, root.id, (q) => {
      const job = withJobYes(q as JobRoot, check, p, this.hub.now());
      // Its words went when it ended: the ones he said yes to now are the job's.
      if (job) q.job = { ...job, asked: job.asked || cutText(req.words) };
    });
    // What else of it waits (another draft, words behind this card) goes on too, each checked again.
    this.recheckPerson(c.agent.scope, this.personOf(req));
  }

  /** Something was written in a job: its clock, and what the agent last answered in it. */
  private touchJob(c: RoomCarrier, req: RoomRequest, answer?: string): void {
    const root = this.rootOf(c, req);
    if (root) this.patchRequest(c, root.id, (q) => { if (q.job) q.job = { ...q.job, touched: this.hub.now(), ...(answer?.trim() ? { last: cutText(answer.trim()) } : {}) }; });
  }

  /** His Decline of one request: what continues a waiting job goes with it; a continuation ends its job. */
  private endedBy(c: RoomCarrier, req: RoomRequest): void {
    const root = req.of ? this.rootOf(c, req) : undefined;
    if (root) this.patchRequest(c, root.id, endJob(this.hub.now()));
    if (req.job) this.closeWaiting(c, req.id);
  }

  /** The requests that continue a job which never went close with it, their words not kept. */
  private closeWaiting(c: RoomCarrier, rootId: string): void {
    for (const q of readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home).requests) {
      if (q.of === rootId && (q.status === 'open' || q.status === 'held')) this.closeRequest(c, q.id);
    }
  }

  /** "Stop answering" and "Forget": every job of this person is over, its words not kept (C6). */
  endJobs(scope: string, personId: string): void {
    for (const c of [...this.registry.all()]) {
      if (c.agent.scope !== scope) continue;
      const record = readRoom(scope, c.agent.target, c.key, this.hub.home);
      const theirs = record.requests.filter((q) => q.job && this.personOf(q) === personId);
      if (!theirs.length) continue;
      theirs.forEach(endJob(this.hub.now()));
      writeRoom(scope, c.agent.target, record, this.hub.home);
    }
  }

  /** The words of a job nobody wrote in for three days are not kept. */
  private forgetOldJobs(c: RoomCarrier): void {
    const record = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home);
    const old = record.requests.filter((q) => q.job && (q.job.asked || q.job.last) && this.hub.now() - q.job.touched > JOB_KEEP_MS);
    if (!old.length) return;
    old.forEach(dropJobWords);
    writeRoom(c.agent.scope, c.agent.target, record, this.hub.home);
  }

  /** The delivered requests of one job that one answer settles: it and those asked before it. */
  settledBy(requestId: string): string[] {
    const found = this.registry.findRequest(requestId, this.hub.home);
    const root = found ? this.rootOf(found.carrier, found.req) : undefined;
    if (!found || !root) return [requestId];
    const all = readRoom(found.carrier.agent.scope, found.carrier.agent.target, found.carrier.key, this.hub.home).requests;
    const upTo = all.findIndex((q) => q.id === requestId);
    return all.slice(0, upTo + 1).filter((q) => q.id === root.id || q.of === root.id).map((q) => q.id);
  }

  /** One request changed in place, on the record as it is now. False when it is gone. */
  private patchRequest(c: RoomCarrier, id: string, patch: (q: RoomRequest) => void): boolean {
    const record = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home);
    const q = record.requests.find((x) => x.id === id);
    if (!q) return false;
    patch(q);
    writeRoom(c.agent.scope, c.agent.target, record, this.hub.home);
    return true;
  }

  /** A request that goes nowhere any more: closed, its words not kept. */
  private closeRequest(c: RoomCarrier, id: string): void {
    this.patchRequest(c, id, (q) => { q.status = 'refused'; q.words = ''; delete q.context; delete q.ownWords; delete q.yes; delete q.job; });
  }

  /** What his typed lines say yes with: the ids a `line` yes rests on. */
  private lineYes(p: PersonNow): Yes | undefined {
    const lines = p.lines.filter((l) => l.kind === 'grant').map((l) => l.id);
    return lines.length ? { basis: 'line', at: this.hub.now(), lines } : undefined;
  }

  /**
   * A request to do something reaches the Super. The owner's own goes at once; a person's goes at
   * once too when the owner already said yes (rule 2juqp6yltw, izin-genis C5): he just pressed a card
   * that showed these words, the person's grants cover everything they name, or a line he typed
   * covers this question. Only then no card: anything else gets the Onayla card, whose "Hep yap"
   * grants for good what would have stopped it.
   */
  private async newRequest(c: RoomCarrier, batch: RoomLine[], summary: string, arrivedAt?: number, grant?: RequestGrant, unanswered = false): Promise<void> {
    const ab = c.agent;
    const last = batch[batch.length - 1];
    const thread = last.thread;
    const lang = batchLang(batch);
    const sup = ab.superRef();
    if (!sup) { await c.line(roomSays(lang).cannotAnswer, thread); return; }
    const owner = await ab.ownerName();
    // The owner's own words (every line of the batch from his bound carrier account, by id): his
    // message IS the approval. No card, no "özelden sordum": the turn goes to his Super now, never
    // behind a member's request waiting on him. A member's line in the batch keeps the card.
    const own = batch.every((l) => c.isOwner(l.personId ?? tgPerson(l.authorId)));
    // A member's words as the owner's card shows them (the turn Onayla sends is the text he read). His
    // own go to his Super as written, as in his private chat: no card shows them.
    const words = own ? batchWords(batch) : asShown(batchWords(batch));
    // His standing yes, read now (a card answered a moment ago has already written it).
    const personId = last.personId ?? tgPerson(last.authorId);
    const press = grant?.press?.unseen ? undefined : grant?.press;
    let asker = !own && grant ? await this.personNow(c, personId) : null;
    const root = grant?.of && !own ? this.rootOf(c, { id: grant.of, of: grant.of, thread, personId, authorId: last.authorId }) : undefined;
    // What the job it continues opens for these words, by his press or his standing permission.
    const inJob = (check: Check, p: PersonNow): boolean => {
      const opens = root ? jobOpens(this.requestAt(c, root.id), p, 'message', this.hub.now()) : null;
      return !!opens && covers(check, p, opens, true);
    };
    // A check stands only for the typed lines it read. The room agent worked since: one of them
    // removed, or a "never" written meanwhile, and the words are judged once more.
    if (asker && grant && !press && (grant.line || covers(grant.check, asker) || inJob(grant.check, asker)) && grant.check.of !== checkOf(words, asker.lines)) {
      const s = await this.scopeOf(last.author, asker, words);
      const now = this.personAt(ab.scope, personId);
      if (now.status === 'silent' || now.since === null) return;
      const same = typedLines(asker) === typedLines(now);
      grant = { check: same ? s.check : failedCheck(), line: same && s.kind === 'info' && s.verdict === 'inside' };
      asker = now;
    }
    const record = readRoom(ab.scope, ab.target, c.key, this.hub.home);
    const its = root && record.requests.find((q) => q.id === root.id);
    // The job itself has not reached the agent yet: what continues it waits for that, whoever let it go.
    const early = !!its && !press && (its.status === 'open' || its.status === 'held');
    const at = this.hub.now();
    const yes: Yes | undefined = !asker || !grant || asker.status !== 'allowed' || (early && !its.yes) ? undefined
      : press ? { basis: 'press', at }
        : covers(grant.check, asker) ? { basis: 'grant', at }
          : (grant.line ? this.lineYes(asker) : undefined) ?? (inJob(grant.check, asker) ? { basis: 'job', at } : undefined);
    // D9: a member's request waits behind every one not yet answered (open or held), in order;
    // one the owner already said yes to waits on nobody.
    const held = !own && !yes && record.requests.some(waitsOnOwner);
    const req: RoomRequest = {
      id: this.mintId(record),
      status: held ? 'held' : 'open',
      superId: sup.id,
      authorId: last.authorId,
      authorLabel: last.author,
      words,
      summary: asShown(summary) || '—',
      at: arrivedAt ?? this.hub.now(),
      lang: lang ?? 'en',
    };
    if (own) req.own = true;
    // His own typed or said words only (never a quote, a forward or a shared message): his word.
    const ownWords = own ? batch.map((l) => l.own?.trim() ?? '').filter(Boolean).join('\n\n') : '';
    if (ownWords) req.ownWords = ownWords;
    if (last.personId) req.personId = last.personId;
    if (thread) req.thread = thread;
    if (last.msgId) req.msgId = last.msgId;
    if (unanswered) req.unanswered = true;
    if (last.context) req.context = last.context;
    // The files the batch's messages carried, by id: what `super room file` may fetch for it.
    const files = batch.flatMap((l) => l.files ?? []);
    if (files.length) req.files = files;
    // It continues a job, or starts one of its own: Slack threads only, never the owner's own (C6).
    if (its?.job) { req.of = its.id; its.job.touched = at; } else if (!own && c.kind === 'slack' && thread) req.job = { asked: cutText(words), touched: at };
    if (!own) {
      req.check = grant?.check ?? failedCheck();
      // His standing yes: written only here, by the test above, never by a judge or a room agent.
      if (yes) req.yes = yes;
      if (yes?.basis === 'press' && press?.once.length) req.once = press.once;
      // What the card's "Hep yap" would grant.
      const grants = yes || !asker ? [] : this.listsFor(c, personId, req.check, asker).grants;
      if (grants.length) req.grants = grants;
    }
    // An own request left open by a restart mid-delivery has nobody to close it: it goes too.
    // An answered request stays FOLLOW_UP_KEEP_MS (its words are already gone): a later result of
    // the same job ("I'll tell you when it is done") still lands in its thread.
    const keepFrom = at - FOLLOW_UP_KEEP_MS;
    for (const q of record.requests) if (q.job && q.job.touched < keepFrom) dropJobWords(q);
    const lastOf = (q: RoomRequest): number => Math.max(q.at, (q.of ? record.requests.find((x) => x.id === q.of) : q)?.job?.touched ?? 0);
    record.requests = [...record.requests.filter((q) => (q.status !== 'done' || lastOf(q) >= keepFrom) && q.status !== 'refused' && !(q.own && q.status === 'open' && !this.inFlight.has(q.id))), req];
    writeRoom(ab.scope, ab.target, record, this.hub.home);
    if (own) {
      // In flight from here: no re-offer sends a card for it while it is delivered.
      this.inFlight.add(req.id);
      const turn = ab.enqueue(() => this.deliverOwn(c, req.id, c.title() ?? '', owner))
        .finally(() => this.inFlight.delete(req.id));
      // Files that were still on their way follow as a later turn of this same request.
      if (last.late) void Promise.all([last.late, turn]).then(([files]) => ab.enqueue(() => this.deliverLate(c, req.id, files, !!ownWords))).catch(() => undefined);
      return;
    }
    if (yes && press?.job) this.openJob(c, req, req.check ?? failedCheck());
    // No card: the room hears it started, the owner only hears what started and why. What waits for its
    // job goes when that reached the agent (`delivered`).
    if (yes) { if (!early) this.start(c, req.id); return; }
    if (held) {
      await c.line(unanswered ? roomSays(lang).passedOn(owner, !!thread) : roomSays(lang).heldBehind, thread);
      // The one ahead may have lost its card (a restart, a failed send): it is offered again.
      await this.reofferHead(c);
      return;
    }
    const r = await this.offer(c, req);
    if (r === 'sent') await c.line(unanswered ? roomSays(lang).passedOn(owner, !!thread) : roomSays(lang).askedOwner(owner), thread);
    else if (r === 'failed') await c.line(roomSays(lang).notDelivered, thread);
  }

  /**
   * The ONE door to a request card (first asked, moved up, offered again): a request his yes or his
   * grants cover by now goes to its Super with no card ('going'); else its card, only when what he
   * reads is what the Super would get (`consentable`), otherwise it is refused at once, the room told
   * why, and the next waiting one moves up. A person silenced or deleted meanwhile is asked about no
   * more. A request already offered (a live card, its card being sent, its turn being delivered) is
   * never offered twice: 'already'. 'failed' = the send failed; it stays open and `reofferHead`
   * offers it again with the room's next request.
   */
  private async offer(c: RoomCarrier, req: Pick<RoomRequest, 'id'>): Promise<'sent' | 'already' | 'refused' | 'failed' | 'going'> {
    if (this.offered(c, req.id)) return 'already';
    this.inFlight.add(req.id);
    let going = false;
    try {
      going = await this.allowed(c, req.id);
      if (going) return 'going';
      const cur = this.requestAt(c, req.id);
      if (!cur || cur.status !== 'open') return 'already';
      const p = this.personAt(c.agent.scope, this.personOf(cur));
      const gone = p.status === 'silent' || p.since === null;
      if (gone || !consentable(cur, c.title() ?? '')) {
        const lang = keptLang(cur);
        this.closeRequest(c, req.id);
        if (!gone) await c.line(roomSays(lang).unshowable, cur.thread);
        await this.promoteHeld(c);
        return 'refused';
      }
      await this.sendCard(c, cur);
      return 'sent';
    } catch { return 'failed'; } finally {
      this.inFlight.delete(req.id);
      if (going) this.start(c, req.id);
    }
  }

  /** The request has its answer path now: a live card, a card on its way, or a delivery running. */
  private offered(c: RoomCarrier, requestId: string): boolean {
    if (this.inFlight.has(requestId) || this.hub.hasRequestCard(requestId)) return true;
    // A Slack request's card is a cards.ts record of ITS project (Mac, and a Telegram copy when one rides).
    return c.kind === 'slack' && openCards(c.agent.scope, this.hub.home, { card: 'request', requestId }).length > 0;
  }

  /** The open request of a room with no live card (records do not survive a restart) gets one. */
  private async reofferHead(c: RoomCarrier): Promise<void> {
    if (!c.live()) return;
    const head = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home).requests.find((q) => q.status === 'open' && waitsOnOwner(q));
    if (head) await this.offer(c, head);
  }

  private mintId(record: RoomFile): string {
    for (;;) {
      const id = requestIdFrom(randomBytes(10));
      if (!record.requests.some((q) => q.id === id)) return id;
    }
  }

  /** The owner's private card: every stored word, split over messages when long, the buttons on the last. */
  private async sendCard(c: RoomCarrier, req: RoomRequest): Promise<void> {
    if (c.kind === 'slack' || !c.ab) { await this.sendRequestCard(c, req); return; }
    const ab = c.ab;
    const lang = await ownerLangOf(c.agent.superRef());
    const { messages } = roomCard(req, c.title() ?? '', lang);
    for (const m of messages.slice(0, -1)) await this.hub.send(ab, m);
    // THE same buttons as a Slack channel's card (Onayla / Reddet, and "Hep yap" when it can grant).
    const grants = req.grants ?? [];
    const { rows } = requestCardButtons({ grants, lang });
    const recId = await this.hub.sendButtons(ab, messages[messages.length - 1], rows, { kind: 'room-request', requestId: req.id, singleUse: true }, { chatId: c.key, grants });
    const mid = this.hub.buttonMessageId(recId);
    const record = readRoom(ab.scope, ab.target, c.key, this.hub.home);
    const q = record.requests.find((x) => x.id === req.id);
    if (q && mid !== null) { q.cardMessageId = mid; writeRoom(ab.scope, ab.target, record, this.hub.home); }
  }

  /**
   * A Slack room's request card (slack-uye-botlari C2 `request` card): a cards.ts record shown whole
   * on the Mac (Onayla / Reddet) and copied to Telegram through the agent's copy target when one is
   * live. Never a Super queue item. Onayla is honoured only while the request's words and summary
   * still hash to what the card showed.
   */
  private async sendRequestCard(c: RoomCarrier, req: RoomRequest): Promise<void> {
    const scope = c.agent.scope;
    const title = c.title() ?? '';
    const card: AccessCard = {
      id: newCardId(), card: 'request', bot: c.agent.key, target: c.agent.target, room: c.key, roomTitle: title, carrier: c.kind,
      person: req.personId ?? tgPerson(req.authorId), personLabel: req.authorLabel, isNew: false, firstInRoom: false,
      words: [req.words], topic: '', kind: 'change', summary: req.summary, requestId: req.id, wordsHash: requestHash(req),
      check: req.check ?? failedCheck(), grants: req.grants ?? [], refuses: [],
      ...(req.thread ? { thread: req.thread } : {}), ...(this.rootOf(c, req) ? { job: true as const } : {}), at: this.hub.now(),
    };
    putCard(scope, card, this.hub.home);
    await this.sendCopy(c.agent, card);
  }

  /** Onayla / Reddet / Hep yap on a request card, from the Mac (owner key) or its Telegram copy (presser-checked). */
  private async answerRequestCard(scope: string, cardId: string, choice: CardChoice, via: 'telegram' | 'mac', shown?: ShownCard): Promise<CardAnswer> {
    const open = getCard(scope, cardId, this.hub.home);
    if (!open || open.card !== 'request' || open.answered || !open.requestId) return { ok: false, error: 'stale' };
    const his = this.cardLang(open);
    const c = this.registry.find(open.bot, open.room);
    if (!c || !c.live() || this.inFlight.has(open.requestId)) return { ok: false, error: 'stale' };
    const req = this.requestAt(c, open.requestId);
    // G0: Onayla stands only for the words the card showed.
    if (!req || req.status !== 'open' || requestHash(req) !== open.wordsHash) return { ok: false, error: 'stale' };
    const grants = shown?.grants ?? open.grants;
    if (via === 'mac' && choice === 'always' && !sameList(grants, open.grants)) return { ok: false, error: 'stale' };
    if (!cardOffers({ card: 'request', grants: [...grants], refuses: [] }, choice)) return { ok: false, error: 'stale' };
    if (choice === 'always' && !this.grantAll(scope, open, grants)) return { ok: false, error: 'not_saved' };
    const card = claimCard(scope, cardId, choice, via, this.hub.home, this.hub.now(), { grants: [...grants], refuses: [] });
    if (!card) return { ok: false, error: 'stale' };
    const label = choice === 'always' ? alwaysDoLabel(grants, his) : CHOICE_LABELS[his][choice];
    if (choice === 'reject') {
      this.endedBy(c, req);
      this.closeRequest(c, req.id);
      if (via === 'mac') await this.closeCopy(card, `✓ ${label} (Mac)`);
      await c.line(roomSays(keptLang(req)).refused(await c.agent.ownerName()), req.thread);
      await this.promoteHeld(c);
      return { ok: true, label };
    }
    this.answeredHim(scope, card);
    this.approve(c, req.id, shown?.job === true);
    if (choice === 'always') this.recheckPerson(scope, card.person);
    if (via === 'mac') await this.closeCopy(card, `✓ ${label} (Mac)`);
    return { ok: true, label };
  }

  /** G0: his press on the card that showed these words, written only by the two card handlers; it
   *  opens what they name for this one request, or for the whole of its job when the copy he pressed
   *  said so, and the request goes. */
  private approve(c: RoomCarrier, requestId: string, job = false): void {
    this.patchRequest(c, requestId, (q) => {
      q.yes = { basis: 'press', at: this.hub.now(), card: true };
      const once = onceOf(q.check ?? failedCheck());
      if (once.length) q.once = once; else delete q.once;
    });
    const req = job ? this.requestAt(c, requestId) : undefined;
    if (req) this.openJob(c, req, req.check ?? failedCheck());
    this.start(c, requestId);
  }

  /** The next held request of a room becomes open and its card goes (D9). One he said yes to waits
   *  on nobody and holds nobody up. */
  private async promoteHeld(c: RoomCarrier): Promise<void> {
    while (c.live()) {
      const { requests } = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home);
      if (requests.some((q) => q.status === 'open' && waitsOnOwner(q))) return;
      const next = requests.find((q) => q.status === 'held');
      if (!next) return;
      this.patchRequest(c, next.id, (q) => { q.status = 'open'; });
      if (await this.offer(c, next) !== 'going') return;
    }
  }

  /**
   * Onayla / Reddet on a room request's card (G7). Reached only past the hub's presser check (G3):
   * the owner pressed it, in his private chat, on the message the record was bound to. The request
   * is found through the registry (any carrier), never by reading the card's chat id as a Telegram
   * number. A request that is not open, or whose room no longer answers, injects nothing.
   */
  async onButton(ab: ActiveBinding, rec: ButtonRecord & { data?: Obj }, idx: number): Promise<string | null> {
    // The hub has already used the button up: nothing may wait between here and `inFlight.add`, or
    // a re-offer in that gap sends a second card. His language is read after it.
    const stale = async () => ROOM_LINES[await ownerLangOf(this.hub.superOf(ab))].cardStale;
    if (!rec.requestId) return stale();
    const found = this.registry.findRequest(rec.requestId, this.hub.home);
    if (!found || found.carrier.agent.key !== ab.key || !found.carrier.ab) return stale();
    const c = found.carrier;
    if (!c.live()) return stale();
    const id = rec.requestId;
    // The press used the card up: from here until its answer is written (or delivered) it is in
    // flight, so no re-offer can send a second card for it meanwhile.
    if (this.inFlight.has(id)) return stale();
    this.inFlight.add(id);
    try {
      const his = await ownerLangOf(this.hub.superOf(ab));
      const say = ROOM_LINES[his];
      const owner = await this.hub.ownerNameOf(ab);
      const req = this.requestAt(c, id);
      if (!req || req.status !== 'open' || req.yes) return say.cardStale;
      if (idx === 1) {
        this.closeRequest(c, id);
        this.inFlight.delete(id);
        await c.line(roomSays(keptLang(req)).refused(owner), req.thread);
        await this.promoteHeld(c);
        return say.requestRejected;
      }
      // idx 2 is "Hep yap" (only on a card that had something to grant): Onayla, plus what the card
      // showed becomes the person's for good.
      const always = idx !== 2 ? [] : Array.isArray(rec.data?.grants) ? rec.data.grants.filter(isGrantId) : req.grants ?? [];
      if (idx !== 0 && !always.length) return say.cardStale;
      const person = this.personOf(req);
      if (always.length && !this.grantAll(ab.scope, { person, personLabel: req.authorLabel, carrier: c.kind, roomTitle: c.title() ?? '' }, always)) {
        // Not saved: the card stays, with its buttons back.
        const { messages } = roomCard(req, c.title() ?? '', his);
        await this.hub.editButtons(ab, rec.messageId, messages[messages.length - 1], requestCardButtons({ grants: always, lang: his }).rows, { kind: 'room-request', requestId: id, singleUse: true }, { chatId: c.key, grants: always }).catch(() => false);
        await this.hub.reply(ab, say.notSaved).catch(() => undefined);
        return null;
      }
      this.inFlight.delete(id);
      this.approve(c, id);
      if (always.length) this.recheckPerson(ab.scope, person);
      return always.length ? say.requestAlways(alwaysDoLabel(always, his)) : say.requestApproved;
    } finally {
      // A request on its way holds the mark itself (`start`).
      if (!this.going.has(id)) this.inFlight.delete(id);
    }
  }

  /**
   * May this person's request go to its Super now (izin-genis C5, C6)? Everything is read fresh: his
   * yes still stands (`yesStands`), or his grants cover what the check found. That check counts only
   * for these very words and the lines he has typed by now; when either moved, the judge reads them
   * once more and THAT decides. A yes is written with what it rests on.
   */
  private async allowed(c: RoomCarrier, id: string): Promise<boolean> {
    const scope = c.agent.scope;
    const req = this.requestAt(c, id);
    if (!req || req.own || (req.status !== 'open' && req.status !== 'held')) return false;
    const person = this.personOf(req);
    const p = await this.personNow(c, person);
    if (this.beforeItsJob(c, req)) return false;
    const inJob = (check: Check, now: PersonNow): boolean => {
      const opens = this.opensFor(c, req, now);
      return !!opens && covers(check, now, opens, true);
    };
    const give = (yes: Yes): boolean => this.patchRequest(c, id, (q) => { q.yes = yes; q.status = 'open'; });
    if (this.stands(c, req, p)) return req.status === 'open' ? true : give(req.yes!);
    if (p.status !== 'allowed' || p.since === null || req.yes?.basis === 'press') return false;
    const check = req.check ?? failedCheck();
    const line = req.yes?.basis === 'line';
    if (!covers(check, p) && !line && !inJob(check, p)) return false;
    if (check.of === checkOf(req.words, p.lines)) {
      if (covers(check, p)) return give({ basis: 'grant', at: this.hub.now() });
      if (inJob(check, p)) return give({ basis: 'job', at: this.hub.now() });
    }
    const s = await this.scopeOf(req.authorLabel, p, req.words);
    const now = this.personAt(scope, person);
    const cur = this.requestAt(c, id);
    if (!cur || (cur.status !== 'open' && cur.status !== 'held')) return false;
    if (typedLines(p) !== typedLines(now)) return false;
    this.patchRequest(c, id, (q) => { q.check = s.check; const { grants } = this.listsFor(c, person, s.check, now); if (grants.length) q.grants = grants; else delete q.grants; });
    if (covers(s.check, now)) return give({ basis: 'grant', at: this.hub.now() });
    if (inJob(s.check, now)) return give({ basis: 'job', at: this.hub.now() });
    const again = line && now.status === 'allowed' && s.kind === 'info' && s.verdict === 'inside' ? this.lineYes(now) : undefined;
    return again ? give(again) : false;
  }

  /** Requests on their way to a Super (their `inFlight` mark is the delivery's own). */
  private going = new Set<string>();

  /** A person's request he said yes to goes to its Super, off the agent's own line: the owner's
   *  messages never wait behind it (izin-genis C7). */
  private start(c: RoomCarrier, id: string): void {
    if (this.going.has(id)) return;
    this.going.add(id);
    this.inFlight.add(id);
    // Once: after it, the same request may be on its way again under a mark of its own.
    let over = false;
    const done = () => { if (over) return; over = true; this.going.delete(id); this.inFlight.delete(id); };
    void this.deliverPerson(c, id, done).catch(() => undefined).finally(done);
  }

  /**
   * A person's request into its Super: asked again right before each try whether it may still go; a
   * closed Super is woken without a window and tried again every {@link RETRY_EVERY_MS} for
   * {@link RETRY_FOR_MS}. It never becomes a second card. At the end the person is told to write
   * again, the request is closed (it is never delivered later beside the new one) and the owner
   * hears it once.
   */
  private async deliverPerson(c: RoomCarrier, id: string, done: () => void): Promise<void> {
    const ab = c.agent;
    const retry = this.deps.retry ?? { everyMs: RETRY_EVERY_MS, forMs: RETRY_FOR_MS };
    const until = Date.now() + retry.forMs;
    for (;;) {
      // Not connected right now is a try that failed; the words wait.
      if (!c.live()) {
        if (Date.now() + retry.everyMs > until) return;
        await new Promise<void>((resolve) => { setTimeout(resolve, retry.everyMs).unref?.(); });
        continue;
      }
      if (!await this.allowed(c, id)) { done(); await this.withdrawn(c, id); return; }
      const req = this.requestAt(c, id);
      if (!req?.yes) return;
      const title = c.title() ?? '';
      const owner = await ab.ownerName();
      const lang = keptLang(req);
      // Consent matches display, for a card he pressed; nothing else had to show these words.
      if (req.yes.card && !consentable(req, title)) {
        this.closeRequest(c, id);
        done();
        await c.line(roomSays(lang).unshowable, req.thread);
        await this.promoteHeld(c);
        return;
      }
      const session = await ab.session();
      const p = this.personAt(ab.scope, this.personOf(req));
      const root = this.rootOf(c, req);
      // What this answer may carry beside the person's lines: the job's, else the request's own press.
      const opens = this.answerOpens(c, req)?.()?.filter((d) => !reaches(p, d));
      const once = opens ? [...opens.filter(isDomainId).map((d) => domainNames([d], 'tr')), ...(opens.includes('other') ? ['bunlara girmeyen iş konuları'] : [])].join(' + ')
        : domainNames((req.once ?? []).map((d): GrantId => (d === 'other' ? 'all' : d as GrantId)), 'tr');
      const text = approvedTurnText({
        group: title, author: req.authorLabel, owner, requestId: req.id, words: req.words, summary: req.summary,
        lines: writerLines(p), pressed: req.yes.basis === 'press',
        ...(once ? { once } : {}), ...(opens ? { job: true } : {}), ...(req.of && root ? { continues: root.id } : {}),
        ...(c.kind === 'slack' ? { slack: true, channel: String(c.key).slice('slack-'.length) } : {}),
        ...(req.context ? { context: req.context } : {}), ...(req.files?.length ? { files: req.files } : {}),
      });
      const still = (): boolean => {
        const q = this.requestAt(c, id);
        return !!q && q.status === 'open' && c.live() && this.stands(c, q, this.personAt(ab.scope, this.personOf(q)));
      };
      const ok = session ? await ab.deliver(session, text, req.id, null, undefined, { still }) : false;
      if (ok) { await this.delivered(c, req, owner, done); return; }
      // Silenced or taken back while the Super woke: nothing is said by the old yes either.
      if (!req.started && still()) await this.sayStarted(c, req, owner);
      if (Date.now() + retry.everyMs > until) break;
      await new Promise<void>((resolve) => { setTimeout(resolve, retry.everyMs).unref?.(); });
    }
    const req = this.requestAt(c, id);
    if (!req || req.status !== 'open' || !c.live()) return;
    this.closeRequest(c, id);
    this.closeWaiting(c, id);
    done();
    await c.line(roomSays(keptLang(req)).notReached, req.thread);
    await ab.notice('warn', (await this.ownerSays(ab)).requestLost(oneLine(req.authorLabel), oneLine(c.title() ?? '')), 'lost').catch(() => undefined);
    await this.promoteHeld(c);
  }

  /** The Super has it: the room keeps the words only for the answer's own check. */
  private async delivered(c: RoomCarrier, req: RoomRequest, owner: string, done: () => void): Promise<void> {
    const ab = c.agent;
    this.patchRequest(c, req.id, (q) => { q.status = 'approved'; delete q.context; });
    // A person's request is owed an answer in the room until a `room say` goes through: the Super is
    // reminded by its own owed turns, never the room by this server.
    const sup = ab.superRef();
    const title = c.title() ?? '';
    if (sup) await superRoomAsked(sup.root, sup.id, { request: req.id, room: title, gist: `${oneLine(title)} · ${oneLine(req.authorLabel)}: ${oneLine(req.summary === '—' ? req.words : req.summary, 200)}` });
    if (!req.started) await this.sayStarted(c, req, owner);
    // No card went for it: he hears once what started and why; what continues a job is no news.
    if (req.yes && req.yes.basis !== 'press' && !req.of) {
      const his = await ownerLangOf(ab.superRef());
      await ab.notice('info', ROOM_LINES[his].grantedRequest(oneLine(req.authorLabel), oneLine(title), this.whyAllowed(c, req, his), req.summary === '—' ? oneLine(req.words, 200) : req.summary), 'quiet').catch(() => undefined);
    }
    done();
    // What was written about this job meanwhile goes after it, whoever else waits.
    if (req.job) await this.goOn(c, this.personOf(req));
    // The next waiting request is asked now (D9), never left behind a later one.
    await this.promoteHeld(c);
  }

  /** What let a request go with no card, by name: his own line, or the grants that cover it. */
  private whyAllowed(c: RoomCarrier, req: RoomRequest, lang: RoomLang): string {
    const p = this.personAt(c.agent.scope, this.personOf(req));
    if (req.yes?.basis === 'line') return p.lines.filter((l) => req.yes?.lines?.includes(l.id)).map((l) => `«${oneLine(l.text, 80)}»`).join(', ');
    const ids: GrantId[] = p.domains.all?.state === 'grant' ? ['all'] : (req.check?.named ?? []).flatMap((d): GrantId[] => (isGrantId(d) ? [d] : []));
    return ids.map((d) => `${domainNames([d], lang)}${p.domains[d]?.from === 'team' ? (lang === 'tr' ? ' (Slack ekibi)' : ' (Slack team)') : ''}`).join(' + ');
  }

  /** Once per request, the sign placed when the message arrived says it started (`received`). His press on a card is said (the asker waited for it); a question the room agent
   *  could not answer hears that it was passed on. What continues a job gets the reaction alone, never
   *  a line, also when the reaction fails (izin-varsayilan C10). */
  private async sayStarted(c: RoomCarrier, req: RoomRequest, owner: string): Promise<void> {
    this.patchRequest(c, req.id, (q) => { q.started = true; });
    const lang = keptLang(req);
    if (req.of) { if (req.msgId && !await (this.signs.get(`${this.keyOf(c)}:${req.msgId}`) ?? false)) await c.react(req.msgId).catch(() => false); return; }
    if (req.yes?.card) await c.line(roomSays(lang).approved(owner), req.thread);
    else if (req.unanswered) await c.line(roomSays(lang).passedOn(owner, !!req.thread), req.thread);
    else if (req.msgId) await this.received(c, req);
    else await c.line(roomSays(lang).started, req.thread);
  }

  /** His yes no longer stands: a person silenced or deleted gets nothing and nobody is asked; a
   *  permission taken back makes it his to decide again. */
  private async withdrawn(c: RoomCarrier, id: string): Promise<void> {
    const req = this.requestAt(c, id);
    if (!req || req.own || (req.status !== 'open' && req.status !== 'held')) return;
    const p = this.personAt(c.agent.scope, this.personOf(req));
    if (p.status === 'silent' || p.since === null) { this.closeRequest(c, id); await this.promoteHeld(c); return; }
    const others = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home).requests.some((q) => q.id !== id && waitsOnOwner(q));
    this.patchRequest(c, id, (q) => { delete q.yes; delete q.once; q.status = others ? 'held' : 'open'; });
    if (others) { await this.reofferHead(c); return; }
    if (await this.offer(c, req) === 'sent') await c.line(roomSays(keptLang(req)).askedOwner(await c.agent.ownerName()), req.thread);
  }

  /** The owner's own request into his Super: his message IS the approval. */
  private async deliverOwn(c: RoomCarrier, requestId: string, title: string, owner: string): Promise<void> {
    const ab = c.agent;
    const req = this.requestAt(c, requestId);
    if (!req || !req.own || req.status !== 'open' || !c.live()) return;
    const lang = keptLang(req);
    const session = await ab.session();
    const text = approvedTurnText({
      group: title, author: req.authorLabel, owner, requestId: req.id, words: req.words, summary: req.summary, own: true,
      ...(c.kind === 'slack' ? { slack: true, channel: String(c.key).slice('slack-'.length) } : {}), ...(req.context ? { context: req.context } : {}),
    });
    // It waits for a closed Super as his private message does (on `ab.chain`, the one caller allowed
    // to hold). His own words go with it: they count as his word in that chat.
    const ok = session ? await ab.deliver(session, text, req.id, { arrivedAt: req.at }, req.ownWords) : false;
    const now = readRoom(ab.scope, ab.target, c.key, this.hub.home);
    const cur = now.requests.find((q) => q.id === requestId);
    if (!cur || cur.status !== 'open') return;
    if (!ok) {
      // It never becomes a card for him: it is dropped, and he writes again.
      this.closeRequest(c, requestId);
      await c.line(roomSays(lang).ownNotDelivered, cur.thread);
      return;
    }
    cur.status = 'approved';
    // His words are in his Super's turn now; the room keeps no copy of them.
    cur.words = ''; delete cur.context; delete cur.ownWords;
    // His first own message in this group: the group hears ONCE that his answers here are public
    // to it (a notice, never a lock: his tools and MCP stay open). Marked before it is said.
    const notice = now.ownNoticed !== true;
    if (notice) now.ownNoticed = true;
    writeRoom(ab.scope, ab.target, now, this.hub.home);
    // The sign placed when the message arrived says it started (`received`; once per message).
    if (cur.msgId) await this.received(c, cur);
    else await c.line(roomSays(lang).started, cur.thread);
    if (notice) await c.line(roomSays(lang).ownVisible, cur.thread);
    this.inFlight.delete(requestId);
    // Answered: the next waiting request is asked now (D9), never left behind a later one.
    await this.promoteHeld(c);
  }

  /** Files of an own request that came after its turn went: a second turn of the same request, data
   *  only (none of it counts as his words). Skipped when the first turn never reached the Super. */
  private async deliverLate(c: RoomCarrier, requestId: string, files: string, wrote: boolean): Promise<void> {
    const ab = c.agent;
    const req = readRoom(ab.scope, ab.target, c.key, this.hub.home).requests.find((q) => q.id === requestId);
    if (!req || (req.status !== 'approved' && req.status !== 'done') || !files.trim() || !c.live()) return;
    const session = await ab.session();
    const text = lateFilesTurnText({ group: c.title() ?? '', author: req.authorLabel, requestId, files, slack: c.kind === 'slack' });
    const ok = session ? await ab.deliver(session, text, requestId, { arrivedAt: this.hub.now() }, wrote ? '' : undefined) : false;
    if (!ok) await c.line(roomSays(req.lang).ownNotDelivered, req.thread);
  }

  /** The request a Super names, when it is that Super's own and its room still answers. */
  private requestOf(caller: { root: string; superId: SuperId }, requestId: string): { ok: true; c: RoomCarrier; req: RoomRequest } | { ok: false; status: number; error: string; message: string } {
    const unknown = { ok: false as const, status: 404, error: 'unknown_request', message: 'no such group request' };
    if (!ROOM_REQUEST_ID_RE.test(requestId)) return unknown;
    const found = this.registry.findRequest(requestId, this.hub.home);
    if (!found) return unknown;
    const { carrier: c, req } = found;
    const sup = c.agent.superRef();
    if (!sup || resolve(sup.root) !== resolve(caller.root) || !c.agent.usable()) return unknown;
    if (req.superId !== caller.superId) return { ok: false, status: 403, error: 'not_your_request', message: 'this group request went to another Super' };
    return { ok: true, c, req };
  }

  /** Can `say` still write to this request, for the Super that owes its channel a result? The same
   *  checks as `say`, read only. A room that is only not connected right now is `wait`. */
  requestState(root: string, superId: SuperId, requestId: string): RoomRequestState {
    const found = this.registry.findRequest(requestId, this.hub.home);
    if (!found) return roomRecordHolds(scopeOfContextRoot(root), memberOfSuperId(superId) ?? 'super', requestId, this.hub.home) ? 'wait' : 'gone';
    const { carrier: c, req } = found;
    if (req.superId !== superId || req.status === 'refused') return 'gone';
    if (this.expired(c, req) || c.title() === null) return 'gone';
    // Silenced since: nobody is reminded to write to that person.
    if (!req.own && req.personId && personOf(c.agent.scope, req.personId, this.hub.home).person?.status === 'silent') return 'gone';
    // `open` / `held`: its turn is being delivered this moment, or it waits on his press.
    return (req.status === 'approved' || req.status === 'done') && c.live() && this.requestOf({ root, superId }, requestId).ok ? 'open' : 'wait';
  }

  /**
   * `super room file <requestId> <fileId>`: a file of the request's room onto the Mac, by its id,
   * with the agent's own connection (its token never leaves the server). Held to the request as
   * `say` is: this Super's own, approved, at most 3 days old, its room live; which file it may be
   * is the carrier's check (`fetchFile`).
   */
  async fetchFile(caller: { root: string; superId: SuperId }, requestId: string, fileId: string): Promise<{ ok: true; name: string; path: string; heard?: string } | { ok: false; status: number; error: string; message: string }> {
    const r = this.requestOf(caller, requestId);
    if (!r.ok) return r;
    const { c, req } = r;
    if (req.status !== 'approved' && req.status !== 'done') return { ok: false, status: 409, error: 'not_approved', message: 'the owner has not approved this request' };
    if (this.expired(c, req)) return { ok: false, status: 404, error: 'unknown_request', message: 'no such group request (older than 3 days)' };
    if (!c.live()) return { ok: false, status: 410, error: 'group_gone', message: 'that group is no longer connected' };
    if (!c.fetchFile) return { ok: false, status: 400, error: 'not_slack', message: 'only a Slack request has files to fetch: a Telegram file arrives with its message, its path is in the turn' };
    const got = await c.fetchFile(fileId, { own: req.own === true, ...(req.thread ? { thread: req.thread } : {}), known: (req.files ?? []).map((f) => f.id), lang: keptLang(req) });
    return got.ok ? got : { ok: false, status: got.error === 'not_in_room' ? 403 : 502, error: got.error, message: got.message };
  }

  /**
   * `super room say <requestId> "<text>"` (G8): the approved request's own Super posts its result to
   * the request's room, once. Refused for any other Super, a request not approved (open, held,
   * refused) or already said (done), and a room no longer answering. Echoed to the owner privately.
   * G1b: a non-owner's result, its files with it, passes the one check of an answer
   * (`judgeAnswer`); what does not pass opens a draft card instead (`pendingReview`).
   */
  async say(caller: { root: string; superId: SuperId }, requestId: string, text: string, filePaths: readonly string[] = []): Promise<RoomSayResult> {
    const clean = stripHidden(text).trim();
    if (!clean && !filePaths.length) return { ok: false, status: 400, error: 'invalid_args', message: 'write what the group should read' };
    const found = this.requestOf(caller, requestId);
    if (!found.ok) return found;
    const { c, req } = found;
    const ab = c.agent;
    const title = c.title() ?? '';
    // Being posted right now by another say: the second waits for nothing, it is refused.
    if (this.saying.has(requestId)) return { ok: false, status: 409, error: 'already_said', message: 'a result of this request is being posted right now' };
    // A request already answered takes a FOLLOW-UP ("I'll tell you when it is done", then the
    // result): the same thread, the same checks, the owner's copy again.
    const followUp = req.status === 'done';
    if (!followUp && req.status !== 'approved') return { ok: false, status: 409, error: 'not_approved', message: 'the owner has not approved this request' };
    if (followUp && this.expired(c, req)) return { ok: false, status: 404, error: 'unknown_request', message: 'no such group request (older than 3 days)' };
    // A member's result still waiting on the owner's draft card: no follow-up gets around it.
    if (followUp && !req.own && openCards(ab.scope, this.hub.home, { card: 'draft', requestId }).length > 0) {
      return { ok: false, status: 409, error: 'already_said', message: 'its result waits on the owner\'s draft card' };
    }
    if (!c.live()) return { ok: false, status: 410, error: 'group_gone', message: 'that group is no longer connected' };
    const said = await this.readyToSay(ab.root() ?? caller.root, clean, filePaths);
    if (!said.ok) return said;
    const { say, spoken, files } = said;
    // The same say again (a retried command whose first run landed or opened a draft): refused
    // BEFORE the egress judge, so a retry never posts twice nor opens a second draft card.
    const sayHash = said.hash;
    if (followUp && req.saidHash === sayHash) return { ok: false, status: 409, error: 'already_said', message: 'this exact result is already in the group' };
    // G1b: his yes was to the request; its answer goes when the person's grants, or what his press
    // opened for this one request, cover it. The bytes read above are the ones judged and sent (SG5).
    if (!req.own) {
      this.saying.add(requestId);
      try {
        const personId = this.personOf(req);
        const press: Pressed | undefined = req.yes?.basis === 'press' && this.stands(c, req, this.personAt(ab.scope, personId)) ? { once: req.once ?? [] } : undefined;
        const opens = this.answerOpens(c, req);
        const v = await this.judgeAnswer(c, { personId, label: req.authorLabel, words: req.words, say, spoken, files: files.files.map((f) => ({ name: f.file.name, data: f.file.data })), once: press?.once, ...(opens ? { opens } : {}) });
        if (v.to === 'gone') return { ok: false, status: 409, error: 'not_allowed', message: 'the owner no longer allows answers to this person: nothing was sent, write nothing more to them' };
        if (v.to === 'card') {
          await this.openDraft(c, {
            personId, label: req.authorLabel, words: [req.words], draft: say, why: v.why, check: v.check, lang: keptLang(req), requestId,
            files: files.files.map((f) => f.path), voice: spoken, ...(press && !opens ? { press } : {}), ...(req.thread ? { thread: req.thread } : {}),
          });
          this.patchRequest(c, requestId, (q) => { q.status = 'done'; q.words = ''; delete q.context; q.saidHash = sayHash; });
          return { ok: true, group: title, pendingReview: true };
        }
      } finally { this.saying.delete(requestId); }
    }
    this.saying.add(requestId);
    // What the room took, part by part: the owner's copy names only these, and a part it did
    // not take keeps the request open for a say of just that part.
    const landed: string[] = [];
    const notSent: string[] = [];
    const why: Record<string, string> = {};
    // Parts an earlier say of this request already put in the room: never posted twice (a retry
    // after a refused file sends only that file).
    const before = new Set(followUp ? [] : req.said ?? []);
    const skipped: string[] = [];
    const sent: string[] = [];
    let voiceAsText: string | undefined;
    try {
      if (say) {
        if (before.has('text')) skipped.push('text');
        else if (await this.sendLong(c, say, req.thread)) { landed.push(say); sent.push('text'); }
        else { notSent.push('text'); why.text = `${carrierName(c.kind)} did not take the text`; }
      }
      if (spoken?.text) {
        if (before.has('voice')) skipped.push('voice');
        else {
          const how = await this.speakTo(c, spoken, keptLang(req), req.thread);
          if (how) {
            landed.push(`${how.how === 'voice' ? '🔊' : '🔊✎'} ${spoken.text}`); sent.push('voice');
            if (how.how === 'text') voiceAsText = how.why;
          }
          else { notSent.push('voice'); why.voice = `${carrierName(c.kind)} did not take the voice`; }
        }
      }
      for (const f of files.files) {
        if (before.has(f.file.name)) { skipped.push(f.file.name); continue; }
        const r = await this.fileTo(c, f, keptLang(req), req.thread);
        if (r.ok) { landed.push(`📎 ${f.file.name}`); sent.push(f.file.name); }
        else { notSent.push(f.file.name); why[f.file.name] = (!r.ok && r.why) || `${carrierName(c.kind)} did not take the file`; }
      }
      // What landed is kept on the request; done only once every part landed (now or before).
      const now = readRoom(ab.scope, ab.target, c.key, this.hub.home);
      const cur = now.requests.find((q) => q.id === requestId);
      // A follow-up stays answered; only what it said is remembered (the same say again is refused).
      if (cur && followUp && sent.length) { cur.saidHash = sayHash; writeRoom(ab.scope, ab.target, now, this.hub.home); }
      if (cur && !followUp && (sent.length || !notSent.length)) {
        if (!notSent.length && (sent.length || skipped.length)) { cur.status = 'done'; cur.words = ''; delete cur.context; delete cur.said; cur.saidHash = sayHash; }
        else cur.said = [...new Set([...(cur.said ?? []), ...sent])];
        writeRoom(ab.scope, ab.target, now, this.hub.home);
      }
      if (sent.length) this.touchJob(c, req, sent.includes('text') ? say : undefined);
    } finally { this.saying.delete(requestId); }
    if (!landed.length && !(skipped.length && !notSent.length)) {
      return { ok: false, status: 502, error: 'not_sent', message: `${carrierName(c.kind)} did not take it: ${notSent.map((n) => `${n} (${why[n]})`).join('; ') || 'nothing new to post'}. Say only that part again.` };
    }
    if (!landed.length) { await this.promoteHeld(c); return { ok: true, group: title, sent: [], alreadySent: skipped }; }
    // His copy: what did not go FIRST (never lost to a cut), then what landed, quoted as far as
    // one message holds (the room has the whole of it).
    const says = await this.ownerSays(ab);
    const head = [escapeHtml(says.sayEcho(title)), ...(notSent.length ? [`<b>${escapeHtml(says.notSentEcho(notSent.join(', ')))}</b>`] : [])].join('\n');
    const quote = splitEscaped(landed.join('\n\n'), 3800 - head.length);
    await ab.echo(`${head}\n<blockquote>${quote[0] ?? ''}${quote.length > 1 ? '…' : ''}</blockquote>`).catch(() => undefined);
    if (!notSent.length) await this.promoteHeld(c);
    return { ok: true, group: title, sent, ...(skipped.length ? { alreadySent: skipped } : {}), ...(notSent.length ? { notSent, why } : {}), ...(voiceAsText ? { voiceAsText } : {}) };
  }

  /** What a result becomes before it leaves the Mac: its pictures and files read whole by the file
   *  rule, its spoken summary apart, private paths out, and the hash a retry is known by. */
  private async readyToSay(root: string, clean: string, filePaths: readonly string[]) {
    const brainReal = (this.deps.brain ?? quickBrainRoot)(root) ?? root;
    const paths = this.privatePaths(root, brainReal);
    // Pictures written into the text (`![name](path)`) go as files, as in his private chat.
    const pics = picturesOfSay(clean);
    const mediaRoots = await Promise.resolve((this.deps.fileRoots ?? ((r: string) => superMediaRoots(r, this.hub.home)))(root)).catch(() => [] as string[]);
    const named = new Set(filePaths.map((f) => resolve(dirname(root), f)));
    const files = readRoomFiles([...filePaths, ...pics.paths.filter((x) => !named.has(resolve(dirname(root), x)))], {
      projectRoot: dirname(root), mediaRoots, brain: brainReal, ...(this.deps.isGitIgnored ? { isGitIgnored: this.deps.isGitIgnored } : {}),
    });
    if (!files.ok) return { ok: false as const, status: 400, error: 'bad_file', message: files.message };
    // Its spoken summary (a `dream-voice` block, as in his private chat) goes as a voice.
    const { text: rest, voice } = voiceAnswer(pics.text);
    const say = redactPaths(rest, paths).trim();
    const spoken = voice ? { title: redactSecrets(redactPaths(voice.title, paths)).trim(), text: redactSecrets(redactPaths(voice.text, paths)).trim() } : null;
    if (!say && !spoken?.text && !files.files.length) return { ok: false as const, status: 400, error: 'invalid_args', message: 'nothing left to post once private details are out' };
    const hash = createHash('sha256').update(JSON.stringify([say, spoken?.text ?? '', files.files.map((f) => [f.file.name, createHash('sha256').update(f.file.data).digest('hex')])])).digest('hex');
    return { ok: true as const, say, spoken, files, hash };
  }

  /**
   * `super room post <channel>`: one message to a channel the agent's own app is in, on the owner's
   * own request (the route checked whose turn it is; `turn` names it). The same cleaning, file rule,
   * voice and sender as {@link say}; nobody's request, so no thread, no judge and no private copy.
   *
   * Never twice: each part that landed is remembered, a part Slack did not answer is looked for in
   * the channel before it is sent again, and when that cannot be told it is not sent. The same text
   * to the same channel in a LATER turn posts again, except within {@link POST_AGAIN_MS} (a retry the
   * owner asked for after a command that seemed to fail).
   */
  async post(root: string, place: SlackPostPlace, turn: string, text: string, filePaths: readonly string[] = []): Promise<RoomPostResult> {
    const clean = stripHidden(text).trim();
    if (!clean && !filePaths.length) return { ok: false, status: 400, error: 'invalid_args', message: 'write what the channel should read' };
    const said = await this.readyToSay(root, clean, filePaths);
    if (!said.ok) return said;
    const { say, spoken, files } = said;
    const now = this.hub.now();
    const started = Date.now();
    for (const [k, p] of this.posts) if (!p.busy && now - p.at > FOLLOW_UP_KEEP_MS) this.posts.delete(k);
    const key = `${place.key}:${said.hash}`;
    let rec = this.posts.get(key);
    if (rec?.busy) return { ok: false, status: 409, error: 'already_said', message: 'this message is being posted right now: do not post it again' };
    if (rec?.done && (rec.turn === turn || now - rec.at < POST_AGAIN_MS)) {
      return { ok: false, status: 409, error: 'already_said', message: `this exact message is already in ${place.title}${rec.link ? `: ${rec.link}` : ''}` };
    }
    if (!rec || rec.done) { rec = { turn, at: now, busy: true, done: false, pieces: 0, landed: new Set(), open: new Map() }; this.posts.set(key, rec); }
    const r = rec;
    r.busy = true;
    const sent: string[] = [];
    const alreadySent: string[] = [];
    const notSent: string[] = [];
    const why: Record<string, string> = {};
    let voiceAsText: string | undefined;
    let refused: { error: string; message: string } | null = null;
    const UNSURE = `Slack did not answer, so it may be in ${place.title}. Run the same command again: it looks in the channel first and never posts it twice`;
    const CANNOT_TELL = `it may already be in ${place.title} and Slack does not let me look: the owner checks the channel`;
    const WAITS = 'it waits for the part before it';
    /** A long text that stopped half way: said, or the start is posted again under other words. */
    const half = (): string => (r.pieces ? `. Its first ${r.pieces === 1 ? 'message is' : `${r.pieces} messages are`} already in ${place.title}: run the same command unchanged and it continues from there` : '');
    const miss = (part: string, reason: string): void => { notSent.push(part); why[part] = reason; };
    /** An unanswered part: is it in the channel? `true` = there, `false` = not, null = cannot be told. */
    const landedAfterAll = async (part: string): Promise<boolean | null> => {
      const o = r.open.get(part);
      if (!o) return false;
      const ts = await place.find(o.what, o.since).catch(() => undefined);
      if (ts === undefined) return null;
      if (ts) r.ts ??= ts;
      return ts !== null;
    };
    try {
      if (say) {
        if (r.landed.has('text')) alreadySent.push('text');
        else {
          const before = await landedAfterAll('text');
          if (before) r.pieces++;
          if (before === null) miss('text', CANNOT_TELL);
          else for (;;) {
            r.open.delete('text');
            const since = Date.now();
            const got = await place.text(say, r.pieces);
            if (got.ts) r.ts ??= got.ts;
            r.pieces = got.sent;
            if (got.ok) { r.landed.add('text'); sent.push('text'); break; }
            if (got.unknown) {
              r.open.set('text', { what: { text: got.piece }, since });
              if (await landedAfterAll('text')) { r.pieces++; continue; }
              miss('text', `${UNSURE}${half()}`);
            } else {
              refused = r.pieces ? null : place.refused(got.error);
              miss('text', refused?.message ?? `Slack refused it (${got.error})${half()}`);
            }
            break;
          }
        }
      }
      // A part before it that did not go keeps the order: what follows waits for the same command again.
      if (spoken?.text) {
        if (r.landed.has('voice')) alreadySent.push('voice');
        else if (notSent.length) miss('voice', WAITS);
        else {
          // Tried once: a voice Slack did not take whole may still be there, and it has no text to look for.
          const how = r.voiceTried ? false : await this.speakTo(place.room, spoken, roomLang(spoken.text));
          r.voiceTried = true;
          if (how) { r.landed.add('voice'); sent.push('voice'); if (how.how === 'text') voiceAsText = how.why; } else miss('voice', `Slack did not take the voice, and it is not tried again: the owner checks ${place.title}`);
        }
      }
      const textHeld = notSent.includes('text');
      for (const [i, f] of files.files.entries()) {
        // Two files of one name are two parts; the channel cannot tell them apart.
        const twin = files.files.some((x, j) => j !== i && x.file.name === f.file.name);
        const part = twin ? `${f.file.name} (${i + 1})` : f.file.name;
        if (r.landed.has(part)) { alreadySent.push(part); continue; }
        if (textHeld) { miss(part, WAITS); continue; }
        const there = twin && r.open.has(part) ? null : await landedAfterAll(part);
        if (there === null) { miss(part, CANNOT_TELL); continue; }
        if (there) { r.landed.add(part); alreadySent.push(part); continue; }
        r.open.delete(part);
        const since = Date.now();
        const got = await place.file(f.file);
        if (got.ok) { r.landed.add(part); sent.push(part); continue; }
        if (got.unknown) {
          r.open.set(part, { what: { file: f.file.name }, since });
          if (!twin && await landedAfterAll(part)) { r.landed.add(part); sent.push(part); continue; }
        }
        miss(part, got.unknown ? UNSURE : got.why);
      }
      if (!r.ts && !say && files.files.length && !notSent.length) r.ts = (await place.find({ file: files.files[0].file.name }, started).catch(() => undefined)) ?? undefined;
      if (r.ts && !r.link) r.link = (await place.link(r.ts).catch(() => null)) ?? undefined;
      r.done = !notSent.length;
      r.at = this.hub.now();
    } finally { r.busy = false; }
    if (!sent.length && !alreadySent.length) {
      return { ok: false, status: refused ? 409 : 502, error: refused?.error ?? (r.open.size ? 'not_confirmed' : r.pieces ? 'half_sent' : 'not_sent'), message: refused?.message ?? `${notSent.map((n) => `${n}: ${why[n]}`).join('; ')}.` };
    }
    return {
      ok: true, channel: place.title, ...(r.link ? { link: r.link } : {}), sent, ...(alreadySent.length ? { alreadySent } : {}),
      ...(notSent.length ? { notSent, why } : {}), ...(voiceAsText ? { voiceAsText } : {}),
    };
  }

  /** A result's text into the room, as many messages as it needs; true only when every one landed. */
  private sendLong(c: RoomCarrier, text: string, thread?: string): Promise<boolean> {
    return c.say(text, thread);
  }

  /**
   * A result's spoken summary into the room: made by the Mac's voice (the same one his private
   * chat hears), sent as a voice message. Anything that stops the voice sends its words as text
   * instead, and the owner hears why privately: a voice asked for never ends in silence.
   */
  private async speakTo(c: RoomCarrier, v: { title: string; text: string }, lang: RoomLang | null, thread?: string): Promise<{ how: 'voice' } | { how: 'text'; why: string } | false> {
    let r: SpeakSummaryResult = { ok: false, reason: 'failed' };
    // Why its words went as text instead, for the agent that said it (owner 2026-12-18).
    let why = `${carrierName(c.kind)} rooms take no voice here`;
    if (c.voices) {
      c.typing('record_voice');
      try {
        const speak = this.deps.speak ?? this.hub.deps.speakSummary ?? ((t: string) => speakSummary(t, { home: this.hub.home, signal: AbortSignal.timeout(VOICE_DEADLINE_MS) }));
        r = await speak(v.text);
      } catch (e) { r = { ok: false, reason: 'failed', why: [causeFromError(e, { what: 'the voice' })] }; }
      if (r.ok && await c.voice({ caption: voiceCaptionHtml(v, lang ?? 'en'), ogg: r.ogg, seconds: r.seconds }, thread, lang)) return { how: 'voice' };
      why = r.ok ? `the voice was made but ${carrierName(c.kind)} did not take the audio` : voiceFailureWhy(r);
    }
    const asText = await this.sendLong(c, v.title ? `${v.title}\n${v.text}` : v.text, thread);
    if (!asText) return false;
    // Told only when its words truly went as text (a refused text is a part not sent).
    if (c.voices && (r.ok || r.reason !== 'nothing_speakable')) await c.agent.notice('warn', (await this.ownerSays(c.agent)).voiceAsText(c.title() ?? ''), 'quiet').catch(() => undefined);
    return { how: 'text', why };
  }

  /** A Telegram group stops (unbound, kicked, "Gruptan çıkar"). */
  stop(ab: ActiveBinding, chatId: number): void { this.stopRoom(this.tg(ab, chatId)); }

  /** A room stops: its running turn is killed, waiting messages and requests dropped, its record
   *  and folders removed. */
  stopRoom(c: RoomCarrier): void {
    const st = this.rooms.get(this.keyOf(c));
    if (st) {
      st.stopped = true;
      st.pending = [];
      if (st.child) this.killChild(st.child);
      if (!st.running) this.rooms.delete(this.keyOf(c));
    }
    try { removeRoom(c.agent.scope, c.agent.target, c.key, this.hub.home); } catch { /* gone */ }
  }

  /** Pending requests of a room (tests, the stop line). */
  openRequests(ab: ActiveBinding, chatId: RoomKey): RoomRequest[] {
    return readRoom(ab.scope, ab.target, chatId, this.hub.home).requests.filter((q) => q.status === 'open' || q.status === 'held' || q.status === 'approved');
  }
}
