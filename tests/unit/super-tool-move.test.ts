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
    // Codex <-> OpenRouter (a vendor move on the same wire tool) is never in place.
    expect(pick).toMatch(/const inPlace = !vendorMove && \(chat\.mode === 'super' \|\| !fresh\);/);
    expect(pick).toMatch(/const claudeId = inPlace \? chat\.claudeId : newClaudeId\(\);/);
  });

  it('restarts the same conversation on the picked tool, with that tool\'s model and its own effort', () => {
    const branch = pick.slice(pick.indexOf('if (inPlace) {'), pick.indexOf("bindChatAgent(claudeId, '');"));
    expect(branch).toMatch(/noteChatModelPick\(claudeId, pickedModel\);/);
    expect(branch).toMatch(/resumeChatSession\(chat, undefined, '', \[\], \{ model: pickedModel, effort: '' \}\);/);
    expect(branch).toMatch(/return;/);
    // bound to the tool BEFORE the restart, so the respawn's URL carries `&tool=`
    expect(pick.indexOf('bindChatTool(claudeId, tool);')).toBeLessThan(pick.indexOf('if (inPlace) {'));
  });

  it('the restart takes the pick over the old tool\'s model and effort', () => {
    expect(surface).toMatch(/pick \? pick\.model : modelForSession\(cs\)/);
    expect(surface).toMatch(/pick \? pick\.effort : effortForSession\(cs\)/);
  });

  it('a plain chat with history continues in place too: no second tab beside it (owner 2026-12-15)', () => {
    expect(pick).not.toMatch(/admitTab\(\)/);
    expect(pick).not.toMatch(/tabs\.splice\(at \+ 1, 0, s\.id\)/);
  });
});

describe('a bridge pane whose map names a Claude conversation opens fresh on its pane', () => {
  it('a Claude transcript in the map is not a thread to protect', () => {
    expect(chat).toMatch(/isCodexThreadId\(mappedId\) && !claudeConversationExists\(mappedId\)/);
  });
});

describe('the Claude conversation a pane leaves for another tool is kept for the move back', async () => {
  const { mkdtempSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const map = await import('../../src/lib/agent-session-map.js');
  const PIN = '5800cda1-1eb6-4638-86a0-3f1a7ff77492';
  const Y = 'b2ca0456-4b79-4c5f-9c36-c824eedf5609';
  const T = '01a2769e-4cd8-7481-b0e5-3dad9644a023';
  const fresh = () => { const root = join(mkdtempSync(join(tmpdir(), 'tool-move-')), '_dream_context'); mkdirSync(join(root, 'state'), { recursive: true }); return root; };

  it('a rotated Super moved to Codex and back resumes its latest Claude conversation', () => {
    const ctx = fresh();
    map.recordAgentSession(ctx, PIN, Y);            // "New session" rotated the pin to Y
    map.notePaneLeftClaude(ctx, PIN, Y);            // the open on Codex keeps Y
    map.recordAgentSession(ctx, PIN, T);            // the bridge records its thread under the pin
    expect(map.resolveAgentSession(ctx, PIN)).toBe(T);
    expect(map.resolvePaneClaude(ctx, PIN)).toBe(Y); // survives the bridge's record
    map.recordAgentSession(ctx, PIN, T);            // every later turn keeps it too
    expect(map.resolvePaneClaude(ctx, PIN)).toBe(Y);
    map.recordAgentSession(ctx, PIN, Y);            // back on Claude, resumed Y: the note is spent
    expect(map.resolvePaneClaude(ctx, PIN)).toBe('');
  });

  it('a pane never moved has no kept conversation', () => {
    const ctx = fresh();
    map.recordAgentSession(ctx, PIN, Y);
    expect(map.resolvePaneClaude(ctx, PIN)).toBe('');
  });

  it('the Claude resume tries the kept conversation before the pin, and the bridge open keeps it first', () => {
    expect(chat).toMatch(/\[mappedId, mappedId && resumeId && !claudeConversationExists\(mappedId\) \? resolvePaneClaude\(contextRoot, resumeId\) : '', resumeId\]\.find\(/);
    expect(chat).toMatch(/if \(sandboxedBridgeTool\(bridgeTool\) && mappedId && mappedId !== resumeId && claudeConversationExists\(mappedId\)\) \{\s*notePaneLeftClaude\(contextRoot, resumeId \|\| sessionId, mappedId\);/);
  });
});
