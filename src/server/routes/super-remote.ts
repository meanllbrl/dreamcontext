import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { isAgentRequest } from '../desktop.js';
import { isPhoneSocket, macPublicOrigin } from '../phone-origin.js';
import { memberOfSuperId, readSuperState, superEntry } from '../../lib/super/store.js';
import { wakeSuperHeadlessDetail } from '../headless-super.js';
import type { SuperWakeOutcome } from '../../lib/super/inbox.js';
import type { SuperId } from '../../lib/super/types.js';
import { querySuperId } from '../super-id-query.js';
import { superSanitizeOpts, superVaultName, writeSuper } from '../../lib/super/inbox.js';
import { isRotating } from '../../lib/super/fresh-session.js';
import { superRemoteView } from '../../lib/super/remote-view.js';
import { teamLiveRows } from '../../lib/super/team.js';
import { CONTAINER_SIZES, MAX_CONTAINERS, MAX_PRESENT, PRESENT_LAYOUTS, type SuperState } from '../../lib/super/types.js';
import type { SuperRemoteView } from '../../lib/handsfree/mac/contract.js';
import { applyOwnerLayout, applyOwnerSeen, ownerSeenMarks, readQueueStep, stopMemberSuper } from './super.js';
import { ensureMemberSuper } from '../../lib/super/member-birth.js';
import { padMove } from '../../lib/super/pad-move.js';
import { PAD_ID_RE, PAD_STATUSES, type PadStatus } from '../../lib/super/types.js';
import { LaterError, setLater } from '../../lib/super/later.js';

/**
 * The Super Agent's stage for a REMOTE screen (hands-free sekmeler W1, D5): the computer or
 * landscape tablet on the tunnel reads the stage and arranges it, and nothing more. The Mac
 * window stays the Super's bridge (it holds the super chat's socket and every child's), so
 * hand-over, take-back, a fresh session, ending a child, closing, grouping or parking a card stay
 * on the Mac; `/api/super/*` stays laptop-only and `requireSuperOwner` is not loosened.
 *
 *   GET  /api/agent/super-stage         — the allowlisted view (lib/super/remote-view.ts).
 *   POST /api/agent/super-stage/layout  — the owner's arranging gestures, through a STRICT key
 *        allowlist: `cards` (id, pos, size, order, and `place` only as 'float'), `presentLayout`,
 *        `chat`, `exit` (with an empty `closing`), `agenda`, and `view` only in the shapes the
 *        stage sends, rebuilt here. Any other key is 400 and changes nothing.
 *   POST /api/agent/super-stage/seen    — the agenda's "seen", as the owner's own door applies it.
 *   POST /api/agent/super-stage/pad     — his status on an agenda line from the phone (`{ id, status }`),
 *        the same move Telegram's /gundem Bitti makes, marked for his next message.
 *   POST /api/agent/super-stage/later   — Later on a Waiting row from the phone (`{ key, until }` or
 *        `{ key, clear: true }`), main's record only, the Mac's own `setLater` and its refusals.
 *
 * Phone sockets only (the phone listener's gate already checked the device session, the
 * tunnel's Origin and the chosen project). Every answer is the allowlisted view; a refusal is a
 * fixed `{ error, message }`, never the store's details. Refused unless handed over.
 */

class RemoteRefused extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const strList = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string');
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const TOP_KEYS = ['cards', 'presentLayout', 'chat', 'exit', 'agenda', 'view', 'queue'] as const;
const CARD_KEYS = ['id', 'pos', 'size', 'order', 'place'] as const;

function bad(message: string): never { throw new RemoteRefused(400, 'invalid_body', message); }

/** The checked view shape, or undefined when the body names none. Existence is checked later,
 *  against the record being written. */
type RemoteViewAsk = { mode: 'float' } | { mode: 'half'; card: string } | { mode: 'present'; cards: string[] };

/**
 * The body a remote screen may send, checked key by key. Throws {@link RemoteRefused} (400) on
 * anything outside the allowlist; returns the cleaned body for `applyOwnerLayout` and the view
 * asked for (rebuilt, never the request object).
 */
export function checkRemoteLayout(body: Record<string, unknown>): { patch: Record<string, unknown>; view: RemoteViewAsk | undefined } {
  for (const k of Object.keys(body)) if (!(TOP_KEYS as readonly string[]).includes(k)) bad(`"${k}" is not something a remote screen changes`);
  const patch: Record<string, unknown> = {};
  if (body.cards !== undefined) {
    if (!Array.isArray(body.cards) || body.cards.length > MAX_CONTAINERS) bad(`cards must be a list of at most ${MAX_CONTAINERS}`);
    patch.cards = (body.cards as unknown[]).map((raw) => {
      const p = rec(raw);
      if (!p || !onlyKeys(p, CARD_KEYS) || typeof p.id !== 'string') bad('each card is { id, pos?, size?, order?, place? }');
      const out: Record<string, unknown> = { id: p.id };
      if (p.place !== undefined) {
        if (p.place !== 'float') bad('a remote screen brings a card onto the stage; Others, closing and groups stay on the Mac');
        out.place = 'float';
      }
      if (p.pos !== undefined) {
        const pos = rec(p.pos);
        if (p.pos !== null && !(pos && onlyKeys(pos, ['x', 'y']) && finite(pos.x) && finite(pos.y))) bad('pos is { x, y } or null');
        out.pos = p.pos === null ? null : { x: (pos as { x: number }).x, y: (pos as { y: number }).y };
      }
      if (p.size !== undefined) {
        if (p.size !== null && !(typeof p.size === 'string' && (CONTAINER_SIZES as readonly string[]).includes(p.size))) bad(`size is one of ${CONTAINER_SIZES.join(', ')} or null`);
        out.size = p.size;
      }
      if (p.order !== undefined) {
        if (p.order !== 'last') bad('order is "last"');
        out.order = 'last';
      }
      return out;
    });
  }
  if (body.presentLayout !== undefined) {
    const pl = rec(body.presentLayout);
    if (!pl || !onlyKeys(pl, ['layout', 'cards']) || typeof pl.layout !== 'string' || !(PRESENT_LAYOUTS as readonly string[]).includes(pl.layout) || !strList(pl.cards, MAX_CONTAINERS)) bad('presentLayout is { layout, cards }');
    patch.presentLayout = { layout: pl.layout, cards: [...(pl.cards as string[])] };
  }
  if (body.chat !== undefined) {
    const ch = rec(body.chat);
    if (!ch || !onlyKeys(ch, ['value', 'cards']) || !(ch.value === 'bar' || ch.value === null) || !strList(ch.cards, MAX_CONTAINERS)) bad('chat is { value: "bar" | null, cards }');
    patch.chat = { value: ch.value, cards: [...(ch.cards as string[])] };
  }
  if (body.exit !== undefined) {
    const ex = rec(body.exit);
    if (!ex || !onlyKeys(ex, ['cards', 'closing']) || !strList(ex.cards, MAX_CONTAINERS)) bad('exit is { cards, closing: [] }');
    if (ex.closing !== undefined && !(Array.isArray(ex.closing) && ex.closing.length === 0)) bad('a remote screen closes no card, so exit.closing is []');
    patch.exit = { cards: [...(ex.cards as string[])], closing: [] };
  }
  if (body.queue !== undefined) {
    // The presentation queue's step, the same on every screen (AC7): seen here is seen there.
    const step = readQueueStep({ queue: body.queue });
    const q = rec(body.queue);
    if (!step || !q || !onlyKeys(q, ['op', 'item'])) bad('queue is { op: "next" | "leave" | "resume" | "drop", item: "pq…" }');
    patch.queue = { op: step!.op, item: step!.item };
  }
  if (body.agenda !== undefined) {
    if (body.agenda !== 'open' && body.agenda !== 'min') bad('agenda is "open" or "min"');
    patch.agenda = body.agenda;
  }
  let view: RemoteViewAsk | undefined;
  if (body.view !== undefined) {
    const v = rec(body.view);
    if (v && v.mode === 'float' && onlyKeys(v, ['mode'])) view = { mode: 'float' };
    else if (v && v.mode === 'half' && onlyKeys(v, ['mode', 'card']) && typeof v.card === 'string') view = { mode: 'half', card: v.card };
    else if (v && v.mode === 'present' && onlyKeys(v, ['mode', 'cards']) && strList(v.cards, MAX_PRESENT) && v.cards.length > 0) view = { mode: 'present', cards: [...(v.cards as string[])] };
    else bad('view is { mode: "float" }, { mode: "half", card } or { mode: "present", cards }');
  }
  return { patch, view };
}

/** The checked view against the record being written: every card it names must exist. */
function viewFor(s: SuperState, ask: RemoteViewAsk): SuperState['view'] {
  const has = (id: string) => s.containers.some((c) => c.id === id);
  if (ask.mode === 'half') {
    if (!has(ask.card)) throw new RemoteRefused(400, 'unknown_card', 'that card is not on the stage');
    return { mode: 'half', card: ask.card };
  }
  if (ask.mode === 'present') {
    if (!ask.cards.every(has)) throw new RemoteRefused(400, 'unknown_card', 'a card it names is not on the stage');
    return { mode: 'present', cards: [...ask.cards] };
  }
  return { mode: 'float' };
}

/** A remote screen's request on a phone socket, or the 403 sent. */
function remoteOnly(req: IncomingMessage, res: ServerResponse): boolean {
  if (isPhoneSocket(req) && isAgentRequest(req)) return true;
  sendError(res, 403, 'forbidden', 'The remote stage is served to a signed-in remote screen only.');
  return false;
}

function tunnelHost(): string | null {
  const origin = macPublicOrigin();
  if (!origin) return null;
  try { return new URL(origin).hostname; } catch { return null; }
}

/** The allowlisted view of `state` for this project. */
export function remoteViewOf(contextRoot: string, state: SuperState): SuperRemoteView {
  return superRemoteView(state, superVaultName(contextRoot), tunnelHost(), isRotating(state.session), teamLiveRows(contextRoot, state));
}

const NOT_HANDED_OVER = { status: 409, code: 'not_handed_over', message: 'This project\'s Super Agent is not handed over right now.' };

function refusal(res: ServerResponse, err: unknown): void {
  if (err instanceof RemoteRefused) { sendError(res, err.status, err.code, err.message); return; }
  // Never the store's message or details through the tunnel.
  console.warn(`[super-remote] a remote stage request failed: ${(err as Error)?.message ?? err}`);
  sendError(res, 503, 'unavailable', 'The Super Agent stage could not be read; try again.');
}

/** GET /api/agent/super-stage */
export async function handleSuperStageGet(req: IncomingMessage, res: ServerResponse, _params: unknown, contextRoot: string): Promise<void> {
  if (!remoteOnly(req, res)) return;
  const superId = querySuperId(req, res, contextRoot);
  if (!superId) return;
  try {
    const state = await readSuperState(contextRoot, superId, superSanitizeOpts());
    if (!state.enabled || !state.session) { sendError(res, NOT_HANDED_OVER.status, NOT_HANDED_OVER.code, NOT_HANDED_OVER.message); return; }
    sendJson(res, 200, remoteViewOf(contextRoot, state));
  } catch (err) { refusal(res, err); }
}

/** A remote write: refused unless handed over, applied inside the locked write (the record it
 *  checks is the one it writes), answered with the allowlisted view. */
async function remoteWrite(res: ServerResponse, contextRoot: string, fn: (s: SuperState) => void, superId: SuperId = 'main'): Promise<void> {
  try {
    const state = await writeSuper(contextRoot, superId, (s) => {
      if (!s.enabled || !s.session) throw new RemoteRefused(NOT_HANDED_OVER.status, NOT_HANDED_OVER.code, NOT_HANDED_OVER.message);
      fn(s);
    });
    sendJson(res, 200, { state: remoteViewOf(contextRoot, state) });
  } catch (err) { refusal(res, err); }
}

/** POST /api/agent/super-stage/layout */
export async function handleSuperStageLayout(req: IncomingMessage, res: ServerResponse, _params: unknown, contextRoot: string): Promise<void> {
  if (!remoteOnly(req, res)) return;
  const layoutSuper = querySuperId(req, res, contextRoot);
  if (!layoutSuper) return;
  const body = rec(await parseJsonBody(req));
  if (!body) { sendError(res, 400, 'invalid_body', 'a JSON object is expected'); return; }
  let checked: ReturnType<typeof checkRemoteLayout>;
  try { checked = checkRemoteLayout(body); } catch (err) { refusal(res, err); return; }
  await remoteWrite(res, contextRoot, (s) => {
    // The view is rebuilt from its checked fields against THIS record, before the gestures run
    // (the owner's door applies a view after them, from the same body).
    const patch = checked.view ? { ...checked.patch, view: viewFor(s, checked.view) } : checked.patch;
    applyOwnerLayout(s, patch);
  }, layoutSuper);
}

/** POST /api/agent/super-stage/seen */
export async function handleSuperStageSeen(req: IncomingMessage, res: ServerResponse, _params: unknown, contextRoot: string): Promise<void> {
  if (!remoteOnly(req, res)) return;
  const seenSuper = querySuperId(req, res, contextRoot);
  if (!seenSuper) return;
  const body = rec(await parseJsonBody(req));
  const marks = ownerSeenMarks(body ?? {});
  if ('error' in marks) { sendError(res, 400, 'invalid_body', marks.error); return; }
  await remoteWrite(res, contextRoot, (s) => { applyOwnerSeen(s, marks.marks); }, seenSuper);
}

/** How long the phone's request waits for the Super to come up before it answers "starting" (the
 *  start itself goes on, on its own deadline): under the client's 25 s request deadline. */
export const PHONE_WAKE_WAIT_MS = 18_000;

/**
 * What the phone hears from its wake (`POST /api/agent/super-wake`). `live`: running (it was, or it
 * just came up): the mirror opens now. `starting`: something still holds or starts it: the phone
 * keeps its Starting line and its mirror keeps trying. A refusal names its reason in plain words
 * (`off`: not handed over, the Mac turns it on; `start_failed`: it did not come up). Pure.
 */
export function phoneWakeAnswer(outcome: SuperWakeOutcome): { status: number; body: { state: 'live' | 'starting' } | { error: 'off' | 'start_failed'; message: string } } {
  if (outcome === 'live' || outcome === 'started') return { status: 200, body: { state: 'live' } };
  if (outcome === 'busy') return { status: 202, body: { state: 'starting' } };
  if (outcome === 'gate') return { status: 409, body: { error: 'off', message: PHONE_WAKE_OFF } };
  return { status: 503, body: { error: 'start_failed', message: 'The Super Agent did not start on the Mac. Try again.' } };
}

const PHONE_WAKE_OFF = 'The Super Agent is off for this project. Turn it on on the Mac.';

/**
 * POST /api/agent/super-wake: the phone opens a handed-over project's Super Agent that the Mac
 * runs no process for (after an app restart, a reap, a crash). The server starts it with no window,
 * exactly as a Telegram message does (headless-super.ts), and the phone's mirror joins it. The same
 * gate a window's open passes; never a hand-over (that stays the Mac's, D4).
 */
export async function handleSuperWake(req: IncomingMessage, res: ServerResponse, _params: unknown, contextRoot: string): Promise<void> {
  if (!remoteOnly(req, res)) return;
  const wakeSuper = querySuperId(req, res, contextRoot);
  if (!wakeSuper) return;
  const slug = memberOfSuperId(wakeSuper);
  if (slug) { await wakeMemberForPhone(res, contextRoot, slug); return; }
  const idx = superEntry(contextRoot);
  if (!idx.session || !idx.enabled) { sendError(res, NOT_HANDED_OVER.status, 'off', PHONE_WAKE_OFF); return; }
  const a = phoneWakeAnswer(await wakeWithin({ contextRoot, sessionId: idx.session, member: null }));
  sendJson(res, a.status, a.body);
}

/** Start one Super headless for the phone, answering by PHONE_WAKE_WAIT_MS at the latest. */
async function wakeWithin(o: { contextRoot: string; sessionId: string; member: string | null }): Promise<SuperWakeOutcome> {
  const wake = wakeSuperHeadlessDetail({ ...o, cause: 'phone', vault: superVaultName(o.contextRoot) })
    .catch((err: unknown): SuperWakeOutcome => { console.warn(`[super-remote] a phone wake failed: ${(err as Error)?.message ?? err}`); return 'start_failed'; });
  // A slow start is still a start: past the wait the phone hears `starting` and its mirror keeps trying.
  let timer: ReturnType<typeof setTimeout> | null = null;
  const outcome = await Promise.race([wake, new Promise<SuperWakeOutcome>((done) => { timer = setTimeout(() => done('busy'), PHONE_WAKE_WAIT_MS); })]);
  if (timer) clearTimeout(timer);
  return outcome;
}

/**
 * The phone opens an AI Team member (`?superId=m:<slug>`): its Super is born if it never was, the
 * way the Mac's own open (`POST /api/super/member`) and a Telegram message to it do, and started
 * with no window when the Mac runs no process for it. Without this the phone's mirror of a member
 * the Mac was not running was refused and fell back to its read-only transcript: the owner wrote
 * and nothing woke (owner 2026-12-07). The answer carries the member's session, the mirror's id.
 */
async function wakeMemberForPhone(res: ServerResponse, contextRoot: string, slug: string): Promise<void> {
  const born = await ensureMemberSuper(contextRoot, slug, undefined, { stopSuper: stopMemberSuper });
  if (!born.ok) { sendError(res, born.status, born.error, born.message); return; }
  const a = phoneMemberWakeAnswer(await wakeWithin({ contextRoot, sessionId: born.session, member: slug }), born.session);
  sendJson(res, a.status, a.body);
}

/** `phoneWakeAnswer` for a member: its session rides every answer that opens it; its gate is its own. Pure. */
export function phoneMemberWakeAnswer(outcome: SuperWakeOutcome, session: string): { status: number; body: Record<string, unknown> } {
  if (outcome === 'gate') return { status: 409, body: { error: 'member_off', message: 'This member cannot start on the Mac right now (turned off or waiting for its approval).' } };
  const a = phoneWakeAnswer(outcome);
  return a.status < 300 ? { status: a.status, body: { ...a.body, session } } : a;
}

/** POST /api/agent/super-stage/pad (phone agenda, direction B): the owner sets an agenda line's
 *  status. A phone socket is his signed-in device, so the change is marked for his next message
 *  to the Super, as the Mac's owner key and the Telegram owner are (pad-move.ts). Only `{ id,
 *  status }` with one of the five statuses; a closed line is 404. Answers the allowlisted view. */
export async function handleSuperStagePad(req: IncomingMessage, res: ServerResponse, _params: unknown, contextRoot: string): Promise<void> {
  if (!remoteOnly(req, res)) return;
  const padSuper = querySuperId(req, res, contextRoot);
  if (!padSuper) return;
  const body = rec(await parseJsonBody(req));
  const id = typeof body?.id === 'string' ? body.id : '';
  const status = (PAD_STATUSES as readonly unknown[]).includes(body?.status) ? body!.status as PadStatus : null;
  if (!body || !onlyKeys(body, ['id', 'status']) || !PAD_ID_RE.test(id) || !status) {
    sendError(res, 400, 'invalid_body', `give { id: <note id>, status: ${PAD_STATUSES.join(' | ')} }`);
    return;
  }
  try {
    const now = await readSuperState(contextRoot, padSuper, superSanitizeOpts());
    if (!now.enabled || !now.session) { sendError(res, NOT_HANDED_OVER.status, NOT_HANDED_OVER.code, NOT_HANDED_OVER.message); return; }
    const { found, state } = await padMove(contextRoot, id, status, padSuper, { mark: true });
    if (!found || !state) { sendError(res, 404, 'unknown_note', 'This line is closed and saved in its day.'); return; }
    sendJson(res, 200, { state: remoteViewOf(contextRoot, state) });
  } catch (err) { refusal(res, err); }
}

/** POST /api/agent/super-stage/later (telefon-ajanda-duzen C6): the owner puts a Waiting row off
 *  from the phone's agenda sheet, or brings it back now. The ONE Later write the phone has: the
 *  body is exactly the Mac's (`{ key, until }` or `{ key, clear: true }`), checked by the same
 *  `setLater` (a key the server takes, a time within the week, never a member's question); main's
 *  record only. Answers the allowlisted view. */
export async function handleSuperStageLater(req: IncomingMessage, res: ServerResponse, _params: unknown, contextRoot: string): Promise<void> {
  if (!remoteOnly(req, res)) return;
  const body = rec(await parseJsonBody(req));
  const key = typeof body?.key === 'string' ? body.key : '';
  const clear = body?.clear === true;
  const shaped = !!body && (clear ? onlyKeys(body, ['key', 'clear']) : onlyKeys(body, ['key', 'until']) && finite(body.until));
  if (!shaped || !key) { sendError(res, 400, 'invalid_body', 'give { key, until: <ms> } or { key, clear: true }'); return; }
  try {
    const now = await readSuperState(contextRoot, 'main', superSanitizeOpts());
    if (!now.enabled || !now.session) { sendError(res, NOT_HANDED_OVER.status, NOT_HANDED_OVER.code, NOT_HANDED_OVER.message); return; }
    const state = await setLater(contextRoot, key, clear ? null : body!.until as number);
    sendJson(res, 200, { state: remoteViewOf(contextRoot, state) });
  } catch (err) {
    if (err instanceof LaterError) { sendError(res, 400, err.code, err.message); return; }
    refusal(res, err);
  }
}
