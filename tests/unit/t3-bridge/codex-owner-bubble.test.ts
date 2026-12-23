/**
 * A Codex Super's owner bubble never shows the blocks the server adds after his words
 * (`<owner-msg>`, `<owner-language>`, `<super-tools>`, …). The Codex bridge sends his words and the
 * blocks as one text, so every reader of a Codex rollout cuts them, the way a Claude replay drops
 * the separate parts that start with `<` (2026-12-21, seen live on a Codex Super).
 */
import { describe, expect, it } from 'vitest';
import { parseCodexRolloutHistory, firstCodexUserText, splitServerBlocks } from '../../../src/lib/t3-bridge/codex-history.js';
import { codexRolloutToClaudeJsonl } from '../../../src/lib/codex-rollout.js';
import { parseTranscriptHistory } from '../../../src/lib/transcript-history.js';

const BLOCKS = '<owner-msg ref="h9r26k"/><owner-language> He writes English. Every word you write to him in this turn is English. </owner-language>'
  + '<super-tools fp=5054079e2e17>\n## Tools on this Mac <!-- fp=5054079e2e17 -->\nStart one with `dreamcontext super delegate --tool <tool>`\n</super-tools>';

const userLine = (text: string): string => JSON.stringify({
  timestamp: '2026-12-21T07:31:10.000Z',
  type: 'response_item',
  payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }], internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.text'] } },
});

describe('splitServerBlocks', () => {
  it('cuts the server blocks glued to his words', () => {
    expect(splitServerBlocks(`selam${BLOCKS}`)).toEqual({ words: 'selam', blocks: BLOCKS });
    expect(splitServerBlocks(`two lines\nof his${BLOCKS}`).words).toBe('two lines\nof his');
  });

  it('keeps what he typed himself', () => {
    for (const t of ['plain words', 'a <b>bold</b> tag at the end', 'a <div> left open', '<owner-msg/> leads, so it is not after his words', 'x <owner-language> unclosed']) {
      expect(splitServerBlocks(t).words).toBe(t);
    }
    // A tag of his in the middle stays: only whole blocks that reach the end are the server's.
    expect(splitServerBlocks(`see <live-context>x</live-context> here${BLOCKS}`).words).toBe('see <live-context>x</live-context> here');
  });
});

describe('a Codex Super history', () => {
  const raw = [userLine(`Read the model id, then run the delegate.${BLOCKS}`), userLine('no blocks here')].join('\n');

  it('the pane reader shows only his words', () => {
    const users = parseCodexRolloutHistory(raw).filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text);
    expect(users).toEqual(['Read the model id, then run the delegate.', 'no blocks here']);
    expect(firstCodexUserText(raw)).toBe('Read the model id, then run the delegate.');
  });

  it('the Claude-shape translation drops them by the same rule a Claude replay uses', () => {
    const items = parseTranscriptHistory(codexRolloutToClaudeJsonl(raw)).filter((i) => i.kind === 'user');
    expect(items.map((i) => (i as { text: string }).text)).toEqual(['Read the model id, then run the delegate.', 'no blocks here']);
  });
});
