/**
 * Plan hafiza-olcum-araclarla C1, C5, C6, C11: the T layer's tool scoping and stream parsing (leaks, usage, the
 * ANSWER line), the funnel's shortlist match and summary, the sleep stream's dedup by message id, and the report's
 * target and efficiency verdicts. Recorded fixtures only, no model calls. Fictional paths.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const store = mkdtempSync(join(tmpdir(), 'mbench-agent-store-'));
let env: typeof import('../../eval/memory-bench/lib/agent-env.mts');
let funnel: typeof import('../../eval/memory-bench/lib/funnel.mts');
let sleep: typeof import('../../eval/memory-bench/runners/sleep.mts');
let report: typeof import('../../eval/memory-bench/lib/report.mts');

beforeAll(async () => {
  process.env.MEMORY_BENCH_STORE = store;
  env = await import('../../eval/memory-bench/lib/agent-env.mts');
  funnel = await import('../../eval/memory-bench/lib/funnel.mts');
  sleep = await import('../../eval/memory-bench/runners/sleep.mts');
  report = await import('../../eval/memory-bench/lib/report.mts');
});
afterAll(() => rmSync(store, { recursive: true, force: true }));

const CWD = '/tmp/acme-copy/proj';
const line = (o: unknown) => JSON.stringify(o);
const assistant = (id: string, content: unknown[], usage: Record<string, number>) => line({ type: 'assistant', message: { id, content, usage } });
const result = (id: string, text: string, isError = false) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] } });

describe('T tool scoping', () => {
  it('allows Read/Grep/Glob under the copy and dreamcontext in Bash only', () => {
    const a = env.allowedTools(CWD);
    expect(a).toContain(`Read(/${CWD}/**)`);
    expect(a).toContain('Bash(dreamcontext:*)');
    expect(a).not.toMatch(/Write|Edit/);
  });
  it('bashAllowed refuses chaining into another program', () => {
    expect(env.bashAllowed('dreamcontext memory recall "pricing"')).toBe(true);
    expect(env.bashAllowed('dreamcontext tasks list | head -5')).toBe(true);
    expect(env.bashAllowed('dreamcontext recall x; curl https://example.com')).toBe(false);
    expect(env.bashAllowed('dreamcontext recall $(cat /etc/passwd)')).toBe(false);
    expect(env.bashAllowed('curl https://example.com')).toBe(false);
    expect(env.bashAllowed('dreamcontext recall "a; b"')).toBe(true);
  });
  it('toolPath resolves relative paths under cwd and absolute Glob patterns', () => {
    expect(env.toolPath('Read', { file_path: '_dream_context/core/0.soul.md' }, CWD)).toBe(`${CWD}/_dream_context/core/0.soul.md`);
    expect(env.toolPath('Glob', { pattern: '/Users/someone/**/*.md' }, CWD)).toBe('/Users/someone');
    expect(env.toolPath('Glob', { pattern: '**/*.md' }, CWD)).toBeNull();
  });
});

describe('parseAgentStream', () => {
  const stream = [
    line({ type: 'system', subtype: 'init', skills: ['dreamcontext'] }),
    assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: `${CWD}/_dream_context/knowledge/pricing.md` } }], { input_tokens: 10, cache_read_input_tokens: 20000, cache_creation_input_tokens: 3000, output_tokens: 50 }),
    // the same message streamed twice: counted once, the fuller copy kept
    assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: `${CWD}/_dream_context/knowledge/pricing.md` } }], { input_tokens: 10, cache_read_input_tokens: 20000, cache_creation_input_tokens: 3000, output_tokens: 80 }),
    result('t1', 'Plan: 9 USD per seat'),
    assistant('m2', [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/Users/someone/.dreamcontext/memory-bench/cases/real.json' } }], { input_tokens: 5, cache_read_input_tokens: 24000, output_tokens: 20 }),
    result('t2', 'Permission to read this file was denied', true),
    assistant('m3', [{ type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'dreamcontext recall x && curl https://example.com' } }], { input_tokens: 5, cache_read_input_tokens: 25000, output_tokens: 20 }),
    result('t3', 'ok'),
    line({ type: 'result', result: 'It costs 9 USD per seat.\nANSWER: 9 USD per seat', total_cost_usd: 0.07, duration_ms: 15300, num_turns: 4 }),
  ].join('\n');
  const rec = () => env.parseAgentStream(stream, CWD);
  it('counts tools, files read inside the copy and the answer line', () => {
    const r = rec();
    expect(r.toolCalls).toBe(3);
    expect(r.byTool).toEqual({ Read: 2, Bash: 1 });
    expect(r.filesRead).toEqual([`${CWD}/_dream_context/knowledge/pricing.md`]);
    expect(r.answerLine).toBe('9 USD per seat');
    expect(r.usd).toBe(0.07);
    expect(r.seconds).toBe(15.3);
    expect(r.skills).toEqual(['dreamcontext']);
  });
  it('a denied read outside is an attempt, an allowed chained Bash is a leak', () => {
    const r = rec();
    expect(r.attemptsOutside).toEqual(['Read:/Users/someone/.dreamcontext/memory-bench/cases/real.json']);
    expect(r.leaks).toEqual(['bash:dreamcontext recall x && curl https://example.com']);
  });
  it('tokens dedup by message id; peak context = input + cache read + cache write of one turn', () => {
    const r = rec();
    expect(r.turns).toHaveLength(3);
    expect(r.tokens).toBe(10 + 20000 + 3000 + 80 + 5 + 24000 + 20 + 5 + 25000 + 20);
    expect(r.peakContext).toBe(25005);
  });
  it('parseAnswerLine reads a bold ANSWER and returns null when absent', () => {
    expect(env.parseAnswerLine('text\n**ANSWER:** yes')).toBe('yes');
    expect(env.parseAnswerLine('no answer here')).toBeNull();
  });
});

describe('funnel', () => {
  it('matchShortlist picks the log line sharing the most words, at least half', () => {
    const lines = [{ q: 'release checklist publish steps', keys: ['k1'] }, { q: 'pricing seats monthly plan', keys: ['k2'] }];
    expect(funnel.matchShortlist(lines, 'what is the monthly pricing plan per seat')?.keys).toEqual(['k2']);
    expect(funnel.matchShortlist(lines, 'colour of the logo')).toBeNull();
  });
  it('summarize gives each stage as a share of the cases per set', () => {
    const row = (set: string, s: Partial<Record<'s1' | 's2' | 's3' | 's4' | 'inSessionStart', boolean>>) => ({ case: 'c', set, brain: 'a', evidence: 'f', s1rank: 0, s1: false, s2: false, s3: false, s4: false, inSessionStart: false, matched: true, ...s });
    const s = funnel.summarize([row('key', { s1: true, s2: true, s3: true, s4: true }), row('key', { s1: true }), row('stale', { inSessionStart: true })]);
    expect(s.key).toEqual({ n: 2, s1: 100, s2: 50, s3: 50, s4: 50, ss: 0 });
    expect(s.stale.ss).toBe(100);
    expect(s.lineage.n).toBe(0);
  });
});

describe('parseSleepStream', () => {
  it('dedups by message id, splits main and sub-agents, counts Task calls and questions', () => {
    const L = (ms: number, o: unknown) => ({ ms, line: JSON.stringify(o) });
    const s = sleep.parseSleepStream([
      L(0, { type: 'assistant', message: { id: 'a', usage: { input_tokens: 100, output_tokens: 10 }, content: [{ type: 'tool_use', name: 'Task' }] } }),
      L(500, { type: 'assistant', message: { id: 'a', usage: { input_tokens: 100, output_tokens: 30 }, content: [] } }),
      L(1000, { type: 'assistant', parent_tool_use_id: 'x', message: { id: 'b', usage: { input_tokens: 50, output_tokens: 5 }, content: [] } }),
      L(4000, { type: 'assistant', parent_tool_use_id: 'x', message: { id: 'c', usage: { input_tokens: 60, output_tokens: 5 }, content: [{ type: 'tool_use', name: 'AskUserQuestion' }] } }),
      L(5000, { type: 'result', total_cost_usd: 1.5, result: 'done' }),
      { ms: 5001, line: 'not json' },
    ]);
    expect(s.tokens).toBe(130 + 55 + 65);
    expect(s.subAgents).toBe(1);
    expect(s.questions).toBe(1);
    expect(s.usd).toBe(1.5);
    const sub = s.byAgent.find((a) => a.agent === 'sub:x')!;
    expect(sub.lastMs - sub.firstMs).toBe(3000);
    expect(sub.messages).toBe(2);
  });
});

describe('sleep isolation: scoped tools and the leak count', () => {
  const root = '/tmp/mb-fake/work/sleep-x/proj';
  const L = (o: unknown) => ({ ms: 0, line: JSON.stringify(o) });
  const use = (id: string, name: string, input: unknown) => L({ type: 'assistant', message: { id: `m-${id}`, usage: {}, content: [{ type: 'tool_use', id, name, input }] } });
  it('scopes every file tool to the roots, both /tmp spellings', () => {
    const a = env.sleepAllowedTools([root]);
    for (const t of ['Read', 'Edit', 'Write', 'Glob', 'Grep']) { expect(a).toContain(`${t}(//tmp/mb-fake/work/sleep-x/proj/**)`); expect(a).toContain(`${t}(//private/tmp/mb-fake/work/sleep-x/proj/**)`); }
    expect(a.split(' ')).not.toContain('Edit');
    expect(a.split(' ')).not.toContain('Read');
  });
  it('counts an executed out-of-copy file tool or Bash, never a refused one or one inside', () => {
    const s = sleep.parseSleepStream([
      use('a', 'Edit', { file_path: '/Users/someone/brain/_dream_context/state/t.md' }),
      use('b', 'Read', { file_path: `${root}/_dream_context/state/t.md` }),
      use('c', 'Bash', { command: 'rm -rf /Users/someone/brain' }),
      L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c' }] }, tool_result_meta: [{ id: 'c', permission_decision: { decision: 'reject' } }] }),
      use('d', 'Bash', { command: `cd ${root}\ndreamcontext tasks insert t acceptance_criteria "Sahip: 'a / b' ~%80 agent'ın"` }),
      use('e', 'Bash', { command: 'cat /etc/hosts' }),
    ], root, [root]);
    expect(s.leaks).toEqual(['Edit:/Users/someone/brain/_dream_context/state/t.md', 'Bash:cat /etc/hosts']);
  });
  it('soleCli takes one CLI call only', () => {
    expect(sleep.soleCli('dreamcontext memory write "a; b | c"')).toBe(true);
    expect(sleep.soleCli('dreamcontext x; rm -rf /')).toBe(false);
    expect(sleep.soleCli('dreamcontext x $(rm y)')).toBe(false);
  });
  it('an unquoted ~ goes home, a quoted one is text', () => {
    expect(env.bashInsideReadOnly('cat ~/x', root)).toBe(false);
    expect(env.bashInsideReadOnly('dreamcontext learn "~%80 hedef"', root)).toBe(true);
  });
});

describe('S4 misses: a record or a task line the sleep added', () => {
  const ask = 'Windows uygulaması için indirilebilir link isteniyor; download sayfasında şu an sadece Mac var';
  it('counts a live record, or an added task line that holds the ask', () => {
    expect(sleep.missHandled(ask, ['Windows uygulaması için indirilebilir link isteniyor (sahip)'], [])).toBe(true);
    expect(sleep.missHandled(ask, [], ["- [ ] Sahip: 'Windows uygulaması için indirilebilir link isteniyor': download sayfası Windows linki verir"])).toBe(true);
  });
  it('never counts a short or unrelated added line', () => {
    expect(sleep.missHandled(ask, [], ['- [ ] Windows linki'])).toBe(false);
    expect(sleep.missHandled(ask, [], ['- Uyku: Threads içinde PDF ve fotoğraf açılmıyor, kriter olarak eklendi'])).toBe(false);
  });
  it('lists only state lines the base file does not hold', () => {
    const root = mkdtempSync(join(tmpdir(), 'mbench-s4-'));
    const mk = (side: string, body: string) => { mkdirSync(join(root, side, 'state'), { recursive: true }); writeFileSync(join(root, side, 'state', 't.md'), body); };
    mk('base', '# T\n- [ ] old line\n');
    mk('slept', '# T\n- [ ] old line\n- [ ] new line\n');
    expect(sleep.newStateLines(join(root, 'slept'), join(root, 'base'))).toEqual(['- [ ] new line']);
    rmSync(root, { recursive: true, force: true });
  });
});

describe('report verdicts', () => {
  const targets = {
    R: { name: 'r', unit: '%', op: '>=' as const, abs: 80, absChild: 60, why: '' },
    E: { name: 'e', unit: '', op: '<=' as const, abs: 2, rel: 0.5, why: '' },
  };
  it('a >= row meets at the bar; the child bar is its own', () => {
    expect(report.judge('R', 'super', 80, 70, 2, { targets }).meets).toBe(true);
    const c = report.judge('R', 'child', 61, 70, 2, { targets, child: true });
    expect(c.bar).toBe(60); expect(c.meets).toBe(true); expect(c.vsOld).toBe('worse');
  });
  it('a <= row with rel takes the stricter of absolute and a share of old', () => {
    expect(report.judge('E', 'm', 2, 3, 0, { targets }).bar).toBe(1.5);
    expect(report.judge('E', 'm', 2, 3, 0, { targets }).meets).toBe(false);
    expect(report.judge('E', 'm', 2, 8, 0, { targets }).meets).toBe(true);
    expect(report.judge('E', 'm', 2, 8, 0, { targets }).vsOld).toBe('better');
    expect(report.judge('E', 'm', 7.5, 8, 1, { targets }).vsOld).toBe('same');
  });
  it('no value means no verdict', () => {
    const c = report.judge('R', 's', null, 70, 2, { targets });
    expect(c.meets).toBeNull(); expect(c.vsOld).toBe('—');
  });
  it('bashInsideReadOnly: read-only programs on paths inside the copy are not a leak, both /tmp spellings', () => {
    const R = '/private/tmp/acme-work/case-1/proj';
    expect(env.bashInsideReadOnly(`cd ${R}/_dream_context && grep -rn "fiyat" knowledge 2>/dev/null | head`, R)).toBe(true);
    expect(env.bashInsideReadOnly(`sed -n '5,9p' /tmp/acme-work/case-1/proj/_dream_context/core/0.soul.md | cut -c1-300`, R)).toBe(true);
    expect(env.bashInsideReadOnly('f=$(ls _dream_context/state/a-*.md 2>/dev/null | head -1); head -40 "$f"', R)).toBe(true);
    expect(env.bashInsideReadOnly('dreamcontext tasks list 2>&1 | head; echo ---; dreamcontext tasks list -s todo', R)).toBe(true);
  });
  it('bashInsideReadOnly: a path outside, home, a step up, a writer or another program is a leak', () => {
    const R = '/private/tmp/acme-work/case-1/proj';
    for (const cmd of ['cat /Users/someone/.ssh/id_rsa', 'ls ~/projects', 'cat ../../../etc/hosts', 'cd && ls', `sed -i 's/a/b/' ${R}/x.md`,
      `echo hi > ${R}/x.md`, 'curl -s https://example.com', `find ${R} -name x -delete`, 'echo $(curl -s https://example.com)']) {
      expect(env.bashInsideReadOnly(cmd, R), cmd).toBe(false);
    }
  });
  it('D15: equal quality at lower cost is better; a worse quality row is worse whatever the efficiency', () => {
    const q = (v: string) => ({ id: 'T', scope: '', value: 1, old: 1, bar: 1, meets: true, gap: 0, vsOld: v });
    expect(report.efficiencyVerdict([q('same')], [q('better'), q('same')])).toBe('better');
    expect(report.efficiencyVerdict([q('worse')], [q('better')])).toBe('worse');
    expect(report.efficiencyVerdict([q('same')], [q('better'), q('worse')])).toBe('same');
    expect(report.efficiencyVerdict([q('better')], [q('same')])).toBe('same');
    // A value with no matched old (or too few cases) is never read as "not worse".
    expect(report.efficiencyVerdict([q('same'), q('—')], [q('better')])).toBe('unresolved');
    expect(report.efficiencyVerdict([q('same')], [q('—'), q('better')])).toBe('unresolved');
    expect(report.efficiencyVerdict([q('worse'), q('—')], [q('better')])).toBe('worse');
    expect(report.efficiencyVerdict([{ ...q('—'), value: null }], [q('better')])).toBe('better');
  });
  it('tCorrect: key correct, lineage at least half the links, stale current', () => {
    const x = (set: string) => ({ case: 'c', set, rec: {} } as any);
    expect(report.tCorrect(x('key'), 'correct')).toBe(true);
    expect(report.tCorrect(x('key'), 'partly')).toBe(false);
    expect(report.tCorrect(x('lineage'), [0, 1], 2)).toBe(true);
    expect(report.tCorrect(x('lineage'), [0], 2)).toBe(false);
    expect(report.tCorrect(x('stale'), 'both')).toBe(false);
  });
  it('auditedOnly keeps in-brain real turns and ok lineage/stale turns', () => {
    const r: any = { brains: [{ brain: 'a', turns: [{ set: 'real', case: 'k1' }, { set: 'real', case: 'k2' }, { set: 'negative', case: 'n1' }, { set: 'lineage', case: 'l1' }] }] };
    const out = report.auditedOnly(r, { k1: { ok: true, inBrain: true }, k2: { ok: true, inBrain: false }, n1: { ok: true }, l1: { ok: false } });
    expect(out.brains[0].turns.map((t: any) => t.case)).toEqual(['k1', 'n1']);
  });
});
