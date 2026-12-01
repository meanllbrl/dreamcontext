/**
 * The chat reply's Rate button (plan serbest-puan, owner 2026-11-28): drawn only when the chat's
 * agent is an AI Team member of this project. An agent off the roster has no Scorecard, and its
 * Rate only failed; the main Super speaks as no agent; a roster not loaded yet draws nothing.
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

const { RateReplyButton, ratableMember } = await import('../../dashboard/src/components/sleepy/super/ChatReplyRate.js');
const { QueryClient, QueryClientProvider } = await import('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js');

const ROSTER = [{ slug: 'conor' }, { slug: 'atlas' }];

function render(session: { agent?: string | null; superMirror?: boolean }, roster: Array<{ slug: string }> | null): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  if (roster) client.setQueryData(['agents'], roster);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(RateReplyButton, { session, onRate: () => {} })));
}

describe('ratableMember', () => {
  it('a team member of this project is ratable, on its chat and on its page', () => {
    expect(ratableMember({ agent: 'conor' }, ROSTER)).toBe('conor');
    expect(ratableMember({ agent: 'atlas', superMirror: false }, ROSTER)).toBe('atlas');
  });
  it('an agent off the roster is not', () => {
    expect(ratableMember({ agent: 'reviewer' }, ROSTER)).toBeNull();
  });
  it('the main Super is not, nor a chat with no agent', () => {
    expect(ratableMember({ agent: 'conor', superMirror: true }, ROSTER)).toBeNull();
    expect(ratableMember({ agent: '' }, ROSTER)).toBeNull();
    expect(ratableMember(null, ROSTER)).toBeNull();
  });
  it('no roster yet: nothing, never a guess', () => {
    expect(ratableMember({ agent: 'conor' }, null)).toBeNull();
    expect(ratableMember({ agent: 'conor' }, undefined)).toBeNull();
  });
});

describe('the Rate this reply button', () => {
  it('is drawn for a team member', () => {
    expect(render({ agent: 'conor' }, ROSTER)).toContain('Rate this reply');
  });
  it('is not drawn for an agent that is not on the team', () => {
    expect(render({ agent: 'reviewer' }, ROSTER)).toBe('');
  });
  it('is not drawn for the main Super', () => {
    expect(render({ agent: 'conor', superMirror: true }, ROSTER)).toBe('');
  });
  it('is not drawn before the roster loads', () => {
    expect(render({ agent: 'conor' }, null)).toBe('');
  });
});
