import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { readHandoffLog } from './usage-records.js';

/**
 * A conversation's handoff chain: which Claude conversation a rotated pane took over from.
 *
 * A context handoff (`/clear` plus the continue turn, routes/handoff-rotation.ts) starts a NEW
 * Claude conversation in the same pane, and the SessionStart hook logs it as
 * `fromSession -> toSession` in `state/.handoff-log.jsonl`. For the owner the pane is still ONE
 * conversation (owner 2026-12-11, the Super chat: "Mesaj geçmişi kayboluyor"), so the chat history
 * walks this chain back to draw the earlier conversations above the current one.
 *
 * The log is read on every history poll, so the back map is kept until the file changes.
 */

let cache: { root: string; key: string; back: Map<string, string> } | null = null;

/** `toSession -> fromSession` for every logged handoff of this vault (the newest wins). */
export function handoffBackMap(contextRoot: string): ReadonlyMap<string, string> {
  let key = '';
  try {
    const st = lstatSync(join(contextRoot, 'state', '.handoff-log.jsonl'));
    if (!st.isFile()) return new Map();
    key = `${st.size}:${st.mtimeMs}`;
  } catch { return new Map(); }
  if (cache && cache.root === contextRoot && cache.key === key) return cache.back;
  const back = new Map<string, string>();
  for (const h of readHandoffLog(contextRoot)) {
    if (typeof h.toSession === 'string' && typeof h.fromSession === 'string' && h.toSession && h.fromSession && h.toSession !== h.fromSession) {
      back.set(h.toSession, h.fromSession);
    }
  }
  cache = { root: contextRoot, key, back };
  return back;
}

/** The conversation `session` took over from by a handoff, or null. */
export function handoffPredecessor(contextRoot: string, session: string): string | null {
  return handoffBackMap(contextRoot).get(session) ?? null;
}

/**
 * Is `target` one of the conversations `tip` took over, directly or through earlier handoffs?
 * What lets a chat read an earlier conversation by id: only its own chain, never any transcript.
 * A loop in the log ends the walk.
 */
export function inHandoffChain(contextRoot: string, tip: string, target: string): boolean {
  const back = handoffBackMap(contextRoot);
  const seen = new Set<string>([tip]);
  for (let cur = back.get(tip); cur && !seen.has(cur); cur = back.get(cur)) {
    if (cur === target) return true;
    seen.add(cur);
  }
  return false;
}
