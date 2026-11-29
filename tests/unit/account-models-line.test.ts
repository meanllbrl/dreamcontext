/**
 * Settings > Models: the one line per account card (model-listesi-abonelik D14, AC8, AC10).
 * "from <tool>, HH:MM" when the tool named the list; "offline list" when it is the build's
 * table or the tool's old cache, with the time of the last try.
 */
import { describe, expect, it } from 'vitest';
import { accountModelsText } from '../../dashboard/src/components/settings/AccountModelsLine';

const EN: Record<string, string> = {
  'settings.accountModels.older': '{n} older',
  'settings.accountModels.from': 'from {tool}, {time}',
  'settings.accountModels.offline': 'offline list: {tool} did not answer (last {time})',
  'settings.accountModels.offlineNever': 'offline list: {tool} has not answered yet',
};
const t = (k: string): string => EN[k] ?? k;
const at = (h: number, m: number): number => new Date(2026, 10, 29, h, m).getTime();
const row = (label: string, legacy = false) => ({ id: label.toLowerCase().replace(/ /g, '-'), label, legacy, isDefault: false });

describe('account models line', () => {
  it('names the current models, counts the rest as older, and says when the tool said so', () => {
    const r = accountModelsText({
      accountId: 'a', asOf: at(17, 42), source: 'tool', subscription: null, lastError: false,
      models: [row('Opus 5.5'), row('Fable 5.2'), row('Sonnet 5.5'), row('Haiku 5.5'), ...Array.from({ length: 9 }, (_, i) => row(`Old ${i}`, true))],
    }, 'claude', t);
    expect(r).toEqual({ models: 'Opus 5.5 · Fable 5.2 · Sonnet 5.5 · Haiku 5.5', older: '9 older', when: 'from Claude Code, 17:42', offline: false });
  });

  it('"N older" counts Legacy rows only: a sixth current model is named, never called older (review r1)', () => {
    const r = accountModelsText({
      accountId: 'x', asOf: at(8, 5), source: 'tool', subscription: null, lastError: false,
      models: Array.from({ length: 6 }, (_, i) => row(`GPT ${i}`)),
    }, 'codex', t);
    expect(r.models).toBe('GPT 0 · GPT 1 · GPT 2 · GPT 3 · GPT 4 · GPT 5');
    expect(r.older).toBe('');
  });

  it('an offline list says so, with the last try', () => {
    const r = accountModelsText({
      accountId: 'b', asOf: null, source: 'build', subscription: null, lastError: true, lastErrorAt: at(9, 10),
      models: [row('Opus 5.5'), row('Sonnet 5.5'), row('Haiku 5.5')],
    }, 'claude', t);
    expect(r).toEqual({ models: 'Opus 5.5 · Sonnet 5.5 · Haiku 5.5', older: '', when: 'offline list: Claude Code did not answer (last 09:10)', offline: true });
    expect(accountModelsText({ accountId: 'c', asOf: null, source: 'tool-cache', subscription: null, lastError: false, models: [row('GPT-6-Luna')] }, 'codex', t).when)
      .toBe('offline list: Codex has not answered yet');
  });
});
