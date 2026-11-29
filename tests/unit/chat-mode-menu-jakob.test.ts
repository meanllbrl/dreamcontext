/**
 * The mode menu redesign (owner 2026-11-29, direction A, plan `tmp/super/mod-secici/plan.md`):
 * one list of four modes like Claude's model menu, one "Bypass permissions" switch, no agents,
 * and a chip that says one word (a bolt before it while THIS session runs in bypass).
 *
 * Rendered with react-dom/server (root vitest has no DOM). The click itself is driven end to end
 * by `scripts/verify/chat-composer-ui.mjs`; here the click's expression is pinned by source.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ t: (k: string) => k, locale: 'en', setLocale: () => {} }),
}));

const { ModeMenu, ModeTrigger, bypassNoteLines } = await import('../../dashboard/src/components/sleepy/chat/ComposerMenus.js');
const { CHAT_MODE_ROWS } = await import('../../dashboard/src/lib/chatModes.js');

type Perm = 'auto' | 'bypass';
const menu = (over: Partial<{ mode: string; permission: Perm; projectPermission: Perm; bypassReloads: boolean; hidePermission: boolean }> = {}) =>
  renderToStaticMarkup(createElement(ModeMenu, {
    mode: (over.mode ?? 'basic') as never,
    onModeChange: () => {},
    permission: over.permission ?? 'auto',
    projectPermission: over.projectPermission,
    onPermissionChange: () => {},
    bypassReloads: over.bypassReloads ?? true,
    hidePermission: over.hidePermission ?? false,
    close: () => {},
  }));
const chip = (over: Partial<{ mode: string; agent: string; agentName: string; permissionMode: Perm; member: boolean }> = {}) =>
  renderToStaticMarkup(createElement(ModeTrigger, {
    mode: (over.mode ?? 'basic') as never,
    agent: over.agent ?? '',
    agentName: over.agentName ?? '',
    hasPhoto: false,
    permissionMode: over.permissionMode ?? 'auto',
    memberLabel: over.member ? createElement('span', { className: 'aiteam-autonomy' }, 'Autonomy: Balanced') : undefined,
    open: false,
    onToggle: () => {},
  }));
/** The text a reader sees: tags out, entities decoded enough for these strings. */
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
const read = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf-8');

describe('criterion 1: four modes and the switch, no agents', () => {
  const out = menu();
  it('exactly the four mode rows', () => {
    expect(out.match(/role="menuitemradio"/g)).toHaveLength(CHAT_MODE_ROWS.length);
    expect(CHAT_MODE_ROWS.map((r) => r.name)).toEqual(['Basic', 'Planner', 'Developer', 'Train Me']);
  });
  it('one Bypass permissions switch, a menuitemcheckbox', () => {
    expect(out.match(/role="menuitemcheckbox"/g)).toHaveLength(1);
    expect(text(out)).toContain('Bypass permissions');
  });
  it('no Agents section, no Claude row, no Manage agents, no Permission segment', () => {
    const words = text(out);
    for (const gone of ['Agents', 'Manage agents', 'Claude', 'Permission ', 'Auto']) expect(words).not.toContain(gone);
    expect(out).not.toMatch(/data-agent=|chat-cmp-segment|chat-cmp-permrow/);
  });
});

describe('criterion 2: every row says what it does, one check, one list', () => {
  it('each row shows name, version and its one line; no "Modes" heading', () => {
    const out = menu();
    for (const row of CHAT_MODE_ROWS) {
      expect(out).toContain(`>${row.name}<`);
      expect(out).toContain(`>${row.version}<`);
      expect(out).toContain(`>${row.insight}<`);
    }
    expect(out).not.toContain('chat-cmp-grouplabel');
    expect(text(out)).not.toMatch(/\bModes\b/);
  });
  it.each(['basic', 'plan', 'develop', 'train'])('the check sits only on the chosen row (%s)', (mode) => {
    const out = menu({ mode });
    expect(out.match(/class="chat-cmp-pickrow-check"/g)).toHaveLength(1);
    expect(out.match(/chat-cmp-pickrow-checkslot/g)).toHaveLength(CHAT_MODE_ROWS.length);
    expect(out.match(/aria-checked="true"[^>]*class="chat-cmp-pickrow is-mode is-active"/g)).toHaveLength(1);
  });
  it('the list scrolls inside its wrapper and the switch sits outside it (pinned)', () => {
    const out = menu();
    const scroll = out.indexOf('chat-cmp-modemenu-scroll');
    const lastRow = out.lastIndexOf('chat-cmp-pickrow is-mode');
    const sw = out.indexOf('chat-cmp-bypass"');
    expect(scroll).toBeGreaterThan(-1);
    expect(lastRow).toBeGreaterThan(scroll);
    expect(sw).toBeGreaterThan(lastRow);
    const css = read('dashboard/src/components/sleepy/chat/composer.css');
    expect(css).toMatch(/\.chat-cmp-modemenu-scroll \{[^}]*margin: -2px -6px;[^}]*padding: 2px 0;[^}]*overflow-x: hidden;/);
    expect(css).toMatch(/\.chat-cmp-bypass \{[^}]*flex: none;/);
  });
  it('each mode description fits one short line (the 328px menu)', () => {
    for (const row of CHAT_MODE_ROWS) expect(row.insight.length, row.id).toBeLessThanOrEqual(40);
  });
});

describe('criterion 3: the chip says one word', () => {
  it('auto: the mode name only, no bolt, no version, no permission word', () => {
    const out = chip();
    expect(text(out)).toBe('Basic');
    expect(out).not.toContain('chat-cmp-modetrigger-bypass');
    expect(out).toMatch(/aria-label="Basic\. Mode Basic 1\.0, permission auto"/);
  });
  it('bypass: a bolt before the name, the readout in aria-label and title', () => {
    const out = chip({ mode: 'plan', permissionMode: 'bypass' });
    expect(text(out)).toBe('Planner');
    expect(out).toMatch(/<svg class="chat-cmp-modetrigger-bypass"[^>]*aria-hidden="true"/);
    expect(out.indexOf('chat-cmp-modetrigger-bypass')).toBeLessThan(out.indexOf('>Planner<'));
    const version = CHAT_MODE_ROWS.find((r) => r.id === 'plan')!.version;
    expect(out).toContain(`aria-label="Planner. Mode Planner ${version}, permission bypass"`);
    expect(out).toContain(`title="Planner. Mode Planner ${version}, permission bypass"`);
    expect(text(out)).not.toMatch(/bypass|auto|\d\.\d/);
  });
  it('an agent-bound chat: face and name (+ mode when not Basic), never the bolt', () => {
    const basic = chip({ agent: 'funnel-watch', agentName: 'Funnel Watch', permissionMode: 'bypass' });
    expect(text(basic)).toBe('Funnel Watch');
    expect(basic).not.toContain('chat-cmp-modetrigger-bypass');
    expect(basic).toMatch(/aria-label="Funnel Watch\. Agent Funnel Watch, mode Basic 1\.0"/);
    const dev = chip({ agent: 'funnel-watch', agentName: 'Funnel Watch', mode: 'develop' });
    expect(text(dev)).toBe('Funnel Watch · Developer');
  });
  it('a member chat keeps its autonomy label and shows no bolt', () => {
    const out = chip({ agent: 'masa', agentName: 'Masa', permissionMode: 'bypass', member: true });
    expect(out).toContain('Autonomy: Balanced');
    expect(out).not.toContain('chat-cmp-modetrigger-bypass');
  });
  it('the bolt is an SVG in warning ink, never the colour emoji, and no container query hides it', () => {
    const out = chip({ permissionMode: 'bypass' });
    expect(out).not.toContain('⚡');
    const css = read('dashboard/src/components/sleepy/chat/composer.css');
    expect(css).toMatch(/\.chat-cmp-modetrigger-bypass \{[^}]*color: var\(--color-warning-ink\);/);
    expect(css).not.toMatch(/@container[^{]*\{[^}]*chat-cmp-modetrigger-bypass/);
  });
});

describe('criterion 4: the switch and its note (plan D6)', () => {
  it('the switch shows THIS session\'s state', () => {
    expect(menu({ permission: 'bypass' })).toMatch(/role="menuitemcheckbox" aria-checked="true"/);
    expect(menu({ permission: 'auto' })).toMatch(/role="menuitemcheckbox" aria-checked="false"/);
  });
  it('the note is the switch\'s description (aria-describedby on one wrapper)', () => {
    const out = menu({ permission: 'auto', projectPermission: 'bypass' });
    const id = out.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    expect(out).toContain(`id="${id}" class="chat-cmp-bypassnote"`);
    expect(out.match(/class="chat-cmp-permnote"/g)).toHaveLength(2);
  });
  it.each<[string, Parameters<typeof bypassNoteLines>[0], string[]]>([
    ['off, Claude', { permission: 'auto', projectPermission: 'auto', bypassReloads: true }, ['Turning it on reloads this chat, and new chats start in bypass.']],
    ['off, Codex', { permission: 'auto', projectPermission: 'auto', bypassReloads: false }, ['Turning it on applies now, and new chats start in bypass.']],
    ['on', { permission: 'bypass', projectPermission: 'bypass', bypassReloads: true }, ['Turning it off applies now; new chats start without bypass.']],
    ['off, default already bypass', { permission: 'auto', projectPermission: 'bypass', bypassReloads: true }, ['Turning it on reloads this chat.', 'New chats already start in bypass.']],
    ['on, default already auto', { permission: 'bypass', projectPermission: 'auto', bypassReloads: false }, ['Turning it off applies now.', 'New chats already start without bypass.']],
    ['no project value', { permission: 'auto', bypassReloads: true }, ['Turning it on reloads this chat.']],
    ['no project value, on', { permission: 'bypass', bypassReloads: true }, ['Turning it off applies now.']],
  ])('%s', (_name, input, lines) => {
    expect(bypassNoteLines(input)).toEqual(lines);
    const out = menu({ permission: input.permission, projectPermission: input.projectPermission, bypassReloads: input.bypassReloads });
    for (const line of lines) expect(text(out)).toContain(line);
  });
  it('no switch and no note where it would do nothing: member, agent, peer card', () => {
    const out = menu({ hidePermission: true });
    expect(out).not.toMatch(/menuitemcheckbox|chat-cmp-bypass|chat-cmp-permnote/);
    const composer = read('dashboard/src/components/sleepy/chat/Composer.tsx');
    expect(composer).toMatch(/hidePermission=\{hidePermission \|\| !!agent\}/);
    expect(composer).toMatch(/bypassReloads=\{!session\.tool && !idle\}/);
    expect(read('dashboard/src/components/sleepy/chat/PeerSessionCard.tsx')).toMatch(/\n\s*hidePermission\n/);
  });
  it('a pane with no process (landing, parked) reads the value its click writes', () => {
    // The transcript stub's `bypass` is a fixed false: the switch must not read it there, or it
    // shows off forever and every click sends `bypass` (end review r1, Major).
    const pane = read('dashboard/src/components/sleepy/ChatPane.tsx');
    expect(pane).toMatch(/conv\.permissionMode === 'bypassPermissions' : \(idleBypass \?\? session\.bypass\)/);
    expect(pane).toMatch(/idle=\{idleBypass !== undefined\}/);
    expect(read('dashboard/src/components/sleepy/ChatPaneHost.tsx')).toMatch(/\n\s*idleBypass,\n/);
    // The landing's click writes the project default; a parked tab's writes its roster entry.
    expect(read('dashboard/src/components/sleepy/ChatLanding.tsx')).toMatch(/idleBypass=\{permissionMode === 'bypass'\}/);
    expect(read('dashboard/src/components/sleepy/ParkedChat.tsx')).toMatch(/idleBypass=\{bypass\}/);
    expect(read('dashboard/src/components/sleepy/AgentSurface.tsx')).toMatch(/<ParkedChat[\s\S]{0,1500}bypass=\{activeMeta\.bypass\}/);
    // Project default bypass on the landing: the switch is on, and one click turns it off.
    const on = menu({ permission: 'bypass', projectPermission: 'bypass', bypassReloads: false });
    expect(on).toMatch(/role="menuitemcheckbox" aria-checked="true"/);
    expect(text(on)).toContain('Turning it off applies now; new chats start without bypass.');
    // Nothing runs yet: the note never promises to reload a chat.
    expect(text(menu({ permission: 'auto', projectPermission: 'auto', bypassReloads: false }))).not.toContain('reloads');
  });
  it('a click toggles this session and closes, as the segment did', () => {
    const menus = read('dashboard/src/components/sleepy/chat/ComposerMenus.tsx');
    expect(menus).toMatch(/onClick=\{\(\) => \{ onPermissionChange\(on \? 'auto' : 'bypass'\); close\(\); \}\}/);
  });
});
