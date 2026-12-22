/**
 * The Team window's rules (plan ai-team-alt-ekranlar, Decisions 3-13, C4, C10), pure: the list's
 * groups and Turkish search, the member page's sections, where an open request lands, the edit
 * gate and the leave guard, the section patch, the delete dialog's lines, the selection after a
 * delete, the closer, Esc ownership and the new-member draft.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { slotRowFromSlot, slotFromRow, withCadence, newSlotRow, rowsWords } from '../../dashboard/src/lib/agentDraft.js';
import {
  windowGroups, filterGroups, pageSections, landTeamRequest, landingSlug, rowLine, teamListFits, lastTeamKey, TEAM_LIST_W,
  TEAM_LIST_COMPACT_W, TEAM_LIST_MAX, TEAM_LIST_MIN, teamListDragWidth, teamListLayout, teamListStep, teamListWidthOf, teammateCount, withoutTeammates, type WindowGroups,
  startStep, unsavedSlug, draftDirty,
  sectionFields, changedSince, keptUnwritable, deleteLines, nextAfterDelete, intentCloses, placeKey, escBelongsToLayer, agoWords,
  hasModalOpen, newMemberScope, keptDraftText,
  type WindowMember, type DeletePlan,
} from '../../dashboard/src/components/aiteam/teamWindowModel.js';
import { setTeamListInset, teamListInset } from '../../dashboard/src/components/aiteam/teamListInset.js';
import { memberIntent } from '../../dashboard/src/lib/drawerIntents.js';
import { readManageMembersDetail, readOpenAgentsDetail } from '../../dashboard/src/lib/openAgents.js';
import { newSeed, newPrompt } from '../../dashboard/src/components/aiteam/NewMemberPage.js';
import type { DraftEntry } from '../../dashboard/src/components/aiteam/teamDrafts.js';
import { postOfFields, routineFields, routineChanged } from '../../dashboard/src/components/aiteam/member/RoutinesSection.js';
import type { EkipMember, TeamRow } from '../../dashboard/src/components/aiteam/teamModel.js';
import type { DrawerIntent } from '../../dashboard/src/lib/drawerIntents.js';

const row = (slug: string, o: Partial<TeamRow> = {}): TeamRow => ({ slug, title: slug.toUpperCase(), role: '', hasPhoto: false, global: false, readOnly: false, ...o } as TeamRow);
const ekip = (slug: string): EkipMember => ({
  slug, title: slug.toUpperCase(), hasPhoto: false, global: false, enabled: true, ownerWorking: 0, asking: false, approval: false,
  unread: 0, superOnly: false, lastAt: 0, question: null,
});
const wm = (slug: string, o: Partial<WindowMember> = {}): WindowMember => ({ slug, title: slug, role: '', hasPhoto: false, global: false, readOnly: false, ekip: null, line: '', at: null, ...o });
const entry = (o: Partial<DraftEntry> = {}): DraftEntry => ({ target: { slug: 'ada', section: 'instructions' }, draft: { prompt: 'new' }, original: { prompt: 'old' }, at: 1, ...o });
/** Keys come back as the key itself with its fills, so the lines are checked by shape. */
const t = (k: string) => k;

describe('the list: two groups in the drawer\'s order, searched in Turkish case', () => {
  it('project members first in buildEkip\'s order, a member the summary lacks follows, globals in their group', () => {
    const g = windowGroups([ekip('b'), ekip('a')], [row('a'), row('b'), row('fresh'), row('glob', { global: true })]);
    expect(g.project.map((m) => m.slug)).toEqual(['b', 'a', 'fresh']);
    expect(g.global.map((m) => m.slug)).toEqual(['glob']);
    expect(g.project[0].ekip?.slug).toBe('b');
    expect(g.project[2].ekip).toBeNull();
    // A summary member with no roster row (deleted meanwhile) is not drawn.
    expect(windowGroups([ekip('gone')], [row('a')]).project.map((m) => m.slug)).toEqual(['a']);
    expect(windowGroups(null, []).project).toEqual([]);
  });
  it('İ and ı fold in both groups', () => {
    const g = windowGroups(null, [row('icerik', { title: 'İçerik Yazarı' }), row('isik', { title: 'Işık', global: true }), row('ua', { title: 'UA' })]);
    const f = filterGroups(g, 'içerik');
    expect(f.project.map((m) => m.slug)).toEqual(['icerik']);
    expect(f.global).toEqual([]);
    expect(filterGroups(g, 'ışık').global.map((m) => m.slug)).toEqual(['isik']);
    expect(filterGroups(g, ' ').project).toHaveLength(2);
    // The English UI too: a Turkish capital İ typed into the search still finds the name.
    const en = windowGroups(null, [row('philip', { title: 'Philip Ads' }), row('icerik', { title: 'İçerik Yazarı' })]);
    expect(filterGroups(en, 'PHİL', 'en').project.map((m) => m.slug)).toEqual(['philip']);
    expect(filterGroups(en, 'PHIL', 'tr').project.map((m) => m.slug)).toEqual(['philip']);
    expect(filterGroups(en, 'içerik', 'en').project.map((m) => m.slug)).toEqual(['icerik']);
  });
});

describe('the member page\'s sections (Decision 4)', () => {
  it('approval only when something waits; global has no place; read-only has no approval, place, Telegram or delete', () => {
    expect(pageSections({ pending: 0, global: false, readOnly: false })).toEqual(
      ['instructions', 'soul', 'model', 'routines', 'learned', 'place', 'telegram', 'permissions', 'learning', 'files', 'delete']);
    expect(pageSections({ pending: 1, global: false, readOnly: false })[0]).toBe('approval');
    expect(pageSections({ pending: 0, global: true, readOnly: false })).not.toContain('place');
    const ro = pageSections({ pending: 2, global: false, readOnly: true });
    for (const s of ['approval', 'place', 'telegram', 'delete'] as const) expect(ro).not.toContain(s);
    expect(ro).toContain('instructions');
  });
});

describe('where a Team request lands (plan ekip-penceresi-v2, C2 landing table)', () => {
  const members = [wm('ada'), wm('ro', { readOnly: true }), wm('glob', { global: true })];
  it('a bare open lands on the stage of Decision 8\'s member, else the empty state', () => {
    expect(landTeamRequest({}, members, null)).toEqual({ slot: { kind: 'stage', slug: 'ada' }, edit: null });
    expect(landTeamRequest({}, members, 'glob')).toEqual({ slot: { kind: 'stage', slug: 'glob' }, edit: null });
    expect(landTeamRequest({}, [], null)).toEqual({ slot: { kind: 'empty' }, edit: null });
  });
  it('a member page request is that member\'s stage', () => {
    expect(landTeamRequest({ slug: 'ada' }, members, 'glob')).toEqual({ slot: { kind: 'stage', slug: 'ada' }, edit: null });
  });
  it('an editing section opens the panel on Profile, scrolls it in and starts that edit', () => {
    expect(landTeamRequest({ slug: 'ada', section: 'instructions' }, members, null)).toEqual({
      slot: { kind: 'stage', slug: 'ada' }, panel: { tab: 'profile', section: 'instructions' }, edit: { slug: 'ada', section: 'instructions' },
    });
    expect(landTeamRequest({ slug: 'ada', section: 'model' }, members, null)?.edit).toEqual({ slug: 'ada', section: 'model' });
    expect(landTeamRequest({ slug: 'ada', section: 'model' }, members, null)?.panel).toEqual({ tab: 'profile', section: 'model' });
  });
  it('a routine (or a new one) opens Routines with that row in edit; Routines alone only opens the tab', () => {
    expect(landTeamRequest({ slug: 'ada', section: 'routines', routine: 'daily' }, members, null)).toEqual({
      slot: { kind: 'stage', slug: 'ada' }, panel: { tab: 'routines', section: 'routines' }, edit: { slug: 'ada', section: 'routines', routine: 'daily' },
    });
    expect(landTeamRequest({ slug: 'ada', section: 'routines', newRoutine: true }, members, null)?.edit).toEqual({ slug: 'ada', section: 'routines', routine: 'new' });
    expect(landTeamRequest({ slug: 'ada', section: 'routines' }, members, null)).toEqual({ slot: { kind: 'stage', slug: 'ada' }, panel: { tab: 'routines', section: 'routines' }, edit: null });
  });
  it('All work opens the stage on Overview', () => {
    expect(landTeamRequest({ slug: 'ada', section: 'work' }, members, null)).toEqual({ slot: { kind: 'stage', slug: 'ada' }, panel: { tab: 'overview' }, edit: null });
  });
  it('a read-only member shows the section, never an edit', () => {
    expect(landTeamRequest({ slug: 'ro', section: 'instructions' }, members, null)).toEqual({ slot: { kind: 'stage', slug: 'ro' }, panel: { tab: 'profile', section: 'instructions' }, edit: null });
    expect(landTeamRequest({ slug: 'ro', section: 'routines', routine: 'daily' }, members, null)?.edit).toBeNull();
  });
  it('create and Global team need no roster; anything else waits for it', () => {
    expect(landTeamRequest({ create: true, whiteboard: 'growth' }, null, null)).toEqual({ slot: { kind: 'new', global: false, whiteboard: 'growth' }, edit: { slug: 'new', section: 'new' } });
    expect(landTeamRequest({ create: true, global: true }, members, null)?.slot).toEqual({ kind: 'new', global: true });
    expect(landTeamRequest({ section: 'global' }, null, null)).toEqual({ slot: { kind: 'global' }, edit: null });
    expect(landTeamRequest({ slug: 'ada' }, null, null)).toBeNull();
    expect(landTeamRequest({}, null, null)).toBeNull();
  });
  it('an unknown slug shows its own line, never another member\'s edit', () => {
    expect(landTeamRequest({ slug: 'nobody', section: 'instructions' }, members, null)).toEqual({ slot: { kind: 'unknown', slug: 'nobody' }, edit: null });
  });
  it('the request detail keeps section, routine and newRoutine only in their allowed shapes (C1)', () => {
    expect(readManageMembersDetail({ slug: 'ada', section: 'routines', routine: 'daily-x' })).toEqual({ slug: 'ada', section: 'routines', routine: 'daily-x' });
    expect(readManageMembersDetail({ slug: 'ada', section: 'routines', routine: '../x', newRoutine: true })).toEqual({ slug: 'ada', section: 'routines', newRoutine: true });
    expect(readManageMembersDetail({ slug: 'ada', section: 'model', routine: 'daily' })).toEqual({ slug: 'ada', section: 'model' });
    expect(readManageMembersDetail({ slug: 'ada', section: 'evil' })).toEqual({ slug: 'ada' });
    expect(readManageMembersDetail({ slug: 'ada', task: 'x' })).toEqual({ slug: 'ada' });
  });
});

describe('the list beside the chat (Decisions 6-8)', () => {
  const waits = (o: Partial<EkipMember>) => ({ ...ekip('w'), ...o });
  it('lands on the member last talked to, else the first waiting, else the first project member, else a global one', () => {
    const list = [wm('glob', { global: true }), wm('ada'), wm('bob', { ekip: waits({ slug: 'bob', asking: true }) })];
    expect(landingSlug(list, 'glob')).toBe('glob');
    expect(landingSlug(list, 'gone')).toBe('bob');
    expect(landingSlug(list, null)).toBe('bob');
    expect(landingSlug([wm('ada'), wm('bob', { ekip: waits({ slug: 'bob', approval: true }) })], null)).toBe('bob');
    expect(landingSlug([wm('glob', { global: true }), wm('ada'), wm('bob')], null)).toBe('ada');
    expect(landingSlug([wm('glob', { global: true })], null)).toBe('glob');
    expect(landingSlug([], 'ada')).toBeNull();
    expect(lastTeamKey('kitup')).toBe('dc.team.last.kitup');
  });
  it('a row\'s line: its last reply here, else its newest job, else its role, on one line', () => {
    expect(rowLine('Sent the\n report  ', 'Job', 'Role')).toBe('Sent the report');
    expect(rowLine('  ', 'Daily note ready', 'Role')).toBe('Daily note ready');
    expect(rowLine(null, undefined, 'Growth lead')).toBe('Growth lead');
    expect(rowLine(null, null, '')).toBe('');
    const g = windowGroups([{ ...ekip('a'), lastLine: 'Done', lastAt: Date.UTC(2026, 10, 27, 8, 30) }], [row('a', { preview: 'Job', role: 'R' } as Partial<TeamRow>)]);
    expect(g.project[0].line).toBe('Done');
    expect(g.project[0].at).toBe('2026-11-27T08:30:00.000Z');
  });
  it('the list fits while the stage keeps its two-column width beside it; else they take turns', () => {
    expect(TEAM_LIST_W).toBe(264);
    expect(teamListFits(264 + 720)).toBe(true);
    expect(teamListFits(264 + 719)).toBe(false);
    expect(teamListFits(1280 - 32)).toBe(true);
  });
  it('the list width is his: dragged in [220, 420], folded to photos under 160, kept narrow enough for the stage', () => {
    expect(teamListWidthOf(null)).toBe(TEAM_LIST_W);
    expect(teamListWidthOf(Number.NaN)).toBe(TEAM_LIST_W);
    expect(teamListWidthOf(72)).toBe(TEAM_LIST_COMPACT_W);
    expect(teamListWidthOf(300)).toBe(300);
    expect(teamListWidthOf(9999)).toBe(TEAM_LIST_MAX);
    // A drag: under the snap folds, between the snap and the minimum holds at the minimum.
    expect(teamListDragWidth(-40)).toBe(TEAM_LIST_COMPACT_W);
    expect(teamListDragWidth(159)).toBe(TEAM_LIST_COMPACT_W);
    expect(teamListDragWidth(160)).toBe(TEAM_LIST_MIN);
    expect(teamListDragWidth(333.6)).toBe(334);
    expect(teamListDragWidth(900)).toBe(TEAM_LIST_MAX);
    // Arrow keys: a step under the minimum folds; a step out of the fold opens at the minimum.
    expect(teamListStep(TEAM_LIST_MIN, -1)).toBe(TEAM_LIST_COMPACT_W);
    expect(teamListStep(TEAM_LIST_COMPACT_W, -1)).toBe(TEAM_LIST_COMPACT_W);
    expect(teamListStep(TEAM_LIST_COMPACT_W, 1)).toBe(TEAM_LIST_MIN);
    expect(teamListStep(264, 1)).toBe(280);
    expect(teamListStep(TEAM_LIST_MAX, 1)).toBe(TEAM_LIST_MAX);
    // Layout: a wide chosen width narrows for the stage, never under the minimum; photos stay photos.
    expect(teamListLayout(1408, 400)).toEqual({ width: 400, compact: false, fits: true });
    expect(teamListLayout(1000, 400)).toEqual({ width: 280, compact: false, fits: true });
    expect(teamListLayout(900, 400)).toEqual({ width: TEAM_LIST_MIN, compact: false, fits: false });
    expect(teamListLayout(900, 72)).toEqual({ width: 72, compact: true, fits: true });
    expect(teamListLayout(358, 72).fits).toBe(false);
  });
  it('the inset is one value per project; 0 removes it', () => {
    setTeamListInset('a', 264);
    expect(teamListInset('a')).toBe(264);
    expect(teamListInset('b')).toBe(0);
    setTeamListInset('a', 0);
    expect(teamListInset('a')).toBe(0);
  });
  it('the list\'s own press is tagged, keeps the list open and survives the open request', () => {
    const tagged = memberIntent('ada', 'Ada', undefined, 'team-list');
    expect(tagged).toEqual({ kind: 'member', slug: 'ada', title: 'Ada', from: 'team-list' });
    expect(intentCloses(tagged)).toBe(false);
    expect(intentCloses(memberIntent('ada', 'Ada'))).toBe(true);
    expect(memberIntent('ada', 'Ada', undefined, 'elsewhere')).not.toHaveProperty('from');
    expect(readOpenAgentsDetail({ slug: 'ada', from: 'team-list' })).toEqual({ slug: 'ada', from: 'team-list' });
  });
});

describe('the edit gate and the leave guard (Decision 5)', () => {
  it('free starts, same resumes, a kept typed draft asks, an untouched one gives way', () => {
    expect(startStep('free', null)).toEqual({ do: 'start' });
    expect(startStep('same', entry())).toEqual({ do: 'resume' });
    expect(startStep('kept', entry())).toEqual({ do: 'ask', kept: { slug: 'ada', section: 'instructions' } });
    expect(startStep('kept', entry({ draft: { prompt: 'old ' } }))).toEqual({ do: 'start' });
  });
  it('dirty means a trimmed field differs, a new key, or When touched', () => {
    expect(draftDirty(null)).toBe(false);
    expect(draftDirty(entry({ draft: { prompt: ' old' } }))).toBe(false);
    expect(draftDirty(entry({ draft: { prompt: 'old', extra: true } }))).toBe(true);
    expect(draftDirty(entry({ draft: { prompt: 'old' }, whenTouched: true }))).toBe(true);
  });
  it('the Unsaved mark sits on the kept member, never on the new-member draft', () => {
    expect(unsavedSlug(entry())).toBe('ada');
    expect(unsavedSlug(entry({ target: { slug: 'new', section: 'new' } }))).toBeNull();
    expect(unsavedSlug(entry({ draft: { prompt: 'old' } }))).toBeNull();
  });
});

describe('Save patches only its section, and sees a change made meanwhile', () => {
  it('sectionFields keeps the section\'s string and switch fields only', () => {
    const form = { title: 'Ada', prompt: 'p', soul: 's', tool: 'claude', model: 'opus', effort: 'high', account: '', autonomy: 'ask', whiteboard: 'b', boardOnly: true, extra: 'x', n: 3 };
    expect(sectionFields('instructions', form)).toEqual({ prompt: 'p' });
    expect(sectionFields('model', form)).toEqual({ tool: 'claude', model: 'opus', effort: 'high', account: '', autonomy: 'ask' });
    expect(sectionFields('permissions', form)).toEqual({ whiteboard: 'b', boardOnly: true });
    expect(sectionFields('head', { title: 7 })).toEqual({});
  });
  it('changedSince compares the kept original with the fresh read, trimmed', () => {
    expect(changedSince({ prompt: 'a' }, { prompt: ' a ' })).toBe(false);
    expect(changedSince({ prompt: 'a' }, { prompt: 'b' })).toBe(true);
    expect(changedSince({ boardOnly: false }, { boardOnly: true })).toBe(true);
    expect(changedSince({}, { prompt: 'b' })).toBe(false);
  });
});

describe('the delete dialog (Decision 8)', () => {
  const plan = (o: Partial<DeletePlan> = {}): DeletePlan => ({ slug: 'ada', title: 'Ada', global: false, routines: [], blockers: [], ...o });
  it('a blocker is the only line, with no confirm', () => {
    const ro = deleteLines(plan({ blockers: ['read_only'] }), t);
    expect(ro.blocker).toBe('aiteam.window.delete.blockedReadOnly');
    expect(ro.confirm).toBe('');
    expect(ro.goes).toEqual([]);
    expect(deleteLines(plan({ blockers: ['working'] }), t).blocker).toBe('aiteam.window.delete.blockedWorking');
  });
  it('names the routines that go; a global member names their projects and every project', () => {
    const fill = (k: string) => (k === 'aiteam.window.delete.goesRoutines' ? '{n}: {names}' : k === 'aiteam.window.delete.title' ? 'Delete {name}?' : k);
    const local = deleteLines(plan({ routines: [{ project: 'acme', slug: 'd', title: 'Daily' }] }), fill);
    expect(local.title).toBe('Delete Ada?');
    expect(local.goes).toEqual(['aiteam.window.delete.goesSelf', '1: Daily', 'aiteam.window.delete.goesApprovals']);
    expect(local.blocker).toBeNull();
    expect(local.stays).toEqual(['aiteam.window.delete.stays']);
    const glob = deleteLines(plan({ global: true, routines: [{ project: 'acme', slug: 'd', title: 'Daily' }, { project: 'acme', slug: 'w', title: '$& Weekly' }] }), fill);
    expect(glob.goes[1]).toBe('2: Daily (acme), $& Weekly (acme)');
    expect(glob.goes.at(-1)).toBe('aiteam.window.delete.goesEveryProject');
  });
  it('after a delete the next member is selected, else the one before, else none', () => {
    const g = [{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }];
    expect(nextAfterDelete(g, 'b')).toBe('c');
    expect(nextAfterDelete(g, 'c')).toBe('b');
    expect(nextAfterDelete([{ slug: 'a' }], 'a')).toBeNull();
    expect(nextAfterDelete(g, 'zz')).toBe('a');
  });
});

describe('the closer and Esc (C10, Decision 5a)', () => {
  it('a landing drawer intent closes the window; a rename, close or move of a chat does not', () => {
    expect(intentCloses(null)).toBe(false);
    for (const kind of ['rename-window', 'close-window', 'move-window', 'close-chat']) expect(intentCloses({ kind } as unknown as DrawerIntent)).toBe(false);
    expect(intentCloses({ kind: 'open-session' } as unknown as DrawerIntent)).toBe(true);
  });
  it('placeKey changes with the page, the chat and the item', () => {
    const a = placeKey({ page: 'tasks', chatOpen: false, item: null });
    expect(a).toBe('tasks|0|');
    expect(placeKey({ page: 'tasks', chatOpen: true, item: null })).not.toBe(a);
    expect(placeKey({ page: 'tasks', chatOpen: false, item: 'x' })).not.toBe(a);
  });
  it('Esc inside a picker, a menu, an expanded trigger or an own-Esc field is that layer\'s', () => {
    const none = { inPopover: false, expandedTrigger: false, ownEscField: false, defaultPrevented: false, modalAbove: false };
    expect(escBelongsToLayer(none)).toBe(false);
    for (const k of Object.keys(none) as (keyof typeof none)[]) expect(escBelongsToLayer({ ...none, [k]: true })).toBe(true);
  });
  it('the kept line says how long ago', () => {
    const w = (k: string) => k;
    expect(agoWords(0, 30_000, w)).toBe('aiteam.window.ago.now');
    expect(agoWords(0, 5 * 60_000, (k) => (k.endsWith('min') ? '{n} min' : k))).toBe('5 min');
    expect(agoWords(0, 3 * 3600_000, (k) => (k.endsWith('hour') ? '{n} h' : k))).toBe('3 h');
    expect(agoWords(0, 2 * 86400_000, (k) => (k.endsWith('day') ? '{n} d' : k))).toBe('2 d');
  });
});

describe('the new-member draft (Decision 13)', () => {
  it('starts blank with Works in and the board preset', () => {
    expect(newSeed(false)).toEqual({ title: '', role: '', prompt: '', scope: 'project', start: 'blank', whiteboard: '' });
    expect(newSeed(true, 'growth')).toMatchObject({ scope: 'global', whiteboard: 'growth' });
  });
  it('the role is the first line of the stored description', () => {
    expect(newPrompt(' Writer ', ' Write ads. ')).toBe('Writer\n\nWrite ads.');
    expect(newPrompt('Writer', '')).toBe('Writer');
    expect(newPrompt('', 'Only this')).toBe('Only this');
  });
});

describe('review r1: a routine Save compares the saved schedule, not the editor rows', () => {
  const weekly = { title: 'Ad budget check', job: 'Check budgets.', schedule: { slots: [{ kind: 'weekly', days: ['mon', 'wed'], at: '09:00' }] }, review: 'on' };
  const biweekly = { ...weekly, schedule: { slots: [{ kind: 'weekly', days: ['fri'], at: '10:00', everyWeeks: 2, anchor: '2026-11-06' }] } };
  it('the same manifest read twice is unchanged (fresh row ids, every cadence)', () => {
    for (const m of [weekly, biweekly]) expect(routineChanged(routineFields(m as never, true), routineFields(m as never, true))).toBe(false);
  });
  it('a real change elsewhere still counts: the time, the job, Ask me first', () => {
    const o = routineFields(weekly as never, true);
    expect(routineChanged(o, routineFields({ ...weekly, schedule: { slots: [{ kind: 'weekly', days: ['mon', 'wed'], at: '10:00' }] } } as never, true))).toBe(true);
    expect(routineChanged(o, routineFields({ ...weekly, job: 'Other.' } as never, true))).toBe(true);
    expect(routineChanged(o, routineFields({ ...weekly, review: 'off' } as never, true))).toBe(true);
  });
  it('where the result goes (slack-uye-botlari drawing d): its post list is kept and compared', () => {
    const o = routineFields({ ...weekly, post: ['slack:C0URUN'] } as never, true);
    expect(postOfFields(o)).toEqual(['slack:C0URUN']);
    expect(postOfFields(routineFields(weekly as never, true))).toEqual([]);
    expect(routineChanged(o, routineFields({ ...weekly, post: ['slack:C0URUN'] } as never, true))).toBe(false);
    expect(routineChanged(o, routineFields({ ...weekly, post: [] } as never, true))).toBe(true);
    expect(postOfFields({ post: 'not json' })).toEqual([]);
  });
});

describe('review r1: one rule for a kept draft whose target can no longer be written', () => {
  const k = (slug: string, section: string, routine?: string) => ({ target: { slug, section, ...(routine ? { routine } : {}) } }) as never;
  const live = { readOnly: false, routines: ['ad-budget-check'] };
  it('removed member, read-only member and removed routine are blocked; a live target is not', () => {
    expect(keptUnwritable(k('philip', 'instructions'), 'philip', null)).toBe('removed');
    expect(keptUnwritable(k('philip', 'instructions'), 'philip', { ...live, readOnly: true })).toBe('readOnly');
    expect(keptUnwritable(k('philip', 'routines', 'gone-routine'), 'philip', live)).toBe('routineGone');
    expect(keptUnwritable(k('philip', 'routines', 'ad-budget-check'), 'philip', live)).toBeNull();
    expect(keptUnwritable(k('philip', 'routines', 'new'), 'philip', live)).toBeNull();
    expect(keptUnwritable(k('philip', 'instructions'), 'philip', live)).toBeNull();
    // An unread routine list never makes a routine "gone" (r2 edge-cases).
    expect(keptUnwritable(k('philip', 'routines', 'gone-routine'), 'philip', { ...live, routines: null })).toBeNull();
  });
  it('another member\'s draft, a new-member draft or no draft never blocks this page', () => {
    expect(keptUnwritable(k('ada', 'instructions'), 'philip', null)).toBeNull();
    expect(keptUnwritable(k('new', 'identity'), 'new', null)).toBeNull();
    expect(keptUnwritable(null, 'philip', null)).toBeNull();
  });
});

describe('the remaining gaps: each state says what it is', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('a modal over the window owns Esc: any aria-modal dialog in the document', () => {
    const m = (o: { hidden?: boolean; holds?: unknown } = {}) => ({ closest: () => (o.hidden ? {} : null), contains: (n: unknown) => n === o.holds });
    const doc = (...ms: unknown[]) => ({ querySelectorAll: (sel: string) => (sel === '[aria-modal="true"]' ? ms : []) }) as never;
    const root = {} as Node;
    expect(hasModalOpen(doc(), root)).toBe(false);
    expect(hasModalOpen(doc(m()), root)).toBe(true);
    // One in a hidden or inert project, or the sheet the window was opened from, is not over it.
    expect(hasModalOpen(doc(m({ hidden: true })), root)).toBe(false);
    expect(hasModalOpen(doc(m({ holds: root })), root)).toBe(false);
    expect(hasModalOpen(doc(m({ holds: root }), m()), root)).toBe(true);
    expect(escBelongsToLayer({ inPopover: false, expandedTrigger: false, ownEscField: false, defaultPrevented: false, modalAbove: true })).toBe(true);
  });

  it('a kept "every project" draft where that choice is missing goes to this project and says so', () => {
    expect(newMemberScope('global', true)).toEqual({ scope: 'global', narrowed: false });
    expect(newMemberScope('global', false)).toEqual({ scope: 'project', narrowed: true });
    expect(newMemberScope('project', false)).toEqual({ scope: 'project', narrowed: false });
    expect(newMemberScope(undefined, true)).toEqual({ scope: 'project', narrowed: false });
  });

  it('a kept routine draft reads as words: its name, job and times, never row data', () => {
    const rows = [newSlotRow(new Date(2026, 10, 27), { cadence: 'weeks', days: ['fri'], at: '10:00', everyWeeks: 2, anchor: '2026-11-06' })];
    const text = keptDraftText({ title: 'Ad budget check', job: 'Check budgets.', rows: JSON.stringify(rows), review: true });
    expect(text).toBe('Ad budget check\n\nCheck budgets.\n\nevery 2 weeks fri 10:00 from 2026-11-06');
    expect(text).not.toMatch(/[[{"]/);
    expect(keptDraftText({ title: 'X', scope: 'global', start: 'blank', whiteboard: '', prompt: 'Do it.' })).toBe('X\n\nDo it.');
    expect(keptDraftText({ title: 'X', rows: 'not json' })).toBe('X');
    expect(rowsWords([newSlotRow(new Date(), { cadence: 'weekly', days: ['mon', 'tue', 'wed', 'thu', 'fri'], at: '09:00' })])).toBe('mon–fri 09:00');
  });

  it('reading a routine never invents a first-week date: the same routine reads the same on any day', () => {
    const bi = { kind: 'weekly', days: ['fri'], at: '10:00', everyWeeks: 2, anchor: '2026-11-06' } as const;
    expect(slotRowFromSlot(bi as never, new Date(2026, 10, 27)).anchor).toBe('2026-11-06');
    expect(slotRowFromSlot({ ...bi, anchor: undefined } as never, new Date(2026, 10, 27)).anchor).toBe('');
    expect(slotRowFromSlot({ kind: 'weekly', days: ['mon'], at: '09:00' } as never, new Date(2026, 10, 27)).anchor).toBe('');
    const m = { title: 'R', job: 'J', review: 'on', schedule: { slots: [{ ...bi, anchor: undefined }] } };
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 20, 9));
    const opened = routineFields(m as never, true);
    vi.setSystemTime(new Date(2026, 10, 27, 9));
    expect(routineChanged(opened, routineFields(m as never, true))).toBe(false);
  });

  it('a row switched to "every N weeks" starts from the day it was switched; an empty date is asked for', () => {
    const read = slotRowFromSlot({ kind: 'weekly', days: ['mon'], at: '09:00' } as never, new Date(2026, 10, 1));
    expect(withCadence(read, 'weeks', new Date(2026, 10, 27)).anchor).toBe('2026-11-27');
    expect(withCadence({ ...read, anchor: '2026-11-06' }, 'weeks', new Date(2026, 10, 27)).anchor).toBe('2026-11-06');
    expect(withCadence(read, 'monthdays', new Date(2026, 10, 27)).anchor).toBe('');
    expect(slotFromRow({ ...read, cadence: 'weeks', anchor: '' })).toEqual({ error: 'Pick the date of the first week it fires.' });
  });
});

describe("hiding teammates' members (view only)", () => {
  const m = (slug: string, readOnly: boolean) => ({ slug, readOnly }) as WindowGroups['project'][number];
  const groups: WindowGroups = { project: [m('mine', false), m('theirs', true)], global: [m('their-global', true)] };

  it('counts and leaves out only the read-only ones, in both groups', () => {
    expect(teammateCount(groups)).toBe(2);
    expect(withoutTeammates(groups, true)).toEqual({ project: [groups.project[0]], global: [] });
  });
  it('shows everything again, untouched', () => {
    expect(withoutTeammates(groups, false)).toBe(groups);
    expect(groups.project).toHaveLength(2);
  });
});
