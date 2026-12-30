import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { isLoopback } from './agent-spawn-shared.js';
import { identityOf } from '../../lib/window-control.js';
import { callerToken } from '../window-keys.js';
import { chatBrowserOp, chatStage, chatStageRoot, closeInChat, navigateChatBrowser, presentToChat } from '../chat-panel.js';
import { findLiveChat } from './agent-chat-live.js';
import { GATE_SOCKET_MS, gatePages } from '../report-gate.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';

/**
 * A normal chat's right panel (plan C2): the agent's verbs and the owner window's two doors.
 *
 *  - `POST /api/panel/v/:verb` (`present`, `close`, `state`, `root`): `dreamcontext present` from a chat.
 *    Loopback only, with the chat's own per-spawn window token, compared in constant time. The
 *    stage is the token's chat, never a body field, so a chat reaches only its own panel. A Super
 *    chat's token is sent to its own verbs (`super open … --present`): 409 `super_chat`.
 *  - `GET /api/chat-panel/state?chat=<id>`: the stage after a reconnect (C5), for this project's chat.
 *  - `POST /api/chat-panel/browser`: the owner drives the chat's browser from its Browser tab;
 *    the app's own window only (C4).
 */

type Params = Record<string, string>;

export const PANEL_VERBS = ['present', 'close', 'state', 'root'] as const;
const CHAT_RE = /^[A-Za-z0-9_-]{1,80}$/;

export const SUPER_CHAT_MESSAGE = 'this is a Super Agent chat: present with `dreamcontext super open <kind> <refs…> --present`';

/** POST /api/panel/v/:verb */
export async function handlePanelVerb(req: IncomingMessage, res: ServerResponse, params: Params): Promise<void> {
  if (!isLoopback(req)) { sendError(res, 403, 'panel_local_only', 'The chat panel is only reachable from this machine.'); return; }
  const token = await callerToken(req, res, 'only an agent running in a dreamcontext chat can present in its panel (or that chat has ended)');
  const who = token && identityOf(token);
  if (!token || !who) return;
  const verb = params.verb;
  if (!(PANEL_VERBS as readonly string[]).includes(verb)) { sendError(res, 404, 'unknown_verb', `No panel verb "${verb}". Verbs: ${PANEL_VERBS.join(', ')}.`); return; }
  // Where this chat's reports live (`dreamcontext report new`): any chat may ask, a Super's too.
  if (verb === 'root') { sendJson(res, 200, { ok: true, result: { contextRoot: who.contextRoot } }); return; }
  if (who.mode === 'super') { sendJson(res, 409, { ok: false, error: 'super_chat', message: SUPER_CHAT_MESSAGE }); return; }
  const body = ((await parseJsonBody(req)) ?? {}) as Record<string, unknown>;
  const projectRoot = dirname(who.contextRoot);
  const pin = who.sessionId;
  if (verb === 'state') { sendJson(res, 200, { ok: true, result: chatStage(pin) }); return; }
  if (verb === 'close') {
    const which = typeof body.tab === 'string' && /^(all|p-[0-9a-f]{10})$/.test(body.tab) ? body.tab : body.tab === undefined ? 'all' : null;
    if (!which) { sendError(res, 400, 'invalid_args', 'tab is a presentation id (from present) or all'); return; }
    sendJson(res, 200, { ok: true, result: closeInChat(pin, which) });
    return;
  }
  const r = await presentToChat(pin, projectRoot, { refs: body.refs, title: body.title, titles: body.titles, layout: body.layout, at: body.at }, {
    contextRoot: who.contextRoot,
    navigate: (url) => navigateChatBrowser(pin, url),
    ...(body.asIs === true ? {} : { look: (paths: string[]) => { if (typeof res.setTimeout === 'function') res.setTimeout(GATE_SOCKET_MS); return gatePages(who.contextRoot, paths); } }),
  });
  if (!r.ok && 'refusal' in r) { sendJson(res, 409, r.refusal); return; }
  if (!r.ok) { sendJson(res, r.status, { ok: false, error: r.error, message: r.message, ...(r.todo ? { todo: r.todo } : {}) }); return; }
  const { ok: _ok, ...result } = r;
  sendJson(res, 200, {
    ok: true,
    result: { ...result, ...(r.window === 'none' ? { windowNote: 'No window shows this chat right now: the owner sees it when he opens the chat.' } : {}) },
  });
}

/** The chat named by `chat`, when it runs in THIS project (the request's vault). */
export function chatOfProject(chat: unknown, contextRoot: string): string | null {
  if (typeof chat !== 'string' || !CHAT_RE.test(chat)) return null;
  const root = dirname(contextRoot);
  const live = findLiveChat(chat);
  if (live && live.projectRoot !== root) return null;
  const staged = chatStageRoot(chat);
  if (staged && staged !== root) return null;
  return chat;
}

/** GET /api/chat-panel/state?chat=<id> */
export async function handleChatPanelState(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://x');
  const chat = chatOfProject(url.searchParams.get('chat'), contextRoot);
  if (!chat) { sendError(res, 400, 'invalid_args', 'chat names one of this project\'s chats'); return; }
  sendJson(res, 200, { ok: true, stage: chatStage(chat) });
}

/** POST /api/chat-panel/browser { chat, op, … } */
export async function handleChatPanelBrowser(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!fromOwnerPage(req)) {
    sendJson(res, 403, { ok: false, error: 'owner_page_only', message: ownerRefusalMessage(req, 'Only the app\'s own window can use this browser.') });
    return;
  }
  const body = ((await parseJsonBody(req)) ?? {}) as Record<string, unknown>;
  const chat = chatOfProject(body.chat, contextRoot);
  if (!chat) { sendError(res, 400, 'invalid_args', 'chat names one of this project\'s chats'); return; }
  const r = await chatBrowserOp(chat, body);
  sendJson(res, r.status, r.body);
}
