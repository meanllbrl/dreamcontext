/**
 * A run that cannot do its job ends itself as failed with a `RUN FAILED: <why>`
 * line (the funnel explorer's refresh contract: no KB tools, no snapshot). The
 * pure reader is tested directly; where it sits in the runner is pinned by
 * source shape (this repo runs no headless claude in unit tests), right after
 * the usage-limit gate so a declared failure never publishes.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_FAILED_PREFIX, declaredRunFailure, declaredRunOutcome, withoutRunOkLine, RESULT_LINE_CONTRACT } from '../../src/lib/automations/runner.js';

describe('declaredRunFailure', () => {
  it('reads the reason from a first-line declaration', () => {
    expect(RUN_FAILED_PREFIX).toBe('RUN FAILED:');
    expect(declaredRunFailure('RUN FAILED: KB tools missing (kb_chart_query)\n\nDetails follow.')).toBe('KB tools missing (kb_chart_query)');
  });

  it('accepts the declaration among the first five non-empty lines, trimmed', () => {
    const text = '\n\n# Refresh\nPulled nothing.\n\n   RUN FAILED:   snapshot not refreshed   \nmore';
    expect(declaredRunFailure(text)).toBe('snapshot not refreshed');
  });

  it('ignores a declaration in the middle: after the fifth non-empty line and before the last three', () => {
    const text = ['one', 'two', 'three', 'four', 'five', 'RUN FAILED: too late', 'seven', 'eight', 'nine'].join('\n');
    expect(declaredRunFailure(text)).toBeNull();
  });

  it('reads a closing declaration (the result line a scheduled run ends with)', () => {
    const text = ['Paddle refresh failed.', '', '## Result', 'The script exited 1.', 'six', '', '**RUN FAILED: refresh-paddle.sh exited 1**'].join('\n');
    expect(declaredRunFailure(text)).toBe('refresh-paddle.sh exited 1');
  });

  it('a bare prefix still fails, with a generic reason', () => {
    expect(declaredRunFailure('RUN FAILED:')).toBe('the run declared itself failed');
  });

  it('caps the reason at 300 characters', () => {
    const reason = declaredRunFailure(`RUN FAILED: ${'x'.repeat(500)}`);
    expect(reason).toHaveLength(300);
  });

  it('a normal report, a mid-line mention or an empty result is not a declaration', () => {
    expect(declaredRunFailure('All funnels refreshed.')).toBeNull();
    expect(declaredRunFailure('The prompt says to write RUN FAILED: when tools are missing.')).toBeNull();
    expect(declaredRunFailure('')).toBeNull();
    expect(declaredRunFailure(undefined as unknown as string)).toBeNull();
  });
});

describe('the runner honours a declared failure', () => {
  const src = readFileSync(join(import.meta.dirname, '../../src/lib/automations/runner.ts'), 'utf-8');

  it('the declared-failure arm sits directly after the usage-limit arm and sets status failed', () => {
    const limitArm = src.indexOf('if (claudeResult.limit) {');
    const declaredArm = src.indexOf("} else if (status === 'ok' && declared?.kind === 'failed') {");
    const hitlArm = src.indexOf("} else if (status === 'ok' && flow.needsHitl");
    expect(limitArm).toBeGreaterThan(-1);
    expect(declaredArm).toBeGreaterThan(limitArm);
    expect(hitlArm).toBeGreaterThan(declaredArm);
    const arm = src.slice(declaredArm, hitlArm);
    expect(arm).toContain("status = 'failed';");
    expect(arm).toContain('error = declared.reason;');
    // Nothing publishes from this arm: the output write lives in the chain's last arm.
    expect(arm).not.toContain('writeFileSync');
  });
});

describe('declaredRunOutcome: the run\'s own verdict line (otomasyon-durum)', () => {
  it('a closing RUN OK is ok, in any markdown dress', () => {
    expect(declaredRunOutcome('Revenue up 4%.\n\n## Numbers\n- a\n\nRUN OK')).toEqual({ kind: 'ok' });
    expect(declaredRunOutcome('Done.\n**RUN OK**\n')).toEqual({ kind: 'ok' });
    expect(declaredRunOutcome('Done.\n`RUN OK`.')).toEqual({ kind: 'ok' });
    expect(declaredRunOutcome('Done.\nrun ok')).toBeNull();
    expect(declaredRunOutcome('Run failed: the API said no.\nMore.')).toBeNull();
  });

  it('a report with no line is no verdict (the run becomes unclear, never ok)', () => {
    // A connected project's report of 2026-12-20: it said "failed" in prose and nothing the scheduler reads.
    const report = 'Paddle yenilemesi başarısız oldu: Paddle MCP yetkisi düşmüş, veri çekilemedi.\n\n## Sonuç\n\n- Betik çıkış kodu 1 verdi.';
    expect(declaredRunOutcome(report)).toBeNull();
    expect(declaredRunOutcome('All funnels refreshed.')).toBeNull();
    expect(declaredRunOutcome('RUN OK early\nthen\nmore\nlines\nhere')).toBeNull();
    expect(declaredRunOutcome(null)).toBeNull();
  });

  it('a failure line wins over an ok line', () => {
    expect(declaredRunOutcome('RUN FAILED: no data\n\nRUN OK')).toEqual({ kind: 'failed', reason: 'no data' });
  });

  it('the ok line leaves the saved document; everything else stays byte for byte', () => {
    expect(withoutRunOkLine('# Digest\n\nAll good.\n\nRUN OK\n')).toBe('# Digest\n\nAll good.\n');
    expect(withoutRunOkLine('# Digest\n\nRUN OK\n\n— sent by the agent')).toBe('# Digest\n\n\n— sent by the agent');
    expect(withoutRunOkLine('Spaces kept. \nRUN OK')).toBe('Spaces kept. ');
    expect(withoutRunOkLine('# Digest\n\nAll good.\n')).toBe('# Digest\n\nAll good.\n');
  });
});

describe('the runner asks a scheduled run for its verdict and marks silence unclear', () => {
  const src = readFileSync(join(import.meta.dirname, '../../src/lib/automations/runner.ts'), 'utf-8');

  it('the contract names both lines and the unclear status', () => {
    expect(RESULT_LINE_CONTRACT).toContain('RUN OK');
    expect(RESULT_LINE_CONTRACT).toContain('RUN FAILED:');
    expect(RESULT_LINE_CONTRACT).toContain('unclear');
  });

  it('a clean scheduled run with no verdict line ends unclear, past every gate that asked a question', () => {
    const arm = src.indexOf("if (status === 'ok' && judgedRun && !reviewCardId && declared === null) {");
    expect(arm).toBeGreaterThan(src.indexOf("} else if (status === 'ok' && declared?.kind === 'failed') {"));
    expect(src.slice(arm, arm + 200)).toContain("status = 'unclear';");
  });

  it('only an unattended scheduled fire is judged: an ask, an app turn, a task, a board turn or a light run is not', () => {
    const at = src.indexOf('const judgedRun =');
    const decl = src.slice(at, at + 250);
    for (const part of ['!opts.ask?.trim()', '!opts.app', '!opts.task', '!opts.board', '!opts.override?.light', '!taskStep', "target !== 'super'"]) expect(decl).toContain(part);
  });
});
