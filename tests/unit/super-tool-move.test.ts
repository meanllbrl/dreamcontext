/**
 * A Super Agent moved to another tool from its model picker (field 2026-12-15, Second-brain):
 * the picker's cross-tool switch minted a NEW conversation id in `super` mode, the server refused
 * it as a second Super (HTTP 409 on the upgrade), and the pane sat on "Reconnecting…" forever.
 * The Super now moves IN PLACE (its own id, restarted on the tool), and a pane moving from Claude
 * to a bridge tool is not held back by its Claude conversation in the tab map.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const surface = readFileSync(new URL('../../dashboard/src/components/sleepy/AgentSurface.tsx', import.meta.url), 'utf-8');
const chat = readFileSync(new URL('../../src/server/routes/agent-chat.ts', import.meta.url), 'utf-8');

describe('a Super moved to another tool keeps its one conversation id', () => {
  const pick = surface.slice(surface.indexOf('const pickChatTool = useCallback'), surface.indexOf('The `bypass` segment'));

  it('keeps the Super\'s own id instead of minting a second Super', () => {
    expect(pick).toMatch(/const superMove = chat\.mode === 'super';/);
    expect(pick).toMatch(/const claudeId = superMove \? chat\.claudeId : newClaudeId\(\);/);
  });

  it('restarts the same conversation on the picked tool, with that tool\'s model and its own effort', () => {
    const branch = pick.slice(pick.indexOf('if (superMove) {'), pick.indexOf("bindChatAgent(claudeId, '');"));
    expect(branch).toMatch(/noteChatModelPick\(claudeId, pickedModel\);/);
    expect(branch).toMatch(/resumeChatSession\(chat, undefined, '', \[\], \{ model: pickedModel, effort: '' \}\);/);
    expect(branch).toMatch(/return;/);
    // bound to the tool BEFORE the restart, so the respawn's URL carries `&tool=`
    expect(pick.indexOf('bindChatTool(claudeId, tool);')).toBeLessThan(pick.indexOf('if (superMove) {'));
  });

  it('the restart takes the pick over the old tool\'s model and effort', () => {
    expect(surface).toMatch(/pick \? pick\.model : modelForSession\(cs\)/);
    expect(surface).toMatch(/pick \? pick\.effort : effortForSession\(cs\)/);
  });

  it('a plain chat still opens a new conversation (unchanged)', () => {
    expect(pick).toMatch(/if \(!fresh && !superMove && !admitTab\(\)\) return;/);
  });
});

describe('a bridge pane whose map names a Claude conversation opens fresh on its pane', () => {
  it('a Claude transcript in the map is not a thread to protect', () => {
    expect(chat).toMatch(/isCodexThreadId\(mappedId\) && !claudeConversationExists\(mappedId\)/);
  });
});
