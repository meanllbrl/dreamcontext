/**
 * The Team window (plan ekip-penceresi-v2, C1/C2; was "Üyeleri yönet", plan-r10 1d): Telegram's
 * chat list docked at the left of the chat, and a right slot that holds the member's real chat
 * (`AgentSurface`'s stage, shown through it) or a page asked for. A source scan: the window is
 * React with query hooks all through it (root vitest has no DOM), like aiteam-page.test.ts. The
 * rendered window is scripts/verify/ekip-penceresi.mjs's job.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, 'dashboard/src', rel), 'utf-8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

const modal = code(read('components/aiteam/ManageMembersModal.tsx'));
const list = code(read('components/aiteam/TeamListColumn.tsx'));
const css = read('components/aiteam/ManageMembersModal.css');
const edgeCss = read('components/layout/columnEdge.css');

describe('the Team window as list + chat (plan ekip-penceresi-v2, C2)', () => {
  it('keeps the pinned test id, and is a page-like region: no scrim, no aria-modal, no Tab trap', () => {
    expect(modal).toContain('data-testid="manage-members-modal"');
    expect(modal).toMatch(/className="tw-window tw-dock" role="region" aria-label=\{t\('aiteam\.window\.title'\)\}/);
    expect(modal).not.toMatch(/aria-modal|mm-scrim|trapTab|focusablesIn/);
  });

  it('the window frame lets presses through to the chat; the list is a card at its left, 264 px until he drags it', () => {
    expect(css).toMatch(/\.tw-window\.tw-dock \{[^}]*grid-template-columns: var\(--tw-list-w, 264px\) minmax\(0, 1fr\);[^}]*pointer-events: none;/);
    expect(css).toMatch(/\.tw-dock > \* \{ pointer-events: auto; \}/);
    expect(css).toMatch(/\.tw-dock \.tw-tl \{[^}]*border-radius: var\(--radius-xl\) 0 0 var\(--radius-xl\);/);
    // On a member's page (the Super page drops its card gutter at 0,8,0) the chat still starts
    // where the list ends: the list never lays over the chat.
    expect(css).toContain('.project-instance[data-shell="new"][data-instance] .agent-surface.expanded[data-team-list]:has(.super-surface[data-page][data-page]) { left: var(--team-list-inset); }');
    expect(css).toContain('.project-instance[data-shell="new"]:has(.agent-surface.expanded .super-surface[data-page][data-page]) .tw-window.tw-dock { inset: 0; }');
    // The chat card starts where the list ends, through ONE value the window writes.
    expect(modal).toMatch(/const inset = fits \? listW : turn === 'chat' \? RAIL_W : 0;\s*useEffect\(\(\) => \{ setTeamListInset\(vault, inset\); \}, \[vault, inset\]\);\s*useEffect\(\(\) => \(\) => setTeamListInset\(vault, 0\), \[vault\]\);/);
    const term = read('components/sleepy/AgentTerminal.css');
    expect(term).toMatch(/\.agent-surface\.expanded\[data-team-list\] \{\s*left: calc\(var\(--space-4\) \+ var\(--team-list-inset\) - 1px\);/);
    const surface = code(read('components/sleepy/AgentSurface.tsx'));
    expect(surface).toMatch(/const teamInset = useTeamListInset\(vault \?\? ''\);/);
    expect(surface).toMatch(/data-team-list=\{teamInset > 0 \? 'true' : undefined\}/);
  });

  it('the right slot is the chat by default; a page asked for draws over it', () => {
    for (const tag of ['<TeamListColumn', '<NewMemberPage', '<OrgView']) expect(modal, tag).toContain(tag);
    // No management page and no second chat: the member's chat is AgentSurface's stage; the
    // Global team is its own window (C6), never a page here.
    expect(modal).not.toMatch(/<MemberPage\b|<AllWorkPage\b|<GlobalTeamPage\b|<DeleteDialog\b|TeamConversation|<Composer\b|ChatPane/);
    expect(modal).toMatch(/\{page && \(fits \|\| turn === 'chat'\) && <div className="tw-slot" data-testid="tw-slot">\{page\}<\/div>\}/);
    for (const f of ['member/RoutinesSection.tsx', 'member/FieldSection.tsx', 'member/MemberProfile.tsx', 'NewMemberPage.tsx', 'TeamListColumn.tsx', 'OrgChart.tsx', 'TeamApproval.tsx', 'TeamAmendments.tsx', 'TeamSyncStrip.tsx']) {
      expect(code(read(`components/aiteam/${f}`)), f).not.toMatch(/<Composer\b|<ChatPane\b|<AgentStage\b|<TeamConversation\b/);
    }
  });

  it('every request lands through ONE function; a member press is the open request, tagged', () => {
    expect(modal).toMatch(/const landing = landTeamRequest\(focus, members && !focus\.slug \? landable\(members\) : members, readLast\(vault\)\);\s*if \(!landing\) return;/);
    expect(modal).toMatch(/if \(!edit\.hydrated \|\| handled\.current === focus\.nonce\) return;/);
    expect(modal).toMatch(/void edit\.start\(landing\.edit, seed, focus\.global === true\);/);
    expect(modal).toMatch(/void go\(landing\.slot, landing\.panel\);/);
    expect(modal).toMatch(/requestOpenAgents\(\{ slug: next\.slug, from: 'team-list' \}\);/);
    expect(modal).toMatch(/onSelect=\{\(slug\) => \{ void go\(\{ kind: 'stage', slug \}\); \}\}/);
  });

  it('the gate is the instance\'s: no second store read, no second edit context', () => {
    expect(modal).toMatch(/const edit = useMemberEdit\(\);/);
    expect(modal).not.toMatch(/hydrateDrafts|EditContext\.Provider|beginDraft|flushDraft/);
    expect(modal).not.toMatch(/useState<[^>]*DraftFields/);
    // A new-member draft lands in the slot; a member's lands on its stage (the provider opens it).
    expect(modal).toMatch(/useEffect\(\(\) => register\(\(target, global\) => \{/);
    const provider = code(read('components/aiteam/member/MemberEditProvider.tsx'));
    expect(provider).toMatch(/for \(const l of \[\.\.\.landers\.current\]\.reverse\(\)\) if \(l\(target, global\)\) return;/);
    expect(provider).toMatch(/window\.localStorage\.setItem\(lastTeamKey\(vault\), slug\)/);
  });

  it('a move that replaces the form on screen asks first; the selected row follows the real stage', () => {
    expect(modal).toMatch(/if \(cur\?\.kind === 'new' && next\.kind !== 'new'\) \{\s*if \(!\(await leaveNew\(show\)\)\) return;\s*\} else if \(next\.kind !== 'stage' && \(!cur \|\| cur\.kind === 'stage'\)\) \{\s*if \(!\(await edit\.guardAway\(\)\)\) return;/);
    expect(modal).toMatch(/if \(mine && draftDirty\(held\)\) \{\s*if \(!\(await edit\.askDiscard\(held!\.target\)\)\) return false;/);
    // Leaving the new form: the next view goes up in the same tick the form closes, so the new
    // page never sees itself drawn without a form (its open effect would take the slot back).
    expect(modal).toMatch(/show\(\);\s*edit\.finish\(\);/);
    expect(modal).toMatch(/show\(\);\s*edit\.closeForm\(\);\s*return true;/);
    expect(modal).toMatch(/selected=\{slot\?\.kind === 'stage' \? edit\.stage : null\}/);
  });

  it('after a delete the next member of its group is shown, the last one leaves the empty state', () => {
    expect(modal).toMatch(/void go\(next \? \{ kind: 'stage', slug: next \} : \{ kind: 'empty' \}\);/);
    expect(modal).toMatch(/if \(!group\) return;/);
    expect(code(read('components/sleepy/AgentSurface.tsx'))).toMatch(/const leaveDeletedMember = \(\) => \{ if \(teamInset > 0\) return; setActiveSuperId\(MAIN_SUPER\); setSuperView\('super'\); \};/);
  });
});

describe('the list column (C1, drawing a1)', () => {
  it('rows: face, name, time, last line and the drawer\'s own mark', () => {
    expect(list).toContain('data-testid="manage-members-member"');
    expect(list).toMatch(/<AgentAvatar of="agent" slug=\{m\.slug\} title=\{m\.title\} hasPhoto=\{m\.hasPhoto\} size=\{36\} \/>/);
    expect(list).toMatch(/rosterTime\(m\.at, now, t\)/);
    expect(list).toMatch(/<span className="tw-who-r" data-line>\{m\.line\}<\/span>/);
    expect(list).toContain('<MemberMark m={m.ekip} />');
    expect(modal).toMatch(/const ekip = useProjectEkip\(\);/);
    expect(modal).toMatch(/windowGroups\(ekip, rows\)/);
  });
  it('Org chart and Brain sync live in ⋯; the foot shows the sync only when a row waits on him', () => {
    expect(list).toMatch(/data-testid="manage-members-org">\{t\('aiteam\.page\.org'\)\}/);
    expect(list).toMatch(/data-testid="tw-menu-sync">\{t\('aiteam\.window\.brainSync'\)\}/);
    expect(list).toMatch(/inbox\.length > 0 && <div className="tw-tl-foot"><TeamSyncStrip onToast=\{onToast\} needsOnly \/><\/div>/);
    expect(list).not.toMatch(/className=\{`tw-foot/);
    expect(code(read('components/aiteam/TeamSyncStrip.tsx'))).toMatch(/const notice = !needsOnly && sync && !sync\.active;/);
  });
  it('the global group reads "In this project too" in a project\'s list', () => {
    expect(list).toMatch(/\{scope === 'project' && <div className="tw-gcap">\{t\('aiteam\.window\.globalHere'\)\}<\/div>\}/);
  });
});

describe('narrow and keys (Decision 6)', () => {
  it('under the width the list and the chat take turns, with a back rail', () => {
    expect(modal).toMatch(/const measure = \(\) => setHostW\(host\.clientWidth - 32\);/);
    expect(modal).toMatch(/const listShown = fits \|\| turn === 'list';/);
    // The back control carries its word ("‹ Team"), and the rail is wide enough for it (JS = CSS).
    expect(modal).toContain(`data-testid="tw-back"><span aria-hidden="true">‹</span>{t('aiteam.window.backWord')}</button>`);
    expect(modal).toContain('const RAIL_W = 72;');
    expect(css).toContain('.tw-dock[data-fits="false"][data-turn="chat"] { grid-template-columns: 72px minmax(0, 1fr); }');
    expect(css).toMatch(/\.tw-back \{[^}]*white-space: nowrap;/);
  });

  it('Esc inside the chat is the chat\'s; in the list it goes to the innermost layer first', () => {
    expect(modal).toMatch(/if \(target && target !== document\.body && !root\?\.contains\(target\)\) return;/);
    expect(modal).toMatch(/if \(escBelongsToLayer\(\{/);
    expect(modal).toMatch(/expandedTrigger: !!root\?\.querySelector\('\[aria-expanded="true"\]\[aria-haspopup\]'\)/);
    expect(modal).toMatch(/window\.addEventListener\('keydown', onKey, true\)/);
    expect(modal).toMatch(/modalAbove: hasModalOpen\(document, root\),/);
    // Every modal over the window keeps Tab inside it.
    expect(code(read('components/aiteam/member/DeleteDialog.tsx'))).toMatch(/if \(e\.key === 'Tab'\) \{ trapTab\(e, boxRef\.current\); return; \}/);
    expect(code(read('lib/confirmDialog.ts'))).toMatch(/else if \(e\.key === 'Tab'\) trapTab\(e, card\);/);
    const drawerList = code(read('components/layout/newshell/TeamList.tsx'));
    expect(drawerList).toMatch(/if \(e\.key !== 'Escape' \|\| e\.defaultPrevented\) return;\s*e\.preventDefault\(\);\s*e\.stopImmediatePropagation\(\);/);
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
    const body = chrome.slice(at, chrome.indexOf('}, [activate, addTab, consumeManage, openGlobalTeam]);', at));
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
    expect(inst).toMatch(/\{manage && isActive && <m\.ManageMembersModal focus=\{manage\} onClose=\{closeManage\} \/>\}/);
    expect(inst).toMatch(/if \(isMacPhoneSurface\(\)\) return;/);
  });

  it('the Ekip lists offer it on the desktop only; the alias page and the drawer call requestManageMembers', () => {
    expect(code(read('components/layout/newshell/ChatDrawer.tsx'))).toMatch(/!phone && p\.onManage/);
    expect(code(read('components/layout/newshell/TeamList.tsx'))).toMatch(/!p\.sheet && p\.onManage/);
    expect(code(read('components/layout/WindowChrome.tsx'))).toMatch(/requestManageMembers\(/);
    expect(code(read('pages/AiTeamPage.tsx'))).toMatch(/requestManageMembers\(/);
  });
});

describe('the list is resizable and folds to photos (uye-listesi-daralt)', () => {
  it('its right edge drags or steps the width, kept in the app layout file (a relaunch keeps it)', () => {
    expect(modal).toMatch(/useState<number \| null>\(\(\) => readLayoutPrefs\(\)\.teamListWidth\)/);
    expect(modal).toMatch(/if \(keep\) writeLayoutPrefs\(\{ teamListWidth: w \}\);/);
    expect(modal).toMatch(/teamListLayout\(hostW, storedW\)/);
    // The edge only while the list is docked: the narrow window's turns (fits false) are untouched.
    expect(modal).toMatch(/\{fits && \(\s*<div className="tw-edge" role="separator"/);
    expect(modal).toMatch(/onPointerDown=\{startResize\} onKeyDown=\{onEdgeKey\}/);
    expect(edgeCss).toMatch(/\.tw-edge \{[^}]*cursor: col-resize;/);
  });

  it('photos only: faces with their mark on the corner, a line per group, search as a magnifier', () => {
    expect(modal).toMatch(/compact=\{fits && compact\} onOpenSearch=\{openSearch\}/);
    expect(list).toMatch(/className="tw-mface-mark"><MemberMark m=\{m\.ekip\} \/>/);
    expect(list).toMatch(/title=\{compact \? \(m\.slug === unsaved/);
    expect(list).toMatch(/data-testid="tw-find-open"/);
    expect(css).toMatch(/\.tw-tl--compact \.tw-grp > \*, \.tw-tl--compact \.tw-gcap, \.tw-tl--compact \.tw-who \{ display: none; \}/);
    // A folded dock clears the search (a fold or a widened window), so a hidden filter never hides members.
    expect(modal).toMatch(/useEffect\(\(\) => \{ if \(fits && compact\) setQuery\(''\); \}, \[fits, compact\]\);/);
  });

  it('a width that would undock the list is refused; the magnifier then shows the list in its turn (review r1)', () => {
    expect(modal).toMatch(/if \(hostW !== null && !teamListLayout\(hostW, w\)\.fits\) return false;/);
    expect(modal).toMatch(/apply: \(w\) => setListWidth\(w, false\)/);
    expect(read('lib/columnDrag.ts')).toMatch(/if \(o\.apply\(next\)\) w = next;/);
    expect(modal).toMatch(/if \(!setListWidth\(lastWide\.current, true\)\) \{ setPeek\(true\); setTurn\('list'\); return; \}/);
    expect(modal).toMatch(/useEffect\(\(\) => \{ if \(turn === 'chat'\) setPeek\(false\); \}, \[turn\]\);\s*const fits = docks && !peek;/);
  });
});
