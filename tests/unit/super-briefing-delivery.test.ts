/**
 * The Super briefing reaches a Codex or Antigravity lead whole, and it tells that lead to pick the
 * model table's Claude row (owner cdbfuz + uzjy4r, 2026-12-20: a Codex Super started every plan on
 * gpt-6.3-astra high while sonnet and opus were ready). One briefing file feeds every tool
 * (agent-chat.ts); these tests hold what each tool's delivery does to it.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CHAT_SURFACE_BRIEFING } from '../../src/server/chat-surface.js';
import { superBriefing, superMemberBriefing, SUPER_MODE_HEADING } from '../../src/server/chat-modes.js';
import { codexLaunchArgs, MAX_DEVELOPER_INSTRUCTIONS } from '../../src/lib/t3-bridge/launch.js';
import { toolNote, toolText, CLAUDE_ONLY } from '../../src/lib/tool-text.js';
import { renderToolsBlock } from '../../src/lib/super/tools-block.js';
import { inheritedJobTool, isClaudeModelName } from '../../src/lib/session-id.js';
import type { ToolInfo } from '../../src/lib/t3-bridge/registry.js';

const dir = mkdtempSync(join(tmpdir(), 'dc-super-delivery-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const tools: ToolInfo[] = [
  { tool: 'claude', label: 'Claude', installed: true, signedIn: true, nodeOk: true, ready: true, defaultModel: null, models: [] },
  { tool: 'codex', label: 'Codex', installed: true, signedIn: true, nodeOk: true, ready: true, defaultModel: 'gpt-6.3-astra', models: [
    { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
  ] },
];
const toolsBlock = renderToolsBlock(tools);
/** A team block the size of a big AI Team: what pushed the tools block past the old 60k cut. */
const bigTeam = `## Your AI Team <!-- fp=000000000000 -->\n${'- `member`: a long description of a member and its field.\n'.repeat(500)}`;

/** What a Codex lead reads: the developer instructions the bridge passes to `codex app-server`. */
function codexDeveloperText(briefing: string): string {
  const f = join(dir, `b-${Math.random().toString(36).slice(2)}.md`);
  writeFileSync(f, briefing);
  const arg = codexLaunchArgs({ briefingFile: f, note: toolNote('codex') });
  const m = /developer_instructions=(".*")'$/s.exec(arg);
  expect(m).not.toBeNull();
  return JSON.parse(m![1]!.replace(/'\\''/g, "'")) as string;
}

describe('the Super briefing on Codex', () => {
  for (const [name, brief] of [
    ['main lead', superBriefing()],
    ['member Super', superMemberBriefing({ slug: 'doc', title: 'Doc', field: 'memory' })],
  ] as const) {
    it(`${name}: arrives whole, its team and tools tail too`, () => {
      const text = codexDeveloperText([CHAT_SURFACE_BRIEFING, brief, bigTeam, toolsBlock].join('\n\n'));
      expect(text).toContain(SUPER_MODE_HEADING);
      expect(text).toContain('## Lead, do not do');
      expect(text).toContain('dreamcontext super delegate');
      expect(text).toContain('## Your AI Team');
      expect(text).toContain('## Tools on this Mac');
      // The table's rows survive the Codex rewrite: they are what `--model` takes.
      expect(text).toMatch(/plans `opus` `high`/);
      expect(text).toMatch(/chores `sonnet` `medium`/);
      expect(text).toContain('These rows are Claude models whatever tool YOU run on');
      // The Codex note no longer tells a lead to leave a delegated child's model unset.
      expect(text).toContain('`dreamcontext super delegate --model <name>`');
      expect(text).toContain('there they ARE the model, a Claude child');
    });
  }

  it('a briefing as big as today\'s is under the cut, with room', () => {
    const today = [CHAT_SURFACE_BRIEFING, superBriefing(), bigTeam, toolsBlock].join('\n\n');
    expect(today.length).toBeLessThan(MAX_DEVELOPER_INSTRUCTIONS / 2);
  });

  it('Antigravity reads the same file through the same cut (its first turn)', () => {
    const stdio = readFileSync('src/lib/t3-bridge/stdio.ts', 'utf-8');
    expect(stdio).toMatch(/readFileSync\(args\.briefingFile, 'utf-8'\)\.slice\(0, MAX_DEVELOPER_INSTRUCTIONS\)/);
    const text = toolText(superBriefing(), 'antigravity');
    expect(text).toContain('These rows are Claude models whatever tool YOU run on');
    expect(CLAUDE_ONLY.test(toolText(superBriefing(), 'codex'))).toBe(false);
  });
});

describe('the tools block names the default tool', () => {
  it('says a Claude row while Claude is ready, whatever tool the lead runs on', () => {
    expect(toolsBlock).toContain("Which tool when he names none: the model table's row, a Claude model while `claude` is ready below");
    expect(toolsBlock).toContain('never its default by habit');
  });
});

describe('a delegated job\'s tool from a Codex lead', () => {
  const codex = { DREAMCONTEXT_AGENT_TOOL: 'codex' } as NodeJS.ProcessEnv;
  it('a Claude model is a Claude child', () => {
    for (const m of ['sonnet', 'opus', 'haiku', 'fable', 'sonnet[1m]', 'claude-opus-5-5', ' Opus ']) {
      expect(isClaudeModelName(m)).toBe(true);
      expect(inheritedJobTool(codex, m)).toBeUndefined();
    }
  });
  it('a Codex id, or no model, stays on Codex; Claude and a terminal inherit nothing', () => {
    expect(inheritedJobTool(codex, 'gpt-6.2-sol')).toBe('codex');
    expect(inheritedJobTool(codex)).toBe('codex');
    expect(inheritedJobTool({} as NodeJS.ProcessEnv, 'gpt-6.2-sol')).toBeUndefined();
    expect(isClaudeModelName('gemini-helium-high')).toBe(false);
  });
});
