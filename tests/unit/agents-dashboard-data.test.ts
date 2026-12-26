/**
 * Wave 4a, lane T6: the dashboard's agent data and its two "go there" requests, driven directly
 * (no React, no DOM). The hooks are thin `useQuery`/`useMutation` wrappers; what is tested here
 * is everything they hand a caller that is NOT react-query's: the typed assignment refusal, the
 * roster helpers, the photo URL, and the window-to-instance bridge (`requestOpenAgents`) the W4b
 * lanes call. (`requestTalkToAgent` is gone since 2026-11-29: Talk opens the member's stage.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../dashboard/src/context/VaultContext', () => ({ useApi: () => null }));

import { RequestError, agentPhotoUrl } from '../../dashboard/src/api/client';
import { AssignAgentError, toAssignAgentError } from '../../dashboard/src/hooks/useTasks';
import { chatReadyAgents, findAgent, type AgentSummary } from '../../dashboard/src/hooks/useAgents';
import type { AutomationDraft } from '../../dashboard/src/hooks/useAutomations';
import {
  OPEN_AGENTS_EVENT, readOpenAgentsDetail, requestOpenAgents, type OpenAgentsDetail,
} from '../../dashboard/src/lib/openAgents';

function agent(slug: string, over: Partial<AgentSummary> = {}): AgentSummary {
  return {
    slug,
    title: slug,
    hasPhoto: false,
    description: '',
    model: null,
    effort: null,
    whiteboard: null,
    shared: false,
    approvedForChat: true,
    approvedToRun: true,
    approvalReason: null,
    implicit: false,
    hasCallSettings: false,
    usedBy: { automations: [], boards: [], tasks: [] },
    ...over,
  };
}

/** A stand-in `window`: an EventTarget with the timer the helpers use. */
function stubWindow(): EventTarget & { setTimeout: typeof setTimeout } {
  const w = Object.assign(new EventTarget(), { setTimeout: ((fn: () => void, ms: number) => setTimeout(fn, ms)) as typeof setTimeout });
  vi.stubGlobal('window', w);
  return w;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('assign to agent: the refusal reaches the caller TYPED (T7)', () => {
  it('maps the 409 agent_not_approved_to_run to its own code, keeping status and message', () => {
    const err = toAssignAgentError(new RequestError('Approve it on the AI Team page.', 409, 'agent_not_approved_to_run'));
    expect(err).toBeInstanceOf(AssignAgentError);
    expect(err.code).toBe('agent_not_approved_to_run');
    expect(err.status).toBe(409);
    expect(err.message).toBe('Approve it on the AI Team page.');
  });

  it('keeps every refusal the route answers with', () => {
    for (const code of ['agent_disabled', 'agent_busy', 'unknown_task', 'unknown_agent', 'note_too_long', 'missing_agent'] as const) {
      expect(toAssignAgentError(new RequestError('x', 409, code)).code).toBe(code);
    }
  });

  it('reads anything else as unknown, never as a refusal it did not see', () => {
    expect(toAssignAgentError(new RequestError('Bad gateway', 502, '')).code).toBe('unknown');
    expect(toAssignAgentError(new RequestError('x', 409, 'agent_unapproved')).code).toBe('unknown');
    const network = toAssignAgentError(new TypeError('Failed to fetch'));
    expect(network.code).toBe('unknown');
    expect(network.status).toBe(0);
    expect(toAssignAgentError(null).message).toBeTruthy();
  });

  it('passes an already-typed error through unchanged', () => {
    const typed = new AssignAgentError('m', 'agent_busy', 409);
    expect(toAssignAgentError(typed)).toBe(typed);
  });
});

describe('roster helpers', () => {
  it('a picker offers only agents approved for chat', () => {
    const list = [agent('a'), agent('b', { approvedForChat: false, approvedToRun: false }), agent('c', { approvedToRun: false })];
    expect(chatReadyAgents(list).map((a) => a.slug)).toEqual(['a', 'c']);
    expect(chatReadyAgents(undefined)).toEqual([]);
  });

  it('finds one agent by slug, or null', () => {
    const list = [agent('a'), agent('b')];
    expect(findAgent(list, 'b')?.slug).toBe('b');
    expect(findAgent(list, 'z')).toBeNull();
    expect(findAgent(list, null)).toBeNull();
    expect(findAgent(undefined, 'a')).toBeNull();
  });
});

describe('agentPhotoUrl', () => {
  it('reads the AGENTS route, with the vault and the cache buster in the query', () => {
    expect(agentPhotoUrl('Kitap Ağacı', 'researcher', 3)).toBe('/api/agents/researcher/photo?vault=Kitap+A%C4%9Fac%C4%B1&v=3&thumb=256');
    expect(agentPhotoUrl(null, 'researcher')).toBe('/api/agents/researcher/photo?thumb=256');
  });
});

describe('AutomationDraft', () => {
  it('a bound draft needs no prompt, and an own-agent draft still carries one', () => {
    const bound: AutomationDraft = { title: 'Daily digest', agent: 'researcher', job: 'Post a digest.', mode: 'sched' };
    const legacy: AutomationDraft = { title: 'Old', prompt: 'Do it.', mode: 'call', model: null, effort: null };
    expect(bound.agent).toBe('researcher');
    expect(legacy.prompt).toBe('Do it.');
  });
});

describe('requestOpenAgents', () => {
  it('normalises the request: a valid slug and create:true survive, anything else is dropped', () => {
    expect(readOpenAgentsDetail({ slug: 'daily-brief' })).toEqual({ slug: 'daily-brief' });
    expect(readOpenAgentsDetail({ create: true })).toEqual({ create: true });
    expect(readOpenAgentsDetail({ slug: 'Bad Slug', create: 'yes' })).toEqual({});
    expect(readOpenAgentsDetail({ slug: '../x' })).toEqual({});
    expect(readOpenAgentsDetail({ slug: 'a--b' })).toEqual({});
    expect(readOpenAgentsDetail(null)).toEqual({});
    expect(readOpenAgentsDetail('researcher')).toEqual({});
  });

  it('rings the window with the focus minus the nonce', () => {
    const w = stubWindow();
    const heard: OpenAgentsDetail[] = [];
    w.addEventListener(OPEN_AGENTS_EVENT, (e) => heard.push((e as CustomEvent<OpenAgentsDetail>).detail));
    requestOpenAgents({ slug: 'researcher' });
    requestOpenAgents({ create: true });
    expect(heard).toEqual([{ slug: 'researcher' }, { create: true }]);
    expect(heard.every((d) => !('nonce' in d))).toBe(true);
  });
});
