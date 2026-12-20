import { describe, it, expect } from 'vitest';
import { partyBatches, partyHeadline, runLabel, runName } from '../../dashboard/src/components/sleepy/chat/questModel';
import type { SubAgentRun } from '../../dashboard/src/components/sleepy/chat/chatEntities';
import { calledSlug, withMembers } from '../../dashboard/src/components/sleepy/chat/runMembers';

/**
 * A chat that hands work to an AI Team member (a GLOBAL one here whose slug differs from its name: Kerem Çınar, slug `kerem`) shows
 * that member by name and face, never as a generic "Teammate". The roster is what
 * `GET /api/agents` returns: project members and this machine's global ones alike.
 */

const roster = [
  { slug: 'kerem', title: 'Kerem Çınar', hasPhoto: true, roleLine: 'Checkout designer' },
  { slug: 'ada', title: 'Ada', hasPhoto: false },
];

const run = (over: Partial<SubAgentRun> = {}): SubAgentRun => ({
  taskId: 't1', name: "acme-storefront ödeme ekranını düzenle", subagentType: 'kerem',
  taskType: 'local_agent', status: 'running', startedAt: 1, ...over,
});

describe('a chat run called as an AI Team member', () => {
  it('resolves a global member by its slug to its name, photo and role line', () => {
    const [r] = withMembers([run()], roster);
    expect(r.member).toEqual({ slug: 'kerem', title: 'Kerem Çınar', hasPhoto: true, roleLine: 'Checkout designer' });
    expect(runLabel(r)).toBe('Kerem Çınar');
    // The brief still says what it was asked to do.
    expect(runName(r)).toBe("acme-storefront ödeme ekranını düzenle");
  });

  it('names the party after the member instead of "Teammate"', () => {
    const runs = withMembers([run()], roster);
    const [party] = partyBatches([], runs);
    expect(partyHeadline(party)).toBe('Kerem Çınar is working');
  });

  it('names two members together', () => {
    const runs = withMembers([run(), run({ taskId: 't2', subagentType: 'ada' })], roster);
    const [party] = partyBatches([], runs);
    expect(partyHeadline(party)).toBe('Kerem Çınar and Ada are working');
  });

  it('resolves a headless run started with --agent <slug>', () => {
    const headless = run({ subagentType: undefined, taskType: 'local_bash', command: 'claude -p --agent kerem "go"' });
    expect(calledSlug(headless)).toBe('kerem');
    expect(withMembers([headless], roster)[0].member?.title).toBe('Kerem Çınar');
  });

  it('reads --agent only as an argument, never inside a quoted prompt', () => {
    const cmd = (command: string) => run({ subagentType: undefined, taskType: 'local_bash', command });
    expect(calledSlug(cmd('claude -p "use --agent kerem for this"'))).toBeNull();
    expect(calledSlug(cmd(`claude -p 'ask --agent kerem'`))).toBeNull();
    expect(calledSlug(cmd('claude -p --agent "kerem" "go"'))).toBe('kerem');
  });

  it('matches the slug exactly, so a built-in type is never a member', () => {
    const out = withMembers([run({ subagentType: 'Explore' })], [{ slug: 'explore', title: 'Explorer Ece', hasPhoto: false }]);
    expect(out[0].member).toBeUndefined();
  });

  it('leaves a run no member matches as its role character', () => {
    const plain = run({ subagentType: 'general-purpose', name: 'do a thing' });
    const out = withMembers([plain], roster);
    expect(out[0].member).toBeUndefined();
    expect(runLabel(out[0])).toBe('Teammate');
    expect(partyHeadline(partyBatches([], out)[0])).toBe('Teammate is working');
  });

  it('keeps the same array when nothing matches or the roster is not loaded', () => {
    const runs = [run({ subagentType: 'reviewer' })];
    expect(withMembers(runs, roster)).toBe(runs);
    expect(withMembers(runs, undefined)).toBe(runs);
  });
});
