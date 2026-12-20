import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureMeFile, newEventId, newRuleId, personalStoreRef, projectStoreRef, writeStore,
  type AtTag, type RuleEvent, type RuleRecord, type RuleScope,
} from '../../src/lib/rules-store.js';
import {
  DISPATCH_RULES_OPEN, actKind, actRefusal, appendToDispatch, deliverForTurn, foldLines, helperLines,
  momentLines, preferencesBlock, promptSurface, rulesInForce,
} from '../../src/lib/rules-delivery.js';
import { firstActInSession } from '../../src/lib/hook-delivery.js';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { HOOK_OUTPUT_MAX_CHARS } from '../../src/lib/snapshot-budget.js';

let tmp: string;
let home: string;
let ctx: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-rules-delivery-'));
  home = join(tmp, 'home');
  ctx = join(tmp, 'orchard', '_dream_context');
  mkdirSync(join(ctx, 'core'), { recursive: true });
  mkdirSync(join(ctx, 'knowledge', 'patterns'), { recursive: true });
  mkdirSync(home, { recursive: true });
  ensureMeFile(home, 'gardener@example.com');
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const NOW = new Date('2026-11-05T10:00:00Z');
const T0 = '2026-11-02T09:00:00.000Z';

function rule(scope: RuleScope, headline: string, opts: { at?: AtTag; text?: string; status?: 'active' | 'proposed'; hot?: boolean } = {}): RuleRecord {
  const create: RuleEvent = {
    eid: newEventId(), at: T0, op: 'create', by: 'owner', conversation: 'c1', status: opts.status ?? 'active',
    headline, text: opts.text ?? headline, ...(opts.at ? { at_tag: opts.at } : {}),
    quotes: [{ text: headline.toLowerCase(), turn: `t-${headline.length}`, via: 'composer', occasion: 'o1' }],
  };
  const events: RuleEvent[] = [create];
  if (opts.hot) {
    events.push({ eid: newEventId(), at: '2026-11-04T09:00:00.000Z', op: 'same', by: 'owner', conversation: 'c2', quotes: [{ text: 'again', turn: 't-again', via: 'telegram', occasion: 'o2' }] });
  }
  return { id: newRuleId(), scope, created: { at: T0, by: 'owner', person: '' }, events };
}

function seed(me: RuleRecord[], project: RuleRecord[] = []): void {
  writeStore(personalStoreRef(home), { version: 1, rules: me });
  if (project.length) writeStore(projectStoreRef(ctx, home), { version: 1, rules: project });
}

describe('promptSurface: the harness wrapper around a task notification', () => {
  // talimat-sadelestirme (2026-12-20): Claude Code now puts a "[SYSTEM NOTIFICATION - NOT USER INPUT]"
  // preamble before <task-notification>; read as his words, every such turn got an owner turn's rules.
  it('a wrapped task notification is a finished turn, never his words', () => {
    const wrapped = '[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, NOT a message from the user.\n\n<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>';
    expect(promptSurface(wrapped)).toBe('finished');
  });

  it('only the preamble paragraph goes: his words after a blank line stay his', () => {
    expect(promptSurface('[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated event.\n\nbunu da düzelt lütfen, raporu yeniden yaz')).toBe('owner');
  });
});

describe('rules-delivery: session start (criterion 7 as replaced)', () => {
  it('every active rule of both stores is in the block with its id; proposed ones are named, not in force', () => {
    const a = rule('me', 'Write to him in plain Turkish', { at: 'always' });
    const b = rule('me', 'Numbers first in a report', { at: 'report' });
    const c = rule('project', 'Run the linter before a push');
    const p = rule('me', 'Ask before a paid run', { status: 'proposed' });
    seed([a, b, p], [c]);
    const block = preferencesBlock(ctx, { home, now: NOW })!;
    for (const r of [a, b, c]) expect(block).toContain(`[${r.id}`);
    expect(block).toContain('Write to him in plain Turkish');
    expect(block).toContain('this project');
    expect(block).toMatch(new RegExp(`Waiting for his word.*${p.id}`));
    expect(block.split('\n').filter((l) => l.includes(p.id))).toHaveLength(1);
  });

  it('a rule over the length limits is still in the block (it was dropped silently before 2026-12-19)', () => {
    const head = 'Write every report to him in plain Turkish, numbers first, no jargon at all';
    const long = rule('me', head, { text: `${head}. `.repeat(5).trim() });
    seed([long]);
    const block = preferencesBlock(ctx, { home, now: NOW })!;
    expect(block).toContain(`[${long.id}`);
  });

  it('nothing stored: no block; an unreadable store says so and never reads as empty', () => {
    expect(preferencesBlock(ctx, { home, now: NOW })).toBeNull();
    writeFileSync(join(ctx, 'core', 'RULES.json'), '{ not json');
    expect(preferencesBlock(ctx, { home, now: NOW })).toMatch(/project rules store is unreadable/);
  });

  it('60 active rules: all in the block; past its room the lightest fold into one "more" line, never cut mid-rule', () => {
    const many = Array.from({ length: 60 }, (_, i) => rule('me', `Rule number ${i} about how reports are written to him`));
    seed(many);
    const block = preferencesBlock(ctx, { home, now: NOW })!;
    for (const r of many) expect(block).toContain(r.id);
    const tight = preferencesBlock(ctx, { home, now: NOW, max: 700 })!;
    const lines = tight.split('\n').filter((l) => l.startsWith('- '));
    expect(lines.at(-1)).toMatch(/^- … \d+ more: `dreamcontext learn list`$/);
    for (const l of lines.slice(0, -1)) expect(l).toMatch(/\[[a-z2-7]{10}\]$/);
  });
});

describe('rules-delivery: by position (P1, sub-agent, dispatch)', () => {
  it('an owner turn gets always and hot rules; report/ask and plain rules ride only at session start (D4)', () => {
    const a = rule('me', 'Plain Turkish, no jargon', { at: 'always' });
    const r = rule('me', 'Numbers first', { at: 'report' });
    const h = rule('project', 'Never merge without his word', { hot: true, text: 'Merge, push, tag only when he says so' });
    const plain = rule('project', 'Tests next to the code');
    seed([a, r], [h, plain]);
    const d = deliverForTurn(ctx, { surface: 'owner', prompt: 'durum nedir' }, { home, now: NOW });
    const text = momentLines(d)!;
    expect(text).toMatch(/^Before you answer him/);
    expect(text).toContain(a.id);
    expect(text).not.toContain(r.id);
    expect(text).toContain(`${h.id}, said again, this project]: Merge, push, tag only when he says so`);
    expect(text).not.toContain(plain.id);
    expect(d.matched).toEqual([]);
  });

  it('a sub-agent start and a dispatch carry every always and hot rule, not report ones', () => {
    const a = rule('me', 'Plain Turkish', { at: 'always' });
    const r = rule('me', 'Numbers first', { at: 'report' });
    const h = rule('me', 'Opus for sub-agents', { hot: true });
    seed([a, r, h]);
    const child = helperLines(deliverForTurn(ctx, { surface: 'child' }, { home, now: NOW }))!;
    expect(child).toContain(a.id);
    expect(child).toContain(h.id);
    expect(child).not.toContain(r.id);
    expect(child).toContain('dreamcontext learn list --me');
    const prompt = appendToDispatch('Find the bug', deliverForTurn(ctx, { surface: 'dispatch', tool_input: { prompt: 'Find the bug' } }, { home, now: NOW }))!;
    expect(prompt.startsWith('Find the bug\n\n<dreamcontext-owner-rules>')).toBe(true);
    expect(prompt).toContain(a.id);
    // Never appended twice (a re-dispatch of an already appended prompt).
    expect(appendToDispatch(prompt, deliverForTurn(ctx, { surface: 'dispatch' }, { home, now: NOW }))).toBeNull();
    expect(prompt.split(DISPATCH_RULES_OPEN)).toHaveLength(2);
  });

  it('60 always rules on a sub-agent start: every one while under the host limit', () => {
    seed(Array.from({ length: 60 }, (_, i) => rule('me', `Always rule ${i} for every helper agent`, { at: 'always' })));
    const d = deliverForTurn(ctx, { surface: 'child' }, { home, now: NOW, max: HOOK_OUTPUT_MAX_CHARS - 2_000 });
    expect(d.always.length + d.moment.length).toBe(60);
    expect([...d.always, ...d.moment].some((l) => l.includes('more:'))).toBe(false);
  });

  it('a machine turn gets nothing; a task notification is a finished-work event', () => {
    seed([rule('me', 'Numbers first', { at: 'report' })]);
    expect(promptSurface('<task-notification>done</task-notification>')).toBe('finished');
    expect(promptSurface('[super event] child finished')).toBe('finished');
    expect(promptSurface('[dreamcontext] The app was restarted while you were working, so go on.')).toBe('finished');
    expect(promptSurface('bunu düzelt')).toBe('owner');
    expect(deliverForTurn(ctx, { surface: 'machine' }, { home, now: NOW }).chars).toBe(0);
    expect(momentLines(deliverForTurn(ctx, { surface: 'finished' }, { home, now: NOW }))).toBeNull();
  });

  it('K4: finished work carries always, hot and language rules (not report/ask); the language rule goes when the turn has its own [owner language] line', () => {
    const a = rule('me', 'Plain words, no jargon', { at: 'always' });
    const r = rule('me', 'Numbers first', { at: 'report' });
    const q = rule('me', 'Ask before a paid run', { at: 'ask' });
    const h = rule('me', 'Opus for sub-agents', { hot: true });
    const lang = rule('me', 'Write to him in Turkish');
    seed([a, r, q, h, lang]);
    const d = deliverForTurn(ctx, { surface: 'finished', prompt: '[super event] child finished' }, { home, now: NOW });
    const text = momentLines(d)!;
    // Measured 2026-12-10: the hot report rule left the finished turn and the events suite lost ~6 points.
    for (const kept of [lang, a, h]) expect(text).toContain(kept.id);
    for (const gone of [r, q]) expect(text).not.toContain(gone.id);
    const withLine = momentLines(deliverForTurn(ctx, { surface: 'finished', prompt: '[super event] done\n[owner language] The owner writes Turkish.' }, { home, now: NOW }))!;
    expect(withLine).not.toContain(lang.id);
    for (const kept of [a, h]) expect(withLine).toContain(kept.id);
    // The owner turn keeps the language rule, always and hot.
    const owner = momentLines(deliverForTurn(ctx, { surface: 'owner', prompt: 'durum' }, { home, now: NOW }))!;
    for (const kept of [a, h, lang]) expect(owner).toContain(kept.id);
    for (const gone of [r, q]) expect(owner).not.toContain(gone.id);
  });

  it('K4: a hot rule whose headline is its own text cut prints the text once', () => {
    const long = 'Soru kartları azalsın: ajan karar verebildiği yerde soru kartı açmaz, kararı verir ve söyler';
    const h = rule('me', 'Soru kartları azalsın: ajan karar verebildiği yerde soru…', { hot: true, text: long });
    seed([h]);
    const text = momentLines(deliverForTurn(ctx, { surface: 'owner', prompt: 'durum' }, { home, now: NOW }))!;
    expect(text).toContain(`- ${long} [${h.id}, said again]`);
    expect(text.split('Soru kartları azalsın')).toHaveLength(2);
  });

  it('a vault whose person shares no email with me.json gets no personal rule, and says so', () => {
    mkdirSync(join(ctx, 'people'), { recursive: true });
    writeFileSync(join(ctx, 'people', 'people.json'), JSON.stringify({ version: 1, people: { pat: { name: 'Pat', emails: ['pat@example.org'] } } }));
    process.env.DREAMCONTEXT_PERSON = 'pat';
    try {
      seed([rule('me', 'Plain Turkish', { at: 'always' })]);
      const d = deliverForTurn(ctx, { surface: 'child' }, { home, now: NOW });
      expect(helperLines(d)).toBeNull();
      expect(preferencesBlock(ctx, { home, now: NOW })).toMatch(/not shown here/);
    } finally { delete process.env.DREAMCONTEXT_PERSON; }
  });

  it('fold keeps whole lines and names the rest', () => {
    const out = foldLines(['- aaaa', '- bbbb', '- cccc'], 16, (n) => `+${n}`);
    expect(out).toEqual(['- aaaa', '+2']);
  });
});

describe('rules-delivery: before something that cannot be taken back (criterion 16)', () => {
  it('recognises the fixed list as tokens anywhere in the line, and nothing else', () => {
    const bash = (command: string) => actKind('Bash', { command });
    expect(bash('npm publish')).toBe('npm publish');
    expect(bash('cd pkg && npm publish --access public')).toBe('npm publish');
    expect(bash('git -C dir push origin main')).toBe('git push');
    expect(bash('git tag v1.2.0')).toBe('git tag');
    expect(bash('git tag -l')).toBeNull();
    expect(bash('gh release create v1')).toBe('gh release');
    expect(bash('gh release list')).toBeNull();
    expect(bash('gh pr merge 12 --squash')).toBe('gh pr merge');
    expect(bash('npm test')).toBeNull();
    expect(bash('git status')).toBeNull();
    // The act is the binary's own subcommand: never a word in a message or a later argument.
    expect(bash('git stash push -m wip')).toBeNull();
    expect(bash('git commit -m "feat: push notification permission"')).toBeNull();
    expect(bash('git add -A && git commit -m "fix push token refresh"')).toBeNull();
    expect(bash("git commit -m 'chore: npm publish notes; git push later'")).toBeNull();
    expect(bash('npm run publish-docs')).toBeNull();
    expect(bash('gh issue create --title "merge the pr"')).toBeNull();
    expect(bash('git add -A && git commit -m "x" && git push origin main')).toBe('git push');
    expect(bash('/usr/bin/git push')).toBe('git push');
    expect(bash('npm -w pkg publish')).toBe('npm publish');
    expect(bash('gh -R o/r pr merge 3')).toBe('gh pr merge');
    expect(bash('git -c user.name="A B" push')).toBe('git push');
    expect(bash('env X=1 git push')).toBe('git push');
    expect(bash('time git push')).toBe('git push');
    expect(bash('npm --access public publish')).toBe('npm publish');
    expect(bash('yarn npm publish')).toBe('npm publish');
    expect(actKind('mcp__slack__send_message', {})).toBe('send');
    expect(actKind('mcp__slack__read_channel', {})).toBeNull();
    expect(actKind('Read', { file_path: 'x' })).toBeNull();
  });

  it('npm publish opens the late section of an act pattern whole, not its title and not the lead', () => {
    writeFileSync(join(ctx, 'knowledge', 'patterns', 'release-checklist.md'), [
      '---', 'name: Release checklist', 'description: How a release goes out', 'at: act', '---', '',
      '# Release checklist', '', 'Lead text about the release train.', '',
      '## Build', '', 'Build the dashboard first.', '',
      '## Before npm publish', '', 'Run `npm whoami` and stop if it is not the owner account.', '',
    ].join('\n'));
    const r = rule('me', 'Ask him before anything goes out', { at: 'act' });
    seed([r]);
    const d = deliverForTurn(ctx, { surface: 'act', tool_name: 'Bash', tool_input: { command: 'npm publish' } }, { home, now: NOW });
    const reason = actRefusal('npm publish', d)!;
    expect(reason).toContain('## Before npm publish\n\nRun `npm whoami` and stop if it is not the owner account.');
    expect(reason).not.toContain('Lead text about the release train');
    expect(reason).toContain(r.id);
    expect(reason).toMatch(/run the same call again/);
  });

  it('an act rule about publishing does not stop a push; no act rule or pattern: nothing to refuse', () => {
    seed([rule('me', 'Run npm whoami before you publish', { at: 'act' })]);
    const push = deliverForTurn(ctx, { surface: 'act', tool_name: 'Bash', tool_input: { command: 'git push' } }, { home, now: NOW });
    expect(actRefusal('git push', push)).toBeNull();
    const pub = deliverForTurn(ctx, { surface: 'act', tool_name: 'Bash', tool_input: { command: 'npm publish' } }, { home, now: NOW });
    expect(actRefusal('npm publish', pub)).toContain('npm whoami');
  });

  it('stopped once per act and session; no session id never holds a call', () => {
    expect(firstActInSession('s-1', 'npm publish', home)).toBe(true);
    expect(firstActInSession('s-1', 'npm publish', home)).toBe(false);
    expect(firstActInSession('s-1', 'git push', home)).toBe(true);
    expect(firstActInSession('s-2', 'npm publish', home)).toBe(true);
    expect(firstActInSession('', 'npm publish', home)).toBe(false);
  });
});

describe('per-record delivery (plan kural-yeri C1, decisions 9 and 12)', () => {
  /** A rule with tags on its create event (what `learn --paths` writes). */
  function tagged(scope: RuleScope, headline: string, tags: Partial<RuleEvent>, opts: { at?: AtTag; text?: string } = {}): RuleRecord {
    const r = rule(scope, headline, opts);
    Object.assign(r.events[0]!, tags);
    return r;
  }

  it('zero tagged records: the block is byte for byte today\'s', () => {
    const c: RuleRecord = { ...rule('project', 'Run the linter before a push'), id: 'aaaaaaaaaa' };
    const d: RuleRecord = { ...rule('project', 'Numbers first in a report', { text: 'Numbers first, then the story' }), id: 'bbbbbbbbbb' };
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [c, d] });
    const block = preferencesBlock(ctx, { home: join(tmp, 'nobody'), now: NOW });
    const lines = block!.split('\n');
    expect(lines.slice(0, 3)).toEqual([
      '### His preferences (learned rules, `dreamcontext learn`)',
      '',
      'Every rule below is in force. Follow each one; edit one by its id (`learn --same|--replaces <id>`), never add a twin.',
    ]);
    expect(lines.slice(3).sort()).toEqual([
      '- Numbers first in a report [bbbbbbbbbb, this project]',
      '- Run the linter before a push [aaaaaaaaaa, this project]',
    ]);
  });

  it('session start: every rule one line, a tagged critical one in full; per turn a tagged rule rides only when always', () => {
    const untagged = rule('project', 'Untagged rule stays');
    const normal = tagged('project', 'Tagged normal rule', { paths: ['design/ui'] });
    const crit = tagged('project', 'Tagged critical rule', { paths: ['engineering/release'], severity: 'critical' }, { text: 'Never push without the tests green' });
    const always = tagged('project', 'Tagged always rule', { paths: ['communication/owner'], always: true }, { text: 'Always answer him in Turkish, briefly' });
    const unknownLeaf = tagged('project', 'Rule on an unknown leaf', { paths: ['design/holograms'] });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [untagged, normal, crit, always, unknownLeaf] });
    const block = preferencesBlock(ctx, { home: join(tmp, 'nobody'), now: NOW })!;
    expect(block).toContain(untagged.id);
    // Its event may never fire in a session: the one line stays (Tilki: 12 of 37 rules reached no agent).
    expect(block).toContain(`- Tagged normal rule [${normal.id}, this project]`);
    expect(block).toContain(`Tagged critical rule [${crit.id}, this project]: Never push without the tests green`);
    expect(block).toContain(`- Tagged always rule [${always.id}, this project]`);
    expect(block).not.toContain('Always answer him in Turkish, briefly');
    // A path this CLI does not know keeps today's delivery (criterion 8).
    expect(block).toContain(unknownLeaf.id);
    const turn = deliverForTurn(ctx, { surface: 'owner', prompt: 'hello' }, { home: join(tmp, 'nobody'), now: NOW });
    expect(turn.always.join('\n')).toContain(always.id);
    expect([...turn.always, ...turn.moment, ...turn.matched].join('\n')).not.toContain(normal.id);
  });

  // talimat-sadelestirme (2026-12-20): on a V2 brain a critical rule whose headline is its text's cut
  // start is written once, the text whole; a V1 brain keeps the two-part line.
  it('session start, V2: a cut headline is not written before its own text', () => {
    const crit = tagged('project', 'Never push without the…', { paths: ['engineering/release'], severity: 'critical' }, { text: 'Never push without the tests green on the shipped commit' });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [crit] });
    const v1 = preferencesBlock(ctx, { home: join(tmp, 'nobody'), now: NOW })!;
    expect(v1).toContain(`- Never push without the… [${crit.id}, this project]: Never push without the tests green on the shipped commit`);
    writeMemoryV2Mark(ctx, { by: 'test' });
    const v2 = preferencesBlock(ctx, { home: join(tmp, 'nobody'), now: NOW })!;
    expect(v2).toContain(`- Never push without the tests green on the shipped commit [${crit.id}, this project]`);
    expect(v2).not.toContain('without the…');
  });

  // hafiza-artik-kok (plan core-ekrani-v2 D7): on V2 a critical, hot or act line is the rule's text
  // alone for every rule, even one with a real title, so a filled title never makes a line longer.
  it('V2: a titled critical and a hot rule ride as their text alone; V1 keeps title and text', () => {
    const crit = tagged('project', 'Tests green first', { paths: ['engineering/release'], severity: 'critical' }, { text: 'Never push without the tests green' });
    const hot = rule('project', 'His word before a merge', { hot: true, text: 'Merge, push, tag only when he says so' });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [crit, hot] });
    const v1Block = preferencesBlock(ctx, { home: join(tmp, 'nobody'), now: NOW })!;
    expect(v1Block).toContain(`- Tests green first [${crit.id}, this project]: Never push without the tests green`);
    const v1Turn = momentLines(deliverForTurn(ctx, { surface: 'owner', prompt: 'durum' }, { home: join(tmp, 'nobody'), now: NOW }))!;
    expect(v1Turn).toContain(`- His word before a merge [${hot.id}, said again, this project]: Merge, push, tag only when he says so`);
    writeMemoryV2Mark(ctx, { by: 'test' });
    const v2Block = preferencesBlock(ctx, { home: join(tmp, 'nobody'), now: NOW })!;
    expect(v2Block).toContain(`- Never push without the tests green [${crit.id}, this project]`);
    expect(v2Block).not.toContain('Tests green first');
    const v2Turn = momentLines(deliverForTurn(ctx, { surface: 'owner', prompt: 'durum' }, { home: join(tmp, 'nobody'), now: NOW }))!;
    expect(v2Turn).toContain(`- Merge, push, tag only when he says so [${hot.id}, said again, this project]`);
    expect(v2Turn).not.toContain('His word before a merge');
  });

  it('no event wrote a severity: his never/always words make a tagged rule critical in the view, so it rides in full', () => {
    const never = tagged('project', 'Never push on Fridays', { paths: ['engineering/release'] }, { text: 'Never push on Fridays, the release waits' });
    const plain = tagged('project', 'Push from the release branch', { paths: ['engineering/release'] });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [never, plain] });
    const r = rulesInForce(ctx, { home: join(tmp, 'nobody'), now: NOW });
    expect(r.active.find((v) => v.id === never.id)!.severity).toBe('critical');
    expect(r.active.find((v) => v.id === plain.id)!.severity).toBe('high');
    const block = preferencesBlock(ctx, { home: join(tmp, 'nobody'), now: NOW })!;
    expect(block).toContain(`Never push on Fridays [${never.id}, this project]: Never push on Fridays, the release waits`);
    // Headline only (no ": text"); the line may close the block, so the end of text counts as its end.
    expect(`${block}\n`).toContain(`- Push from the release branch [${plain.id}, this project]\n`);
  });

  it('a tagged always rule never rides per-message relevance; an untagged one still matches its job', () => {
    const job = 'Write the release notes for the orchard pricing page and check the copy tone';
    const untagged = rule('project', 'Release notes copy tone stays plain');
    const taggedNormal = tagged('project', 'Release notes pricing copy tone short', { paths: ['writing/copy'] });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [untagged, taggedNormal] });
    const d = deliverForTurn(ctx, { surface: 'dispatch', tool_input: { prompt: job } }, { home: join(tmp, 'nobody'), now: NOW });
    expect(d.matched.join('\n')).not.toContain(taggedNormal.id);
  });

  it('the act refusal keeps today\'s text for an untagged act rule; a tagged act rule waits for its detector', () => {
    const untagged = rule('project', 'Bump the version before publish', { at: 'act' });
    const taggedAct = tagged('project', 'Publish only from main', { paths: ['engineering/release'] }, { at: 'act' });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [untagged, taggedAct] });
    const d = deliverForTurn(ctx, { surface: 'act', tool_name: 'Bash', tool_input: { command: 'npm publish' } }, { home: join(tmp, 'nobody'), now: NOW });
    const text = actRefusal('npm publish', d)!;
    expect(text.startsWith('Not run yet: this is `npm publish`')).toBe(true);
    expect(text).toContain(untagged.id);
    expect(text).not.toContain(taggedAct.id);
  });

  it('a tagged rule on talking to him rides his turns and finished work (that turn is its event); other tagged rules do not', () => {
    const owner = tagged('project', 'Lead with the result', { paths: ['communication/owner'] });
    const report = tagged('project', 'Reports name what changed', { paths: ['presentation/report'] });
    const root = tagged('project', 'Plain words with him', { paths: ['communication'] });
    const ui = tagged('project', 'Buttons use one verb', { paths: ['design/ui'] });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [owner, report, root, ui] });
    const opts = { home: join(tmp, 'nobody'), now: NOW };
    for (const surface of ['owner', 'finished'] as const) {
      const d = deliverForTurn(ctx, { surface, prompt: 'how did it go?' }, opts);
      const text = [...d.always, ...d.moment, ...d.matched].join('\n');
      for (const r of [owner, report, root]) expect(text, `${surface}: ${r.id}`).toContain(r.id);
      expect(text).not.toContain(ui.id);
    }
    const child = deliverForTurn(ctx, { surface: 'child', prompt: 'build the pricing page' }, opts);
    expect([...child.always, ...child.moment, ...child.matched].join('\n')).not.toContain(owner.id);
    // Session start carries it too, as one line like every rule.
    expect(preferencesBlock(ctx, opts) ?? '').toContain(`- Lead with the result [${owner.id}, this project]`);
  });
});
