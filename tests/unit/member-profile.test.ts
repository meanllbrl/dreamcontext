/**
 * The member panel's Profile tab and its toggle (plan ekip-penceresi-v2, C3 + C4):
 *  - every SECTION_ORDER entry has a home: Profile draws the page sections without routines and
 *    learned, in order; the Global team's place drops the project-bound ones and adds one line;
 *  - Instructions fold at 12 SOURCE lines, a fence cut open by the fold is closed;
 *  - the tabs per place (global: Overview + Profile), a stored tab the place lacks shows Overview;
 *  - the panel's open/closed is one boolean per Mac, his choice beats the width rule, and a closed
 *    panel gives the chat the whole page with no tab row;
 *  - the `from: 'team-list'` tag survives the open request and its route, never the manage request.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FOLD_LINES, SECTION_ORDER, foldText, profileSections } from '../../dashboard/src/components/aiteam/teamWindowModel.js';
import {
  MEMBER_TABS, PANEL_OPEN_KEY, memberPanelChoice, memberTabsOf, panelOpenNow, resetMemberPanelChoice, setMemberPanelOpen,
} from '../../dashboard/src/components/sleepy/super/memberTabs.js';
import { shownTab } from '../../dashboard/src/components/sleepy/super/MemberPanel.js';
import { tabOfSection } from '../../dashboard/src/components/aiteam/member/MemberEditProvider.js';
import { PAGE, memberPanelOpen, planPage } from '../../dashboard/src/components/sleepy/super/superPage.js';
import type { StageItem } from '../../dashboard/src/components/sleepy/super/superLayout.js';
import { readManageMembersDetail, readOpenAgentsDetail, routeOpenAgents } from '../../dashboard/src/lib/openAgents.js';

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

describe('Profile sections (C3 section homes)', () => {
  const base = { pending: 0, global: false, readOnly: false, place: 'project' as const };
  it('a project member: every page section except routines and learned, in SECTION_ORDER', () => {
    expect(profileSections(base)).toEqual(['instructions', 'soul', 'model', 'place', 'telegram', 'permissions', 'learning', 'files', 'delete']);
    // Every SECTION_ORDER entry has a home: Profile, or the Routines tab, or Overview.
    const homes = new Set<string>([...profileSections({ ...base, pending: 1 }), 'routines', 'learned']);
    for (const s of SECTION_ORDER) expect(homes.has(s)).toBe(true);
  });
  it('approval first only when something waits and the member is not read-only', () => {
    expect(profileSections({ ...base, pending: 2 })[0]).toBe('approval');
    expect(profileSections({ ...base, pending: 2, readOnly: true })).not.toContain('approval');
  });
  it('read-only: no Telegram, no place, no Delete; a global member has no place', () => {
    expect(profileSections({ ...base, readOnly: true })).toEqual(['instructions', 'soul', 'model', 'permissions', 'learning', 'files']);
    expect(profileSections({ ...base, global: true })).not.toContain('place');
  });
  it('the Global team place: Telegram, permissions and place are not drawn; the line comes before Delete', () => {
    const g = profileSections({ ...base, global: true, place: 'global' });
    expect(g).toEqual(['instructions', 'soul', 'model', 'learning', 'files', 'projectLine', 'delete']);
    // Read-only there (no Delete): the line still ends Profile.
    expect(profileSections({ ...base, global: true, readOnly: true, place: 'global' }).at(-1)).toBe('projectLine');
  });
  it('MemberProfile draws profileSections and the global line, in both languages', () => {
    const p = src('dashboard/src/components/aiteam/member/ProfileBody.tsx');
    expect(p).toContain('profileSections({');
    expect(p).toContain("t('aiteam.profile.projectLine')");
    const i18n = src('dashboard/src/context/I18nContext.tsx');
    expect(i18n.match(/'aiteam\.profile\.projectLine':/g)?.length).toBe(2);
    expect(i18n.match(/'superStage\.member\.panel\.tab\.profile':/g)?.length).toBe(2);
  });
});

describe('Instructions fold at source lines', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');
  it('12 lines or fewer: shown whole, no fold', () => {
    expect(FOLD_LINES).toBe(12);
    expect(foldText(lines(12))).toEqual({ shown: lines(12), lines: 12, folded: false });
    expect(foldText(lines(3) + '\n\n\n').lines).toBe(3);
  });
  it('more: the first 12 shown, N counts every source line', () => {
    const f = foldText(lines(30));
    expect(f.folded).toBe(true);
    expect(f.lines).toBe(30);
    expect(f.shown.split('\n')).toHaveLength(12);
  });
  it('a fence the fold cuts open is closed; CRLF counts as one break', () => {
    const text = ['intro', '```ts', ...Array.from({ length: 20 }, (_, i) => `x${i}`), '```'].join('\r\n');
    const f = foldText(text);
    expect(f.lines).toBe(23);
    expect(f.shown.endsWith('\n```')).toBe(true);
    expect(f.shown.match(/```/g)?.length).toBe(2);
  });
});

describe('tabs per place (C4)', () => {
  it('a project shows four tabs, the Global team two; a stored tab the place lacks shows Overview', () => {
    expect(MEMBER_TABS).toEqual(['overview', 'tasks', 'routines', 'learned', 'profile']);
    expect(memberTabsOf('project')).toEqual(MEMBER_TABS);
    expect(memberTabsOf('global')).toEqual(['overview', 'learned', 'profile']);
    expect(shownTab('routines', 'global')).toBe('overview');
    expect(shownTab('profile', 'global')).toBe('profile');
    expect(shownTab('tasks')).toBe('tasks');
  });
  it('a draft lands on the tab its section lives on', () => {
    expect(tabOfSection('routines')).toBe('routines');
    expect(tabOfSection('instructions')).toBe('profile');
    expect(tabOfSection('telegram')).toBe('profile');
  });
  it('no counts and no Overview task block in the Global team', () => {
    const panel = src('dashboard/src/components/sleepy/super/MemberPanel.tsx');
    expect(panel).toContain("const counts: Partial<Record<MemberTab, number | null>> = place === 'global' ? { learned } : { tasks, routines, learned };");
    expect(panel).toContain("afterWork: <>{place !== 'global' && tasks('overview')}<MemberFilesRow slug={info.slug} member={member} onTask={(task) => info.onTask(task)} />{info.card?.('scorecard', 'section')}</>,");
  });
  it('a tab change away from the form on screen goes through the gate', () => {
    const panel = src('dashboard/src/components/sleepy/super/MemberPanel.tsx');
    expect(panel).toContain('if (edit && cur && cur.target.slug === slug && tabOfSection(cur.target.section) !== next && !(await edit.guardAway())) return false;');
  });
});

describe('the panel toggle, one boolean per Mac (Decision 5)', () => {
  let store: Map<string, string>;
  const g = globalThis as unknown as { window?: unknown };
  let had: unknown;
  beforeEach(() => {
    store = new Map();
    had = g.window;
    g.window = { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } };
    resetMemberPanelChoice();
  });
  afterEach(() => { g.window = had; resetMemberPanelChoice(); });

  it('never chosen: the width rule decides; a choice is stored and beats it', () => {
    expect(memberPanelChoice()).toBeNull();
    expect(panelOpenNow(true)).toBe(true);
    expect(panelOpenNow(false)).toBe(false);
    setMemberPanelOpen(false);
    expect(store.get(PANEL_OPEN_KEY)).toBe('false');
    expect(panelOpenNow(true)).toBe(false);
    resetMemberPanelChoice();
    expect(memberPanelChoice()).toBe(false);
    setMemberPanelOpen(true);
    expect(panelOpenNow(false)).toBe(true);
  });
  it('a broken stored value reads as no choice', () => {
    store.set(PANEL_OPEN_KEY, 'yes');
    expect(memberPanelChoice()).toBeNull();
  });
  it('the width rule: open while the chat keeps CHAT_MIN beside Today', () => {
    expect(memberPanelOpen(1208, null)).toBe(true);
    expect(memberPanelOpen(PAGE.SWITCH_PX + 20, null)).toBe(PAGE.SWITCH_PX + 20 - PAGE.TODAY_TIGHT >= PAGE.CHAT_MIN);
    expect(memberPanelOpen(1208, false)).toBe(false);
    expect(memberPanelOpen(400, true)).toBe(true);
  });
});

describe('planPage: a member\'s closed panel', () => {
  const card = (id: string): StageItem => ({ id, kind: 'task', place: 'float', shape: 'square' } as StageItem);
  const S = { width: 1208, height: 840 };
  it('closed: the chat takes the whole page, no Today column, no tab row', () => {
    const p = planPage([], { mode: 'float' }, S, { memberPanel: false });
    expect(p.centreWidth).toBe(1208);
    expect(p.page.rect.width).toBe(0);
    expect(p.page.tabs).toBeUndefined();
  });
  it('open, or main\'s page (no member option): Today beside the chat with its tabs', () => {
    for (const opts of [{ memberPanel: true }, { memberPanel: null }, {}]) {
      const p = planPage([], { mode: 'float' }, S, opts);
      expect(p.page.rect.width).toBeGreaterThan(0);
      expect(p.page.tabs).toBeDefined();
      expect(p.centreWidth).toBe(1208 - p.page.rect.width);
    }
  });
  it('a card shown (a job) still opens a closed panel', () => {
    const p = planPage([card('job')], { mode: 'half', card: 'job' }, S, { memberPanel: false });
    expect(p.page.rect.width).toBeGreaterThan(0);
  });
});

describe('the team-list tag (C2 closer rule)', () => {
  it('survives the open request and its member route; never rides a manage request', () => {
    expect(readOpenAgentsDetail({ slug: 'ua', from: 'team-list' })).toEqual({ slug: 'ua', from: 'team-list' });
    expect(readOpenAgentsDetail({ slug: 'ua', from: 'elsewhere' })).toEqual({ slug: 'ua' });
    expect(routeOpenAgents({ slug: 'ua', from: 'team-list' })).toEqual({ to: 'member', slug: 'ua', from: 'team-list' });
    expect(readManageMembersDetail({ slug: 'ua', from: 'team-list' })).not.toHaveProperty('from');
  });
});
