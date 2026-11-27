/**
 * Task bekleyen-sonra C7: `shownQuestion` drops the ` (options: …)` segment from a question's
 * list and banner words. The server copy and the dashboard mirror run one fixture table, so the
 * two never drift.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { shownQuestion as serverShown } from '../../src/lib/super/question-text.js';
import { shownQuestion as dashShown } from '../../dashboard/src/lib/questionText.js';

const CASES: Array<[string | undefined | null, string]> = [
  [undefined, ''],
  [null, ''],
  ['', ''],
  ['Ship the Acme fix today?', 'Ship the Acme fix today?'],
  ['Ship the Acme fix today? (options: Yes / No)', 'Ship the Acme fix today?'],
  ['Which colour? (options: Green / Pink)\nIts card says: pick one', 'Which colour?\nIts card says: pick one'],
  ['Keep (the old one) as is?', 'Keep (the old one) as is?'],
  ['A (options: x) then more words', 'A (options: x) then more words'],
  // A card asking several questions joins them with a newline; the options follow the last (review r1).
  ['First?\nSecond? (options: a | b)', 'First?\nSecond?'],
  ['First?\nSecond? (options: a | b)\nIts card says: pick', 'First?\nSecond?\nIts card says: pick'],
  ['Line (options: a)\nmore words', 'Line (options: a)\nmore words'],
  ['Ödeme ekranı mı? (options: Evet / Hayır)', 'Ödeme ekranı mı?'],
];

describe('shownQuestion (C7)', () => {
  it.each(CASES)('%j', (input, want) => {
    expect(serverShown(input)).toBe(want);
    expect(dashShown(input)).toBe(want);
  });

  it('both copies keep one body', () => {
    const body = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8').replace(/\/\*\*[\s\S]*?\*\/\n/, '');
    expect(body('dashboard/src/lib/questionText.ts')).toBe(body('src/lib/super/question-text.ts'));
  });
});
