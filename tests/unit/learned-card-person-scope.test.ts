/**
 * The learned card under memory v5 (plan kural-yeri, AC14 UI half; owner 14 Dec "Bu etiketle yap"):
 * - a rule in his person layer reads "Your preference, in this project" (TR "Sizin tercihiniz, bu projede");
 * - the receipt the card writes to the agent says what the server did (class card-receipt-truth):
 *   an Undo that comes back ACTIVE is the Undo of a move (C12): back in its old layer, still in force;
 * - after it the card says so in one line; a 409 refusal shows the server's reason, never "try again".
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../../dashboard/src/context/VaultContext.js', () => ({ useApi: () => ({}) }));
vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ t: (k: string) => k, locale: 'en' }),
  ScopedLocale: ({ children }: { children: unknown }) => children,
}));

const { tapReport } = await import('../../dashboard/src/components/sleepy/chat/LearnedCard.js');
type Facts = Parameters<typeof tapReport>[0];

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf-8');
const card = read('dashboard/src/components/sleepy/chat/LearnedCard.tsx');
const i18n = read('dashboard/src/context/I18nContext.tsx');

const facts = (over: Partial<Facts>): Facts => ({
  id: 'k7m2q6xw4b', scope: 'project', member: null, status: 'undone', headline: 'Reports open with the number',
  text: '', quote: null, replaced: null, restored: null, again: false, lang: 'en', by: 'owner', hot: false, change: null,
  ...over,
});

describe('learned card: the receipt says what the server did', () => {
  it('an Undo that switched the rule off says so and that it is not learned again', () => {
    const r = tapReport(facts({ status: 'undone' }), 'undo');
    expect(r).toMatch(/^\[learned rule undone · k7m2q6xw4b\]/);
    expect(r).toContain('Do not learn it again');
  });

  it('an Undo of a move (the card comes back active) says it went back and is still in force', () => {
    const r = tapReport(facts({ status: 'active', scope: 'project' }), 'undo');
    expect(r).toMatch(/^\[learned rule moved back · k7m2q6xw4b\]/);
    expect(r).toContain("went back to this project's rules and is still in force");
    expect(r).not.toContain('undone');
    expect(r).not.toContain('Do not learn it again');
  });

  it('each scope names where it went back to', () => {
    expect(tapReport(facts({ status: 'active', scope: 'person' }), 'undo')).toContain('his preferences in this project');
    expect(tapReport(facts({ status: 'active', scope: 'me' }), 'undo')).toContain('his preferences for every project');
    expect(tapReport(facts({ status: 'active', scope: 'member' }), 'undo')).toContain("the member's own rules");
  });

  it('keep, drop and revert receipts are unchanged', () => {
    expect(tapReport(facts({ status: 'active' }), 'keep')).toContain('it is in force now');
    expect(tapReport(facts({ status: 'undone' }), 'drop')).toContain('it is not in force');
    expect(tapReport(facts({ status: 'active' }), 'revert')).toContain('the rule is in force as it was before that change');
  });

  it('no receipt carries an em dash', () => {
    for (const tap of ['undo', 'keep', 'drop', 'revert'] as const) {
      for (const status of ['active', 'undone'] as const) expect(tapReport(facts({ status }), tap)).not.toContain('—');
    }
  });
});

describe('learned card: labels and notes', () => {
  it('the scope label is one exhaustive map, person included', () => {
    expect(card).toMatch(/const SCOPE_LABEL: Record<LearnedCardFacts\['scope'\], string> = \{/);
    expect(card).toContain("person: 'chat.learned.scope.person'");
    expect(card).toMatch(/scope:\s*'me'\s*\|\s*'project'\s*\|\s*'member'\s*\|\s*'person';/);
  });

  it('EN and TR carry the approved person label, once each', () => {
    const hits = i18n.match(/'chat\.learned\.scope\.person': '([^']*)'/g) ?? [];
    expect(hits).toEqual([
      "'chat.learned.scope.person': 'Your preference, in this project'",
      "'chat.learned.scope.person': 'Sizin tercihiniz, bu projede'",
    ]);
    expect(i18n.indexOf("'Your preference, in this project'")).toBeLessThan(i18n.indexOf('const TR_PARTIAL'));
    expect(i18n.indexOf("'Sizin tercihiniz, bu projede'")).toBeGreaterThan(i18n.indexOf('const TR_PARTIAL'));
  });

  it('the moved-back note exists in EN and TR, and the card draws it after a move-undo', () => {
    expect(i18n).toContain("'chat.learned.movedBack': 'Back in its old place, still in force.'");
    expect(i18n).toContain("'chat.learned.movedBack': 'Eski yerine döndü, hâlâ geçerli.'");
    expect(card).toContain("setMovedBack(op === 'undo' && res.card.status === 'active')");
    expect(card).toContain("t('chat.learned.movedBack')");
  });

  it('a tap names the record the server last sent (a move-undo gives the rule a fresh id)', () => {
    expect(card).toContain('`/learned/${encodeURIComponent(q.data.card.id || spec.id)}/${path}`');
  });

  it('a 409 refusal shows the server\'s reason, not "try again"', () => {
    expect(card).toMatch(/err\.code === 'refused' && err\.status === 409[\s\S]{0,200}setDeclined\(err\.message\)/);
    expect(card).toContain('{declined && <p className="chat-learnedcard-error">{declined}</p>}');
  });

  it('the other scopes keep their labels', () => {
    expect(i18n).toContain("'chat.learned.scope.me': 'Your preference, in every project'");
    expect(i18n).toContain("'chat.learned.scope.project': 'This project\\'s rule'");
  });
});
