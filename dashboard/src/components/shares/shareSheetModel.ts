/**
 * The live-link sheet and pill as pure functions (tunel-paylasim, approved drawing rapor.html
 * sections 2 and 4). No React: the root vitest runs it as it is.
 */
import type { GuestRound, LiveShare, ShareAccess, ShareKind, ShareStage } from '../../lib/sharesApi';

/** Which of the sheet's four faces shows (drawing section 2: a, b, c, d). */
export type SheetPhase = 'form' | 'starting' | 'open' | 'broken';

/** The sheet's face for the target's current share (none, or one that is closing: the form again). */
export function sheetPhase(share: LiveShare | null): SheetPhase {
  if (!share || share.state === 'closing') return 'form';
  if (share.state === 'starting') return 'starting';
  if (share.state === 'open') return 'open';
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

/** The pill (drawing section 4): shown while any link is starting, open or broken; red when one broke. */
export function pillState(rows: readonly LiveShare[] | undefined): { count: number; bad: boolean } | null {
  const live = (rows ?? []).filter((s) => s.state !== 'closing');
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
  const names = (share.guests ?? []).filter((n) => typeof n === 'string' && n.trim() !== '');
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
