/**
 * Plan hafiza-v2-ayar, lane C: the dashboard's chat-mode menu and Sleep button prompt on both
 * memories. V1 rows and prompt are 8a99127b4's; V2 are the current ones. chatModes.ts has no
 * imports, so it is loaded directly; sleepAgent.ts imports the vault context, so its literals are
 * read as text (the way sleep-prompt-mirror.test.ts reads them).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHAT_MODE_ROWS, CHAT_MODE_ROWS_V1, chatModeRow, chatModeRows,
} from '../../../dashboard/src/lib/chatModes';

const sleepAgentSource = readFileSync(join(__dirname, '..', '..', '..', 'dashboard', 'src', 'lib', 'sleepAgent.ts'), 'utf-8');

/** Reconstruct the concatenated string literal `export const <name> = '…' + '…';`. */
function literal(name: string): string {
  const start = sleepAgentSource.indexOf(`export const ${name} =`);
  if (start < 0) throw new Error(`${name} not found`);
  const end = sleepAgentSource.indexOf(';', sleepAgentSource.indexOf("consolidated.'", start));
  const body = sleepAgentSource.slice(sleepAgentSource.indexOf('=', start) + 1, end);
  return [...body.matchAll(/'((?:[^'\\]|\\.)*)'/g)]
    .map((m) => m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\'))
    .join('');
}

/** 8a99127b4's dashboard SLEEP_AGENT_PROMPT, byte for byte. */
const V1_PROMPT =
  'Think hard. Run a full dreamcontext memory consolidation ("sleep") for THIS project ' +
  'now, fully autonomously — do NOT ask any questions. Follow the project\'s dreamcontext ' +
  'sleep flow: pin the epoch with `dreamcontext sleep start`, reconcile the task / changelog ' +
  '/ knowledge / feature files to current truth (prefer updating existing entities over ' +
  'creating new ones), then close the cycle with `dreamcontext sleep done "<one-paragraph ' +
  'summary>"` (add --product-ran when sleep-product ran) to reset the debt. ' +
  'I am explicitly requesting the sub-agent fan-out: dispatch ' +
  'the sleep specialists as PARALLEL sub-agents via the Agent tool (sleep-tasks + sleep-state ' +
  'always; sleep-product and sleep-learn only when their signals fire ' +
  '(sleep-product: knowledge/feature/research signals, or `sleep start` reports automation ' +
  'output or app findings; ' +
  'sleep-learn: learning is enabled and a thesis is due)), ' +
  'each on the model `sleep start` prints for it and with the sleep packet paths it prints (the specialists read the packet instead of rebuilding their input), ' +
  'do NOT run those passes inline in your own ' +
  'context. When finished, reply with a SHORT Markdown summary of what was consolidated.';

describe('chat-mode rows on both memories', () => {
  it('V1 shows 8a99127b4\'s versions, V2 the current ones', () => {
    expect(CHAT_MODE_ROWS_V1.map((r) => [r.id, r.version])).toEqual([
      ['basic', '1.0'], ['plan', '2.5'], ['develop', '2.0'], ['train', '0.1'],
    ]);
    expect(CHAT_MODE_ROWS.map((r) => [r.id, r.version])).toEqual([
      ['basic', '1.0'], ['plan', '2.6'], ['develop', '2.1'], ['train', '0.2'],
    ]);
  });

  it('only the versions differ: same ids, names, insights, chips and order', () => {
    const strip = (rows: typeof CHAT_MODE_ROWS) => rows.map(({ version: _v, ...rest }) => rest);
    expect(strip(CHAT_MODE_ROWS_V1)).toEqual(strip(CHAT_MODE_ROWS));
  });

  it('the pickers choose by version; the old one-argument call stays V2', () => {
    expect(chatModeRows(1)).toBe(CHAT_MODE_ROWS_V1);
    expect(chatModeRows(2)).toBe(CHAT_MODE_ROWS);
    expect(chatModeRow('plan', 1).version).toBe('2.5');
    expect(chatModeRow('plan', 2).version).toBe('2.6');
    expect(chatModeRow('plan').version).toBe('2.6');
    expect(chatModeRow('nope' as never, 1).id).toBe('basic');
  });
});

describe('the Sleep button prompt on both memories', () => {
  it('V1 is 8a99127b4\'s four-specialist fan-out, byte for byte', () => {
    expect(literal('SLEEP_AGENT_PROMPT_V1')).toBe(V1_PROMPT);
    expect(V1_PROMPT).not.toMatch(/\n/);
  });

  it('V1 mirrors the server\'s V1 prompt (lane A\'s copy in src/lib/memory-v1/sleep-prompt.ts)', async () => {
    const server = await import('../../../src/lib/memory-v1/sleep-prompt.js');
    expect(literal('SLEEP_AGENT_PROMPT_V1')).toBe(server.SLEEP_AGENT_PROMPT);
  });

  it('V2 stays the one-coordinator prompt', () => {
    const v2 = literal('SLEEP_AGENT_PROMPT');
    expect(v2).toContain('sleep-coordinator');
    expect(v2).not.toContain('sleep-tasks');
    expect(v2).not.toBe(V1_PROMPT);
  });

  it('the picker returns V1 for a V1 project and V2 otherwise', () => {
    expect(sleepAgentSource).toMatch(
      /export function sleepAgentPrompt\(version: 1 \| 2\): string \{\n\s+return version === 2 \? SLEEP_AGENT_PROMPT : SLEEP_AGENT_PROMPT_V1;/,
    );
  });
});
