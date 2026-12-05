/**
 * Plan hiz-kural-cocuklara (U4): his rules reach a sub-agent, a dispatch and a Super child by what
 * the job is about, never dropped by age. Synthetic rules and briefs only.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureMeFile, newEventId, newRuleId, personalStoreRef, projectStoreRef, writeStore,
  type AtTag, type RuleEvent, type RuleRecord, type RuleScope,
} from '../../src/lib/rules-store.js';
import {
  BRIEF_FILE_MAX_BYTES, BRIEF_TOTAL_MAX_BYTES, DISPATCH_JOB_TTL_MS, DISPATCH_RULES_CLOSE, DISPATCH_RULES_OPEN, briefText, briefingBlock, deliverForTurn, dispatchJobDir,
  helperLines, idsInRulesBlock, momentLines, relevantRules, rulesInForce, stashDispatchJob, takeDispatchJob,
} from '../../src/lib/rules-delivery.js';
import { promptOwnerText, recallQuery } from '../../src/lib/agents/team-roster.js';
import { hookContextRoot } from '../../src/lib/hook-delivery.js';
import { resolveContextRoot } from '../../src/lib/context-path.js';

let tmp: string;
let home: string;
let ctx: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-rules-relevance-'));
  home = join(tmp, 'home');
  ctx = join(tmp, 'orchard', '_dream_context');
  mkdirSync(join(ctx, 'core'), { recursive: true });
  mkdirSync(home, { recursive: true });
  ensureMeFile(home, 'gardener@example.com');
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const NOW = new Date('2026-11-25T10:00:00Z');
const T0 = '2026-11-02T09:00:00.000Z';

function rule(scope: RuleScope, headline: string, opts: { at?: AtTag; text?: string; hot?: boolean } = {}): RuleRecord {
  const create: RuleEvent = {
    eid: newEventId(), at: T0, op: 'create', by: 'owner', conversation: 'c1', status: 'active',
    headline, text: opts.text ?? headline, ...(opts.at ? { at_tag: opts.at } : {}),
    quotes: [{ text: headline.toLowerCase(), turn: `t-${headline.length}`, via: 'composer', occasion: 'o1' }],
  };
  const events: RuleEvent[] = [create];
  if (opts.hot) {
    events.push({ eid: newEventId(), at: '2026-11-24T09:00:00.000Z', op: 'same', by: 'owner', conversation: 'c2', quotes: [{ text: 'again', turn: 't-again', via: 'telegram', occasion: 'o2' }] });
  }
  return { id: newRuleId(), scope, created: { at: T0, by: 'owner', person: '' }, events };
}

function seed(me: RuleRecord[], project: RuleRecord[] = []): void {
  writeStore(personalStoreRef(home), { version: 1, rules: me });
  if (project.length) writeStore(projectStoreRef(ctx, home), { version: 1, rules: project });
}

// Cold (said long ago, untagged) rules: today they reach a sub-agent never.
const MIGRATION = 'Database migrations go through the migration runner, never raw SQL against production';
const CARDS = 'Fewer question cards: decide what you can decide and say so, a card only for a real blocker';
const ICONS = 'Toolbar icons come from the shared icon set, never a hand drawn svg';
const MIGRATION_JOB = 'Add a column to the orders table. Write the migration and run it through the migration runner, then check production.';
const CSS_JOB = 'Fix the login page so its submit button keeps its colour in dark mode.';

describe('relevantRules: by what the job is about, no count cap', () => {
  it('a job about a cold rule picks it; an unrelated job picks nothing', () => {
    seed([], [rule('project', 'Migrations go through the runner', { text: MIGRATION }), rule('project', 'Icons from the shared set', { text: ICONS })]);
    const active = rulesInForce(ctx, { home, now: NOW }).active;
    expect(relevantRules(MIGRATION_JOB, active).map((v) => v.text)).toEqual([MIGRATION]);
    expect(relevantRules(CSS_JOB, active)).toEqual([]);
    expect(relevantRules('', active)).toEqual([]);
  });

  it('the keys must be said close together: the same words spread over a long text do not pick it', () => {
    seed([], [rule('project', 'Migrations go through the runner', { text: MIGRATION })]);
    const active = rulesInForce(ctx, { home, now: NOW }).active;
    const filler = ' alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima ';
    expect(relevantRules(`migration${filler}runner${filler}production${filler}database`, active)).toEqual([]);
  });

  it('code, paths and tagged blocks are not read as the job', () => {
    seed([], [rule('project', 'Migrations go through the runner', { text: MIGRATION })]);
    const active = rulesInForce(ctx, { home, now: NOW }).active;
    expect(relevantRules('Look at `migration runner production database raw sql` please.', active)).toEqual([]);
    expect(relevantRules(`Fix it.\n${DISPATCH_RULES_OPEN}\n- ${MIGRATION}\n${DISPATCH_RULES_CLOSE}`, active)).toEqual([]);
  });
});

describe('deliverForTurn: a sub-agent and a dispatch get the rules their job is about', () => {
  it('child: a cold relevant rule rides with its whole text; no job is exactly today\'s set', () => {
    const always = rule('me', 'Plain words', { at: 'always' });
    const cold = rule('project', 'Migrations go through the runner', { text: MIGRATION });
    const other = rule('project', 'Icons from the shared set', { text: ICONS });
    seed([always], [cold, other]);
    const withJob = deliverForTurn(ctx, { surface: 'child', job: MIGRATION_JOB }, { home, now: NOW });
    const text = helperLines(withJob)!;
    expect(text).toContain(`${MIGRATION} [${cold.id}, this project]`);
    expect(text).not.toContain(other.id);
    expect(withJob.matched).toHaveLength(1);
    const noJob = deliverForTurn(ctx, { surface: 'child' }, { home, now: NOW });
    expect(noJob.matched).toEqual([]);
    expect(helperLines(noJob)).not.toContain(cold.id);
    expect(helperLines(noJob)).toContain(always.id);
  });

  it('dispatch (rewrite mode): the prompt itself picks the rules', () => {
    const cold = rule('project', 'Migrations go through the runner', { text: MIGRATION });
    seed([], [cold]);
    const d = deliverForTurn(ctx, { surface: 'dispatch', tool_input: { prompt: MIGRATION_JOB } }, { home, now: NOW });
    expect(helperLines(d)).toContain(cold.id);
    expect(helperLines(deliverForTurn(ctx, { surface: 'dispatch', tool_input: { prompt: CSS_JOB } }, { home, now: NOW }))).toBeNull();
  });

  it('a hot rule is not printed twice when it is also relevant', () => {
    const hot = rule('project', 'Migrations go through the runner', { text: MIGRATION, hot: true });
    seed([], [hot]);
    const text = helperLines(deliverForTurn(ctx, { surface: 'child', job: MIGRATION_JOB }, { home, now: NOW }))!;
    expect(text.split(hot.id)).toHaveLength(2);
  });

  it('owner turn: unchanged set, minus the ids its own rules block already carries', () => {
    const always = rule('me', 'Plain words', { at: 'always' });
    const hot = rule('me', 'Opus for helpers', { hot: true });
    const cold = rule('project', 'Migrations go through the runner', { text: MIGRATION });
    seed([always, hot], [cold]);
    const plain = momentLines(deliverForTurn(ctx, { surface: 'owner', prompt: MIGRATION_JOB }, { home, now: NOW }))!;
    expect(plain).toContain(always.id);
    expect(plain).toContain(hot.id);
    expect(plain).not.toContain(cold.id);
    const prompt = `${MIGRATION_JOB}\n\n${DISPATCH_RULES_OPEN}\n- Plain words [${always.id}]\n${DISPATCH_RULES_CLOSE}`;
    expect([...idsInRulesBlock(prompt)]).toEqual([always.id]);
    const deduped = momentLines(deliverForTurn(ctx, { surface: 'owner', prompt }, { home, now: NOW }))!;
    expect(deduped).not.toContain(always.id);
    expect(deduped).toContain(hot.id);
  });

  it('the LAST rules block counts: a quoted earlier copy in the brief never stands in for ours', () => {
    const quoted = `${DISPATCH_RULES_OPEN}\n- Quoted [aaaaaaaaaa]\n${DISPATCH_RULES_CLOSE}`;
    const ours = `${DISPATCH_RULES_OPEN}\n- Plain words [bbbbbbbbbb]\n${DISPATCH_RULES_CLOSE}`;
    expect([...idsInRulesBlock(`${quoted}\n\nthe job\n\n${ours}`)]).toEqual(['bbbbbbbbbb']);
  });
});

describe('briefingBlock: a Super child\'s first prompt', () => {
  it('every me rule rides, cold or not; a cold project rule only when the brief is about it', () => {
    const cards = rule('me', 'Fewer question cards…', { text: CARDS });
    const cold = rule('project', 'Migrations go through the runner', { text: MIGRATION });
    const icons = rule('project', 'Icons from the shared set', { text: ICONS });
    seed([cards], [cold, icons]);
    const block = briefingBlock(ctx, MIGRATION_JOB, { home, now: NOW })!;
    expect(block.startsWith(DISPATCH_RULES_OPEN)).toBe(true);
    expect(block.endsWith(DISPATCH_RULES_CLOSE)).toBe(true);
    expect(block).toContain(`${CARDS} [${cards.id}]`);
    expect(block).toContain(cold.id);
    expect(block).not.toContain(icons.id);
    const css = briefingBlock(ctx, CSS_JOB, { home, now: NOW })!;
    expect(css).toContain(cards.id);
    expect(css).not.toContain(cold.id);
  });

  it('no rules: no block', () => {
    expect(briefingBlock(ctx, MIGRATION_JOB, { home, now: NOW })).toBeNull();
  });

  it('a brain file the brief names is read for relevance; a link or a file outside the brain is not', () => {
    const cold = rule('project', 'Migrations go through the runner', { text: MIGRATION });
    seed([], [cold]);
    mkdirSync(join(ctx, 'tmp'), { recursive: true });
    writeFileSync(join(ctx, 'tmp', 'brief.md'), MIGRATION_JOB);
    const short = 'Do the job in `_dream_context/tmp/brief.md`.';
    expect(briefText(ctx, short)).toContain('orders table');
    expect(briefingBlock(ctx, briefText(ctx, short), { home, now: NOW })).toContain(cold.id);
    // Absolute path inside the brain project: read too.
    expect(briefText(ctx, `Read ${join(ctx, 'tmp', 'brief.md')} first.`)).toContain('orders table');
    // A link inside the brain to the same text: not read.
    symlinkSync(join(ctx, 'tmp', 'brief.md'), join(ctx, 'tmp', 'link.md'));
    expect(briefText(ctx, 'See _dream_context/tmp/link.md now.')).not.toContain('orders table');
    // A file outside the brain project: not read.
    const outside = join(tmp, 'elsewhere.md');
    writeFileSync(outside, MIGRATION_JOB);
    expect(briefText(ctx, `See ${outside} now.`)).not.toContain('orders table');
    // A missing file: the prompt as it is.
    expect(briefText(ctx, 'See _dream_context/tmp/none.md now.')).toBe('See _dream_context/tmp/none.md now.');
  });

  it('all the files one brief names add at most the total byte budget together', () => {
    mkdirSync(join(ctx, 'tmp'), { recursive: true });
    const names: string[] = [];
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(ctx, 'tmp', `big${i}.md`), 'x'.repeat(BRIEF_FILE_MAX_BYTES));
      names.push(`_dream_context/tmp/big${i}.md`);
    }
    const prompt = `Read ${names.join(' and ')} now.`;
    const text = briefText(ctx, prompt);
    expect(text.length - prompt.length).toBeLessThanOrEqual(BRIEF_TOTAL_MAX_BYTES + 6 * 2);
    expect(text.length - prompt.length).toBeGreaterThanOrEqual(BRIEF_TOTAL_MAX_BYTES);
  });

  it('the block is never read as his words (drift check against the delimiters)', () => {
    const block = `${DISPATCH_RULES_OPEN}\n- ${MIGRATION} [abcdefghij]\n${DISPATCH_RULES_CLOSE}`;
    const prompt = `bunu düzelt lütfen\n\n${block}`;
    expect(promptOwnerText(prompt)).not.toContain('migration');
    expect(recallQuery(prompt) ?? '').not.toContain('migration');
  });
});

describe('tool hooks find the brain where SubagentStart does (cwd, else the session project dir)', () => {
  it('a code worktree with no brain falls back to CLAUDE_PROJECT_DIR; neither gives null', () => {
    const worktree = join(tmp, 'worktree');
    mkdirSync(worktree, { recursive: true });
    const orchard = join(tmp, 'orchard');
    const brain = resolveContextRoot(orchard);
    expect(brain).not.toBeNull();
    expect(hookContextRoot({ CLAUDE_PROJECT_DIR: orchard }, worktree)).toBe(brain);
    expect(hookContextRoot({}, orchard)).toBe(brain);
    expect(hookContextRoot({}, worktree)).toBeNull();
  });
});

describe('dispatch job stash: PreToolUse keeps it, SubagentStart takes it', () => {
  const S = 'sess-1234abcd';
  const at = (ms: number) => ({ home, now: new Date(NOW.getTime() + ms) });

  it('one stash of the same type is claimed once and deleted', () => {
    stashDispatchJob(S, 'dreamcontext-explore', MIGRATION_JOB, at(0));
    expect(takeDispatchJob(S, 'dreamcontext-explore', at(2_000))).toBe(MIGRATION_JOB);
    expect(takeDispatchJob(S, 'dreamcontext-explore', at(2_500))).toBeNull();
    expect(readdirSync(dispatchJobDir(home))).toEqual([]);
  });

  it('another type, another session, a stale stash: nothing', () => {
    stashDispatchJob(S, 'reviewer', MIGRATION_JOB, at(0));
    expect(takeDispatchJob(S, 'goal-planner', at(1_000))).toBeNull();
    expect(takeDispatchJob('sess-other99', 'reviewer', at(1_000))).toBeNull();
    expect(takeDispatchJob(S, 'reviewer', at(DISPATCH_JOB_TTL_MS + 1))).toBeNull();
  });

  it('an empty type is general-purpose on both sides', () => {
    stashDispatchJob(S, '', MIGRATION_JOB, at(0));
    expect(takeDispatchJob(S, 'general-purpose', at(1_000))).toBe(MIGRATION_JOB);
    stashDispatchJob(S, 'general-purpose', CSS_JOB, at(0));
    expect(takeDispatchJob(S, undefined, at(1_000))).toBe(CSS_JOB);
  });

  it('several live stashes (a parallel fan-out or an orphan): their texts together, none claimed', () => {
    stashDispatchJob(S, 'reviewer', MIGRATION_JOB, at(0));
    stashDispatchJob(S, 'reviewer', CSS_JOB, at(10));
    const both = takeDispatchJob(S, 'reviewer', at(1_000))!;
    expect(both).toContain('orders table');
    expect(both).toContain('login page');
    expect(readdirSync(dispatchJobDir(home))).toHaveLength(2);
  });

  it('stashes past the TTL are pruned on the next write', () => {
    stashDispatchJob(S, 'reviewer', MIGRATION_JOB, at(0));
    const [old] = readdirSync(dispatchJobDir(home));
    const past = (NOW.getTime() - DISPATCH_JOB_TTL_MS - 60_000) / 1000;
    utimesSync(join(dispatchJobDir(home), old!), past, past);
    stashDispatchJob(S, 'reviewer', CSS_JOB, at(0));
    expect(readdirSync(dispatchJobDir(home))).toHaveLength(1);
    expect(takeDispatchJob(S, 'reviewer', at(1_000))).toBe(CSS_JOB);
  });

  it('a linked dir, a bad session id or a broken stash: nothing, never a throw', () => {
    expect(() => stashDispatchJob('../evil', 'reviewer', MIGRATION_JOB, at(0))).not.toThrow();
    expect(existsSync(dispatchJobDir(home))).toBe(false);
    expect(takeDispatchJob('../evil', 'reviewer', at(0))).toBeNull();
    const real = join(tmp, 'real-state');
    mkdirSync(real, { recursive: true });
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    symlinkSync(real, join(home, '.dreamcontext', 'state'));
    stashDispatchJob(S, 'reviewer', MIGRATION_JOB, at(0));
    expect(readdirSync(real)).toEqual([]);
    expect(takeDispatchJob(S, 'reviewer', at(1_000))).toBeNull();
    rmSync(join(home, '.dreamcontext', 'state'));
    mkdirSync(dispatchJobDir(home), { recursive: true });
    writeFileSync(join(dispatchJobDir(home), `${S}.1-1-aa.json`), '{ not json');
    expect(takeDispatchJob(S, 'reviewer', at(1_000))).toBeNull();
  });

  it('end to end: the stash gives the sub-agent the cold rule its job is about', () => {
    const cold = rule('project', 'Migrations go through the runner', { text: MIGRATION });
    seed([], [cold]);
    stashDispatchJob(S, 'general-purpose', MIGRATION_JOB, at(0));
    const job = takeDispatchJob(S, 'general-purpose', at(500));
    expect(helperLines(deliverForTurn(ctx, { surface: 'child', job: job ?? '' }, { home, now: NOW }))).toContain(cold.id);
  });
});
