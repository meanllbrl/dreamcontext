import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../../dashboard/src/components/sleepy/chatSession';
import type { SuperQueueItem } from '../../dashboard/src/lib/superTypes';
import { cardsPastCut, rowsCutAt } from '../../dashboard/src/components/sleepy/super/cardPlacement';

const row = (id: string, ts: number, kind: 'user' | 'text' = 'text') => ({ id, kind, ts, text: id }) as unknown as ChatItem;
const card = (id: string, createdAt: number) => ({ id, createdAt }) as unknown as SuperQueueItem;
const ids = (cards: SuperQueueItem[]) => cards.map((c) => c.id);
const NONE: ReadonlySet<string> = new Set();

describe('cards whose place is below the rows left out (chatEntities nextRowsEnd)', () => {
  const drawn = [row('u1', 10, 'user'), row('a', 20), row('u2', 30, 'user'), row('b', 40)];

  it('a card posted after the first row left out goes below the cut, oldest first', () => {
    const cut = rowsCutAt([row('c', 50), row('d', 60)]);
    expect(ids(cardsPastCut(drawn, [card('late', 70), card('edge', 50), card('here', 45), card('old', 15)], NONE, cut))).toEqual(['edge', 'late']);
  });

  it('a question of the turn that goes on below the cut follows its turn, one of an earlier turn stays', () => {
    const cut = rowsCutAt([row('c', 50)]);
    expect(ids(cardsPastCut(drawn, [card('now', 45), card('before', 25)], new Set(['now', 'before']), cut))).toEqual(['now']);
  });

  it('a turn that ended above the cut keeps its question', () => {
    const cut = rowsCutAt([row('u3', 50, 'user')]);
    expect(cardsPastCut(drawn, [card('now', 45)], new Set(['now']), cut)).toEqual([]);
  });

  it('rows with no time move no card', () => {
    const cut = rowsCutAt([row('u3', 0, 'user')]);
    expect(cut.ts).toBe(Number.POSITIVE_INFINITY);
    expect(cardsPastCut(drawn, [card('late', 70)], NONE, cut)).toEqual([]);
  });
});

describe('every door to a card tells the chat before it scrolls (a card may lie below the rows left out)', () => {
  const read = (f: string) => readFileSync(new URL(`../../dashboard/src/components/sleepy/super/${f}`, import.meta.url), 'utf-8');
  const body = (src: string, name: string) => { const a = src.indexOf(`export function ${name}(`); return src.slice(a, src.indexOf('\n}\n', a)); };

  it.each([['JobBar.tsx', 'showQuestionCard'], ['JobBar.tsx', 'showMemberCard'], ['superJobsStore.ts', 'showOwnerSlot']])('%s %s goes through the pane', (file, name) => {
    expect(body(read(file), name)).toContain('new CustomEvent(SUPER_QUESTION_EVENT');
  });

  it('a card inside a row not mounted yet has the rows mounted first', () => {
    expect(body(read('JobBar.tsx'), 'showOwnerCard')).toContain('new CustomEvent(MOUNT_ROWS_EVENT');
  });
});
