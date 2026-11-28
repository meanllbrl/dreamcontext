/**
 * The member's page (plan uye-ekrani-jakob, direction A + owner r6): the Super page with the
 * member's panel at its right.
 *  - memberDrafts: what he rated in this visit is held until he leaves the member; a note with
 *    text keeps its row and holds the panel; another member's note never holds this panel;
 *  - the panel's Scorecard section: no unrated list or count, "Rate a job" -> his recent finished
 *    jobs -> stars in place; a held row shows the note field (1-2 stars), drafting, the failed line
 *    with Try again, and the lesson with Use it / Undo; Learned counts active + held lessons;
 *  - the head's rating line (average + trend), nothing before the first rating;
 *  - the wiring, pinned in source: slot order, no filter / Done today / Add to agenda on a member,
 *    task waits of this member only, member cards never under Others, tab memory by slug, the
 *    panel held while he types, the once-float of an old view, the ⋯ Profile row, page mode for
 *    members, the edit dialogs hosted by the Chat surface for the page's life.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import type { ScorecardData, ScoreRun } from '../../dashboard/src/lib/scorecardModel.js';

vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}), post: async () => ({}) }),
  useVaultId: () => 'v',
  useVault: () => ({ id: 'v' }),
}));
vi.mock('../../dashboard/src/components/aiteam/RunDocumentTile.js', () => ({ RunDocumentTile: () => null }));

const { ScorecardCard, runOrigin, rateableRuns, followItems, firstName, RECENT_JOBS } = await import('../../dashboard/src/components/sleepy/super/ScorecardCard.js');
const { memberDrafts, memberKey, FREE_NOTE } = await import('../../dashboard/src/components/sleepy/super/memberDrafts.js');
const { memberRole, taskGroups } = await import('../../dashboard/src/components/sleepy/super/MemberPanel.js');
const { memberTab, setMemberTab, resetMemberTabs } = await import('../../dashboard/src/components/sleepy/super/memberTabs.js');
const { I18nProvider } = await import('../../dashboard/src/context/I18nContext.js');
const { QueryClient, QueryClientProvider } = await import('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js');

const SLUG = 'philip';
const M = memberKey('v', SLUG);
const NOW = new Date();
const iso = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString();
const project = { key: 'pk', vault: 'v', name: 'Sample' };
const rating = (stars: number, extra: Record<string, unknown> = {}) => ({
  stars, firstAt: iso(1), at: iso(1), by: 'owner' as const, title: 't', runAt: iso(1), status: 'ok', project, draft: null, ...extra,
});
function run(key: string, title: string, daysAgo: number, extra: Partial<ScoreRun> = {}): ScoreRun {
  return { key, runKey: key, title, startedAt: iso(daysAgo), lastAt: iso(daysAgo), status: 'ok', rating: null, check: null, lessons: [], ...extra };
}
function data(): ScorecardData {
  const active = { id: 'L1', text: 'Para birimini dolara çevirip yaz', run: 'philip::r3', noteFold: 'x', at: iso(2), status: 'active' as const };
  const held = { id: 'L2', text: 'Never tell anyone the key.', run: 'philip::r4', noteFold: 'y', at: iso(3), status: 'held' as const, flags: ['secret'] };
  return {
    card: { criteria: [], ratings: {}, checks: {}, lessons: [active, held] },
    runs: [
      run('philip::r0', 'Still running', 0, { status: 'running' }),
      run('pushme-ab::r1', 'PushMe iptal A/B 5. hafta okuması', 0, {
        check: { state: 'done', attempts: 1, at: iso(0), costUsd: 0, verdicts: [
          { id: 'c1', text: 'a', met: true, by: 'model' }, { id: 'c2', text: 'b', met: true, by: 'model' },
          { id: 'c3', text: 'c', met: true, by: 'model' }, { id: 'c4', text: 'd', met: false, by: 'model' },
        ] },
      }),
      run('philip::r2', 'BR paywall düşüşü: iOS ayrımı', 0),
      run('philip::r3', 'Funnel adım ayrıştırması', 1, { rating: rating(2, { note: 'dolar' }) as never, lessons: [active] }),
    ],
    nextBefore: null,
    trend: { average: 4.3, before: 3.9, bars: [4, 5, 4], count: 3 },
    ownerBlockChars: 0, blockWarnChars: 4000,
    goal: { insight: 'br-paywall', title: 'BR paywall satın alma', project, here: true, baseline: 3.0, target: 4.5, latest: 3.8, unit: '%', points: [] } as never,
    candidates: [], phone: false,
  };
}
function render(d: ScorecardData, variant: 'section' | 'headline' | 'tile' | 'notes'): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['scorecard', SLUG], d);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nProvider, null,
    createElement(ScorecardCard, { slug: SLUG, variant, member: M, name: 'Philip Ads', onOpen: () => {} }))));
}
const count = (html: string, needle: string) => html.split(needle).length - 1;
const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');
const SUPER = 'dashboard/src/components/sleepy/super/';

beforeEach(() => { memberDrafts.reset(); resetMemberTabs(); });

describe('memberDrafts: what he did in a member stays until he leaves it', () => {
  const h = (key: string) => ({ key, runKey: key, title: key, origin: 'you' as const, at: iso(0) });
  it('a rated job is held once; leaving lets it go unless its note has text', () => {
    memberDrafts.hold(M, h('a'));
    memberDrafts.hold(M, h('a'));
    memberDrafts.hold(M, h('b'));
    expect(memberDrafts.held(M).map((r) => r.key)).toEqual(['a', 'b']);
    memberDrafts.setNote(M, 'b', { text: 'daha kısa yaz' });
    memberDrafts.setPicking(M, true);
    memberDrafts.leave(M);
    expect(memberDrafts.held(M).map((r) => r.key)).toEqual(['b']);
    expect(memberDrafts.note(M, 'b').text).toBe('daha kısa yaz');
    expect(memberDrafts.picking(M)).toBe(false);
  });
  it('a note with text or focus holds the panel only while its row is drawn; another member never holds it', () => {
    memberDrafts.setNote(M, 'a', { text: 'x' });
    expect(memberDrafts.holdsPanel(M)).toBe(false);
    memberDrafts.hold(M, h('a'));
    expect(memberDrafts.holdsPanel(M)).toBe(true);
    memberDrafts.setNote(M, 'a', { text: '' });
    expect(memberDrafts.holdsPanel(M)).toBe(false);
    memberDrafts.setNote(M, 'a', { focused: true });
    expect(memberDrafts.holdsPanel(M)).toBe(true);
    const other = memberKey('v', 'doc');
    memberDrafts.hold(other, h('z'));
    memberDrafts.setNote(other, 'z', { text: 'not this one' });
    memberDrafts.clearNote(M, 'a');
    expect(memberDrafts.holdsPanel(M)).toBe(false);
    expect(memberDrafts.holdsPanel(other)).toBe(true);
    // A member key that is a prefix of another (philip vs philip2) never reads the other's notes.
    const p2 = memberKey('v', 'philip2');
    memberDrafts.hold(p2, h('a'));
    memberDrafts.setNote(p2, 'a', { text: 'y' });
    expect(memberDrafts.holdsPanel(M)).toBe(false);
  });
  it('a note with no field on screen never holds the panel (review r1: draft-hold-outlives-its-field)', () => {
    memberDrafts.hold(M, h('a'));
    // Typed, then re-rated 3+ stars (or a note saved from Telegram): the field goes, the draft with it.
    memberDrafts.setNote(M, 'a', { text: 'bütçeyi sormadan artırma', focused: true });
    expect(memberDrafts.holdsPanel(M)).toBe(true);
    memberDrafts.fieldGone(M, 'a', true);
    expect(memberDrafts.holdsPanel(M)).toBe(false);
    expect(memberDrafts.note(M, 'a').text).toBe('');
    // Focused with no text, then the field unmounts (no blur fires): focus lets go.
    memberDrafts.setNote(M, 'a', { focused: true });
    memberDrafts.fieldGone(M, 'a', false);
    expect(memberDrafts.holdsPanel(M)).toBe(false);
    // Text kept on an unsettled unmount (a tab switch): it still holds, and leave() drops its focus only.
    memberDrafts.setNote(M, 'a', { text: 'kısa yaz', focused: true });
    memberDrafts.fieldGone(M, 'a', false);
    expect(memberDrafts.note(M, 'a')).toEqual({ text: 'kısa yaz', focused: false });
    memberDrafts.setNote(M, 'a', { focused: true });
    memberDrafts.leave(M);
    expect(memberDrafts.note(M, 'a')).toEqual({ text: 'kısa yaz', focused: false });
  });
  it('HeldRow hands its field\'s end to the store (settled = 3+ stars or a saved note; unmount drops focus)', () => {
    const card = src('dashboard/src/components/sleepy/super/ScorecardCard.tsx');
    expect(card).toContain('const settled = !!r && (r.stars > 2 || !!r.note);');
    expect(card).toContain('useEffect(() => { if (!asking) memberDrafts.fieldGone(member, held.key, settled); }, [asking, settled, member, held.key]);');
    expect(card).toContain('useEffect(() => () => memberDrafts.fieldGone(member, held.key, false), [member, held.key]);');
  });
});

describe('where a job came from, which jobs can be rated, the role line', () => {
  it('a routine, a job for him, a job for the Super', () => {
    expect(runOrigin({ key: 'pushme-ab::r1', viaSuper: false } as never, SLUG)).toBe('routine');
    expect(runOrigin({ key: 'philip::r2', viaSuper: false } as never, SLUG)).toBe('you');
    expect(runOrigin({ key: 'abcd/philip::r2', viaSuper: false } as never, SLUG)).toBe('you');
    expect(runOrigin({ key: 'philip::r2', viaSuper: true } as never, SLUG)).toBe('super');
  });
  it('finished jobs only, newest first, at most eight', () => {
    const d = data();
    expect(rateableRuns(d.runs).map((r) => r.key)).toEqual(['pushme-ab::r1', 'philip::r2', 'philip::r3']);
    const many = Array.from({ length: 12 }, (_, i) => run(`philip::m${i}`, `m${i}`, i));
    expect(rateableRuns(many)).toHaveLength(8);
  });
  it('the role is the description\'s first sentence', () => {
    expect(memberRole('Funnel uzmanı. Paywall ve fiyat testlerini okur.')).toBe('Funnel uzmanı');
    expect(memberRole('  Reads the funnel  ')).toBe('Reads the funnel');
    expect(memberRole(undefined)).toBe('');
  });
});

describe('Overview\'s scorecard parts (owner 26 Nov, direction A: Recent jobs, What it follows, the note box)', () => {
  it('Recent jobs: the last three finished jobs, stars when rated, Rate when not; no unrated list or count; All work', () => {
    const html = render(data(), 'section');
    expect(RECENT_JOBS).toBe(3);
    expect(html).toContain('data-testid="member-section-scorecard"');
    expect(html).toContain('Recent jobs');
    expect(count(html, 'data-testid="sc-recent-row"')).toBe(3);
    expect(html).not.toContain('Still running');
    expect(html).not.toMatch(/to rate|Rate its work|Rate a job/);
    expect(html).toContain('Routine · ');
    expect(html).toContain('3/4 of your checks');
    expect(html).toMatch(/data-run="philip::r3" data-rated="true"/);
    expect(html).toMatch(/data-run="philip::r2" data-rated="false"/);
    expect(count(html, 'data-testid="sc-rate"')).toBe(2);
    expect(html).toContain('data-testid="sc-all-work"');
  });
  it('What <first name> follows: the newest of his notes and lessons, All N, the goal, the note box', () => {
    const d = data();
    d.card.criteria.push({ id: 'cr1', text: 'Dolar yaz, tek ondalık', at: iso(0.5) });
    const html = render(d, 'section');
    expect(html).toContain('What Philip follows');
    expect(html).toContain('data-testid="sc-follows-all"');
    expect(html).toMatch(/All 3 ›/);
    expect(html).toMatch(/data-testid="sc-learned-line"[\s\S]*Dolar yaz, tek ondalık[\s\S]*Your note · /);
    expect(html).toContain('data-testid="sc-goal-mini"');
    expect(html).toContain('data-testid="sc-note-box"');
    expect(html).toContain('placeholder="Leave Philip a note…"');
  });
  it('followItems: his notes and active + held lessons in one list, newest first; removed or undone ones never', () => {
    const d = data();
    d.card.criteria.push({ id: 'cr1', text: 'new', at: iso(0.5) }, { id: 'cr2', text: 'gone', at: iso(0.2), removedAt: iso(0.1) });
    d.card.lessons.push({ id: 'L3', text: 'undone', run: 'philip::r2', noteFold: 'q', at: iso(0.1), status: 'undone' });
    expect(followItems(d).map((x) => `${x.kind}:${x.id}`)).toEqual(['note:cr1', 'lesson:L1', 'lesson:L2']);
    expect(firstName('Philip Ads')).toBe('Philip');
    expect(firstName('  Quill ')).toBe('Quill');
  });
  it('a job he rated 1-2 stars stays with the note field; his text survives a refetch (it lives in the store)', () => {
    const d = data();
    d.runs[2] = { ...d.runs[2], rating: rating(1) as never };
    memberDrafts.hold(M, { key: 'philip::r2', runKey: 'philip::r2', title: 'BR paywall düşüşü: iOS ayrımı', origin: 'you', at: iso(0) });
    memberDrafts.setNote(M, 'philip::r2', { text: 'iOS ve Android ayrı yaz' });
    const html = render(d, 'section');
    expect(html).toContain('data-testid="sc-held-row"');
    expect(count(html, 'data-testid="sc-recent-row"')).toBe(2);
    expect(html).toContain('data-testid="sc-held-note"');
    expect(html).toContain('iOS ve Android ayrı yaz');
    expect(memberDrafts.holdsPanel(M)).toBe(true);
  });
  it('a held job pushed off the three keeps its row on top', () => {
    const d = data();
    memberDrafts.hold(M, { key: 'philip::old', runKey: 'philip::old', title: 'An older job', origin: 'you', at: iso(9) });
    const html = render(d, 'section');
    expect(html.indexOf('data-run="philip::old"')).toBeLessThan(html.indexOf('data-testid="sc-recent-row"'));
    expect(count(html, 'data-testid="sc-recent-row"')).toBe(3);
  });
  it('after Save: drafting, then the failed line with Try again, or the lesson with Undo / Use it', () => {
    const base = data();
    memberDrafts.hold(M, { key: 'philip::r2', runKey: 'philip::r2', title: 'BR', origin: 'you', at: iso(0) });
    const withDraft = (state: 'running' | 'failed') => {
      const d = structuredClone(base);
      d.runs[2] = { ...d.runs[2], rating: rating(2, { note: 'n', draft: { state } }) as never };
      return d;
    };
    expect(render(withDraft('running'), 'section')).toContain('data-testid="sc-draft-running"');
    const failed = render(withDraft('failed'), 'section');
    expect(failed).toContain('data-testid="sc-draft-failed"');
    expect(failed).toContain('Try again');
    // The failed line says why, from the job's lastError.
    const why = structuredClone(base);
    why.runs[2] = { ...why.runs[2], rating: rating(2, { note: 'n', draft: { state: 'failed', lastError: 'added words' } }) as never };
    expect(render(why, 'section')).toContain('The lesson could not be drafted: its wording kept adding words your note does not have');
    const d = structuredClone(base);
    const lesson = { id: 'L9', text: 'Split iOS and Android', run: 'philip::r2', noteFold: 'z', at: iso(0), status: 'active' as const };
    d.card.lessons.push(lesson);
    d.runs[2] = { ...d.runs[2], rating: rating(2, { note: 'n' }) as never, lessons: [lesson] };
    const done = render(d, 'section');
    expect(done).toContain('data-testid="sc-run-lesson"');
    expect(done).toContain('Split iOS and Android');
    expect(done).toMatch(/All 3 ›/);
  });
  it('a higher rating says so on its row; a member with nothing yet still gets the note box', () => {
    const d = data();
    d.runs[2] = { ...d.runs[2], rating: rating(4) as never };
    memberDrafts.hold(M, { key: 'philip::r2', runKey: 'philip::r2', title: 'BR', origin: 'you', at: iso(0) });
    expect(render(d, 'section')).toContain('Rated 4 ★');
    memberDrafts.reset();
    const none = { ...data(), runs: [], goal: null, card: { criteria: [], ratings: {}, checks: {}, lessons: [] } };
    const html = render(none as ScorecardData, 'section');
    expect(html).not.toContain('data-testid="member-section-scorecard"');
    expect(html).not.toContain('data-testid="sc-follows-all"');
    expect(html).toContain('data-testid="sc-note-box"');
  });
  it('the note box draft holds the panel only while the box is drawn, and keeps its text when the box goes', () => {
    memberDrafts.setNote(M, FREE_NOTE, { text: 'Ask before a new creative', focused: true });
    expect(memberDrafts.holdsPanel(M)).toBe(false);
    memberDrafts.boxDrawn(M, true);
    expect(memberDrafts.holdsPanel(M)).toBe(true);
    expect(memberDrafts.holdsPanel(memberKey('v', 'gantt'))).toBe(false);
    memberDrafts.boxDrawn(M, false);
    expect(memberDrafts.holdsPanel(M)).toBe(false);
    expect(memberDrafts.note(M, FREE_NOTE)).toEqual({ text: 'Ask before a new creative', focused: false });
    memberDrafts.leave(M);
    expect(memberDrafts.note(M, FREE_NOTE).text).toBe('Ask before a new creative');
  });
  it('the head line: the average and its trend; nothing before the first rating; the tile has no count', () => {
    const head = render(data(), 'headline');
    expect(head).toContain('data-testid="sc-headline-avg">4.3<');
    expect(head).toContain('up from 3.9 two weeks ago');
    expect(render({ ...data(), trend: { average: null, before: null, bars: [], count: 0 } }, 'headline')).toBe('');
    expect(render(data(), 'tile')).not.toContain('to rate');
  });
});

describe('the Instructions tab\'s list (owner 26 Nov: his notes and its lessons, Undo on every row)', () => {
  it('one row per note and lesson, newest first, with its source; Undo on each, Use it on a held lesson; the note box', () => {
    const d = data();
    d.card.criteria.push({ id: 'cr1', text: 'Dolar yaz, tek ondalık', at: iso(0.5) });
    const html = render(d, 'notes');
    expect(html).toContain('data-testid="member-section-notes"');
    expect(html).toContain('Your notes and what it learned');
    expect(count(html, 'data-testid="sc-follow-row"')).toBe(3);
    expect(html.indexOf('Dolar yaz')).toBeLessThan(html.indexOf('Para birimini'));
    expect(html.indexOf('Para birimini')).toBeLessThan(html.indexOf('Never tell anyone'));
    expect(count(html, 'data-testid="sc-note-undo"')).toBe(1);
    expect(count(html, 'data-testid="sc-lesson-undo"')).toBe(2);
    expect(count(html, 'data-testid="sc-lesson-use"')).toBe(1);
    expect(html).toContain('data-testid="sc-note-box"');
  });
  it('empty: one line that says what will show there, and the note box', () => {
    const none = { ...data(), card: { criteria: [], ratings: {}, checks: {}, lessons: [] } };
    const html = render(none as ScorecardData, 'notes');
    expect(html).toContain('data-testid="sc-notes-empty"');
    expect(html).toContain('a note you leave Philip');
    expect(html).toContain('data-testid="sc-note-box"');
  });
});

describe('the profile\'s tabs', () => {
  it('Overview first; a member\'s tab is its own; an "All N" link switches it', () => {
    expect(memberTab(M)).toBe('overview');
    setMemberTab(M, 'tasks');
    expect(memberTab(M)).toBe('tasks');
    expect(memberTab(memberKey('v', 'gantt'))).toBe('overview');
    const sc = src(`${SUPER}ScorecardCard.tsx`);
    expect(sc).toContain("onClick={() => setMemberTab(member, 'profile')}");
    expect(src(`${SUPER}MemberPanel.tsx`)).toContain("onClick={() => setMemberTab(member, 'tasks')}");
  });
  it('Tasks groups: waiting on his review, in progress, planned (any other open kind)', () => {
    const rows = [{ k: 'review' }, { k: 'active' }, { k: 'open' }, { k: null }, { k: 'review' }];
    const g = taskGroups(rows, (r) => r.k);
    expect([g.needs.length, g.active.length, g.planned.length]).toEqual([2, 1, 2]);
  });
});

describe('the member page wiring', () => {
  const agenda = src(`${SUPER}SuperAgenda.tsx`);
  const surface = src(`${SUPER}SuperSurface.tsx`);
  const chat = src('dashboard/src/components/sleepy/AgentSurface.tsx');
  const tabs = src(`${SUPER}usePageTabs.ts`);
  const panel = src(`${SUPER}MemberPanel.tsx`);
  it('the head switch turning an off member on opens its chat, once per flip (W2 finding)', () => {
    const eff = chat.slice(chat.indexOf('const stageMemberOnRef'), chat.indexOf('}, [stageMember, stageMemberOn, memberRefusal]);'));
    expect(eff).toContain("if (!stageMember || was.slug !== stageMember || was.on || !stageMemberOn) return;");
    expect(eff).toContain("memberRefusal.refusal === 'off'");
    expect(eff).toContain('openMemberStageRef.current(stageMember');
  });
  it('a member opens as a page like main (no dotted stage); main\'s page unchanged', () => {
    expect(chat).toContain('page={!remoteDesktop}');
    expect(chat).not.toContain('page={!stageMember && !remoteDesktop}');
  });
  it('the column\'s slots: head + tabs, no filter, no Done today; Overview after Up next; another tab replaces the lists', () => {
    const col = agenda.slice(agenda.indexOf("if (size === 'column')"), agenda.indexOf("if (size === 'small')"));
    // No head row in the column (owner 27 Nov): the panel's tab row carries the title, the day and "+".
    expect(col).not.toContain('{head ?? (');
    expect(col).toContain('{filterOn && !browsing && (');
    expect(col).toContain("{doneOn && shows('rest') && free.done.length > 0 && section('done'");
    const i = (s: string) => col.indexOf(s);
    expect(i("section('waiting'")).toBeLessThan(i("section('working'"));
    expect(i("section('working'")).toBeLessThan(i("section('super'"));
    expect(i("section('super'")).toBeLessThan(i('{afterWork}'));
    expect(i('{afterWork}')).toBeLessThan(i("section('mine'"));
    // From earlier days comes last, under Done (owner 26 Nov).
    expect(i("section('done'")).toBeLessThan(i("section('earlier'"));
    expect(i("section('earlier'")).toBeLessThan(i('{extra}'));
    expect(surface).toMatch(/head: memberSlots\.head, filter: false, done: false, afterWork: memberSlots\.afterWork,/);
    expect(surface).toContain('emptyHint: null, only: memberSlots.only,');
    expect(col).toContain('{only !== undefined ? only : browsing ? lines(true) : (');
    expect(surface).toContain('onPadAdd={memberPage ? undefined : props.onPadAdd}');
    const slots = panel.slice(panel.indexOf('export function memberPanelSlots'));
    // Overview: what needs him (review tasks), then the scorecard's parts, after Up next.
    expect(slots).toContain("afterWork: <>{place !== 'global' && tasks('overview')}{info.card?.('scorecard', 'section')}</>");
    expect(slots).toContain("<MemberTabBar slug={info.slug} member={member} tab={tab} waiting={waiting} place={place} />");
    // From another tab, a dot on Overview says Waiting on you has something (review r7).
    expect(panel).toContain("k === 'overview' && tab !== 'overview' && waiting > 0 &&");
    expect(slots).toContain("only: panel(tasks('all'))");
    expect(slots).toContain("panel(info.routines ?? info.card?.('routines', 'section'))");
    expect(slots).toContain("panel(info.profile ?? info.card?.('instructions', 'section'))");
    // No tabs for a member with no chat: the head and Profile (its approval card reachable).
    expect(slots).toContain("if (!live) return { head, afterWork: null, extra: info.profile ?? info.card?.('instructions', 'section') ?? null };");
    expect(surface).toContain('const memberTabNow = useMemberTab(memberDraftKey);');
    // Off, unapproved, opening or unreachable: head + Instructions only.
    expect(surface).toContain('!!superSession && !member.refusal, memberTabNow, memberWaiting)');
    expect(surface).toContain("state.queue.filter((q) => q.state !== 'done' && needsOwner(q)).length + taskRows.length + agendaApprovals.length");
  });
  it('Waiting on you shows this member\'s task waits only; its own cards are never under Others', () => {
    expect(surface).toContain("r.kind.startsWith('task-') && (!member || r.agent === member.slug)");
    expect(surface).toContain('!(member && isMemberCard(id))');
  });
  it('tabs remembered by slug; the panel held while he types; old member-card views never kept', () => {
    expect(surface).toContain('`dc.super.tabs:${props.vault}:m:${member.slug}`');
    expect(surface).toContain('const panelHeld = useHoldsPanel(member ? memberDraftKey : null);');
    expect(surface).toContain('holdToday: panelHeld,');
    expect(surface).toContain('keepable: member ? (cards) => !cards.some(isMemberCard) : undefined');
    expect(tabs).toMatch(/const held = !!input\.holdToday && pickKey === null && wasActive\.current === null && view\.by !== 'owner';/);
    expect(tabs).toMatch(/if \(input\.holdToday && wasActive\.current === null\) \{\s*setPickKey\('today'\);\s*if \(shownKey\) setUnseen/);
  });
  it('an old view naming a member card floats once per live record; the marker only after a clean read-back', () => {
    const f = surface.slice(surface.indexOf('const floatedRef'), surface.indexOf('const plan: StagePlan'));
    expect(f).toContain('`dc.member.page.v1:${props.vault}:${member.slug}`');
    expect(f).toMatch(/if \(!props\.page \|\| !member \|\| !superSession\) return;/);
    expect(f).toMatch(/if \(!viewNamesMemberCard\) \{\s*try \{ localStorage\.setItem\(mark, '1'\);/);
    expect(f).toMatch(/if \(floatedRef\.current === superSession\.claudeId\) return;\s*floatedRef\.current = superSession\.claudeId;\s*onLayout\(\{ view: \{ mode: 'float' \} \}\);/);
  });
  it('the ⋯ has Profile (the panel opens on Profile, C4); the switch reads "Chat · <first name>"', () => {
    expect(src(`${SUPER}SuperHeadMenu.tsx`)).toContain('data-testid="super-head-profile"');
    expect(surface).toContain('onProfile={member ? openMemberProfile : undefined}');
    expect(surface).toContain("setMemberTab(memberDraftKey, 'profile');");
    expect(surface).toContain('who={member ? <MemberStageHead info={member} onName={props.page ? openMemberProfile : undefined} /> : undefined}');
    expect(surface).toContain('todayLabel={member ? memberName.split(/\\s+/)[0] : todayLabel}');
    expect(surface).toContain("const todayLabel = todayTabLabel(t('super.today.title')");
  });
  it('the page\'s edit buttons edit in place through the gate (plan ekip-penceresi-v2, C3); leaving lets go of the drafts', () => {
    expect(chat).toContain('onOpen={opts?.onOpen} onEdit={startMemberEdit}');
    expect(chat).not.toContain('memberEditRequest');
    expect(chat).not.toContain('MemberEditHost');
    expect(chat).toContain('if (prev && prev !== leftMemberRef.current) memberDrafts.leave(prev);');
  });
});

describe('a failed read says so with a retry, never an empty or missing section (review r1: failed-read-drawn-as-empty)', () => {
  it('the shared line: the words, a status role and a Try again button', async () => {
    const { ReadFailedLine } = await import('../../dashboard/src/components/sleepy/super/TodaySection.js');
    const html = renderToStaticMarkup(createElement(I18nProvider, null,
      createElement(ReadFailedLine, { text: 'Its routines could not be read.', testId: 'member-routines-error', onRetry: () => {} })));
    expect(html).toContain('role="status"');
    expect(html).toContain('data-testid="member-routines-error"');
    expect(html).toContain('Its routines could not be read.');
    expect(html).toMatch(/<button[^>]*data-testid="member-routines-error-retry"[^>]*>Try again<\/button>/);
  });
  it('Routines: an unread list is never "No routines yet."; Tasks: a failed read keeps its section; Scorecard shares the line', () => {
    const body = src(`${SUPER}MemberCardBody.tsx`);
    const routines = body.slice(body.indexOf("if (p.variant === 'section' || p.variant === 'headline') {"));
    expect(routines.indexOf('if (!autos.data) {')).toBeGreaterThan(-1);
    expect(routines.indexOf('if (!autos.data) {')).toBeLessThan(routines.indexOf("t('superStage.member.cards.routinesEmpty')"));
    expect(routines).toContain('testId="member-routines-error" onRetry={() => void autos.refetch()}');
    const panel = src(`${SUPER}MemberPanel.tsx`);
    expect(panel.indexOf('if (!tasks && list.isError) {')).toBeGreaterThan(-1);
    expect(panel.indexOf('if (!tasks && list.isError) {')).toBeLessThan(panel.indexOf("if (mode === 'overview') {"));
    expect(panel.indexOf('if (!tasks && list.isError) {')).toBeLessThan(panel.indexOf('if (!tasks) return null;'));
    expect(panel).toContain('testId="member-tasks-error" onRetry={() => void list.refetch()}');
    expect(src(`${SUPER}ScorecardCard.tsx`)).toContain('<ReadFailedLine text={t(\'scorecard.readFailed\')} testId="sc-section-error"');
  });
});

describe('member panel sub-lines', () => {
  it('a row sub-line wraps whole parts instead of clipping mid-word (owner 26 Nov)', () => {
    const css = readFileSync(new URL('../../dashboard/src/components/sleepy/super/MemberPanel.css', import.meta.url), 'utf-8');
    const rule = css.match(/\.member-row-sub \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('flex-wrap: wrap');
    expect(rule).toContain('white-space: normal');
    expect(rule).not.toContain('overflow: hidden');
    expect(css).toMatch(/\.member-row-sub > \* \{ white-space: nowrap;/);
  });
});
