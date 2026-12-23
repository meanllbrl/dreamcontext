/**
 * The Eco-mode and resume joins on the bridge side (plan r5 §4d). Claude gets these from its
 * hooks; a bridge tool has no hooks, so the bridge child calls the same library functions:
 *
 *   - measurement: after every `result`, `maybeNudge` with the context Codex reported
 *     (`usedTokens`), on the same ladder and thresholds (`resolveHandoffFor`), fitted to the window
 *     the run reported (`fitLadderToWindow`); a nudge rides the
 *     next turn as untrusted app context.
 *   - rotation: `/clear` opened a fresh thread; like SessionStart(`source=clear`), the pane's
 *     handoff record is read, its banner handed to the next turn, and `consumedAt` stamped.
 *   - resume: the pane's live thread id goes into the same tab → conversation map the hooks keep,
 *     so a reopened pane finds its thread.
 */
import { join } from 'node:path';
import { recordAgentSession } from '../agent-session-map.js';
import { findCodexRollout } from './codex-threads.js';
import { findTranscriptBySessionId } from '../transcript-locate.js';
import { maybeNudge, renderHandoffBanner, selectHandoffForSessionStart, stampHandoffRecord } from '../context-watch.js';
import { isInstanceTool } from '../instance-accounts.js';
import { logHandoff } from '../usage-records.js';
import type { AppContext } from './stdio.js';

export interface EcoJoins {
  onReady: (nativeThreadId: string) => void;
  onRotated: (nativeThreadId: string) => AppContext[];
  onResult: (nativeThreadId: string, contextTokens: number, contextWindow?: number | null) => AppContext[];
  /** The turn is under way (an agent frame went out): map the pane to its thread as soon as the
   *  tool has written it, not only at the turn's end. */
  onProgress: (nativeThreadId: string) => void;
}

/** How often a turn still looking for its thread's file looks again. */
const PROGRESS_LOOK_MS = 1000;

export function ecoJoins(projectRoot: string, env: NodeJS.ProcessEnv, o: { codexHome?: string; tool?: string; accountId?: string } = {}): EcoJoins {
  const contextRoot = join(projectRoot, '_dream_context');
  const tab = typeof env.DREAMCONTEXT_TAB_SESSION === 'string' ? env.DREAMCONTEXT_TAB_SESSION : '';
  const record = (id: string): boolean => {
    if (!tab || !id) return false;
    // Only a thread Codex has written down: a mapped thread with no rollout is refused on reopen.
    // A tool with no transcript of ours to find: T3 named a thread the tool holds, which is enough.
    const written = o.tool === 'claude' ? !!findTranscriptBySessionId([id]) : !o.tool || o.tool === 'codex' ? !!findCodexRollout(id, o.codexHome) : true;
    if (!written) return false;
    recordAgentSession(contextRoot, tab, id, isInstanceTool(o.tool) ? o.accountId || 'primary' : undefined);
    return true;
  };
  // The thread mapped mid-turn, and when it was last looked for. Until a turn has mapped it, every
  // other screen (the phone's history, a reload, the drawer) asks the pane id and finds nothing:
  // a first turn that runs twenty minutes was twenty minutes of an empty chat on the phone.
  let mapped = '';
  let lookedAt = 0;
  return {
    // Recorded once a turn has run (`onResult`), never at thread start: Codex writes a thread's
    // rollout with its first turn, and a mapped thread with no rollout is refused on reopen.
    onReady: () => undefined,
    onRotated: (id) => {
      try {
        const picked = selectHandoffForSessionStart(contextRoot, 'clear', tab || null);
        if (!picked) return [];
        const banner = renderHandoffBanner(picked.record);
        const consumedAt = new Date().toISOString();
        stampHandoffRecord(contextRoot, picked.key, { consumedAt, ...(id ? { toSession: id } : {}) });
        // The same kept line the SessionStart hook writes, so a bridge child's successor joins its
        // first conversation in Stats and the measurement script.
        logHandoff(contextRoot, {
          title: picked.record.title, at: picked.record.at, contextTokens: picked.record.contextTokens, fromSession: picked.record.fromSession,
          consumedAt, ...(id ? { toSession: id } : {}), ...(picked.record.actedAt ? { actedAt: picked.record.actedAt } : {}),
        });
        return [{ key: 'dreamcontext-handoff', text: banner }];
      } catch {
        return [];
      }
    },
    onProgress: (id) => {
      if (!id || id === mapped) return;
      const now = Date.now();
      if (now - lookedAt < PROGRESS_LOOK_MS) return;
      lookedAt = now;
      if (record(id)) mapped = id;
    },
    onResult: (id, contextTokens, contextWindow) => {
      if (record(id)) mapped = id;
      const nudge = maybeNudge(contextRoot, { session_id: id, context_tokens: contextTokens, context_window: contextWindow }, env);
      return nudge ? [{ key: 'dreamcontext-context', text: nudge }] : [];
    },
  };
}
