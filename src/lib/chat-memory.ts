/**
 * What memory did in one chat (plan core-tek-ekran C3, D7, D12), read from that chat's own Claude
 * Code transcript. Nothing new is recorded anywhere: every delivery is already a hook attachment
 * (SessionStart, the prompt's recall block and rule lines, PreToolUse act rules), and the agent's
 * own `dreamcontext guide | memory recall | memory read` calls and `Read`s are tool calls there.
 *
 * Three levels, and only three: Delivered (a hook, or the output of the agent's own guide or
 * recall call, carried it), Opened (later the agent read it), Cited (a reply of the agent named
 * its id or slug). Whether an item changed the answer is not recorded, so it is never claimed.
 *
 * Read gate (C3.1) is the route's; key resolution (C3.2) is here: a person-scoped item (record,
 * rule, person) is named only through the explore index of this Mac's person; a project item from
 * its path. Anything else is a bare kind label with no text from the transcript.
 */
import { lstatSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { hookDeliveryOf, PREVIEW_MARKER } from './context-delivery-audit.js';
import { readFrontmatter } from './frontmatter.js';
import { createJsonlFolder } from './jsonl-fold.js';
import { estimateTokens } from './snapshot-budget.js';
import { humanise, type ExploreIndex, type ExploreItem } from './memory-explore.js';

export type TraceVia = 'start' | 'recall' | 'rules' | 'act-rule' | 'guide' | 'read' | 'search';
export type TraceLevel = 'delivered' | 'opened' | 'cited';

export interface TraceItem {
  /** An explore key ('rec:', 'rule:', 'doc:', 'core:', 'person:'), 'task:<slug>', or null (no reader). */
  key: string | null;
  kind: string;
  title: string;
  topic?: string;
  via: TraceVia;
  why?: string;
  level: TraceLevel;
  /** First time it reached the chat. */
  at: string;
  /** Every delivery of it summed (the read load), 0 for an item that rode inside the session start. */
  tokens: number;
  times: number;
  /** The reply sentence that named it (Cited only), with its time. */
  quote?: string;
  quoteAt?: string;
  partial: boolean;
}

export interface ChatTrace {
  version: 2;
  id: string;
  title: string;
  turns: number;
  /** start.tokens + every item's tokens. */
  tokens: number;
  start?: { tokens: number; coreIds: string[]; at: string; partial: boolean; cancelled: boolean };
  items: TraceItem[];
  /** Milliseconds the fold took on this request (0 = already folded). */
  readMs: number;
}

// ─── The fold: raw facts per transcript, cached and resumed as the chat grows ───

/** A delivered reference before it is resolved against the index. */
type Ref =
  | { t: 'record'; id: string }
  | { t: 'rule'; id: string }
  | { t: 'path'; path: string; passage?: string; hitType?: string };

interface RawDelivery { ref: Ref; via: TraceVia; at: string; tokens: number; why?: string; partial: boolean }

interface FoldState {
  turns: number;
  startTokens: number;
  startAt: string;
  startPartial: boolean;
  startCancelled: boolean;
  startSeen: boolean;
  startText: string[];
  coreIds: string[];
  deliveries: RawDelivery[];
  /** Paths the agent opened (vault-relative), first time. */
  opened: Map<string, string>;
  /** Tool calls whose output is a delivery: tool_use id → what it was. */
  calls: Map<string, { via: 'guide' | 'search'; at: string }>;
  /** Tokens a reply named (ids, slugs, vault paths) → first sentence and time. */
  cites: Map<string, { at: string; sentence: string }>;
}

const MAX_LINE = 2 * 1024 * 1024;
const MAX_ITEMS = 400;
const MAX_CITES = 20_000;
const MAX_DELIVERIES = 20_000;
const MAX_START_TEXT = 400_000;
const TRACE_EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PreToolUse']);

const RECORD_ID = /`((?:r|b)-[0-9a-f]{6,16}|alert:[^`\s]{1,200}|check:[^`\s]{1,120})`/g;
const RULE_ID = /\[([a-z0-9]{10})(?=[,\]])/g;
const HIT_LINE = /^\s{1,4}\[([a-z-]+)(?: · [a-z]+)?\] (\S+?)(?:\s{2}\(\d+k? chars\))?\s*$/;
const CLI_HIT_HEAD = /^\s{2}(?:([^\s:]+)::)?\[([a-z-]+)\]/;
const CLI_HIT_PATH = /^\s{4}((?:state|knowledge|core|people|whiteboards|automations|agents|lab)\/\S+)$/;
const GUIDE_RULE = /^\[([a-z0-9]{10})\] rule · /;
const VAULT_PATH = /(?:^|[\s`'"(])((?:knowledge|state|core|people)\/[A-Za-z0-9._/-]{1,400}\.(?:md|json|jsonl))/g;
/** A whole word of lower-case letters, digits and inner hyphens: an id or a slug is only ever cited whole. */
const CITE_TOKEN = /(?<![A-Za-z0-9_-])([a-z0-9]+(?:-[a-z0-9]+)*)(?![A-Za-z0-9_-])/g;
const MEMORY_READ = /\bdreamcontext\s+memory\s+read\b([^\n;&|]*)/g;

function init(): FoldState {
  return {
    turns: 0, startTokens: 0, startAt: '', startPartial: false, startCancelled: false, startSeen: false, startText: [], coreIds: [],
    deliveries: [], opened: new Map(), calls: new Map(), cites: new Map(),
  };
}

function weigh(s: unknown): number {
  const st = s as FoldState;
  return st.startText.reduce((n, t) => n + t.length, 0) + st.deliveries.length * 200 + st.cites.size * 240 + st.opened.size * 120;
}

const folder = createJsonlFolder({ maxBytes: 48 * 1024 * 1024, weigh });

/** Tests: forget every folded transcript. */
export function resetChatMemoryCache(): void { folder.reset(); }

function lineFilter(line: string): boolean {
  if (line.length > MAX_LINE) return false;
  return line.includes('"hookEvent"') || line.includes('"type":"assistant"') || line.includes('"type":"user"');
}

function deliver(s: FoldState, d: RawDelivery): void {
  if (s.deliveries.length < MAX_DELIVERIES) s.deliveries.push(d);
}

/**
 * Every reference a delivered text names, in order: record ids in backticks (core lines), rule ids
 * in brackets (rule lines, guide lines), recall hits with their Why and passage. Each carries the
 * size of the lines that delivered it.
 */
export function parseDelivered(text: string, via: TraceVia, at: string, partial = false): RawDelivery[] {
  const out: RawDelivery[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const hit = HIT_LINE.exec(line);
    if (hit) {
      const block = [line];
      let why: string | undefined;
      const passage: string[] = [];
      while (i + 1 < lines.length && /^\s{4,}\S/.test(lines[i + 1]!) && !HIT_LINE.exec(lines[i + 1]!)) {
        const next = lines[++i]!;
        block.push(next);
        const t = next.trim();
        if (t.startsWith('Why: ')) why = t.slice(5);
        else if (t.startsWith('> ')) passage.push(t.slice(2).replace(/^§ [^:]{1,90}: /, ''));
      }
      out.push({
        ref: { t: 'path', path: hit[2]!, hitType: hit[1]!, ...(passage.length > 0 ? { passage: passage.join('\n') } : {}) },
        via: via === 'start' ? 'start' : via === 'act-rule' ? 'recall' : via === 'rules' ? 'recall' : via,
        at, tokens: estimateTokens(block.join('\n')), ...(why ? { why } : {}), partial,
      });
      continue;
    }
    const guide = GUIDE_RULE.exec(line);
    if (guide) {
      const body = [line];
      while (i + 1 < lines.length && lines[i + 1]!.trim() !== '' && !GUIDE_RULE.exec(lines[i + 1]!)) body.push(lines[++i]!);
      out.push({ ref: { t: 'rule', id: guide[1]! }, via, at, tokens: estimateTokens(body.join('\n')), partial });
      continue;
    }
    const tokens = estimateTokens(line);
    for (const m of line.matchAll(RECORD_ID)) out.push({ ref: { t: 'record', id: m[1]! }, via, at, tokens, partial });
    if (/^\s*-\s/.test(line)) {
      const ruleVia: TraceVia = via === 'recall' ? 'rules' : via;
      for (const m of line.matchAll(RULE_ID)) out.push({ ref: { t: 'rule', id: m[1]! }, via: ruleVia, at, tokens, partial });
    }
  }
  return out;
}

/** `dreamcontext memory recall` printed by the CLI: a `vault::[type]` head, then the path line. */
function parseCliRecall(text: string, at: string): RawDelivery[] {
  const out: RawDelivery[] = [];
  const lines = text.split('\n');
  let vault: string | undefined;
  let hitType: string | undefined;
  let block: string[] = [];
  for (const line of lines) {
    const head = CLI_HIT_HEAD.exec(line);
    if (head) { vault = head[1]; hitType = head[2]; block = [line]; continue; }
    block.push(line);
    const p = CLI_HIT_PATH.exec(line);
    if (p && hitType) {
      out.push({ ref: { t: 'path', path: vault ? `${vault}::${p[1]!}` : p[1]!, hitType }, via: 'search', at, tokens: estimateTokens(block.join('\n')), partial: false });
      hitType = undefined;
    }
  }
  return out;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => {
    if (typeof b === 'string') return b;
    if (b && typeof b === 'object') {
      const o = b as { type?: unknown; text?: unknown; content?: unknown };
      if (typeof o.text === 'string') return o.text;
      if (o.type === 'tool_result') return textOf(o.content);
    }
    return '';
  }).join('\n');
}

/** The vault-relative path of an absolute path inside `_dream_context/`, or null. */
function vaultRel(abs: string): string | null {
  const i = abs.indexOf(`${sep}_dream_context${sep}`);
  if (i < 0) return null;
  return abs.slice(i + `${sep}_dream_context${sep}`.length).split(sep).join('/');
}

/**
 * The one contract of a bare-word cite (D7), read by both sides: what a reply's word is kept as
 * ({@link noteCites}) and what a row is cited by ({@link citeTokensOf}). A whole word of lower-case
 * letters, digits and inner hyphens, any number of segments: a 10-character id (letters only too),
 * or a slug of 6+ characters with a hyphen. Paths are matched apart, by VAULT_PATH.
 */
export function isCiteToken(word: string): boolean {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(word)) return false;
  return word.includes('-') ? word.length >= 6 : word.length === 10;
}

function noteCites(s: FoldState, text: string, at: string): void {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  for (const sentence of sentences) {
    if (!sentence.trim()) continue;
    const found = new Set<string>();
    for (const m of sentence.matchAll(VAULT_PATH)) found.add(m[1]!);
    for (const m of sentence.matchAll(CITE_TOKEN)) {
      const tok = m[1]!;
      if (!isCiteToken(tok)) continue;
      found.add(tok);
    }
    for (const tok of found) {
      // The latest mention: a slug named before it arrived and cited after still counts.
      if (!s.cites.has(tok) && s.cites.size >= MAX_CITES) return;
      s.cites.set(tok, { at, sentence: sentence.trim().slice(0, 280) });
    }
  }
}

function step(s: FoldState, row: unknown): void {
  if (!row || typeof row !== 'object') return;
  const r = row as { type?: unknown; timestamp?: unknown; attachment?: { type?: unknown; hookEvent?: unknown }; isMeta?: unknown; message?: { role?: unknown; content?: unknown } };
  const at = typeof r.timestamp === 'string' ? r.timestamp : '';

  if (r.type === 'attachment' || r.attachment) {
    const a = r.attachment;
    if (a?.hookEvent === 'SessionStart' && a.type === 'hook_cancelled' && !s.startSeen) { s.startCancelled = true; s.startAt ||= at; return; }
    const d = hookDeliveryOf(row, TRACE_EVENTS);
    if (!d || !d.text.trim()) return;
    const partial = d.text.includes(PREVIEW_MARKER);
    if (d.event === 'SessionStart') {
      s.startSeen = true;
      s.startCancelled = false;
      s.startAt ||= at;
      s.startTokens += estimateTokens(d.text);
      if (partial) s.startPartial = true;
      if (s.startText.reduce((n, t) => n + t.length, 0) < MAX_START_TEXT) s.startText.push(d.text);
      for (const x of parseDelivered(d.text, 'start', at, partial)) {
        if (x.ref.t === 'record' && !s.coreIds.includes(x.ref.id)) s.coreIds.push(x.ref.id);
        deliver(s, { ...x, tokens: 0 });
      }
      return;
    }
    const via: TraceVia = d.event === 'PreToolUse' ? 'act-rule' : 'recall';
    for (const x of parseDelivered(d.text, via, at, partial)) deliver(s, x);
    return;
  }

  const content = r.message?.content;
  if (r.type === 'user') {
    if (typeof content === 'string') { if (!r.isMeta && content.trim() && !content.startsWith('<local-command') && !content.startsWith('<command-')) s.turns += 1; return; }
    if (!Array.isArray(content)) return;
    let prompt = false;
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      const o = b as { type?: unknown; tool_use_id?: unknown; content?: unknown; text?: unknown };
      if (o.type === 'text' && typeof o.text === 'string' && !r.isMeta) prompt = true;
      if (o.type !== 'tool_result' || typeof o.tool_use_id !== 'string') continue;
      const call = s.calls.get(o.tool_use_id);
      if (!call) continue;
      s.calls.delete(o.tool_use_id);
      const text = textOf(o.content);
      const got = call.via === 'guide' ? parseDelivered(text, 'guide', call.at) : parseCliRecall(text, call.at);
      for (const x of got) deliver(s, x);
    }
    if (prompt) s.turns += 1;
    return;
  }

  if (r.type === 'assistant' && Array.isArray(content)) {
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      const o = b as { type?: unknown; id?: unknown; name?: unknown; input?: { command?: unknown; file_path?: unknown }; text?: unknown };
      if (o.type === 'text' && typeof o.text === 'string') { noteCites(s, o.text, at); continue; }
      if (o.type !== 'tool_use' || typeof o.id !== 'string') continue;
      if (o.name === 'Read' && typeof o.input?.file_path === 'string') {
        const rel = vaultRel(o.input.file_path);
        if (rel && !s.opened.has(rel)) s.opened.set(rel, at);
        continue;
      }
      if (o.name !== 'Bash' || typeof o.input?.command !== 'string') continue;
      const cmd = o.input.command;
      if (/\bdreamcontext\s+guide\b/.test(cmd)) s.calls.set(o.id, { via: 'guide', at });
      else if (/\bdreamcontext\s+memory\s+recall\b/.test(cmd)) s.calls.set(o.id, { via: 'search', at });
      // Every argument of a `memory read`: relative, under _dream_context/, or absolute, after any flags.
      // A quoted argument that holds a separator (--sections "A|B") is one argument, never the command's end.
      const plain = cmd.replace(/"[^"\n]*"|'[^'\n]*'/g, (q) => (/[|;&]/.test(q) ? '""' : q));
      for (const m of plain.matchAll(MEMORY_READ)) {
        for (const raw of m[1]!.split(/\s+/)) {
          const arg = raw.replace(/^['"]|['"]$/g, '');
          const rel = (isAbsolute(arg) ? vaultRel(arg) : arg.replace(/^(?:\.\/)?_dream_context\//, '')) ?? '';
          if (!/^(?:knowledge|state|core|people)\/[A-Za-z0-9._/-]{1,400}\.md$/.test(rel)) continue;
          if (!s.opened.has(rel)) s.opened.set(rel, at);
        }
      }
    }
  }
}

// ─── Resolution: raw references → titled rows, only through readers ───

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const HIT_KIND: Record<string, string> = {
  task: 'Task', knowledge: 'Knowledge', feature: 'Feature', pattern: 'Pattern', core: 'Core file', memory: 'Memory notes',
  record: 'Record', rule: 'Rule', insight: 'Insight', whiteboard: 'Board', automation: 'Automation', agent: 'Agent', person: 'Person',
  changelog: 'Changelog', release: 'Release', session: 'Session', bookmark: 'Bookmark', thesis: 'Thesis', objective: 'Objective',
};

function plainFileInside(root: string, rel: string): string | null {
  if (rel.split('/').some((p) => p === '..' || p === '.' || p === '')) return null;
  try {
    let cur = root;
    for (const part of rel.split('/')) {
      cur = join(cur, part);
      if (lstatSync(cur).isSymbolicLink()) return null;
    }
    if (!lstatSync(cur).isFile()) return null;
    const real = realpathSync(cur);
    if (!real.startsWith(realpathSync(root) + sep)) return null;
    return cur;
  } catch { return null; }
}

/** A task's title from its own frontmatter (`name`), read only for a safe `state/<slug>.md` or `state/archive/<slug>.md`. */
function taskTitle(root: string, dir: 'state' | 'state/archive', slug: string, cache: Map<string, string | null>): string | null {
  const ck = `${dir}/${slug}`;
  if (cache.has(ck)) return cache.get(ck)!;
  let title: string | null = null;
  if (SLUG_RE.test(slug)) {
    const file = plainFileInside(root, `${dir}/${slug}.md`);
    if (file) {
      try {
        const { data } = readFrontmatter(file);
        title = typeof data.name === 'string' && data.name.trim() ? data.name.replace(/\s+/g, ' ').trim() : humanise(slug);
      } catch { title = null; }
    }
  }
  cache.set(ck, title);
  return title;
}

interface Resolved { key: string | null; kind: string; title: string; topic?: string; titled: boolean }

function fromItem(it: ExploreItem): Resolved {
  return { key: it.key, kind: it.kind, title: it.title, topic: it.topic, titled: true };
}

/** Match a recall passage against the visible items' texts (records and rules only, C3.2). */
function byPassage(passage: string, items: readonly ExploreItem[]): ExploreItem | null {
  const norm = (x: string) => x.replace(/\s+/g, ' ').replace(/…$/, '').trim();
  for (const raw of passage.split('\n')) {
    const p = norm(raw);
    if (p.length < 12) continue;
    const prefix = p.slice(0, 200);
    const hit = items.find((it) => (it.key.startsWith('rec:') || it.key.startsWith('rule:'))
      && (norm(it.text).startsWith(prefix) || prefix.startsWith(norm(it.text).slice(0, 200)) || norm(it.title) === p));
    if (hit) return hit;
  }
  return null;
}

function resolveRef(ref: Ref, root: string, byKey: Map<string, ExploreItem>, items: readonly ExploreItem[], tasks: Map<string, string | null>): Resolved {
  if (ref.t === 'record') {
    const it = byKey.get(`rec:${ref.id}`);
    return it ? fromItem(it) : { key: null, kind: 'Record', title: 'A memory record not shown here', titled: false };
  }
  if (ref.t === 'rule') {
    const it = byKey.get(`rule:${ref.id}`);
    return it ? fromItem(it) : { key: null, kind: 'Rule', title: 'A rule not shown here', titled: false };
  }
  const path = ref.path;
  const kind = HIT_KIND[ref.hitType ?? ''] ?? (ref.hitType ? humanise(ref.hitType) : 'Memory');
  const peer = /^([^:/\s]{1,80})::(.+)$/.exec(path);
  if (peer) {
    const own = plainFileInside(root, peer[2]!);
    if (!own) return { key: null, kind, title: `From ${peer[1]!}`, titled: true };
    return resolveRef({ ...ref, path: peer[2]! }, root, byKey, items, tasks);
  }
  const task = /^state\/([^/]+)\.md$/.exec(path);
  if (task) {
    const title = taskTitle(root, 'state', task[1]!, tasks);
    return title ? { key: `task:${task[1]!}`, kind: 'Task', title, titled: true } : { key: null, kind: 'Task', title: 'A task', titled: false };
  }
  // Older chats were handed archived tasks: titled, but not opened from Core (tasks are not browsed).
  const archived = /^state\/archive\/([^/]+)\.md$/.exec(path);
  if (archived) {
    const title = taskTitle(root, 'state/archive', archived[1]!, tasks);
    return title ? { key: null, kind: 'Task', title, titled: true } : { key: null, kind: 'Task', title: 'A task', titled: false };
  }
  const doc = /^knowledge\/(.+)\.md$/.exec(path);
  if (doc) {
    const it = byKey.get(`doc:${doc[1]!}`);
    return it ? fromItem(it) : { key: null, kind, title: `A ${kind.toLowerCase()} page`, titled: false };
  }
  if (path === 'core/records.jsonl' || /^core\/RULES\./.test(path) || /rules\.json$/i.test(path)) {
    const it = ref.passage ? byPassage(ref.passage, items) : null;
    return it ? fromItem(it) : { key: null, kind: path === 'core/records.jsonl' ? 'Record' : 'Rule', title: path === 'core/records.jsonl' ? 'A memory record not shown here' : 'A rule not shown here', titled: false };
  }
  const core = /^core\/([^/]+)$/.exec(path);
  if (core) {
    const it = byKey.get(`core:${core[1]!}`);
    return it ? fromItem(it) : { key: null, kind: 'Core file', title: 'A core file', titled: false };
  }
  const person = /^people\/([^/]+)\.md$/.exec(path);
  if (person) {
    const it = byKey.get(`person:${person[1]!}`);
    return it ? fromItem(it) : { key: null, kind: 'Person', title: 'A person', titled: false };
  }
  const board = /^whiteboards\/([^/]{1,120})\//.exec(path) ?? /^knowledge\/diagrams\/([^/]{1,120})\//.exec(path);
  if (board && SLUG_RE.test(board[1]!)) return { key: null, kind: 'Board', title: humanise(board[1]!), titled: true };
  const auto = /^automations\/output\/([^/]{1,120})\//.exec(path);
  if (auto && SLUG_RE.test(auto[1]!)) return { key: null, kind: 'Automation', title: humanise(auto[1]!), titled: true };
  const agent = /^agents\/([^/.]{1,120})/.exec(path);
  if (agent && SLUG_RE.test(agent[1]!)) return { key: null, kind: 'Agent', title: humanise(agent[1]!), titled: true };
  return { key: null, kind, title: kind, titled: false };
}

/** The vault path an item is opened or cited by. */
function pathsOfKey(key: string): string[] {
  if (key.startsWith('doc:')) return [`knowledge/${key.slice(4)}.md`];
  if (key.startsWith('task:')) return [`state/${key.slice(5)}.md`];
  if (key.startsWith('core:')) return [`core/${key.slice(5)}`];
  if (key.startsWith('person:')) return [`people/${key.slice(7)}.md`];
  return [];
}

/** The ids and slugs a reply may name an item by ("Cited": ids and slugs only, word-bounded). */
function citeTokensOf(key: string): string[] {
  const id = key.slice(key.indexOf(':') + 1);
  if (key.startsWith('rec:') || key.startsWith('rule:')) return isCiteToken(id) ? [id] : [];
  // A page or task is cited by its slug only when it has a hyphen: a bare word (onboarding) is ordinary prose.
  const slug = key.startsWith('doc:') || key.startsWith('task:') ? (id.split('/').pop() ?? id) : '';
  return [...pathsOfKey(key), ...(slug.includes('-') && isCiteToken(slug) ? [slug] : [])];
}

/** Turn the folded facts into the trace this person may see. */
export function buildTrace(root: string, state: FoldState, index: ExploreIndex, meta: { id: string; title: string }): Omit<ChatTrace, 'readMs'> {
  const byKey = new Map(index.items.map((it) => [it.key, it] as const));
  const tasks = new Map<string, string | null>();
  const rows = new Map<string, TraceItem>();
  const order: string[] = [];
  for (const d of state.deliveries) {
    const res = resolveRef(d.ref, root, byKey, index.items, tasks);
    const id = res.key ?? (d.ref.t === 'path' ? `path:${d.ref.path}` : `${d.ref.t}:${d.ref.id}`);
    const had = rows.get(id);
    if (had) {
      had.tokens += d.tokens;
      had.times += 1;
      if (d.partial) had.partial = true;
      continue;
    }
    if (order.length >= MAX_ITEMS) continue;
    order.push(id);
    rows.set(id, {
      key: res.key,
      kind: res.kind,
      title: res.title,
      ...(res.topic ? { topic: res.topic } : {}),
      via: d.via,
      // Text from the transcript only for an item a reader named; a bare label carries none.
      ...(res.titled && d.why ? { why: d.why } : {}),
      level: 'delivered',
      at: d.at,
      tokens: d.tokens,
      times: 1,
      partial: d.partial,
    });
  }
  // Opened: a later Read or `memory read` of its file. A file read with no delivery joins as 'read'.
  for (const [rel, at] of state.opened) {
    const res = resolveRef({ t: 'path', path: rel }, root, byKey, index.items, tasks);
    if (!res.key) continue;
    const had = rows.get(res.key);
    if (had) { if (had.level === 'delivered' && (!had.at || !at || at >= had.at)) had.level = 'opened'; continue; }
    if (order.length >= MAX_ITEMS) continue;
    order.push(res.key);
    rows.set(res.key, { key: res.key, kind: res.kind, title: res.title, ...(res.topic ? { topic: res.topic } : {}), via: 'read', level: 'opened', at, tokens: 0, times: 1, partial: false });
  }
  // Cited: a reply after it arrived names its id or slug.
  for (const row of rows.values()) {
    if (!row.key) continue;
    for (const tok of citeTokensOf(row.key)) {
      const c = state.cites.get(tok);
      if (!c || (row.at && c.at && c.at < row.at)) continue;
      row.level = 'cited';
      row.quote = c.sentence;
      row.quoteAt = c.at;
      break;
    }
  }
  const items = order.map((k) => rows.get(k)!);
  const startTokens = state.startTokens;
  const tokens = startTokens + items.reduce((n, it) => n + it.tokens, 0);
  return {
    version: 2,
    id: meta.id,
    title: meta.title,
    turns: state.turns,
    tokens,
    ...(state.startSeen || state.startCancelled ? {
      start: { tokens: startTokens, coreIds: state.coreIds.filter((id) => byKey.has(`rec:${id}`)), at: state.startAt, partial: state.startPartial || lostPart(state.startText), cancelled: state.startCancelled && !state.startSeen },
    } : {}),
    items,
  };
}

function lostPart(texts: readonly string[]): boolean {
  const all = texts.join('\n');
  for (const m of all.matchAll(/context continues in part (\d+) of (\d+)/g)) {
    if (!all.includes(`context, part ${m[1]} of ${m[2]}, continued`)) return true;
  }
  return false;
}

/** Fold one transcript (cached, resumed from where the last read stopped). */
export async function foldTranscript(path: string): Promise<{ state: FoldState; ms: number }> {
  const started = Date.now();
  const { state } = await folder.fold<FoldState>(path, 'chat-memory', init, step, { lineFilter });
  return { state, ms: Date.now() - started };
}

/**
 * The transcript of `id` among this project's conversation folders (C3.1): a regular file, no
 * symlink, its real path inside the real path of one of `dirs`. Null otherwise.
 */
export function transcriptIn(dirs: readonly string[], id: string): string | null {
  for (const dir of dirs) {
    let realDir: string;
    try { realDir = realpathSync(dir); } catch { continue; }
    const file = join(dir, `${id}.jsonl`);
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const real = realpathSync(file);
      if (!real.startsWith(realDir + sep) || relative(realDir, real) !== basename(real)) continue;
      return file;
    } catch { continue; }
  }
  return null;
}
