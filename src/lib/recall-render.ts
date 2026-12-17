// How judged recall picks are printed, and the late answer an allowed tool call carries. Apart from
// hook.ts so the PreToolUse gate bundle (src/cli/gate.ts) can print it without the whole CLI.
import { markSessionRecall, sessionRecall } from './hook-delivery.js';
import { takeLateRecall } from './recall-late.js';
import type { JudgedHit } from './recall-judged.js';
import { isLongFile, renderHeadingList, sectionMapFor } from './section-map.js';

/**
 * The read-path directive attached to an `insight` recall hit.
 *
 * An insight hit is NOT a "go read this file" hit — the manifest's prose is
 * only the meaning; the numbers live in `lab/cache/<slug>.json` and `lab show`
 * is the only call that prints them. Without this line an insight renders
 * exactly like a knowledge hit and the closing gate says "READ the related
 * file(s)", which is the wrong instruction for a metric: the real past failure
 * is an agent asked for revenue reaching for a billing MCP while the synced
 * series was already in the brain (SKILL.md Operational Rule 13).
 *
 * This fires on EVERY prompt, so it is the one rung of the rule-13 ladder that
 * does not depend on the skill body being loaded or on the snapshot surviving
 * its budget — both of which can be absent exactly when the metric is asked for.
 *
 * `vault` set ⇒ the hit came from a federated peer, where `lab show` cannot
 * reach: point at the peer's own vault instead of printing a command that fails.
 */
export function insightReadDirective(slug: string, vault?: string): string {
  const how = vault
    ? `read \`${vault}\`'s \`lab/insights/${slug}.md\` + \`lab/cache/${slug}.json\` (or run \`lab show ${slug}\` in that vault)`
    : `\`dreamcontext lab show ${slug}\` — cached series, never fetches`;
  return `    → ALREADY TRACKED as an insight: ${how}. Do NOT fetch this metric from an API, an MCP tool, or a one-off script; only \`lab sync ${slug}\` when the cache is TTL-stale.`;
}

/** A recalled file's size, so the agent reads the matching section of a big one, never the whole (MM-13). */
export function hitSize(body: string | number): string {
  const n = typeof body === 'number' ? body : body.length;
  return n >= 1000 ? `${Math.round(n / 1000)}k chars` : `${n} chars`;
}

/** A snippet or title as printed: one line, at most `max` chars (MM-4). */
export function capLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${Array.from(flat.slice(0, max - 1)).join('')}…` : flat;
}

/**
 * A long markdown hit's heading map (plan baslik-okuma): the headings with line ranges and sizes and the one
 * line that says to load only the picked ones. Empty for a short file, a non-markdown doc, an insight, or a
 * file that cannot be read (a link, gone): the hit then prints as before.
 */
export function longFileLines(doc: { type: string; path: string; relPath: string; bodyChars?: number }, matched?: string, form: 'hook' | 'full' = 'hook'): string[] {
  if (doc.type === 'insight' || !doc.path.endsWith('.md')) return [];
  if (typeof doc.bodyChars === 'number' && !isLongFile(doc.bodyChars)) return [];
  const map = sectionMapFor(doc.path);
  if (!map || !isLongFile(map.chars) || map.sections.length === 0) return [];
  // The prompt hook shares one output budget with every other block (HOOK_OUTPUT_MAX_CHARS): a hit gets a small
  // room there, so three long hits never push the recall block out of the turn (review r1).
  const room = form === 'hook' ? HOOK_HEADING_ROOM : 1_500;
  return renderHeadingList(map, { file: doc.relPath, room, compact: form === 'hook', ...(matched ? { matched } : {}) });
}

/** A long hit's heading lines in the prompt hook: about four headings, the matched one always among them. */
export const HOOK_HEADING_ROOM = 360;

/** Snippets are capped at render, so the fit step never has to cut a hit (MM-4). */
export const RECALL_SNIPPET_MAX_CHARS = 200;

/**
 * The judged block: must picks first, then confident ones, each with the judge's reason and the passage
 * it read. No count cap: every pick arrives (the hook's byte budget still applies to the whole turn).
 */
export function renderJudgedBlock(hits: readonly JudgedHit[], label: string): string[] {
  const lines: string[] = ['', `— Memory recall (${label}, top ${hits.length}) —`];
  for (const h of hits) {
    const size = h.doc.type === 'insight' ? '' : `  (${hitSize(h.doc.bodyChars)})`;
    lines.push(`  [${h.doc.type}${h.level >= 2 ? ' · must' : ''}] ${h.doc.relPath}${size}`);
    // A task the judge only rated confident is named, never briefed: measured, it was opened on 5% of the
    // turns it arrived on (must tasks 21%), and dropping it lost must files on the gold set (Unit 3).
    if (isCompactPick(h)) continue;
    if (h.reason) lines.push(`    Why: ${capLine(h.reason, RECALL_SNIPPET_MAX_CHARS)}`);
    else if (h.doc.description) lines.push(`    ${capLine(h.doc.description, RECALL_SNIPPET_MAX_CHARS)}`);
    if (h.doc.type === 'insight') lines.push(insightReadDirective(h.doc.slug));
    // A record's chain (plan hafiza-yeni-yon D17): one line per link, newest first, instead of the passage.
    if (h.doc.chain && h.doc.chain.length > 0) {
      lines.push(...chainBlock(h.doc.chain));
      continue;
    }
    const at = h.section.heading ? `§ ${capLine(h.section.heading, 80)}: ` : '';
    const text = h.section.text.slice(0, 200);
    if (text) lines.push(`    > ${at}${text}${h.section.text.length > 200 ? '…' : ''}`);
    lines.push(...longFileLines(h.doc, h.section.heading || undefined));
  }
  return lines;
}

/** Each chain link is cut to this many characters on its own line. */
export const CHAIN_LINK_MAX_CHARS = 200;
/** At most this many links of one chain are printed; the older rest is counted in one line. */
export const CHAIN_MAX_LINKS = 6;

/**
 * A record's chain as printed under its pick: newest first, one line per link, each link capped on its own,
 * at most {@link CHAIN_MAX_LINKS} links (so one long chain cannot fill the turn's recall budget).
 */
export function chainBlock(chain: readonly string[]): string[] {
  const shown = chain.slice(0, CHAIN_MAX_LINKS);
  const lines = shown.map((l) => `    > ${capLine(l, CHAIN_LINK_MAX_CHARS)}`);
  const more = chain.length - shown.length;
  if (more > 0) lines.push(`    > … ${more} older value${more === 1 ? '' : 's'}`);
  return lines;
}

/** A pick printed as its path line only: a task the judge rated confident, not must. */
export function isCompactPick(h: Pick<JudgedHit, 'level'> & { doc: Pick<JudgedHit['doc'], 'type'> }): boolean {
  return h.doc.type === 'task' && h.level < 2;
}

/** The late answer's header label: what judged it, and that it came after the turn began. */
export function lateRecallLabel(label: string, when: 'turn' | 'next'): string {
  return when === 'turn'
    ? `${label} · late answer to this message`
    : `${label} · late answer to the previous message · still among this one's candidates`;
}

/**
 * The late recall answer an allowed tool call of the main agent carries (recall-late.ts): this turn's,
 * once its judge answered, never on a sub-agent's call (`agent_id`: it never saw his message). Null
 * when there is none, it is not ready yet, or every pick is already in context. Marks what it delivers.
 */
export function lateRecallForCall(input: Record<string, unknown>, home?: string): string | null {
  const sid = typeof input.session_id === 'string' ? input.session_id : '';
  if (!sid || typeof input.agent_id === 'string') return null;
  const promptId = typeof input.prompt_id === 'string' ? input.prompt_id : null;
  const got = takeLateRecall(sid, { promptId, ...(home ? { home } : {}) });
  if (got.status !== 'ready') return null;
  const inContext = sessionRecall(sid, home).inContext;
  const hits = got.hits.filter((h) => !inContext.has(h.key));
  markSessionRecall(sid, hits.map((h) => h.key), got.shown, home);
  if (hits.length === 0) return null;
  return renderJudgedBlock(hits, lateRecallLabel(got.label, 'turn')).join('\n').trimStart();
}

/**
 * The previous turn's late picks this turn still has a use for: among this turn's candidates (`shown`),
 * not delivered by this turn's own judge, not already in context.
 */
export function stillRelevantLate(late: readonly JudgedHit[], shown: readonly string[], delivered: readonly string[], inContext: ReadonlySet<string>): JudgedHit[] {
  const cand = new Set(shown);
  const now = new Set(delivered);
  return late.filter((h) => cand.has(h.key) && !now.has(h.key) && !inContext.has(h.key));
}
