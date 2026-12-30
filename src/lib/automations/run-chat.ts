import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findTranscriptBySessionId } from '../transcript-locate.js';
import { transcriptIsUnattendedRun } from '../transcript-sessions.js';
import { codexThreadUnattended } from '../t3-bridge/codex-sessions.js';
import { delegatedChildMcp } from '../super/store.js';
import { instanceThreadUnattended } from '../t3-bridge/instance-threads.js';
import type { ChatHistoryItem } from '../transcript-history.js';
import { automationBoundSessions, readAutomationSession, sessionForRun } from './session-registry.js';
import { isNotedRunSession, runningSessionFor } from './run-session.js';
import { isSafeAutomationSlug, readAutomationCache } from './store.js';

/**
 * WHICH SESSION A RUN LIVES IN, as a surface may believe it. A session id is a capability, and the
 * run cache that also names one is brain-synced, so its `sessionId` is never read here: the id
 * comes from this machine's binding to this slug (`sessionForRun`) or, while the run has no
 * binding yet, from its own hook's note (`runningSessionFor`). Either way a transcript must be on
 * disk: `--resume` against a missing one starts a blank chat that claims to be the run.
 */

/** A question's or a run's session id, but only when opening it would reach that conversation. */
export function offerableSession(slug: string, sessionId: string | null, home: string = homedir()): string | null {
  if (!sessionId) return null;
  if (readAutomationSession(slug, sessionId, home) === null) return null;
  if (findTranscriptBySessionId([sessionId], home) === null) return null;
  return sessionId;
}

export interface RunChat {
  claudeId: string;
  /** This machine bound the session to the run, so a reply can resume it. A session only noted
   *  while it ran (a one-off job, a killed run) shows and cannot be continued. */
  resumable: boolean;
}

/** The session of one run, or null when none can be opened here. */
export function runChatSession(contextRoot: string, slug: string, runId: string, home: string = homedir()): RunChat | null {
  const bound = sessionForRun(contextRoot, slug, runId, home, false);
  const claudeId = bound ?? runningSessionFor(contextRoot, slug, runId, home);
  if (!claudeId || findTranscriptBySessionId([claudeId], home) === null) return null;
  return { claudeId, resumable: bound !== null };
}

/**
 * Is this conversation a run's, on this machine? Answers for a run in flight and a killed one (the
 * note), a finished one (the binding), and one whose binding was retired or aged out (its project's
 * run cache). The cache is synced, and a planted id is safe here for the reason it is safe in a
 * warning: all a yes can do is show the phone less, or refuse it that one chat. Case folds first: a transcript's file name
 * matches either case on this Mac, so an uppercased id must not read as someone else's.
 */
export function runSessionCheck(contextRoot: string | null, home: string = homedir()): (id: string) => boolean {
  const checks = runChecks(home);
  return (id) => checks.isRunSession(contextRoot, [id]);
}

export function isRunSession(contextRoot: string | null, ids: readonly string[], home: string = homedir()): boolean {
  return runChecks(home).isRunSession(contextRoot, ids);
}

export interface RunChecks {
  isRunSession(contextRoot: string | null, ids: readonly string[]): boolean;
  /** {@link phoneReadsAsRun}, for a request that asks about many conversations. */
  phoneReadsAsRun(contextRoot: string | null, ids: readonly string[]): boolean;
}

/**
 * The run checks of ONE request: the bindings are read once, and each project's run caches once,
 * however many conversations are asked about. Read per conversation, the phone's list of 420 jobs
 * held the server's only thread for seconds (2026-12-27). A run in flight is still seen the moment
 * it is noted (that mark is looked up every time). Make it where the asking starts, after any
 * wait, and never keep it past the request: a run recorded later is not in it.
 */
export function runChecks(home: string = homedir()): RunChecks {
  let bound: Set<string> | null = null;
  const cached = new Map<string, Set<string>>();
  const isRun = (contextRoot: string | null, raw: string): boolean => {
    if (!raw) return false;
    const id = raw.toLowerCase();
    if (isNotedRunSession(id, home)) return true;
    bound ??= automationBoundSessions(home);
    if (bound.has(id)) return true;
    if (!contextRoot) return false;
    let runs = cached.get(contextRoot);
    if (!runs) cached.set(contextRoot, runs = cachedRunSessions(contextRoot));
    return runs.has(id);
  };
  const isRunSession = (contextRoot: string | null, ids: readonly string[]): boolean => ids.some((id) => isRun(contextRoot, id));
  return {
    isRunSession,
    // One at a time: a pane and its teammate are two conversations, and only one may be a run's.
    phoneReadsAsRun: (contextRoot, ids) => isRunSession(contextRoot, ids) || ids.some((id) => openedAsRun(id, home)),
  };
}

/** Read from the folder, not from the manifests: a cache can outlive its automation. */
function cacheSlugs(contextRoot: string): string[] {
  try {
    return readdirSync(join(contextRoot, 'automations', 'cache'))
      .filter((n) => n.endsWith('.json'))
      .map((n) => n.slice(0, -'.json'.length))
      .filter(isSafeAutomationSlug);
  } catch { return []; }
}

function cachedRunSessions(contextRoot: string): Set<string> {
  const out = new Set<string>();
  for (const slug of cacheSlugs(contextRoot)) {
    try {
      const history = readAutomationCache(contextRoot, slug)?.history;
      if (!Array.isArray(history)) continue;
      for (const e of history) if (typeof e?.sessionId === 'string') out.add(e.sessionId.toLowerCase());
    } catch { /* one bad cache never blinds the others */ }
  }
  return out;
}

/**
 * THE PHONE'S ONE GATE: does this conversation read as a run? Every way a phone reaches a
 * conversation asks here. A session from before run notes has no marker and, if it was a nested or
 * failed-over one, no binding either, and a Codex or Antigravity run has neither until it ends, or
 * ever if it was killed: its first prompt, wherever that tool keeps it, speaks for it.
 */
export function phoneReadsAsRun(contextRoot: string | null, ids: readonly string[], home: string = homedir()): boolean {
  return runChecks(home).phoneReadsAsRun(contextRoot, ids);
}

/** Does its own first prompt say nobody was at it? */
function openedAsRun(raw: string, home: string): boolean {
  if (!raw) return false;
  const id = raw.toLowerCase();
  // A child the Super delegated is its own, whatever its brief opens with; an adopted one is not.
  if (delegatedChildMcp(id) !== null) return false;
  const path = findTranscriptBySessionId([id], home);
  return (!!path && transcriptIsUnattendedRun(path)) || codexThreadUnattended(id, home) || instanceThreadUnattended(id, home);
}

/**
 * WHAT A PHONE MAY READ OF A RUN (owner decision K4): the agent's words and each tool's bare name.
 * Built field by field, so nothing a tool was given or returned crosses the tunnel, and a field
 * added to a transcript item later stays home. `toolCallLabel` is not used: it carries `command`.
 * `toolUseId` stays because the pane drops a tool item without one.
 */
export function phoneRunItems(items: readonly ChatHistoryItem[]): ChatHistoryItem[] {
  const out: ChatHistoryItem[] = [];
  for (const it of items) {
    if (it.kind === 'text' && typeof it.text === 'string') {
      out.push({ kind: 'text', text: it.text, ...(typeof it.at === 'number' ? { at: it.at } : {}) });
    } else if (it.kind === 'tool' && typeof it.toolUseId === 'string') {
      out.push({
        kind: 'tool', toolUseId: it.toolUseId, name: typeof it.name === 'string' ? it.name : '',
        ...(it.status ? { status: it.status } : {}),
      });
    }
  }
  return out;
}
