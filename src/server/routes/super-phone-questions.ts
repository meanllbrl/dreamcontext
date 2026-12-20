import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { isAgentRequest } from '../desktop.js';
import { isPhoneSocket } from '../phone-origin.js';
import { readSuperState } from '../../lib/super/store.js';
import { querySuperId } from '../super-id-query.js';
import { directQuestion, heldBehindItems, memberTitle, superSanitizeOpts, superVaultName } from '../../lib/super/inbox.js';
import { childDigestName } from '../../lib/super/phone-mirror.js';
import { answerChildPermission, answerChildQuestion, answerOwnerItem, answerOwnPermission, childPermission, childQuestions, ownChild, ownPermission } from '../../lib/super/answer.js';
export { cleanPhoneAnswer, phoneAnswerOpen } from '../../lib/super/answer.js';
import { askSpecFromLegacy, type SuperAskSpec, type SuperQueueItem, type SuperState } from '../../lib/super/types.js';
import { getChat, pendingRequest, type ChatEntry, type PendingQuestion, type RegistryQuestion } from '../../lib/assistant/chat-registry.js';

/**
 * The Super Agent's open questions to the owner, for a surface that holds neither the super
 * record nor the children's sockets: the hands-free PHONE (owner 2026-10-24: a child's 4-question
 * card escalated with `super queue ask` reached the phone as a push and the Super's prose, but
 * never as a card, so he answered each question by voice).
 *
 * The phone joins the Super Agent's chat as a MIRROR (lib/super/phone-mirror.ts): it reads the
 * stdout, writes only owner text, and every `/api/super/*` route is laptop-only. So:
 *
 *   GET  /api/agent/super-questions — the open owner questions, each with its card: the super's
 *        own `ask` from the record; a child's question from the CHILD's pending AskUserQuestion
 *        as the chat registry holds it (verbatim: the answer is keyed by those exact texts).
 *   POST /api/agent/super-answer — the owner's answer to a CHILD's question, carried by the same
 *        window verb `super answer` uses (`super_command answer` down the super chat's socket):
 *        the window answers through the child's own session, exactly as the child's card would,
 *        so its card leaves there too. The super's own `ask` needs no route: its answer is owner
 *        text, which the mirror carries.
 *   POST /api/agent/super-permission — the owner's Allow/Deny on a child's permission that waits
 *        for HIM (never the Super's to decide first), carried by the `super allow` window verb
 *        with `by: 'owner'`. The GET lists those permissions too (tool and capped command text).
 *
 * The read is gated like the phone's other chat routes (`isAgentRequest`: the laptop on loopback,
 * a phone with its device session); the phone vault gate already scoped the project. The answer
 * is the phone's alone: the laptop answers through the child's own card, so a loopback caller
 * here could only be something other than the owner.
 */

/** One open question as the phone draws it. `card` null = no card to draw (the child's
 *  question is too large to carry whole): the item's words only, answered to the super. */
export interface PhoneSuperQuestion {
  id: string;
  kind: 'ask' | 'question' | 'permission';
  sessionId: string;
  requestId?: string;
  ownerText?: string;
  createdAt: number;
  card: SuperAskSpec | null;
  /** A permission that waits for the owner: the tool and the registry's capped command/path
   *  text, the agent's one-line description and the CLI's own reason for asking. This response
   *  travels only to the signed-in phone. */
  permission?: PhonePermission;
  /** An AI Team member's item mirrored into main's queue (K8): its slug and its title, so the
   *  phone names the member, never only a slug. Answered on the member's own item. */
  member?: string;
  memberTitle?: string;
}

/** `who`: the job that asks, by the name its chat card shows; absent = the Super Agent itself.
 *  Every permission the phone shows sits in the Super's chat (it has no child tab), so a child's
 *  must say whose it is (owner 2026-12-13: "Write round 2 packets" read as the Super's own). */
export interface PhonePermission { tool: string; text: string; description?: string; reason?: string; reasonType?: string; who?: string }

/** The id the phone answers the Super's OWN pending permission by (no queue item holds it). */
export const OWN_PERMISSION_PREFIX = 'own:';

/** When the phone list first saw each own request: its card keeps one place in the chat. */
const ownSeen = new Map<string, number>();
const OWN_SEEN_MAX = 200;

/**
 * The Super's OWN pending permissions, as the phone draws them (owner 2026-12-13: the list said
 * "Waiting on you · Bash" and the chat showed only "Thinking", while the Super waited 90 minutes).
 * Its own prompt is a `control_request` the phone's mirror never carries (phone-mirror.ts), and
 * main's record holds no item for it: without this, only the Mac window ever drew it. A request
 * an own queue item already holds (a member Super's, `skip`) is listed by that item instead.
 */
export function ownPhonePermissions(
  session: string,
  e: Pick<ChatEntry, 'pendingQuestion' | 'earlierPending'> | null | undefined,
  skip: ReadonlySet<string> = new Set(),
  now: number = Date.now(),
): PhoneSuperQuestion[] {
  if (!e) return [];
  const out: PhoneSuperQuestion[] = [];
  for (const pq of [...(e.earlierPending ?? []), ...(e.pendingQuestion ? [e.pendingQuestion] : [])]) {
    if (!pq.isPermission || pq.toolName === 'ExitPlanMode' || skip.has(pq.requestId)) continue;
    let at = ownSeen.get(pq.requestId);
    if (at === undefined) {
      at = now;
      ownSeen.set(pq.requestId, at);
      if (ownSeen.size > OWN_SEEN_MAX) ownSeen.delete(ownSeen.keys().next().value as string);
    }
    out.push({
      id: `${OWN_PERMISSION_PREFIX}${pq.requestId}`, kind: 'permission', sessionId: session, requestId: pq.requestId, createdAt: at, card: null,
      permission: {
        tool: pq.toolName, text: pq.text,
        ...(pq.description ? { description: pq.description } : {}),
        ...(pq.reason ? { reason: pq.reason } : {}),
        ...(pq.reasonType ? { reasonType: pq.reasonType } : {}),
      },
    });
  }
  return out;
}

export interface PhoneSuperQuestions {
  /** The super session (its pin id), or null when the project is not handed over. */
  session: string | null;
  questions: PhoneSuperQuestion[];
  /** The child questions held behind the one open with him (bekleyen-soru-gorunur), each with
   *  its job's name: the phone's open card says "1 more decision waiting" under itself. */
  behind?: Array<{ id: string; name: string }>;
}

const MAX_ANSWER = 4000;

/** A refusal from the shared answer core, as the phone routes have always worded it. */
function sendAnswerFailure(res: ServerResponse, error: string): void {
  if (error === 'unavailable') { sendError(res, 503, 'unavailable', 'The Super Agent record could not be read; try again.'); return; }
  if (error === 'not_handed_over') { sendError(res, 409, 'not_handed_over', 'The Super Agent is not handed over.'); return; }
  if (error === 'stale_request') { sendError(res, 409, 'stale_request', 'That question is no longer open.'); return; }
  if (error === 'stale_permission') { sendError(res, 409, 'stale_request', 'That permission request is no longer open.'); return; }
  if (error === 'invalid_args') { sendError(res, 400, 'invalid_args', 'give an answer for at least one of the child\'s questions'); return; }
  if (error === 'no_window') { sendError(res, 409, 'no_window', 'The Mac window that holds the Super Agent is not open.'); return; }
  sendJson(res, 200, { ok: false, error });
}

/** A permission item that waits for the OWNER: not the Super's to decide first, not answered. */
export function ownerPermissionOpen(item: SuperQueueItem): boolean {
  return item.kind === 'permission' && !item.toSuper && item.state !== 'done' && !!item.requestId;
}

/**
 * A permission the phone draws: the owner's, AND a Bypass child's the Super decides first
 * (`toSuper`). Owner 2026-11-05: in hands-free a child's permission never reached the phone,
 * because a `toSuper` one is nobody's card for up to SUPER_PERMISSION_GRACE_MS, and the Super
 * that was asking HIM a question meanwhile never got the event. The Mac draws it in the child's
 * own tab from the first second; the phone now does too. Whoever answers first wins: the other
 * side's answer finds the request gone (`stale_request`). It stays out of the push and the
 * waiting rows (phone-mirror.ts) until it is his alone, so the Super's grace still means quiet.
 */
export function phonePermissionOpen(item: SuperQueueItem): boolean {
  return item.kind === 'permission' && item.state !== 'done' && !!item.requestId;
}

/** What the phone may draw, from the record and the live registry. Pure over its inputs. */
export function phoneSuperQuestions(state: Pick<SuperState, 'enabled' | 'session' | 'queue' | 'children'>, questionsOf: (item: SuperQueueItem) => RegistryQuestion[] | null | 'gone' = (item) => {
  const qs = childQuestions(item);
  if (qs) return qs;
  // Still asking it, only too large to carry: the words only. Not asking it: nothing to answer.
  return pendingRequest(getChat(item.sessionId), item.requestId) ? null : 'gone';
}, permissionOf: (item: SuperQueueItem) => PendingQuestion | null = childPermission, titleOf: (slug: string) => string = (slug) => slug): PhoneSuperQuestions {
  if (!state.enabled || !state.session) return { session: null, questions: [] };
  const open = state.queue
    // A child's question is his from birth (`direct`), not only once the Super escalated it.
    .filter((q) => (q.state === 'escalated' && (q.kind === 'ask' || q.kind === 'question')) || directQuestion(q) || phonePermissionOpen(q) || phoneMirrorOpen(q))
    .sort((a, b) => a.createdAt - b.createdAt);
  const questions: PhoneSuperQuestion[] = [];
  for (const q of open) {
    if (q.kind === 'member') {
      const m = phoneMirror(q, titleOf);
      if (m) questions.push(m);
      continue;
    }
    const base = {
      id: q.id, kind: q.kind as PhoneSuperQuestion['kind'], sessionId: q.sessionId, createdAt: q.createdAt,
      ...(q.requestId ? { requestId: q.requestId } : {}), ...(q.ownerText ? { ownerText: q.ownerText } : {}),
    };
    if (q.kind === 'permission') {
      // Hands-free: a permission that waits for the owner reaches his phone with Allow/Deny.
      const pq = permissionOf(q);
      if (pq) {
        questions.push({
          ...base, card: null,
          permission: {
            tool: pq.toolName, text: pq.text,
            ...(pq.description ? { description: pq.description } : {}),
            ...(pq.reason ? { reason: pq.reason } : {}),
            ...(pq.reasonType ? { reasonType: pq.reasonType } : {}),
          },
        });
      }
      continue;
    }
    if (q.kind === 'ask') {
      questions.push({ ...base, card: q.ask ?? askSpecFromLegacy(q.ownerText ?? '', q.options ?? []) });
      continue;
    }
    const qs = questionsOf(q);
    if (qs === 'gone') continue;
    // The super's words lead as the context strip, as on the laptop's card.
    questions.push({ ...base, card: qs ? { ...(q.ownerText ? { title: q.ownerText } : {}), questions: qs.map((x) => ({ ...x, options: x.options.map((o) => ({ ...o })) })) } : null });
  }
  return { session: state.session, questions };
}

/** A member's mirror the phone answers: its own question, a job's question, a permission (K5:
 *  the phone answers questions and permissions; a card only he can act on is the Mac's). */
export function phoneMirrorOpen(item: SuperQueueItem): boolean {
  return item.kind === 'member' && item.state !== 'done' && (item.of === 'ask' || item.of === 'question' || item.of === 'permission');
}

/** One mirror as the phone draws it: named by the member's title, its card read like its kind's. */
function phoneMirror(q: SuperQueueItem, titleOf: (slug: string) => string): PhoneSuperQuestion | null {
  const slug = q.member ?? '';
  const named = { member: slug, memberTitle: titleOf(slug) || slug };
  const base = { id: q.id, sessionId: q.sessionId, createdAt: q.createdAt, ...(q.requestId ? { requestId: q.requestId } : {}), ...(q.ownerText ? { ownerText: q.ownerText } : {}), ...named };
  if (q.of === 'ask') return { ...base, kind: 'ask', card: q.ask ?? askSpecFromLegacy(q.ownerText ?? '', []) };
  const pq = pendingRequest(getChat(q.sessionId), q.requestId);
  if (!pq) return null;
  if (q.of === 'permission') {
    if (!pq.isPermission) return null;
    return { ...base, kind: 'permission', card: null, permission: { tool: pq.toolName, text: pq.text, ...(pq.description ? { description: pq.description } : {}) } };
  }
  if (pq.isPermission) return null;
  return { ...base, kind: 'question', card: pq.questions ? { ...(pq.title ? { title: pq.title } : {}), questions: pq.questions.map((x) => ({ ...x, options: x.options.map((o) => ({ ...o })) })) } : null };
}

/** A member mirror in main's record, if `id` names one (its answer goes through `answerOwnerItem`). */
async function mainMirror(contextRoot: string, id: string): Promise<SuperQueueItem | null> {
  try {
    const s = await readSuperState(contextRoot, 'main', superSanitizeOpts());
    return s.queue.find((q) => q.id === id && q.kind === 'member') ?? null;
  } catch { return null; }
}

/** The shared answer's refusal, in the phone routes' own words. */
function sendOwnerAnswerFailure(res: ServerResponse, error: string): void {
  sendAnswerFailure(res, error === 'already_answered' || error === 'not_found' ? 'stale_request' : error === 'invalid' ? 'invalid_args' : error === 'not_offered' ? 'stale_request' : error);
}

/** GET /api/agent/super-questions */
export async function handleSuperPhoneQuestions(req: IncomingMessage, res: ServerResponse, _params: unknown, contextRoot: string): Promise<void> {
  if (!isAgentRequest(req)) { sendError(res, 403, 'forbidden', 'Available only in the desktop app or a signed-in phone.'); return; }
  const superId = querySuperId(req, res, contextRoot);
  if (!superId) return;
  let state: SuperState;
  try {
    state = await readSuperState(contextRoot, superId, superSanitizeOpts());
  } catch (err) {
    // Unread is not "not handed over": the phone keeps what it draws and reads again.
    console.warn(`[super-phone] ${contextRoot}: the record could not be read: ${(err as Error).message}`);
    sendError(res, 503, 'unavailable', 'The Super Agent record could not be read; try again.');
    return;
  }
  const vault = superVaultName(contextRoot);
  const titleOf = (slug: string): string => { try { return memberTitle(contextRoot, slug); } catch { return slug; } };
  const listed = phoneSuperQuestions(state, (item) => {
    if (!ownChild(state, vault, item)) return 'gone';
    const qs = childQuestions(item);
    if (qs) return qs;
    return pendingRequest(getChat(item.sessionId), item.requestId) ? null : 'gone';
  }, (item) => {
    // A member Super's own item (its own session asks): read from its own chat, like main's below.
    const own = item.own === true && item.sessionId === state.session;
    if (!own && !ownChild(state, vault, item)) return null;
    const pq = own ? (item.requestId ? ownPermission(vault, item.sessionId, item.requestId) : null) : childPermission(item);
    // The command text (and what describes it) goes to the signed-in phone only: the laptop
    // answers in the child's tab.
    if (!pq || isPhoneSocket(req)) return pq;
    const { description: _d, reason: _r, ...rest } = pq;
    return { ...rest, text: '' };
  }, titleOf);
  // A mirror's command text goes to the signed-in phone only, like a child's.
  if (!isPhoneSocket(req)) for (const q of listed.questions) if (q.member && q.permission) q.permission = { tool: q.permission.tool, text: '' };
  if (isPhoneSocket(req) && listed.session) {
    // A child's permission names its job: on the phone it sits in the Super's chat.
    for (const q of listed.questions) {
      if (!q.permission || q.member || q.sessionId === state.session) continue;
      const who = childDigestName(state, q.sessionId);
      if (who) q.permission.who = who;
    }
    // The Super's OWN pending permission: on the Mac its window draws it in its own chat; the
    // phone gets it here, the moment its list says "Waiting on you".
    const held = new Set(state.queue.filter((q) => q.own === true && q.state !== 'done' && q.requestId).map((q) => q.requestId as string));
    const chat = getChat(listed.session);
    if (chat && chat.vault === vault) {
      listed.questions.push(...ownPhonePermissions(listed.session, chat, held));
      listed.questions.sort((a, b) => a.createdAt - b.createdAt);
    }
  }
  const behind = heldBehindItems(state).map((q) => ({ id: q.id, name: childDigestName(state, q.sessionId) }));
  sendJson(res, 200, behind.length ? { ...listed, behind } : listed);
}

/** POST /api/agent/super-answer {item, requestId, picked?, notes?, unclear?} */
export async function handleSuperPhoneAnswer(req: IncomingMessage, res: ServerResponse, _params: unknown, contextRoot: string): Promise<void> {
  // The phone gate already judged the write's Origin (the tunnel's own); the device session is
  // judged here again so this never relies on its order.
  if (!isPhoneSocket(req) || !isAgentRequest(req)) { sendError(res, 403, 'forbidden', 'Available only on a signed-in phone.'); return; }
  const b = (await parseJsonBody(req)) ?? {};
  const id = typeof b.item === 'string' ? b.item : '';
  const requestId = typeof b.requestId === 'string' ? b.requestId : '';
  if (!id || requestId.length > 200) { sendError(res, 400, 'invalid_args', 'item and requestId are required'); return; }
  const answerSuper = querySuperId(req, res, contextRoot);
  if (!answerSuper) return;
  // A member's mirror: answered on the member's own item, through the one answer function (K5).
  const mirror = answerSuper === 'main' ? await mainMirror(contextRoot, id) : null;
  if (mirror) {
    const picked = b.picked && typeof b.picked === 'object' && !Array.isArray(b.picked) ? b.picked as Record<string, string> : {};
    const answer = mirror.of === 'ask' && typeof b.unclear === 'string' ? { kind: 'ask' as const, text: b.unclear.slice(0, MAX_ANSWER) || 'Unclear, ask again.' } : { kind: 'question' as const, answers: picked };
    const r = await answerOwnerItem(contextRoot, { record: 'main', item: id, answer, via: 'phone' });
    if (!r.ok) { sendOwnerAnswerFailure(res, r.error); return; }
    sendJson(res, 200, { ok: true });
    return;
  }
  if (!requestId) { sendError(res, 400, 'invalid_args', 'item and requestId are required'); return; }
  const r = await answerChildQuestion(contextRoot, answerSuper, {
    item: id, requestId, picked: b.picked, notes: b.notes, unclear: typeof b.unclear === 'string' ? b.unclear.slice(0, MAX_ANSWER) : null,
  });
  if (!r.ok) { sendAnswerFailure(res, r.error); return; }
  sendJson(res, 200, { ok: true });
}

/** POST /api/agent/super-permission {item, requestId, choice: 'allow'|'deny'}: the owner's answer,
 *  from the phone, to a Super child's permission that waits for him (hands-free: never only the
 *  Mac window). Carried by the window verb `super allow` uses, marked as the owner's (`by`). */
export async function handleSuperPhonePermission(req: IncomingMessage, res: ServerResponse, _params: unknown, contextRoot: string): Promise<void> {
  if (!isPhoneSocket(req) || !isAgentRequest(req)) { sendError(res, 403, 'forbidden', 'Available only on a signed-in phone.'); return; }
  const b = (await parseJsonBody(req)) ?? {};
  const id = typeof b.item === 'string' ? b.item : '';
  const requestId = typeof b.requestId === 'string' ? b.requestId : '';
  const choice = b.choice === 'allow' || b.choice === 'deny' ? b.choice : null;
  if (!id || !requestId || requestId.length > 200 || !choice) { sendError(res, 400, 'invalid_args', 'item, requestId and choice (allow or deny) are required'); return; }
  // A member's Super answers through its own record (`?superId=m:<slug>`), as the GET listed it.
  const permSuper = querySuperId(req, res, contextRoot);
  if (!permSuper) return;
  // The Super's OWN pending permission (listed by ownPhonePermissions): its own window, else the server.
  if (id === `${OWN_PERMISSION_PREFIX}${requestId}`) {
    const r = await answerOwnPermission(contextRoot, permSuper, { requestId, choice });
    if (!r.ok) { sendAnswerFailure(res, r.error === 'stale_request' ? 'stale_permission' : r.error); return; }
    sendJson(res, 200, { ok: true });
    return;
  }
  // A member's mirror: its own permission or a job's, answered there; never a grant from the phone.
  const mirror = permSuper === 'main' ? await mainMirror(contextRoot, id) : null;
  if (mirror) {
    const r = await answerOwnerItem(contextRoot, { record: 'main', item: id, answer: { kind: 'permission', behavior: choice }, via: 'phone' });
    if (!r.ok) { sendOwnerAnswerFailure(res, r.error === 'already_answered' ? 'stale_permission' : r.error); return; }
    sendJson(res, 200, { ok: true });
    return;
  }
  const r = await answerChildPermission(contextRoot, permSuper, { item: id, requestId, choice });
  if (!r.ok) { sendAnswerFailure(res, r.error === 'stale_request' ? 'stale_permission' : r.error); return; }
  sendJson(res, 200, { ok: true });
}
