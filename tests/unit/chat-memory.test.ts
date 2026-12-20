/**
 * What memory did in one chat (plan core-tek-ekran C3, D7, D12; criterion 5), read from a fixture
 * transcript of the fictional vault Orchard.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTrace, foldTranscript, isCiteToken, parseDelivered, resetChatMemoryCache, transcriptIn } from '../../src/lib/chat-memory.js';
import type { ExploreIndex, ExploreItem } from '../../src/lib/memory-explore.js';

let tmp: string;
let root: string;
let dir: string;

beforeEach(() => {
  resetChatMemoryCache();
  tmp = mkdtempSync(join(tmpdir(), 'dc-chat-memory-'));
  root = join(tmp, 'orchard', '_dream_context');
  dir = join(tmp, 'projects', '-orchard');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'state', 'harvest-crates.md'), '---\nname: Harvest crates are counted\nstatus: todo\n---\n\nBody.\n');
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

function item(key: string, kind: ExploreItem['kind'], title: string, text = title): ExploreItem {
  return { key, kind, group: 'facts', browse: true, title, sub: '', topic: 'design', topics: ['design'], paths: [], text, tags: [], updatedAt: '', waiting: false };
}
const INDEX: ExploreIndex = {
  version: 2, counts: { waiting: 0, generated: 1, rules: 1, facts: 2, project: 0 }, builtMs: 0,
  items: [
    item('rec:r-0011223344', 'Fact', 'Apples ship on Mondays', 'Apples ship on Mondays. Trucks leave at six.'),
    item('rec:r-5566778899', 'Decision', 'Pears are out of scope', 'Pears are out of scope this year because the trees are young'),
    item('rule:ab12cd34ef', 'Preference', 'Show designs as pictures'),
    item('doc:harvest-calendar', 'Knowledge', 'Harvest calendar'),
  ],
};

const at = (m: number) => `2026-12-20T10:${String(m).padStart(2, '0')}:00.000Z`;
const att = (event: string, content: string | string[], m: number, type = 'hook_success') => ({ type: 'attachment', timestamp: at(m), attachment: { type, hookEvent: event, hookName: event, content } });
const user = (text: string, m: number) => ({ type: 'user', timestamp: at(m), message: { role: 'user', content: text } });
const tool = (id: string, name: string, input: Record<string, unknown>, m: number) => ({ type: 'assistant', timestamp: at(m), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id: string, text: string, m: number) => ({ type: 'user', timestamp: at(m), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
const say = (text: string, m: number) => ({ type: 'assistant', timestamp: at(m), message: { role: 'assistant', content: [{ type: 'text', text }] } });

function write(rows: unknown[], extra = ''): string {
  const file = join(dir, '11111111-2222-4333-8444-555555555555.jsonl');
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n' + extra);
  return file;
}

describe('C3: the chat trace', () => {
  it('reads every delivery, its via, why, level and tokens; never claims more than D7 levels', async () => {
    const recall = [
      '— Memory recall (Haiku · keyword search, top 4) —',
      '  [task · must] state/harvest-crates.md  (2k chars)',
      '    Why: The crate count is this turn\'s job.',
      '    > § Why: crates',
      '  [knowledge · must] knowledge/harvest-calendar.md  (3k chars)',
      '    Why: Picking dates.',
      '  [record] core/records.jsonl  (1k chars)',
      '    Why: The pear decision.',
      '    > Pears are out of scope this year because the trees are young',
      '  [knowledge] peerlab::knowledge/lesson-plans.md  (1k chars)',
      '    Why: A peer page.',
    ].join('\n');
    const file = write([
      att('SessionStart', '## Core\n- `r-0011223344` ★★★ Apples ship on Mondays.\n- `r-9999999999` someone else\'s record\n\n_Project context continues in part 2 of 2, delivered beside this one._', 1),
      att('SessionStart', '_Project context, part 2 of 2, continued._\n- Show designs as pictures [ab12cd34ef, this project]', 1),
      user('Count the crates', 2),
      att('UserPromptSubmit', `Before you answer him (his rules in force, \`dreamcontext learn\`):\n- Show designs as pictures [ab12cd34ef, said again]\n- Someone else's rule [zz99yy88xx]\n${recall}`, 2),
      tool('t1', 'Bash', { command: 'dreamcontext guide design/ui' }, 3),
      result('t1', '[ab12cd34ef] rule · person-global · design/ui\nShow designs as pictures.\n', 3),
      tool('t2', 'Read', { file_path: `${root}/knowledge/harvest-calendar.md` }, 4),
      att('UserPromptSubmit', 'Output too large. Preview: — Memory recall …', 5),
      say('Done: the harvest-calendar says September, and r-5566778899 keeps pears out.', 6),
    ], `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(2 * 1024 * 1024 + 10) }] } })}\n`);

    const { state } = await foldTranscript(file);
    const t = buildTrace(root, state, INDEX, { id: 'c', title: 'Crates' });
    const by = (k: string | null, title?: string) => t.items.find((i) => (k ? i.key === k : i.title === title));

    expect(t.turns).toBe(1);
    // Another person's core id is not told either (only this person's index ids).
    expect(t.start).toMatchObject({ coreIds: ['r-0011223344'], partial: false, cancelled: false });
    expect(t.start!.tokens).toBeGreaterThan(20);
    // The core record rode in the start: its tokens are the start's.
    expect(by('rec:r-0011223344')).toMatchObject({ via: 'start', tokens: 0, level: 'delivered', title: 'Apples ship on Mondays' });
    // Another person's record id never resolves: a bare label, no text.
    const other = t.items.find((i) => i.key === null && i.kind === 'Record' && i.via === 'start')!;
    expect(other).toMatchObject({ title: 'A memory record not shown here' });
    expect(other.why).toBeUndefined();
    expect(JSON.stringify(t)).not.toMatch(/someone else/);
    // The rule rode in the start, again every turn and from the guide: tokens add up.
    const r = by('rule:ab12cd34ef')!;
    expect(r).toMatchObject({ via: 'start', kind: 'Preference' });
    expect(r.times).toBe(3);
    expect(r.tokens).toBeGreaterThan(0);
    expect(t.items.find((i) => i.kind === 'Rule' && i.key === null)?.title).toBe('A rule not shown here');
    // Recall: a task by its own title, a document opened later and cited, a record by its passage, a peer page labelled.
    expect(by('task:harvest-crates')).toMatchObject({ kind: 'Task', title: 'Harvest crates are counted', via: 'recall', why: 'The crate count is this turn\'s job.' });
    expect(by('doc:harvest-calendar')).toMatchObject({ via: 'recall', level: 'cited', why: 'Picking dates.' });
    expect(by('doc:harvest-calendar')!.quote).toMatch(/harvest-calendar says September/);
    expect(by('rec:r-5566778899')).toMatchObject({ via: 'recall', level: 'cited' });
    expect(by(null, 'From peerlab')).toMatchObject({ via: 'recall' });
    // Every level is one of D7's three.
    expect(new Set(t.items.map((i) => i.level))).toEqual(new Set(['delivered', 'cited']));
    for (const i of t.items) expect(['delivered', 'opened', 'cited']).toContain(i.level);
    // The total is the start plus every item.
    expect(t.tokens).toBe(t.start!.tokens + t.items.reduce((n, i) => n + i.tokens, 0));
  });

  it('a lost snapshot part and a cancelled start are told honestly', async () => {
    let file = write([att('SessionStart', '_Project context continues in part 2 of 2, delivered beside this one._', 1)]);
    let t = buildTrace(root, (await foldTranscript(file)).state, INDEX, { id: 'c', title: '' });
    expect(t.start!.partial).toBe(true);
    resetChatMemoryCache();
    file = write([att('SessionStart', '', 1, 'hook_cancelled'), user('hi', 2)]);
    t = buildTrace(root, (await foldTranscript(file)).state, INDEX, { id: 'c', title: '' });
    expect(t.start).toMatchObject({ cancelled: true, tokens: 0 });
  });

  it('an archived task an older chat was handed is titled from its frontmatter, never opened', async () => {
    mkdirSync(join(root, 'state', 'archive'), { recursive: true });
    writeFileSync(join(root, 'state', 'archive', 'old-crates.md'), '---\nname: Old crates were counted\n---\n\nBody.\n');
    const recall = ['— Memory recall (keyword search) —', '  [task] state/archive/old-crates.md  (1k chars)', '  [task] state/archive/gone-task.md  (1k chars)'].join('\n');
    const file = write([user('crates?', 1), att('UserPromptSubmit', recall, 1)]);
    const t = buildTrace(root, (await foldTranscript(file)).state, INDEX, { id: 'c', title: '' });
    expect(t.items.find((i) => i.title === 'Old crates were counted')).toMatchObject({ key: null, kind: 'Task', via: 'recall' });
    expect(t.items.find((i) => i.title === 'A task')).toMatchObject({ key: null, kind: 'Task' });
  });

  it('a whole slug or id is a cite whatever its first segment or digits; memory read counts in every form', async () => {
    const ix: ExploreIndex = { ...INDEX, items: [...INDEX.items, item('doc:dreamcontext-apps', 'Knowledge', 'Apps'), item('rule:abcdefghij', 'Rule', 'Letters only'), item('doc:patterns/diagnostic-repair-loop', 'Pattern', 'Repair loop'), item('doc:crate-sizes', 'Knowledge', 'Crate sizes')] };
    const recall = ['— Memory recall —', '  [knowledge] knowledge/dreamcontext-apps.md  (1k chars)', '  [pattern] knowledge/patterns/diagnostic-repair-loop.md  (1k chars)', '  [knowledge] knowledge/crate-sizes.md  (1k chars)'].join('\n');
    const file = write([
      user('apps?', 1),
      att('UserPromptSubmit', `- Letters only [abcdefghij, this project]\n${recall}`, 1),
      tool('t1', 'Bash', { command: `dreamcontext memory read --sections "A|B" knowledge/patterns/diagnostic-repair-loop.md` }, 2),
      tool('t2', 'Bash', { command: `dreamcontext memory read '${root}/knowledge/crate-sizes.md'` }, 2),
      say('Per `dreamcontext-apps` and rule abcdefghij, done.', 3),
    ]);
    const t = buildTrace(root, (await foldTranscript(file)).state, ix, { id: 'c', title: '' });
    const lv = (k: string) => t.items.find((i) => i.key === k)?.level;
    expect(lv('doc:dreamcontext-apps')).toBe('cited');
    expect(lv('rule:abcdefghij')).toBe('cited');
    expect(lv('doc:patterns/diagnostic-repair-loop')).toBe('opened');
    expect(lv('doc:crate-sizes')).toBe('opened');
  });

  it('one cite contract: ids and slugs of any shape are tokens, short or partial words are not', () => {
    for (const w of ['abcdefghij', 'ab12cd34ef', 'r-0011223344', 'dreamcontext-apps', Array.from({ length: 34 }, () => 'ab').join('-')]) expect(isCiteToken(w)).toBe(true);
    for (const w of ['apples', 'a-b', 'abcdefghijk', 'Dreamcontext-apps', 'x--y', '-leading']) expect(isCiteToken(w)).toBe(false);
  });

  it('a page whose slug is one plain word is never cited by that word', async () => {
    const ix: ExploreIndex = { ...INDEX, items: [...INDEX.items, item('doc:onboarding', 'Knowledge', 'Onboarding')] };
    const file = write([user('go', 1), att('UserPromptSubmit', '— Memory recall —\n  [knowledge] knowledge/onboarding.md  (1k chars)', 1), say('The onboarding flow is fine.', 2)]);
    const t = buildTrace(root, (await foldTranscript(file)).state, ix, { id: 'c', title: '' });
    expect(t.items.find((i) => i.key === 'doc:onboarding')?.level).toBe('delivered');
  });

  it('a task slug of any length is cited whole', async () => {
    const slug = Array.from({ length: 30 }, (_, i) => `w${i}`).join('-');
    writeFileSync(join(root, 'state', `${slug}.md`), '---\nname: A long task\n---\n');
    const file = write([user('go', 1), att('UserPromptSubmit', `— Memory recall —\n  [task] state/${slug}.md  (1k chars)`, 1), say(`Working on ${slug} now.`, 2)]);
    const t = buildTrace(root, (await foldTranscript(file)).state, INDEX, { id: 'c', title: '' });
    expect(t.items.find((i) => i.key === `task:${slug}`)?.level).toBe('cited');
  });

  it('a Read of a brain file with no delivery joins as opened', async () => {
    const file = write([user('look', 1), tool('t9', 'Read', { file_path: `${root}/knowledge/harvest-calendar.md` }, 2)]);
    const t = buildTrace(root, (await foldTranscript(file)).state, INDEX, { id: 'c', title: '' });
    expect(t.items).toEqual([expect.objectContaining({ key: 'doc:harvest-calendar', via: 'read', level: 'opened' })]);
  });

  it('parses hook lines without inventing rules from task brackets', () => {
    const got = parseDelivered('- [ ] a task\n  [task] state/x.md  (1k chars)\n- Keep it short [k9k9k9k9k9]', 'recall', at(1));
    expect(got.map((g) => g.ref)).toEqual([{ t: 'path', path: 'state/x.md', hitType: 'task' }, { t: 'rule', id: 'k9k9k9k9k9' }]);
    expect(got[1]!.via).toBe('rules');
  });
});

describe('C3.1: the transcript must be a plain file inside the project folders', () => {
  it('finds a real one, refuses a symlink and a file outside', () => {
    const id = '11111111-2222-4333-8444-555555555555';
    writeFileSync(join(dir, `${id}.jsonl`), '');
    expect(transcriptIn([dir], id)).toBe(join(dir, `${id}.jsonl`));
    const outside = join(tmp, 'outside.jsonl');
    writeFileSync(outside, '');
    const id2 = '22222222-2222-4333-8444-555555555555';
    symlinkSync(outside, join(dir, `${id2}.jsonl`));
    expect(transcriptIn([dir], id2)).toBeNull();
    expect(transcriptIn([dir], '33333333-2222-4333-8444-555555555555')).toBeNull();
  });
});
