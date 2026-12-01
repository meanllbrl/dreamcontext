/**
 * A picked element (Inspect) is a chip in the sent bubble (owner 2026-11-28: the bubble showed the
 * raw `[Selected element in your browser…]` block): the same compact chip as in the composer, his
 * words after it; the block still reaches the agent whole.
 */
import { describe, it, expect } from 'vitest';
import { inlineRuns, splitUserMediaAndPictures } from '../../dashboard/src/components/sleepy/chat/chatEntities.js';
import { pickBlock, type WebPick } from '../../dashboard/src/lib/webPick.js';

const pick: WebPick = {
  href: 'http://localhost:5173/', title: 'T', selector: 'main > button.cta', tag: 'button', attrs: { class: 'cta' },
  text: 'Start free trial', component: ['Cta'], box: { x: 1, y: 2, width: 3, height: 4 }, viewport: { width: 800, height: 600 }, crop: null,
};
const block = pickBlock(pick, 'browser', 'http://localhost:5173/');

describe('inlineRuns — a picked element', () => {
  it('with his words: the chip, then the words; no raw line', () => {
    const text = `${block}\npicture: '/v/drop/element-button.png'\n\nmake it bigger`;
    const runs = inlineRuns(text)!;
    expect(runs[0]).toMatchObject({ kind: 'element', path: '/v/drop/element-button.png' });
    expect((runs[0] as { label: string }).label).toContain('Cta');
    const rest = runs.filter((r) => r.kind === 'text').map((r) => (r as { text: string }).text).join('');
    expect(rest.trim()).toBe('make it bigger');
    expect(JSON.stringify(runs)).not.toMatch(/Selected element|selector:|box:/);
  });
  it('without words and without a picture: only the chip', () => {
    const runs = inlineRuns(block)!;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ kind: 'element', path: null });
  });
  it('the trailing picture path is not split off as a media thumbnail', () => {
    const text = `${block}\npicture: '/v/drop/element-button.png'`;
    expect(splitUserMediaAndPictures(text)).toEqual({ text, media: [] });
  });
  it('two picks and words in between', () => {
    const runs = inlineRuns(`${block}\n\nfirst\n\n${block}\n\nsecond`)!;
    expect(runs.filter((r) => r.kind === 'element')).toHaveLength(2);
  });
  it('plain text without a block stays null', () => {
    expect(inlineRuns('selector: a')).toBeNull();
  });
});

import { titleFromOwnerMessage } from '../../src/lib/chat-tab-title-nudge.js';
describe('tab title', () => {
  it('never starts from the pick block: his words name the tab', () => {
    expect(titleFromOwnerMessage(`${block}\npicture: '/v/drop/element-button.png'\n\nbunun rengi ne olmalı`)).toBe('Bunun rengi ne olmalı');
  });
});
