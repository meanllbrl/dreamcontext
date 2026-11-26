/**
 * "Stopped by the safety check" in a job's own chat: Allow never leaves the card frozen
 * (field 2026-11-26, Lina: "allow'a basıyorum ve donakalıyor").
 *
 * Root cause: the server marks the item `allowed` and hands the job its turn, but the session's
 * published items were keyed without `allowed`, so the chat card never saw the mark and kept its
 * spent Allow, locked (the item stays claimed in this window), until the call ran. Now:
 *  - the record's `allowed` reaches the job's card for both sizes (Allow once, Always for this job);
 *  - the card says what became of it: running now, or waiting for its chat;
 *  - the press itself always ends in a line, before the record's mark arrives.
 * Fictional commands (synthetic-fixtures pattern).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/context/VaultContext.js', () => ({ useApi: () => ({}), useVaultId: () => ({ vault: 'acme' }) }));

const { SessionRefusalCards } = await import('../../dashboard/src/components/sleepy/chat/RefusalCard.js');
const { ALLOWED_WAITING_MARK, _resetOwnerItems, allowedLineKey, answerStateAfter, publishSessionGrantItems } = await import('../../dashboard/src/components/sleepy/super/ownerAnswer.js');
type SuperQueueItem = import('../../dashboard/src/lib/superTypes.js').SuperQueueItem;

const SCRIPT = 'bash /tmp/acme/_dream_context/tmp/super/staging_env.sh';
const refused = (over: Partial<SuperQueueItem> = {}): SuperQueueItem => ({
  id: 'q-r1', sessionId: 'job-sid', kind: 'owner', state: 'escalated', createdAt: 1, ownerText: `Bash ${SCRIPT}`,
  wait: { kind: 'refusal', id: 'rf-1', refusal: { tool: 'Bash', input: SCRIPT, whole: true, source: 'classifier' } },
  offer: { sizes: ['once', 'job'], notChecked: 'What it loads from _dream_context/tmp/super/ is not checked.' },
  ...over,
} as SuperQueueItem);
const has = (html: string, id: string) => html.includes(`data-testid="${id}"`);
const card = () => renderToStaticMarkup(createElement(SessionRefusalCards, { sessionId: 'job-sid', who: 'Claude' }));

beforeEach(() => { _resetOwnerItems(); publishSessionGrantItems('job-sid', null); });

describe("Allow on a job's refusal card never freezes it", () => {
  for (const size of ['once', 'job'] as const) {
    it(`Allow (${size}): the record's mark reaches the job's own card, which says it runs now`, () => {
      publishSessionGrantItems('job-sid', { record: 'main', items: [refused()] });
      const before = card();
      expect(has(before, 'grant-decision')).toBe(true);
      expect(has(before, 'grant-allow')).toBe(true);
      // The server's Allow: the same item, now `allowed` at that size (answer.ts allowRefusal).
      publishSessionGrantItems('job-sid', { record: 'main', items: [refused({ allowed: size })] });
      const after = card();
      expect(has(after, 'grant-decision')).toBe(false);
      expect(has(after, 'grant-allow')).toBe(false);
      expect(has(after, 'grant-allowed')).toBe(true);
      expect(after).toContain('owner.answer.allowedRunning');
      expect(after).toContain(SCRIPT);
    });
  }

  it('an Allow kept for a chat that is not running says it waits for the chat', () => {
    const waiting = refused({ allowed: 'job', ownerText: `Allowed, runs when its chat is open: Bash ${SCRIPT}` });
    expect(allowedLineKey(waiting)).toBe('owner.answer.allowedWaiting');
    publishSessionGrantItems('job-sid', { record: 'main', items: [waiting] });
    expect(card()).toContain('owner.answer.allowedWaiting');
  });

  it('the press itself always ends in a line: running, waiting, or a failure', () => {
    expect(answerStateAfter({ ok: true, outcome: 'allowed' })).toEqual({ busy: false, fallback: false, note: 'owner.answer.allowedRunning' });
    expect(answerStateAfter({ ok: true, outcome: 'allowed_waiting' }).note).toBe('owner.answer.allowedWaiting');
    expect(answerStateAfter({ ok: false, error: 'failed', message: '', openInstead: false }).note).toBe('owner.answer.failed');
  });

  it("the card's waiting mark is the server's own words (inbox.ts ALLOWED_WAITING_TEXT)", () => {
    const inbox = readFileSync(new URL('../../src/lib/super/inbox.ts', import.meta.url), 'utf-8');
    expect(inbox).toContain(`export const ALLOWED_WAITING_TEXT = '${ALLOWED_WAITING_MARK}';`);
  });

  it('a closed item leaves the chat', () => {
    publishSessionGrantItems('job-sid', { record: 'main', items: [refused({ allowed: 'once' })] });
    publishSessionGrantItems('job-sid', { record: 'main', items: [refused({ allowed: 'once', state: 'done' })] });
    expect(has(card(), 'refusal-card')).toBe(false);
  });
});
