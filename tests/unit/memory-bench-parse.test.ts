/**
 * parse-delivery on the three stored outputs (plan hafiza-en-iyi C5, criterion 6). The outputs are
 * synthetic text in each build's real format: A = 319a16137 (0.41.16: BM25 block without sizes, no
 * rules, no judge), B = the installed 0.41.23 (rules block, judged `[type · must]` block, peers, the
 * short gate), C = the fix branch f64d59538 (`→ SKILL:` lines). Judge fields are not applicable on
 * A; a cut or failed output is a problem, never an empty success.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isJudgeCall, judgeCandidates, parseDelivery, type HookRunMeta } from '../../scripts/memory-eval/bench/parse-delivery.js';
import { isProblem, validateDelivered, type Delivered, type ShimRecord } from '../../scripts/memory-eval/bench/schema.js';

const FX = join(__dirname, '..', 'fixtures', 'memory-bench', 'hook-outputs');
const out = (b: 'a' | 'b' | 'c'): string => readFileSync(join(FX, `build-${b}.txt`), 'utf-8');
const meta = (o: Partial<HookRunMeta> = {}): HookRunMeta => ({ exit: 0, ms: 820, shape: 'claude', vault: 'acme-shop', ...o });

const judgePrompt = (paths: string[], turn: string): string => [
  'You choose which memory files of a software project must reach an AI coding agent BEFORE it acts on',
  '', `<turn>\n${turn}\n</turn>`, '', 'Candidates:',
  ...paths.map((p, i) => `<candidate id="c${i}">\npath: ${p}\ntitle: T\ndescription: D\nsection: S\nbody\nneeded when:\n- x\n</candidate>`),
].join('\n');

const shim = (o: Partial<ShimRecord> = {}): ShimRecord => ({
  at: '2026-01-12T09:30:01.000Z', argv: ['-p', '--model', 'claude-haiku-5-5'], prompt: '', usd: 0.0021, inputTokens: 3100, outputTokens: 90,
  ms: 2400, outcome: 'answered', containment: ['--tools', '--strict-mcp-config', '--no-session-persistence'], ...o,
});

const ok = (r: ReturnType<typeof parseDelivery>): Delivered => {
  if (isProblem(r)) throw new Error(`unexpected problem: ${r.problem}`);
  return validateDelivered(r);
};

describe('an empty hook output', () => {
  it('is a problem on a surface that always prints, a delivery of nothing in the Super chat', () => {
    const r = parseDelivery('', [], meta());
    expect(isProblem(r) && r.problem).toMatch(/hook printed nothing/);
    const d = ok(parseDelivery('', [], meta({ silentOk: true })));
    expect(d.files).toEqual([]);
    expect(isProblem(parseDelivery('', [], meta({ silentOk: true, exit: 1 })))).toBe(true);
    // A build that lost an input past 8 KB printed nothing: its real delivery, counted as nothing.
    const lost = ok(parseDelivery('', [], meta({ inputBytes: 9000 })));
    expect(lost.lostInput).toBe(true);
    expect(lost.files).toEqual([]);
    expect(isProblem(parseDelivery('', [], meta({ inputBytes: 8000 })))).toBe(true);
  });
});

describe('build A (0.41.16)', () => {
  it('a file excerpt with a line at column 0 stays inside the recall block (A prints raw Why lines)', () => {
    const text = [
      '— Memory recall (BM25, top 3) —',
      '  [task] state/acme-checkout.md',
      '    Why: - **[2026-01-10]** the address step',
      '- **[2026-01-09]** an older line of the same excerpt, at column 0',
      '  [knowledge] knowledge/refund-policy.md',
      '  [task] state/assets/acme-checkout/plan-r2.md — plan-r2',
      '',
      '⛔ Before you act, get the full picture.',
      '  [task] state/not-in-the-block.md',
    ].join('\n');
    const d = ok(parseDelivery(text, [], meta()));
    expect(d.files.map((f) => f.rel)).toEqual(['state/acme-checkout.md', 'knowledge/refund-policy.md', 'state/assets/acme-checkout/plan-r2.md']);
  });

  it('a changelog heading at column 0 inside an excerpt does not end the block; after the last file it does', () => {
    const text = [
      '— Memory recall (BM25, top 2) —',
      '  [task] state/acme-checkout.md',
      '    Why: ### 2026-01-10 - Session Update',
      '- the address step landed',
      '### 2026-01-09 - Created',
      '  [knowledge] knowledge/refund-policy.md',
      '# Agent Context',
      '  [task] state/not-in-the-block.md',
    ].join('\n');
    const d = ok(parseDelivery(text, [], meta()));
    expect(d.files.map((f) => f.rel)).toEqual(['state/acme-checkout.md', 'knowledge/refund-policy.md']);
  });

  it('files with their form, patterns, no rules, no skill; judge fields not applicable', () => {
    const d = ok(parseDelivery(out('a'), [], meta()));
    expect(d.recallHeader).toBe('BM25');
    expect(d.files).toEqual([
      { rel: 'knowledge/checkout.md', vault: 'acme-shop', form: 'full' },
      { rel: 'state/checkout-address-step.md', vault: 'acme-shop', form: 'full' },
      { rel: 'knowledge/features/gift-cards.md', vault: 'acme-shop', form: 'full' },
      { rel: 'state/archive/old-cart-badge.md', vault: 'acme-shop', form: 'line' },
    ]);
    expect(d.patterns).toEqual(['knowledge/patterns/checkout-copy.md', 'knowledge/patterns/address-form.md']);
    expect(d.rules).toEqual([]);
    expect(d.skills).toEqual([]);
    expect(d.peerFiles).toEqual([]);
    expect(d.modelCalls).toBe(0);
    expect(d.judged).toBe('absent');
    expect(d.candidates).toBeNull();
    expect(d.judgeInputHasTopic).toBeNull();
    expect(d.judgeMs).toBeNull();
    expect(d.usd).toBe(0);
    expect(d.chars).toBe(out('a').length);
  });
});

describe('build B (0.41.23)', () => {
  const rec = shim({ prompt: judgePrompt(['state/checkout-address-step.md', 'knowledge/checkout.md', 'knowledge/features/gift-cards.md'], 'address step ne durumda') });
  const stderr = `${JSON.stringify({ judged: 'picked', channel: 'e5', shown: 3, picked: 2, searchMs: 40, judgeMs: 2400, usd: 0.0021 })}\n`;

  it('rules, the judged block with its must pick, peers and patterns', () => {
    const d = ok(parseDelivery(out('b'), [rec], meta({ stderr, topic: 'address step' })));
    expect(d.rules).toEqual(['k7pq2mx9ra', 'w3bn8zt1qe']);
    expect(d.recallHeader).toBe('Haiku · local search');
    expect(d.files.map((f) => [f.rel, f.form])).toEqual([['state/checkout-address-step.md', 'full'], ['knowledge/checkout.md', 'full']]);
    expect(d.peerFiles).toEqual([{ vault: 'acme-blog', rel: 'knowledge/launch-post.md' }]);
    expect(d.patterns).toEqual(['knowledge/patterns/checkout-copy.md']);
    expect(d.skills).toEqual([]);
    expect(d.modelCalls).toBe(1);
    expect(d.judged).toBe('picked');
    expect(d.candidates).toEqual(['state/checkout-address-step.md', 'knowledge/checkout.md', 'knowledge/features/gift-cards.md']);
    expect(d.judgeInputHasTopic).toBe(true);
    expect(d.judgeMs).toBe(2400);
    expect(d.usd).toBeCloseTo(0.0021);
  });

  it('a topic missing from the judge input is false; no topic is not applicable', () => {
    expect(ok(parseDelivery(out('b'), [rec], meta({ stderr, topic: 'gift card refund' }))).judgeInputHasTopic).toBe(false);
    expect(ok(parseDelivery(out('b'), [rec], meta({ stderr }))).judgeInputHasTopic).toBeNull();
  });

  it('the judge outcome from the timing line, else from the shim record', () => {
    const late = `${JSON.stringify({ judged: 'judge_timeout', picked: 0 })}\n`;
    const bare = 'Pre-authorized by the user: sub-agents for sleep.\n';
    expect(ok(parseDelivery(bare, [rec], meta({ stderr: late }))).judged).toBe('late');
    expect(ok(parseDelivery(bare, [rec], meta({ stderr: `${JSON.stringify({ judged: 'picked', picked: 0 })}\n` }))).judged).toBe('none');
    expect(ok(parseDelivery(bare, [rec], meta({ stderr: `${JSON.stringify({ judged: 'judge_unusable', picked: 0 })}\n` }))).judged).toBe('unusable');
    expect(ok(parseDelivery(bare, [shim({ prompt: rec.prompt, outcome: 'timeout' })], meta())).judged).toBe('late');
    expect(ok(parseDelivery(bare, [rec], meta())).judged).toBe('none');
  });

  it('a model call that is not a judge call counts, but leaves the judge fields not applicable', () => {
    const d = ok(parseDelivery(out('a'), [shim({ prompt: 'Pick the index entries for this prompt' })], meta()));
    expect(d.modelCalls).toBe(1);
    expect(d.judged).toBe('absent');
    expect(d.candidates).toBeNull();
  });
});

describe('build C (the fix branch)', () => {
  it('names the project skills', () => {
    const rec = shim({ prompt: judgePrompt(['state/checkout-address-step.md'], 'ne durumda\n<about>address step</about>') });
    const d = ok(parseDelivery(out('c'), [rec], meta({ topic: 'address step' })));
    expect(d.skills).toEqual(['checkout-copy', 'order-emails']);
    expect(d.recallHeader).toBe('Haiku · cloud index');
    expect(d.files).toHaveLength(3);
    expect(d.judged).toBe('picked');
    expect(d.judgeInputHasTopic).toBe(true);
  });
});

describe('problems, never an empty success', () => {
  it('a recall block cut short', () => {
    const b = out('b');
    const cut = b.slice(0, b.indexOf('  [knowledge] knowledge/checkout.md'));
    const r = parseDelivery(cut, [], meta());
    expect(isProblem(r) && r.problem).toMatch(/announces 2 files, 1 follow/);
  });
  it('a pattern document that never closes', () => {
    const a = out('a');
    const r = parseDelivery(a.slice(0, a.indexOf('  └─ END PROJECT DOCUMENT')), [], meta());
    expect(isProblem(r) && r.problem).toMatch(/never closes/);
  });
  it('a peers block cut short', () => {
    const b = out('b');
    const r = parseDelivery(b.slice(0, b.indexOf('  [knowledge] acme-blog::')), [], meta());
    expect(isProblem(r) && r.problem).toMatch(/peers block/);
  });
  it('an empty output, a non-zero exit, a timeout', () => {
    expect(isProblem(parseDelivery('', [], meta()))).toBe(true);
    expect(isProblem(parseDelivery('\n\n', [], meta()))).toBe(true);
    const e = parseDelivery(out('a'), [], meta({ exit: 1, stderr: 'TypeError: boom' }));
    expect(isProblem(e) && e.problem).toMatch(/exit 1: TypeError/);
    expect(isProblem(parseDelivery(out('a'), [], meta({ exit: null, timedOut: true })))).toBe(true);
  });
  it('a Codex output that is not the hook JSON', () => {
    expect(isProblem(parseDelivery(out('a'), [], meta({ shape: 'codex' })))).toBe(true);
  });
});

describe('the Codex shape', () => {
  it('reads the text inside additionalContext', () => {
    const json = JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: out('a') } });
    const d = ok(parseDelivery(json, [], meta({ shape: 'codex' })));
    expect(d.files).toHaveLength(4);
    expect(d.chars).toBe(out('a').length);
  });
});

describe('judge helpers', () => {
  it('finds judge calls and their candidate paths', () => {
    const p = judgePrompt(['a.md', 'b/c.md'], 't');
    expect(isJudgeCall(shim({ prompt: p }))).toBe(true);
    expect(isJudgeCall(shim({ prompt: 'hello' }))).toBe(false);
    expect(judgeCandidates(p)).toEqual(['a.md', 'b/c.md']);
  });
});
