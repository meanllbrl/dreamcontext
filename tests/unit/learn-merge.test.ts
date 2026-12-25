/**
 * `learn --replaces a --replaces b --replaces c`: a merge of rules of one store (plan
 * hiz-kural-cocuklara D3, R1). Synthetic throughout: the project is Orchard, never real words.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyVerdict, learn, learnKeep, learnLog, learnUndo, type LearnContext, type LearnFlags,
} from '../../src/cli/commands/learn.js';
import { setLiveOwnerLanguage } from '../../src/lib/super/owner-lang.js';
import type { OwnerTurnLine } from '../../src/lib/owner-words.js';
import { deriveRule, personalStoreRef, projectStoreRef, readStore, type RuleView } from '../../src/lib/rules-store.js';
import { locateRule as cardLocate } from '../../src/server/routes/learned.js';

setLiveOwnerLanguage(() => 'Turkish'); // the owner these lines speak to

let tmp: string;
let home: string;
let project: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-learn-merge-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(home, { recursive: true });
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const NOW = new Date('2026-11-10T12:00:00.000Z');
const SUPER_ENV = { CLAUDE_CODE_SESSION_ID: 'sess-super-1', DREAMCONTEXT_TAB_SESSION: 'tab-super' };
const SUPER_KEYS = ['pin-super', 'tab-super', 'sess-super-1'];

let seq = 0;
function turn(own: string): OwnerTurnLine {
  seq += 1;
  return { at: `2026-11-0${1 + (seq % 8)}T09:00:00.000Z`, turn: `turn-${seq}`, vault: project, surface: 'super', via: 'composer', keys: SUPER_KEYS, session: 'sess-super-1', own };
}
function ctx(env: Record<string, string>, turns: OwnerTurnLine[]): LearnContext {
  return { contextRoot: root, home, env, now: NOW, turns, gitEmail: 'robin@orchard.test' };
}
function view(scope: 'project' | 'me', id: string): RuleView {
  const ref = scope === 'me' ? personalStoreRef(home) : projectStoreRef(root, home);
  return deriveRule(readStore(ref).rules.find((r) => r.id === id)!, NOW);
}

const A = ['Find the cause of a bug before patching it', 'find the cause of a bug before you patch it'];
const B = ['A crash report becomes a tracked job', 'every crash report becomes a tracked job'];
const C = ['Follow a fix through to the shipped build', 'follow a fix through to the shipped build'];
const MERGED = 'Every problem is fixed at its cause, tracked as a job and followed to the shipped build';
const MERGED_QUOTE = 'fix every problem at its cause, track it as a job and follow it to the shipped build';

function three(env: Record<string, string>, turns: OwnerTurnLine[]): string[] {
  return [A, B, C].map(([text, quote]) => {
    const r = learn(text!, { scope: 'project', quote: [quote!], new: true }, ctx(env, turns));
    expect(r.code).toBe(0);
    return r.id!;
  });
}

describe('learn: a merge with --replaces repeated (AC5)', () => {
  it('supersedes all three in one write, names them, and undo gives every one back', () => {
    const turns = [turn(A[1]!), turn(B[1]!), turn(C[1]!), turn(MERGED_QUOTE)];
    const [a, b, c] = three(SUPER_ENV, turns);
    const r = learn(MERGED, { scope: 'project', quote: [MERGED_QUOTE], replaces: a, alsoReplaces: [b!, c!] }, ctx(SUPER_ENV, turns));
    expect(r.code).toBe(0);
    expect(r.status).toBe('active');
    expect(r.lines[1]).toContain(`eskisinin yerine geçti: "${A[0]} + ${B[0]} + ${C[0]}"`);
    for (const id of [a!, b!, c!]) {
      expect(view('project', id).status).toBe('superseded');
      expect(view('project', id).superseded_by).toBe(r.id);
    }
    const merged = view('project', r.id!);
    expect(merged.replaces).toBe(a);
    expect(merged.also_replaces).toEqual([b, c]);
    // learn log shows every old text beside the new one.
    const log = learnLog(r.id!, ctx(SUPER_ENV, turns)).lines.join('\n');
    expect(log).toContain(`merges ${a}, ${b}, ${c}`);
    for (const t of [A[0]!, B[0]!, C[0]!]) expect(log).toContain(t);
    // The card names every replaced headline.
    expect(cardLocate(root, r.id!, home)!.replacedHeadline).toBe(`${A[0]} + ${B[0]} + ${C[0]}`);
    const u = learnUndo(r.id!, ctx(SUPER_ENV, turns));
    expect(u.code).toBe(0);
    for (const t of [A[0]!, B[0]!, C[0]!]) expect(u.lines[1]).toContain(t);
    for (const id of [a!, b!, c!]) expect(view('project', id).status).toBe('active');
  });

  it('the twin check skips every named rule (a merged text reads like its parts)', () => {
    const turns = [turn(A[1]!), turn(B[1]!), turn(MERGED_QUOTE)];
    const a = learn(A[0]!, { scope: 'project', quote: [A[1]!] }, ctx(SUPER_ENV, turns)).id!;
    const b = learn(`${A[0]}, always`, { scope: 'project', quote: [B[1]!], new: true }, ctx(SUPER_ENV, turns)).id!;
    const r = learn(`${A[0]} every time`, { scope: 'project', quote: [MERGED_QUOTE], replaces: a, alsoReplaces: [b] }, ctx(SUPER_ENV, turns));
    expect(r.code).toBe(0);
    expect(view('project', a).status).toBe('superseded');
    expect(view('project', b).status).toBe('superseded');
  });

  it('refuses a rule of another store, an unknown or superseded id, a member merge, and writes nothing', () => {
    const turns = [turn(A[1]!), turn(B[1]!), turn(C[1]!), turn(MERGED_QUOTE)];
    const [a, b, c] = three(SUPER_ENV, turns);
    const mine = learn('Short replies on the phone', { scope: 'me', quote: ['short replies on the phone'] }, ctx(SUPER_ENV, [...turns, turn('short replies on the phone')])).id!;
    const before = readStore(projectStoreRef(root, home)).rules.length;
    const other = learn(MERGED, { scope: 'project', quote: [MERGED_QUOTE], replaces: a, alsoReplaces: [mine] }, ctx(SUPER_ENV, turns));
    expect(other.code).toBe(1);
    expect(other.lines[0]).toContain(`learn edit ${mine} --scope project`);
    const unknown = learn(MERGED, { scope: 'project', quote: [MERGED_QUOTE], replaces: a, alsoReplaces: ['zzzzzzzzzz'] }, ctx(SUPER_ENV, turns));
    expect(unknown.code).toBe(1);
    const cross = learn(MERGED, { scope: 'project', quote: [MERGED_QUOTE], replaces: mine, alsoReplaces: [a!] }, ctx(SUPER_ENV, turns));
    expect(cross.code).toBe(1);
    expect(cross.lines[0]).toMatch(/one store/);
    const member = learn(MERGED, { scope: 'member', member: 'scout', quote: [MERGED_QUOTE], replaces: a, alsoReplaces: [b!] } as LearnFlags, ctx(SUPER_ENV, turns));
    expect(member.code).toBe(1);
    const noFirst = learn(MERGED, { scope: 'project', quote: [MERGED_QUOTE], alsoReplaces: [b!] }, ctx(SUPER_ENV, turns));
    expect(noFirst.code).toBe(1);
    // b superseded by a plain replace, then named in a merge: refused, a stays active.
    const sameDay = turn('crash reports become tracked jobs the same day');
    const moved = learn('Crash reports become tracked jobs the same day', { scope: 'project', quote: ['crash reports become tracked jobs the same day'], replaces: b }, ctx(SUPER_ENV, [...turns, sameDay]));
    expect(moved.lines).toEqual(expect.arrayContaining([expect.stringMatching(/^LEARNED/)]));
    expect(view('project', b!).status).toBe('superseded');
    const gone = learn(MERGED, { scope: 'project', quote: [MERGED_QUOTE], replaces: a, alsoReplaces: [b!, c!] }, ctx(SUPER_ENV, turns));
    expect(gone.code).toBe(1);
    expect(gone.lines[0]).toMatch(/superseded/);
    expect(view('project', a!).status).toBe('active');
    expect(readStore(projectStoreRef(root, home)).rules.length).toBe(before + 1);
    expect(view('project', c!).status).toBe('active');
  });

  it('a held merge keeps every named rule in force until his keep, which supersedes them all', () => {
    const turns = [turn(A[1]!), turn(B[1]!), turn(C[1]!), turn(MERGED_QUOTE)];
    const [a, b, c] = three(SUPER_ENV, turns);
    // No session keys: his words are not found here, so the merge waits for his word (G1).
    const r = learn(MERGED, { scope: 'project', quote: [MERGED_QUOTE], replaces: a, alsoReplaces: [b!, c!] }, ctx({}, turns));
    expect(r.code).toBe(0);
    expect(r.status).toBe('proposed');
    expect(r.lines.join('\n')).toContain(`The rules it replaces (${a}, ${b}, ${c}) stay in force`);
    for (const id of [a!, b!, c!]) expect(view('project', id).status).toBe('active');
    const k = learnKeep(r.id!, ctx({}, turns));
    expect(k.code).toBe(0);
    for (const id of [a!, b!, c!]) expect(view('project', id).status).toBe('superseded');
  });
});

describe('applyVerdict on a merge (R1)', () => {
  const views = ['aaaaaaaaa1', 'bbbbbbbbb2', 'ccccccccc3'].map((id) => ({ id, scope: 'project', text: id, status: 'active' } as RuleView));
  const flags: LearnFlags = { scope: 'project', replaces: 'aaaaaaaaa1', alsoReplaces: ['bbbbbbbbb2', 'ccccccccc3'] };
  it('a sure same, replaces or refines naming ANY merged rule keeps the merge as given', () => {
    for (const kind of ['same', 'replaces', 'refines'] as const) {
      const s = applyVerdict(flags, { kind, id: 'bbbbbbbbb2', sure: true, why: '' }, views);
      expect('flags' in s && s.flags).toEqual(flags);
    }
  });
  it('new still refuses as unrelated; an unsure verdict still refuses', () => {
    const n = applyVerdict(flags, { kind: 'new', id: '', sure: true, why: '' }, views);
    expect('refuse' in n && n.refuse.lines[0]).toMatch(/unrelated/);
    const u = applyVerdict(flags, { kind: 'same', id: 'bbbbbbbbb2', sure: false, why: '' }, views);
    expect('refuse' in u).toBe(true);
  });
  it('a single --replaces is unchanged: same on another rule becomes --same', () => {
    const s = applyVerdict({ scope: 'project', replaces: 'aaaaaaaaa1' }, { kind: 'same', id: 'bbbbbbbbb2', sure: true, why: '' }, views);
    expect('flags' in s && s.flags.same).toBe('bbbbbbbbb2');
  });
});
