/**
 * Who a rule is for (Doc's kural-yeri measurement): Super-only rules never reach a child or a member,
 * his talk-to-him rules never reach a global member (a guest), and delivery filters by the receiving
 * kind on every surface but `act`.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deriveRule, ensureMeFile, newEventId, newRuleId, personalStoreRef, projectStoreRef, readStore, writeStore,
  type AgentKind, type RuleEvent, type RuleRecord, type RuleScope,
} from '../../src/lib/rules-store.js';
import { briefingBlock, deliverForTurn, preferencesBlock, rulesInForce } from '../../src/lib/rules-delivery.js';
import { derivedAudience, opensWithSuper, ruleAudience, sessionAgentKind, subAgentKind } from '../../src/lib/rule-audience.js';
import { learnEdit, type LearnContext } from '../../src/cli/commands/learn.js';

let tmp: string;
let home: string;
let ctx: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-rule-audience-'));
  home = join(tmp, 'home');
  ctx = join(tmp, 'orchard', '_dream_context');
  mkdirSync(join(ctx, 'core'), { recursive: true });
  mkdirSync(home, { recursive: true });
  ensureMeFile(home, 'gardener@example.com');
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const NOW = new Date('2026-12-20T10:00:00Z');
const T0 = '2026-11-02T09:00:00.000Z';

function rule(scope: RuleScope, headline: string, tags: Partial<RuleEvent> = {}): RuleRecord {
  const create: RuleEvent = {
    eid: newEventId(), at: T0, op: 'create', by: 'owner', conversation: 'c1', status: 'active', headline, text: headline,
    quotes: [{ text: headline.toLowerCase(), turn: 't-1', via: 'composer', occasion: 'o1' }], ...tags,
  };
  return { id: newRuleId(), scope, created: { at: T0, by: 'owner', person: '' }, events: [create] };
}

const view = (scope: RuleScope, headline: string, paths: string[] = []) => ({ scope, headline, text: headline, paths });

describe('derived audience', () => {
  it('Super as the subject is the Super only; "Super\'in" is not the subject', () => {
    expect(opensWithSuper('Super açık bir fikri planlayıcıya vermeden önce sahiple konuşur')).toBe(true);
    expect(opensWithSuper('Super, soru kartını gönderdikten sonra cevabı yeniden yazmaz')).toBe(true);
    expect(opensWithSuper("Super'in açtığı ajan yalnız Super'de görünür")).toBe(false);
    expect(opensWithSuper('Superb answers only')).toBe(false);
    expect(derivedAudience(view('project', 'Super açık bir fikri planlayıcıya vermez', ['engineering/agents']))).toEqual(['super']);
  });

  it('his rule: talking to him or running his agents is for his agents; his craft goes to every agent', () => {
    expect(derivedAudience(view('me', 'Soru kartları azalsın', ['engineering/agents', 'communication/question']))).toEqual(['super', 'child', 'member']);
    expect(derivedAudience(view('me', 'Reports are plain', ['presentation/report']))).toEqual(['super', 'child', 'member']);
    expect(derivedAudience(view('me', 'Find the common root first', ['design/ui', 'communication/question']))).toEqual(['super', 'child', 'member', 'global']);
    expect(derivedAudience(view('me', 'Untagged general rule'))).toEqual(['super', 'child', 'member', 'global']);
  });

  it('a project rule: engineering craft for every agent, the rest for his agents here', () => {
    expect(derivedAudience(view('project', 'No regression in memory', ['engineering/release', 'engineering/test']))).toEqual(['super', 'child', 'member', 'global']);
    expect(derivedAudience(view('project', 'Agents open in the Super only', ['engineering/agents']))).toEqual(['super', 'child', 'member']);
    expect(derivedAudience(view('project', 'Phone link stays fixed'))).toEqual(['super', 'child', 'member']);
    expect(derivedAudience(view('member', 'My own way'))).toEqual(['super', 'child', 'member', 'global']);
  });

  it('a written audience wins; an empty one is derived again', () => {
    expect(ruleAudience({ ...view('project', 'Phone link stays fixed'), audience: ['child'] })).toEqual(['child']);
    expect(ruleAudience({ ...view('project', 'Phone link stays fixed'), audience: [] })).toEqual(['super', 'child', 'member']);
  });
});

describe('the kind of agent a session is', () => {
  it('reads the member, the Super route and the Super crew; nothing marked is null', () => {
    expect(sessionAgentKind({}, { slug: 'doc', scope: 'global' })).toBe('global');
    expect(sessionAgentKind({ DREAMCONTEXT_TEAM_ROUTE: 'super' }, { slug: 'ua', scope: 'project' })).toBe('member');
    expect(sessionAgentKind({ DREAMCONTEXT_TEAM_ROUTE: 'super', DREAMCONTEXT_SUPER_CREW: '1' }, null)).toBe('super');
    expect(sessionAgentKind({ DREAMCONTEXT_TEAM_ROUTE: '', DREAMCONTEXT_SUPER_CREW: '1' }, null)).toBe('child');
    expect(sessionAgentKind({}, null)).toBeNull();
    expect(subAgentKind(null)).toBe('child');
    expect(subAgentKind({ slug: 'ua', scope: 'project' })).toBe('member');
  });

  it('a member\'s own Super chat marker alone names it for the audience read (it only narrows)', () => {
    mkdirSync(join(ctx, 'agents'), { recursive: true });
    writeFileSync(join(ctx, 'agents', 'ua-manager.md'), '---\nname: ua-manager\n---\n');
    const env = { DREAMCONTEXT_TEAM_ROUTE: 'super', DREAMCONTEXT_SUPER_CREW: '1', DREAMCONTEXT_MEMBER_SUPER: 'ua-manager' };
    expect(sessionAgentKind(env, null, ctx, home)).toBe('member');
    expect(sessionAgentKind({ ...env, DREAMCONTEXT_MEMBER_SUPER: 'nobody-here' }, null, ctx, home)).toBe('super');
  });
});

describe('delivery filters by the receiving kind', () => {
  function seedMixed() {
    const superOnly = rule('project', 'Super açık fikri önce sahiple konuşur', { paths: ['engineering/agents'] });
    const talk = rule('me', 'Reports are plain and short', { paths: ['presentation/report'] });
    const craft = rule('project', 'No regression in memory', { paths: ['engineering/test'] });
    const lang = rule('me', 'Ona her zaman Türkçe yazılır', { paths: ['communication/owner'] });
    const hotSuper = rule('project', 'Super never rewrites an answered card');
    hotSuper.events.push({ eid: newEventId(), at: '2026-12-19T09:00:00.000Z', op: 'same', by: 'owner', conversation: 'c2', quotes: [{ text: 'again', turn: 't-2', via: 'composer', occasion: 'o2' }] });
    writeStore(personalStoreRef(home), { version: 1, rules: [talk, lang] });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [superOnly, craft, hotSuper] });
    return { superOnly, talk, craft, lang, hotSuper };
  }
  const ids = (kind: AgentKind | null): string[] => rulesInForce(ctx, { home, now: NOW, kind }).active.map((v) => v.id);

  it('session start: the Super gets its rules, a child and a member never do, a guest gets craft and his language', () => {
    const r = seedMixed();
    expect(ids('super')).toEqual(expect.arrayContaining([r.superOnly.id, r.talk.id, r.craft.id, r.lang.id, r.hotSuper.id]));
    for (const k of ['child', 'member'] as const) {
      const got = ids(k);
      expect(got, k).not.toContain(r.superOnly.id);
      expect(got, k).not.toContain(r.hotSuper.id);
      expect(got, k).toContain(r.talk.id);
    }
    const guest = ids('global');
    expect(guest).toEqual(expect.arrayContaining([r.craft.id, r.lang.id]));
    expect(guest).not.toContain(r.talk.id);
    expect(ids(null)).toHaveLength(5);
    expect(preferencesBlock(ctx, { home, now: NOW, kind: 'child' })).not.toContain(r.superOnly.id);
  });

  it('a turn and a dispatch keep only the kind\'s rules; a dispatch is never the Super; an act is never filtered', () => {
    const r = seedMixed();
    const owner = deliverForTurn(ctx, { surface: 'owner', prompt: 'how is it going' }, { home, now: NOW, kind: 'child' });
    expect([...owner.always, ...owner.moment].join('\n')).not.toContain(r.hotSuper.id);
    const superTurn = deliverForTurn(ctx, { surface: 'owner', prompt: 'how is it going' }, { home, now: NOW, kind: 'super' });
    expect(superTurn.moment.join('\n')).toContain(r.hotSuper.id);
    const dispatch = deliverForTurn(ctx, { surface: 'dispatch', tool_input: { prompt: 'Super never rewrites an answered card' } }, { home, now: NOW });
    expect([...dispatch.always, ...dispatch.moment, ...dispatch.matched].join('\n')).not.toContain(r.hotSuper.id);
    expect(rulesInForce(ctx, { home, now: NOW }).active).toHaveLength(5);
  });

  it('a member\'s turn carries only rules meant for every agent; its session start keeps the rest', () => {
    const hot = (r: RuleRecord, n: string): RuleRecord => {
      r.events.push({ eid: newEventId(), at: '2026-12-19T09:00:00.000Z', op: 'same', by: 'owner', conversation: `c-${n}`, quotes: [{ text: 'again', turn: `t-${n}`, via: 'composer', occasion: `o-${n}` }] });
      return r;
    };
    // The migration writes the derived audience: a written tag is not his intent.
    const product = hot(rule('project', 'Phone link stays fixed', { paths: ['design/mobile'], audience: ['super', 'child', 'member'] }), 'p');
    const craft = hot(rule('project', 'No regression in memory', { paths: ['engineering/test'], audience: ['super', 'child', 'member', 'global'] }), 'c');
    const report = hot(rule('me', 'Reports are plain and short', { paths: ['presentation/report'] }), 'r');
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [product, craft] });
    writeStore(personalStoreRef(home), { version: 1, rules: [report] });
    const turn = (kind: AgentKind) => {
      const d = deliverForTurn(ctx, { surface: 'owner', prompt: 'how is it going' }, { home, now: NOW, kind });
      return [...d.always, ...d.moment, ...d.matched].join('\n');
    };
    const start = rulesInForce(ctx, { home, now: NOW, kind: 'member' }).active.map((v) => v.id);
    expect(start).toEqual(expect.arrayContaining([product.id, report.id, craft.id]));
    expect(turn('member')).not.toContain(product.id);
    expect(turn('member')).not.toContain(report.id);
    expect(turn('member')).toContain(craft.id);
    expect(turn('super')).toContain(product.id);
    expect(turn('child')).toContain(report.id);
  });

  it('a child\'s briefing carries his tagged general rules (they lost their way to it) and no Super-only rule', () => {
    const r = seedMixed();
    const block = briefingBlock(ctx, 'build the pricing page', { home, now: NOW }) ?? '';
    expect(block).toContain(r.talk.id);
    expect(block).not.toContain(r.superOnly.id);
  });
});

describe('learn edit --for', () => {
  it('writes the audience as a tag-only edit, refuses an unknown kind, an empty --for derives it again', () => {
    const r = rule('project', 'Phone link stays fixed');
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [r] });
    const c: LearnContext = { contextRoot: ctx, home, env: {}, now: NOW, turns: [], gitEmail: 'gardener@example.com' };
    expect(learnEdit(r.id, { for: ['robot'] }, c).code).toBe(1);
    const ok = learnEdit(r.id, { for: ['super', 'child'] }, c);
    expect(ok.code, ok.lines.join('\n')).toBe(0);
    expect(ok.lines.join('\n')).toContain('for super, child');
    const v = () => deriveRule(readStore(projectStoreRef(ctx, home)).rules[0]!, NOW);
    expect(v().audience).toEqual(['super', 'child']);
    expect(learnEdit(r.id, { for: [] }, c).code).toBe(0);
    expect(v().audience).toEqual([]);
    expect(ruleAudience(v())).toEqual(['super', 'child', 'member']);
  });
});
