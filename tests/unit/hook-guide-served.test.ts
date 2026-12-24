import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureMeFile, newEventId, newRuleId, personStoreRef, projectStoreRef, writeStore,
  type AtTag, type RuleEvent, type RuleRecord, type RuleScope,
} from '../../src/lib/rules-store.js';
import { ACT_REFUSAL_LEAD, deliverForTurn, helperLines, preferencesBlock } from '../../src/lib/rules-delivery.js';
import {
  MAIN_AGENT, cachedSessionFlag, hookAgentId, isPathServed, markActServed, markServed, resetServedMain, resetSessionOnce,
} from '../../src/lib/hook-delivery.js';
import { guideAnswer, guideLines } from '../../src/cli/commands/guide.js';
import { bumpMemoryIndexKey, hasTaggedRecord, resetMemoryIndexMemo } from '../../src/lib/memory-index.js';
import { eventGate } from '../../src/cli/hooks/pre-tool-use.js';
import { eventsLine } from '../../src/lib/memory-detectors.js';
import { generateSnapshot } from '../../src/cli/commands/snapshot.js';

/**
 * The hot path of loading by event (plan kural-yeri C8, C9; AC5 delivery half, AC6, AC7, AC8, AC13):
 * the PreToolUse event gate on the served record, the session-start lines. Fictional vault, people
 * and ids only.
 */
let tmp: string;
let home: string;
let project: string;
let ctx: string;
let realHome: string | undefined;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-guide-served-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  ctx = join(project, '_dream_context');
  mkdirSync(join(ctx, 'core'), { recursive: true });
  mkdirSync(join(ctx, 'knowledge', 'patterns'), { recursive: true });
  mkdirSync(home, { recursive: true });
  realHome = process.env.HOME;
  process.env.HOME = home;
  delete process.env.DREAMCONTEXT_PERSON;
  resetMemoryIndexMemo();
});
afterEach(() => {
  delete process.env.DREAMCONTEXT_PERSON;
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  resetMemoryIndexMemo();
  rmSync(tmp, { recursive: true, force: true });
});

const T0 = '2026-12-01T09:00:00.000Z';
const ENV: NodeJS.ProcessEnv = {};

function rule(scope: RuleScope, headline: string, opts: { at?: AtTag; text?: string; tags?: Partial<RuleEvent>; person?: string } = {}): RuleRecord {
  const create: RuleEvent = {
    eid: newEventId(), at: T0, op: 'create', by: 'owner', conversation: 'c1', status: 'active',
    headline, text: opts.text ?? headline, ...(opts.at ? { at_tag: opts.at } : {}),
    quotes: [{ text: headline.toLowerCase(), turn: `t-${headline.length}`, via: 'composer', occasion: 'o1' }],
    ...(opts.tags ?? {}),
  };
  return { id: newRuleId(), scope, ...(opts.person ? { person: opts.person } : {}), created: { at: T0, by: 'owner', person: '' }, events: [create] } as RuleRecord;
}

function seedProject(rules: RuleRecord[]): void {
  writeStore(projectStoreRef(ctx, home), { version: 1, rules });
  resetMemoryIndexMemo();
  bumpMemoryIndexKey(ctx, home);
}

const call = (session: string, toolName: string, toolInput: Record<string, unknown>, agent?: string) =>
  eventGate({ session_id: session, cwd: project, tool_name: toolName, tool_input: toolInput, ...(agent ? { agent_id: agent } : {}) }, toolName, toolInput, { home, env: ENV });
const push = (session: string, agent?: string) => call(session, 'Bash', { command: 'git push origin main' }, agent);
const bash = (session: string, command: string, agent?: string) => call(session, 'Bash', { command }, agent);

describe('the served record (C9)', () => {
  it('keys on vault, session and agent; a parent path serves its children; compaction resets only the main chain', () => {
    expect(hookAgentId({})).toBe(MAIN_AGENT);
    expect(hookAgentId({ agent_id: 'sub-1' })).toBe('sub-1');
    expect(markServed(ctx, 's1', MAIN_AGENT, ['design'], home)).toBe(true);
    expect(isPathServed(ctx, 's1', MAIN_AGENT, 'design/ui', home)).toBe(true);
    expect(isPathServed(ctx, 's1', MAIN_AGENT, 'engineering/code', home)).toBe(false);
    expect(isPathServed(ctx, 's1', 'sub-1', 'design/ui', home)).toBe(false);
    expect(isPathServed(ctx, 's2', MAIN_AGENT, 'design/ui', home)).toBe(false);
    expect(isPathServed(join(tmp, 'other', '_dream_context'), 's1', MAIN_AGENT, 'design/ui', home)).toBe(false);
    markServed(ctx, 's1', 'sub-1', ['design/ui'], home);
    resetServedMain('s1', home);
    expect(isPathServed(ctx, 's1', MAIN_AGENT, 'design/ui', home)).toBe(false);
    expect(isPathServed(ctx, 's1', 'sub-1', 'design/ui', home)).toBe(true);
    const file = join(home, '.dreamcontext', 'guide-served', 's1.json');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600); // Windows has no POSIX mode bits
    writeFileSync(file, '{ broken');
    expect(isPathServed(ctx, 's1', 'sub-1', 'design/ui', home)).toBe(false);
    expect(markServed(ctx, '', MAIN_AGENT, ['design'], home)).toBe(false);
  });

  it('marks of several agents in one session all stay (each write re-reads under the lock)', () => {
    for (const a of ['k1', 'k2', 'k3', MAIN_AGENT]) expect(markActServed(ctx, 's-par', a, 'git push', ['engineering/release'], home)).toBe(true);
    for (const a of ['k1', 'k2', 'k3', MAIN_AGENT]) expect(isPathServed(ctx, 's-par', a, 'engineering/release', home)).toBe(true);
  });

  it('the per-turn tagged check is held per session: a false answer for 10 minutes, a true one for the session', () => {
    let calls = 0;
    const no = (): boolean => { calls += 1; return false; };
    const t0 = 1_000_000;
    expect(cachedSessionFlag('s-flag', ctx, 'tagged', 600_000, no, home, t0)).toBe(false);
    expect(cachedSessionFlag('s-flag', ctx, 'tagged', 600_000, no, home, t0 + 60_000)).toBe(false);
    expect(calls).toBe(1);
    expect(cachedSessionFlag('s-flag', ctx, 'tagged', 600_000, () => true, home, t0 + 700_000)).toBe(true);
    expect(cachedSessionFlag('s-flag', ctx, 'tagged', 600_000, no, home, t0 + 99_000_000)).toBe(true);
    expect(calls).toBe(1);
    // No session id: computed every time.
    cachedSessionFlag('', ctx, 'tagged', 600_000, no, home, t0);
    expect(calls).toBe(2);
  });

  it('old served files are swept with the other per-session markers', () => {
    markServed(ctx, 'old-session', MAIN_AGENT, ['design'], home);
    const file = join(home, '.dreamcontext', 'guide-served', 'old-session.json');
    const past = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    utimesSync(file, past, past);
    resetSessionOnce('another', home);
    expect(existsSync(file)).toBe(false);
  });
});

describe('the act gate on the served key, untagged vault (today\'s behaviour)', () => {
  it('first push refused once with today\'s lead text; a sub-agent once on its own; again after a compaction', () => {
    const r = rule('project', 'Run the suite before a push', { at: 'act' });
    seedProject([r]);
    const first = push('s-a');
    expect(first.refuse?.startsWith(`${ACT_REFUSAL_LEAD}git push\``)).toBe(true);
    expect(first.refuse).toContain(r.id);
    expect(push('s-a').refuse).toBeNull();
    expect(push('s-a', 'sub-9').refuse).toContain(r.id);
    expect(push('s-a', 'sub-9').refuse).toBeNull();
    resetServedMain('s-a', home);
    expect(push('s-a').refuse).toContain(r.id);
  });

  it('zero tagged records: no new refusal and no injection anywhere', () => {
    seedProject([rule('project', 'An untagged plain rule')]);
    expect(hasTaggedRecord(ctx, { gate: null, home })).toBe(false);
    expect(push('s-b')).toEqual({ refuse: null, inject: null });
    expect(bash('s-b', 'vercel deploy --prod')).toEqual({ refuse: null, inject: null });
    expect(bash('s-b', 'fal run x')).toEqual({ refuse: null, inject: null });
    expect(call('s-b', 'Edit', { file_path: join(project, 'dashboard', 'App.tsx') })).toEqual({ refuse: null, inject: null });
  });
});

describe('AC6: guide engineering/release, then push', () => {
  let release: RuleRecord;
  beforeEach(() => {
    release = rule('project', 'Tag the release before you push', { tags: { paths: ['engineering/release'] } });
    seedProject([release]);
  });

  it('without guide the first push is refused once, with today\'s lead and the release records', () => {
    const r = push('s-1');
    expect(r.refuse?.startsWith(`${ACT_REFUSAL_LEAD}git push\``)).toBe(true);
    expect(r.refuse).toContain(`[${release.id}] rule · project · engineering/release`);
    expect(r.refuse).toContain('it is not stopped twice in this session');
    expect(push('s-1').refuse).toBeNull();
  });

  it('after the agent ran guide, its push is not refused', () => {
    expect(bash('s-2', 'dreamcontext guide engineering/release')).toEqual({ refuse: null, inject: null });
    expect(push('s-2').refuse).toBeNull();
    // A parent path serves its children.
    bash('s-3', 'dreamcontext guide engineering');
    expect(push('s-3').refuse).toBeNull();
    // Words after the path narrow the longer files; the path is still served (guide-daraltma C6).
    expect(bash('s-3w', 'dreamcontext guide engineering/release beta')).toEqual({ refuse: null, inject: null });
    expect(push('s-3w').refuse).toBeNull();
    bash('s-3q', 'dreamcontext guide engineering/release "beta release"');
    expect(push('s-3q').refuse).toBeNull();
  });

  it('guide chained with the push in one call is still refused', () => {
    expect(bash('s-4', 'dreamcontext guide engineering/release && git push').refuse).toContain(release.id);
  });

  it('a sub-agent that did not run guide is refused once; the main chain again after a compaction', () => {
    bash('s-5', 'dreamcontext guide engineering/release');
    expect(push('s-5').refuse).toBeNull();
    expect(push('s-5', 'child-1').refuse).toContain(release.id);
    expect(push('s-5', 'child-1').refuse).toBeNull();
    resetServedMain('s-5', home);
    expect(push('s-5').refuse).toContain(release.id);
  });

  it('served means shown: guide prints today\'s untagged act rule, so the push after it passes having shown it', () => {
    const act = rule('project', 'Run the full suite before any push', { at: 'act', text: 'Run the full suite before any push, then push' });
    seedProject([release, act]);
    const a = guideAnswer(ctx, ['engineering/release'], { home, env: ENV });
    if ('error' in a) throw new Error(a.error);
    const text = guideLines(a).join('\n');
    expect(text).toContain(release.id);
    expect(text).toContain(act.id);
    expect(text).toContain('Run the full suite before any push, then push');
    expect(text).toMatch(/^Before npm publish, git push, git tag, gh release, gh pr merge \(his act rules and patterns/m);
    // The same act text the gate would have opened on that push.
    const refused = push('s-shown-ref');
    expect(refused.refuse).toContain('Run the full suite before any push, then push');
    // An agent that ran guide was shown it: its push passes.
    expect(bash('s-shown', 'dreamcontext guide engineering/release')).toEqual({ refuse: null, inject: null });
    expect(push('s-shown').refuse).toBeNull();
  });

  it('an untagged vault: guide engineering/release still shows today\'s act text (nothing tagged, nothing hidden)', () => {
    const act = rule('project', 'Bump the version before publish', { at: 'act' });
    seedProject([act]);
    const a = guideAnswer(ctx, ['engineering/release'], { home, env: ENV });
    if ('error' in a) throw new Error(a.error);
    const text = guideLines(a).join('\n');
    expect(text).toContain(act.id);
    expect(text).not.toContain('No memory is tagged');
  });

  it('other release commands share the path: one refusal covers them', () => {
    expect(bash('s-6', 'vercel deploy --prod').refuse?.startsWith(`${ACT_REFUSAL_LEAD}vercel deploy\``)).toBe(true);
    expect(push('s-6').refuse).toBeNull();
  });
});

describe('AC7: paid generation refused, reversible work injected once per agent', () => {
  it('a first fal or elevenlabs call is refused once with its records', () => {
    const cost = rule('project', 'Show the cost before a paid run', { tags: { paths: ['design/creative'] } });
    seedProject([cost]);
    const fal = call('s-7', 'mcp__fal-ai__generate_image', {});
    expect(fal.refuse).toContain(cost.id);
    expect(call('s-7', 'mcp__fal-ai__generate_image', {}).refuse).toBeNull();
    expect(call('s-8', 'mcp__elevenlabs__text_to_speech', {}).refuse).toContain(cost.id);
    expect(bash('s-9', 'echo false fallback falsy')).toEqual({ refuse: null, inject: null });
  });

  it('a whiteboard mockup and a dashboard/ edit inject once per agent', () => {
    const mock = rule('project', 'Mockups at 390 and 1440', { tags: { paths: ['presentation/mockup'] } });
    const ui = rule('project', 'Use the design tokens', { tags: { paths: ['design/ui'] } });
    seedProject([mock, ui]);
    const wb = bash('s-10', 'dreamcontext whiteboard mockup login');
    expect(wb.refuse).toBeNull();
    expect(wb.inject?.text).toContain(mock.id);
    wb.inject!.serve();
    expect(bash('s-10', 'dreamcontext whiteboard mockup login').inject).toBeNull();

    const edit = { file_path: join(project, 'dashboard', 'src', 'Card.tsx') };
    const first = call('s-11', 'Edit', edit);
    expect(first.inject?.text).toContain(ui.id);
    first.inject!.serve();
    expect(call('s-11', 'Edit', edit).inject).toBeNull();
  });

  it('a sub-agent\'s first dashboard/ edit is injected even after the parent ran guide design', () => {
    const ui = rule('project', 'Use the design tokens', { tags: { paths: ['design/ui'] } });
    seedProject([ui]);
    bash('s-12', 'dreamcontext guide design');
    const edit = { file_path: join(project, 'dashboard', 'src', 'Card.tsx') };
    // design/ui is served for the parent; engineering/code carries no record here.
    expect(call('s-12', 'Edit', edit).inject).toBeNull();
    expect(call('s-12', 'Edit', edit, 'kid-1').inject?.text).toContain(ui.id);
  });
});

describe('AC8 and AC13: the session-start lines', () => {
  it('an untagged rule and a rule on an unknown leaf are delivered as today and counted untagged', () => {
    const tagged = rule('project', 'Tag the release before you push', { tags: { paths: ['engineering/release'] } });
    const untagged = rule('project', 'Untagged rule stays');
    const unknown = rule('project', 'Rule on a leaf this CLI does not know', { tags: { paths: ['design/holograms'] } });
    seedProject([tagged, untagged, unknown]);
    const block = preferencesBlock(ctx, { home })!;
    expect(block).toContain(untagged.id);
    expect(block).toContain(unknown.id);
    expect(eventsLine(ctx, null, null, home))
      .toBe('Events: design 0, engineering 1, writing 0, communication 0, presentation 0 · untagged 2 · dreamcontext guide <path>');
  });

  it('a tagged brain: soul verbatim without the update notice, every rule one line, no "more" line, one Events line', () => {
    const soulBody = '# Orchard\n\n- **Be brief.** Answers fit a phone screen.\n- Never ship on a Friday.';
    writeFileSync(join(ctx, 'core', '0.soul.md'), `${soulBody}\n\n<!-- dc:update-notice -->\nThis brain uses a newer dreamcontext memory; update the app.\n<!-- /dc:update-notice -->\n`);
    const always = rule('project', 'Answer him in plain words', { text: 'Answer him in plain words, no jargon at all', tags: { paths: ['communication/owner'], always: true } });
    const normal = rule('project', 'Use the design tokens', { tags: { paths: ['design/ui'] } });
    seedProject([always, normal, ...Array.from({ length: 30 }, (_, i) => rule('project', `Tagged rule ${i} about the release`, { tags: { paths: ['engineering/release'] } }))]);
    const snap = generateSnapshot(ctx);
    expect(snap).toContain(soulBody);
    expect(snap).not.toContain('dc:update-notice');
    expect(snap).not.toContain('update the app');
    expect(snap).toContain(`- Answer him in plain words [${always.id}, this project]`);
    expect(snap).not.toContain('no jargon at all');
    expect(snap).toContain(`- Use the design tokens [${normal.id}, this project]`);
    expect(snap).not.toMatch(/- … \d+ more: `dreamcontext learn list`/);
    expect(snap.split('\n').filter((l) => l.startsWith('Events: '))).toEqual([
      expect.stringMatching(/^Events: design 1, engineering 30, writing 0, communication 1, presentation 0 · untagged \d+ · dreamcontext guide <path>$/),
    ]);
  });

  it('zero tagged records: no Events line, no per-turn line, the soul as written', () => {
    const soul = '# Orchard\n\n- **Be brief.** Answers fit a phone screen.';
    writeFileSync(join(ctx, 'core', '0.soul.md'), `${soul}\n`);
    seedProject([rule('project', 'Untagged rule stays')]);
    const snap = generateSnapshot(ctx);
    expect(snap).toContain(soul);
    expect(snap).not.toMatch(/^Events: /m);
    expect(eventsLine(ctx, null, null, home)).toBeNull();
    expect(hasTaggedRecord(ctx, { gate: null, home })).toBe(false);
  });
});

describe('AC5 (delivery half): a second roster person gets nothing of the first person\'s layer', () => {
  beforeEach(() => {
    mkdirSync(join(ctx, 'people'), { recursive: true });
    writeFileSync(join(ctx, 'people', 'people.json'), JSON.stringify({
      version: 1,
      people: {
        'ada-north': { name: 'Ada North', emails: ['ada@orchard.test'], role: 'owner' },
        'ben-south': { name: 'Ben South', emails: ['ben@orchard.test'] },
      },
    }));
    writeFileSync(join(ctx, 'people', 'ada-north.md'), '---\nname: ada-north\ntype: person\n---\n\n## Preferences\n\n- ADA-PRIVATE dense tables please\n');
    writeFileSync(join(ctx, 'people', 'ben-south.md'), '---\nname: ben-south\ntype: person\n---\n\n## Preferences\n\n- Ben likes short notes\n');
    ensureMeFile(home, 'ada@orchard.test');
    const tagged = rule('person', 'Ada wants dense tables', { person: 'ada-north', tags: { paths: ['design/ui'], person: 'ada-north' } });
    const always = rule('person', 'Ada always reads numbers first', { at: 'always', person: 'ada-north' });
    writeStore(personStoreRef(ctx, 'ada-north', home), { version: 1, rules: [tagged, always] });
    resetMemoryIndexMemo();
    bumpMemoryIndexKey(ctx, home);
  });

  it('her own machine (gate open) gets them: the fixture is live', () => {
    process.env.DREAMCONTEXT_PERSON = 'ada-north';
    expect(preferencesBlock(ctx, { home })).toContain('Ada always reads numbers first');
    expect(call('s-ada', 'Edit', { file_path: join(project, 'dashboard', 'a.tsx') }).inject?.text).toContain('Ada wants dense tables');
  });

  it('with DREAMCONTEXT_PERSON set to the teammate: snapshot, sub-agent, dispatch and PreToolUse carry nothing of hers', () => {
    process.env.DREAMCONTEXT_PERSON = 'ben-south';
    const before = readFileSync(join(ctx, 'people', 'ada-north', 'rules.json'), 'utf-8');
    const snap = generateSnapshot(ctx);
    expect(snap).not.toContain('Ada wants dense tables');
    expect(snap).not.toContain('Ada always reads numbers first');
    expect(snap).not.toContain('ADA-PRIVATE');
    const child = helperLines(deliverForTurn(ctx, { surface: 'child', job: 'Build the dense tables screen' }, { home })) ?? '';
    expect(child).not.toContain('Ada');
    const dispatch = helperLines(deliverForTurn(ctx, { surface: 'dispatch', tool_input: { prompt: 'Build the dense tables screen' } }, { home })) ?? '';
    expect(dispatch).not.toContain('Ada');
    expect(call('s-ben', 'Edit', { file_path: join(project, 'dashboard', 'a.tsx') })).toEqual({ refuse: null, inject: null });
    expect(readFileSync(join(ctx, 'people', 'ada-north', 'rules.json'), 'utf-8')).toBe(before);
  });
});
