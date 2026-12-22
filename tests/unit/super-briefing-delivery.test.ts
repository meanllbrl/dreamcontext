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
import { renderToolsBlock, childToolsBlock } from '../../src/lib/super/tools-block.js';
import { delegateJobTool, isClaudeModelName } from '../../src/lib/session-id.js';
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
      // The Model table survives the Codex rewrite: its cells are what `--model` takes.
      expect(text).toMatch(/\| plan: [^|]+\| opus high( ⚡)? \| gpt-6\.3-astra high( ⚡)? \|/);
      expect(text).toMatch(/\| write: [^|]+\| sonnet medium( ⚡)? \|/);
      expect(text).toContain('`Model table` in `## Tools on this Mac`');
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
    expect(text).toContain('`Model table` in `## Tools on this Mac`');
    expect(CLAUDE_ONLY.test(toolText(superBriefing(), 'codex'))).toBe(false);
  });
});

describe('the tools block carries the Model table', () => {
  it('one column per ready tool; the codex cells are the table\'s, never the account default', () => {
    expect(toolsBlock).toContain('Model table (the ONE source of a job\'s tool and model');
    expect(toolsBlock).toContain('| row | claude | codex |');
    expect(toolsBlock).toMatch(/\| code: [^|]+\| opus medium( ⚡)? \| gpt-6\.2-sol medium( ⚡)? \|/);
  });
});

describe('a delegated job\'s tool from a Codex lead', () => {
  const codex = { DREAMCONTEXT_AGENT_TOOL: 'codex' } as NodeJS.ProcessEnv;
  it('a Claude model is a Claude child', () => {
    for (const m of ['sonnet', 'opus', 'haiku', 'fable', 'sonnet[1m]', 'claude-opus-5-5', ' Opus ']) {
      expect(isClaudeModelName(m)).toBe(true);
      expect(delegateJobTool(codex, m)).toBeUndefined();
    }
  });
  it('a Codex id, or no model, stays on Codex; Claude and a terminal inherit nothing', () => {
    expect(delegateJobTool(codex, 'gpt-6.2-sol')).toBe('codex');
    expect(delegateJobTool(codex)).toBe('codex');
    expect(delegateJobTool({} as NodeJS.ProcessEnv, 'gpt-6.2-sol')).toBeUndefined();
    expect(isClaudeModelName('gemini-helium-high')).toBe(false);
  });
});

describe('every tool\'s lead gets the tool list and the model table from the one briefing', () => {
  const file = [CHAT_SURFACE_BRIEFING, superBriefing(), toolsBlock].join('\n\n');
  const delivered: Record<'claude' | 'codex' | 'antigravity', string> = {
    // Claude reads the file itself (`--append-system-prompt-file`), byte for byte.
    claude: file,
    codex: codexDeveloperText(file),
    // Antigravity gets it with the first turn, in its own words (stdio.ts briefingOwed).
    antigravity: toolText(file.slice(0, MAX_DEVELOPER_INSTRUCTIONS), 'antigravity'),
  };
  for (const [tool, text] of Object.entries(delivered)) {
    it(`${tool}: tools with their models, the --tool/--model rule and the table`, () => {
      expect(text).toContain('## Tools on this Mac');
      expect(text).toContain('`dreamcontext super delegate --tool <tool> --model <id>');
      expect(text).toContain('gpt-6.2-sol');
      expect(text).toContain('Model table (the ONE source');
      expect(text).toMatch(/\| plan: [^|]+\| opus high( ⚡)? \| gpt-6\.3-astra high( ⚡)? \|/);
      expect(text).toMatch(/\| write: [^|]+\| sonnet medium( ⚡)? \|/);
      expect(text).toContain('`Model table` in `## Tools on this Mac`');
    });
  }
});

describe('a delegated child gets the same tool lines, to reach another tool through ask', () => {
  it('names each ready tool with its models and the ask command', () => {
    const child = childToolsBlock(toolsBlock);
    expect(child).toContain('## Other tools on this Mac');
    expect(child).toContain('`dreamcontext ask --tool <tool> --model <id>');
    expect(child).toContain('gpt-6.2-sol');
    expect(child).toContain('| row | claude | codex |');
    expect(child).not.toContain('super delegate');
    expect(childToolsBlock('')).toBe('');
  });
  it('is built at the one place every spawn composes its briefing', () => {
    const src = readFileSync('src/server/routes/agent-chat.ts', 'utf-8');
    expect(src).toContain("const childToolsSpawn = !isSuper && opts.leanMcp ? childToolsBlock(toolsBlockNow()) : '';");
  });
});

describe('a Gemini lead\'s delegated job', () => {
  const gemini = { DREAMCONTEXT_AGENT_TOOL: 'antigravity' } as NodeJS.ProcessEnv;
  it('a Claude model is a Claude child; a Gemini id or none stays on Antigravity', () => {
    expect(delegateJobTool(gemini, 'opus')).toBeUndefined();
    expect(delegateJobTool(gemini, 'gemini-helium-medium')).toBe('antigravity');
    expect(delegateJobTool(gemini)).toBe('antigravity');
  });
});
