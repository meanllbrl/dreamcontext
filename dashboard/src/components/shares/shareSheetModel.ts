/**
 * The live-link sheet and pill as pure functions (tunel-paylasim, approved drawing rapor.html
 * sections 2 and 4). No React: the root vitest runs it as it is.
 */
import type { EdgeStatus, GuestRound, LiveShare, ShareAccess, ShareCopy, ShareDevice, ShareKind, ShareStage } from '../../lib/sharesApi';

/**
 * Which of the sheet's faces shows (drawing section 2: a, b, c, d; app-sabit-pwa drawing B: a
 * fixed App link the owner closed, kept with its link and its people).
 */
export type SheetPhase = 'form' | 'starting' | 'open' | 'broken' | 'closed';

/** The sheet's face for the target's current share (none, or one that is closing: the form again). */
export function sheetPhase(share: LiveShare | null): SheetPhase {
  if (!share || share.state === 'closing') return 'form';
  if (share.state === 'starting') return 'starting';
  if (share.state === 'open') return 'open';
  if (share.state === 'closed') return 'closed';
  return 'broken';
}

/** The share of this target, if one is live or broken (D9: one per app, one per board). */
export function shareFor(rows: readonly LiveShare[] | undefined, kind: ShareKind, vault: string, slug: string): LiveShare | null {
  return rows?.find((s) => s.kind === kind && s.vault === vault && s.slug === slug && s.state !== 'closing') ?? null;
}

const STAGES: readonly ShareStage[] = ['download', 'tunnel', 'probe'];

/** `{n}` of the "(n/3)" in the starting line; an unknown stage reads as the first. */
export function stageStep(stage: ShareStage | null): number {
  const i = stage ? STAGES.indexOf(stage) : -1;
  return i < 0 ? 1 : i + 1;
}

/** The i18n key of a start failure; an unknown code gets the general line. */
export function errorKey(code: string | undefined): string {
  switch (code) {
    case 'download_failed': return 'liveShare.error.download';
    case 'tunnel_failed': return 'liveShare.error.tunnel';
    case 'probe_failed': return 'liveShare.error.probe';
    case 'tunnel_exited': return 'liveShare.error.exited';
    default: return 'liveShare.error.other';
  }
}

export const PASSWORD_MIN = 10;

/** A password the server takes: empty (none) is handled by the switch, so here at least 10. */
export function passwordOk(pw: string): boolean {
  return pw.length >= PASSWORD_MIN && pw.length <= 200;
}

const WORDS = [
  'kavun', 'deniz', 'fener', 'nehir', 'bulut', 'kumsal', 'orman', 'lamba', 'yaprak', 'kartal',
  'pusula', 'tepe', 'meltem', 'limon', 'liman', 'mercan', 'kestane', 'defne', 'vadi', 'kaya',
  'papatya', 'zeytin', 'ceviz', 'sahil', 'armut', 'ayva', 'dalga', 'ada', 'patika', 'incir',
];

/** Three words joined by `-` (drawing: "kavun-deniz-fener"); `rand` returns [0, 1). Words with no
 *  Turkish-only letter, so any keyboard types them and none reads misspelled. */
export function suggestPassword(rand: () => number = Math.random): string {
  const pick = () => WORDS[Math.min(WORDS.length - 1, Math.floor(rand() * WORDS.length))];
  let out = `${pick()}-${pick()}-${pick()}`;
  while (out.length < PASSWORD_MIN) out += `-${pick()}`;
  return out;
}

/** Whole minutes since `openedAt` (never negative; an unreadable date is 0). */
export function minutesOpen(openedAt: string, now: number): number {
  const t = Date.parse(openedAt);
  return Number.isNaN(t) ? 0 : Math.max(0, Math.floor((now - t) / 60_000));
}

/** The pill (drawing section 4): shown while any link is starting, open or broken; red when one broke. A closed fixed link is not live. */
export function pillState(rows: readonly LiveShare[] | undefined): { count: number; bad: boolean } | null {
  const live = (rows ?? []).filter((s) => s.state !== 'closing' && s.state !== 'closed');
  if (!live.length) return null;
  return { count: live.length, bad: live.some((s) => s.state === 'broken') };
}

// ─── Board link levels (wb-paylasim-yetki, frames s1, s2, o-menu) ───────────

/**
 * The levels the sheet offers, in order. A board (frames s1, s2): View, Comment (W2), Edit. An app
 * (app-link-salt-okur): Kullanabilir (`edit`, the default, first), Yalnız görüntüleme (`view`).
 */
export function shownLevels(kind: ShareKind = 'board'): ShareAccess[] {
  return kind === 'app' ? ['edit', 'view'] : ['view', 'comment', 'edit'];
}

/** The i18n key of a level's name and its one line: the app's own words for its two levels. */
export function levelKey(kind: ShareKind, l: ShareAccess, what: 'name' | 'hint'): string {
  const base = kind === 'app' ? 'liveShare.app.level' : 'liveShare.level';
  return what === 'name' ? `${base}.${l}` : `${base}.hint.${l}`;
}

/**
 * The level a NEW link's form starts at: a board at View; an app at Kullanabilir (`edit`), since a
 * guest using the app, saves included, is what an app link is for (owner, 2026-11-26); the owner
 * picks Yalnız görüntüleme when he wants it.
 */
export function newLevel(kind: ShareKind): ShareAccess {
  return kind === 'app' ? 'edit' : 'view';
}

/** A share's level as the sheet reads it (an older server's row has none: view). */
export function levelOf(share: { access?: ShareAccess } | null | undefined): ShareAccess {
  const a = share?.access;
  return a === 'comment' || a === 'edit' ? a : 'view';
}

/** Connected guests as plain text, each with the guest label; unnamed sessions as "+N". */
export function connectedNames(share: Pick<LiveShare, 'people' | 'guests'>, label: (name: string) => string): string {
  const names = (share.guests ?? []).filter((n): n is string => typeof n === 'string' && n.trim() !== '');
  const extra = Math.max(0, share.people - names.length);
  return [...names.map(label), ...(extra > 0 ? [`+${extra}`] : [])].join(', ');
}

/** The open link's round still to undo (the newest not undone, with changes), or null. */
export function openRound(rounds: readonly GuestRound[] | undefined, shareId: string): GuestRound | null {
  const mine = (rounds ?? []).filter((r) => r.share === shareId && !r.undone && r.count > 0);
  return mine.reduce<GuestRound | null>((best, r) => (!best || r.round > best.round ? r : best), null);
}

/** The board's top row: rounds of links already closed that are not undone, newest first. */
export function closedRounds(rounds: readonly GuestRound[] | undefined): GuestRound[] {
  return (rounds ?? []).filter((r) => !r.open && !r.undone && r.count > 0).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** "HH:MM" of an ISO time in local time ("" when unreadable). */
export function clock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ─── The copy while the Mac sleeps (tahta-uyku-kopya, approved drawing frames 1-3) ──────────

/**
 * Cloudflare's token page with the permissions already chosen (D10, C1-PERMS): Workers scripts
 * and KV storage to edit, account settings to read (the account's name and workers.dev name).
 * W1-L1 pins the set on a real account.
 */
export const EDGE_TOKEN_PAGE = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(JSON.stringify([
  { key: 'workers_scripts', type: 'edit' },
  { key: 'workers_kv_storage', type: 'edit' },
  { key: 'account_settings', type: 'read' },
]))}&name=dreamcontext-share`;

/**
 * The i18n key of a connect or disconnect refusal (C1-WIRE). Only a real `cloudflare_unreachable`
 * or no code at all (the request never got an answer) reads as unreachable; any other code (the
 * server's `owner_page_only`, a body too large) has no line of its own: null, and the sheet shows
 * the request's own message instead (`ownerPost`'s reopen line, review r1).
 */
export function edgeErrorKey(code: string | undefined): string | null {
  switch (code) {
    case 'token_format': return 'liveShare.edge.err.format';
    case 'token_scope': return 'liveShare.edge.err.scope';
    case 'token_multi_account': return 'liveShare.edge.err.multi';
    case 'foreign_worker': return 'liveShare.edge.err.foreign';
    case 'not_protected': return 'liveShare.edge.err.protect';
    case 'open_copies': return 'liveShare.edge.err.openCopies';
    case 'cloudflare_unreachable': case '': case undefined: return 'liveShare.edge.err.unreachable';
    default: return null;
  }
}

/** The connection's address without its scheme, as the sheet shows it. */
export function edgeHost(address: string | undefined): string {
  return (address ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

/** "HH:MM" of a ms time in local time ("" when there is none). */
export function clockMs(ms: number | undefined): string {
  return typeof ms === 'number' && Number.isFinite(ms) ? clock(new Date(ms).toISOString()) : '';
}

/** The copy will be asked for on this open: connected, the switch on, and the daily limit not spent (D23). */
export function copyWanted(status: EdgeStatus | undefined, on: boolean): boolean {
  return !!status?.connected && on && status.lastError !== 'edge_exhausted';
}

/** The open link's copy line (frame 3): its i18n key, its time, and whether it is a failure. */
export function copyLine(copy: ShareCopy | undefined): { key: string; time: string; bad: boolean } | null {
  if (!copy || !copy.on) return null;
  const time = clockMs(copy.savedAt);
  switch (copy.state) {
    case 'ok': return { key: time ? 'liveShare.copy.ok' : 'liveShare.copy.pushing', time, bad: false };
    case 'budget': return { key: 'liveShare.copy.budget', time, bad: false };
    case 'error': return { key: time ? 'liveShare.copy.error' : 'liveShare.copy.errorNone', time, bad: true };
    case 'fallback': return { key: copy.error === 'edge_exhausted' ? 'liveShare.copy.fallbackLimit' : 'liveShare.copy.fallback', time, bad: true };
    default: return { key: 'liveShare.copy.pushing', time, bad: false };
  }
}

/** The closed links whose copy is not deleted yet (the pending-revoke line), for this board. */
export function pendingFor(status: EdgeStatus | undefined, board: string): Array<{ board: string; since: number }> {
  return (status?.pendingRevokes ?? []).filter((p) => p.board === board);
}

/** Which day an ISO time fell on, from `now` (local days). */
export function dayOf(iso: string, now: number): 'today' | 'yesterday' | 'earlier' {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'earlier';
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const t = d.getTime();
  if (t >= start.getTime()) return 'today';
  if (t >= start.getTime() - 86_400_000) return 'yesterday';
  return 'earlier';
}

// ─── A fixed App link (app-sabit-pwa, approved drawing panels A and B) ──────────

/** The link is the App's permanent address (D1): the sheet shows the Kalıcı chip. */
export function isFixed(share: Pick<LiveShare, 'fixed'> | null | undefined): boolean {
  return share?.fixed === true;
}

/**
 * An App link that fell back to today's quick link (D13) says so in one line under the link. Only
 * an explicit `fixed: false` on an App row: a board link is always quick and says nothing new.
 */
export function quickReasonShown(share: Pick<LiveShare, 'kind' | 'fixed'> | null | undefined): boolean {
  return share?.kind === 'app' && share.fixed === false;
}

/** A fixed link whose address is coming back after a failure (D13): one line, retried by itself. */
export function edgeRetrying(share: Pick<LiveShare, 'fixed' | 'reason'> | null | undefined): boolean {
  return share?.fixed === true && share.reason === 'edge_unreachable';
}

/**
 * dreamcontext.app's App pool refused this App's host (D11). Only a FIXED link is retried by the
 * keeper and keeps its address; a quick App link opened while the pool is full stays quick for
 * this opening, so it gets its own line (`quickPoolFull`), never "trying again".
 */
export function poolFull(share: Pick<LiveShare, 'kind' | 'fixed' | 'reason'> | null | undefined): boolean {
  return share?.kind === 'app' && share.fixed === true && share.reason === 'edge_full';
}

/**
 * Every reason the server gives a QUICK App link (registry QuickReason) has its own line: the
 * sheet names the real cause, and each line says the link is for this opening only. An unknown
 * reason (an older or newer server) falls back to the general line.
 */
export const QUICK_REASON_NOTICE: Readonly<Record<string, string>> = Object.freeze({
  no_fixed_address: 'liveShare.fixed.quickReason',
  host_cap: 'liveShare.fixed.quickHostCap',
  edge_full: 'liveShare.fixed.quickPoolFull',
  edge_outdated: 'liveShare.fixed.quickEdgeOutdated',
});

/** The one notice line under an App link (D11, D13), as an i18n key, or null for none. */
export function linkNoticeKey(share: Pick<LiveShare, 'kind' | 'fixed' | 'reason'> | null | undefined): string | null {
  if (poolFull(share)) return 'liveShare.fixed.poolFull';
  if (quickReasonShown(share)) {
    const reason = share?.reason ?? '';
    return Object.prototype.hasOwnProperty.call(QUICK_REASON_NOTICE, reason) ? QUICK_REASON_NOTICE[reason] : 'liveShare.fixed.quickReason';
  }
  if (edgeRetrying(share)) return 'liveShare.fixed.edgeRetrying';
  if (share?.fixed === true && share.reason === 'edge_outdated') return 'liveShare.fixed.edgeOutdated';
  return null;
}

/** The notice line's test id, taken from its key so two notices are never confused. */
export function linkNoticeTestId(key: string): string {
  return `live-share-notice-${key.slice(key.lastIndexOf('.') + 1)}`;
}

/**
 * The password row of the open sheet (D7): none, the plain password (or its field while the
 * reveal is on its way), or "Şifre ayarlı · Değiştir" once a restart dropped it from memory.
 */
export function passwordFace(share: Pick<LiveShare, 'password' | 'passwordShown'>, revealed: string | undefined): 'none' | 'shown' | 'set' {
  if (!share.password) return 'none';
  if (revealed) return 'shown';
  return share.passwordShown === false ? 'set' : 'shown';
}

/**
 * D12: the owner's own phone uses the App the way a Kullanabilir guest does, so a fixed link at
 * Yalnız görüntüleme, or with the AI features off on an App that has an agent, narrows his phone
 * too; the sheet says so under the level picker.
 */
export function phoneNarrowed(share: Pick<LiveShare, 'fixed' | 'ai'>, level: ShareAccess, hasAgent: boolean): boolean {
  return share.fixed === true && (level === 'view' || (hasAgent && !share.ai));
}

function isDevice(g: unknown): g is ShareDevice {
  const d = g as Partial<ShareDevice> | null;
  return !!d && typeof d === 'object' && typeof d.chain === 'string' && d.chain !== '' && typeof d.label === 'string' && typeof d.lastSeen === 'string';
}

/** The devices that hold a fixed link (C7), the last seen first; a board's plain names are not devices. */
export function shareDevices(share: Pick<LiveShare, 'guests'> | null | undefined): ShareDevice[] {
  const seen = (d: ShareDevice) => { const t = Date.parse(d.lastSeen); return Number.isNaN(t) ? 0 : t; };
  return (share?.guests ?? []).filter(isDevice).sort((a, b) => seen(b) - seen(a));
}

/** A device seen this recently counts as on it now (the green dot, "şu an"). */
export const DEVICE_NOW_MS = 2 * 60_000;

/** When a device was last on the link, as the list says it: now, today HH:MM, yesterday HH:MM, or a date. */
export function deviceSeen(lastSeen: string, now: number): { when: 'now' | 'today' | 'yesterday' | 'earlier'; time: string } {
  const t = Date.parse(lastSeen);
  if (!Number.isNaN(t) && now - t < DEVICE_NOW_MS) return { when: 'now', time: '' };
  return { when: dayOf(lastSeen, now), time: clock(lastSeen) };
}
