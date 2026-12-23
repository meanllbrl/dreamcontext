/**
 * The Global team window (plan ekip-penceresi-v2, C6 + C7): the same list + chat as a project's
 * Team, over the hidden machine vault `__global__`, in front of every project while it is shown.
 * Pure checks where the logic is pure; source pins where the behaviour is wiring.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memberTabsOf } from '../../dashboard/src/components/sleepy/super/memberTabs';
import { landTeamRequest, type WindowMember } from '../../dashboard/src/components/aiteam/teamWindowModel';
import { GLOBAL_TEAM_VAULT } from '../../dashboard/src/lib/openAgents';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, 'dashboard/src', rel), 'utf-8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

const chrome = code(read('components/layout/WindowChrome.tsx'));
const instance = code(read('components/aiteam/GlobalTeamInstance.tsx'));
const surface = code(read('components/sleepy/AgentSurface.tsx'));
const modal = code(read('components/aiteam/ManageMembersModal.tsx'));
const list = code(read('components/aiteam/TeamListColumn.tsx'));
const project = code(read('ProjectInstance.tsx'));

const wm = (slug: string, extra: Partial<WindowMember> = {}): WindowMember => ({
  slug, title: slug, role: '', hasPhoto: false, global: true, readOnly: false, ekip: null, line: '', at: null, ...extra,
} as WindowMember);

describe('the Global team window', () => {
  it('runs on the hidden machine vault, with its own cache, bus, bridge and edit gate', () => {
    expect(GLOBAL_TEAM_VAULT).toBe('__global__');
    expect(instance).toMatch(/<VaultProvider vault=\{GLOBAL_TEAM_VAULT\} instanceId="global-team" isActive=\{shown\} bus=\{bus\}>/);
    expect(instance).toContain('<OpenAgentsBridge onManage={onManage} />');
    expect(instance).toMatch(/<MemberEditProvider>\s*<AgentSurface memberOnly=\{memberOnly\} \/>/);
    expect(instance).toContain('<ManageMembersModal scope="global" focus={focus} onClose={onExit} />');
  });

  it('every open prepares (or repairs) the home first; the first time says so, a failure says why with Try again', () => {
    expect(instance).toMatch(/api\.post<\{ ready: boolean \}>\('\/global-team\/open', \{\}\)/);
    expect(instance).toContain("t('aiteam.window.globalPreparing')");
    expect(instance).toContain("t('aiteam.window.globalFailed').replace('{why}', phase.why)");
    expect(instance).toContain('data-testid="global-team-retry"');
  });

  it('is never the window\'s active vault: the project instances stand down while it is shown', () => {
    // The Threads window (2649a1c78) stands the projects down the same way.
    expect(chrome).toContain('isActive={p.vault === activeVault && !globalShown && !threadsShown}');
    expect(chrome).not.toMatch(/setActiveState\(GLOBAL_TEAM_VAULT\)|activate\(GLOBAL_TEAM_VAULT\)/);
    expect(chrome).toContain('<GlobalTeamInstance shown={globalShown} nonce={globalNonce} onExit={leaveGlobalTeam} />');
  });

  it('the side menu\'s Global team row opens it, and the row reads as current', () => {
    expect(chrome).toMatch(/if \(opts\?\.section === 'global'\) \{ openGlobalTeam\(\); return; \}/);
    expect(chrome).toContain('globalOn={globalShown}');
    expect(code(read('components/layout/newshell/ChatDrawer.tsx'))).toContain("current={p.globalOn === true} onOpen={() => p.onManage?.(null, { section: 'global' })}");
    // A Global team request raised inside a project reaches the same window.
    expect(project).toMatch(/if \(detail\.section === 'global' && globalTeamRef\.current\) \{ setManage\(null\); globalTeamRef\.current\(\); return; \}/);
  });

  it('a press on any project place returns to that project', () => {
    for (const fn of ['const goToPlace = useCallback', 'const stepTo = useCallback', 'const switchTo = useCallback']) {
      const at = chrome.indexOf(fn);
      expect(at, fn).toBeGreaterThan(-1);
      expect(chrome.slice(at, at + 200), fn).toContain('setGlobalShown(false)');
    }
    const tracked = chrome.slice(chrome.indexOf('const trackedIntent = useCallback'));
    expect(tracked.slice(0, 700)).toMatch(/if \(!target\) return queueDrawerIntent\(vault, intent\);\s*setGlobalShown\(false\);/);
  });

  it('a project\'s Team pressed with the Global window in front waits for that project (never the Global bridge)', () => {
    const at = chrome.indexOf('const manageMembers = useCallback');
    const body = chrome.slice(at, chrome.indexOf('}, [activate, addTab, consumeManage, openGlobalTeam]);', at));
    // The Threads window (2649a1c78) is a second overlay the request waits behind the same way.
    expect(body).toMatch(/const fromGlobal = globalShownRef\.current \|\| threadsShownRef\.current;\s*setGlobalShown\(false\);\s*setThreadsShownState\(false\);/);
    expect(body).toMatch(/if \(target === activeRef\.current && !fromGlobal\) \{ requestManageMembers\(ask\); return; \}/);
    expect(chrome).toMatch(/const globalShownRef = useRef\(false\);\s*globalShownRef\.current = globalShown;/);
  });

  it('the title bar says "Global team" with no project tabs', () => {
    const bar = code(read('components/layout/newshell/TitleBar.tsx'));
    expect(bar).toContain("data-testid=\"ns-global-title\">{t('aiteam.window.globalTitle')}");
    // The page tabs are portalled by the ACTIVE project instance only; none is active then.
    expect(code(read('components/layout/newshell/NewShellControls.tsx'))).toMatch(/const under = !isActive && threadsShown && !!vault && vault === activeVault;[\s\S]*if \(!isActive && !under\) return null;/);
  });

  it('its member panel has Overview, Learned and Profile only', () => {
    expect(memberTabsOf('global')).toEqual(['overview', 'learned', 'profile']);
    expect(memberTabsOf('project')).toEqual(['overview', 'tasks', 'routines', 'learned', 'profile']);
    expect(surface).toContain("const memberPlace: 'project' | 'global' = vault === GLOBAL_TEAM_VAULT ? 'global' : 'project';");
  });

  it('the chat head reads "Global team ›" and "No project"; the composer\'s chip too', () => {
    const head = code(read('components/sleepy/super/MemberStage.tsx'));
    expect(head).toContain("const general = info.place === 'global';");
    expect(head).toContain("<span className=\"super-member-global super-member-noproject\" data-testid=\"super-member-noproject\">{t('aiteam.window.noProject')}</span>");
    expect(head).toMatch(/\{!general && global && info\.vault && \(/);
    const shelf = code(read('components/sleepy/chat/PinShelf.tsx'));
    expect(shelf).toMatch(/if \(vault === GLOBAL_TEAM_VAULT\) \{\s*return <span className="pin-inline" data-testid="composer-noproject">/);
  });

  it('the list shows the global members only, no org chart; its empty state makes a global member', () => {
    expect(modal).toMatch(/return scope === 'global' \? \{ \.\.\.all, project: \[\] \} : all;/);
    expect(modal).toContain('<TeamListColumn scope={scope}');
    expect(modal).toContain("t(scope === 'global' ? 'aiteam.window.globalEmpty' : 'aiteam.window.noMembers')");
    expect(modal).toContain("onClick={() => newMember(scope === 'global')}");
    // No ⋯ and no sync foot in the Global window: org chart and brain sync are a project's.
    expect(list).toMatch(/\{scope === 'project' && \(\s*<div className="tw-menu-wrap">/);
    expect(list).toContain("const syncWaits = syncOn && (");
    expect(list).toContain(': syncOn && inbox.length > 0 && <div className="tw-tl-foot">');
    expect(list).toMatch(/\{orgShown && <button type="button" role="menuitemradio"/);
  });

  it('lands on the member last talked to, else the first waiting, else the first (Decision 8)', () => {
    const members = [wm('ada'), wm('cce', { ekip: { asking: 1 } as never }), wm('bo')];
    expect(landTeamRequest({}, members, 'bo')?.slot).toEqual({ kind: 'stage', slug: 'bo' });
    expect(landTeamRequest({}, members, null)?.slot).toEqual({ kind: 'stage', slug: 'cce' });
    expect(landTeamRequest({}, [], null)?.slot).toEqual({ kind: 'empty' });
  });

  it('members only: never the main Super or a plain pane; a fall back lands on a member instead', () => {
    expect(surface).toMatch(/memberOnly\?: \{ onNoMember\(\): void \} \| null;/);
    expect(surface).toMatch(/if \(!onlyMembers\) return;\s*if \(superView !== 'super'\) setSuperView\('super'\);\s*if \(activeSuperId === MAIN_SUPER\) noMemberRef\.current\?\.\(\);\s*else if \(!expanded\) setExpanded\(true\);/);
    expect(surface).toContain("data-member-only={onlyMembers ? (activeSuperId === MAIN_SUPER ? 'empty' : 'member') : undefined}");
    expect(read('components/sleepy/AgentTerminal.css')).toContain('.agent-surface[data-member-only="empty"] { visibility: hidden; }');
    // The window's answer: a landing again (Decision 8), through the list's one landing function.
    expect(instance).toMatch(/onNoMember: \(\) => \{ seq\.current \+= 1; setFocus\(\{ nonce: seq\.current \}\); \}/);
    // No main Super there, so no first read to ask about (the home refuses it: no 403 in its log).
    // Nor a phone over Mac mode, and only the app's own window (the owner key) asks (pwa-liquid-glass).
    expect(surface).toMatch(/if \(!vault \|\| isMobile \|\| isMacPhoneSurface\(\) \|\| !canSpawn \|\| memberOnly !== null\) return undefined;\s*let live = true;(?:\s*\/\/[^\n]*)*\s*void ownerKey\(\)\.then\(\(key\) => \{\s*if \(!key \|\| !live\) return;\s*scopedApi\.ownerGet<\{ pending\?: boolean \}>\('\/super\/first-read'\)/);
  });

  it('the stage clips but can never be scrolled sideways (a focus scroll cut the chat head)', () => {
    const block = read('components/sleepy/super/SuperSurface.css').match(/\n\.super-surface \{[^}]*\}/)?.[0] ?? '';
    expect(block).toContain('overflow: clip;');
    expect(block).not.toMatch(/overflow:\s*hidden/);
  });

  it('while the Global team or the Threads window is in front ONE side-menu row reads as current: its own', () => {
    const drawer = code(read('components/layout/newshell/ChatDrawer.tsx'));
    const row = code(read('components/layout/newshell/GlobalTeamRow.tsx'));
    // The drawer's own selected look (`.is-sel` is styled; `.ns-dr-entry.is-cur` is not).
    expect(row).toContain("className={`ns-dr-row ns-dr-entry${current ? ' is-sel' : ''}`}");
    expect(drawer).toContain('const ownWindowOn = p.globalOn === true || p.threadsOn === true;');
    expect(drawer).toContain('const litOf = (row: DrawerProjectRow): boolean => row.active && !ownWindowOn;');
    expect(drawer).toContain('const unlit = (c: DrawerChild): DrawerChild => (ownWindowOn &&');
    expect(drawer).not.toMatch(/ns-dr-proj\$\{row\.active/);
    expect(drawer).toContain("aria-current={litOf(row) ? 'true' : undefined}");
    // Over a page (back, a notification) the sidebar is the whole one: the projects-only sidebar
    // has no Threads or Global team row, so nothing would be selected.
    expect(code(read('components/layout/WindowChrome.tsx'))).toMatch(/sidebarMode\(\{ onChat: [^,]*\|\| globalShown \|\| threadsShown, /);
    // Its chats, Super and Team rows are not lit either.
    expect(drawer).toMatch(/const child = \(row: DrawerProjectRow, c0: DrawerChild\) => \{\s*const c = unlit\(c0\);/);
  });

  it('the retired pages are gone', () => {
    for (const f of ['components/aiteam/GlobalTeamPage.tsx', 'components/aiteam/AllWorkPage.tsx', 'components/aiteam/member/MemberPage.tsx', 'components/aiteam/member/MemberHead.tsx']) {
      expect(existsSync(join(ROOT, 'dashboard/src', f)), f).toBe(false);
    }
  });
});

describe('a member is born in the Global team as a global member only', () => {
  const agents = code(readFileSync(join(ROOT, 'src/server/routes/agents.ts'), 'utf-8'));
  it('the create route refuses a project scope in the hidden home', () => {
    expect(agents).toMatch(/if \(body\.scope !== 'global' && reservedVaultAtPath\(projectRoot\)\) throw new AutomationError\('Only a global member can be made in the Global team\.'\);\s*registerProject\(projectRoot\);/);
  });
});
