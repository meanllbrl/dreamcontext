/**
 * The Team window (plan ai-team-alt-ekranlar; was "Üyeleri yönet", plan-r10 1d): a list and ONE
 * page per member, members of all projects too, NO chat pane, and "Open chat" opens the member's stage. A source scan:
 * the modal is React with query hooks all through it (root vitest has no DOM), like
 * aiteam-page.test.ts. The rendered modal is scripts/verify/super-members.mjs's job.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, 'dashboard/src', rel), 'utf-8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

const modal = code(read('components/aiteam/ManageMembersModal.tsx'));

describe('the Team window (plan ai-team-alt-ekranlar, Decision 2)', () => {
  it('keeps the pinned test id, and is a page-like region: no scrim, no aria-modal, no Tab trap', () => {
    expect(modal).toContain('data-testid="manage-members-modal"');
    expect(modal).toMatch(/className="tw-window" role="region" aria-label=\{t\('aiteam\.window\.title'\)\}/);
    expect(modal).not.toMatch(/aria-modal|mm-scrim|trapTab|focusablesIn/);
    const css = read('components/aiteam/ManageMembersModal.css');
    expect(css).toMatch(/\.tw-window \{\s*position: absolute;\s*inset: var\(--space-3\);/);
    expect(css).toMatch(/grid-template-columns: 248px minmax\(0, 1fr\);/);
    expect(css).toMatch(/\.tw-col \{ max-width: 640px; \}/);
  });

  it('hosts the list and ONE page: member, new member, global, org chart', () => {
    for (const tag of ['<TeamWindowList', '<MemberPage', '<NewMemberPage', '<GlobalTeamPage', '<OrgView', '<DeleteDialog']) {
      expect(modal, tag).toContain(tag);
    }
    const list = code(read('components/aiteam/TeamWindowList.tsx'));
    expect(list).toContain('<TeamSyncStrip');
    expect(list).toContain('<MemberMark m={m.ekip} />');
    expect(list).toContain('data-testid="manage-members-member"');
    // Its marks come from the drawer's own rows, so they add up to the Team row's mark.
    expect(modal).toMatch(/const ekip = useProjectEkip\(\);/);
    expect(modal).toMatch(/windowGroups\(ekip, rows\)/);
  });

  it('has NO chat pane: no composer, no conversation, no stage, no run drawer', () => {
    expect(modal).not.toMatch(/TeamConversation|AgentStage|stageSession|RunFoot|TeamRoster|<Composer|ChatPane|AgentConversation/);
    for (const f of ['member/MemberPage.tsx', 'member/MemberHead.tsx', 'member/RoutinesSection.tsx', 'member/FieldSection.tsx', 'NewMemberPage.tsx', 'GlobalTeamPage.tsx', 'TeamWindowList.tsx', 'OrgChart.tsx', 'TeamApproval.tsx', 'TeamAmendments.tsx', 'TeamSyncStrip.tsx']) {
      expect(code(read(`components/aiteam/${f}`)), f).not.toMatch(/<Composer\b|<ChatPane\b|<AgentStage\b|<TeamConversation\b/);
    }
  });

  it('"Open chat" passes the leave guard, closes the window and opens the member\'s stage', () => {
    expect(code(read('components/aiteam/member/MemberHead.tsx'))).toMatch(/t\('aiteam\.manage\.openChat'\)/);
    expect(modal).toMatch(/void leave\(\{ kind: 'empty' \}, \(\) => \{ onClose\(\); requestOpenAgents\(\{ slug \}\); \}\);/);
  });

  it('unsaved text lives in the draft store, read once before any kept line or gate answer', () => {
    expect(modal).toMatch(/hydrateDrafts\(vault, \{\s*load: \(\) => api\.get<\{ settings: unknown \}>\('\/team-draft'\)\.then\(\(r\) => r\.settings\),\s*save: \(values\) => api\.put\('\/team-draft', \{ settings: values \}\),/);
    expect(modal).toMatch(/void flushDraft\(vault\);/);
    expect(modal).not.toMatch(/useState<[^>]*DraftFields/);
    // The request waits for the store and the roster (planRequest answers null until it has loaded).
    expect(modal).toMatch(/if \(!hydrated \|\| handled\.current === focus\.nonce\) return;\s*const plan = planRequest\(focus, members, getDraft\(vault\)\);\s*if \(!plan\) return;/);
  });

  it('every edit start passes ONE gate, and a refused put lands on the kept draft and asks', () => {
    expect(modal).toMatch(/const answer = beginDraft\(vault, target\);\s*const held = getDraft\(vault\);\s*const step = startStep\(answer, held\);/);
    expect(modal).toMatch(/if \(!\(await askDiscard\(held\.target\)\)\) return;/);
    expect(modal).toMatch(/if \(!ok\) void startEdit\(target\);\s*return ok;/);
    // A new request on the open window re-targets through leave; the first one lands at once.
    expect(modal).toMatch(/if \(first\) land\(\);\s*else void leave\(plan\.view, land\);/);
  });

  it('moves inside the window ask first only while the form on screen holds unsaved text', () => {
    expect(modal).toMatch(/const onScreen = !!held && !!cur && sameTarget\(held\.target, cur\.target\);\s*if \(onScreen && leaveAsks\(held, next, cur\.target\)\)/);
  });

  it('after a delete the next member of its group is selected, the last one leaves the empty state', () => {
    expect(modal).toMatch(/const next = nextAfterDelete\(group, plan\.slug\);/);
    expect(modal).toMatch(/setView\(next \? \{ kind: 'member', slug: next \} : \{ kind: 'empty' \}\);/);
  });
});

describe('focus and Esc (Decision 5a)', () => {
  it('focus moves in on open and back to the opener; Esc goes to the innermost layer first', () => {
    expect(modal).toMatch(/rootRef\.current\?\.querySelector<HTMLElement>\('input, button'\)\?\.focus\(\);/);
    expect(modal).toMatch(/return \(\) => \{ if \(opener\?\.isConnected\) opener\.focus\(\); \};/);
    expect(modal).toMatch(/if \(escBelongsToLayer\(\{/);
    expect(modal).toMatch(/expandedTrigger: !!root\?\.querySelector\('\[aria-expanded="true"\]\[aria-haspopup\]'\)/);
    expect(modal).toMatch(/window\.addEventListener\('keydown', onKey, true\)/);
    // A modal over the window (the delete dialog, an in-app confirm) owns Esc: one rule, no per-dialog flag.
    expect(modal).toMatch(/modalAbove: hasModalOpen\(document, root\),/);
    expect(modal).not.toMatch(/e\.key !== 'Escape' \|\| deleteFor/);
    // Every modal over the window keeps Tab inside it.
    expect(code(read('components/aiteam/member/DeleteDialog.tsx'))).toMatch(/if \(e\.key === 'Tab'\) \{ trapTab\(e, boxRef\.current\); return; \}/);
    expect(code(read('lib/confirmDialog.ts'))).toMatch(/else if \(e\.key === 'Tab'\) trapTab\(e, card\);/);
    const list = code(read('components/layout/newshell/TeamList.tsx'));
    expect(list).toMatch(/if \(e\.key !== 'Escape' \|\| e\.defaultPrevented\) return;\s*e\.preventDefault\(\);\s*e\.stopImmediatePropagation\(\);/);
  });

  it('trapTab still wraps at both ends (the phone sheet keeps it)', async () => {
    const { trapTab, focusablesIn } = await import('../../dashboard/src/components/aiteam/focusTrap.js');
    const focused: string[] = [];
    const el = (id: string) => ({ id, hasAttribute: () => false, getAttribute: () => null, focus: () => { focused.push(id); } }) as unknown as HTMLElement;
    const a = el('a'); const b = el('b'); const c = el('c');
    const root = { querySelectorAll: () => [a, b, c], contains: (n: unknown) => n === a || n === b || n === c };
    expect(focusablesIn(root).map((x) => (x as unknown as { id: string }).id)).toEqual(['a', 'b', 'c']);
    let prevented = 0;
    const ev = (shiftKey: boolean) => ({ shiftKey, preventDefault: () => { prevented += 1; } });
    trapTab(ev(false), root, c);
    // No control to reach (all disabled while it works): Tab stays on the modal itself.
    let boxFocused = 0;
    const box = { querySelectorAll: () => [], contains: () => true, focus: () => { boxFocused += 1; } };
    const before = prevented;
    trapTab(ev(false), box, null);
    expect(prevented).toBe(before + 1);
    expect(boxFocused).toBe(1);
    prevented = before;
    trapTab(ev(true), root, a);
    trapTab(ev(false), root, b);
    trapTab(ev(false), root, { id: 'outside' } as unknown as Element);
    expect(focused).toEqual(['a', 'c', 'a']);
    expect(prevented).toBe(3);
    expect(focusablesIn(null)).toEqual([]);
  });
});

describe('the navigation closer (C10)', () => {
  const inst = code(read('ProjectInstance.tsx'));
  const shell = code(read('components/layout/Shell.tsx'));

  it('Shell reports its place from its own effect, in both shells', () => {
    expect(shell).toMatch(/useEffect\(\(\) => \{\s*if \(!isActive\) return;\s*onPlaceRef\.current\?\.\(\{ page: activePage, chatOpen, item: itemOnPage\?\.id \?\? null \}\);/);
    expect(inst).toMatch(/onPrepared=\{handlePrepared\} onPlace=\{onPlace\}/);
  });

  it('a place change against the baseline closes it; the open that navigates moves the baseline once', () => {
    expect(inst).toMatch(/baselineRef\.current = manageNonce === null \? null : \{ key: placeRef\.current, nonce: manageNonce, moved: false, at: Date\.now\(\) \};/);
    expect(inst).toMatch(/if \(!base \|\| base\.key === key\) return;/);
    expect(inst).toMatch(/if \(!base\.moved && Date\.now\(\) - base\.at < OPEN_NAVIGATES_MS\) \{ baselineRef\.current = \{ \.\.\.base, key, moved: true \}; return; \}\s*setManage\(null\);/);
    expect(inst).toMatch(/useEffect\(\(\) => \{ if \(!isActive\) setManage\(null\); \}, \[isActive\]\);/);
  });

  it('a landing intent, a page intent and a History pick on the bus close it', () => {
    expect(inst).toMatch(/useInstanceEvent<DrawerIntent>\(DRAWER_INTENT_EVENT, \(intent\) => \{ if \(intentCloses\(intent\)\) onClose\(\); \}\);/);
    expect(inst).toMatch(/useInstanceEvent\(DRAWER_PAGE_EVENT, \(\) => onClose\(\)\);/);
    expect(inst).toMatch(/useInstanceEvent\(OPEN_SESSION_EVENT, \(\) => onClose\(\)\);/);
    expect(inst).toMatch(/\{manage && isActive && <ManageCloser onClose=\{closeManage\} \/>\}/);
  });
});

describe('a project not on screen: queued, never a timer (end review Major 4)', () => {
  const chrome = code(read('components/layout/WindowChrome.tsx'));
  const inst = code(read('ProjectInstance.tsx'));

  it('"Üyeleri yönet" for another project is queued per project and taken by its instance once active', () => {
    const at = chrome.indexOf('const manageMembers = useCallback');
    const body = chrome.slice(at, chrome.indexOf('}, [activate, addTab, consumeManage]);', at));
    expect(body).not.toMatch(/requestAnimationFrame|setTimeout/);
    expect(body).toMatch(/setPendingManage\(\(prev\) => \(\{ \.\.\.prev, \[target\]: \{ nonce/);
    expect(body).toMatch(/if \(!intentLands\(result, !!tab && !tab\.cold\)\) consumeManage\(target, nonce\)/);
    expect(chrome).toMatch(/pendingManage=\{pendingManage\[p\.vault\] \?\? null\}/);
    expect(inst).toMatch(/if \(pendingManage === null \|\| !isActive\) return;\s*onManageConsumed\?\.\(vault, pendingManage\.nonce\);\s*const \{ nonce: _nonce, \.\.\.detail \} = pendingManage;\s*openManage\(detail\);/);
  });

  it('the ChromeApi exposes queueDrawerIntent: the drawer\'s own per-project pending-intent path', () => {
    expect(chrome).toMatch(/queueDrawerIntent\(vault: string, intent: DrawerIntent\): void;/);
    expect(chrome).toMatch(/queueDrawerIntent: \(\) => \{\},/);
    expect(chrome).toMatch(/queueDrawerIntent: \(vault: string, intent: DrawerIntent\) => \{ void trackedIntent\(vault, intent\); \}/);
    // A project's Ekip list (a global member's row too) opens it in that project through the same queue (`pick` -> onIntent).
    expect(code(read('components/layout/newshell/ChatDrawer.tsx'))).toMatch(/onOpen=\{\(m\) => openMember\(teamOpen\.vault, m\)\}/);
    expect(chrome).toMatch(/onIntent=\{\(vault, intent\) => void trackedIntent\(vault, intent\)\}/);
  });
});

describe('where it is opened from', () => {
  it('ProjectInstance mounts it for the active project only, never on a phone', () => {
    const inst = code(read('ProjectInstance.tsx'));
    expect(inst).toMatch(/\{manage && isActive && <ManageMembersModal focus=\{manage\} onClose=\{closeManage\} \/>\}/);
    expect(inst).toMatch(/if \(isMacPhoneSurface\(\)\) return;/);
  });

  it('the Ekip lists offer it on the desktop only; the alias page and the drawer call requestManageMembers', () => {
    expect(code(read('components/layout/newshell/ChatDrawer.tsx'))).toMatch(/!phone && p\.onManage/);
    expect(code(read('components/layout/newshell/TeamList.tsx'))).toMatch(/!p\.sheet && p\.onManage/);
    expect(code(read('components/layout/WindowChrome.tsx'))).toMatch(/requestManageMembers\(/);
    expect(code(read('pages/AiTeamPage.tsx'))).toMatch(/requestManageMembers\(/);
  });
});
