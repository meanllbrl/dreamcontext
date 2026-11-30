import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { sendJson } from '../middleware.js';
import { isAgentHost } from '../desktop.js';
import { projectRootOf } from './agent-spawn-shared.js';
import { listPastSessions, listTranscriptFiles, DEFAULT_LIMIT, MAX_LIMIT } from '../../lib/transcript-sessions.js';
import { contentOf, ensureContentIndex } from '../../lib/transcript-content-index.js';
import { readSessionTitles } from '../../lib/session-titles.js';
import { readSuperState } from '../../lib/super/store.js';
import { appChatIds, appChatRoot } from '../../lib/apps/chat-store.js';
import { getApp, real } from '../../lib/apps/registry.js';
import { superSanitizeOpts } from '../../lib/super/inbox.js';
import { listCodexSessions, mergeSessionRows } from '../../lib/t3-bridge/codex-sessions.js';
import { listInstanceSessions } from '../../lib/t3-bridge/instance-threads.js';
import { runSessionCheck } from '../../lib/automations/run-chat.js';
import { isPhoneSocket } from '../phone-origin.js';
import { INSTANCE_TOOLS } from '../../lib/instance-accounts.js';
import { defaultToolId, listAdapters, listSessions, readSession, resolveToolId } from '../../lib/agent-runtime/index.js';

/**
 * `GET /api/agent/chat-sessions` — the project's PAST Claude conversations, newest first,
 * for the Agent surface's history picker ("Past chats"). Each row carries the conversation
 * UUID, so picking one is just the resume path the surface already has
 * (`spawn(bypass, id, resume=true)` → `--resume <id>` → `chat-history` replays it).
 *
 * Every registered tool's sessions are listed (plan gemini-esitlik D15), each row carrying `tool`,
 * the registry id of the tool it ran on, so the picker resumes it on that tool: Claude's from its
 * project folder, Codex's rollouts and the T3-instance threads (Gemini) from their own listers, and
 * any other registered tool through the neutral history (`listSessions`).
 *
 * Read-only and derived entirely from `~/.claude/projects/<slug>/*.jsonl` — the same
 * transcript channel `chat-history` and `session-stats` already read, with the same
 * posture: desktop-gated (a browser dashboard gets an empty list, never someone's
 * conversations), server-DERIVED paths only (the client supplies no path, ever), and
 * scoped to the ACTIVE vault's project root, so one project can't list another's history.
 *
 * Search happens here rather than in the client because the index it matches against —
 * every prompt harvested from a session's head, plus the full conversation text kept by
 * `lib/transcript-content-index.ts` — stays server-side; shipping it would be megabytes.
 *
 * Content indexing is ASYNC and starts on any listing (the picker's open is the warm-up). A
 * queried listing waits at most {@link CONTENT_WAIT_MS} for it; if the index is still being
 * built it answers from what is indexed so far and says so with `indexing: {done,total}`,
 * which the picker uses to ask again. The server is never blocked by it.
 */

/** How long a search waits for a running content index before answering partially. */
const CONTENT_WAIT_MS = 1500;

/** Query ceiling. Longer than any real search and short enough that the token split
 *  can't turn into work. */
const MAX_QUERY_CHARS = 200;

export async function handleAgentChatSessions(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string | null,
): Promise<void> {
  const empty = { sessions: [], total: 0, agentRuns: 0, truncated: false };
  if (!isAgentHost() || !contextRoot) { sendJson(res, 200, empty); return; }
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const query = Object.fromEntries(url.searchParams);
  try {
    sendJson(res, 200, await computeChatSessions(contextRoot, query, { phone: isPhoneSocket(req) }));
  } catch {
    // A history list is a convenience surface: an unreadable projects dir degrades to
    // "no past chats", never to a broken popup.
    sendJson(res, 200, empty);
  }
}

/** The list itself. Throws on an unreadable dir. */
export async function computeChatSessions(
  contextRoot: string,
  q: Record<string, string>,
  opts: { home?: string; waitMs?: number; phone?: boolean } = {},
): Promise<unknown> {
  const query = (q.q || '').slice(0, MAX_QUERY_CHARS);
  const rawLimit = Number.parseInt(q.limit || '', 10);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(MAX_LIMIT, Math.max(1, rawLimit))
    : DEFAULT_LIMIT;

  // Machine-spawned sessions (goal-skill builders, the Sleep agent, scheduled automations,
  // council personas) are withheld by default — they outnumber real conversations several to
  // one. `agentRuns=1` is the picker's "show them anyway".
  const includeAgentRuns = q.agentRuns === '1';
  // K4: a run's title, snippet and search hits are its prompt and its steps. A phone reads runs on
  // the AI Team page; here it is told nothing of them, not even by a count.
  // Whoever owns it: a tab the Super adopted is still that run, and a phone asks with `super=`.
  const isRun = opts.phone ? runSessionCheck(contextRoot, opts.home) : null;
  const hidden = isRun ? (s: { id: string; unattended: boolean }): boolean => s.unattended || isRun(s.id) : null;

  const projectRoot = projectRootOf(contextRoot);
  const files = listTranscriptFiles(projectRoot, opts.home);
  const build = ensureContentIndex(files.files);
  let indexed = false;
  if (query.trim()) {
    let timer: NodeJS.Timeout | undefined;
    const wait = new Promise<void>((r) => { timer = setTimeout(r, opts.waitMs ?? CONTENT_WAIT_MS); });
    indexed = await Promise.race([build.promise.then(() => true), wait.then(() => false)]);
    clearTimeout(timer);
  } else {
    // A plain listing never waits; it only starts the warm-up.
    build.promise.catch(() => {});
  }

  const superRows = q.super === 'group' || q.super === 'only' ? { owned: await superOwned(contextRoot), mode: q.super as 'group' | 'only' } : undefined;
  // An app's window lists its own conversations and nothing else (`?app=<slug>`).
  const appRec = q.app ? getApp(opts.home ?? homedir(), real(projectRoot), q.app) : null;
  const onlyIds = q.app ? (appRec ? appChatIds(appRec.hash, appRec.projectRoot, opts.home ?? homedir()) : new Set<string>()) : null;
  const result = listPastSessions(projectRoot, {
    home: opts.home, query, limit, includeAgentRuns, files,
    ...(onlyIds ? { onlyIds } : {}),
    ...(hidden ? { hide: hidden } : {}),
    content: contentOf,
    // A closed tab's name, so the list says what the tab said (see `session-titles.ts`).
    titles: readSessionTitles(contextRoot),
    ...(superRows ? { superRows } : {}),
  });
  // A rotated chain is one row, under its pin, as the strip knows it: newest first, so its current
  // name wins. A second row would be a second tab on one conversation.
  if (onlyIds) {
    const seen = new Set<string>();
    const sessions = result.sessions.flatMap((s) => {
      const id = appChatRoot(s.id, opts.home ?? homedir());
      if (seen.has(id)) return [];
      seen.add(id);
      return [{ ...s, id }];
    });
    return { ...result, sessions: withToolIds(sessions), total: sessions.length };
  }
  const bridged = withCodexRows(result, contextRoot, projectRoot, { query, limit, superOnly: superRows?.mode === 'only', home: opts.home, hidden });
  const others = withOtherToolRows(bridged, projectRoot, { query, limit, superOnly: superRows?.mode === 'only', home: opts.home, hidden });
  const merged = { ...others, sessions: withToolIds(others.sessions) };
  return query.trim() && !indexed
    ? { ...merged, indexing: { done: build.progress.done, total: build.progress.total } }
    : merged;
}

/** This project's Codex threads beside its Claude conversations (Track T). The Super-only listing
 *  has none: a Super Agent runs on Claude. A failed read is simply no Codex rows. */
function withCodexRows<R extends { sessions: Array<{ updatedAt: number; matchIn?: string }>; total: number }>(
  result: R, contextRoot: string, projectRoot: string,
  o: { query: string; limit: number; superOnly: boolean; home?: string; hidden?: ((s: { id: string; unattended: boolean }) => boolean) | null },
): R {
  if (o.superOnly) return result;
  try {
    const titles = readSessionTitles(contextRoot);
    const rows = [
      ...listCodexSessions(projectRoot, { home: o.home, query: o.query, limit: o.limit, contextRoot, titles }),
      ...listInstanceSessions(projectRoot, { home: o.home, query: o.query, limit: o.limit, contextRoot, titles }),
    ].filter((r) => !o.hidden?.(r)) as ReturnType<typeof listCodexSessions>;
    if (!rows.length) return result;
    return { ...result, sessions: mergeSessionRows(result.sessions, rows, o.limit, !!o.query.trim()), total: result.total + rows.length };
  } catch {
    return result;
  }
}

/** Each row's `tool` as a registry id: a Claude row (no `tool`) is the default tool's, a stored id
 *  (`antigravity`) reads as its tool's id (`gemini`, D2). An id no adapter answers to stays as it is. */
function withToolIds<S extends { tool?: string }>(rows: readonly S[]): Array<S & { tool: string }> {
  return rows.map((r) => ({ ...r, tool: resolveToolId(r.tool ?? defaultToolId()) ?? r.tool ?? defaultToolId() }));
}

/** The tools this route already lists through their own listers: Claude's folder, Codex's rollouts,
 *  the T3-instance threads. Every other registered tool is read through the neutral history. */
function ownListed(): Set<string> {
  const ids = [defaultToolId(), resolveToolId('codex'), ...INSTANCE_TOOLS.map((t) => resolveToolId(t))];
  return new Set(ids.filter((id): id is string => !!id));
}

/** A neutral-JSONL user record's words, one-lined, or ''. */
function userWords(line: string): string {
  let rec: { type?: unknown; message?: { role?: unknown; content?: unknown } };
  try { rec = JSON.parse(line) as typeof rec; } catch { return ''; }
  if (rec.type !== 'user' || rec.message?.role !== 'user') return '';
  const c = rec.message.content;
  const text = typeof c === 'string' ? c
    : Array.isArray(c) ? c.map((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join(' ')
    : '';
  return text.replace(/\s+/g, ' ').trim();
}

/** Rows read this way are capped: the neutral reader reads each file to find its words. */
const OTHER_TOOL_ROWS_MAX = 50;
const TITLE_CHARS = 100;

/**
 * This project's sessions on every registered tool the own listers do not cover, through the
 * neutral history (core `listSessions` / `readSession`: id, path and `cwd` checks, redaction). The
 * Super-only listing has none, as for Codex. A failed read is simply no rows.
 */
function withOtherToolRows<R extends { sessions: Array<{ updatedAt: number; matchIn?: string }>; total: number }>(
  result: R, projectRoot: string,
  o: { query: string; limit: number; superOnly: boolean; home?: string; hidden?: ((s: { id: string; unattended: boolean }) => boolean) | null },
): R {
  if (o.superOnly) return result;
  try {
    const listed = ownListed();
    const q = o.query.trim().toLowerCase();
    const rows: Array<{ id: string; title: string; named: false; preview: string; updatedAt: number; startedAt: null; sizeBytes: number; gitBranch: string; agentRun: false; tool: string; match?: string; matchIn?: 'title' | 'prompt' }> = [];
    for (const a of listAdapters()) {
      if (listed.has(a.id)) continue;
      const found = listSessions({ projectRoot, tool: a.id, ...(o.home ? { home: o.home } : {}) }).sessions
        .sort((x, y) => y.mtimeMs - x.mtimeMs).slice(0, OTHER_TOOL_ROWS_MAX);
      for (const s of found) {
        if (o.hidden?.({ id: s.id, unattended: false })) continue;
        const read = readSession(s.id, { projectRoot, tool: a.id, ...(o.home ? { home: o.home } : {}) });
        const said = (read?.text ?? '').split('\n').map(userWords).filter(Boolean);
        if (!said.length) continue;
        const title = said[0]!.slice(0, TITLE_CHARS);
        const last = said[said.length - 1]!;
        const inTitle = !!q && title.toLowerCase().includes(q);
        const inPrompt = !!q && said.some((w) => w.toLowerCase().includes(q));
        if (q && !inPrompt) continue;
        rows.push({
          id: s.id, title, named: false, preview: last === said[0] ? '' : last.slice(0, TITLE_CHARS),
          updatedAt: s.mtimeMs, startedAt: null, sizeBytes: s.size, gitBranch: '', agentRun: false, tool: a.id,
          ...(q ? { match: title, matchIn: inTitle ? 'title' as const : 'prompt' as const } : {}),
        });
      }
    }
    if (!rows.length) return result;
    return { ...result, sessions: mergeSessionRows(result.sessions, rows as unknown as R['sessions'], o.limit, !!o.query.trim()), total: result.total + rows.length };
  } catch {
    return result;
  }
}

/** Every session the project's Super record owns. No readable record: none, the list stays whole. */
export async function superOwned(contextRoot: string): Promise<Set<string>> {
  try {
    const s = await readSuperState(contextRoot, superSanitizeOpts());
    // Released at turn-off: the owner's chats, so History lists them.
    const released = new Set(s.enabled ? [] : s.released ?? []);
    return new Set([...Object.keys(s.children).filter((id) => !released.has(id)), ...(s.formerChildren ?? []), ...(s.session ? [s.session] : [])]);
  } catch {
    return new Set();
  }
}
