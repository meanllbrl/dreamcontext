/**
 * The live-link board viewer's state (tunel-paylasim C7, D5, D13). No React, no Excalidraw: the
 * root vitest runs it as it is.
 *
 * The viewer polls `/__share/rev` every {@link POLL_MS}. What each answer means:
 *  - 200 `{rev}`: open; a new rev fetches the board again. A gone viewer that gets one opens again.
 *  - 410, or 401 (the session ended with the share): closed at once and for good ("Bu paylaşım
 *    kapandı"). These two are the ONLY final answers.
 *  - the guest's own network failing (status 0): nothing; a phone that drops for a while keeps
 *    its last frame and carries on when it is back. A poll that got no answer in
 *    {@link POLL_TIMEOUT_MS} (`timedOut`: a sleeping Mac's tunnel often answers nothing) is a miss.
 *  - anything else (404 `board_gone`, an edge 5xx such as Cloudflare's 530 while the owner's
 *    tunnel reconnects, a body that is not JSON): the last frame stays on the first miss; a second
 *    miss at least {@link GONE_AFTER_MS} after the first reads as gone. Gone keeps asking every
 *    {@link GONE_POLL_MS} and opens again on a good rev. Never a parse crash.
 *
 * A copy-backed link (tahta-uyku-kopya D17) names its `fallback` in the board answer: gone then
 * moves the page to the copy ({@link moveTarget}) instead of waiting.
 */
export const POLL_MS = 3_000;
export const GONE_AFTER_MS = 5_000;
export const GONE_POLL_MS = 15_000;
/** A poll whose answer has not started by then is aborted; a copy-backed page counts it as a miss (D17). */
export const POLL_TIMEOUT_MS = 5_000;
/** The edge's health asked before a live page moves to the copy. */
export const EDGE_HEALTH_TIMEOUT_MS = 3_000;

export type ViewerPhase = 'loading' | 'open' | 'closed' | 'gone';

export interface ViewerState {
  phase: ViewerPhase;
  rev: string | null;
  /** When the current run of misses began (ms), null while answers are good. */
  missSince: number | null;
}

export const initialViewer: ViewerState = { phase: 'loading', rev: null, missSince: null };

/** The wait before the next poll in `state`. */
export function nextPollMs(state: ViewerState): number {
  return state.phase === 'gone' ? GONE_POLL_MS : POLL_MS;
}

/** One poll's outcome: the HTTP status (0 = the network) and the parsed body (null = not JSON).
 *  `timedOut`: status 0 because the poll was aborted after {@link POLL_TIMEOUT_MS}. */
export interface PollAnswer { status: number; body: unknown; timedOut?: boolean }

export interface PollStep { state: ViewerState; refetch: boolean }

const revOf = (body: unknown): string | null => {
  const r = body && typeof body === 'object' ? (body as { rev?: unknown }).rev : null;
  return typeof r === 'string' && r ? r : null;
};

/**
 * How a page reads its misses (review r1):
 *  - `timeoutIsMiss`: only a copy-backed live page counts a timed-out poll as a miss (it has
 *    somewhere to go, and checks the edge before it goes); every other link keeps today's rule,
 *    where the guest's own network stalling is nothing.
 *  - `neverGone`: the copy page itself never turns gone (there is no Mac to wait for: a failed
 *    read keeps its frame and the alive poll tries again). Only 401/410 close it.
 */
export interface PollOpts { timeoutIsMiss?: boolean; neverGone?: boolean }

/** The next state after a poll answer at `now`. Only a closed viewer never reopens. */
export function onPoll(prev: ViewerState, answer: PollAnswer, now: number, opts: PollOpts = {}): PollStep {
  if (prev.phase === 'closed') return { state: prev, refetch: false };
  if (answer.status === 410 || answer.status === 401) return { state: { ...prev, phase: 'closed', missSince: null }, refetch: false };
  const rev = answer.status === 200 ? revOf(answer.body) : null;
  if (rev) {
    // Back from gone: the board is fetched again whatever its rev (the canvas was unmounted).
    if (prev.phase === 'gone') return { state: { phase: 'loading', rev: null, missSince: null }, refetch: true };
    return { state: { phase: prev.phase === 'loading' ? 'loading' : 'open', rev: prev.rev, missSince: null }, refetch: rev !== prev.rev };
  }
  if ((answer.status === 0 && !(answer.timedOut && opts.timeoutIsMiss)) || prev.phase === 'gone' || opts.neverGone) return { state: prev, refetch: false };
  if (prev.missSince === null) return { state: { ...prev, missSince: now }, refetch: false };
  if (now - prev.missSince >= GONE_AFTER_MS) return { state: { ...prev, phase: 'gone' }, refetch: false };
  return { state: prev, refetch: false };
}

/** The board answer's `fallback` (C1-WIRE): an https address on the edge, else null. */
export function fallbackOf(body: unknown): string | null {
  const f = body && typeof body === 'object' ? (body as { fallback?: unknown }).fallback : null;
  if (typeof f !== 'string') return null;
  try {
    const u = new URL(f);
    return u.protocol === 'https:' && /^\/k\/[A-Za-z0-9_-]+$/.test(u.pathname) && !u.search && !u.hash ? u.href : null;
  } catch { return null; }
}

/** Where a gone page moves (D17): the copy's door when the link has one; null keeps today's gone. */
export function moveTarget(state: ViewerState, fallback: string | null): string | null {
  return state.phase === 'gone' && fallback ? fallback : null;
}

/**
 * The check before a gone live page moves (D17, review r1): it moves only when the edge answered
 * its health AND `live`, the Mac's answer that just turned the page gone, was not a good one (never
 * asked again: that would add a whole poll timeout to the move, review r2). An edge that does not
 * answer means the guest's own network: the page stays on its last frame.
 */
export function shouldMove(edgeAnswered: boolean, live: PollAnswer): boolean {
  return edgeAnswered && live.status !== 200;
}

/** The board arrived (its rev is now the shown one). A closed or gone viewer ignores it. */
export function onBoard(prev: ViewerState, rev: string): ViewerState {
  if (prev.phase === 'closed' || prev.phase === 'gone') return prev;
  return { phase: 'open', rev, missSince: null };
}

/** The Turkish label of a widget kind on a guest's card (its content never travels). */
export function kindLabel(kind: unknown): string {
  switch (kind) {
    case 'task': return 'Görev kartı';
    case 'insight': return 'Insight kartı';
    case 'knowledge': return 'Sayfa';
    case 'lab-card': return 'Lab kartı';
    case 'agent': return 'Ajan kartı';
    case 'board': return 'Board bağlantısı';
    case 'note': return 'Not';
    case 'todo': return 'Yapılacaklar';
    case 'html': return 'HTML kartı';
    case 'web': return 'Web kartı';
    case 'wiki': return 'Wiki kartı';
    default: return 'Kart';
  }
}

// ─── levels (wb-paylasim-yetki D6, G4 path c) ─────────────────────────────────────────────

/** A guest's level on the link, as the server says it on every `/__share/rev` and board answer. */
export type GuestAccess = 'view' | 'comment' | 'edit';

/** The level in an answer body, or null when it carries none (an older server, an edge page). */
export function accessOf(body: unknown): GuestAccess | null {
  const a = body && typeof body === 'object' ? (body as { access?: unknown }).access : null;
  return a === 'view' || a === 'comment' || a === 'edit' ? a : null;
}

/**
 * The level a poll answer moves the page to: `changed` when the server's level differs from the
 * one the page runs at (the page then replaces its whole scene with the server's, G4 path c).
 * No level in the answer changes nothing.
 */
export function onAccess(current: GuestAccess, answer: PollAnswer): { access: GuestAccess; changed: boolean } {
  if (answer.status !== 200) return { access: current, changed: false };
  const next = accessOf(answer.body);
  if (!next || next === current) return { access: current, changed: false };
  return { access: next, changed: true };
}

/** The chip in the guest's top bar for a level. */
export function accessChip(access: GuestAccess): string {
  switch (access) {
    case 'edit': return 'Düzenleyebilirsin';
    case 'comment': return 'Yorum yapabilirsin';
    default: return 'Yalnız görüntüleme';
  }
}

/**
 * The toast a level change shows (frame g-lowered): who changed it (the owner's first name from
 * the board answer, or none), what the guest may do now, and, when the page held unsaved drawing
 * that the change threw away, that it was not saved.
 */
export function accessToast(to: GuestAccess, owner: string | null, droppedUnsaved: boolean): { lead: string; rest: string } {
  const lead = owner ? `${owner} yetkini değiştirdi:` : 'Yetkin değişti:';
  const now = to === 'edit' ? 'artık düzenleyebilirsin.' : to === 'comment' ? 'artık yalnız yorum yapabilirsin.' : 'artık yalnız görüntüleyebilirsin.';
  return { lead, rest: droppedUnsaved ? `${now} Henüz kaydedilmemiş son çizimin kaydedilmedi.` : now };
}

/** What the page does with a save's answer (PUT /__share/board). */
export type SaveOutcome =
  | 'saved'       // 200: apply the answer (paths a and b)
  | 'name'        // 409 name_required: ask the name, then save again
  | 'level'       // 403 read_only / access_changed: the level moved, reload the whole scene (path c)
  | 'refused'     // 400 / 413: this scene cannot be saved; reload the whole scene (path c) and say so
  | 'closed'      // 410 / 401: the link closed (or the session ended with it)
  | 'retry';      // the network, 429, 503, an edge page: keep the edits, try again later

export function saveOutcome(status: number, body: unknown): SaveOutcome {
  const code = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
  if (status === 200) return 'saved';
  if (status === 410 || status === 401) return 'closed';
  if (status === 409 && code === 'name_required') return 'name';
  if (status === 403 && (code === 'read_only' || code === 'access_changed')) return 'level';
  if (status === 400 || status === 413) return 'refused';
  return 'retry';
}

/**
 * A comment write's answer (POST /__share/comments, 201 for a new one): as a save's otherwise,
 * except that a 404 from the server (`not_found`: the comment was deleted; `board_gone`) is a
 * refusal the guest is told about, never a retry.
 */
export function commentWriteOutcome(status: number, body: unknown): SaveOutcome {
  if (status === 201) return 'saved';
  const code = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
  if (status === 404 && (code === 'not_found' || code === 'board_gone')) return 'refused';
  return saveOutcome(status, body);
}

/** The server's cap on a guest comment or reply (guest-comments.ts GUEST_COMMENT_TEXT_MAX): the box stops there. */
export const GUEST_COMMENT_TEXT_MAX = 2000;

/** The comments file's rev a `/__share/rev` answer carries (Comment and Edit only), else null. */
export function commentsRevOf(answer: PollAnswer): string | null {
  if (answer.status !== 200) return null;
  const c = answer.body && typeof answer.body === 'object' ? (answer.body as { comments?: unknown }).comments : null;
  return typeof c === 'string' ? c : null;
}

/** The open threads' count for the top bar's comment button. */
export function openCount(comments: readonly { resolvedAt?: string }[]): number {
  return comments.filter((c) => !c.resolvedAt).length;
}

/** One initial letter for the guest's avatar (a grapheme, upper-cased the Turkish way). */
export function initialOf(name: string): string {
  const first = [...name.trim()][0] ?? '?';
  return first.toLocaleUpperCase('tr-TR');
}

// ─── the copy (tahta-uyku-kopya D16, D17) ──────────────────────────────────────────────────

/** The copy's alive poll: every 30 s, every 45 s while the tab is hidden. */
export const ALIVE_MS = 30_000;
export const ALIVE_HIDDEN_MS = 45_000;

/** `/c/<cid>/...`: the copy's id, or null on a live page. */
export function copyIdOf(pathname: string): string | null {
  const m = /^\/c\/([0-9a-f]{32})\//.exec(pathname);
  return m ? m[1] : null;
}

/** The token the copy door put in the fragment (`#t=<token>`), or null. */
export function tokenOfHash(hash: string): string | null {
  const m = /^#t=([A-Za-z0-9_-]{20,128})$/.exec(hash);
  return m ? m[1] : null;
}

/** What the copy page does with an alive answer: go live (the door again), close, or stay. */
export function onAlive(answer: PollAnswer, token: string | null): 'live' | 'closed' | 'stay' {
  if (answer.status === 401 || answer.status === 410) return 'closed';
  const live = answer.status === 200 && !!answer.body && typeof answer.body === 'object' && (answer.body as { live?: unknown }).live === true;
  return live && token ? 'live' : 'stay';
}

/** "HH:MM" of a ms time in local time ("" when unreadable). */
export function clockOf(ms: unknown): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The copy's top-bar chip: the long one on a desktop, the short one on a phone (frame 4). */
export function copyChip(savedAt: unknown, phone: boolean): string {
  const at = clockOf(savedAt);
  if (phone) return at ? `Son hâl ${at}` : 'Son hâl';
  return at ? `Mac çevrimdışı · son hâl ${at}` : 'Mac çevrimdışı · son hâl';
}

/** The line beside the chip: the page returns to live by itself only while it holds the token. */
export function copyNote(hasToken: boolean): string {
  return hasToken ? 'Mac uyanınca canlıya döner' : 'Mac uyanınca linki yeniden aç';
}

/** The D16 toast a live guest sees when the Mac goes away with their change unsaved. */
export const OFFLINE_LOST_TOAST = { lead: 'Mac çevrimdışı oldu;', rest: 'son değişikliğin kaydedilmedi.' };
