/**
 * The neutral history reader (plan gemini-esitlik D4, D15, S3): one reader over every registered
 * adapter's transcripts, so any agent on any tool reads any session of this project.
 *
 * Neutral history = the Claude-JSONL subset the readers already read: `type`, `sessionId`,
 * `uuid`, `timestamp`, `cwd`, `tool`, `message`. Each adapter names its folders
 * (`history.sources(home)`); a folder holds `<id>.jsonl` itself or one sub-folder per project
 * (Claude's `projects/<slug>/`, found the way `transcript-sessions.ts` finds it: the slug first,
 * then each folder's own recorded `cwd`).
 *
 * S3, in this order on every path:
 *  1. The id matches {@link HISTORY_ID_RE} before any path is joined.
 *  2. The file is `lstat`ed (a regular file, never a symlink) and its real path lies inside its
 *     source folder's real path.
 *  3. Only a session whose `cwd` is the project, a linked repo, or inside one is served. A
 *     transcript that records no `cwd` gets one from its adapter (`cwdOf`, Gemini's thread
 *     registry) or is excluded and counted.
 *  4. Output is redacted ({@link redactHistory}): credential shapes, then the known values.
 */
import { closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { redactSecrets } from '../../lab/credentials.js';
import { realPath } from '../../real-path.js';
import type { AgentAdapter } from '../contract.js';
import { listAdapters, resolveToolId } from '../registry.js';

/** A session id: what a transcript's file name may be. Checked before any path join (S3). */
export const HISTORY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const FILE_RE = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.jsonl$/;

/** Bytes read from a transcript's head to find its `cwd`. */
const HEAD_BYTES = 64 * 1024;
/** Lines of the head looked at for a `cwd`. */
const HEAD_LINES = 60;
/** The most of one transcript a read returns: its newest bytes past this. */
export const MAX_READ_BYTES = 32 * 1024 * 1024;
/** Project folders probed for their recorded `cwd` per source, when the slug misses. */
const MAX_PROBED_DIRS = 2000;

export interface HistoryScope {
  projectRoot: string;
  linkedRoots?: readonly string[];
  home?: string;
  /** Tests: the adapters to read instead of the registry's. */
  adapters?: readonly AgentAdapter[];
}

export interface HistorySession {
  id: string;
  tool: string;
  path: string;
  cwd: string;
  /** Where the `cwd` came from: the transcript itself, or its adapter's registry (D4). */
  cwdFrom: 'file' | 'adapter';
  mtimeMs: number;
  size: number;
}

export interface HistoryList {
  sessions: HistorySession[];
  /** Transcripts with no `cwd` and none their adapter knows: excluded from every reader (D4). */
  excluded: number;
  excludedByTool: Record<string, number>;
}

export interface HistoryRead extends HistorySession {
  /** Neutral JSONL, `cwd` and `tool` filled on every line that lacked them, redacted. */
  text: string;
  lines: number;
  /** True when the transcript was longer than {@link MAX_READ_BYTES} and only its end was read. */
  truncated: boolean;
}

// ─── Redaction (S3 step 1 and 2) ─────────────────────────────────────────────────

/**
 * The words that make a key a secret's key, as a whole segment of it (`SECRET_KEY`,
 * `DATABASE_PASSWORD`, `x-api-key`, `AUTH_TOKEN`; never `author` or `max_tokens`). ONE list for
 * the quoted and the unquoted assignment shapes.
 */
const SECRET_WORD = '(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth)';
/** A key whose segment is a secret word: `[seg_]*WORD[_seg]*`, not glued to the text before it. */

// A line start inside JSONL is an escaped `\\n`: a key right after one still starts there.
const SECRET_KEY = `(?:(?<![A-Za-z0-9_.-])|(?<=\\\\[nrt]))(?:[A-Za-z0-9]+[_.-])*${SECRET_WORD}(?:[_.-][A-Za-z0-9]+)*`;
/** The characters an unquoted value runs over: up to a space, a quote, an escape or a separator. */
const BARE_VALUE = '[^\\s"\'\\\\,;}&]';

/**
 * The credential shapes redacted from every history output, in order. No bare long-blob rule: a
 * 40-hex commit SHA, a UUID and a base64 hash survive. `to` keeps the key or URL around the value.
 */
export const CREDENTIAL_SHAPES: ReadonlyArray<{ name: string; re: RegExp; to?: string }> = [
  { name: 'pem-private-key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  // `postgres://user:pass@host`: the password part only.
  { name: 'url-credentials', re: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@"'\\]+:)([^\s@/"'\\]+)(@)/gi, to: '$1***$3' },
  { name: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g },
  { name: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}/g },
  { name: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}/g },
  { name: 'slack-token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { name: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: 'stripe-live-key', re: /\b[sr]k_live_[A-Za-z0-9]{16,}/g },
  { name: 'openai-key', re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { name: 'bearer', re: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g, to: '$1***' },
  // `"password": "x"`, `token='x'`, `"access_token":"x"`, and the same with JSON's escaped quotes.
  {
    name: 'quoted-assignment',
    re: new RegExp(`(${SECRET_KEY}\\\\?["']?\\s*[:=]\\s*\\\\?["'])([^"'\\\\\\s]{4,})(?=\\\\?["'])`, 'gi'),
    to: '$1***',
  },
  // `SECRET_KEY=abc123` (a `cat .env`), `password: hunter2` (YAML). A count is not a value.
  {
    name: 'bare-assignment',
    re: new RegExp(`(${SECRET_KEY}[ \\t]*[:=][ \\t]*)(?!\\\\?["'])(?![0-9]+(?!${BARE_VALUE}))(${BARE_VALUE}{4,})`, 'gi'),
    to: '$1***',
  },
];

export const REDACTED = '***';

/** `text` with every credential shape and every one of `values` replaced by `***`. */
export function redactHistory(text: string, values: readonly string[] = []): string {
  let out = text;
  for (const s of CREDENTIAL_SHAPES) out = out.replace(s.re, s.to ?? REDACTED);
  // Short values would blank ordinary words: only a value of 8+ characters is a secret worth matching.
  return redactSecrets(out, values.filter((v) => typeof v === 'string' && v.length >= 8));
}

// ─── Paths ────────────────────────────────────────────────────────────────────────

const real = (p: string): string | null => { try { return realPath(p); } catch { return null; } };
const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
/** A folder-per-project layout's folder name for a root (every character outside `[A-Za-z0-9]` → `-`). */
export const projectSlug = (root: string): string => root.replace(/[^A-Za-z0-9]/g, '-');

interface Roots { real: string[]; given: string[] }

function allowedRoots(s: HistoryScope): Roots {
  const given = [s.projectRoot, ...(s.linkedRoots ?? [])].filter((r) => typeof r === 'string' && r.length > 0).map((r) => resolve(r));
  const reals: string[] = [];
  for (const r of given) { const x = real(r); if (x && !reals.includes(x)) reals.push(x); }
  return { real: reals, given };
}

function cwdAllowed(cwd: string, roots: Roots): boolean {
  if (!cwd) return false;
  const abs = resolve(cwd);
  const r = real(abs) ?? abs;
  return roots.real.some((root) => inside(r, root)) || roots.given.some((root) => inside(abs, root));
}

function lstatOrNull(p: string): Stats | null {
  try { return lstatSync(p); } catch { return null; }
}

/** The bytes at `[pos, pos+len)`, or '' when unreadable. */
function readRange(path: string, pos: number, len: number): string {
  let fd = -1;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const n = Math.max(0, Math.min(len, size - pos));
    const buf = Buffer.alloc(n);
    let got = 0;
    while (got < n) { const r = readSync(fd, buf, got, n - got, pos + got); if (r <= 0) break; got += r; }
    return buf.subarray(0, got).toString('utf-8');
  } catch {
    return '';
  } finally {
    if (fd >= 0) { try { closeSync(fd); } catch { /* gone */ } }
  }
}

/** The first `cwd` the JSONL records, or ''. */
export function recordedCwdOf(jsonl: string): string {
  let seen = 0;
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    if (++seen > HEAD_LINES) break;
    try {
      const o = JSON.parse(line) as { cwd?: unknown };
      if (o && typeof o.cwd === 'string' && o.cwd) return o.cwd;
    } catch { /* a line cut by the head's byte limit: the text search below still sees it */ }
  }
  const m = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(jsonl);
  if (!m) return '';
  try { const v = JSON.parse(m[1]!) as unknown; return typeof v === 'string' ? v : ''; } catch { return ''; }
}

/** A source folder's real path when it is a folder, else null. */
function sourceReal(source: string): string | null {
  const r = real(source);
  if (!r) return null;
  const st = lstatOrNull(r);
  return st?.isDirectory() ? r : null;
}

/** The project folders of a folder-per-project source this scope may read. */
function projectFolders(srcReal: string, roots: Roots): string[] {
  let names: string[];
  try { names = readdirSync(srcReal); } catch { return []; }
  const dirs = names.filter((n) => lstatOrNull(join(srcReal, n))?.isDirectory());
  const slugs = new Set([...roots.given, ...roots.real].map(projectSlug));
  const hit = dirs.filter((n) => slugs.has(n));
  if (hit.length || !dirs.length) return hit.map((n) => join(srcReal, n));
  // The slug missed (the encoding changed, or a root spelled another way): ask each folder.
  const out: string[] = [];
  for (const n of dirs.slice(0, MAX_PROBED_DIRS)) {
    const dir = join(srcReal, n);
    let files: string[];
    try { files = readdirSync(dir).filter((f) => FILE_RE.test(f)).slice(0, 3); } catch { continue; }
    for (const f of files) {
      const cwd = recordedCwdOf(readRange(join(dir, f), 0, 16 * 1024));
      if (cwd) { if (cwdAllowed(cwd, roots)) out.push(dir); break; }
    }
  }
  return out;
}

interface Candidate { adapter: AgentAdapter; path: string; id: string; srcReal: string }

/** One transcript file, checked by S3 step 2: a regular file inside its source. */
function checkedFile(path: string, srcReal: string): { mtimeMs: number; size: number } | null {
  const st = lstatOrNull(path);
  if (!st || !st.isFile() || st.isSymbolicLink() || st.size === 0) return null;
  const r = real(path);
  if (!r || !inside(r, srcReal)) return null;
  return { mtimeMs: st.mtimeMs, size: st.size };
}

function adaptersOf(s: HistoryScope, tool?: string): AgentAdapter[] {
  const all = [...(s.adapters ?? listAdapters())];
  if (!tool) return all;
  const id = s.adapters ? (all.find((a) => a.id === tool || a.storedIds.includes(tool))?.id ?? null) : resolveToolId(tool);
  return id ? all.filter((a) => a.id === id) : [];
}

function sourcesOf(a: AgentAdapter, home: string): string[] {
  try { return a.history.sources(home) ?? []; } catch { return []; }
}

/** The head of a transcript in neutral form (translated when its adapter stores another shape). */
function neutralHead(a: AgentAdapter, path: string, size: number): string {
  if (!a.history.translate) return readRange(path, 0, HEAD_BYTES);
  try { return a.history.translate(readRange(path, 0, Math.min(size, MAX_READ_BYTES)), path); } catch { return ''; }
}

/** The session's `cwd`: recorded, else its adapter's; null = excluded. */
function cwdFor(a: AgentAdapter, c: Candidate, head: string, home: string): { cwd: string; from: 'file' | 'adapter' } | null {
  const own = recordedCwdOf(head);
  if (own) return { cwd: own, from: 'file' };
  try {
    const filled = a.history.cwdOf?.(c.id, c.path, home) ?? null;
    return filled ? { cwd: filled, from: 'adapter' } : null;
  } catch {
    return null;
  }
}

function* candidates(a: AgentAdapter, home: string, roots: Roots, onlyId?: string): Generator<Candidate> {
  const seen = new Set<string>();
  for (const source of sourcesOf(a, home)) {
    const srcReal = sourceReal(source);
    if (!srcReal || seen.has(srcReal)) continue;
    seen.add(srcReal);
    if (a.history.list) {
      let listed: Array<{ id: string; path: string }> = [];
      try { listed = a.history.list(srcReal) ?? []; } catch { listed = []; }
      for (const f of listed) {
        if (!f || typeof f.id !== 'string' || typeof f.path !== 'string' || !HISTORY_ID_RE.test(f.id)) continue;
        if (onlyId && f.id !== onlyId) continue;
        yield { adapter: a, path: f.path, id: f.id, srcReal };
      }
      continue;
    }
    const folders = [srcReal, ...projectFolders(srcReal, roots)];
    for (const dir of folders) {
      if (onlyId) {
        yield { adapter: a, path: join(dir, `${onlyId}.jsonl`), id: onlyId, srcReal };
        continue;
      }
      let names: string[];
      try { names = readdirSync(dir); } catch { continue; }
      for (const n of names) {
        const m = FILE_RE.exec(n);
        if (m) yield { adapter: a, path: join(dir, n), id: m[1]!, srcReal };
      }
    }
  }
}

// ─── The reader ───────────────────────────────────────────────────────────────────

/**
 * Every session of this project (and its linked repos) across the registered tools, newest
 * first. One id found twice (two account folders sharing it) is one session: the newer copy wins.
 */
export function listSessions(o: HistoryScope & { tool?: string; since?: number; limit?: number }): HistoryList {
  const home = o.home ?? homedir();
  const roots = allowedRoots(o);
  const byKey = new Map<string, HistorySession>();
  const excludedByTool: Record<string, number> = {};
  for (const a of adaptersOf(o, o.tool)) {
    for (const c of candidates(a, home, roots)) {
      const st = checkedFile(c.path, c.srcReal);
      if (!st) continue;
      if (o.since !== undefined && st.mtimeMs < o.since) continue;
      const cwd = cwdFor(a, c, neutralHead(a, c.path, st.size), home);
      if (!cwd) { excludedByTool[a.id] = (excludedByTool[a.id] ?? 0) + 1; continue; }
      if (!cwdAllowed(cwd.cwd, roots)) continue;
      const key = `${a.id}/${c.id}`;
      const prev = byKey.get(key);
      if (!prev || st.mtimeMs > prev.mtimeMs) {
        byKey.set(key, { id: c.id, tool: a.id, path: c.path, cwd: cwd.cwd, cwdFrom: cwd.from, mtimeMs: st.mtimeMs, size: st.size });
      }
    }
  }
  const sessions = [...byKey.values()].sort((x, y) => y.mtimeMs - x.mtimeMs);
  const excluded = Object.values(excludedByTool).reduce((n, x) => n + x, 0);
  return { sessions: o.limit !== undefined ? sessions.slice(0, Math.max(0, o.limit)) : sessions, excluded, excludedByTool };
}

/** `cwd` and `tool` filled on every line that lacks them (D4), one JSON object per line kept. */
function fillLines(lines: readonly string[], cwd: string, tool: string): string[] {
  return lines.map((line) => {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return line;
      if (typeof obj.cwd === 'string' && typeof obj.tool === 'string') return line;
      return JSON.stringify({ ...obj, ...(typeof obj.cwd === 'string' ? {} : { cwd }), ...(typeof obj.tool === 'string' ? {} : { tool }) });
    } catch {
      return line;
    }
  });
}

/**
 * One session of this project by id, or null when the id is malformed, no tool has it, or it is
 * not this project's. `tail` keeps the last N records. `secrets`: the session's own token values,
 * redacted after the credential shapes.
 */
export function readSession(
  id: string,
  o: HistoryScope & { tail?: number; tool?: string; secrets?: readonly string[] },
): HistoryRead | null {
  if (typeof id !== 'string' || !HISTORY_ID_RE.test(id)) return null;
  const home = o.home ?? homedir();
  const roots = allowedRoots(o);
  let best: { c: Candidate; st: { mtimeMs: number; size: number }; cwd: { cwd: string; from: 'file' | 'adapter' } } | null = null;
  for (const a of adaptersOf(o, o.tool)) {
    for (const c of candidates(a, home, roots, id)) {
      const st = checkedFile(c.path, c.srcReal);
      if (!st) continue;
      const cwd = cwdFor(a, c, neutralHead(a, c.path, st.size), home);
      if (!cwd || !cwdAllowed(cwd.cwd, roots)) continue;
      if (!best || st.mtimeMs > best.st.mtimeMs) best = { c, st, cwd };
    }
  }
  if (!best) return null;
  const { c, st, cwd } = best;
  const truncated = st.size > MAX_READ_BYTES;
  let raw = readRange(c.path, truncated ? st.size - MAX_READ_BYTES : 0, MAX_READ_BYTES);
  if (truncated) raw = raw.slice(raw.indexOf('\n') + 1);
  if (c.adapter.history.translate) {
    try { raw = c.adapter.history.translate(raw, c.path); } catch { return null; }
  }
  let lines = raw.split('\n').filter((l) => l.trim().length > 0);
  if (o.tail !== undefined && o.tail >= 0) lines = o.tail === 0 ? [] : lines.slice(-o.tail);
  lines = fillLines(lines, cwd.cwd, c.adapter.id);
  const text = redactHistory(lines.length ? `${lines.join('\n')}\n` : '', o.secrets ?? []);
  return { id: c.id, tool: c.adapter.id, path: c.path, cwd: cwd.cwd, cwdFrom: cwd.from, mtimeMs: st.mtimeMs, size: st.size, text, lines: lines.length, truncated };
}

/** The owner's words for the count of excluded sessions (`history list`, D4). */
export function excludedNote(list: Pick<HistoryList, 'excludedByTool'>, labelOf: (tool: string) => string): string[] {
  return Object.entries(list.excludedByTool).filter(([, n]) => n > 0).map(([tool, n]) => `yerini bilmediğim ${n} ${labelOf(tool)} oturumu`);
}
