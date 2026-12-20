/**
 * The chat reply's Rate button (plan serbest-puan, owner 2026-11-28; plan super-yildiz D3): drawn
 * when the chat's agent is an AI Team member of this project, or when the chat is the project's
 * own Super (it speaks as no agent: its card is `super`). An agent off the roster has no
 * Scorecard, and its Rate only failed; a roster not loaded yet draws no member button.
 *
 * Rendered to static markup with the dashboard's own React and a seeded agents cache.
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({ agents: [] }), post: async () => ({}) }),
  useVaultId: () => 'v',
  useVault: () => ({ id: 'v' }),
}));
vi.mock('../../dashboard/src/components/aiteam/RunDocumentTile.js', () => ({ RunDocumentTile: () => null }));

const { RateReplyButton, ratableSubject, replySubject } = await import('../../dashboard/src/components/sleepy/super/ChatReplyRate.js');
const { QueryClient, QueryClientProvider } = await import('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js');

const ROSTER = [{ slug: 'conor' }, { slug: 'atlas' }];
type S = { agent?: string | null; superMirror?: boolean; mode?: string };

function render(session: S, roster: Array<{ slug: string }> | null): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  if (roster) client.setQueryData(['agents'], roster);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(RateReplyButton, { session, onRate: () => {} })));
}

describe('ratableSubject', () => {
  it('a team member of this project is ratable, on its chat and on its own Super', () => {
    expect(ratableSubject({ agent: 'conor' }, ROSTER)).toBe('conor');
    expect(ratableSubject({ agent: 'atlas', superMirror: false, mode: 'super' }, ROSTER)).toBe('atlas');
  });
  it('an agent off the roster is not', () => {
    expect(ratableSubject({ agent: 'reviewer' }, ROSTER)).toBeNull();
  });
  it('the project\'s Super is `super`, on the Mac and in the phone\'s mirror, roster or not', () => {
    expect(ratableSubject({ agent: '', mode: 'super' }, ROSTER)).toBe('super');
    expect(ratableSubject({ agent: '', superMirror: true }, null)).toBe('super');
    expect(replySubject({ agent: null, mode: 'super' })).toBe('super');
  });
  it('a plain chat with no agent is not, nor a mirror that speaks as an agent', () => {
    expect(ratableSubject({ agent: '' }, ROSTER)).toBeNull();
    expect(ratableSubject({ agent: '', mode: 'assistant' }, ROSTER)).toBeNull();
    expect(ratableSubject({ agent: 'conor', superMirror: true }, ROSTER)).toBeNull();
    expect(ratableSubject(null, ROSTER)).toBeNull();
  });
  it('no roster yet: no member, never a guess', () => {
    expect(ratableSubject({ agent: 'conor' }, null)).toBeNull();
    expect(ratableSubject({ agent: 'conor' }, undefined)).toBeNull();
  });
});

describe('the Rate this reply button', () => {
  it('is drawn for a team member and for the Super', () => {
    expect(render({ agent: 'conor' }, ROSTER)).toContain('Rate this reply');
    expect(render({ agent: '', mode: 'super' }, ROSTER)).toContain('Rate this reply');
  });
  it('is not drawn for an agent that is not on the team, or a plain chat', () => {
    expect(render({ agent: 'reviewer' }, ROSTER)).toBe('');
    expect(render({ agent: '' }, ROSTER)).toBe('');
  });
  it('is not drawn for a member before the roster loads', () => {
    expect(render({ agent: 'conor' }, null)).toBe('');
  });
});
