/**
 * The new memory in the app (plan hafiza-v2-arayuz D12): read what the agent reads, the records and
 * the rules; write through the agents' own doors.
 *
 *   GET  /api/memory/start?view=session|subagent   what a new session (or a sub-agent) reads, measured
 *   GET  /api/memory/records                       every record this Mac's person may see
 *   GET  /api/memory/records/:id                   one record with its writer and history
 *   GET  /api/memory/rules                         every rule in force or waiting, by layer
 *   GET  /api/memory/paths                         the event-path tree a record, rule or file reaches the agent on
 *   GET  /api/memory/explore                       every item Core lists for this Mac's person (plan core-tek-ekran C1)
 *   GET  /api/memory/chats                         the chats Core can trace, and the one in front (C3)
 *   GET  /api/memory/chats/:id                     what memory did in that chat: delivered, opened, cited (C3)
 *   POST /api/memory/records                       { text, kind, scope?, paths?, supersedes?, because? } → runMemoryWrite
 *   POST /api/memory/records/:id/retire            { because } → retireRecord
 *   POST /api/memory/rules                         { text, scope, paths?, always? } → learnJudged
 *   POST /api/memory/files/tags                    { rel, paths } → tagRecord on a knowledge file's frontmatter
 *
 * On a V1 brain every GET answers `{ version: 1 }` and nothing else, every POST refuses with the
 * door's V1 line. Every POST is the owner's page only (`refuseUnlessOwnerPage`), then reaches the
 * door with `ownerDoorEnv`, so a server started from an agent's terminal still writes as him.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import type { Router } from '../router.js';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { refuseUnlessOwnerPage } from '../owner-page.js';
import { isMemoryV2 } from '../../lib/memory-version.js';
import { MEMORY_V1_REFUSAL } from '../../lib/memory-v1/dispatch.js';
import { ownerDoorEnv } from '../../lib/owner-door-env.js';
import { recordDetail, recordsView, rulesView, startView } from '../../lib/memory-view.js';
import { runMemoryWrite } from '../../cli/commands/memory.js';
import { learnJudged } from '../../cli/commands/learn.js';
import { tagRecord } from '../../cli/commands/memory-tag.js';
import { retireRecord, RecordsStoreError } from '../../lib/records-store.js';
import { bumpMemoryIndexKey } from '../../lib/memory-index.js';
import { MEMORY_TREE } from '../../lib/memory-paths.js';
import { personGate, projectOwnerSlug } from '../../lib/person-gate.js';
import { keepRule } from '../../lib/rules-store.js';
import { locateRule } from './learned.js';
import { knowledgeEntry } from './knowledge.js';
import { exploreIndex } from '../../lib/memory-explore.js';
import { buildTrace, foldTranscript, transcriptIn } from '../../lib/chat-memory.js';
import { isAgentHost } from '../desktop.js';
import { isPhoneSocket } from '../phone-origin.js';
import { projectRootOf, sanitizeUuid } from './agent-spawn-shared.js';
import { computeChatSessions } from './agent-chat-sessions.js';
import { focusedChatSession } from './agent-sessions.js';
import { resolveAgentSession } from '../../lib/agent-session-map.js';
import { phoneReadsAsRun } from '../../lib/automations/run-chat.js';
import { appChatRefusal } from '../../lib/apps/chat-store.js';
import { resolveProjectDirs } from '../../lib/transcript-sessions.js';
import { readSessionTitles } from '../../lib/session-titles.js';
import { defaultToolId } from '../../lib/agent-runtime/index.js';

type Handler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string) => Promise<void>;

/**
 * An id as the fold can hold it: an agent's `r-…`, a sleep check `check:<hash>[.<n>]`, an alert
 * `alert:check:check:<hash>:<ISO time>`, a memory-note bullet `b-…`. Only its shape is checked
 * here (no slash, space or control character, bounded); whether it exists, and whether this Mac's
 * person may see it, is the fold's answer (`recordDetail` returns null for both).
 */
const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,199}$/;
const MAX_TEXT = 2_000;

function noProject(res: ServerResponse, root: string): boolean {
  if (root) return false;
  sendError(res, 404, 'no_project', 'No project is open.');
  return true;
}

function v1Get(res: ServerResponse, root: string): boolean {
  if (noProject(res, root)) return true;
  if (isMemoryV2(root)) return false;
  sendJson(res, 200, { version: 1 });
  return true;
}

function v1Post(res: ServerResponse, root: string): boolean {
  if (noProject(res, root)) return true;
  if (isMemoryV2(root)) return false;
  sendError(res, 409, 'memory_v1', MEMORY_V1_REFUSAL);
  return true;
}

async function body(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const b = await parseJsonBody(req).catch(() => null);
  return b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : null;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function failed(res: ServerResponse, what: string, e: unknown): void {
  sendError(res, 500, 'memory_view_failed', `${what} failed: ${(e as Error).message}`);
}

const handleStart: Handler = async (req, res, _params, root) => {
  if (v1Get(res, root)) return;
  const view = new URL(req.url ?? '', 'http://localhost').searchParams.get('view') === 'subagent' ? 'subagent' : 'session';
  try { sendJson(res, 200, { version: 2, view, ...startView(root, view) }); } catch (e) { failed(res, 'Measuring the start', e); }
};

const handleRecords: Handler = async (_req, res, _params, root) => {
  if (v1Get(res, root)) return;
  try { sendJson(res, 200, { version: 2, ...recordsView(root) }); } catch (e) { failed(res, 'Reading the records', e); }
};

const handleRecord: Handler = async (_req, res, params, root) => {
  if (v1Get(res, root)) return;
  const id = params.id ?? '';
  if (!RECORD_ID.test(id)) { sendError(res, 400, 'bad_id', 'Not a record id.'); return; }
  try {
    const d = recordDetail(root, id);
    if (!d) { sendError(res, 404, 'not_found', `No record ${id} here.`); return; }
    sendJson(res, 200, { version: 2, record: d });
  } catch (e) { failed(res, 'Reading the record', e); }
};

const handlePaths: Handler = async (_req, res, _params, root) => {
  if (v1Get(res, root)) return;
  sendJson(res, 200, { version: 2, tree: MEMORY_TREE });
};

const handleRules: Handler = async (_req, res, _params, root) => {
  if (v1Get(res, root)) return;
  try { sendJson(res, 200, { version: 2, ...rulesView(root) }); } catch (e) { failed(res, 'Reading the rules', e); }
};

const handleExplore: Handler = async (_req, res, _params, root) => {
  if (v1Get(res, root)) return;
  try { sendJson(res, 200, exploreIndex(root)); } catch (e) { failed(res, 'Reading memory', e); }
};

/** How many rows the Chat view's lister is asked for, so 20 Claude chats remain after the filter. */
const CHATS_FETCH = 60;
const CHATS_SHOWN = 20;

interface ChatRow { id: string; title: string; updatedAt: number; tool?: string }

const handleChats: Handler = async (req, res, _params, root) => {
  if (v1Get(res, root)) return;
  const empty = { version: 2, current: null, chats: [] };
  if (!isAgentHost()) { sendJson(res, 200, empty); return; }
  const phone = isPhoneSocket(req);
  try {
    const listed = await computeChatSessions(root, { limit: String(CHATS_FETCH) }, { phone }) as { sessions?: ChatRow[] };
    const claude = defaultToolId();
    const chats = (listed.sessions ?? [])
      .filter((s) => (s.tool ?? claude) === claude && !appChatRefusal(s.id))
      .slice(0, CHATS_SHOWN)
      .map((s) => ({ id: s.id, title: s.title, updatedAt: new Date(s.updatedAt).toISOString() }));
    // The chat in front on the Mac; a phone is told only one of the rows it was given.
    let current: string | null = null;
    try { current = focusedChatSession(root); } catch { current = null; }
    if (current && !chats.some((c) => c.id === current)) current = phone ? null : current;
    if (!current) current = chats[0]?.id ?? null;
    sendJson(res, 200, { version: 2, current, chats });
  } catch { sendJson(res, 200, empty); }
};

const handleChatTrace: Handler = async (req, res, params, root) => {
  if (v1Get(res, root)) return;
  if (!isAgentHost()) { sendError(res, 404, 'not_found', 'No chat here.'); return; }
  // C3.1, in order: the id's shape, the tab's current session, the phone's run gate, an app's chat,
  // then the file itself inside this project's conversation folders.
  const raw = sanitizeUuid(params.id ?? '');
  if (!raw) { sendError(res, 400, 'bad_id', 'Not a chat id.'); return; }
  const id = resolveAgentSession(root, raw) || raw;
  if (isPhoneSocket(req) && phoneReadsAsRun(root, [raw, id])) { sendError(res, 404, 'not_found', 'No chat here.'); return; }
  if (appChatRefusal(id) || appChatRefusal(raw)) { sendError(res, 404, 'not_found', 'No chat here.'); return; }
  let dirs: string[] = [];
  try { dirs = resolveProjectDirs(projectRootOf(root)); } catch { dirs = []; }
  const file = transcriptIn(dirs, id);
  if (!file) { sendError(res, 404, 'not_found', 'No chat here.'); return; }
  try {
    const { state, ms } = await foldTranscript(file);
    let title = '';
    try { const titles = readSessionTitles(root); title = titles.get(id) ?? titles.get(raw) ?? ''; } catch { title = ''; }
    sendJson(res, 200, { ...buildTrace(root, state, exploreIndex(root), { id, title }), readMs: ms });
  } catch (e) { failed(res, 'Reading the chat', e); }
};

const handleWrite: Handler = async (req, res, _params, root) => {
  if (refuseUnlessOwnerPage(req, res, 'writes a memory record')) return;
  if (v1Post(res, root)) return;
  const b = await body(req);
  const text = str(b?.text)?.slice(0, MAX_TEXT) ?? '';
  const kind = str(b?.kind) ?? '';
  if (!b || !text.trim() || !['fact', 'decision', 'value'].includes(kind)) {
    sendError(res, 400, 'bad_body', 'Expected { text, kind: fact | decision | value }.');
    return;
  }
  const scope = str(b.scope);
  if (scope !== undefined && scope !== 'project' && scope !== 'me') { sendError(res, 400, 'bad_body', 'scope is project or me.'); return; }
  const supersedes = str(b.supersedes);
  if (supersedes !== undefined && supersedes !== '' && !RECORD_ID.test(supersedes)) { sendError(res, 400, 'bad_body', 'Not a record id.'); return; }
  // A record replaced from here follows retire's rule: one this Mac's person may see, never an
  // open question (that is answered in chat). A memory-note bullet (`b-…`) is the door's to check.
  if (supersedes && !supersedes.startsWith('b-')) {
    const target = recordDetail(root, supersedes);
    if (!target) { sendError(res, 404, 'not_found', `No record ${supersedes} here.`); return; }
    if (target.kind === 'alert') { sendError(res, 409, 'refused', 'An open question is answered in chat, not replaced.'); return; }
  }
  const out = runMemoryWrite(text, {
    kind,
    paths: strList(b.paths),
    ...(supersedes ? { supersedes } : {}),
    ...(str(b.because) ? { because: str(b.because) } : {}),
    ...(scope ? { scope } : {}),
  }, { root, env: ownerDoorEnv(process.env) });
  if (out.code !== 0) { sendError(res, 409, 'refused', out.line.replace(/^REFUSED:\s*/, '')); return; }
  sendJson(res, 200, { ...out.json, line: out.line });
};

/** Who the owner's click writes as: this Mac's person, else the project's owner. */
function ownerWriter(root: string): string {
  let gate: string | null = null;
  try { gate = personGate(root); } catch { gate = null; }
  let owner: string | null = null;
  try { owner = projectOwnerSlug(root); } catch { owner = null; }
  return `person:${gate ?? owner ?? 'owner'}`;
}

const handleRetire: Handler = async (req, res, params, root) => {
  if (refuseUnlessOwnerPage(req, res, 'retires a memory record')) return;
  if (v1Post(res, root)) return;
  const id = params.id ?? '';
  if (!RECORD_ID.test(id)) { sendError(res, 400, 'bad_id', 'Not a record id.'); return; }
  const b = await body(req);
  const because = str(b?.because)?.slice(0, MAX_TEXT) ?? '';
  if (!because.trim()) { sendError(res, 400, 'bad_body', 'Say why it is retired: { because }.'); return; }
  // A record another person may not see is not his to retire either.
  if (!recordDetail(root, id)) { sendError(res, 404, 'not_found', `No record ${id} here.`); return; }
  try {
    const out = retireRecord(root, id, { by: ownerWriter(root), because });
    try { bumpMemoryIndexKey(root); } catch { /* the index rebuilds on its next read */ }
    sendJson(res, 200, { ok: true, id, line: out.line });
  } catch (e) {
    if (e instanceof RecordsStoreError) { sendError(res, 409, 'refused', e.message); return; }
    failed(res, 'Retiring the record', e);
  }
};

const RULE_SCOPES = new Set(['project', 'person', 'person-global']);

const handleNewRule: Handler = async (req, res, _params, root) => {
  if (refuseUnlessOwnerPage(req, res, 'adds a rule')) return;
  if (v1Post(res, root)) return;
  const b = await body(req);
  const text = (str(b?.text) ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  const scope = str(b?.scope) ?? '';
  if (!text || !RULE_SCOPES.has(scope)) { sendError(res, 400, 'bad_body', 'Expected { text, scope: project | person | person-global }.'); return; }
  const paths = strList(b?.paths);
  const always = b?.always === true;
  try {
    const out = await learnJudged(text, { scope, quote: [text], ...(paths.length > 0 ? { paths } : {}), ...(always ? { always: true } : {}) }, {
      contextRoot: root, home: homedir(), env: ownerDoorEnv(process.env), now: new Date(),
    });
    if (out.code !== 0) { sendError(res, 409, 'refused', out.lines.join(' ').replace(/^REFUSED:\s*/, '')); return; }
    // His words typed on his own page are his word: a rule the gate left waiting is kept at once,
    // as his Keep tap on the card would.
    let status = out.status ?? null;
    if (out.id && status === 'proposed') {
      const found = locateRule(root, out.id);
      if (found) {
        const kept = keepRule(found.ref, found.rec.id, { by: 'owner', conversation: 'card' }, { locate: found.locate, gate: { actor: { owner: true }, quote: { text: '', here: true } } });
        if (kept.ok) status = kept.rule.status;
      }
    }
    sendJson(res, 200, { ok: true, id: out.id ?? null, status, scope: out.scope ?? null, lines: out.lines });
  } catch (e) { failed(res, 'Adding the rule', e); }
};

/**
 * A knowledge file named by its vault path: inside `knowledge/`, a plain file, no symlink on the way.
 * Returns the page slug, or null.
 */
export function knowledgeRel(root: string, rel: string): string | null {
  if (!/^knowledge\/[^\0]+\.md$/.test(rel) || rel.split('/').some((p) => p === '..' || p === '.' || p === '')) return null;
  try {
    let cur = root;
    for (const part of rel.split('/')) {
      cur = join(cur, part);
      if (lstatSync(cur).isSymbolicLink()) return null;
    }
    if (!lstatSync(cur).isFile()) return null;
    const base = realpathSync(join(root, 'knowledge'));
    const real = realpathSync(cur);
    if (!real.startsWith(base + sep)) return null;
  } catch { return null; }
  return rel.slice('knowledge/'.length, -'.md'.length);
}

const handleFileTags: Handler = async (req, res, _params, root) => {
  if (refuseUnlessOwnerPage(req, res, 'changes when a file reaches the agent')) return;
  if (v1Post(res, root)) return;
  const b = await body(req);
  const rel = str(b?.rel) ?? '';
  const paths = strList(b?.paths);
  const slug = knowledgeRel(root, rel);
  if (!slug) { sendError(res, 400, 'bad_path', 'Only a file inside knowledge/ (no link) can be tagged here.'); return; }
  const out = tagRecord(root, `file:${rel}`, paths.length > 0 ? { paths } : { remove: true });
  if (out.code !== 0) { sendError(res, 409, 'refused', out.lines.join(' ')); return; }
  try { sendJson(res, 200, { ok: true, line: out.lines[0] ?? '', entry: knowledgeEntry(root, slug) }); } catch (e) { failed(res, 'Reading the page', e); }
};

export const memoryViewHandlers = { handleExplore, handleChats, handleChatTrace, handlePaths, handleStart, handleRecords, handleRecord, handleRules, handleWrite, handleRetire, handleNewRule, handleFileTags };

export function registerMemoryViewRoutes(router: Router): void {
  router.get('/api/memory/start', handleStart);
  router.get('/api/memory/records', handleRecords);
  router.get('/api/memory/records/:id', handleRecord);
  router.get('/api/memory/rules', handleRules);
  router.get('/api/memory/paths', handlePaths);
  router.get('/api/memory/explore', handleExplore);
  router.get('/api/memory/chats', handleChats);
  router.get('/api/memory/chats/:id', handleChatTrace);
  router.post('/api/memory/records', handleWrite);
  router.post('/api/memory/records/:id/retire', handleRetire);
  router.post('/api/memory/rules', handleNewRule);
  router.post('/api/memory/files/tags', handleFileTags);
}
