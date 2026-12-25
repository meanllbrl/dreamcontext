/**
 * Wave 4b, lane T9: Chat and the whiteboard read ONE roster, the agents (`/api/agents`). Since
 * 2026-11-29 (mode-menu redesign, plan D1/D2) no normal chat starts a conversation with an agent:
 * the mode menu lists no agents, and the profile's Talk opens the member's own stage.
 *
 * The React surfaces are dashboard TSX that root vitest cannot mount (plain Node, no DOM), so they are pinned by a
 * source scan with comments stripped (prose explaining a rule never satisfies it); what renders
 * is `scripts/verify/chat-agent-picker.mjs` and `whiteboard-agent*.mjs`'s job.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHAT_MODES } from '../../src/server/chat-modes.js';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf-8');
/** Source with comments removed, so prose explaining a rule never satisfies the rule. */
const code = (p: string): string =>
  read(p).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

const D = 'dashboard/src/components';
const FILES = {
  menus: `${D}/sleepy/chat/ComposerMenus.tsx`,
  composer: `${D}/sleepy/chat/Composer.tsx`,
  surface: `${D}/sleepy/AgentSurface.tsx`,
  pickers: `${D}/whiteboard/WidgetPickers.tsx`,
  widget: `${D}/whiteboard/widgets/AgentWidget.tsx`,
  canvas: `${D}/whiteboard/WhiteboardCanvas.tsx`,
  page: 'dashboard/src/pages/WhiteboardsPage.tsx',
};


describe('Chat and the whiteboard read /api/agents, never the automations list (S3)', () => {
  it('no surface of this lane reads useAutomations any more', () => {
    for (const [name, path] of Object.entries(FILES)) {
      expect(code(path), name).not.toMatch(/\buseAutomations\b|\bAutomationSummary\b/);
    }
  });

  it('every surface that lists agents reads useAgents', () => {
    for (const path of [FILES.composer, FILES.pickers, FILES.widget]) {
      expect(code(path), path).toMatch(/\buseAgents\(/);
    }
  });

  it('conversation asks the CHAT verdict, never the old automation approval', () => {
    for (const path of [FILES.pickers, FILES.widget]) {
      const src = code(path);
      expect(src, path).toMatch(/approvedForChat/);
      expect(src, path).not.toMatch(/\.approved\b(?!For)/);
      expect(src, path).not.toMatch(/approvedToRun/);
    }
  });

  it('every face in Chat and on the board is the agent route\'s', () => {
    for (const path of [FILES.menus, FILES.pickers, FILES.widget]) {
      const avatars = code(path).match(/<AgentAvatar\b[^>]*\/>/g) ?? [];
      expect(avatars.length, path).toBeGreaterThan(0);
      for (const a of avatars) expect(a, path).toMatch(/of="agent"/);
    }
  });

  it('an unapproved agent offers its Agents page, never an approve command or the Automations page', () => {
    for (const path of [FILES.pickers, FILES.widget]) {
      const src = code(path);
      expect(src, path).toMatch(/requestOpenAgents\(\{\s*slug/);
      expect(src, path).not.toMatch(/kind:\s*'automation'/);
      expect(src, path).not.toMatch(/Approve it in Automations/);
      expect(src, path).not.toMatch(/useApproveAgent/);
    }
  });

  it('the mode menu lists no agents: no roster read, no Agents section, no Manage agents (plan D1)', () => {
    const src = code(FILES.menus);
    expect(src).not.toMatch(/\buseAgents\(|AgentList|onAgentPick|ChatAgentPick|agents\.picker\.manage|requestOpenAgents/);
    // The whiteboard picker still names an unapproved agent (the key is kept for it).
    expect(code(FILES.pickers)).toMatch(/agents\.picker\.unapproved/);
  });

  it('the board makes no agent of its own: New agent and Edit go to the Agents page', () => {
    expect(code(FILES.canvas)).not.toMatch(/AgentDialog/);
    // The create flow is the Agents page's; the board only presets itself as the new agent's home.
    expect(code(FILES.canvas)).toMatch(/requestOpenAgents\(\{\s*create:\s*true,\s*whiteboard:\s*boardSlug\s*\}\)/);
    expect(code(FILES.widget)).not.toMatch(/AgentDialog|whiteboard\.agent\.edit/);
  });
});

describe('Talk opens the member\'s own stage, never a normal chat tab (plan D2, C4)', () => {
  const surface = code(FILES.surface);
  const profile = code('dashboard/src/components/agents/AgentProfilePanel.tsx');
  const team = code('dashboard/src/components/aiteam/TeamPanel.tsx');

  it('AgentSurface no longer listens for a talk request nor opens an agent chat tab', () => {
    expect(surface).not.toMatch(/TALK_TO_AGENT|talkToAgent|openAgentChat|pickChatAgent|talkRequest/);
  });

  it('the only new agent bindings left are the member stage and restore/resume of a saved one', () => {
    const binds = surface.match(/bindChatAgent\([^)]*\)/g) ?? [];
    // restore (savedAgent), resume (meta.agent), the member stage (ensureSuperSession), and a
    // plain chat clearing its binding (''). On the phone, a stored chat opened by a tap (kept.agent)
    // and one opened before its roster was read (m.agent) take the saved one too.
    expect(binds.length).toBeGreaterThan(0);
    for (const b of binds) expect(b).toMatch(/bindChatAgent\((m\.sessionId, savedAgent|meta\.claudeId, meta\.agent \?\? ''|session, member|claudeId, ''|past\.id, kept\.agent \?\? ''|m\.claudeId, m\.agent)\)/);
  });

  it('the profile\'s Talk calls the host\'s onTalk, ungated, and the team panel hands it team.onTalk', () => {
    expect(profile).toMatch(/onTalk: \(slug: string\) => void;/);
    expect(profile).toMatch(/const talk = \(\) => \{\s*onTalk\(slug\);\s*\};/);
    expect(profile).not.toMatch(/requestTalkToAgent|talkFailed|setTalking|openAgentSurface/);
    const btn = profile.slice(profile.indexOf('onClick={talk}'), profile.indexOf('</button>', profile.indexOf('onClick={talk}')));
    expect(btn).not.toMatch(/disabled=/);
    expect(team).toMatch(/onTalk=\{team\?\.onTalk \?\? \(\(s\) => requestOpenAgents\(\{ slug: s \}\)\)\}/);
  });

  it('`agent` is not a chat mode', () => {
    expect(CHAT_MODES as readonly string[]).not.toContain('agent');
  });
});
