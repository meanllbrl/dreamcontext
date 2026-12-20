/**
 * One rule for an agent's name (owner 2026-12-13: "Super agent'ın ismi projenin kendisi", "Super
 * gibi bir başlık kullanma"): the project's main agent is the project's registered name, a member
 * its own title. Slack reads it, and the phone's in-app notice keeps who speaks off the wire.
 */
import { describe, expect, it } from 'vitest';
import { agentDisplayName } from '../../src/lib/agent-identity.js';
import { slackAgentName } from '../../src/lib/slack/manifest.js';
import { parseInApp } from '../../dashboard/src/components/handsfree/phone/inAppNotices.js';

describe('agentDisplayName', () => {
  it('the main agent is the project, a member its title (its slug without one); never "Super"', () => {
    expect(agentDisplayName({ target: 'super', projectName: 'dreamcontext' })).toBe('dreamcontext');
    expect(agentDisplayName({ target: 'super', projectName: '  ' })).toBe('dreamcontext');
    expect(agentDisplayName({ target: 'rota', memberName: 'Rota Planner', projectName: 'acme' })).toBe('Rota Planner');
    expect(agentDisplayName({ target: 'rota', memberName: ' ', projectName: 'acme' })).toBe('rota');
  });

  it('Slack names the same agent the same way', () => {
    expect(slackAgentName({ target: 'super', projectName: 'acme' })).toBe(agentDisplayName({ target: 'super', projectName: 'acme' }));
    expect(slackAgentName({ target: 'rota', memberName: 'Rota Planner', projectName: 'acme' })).toBe('Rota Planner');
  });
});

describe('the in-app notice keeps who speaks', () => {
  const base = { kind: 'turn', vault: 'acme', conversationId: 'c', title: 'acme', body: 'Turn finished', url: '/?vault=acme', id: 1, at: 1 };
  it('`who` passes only as super or member', () => {
    expect(parseInApp([{ ...base, who: 'super' }])[0]!.who).toBe('super');
    expect(parseInApp([{ ...base, who: 'member' }])[0]!.who).toBe('member');
    expect('who' in parseInApp([{ ...base, who: 'admin' }])[0]!).toBe(false);
    expect('who' in parseInApp([base])[0]!).toBe(false);
  });
});
