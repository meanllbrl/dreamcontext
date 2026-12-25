import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyVerdict, cleanQuote, learn, learnJudged, learnUndo, nearestRules, ownerLine,
  type LearnContext, type LearnJudgeFn,
} from '../../src/cli/commands/learn.js';
import { judgeRule, learnJudgePrompt, parseVerdict, type JudgeInput, type RuleVerdict } from '../../src/lib/learn-judge.js';
import { LEARN_CORE, LEARN_CORE_SHORT, LEARN_WHEN } from '../../src/lib/learn-instruction.js';
import { AGENTS_MD_BODY } from '../../src/lib/install-agents-md.js';
import { CHAT_SURFACE_BRIEFING } from '../../src/server/chat-surface.js';
import { superBriefing } from '../../src/server/chat-modes.js';
import type { OwnerTurnLine } from '../../src/lib/owner-words.js';
import { deriveRule, personalStoreRef, projectStoreRef, readStore, type RuleView } from '../../src/lib/rules-store.js';
import { setLiveOwnerLanguage } from '../../src/lib/super/owner-lang.js';

setLiveOwnerLanguage(() => 'Turkish'); // the owner these lines speak to

/**
 * The learn judge and the one learn instruction (owner 2026-11-25, Doc's diagnosis §4 a-d).
 * Synthetic throughout: the project is Orchard, the people fictional; never his real words.
 */

let tmp: string;
let home: string;
let project: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-learn-judge-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'knowledge', 'patterns'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(home, { recursive: true });
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const ENV = { CLAUDE_CODE_SESSION_ID: 'sess-1', DREAMCONTEXT_TAB_SESSION: 'tab-1' };
const KEYS = ['tab-1', 'sess-1'];
const NOW = new Date('2026-11-10T12:00:00.000Z');
let seq = 0;
function turn(own: string): OwnerTurnLine {
  seq += 1;
  return { at: `2026-11-0${1 + (seq % 8)}T09:00:00.000Z`, turn: `t-${seq}`, vault: project, surface: 'super', via: 'composer', keys: KEYS, session: `s-${seq}`, own };
}
function ctx(turns: OwnerTurnLine[], env: Record<string, string> = ENV): LearnContext {
  return { contextRoot: root, home, env, now: NOW, turns, gitEmail: 'robin@orchard.test' };
}
const rule = (id: string): RuleView => deriveRule(readStore(projectStoreRef(root, home)).rules.find((r) => r.id === id)!, NOW);
const judging = (v: RuleVerdict): LearnJudgeFn => async () => ({ verdict: v, usd: 0, ms: 1 });

const LIVE = 'Finished work is followed until it is live';
const LIVE_OWN = 'from now on, finished work is followed until it is live, always';

function seedLive(turns: OwnerTurnLine[]): string {
  const r = learn(LIVE, { scope: 'project', quote: [LIVE_OWN] }, ctx(turns));
  expect(r.code, r.lines.join('\n')).toBe(0);
  return r.id!;
}

describe('the judge turns a reminder into --same, whatever flag the agent chose (§3a)', () => {
  it('a --replaces that only reminds of the rule is recorded as --same; the old rule stays active', async () => {
    const t1 = turn(LIVE_OWN);
    const id = seedLive([t1]);
    const remind = 'not one finished job stays off live, this is about the new pages';
    const t2 = turn(remind);
    const r = await learnJudged('On the new pages finished work is followed until live', { scope: 'project', replaces: id, quote: [remind] }, ctx([t1, t2]), judging({ kind: 'same', id, sure: true, why: 'a reminder' }));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.id).toBe(id);
    expect(r.lines[1]).toMatch(/^Bu kural zaten vardı, sözün eklendi: "Finished work is followed/);
    expect(r.lines.join('\n')).toMatch(/recorded as --same/);
    expect(rule(id).status).toBe('active');
    expect(rule(id).sayings.map((s) => s.text)).toContain(remind);
    expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(1);
  });

  it('a flagless reminder of his personal rule lands as --same in HIS store, never a project rule', async () => {
    const own = 'always show designs as mockups';
    const t1 = turn(own);
    const me = learn('Designs are shown as mockups', { scope: 'me', quote: [own] }, ctx([t1]));
    const scold = 'you described the design in words again, draw it';
    const t2 = turn(scold);
    const r = await learnJudged('Draw designs, never describe them', { scope: 'project', quote: [scold] }, ctx([t1, t2]), judging({ kind: 'same', id: me.id!, sure: true, why: '' }));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.scope).toBe('me');
    expect(readStore(personalStoreRef(home)).rules).toHaveLength(1);
    expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(0);
  });

  it('an unsure same on a flagless call records nothing and names that rule for a --same (I1)', async () => {
    const t1 = turn(LIVE_OWN);
    const id = seedLive([t1]);
    const t2 = turn('keep an eye on the release');
    const r = await learnJudged('Releases are watched', { scope: 'project', quote: ['keep an eye on the release'] }, ctx([t1, t2]), judging({ kind: 'same', id, sure: false, why: '' }));
    expect(r.code).toBe(1);
    expect(r.lines[0]).toMatch(/^REFUSED: the rule judge is unsure: record nothing\. If he only said/);
    expect(r.lines.join('\n')).toContain(LIVE);
    expect(r.lines.join('\n')).toContain(`--same ${id}`);
    expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(1);
  });
});

describe('the judge refuses a job instruction, a narrowing --replaces, and a silent contradiction', () => {
  it('job (sure): refused, nothing written', async () => {
    const t1 = turn('merge this PR yourself');
    const r = await learnJudged('The agent merges PRs', { scope: 'project', quote: ['merge this PR yourself'] }, ctx([t1]), judging({ kind: 'job', id: '', sure: true, why: '' }));
    expect(r.code).toBe(1);
    expect(r.lines[0]).toMatch(/instruction for the job at hand.*record nothing/);
    expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(0);
  });

  it('a design note on the screen being built (6mk5dndhfc, owner 2026-11-26) is the job\'s: refused, sent to its task', async () => {
    const words = 'renk paleti olarka da çalışan yeşil olmalı aynı bizm eski yapımız gibi renk sıçmamak lazım';
    const t1 = turn(words);
    const r = await learnJudged('Çalışan iş göstergesi her yerde yeşildir (eski yapıdaki gibi)', { scope: 'project', quote: [words] }, ctx([t1]), judging({ kind: 'job', id: '', sure: true, why: 'a design note' }));
    expect(r.code).toBe(1);
    expect(r.lines[0]).toMatch(/design note .* is that work's note: pass it to that work \(its task: `dreamcontext tasks log/);
    expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(0);
  });

  it('the judge reads a design note as job, his words over the agent\'s widened wording, and keeps product truths as rules', () => {
    const p = learnJudgePrompt({ words: ['w'], text: 'R', scope: 'project', rules: [] });
    expect(p).toMatch(/A design note is job too: how a part of what is being built looks or sits/);
    expect(p).toMatch(/even when the agent's rule widens it to "everywhere" or "always"\. Judge HIS words/);
    expect(p).toMatch(/A design note goes to that work's task, never into the rules\./);
    expect(p).toMatch(/A lasting truth about how the product must behave [\s\S]* is a standing rule too;\nonly a design note about the look of one part being built is job\./);
  });

  // Owner 2026-11-26 ("bunlar öğrenim mi sence"): three words bound to the job at hand were proposed as rules.
  const JOB_WORDS: { words: string; text: string }[] = [
    { words: 'growthers ürünleri geçmesin de', text: "Ortak Stripe'ta yalnız kitUP ürünleri; Growthers geçmez" },
    { words: 'client görevlerine dokunma bizi ilgilendirmiyor.', text: 'Client görevlerine dokunulmaz' },
    { words: 'Önerin çok önemli değil burada. Orada yazanı uygulayacağız. ... Ne isteniyorsa onu yapacağız anladın mı?', text: 'Tasarımda/specte ne yazıyorsa o uygulanır; alternatif önerme' },
  ];
  for (const c of JOB_WORDS) {
    it(`a word bound to the job at hand is refused, no card: "${c.words.slice(0, 30)}"`, async () => {
      const t1 = turn(c.words);
      const r = await learnJudged(c.text, { scope: 'project', quote: [c.words] }, ctx([t1]), judging({ kind: 'job', id: '', sure: true, why: 'tied to this work' }));
      expect(r.code).toBe(1);
      expect(r.lines[0]).toMatch(/A filter on one report or list is that work's too; a lasting fact about the data goes to knowledge, never into the rules\./);
      expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(0);
    });
  }

  it('the judge reads a filter, a fence or a word tied to this work as job, and a fact about the data as knowledge', () => {
    const p = learnJudgePrompt({ words: ['w'], text: 'R', scope: 'project', rules: [] });
    expect(p).toMatch(/A word bound to the work at hand is job too: a filter or a boundary on the report, list or data in front\s+of him/);
    expect(p).toMatch(/an order to follow what is\s+written for this work \("your suggestion doesn't matter here, we apply what is written there"\)/);
    expect(p).toMatch(/A pointing word\s+alone \("this", "these", "at this hour"\) never makes a correction job\./);
    expect(p).toMatch(/A lasting fact about the data \(which\s+products share an account\) is at most a knowledge note, never a rule\./);
    expect(p).toMatch(/A short filter on which items of\s+the data or list in front of him count, with no "always", "never", "from now on" or "every" [\s\S]*?, is job, sure: true\./);
    // ... only for which items count: a word on when or how the agent acts ("Bu saatte mesaj gönderilmez") stays gray at most.
    expect(p).toMatch(/That holds only for which items count, never for when or how the agent acts \(send, wait, ask\): such a\s+word that reads two ways is sure: false\./);
    // A correction of how the agent works stays a rule, even when it points at "these" (no regression, zdhxtb2heo).
    expect(p).toMatch(/is a standing rule \(he corrects a habit so it never repeats\), never job, even when it\s+points at "this" or "these", unless it only tells the agent to follow what is written for this one work:\s+then it is job\./);
  });

  it('every agent surface sends a design note to its task, never into the rules', () => {
    expect(LEARN_CORE).toContain('(this page, PR) or a design note (colour, layout) is the job\'s: do it, never record it.');
    expect(LEARN_CORE_SHORT).toContain('this job\'s things or a design note is the job\'s');
  });

  // I1 (owner 2026-12-04, "kural değil ki bu"): every unsure verdict writes nothing, whatever the flag.
  const UNSURE: { name: string; flags: (id: string) => Record<string, unknown>; verdict: (id: string) => RuleVerdict; flag?: string }[] = [
    { name: 'job, flagless', flags: () => ({}), verdict: () => ({ kind: 'job', id: '', sure: false, why: '' }) },
    { name: 'new, --new', flags: () => ({ new: true }), verdict: () => ({ kind: 'new', id: '', sure: false, why: '' }) },
    { name: 'same, --new', flags: () => ({ new: true }), verdict: (id) => ({ kind: 'same', id, sure: false, why: '' }) },
    { name: 'same, --replaces <same id>', flags: (id) => ({ replaces: id }), verdict: (id) => ({ kind: 'same', id, sure: false, why: '' }), flag: '--replaces' },
    { name: 'replaces, --replaces <same id>', flags: (id) => ({ replaces: id }), verdict: (id) => ({ kind: 'replaces', id, sure: false, why: '' }), flag: '--replaces' },
    { name: 'replaces, flagless', flags: () => ({}), verdict: (id) => ({ kind: 'replaces', id, sure: false, why: '' }) },
    { name: 'refines, flagless', flags: () => ({}), verdict: (id) => ({ kind: 'refines', id, sure: false, why: '' }) },
    { name: 'job, no target', flags: () => ({ new: true }), verdict: () => ({ kind: 'job', id: '', sure: false, why: '' }) },
  ];
  for (const c of UNSURE) {
    it(`unsure ${c.name}: no write, a final refusal${c.flag ? ` that never repeats ${c.flag}` : ''}`, async () => {
      const t1 = turn(LIVE_OWN);
      const id = seedLive([t1]);
      const own = 'build this screen as an app';
      const t2 = turn(own);
      const r = await learnJudged('Screens are built as apps', { scope: 'project', quote: [own], ...c.flags(id) }, ctx([t1, t2]), judging(c.verdict(id)));
      expect(r.code, r.lines.join('\n')).toBe(1);
      expect(r.lines[0]).toMatch(/unsure/);
      if (c.flag) expect(r.lines.join('\n')).not.toContain(`${c.flag} ${id}`);
      expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(1);
      expect(rule(id).status).toBe('active');
      expect(rule(id).sayings).toHaveLength(1);
    });
  }

  it('the synchronous core still holds an unverified agent quote under G1 (only the judged CLI path refuses it)', () => {
    const t1 = turn('build this screen as an app');
    const r = learn('Screens are built as apps', { scope: 'project', quote: ['build this screen as an app'] }, ctx([t1], {}));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(rule(r.id!).status).toBe('proposed');
  });

  it('no verdict and his words not found here: nothing recorded (I1)', async () => {
    const r = await learnJudged('Reports open with the number', { scope: 'project', quote: ['from now on reports open with the number'] }, ctx([]), async () => ({ verdict: null, cause: 'timeout', usd: 0, ms: 1 }));
    expect(r.code).toBe(1);
    expect(r.lines[0]).toMatch(/did not answer \(timeout\) and his words were not found in this conversation: nothing recorded/);
    expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(0);
    const off = await learnJudged('Reports open with the number', { scope: 'project', quote: ['from now on reports open with the number'] }, ctx([], { ...ENV, DREAMCONTEXT_LEARN_JUDGE: '0' }));
    expect(off.code).toBe(1);
    expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(0);
  });

  it('his own shell with no verdict stores as before, waiting for his Tut, never refused (AC-A2)', async () => {
    const off = await learnJudged('Reports open with the number', { scope: 'project', quote: ['from now on reports open with the number'] }, ctx([], { DREAMCONTEXT_LEARN_JUDGE: '0' }));
    expect(off.code).toBe(0);
    expect(rule(off.id!).status).toBe('proposed');
    const down = await learnJudged('Mails go out in the morning', { scope: 'project', quote: ['mails go out in the morning'] }, ctx([], {}), async () => ({ verdict: null, cause: 'timeout', usd: 0, ms: 1 }));
    expect(down.code).toBe(0);
    expect(rule(down.id!).status).toBe('proposed');
  });

  it('refines a same-scope rule: nothing stored, the printed step is learn edit with its base (D4)', async () => {
    const t1 = turn(LIVE_OWN);
    const id = seedLive([t1]);
    const t2 = turn('funnels too: follow them until live');
    const r = await learnJudged('Funnels are followed until live', { scope: 'project', replaces: id, quote: ['funnels too: follow them until live'] }, ctx([t1, t2]), judging({ kind: 'refines', id, sure: true, why: '' }));
    expect(r.code).toBe(1);
    expect(r.lines[0]).toContain(`dreamcontext learn edit ${id} --base ${rule(id).base}`);
    expect(rule(id).status).toBe('active');
    expect(readStore(projectStoreRef(root, home)).rules).toHaveLength(1);
  });

  it('refines his me rule from a project call: rides beside as a project rule; a --replaces of it is refused', async () => {
    const own = 'always show designs as mockups';
    const t1 = turn(own);
    const me = learn('Designs are shown as mockups', { scope: 'me', quote: [own] }, ctx([t1]));
    const words = 'in this project the mockups are drawn at phone width';
    const t2 = turn(words);
    const no = await learnJudged('Mockups drawn at phone width', { scope: 'project', replaces: me.id, quote: [words] }, ctx([t1, t2]), judging({ kind: 'refines', id: me.id!, sure: true, why: '' }));
    expect(no.code).toBe(1);
    expect(no.lines[0]).toMatch(/never --replaces it/);
    const ok = await learnJudged('Mockups drawn at phone width', { scope: 'project', quote: [words] }, ctx([t1, t2]), judging({ kind: 'refines', id: me.id!, sure: true, why: '' }));
    expect(ok.code, ok.lines.join('\n')).toBe(0);
    expect(ok.scope).toBe('project');
    expect(ok.lines.join('\n')).not.toContain('learn edit');
  });

  it('the old narrower verdict is read as refines', () => {
    expect(parseVerdict('{"verdict":"narrower","id":"aaaaaaaaa1","sure":true,"why":""}', new Set(['aaaaaaaaa1']))?.kind).toBe('refines');
  });

  it('a question is refused before the judge; a rhetorical correction is not a question text', async () => {
    let calls = 0;
    const spy: LearnJudgeFn = async () => { calls += 1; return { verdict: null, usd: 0, ms: 0 }; };
    const t1 = turn('these tests take 10% right?');
    for (const text of ['Tests take ten percent?', 'Tests take ten percent？ ', 'Is this the agent\'s job?"']) {
      const r = await learnJudged(text, { scope: 'project', quote: ['these tests take 10% right?'] }, ctx([t1]), spy);
      expect(r.code).toBe(1);
      expect(r.lines[0]).toMatch(/a question he asks is never a rule/);
    }
    expect(calls).toBe(0);
    const t2 = turn('Her zaman Türkçe yaz');
    const ok = learn('Her zaman Türkçe yaz', { scope: 'me', quote: ['Her zaman Türkçe yaz'] }, ctx([t2]));
    expect(ok.code, ok.lines.join('\n')).toBe(0);
    expect(ok.status).toBe('active');
  });

  it('replaces (sure) on a flagless call: refused, naming --replaces <id>', async () => {
    const t1 = turn(LIVE_OWN);
    const id = seedLive([t1]);
    const t2 = turn('stop following finished work, I check it myself now');
    const r = await learnJudged('Finished work is not followed', { scope: 'project', quote: ['stop following finished work, I check it myself now'] }, ctx([t1, t2]), judging({ kind: 'replaces', id, sure: true, why: '' }));
    expect(r.code).toBe(1);
    expect(r.lines[0]).toContain(`--replaces ${id}`);
  });

  it('replaces matching the agent\'s own --replaces: it goes through, the old rule superseded', async () => {
    const t1 = turn(LIVE_OWN);
    const id = seedLive([t1]);
    const t2 = turn('from now on follow finished work only until staging');
    const r = await learnJudged('Finished work is followed until staging', { scope: 'project', replaces: id, quote: ['from now on follow finished work only until staging'] }, ctx([t1, t2]), judging({ kind: 'replaces', id, sure: true, why: '' }));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.lines[1]).toContain(`eskisinin yerine geçti: "${LIVE}"`);
    expect(rule(id).status).toBe('superseded');
  });

  it('a judge that does not answer: the term check runs alone, and the receipt says so', async () => {
    const t1 = turn('from now on reports open with the number');
    const r = await learnJudged('Reports open with the number', { scope: 'project', quote: ['from now on reports open with the number'] }, ctx([t1]), async () => ({ verdict: null, cause: 'timeout', usd: 0, ms: 30_000 }));
    expect(r.code).toBe(0);
    expect(r.lines.join('\n')).toMatch(/rule judge did not answer: timeout/);
  });

  it('--same never calls the judge; DREAMCONTEXT_LEARN_JUDGE=0 turns it off', async () => {
    const t1 = turn(LIVE_OWN);
    const id = seedLive([t1]);
    let calls = 0;
    const spy: LearnJudgeFn = async () => { calls += 1; return { verdict: null, usd: 0, ms: 0 }; };
    await learnJudged(LIVE, { scope: 'project', same: id, quote: [LIVE_OWN] }, ctx([t1]), spy);
    await learnJudged('Something new and different', { scope: 'project', quote: [LIVE_OWN] }, ctx([t1], { ...ENV, DREAMCONTEXT_LEARN_JUDGE: '0' }), spy);
    expect(calls).toBe(0);
  });

  it('the judge reads every live rule in FULL, his store included', async () => {
    const t1 = turn(LIVE_OWN);
    seedLive([t1]);
    learn('Every reply to him is in Turkish, short and direct', { scope: 'me', quote: [LIVE_OWN] }, ctx([t1]));
    let seen: JudgeInput | null = null;
    await learnJudged('Reports open with the number', { scope: 'project', quote: [LIVE_OWN] }, ctx([t1]), async (i) => { seen = i; return { verdict: null, usd: 0, ms: 0 }; });
    expect(seen!.rules.map((r) => r.text).sort()).toEqual([LIVE, 'Every reply to him is in Turkish, short and direct'].sort());
    expect(seen!.words).toEqual([LIVE_OWN]);
  });
});

describe('applyVerdict is the one mapping', () => {
  const views = [{ id: 'aaaaaaaaa1', scope: 'project', text: 'x', status: 'active' } as RuleView];
  it('new on a --replaces the judge finds unrelated is refused; new without one passes', () => {
    const a = applyVerdict({ scope: 'project', replaces: 'aaaaaaaaa1' }, { kind: 'new', id: '', sure: true, why: '' }, views);
    expect('refuse' in a && a.refuse.lines[0]).toMatch(/unrelated/);
    const b = applyVerdict({ scope: 'project' }, { kind: 'new', id: '', sure: true, why: '' }, views);
    expect('flags' in b).toBe(true);
  });
  it('refines a same-scope rule is the improve step; refines a broader rule rides beside as --new', () => {
    const a = applyVerdict({ scope: 'project' }, { kind: 'refines', id: 'aaaaaaaaa1', sure: true, why: '' }, views);
    expect('refine' in a && a.refine.id).toBe('aaaaaaaaa1');
    const me = [{ id: 'bbbbbbbbb2', scope: 'me', text: 'y', status: 'active' } as RuleView];
    const b = applyVerdict({ scope: 'project' }, { kind: 'refines', id: 'bbbbbbbbb2', sure: true, why: '' }, me);
    expect('flags' in b && b.flags.new).toBe(true);
  });
});

describe('--replaces never crosses scopes (6wb2y5khff)', () => {
  it('an agent replacing his personal rule with a project rule is refused; his own shell may', () => {
    const own = 'always show designs as mockups';
    const t1 = turn(own);
    const me = learn('Designs are shown as mockups', { scope: 'me', quote: [own] }, ctx([t1]));
    const t2 = turn('in this project draw the mockups in the real colours');
    const r = learn('Mockups use the real colours', { scope: 'project', replaces: me.id, quote: ['in this project draw the mockups in the real colours'] }, ctx([t1, t2]));
    expect(r.code).toBe(1);
    expect(r.lines[0]).toMatch(/never across scopes.*--scope me --same .*--new.*--scope me --replaces/);
    expect(deriveRule(readStore(personalStoreRef(home)).rules[0]!, NOW).status).toBe('active');
  });

  it('a --replaces whose text is a twin of ANOTHER live rule is refused', () => {
    const t1 = turn('always run the linter before every push to the repo');
    const a = learn('Run the linter before every push', { scope: 'project', quote: ['always run the linter before every push to the repo'] }, ctx([t1]));
    const b = learn('Reports open with the number', { scope: 'project', new: true, quote: ['always run the linter before every push to the repo'] }, ctx([t1]));
    const t2 = turn('lint it: run the linter before each push to the repo, please');
    const r = learn('Run the linter before every push to the repo', { scope: 'project', replaces: b.id, quote: ['lint it: run the linter before each push to the repo, please'] }, ctx([t1, t2]));
    expect(r.code, [b.lines, r.lines].flat().join('\n')).toBe(1);
    expect(r.lines.join('\n')).toContain(a.id!);
  });
});

describe('(d) nearest rules in full, his words whole', () => {
  it('a new rule\'s receipt lists the nearest stored rules with their full text', () => {
    const t1 = turn(LIVE_OWN);
    const id = seedLive([t1]);
    const t2 = turn('from now on finished pages get a phone screenshot once live');
    const r = learn('Finished pages get a phone screenshot once live', { scope: 'project', quote: ['from now on finished pages get a phone screenshot once live'] }, ctx([t1, t2]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    const at = r.lines.findIndex((l) => l.startsWith('Nearest stored rules'));
    expect(at).toBeGreaterThan(1);
    expect(r.lines[at + 1]).toContain(id);
    expect(r.lines[at + 1]).toContain(LIVE);
    expect(nearestRules(ctx([]), 'x', 'Finished pages', 'project').map((v) => v.id)).toContain(id);
  });

  it('his words are trimmed by the CLI at a word, never mid-word', () => {
    const long = `${'kelime '.repeat(40)}sonunda`;
    const q = cleanQuote(long);
    expect(q.length).toBeLessThanOrEqual(200);
    expect(q.endsWith('…')).toBe(true);
    expect(q.replace('…', '').trim().split(' ').every((w) => w === 'kelime')).toBe(true);
    expect(cleanQuote('kısa söz')).toBe('kısa söz');
  });
});

describe('the receipt line (c)', () => {
  it('undo after a replace says the old one is back, once', () => {
    const t1 = turn(LIVE_OWN);
    const id = seedLive([t1]);
    const t2 = turn('from now on follow finished work only until staging');
    const b = learn('Finished work is followed until staging', { scope: 'project', replaces: id, quote: ['from now on follow finished work only until staging'] }, ctx([t1, t2]));
    const u = learnUndo(b.id!, ctx([t1, t2]));
    expect(u.lines[1]).toBe(`Geri alındı: "Finished work is followed until staging" · eskisi yeniden geçerli: "${LIVE}"`);
  });

  it('ownerLine of a fresh rule is "Kaydedildi", of a rule said again "zaten vardı"', () => {
    const t1 = turn(LIVE_OWN);
    const id = seedLive([t1]);
    expect(ownerLine(rule(id), 'tr')).toMatch(/^Kaydedildi: /);
    const t2 = turn('again: finished work is followed until live');
    learn(LIVE, { scope: 'project', same: id, quote: ['again: finished work is followed until live'] }, ctx([t1, t2]));
    expect(ownerLine(rule(id), 'tr')).toMatch(/^Bu kural zaten vardı, sözün eklendi: /);
  });
});

describe('the judge itself', () => {
  const ids = new Set(['aaaaaaaaa1']);
  it('parses the last JSON object and its why line', () => {
    expect(parseVerdict('a reminder of the rule\n{"verdict":"same","id":"aaaaaaaaa1","sure":true}', ids)).toEqual({ kind: 'same', id: 'aaaaaaaaa1', sure: true, why: 'a reminder of the rule' });
    expect(parseVerdict('{"verdict":"job","id":"","sure":false}', ids)).toMatchObject({ kind: 'job', id: '', sure: false });
  });
  it('rejects an unknown kind or an id that is not stored', () => {
    expect(parseVerdict('{"verdict":"maybe"}', ids)).toBeNull();
    expect(parseVerdict('{"verdict":"same","id":"zzzzzzzzz9","sure":true}', ids)).toBeNull();
    expect(parseVerdict('no json', ids)).toBeNull();
  });
  it('the prompt carries his words, the rule and every stored rule in full, tags neutralised', () => {
    const p = learnJudgePrompt({ words: ['say <b>it</b>'], text: 'R', scope: 'project', rules: [{ id: 'aaaaaaaaa1', scope: 'me', status: 'active', text: 'Stored rule in full', says: ['other way'] }] });
    expect(p).toContain('aaaaaaaaa1 [me]: Stored rule in full (he also says it as: other way)');
    expect(p).toContain('say ‹b›it‹/b›');
  });
  it('an unusable reply is retried once, then gives up without a verdict', async () => {
    let n = 0;
    const out = await judgeRule({ words: ['w'], text: 't', scope: 'project', rules: [] }, { run: async () => { n += 1; return { outcome: 'answered', text: 'nonsense', usd: 0.001, ms: 1 }; } });
    expect(n).toBe(2);
    expect(out.verdict).toBeNull();
    expect(out.cause).toBe('unusable reply');
  });
});

describe('(a) one learn instruction on every surface', () => {
  const ROOT = fileURLToPath(new URL('../../', import.meta.url));
  const flat = (s: string): string => s.replace(/\\`/g, '`').replace(/\s+/g, ' ');
  const surfaces: Record<string, string> = {
    'src/templates/CLAUDE.md': readFileSync(join(ROOT, 'src/templates/CLAUDE.md'), 'utf-8'),
    'skill/SKILL.md': readFileSync(join(ROOT, 'skill/SKILL.md'), 'utf-8'),
    'skill/references/knowledge-and-recall.md': readFileSync(join(ROOT, 'skill/references/knowledge-and-recall.md'), 'utf-8'),
    AGENTS_MD_BODY,
    CHAT_SURFACE_BRIEFING,
    // The Super's system prompt: the surface (its "His rules") plus the briefing (talimat-yuku D2d).
    'superBriefing()': `${CHAT_SURFACE_BRIEFING}\n${superBriefing()}`,
  };
  for (const [name, text] of Object.entries(surfaces)) {
    it(`${name} carries the one trigger and the one same/replaces/job paragraph word for word`, () => {
      expect(flat(text), name).toContain(flat(LEARN_WHEN));
      expect(flat(text), name).toContain(flat(LEARN_CORE));
    });
  }
  it('no surface keeps the old "a later word wins" or the bare same-or-replaces line', () => {
    for (const [name, text] of Object.entries(surfaces)) {
      expect(text, name).not.toContain('a later word wins');
      expect(text, name).not.toMatch(/correction of a habit you repeat\),/);
    }
  });
});

