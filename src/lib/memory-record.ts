/**
 * One record shape for every memory (memory v5, plan decision 1, contract C1).
 *
 * Storage does not change: a rule stays an event-sourced record in its store, a soul / memory /
 * person-file bullet stays prose, a knowledge file stays a file. This module only names the shape
 * every reader shares and the one id derivation for prose bullets ({@link bulletId}), so two clones
 * that index the same file agree on every id with no clock and no shared state.
 *
 * A record is event-loaded iff it carries at least one path this CLI knows; every other record keeps
 * today's delivery exactly.
 */
import { createHash } from 'node:crypto';
import { foldAscii } from './fold-ascii.js';

/** `check`: a live record's check or alert (plan hafiza-yeni-yon C4): never a recall candidate; checks feed sleep, alerts the core. */
export type MemoryType = 'identity' | 'rule' | 'decision' | 'pattern' | 'example' | 'reference' | 'check';
export type MemoryScope = 'project' | `person:${string}` | 'person-global' | 'member';
export type MemorySeverity = 'critical' | 'high' | 'normal' | 'low';
export type MemoryStatus = 'active' | 'superseded' | 'archived';
export type MemoryLinkKind = 'same' | 'contradicts' | 'supersedes';
export interface MemoryLink { kind: MemoryLinkKind; id: string }
export interface MemorySource { file: string; anchor?: string; quote?: string; at?: string }
export interface MemoryRecord {
  id: string;            // rule id, bullet id (bulletId) or file id (`file:<rel path>`)
  title: string;
  key: string;           // English slug; derived from title when not written
  paths: string[];       // KNOWN event paths only (normalized)
  unknownPaths: string[];// written but not in this CLI's tree: kept, listed, never delivered by event
  loadWhen: string;
  type: MemoryType;
  scope: MemoryScope;
  learnedBy: string;     // 'person:<slug>' | 'agent' | 'sleep'
  severity: MemorySeverity;
  always: boolean;
  links: MemoryLink[];
  source: MemorySource;
  status: MemoryStatus;
  text: string;          // full body: rule text / bullet text / file body (guide cuts it)
  eventLoaded: boolean;  // paths.length > 0  (C1: event-loaded iff >=1 known path)
  // ── Live records (plan hafiza-yeni-yon C4): set for a `core/records.jsonl` record, absent elsewhere ──
  /** 0-1, from its written start and its distinct confirmations. */
  confidence?: number;
  /** ISO time of its newest write or confirm. */
  lastConfirmedAt?: string;
  /** The record that replaced it (a superseded record or bullet). */
  supersededBy?: string;
  /** A file record's one sentence ({@link fileSummary}): what `guide` prints for a long file. Absent elsewhere. */
  summary?: string;
}

/** Longest one-sentence summary of a file record. */
export const SUMMARY_MAX = 160;

/** Cut at a word inside `max` chars, with an ellipsis when cut. */
function cutAtWord(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:]+$/, '')}…`;
}

/** The first sentence of a text (whitespace folded); the whole text when it has no sentence end. */
function firstSentence(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?])(?=\s|$)/.exec(t);
  return m ? m[1]! : t;
}

/**
 * A file record's one sentence (plan guide-daraltma D3): the first sentence of its frontmatter
 * `description`, else the first prose sentence of its body (headings, tables, code and list markers
 * skipped), at most {@link SUMMARY_MAX} chars. Undefined when neither holds any text.
 */
export function fileSummary(description: unknown, body: string): string | undefined {
  if (typeof description === 'string' && description.trim()) return cutAtWord(firstSentence(description), SUMMARY_MAX);
  let fence = false;
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('```')) { fence = !fence; continue; }
    if (fence || !line || line.startsWith('#') || line.startsWith('|') || line.startsWith('>') || /^[-*_]{3,}$/.test(line)) continue;
    const text = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/\*\*/g, '').trim();
    if (text) return cutAtWord(firstSentence(text), SUMMARY_MAX);
  }
  return undefined;
}

export const MEMORY_SEVERITIES: readonly MemorySeverity[] = ['critical', 'high', 'normal', 'low'];
export const MEMORY_TYPES: readonly MemoryType[] = ['identity', 'rule', 'decision', 'pattern', 'example', 'reference', 'check'];
export const MEMORY_LINK_KINDS: readonly MemoryLinkKind[] = ['same', 'contradicts', 'supersedes'];

/** One of his ratings (plan puan-hafiza D5): the scorecard's `example`, never a tagging job. */
export function isRatingRecord(r: Pick<MemoryRecord, 'id' | 'type'>): boolean {
  return r.type === 'example' && r.id.startsWith('rt-');
}

/** A record that waits for an event path: no path yet and one could be given. A rating has
 *  none on purpose (only its linked rule's), so no untagged count, list or pass ever holds it. */
export function awaitsTagging(r: Pick<MemoryRecord, 'id' | 'type' | 'paths'>): boolean {
  return r.paths.length === 0 && !isRatingRecord(r);
}

export function isMemorySeverity(v: unknown): v is MemorySeverity {
  return typeof v === 'string' && (MEMORY_SEVERITIES as readonly string[]).includes(v);
}

/** Valid links of a written value; `bad` counts the entries that were not a link. */
export function readLinks(v: unknown): { links: MemoryLink[]; bad: number } {
  const links: MemoryLink[] = [];
  let bad = 0;
  if (v === undefined || v === null) return { links, bad };
  if (!Array.isArray(v)) return { links, bad: 1 };
  for (const x of v) {
    const o = x as Partial<MemoryLink> | null;
    if (o && typeof o === 'object' && typeof o.id === 'string' && o.id.trim()
      && (MEMORY_LINK_KINDS as readonly string[]).includes(String(o.kind))) {
      links.push({ kind: o.kind as MemoryLinkKind, id: o.id.trim() });
    } else bad += 1;
  }
  return { links, bad };
}

/** Stable across clones: sha-based short id from file + heading + normalized lead + ordinal. Prefix 'b-'. */
export function bulletId(fileRel: string, heading: string, lead: string, ordinal: number): string {
  const h = createHash('sha1').update(`${fileRel.replace(/\\/g, '/')}\n${heading.trim()}\n${lead}\n${ordinal}`).digest('hex');
  return `b-${h.slice(0, 10)}`;
}

const fold = (s: string): string => foldAscii(s).toLowerCase();

/** Normalized lead of a bullet: its **bold lead** if any, else its first eight words, lower-cased, punctuation-folded. */
export function bulletLead(bulletText: string): string {
  const t = bulletText.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim();
  const bold = /^(?:\[[^\]]*\]\s*)?\*\*(.+?)\*\*/.exec(t);
  const src = bold ? bold[1]! : t.split(/\s+/).slice(0, 8).join(' ');
  return fold(src).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function slugKey(title: string): string {
  const s = fold(title).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length <= 60) return s || 'untitled';
  const cut = s.slice(0, 60);
  const dash = cut.lastIndexOf('-');
  return (dash > 20 ? cut.slice(0, dash) : cut).replace(/-+$/, '');
}

/** Severity order for sorting: critical 0 .. low 3. */
export function severityRank(s: MemorySeverity): number {
  const i = MEMORY_SEVERITIES.indexOf(s);
  return i < 0 ? 2 : i;
}

/** Type order of a guide answer (decision 10): rule, decision, pattern, reference, identity. */
// `example` (plan puan-hafiza C4): one of his ratings, after the patterns and before the references.
const TYPE_ORDER: Record<MemoryType, number> = { rule: 0, decision: 1, pattern: 2, example: 3, reference: 4, identity: 5, check: 6 };
export function typeRank(t: MemoryType): number {
  return TYPE_ORDER[t] ?? 6;
}

/** Decision 10's order: always first, then severity, then type, then id. */
export function recordOrder(a: MemoryRecord, b: MemoryRecord): number {
  if (a.always !== b.always) return a.always ? -1 : 1;
  const s = severityRank(a.severity) - severityRank(b.severity);
  if (s !== 0) return s;
  const t = typeRank(a.type) - typeRank(b.type);
  if (t !== 0) return t;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ─── Bullets of a prose file ────────────────────────────────────────────────

export interface ProseBullet {
  /** The nearest heading above it ('' when none), without its #s. */
  heading: string;
  /** The bullet's full text, continuation lines included, list marker removed. */
  text: string;
  /** {@link bulletLead} of the text. */
  lead: string;
  /** How many earlier bullets under the same heading share this lead. */
  ordinal: number;
  /** 1-based line of the bullet's first line in the file (frontmatter included). */
  line: number;
  /** 1-based line of the bullet's last non-blank line (its continuation included). */
  endLine: number;
}

/**
 * The top-level bullets of a markdown file, in document order. Frontmatter and fenced code are
 * skipped; an indented line (or a nested bullet) continues the bullet above it. Pure.
 */
export function splitBullets(markdown: string): ProseBullet[] {
  const lines = markdown.split(/\r?\n/);
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, n) => n > 0 && l.trim() === '---');
    if (end > 0) i = end + 1;
  }
  const out: ProseBullet[] = [];
  const counts = new Map<string, number>();
  let heading = '';
  let cur: { heading: string; parts: string[]; line: number; end: number } | null = null;
  let fence = false;
  const close = (): void => {
    const c = cur;
    cur = null;
    if (!c) return;
    const text = c.parts.join('\n').trim();
    if (!text) return;
    const lead = bulletLeadOf(text);
    const k = `${c.heading}\u0000${lead}`;
    const ordinal = counts.get(k) ?? 0;
    counts.set(k, ordinal + 1);
    out.push({ heading: c.heading, text, lead, ordinal, line: c.line, endLine: c.end });
  };
  for (; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; if (cur) { cur.parts.push(l); cur.end = i + 1; } continue; }
    if (fence) { if (cur) { cur.parts.push(l); if (l.trim()) cur.end = i + 1; } continue; }
    const h = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(l);
    if (h) { close(); heading = h[1]!.trim(); continue; }
    const b = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(l);
    if (b) {
      close();
      cur = { heading, parts: [b[1]!], line: i + 1, end: i + 1 };
      continue;
    }
    if (cur && (/^\s+\S/.test(l) || l.trim() === '')) {
      if (l.trim() === '' && (i + 1 >= lines.length || !/^\s+\S/.test(lines[i + 1]!))) { close(); continue; }
      cur.parts.push(l.trim() === '' ? '' : l.replace(/^\s{1,4}/, ''));
      if (l.trim() !== '') cur.end = i + 1;
      continue;
    }
    close();
  }
  close();
  return out;
}

/** The lead of a bullet whose list marker is already removed. */
function bulletLeadOf(text: string): string {
  return bulletLead(text.split('\n', 1)[0]!);
}

/** A short display title for a bullet: its bold lead, else its first line cut to 80 chars. */
export function bulletTitle(text: string): string {
  const first = text.split('\n', 1)[0]!.trim();
  const bold = /^(?:\[[^\]]*\]\s*)?\*\*(.+?)\*\*/.exec(first);
  const t = (bold ? bold[1]! : first).replace(/[*`]/g, '').trim();
  if (t.length <= 80) return t;
  const cut = t.slice(0, 79);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 30 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}
