/**
 * A card answer is the owner's turn (plan hafiza-en-iyi, step I1): the note he typed is his words,
 * the card's question and the option he picked are what the turn is about. Before, the `[super `
 * head made the whole turn server text: no recall, no rules, no skill line. The fixtures name a
 * fictional shop.
 */
import { describe, expect, it } from 'vitest';
import { cardAnswer, ownerWords, promptAbout, promptOwnerText, recallQuery, recallTurn } from '../../src/lib/agents/team-roster.js';
import { promptSurface } from '../../src/lib/rules-delivery.js';
import { superAnswerText, superUnclearText, unclearMessage } from '../../src/lib/super/answer.js';

const Q = 'Which paper should holiday gift wrap use?';
const item = { id: 'q-c9', kind: 'super' as const, sessionId: 's1' };

describe('a card answer read as a turn', () => {
  it('a pick with a note: the note is his words, the question and pick are the about', () => {
    const p = `${superAnswerText(item as never, [{ question: Q }], { [Q]: 'Recycled kraft' }, { [Q]: 'only for the holiday orders' })}\n<owner-msg ref="c9c9c9"/>`;
    expect(cardAnswer(p)).toEqual({ words: 'only for the holiday orders', about: `${Q} → Recycled kraft` });
    expect(ownerWords(p)).toBe('only for the holiday orders');
    expect(promptAbout(p)).toBe(`${Q} → Recycled kraft`);
    const turn = recallTurn(p);
    expect(turn?.words).toBe('only for the holiday orders');
    expect(turn?.about).toBe(`${Q} → Recycled kraft`);
    expect(turn?.search).toContain('Recycled kraft');
    expect(promptSurface(p)).toBe('owner');
  });

  it('a tap with no note: no words of his, but the turn still recalls on the card and is his', () => {
    const p = superAnswerText(item as never, [{ question: Q }], { [Q]: 'Recycled kraft' });
    expect(promptOwnerText(p)).toBeNull();
    expect(recallQuery(p)).toBeNull();
    const turn = recallTurn(p);
    expect(turn).not.toBeNull();
    expect(turn?.words).toBe('');
    expect(turn?.about).toBe(`${Q} → Recycled kraft`);
    expect(promptSurface(p)).toBe('owner');
  });

  it('several questions, one left blank: each question with its pick, the blank one bare', () => {
    const Q2 = 'Ship the bundle this week?';
    const p = superAnswerText(item as never, [{ question: Q }, { question: Q2 }], { [Q]: 'Red satin' });
    expect(promptAbout(p)).toBe(`${Q} → Red satin\n${Q2}`);
  });

  it("a child's escalated question: the pick alone is the about, never the word 'answer'", () => {
    const p = superAnswerText({ id: 'q-c10', kind: 'question', sessionId: 'child-1' } as never, [{ question: 'x' }], { x: 'Use the kraft paper' }, { x: 'and tell the packer' });
    expect(cardAnswer(p)).toEqual({ words: 'and tell the packer', about: 'Use the kraft paper' });
  });

  it('"Unclear, ask again" with words: what he wrote is his words; with none, nothing to search', () => {
    const said = superUnclearText({ id: 'q-c11' }, unclearMessage(['what paper do we stock']));
    expect(cardAnswer(said)).toEqual({ words: 'what paper do we stock', about: '' });
    expect(recallTurn(said)?.words).toBe('what paper do we stock');
    const bare = superUnclearText({ id: 'q-c12' }, unclearMessage([]));
    expect(cardAnswer(bare)).toEqual({ words: '', about: '' });
    expect(recallTurn(bare)).toBeNull();
    expect(promptSurface(bare)).toBe('owner');
  });

  it('quotes and escapes inside a pick survive; the server lines after it are never read', () => {
    const p = `${superAnswerText(item as never, [{ question: 'Label text?' }], { 'Label text?': 'Say "thank you"\non two lines' })}\n<owner-language> He writes English. </owner-language>`;
    expect(promptAbout(p)).toBe('Label text? → Say "thank you"\non two lines');
    expect(ownerWords(p)).toBe('');
  });

  it('any other prompt is not a card answer, and a Super event stays server text', () => {
    expect(cardAnswer('which paper do we use for gift wrap')).toBeNull();
    expect(cardAnswer('[super event] batch\nsomething')).toBeNull();
    expect(cardAnswer('note: [super answer] item=q-1\nUser has answered your questions: "a"="b".')).toBeNull();
    expect(ownerWords('[super event] batch\nsomething')).toBeNull();
  });
});
