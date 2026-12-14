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
import { buildMemoryIndex, eventCounts, hasTaggedRecord } from './memory-index.js';
import { actKind, deliverForTurn, type ActKind, type DeliveryMember } from './rules-delivery.js';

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
    for (const a of t.slice(cw.at + 2)) {
      if (a.startsWith('-')) continue;
      const n = normalizePath(a);
      if (n && !out.includes(n)) out.push(n);
    }
  }
  return out;
}

// ─── Rendering a guide answer ───────────────────────────────────────────────

/** The records a session may get: every non-member record, and only THIS session member's own rules. */
export function forSessionMember(records: readonly MemoryRecord[], memberSlug: string | null | undefined): MemoryRecord[] {
  return records.filter((r) => r.scope !== 'member' || (!!memberSlug && r.source.file === `member:${memberSlug}`));
}

/** The layer a record lives in, as a guide header names it. */
export function layerName(r: Pick<MemoryRecord, 'scope' | 'source'>): string {
  return r.scope === 'member' ? r.source.file : r.scope;
}

/** How much of a pattern is shown when no section names the path. */
export const PATTERN_HEAD_CHARS = 1_500;

function nameWords(paths: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of paths) {
    const n = normalizePath(p);
    if (!n) continue;
    const w = n.split('/').pop()!;
    if (!out.includes(w)) out.push(w);
  }
  return out;
}

/** A pattern cut to the sections that name the asked leaves; else its first {@link PATTERN_HEAD_CHARS} chars. */
export function patternCut(text: string, asked: readonly string[]): string {
  const body = text.trim();
  const words = nameWords(asked);
  const parts = body.split(/^(?=## )/m);
  const hit = (s: string): boolean => words.some((w) => W(w).test(s));
  const sections = parts.filter((p) => p.startsWith('## ') && hit(p));
  if (sections.length > 0) return sections.map((s) => s.trim()).join('\n\n');
  if (body.length <= PATTERN_HEAD_CHARS) return body;
  const cut = body.slice(0, PATTERN_HEAD_CHARS);
  const nl = cut.lastIndexOf('\n');
  return `${(nl > PATTERN_HEAD_CHARS / 2 ? cut.slice(0, nl) : cut).trimEnd()}\n…`;
}

/** One record of a guide answer: `[id] type · layer · paths`, then its body (C7). */
export function renderRecord(r: MemoryRecord, asked: readonly string[]): string {
  const head = `[${r.id}] ${r.type} · ${layerName(r)} · ${r.paths.join(', ')}`;
  let body: string;
  if (r.type === 'pattern') body = patternCut(r.text, asked);
  else if (r.type === 'reference') body = `${r.title}: read ${r.source.file.startsWith('~') ? r.source.file : `_dream_context/${r.source.file}`}`;
  else body = r.text.trim();
  return body ? `${head}\n${body}` : head;
}

/**
 * Records rendered in order, whole, inside `max` chars; what does not fit is one last line naming
 * how many and the command that prints them all. Never cuts a record.
 */
export function renderRecords(records: readonly MemoryRecord[], asked: readonly string[], max: number): string[] {
  const out: string[] = [];
  let used = 0;
  const cmd = `\`dreamcontext guide ${asked.join(' ')}\``;
  for (let i = 0; i < records.length; i++) {
    const block = renderRecord(records[i]!, asked);
    if (used + block.length + 2 > max && out.length > 0) {
      out.push(`- … ${records.length - i} more: ${cmd}`);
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
  return [`Before this ${paths.join(', ')} work, his memory for it (\`dreamcontext guide ${paths.join(' ')}\`):`,
    ...renderRecords(records, paths, INJECT_MAX_CHARS)].join('\n\n');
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
export const GUIDE_TURN_LINE = `Memory loads by event (${MEMORY_ROOTS.join(', ')}): before that work run \`dreamcontext guide <path>\` (e.g. design/ui, engineering/release); a release, an outbound message, a paid generation or a payment is stopped once with its rules.`;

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

export const UPDATE_NOTICE_OPEN = '<!-- dc:update-notice -->';
export const UPDATE_NOTICE_CLOSE = '<!-- /dc:update-notice -->';

/** The soul without the block written for old CLIs; the text unchanged when there is none. */
export function stripUpdateNotice(text: string): string {
  if (!text.includes(UPDATE_NOTICE_OPEN)) return text;
  return text.replace(/[ \t]*<!-- dc:update-notice -->[\s\S]*?<!-- \/dc:update-notice -->[ \t]*\r?\n?/g, '');
}
