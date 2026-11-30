/**
 * End review r1, class tool-rule-owner-mismatch: the dashboard reads and writes the SAME limit
 * rule the server applies to a tool (src/server/routes/agent-chat.ts `rulesOfTool`, then
 * `autoSwitchEnabled()`; `POST /agent/accounts/rules` takes only a tool with an entry).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ruleOwner, ruleWrite, type RulesResponse } from '../../dashboard/src/lib/toolRules';
import type { RuntimeTool } from '../../dashboard/src/lib/runtimeTools';

const tool = (id: string, label: string, storedIds?: string[]): RuntimeTool => ({ id, label, ready: true, capabilities: {}, accounts: [], models: [], ...(storedIds ? { storedIds } : {}) });
const TOOLS = [tool('claude', 'Claude'), tool('codex', 'Codex'), tool('gemini', 'Gemini', ['antigravity'])];
const TODAY: RulesResponse = { claude: { autoSwitch: false }, codex: { autoSwitch: true } };

describe('whose limit rule a tool follows', () => {
  it('Codex owns its rule; Gemini (either id) and the default tool follow the default tool\'s', () => {
    expect(ruleOwner('codex', TODAY, TOOLS)).toEqual({ kind: 'own', key: 'codex' });
    expect(ruleOwner('antigravity', TODAY, TOOLS)).toEqual({ kind: 'default' });
    expect(ruleOwner('gemini', TODAY, TOOLS)).toEqual({ kind: 'default' });
    expect(ruleOwner('claude', TODAY, TOOLS)).toEqual({ kind: 'default' });
    expect(ruleOwner('', TODAY, TOOLS)).toEqual({ kind: 'default' });
  });

  it('a rules file that gains an antigravity (or gemini) entry makes Gemini use its own', () => {
    const later: RulesResponse = { ...TODAY, antigravity: { autoSwitch: true } };
    expect(ruleOwner('antigravity', later, TOOLS)).toEqual({ kind: 'own', key: 'antigravity' });
    expect(ruleOwner('gemini', later, TOOLS)).toEqual({ kind: 'own', key: 'antigravity' });
    expect(ruleOwner('antigravity', { ...TODAY, gemini: { autoSwitch: true } }, TOOLS)).toEqual({ kind: 'own', key: 'gemini' });
  });

  it('before the rules arrive another tool draws no control, so a click never flips the wrong rule', () => {
    expect(ruleOwner('codex', undefined, TOOLS)).toEqual({ kind: 'unknown' });
    expect(ruleOwner('claude', undefined, TOOLS)).toEqual({ kind: 'default' });
    expect(ruleWrite({ kind: 'unknown' }, true)).toBeNull();
  });

  it('writes go to the owner: its rules entry, or the default tool\'s own switch', () => {
    expect(ruleWrite({ kind: 'own', key: 'codex' }, true)).toEqual({ path: '/agent/accounts/rules', body: { tool: 'codex', patch: { autoSwitch: true } }, refresh: ['agent-account-rules'] });
    expect(ruleWrite(ruleOwner('antigravity', TODAY, TOOLS), true)).toEqual({ path: '/agent/accounts/auto-switch', body: { enabled: true }, refresh: ['agent-claude-accounts'] });
  });

  it('a refused write is shown, never swallowed', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'lib', 'toolRules.ts'), 'utf-8');
    expect(src).toMatch(/catch \(e\) \{\s+setError\(/);
    const card = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'components', 'sleepy', 'chat', 'Banners.tsx'), 'utf-8');
    expect(card).toMatch(/detail=\{rule\.error \?/);
    const picker = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'components', 'sleepy', 'chat', 'model-picker', 'ModelPicker.tsx'), 'utf-8');
    expect(picker).toMatch(/p\.autoSwitch\?\.error && <span className="mp-switch-error" role="alert"/);
  });
});
