/**
 * One thread across tools (owner 2026-12-15: "bu sessiona da devam eder misin"). A pane the owner
 * moved from Claude to Codex (or Gemini, or back) keeps its id, but each tool holds its own part
 * of the conversation. The pane's history is every part it lived in, in the order it was said:
 * the parts on other tools (`past` in the tab map, agent-session-map.ts) merged by time with the
 * current one, so the owner reads one continuous conversation, not an empty chat after a switch.
 *
 * Pure apart from the reader the route hands in: each part is read by its own tool's history
 * path, with that path's own ownership checks.
 */
import type { ChatHistoryItem } from './transcript-history.js';
import type { PaneSegment } from './agent-session-map.js';
import { defaultToolId } from './agent-runtime/index.js';

/** The history the route serves keeps at least this many of the newest rows (a transcript's own
 *  page is the newest 500): earlier ones stay in each tool's own history. */
export const PANE_THREAD_ROWS = 500;

/**
 * The parts merged oldest first. A row without a time keeps its place after the row before it in
 * its own part; the sort is stable, so rows of one part never swap. The newest rows are kept:
 * `keep` or the current part's own length, whichever is larger (the current part never shrinks).
 */
export function mergePaneThread(past: readonly ChatHistoryItem[][], current: readonly ChatHistoryItem[], keep: number = PANE_THREAD_ROWS): ChatHistoryItem[] {
  if (!past.some((p) => p.length)) return [...current];
  const rows: Array<{ item: ChatHistoryItem; t: number; part: number; i: number }> = [];
  [...past, current].forEach((part, pi) => {
    let t = 0;
    part.forEach((item, i) => {
      if (typeof item.at === 'number' && Number.isFinite(item.at) && item.at > 0) t = item.at;
      rows.push({ item, t, part: pi, i });
    });
  });
  rows.sort((a, b) => a.t - b.t || (a.part === b.part ? a.i - b.i : a.part - b.part));
  const all = rows.map((r) => r.item);
  const n = Math.max(keep, current.length);
  return all.length > n ? all.slice(all.length - n) : all;
}

/** A part's tool as one family: '' and the default tool's id (the registry's) are both the
 *  default tool's transcripts. */
const family = (tool: string): string => (tool === defaultToolId() ? '' : tool);

/**
 * The parts to read: every past one but the conversation the pane shows now (`currentTool`'s
 * `currentIds`). The tool counts: a pane moved in place keeps its id, so its Claude part has the
 * pane's id while a Codex or Gemini part of the same pane is shown under that id too.
 */
export function pastParts(segments: readonly PaneSegment[], currentTool: string, currentIds: readonly string[]): PaneSegment[] {
  const now = new Set(currentIds.filter(Boolean).map((c) => c.toLowerCase()));
  const fam = family(currentTool);
  return segments.filter((s) => !(family(s.tool) === fam && now.has(s.id.toLowerCase())));
}

/**
 * The history's rev with the past parts folded in: a client that holds the rev of the current
 * part alone (from before the switch) must not be answered "unchanged" while the merged thread
 * differs. Stays inside the rev shape the route accepts (`hex:n:n:n`).
 */
export function paneThreadRev(rev: string, parts: number): string {
  return parts > 0 ? rev.replace(/^([0-9a-f]+)/, (m) => `${m}e${parts.toString(16)}`) : rev;
}
