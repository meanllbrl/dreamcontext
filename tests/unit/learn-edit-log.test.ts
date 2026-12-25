import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  learn,
  learnEdit,
  learnJudged,
  learnLog,
  learnTidy,
  type EditFlags,
  type LearnContext,
  type LearnJudgeFn,
} from '../../src/cli/commands/learn.js';
import { setLiveOwnerLanguage } from '../../src/lib/super/owner-lang.js';
import type { OwnerTurnLine } from '../../src/lib/owner-words.js';
import type { RuleVerdict } from '../../src/lib/learn-judge.js';
import { SLOT_HEADLINE, SLOT_QUOTE, SLOT_TEXT, SLOT_WHY } from '../../src/lib/learn-next-step.js';
import { learnedThisSleep } from '../../src/lib/sleep-learns.js';
import {
  RULES_JSON_REL,
  deriveChanges,
  deriveRule,
  personalStoreRef,
  projectStoreRef,
  readStore,
  revertEdit,
  visibleStores,
  type RuleView,
} from '../../src/lib/rules-store.js';

setLiveOwnerLanguage(() => 'Turkish'); // the owner these lines speak to

/**
 * Plan kural-oneri-kok (owner 2026-12-04): an agent improves a rule in place with his words, a why and
 * the base it read; every change is one RuleChange (learn log, sleep done, Geri al); `learn tidy`
 * drops only the proposals that are no rule. Synthetic throughout: Orchard, Robin; never his words.
 */

let tmp: string;
let home: string;
let project: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-learn-edit-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'knowledge', 'patterns'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(home, { recursive: true });
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const AGENT = { CLAUDE_CODE_SESSION_ID: 'sess-1', DREAMCONTEXT_TAB_SESSION: 'tab-1' };
const KEYS = ['tab-1', 'sess-1'];
const NOW = new Date('2026-11-10T12:00:00.000Z');
let seq = 0;
function turn(own: string, over: Partial<OwnerTurnLine> = {}): OwnerTurnLine {
  seq += 1;
  return { at: `2026-11-0${1 + (seq % 8)}T09:00:00.000Z`, turn: `t-${seq}`, vault: project, surface: 'super', via: 'composer', keys: KEYS, session: `s-${seq}`, own, ...over };
}
function ctx(turns: OwnerTurnLine[], env: Record<string, string> = AGENT, now: Date = NOW): LearnContext {
  return { contextRoot: root, home, env, now, turns, gitEmail: 'robin@orchard.test' };
}
const view = (id: string): RuleView => deriveRule(readStore(projectStoreRef(root, home)).rules.find((r) => r.id === id)!, NOW);
const rec = (id: string) => readStore(projectStoreRef(root, home)).rules.find((r) => r.id === id)!;

const RULE = 'Reports open with the number';
const RULE_OWN = 'from now on reports open with the number, always';
const DETAIL_OWN = 'and the number is in bold in every report';
const LONG = 'Reports open with the number, set in bold, before any sentence of explanation';

function seed(turns: OwnerTurnLine[]): string {
  const r = learn(RULE, { scope: 'project', quote: [RULE_OWN] }, ctx(turns));
  expect(r.code, r.lines.join('\n')).toBe(0);
  return r.id!;
}

/** Run the `learn edit` a refusal printed, its placeholders filled (the I2 table test). */
function runPrinted(line: string, fill: { text: string; headline: string; quote: string; why: string }, c: LearnContext) {
  const m = /dreamcontext learn edit ([a-z2-7]{10}) (.*?)(?:\. |\.$|$)/.exec(line);
  expect(m, line).not.toBeNull();
  const args = m![2]!;
  const take = (flag: string): string | undefined => {
    const r = new RegExp(`--${flag} "((?:[^"\\\\]|\\\\.)*)"|--${flag} (\\S+)`).exec(args);
    if (!r) return undefined;
    return (r[1] ?? r[2])!.replace(/\\(["\\$`])/g, '$1');
  };
  const slot = (v: string | undefined): string | undefined => v === undefined ? undefined
    : v.replace(SLOT_TEXT, fill.text).replace(SLOT_HEADLINE, fill.headline).replace(SLOT_QUOTE, fill.quote).replace(SLOT_WHY, fill.why);
  const flags: EditFlags = {
    base: take('base'), text: slot(take('text')), headline: slot(take('headline')),
    quote: take('quote') !== undefined ? [slot(take('quote'))!] : undefined, asked: slot(take('asked')), why: slot(take('why')),
    by: /--by sleep/.test(args) ? 'sleep' : undefined,
  };
  return learnEdit(m![1]!, flags, c);
}

describe('an agent improves a rule in place (D5, 5a, 5b)', () => {
  it('without --base, --quote or --why: refused with the step; that step, run, lands with a change receipt', () => {
    const t1 = turn(RULE_OWN);
    const id = seed([t1]);
    const t2 = turn(DETAIL_OWN);
    const r = learnEdit(id, { text: 'Reports open with the number in bold' }, ctx([t1, t2]));
    expect(r.code).toBe(1);
    expect(r.lines[0]).toMatch(/--base, --asked, --why missing/);
    const ok = runPrinted(r.lines[0]!, { text: 'Reports open with the number in bold', headline: 'Reports open with the bold number', quote: DETAIL_OWN, why: 'the number is bold' }, ctx([t1, t2]));
    expect(ok.code, ok.lines.join('\n')).toBe(0);
    expect(ok.lines[0]).toMatch(new RegExp(`^LEARNED ${id} edited project [a-z2-7]{12}$`));
    expect(ok.lines[1]).toBe(`Güncellendi: "${RULE}" → "Reports open with the number in bold"`);
    const block = JSON.parse(ok.lines[ok.lines.length - 1]!);
    expect(block).toMatchObject({ type: 'learned', id });
    expect(block.eid).toMatch(/^[a-z2-7]{12}$/);
    expect(view(id).text).toBe('Reports open with the number in bold');
    // A short text is its own headline.
    expect(view(id).headline).toBe('Reports open with the number in bold');
    // His edit words join the cited turns, never a saying (sleep never learns them again).
    expect(view(id).cited_turns).toContain(t2.turn);
    expect(view(id).sayings.map((s) => s.text)).not.toContain(DETAIL_OWN);
    expect(view(id).repeats).toBe(0);
  });

  it('a short text with a given --headline: the given headline wins', () => {
    const t1 = turn(RULE_OWN);
    const id = seed([t1]);
    const t2 = turn(DETAIL_OWN);
    const r = learnEdit(id, { text: 'Reports open with the bold number', headline: 'Bold number first', base: view(id).base, quote: [DETAIL_OWN], why: 'bold' }, ctx([t1, t2]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(view(id).headline).toBe('Bold number first');
  });

  for (const hot of [false, true]) {
    it(`a text over 60 characters needs a differing --headline (${hot ? 'hot' : 'cold'} rule)`, () => {
      const t1 = turn(RULE_OWN);
      const id = seed([t1]);
      const t2 = turn(DETAIL_OWN);
      const turns = [t1, t2];
      if (hot) {
        const t3 = turn('reports open with the number, I said it before', { session: 'other' });
        turns.push(t3);
        const s = learn(RULE, { scope: 'project', same: id, quote: ['reports open with the number, I said it before'] }, ctx(turns));
        expect(s.code, s.lines.join('\n')).toBe(0);
        expect(view(id).hot).toBe(true);
      }
      const base = view(id).base;
      const none = learnEdit(id, { text: LONG, base, quote: [DETAIL_OWN], why: 'bold' }, ctx(turns));
      expect(none.code).toBe(1);
      expect(none.lines[0]).toMatch(/over 60 characters/);
      const same = learnEdit(id, { text: LONG, headline: `  ${RULE.toUpperCase()} `, base, quote: [DETAIL_OWN], why: 'bold' }, ctx(turns));
      expect(same.code).toBe(1);
      const ok = runPrinted(none.lines[0]!, { text: LONG, headline: 'Reports open with the number, in bold', quote: DETAIL_OWN, why: 'bold' }, ctx(turns));
      expect(ok.code, ok.lines.join('\n')).toBe(0);
      expect(view(id).headline).toBe('Reports open with the number, in bold');
      expect(ok.lines[1]).toBe(`Güncellendi: "${RULE}" → "Reports open with the number, in bold"`);
    });
  }

  it('a stale base is refused with the current text and base; a retry with it lands', () => {
    const t1 = turn(RULE_OWN);
    const id = seed([t1]);
    const t2 = turn(DETAIL_OWN);
    const old = view(id).base;
    expect(learnEdit(id, { text: 'Reports open with the number in bold', base: old, quote: [DETAIL_OWN], why: 'bold' }, ctx([t1, t2])).code).toBe(0);
    const stale = learnEdit(id, { text: 'Reports open with the big number', base: old, quote: [DETAIL_OWN], why: 'big' }, ctx([t1, t2]));
    expect(stale.code).toBe(1);
    expect(stale.lines[0]).toContain('Its text now: "Reports open with the number in bold"');
    expect(stale.lines[0]).toContain(`--base ${view(id).base}`);
    const ok = runPrinted(stale.lines[0]!, { text: 'Reports open with the big bold number', headline: 'x', quote: DETAIL_OWN, why: 'big' }, ctx([t1, t2]));
    expect(ok.code, ok.lines.join('\n')).toBe(0);
    expect(view(id).text).toBe('Reports open with the big bold number');
  });

  it('an edit that changes nothing writes no event: an agent gets the --same step, his shell a plain refusal', () => {
    const t1 = turn(RULE_OWN);
    const id = seed([t1]);
    const t2 = turn('reports open with the number, I said it');
    const events = rec(id).events.length;
    const agent = learnEdit(id, { text: RULE, base: view(id).base, quote: ['reports open with the number, I said it'], why: 'he said it again' }, ctx([t1, t2]));
    expect(agent.code).toBe(1);
    expect(agent.lines[0]).toMatch(/^REFUSED: nothing changed/);
    expect(agent.lines[0]).toContain(`--same ${id}`);
    expect(agent.lines.join('\n')).not.toMatch(/Güncellendi/);
    // A headline that differs only in case and spaces is no change either.
    const caseOnly = learnEdit(id, { headline: `  ${RULE.toUpperCase()} `, base: view(id).base, quote: ['reports open with the number, I said it'], why: 'same' }, ctx([t1, t2]));
    expect(caseOnly.code).toBe(1);
    expect(caseOnly.lines[0]).toContain(`--same ${id}`);
    const his = learnEdit(id, { text: RULE }, ctx([t1], {}));
    expect(his.code).toBe(1);
    expect(his.lines[0]).toBe(`REFUSED: nothing changed: ${id} already says this`);
    expect(rec(id).events.length).toBe(events);
    expect(view(id).repeats).toBe(0);
    // His fix of a capital letter is a change.
    const capital = learnEdit(id, { headline: RULE.toLowerCase() }, ctx([t1], {}));
    expect(capital.code, capital.lines.join('\n')).toBe(0);
    expect(view(id).headline).toBe(RULE.toLowerCase());
  });

  it('his shell edit of --when says what changed; a --why that fakes a revert marker is refused', () => {
    const t1 = turn(RULE_OWN);
    const id = seed([t1]);
    const ok = learnEdit(id, { when: 'in weekly reports' }, ctx([t1], {}));
    expect(ok.code, ok.lines.join('\n')).toBe(0);
    expect(ok.lines[1]).toBe(`Güncellendi: "${RULE}" · ne zaman geçerli olduğu değişti`);
    const fake = learnEdit(id, { text: 'Reports open with the number in bold', base: view(id).base, quote: [RULE_OWN], why: 'reverted abcdefghijkl' }, ctx([t1]));
    expect(fake.code).toBe(1);
    expect(fake.lines[0]).toMatch(/cannot start with "reverted"/);
  });

  it('his fields, an unverified quote and a scope move are refused; his fields with a run card', () => {
    const t1 = turn(RULE_OWN);
    const id = seed([t1]);
    const base = view(id).base;
    for (const f of [{ when: 'in reports' }, { says: 'x|y' }, { at: 'report' }, { doc: 'knowledge/x.md' }, { scope: 'me' }] as EditFlags[]) {
      const r = learnEdit(id, { ...f, base, quote: [RULE_OWN], why: 'w' }, ctx([t1]));
      expect(r.code, JSON.stringify(f)).toBe(1);
      expect(r.lines[0]).toMatch(/is his to change/);
      const card = JSON.parse(/(\{"type":"run".*\})/.exec(r.lines[0]!)![1]!);
      expect(card.command).toMatch(new RegExp(`^dreamcontext learn edit ${id} --`));
    }
    const unverified = learnEdit(id, { text: 'Reports open with the bold number', base, quote: ['words he never typed here'], why: 'w' }, ctx([t1]));
    expect(unverified.code).toBe(1);
    expect(unverified.lines[0]).toMatch(/not found in this conversation/);
    expect(view(id).text).toBe(RULE);
  });

  it('--by sleep: one occasion refused, two occasions land, stamped sleep and listed by sleep done', () => {
    writeFileSync(join(root, 'state', '.sleep.json'), JSON.stringify({ sleep_started_at: new Date(Date.now() - 60_000).toISOString() }));
    const now = new Date();
    const t1 = turn(RULE_OWN);
    const id = seed([t1]);
    const one = [t1, turn(DETAIL_OWN, { session: 'o1' })];
    const base = view(id).base;
    const r1 = learnEdit(id, { text: 'Reports open with the bold number', base, quote: [DETAIL_OWN], why: 'bold', by: 'sleep' }, ctx(one, {}, now));
    // Even from his own shell (no agent env) a sleep edit passes the sleep gate.
    expect(r1.code).toBe(1);
    expect(r1.lines[0]).toMatch(/one occasion waits/);
    const two = [...one, turn('again: the number in bold in every report', { session: 'o2' })];
    const r2 = learnEdit(id, { text: 'Reports open with the bold number', base, quote: [DETAIL_OWN, 'the number in bold in every report'], why: 'bold', by: 'sleep' }, ctx(two, {}, now));
    expect(r2.code, r2.lines.join('\n')).toBe(0);
    const ch = deriveChanges(rec(id)).at(-1)!;
    expect(ch.by).toBe('sleep');
    const done = learnedThisSleep(root, new Date(now.getTime() - 3_600_000).toISOString(), { home, now }).join('\n');
    expect(done).toMatch(/changed \(show each as its card\)/);
    expect(done).toContain(`"eid":"${ch.eid}"`);
  });

  it('an edit\'s quote replayed through learn --by sleep --same is a no-op: repeats unchanged', () => {
    writeFileSync(join(root, 'state', '.sleep.json'), JSON.stringify({ sleep_started_at: new Date(Date.now() - 60_000).toISOString() }));
    const t1 = turn(RULE_OWN);
    const id = seed([t1]);
    const t2 = turn(DETAIL_OWN, { session: 'o9' });
    expect(learnEdit(id, { text: 'Reports open with the bold number', base: view(id).base, quote: [DETAIL_OWN], why: 'bold' }, ctx([t1, t2])).code).toBe(0);
    const before = view(id).repeats;
    learn('Reports open with the bold number', { scope: 'project', by: 'sleep', same: id, quote: [DETAIL_OWN] }, ctx([t1, t2], {}, new Date()));
    expect(view(id).repeats).toBe(before);
    expect(view(id).sayings.map((s) => s.text)).not.toContain(DETAIL_OWN);
  });
});

describe('every change is one RuleChange (D7, D9)', () => {
  it('create, edit, his --when, same and revert, newest first in learn log; Geri al puts back the old when', () => {
    const t1 = turn(RULE_OWN);
    const id = seed([t1]);
    const t2 = turn(DETAIL_OWN);
    const e1 = learnEdit(id, { text: 'Reports open with the bold number', base: view(id).base, quote: [DETAIL_OWN], why: 'bold' }, ctx([t1, t2]));
    expect(e1.code, e1.lines.join('\n')).toBe(0);
    const shell = learnEdit(id, { when: 'in a weekly report' }, ctx([t1, t2], {}));
    expect(shell.code, shell.lines.join('\n')).toBe(0);
    const t3 = turn('reports open with the number, as I said', { session: 'other' });
    learn(RULE, { scope: 'project', same: id, quote: ['reports open with the number, as I said'] }, ctx([t1, t2, t3]));
    const changes = deriveChanges(rec(id));
    expect(changes.map((c) => c.op)).toEqual(['create', 'edit', 'edit', 'same']);
    expect(changes[1]!.fields.text).toEqual({ from: RULE, to: 'Reports open with the bold number' });
    expect(changes[1]!.fields.headline).toEqual({ from: RULE, to: 'Reports open with the bold number' });
    expect(changes[1]!.why).toBe('bold');
    expect(changes[1]!.quote).toBe(DETAIL_OWN);
    expect(changes[2]!.fields.when).toEqual({ from: '', to: 'in a weekly report' });
    // Geri al of the when edit (a same after it never blocks it).
    const whenEid = changes[2]!.eid;
    const back = revertEdit(projectStoreRef(root, home), id, whenEid, { by: 'owner', conversation: 'card', now: NOW, owner: true } as never);
    expect(back.ok, JSON.stringify(back)).toBe(true);
    expect(view(id).when).toBe('');
    expect(view(id).text).toBe('Reports open with the bold number');
    expect(view(id).status).toBe('active');
    const again = revertEdit(projectStoreRef(root, home), id, whenEid, { by: 'owner', conversation: 'card', now: NOW, owner: true } as never);
    expect(again.ok).toBe(false);
    expect((again as { reason: string }).reason).toMatch(/already reverted/);
    // The text edit has a later change now: refused.
    const later = revertEdit(projectStoreRef(root, home), id, changes[1]!.eid, { by: 'owner', conversation: 'card', now: NOW, owner: true } as never);
    expect(later.ok).toBe(false);
    expect((later as { reason: string }).reason).toMatch(/changed again after/);
    const log = learnLog(id, ctx([t1, t2]));
    expect(log.code).toBe(0);
    expect(log.changes!.map((c) => c.op)).toEqual(['revert', 'same', 'edit', 'edit', 'create']);
    expect(log.lines.join('\n')).toContain('text: "Reports open with the number" → "Reports open with the bold number"');
    expect(log.lines[0]).toContain(`base ${view(id).base}`);
  });

  it('a replace across stores shows the old rule\'s text as its old side', () => {
    const own = 'always show designs as mockups';
    const t1 = turn(own);
    const me = learn('Designs are shown as mockups', { scope: 'me', quote: [own] }, ctx([t1]));
    const t2 = turn('now draw them as boards');
    const r = learn('Designs are drawn as boards', { scope: 'me', replaces: me.id, quote: ['now draw them as boards'] }, ctx([t1, t2]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    const recMe = readStore(personalStoreRef(home)).rules.find((x) => x.id === r.id)!;
    const c = deriveChanges(recMe, visibleStores(root, home), NOW)[0]!;
    expect(c.op).toBe('replace');
    expect(c.fields.text).toEqual({ from: 'Designs are shown as mockups', to: 'Designs are drawn as boards' });
  });
});

describe('learn tidy (D10)', () => {
  const judgeBy = (m: Record<string, RuleVerdict>): LearnJudgeFn => async (i) => ({ verdict: m[i.text] ?? { kind: 'new', id: '', sure: true, why: 'a rule' }, usd: 0, ms: 1 });

  function seedProposals(): { active: string; job: string; twin: string; keep: string; noWords: string } {
    const t1 = turn(RULE_OWN);
    const active = seed([t1]);
    // Proposals: an agent's words not found here (the old producers, through the synchronous core).
    const p = (text: string, words: string) => learn(text, { scope: 'project', new: true, quote: [words] }, ctx([])).id!;
    const job = p('Use the blue button on this page', 'use the blue button here');
    const twin = p('Reports start with the number', 'reports start with the number');
    const keep = p('Branches are named after their task', 'name branches after the task');
    return { active, job, twin, keep, noWords: '' };
  }

  it('an agent without his word is refused; --dry-run writes nothing; with his word only job-sure and covered same drop', async () => {
    const ids = seedProposals();
    const verdicts: Record<string, RuleVerdict> = {
      'Use the blue button on this page': { kind: 'job', id: '', sure: true, why: 'a design note' },
      'Reports start with the number': { kind: 'same', id: ids.active, sure: true, why: 'twin' },
      'Branches are named after their task': { kind: 'job', id: '', sure: false, why: 'reads two ways' },
    };
    const file = join(root, RULES_JSON_REL);
    const activeBefore = JSON.stringify(rec(ids.active));
    const before = readFileSync(file, 'utf-8');
    expect((await learnTidy(ctx([]), {}, judgeBy(verdicts))).code).toBe(1);
    const dry = await learnTidy(ctx([]), { dryRun: true }, judgeBy(verdicts));
    expect(dry.code).toBe(0);
    expect(readFileSync(file, 'utf-8')).toBe(before);
    expect(dry.rows!.filter((r) => r.action === 'would drop').map((r) => r.id).sort()).toEqual([ids.job, ids.twin].sort());
    const word = turn('bu önerileri temizle, saçma', { at: '2026-11-10T13:00:00.000Z' });
    const real = await learnTidy(ctx([word]), { quote: 'bu önerileri temizle' }, judgeBy(verdicts));
    expect(real.code, real.lines.join('\n')).toBe(0);
    expect(view(ids.job).status).toBe('undone');
    expect(view(ids.twin).status).toBe('undone');
    expect(view(ids.keep).status).toBe('proposed');
    expect(real.lines.join('\n')).toContain(`already a rule: ${ids.active}`);
    expect(JSON.stringify(rec(ids.active))).toBe(activeBefore);
    const rerun = await learnTidy(ctx([word]), { quote: 'bu önerileri temizle' }, judgeBy(verdicts));
    expect(rerun.rows!.filter((r) => r.action === 'dropped')).toHaveLength(0);
  });

  it('his word that carries no clean-up or drop word is refused', async () => {
    seedProposals();
    const word = turn('bunlara bir bak');
    const r = await learnTidy(ctx([word]), { quote: 'bunlara bir bak' }, judgeBy({}));
    expect(r.code).toBe(1);
  });
});

describe('twins never get a second card (AC-A5)', () => {
  it('a sure same verdict on a --new call writes no second record', async () => {
    const t1 = turn(RULE_OWN);
    const id = seed([t1]);
    const t2 = turn('reports: number first, I told you', { session: 'other' });
    const r = await learnJudged('Number first in every report', { scope: 'project', new: true, quote: ['reports: number first, I told you'] }, ctx([t1, t2]), async () => ({ verdict: { kind: 'same', id, sure: true, why: '' }, usd: 0, ms: 1 }));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.id).toBe(id);
    expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(1);
  });
});
