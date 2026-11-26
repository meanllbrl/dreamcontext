// C3 Evidence, the mechanical part ($0, no model call): what a session shows about one owner turn.
// From the turn to the owner's next turn in the same session, sub-agent files included:
//   - skill calls (`Skill` tool) -> a trace skill; the next owner turn starting with `/name`, or naming a
//     known skill after the agent acted without it -> an incident skill;
//   - file candidates: a `Read` (or a read-only shell command) of a path under a registered vault's brain
//     folder (session digests, tmp and session records excluded), and the files opened after the agent's
//     own `dreamcontext memory recall "<q>"` (an `agent-search`);
//   - whether the live hook had delivered each file on that turn (the transcript's own hook record);
//   - silence: his words are a filler and the window opened no brain file.
// The hindsight labeller (hindsight.ts) grades the candidates; nothing here decides a must.
//
// Exports (stable):
//   TLine, readLines(text), linesOfFile(path, host)    transcript lines (a Codex rollout through the product's reader)
//   SessionTurn, sessionTurns(lines)                     every owner prompt line: raw, at, prior since the last start
//   BrainPlace, brainRel(path, places, cwd?)             an absolute (or `_dream_context/`-relative) path -> { vault, rel }
//   isExcludedRel(rel)                                   digests, tmp, session records: never a candidate
//   Window, windowOf(lines, from, to, extra?)            tool evidence between two line indexes (+ sub-agent lines by time)
//   liveDelivered(stdout, vault)                         the files the live hook printed, or null when unknown
//   skillIncident(nextOwnText, known, called)            the skill he had to name himself, or null
//   replyOf(window)                                      the agent's final reply text in the window

import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { codexRolloutToClaudeJsonl } from '../../../src/lib/codex-rollout.js';
import { parseDelivery } from './parse-delivery.js';
import { isProblem, type Prior } from './schema.js';

export interface TLine {
  type?: string; subtype?: string; uuid?: string; isMeta?: boolean; isSidechain?: boolean; timestamp?: string;
  message?: { role?: string; content?: unknown };
  attachment?: { type?: string; hookEvent?: string; hookName?: string; stdout?: string; content?: unknown; exitCode?: number };
  [k: string]: unknown;
}

export function readLines(text: string): TLine[] {
  const out: TLine[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const v = JSON.parse(line) as unknown; if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v as TLine); } catch { /* torn */ }
  }
  return out;
}

// ─── bounded reading ────────────────────────────────────────────────────────
//
// A preserved store holds thousands of transcripts and single files of 200 MB and more (sub-agent
// files full of tool output). Memory must be bounded by one session, never the store: a file is read
// in fixed chunks, each line parsed and cut down at once to the fields this lane reads (`slimLine`),
// so neither the whole raw text nor the full parsed objects are ever held.

/** Longest command kept from a tool call (commandText, the recall query and read paths sit at its start). */
export const COMMAND_MAX = 20_000;
/** Longest text block kept (an owner prompt is kept whole: raw must be byte-equal; agent text is capped). */
export const AGENT_TEXT_MAX = 20_000;
export const CHUNK_BYTES = 8 * 1024 * 1024;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function slimInput(input: unknown): Record<string, unknown> {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of ['file_path', 'skill', 'name']) if (typeof i[k] === 'string') out[k] = i[k];
  if (typeof i.command === 'string') out.command = i.command.length > COMMAND_MAX ? i.command.slice(0, COMMAND_MAX) : i.command;
  return out;
}

/**
 * Only what sessionTurns, windowOf, promptOf, liveDelivered and mineAll read: line type and flags, time,
 * uuid, cwd; user text blocks (whole), image and tool_result markers (no content); assistant text (capped)
 * and tool calls (name, file_path, skill, command); the hook record's event, name and stdout.
 */
export function slimLine(v: Record<string, unknown>): TLine {
  const out: TLine = {};
  for (const k of ['type', 'subtype', 'uuid', 'timestamp', 'cwd'] as const) { const s = str(v[k]); if (s !== undefined) out[k] = s; }
  if (v.isMeta === true) out.isMeta = true;
  if (v.isSidechain === true) out.isSidechain = true;
  const m = v.message as { role?: unknown; content?: unknown } | undefined;
  if (m && typeof m === 'object') {
    const role = str(m.role);
    const user = v.type === 'user';
    let content: unknown;
    if (typeof m.content === 'string') content = user ? m.content : m.content.slice(0, AGENT_TEXT_MAX);
    else if (Array.isArray(m.content)) {
      content = m.content.flatMap((b) => {
        if (!b || typeof b !== 'object') return [];
        const bb = b as Record<string, unknown>;
        if (bb.type === 'text') { const t = String(bb.text ?? ''); return [{ type: 'text', text: user ? t : t.slice(0, AGENT_TEXT_MAX) }]; }
        if (bb.type === 'image' || bb.type === 'tool_result') return [{ type: bb.type }];
        if (bb.type === 'tool_use') return [{ type: 'tool_use', name: bb.name, input: slimInput(bb.input) }];
        return [];
      });
    }
    out.message = { ...(role ? { role } : {}), content };
  }
  const a = v.attachment as Record<string, unknown> | undefined;
  if (a && typeof a === 'object') {
    out.attachment = {};
    for (const k of ['type', 'hookEvent', 'hookName'] as const) { const s = str(a[k]); if (s !== undefined) out.attachment[k] = s; }
    // The hook's stdout only for the prompt hook (liveDelivered reads it); other hooks' output is dropped.
    if (a.hookEvent === 'UserPromptSubmit' && typeof a.stdout === 'string') out.attachment.stdout = a.stdout;
  }
  return out;
}

const parseSlim = (line: string, into: TLine[]): void => {
  if (!line.trim()) return;
  try { const v = JSON.parse(line) as unknown; if (v && typeof v === 'object' && !Array.isArray(v)) into.push(slimLine(v as Record<string, unknown>)); } catch { /* torn */ }
};

/** Every JSONL line of a file, read in chunks and slimmed as it goes (sync; bounded by the longest line). */
export function readSlimLines(path: string, chunk = CHUNK_BYTES): TLine[] {
  const out: TLine[] = [];
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(chunk);
    const dec = new StringDecoder('utf8');
    let rest = '';
    let pos = 0;
    for (;;) {
      const n = readSync(fd, buf, 0, chunk, pos);
      if (n <= 0) break;
      pos += n;
      const text = rest + dec.write(buf.subarray(0, n));
      const parts = text.split('\n');
      rest = parts.pop() ?? '';
      for (const l of parts) parseSlim(l, out);
    }
    parseSlim(rest + dec.end(), out);
  } finally { closeSync(fd); }
  return out;
}

/**
 * A transcript's lines, slimmed (`slimLine`). Claude files are read in chunks whatever their size. A
 * Codex rollout goes through the product's own reader (which needs the whole text); rollouts are small,
 * and the raw text is released as soon as it is converted.
 */
export function linesOfFile(path: string, host: 'claude' | 'codex', o: { chunk?: number } = {}): TLine[] {
  if (host === 'claude') return readSlimLines(path, o.chunk);
  let converted = codexRolloutToClaudeJsonl(readFileSync(path, 'utf-8'));
  const out: TLine[] = [];
  for (const l of converted.split('\n')) parseSlim(l, out);
  converted = '';
  return out;
}

// ─── owner prompt lines ─────────────────────────────────────────────────────

const MACHINE_PREFIX = /^\s*(<local-command-|<command-name>|<command-message>|Caveat: The messages below)/;

/** The prompt the hook received: every text block of the user line, joined as Claude Code joins them. */
export function promptOf(l: TLine): { raw: string; images: boolean } | null {
  if (l.type !== 'user' || l.isMeta || l.isSidechain || !l.message) return null;
  const c = l.message.content;
  let raw: string | null = null;
  let images = false;
  if (typeof c === 'string') raw = c;
  else if (Array.isArray(c)) {
    if (c.some((b) => b && typeof b === 'object' && (b as { type?: string }).type === 'tool_result')) return null;
    const texts = c.filter((b) => b && (b as { type?: string }).type === 'text').map((b) => String((b as { text?: unknown }).text ?? ''));
    images = c.some((b) => b && (b as { type?: string }).type === 'image');
    raw = texts.length ? texts.join('\n') : null;
  }
  if (raw === null || !raw.trim() || MACHINE_PREFIX.test(raw)) return null;
  return { raw, images };
}

const isBoundary = (l: TLine): boolean =>
  (l.type === 'system' && l.subtype === 'compact_boundary')
  || (l.type === 'attachment' && l.attachment?.hookEvent === 'SessionStart' && /:(compact|clear)$/.test(l.attachment.hookName ?? ''));

const isoOf = (t: string | undefined): string | null => {
  if (!t) return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

export interface SessionTurn {
  /** 0-based index among the session's owner prompt lines. */
  index: number;
  /** Index of the prompt line in `lines`. */
  line: number;
  at: string;
  uuid: string | null;
  raw: string;
  images: boolean;
  /** Earlier prompts since the last session start or compaction (the first carries `start: true`). */
  prior: Prior[];
  /** The live UserPromptSubmit hook's stdout for this prompt, or null when the transcript holds none. */
  hookStdout: string | null;
}

export function sessionTurns(lines: readonly TLine[]): SessionTurn[] {
  const out: SessionTurn[] = [];
  let run: Prior[] = [];
  let start = true;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (isBoundary(l)) { run = []; start = true; continue; }
    const p = promptOf(l);
    if (p === null) continue;
    const at = isoOf(l.timestamp);
    if (at === null) continue;
    let hookStdout: string | null = null;
    for (let j = i + 1; j < lines.length; j++) {
      const n = lines[j]!;
      if (n.type === 'assistant' || promptOf(n) !== null) break;
      const a = n.attachment;
      if (a?.hookEvent === 'UserPromptSubmit' && typeof a.stdout === 'string') { hookStdout = (hookStdout ?? '') + a.stdout; }
    }
    out.push({ index: out.length, line: i, at, uuid: typeof l.uuid === 'string' ? l.uuid : null, raw: p.raw, images: p.images, prior: run.slice(), hookStdout });
    run.push({ text: p.raw, at, start });
    start = false;
  }
  return out;
}

export const sessionStartOf = (lines: readonly TLine[]): string | null => {
  for (const l of lines) { const t = isoOf(l.timestamp); if (t) return t; }
  return null;
};

// ─── brain paths ────────────────────────────────────────────────────────────

export interface BrainPlace { vault: string; /** The vault's `_dream_context/` folder, resolved. */ brain: string; /** Other spellings of it (worktrees, links). */ aliases?: string[] }

/** Paths a candidate never is: session digests and records, tmp, caches, machine-local state. */
export const EXCLUDED_REL: readonly RegExp[] = [
  /^tmp\//, /^inbox\//, /^\.recall-cache\//, /^\.embeddings\//, /(^|\/)sessions?\//, /^state\/\.agent-sessions/, /^\.agent-sessions/,
  /^state\/\.[^/]+$/, /^\.[^/]+\.json$/, /\.jsonl$/, /(^|\/)session-digest/, /^core\/CHANGELOG\.json$/,
];
export const isExcludedRel = (rel: string): boolean => EXCLUDED_REL.some((re) => re.test(rel));

/** An absolute path under a registered brain folder -> its vault and `_dream_context/`-relative path. */
export function brainRel(path: string, places: readonly BrainPlace[], cwd?: string): { vault: string; rel: string } | null {
  let p = path.trim().replace(/^["']|["']$/g, '');
  if (!p) return null;
  if (p.startsWith('~/')) return null; // a home path in a tool call is resolved by the tool, not here
  if (!isAbsolute(p)) {
    if (!cwd) return null;
    p = resolve(cwd, p);
  }
  p = normalize(p);
  let best: { vault: string; rel: string; len: number } | null = null;
  for (const pl of places) {
    for (const root of [pl.brain, ...(pl.aliases ?? [])]) {
      const r = root.endsWith(sep) ? root : `${root}${sep}`;
      if (p.startsWith(r) && (!best || r.length > best.len)) best = { vault: pl.vault, rel: p.slice(r.length).split(sep).join('/'), len: r.length };
    }
  }
  if (!best) {
    // A worktree or copy of a vault: `<anything>/_dream_context/<rel>` of a session that ran in the vault.
    const m = /\/_dream_context\/(.+)$/.exec(p);
    if (m && cwd) {
      const own = places.find((pl) => pl.brain === join(cwd, '_dream_context'));
      if (own) return isExcludedRel(m[1]!) ? null : { vault: own.vault, rel: m[1]! };
    }
    return null;
  }
  return isExcludedRel(best.rel) ? null : { vault: best.vault, rel: best.rel };
}

// ─── the window between two owner turns ─────────────────────────────────────

export interface ToolUse { name: string; input: Record<string, unknown>; at: string | null }

export interface Window {
  tools: ToolUse[];
  /** The agent's text blocks, in order. */
  texts: string[];
}

function toolsOf(l: TLine): ToolUse[] {
  if (l.type !== 'assistant' || !l.message || !Array.isArray(l.message.content)) return [];
  const at = isoOf(l.timestamp);
  return (l.message.content as Array<Record<string, unknown>>)
    .filter((b) => b && b.type === 'tool_use' && typeof b.name === 'string')
    .map((b) => ({ name: b.name as string, input: (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>, at }));
}

/** Lines [from, to) of the session, plus the sub-agent lines stamped inside the turn's time span. */
export function windowOf(lines: readonly TLine[], from: number, to: number, extra: { lines: readonly TLine[]; fromAt: string; toAt: string | null } | null = null): Window {
  const w: Window = { tools: [], texts: [] };
  const take = (l: TLine): void => {
    w.tools.push(...toolsOf(l));
    if (l.type === 'assistant' && l.message && Array.isArray(l.message.content)) {
      const t = (l.message.content as Array<{ type?: string; text?: string }>).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n').trim();
      if (t && !l.isSidechain) w.texts.push(t);
    }
  };
  for (let i = from; i < Math.min(to, lines.length); i++) take(lines[i]!);
  if (extra) {
    const a = Date.parse(extra.fromAt);
    const b = extra.toAt ? Date.parse(extra.toAt) : Infinity;
    for (const l of extra.lines) {
      const t = isoOf(l.timestamp);
      if (!t) continue;
      const ms = Date.parse(t);
      if (ms >= a && ms < b) w.tools.push(...toolsOf(l));
    }
  }
  return w;
}

export const replyOf = (w: Window): string => w.texts.at(-1) ?? '';

/** Cap of the agent-actions list a grader sees (D4: what the agent ended up doing, beside its reply). */
export const ACTIONS_MAX = 3000;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/**
 * What the agent did in the window, one line per tool call, in order: `Read <path>`, `Skill <name>`,
 * `Bash <first 120 chars>`, `Edit|Write <path>`, else the tool's name. Capped at ACTIONS_MAX (whole lines).
 */
export function actionsOf(w: Window, max = ACTIONS_MAX): string {
  const out: string[] = [];
  let len = 0;
  for (const t of w.tools) {
    const fp = typeof t.input.file_path === 'string' ? t.input.file_path : '';
    let line: string;
    if (t.name === 'Read') line = `Read ${fp}`;
    else if (t.name === 'Skill') line = `Skill ${String(t.input.skill ?? t.input.name ?? t.input.command ?? '')}`;
    else if (t.name === 'Bash') line = `Bash ${commandText(String(t.input.command ?? '')).replace(/\s+/g, ' ').slice(0, 120)}`;
    else if (EDIT_TOOLS.has(t.name)) line = `${t.name} ${fp}`;
    else line = t.name;
    if (len + line.length + 1 > max) { out.push(`… ${w.tools.length - out.length} more`); break; }
    out.push(line);
    len += line.length + 1;
  }
  return out.join('\n');
}

// ─── a brief the turn points at ─────────────────────────────────────────────

/** Cap of a brief's text a grader sees. */
export const BRIEF_MAX = 6000;
/** "Read and follow <path>" (the Super's child brief), or any `…/_dream_context/…brief.md` path in the turn. */
const BRIEF_RE = /(?:Read and follow\s+(\S+\.md))|((?:\/|~\/)\S*_dream_context\/\S*brief\.md)/i;

/** The path of the brief a turn points at, or null. */
export function briefPathOf(raw: string): string | null {
  const m = BRIEF_RE.exec(raw);
  const p = m ? (m[1] ?? m[2] ?? null) : null;
  return p ? p.replace(/[`'".,;:)]+$/, '') : null;
}

/**
 * The brief's text (capped) for a turn that points at one under a registered brain, or null. Briefs sit
 * in the brain's tmp/, which no snapshot keeps, so the text is read from the live brain (read only):
 * it may have changed after the turn, which the caller states.
 */
export function briefOf(raw: string, places: readonly BrainPlace[], cwd?: string, read: (p: string) => string | null = (p) => { try { return readFileSync(p, 'utf-8'); } catch { return null; } }): string | null {
  const p = briefPathOf(raw);
  if (!p) return null;
  const abs = isAbsolute(p) ? p : cwd ? resolve(cwd, p) : null;
  if (!abs) return null;
  const n = normalize(abs);
  const inBrain = places.some((pl) => [pl.brain, ...(pl.aliases ?? [])].some((b) => n.startsWith(b.endsWith(sep) ? b : `${b}${sep}`)));
  if (!inBrain && !/\/_dream_context\//.test(n)) return null;
  const text = read(n);
  return text === null ? null : text.length > BRIEF_MAX ? `${text.slice(0, BRIEF_MAX)}…` : text;
}

/** The skills the agent loaded in the window (`Skill` tool calls). */
export function skillCalls(w: Window): string[] {
  const out = new Set<string>();
  for (const t of w.tools) {
    if (t.name !== 'Skill') continue;
    const s = t.input.skill ?? t.input.name ?? t.input.command;
    if (typeof s === 'string' && s.trim()) out.add(s.trim().replace(/^\//, ''));
  }
  return [...out];
}

const READ_VERB = /^\s*(?:cat|sed|head|tail|less|more|nl|bat|rg|grep|awk|wc|jq)\b/;
const PATH_TOKEN = /(?:^|[\s"'=(])((?:\/|\.{0,2}\/?_dream_context\/)[^\s"'`;|&<>()]+)/g;

export interface ReadEvidence { path: string; at: string | null; via: 'read' | 'shell' }

/** A shell command as text: Codex hands its arguments over as JSON (`{"cmd": …}` or `{"command": [...]}`). */
export function commandText(raw: string): string {
  const t = raw.trim();
  if (!t.startsWith('{')) return raw;
  try {
    const v = JSON.parse(t) as { cmd?: unknown; command?: unknown };
    const c = v.cmd ?? v.command;
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) return c.map(String).slice(-1)[0] ?? '';
  } catch { /* a cut JSON string: read it as it is */ }
  const m = /"(?:cmd|command)"\s*:\s*(?:\[[^\]]*?)?"((?:[^"\\]|\\.)*)"/.exec(t);
  return m ? m[1]!.replace(/\\"/g, '"') : raw;
}

/** Every file the window read: `Read` calls and read-only shell commands (Codex has no Read tool). */
export function readsOf(w: Window): ReadEvidence[] {
  const out: ReadEvidence[] = [];
  for (const t of w.tools) {
    if (t.name === 'Read' && typeof t.input.file_path === 'string') { out.push({ path: t.input.file_path, at: t.at, via: 'read' }); continue; }
    if (t.name === 'Bash' && typeof t.input.command === 'string') {
      for (const seg of commandText(t.input.command).split(/&&|\|\||;|\|/)) {
        if (!READ_VERB.test(seg)) continue;
        for (const m of seg.matchAll(PATH_TOKEN)) out.push({ path: m[1]!, at: t.at, via: 'shell' });
      }
    }
  }
  return out;
}

export interface AgentSearch { query: string; at: string | null; opened: ReadEvidence[] }

const RECALL_RE = /dreamcontext\s+memory\s+recall\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/;

/** The agent's own `dreamcontext memory recall "<q>"` calls and the files it read after each (until the next). */
export function agentSearches(w: Window): AgentSearch[] {
  const out: AgentSearch[] = [];
  let cur: AgentSearch | null = null;
  for (let i = 0; i < w.tools.length; i++) {
    const t = w.tools[i]!;
    const cmd = t.name === 'Bash' && typeof t.input.command === 'string' ? commandText(t.input.command) : null;
    const m = cmd ? RECALL_RE.exec(cmd) : null;
    if (m) { cur = { query: (m[1] ?? m[2] ?? '').replace(/\\"/g, '"'), at: t.at, opened: [] }; out.push(cur); continue; }
    if (cur) cur.opened.push(...readsOf({ tools: [t], texts: [] }));
  }
  return out;
}

// ─── the live hook record ───────────────────────────────────────────────────

/** Own-vault and peer files the live hook printed on the turn; null when the record is missing or not parseable. */
export function liveDelivered(stdout: string | null, vault: string): Set<string> | null {
  if (stdout === null) return null;
  const d = parseDelivery(stdout, [], { exit: 0, ms: 0, shape: 'claude', vault });
  if (isProblem(d)) return stdout.trim() === '' ? new Set() : null;
  const s = new Set<string>();
  for (const f of d.files) s.add(`${f.vault}::${f.rel}`);
  for (const f of d.peerFiles) s.add(`${f.vault}::${f.rel}`);
  return s;
}

/**
 * Slash commands he typed between two owner prompts. Claude Code records `/name args` as a
 * `<command-name>/name</command-name>` user line, which is not a prompt line of its own.
 */
export function slashCommandsIn(lines: readonly TLine[], from: number, to: number): string[] {
  const out: string[] = [];
  for (let i = from; i < Math.min(to, lines.length); i++) {
    const l = lines[i]!;
    if (l.type !== 'user' || !l.message) continue;
    const c = l.message.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && (b as { type?: string }).type === 'text').map((b) => String((b as { text?: unknown }).text ?? '')).join('\n') : '';
    const m = /<command-name>\/?([^<\s]+)<\/command-name>/.exec(text);
    if (m) out.push(m[1]!);
  }
  return out;
}

// ─── the skill he had to name himself ───────────────────────────────────────

/**
 * The skill his next turn names after the agent acted without it: the turn starts with `/name`, or names
 * a known skill beside a load word (skill, skili, yükle, kullan, load, use, oku). Null otherwise, and null
 * when the agent had loaded it.
 */
export function skillIncident(next: string, known: readonly string[], called: readonly string[]): string | null {
  const t = next.trim();
  const slash = /^\/([a-z0-9][a-z0-9:_-]{1,80})\b/i.exec(t);
  if (slash) {
    // `/compact`, `/clear` and other commands are not skills: only a known skill name counts.
    const full = slash[1]!;
    const name = known.includes(full) ? full : known.includes(full.replace(/^[^:]+:/, '')) ? full.replace(/^[^:]+:/, '') : null;
    if (name === null) return null;
    return called.includes(name) || called.includes(full) ? null : name;
  }
  const lower = t.toLowerCase();
  if (!/\b(skill|skil+i|skil+ini|yükle|yukle|kullan|load|use|oku)\w*/.test(lower)) return null;
  for (const k of [...known].sort((a, b) => b.length - a.length)) {
    if (k.length < 4 || called.includes(k)) continue;
    const re = new RegExp(`(^|[^a-z0-9-])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9-])`, 'i');
    if (re.test(lower)) return k;
  }
  return null;
}
