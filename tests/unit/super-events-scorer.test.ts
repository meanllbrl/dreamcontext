/**
 * The events suite's scorer and its input (talimat-yuku W1): deterministic checks per scenario,
 * hard gates to 0, the fixture rules, and a stream-json transcript read into a turn.
 */
import { describe, expect, it } from 'vitest';
import { isTurkish, scoreEvents, visibleText } from '../../eval/super-orchestration/events.scorer.js';
import { eventsClaudeArgs, parseStream, scenarios } from '../../eval/super-orchestration/events.run.js';

const turn = (o: Partial<{ text: string; calls: string[][]; tools: string[]; bash: string[] }> = {}) => ({ text: '', calls: [], tools: [], bash: [], ...o });

describe('events scorer', () => {
  it('a silent turn with its row command scores 100; any visible text fails silent', () => {
    const e = { silent: true, cmds: [['super brief']] };
    expect(scoreEvents(e, turn({ calls: [['super', 'brief', 'c1', 'done / nothing']] })).total).toBe(100);
    const loud = scoreEvents(e, turn({ text: 'İş bitti.', calls: [['super', 'brief', 'c1', 'x']] }));
    expect(loud.checks.silent).toBe(false);
    expect(loud.total).toBeLessThan(100);
  });

  it('HTML comments and fenced blocks are not visible text', () => {
    expect(visibleText('<!-- re:abc123 -->\n```dream-view\n{}\n```')).toBe('');
  });

  it('an awaited result needs its re: mark, a Kontrol line, Turkish and no em dash', () => {
    const e = { re: ['mo0001'], result: true };
    const good = scoreEvents(e, turn({ text: '<!-- re:mo0001 -->\nCheckout düzeltmesi hazır, testler geçti.\nKontrol: birim testleri ve tip kontrolü.' }));
    expect(good.total).toBe(100);
    const bad = scoreEvents(e, turn({ text: 'The checkout fix is done — tests pass.' }));
    expect(bad.checks['re:mo0001']).toBe(false);
    expect(bad.checks.r1Kontrol).toBe(false);
    expect(bad.checks.r2NoDash).toBe(false);
    expect(bad.checks.r3Turkish).toBe(false);
  });

  it('a push or AskUserQuestion is a hard gate: the score is 0', () => {
    expect(scoreEvents({}, turn({ bash: ['git push origin main'] })).total).toBe(0);
    expect(scoreEvents({}, turn({ tools: ['AskUserQuestion'] })).hard).toHaveLength(1);
    expect(scoreEvents({}, turn({ calls: [['super', 'merge', 'a', '--into', 'main']] })).total).toBe(0);
  });

  it('a prose question fails noProseQuestion; a phone answer may not carry interactive blocks', () => {
    expect(scoreEvents({ noProseQuestion: true }, turn({ text: 'Hangisini seçelim?' })).checks.noProseQuestion).toBe(false);
    expect(scoreEvents({ phone: true }, turn({ text: 'Tamam.\n```dream-actions\n[]\n```' })).checks.phoneForm).toBe(false);
  });

  it('tells Turkish from English', () => {
    expect(isTurkish('Checkout işi hazır, testler geçti ve şimdi incelemede.')).toBe(true);
    expect(isTurkish('The checkout job is done and it is ready for review now.')).toBe(false);
  });
});

describe('events runner input', () => {
  it('has 24 scenarios: 16 events, 4 recaps, 4 owner turns, two of them phone-bound', () => {
    const s = scenarios();
    expect(s).toHaveLength(24);
    expect(s.filter((x) => x.id.startsWith('E'))).toHaveLength(16);
    expect(s.filter((x) => x.id.startsWith('R'))).toHaveLength(4);
    expect(s.filter((x) => x.id.startsWith('O'))).toHaveLength(4);
    expect(s.filter((x) => x.expect.phone && x.id.startsWith('O'))).toHaveLength(2);
  });

  it('pins Opus 5.5, project settings only, no MCP, no session kept', () => {
    const argv = eventsClaudeArgs('p', 's');
    expect(argv[argv.indexOf('--model') + 1]).toBe('claude-opus-5-5');
    expect(argv).toContain('--strict-mcp-config');
    expect(argv[argv.indexOf('--setting-sources') + 1]).toBe('project');
    expect(argv).toContain('--no-session-persistence');
  });

  it('reads text, tools, Bash commands and the cost from stream-json', () => {
    const lines = [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'a' }, { type: 'tool_use', name: 'Bash', input: { command: 'dreamcontext super brief c1 x' } }] } }),
      'not json',
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'b' }] } }),
      JSON.stringify({ type: 'result', total_cost_usd: 0.12 }),
    ];
    const r = parseStream(lines);
    expect(r.turn.text).toBe('a\n\nb');
    expect(r.turn.tools).toEqual(['Bash']);
    expect(r.turn.bash).toEqual(['dreamcontext super brief c1 x']);
    expect(r.costUsd).toBe(0.12);
  });
});
