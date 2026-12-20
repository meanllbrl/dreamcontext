/**
 * Loading by event (plan kural-yeri C7, C8, decisions 10, 11).
 *
 * {@link detect} maps one tool call to the event paths it is about, with what the gate does on the
 * first unserved call of an agent: `inject` (reversible work: the records ride as context on the
 * allowed call) or `refuse` (something that cannot be taken back: refused once with its records as
 * the reason, the retry passes). Pure and cheap: no file or store is read, so a call that matches
 * nothing costs a few regexes.
 *
 * The rest renders a `guide` answer from the memory index (`recordsForPaths`): the same text for
 * `dreamcontext guide <path>`, an injection and a refusal, so an agent reads one shape everywhere.
 */
import { MEMORY_ROOTS, normalizePath, pathCovers } from './memory-paths.js';
import type { MemoryRecord } from './memory-record.js';
import { foldAscii } from './fold-ascii.js';
import { buildMemoryIndex, eventCounts, hasTaggedRecord } from './memory-index.js';
import { SUPER_RATING_SOURCE } from './memory-rating-channel.js';
import { actKind, deliverForTurn, type ActKind, type DeliveryMember } from './rules-delivery.js';
import { isLongFile } from './section-map.js';

export type DetectorMode = 'inject' | 'refuse';

export interface DetectorRow {
  /** Known event paths (normalized). */
  paths: string[];
  mode: DetectorMode;
  /** What the call is, for the refusal's lead (`git push`, `vercel deploy`, `a paid generation`). */
  label: string;
  /** Today's act kind, when the call is one (its `at: act` rules and patterns still open with it). */
  act?: ActKind;
}

/** Where each of today's act kinds lives on the tree. */
export const ACT_PATHS: Readonly<Record<ActKind, string>> = {
  'npm publish': 'engineering/release',
  'git push': 'engineering/release',
  'git tag': 'engineering/release',
  'gh release': 'engineering/release',
  'gh pr merge': 'engineering/release',
  send: 'communication/team',
};

/** One call of each act kind, as `actKind` reads it: what opens that kind's `at: act` text for `guide`. */
const ACT_SAMPLE_CALLS: Readonly<Record<ActKind, { tool_name: string; tool_input: Record<string, unknown> }>> = {
  'npm publish': { tool_name: 'Bash', tool_input: { command: 'npm publish' } },
  'git push': { tool_name: 'Bash', tool_input: { command: 'git push' } },
  'git tag': { tool_name: 'Bash', tool_input: { command: 'git tag v0.0.0' } },
  'gh release': { tool_name: 'Bash', tool_input: { command: 'gh release create v0.0.0' } },
  'gh pr merge': { tool_name: 'Bash', tool_input: { command: 'gh pr merge 1' } },
  send: { tool_name: 'mcp__dreamcontext__send', tool_input: {} },
};

/** Today's act kinds that live on (or under) any of the paths. */
export function actKindsOn(paths: readonly string[]): ActKind[] {
  return (Object.keys(ACT_PATHS) as ActKind[]).filter((k) => paths.some((p) => pathCovers(p, ACT_PATHS[k]) || pathCovers(ACT_PATHS[k], p)));
}

/**
 * Today's act text (the untagged `at: act` rules and the matching sections of `at: act` patterns,
 * exactly what the act gate opens) for every act kind on the paths, deduplicated in kind order. A
 * `guide` answer carries it, so a path it serves has truly shown what the act gate would have
 * (plan kural-yeri C9: served means shown). Never throws: a failure is no lines.
 */
export function todayActText(contextRoot: string, paths: readonly string[], opts: { home?: string; member?: DeliveryMember | null } = {}): { kinds: ActKind[]; lines: string[] } {
  const kinds = actKindsOn(paths);
  const lines: string[] = [];
  for (const kind of kinds) {
    try {
      const d = deliverForTurn(contextRoot, { surface: 'act', ...ACT_SAMPLE_CALLS[kind] }, { ...(opts.home ? { home: opts.home } : {}), member: opts.member ?? null });
      for (const l of d.moment) if (!lines.includes(l)) lines.push(l);
    } catch { /* this kind opens nothing */ }
  }
  return { kinds, lines };
}

/** Today's act as a refuse row (every hook format keeps today's act gate). */
export function actRow(act: ActKind): DetectorRow {
  return { paths: [ACT_PATHS[act]], mode: 'refuse', label: act, act };
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Quoted text is one opaque word, so a commit message saying "git push" or "fal" is never the command. */
function unquote(command: string): string {
  return command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, ' __q__ ');
}

/** A word on its own: no letter or digit right before or after it (`fal` is not in `false` or `fallback`). */
const W = (body: string): RegExp => new RegExp(`(?<![A-Za-z0-9])(?:${body})(?![A-Za-z0-9])`, 'i');

const RELEASE_RE = W('vercel\\s+deploy|firebase\\s+deploy|wrangler\\s+(?:deploy|publish)|dreamcontext\\s+builder\\s+(?:ship|install)');
const POST_RE = W('dreamcontext\\s+automations\\s+post');
const PAID_RE = W('fal|elevenlabs|minimax');
/** A call to a paid generation API's own host (a curl, a fetch from a one-liner). */
const PAID_HOST_RE = /https?:\/\/(?:[a-z0-9-]+\.)*(?:fal\.run|fal\.ai|fal\.media|elevenlabs\.io|minimax(?:i)?\.(?:io|chat|com))(?![a-z0-9-])/i;
/** The paid generators' own CLIs, as a command word. */
const PAID_BINS = new Set(['fal', 'fal-ai', 'elevenlabs', 'minimax']);
/** Binaries that are paid only when the call names image or video (the gemini CLI as a media generator, not a runtime). */
const MEDIA_ONLY_BINS = new Set(['gemini']);
const GEMINI_MEDIA_RE = /(?<![A-Za-z0-9])gemini(?![A-Za-z0-9])[^;&|\n]*?(?<![A-Za-z0-9])(?:image|images|video|videos)(?![A-Za-z0-9])/i;
/** An MCP tool whose operation only reads (list, get, retrieve…): never a charge or a generation. */
const READ_OP_RE = /^(?:list|get|retrieve|search|read|fetch|find|describe|status|check|lookup|balance|query|view|show)(?![a-z])/i;
const VIDEO_RE = W('remotion\\s+render|ffmpeg|dreamcontext\\s+studio\\s+add');
const MOCKUP_RE = W('dreamcontext\\s+whiteboard\\s+(?:draw|mockup)');
const AGENTS_RE = W('super\\s+delegate');
const PLAN_RE = W('dreamcontext\\s+plan\\s+(?:open|packet)');
const PAY_MCP_RE = W('stripe|paddle|payrails');
const MSG_MCP_RE = /(?<![a-z0-9])(?:slack|whatsapp|telegram|gmail|mail|email|discord)(?![a-z0-9])/i;
const MSG_VERB_RE = /(?<![a-z0-9])(?:send|post|reply|publish|broadcast)/i;

/** Each simple command's words (split on ; & | newlines and parentheses), quotes already opaque. */
function segments(unq: string): string[][] {
  return unq.split(/[;&|\n()]+/).map((s) => s.trim().split(/\s+/).filter(Boolean)).filter((t) => t.length > 0);
}

/** The command word of a segment: env assignments and `sudo`/`exec`/`npx` skipped. */
function commandWord(t: readonly string[]): { word: string; at: number } | null {
  let i = 0;
  while (i < t.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t[i]!) || ['sudo', 'command', 'exec', 'env', 'time', 'nohup', 'nice', 'npx'].includes(t[i]!))) i += 1;
  const w = t[i];
  if (!w) return null;
  return { word: w.split('/').pop()!, at: i };
}

function bashRows(command: string): DetectorRow[] {
  const out: DetectorRow[] = [];
  const unq = unquote(command);
  const act = actKind('Bash', { command });
  if (act) out.push(actRow(act));
  else {
    const m = RELEASE_RE.exec(unq);
    if (m) out.push({ paths: ['engineering/release'], mode: 'refuse', label: m[0].replace(/\s+/g, ' ') });
  }
  if (POST_RE.test(unq)) out.push({ paths: ['communication/team'], mode: 'refuse', label: 'dreamcontext automations post' });
  // A paid generation runs its CLI, calls its API host, or asks the gemini CLI for media; a read, a
  // grep or an install that merely names fal or elevenlabs is none of these.
  const segs = segments(unq);
  const paidBin = segs.some((t) => {
    const cw = commandWord(t);
    return !!cw && (PAID_BINS.has(cw.word.toLowerCase()) || (MEDIA_ONLY_BINS.has(cw.word) && GEMINI_MEDIA_RE.test(t.join(' '))));
  });
  if (paidBin || PAID_HOST_RE.test(command)) out.push({ paths: ['design/creative'], mode: 'refuse', label: 'a paid generation' });
  if (segs.some((t) => {
    const cw = commandWord(t);
    // `stripe` as the command, with an operation that is not a read (`stripe prices list` reads).
    return cw?.word === 'stripe' && !t.slice(cw.at + 1).some((w) => READ_OP_RE.test(w));
  })) out.push({ paths: ['engineering/payments'], mode: 'refuse', label: 'stripe' });
  if (VIDEO_RE.test(unq)) out.push({ paths: ['design/video'], mode: 'inject', label: 'video work' });
  if (MOCKUP_RE.test(unq)) out.push({ paths: ['presentation/mockup', 'design/ui'], mode: 'inject', label: 'a mockup' });
  if (AGENTS_RE.test(unq)) out.push({ paths: ['engineering/agents'], mode: 'inject', label: 'a dispatch' });
  if (PLAN_RE.test(unq)) out.push({ paths: ['presentation/plan'], mode: 'inject', label: 'a plan' });
  return out;
}

function fileRows(file: string, toolName: string): DetectorRow[] {
  const f = file.replace(/\\/g, '/');
  if (!f) return [];
  if (toolName === 'Write' && /\.html?$/i.test(f) && /(?:^|\/)(?:tmp|whiteboards)\//.test(f)) {
    return [{ paths: ['presentation/mockup', 'design/ui'], mode: 'inject', label: 'a mockup' }];
  }
  if (/(?:^|\/)(?:dashboard|desktop)\//.test(f) || /\.(?:tsx|css)$/i.test(f)) {
    return [{ paths: ['design/ui', 'engineering/code'], mode: 'inject', label: 'a UI edit' }];
  }
  if (/(?:^|\/)src\//.test(f)) return [{ paths: ['engineering/code'], mode: 'inject', label: 'a code edit' }];
  return [];
}

function mcpRows(toolName: string): DetectorRow[] {
  const out: DetectorRow[] = [];
  const own = toolName.split('__').slice(1).join('__') || toolName;
  // The operation part (after the server name): a list/get/retrieve reads, it never charges or generates.
  const op = toolName.split('__').slice(2).join('__');
  const reads = READ_OP_RE.test(op);
  if (!reads && PAY_MCP_RE.test(own)) out.push({ paths: ['engineering/payments'], mode: 'refuse', label: 'a payment tool' });
  if (!reads && (PAID_RE.test(own) || GEMINI_MEDIA_RE.test(own.replace(/_/g, ' ')))) out.push({ paths: ['design/creative'], mode: 'refuse', label: 'a paid generation' });
  const act = actKind(toolName, {});
  if (act) out.push(actRow(act));
  else if (MSG_MCP_RE.test(own.replace(/_/g, ' ')) && MSG_VERB_RE.test(own.replace(/_/g, ' '))) {
    out.push({ paths: ['communication/team'], mode: 'refuse', label: 'send' });
  }
  return out;
}

/**
 * The detector table (C8): which event paths a call is about, and inject or refuse. Pure, never
 * throws; `[]` for anything not in the table.
 */
export function detect(toolName: string, toolInput: Record<string, unknown>): DetectorRow[] {
  try {
    let rows: DetectorRow[] = [];
    if (toolName === 'Bash') rows = bashRows(str(toolInput.command));
    else if (toolName === 'Edit' || toolName === 'Write' || toolName === 'MultiEdit' || toolName === 'NotebookEdit') {
      rows = fileRows(str(toolInput.file_path) || str(toolInput.notebook_path), toolName);
    } else if (toolName === 'Agent' || toolName === 'Task') rows = [{ paths: ['engineering/agents'], mode: 'inject', label: 'a dispatch' }];
    else if (toolName.startsWith('mcp__')) rows = mcpRows(toolName);
    // Every path a row names is on the tree (a row naming a leaf this CLI dropped matches nothing).
    return rows
      .map((r) => ({ ...r, paths: r.paths.map(normalizePath).filter((p): p is string => p !== null) }))
      .filter((r) => r.paths.length > 0);
  } catch { return []; }
}

/**
 * The event paths a shell command asks for with `dreamcontext guide <path...>` (known paths only,
 * normalized). `[]` when it runs no guide.
 */
export function guidePathsIn(command: string): string[] {
  const out: string[] = [];
  for (const t of segments(unquote(command))) {
    const cw = commandWord(t);
    if (!cw || cw.word !== 'dreamcontext' || t[cw.at + 1] !== 'guide') continue;
    const args = t.slice(cw.at + 2).filter((a) => !a.startsWith('-'));
    // A slash argument that is no known path makes the CLI refuse the whole call (parseGuideArgs):
    // nothing was shown, so nothing is served.
    if (args.some((a) => a.includes('/') && !normalizePath(a))) continue;
    for (const a of args) {
      const n = normalizePath(a);
      if (n && !out.includes(n)) out.push(n);
    }
  }
  return out;
}

// ─── Rendering a guide answer ───────────────────────────────────────────────

/** The records a session may get: every non-member record, and only THIS session member's own rules
 *  and ratings. A member session never gets the Super's ratings (plan puan-hafiza C5, G3). */
export function forSessionMember(records: readonly MemoryRecord[], memberSlug: string | null | undefined): MemoryRecord[] {
  return records.filter((r) => (r.scope !== 'member' || (!!memberSlug && r.source.file === `member:${memberSlug}`))
    && !(memberSlug && r.source.file === SUPER_RATING_SOURCE));
}

/** The layer a record lives in, as a guide header names it. */
export function layerName(r: Pick<MemoryRecord, 'scope' | 'source'>): string {
  return r.scope === 'member' ? r.source.file : r.scope;
}

/**
 * Longest file record printed whole (plan guide-daraltma D1). A longer one is its pointer line: the
 * longest rule or bullet measured was 445 chars, so 600 keeps every rule-sized file whole.
 */
export const FILE_WHOLE_MAX = 600;

/** The `_dream_context/`-relative (or `~`) path an agent reads a record's file at. */
function readPath(file: string): string {
  return file.startsWith('~') ? file : `_dream_context/${file}`;
}

/** A root's main pattern file (`knowledge/patterns/<root>.md`): a list of rules, printed whole at any length (D2). */
function isRootPatternFile(file: string): boolean {
  return MEMORY_ROOTS.some((root) => file === `knowledge/patterns/${root}.md`);
}

/**
 * How a record prints (D1, D2, D4): `whole` (its body) or `pointer` (one line: title, summary, path).
 * A file record (`file:<rel>`) of any type is a pointer only when its body is longer than
 * {@link FILE_WHOLE_MAX} and it is not a root's main pattern file: a rule-sized file is never cut or
 * filtered by words. Every non-file record (a rule, a bullet, a V2 live fact) is whole: its text is
 * the memory, and its source is a store, never a file to read.
 */
export function recordForm(r: MemoryRecord): 'whole' | 'pointer' {
  if (!r.id.startsWith('file:')) return 'whole';
  if (isRootPatternFile(r.source.file)) return 'whole';
  return r.text.trim().length > FILE_WHOLE_MAX ? 'pointer' : 'whole';
}

/** What a query found in one long file record (D6). */
export interface QueryMatch { score: number; sections: string[] }

/** Folded query words: lower-case ASCII (Turkish safe), letters and digits only, no repeats. */
export function queryWords(words: readonly string[]): string[] {
  const out: string[] = [];
  for (const w of words) {
    for (const part of foldAscii(w).toLowerCase().split(/[^a-z0-9]+/)) if (part && !out.includes(part)) out.push(part);
  }
  return out;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Where the (folded) words hit one record: title or summary 3, a `##` heading 2, the body 1, per
 * distinct word; the headings that hold any word. Null when no word is anywhere (D6).
 */
export function matchQuery(r: MemoryRecord, words: readonly string[]): QueryMatch | null {
  const ws = queryWords(words);
  if (ws.length === 0) return null;
  const fold = (s: string): string => foldAscii(s).toLowerCase();
  const head = fold(`${r.title}\n${r.summary ?? ''}`);
  const headings = r.text.split('\n').filter((l) => /^#{2,6}\s/.test(l)).map((l) => l.replace(/^#+\s+/, '').trim());
  const foldedHeadings = headings.map(fold);
  const body = fold(r.text);
  let score = 0;
  const sections: string[] = [];
  for (const w of ws) {
    const re = W(esc(w));
    if (re.test(head)) score += 3;
    let inHeading = false;
    foldedHeadings.forEach((h, i) => {
      if (re.test(h)) { inHeading = true; if (!sections.includes(headings[i]!)) sections.push(headings[i]!); }
    });
    if (inHeading) score += 2;
    if (re.test(body)) score += 1;
  }
  return score > 0 ? { score, sections } : null;
}

/** A file record long enough that memory names its headings instead of saying read it (plan baslik-okuma). */
function isLongRecordFile(r: MemoryRecord): boolean {
  return isLongFile(r.text.length) && !r.source.file.startsWith('~') && r.source.file.endsWith('.md');
}

/**
 * A record's pointer line: `title: summary (read <file>)`, or `title: read <file>` with no summary (D1). A long
 * file (plan baslik-okuma) points at its heading list instead: the agent picks headings, never reads it whole.
 */
function pointerBody(r: MemoryRecord): string {
  const file = readPath(r.source.file);
  const how = isLongRecordFile(r)
    ? `${Math.round(r.text.length / 1000)}k chars; pick headings: dreamcontext memory read ${file}`
    : `read ${file}`;
  return r.summary ? `${r.title}: ${r.summary} (${how})` : `${r.title}: ${how}`;
}

/** The `memory read` call that loads exactly the matched headings of a long file. */
function pickCommand(r: MemoryRecord, sections: readonly string[]): string {
  if (!isLongRecordFile(r) || sections.length === 0) return '';
  const names = sections.map((s) => s.replace(/^#+\s*/, '').replace(/[|"`$\\]/g, ' ').trim()).filter(Boolean);
  return names.length > 0 ? ` → dreamcontext memory read ${readPath(r.source.file)} --sections "${names.join('|')}"` : '';
}

/**
 * One record of a guide answer: `[id] type · layer · paths`, then its body as {@link recordForm}
 * decides; a query match adds `sections: <headings>` under a pointer (D6).
 */
export function renderRecord(r: MemoryRecord, _asked: readonly string[], opts: { match?: QueryMatch | null } = {}): string {
  const head = `[${r.id}] ${r.type} · ${layerName(r)} · ${r.paths.join(', ')}`;
  if (recordForm(r) === 'pointer') {
    const sections = opts.match && opts.match.sections.length > 0
      ? `\nsections: ${opts.match.sections.join(' · ')}${pickCommand(r, opts.match.sections)}`
      : '';
    return `${head}\n${pointerBody(r)}${sections}`;
  }
  const body = r.text.trim();
  return body ? `${head}\n${body}` : head;
}

/**
 * The narrowest form of a record: its head and `title: read <file>` for a file record, else
 * `title: dreamcontext guide <paths>` (a rule's source is a store or `member:<slug>`, never a file to read).
 */
function shortestForm(r: MemoryRecord, asked: readonly string[]): string {
  const head = `[${r.id}] ${r.type} · ${layerName(r)} · ${r.paths.join(', ')}`;
  if (r.id.startsWith('file:')) return `${head}\n${r.title}: read ${readPath(r.source.file)}`;
  return `${head}\n${r.title}: dreamcontext guide ${asked.join(' ')}`;
}

/**
 * Records rendered in order inside `max` chars, separators (2 per block) included, for any input
 * (plan guide-daraltma C5). A record wider than the room left is shown by its shortest form; when
 * even that does not fit, one last line names how many are left and the command that prints them.
 */
export function renderRecords(records: readonly MemoryRecord[], asked: readonly string[], max: number): string[] {
  const out: string[] = [];
  let used = 0;
  const cmd = `\`dreamcontext guide ${asked.join(' ')}\``;
  const moreLine = (left: number): string => `- … ${left} more: ${cmd}`;
  for (let i = 0; i < records.length; i++) {
    const last = i === records.length - 1;
    // Room this record may take: the rest, less the "more" line unless nothing comes after it.
    const room = max - used - 2 - (last ? 0 : moreLine(records.length - i - 1).length + 2);
    let block = renderRecord(records[i]!, asked);
    if (block.length > room) block = shortestForm(records[i]!, asked);
    if (block.length > room) {
      const more = moreLine(records.length - i);
      if (used + more.length + 2 <= max) out.push(more);
      return out;
    }
    out.push(block);
    used += block.length + 2;
  }
  return out;
}

/** Room an injection takes inside the one PreToolUse answer. */
export const INJECT_MAX_CHARS = 6_000;

/** The context an `inject` row adds to an allowed call; null when no record is on its paths. */
export function injectionText(records: readonly MemoryRecord[], paths: readonly string[]): string | null {
  if (records.length === 0) return null;
  const header = `Before this ${paths.join(', ')} work, his memory for it (\`dreamcontext guide ${paths.join(' ')}\`):`;
  // The header is part of the room (C5): the whole injection stays inside INJECT_MAX_CHARS.
  return [header, ...renderRecords(records, paths, INJECT_MAX_CHARS - header.length)].join('\n\n');
}

/** The pattern files under a root, from the root's records (the main pattern file's computed list, decision 3). */
export function referenceList(root: string, rootRecords: readonly MemoryRecord[]): string[] {
  const main = `knowledge/patterns/${root}.md`;
  const out: string[] = [];
  for (const r of rootRecords) {
    if (r.type !== 'pattern' || r.source.file === main || out.includes(r.source.file)) continue;
    out.push(r.source.file);
  }
  return out.sort();
}

// ─── The per-turn line (decision 12) ────────────────────────────────────────

/** The one per-turn line once the vault holds a tagged record. */
export const GUIDE_TURN_LINE = `Memory loads by event (${MEMORY_ROOTS.join(', ')}): before that work run \`dreamcontext guide <path> [words]\` (e.g. design/ui, engineering/release beta: words narrow the long files); a release, an outbound message, a paid generation or a payment is stopped once with its rules.`;

/**
 * The session-start `Events:` line (decision 12): records per root, the untagged count, and the
 * command. Null while the vault holds no tagged record (an upgraded vault prints nothing new). Never throws.
 */
export function eventsLine(contextRoot: string, gate: string | null, memberSlug: string | null | undefined, home?: string): string | null {
  try {
    const opts = { gate, ...(home ? { home } : {}) };
    if (!hasTaggedRecord(contextRoot, opts)) return null;
    const { perRoot, untagged } = eventCounts(forSessionMember(buildMemoryIndex(contextRoot, opts).records, memberSlug));
    return `Events: ${MEMORY_ROOTS.map((r) => `${r} ${perRoot[r] ?? 0}`).join(', ')} · untagged ${untagged} · dreamcontext guide <path>`;
  } catch { return null; }
}

// ─── The update notice an old CLI shows (decision 17) ───────────────────────

// Defined in core-index (a leaf module) so the doctor's size audit strips the same block the snapshot does.
export { UPDATE_NOTICE_OPEN, UPDATE_NOTICE_CLOSE, stripUpdateNotice } from './core-index.js';
