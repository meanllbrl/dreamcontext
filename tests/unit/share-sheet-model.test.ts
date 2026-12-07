// The live-link sheet and pill model (dashboard/src/components/shares/shareSheetModel.ts,
// tunel-paylasim rapor.html sections 2 and 4): which face shows, the stage count, the failure
// line, the password rule and suggestion, the age and the pill.
import { describe, it, expect } from 'vitest';
import {
  clock, clockMs, closedRounds, connectedNames, copyLine, copyWanted, dayOf, edgeErrorKey, edgeHost, errorKey, levelKey, levelOf, minutesOpen,
  linkNoticeKey, linkNoticeTestId, newLevel, openRound, passwordOk, pendingFor, pillState, sheetPhase, shareFor, shownLevels, stageStep, suggestPassword, EDGE_TOKEN_PAGE, PASSWORD_MIN,
} from '../../dashboard/src/components/shares/shareSheetModel.js';
import type { EdgeStatus, GuestRound, LiveShare } from '../../dashboard/src/lib/sharesApi.js';

const row = (patch: Partial<LiveShare>): LiveShare => ({
  id: 'a', kind: 'app', vault: 'northwind', slug: 'funnel', name: 'Funnel Masası', state: 'open', stage: null,
  people: 0, guests: [], access: 'view', password: false, ai: false, openedAt: '2026-11-22T10:00:00.000Z', ...patch,
});

describe('share sheet model', () => {
  it('the face follows the share: none or closing = form, starting, open, broken', () => {
    expect(sheetPhase(null)).toBe('form');
    expect(sheetPhase(row({ state: 'closing' }))).toBe('form');
    expect(sheetPhase(row({ state: 'starting', stage: 'tunnel' }))).toBe('starting');
    expect(sheetPhase(row({ state: 'open' }))).toBe('open');
    expect(sheetPhase(row({ state: 'broken', error: 'tunnel_exited' }))).toBe('broken');
  });

  it('shareFor finds this target only, never a closing one', () => {
    const rows = [row({ id: 'x', kind: 'board', slug: 'funnel' }), row({ id: 'y', vault: 'other' }), row({ id: 'z', state: 'closing' }), row({ id: 'w' })];
    expect(shareFor(rows, 'app', 'northwind', 'funnel')?.id).toBe('w');
    expect(shareFor(rows.slice(0, 3), 'app', 'northwind', 'funnel')).toBeNull();
    expect(shareFor(undefined, 'app', 'northwind', 'funnel')).toBeNull();
  });

  it('the stage reads as n/3; an unknown stage is the first', () => {
    expect(stageStep('download')).toBe(1);
    expect(stageStep('tunnel')).toBe(2);
    expect(stageStep('probe')).toBe(3);
    expect(stageStep(null)).toBe(1);
  });

  it('every failure code has a line; an unknown code the general one', () => {
    expect(errorKey('download_failed')).toBe('liveShare.error.download');
    expect(errorKey('tunnel_failed')).toBe('liveShare.error.tunnel');
    expect(errorKey('probe_failed')).toBe('liveShare.error.probe');
    expect(errorKey('tunnel_exited')).toBe('liveShare.error.exited');
    expect(errorKey('start_failed')).toBe('liveShare.error.other');
    expect(errorKey(undefined)).toBe('liveShare.error.other');
  });

  it('a password needs at least 10 characters (the server rule); the suggestion always passes', () => {
    expect(passwordOk('a'.repeat(PASSWORD_MIN - 1))).toBe(false);
    expect(passwordOk('a'.repeat(PASSWORD_MIN))).toBe(true);
    for (const r of [0, 0.5, 0.999999]) {
      const pw = suggestPassword(() => r);
      expect(passwordOk(pw)).toBe(true);
      expect(pw).toMatch(/^[a-z]+(-[a-z]+){2,}$/);
    }
    // The shortest words still make a valid password.
    const seq = [0.9, 0.9, 0.9, 0.9];
    expect(passwordOk(suggestPassword(() => seq.shift() ?? 0.9))).toBe(true);
  });

  it('minutes open: whole minutes, never negative, unreadable = 0', () => {
    const at = Date.parse('2026-11-22T10:00:00.000Z');
    expect(minutesOpen('2026-11-22T10:00:00.000Z', at + 12 * 60_000 + 59_000)).toBe(12);
    expect(minutesOpen('2026-11-22T10:00:00.000Z', at - 5_000)).toBe(0);
    expect(minutesOpen('nope', at)).toBe(0);
  });

  it('the pill: hidden with no link, counts starting, open and broken, red when one broke', () => {
    expect(pillState([])).toBeNull();
    expect(pillState(undefined)).toBeNull();
    expect(pillState([row({ state: 'closing' })])).toBeNull();
    expect(pillState([row({}), row({ id: 'b', state: 'starting' })])).toEqual({ count: 2, bad: false });
    expect(pillState([row({}), row({ id: 'b', state: 'broken' })])).toEqual({ count: 2, bad: true });
  });
});

// wb-paylasim-yetki W1 (frames s1, s2, o-menu): the board link's level, the connected guests'
// names with the guest label, and which guest round the sheet and the board's top row offer.
describe('board link levels and guest rounds', () => {
  const r = (patch: Partial<GuestRound>): GuestRound => ({
    share: 'a', round: 1, names: ['Ayşe'], count: 3, at: '2026-11-25T11:20:00.000Z', undone: false, open: true, ...patch,
  });

  it('the sheet offers View, Comment and Edit (W2), View first', () => {
    expect(shownLevels()).toEqual(['view', 'comment', 'edit']);
    expect(shownLevels('board')).toEqual(['view', 'comment', 'edit']);
  });

  it('an app sheet offers Kullanabilir (a new link\'s level) then Yalnız görüntüleme, in the app\'s own words (app-link-salt-okur)', () => {
    expect(shownLevels('app')).toEqual(['edit', 'view']);
    expect(newLevel('app')).toBe('edit');
    expect(newLevel('board')).toBe('view');
    expect(levelKey('app', 'view', 'name')).toBe('liveShare.app.level.view');
    expect(levelKey('app', 'edit', 'hint')).toBe('liveShare.app.level.hint.edit');
    expect(levelKey('board', 'comment', 'name')).toBe('liveShare.level.comment');
    expect(levelKey('board', 'edit', 'hint')).toBe('liveShare.level.hint.edit');
  });

  it('the level reads the row; none or unknown is View (an older server, a broken row)', () => {
    expect(levelOf(null)).toBe('view');
    expect(levelOf(row({ access: 'edit' }))).toBe('edit');
    expect(levelOf(row({ access: 'comment' }))).toBe('comment');
    expect(levelOf({ access: 'admin' as never })).toBe('view');
    expect(levelOf({} as never)).toBe('view');
  });

  it('connected names: each with the guest label, unnamed sessions as +N, none = empty', () => {
    const label = (n: string) => `${n} (guest)`;
    expect(connectedNames({ people: 2, guests: ['Ayşe', 'Can'] }, label)).toBe('Ayşe (guest), Can (guest)');
    expect(connectedNames({ people: 3, guests: ['Ayşe'] }, label)).toBe('Ayşe (guest), +2');
    expect(connectedNames({ people: 0, guests: [] }, label)).toBe('');
    expect(connectedNames({ people: 1, guests: undefined as never }, label)).toBe('+1');
    expect(connectedNames({ people: 1, guests: ['  '] }, label)).toBe('+1');
  });

  it('the open link offers its newest round not undone with changes; another link\'s or an undone one never', () => {
    expect(openRound(undefined, 'a')).toBeNull();
    expect(openRound([r({ undone: true }), r({ share: 'b', round: 4 }), r({ round: 2, count: 0 })], 'a')).toBeNull();
    expect(openRound([r({ round: 1, undone: true }), r({ round: 2, count: 14 })], 'a')).toMatchObject({ round: 2, count: 14 });
  });

  it('the top row offers closed links\' rounds not undone, newest first; open, undone and empty ones never', () => {
    const out = closedRounds([
      r({ open: false, round: 1, at: '2026-11-24T09:00:00.000Z' }),
      r({ open: false, round: 2, at: '2026-11-25T09:00:00.000Z' }),
      r({ open: true, round: 3 }),
      r({ open: false, round: 4, undone: true }),
      r({ open: false, round: 5, count: 0 }),
    ]);
    expect(out.map((x) => x.round)).toEqual([2, 1]);
    expect(closedRounds(undefined)).toEqual([]);
  });

  it('clock and day are local; an unreadable time is quiet', () => {
    const at = new Date(2026, 10, 25, 14, 5).toISOString();
    expect(clock(at)).toBe('14:05');
    expect(clock('nope')).toBe('');
    const now = new Date(2026, 10, 25, 18, 0).getTime();
    expect(dayOf(at, now)).toBe('today');
    expect(dayOf(new Date(2026, 10, 24, 23, 59).toISOString(), now)).toBe('yesterday');
    expect(dayOf(new Date(2026, 10, 23, 12, 0).toISOString(), now)).toBe('earlier');
    expect(dayOf('nope', now)).toBe('earlier');
  });
});

const edge = (patch: Partial<EdgeStatus>): EdgeStatus => ({
  connected: true, protected: true, usage: { writes: 0, day: '2026-11-27' }, pendingRevokes: [], ...patch,
});

describe('share sheet model: the Cloudflare copy', () => {
  it('the copy is asked for only when connected, switched on and the daily limit not spent', () => {
    expect(copyWanted(edge({}), true)).toBe(true);
    expect(copyWanted(edge({}), false)).toBe(false);
    expect(copyWanted(edge({ connected: false }), true)).toBe(false);
    expect(copyWanted(undefined, true)).toBe(false);
    expect(copyWanted(edge({ lastError: 'edge_exhausted' }), true)).toBe(false);
    expect(copyWanted(edge({ lastError: 'cloudflare_unreachable' }), true)).toBe(true);
  });

  it('every connect refusal has its own line; an unknown one reads as unreachable', () => {
    expect(edgeErrorKey('token_format')).toBe('liveShare.edge.err.format');
    expect(edgeErrorKey('token_scope')).toBe('liveShare.edge.err.scope');
    expect(edgeErrorKey('token_multi_account')).toBe('liveShare.edge.err.multi');
    expect(edgeErrorKey('foreign_worker')).toBe('liveShare.edge.err.foreign');
    expect(edgeErrorKey('not_protected')).toBe('liveShare.edge.err.protect');
    expect(edgeErrorKey('open_copies')).toBe('liveShare.edge.err.openCopies');
    expect(edgeErrorKey('cloudflare_unreachable')).toBe('liveShare.edge.err.unreachable');
    expect(edgeErrorKey(undefined)).toBe('liveShare.edge.err.unreachable');
    expect(edgeErrorKey('')).toBe('liveShare.edge.err.unreachable');
    // A refusal with no line of its own (a stale owner key) shows the request's message, never "unreachable".
    expect(edgeErrorKey('owner_page_only')).toBeNull();
    expect(edgeErrorKey('body_too_large')).toBeNull();
  });

  it('the address shows without its scheme; the token page names the three permissions', () => {
    expect(edgeHost('https://dreamcontext-share.dc-ab12cd.workers.dev/')).toBe('dreamcontext-share.dc-ab12cd.workers.dev');
    expect(edgeHost(undefined)).toBe('');
    const perms = JSON.parse(new URL(EDGE_TOKEN_PAGE).searchParams.get('permissionGroupKeys')!);
    expect(perms.map((p: { key: string }) => p.key).sort()).toEqual(['account_settings', 'workers_kv_storage', 'workers_scripts']);
  });

  it('the copy line: none when off, pushing before the first save, the time after, failures marked', () => {
    const at = new Date(2026, 10, 27, 14, 2).getTime();
    expect(clockMs(at)).toBe('14:02');
    expect(clockMs(undefined)).toBe('');
    expect(copyLine(undefined)).toBeNull();
    expect(copyLine({ on: false, state: 'off' })).toBeNull();
    expect(copyLine({ on: true, state: 'starting' })).toEqual({ key: 'liveShare.copy.pushing', time: '', bad: false });
    expect(copyLine({ on: true, state: 'ok' })).toEqual({ key: 'liveShare.copy.pushing', time: '', bad: false });
    expect(copyLine({ on: true, state: 'ok', savedAt: at })).toEqual({ key: 'liveShare.copy.ok', time: '14:02', bad: false });
    expect(copyLine({ on: true, state: 'budget', savedAt: at })).toEqual({ key: 'liveShare.copy.budget', time: '14:02', bad: false });
    expect(copyLine({ on: true, state: 'error', savedAt: at })).toEqual({ key: 'liveShare.copy.error', time: '14:02', bad: true });
    expect(copyLine({ on: true, state: 'error' })).toEqual({ key: 'liveShare.copy.errorNone', time: '', bad: true });
    expect(copyLine({ on: true, state: 'fallback', error: 'edge_exhausted' })!.key).toBe('liveShare.copy.fallbackLimit');
    expect(copyLine({ on: true, state: 'fallback', error: 'budget' })).toEqual({ key: 'liveShare.copy.fallback', time: '', bad: true });
  });

  it('the pending-revoke line lists only this board', () => {
    const s = edge({ pendingRevokes: [{ board: 'plan', since: 1 }, { board: 'other', since: 2 }] });
    expect(pendingFor(s, 'plan')).toEqual([{ board: 'plan', since: 1 }]);
    expect(pendingFor(s, 'none')).toEqual([]);
    expect(pendingFor(undefined, 'plan')).toEqual([]);
  });
});

describe('the one notice line under an App link (r2 screen-tells-the-truth)', () => {
  it('only a fixed link says "trying again"; a quick link opened while the pool is full says it is for this opening', () => {
    expect(linkNoticeKey({ kind: 'app', fixed: true, reason: 'edge_full' })).toBe('liveShare.fixed.poolFull');
    expect(linkNoticeKey({ kind: 'app', fixed: false, reason: 'edge_full' })).toBe('liveShare.fixed.quickPoolFull');
    expect(linkNoticeKey({ kind: 'app', fixed: false, reason: 'no_fixed_address' })).toBe('liveShare.fixed.quickReason');
    expect(linkNoticeKey({ kind: 'app', fixed: true, reason: 'edge_unreachable' })).toBe('liveShare.fixed.edgeRetrying');
    // 7 Dec: the live edge has no App hosts yet; a handed-out link says so, a new one opened quick too.
    expect(linkNoticeKey({ kind: 'app', fixed: true, reason: 'edge_outdated' })).toBe('liveShare.fixed.edgeOutdated');
    expect(linkNoticeKey({ kind: 'app', fixed: false, reason: 'edge_outdated' })).toBe('liveShare.fixed.quickEdgeOutdated');
    expect(linkNoticeKey({ kind: 'app', fixed: true })).toBeNull();
    expect(linkNoticeKey({ kind: 'board', fixed: false, reason: 'edge_full' } as never)).toBeNull();
  });

  it('each notice has its own test id', () => {
    const keys = ['liveShare.fixed.poolFull', 'liveShare.fixed.quickPoolFull', 'liveShare.fixed.quickReason', 'liveShare.fixed.edgeRetrying', 'liveShare.fixed.edgeOutdated', 'liveShare.fixed.quickEdgeOutdated'];
    expect(new Set(keys.map(linkNoticeTestId)).size).toBe(keys.length);
    expect(linkNoticeTestId('liveShare.fixed.quickReason')).toBe('live-share-notice-quickReason');
  });
});

describe('every quick reason has its own true line (r3 screen-tells-the-truth)', async () => {
  const { QUICK_REASONS } = await import('../../src/server/shares/registry.js');
  const { QUICK_REASON_NOTICE } = await import('../../dashboard/src/components/shares/shareSheetModel.js');
  const { formatShareRow } = await import('../../src/cli/commands/shares.js');
  const { readFileSync } = await import('node:fs');
  const i18n = readFileSync(new URL('../../dashboard/src/context/I18nContext.tsx', import.meta.url), 'utf-8');

  it('the sheet table covers exactly the server\'s quick reasons, each with its own key in EN and TR', () => {
    expect(Object.keys(QUICK_REASON_NOTICE).sort()).toEqual([...QUICK_REASONS].sort());
    expect(new Set(Object.values(QUICK_REASON_NOTICE)).size).toBe(QUICK_REASONS.length);
    for (const key of Object.values(QUICK_REASON_NOTICE)) expect(i18n.split(`'${key}':`).length - 1, key).toBe(2);
  });

  it('a quick App link names its own cause; the 10-App cap is never "no permanent address"', () => {
    for (const reason of QUICK_REASONS) expect(linkNoticeKey({ kind: 'app', fixed: false, reason })).toBe(QUICK_REASON_NOTICE[reason]);
    expect(linkNoticeKey({ kind: 'app', fixed: false, reason: 'host_cap' })).toBe('liveShare.fixed.quickHostCap');
    expect(linkNoticeKey({ kind: 'app', fixed: false, reason: 'toString' })).toBe('liveShare.fixed.quickReason');
    expect(linkNoticeKey({ kind: 'app', fixed: false, reason: 'something_new' })).toBe('liveShare.fixed.quickReason');
  });

  it('the CLI row names every quick reason as a quick link, never "retrying"', () => {
    for (const reason of QUICK_REASONS) {
      const line = formatShareRow({ id: 'a1', kind: 'app', name: 'N', vault: 'v', slug: 's', state: 'open', people: 0, fixed: false, reason } as never);
      expect(line, reason).toContain('quick link');
      expect(line, reason).not.toContain('retrying');
    }
  });
});
