/**
 * THE usage ledger: every number on the Stats screen comes out of this one file's rows.
 *
 * A row is what a transcript says a request cost, grouped by hour. Sleep, memory and limit hits
 * are marks ON those rows, never a second count, so nothing can be added twice. Eco's saving is
 * not here at all: it is an estimate and stays outside every total (usage-report.ts).
 *
 * ── Who ran a session ────────────────────────────────────────────────────────────────
 * A sandbox account's `projects/` is a SYMLINK to `~/.claude/projects`, so every account writes
 * into one folder and the folder says nothing about the account. What does: Claude Code makes
 * `<configDir>/session-env/<session id>/` for each session it runs there. Codex's shadow homes
 * link `sessions/` the same way, and a rollout carries `creator_account_id` instead. Roots are
 * walked by realpath so the shared folder is read once.
 *
 * ── The cache ────────────────────────────────────────────────────────────────────────
 * 14 GB of logs on the owner's Mac: `~/.dreamcontext/usage-scan-cache.json` holds each file's
 * rows, keyed by path + size + mtime, so only a changed file is read again. A log that is gone
 * keeps its rows: Claude Code prunes old transcripts and what they cost still happened.
 *
 * ── Dedupe across files ──────────────────────────────────────────────────────────────
 * The key is message.id + requestId across EVERY file, never per file: a resumed or forked
 * session can copy a message. Each file keeps a hash of the keys it counted, so a rescanned file
 * skips what another file already holds and each key is counted exactly once.
 *
 * The file holds numbers, session ids and working folders. No prompt, no reply: a prompt is a time
 * and who wrote it (rules in usage-readers.ts `humanTurn`, `firstTurnKind`). A record's uuid goes
 * in the same key list, so a forked session's copied prompts are counted once.
 */
import { closeSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { listClaudeAccounts } from './claude-accounts.js';
import {
  claudeInjection, claudeLimitHit, claudeSleepMark, claudeSuperSends, firstPromptText, firstTurnKind, humanTurn, initialCodexState,
  originOfFirstPrompt, parseClaudeRecord, turnKind, parseCodexRecord, type CodexScanState, type LimitHit, type PromptKind, type SessionOrigin, type UsageLine,
} from './usage-readers.js';
import { realPath } from './real-path.js';
import { heldModeFromTranscript } from '../server/chat-mode-drift.js';

export const LEDGER_VERSION = 3;
/** Rows older than this leave the cache: the widest range the screen shows is 90 days. */
const KEEP_MS = 100 * 86_400_000;
/** A sleep whose `done` never came stops claiming the chat's later turns after this long. */
const OPEN_SPAN_MS = 2 * 3_600_000;

/** [hour start ms, model index, fast?, input, cacheRead, cacheWrite, output, sleep span (-1 none),
 *  memory first read, memory carried, 1-hour cache writes (part of cacheWrite), index into
 *  `accounts`]. Positional: 100k rows must stay small on disk. */
export type LedgerRow = [number, number, 0 | 1, number, number, number, number, number, number, number, number, number];

/** [time ms, who wrote it, index into `accounts`]. Times only, never the words. */
export type LedgerPrompt = [number, PromptKind, number];

export interface LedgerFile {
  s: number;
  m: number;
  tool: 'claude' | 'codex' | 'antigravity';
  session: string;
  cwd: string;
  /** A sub-agent's file: its `agentType` and the effort it ran at (`agent-*.meta.json`). */
  agent?: string;
  effort?: string;
  origin?: 'sleep' | 'automation';
  /** Account id (`primary` included) or Codex's creator id. Absent = nothing says who. */
  account?: string;
  /** A session that moved accounts mid-way (the auto-switch at a limit): [from ms, account],
   *  oldest first. A row names its entry at index 11 and a hit carries its own `account`, both
   *  decided request by request while scanning; `account` is the last entry. */
  accounts?: Array<[number, string]>;
  first: number;
  last: number;
  reqs: number;
  /** Context size of the first and last request: all input the model read for it. */
  ctx0: number;
  ctx1: number;
  rows: LedgerRow[];
  /** In-chat sleeps: [start ms, end ms or 0]. Row index 7 points here. */
  spans: Array<[number, number]>;
  hits: Array<LimitHit & { account?: string }>;
  snapshots: number;
  recalls: number;
  /** A main session's prompts, as first read. An adopted chat's `owner` entry may be a Super send. */
  prompts: LedgerPrompt[];
  /** A Super session's `super send` calls: [time ms, child id as written]. */
  sends: Array<[number, string]>;
  /** base64 of the Float64 hashes of the keys this file counted. */
  keys: string;
  /** A main Claude session's chat mode, read from its system-prompt snapshot and the mode notes
   *  after it (`heldModeFromTranscript`); `''` = read, no snapshot. Absent = not read yet (an
   *  entry from before this field: {@link backfillSessionFacts} reads it once). */
  mode?: string;
  /** Its first turn is a context handoff's continue prompt (`Handoff: `), so it continues another
   *  session. `false` = read, it does not. Absent = not read yet. */
  handoffOpening?: boolean;
}

export interface Ledger {
  version: number;
  models: string[];
  files: Record<string, LedgerFile>;
}

export interface ScanProgress { done: number; total: number }

export interface ScanRoot { dir: string; tool: 'claude' | 'codex' | 'antigravity' }

function emptyLedger(): Ledger { return { version: LEDGER_VERSION, models: [], files: {} }; }

export function ledgerPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'usage-scan-cache.json');
}

/** 53-bit string hash (cyrb53, public domain). Fits a double, so a key costs 8 bytes. */
export function hashKey(s: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

const encodeKeys = (keys: number[]): string => Buffer.from(new Float64Array(keys).buffer).toString('base64');

function decodeKeys(s: string): Float64Array {
  if (!s) return new Float64Array(0);
  const b = Buffer.from(s, 'base64');
  const out = new Float64Array(b.length >> 3);
  for (let i = 0; i < out.length; i++) out[i] = b.readDoubleLE(i * 8);
  return out;
}

export function loadLedger(home: string = homedir()): Ledger {
  try {
    const raw = JSON.parse(readFileSync(ledgerPath(home), 'utf-8')) as Ledger;
    return raw?.version === LEDGER_VERSION && raw.files && Array.isArray(raw.models) ? raw : emptyLedger();
  } catch {
    return emptyLedger();
  }
}

function saveLedger(ledger: Ledger, home: string): void {
  const file = ledgerPath(home);
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(ledger), { mode: 0o600 });
    renameSync(tmp, file);
  } catch { /* no cache this time: the next open reads the logs again */ }
}

/** Every folder holding logs, each once: an account's `projects/` is usually a link to the same one. */
export function ledgerRoots(home: string = homedir()): ScanRoot[] {
  const roots: ScanRoot[] = [];
  const seen = new Set<string>();
  const add = (dir: string, tool: ScanRoot['tool']) => {
    let real: string;
    try { real = realPath(dir); } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    roots.push({ dir: real, tool });
  };
  add(join(home, '.claude', 'projects'), 'claude');
  let accounts: ReturnType<typeof listClaudeAccounts> = [];
  try { accounts = listClaudeAccounts(home); } catch { /* the default folder still counts */ }
  for (const a of accounts) if (a.configDir) add(join(a.configDir, 'projects'), 'claude');
  add(join(home, '.codex', 'sessions'), 'codex');
  add(join(home, '.codex', 'archived_sessions'), 'codex');
  // Antigravity: the transcripts Stop writes from each conversation (antigravity-conversation.ts),
  // in Claude's line shape with the agent's own token counts. No model name rides along.
  add(join(home, '.dreamcontext', 't3', 'transcripts'), 'antigravity');
  return roots;
}

interface FoundLog { path: string; tool: ScanRoot['tool']; size: number; mtime: number; ino: number }

async function walk(dir: string, out: FoundLog[], tool: ScanRoot['tool']): Promise<void> {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, out, tool);
    else if (e.isFile() && e.name.endsWith('.jsonl')) {
      try { const st = await stat(p); out.push({ path: p, tool, size: st.size, mtime: st.mtimeMs, ino: st.ino }); } catch { /* gone mid-walk */ }
    }
  }
}

/**
 * Session id → the accounts it ran on, from each config dir's `session-env/`: oldest first, each
 * from the moment its folder was born. One session can hold several: the auto-switch resumes it
 * on the next account at a limit, so the tokens before the switch belong to the first account.
 */
export function sessionAccounts(home: string = homedir()): Map<string, Array<[number, string]>> {
  const out = new Map<string, Array<[number, string]>>();
  const read = (configDir: string, account: string) => {
    const dir = join(configDir, 'session-env');
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      let at = 0;
      try { at = lstatSync(join(dir, name)).birthtimeMs; } catch { continue; }
      const list = out.get(name) ?? [];
      list.push([at, account]);
      out.set(name, list);
    }
  };
  let accounts: ReturnType<typeof listClaudeAccounts> = [];
  try { accounts = listClaudeAccounts(home); } catch { /* the default folder still answers */ }
  const primary = accounts.find((a) => a.configDir === null);
  read(join(home, '.claude'), primary?.id ?? 'primary');
  for (const a of accounts) if (a.configDir) read(a.configDir, a.id);
  for (const list of out.values()) list.sort((x, y) => x[0] - y[0]);
  return out;
}

/** Which entry held the session at `ts`. Before the first switch it is the first one. */
export function accountIndexAt(list: Array<[number, string]> | undefined, ts: number): number {
  if (!list) return 0;
  let at = 0;
  list.forEach(([from], i) => { if (from <= ts) at = i; });
  return at;
}

/** Who a row's tokens belong to. */
export function rowAccount(file: Pick<LedgerFile, 'account' | 'accounts'>, row: LedgerRow): string | undefined {
  return file.accounts?.[row[11]]?.[1] ?? file.account;
}

interface SubagentMeta { agentType?: string; effort?: string }

function readMeta(path: string): SubagentMeta {
  try {
    const raw = JSON.parse(readFileSync(path.replace(/\.jsonl$/, '.meta.json'), 'utf-8')) as Record<string, unknown>;
    return {
      ...(typeof raw.agentType === 'string' ? { agentType: raw.agentType } : {}),
      ...(typeof raw.effort === 'string' ? { effort: raw.effort } : {}),
    };
  } catch {
    return {};
  }
}

const hourOf = (ts: number): number => Math.floor(ts / 3_600_000) * 3_600_000;

interface ScanContext { intern: (m: string) => number; seen: Set<number>; sessions: Map<string, Array<[number, string]>> }

/**
 * One log's scan as a stepper (perf sweep K4, C6): `feed` each line, `result` the entry so far. A full scan
 * is a fresh stepper fed from byte 0, so the resumed scan of a grown log (fed only the new lines) runs the
 * same code over the same state. `result` copies what it returns and can be called again after more lines.
 */
interface FileScan {
  feed: (line: Buffer) => void;
  result: (size: number, mtime: number) => LedgerFile;
  /** Point the next lines at this scan's context (a resumed scan runs inside a later scan). */
  use: (ctx: ScanContext) => void;
  /** The keys counted so far (they join `seen` before a resumed scan's other files). */
  counted: () => readonly number[];
  /** Whether `sessions` gives this log the account list its rows were read against (a resume needs the same one). */
  sameAccounts: (sessions: ScanContext['sessions']) => boolean;
  /** Rough bytes this state holds, for the cursor pool. */
  weight: () => number;
}

function createFileScan(path: string, tool: ScanRoot['tool'], initialCtx: ScanContext): FileScan {
  let ctx = initialCtx;
  const isSub = /[/\\]subagents[/\\]agent-[^/\\]+\.jsonl$/.test(path);
  const meta = isSub ? readMeta(path) : {};
  const session = isSub ? basename(dirname(dirname(path))) : basename(path, '.jsonl');
  const file: LedgerFile = {
    s: 0, m: 0, tool, session, cwd: '', first: 0, last: 0, reqs: 0, ctx0: 0, ctx1: 0,
    rows: [], spans: [], hits: [], snapshots: 0, recalls: 0, prompts: [], sends: [], keys: '',
    ...(meta.agentType ? { agent: meta.agentType } : {}), ...(meta.effort ? { effort: meta.effort } : {}),
  };
  const rowsByKey = new Map<string, LedgerRow>();
  const counted: number[] = [];
  // Each key's row and largest output: the first record of a message holds a partial
  // `output_tokens`, so the repeats may only ever raise that one number.
  const localSeen = new Map<number, { row: LedgerRow; output: number }>();
  const heldBy = tool === 'claude' ? ctx.sessions.get(session) : undefined;
  const codex: CodexScanState = initialCodexState();
  let origin: SessionOrigin = null;
  let promptRead = isSub;
  let openSpan = -1;
  let pendingMem = 0;
  let carriedMem = 0;
  let sessionKind: PromptKind | null = null;
  const promptIds = new Set<number>();
  const sendCalls = new Set<string>();
  const facts = tool === 'claude' && !isSub ? sessionFactsReader() : null;

  const addPrompt = (rec: Record<string, unknown>) => {
    const turn = humanTurn(rec);
    if (!turn) return;
    if (turn.uuid !== null) {
      const id = hashKey(`prompt:${turn.uuid}`);
      if (promptIds.has(id) || ctx.seen.has(id)) return;
      promptIds.add(id);
      counted.push(id);
    }
    const first = sessionKind === null;
    if (first) sessionKind = firstTurnKind(turn, origin);
    const kind = first ? (sessionKind as PromptKind) : turnKind(turn, sessionKind as PromptKind, origin);
    file.prompts.push([turn.ts, kind, accountIndexAt(heldBy, turn.ts)]);
  };

  const count = (line: UsageLine) => {
    let hash: number | null = null;
    if (line.dedupeKey !== null) {
      hash = hashKey(line.dedupeKey);
      const mine = localSeen.get(hash);
      if (mine) {
        if (line.totals.output > mine.output) { mine.row[6] += line.totals.output - mine.output; mine.output = line.totals.output; }
        return;
      }
      if (ctx.seen.has(hash)) return;
      counted.push(hash);
    }
    if (openSpan >= 0 && line.ts - file.spans[openSpan][0] > OPEN_SPAN_MS) openSpan = -1;
    const model = ctx.intern(line.model);
    const hour = hourOf(line.ts);
    const fast: 0 | 1 = line.speed === 'fast' ? 1 : 0;
    const who = accountIndexAt(heldBy, line.ts);
    const key = `${hour}|${model}|${fast}|${openSpan}|${who}`;
    let row = rowsByKey.get(key);
    if (!row) { row = [hour, model, fast, 0, 0, 0, 0, openSpan, 0, 0, 0, who]; rowsByKey.set(key, row); }
    const t = line.totals;
    row[3] += t.input; row[4] += t.cacheRead; row[5] += t.cacheWrite; row[6] += t.output; row[10] += t.cacheWrite1h ?? 0;
    if (hash !== null) localSeen.set(hash, { row, output: t.output });
    row[8] += pendingMem; row[9] += carriedMem;
    carriedMem += pendingMem;
    pendingMem = 0;
    if (!file.first) file.first = line.ts;
    file.last = Math.max(file.last, line.ts);
    file.reqs += 1;
    const context = t.input + t.cacheRead + t.cacheWrite;
    if (!file.ctx0) file.ctx0 = context;
    file.ctx1 = context;
  };

  const claudeLine = (b: Buffer) => {
    facts?.line(b);
    const usage = b.includes('"usage"');
    const hook = !usage && b.includes('"hook_success"');
    const compact = !usage && !hook && b.includes('"compact_boundary"');
    // A tool result is most of a log and never a prompt: its raw key means no parse. In a person's
    // text the same word has escaped quotes, so it cannot match.
    const user = !isSub && b.includes('"type":"user"') && !b.includes('"tool_use_id"');
    if (!usage && !hook && !compact && !user) return;
    let rec: Record<string, unknown>;
    try { rec = JSON.parse(b.toString('utf-8')) as Record<string, unknown>; } catch { return; }
    if (!file.cwd && typeof rec.cwd === 'string') file.cwd = rec.cwd;
    if (user) {
      if (!promptRead) {
        const text = firstPromptText(rec);
        if (text !== null) { promptRead = true; origin = originOfFirstPrompt(text); }
      }
      addPrompt(rec);
    }
    if (compact) { if (rec.subtype === 'compact_boundary') carriedMem = 0; return; }
    if (hook) {
      const inj = claudeInjection(rec);
      if (inj) { pendingMem += inj.tokens; if (inj.kind === 'snapshot') file.snapshots += 1; else file.recalls += 1; }
      return;
    }
    const hit = claudeLimitHit(rec);
    if (hit !== null) {
      const who = heldBy?.[accountIndexAt(heldBy, hit.ts)]?.[1];
      file.hits.push(who ? { ...hit, account: who } : hit);
      return;
    }
    if (b.includes('super send')) {
      const at = Date.parse(String(rec.timestamp));
      for (const [id, child] of claudeSuperSends(rec)) {
        if (Number.isFinite(at) && !sendCalls.has(`${id}|${child}`)) { sendCalls.add(`${id}|${child}`); file.sends.push([at, child]); }
      }
    }
    const mark = claudeSleepMark(rec);
    if (mark === 'start' && openSpan < 0) {
      const at = Date.parse(String(rec.timestamp));
      if (Number.isFinite(at)) { file.spans.push([at, 0]); openSpan = file.spans.length - 1; }
    }
    const line = parseClaudeRecord(rec);
    if (line) count(line);
    if (mark === 'done' && openSpan >= 0) {
      const at = Date.parse(String(rec.timestamp));
      file.spans[openSpan][1] = Number.isFinite(at) ? at : file.last;
      openSpan = -1;
    }
  };

  const codexLine = (b: Buffer) => {
    if (!b.includes('"token_count"') && !b.includes('"session_meta"') && !b.includes('"turn_context"') && !b.includes('"thread_settings_applied"')) return;
    let rec: Record<string, unknown>;
    try { rec = JSON.parse(b.toString('utf-8')) as Record<string, unknown>; } catch { return; }
    const line = parseCodexRecord(rec, codex);
    if (line) count(line);
  };

  const onLine = tool === 'codex' ? codexLine : claudeLine;
  const heldKey = JSON.stringify(heldBy ?? null);

  return {
    feed: onLine,
    use(next: ScanContext) { ctx = next; },
    counted: () => counted,
    sameAccounts: (sessions) => JSON.stringify((tool === 'claude' ? sessions.get(session) : undefined) ?? null) === heldKey,
    weight: () => 200 * rowsByKey.size + 64 * localSeen.size + 16 * counted.length + 32 * (file.prompts.length + file.sends.length + file.spans.length + file.hits.length) + 4096,
    result(size: number, mtime: number): LedgerFile {
      const out: LedgerFile = {
        ...file,
        s: size,
        m: mtime,
        spans: file.spans.map((s) => [s[0], s[1]] as [number, number]),
        hits: file.hits.map((h) => ({ ...h })),
        prompts: file.prompts.map((p) => [...p] as LedgerPrompt),
        sends: file.sends.map((s) => [...s] as [number, string]),
      };
      if (tool === 'codex') {
        if (codex.sessionId) out.session = codex.sessionId;
        out.cwd = codex.cwd;
        if (codex.creator) out.account = codex.creator;
      }
      if (origin) out.origin = origin;
      if (facts) Object.assign(out, facts.result());
      for (const h of counted) ctx.seen.add(h);
      out.keys = encodeKeys(counted);
      // Copies: the stepper keeps adding to its own rows when the log grows again.
      out.rows = [...rowsByKey.values()].map((r) => [...r] as LedgerRow);
      return out;
    },
  };
}

/** Feed `scan` the lines of `path` from byte `start`. Null on a read error; `endsWithNewline` false when the last line had none. */
async function feedFrom(path: string, start: number, scan: FileScan): Promise<{ offset: number; endsWithNewline: boolean } | null> {
  let read = 0;
  let tail: Buffer = Buffer.alloc(0);
  try {
    for await (const chunk of createReadStream(path, { start, highWaterMark: 1 << 20 })) {
      const b = tail.length ? Buffer.concat([tail, chunk as Buffer]) : (chunk as Buffer);
      let from = 0;
      let nl: number;
      while ((nl = b.indexOf(10, from)) >= 0) {
        scan.feed(b.subarray(from, nl));
        from = nl + 1;
      }
      read += (chunk as Buffer).length;
      bytesRead += (chunk as Buffer).length;
      tail = b.subarray(from);
    }
  } catch {
    return null;
  }
  const offset = start + read - tail.length;
  if (tail.length) scan.feed(tail);
  return { offset, endsWithNewline: tail.length === 0 };
}

/** Read one log start to end. Yields to the event loop between chunks, so a scan never blocks the server. */
async function scanFile(path: string, tool: ScanRoot['tool'], size: number, mtime: number, ctx: ScanContext): Promise<LedgerFile | null> {
  const scan = createFileScan(path, tool, ctx);
  const r = await feedFrom(path, 0, scan);
  return r === null ? null : scan.result(size, mtime);
}

/** The continue prompt's opening (`handoffContinuePrompt`, both kinds). */
const HANDOFF_OPENING = 'Handoff: ';

/**
 * A main session's mode and handoff opening, read line by line while the file streams: only the
 * last system-prompt snapshot and the lines after it that can move the mode are kept (a few KB),
 * never the whole transcript.
 */
function sessionFactsReader(): { line: (b: Buffer) => void; result: () => { mode: string; handoffOpening: boolean } } {
  let modeLines: string[] = [];
  let opening: boolean | null = null;
  return {
    line(b: Buffer) {
      if (b.includes('"prompt_snapshot"')) { modeLines = [b.toString('utf-8')]; return; }
      if (modeLines.length > 0 && (b.includes('"compact_boundary"') || (b.includes('"hook_additional_context"') && b.includes('dreamcontext-chat-mode:')))) {
        modeLines.push(b.toString('utf-8'));
        return;
      }
      if (opening === null && b.includes('"type":"user"') && !b.includes('"tool_use_id"')) {
        let rec: Record<string, unknown>;
        try { rec = JSON.parse(b.toString('utf-8')) as Record<string, unknown>; } catch { return; }
        // The raw first text: `humanTurn` drops a continue prompt as a server turn on purpose.
        if (rec.isMeta === true || rec.isSidechain === true || rec.toolUseResult !== undefined) return;
        const text = firstPromptText(rec)?.trimStart();
        if (text && !text.startsWith('/') && !text.startsWith('<')) opening = text.startsWith(HANDOFF_OPENING);
      }
    },
    result() {
      const held = modeLines.length ? heldModeFromTranscript(modeLines.join('\n')) : null;
      return { mode: held ? held.held : '', handoffOpening: opening === true };
    },
  };
}

/**
 * Entries scanned before `mode` / `handoffOpening` existed: read each main Claude file still on
 * disk ONCE and store a value or the sentinel (`''`, `false`), so no file is read for this again.
 * Unchanged files only (a changed one is rescanned whole anyway). Returns whether any entry moved.
 */
export async function backfillSessionFacts(ledger: Ledger): Promise<boolean> {
  let changed = false;
  for (const [path, entry] of Object.entries(ledger.files)) {
    if (entry.tool !== 'claude' || entry.agent || (entry.mode !== undefined && entry.handoffOpening !== undefined)) continue;
    const facts = sessionFactsReader();
    try {
      let tail: Buffer = Buffer.alloc(0);
      for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) {
        const b = tail.length ? Buffer.concat([tail, chunk as Buffer]) : (chunk as Buffer);
        let start = 0;
        let nl: number;
        while ((nl = b.indexOf(10, start)) >= 0) { facts.line(b.subarray(start, nl)); start = nl + 1; }
        tail = b.subarray(start);
      }
      if (tail.length) facts.line(tail);
      Object.assign(entry, facts.result());
    } catch {
      // Pruned or unreadable: the sentinel, so it is never tried again.
      entry.mode ??= '';
      entry.handoffOpening ??= false;
    }
    changed = true;
  }
  return changed;
}

// ── One scan at a time ───────────────────────────────────────────────────────────────

interface LedgerState {
  ledger: Ledger | null; running: Promise<void> | null; progress: ScanProgress | null; finishedAt: number;
  /** The kept ledger holds changes not yet on disk. */
  dirty: boolean;
  /** When the ledger file was last written by this process (0: never). */
  savedAt: number;
  /** Where each recently scanned log was read up to, so a grown log is read from there (C6). Memory only. */
  cursors: Map<string, ScanCursor>;
}

/** A scan stopped at a line end: the next scan of the same file may go on from `offset`. */
interface ScanCursor { ino: number; offset: number; headHash: string; scan: FileScan }

/** The cursor pool's bound, in the steppers' estimated bytes; the oldest cursor goes first. */
export const CURSOR_POOL_BYTES = 32 * 1024 * 1024;
const HEAD_BYTES = 4096;

/** sha1 of the bytes just before `offset` (up to 4 KB), or null when they cannot be read or the last is no line end. */
function headHashAt(path: string, offset: number): string | null {
  if (offset <= 0) return null;
  const len = Math.min(HEAD_BYTES, offset);
  const buf = Buffer.alloc(len);
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    let got = 0;
    while (got < len) {
      const n = readSync(fd, buf, got, len - got, offset - len + got);
      if (n <= 0) return null;
      got += n;
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* closed */ }
  }
  if (buf[len - 1] !== 10) return null;
  return createHash('sha1').update(buf).digest('hex');
}

function poolCursor(cursors: Map<string, ScanCursor>, path: string, cursor: ScanCursor): void {
  cursors.delete(path);
  cursors.set(path, cursor);
  let total = 0;
  for (const c of cursors.values()) total += c.scan.weight();
  for (const [p, c] of cursors) {
    if (total <= CURSOR_POOL_BYTES) break;
    total -= c.scan.weight();
    cursors.delete(p);
  }
}

/** Test seam: bytes read by scans since the last call (C6 acceptance: a resumed scan reads only the new tail). */
let bytesRead = 0;
export function takeScanBytesRead(): number { const n = bytesRead; bytesRead = 0; return n; }

/** The ledger file is written at most this often (plan canli-veri-katmani C10): it is the whole
 *  ledger, megabytes, and a live transcript changes it on every scan. Unsaved changes cost only a
 *  re-read of those logs after a restart. */
export const LEDGER_SAVE_EVERY_MS = 5 * 60_000;

const states = new Map<string, LedgerState>();

function stateFor(home: string): LedgerState {
  let s = states.get(home);
  if (!s) { s = { ledger: null, running: null, progress: null, finishedAt: 0, dirty: false, savedAt: 0, cursors: new Map() }; states.set(home, s); }
  return s;
}

export function currentLedger(home: string = homedir()): Ledger {
  const s = stateFor(home);
  if (!s.ledger) s.ledger = loadLedger(home);
  return s.ledger;
}

export function scanProgress(home: string = homedir()): ScanProgress | null {
  return stateFor(home).progress;
}

/** Bring the ledger up to date. A second caller joins the scan already running. */
export function scanLedger(home: string = homedir(), roots: ScanRoot[] = ledgerRoots(home)): Promise<void> {
  const state = stateFor(home);
  if (state.running) return state.running;
  // Said at once: the first read must already know a scan is on, or the screen would not ask again.
  state.progress = { done: 0, total: 0 };
  state.running = runScan(home, roots, state).finally(() => {
    state.running = null;
    state.progress = null;
    state.finishedAt = Date.now();
  });
  return state.running;
}

/** A read of the screen starts a scan at most this often. */
export const SCAN_EVERY_MS = 60_000;

/** Called on each read of the screen: starts a scan in the background, never waits for it. */
export function freshenLedger(home: string = homedir()): void {
  const state = stateFor(home);
  if (state.running || Date.now() - state.finishedAt < SCAN_EVERY_MS) return;
  void scanLedger(home).catch(() => { /* the last ledger stays on screen */ });
}

async function runScan(home: string, roots: ScanRoot[], state: LedgerState): Promise<void> {
  const ledger = currentLedger(home);
  const found: FoundLog[] = [];
  for (const root of roots) await walk(root.dir, found, root.tool);
  // Oldest first, so the first copy of a message keeps it, as T3's readdir order does.
  found.sort((a, b) => a.mtime - b.mtime);
  const keepFrom = Date.now() - KEEP_MS;
  const stale = found.filter((f) => {
    if (f.mtime < keepFrom) return false; // out of every range, and its entry is gone: never reread
    const c = ledger.files[f.path];
    return !c || c.s !== f.size || c.m !== f.mtime;
  });

  const accounts = sessionAccounts(home);
  // A cursor of a log no longer on disk (or no longer read) is dropped: the pool holds live logs only.
  const foundPaths = new Set(found.map((f) => f.path));
  for (const p of [...state.cursors.keys()]) if (!foundPaths.has(p)) state.cursors.delete(p);
  if (stale.length > 0) {
    state.progress = { done: 0, total: stale.length };
    const staleSet = new Set(stale.map((f) => f.path));
    const seen = new Set<number>();
    for (const [path, entry] of Object.entries(ledger.files)) {
      if (staleSet.has(path)) continue;
      for (const k of decodeKeys(entry.keys)) seen.add(k);
    }
    // A grown log goes on from where its last scan stopped: same inode, not shorter, and the 4 KB
    // before that point unchanged. Its keys so far join `seen` first, like an unchanged file's.
    const resume = new Map<string, ScanCursor>();
    for (const f of stale) {
      const c = state.cursors.get(f.path);
      if (!c) continue;
      state.cursors.delete(f.path);
      if (c.ino !== f.ino || f.size < c.offset || !c.scan.sameAccounts(accounts)) continue;
      if (headHashAt(f.path, c.offset) !== c.headHash) continue;
      resume.set(f.path, c);
      for (const k of c.scan.counted()) seen.add(k);
    }
    const index = new Map(ledger.models.map((m, i) => [m, i]));
    const intern = (m: string): number => {
      let i = index.get(m);
      if (i === undefined) { i = ledger.models.length; ledger.models.push(m); index.set(m, i); }
      return i;
    };
    for (const f of stale) {
      const ctx: ScanContext = { intern, seen, sessions: accounts };
      const held = resume.get(f.path);
      const scan = held ? held.scan : createFileScan(f.path, f.tool, ctx);
      if (held) scan.use(ctx);
      const read = await feedFrom(f.path, held ? held.offset : 0, scan);
      const entry = read === null ? null : scan.result(f.size, f.mtime);
      if (read && read.endsWithNewline) {
        const headHash = headHashAt(f.path, read.offset);
        if (headHash) poolCursor(state.cursors, f.path, { ino: f.ino, offset: read.offset, headHash, scan });
      }
      if (entry) {
        // Codex lines have no key: a rollout moved to `archived_sessions` is the same requests.
        if (entry.tool === 'codex') {
          for (const [path, other] of Object.entries(ledger.files)) {
            if (path !== f.path && other.tool === 'codex' && other.session === entry.session) delete ledger.files[path];
          }
        }
        ledger.files[f.path] = entry;
      }
      state.progress = { done: state.progress.done + 1, total: stale.length };
    }
  }

  // Sessions Claude Code has pruned keep the account they were first seen on.
  let changed = stale.length > 0;
  if (await backfillSessionFacts(ledger)) changed = true;
  const cutoff = Date.now() - KEEP_MS;
  for (const [path, entry] of Object.entries(ledger.files)) {
    if (entry.last && entry.last < cutoff) { delete ledger.files[path]; changed = true; continue; }
    if (entry.tool !== 'claude') continue;
    const list = accounts.get(entry.session);
    if (!list) continue;
    // A row and a hit point into this list, so it only ever grows at the end: an account leaving
    // the register or a pruned folder must not move what was already counted.
    const held = entry.accounts ?? (entry.account ? [[0, entry.account] as [number, string]] : []);
    const merged = held.length ? [...held, ...list.filter(([, id]) => !held.some(([, o]) => o === id))] : list;
    const last = merged[merged.length - 1][1];
    const moved = merged.length > 1 ? merged : undefined;
    if (entry.account !== last || (moved && JSON.stringify(entry.accounts) !== JSON.stringify(moved))) {
      entry.account = last;
      if (moved) entry.accounts = moved;
      changed = true;
    }
  }
  if (changed) state.dirty = true;
  const now = Date.now();
  if (state.dirty && now - state.savedAt >= LEDGER_SAVE_EVERY_MS) {
    saveLedger(ledger, home);
    state.dirty = false;
    state.savedAt = now;
  }
}

export function ledgerFileExists(home: string = homedir()): boolean {
  return existsSync(ledgerPath(home));
}

/** Newest log time on disk, for the "as of" line. */
export function ledgerAsOf(home: string = homedir()): number | null {
  try { return statSync(ledgerPath(home)).mtimeMs; } catch { return null; }
}
