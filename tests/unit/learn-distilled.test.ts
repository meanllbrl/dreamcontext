import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { learn, learnJudged, type LearnContext, type LearnJudgeFn } from '../../src/cli/commands/learn.js';
import type { OwnerTurnLine } from '../../src/lib/owner-words.js';
import type { JudgeInput, RuleVerdict } from '../../src/lib/learn-judge.js';
import { learnJudgePrompt } from '../../src/lib/learn-judge.js';
import { detectRememberIntent } from '../../src/lib/remember-intent.js';
import { deriveRule, projectStoreRef, readStore } from '../../src/lib/rules-store.js';

/**
 * Owner 2026-12-17 (v3s7civbqy): his words are never stored. `learn --asked` stores the distilled ask
 * and the pointer to his message; `--from <ref>` and `--quote` are the proof only. And an explicit
 * "make this a rule / never again" is never dropped by a doubting judge. Synthetic: Orchard, Robin.
 */

let tmp: string;
let home: string;
let project: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-learn-distilled-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  for (const d of ['core', 'knowledge/patterns', 'state']) mkdirSync(join(root, d), { recursive: true });
  mkdirSync(home, { recursive: true });
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const AGENT = { CLAUDE_CODE_SESSION_ID: 'sess-1', DREAMCONTEXT_TAB_SESSION: 'tab-1' };
const NOW = new Date('2026-11-10T12:00:00.000Z');
const SAID = 'yani şey abi bence raporlar hep sayıyla açılsın, sayı en başta olsun, bunu bir daha unutma, kendine kural olarak yap';
const ASKED = 'Raporlar her zaman sayıyla açılır.';
const turn = (own: string, ref: string, keys = ['tab-1', 'sess-1']): OwnerTurnLine =>
  ({ at: '2026-11-09T09:00:00.000Z', turn: `t-${ref}`, vault: project, surface: 'super', via: 'composer', keys, session: 's-1', own, ref });
const ctx = (turns: OwnerTurnLine[]): LearnContext => ({ contextRoot: root, home, env: AGENT, now: NOW, turns, gitEmail: 'robin@orchard.test' });
const sayings = (id: string) => deriveRule(readStore(projectStoreRef(root)).rules.find((r) => r.id === id)!, NOW).sayings;

describe('learn --asked: the distilled ask is stored, his words never are', () => {
  it('--from <ref> resolves his message here; the store keeps the ask and the turn pointer', () => {
    const r = learn('Reports open with the number', { scope: 'project', asked: ASKED, from: ['abc123'] }, ctx([turn(SAID, 'abc123')]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.status).toBe('active');
    const s = sayings(r.id!);
    expect(s.map((x) => x.text)).toEqual([ASKED]);
    expect(s[0]!.turn).toBe('t-abc123');
    expect(JSON.stringify(readStore(projectStoreRef(root)))).not.toContain('yani şey abi');
  });

  it('--asked with --quote: the quote is the proof only, the ask is stored', () => {
    const r = learn('Reports open with the number', { scope: 'project', asked: ASKED, quote: ['raporlar hep sayıyla açılsın, sayı en başta olsun'] }, ctx([turn(SAID, 'abc123')]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(sayings(r.id!).map((x) => x.text)).toEqual([ASKED]);
  });

  it('--asked alone points at his newest message here that shares its words', () => {
    const r = learn('Reports open with the number', { scope: 'project', asked: 'Raporlar sayıyla açılsın' }, ctx([turn('başka bir konu', 'zzz111'), turn(SAID, 'abc123')]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(sayings(r.id!)[0]!.turn).toBe('t-abc123');
  });

  it('a ref typed in another conversation is not here: proposed, never active', () => {
    const r = learn('Reports open with the number', { scope: 'project', asked: ASKED, from: ['abc123'] }, ctx([turn(SAID, 'abc123', ['other'])]));
    expect(r.status).toBe('proposed');
  });

  it('an old --quote alone is still stored as given (backward compatible)', () => {
    const r = learn('Reports open with the number', { scope: 'project', quote: ['raporlar hep sayıyla açılsın'] }, ctx([turn(SAID, 'abc123')]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(sayings(r.id!).map((x) => x.text)).toEqual(['raporlar hep sayıyla açılsın']);
  });

  it('no --asked, --from or --quote: refused, naming --asked', () => {
    const r = learn('Reports open with the number', { scope: 'project' }, ctx([turn(SAID, 'abc123')]));
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/--asked/);
  });
});

describe('the judge reads his message itself, and an explicit ask for a rule always lands', () => {
  it('the judge gets his ledger words and the distilled ask, flagged explicit', async () => {
    let seen: JudgeInput | null = null;
    const judge: LearnJudgeFn = async (i) => { seen = i; return { verdict: { kind: 'new', id: '', sure: true, why: '' }, usd: 0, ms: 1 }; };
    const r = await learnJudged('Reports open with the number', { scope: 'project', asked: ASKED, from: ['abc123'] }, ctx([turn(SAID, 'abc123')]), judge);
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(seen!.words[0]).toContain('kendine kural olarak yap');
    expect(seen!.asked).toBe(ASKED);
    expect(seen!.explicit).toBe(true);
    expect(learnJudgePrompt(seen!)).toContain('<asked>');
  });

  const doubting = (v: RuleVerdict): LearnJudgeFn => async () => ({ verdict: v, usd: 0, ms: 1 });
  it.each([
    ['unsure', { kind: 'new', id: '', sure: false, why: '' }],
    ['job', { kind: 'job', id: '', sure: true, why: '' }],
  ] as const)('an %s verdict never drops "kendine kural olarak yap, bir daha uygulama"', async (_n, v) => {
    const r = await learnJudged('Reports open with the number', { scope: 'project', asked: ASKED, from: ['abc123'] }, ctx([turn(SAID, 'abc123')]), doubting(v as RuleVerdict));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.status).toBe('active');
  });

  it('without an explicit ask, an unsure verdict still records nothing', async () => {
    const plain = 'raporlar sayıyla açılsa iyi olur';
    const r = await learnJudged('Reports open with the number', { scope: 'project', asked: ASKED, from: ['abc123'] }, ctx([turn(plain, 'abc123')]), doubting({ kind: 'new', id: '', sure: false, why: '' }));
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/unsure/);
  });

  it('the agent\'s own text is never his explicit ask: an unresolved quote saying "kural olarak yap" stays a job', async () => {
    const r = await learnJudged('Reports open with the number', { scope: 'project', quote: ['bunu kural olarak yap, raporlar sayıyla açılsın'] }, ctx([turn('başka bir konu tamamen', 'abc123')]), doubting({ kind: 'job', id: '', sure: true, why: '' }));
    expect(r.code).toBe(1);
  });

  it('the remember cue reads his own phrasings of today', () => {
    expect(detectRememberIntent('bu şekilde yazma işini kendine de kural olarak yap')).toBe(true);
    expect(detectRememberIntent('bir daha uygulama')).toBe(true);
    expect(detectRememberIntent('bunu kural olarak ekle')).toBe(true);
    expect(detectRememberIntent('uygulama açılmıyor')).toBe(false);
  });
});
