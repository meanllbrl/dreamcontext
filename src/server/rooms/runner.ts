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
 * G0: a non-owner's words reach a session holding the owner's tools (a Super) ONLY after his
 * press on the card that showed them: `deliver` refuses a request that is neither `own` (set here
 * from the carrier's owner id) nor `pressed` (written only by the Telegram card handler after the
 * presser check). G1b: an approved request of a non-owner carries that person's lines, and its
 * `room say` passes the egress judge; any file for a non-owner goes only from a draft card.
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
import { ACCESS_SCOPE_RE, personOf, readAccess, writeAccess, type AccessLine } from '../../lib/access/profiles.js';
import { coveredByGrants, domainNames, gateVerdict, isDomainId, judgeLines, missingDomains, scopeLines, type DomainId, type DomainMap, type MessageDomain } from '../../lib/access/domains.js';
import { ownerLangOf } from './owner-lang.js';
import { EGRESS_FAILED, SCOPE_FAILED, type ScopeResult } from '../../lib/access/judge.js';
import {
  CHOICE_LABELS, accessCardButtons, accessCardHtml, accessChoiceLabel, alwaysDoLabel, draftCardButtons, draftCardHtml, draftShowsWhole, requestCardButtons, typedPromptHtml, type AccessButtonChoice,
} from '../../lib/access/card-text.js';
import { claudeJudge, judged, type AccessJudge } from '../access/judge-run.js';
import {
  CAPTURE_TTL_MS, ROOM_OPEN_CARDS_MAX, claimCard, copyBotOf, getCard, newCardId, openCards, putCard, updateCard, type AccessCard, type CardChoice,
} from '../access/cards.js';
import { RoomRegistry, carrierName, type AgentLink, type RoomCarrier, type RoomFileSent, type SlackPostPlace } from './carrier.js';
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
export const FOLLOW_UP_KEEP_MS = 3 * 24 * 3_600_000;
/** How long the room's recall block may take before the turn goes on without it. */
export const ROOM_RECALL_DEADLINE_MS = 2_500;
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
  /** The owner's MCP servers by name (default `knownMcpServers` of the project). */
  mcpServers?: (projectRoot: string) => Map<string, Record<string, unknown>>;
}

type VoiceNote = { file_id?: string; file_size?: number; duration?: number };
/** A member's request still waiting on the owner's card (open or held). His own never waits. */
/** A request's catalog domains (what its card's "Hep yap" grants); anything else read is dropped. */
const requestDomains = (q: Pick<RoomRequest, 'domains'>): DomainId[] => (q.domains ?? []).filter(isDomainId);
const waitsOnOwner = (q: RoomRequest): boolean => (q.status === 'open' || q.status === 'held') && !q.own;
/** What a person's request carries to {@link RoomRunner.newRequest}: the domains its message names
 *  (the scope judge's) and whether the owner's press on a card just approved these very words. */
interface RequestGrant { domains: readonly MessageDomain[]; pressed: boolean }
/** A waiting item of a room, in arrival order: a person's text, their voice note (heard in the
 *  drain), or work an owner's card answer queued behind the room's running turn. */
type Who = { authorId: number; author: string; personId: string; thread?: string; msgId?: string };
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
interface PersonNow { status: 'asked' | 'allowed' | 'silent'; lines: AccessLine[]; domains: DomainMap }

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
  onRoomMessage(c: RoomCarrier, m: { personId: string; author: string; text: string; thread?: string; authorId?: number; msgId?: string; context?: string; own?: string; files?: RoomLine['files']; late?: Promise<string>; lang?: RoomLang | null }): void {
    const text = m.text.trim();
    if (!text) return;
    const lang = m.lang !== undefined ? m.lang : roomLang(m.own ?? m.text);
    const context = { lang, ...(m.context?.trim() ? { context: m.context.trim() } : {}), ...(m.files?.length ? { files: m.files } : {}) };
    if (c.isOwner(m.personId)) { this.ownText(c, { authorId: m.authorId ?? 0, author: m.author, text, personId: m.personId, ...(m.thread ? { thread: m.thread } : {}), ...(m.msgId ? { msgId: m.msgId } : {}), ...(m.own?.trim() ? { own: m.own.trim() } : {}), ...(m.late ? { late: m.late } : {}), ...context }); return; }
    this.queue(c, { authorId: m.authorId ?? 0, author: m.author, personId: m.personId, text, ...(m.thread ? { thread: m.thread } : {}), ...(m.msgId ? { msgId: m.msgId } : {}), ...context });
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
   *  their own turn (G3a): a turn never holds two people's words. */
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
          if (!('job' in p) && p.personId === pid) { mine.push(p); return false; }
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

  /** The person as the gate reads them; a tampered store reads everyone `asked` and tells the owner once. */
  private async personNow(c: RoomCarrier, personId: string): Promise<PersonNow> {
    const { person, tamper } = personOf(c.agent.scope, personId, this.hub.home);
    if (tamper) {
      if (!this.tamperTold.has(c.agent.scope)) {
        this.tamperTold.add(c.agent.scope);
        await c.agent.notice('warn', (await this.ownerSays(c.agent)).accessTamper).catch(() => undefined);
      }
      return { status: 'asked', lines: [], domains: {} };
    }
    return { status: person?.status ?? 'asked', lines: person?.lines ?? [], domains: person?.domains ?? {} };
  }

  private async personTurn(c: RoomCarrier, personId: string, batch: RoomLine[], st: RoomState): Promise<void> {
    const last = batch[batch.length - 1];
    const thread = last.thread;
    const lang = batchLang(batch);
    const scope = c.agent.scope;
    // The person as seen (a new `asked` record, a fresher label): never a line or a status.
    try { writeAccess(scope, { op: 'seen', person: personId, label: last.author, carrier: c.kind, where: c.title() ?? '', agent: c.agent.target }, { owner: false, via: 'observed' }, this.hub.home); } catch { /* the gate reads them `asked` */ }
    const p = await this.personNow(c, personId);
    if (p.status === 'silent') { await this.silentOnce(c, personId, lang, thread); return; }
    const words = asShown(batchWords(batch));
    // Their earlier message already waits on a card: these words join it.
    const waiting = openCards(scope, this.hub.home, { bot: c.agent.key, room: c.key, person: personId, card: 'access' })[0];
    if (waiting) { updateCard(scope, waiting.id, (x) => { x.words = [...x.words, words]; if (lang) x.lang = lang; if (last.msgId) x.msgId = last.msgId; }, this.hub.home); return; }
    // Slack (slack-uye-botlari D7): ONE access card per person per project, whichever agents they
    // mention; another room's words do not open a second card, the room hears the owner is asked.
    // These words are not kept (the card answers its own room), so the room promises nothing: it
    // says the owner is being asked about them and to write here again once he has answered.
    if (c.kind === 'slack' && openCards(scope, this.hub.home, { person: personId, card: 'access' }).length) {
      await c.line(roomSays(lang).askedElsewhere(await c.agent.ownerName()), thread);
      return;
    }
    const verdict = await this.scopeOf(last.author, p, words);
    if (p.status === 'asked') { await this.openAccessCard(c, personId, last.author, [words], verdict, p, true, lang, thread, last.msgId); return; }
    await this.dispatch(c, personId, batch, p, verdict, st);
  }

  /** The scope judge on the person's scope lines (never a domain grant: D9), its verdict then
   *  decided by the code gate (granted domains cover it, a refused one refuses it). */
  private async scopeOf(label: string, p: PersonNow, words: string): Promise<ScopeResult> {
    const judge = await judged(this.judge().scope({ person: label, lines: scopeLines(p), words }), SCOPE_FAILED);
    return { ...judge, verdict: gateVerdict(judge, p) };
  }

  /**
   * An allowed person's message, its verdict known: Onayla, a refusal, the owner, or an answer.
   * `pressed`: the owner just answered a card that showed these words (Always, Just this question,
   * or his own line that now covers them): that press is his yes for this request too, so a
   * request to do something never gets a second card behind it.
   */
  private async dispatch(c: RoomCarrier, personId: string, batch: RoomLine[], p: PersonNow, verdict: ScopeResult, st: RoomState | null, once?: string, pressed = false): Promise<void> {
    const last = batch[batch.length - 1];
    // A refusal (a refused domain, or one of his own "never" lines) is never covered by a grant:
    // such a request keeps its card, as before.
    const grant: RequestGrant = verdict.verdict === 'refused' ? { domains: [], pressed: false } : { domains: verdict.domains ?? [], pressed };
    if (verdict.kind === 'change') { await this.newRequest(c, batch, verdict.topic, undefined, grant); return; }
    if (verdict.verdict === 'refused') { await c.line(roomSays(batchLang(batch)).cannotShare, last.thread); return; }
    if (verdict.verdict !== 'inside' && once === undefined) {
      await this.openAccessCard(c, personId, last.author, [asShown(batchWords(batch))], verdict, p, false, batchLang(batch), last.thread, last.msgId);
      return;
    }
    await this.answerTurn(c, personId, batch, p, st, once, grant);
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
  private async answerTurn(c: RoomCarrier, personId: string, batch: RoomLine[], p: PersonNow, st: RoomState | null, once?: string, grant?: RequestGrant): Promise<void> {
    const ab = c.agent;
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
      await this.releaseToPerson(c, { personId, label: last.author, words: asShown(batchWords(batch)), person: await this.personNow(c, personId), say, lang, ...(once ? { once } : {}), ...(thread ? { thread } : {}) });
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
  private async passOn(c: RoomCarrier, personId: string, batch: RoomLine[], grant?: RequestGrant): Promise<void> {
    if (!c.live() || (await this.personNow(c, personId)).status === 'silent') return;
    await this.newRequest(c, batch, (await this.ownerSays(c.agent)).unansweredSummary, undefined, grant, true);
  }

  /**
   * G1: the ONE way text reaches a non-owner without the owner's press: the room agent's `say`,
   * sent only when the egress judge passes it against that person's lines (plus the one-time line
   * of "Yalnız bu soruya"); anything else (a fail, a timeout, garbage) opens a draft card.
   */
  private async releaseToPerson(c: RoomCarrier, o: { personId: string; label: string; words: string; person: PersonNow; say: string; lang: RoomLang | null; once?: string; thread?: string }): Promise<void> {
    const v = await judged(this.judge().egress({ person: o.label, lines: judgeLines(o.person), words: o.words, draft: o.say, lang: await ownerLangOf(c.agent.superRef()), ...(o.once ? { once: o.once } : {}) }), EGRESS_FAILED);
    if (v.pass) { await this.sendLong(c, o.say, o.thread); return; }
    await this.openDraft(c, { personId: o.personId, label: o.label, words: [o.words], draft: o.say, why: v.why, lang: o.lang, ...(o.once ? { once: o.once } : {}), ...(o.thread ? { thread: o.thread } : {}) });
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

  private async openAccessCard(c: RoomCarrier, personId: string, label: string, words: string[], verdict: ScopeResult, p: PersonNow, isNew: boolean, lang: RoomLang | null, thread?: string, msgId?: string): Promise<void> {
    const scope = c.agent.scope;
    const title = c.title() ?? '';
    // D15: at most this many unanswered people per room; past it, new messages are dropped.
    if (openCards(scope, this.hub.home, { bot: c.agent.key, room: c.key, card: 'access' }).length >= ROOM_OPEN_CARDS_MAX) {
      await c.agent.noticeOnce('warn', (await this.ownerSays(c.agent)).tooManyCards(title)).catch(() => undefined);
      return;
    }
    const record = readRoom(scope, c.agent.target, c.key, this.hub.home);
    const first = record.publicNoticed !== true;
    if (first) { record.publicNoticed = true; writeRoom(scope, c.agent.target, record, this.hub.home); }
    const card: AccessCard = {
      id: newCardId(), card: 'access', bot: c.agent.key, target: c.agent.target, room: c.key, roomTitle: title, carrier: c.kind,
      person: personId, personLabel: label, isNew, firstInRoom: first, words, topic: verdict.topic, kind: verdict.kind,
      domains: missingDomains(verdict.domains, p), lang: lang ?? 'en',
      ...(thread ? { thread } : {}), ...(msgId ? { msgId } : {}), at: this.hub.now(),
    };
    putCard(scope, card, this.hub.home);
    await this.sendAccessCopy(c.agent, card);
    await c.line(roomSays(lang).askingOwner(await c.agent.ownerName()), thread);
  }

  /**
   * A card's Telegram copy through the agent's copy target (slack-uye-botlari C2 "card addresses"):
   * its message id and, when the copy rides another bot than the card's agent, that bot's key are
   * kept on the card. No copy target: the Mac card alone holds it.
   */
  private async sendCopy(agent: AgentLink, card: AccessCard, html: string, rows: string[][], choices: AccessButtonChoice[]): Promise<void> {
    try { agent.cardOpened?.(); } catch { /* the card itself is kept */ }
    const ab = agent.copyTarget();
    if (!ab) return;
    try {
      const recId = await this.hub.sendButtons(ab, html, rows, { kind: 'access', requestId: card.id, singleUse: true }, { cardId: card.id, choices, scope: agent.scope });
      const mid = this.hub.buttonMessageId(recId);
      if (mid !== null) updateCard(agent.scope, card.id, (x) => { x.tg = { messageId: mid }; if (ab.key !== x.bot) x.copyBot = ab.key; }, this.hub.home);
    } catch { /* the Mac copy still holds it */ }
  }

  /** The access card's Telegram copy, its message id kept on the card. */
  private async sendAccessCopy(agent: AgentLink, card: AccessCard): Promise<void> {
    const lang = await this.cardLang(card);
    const lines = card.isNew ? [] : (personOf(agent.scope, card.person, this.hub.home).person?.lines ?? []);
    const html = accessCardHtml({ personLabel: card.personLabel, roomTitle: card.roomTitle, carrier: carrierName(card.carrier), isNew: card.isNew, firstInRoom: card.firstInRoom, words: card.words, domains: card.domains ?? [], lines }, lang);
    const { rows, choices } = accessCardButtons({ domains: card.domains ?? [], isNew: card.isNew, lang });
    await this.sendCopy(agent, card, html, rows, choices);
  }

  private async openDraft(c: RoomCarrier, d: { personId: string; label: string; words: string[]; draft: string; why: string; lang: RoomLang | null; once?: string; thread?: string; requestId?: string; files?: string[]; voice?: { title: string; text: string } | null }): Promise<AccessCard> {
    const scope = c.agent.scope;
    const lang = await ownerLangOf(c.agent.superRef());
    // A judge that failed says so in one fixed sentence: in his words, not the constant's.
    const why = d.why === EGRESS_FAILED.why ? ROOM_LINES[lang].whyUnchecked : d.why;
    const card: AccessCard = {
      id: newCardId(), card: 'draft', bot: c.agent.key, target: c.agent.target, room: c.key, roomTitle: c.title() ?? '', carrier: c.kind,
      person: d.personId, personLabel: d.label, isNew: false, firstInRoom: false, words: d.words, topic: '', kind: 'info',
      draft: d.draft, why, lang: d.lang ?? 'en', ...(d.once ? { once: d.once } : {}), ...(d.thread ? { thread: d.thread } : {}),
      ...(d.requestId ? { requestId: d.requestId } : {}), ...(d.files?.length ? { files: d.files } : {}), ...(d.voice?.text ? { voice: d.voice } : {}),
      at: this.hub.now(),
    };
    putCard(scope, card, this.hub.home);
    const view = { personLabel: d.label, roomTitle: card.roomTitle, carrier: carrierName(c.kind), draft: d.draft, why, files: (d.files ?? []).map((f) => basename(f)), voice: d.voice ?? null };
    const { rows, choices } = draftCardButtons(draftShowsWhole(view, lang), lang);
    await this.sendCopy(c.agent, card, draftCardHtml(view, lang), rows, choices);
    return card;
  }

  /**
   * A press on an access or draft card's Telegram copy. Reached only past the hub's presser check
   * (G3: the owner, in his private chat, on the message the record was bound to).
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
    const r = await this.answerCard(scope, cardId, choice, 'telegram');
    return r.ok ? `✓ ${r.label}` : ROOM_LINES[await this.cardLang(card)].cardStale;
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
    const lang = await this.cardLang(fresh);
    const lines = fresh.isNew ? [] : (personOf(scope, fresh.person, this.hub.home).person?.lines ?? []);
    const html = accessCardHtml({ personLabel: fresh.personLabel, roomTitle: fresh.roomTitle, carrier: carrierName(fresh.carrier), isNew: fresh.isNew, firstInRoom: fresh.firstInRoom, words: fresh.words, domains: fresh.domains ?? [], lines }, lang);
    const { rows, choices } = accessCardButtons({ domains: fresh.domains ?? [], isNew: fresh.isNew, lang });
    await this.hub.editButtons(ab, messageId, html, rows, { kind: 'access', requestId: fresh.id, singleUse: true }, { cardId: fresh.id, choices, scope }).catch(() => false);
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
    if (!r.ok) { await this.hub.reply(ab, ROOM_LINES[lang].cardStale).catch(() => undefined); return true; }
    if (card?.tg) await this.hub.closeAnswered(ab, card.tg.messageId, closedCardHtml(`✓ ${CHOICE_LABELS[lang].typed}`, cardAbout(`${card.personLabel} · ${card.roomTitle}`))).catch(() => false);
    return true;
  }

  /** The open "Kendim yazayım" slot of a binding (tests). */
  captureOf(ab: ActiveBinding): string | null { return this.captures.get(ab.key)?.cardId ?? null; }

  /**
   * THE answer to an access or draft card, from Telegram (presser-checked) or the Mac (owner key).
   * The first answer wins (`claimCard`); the other copy closes; the profile change is written now
   * (owner proof: the card), and the room's answer queues behind the room's running turn.
   */
  async answerCard(scope: string, cardId: string, choice: CardChoice, via: 'telegram' | 'mac', text?: string): Promise<{ ok: true; label: string } | { ok: false; error: 'stale' | 'invalid' }> {
    const typed = choice === 'typed' ? (text ?? '').trim() : '';
    if (choice === 'typed' && !typed) return { ok: false, error: 'invalid' };
    if (choice === 'approve' || choice === 'reject') return this.answerRequestCard(scope, cardId, choice, via);
    if (choice === 'always' && getCard(scope, cardId, this.hub.home)?.card === 'request') return this.answerRequestCard(scope, cardId, choice, via);
    // Read before the claim: nothing waits between it and the profile change below.
    const shown = getCard(scope, cardId, this.hub.home);
    const lang = shown ? await this.cardLang(shown) : 'en';
    const card = claimCard(scope, cardId, choice, via, this.hub.home, this.hub.now());
    if (!card) return { ok: false, error: 'stale' };
    // The copy's bot (presses, the close, his saved line's echo); the room by the card's agent.
    const ab = this.hub.active.get(copyBotOf(card) as never) ?? null;
    const domains = card.domains ?? [];
    const label = card.card === 'access' ? accessChoiceLabel(choice as AccessButtonChoice, { domains, isNew: card.isNew, lang }) : CHOICE_LABELS[lang][choice];
    // A "Kendim yazayım" waiting on this card on Telegram ends with it.
    for (const [k, s] of [...this.captures]) if (s.cardId === card.id) { if (s.timer) clearTimeout(s.timer); this.captures.delete(k); }
    // The Mac answered: the Telegram copy closes (a Telegram press closes its own message).
    if (via === 'mac' && ab && card.tg) await this.hub.closeAnswered(ab, card.tg.messageId, closedCardHtml(`✓ ${label} (Mac)`, cardAbout(`${card.personLabel} · ${card.roomTitle}`))).catch(() => false);
    const proof = { owner: true as const, via: choice === 'typed' ? 'typed' as const : 'card' as const };
    if (card.card === 'access') {
      // Plan izin-domain D5: a card grants or refuses DOMAINS, never its topic; only "Kendim
      // yazayım" saves a line (his own words).
      if (choice === 'always') for (const d of domains) writeAccess(scope, { op: 'domain', person: card.person, domain: d, state: 'grant' }, proof, this.hub.home);
      if (choice === 'typed') writeAccess(scope, { op: 'add-line', person: card.person, kind: 'grant', text: typed }, proof, this.hub.home);
      if (choice === 'once' || choice === 'always' || choice === 'typed') writeAccess(scope, { op: 'status', person: card.person, status: 'allowed' }, proof, this.hub.home);
      if (choice === 'deny') {
        if (card.isNew) writeAccess(scope, { op: 'status', person: card.person, status: 'silent' }, proof, this.hub.home);
        else for (const d of domains) writeAccess(scope, { op: 'domain', person: card.person, domain: d, state: 'refusal' }, proof, this.hub.home);
      }
      if (choice === 'typed' && ab) {
        const saved = personOf(scope, card.person, this.hub.home).person?.lines.slice(-1)[0]?.text ?? typed;
        await this.hub.reply(ab, ROOM_LINES[lang].accessSaved(saved, card.personLabel)).catch(() => undefined);
      }
    }
    const c = this.registry.find(card.bot, card.room);
    if (c) this.queue(c, { job: () => this.afterAnswer(c, card, choice) });
    return { ok: true, label };
  }

  /** What the room gets once the owner answered (in the room's turn order). */
  private async afterAnswer(c: RoomCarrier, card: AccessCard, choice: CardChoice): Promise<void> {
    if (!c.live()) return;
    const authorId = c.kind === 'telegram' && /^tg:\d+$/.test(card.person) ? Number(card.person.slice(3)) : 0;
    const lang = keptLang(card);
    const batch: RoomLine[] = card.words.map((w) => ({ authorId, author: card.personLabel, text: w, personId: card.person, lang, ...(card.thread ? { thread: card.thread } : {}), ...(card.msgId ? { msgId: card.msgId } : {}) }));
    if (card.card === 'draft') {
      if (choice === 'send') await this.sendDraft(c, card);
      else await c.line(roomSays(lang).cannotShare, card.thread);
      return;
    }
    if (!batch.length) return;
    if (choice === 'deny') {
      if (card.isNew) await this.silentOnce(c, card.person, lang, card.thread);
      else await c.line(roomSays(lang).cannotShare, card.thread);
      return;
    }
    const p = await this.personNow(c, card.person);
    // His press approves only the words the card was opened with: words the person added while it
    // waited (joined onto the card, never onto its Telegram copy) are judged again and get no press,
    // so a request in them reaches the Super only through his grants or its own Onayla card.
    const seen = card.words.length <= 1;
    if (!seen && (choice === 'always' || choice === 'once')) {
      const again = await this.scopeOf(card.personLabel, p, card.words.join('\n'));
      await this.dispatch(c, card.person, batch, p, again, null, choice === 'once' ? card.topic || 'bu soru' : undefined, false);
      return;
    }
    const pressed: ScopeResult = { kind: card.kind, topic: card.topic, verdict: 'inside', domains: card.domains ?? [] };
    if (choice === 'always') { await this.dispatch(c, card.person, batch, p, pressed, null, undefined, true); return; }
    if (choice === 'once') { await this.dispatch(c, card.person, batch, p, pressed, null, card.topic || 'bu soru', true); return; }
    // "Kendim yazayım": the question is judged again against the line he wrote; when his line
    // covers it (and the card showed every word), his press was the yes for it.
    const verdict = await this.scopeOf(card.personLabel, p, card.words.join('\n'));
    await this.dispatch(c, card.person, batch, p, verdict, null, undefined, seen && verdict.verdict === 'inside');
  }

  /** A draft card's Gönder: exactly the text it showed, its voice and its files, then the request closes. */
  private async sendDraft(c: RoomCarrier, card: AccessCard): Promise<void> {
    const parts: boolean[] = [];
    if (card.draft) parts.push(await this.sendLong(c, card.draft, card.thread));
    if (card.voice?.text) parts.push(!!await this.speakTo(c, card.voice, keptLang(card), card.thread));
    if (card.files?.length) {
      const root = c.agent.root();
      if (root) {
        const brainReal = (this.deps.brain ?? quickBrainRoot)(root) ?? root;
        const mediaRoots = await Promise.resolve((this.deps.fileRoots ?? ((r: string) => superMediaRoots(r, this.hub.home)))(root)).catch(() => [] as string[]);
        const files = readRoomFiles(card.files, { projectRoot: dirname(root), mediaRoots, brain: brainReal, ...(this.deps.isGitIgnored ? { isGitIgnored: this.deps.isGitIgnored } : {}) });
        if (files.ok) for (const f of files.files) parts.push((await this.fileTo(c, f, keptLang(card), card.thread)).ok);
      }
    }
    if (card.requestId) {
      const now = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home);
      const cur = now.requests.find((q) => q.id === card.requestId);
      if (cur && cur.status !== 'done') { cur.status = 'done'; cur.words = ''; delete cur.context; writeRoom(c.agent.scope, c.agent.target, now, this.hub.home); }
      await this.promoteHeld(c);
    }
    if (parts.some((x) => !x)) {
      const says = await this.ownerSays(c.agent);
      await c.agent.notice('warn', says.notSentEcho(says.draftPart)).catch(() => undefined);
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

  /**
   * A request to do something reaches the Super. The owner's own goes at once; a person's goes at
   * once too when the owner already said yes (rule 2juqp6yltw): he just pressed a card that showed
   * these words, or the person's granted domains cover every domain the request names. Only then
   * no card: anything else (an `other` domain, a domain not granted, no domain read) gets the
   * Onayla card, whose "Hep yap" grants the missing domains for good.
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
    // The person's standing yes, read now (a card answered a moment ago has already written it).
    const asker = !own && grant ? await this.personNow(c, last.personId ?? tgPerson(last.authorId)) : null;
    const byGrant = !!asker && asker.status === 'allowed' && (grant!.pressed || coveredByGrants(grant!.domains, asker));
    const record = readRoom(ab.scope, ab.target, c.key, this.hub.home);
    // D9: a member's request waits behind every one not yet answered (open or held), in order;
    // one the owner already said yes to waits on nobody.
    const held = !own && !byGrant && record.requests.some(waitsOnOwner);
    const req: RoomRequest = {
      id: this.mintId(record),
      status: held ? 'held' : 'open',
      superId: sup.id,
      authorId: last.authorId,
      authorLabel: last.author,
      // A member's: stored as the owner's card shows them (the turn Onayla sends is the text he
      // read). His own goes to his Super as written, as in his private chat: no card shows it.
      words: own ? batchWords(batch) : asShown(batchWords(batch)),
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
    // His standing yes: written only here, by the check above, never by a judge or a room agent.
    if (byGrant) req.pressed = { via: 'grant', at: Date.now() };
    // What the card's "Hep yap" would grant: the request's grantable domains the person lacks.
    const missing = !own && !byGrant && grant ? missingDomains(grant.domains, asker) : [];
    if (missing.length) req.domains = missing;
    // An own request left open by a restart mid-delivery has nobody to close it: it goes too.
    // An answered request stays FOLLOW_UP_KEEP_MS (its words are already gone): a later result of
    // the same job ("I'll tell you when it is done") still lands in its thread.
    const keepFrom = this.hub.now() - FOLLOW_UP_KEEP_MS;
    record.requests = [...record.requests.filter((q) => (q.status !== 'done' || q.at >= keepFrom) && q.status !== 'refused' && !(q.own && q.status === 'open' && !this.inFlight.has(q.id))), req];
    writeRoom(ab.scope, ab.target, record, this.hub.home);
    if (own) {
      // In flight from here: no re-offer sends a card for it while it is delivered.
      this.inFlight.add(req.id);
      const turn = ab.enqueue(() => this.deliver(c, req.id, c.title() ?? '', owner))
        .finally(() => this.inFlight.delete(req.id));
      // Files that were still on their way follow as a later turn of this same request.
      if (last.late) void Promise.all([last.late, turn]).then(([files]) => ab.enqueue(() => this.deliverLate(c, req.id, files, !!ownWords))).catch(() => undefined);
      return;
    }
    if (byGrant) {
      // No card: the room hears it started (on delivery), the owner only hears what started and why.
      this.inFlight.add(req.id);
      const named = (grant!.domains.filter(isDomainId) as DomainId[]);
      if (!grant!.pressed) {
        const his = await ownerLangOf(ab.superRef());
        await ab.notice('info', ROOM_LINES[his].grantedRequest(oneLine(last.author), oneLine(c.title() ?? ''), domainNames(named, his), req.summary === '—' ? oneLine(req.words, 200) : req.summary)).catch(() => undefined);
      }
      void ab.enqueue(() => this.deliver(c, req.id, c.title() ?? '', owner))
        .finally(() => this.inFlight.delete(req.id));
      return;
    }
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
   * The ONE way a request reaches the owner: its card, only when what he reads is what the Super
   * would get (`consentable`); otherwise it is refused at once, the room told why, and the next
   * waiting one moves up. A request already offered (a live card, its card being sent, its
   * approval being delivered) is never offered twice: 'already'. 'failed' = the send failed; it
   * stays open and `reofferHead` offers it again with the room's next request.
   */
  private async offer(c: RoomCarrier, req: RoomRequest): Promise<'sent' | 'already' | 'refused' | 'failed'> {
    if (this.offered(c, req.id)) return 'already';
    if (!consentable(req, c.title() ?? '')) {
      const lang = keptLang(req);
      const record = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home);
      const q = record.requests.find((x) => x.id === req.id);
      if (q) { q.status = 'refused'; q.words = ''; delete q.context; writeRoom(c.agent.scope, c.agent.target, record, this.hub.home); }
      await c.line(roomSays(lang).unshowable, req.thread);
      await this.promoteHeld(c);
      return 'refused';
    }
    this.inFlight.add(req.id);
    try { await this.sendCard(c, req); return 'sent'; } catch { return 'failed'; } finally { this.inFlight.delete(req.id); }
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
    const head = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home).requests.find((q) => q.status === 'open' && !q.own);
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
    const { rows } = requestCardButtons({ domains: requestDomains(req), lang });
    const recId = await this.hub.sendButtons(ab, messages[messages.length - 1], rows, { kind: 'room-request', requestId: req.id, singleUse: true }, { chatId: c.key });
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
      ...(requestDomains(req).length ? { domains: requestDomains(req) } : {}),
      ...(req.thread ? { thread: req.thread } : {}), at: this.hub.now(),
    };
    putCard(scope, card, this.hub.home);
    const copy = c.agent.copyTarget();
    if (!copy) return;
    const lang = await this.cardLang(card);
    const { messages } = roomCard(req, title, lang);
    try { for (const m of messages.slice(0, -1)) await this.hub.send(copy, m); } catch { return; }
    const { rows, choices } = requestCardButtons({ domains: card.domains, lang });
    await this.sendCopy(c.agent, card, messages[messages.length - 1], rows, choices);
  }

  /** "Hep yap": the request's domains become the person's for good (his press is the proof), and
   *  the person is allowed. The next request in those domains goes without a card. */
  private grantRequestDomains(scope: string, person: string, domains: readonly DomainId[]): void {
    const proof = { owner: true as const, via: 'card' as const };
    for (const d of domains) writeAccess(scope, { op: 'domain', person, domain: d, state: 'grant' }, proof, this.hub.home);
    if (domains.length) writeAccess(scope, { op: 'status', person, status: 'allowed' }, proof, this.hub.home);
  }

  /** Onayla / Reddet / Hep yap on a request card, from the Mac (owner key) or its Telegram copy (presser-checked). */
  private async answerRequestCard(scope: string, cardId: string, choice: 'approve' | 'reject' | 'always', via: 'telegram' | 'mac'): Promise<{ ok: true; label: string } | { ok: false; error: 'stale' | 'invalid' }> {
    // Read before the checks: nothing waits between them and the claim.
    const shown = getCard(scope, cardId, this.hub.home);
    const his = shown ? await this.cardLang(shown) : 'en';
    const open = getCard(scope, cardId, this.hub.home);
    if (!open || open.card !== 'request' || open.answered || !open.requestId) return { ok: false, error: 'stale' };
    const c = this.registry.find(open.bot, open.room);
    if (!c || !c.live() || this.inFlight.has(open.requestId)) return { ok: false, error: 'stale' };
    const record = readRoom(scope, c.agent.target, c.key, this.hub.home);
    const req = record.requests.find((q) => q.id === open.requestId);
    // G0: Onayla stands only for the words the card showed.
    if (!req || req.status !== 'open' || requestHash(req) !== open.wordsHash) return { ok: false, error: 'stale' };
    const card = claimCard(scope, cardId, choice, via, this.hub.home, this.hub.now());
    if (!card) return { ok: false, error: 'stale' };
    if (choice === 'always') this.grantRequestDomains(scope, card.person, card.domains ?? []);
    const label = choice === 'always' ? alwaysDoLabel(card.domains ?? [], his) : CHOICE_LABELS[his][choice];
    const copyAb = this.hub.active.get(copyBotOf(card) as never) ?? null;
    if (via === 'mac' && copyAb && card.tg) await this.hub.closeAnswered(copyAb, card.tg.messageId, closedCardHtml(`✓ ${label} (Mac)`, cardAbout(`${card.personLabel} · ${card.roomTitle}`))).catch(() => false);
    const owner = await c.agent.ownerName();
    if (choice === 'reject') {
      const lang = keptLang(req);
      req.status = 'refused';
      req.words = ''; delete req.context;
      writeRoom(scope, c.agent.target, record, this.hub.home);
      await c.line(roomSays(lang).refused(owner), req.thread);
      await this.promoteHeld(c);
      return { ok: true, label };
    }
    // G0: his press on the card that showed these words, written only here.
    req.pressed = { via, at: Date.now() };
    writeRoom(scope, c.agent.target, record, this.hub.home);
    const id = req.id;
    this.inFlight.add(id);
    void c.agent.enqueue(() => this.deliver(c, id, c.title() ?? '', owner)).finally(() => this.inFlight.delete(id));
    return { ok: true, label };
  }

  /** The next held request of a room becomes open and its card goes (D9). */
  private async promoteHeld(c: RoomCarrier): Promise<void> {
    if (!c.live()) return;
    const record = readRoom(c.agent.scope, c.agent.target, c.key, this.hub.home);
    if (record.requests.some((q) => q.status === 'open' && !q.own)) return;
    const next = record.requests.find((q) => q.status === 'held');
    if (!next) return;
    next.status = 'open';
    writeRoom(c.agent.scope, c.agent.target, record, this.hub.home);
    await this.offer(c, next);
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
    let delivering = false;
    try {
      const his = await ownerLangOf(this.hub.superOf(ab));
      const say = ROOM_LINES[his];
      const owner = await this.hub.ownerNameOf(ab);
      const record = readRoom(ab.scope, ab.target, c.key, this.hub.home);
      const req = record.requests.find((q) => q.id === id);
      if (!req || req.status !== 'open') return say.cardStale;
      const title = c.title() ?? '';
      if (idx === 1) {
        const lang = keptLang(req);
        req.status = 'refused';
        req.words = ''; delete req.context;
        writeRoom(ab.scope, ab.target, record, this.hub.home);
        this.inFlight.delete(id);
        await c.line(roomSays(lang).refused(owner), req.thread);
        await this.promoteHeld(c);
        return say.requestRejected;
      }
      // idx 2 is "Hep yap" (only on a card that named grantable domains): Onayla, plus the
      // request's domains become the person's for good.
      const always = idx === 2 ? requestDomains(req) : [];
      if (idx !== 0 && !always.length) return say.cardStale;
      const person = req.personId ?? tgPerson(req.authorId);
      if (always.length) this.grantRequestDomains(ab.scope, person, always);
      // G0: his press on the card that showed these words, marked by THIS handler only.
      req.pressed = { via: 'telegram', at: Date.now() };
      writeRoom(ab.scope, ab.target, record, this.hub.home);
      // In this binding's order, off the poll loop: the Super may have to be woken first.
      delivering = true;
      void c.agent.enqueue(() => this.deliver(c, id, title, owner))
        .finally(() => this.inFlight.delete(id));
      return always.length ? say.requestAlways(alwaysDoLabel(always, his)) : say.requestApproved;
    } finally {
      if (!delivering) this.inFlight.delete(id);
    }
  }

  private async deliver(c: RoomCarrier, requestId: string, title: string, owner: string): Promise<void> {
    const ab = c.agent;
    const record = readRoom(ab.scope, ab.target, c.key, this.hub.home);
    const req = record.requests.find((q) => q.id === requestId);
    if (!req || req.status !== 'open' || !c.live()) return;
    // G0: a non-owner's words reach a Super only after his press on the card that showed them.
    if (!req.own && !req.pressed) return;
    const lang = keptLang(req);
    // Silenced while it waited in line: a standing grant carries nothing for that person any more.
    if (req.pressed?.via === 'grant' && req.personId && (await this.personNow(c, req.personId)).status === 'silent') {
      req.status = 'refused'; req.words = ''; delete req.context; writeRoom(ab.scope, ab.target, record, this.hub.home);
      this.inFlight.delete(requestId);
      await this.promoteHeld(c);
      return;
    }
    // Consent matches display for a CARD; his own message had none, and goes as he wrote it.
    if (!req.own && !consentable(req, title)) {
      req.status = 'refused'; req.words = ''; delete req.context; writeRoom(ab.scope, ab.target, record, this.hub.home);
      await c.line(roomSays(lang).unshowable, req.thread);
      this.inFlight.delete(requestId);
      await this.promoteHeld(c);
      return;
    }
    const session = await ab.session();
    // G1b: a non-owner's approved request carries that person's lines; its result stays inside them.
    const personId = req.personId ?? (c.kind === 'telegram' ? tgPerson(req.authorId) : null);
    const asker = !req.own && personId ? await this.personNow(c, personId) : null;
    const text = approvedTurnText({
      group: title, author: req.authorLabel, owner, requestId: req.id, words: req.words, summary: req.summary, own: req.own === true,
      ...(asker ? { lines: judgeLines(asker) } : {}), ...(c.kind === 'slack' ? { slack: true, channel: String(c.key).slice('slack-'.length) } : {}),
      ...(req.context ? { context: req.context } : {}), ...(!req.own && req.files?.length ? { files: req.files } : {}),
    });
    // His own message waits for a closed Super as his private message does (on `ab.chain`, the one
    // caller allowed to hold); a member's approved request keeps the button path's fail-fast.
    // His own words go with it: they count as his word in that chat, as his private message does.
    const ok = session ? await ab.deliver(session, text, req.id, req.own ? { arrivedAt: req.at } : null, req.own ? req.ownWords : undefined) : false;
    const now = readRoom(ab.scope, ab.target, c.key, this.hub.home);
    const cur = now.requests.find((q) => q.id === requestId);
    if (!cur || cur.status !== 'open') return;
    if (!ok && cur.own) {
      // His own request never becomes a card for him: it is dropped, and he writes again.
      cur.status = 'refused'; cur.words = ''; delete cur.context; delete cur.ownWords;
      writeRoom(ab.scope, ab.target, now, this.hub.home);
      await c.line(roomSays(lang).ownNotDelivered, cur.thread);
      return;
    }
    if (!ok) {
      // D7's failure path: the request stays open, its card is offered again, the room is told.
      delete cur.pressed;
      writeRoom(ab.scope, ab.target, now, this.hub.home);
      await c.line(roomSays(lang).notDelivered, cur.thread);
      this.inFlight.delete(requestId);
      if (c.live()) await this.offer(c, cur);
      return;
    }
    cur.status = 'approved';
    // His words are in his Super's turn now; the room keeps no copy of them.
    if (cur.own) cur.words = ''; delete cur.context; delete cur.ownWords;
    // His first own message in this group: the group hears ONCE that his answers here are public
    // to it (a notice, never a lock: his tools and MCP stay open). Marked before it is said.
    const notice = cur.own && now.ownNoticed !== true;
    if (notice) now.ownNoticed = true;
    writeRoom(ab.scope, ab.target, now, this.hub.home);
    // A person's request is owed an answer in the room until a `room say` goes through: the Super is
    // reminded by its own owed turns, never the room by this server.
    const sup = !cur.own ? ab.superRef() : null;
    if (sup) await superRoomAsked(sup.root, sup.id, { request: requestId, room: title, gist: `${oneLine(title)} · ${oneLine(cur.authorLabel)}: ${oneLine(cur.summary === '—' ? cur.words : cur.summary, 200)}` });
    // The sign placed when the message arrived says it started (`received`; once per message). His
    // press on a card is said (the asker waited for it); a question the room agent could not answer
    // hears once that it was passed on (a card's request already heard it).
    if (!cur.own && cur.pressed?.via !== 'grant') await c.line(roomSays(lang).approved(owner), cur.thread);
    else if (cur.unanswered) await c.line(roomSays(lang).passedOn(owner, !!cur.thread), cur.thread);
    else if (cur.msgId) await this.received(c, cur);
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
    if (this.hub.now() - req.at > FOLLOW_UP_KEEP_MS || c.title() === null) return 'gone';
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
    if (this.hub.now() - req.at > FOLLOW_UP_KEEP_MS) return { ok: false, status: 404, error: 'unknown_request', message: 'no such group request (older than 3 days)' };
    if (!c.live()) return { ok: false, status: 410, error: 'group_gone', message: 'that group is no longer connected' };
    if (!c.fetchFile) return { ok: false, status: 400, error: 'not_slack', message: 'only a Slack request has files to fetch: a Telegram file arrives with its message, its path is in the turn' };
    const got = await c.fetchFile(fileId, { own: req.own === true, ...(req.thread ? { thread: req.thread } : {}), known: (req.files ?? []).map((f) => f.id), lang: keptLang(req) });
    return got.ok ? got : { ok: false, status: got.error === 'not_in_room' ? 403 : 502, error: got.error, message: got.message };
  }

  /**
   * `super room say <requestId> "<text>"` (G8): the approved request's own Super posts its result to
   * the request's room, once. Refused for any other Super, a request not approved (open, held,
   * refused) or already said (done), and a room no longer answering. Echoed to the owner privately.
   * G1b: a non-owner's result passes the egress judge against that person's lines; a fail, or any
   * file, opens a draft card instead (`pendingReview`).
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
    if (followUp && this.hub.now() - req.at > FOLLOW_UP_KEEP_MS) return { ok: false, status: 404, error: 'unknown_request', message: 'no such group request (older than 3 days)' };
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
    // G1b: the owner's Onayla approved the request, not this answer. A non-owner's result goes only
    // inside that person's lines (the egress judge), and a file only from a draft card's Gönder.
    if (!req.own) {
      this.saying.add(requestId);
      try {
        const personId = req.personId ?? (c.kind === 'telegram' ? tgPerson(req.authorId) : '');
        const p: PersonNow = personId ? await this.personNow(c, personId) : { status: 'asked', lines: [], domains: {} };
        const draft = [say, ...(spoken?.text ? [spoken.text] : [])].filter(Boolean).join('\n\n');
        const names = files.files.map((f) => f.file.name);
        const his = await ownerLangOf(ab.superRef());
        const v = names.length
          ? { pass: false, why: ROOM_LINES[his].whyFiles }
          : await judged(this.judge().egress({ person: req.authorLabel, lines: judgeLines(p), words: req.words, draft, lang: his }), EGRESS_FAILED);
        if (!v.pass) {
          await this.openDraft(c, {
            personId: personId || 'tg:0', label: req.authorLabel, words: [req.words], draft: say, why: v.why, lang: keptLang(req), requestId,
            files: files.files.map((f) => f.path), voice: spoken, ...(req.thread ? { thread: req.thread } : {}),
          });
          const now = readRoom(ab.scope, ab.target, c.key, this.hub.home);
          const cur = now.requests.find((q) => q.id === requestId);
          if (cur) { cur.status = 'done'; cur.words = ''; delete cur.context; cur.saidHash = sayHash; writeRoom(ab.scope, ab.target, now, this.hub.home); }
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
    const hash = createHash('sha256').update(JSON.stringify([say, spoken?.text ?? '', files.files.map((f) => f.file.name)])).digest('hex');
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
    if (c.voices && (r.ok || r.reason !== 'nothing_speakable')) await c.agent.notice('warn', (await this.ownerSays(c.agent)).voiceAsText(c.title() ?? '')).catch(() => undefined);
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
