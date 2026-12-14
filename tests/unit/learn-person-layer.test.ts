import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';

vi.mock('../../src/lib/memory-index.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/memory-index.js')>()),
  bumpMemoryIndexKey: vi.fn(),
}));

import {
  learn, learnEdit, learnKeep, learnList, learnMove, learnStats, learnUndo, type LearnContext, type LearnFlags,
} from '../../src/cli/commands/learn.js';
import type { OwnerTurnLine } from '../../src/lib/owner-words.js';
import {
  deriveRule, ensureMeFile, eventsOf, personStoreRef, personalStoreRef, projectStoreRef, readStore, undoMove, visibleStores,
} from '../../src/lib/rules-store.js';
import { preferencesBlock, rulesInForce } from '../../src/lib/rules-delivery.js';
import { readRuleRecords } from '../../src/lib/memory-rules-channel.js';
import { bumpMemoryIndexKey } from '../../src/lib/memory-index.js';
import { handleLearnedGet, handleLearnedUndo } from '../../src/server/routes/learned.js';
import { OWNER_PAGE_HEADERS } from '../helpers/owner-page.js';

/**
 * The person layer and its gate (plan kural-yeri AC3, AC5 store/admin half, C12 card undo, decision 15 tags).
 * Fictional vault Orchard; Ayla (owner, this machine's me.json) and Kerem (teammate).
 */

let tmp: string;
let home: string;
let project: string;
let root: string;
let realHome: string | undefined;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-person-layer-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'people'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({
    version: 1,
    people: {
      'ayla-test': { name: 'Ayla Test', emails: ['ayla@orchard.test'], role: 'owner' },
      'kerem-test': { name: 'Kerem Test', emails: ['kerem@orchard.test'] },
    },
  }));
  ensureMeFile(home, 'ayla@orchard.test');
  process.env.DREAMCONTEXT_PERSON = 'ayla-test';
  realHome = process.env.HOME;
  process.env.HOME = home;
  vi.mocked(bumpMemoryIndexKey).mockClear();
});
afterEach(() => {
  delete process.env.DREAMCONTEXT_PERSON;
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(tmp, { recursive: true, force: true });
});

const NOW = new Date('2026-12-10T12:00:00.000Z');
const SUPER_ENV = { CLAUDE_CODE_SESSION_ID: 'sess-super-1', DREAMCONTEXT_TAB_SESSION: 'tab-super' };
const SUPER_KEYS = ['tab-super', 'sess-super-1'];
let seq = 0;
function turn(own: string): OwnerTurnLine {
  seq += 1;
  return { at: '2026-12-09T09:00:00.000Z', turn: `turn-${seq}`, vault: project, surface: 'super', via: 'composer', keys: SUPER_KEYS, session: 'sess-super-1', own };
}
function ctx(env: Record<string, string>, turns: OwnerTurnLine[]): LearnContext {
  return { contextRoot: root, home, env, now: NOW, turns, gitEmail: 'ayla@orchard.test' };
}
const SHORT = 'answer me in three short bullets, no tables';
/** An agent writing her words typed in this chat. */
function said(text: string, flags: LearnFlags) {
  return learn(text, { quote: [SHORT], requirePaths: true, ...flags }, ctx(SUPER_ENV, [turn(`Please ${SHORT}.`)]));
}
const personFile = (): string => join(root, 'people', 'ayla-test', 'rules.json');

describe('learn --scope person (AC3)', () => {
  it('writes people/<slug>/rules.json with the person field and the event paths', () => {
    const r = said('Answer in three short bullets', { scope: 'person', paths: ['communication/owner'] });
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.lines[0]).toMatch(/^LEARNED [a-z2-7]{10} active person$/);
    const raw = JSON.parse(readFileSync(personFile(), 'utf-8')) as { rules: Array<{ scope: string; person: string; events: Array<{ paths?: string[]; at_tag?: string }> }> };
    expect(raw.rules[0]).toMatchObject({ scope: 'person', person: 'ayla-test' });
    expect(raw.rules[0]!.events[0]!.paths).toEqual(['communication/owner']);
    // A derived at_tag rides for older CLIs.
    expect(raw.rules[0]!.events[0]!.at_tag).toBe('ask');
    expect(existsSync(join(root, 'people', 'ayla-test', 'rules.md'))).toBe(true);
    expect(vi.mocked(bumpMemoryIndexKey)).toHaveBeenCalled();
  });

  it('a new rule without --paths or --always is refused with the tree; an unknown path likewise', () => {
    const none = said('Answer in three short bullets', { scope: 'project' });
    expect(none.code).toBe(1);
    expect(none.lines.join('\n')).toMatch(/--paths/);
    expect(none.lines.join('\n')).toMatch(/engineering/);
    const bad = said('Answer in three short bullets', { scope: 'project', paths: ['design/holograms'] });
    expect(bad.code).toBe(1);
    expect(bad.lines[0]).toMatch(/unknown event path "design\/holograms"/);
    expect(bad.lines.join('\n')).toMatch(/presentation/);
    expect(existsSync(join(root, 'core', 'RULES.json'))).toBe(false);
  });

  it('--always is refused from an agent whose words are not his typed here; his own shell may', () => {
    const agent = learn('Never send a table', { scope: 'project', always: true, quote: ['never send a table'], requirePaths: true }, ctx(SUPER_ENV, []));
    expect(agent.code).toBe(1);
    expect(agent.lines[0]).toMatch(/--always is only for his own always\/never rule/);
    const shell = learn('Never send a table', { scope: 'project', always: true, quote: ['never send a table'], requirePaths: true }, ctx({}, []));
    expect(shell.code, shell.lines.join('\n')).toBe(0);
    const rec = readStore(projectStoreRef(root, home)).rules[0]!;
    expect(eventsOf(rec)[0]).toMatchObject({ always: true, at_tag: 'always' });
  });

  it('person-global (alias me) still stores scope "me" in ~/.dreamcontext/me/rules.json', () => {
    const r = said('Answer in three short bullets', { scope: 'person-global', paths: ['communication/owner'] });
    expect(r.code, r.lines.join('\n')).toBe(0);
    const raw = JSON.parse(readFileSync(personalStoreRef(home).file, 'utf-8')) as { rules: Array<{ scope: string }> };
    expect(raw.rules.map((x) => x.scope)).toEqual(['me']);
  });

  it('no --scope: placement puts communication/ in the person layer and engineering/ in project (decision 6)', () => {
    const p = said('Answer in three short bullets', { paths: ['communication/owner'] });
    expect(p.code, p.lines.join('\n')).toBe(0);
    expect(p.scope).toBe('person');
    const q = learn('Run the linter before a push', { quote: ['run the linter before a push'], paths: ['engineering/code'], requirePaths: true }, ctx(SUPER_ENV, [turn('Please run the linter before a push.')]));
    expect(q.scope).toBe('project');
  });

  it('person with no gate slug: person-global when me.json exists, else refused naming whoami --set', () => {
    process.env.DREAMCONTEXT_PERSON = 'kerem-test';
    const fell = said('Answer in three short bullets', { scope: 'person', paths: ['communication/owner'] });
    expect(fell.code, fell.lines.join('\n')).toBe(0);
    expect(fell.scope).toBe('me');
    expect(existsSync(personFile())).toBe(false);
    rmSync(join(home, '.dreamcontext', 'me'), { recursive: true });
    const refused = said('Answer in three short bullets differently', { scope: 'person', paths: ['communication/owner'], new: true });
    expect(refused.code).toBe(1);
    expect(refused.lines[0]).toMatch(/dreamcontext people whoami --set/);
  });
});

describe('a teammate on the same brain gets nothing of her person layer (AC5, store and admin half)', () => {
  function seedAyla(): string {
    const r = said('Answer in three short bullets', { scope: 'person', paths: ['communication/owner'] });
    expect(r.code, r.lines.join('\n')).toBe(0);
    return r.id!;
  }

  it('learn list, learn stats, rulesInForce, the index and the card carry nothing of hers', async () => {
    const id = seedAyla();
    const before = readFileSync(personFile(), 'utf-8');
    process.env.DREAMCONTEXT_PERSON = 'kerem-test';
    expect(learnList(ctx(SUPER_ENV, [])).lines.join('\n')).not.toContain(id);
    expect(learnList(ctx(SUPER_ENV, [])).rules.map((v) => v.id)).not.toContain(id);
    expect(visibleStores(root, home).refs().some((r) => r.scope === 'person')).toBe(false);
    expect(rulesInForce(root, { home, now: NOW }).active.map((v) => v.id)).not.toContain(id);
    expect(readRuleRecords(root, null, home).map((r) => r.id)).not.toContain(id);
    expect(learnStats(ctx(SUPER_ENV, [])).weeks.every((w) => w.rules === 0)).toBe(true);
    const out = res();
    await handleLearnedGet(req({}), out, { id }, root);
    expect(out.status).toBe(404);
    // No write lands in her store: a move into "person" and an undo by id are refused here.
    expect(learnMove(id, 'person:ayla-test', ctx(SUPER_ENV, [])).code).toBe(1);
    expect(learnUndo(id, ctx(SUPER_ENV, [])).code).toBe(1);
    expect(readFileSync(personFile(), 'utf-8')).toBe(before);
  });

  it('her own machine lists it', () => {
    const id = seedAyla();
    expect(learnList(ctx(SUPER_ENV, [])).lines.join('\n')).toContain(id);
    expect(readRuleRecords(root, 'ayla-test', home).find((r) => r.id === id)).toMatchObject({ scope: 'person:ayla-test', type: 'rule', eventLoaded: true });
  });

  it('a record in her store naming another person is skipped and listed, never delivered', () => {
    const id = seedAyla();
    const raw = JSON.parse(readFileSync(personFile(), 'utf-8')) as { version: number; rules: Array<Record<string, unknown>> };
    raw.rules.push({ ...raw.rules[0], id: 'kkkkkkkkkk', person: 'kerem-test' });
    writeFileSync(personFile(), JSON.stringify(raw));
    const store = readStore(personStoreRef(root, 'ayla-test', home));
    expect(store.rules.map((r) => r.id)).toEqual([id]);
    expect(store.invalid_ids).toEqual(['kkkkkkkkkk']);
    expect(learnList(ctx(SUPER_ENV, [])).lines.join('\n')).toMatch(/skipped \(names another person\): kkkkkkkkkk/);
  });
});

describe('moves and their undo (C12)', () => {
  function seedProject(): string {
    const r = learn('Run the linter before a push', { scope: 'project', quote: ['run the linter before a push'], paths: ['engineering/code'], requirePaths: true }, ctx(SUPER_ENV, [turn('Please run the linter before a push.')]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    return r.id!;
  }
  /** What an older CLI delivers from a store: active records that were never moved away. */
  function oldCliActive(file: string): string[] {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { rules: Parameters<typeof deriveRule>[0][] };
    return raw.rules.map((r) => deriveRule(r, NOW)).filter((v) => v.status === 'active' && !v.moved_to).map((v) => v.id);
  }

  it('learn move writes moved_from on the target side and moved_to on the source', () => {
    const id = seedProject();
    const m = learnMove(id, 'person', ctx(SUPER_ENV, []));
    expect(m.code, m.lines.join('\n')).toBe(0);
    const src = deriveRule(readStore(projectStoreRef(root, home)).rules.find((r) => r.id === id)!, NOW);
    expect(src.moved_to).toBe('person');
    const dst = deriveRule(readStore(personStoreRef(root, 'ayla-test', home)).rules.find((r) => r.id === id)!, NOW);
    expect(dst).toMatchObject({ status: 'active', moved_from: 'project', person: 'ayla-test' });
    expect(learnMove(id, 'person:kerem-test', ctx(SUPER_ENV, [])).code).toBe(1);
  });

  it('the card\'s Undo of a move returns the rule to its old layer, active for this CLI and an old one', async () => {
    const id = seedProject();
    expect(learnMove(id, 'person', ctx(SUPER_ENV, [])).code).toBe(0);
    const out = res();
    await handleLearnedUndo(req(OWNER_PAGE_HEADERS), out, { id }, root);
    expect(out.status, JSON.stringify(out.json)).toBe(200);
    const back = (out.json.card as { id: string; scope: string; status: string });
    expect(back).toMatchObject({ scope: 'project', status: 'active' });
    expect(back.id).not.toBe(id);
    const active = oldCliActive(projectStoreRef(root, home).file);
    expect(active).toEqual([back.id]);
    expect(oldCliActive(personStoreRef(root, 'ayla-test', home).file)).toEqual([]);
    const fresh = deriveRule(readStore(projectStoreRef(root, home)).rules.find((r) => r.id === back.id)!, NOW);
    expect(fresh.links).toContainEqual({ kind: 'same', id });
    expect(fresh.paths).toEqual(['engineering/code']);
    // The card still names the old id: it reads the rule in force, never "not found".
    const again = res();
    await handleLearnedGet(req({}), again, { id }, root);
    expect(again.status, JSON.stringify(again.json)).toBe(200);
    expect(again.json.card).toMatchObject({ id: back.id, scope: 'project', status: 'active' });
    // A second Undo (the card now posts to the fresh id) switches the rule off where it is: it never
    // moves it to the layer he just took it out of.
    const second = res();
    await handleLearnedUndo(req(OWNER_PAGE_HEADERS), second, { id: back.id }, root);
    expect(second.status, JSON.stringify(second.json)).toBe(200);
    expect(second.json.card).toMatchObject({ id: back.id, scope: 'project', status: 'undone' });
    expect(oldCliActive(personStoreRef(root, 'ayla-test', home).file)).toEqual([]);
    expect(oldCliActive(projectStoreRef(root, home).file)).toEqual([]);
  });

  it('learn undo of the fresh record a move-undo wrote switches it off, never moves it again', () => {
    const id = seedProject();
    expect(learnMove(id, 'person', ctx(SUPER_ENV, [])).code).toBe(0);
    const u = learnUndo(id, ctx(SUPER_ENV, []));
    expect(u.code, u.lines.join('\n')).toBe(0);
    const again = learnUndo(u.id!, ctx(SUPER_ENV, []));
    expect(again.code, again.lines.join('\n')).toBe(0);
    expect(again.lines[0]).not.toMatch(/^MOVED-BACK /);
    expect(deriveRule(readStore(projectStoreRef(root, home)).rules.find((r) => r.id === u.id)!, NOW).status).toBe('undone');
    expect(oldCliActive(personStoreRef(root, 'ayla-test', home).file)).toEqual([]);
  });

  it('learn undo of a move does the same from the CLI', () => {
    const id = seedProject();
    expect(learnMove(id, 'person', ctx(SUPER_ENV, [])).code).toBe(0);
    const u = learnUndo(id, ctx(SUPER_ENV, []));
    expect(u.code, u.lines.join('\n')).toBe(0);
    expect(u.lines[0]).toMatch(/^MOVED-BACK /);
    expect(oldCliActive(projectStoreRef(root, home).file)).toEqual([u.id]);
  });

  it('a tag written after the move never blocks its undo; the fresh record copies no earlier move', () => {
    const id = seedProject();
    expect(learnMove(id, 'person', ctx(SUPER_ENV, []), { run: 'run-1' }).code).toBe(0);
    const t = learnEdit(id, { paths: ['engineering/code', 'engineering/test'], by: 'sleep', run: 'run-2' }, ctx(SUPER_ENV, []));
    expect(t.code, t.lines.join('\n')).toBe(0);
    const moved = readStore(personStoreRef(root, 'ayla-test', home)).rules.find((r) => r.id === id)!;
    expect(eventsOf(moved).at(-1)).toMatchObject({ run: 'run-2' });
    expect(eventsOf(moved).at(-1)!.moved_from).toBeUndefined();
    const u = learnUndo(id, ctx(SUPER_ENV, []));
    expect(u.code, u.lines.join('\n')).toBe(0);
    expect(u.lines[0]).toMatch(/^MOVED-BACK /);
    const fresh = readStore(projectStoreRef(root, home)).rules.find((r) => r.id === u.id)!;
    expect(fresh.id).not.toBe(id);
    // The run-1 move stays with the record it moved: only the fresh record's own move (no run) is a move,
    // so `memory undo run-1` never re-moves the copy; run-2's tag keeps its run, so `memory undo run-2` reverts it.
    expect(eventsOf(fresh).filter((e) => e.moved_from !== undefined)).toEqual([expect.objectContaining({ moved_from: 'person:ayla-test' })]);
    expect(eventsOf(fresh).filter((e) => e.moved_from !== undefined)[0]!.run).toBeUndefined();
    expect(eventsOf(fresh).some((e) => e.run === 'run-2' && e.paths !== undefined)).toBe(true);
    expect(deriveRule(fresh, NOW).paths).toEqual(['engineering/code', 'engineering/test']);
  });

  it('a second undo of the same move changes nothing', () => {
    const id = seedProject();
    expect(learnMove(id, 'person', ctx(SUPER_ENV, [])).code).toBe(0);
    expect(learnUndo(id, ctx(SUPER_ENV, [])).code).toBe(0);
    const files = [projectStoreRef(root, home).file, personStoreRef(root, 'ayla-test', home).file];
    const before = files.map((f) => readFileSync(f, 'utf-8'));
    // By id: both copies are moved away now, nothing to undo.
    expect(learnUndo(id, ctx(SUPER_ENV, [])).code).toBe(1);
    // The helper on the moved copy itself: a refusal, no write.
    const ref = personStoreRef(root, 'ayla-test', home);
    const copy = readStore(ref).rules.find((r) => r.id === id)!;
    const again = undoMove(root, ref, copy, { by: 'agent', conversation: 'sess-super-1', now: NOW }, home);
    expect(again).toMatchObject({ ok: false });
    expect(files.map((f) => readFileSync(f, 'utf-8'))).toEqual(before);
  });

  it('undo by run picks that run\'s move, and a run that moved nothing is no move', () => {
    const id = seedProject();
    expect(learnMove(id, 'person', ctx(SUPER_ENV, []), { run: 'run-1' }).code).toBe(0);
    const ref = personStoreRef(root, 'ayla-test', home);
    const rec = readStore(ref).rules.find((r) => r.id === id)!;
    const actor = { by: 'agent' as const, conversation: 'sess-super-1', now: NOW };
    expect(undoMove(root, ref, rec, actor, home, { run: 'run-9' })).toBeNull();
    const back = undoMove(root, ref, rec, actor, home, { run: 'run-1' });
    expect(back).toMatchObject({ ok: true });
    expect(oldCliActive(projectStoreRef(root, home).file)).toHaveLength(1);
  });

  it('a change of the rule\'s words after the move is not the move\'s undo', () => {
    const id = seedProject();
    expect(learnMove(id, 'person', ctx(SUPER_ENV, [])).code).toBe(0);
    const ref = personStoreRef(root, 'ayla-test', home);
    const rec = readStore(ref).rules.find((r) => r.id === id)!;
    const { moved_from: _from, ...move } = eventsOf(rec).at(-1)!;
    void _from;
    rec.events.push({ ...move, eid: 'e-later', at: '2026-12-10T12:30:00.000Z', text: 'Run the linter and the tests before a push' });
    expect(undoMove(root, ref, rec, { by: 'agent', conversation: 'sess-super-1', now: NOW }, home)).toBeNull();
  });
});

describe('a proposed write never takes an active rule out of force (C11)', () => {
  /** An active project rule an agent learned (not his words), so a newer rule would win over it. */
  function seedAgentRule(): string {
    const r = learn('Run the linter before a push', { scope: 'project', quote: ['run the linter before a push'], paths: ['engineering/code'], requirePaths: true }, ctx(SUPER_ENV, [turn('Please run the linter before a push.')]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    const file = projectStoreRef(root, home).file;
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { rules: Array<{ id: string; created: { by: string; person: string } }> };
    for (const x of raw.rules) if (x.id === r.id) x.created = { ...x.created, by: 'agent', person: '' };
    writeFileSync(file, JSON.stringify(raw));
    return r.id!;
  }
  const projectView = (id: string) => deriveRule(readStore(projectStoreRef(root, home)).rules.find((r) => r.id === id)!, NOW);

  it('an agent\'s unverified quote with --contradicts <active rule>: the old rule stays active, the clash is a contradicts link', () => {
    const old = seedAgentRule();
    const r = learn('Skip the linter on hotfix pushes', {
      scope: 'project', quote: ['skip the linter on hotfix pushes'], paths: ['engineering/code'], contradicts: [old], new: true, requirePaths: true,
    }, ctx(SUPER_ENV, []));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.status).toBe('proposed');
    expect(projectView(old).status).toBe('active');
    const fresh = projectView(r.id!);
    expect(fresh.links).toEqual([{ kind: 'contradicts', id: old }]);
    expect(fresh.pending_supersedes).toEqual([old]);
    expect(r.lines.join('\n')).toMatch(new RegExp(`It contradicts ${old}, which stays in force until his card keeps this one`));
    // His keep puts it in force: only then does the old rule leave force.
    const k = learnKeep(r.id!, ctx({}, []));
    expect(k.code, k.lines.join('\n')).toBe(0);
    expect(projectView(r.id!).status).toBe('active');
    expect(projectView(old)).toMatchObject({ status: 'superseded', superseded_by: r.id });
  });

  it('the same write in his verified words supersedes it at once', () => {
    const old = seedAgentRule();
    const r = learn('Skip the linter on hotfix pushes', {
      scope: 'project', quote: ['skip the linter on hotfix pushes'], paths: ['engineering/code'], contradicts: [old], new: true, requirePaths: true,
    }, ctx(SUPER_ENV, [turn('Please skip the linter on hotfix pushes.')]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.status).toBe('active');
    expect(projectView(old)).toMatchObject({ status: 'superseded', superseded_by: r.id });
    expect(projectView(r.id!).links).toEqual([{ kind: 'supersedes', id: old }]);
  });
});

describe('one severity for delivery and the index (decision 8)', () => {
  it('a tagged rule whose words say never and that no event gave a severity is critical in both', () => {
    const r = learn('Never push without the linter', { scope: 'project', quote: ['never push without running the linter'], paths: ['engineering/code'], requirePaths: true }, ctx(SUPER_ENV, [turn('Please never push without running the linter.')]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    const plain = learn('Name branches after the task', { scope: 'project', quote: ['name branches after the task'], paths: ['engineering/code'], requirePaths: true }, ctx(SUPER_ENV, [turn('Please name branches after the task.')]));
    expect(plain.code, plain.lines.join('\n')).toBe(0);
    const rec = readStore(projectStoreRef(root, home)).rules.find((x) => x.id === r.id)!;
    expect(eventsOf(rec).every((e) => e.severity === undefined)).toBe(true);
    const view = rulesInForce(root, { home, now: NOW }).active.find((v) => v.id === r.id)!;
    expect(view.severity).toBe('critical');
    const indexed = readRuleRecords(root, 'ayla-test', home);
    expect(indexed.find((x) => x.id === r.id)!.severity).toBe(view.severity);
    expect(indexed.find((x) => x.id === plain.id)!.severity).toBe('high');
    // Weeks later (no longer hot): both keep their one line at session start (an event may never fire
    // in a session); per turn only the critical one rides by position.
    const later = new Date('2027-03-01T09:00:00.000Z');
    const block = preferencesBlock(root, { home, now: later }) ?? '';
    expect(block).toContain(r.id!);
    expect(block).toContain(`- Name branches after the task [${plain.id}, this project]`);
  });
});

describe('a teammate\'s words are never the owner\'s (decision 8, task name)', () => {
  /** A project rule an agent wrote on Kerem's words (he is on the roster, not the owner). */
  function seedTeammateNever(): string {
    const id = 'kkkkkkkkkk';
    writeFileSync(join(root, 'core', 'RULES.json'), JSON.stringify({ version: 1, rules: [{
      id, scope: 'project',
      created: { at: '2026-12-01T00:00:00.000Z', by: 'agent', person: 'kerem-test' },
      events: [
        { eid: 'kkkkkkkkkk01', at: '2026-12-01T00:00:00.000Z', op: 'create', by: 'agent', conversation: '', status: 'active',
          headline: 'Never use tables in replies', text: 'Never use tables in replies',
          quotes: [{ text: 'never use tables', turn: '', via: 'chat', occasion: '' }] },
        { eid: 'kkkkkkkkkk02', at: '2026-12-01T00:00:01.000Z', op: 'edit', by: 'sleep', conversation: '', paths: ['writing/docs'] },
      ],
    }] }));
    return id;
  }

  it('his never-rule derives high, not critical, in delivery and the index; session start carries it as one line; --always is refused', () => {
    const id = seedTeammateNever();
    const view = rulesInForce(root, { home, now: NOW }).active.find((v) => v.id === id)!;
    expect(view.severity).toBe('high');
    expect(readRuleRecords(root, 'ayla-test', home).find((x) => x.id === id)!.severity).toBe('high');
    const block = preferencesBlock(root, { home, now: new Date('2027-03-01T09:00:00.000Z') }) ?? '';
    expect(block).toMatch(new RegExp(`^- Never use tables in replies \\[${id}, this project\\]$`, "m"));
    expect(learnEdit(id, { always: true }, ctx(SUPER_ENV, [])).code).toBe(1);
  });

  it('with no owner named on the roster, only a rule he wrote himself counts as his', () => {
    writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({ version: 1, people: {
      'ayla-test': { name: 'Ayla Test', emails: ['ayla@orchard.test'] },
      'kerem-test': { name: 'Kerem Test', emails: ['kerem@orchard.test'] },
    } }));
    const id = seedTeammateNever();
    expect(rulesInForce(root, { home, now: NOW }).active.find((v) => v.id === id)!.severity).toBe('high');
  });

  it('with no owner named, this machine\'s own person\'s agent-written never-rule stays critical: at session start, --always accepted', () => {
    writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({ version: 1, people: {
      'ayla-test': { name: 'Ayla Test', emails: ['ayla@orchard.test'] },
      'kerem-test': { name: 'Kerem Test', emails: ['kerem@orchard.test'] },
    } }));
    const r = learn('Never push without the linter', { scope: 'project', quote: ['never push without running the linter'], paths: ['engineering/code'], requirePaths: true }, ctx(SUPER_ENV, [turn('Please never push without running the linter.')]));
    expect(r.code, r.lines.join('\n')).toBe(0);
    const rec = readStore(projectStoreRef(root, home)).rules.find((x) => x.id === r.id)!;
    expect(rec.created).toMatchObject({ by: 'agent', person: 'ayla-test' });
    expect(rulesInForce(root, { home, now: NOW }).active.find((v) => v.id === r.id)!.severity).toBe('critical');
    expect(readRuleRecords(root, 'ayla-test', home).find((x) => x.id === r.id)!.severity).toBe('critical');
    const block = preferencesBlock(root, { home, now: new Date('2027-03-01T09:00:00.000Z') }) ?? '';
    expect(block).toContain(r.id!);
    const always = learnEdit(r.id!, { always: true, by: 'sleep', run: 'run-x' }, ctx(SUPER_ENV, []));
    expect(always.code, always.lines.join('\n')).toBe(0);
  });
});

describe('tag-only edits (decision 15)', () => {
  it('sleep tags a rule with paths and its run, no quote needed; an unknown path is refused', () => {
    const r = learn('Run the linter before a push', { scope: 'project', quote: ['run the linter before a push'] }, ctx(SUPER_ENV, [turn('Please run the linter before a push.')]));
    expect(r.code).toBe(0);
    const t = learnEdit(r.id!, { paths: ['engineering/code', 'engineering/test'], by: 'sleep', run: 'run-1' }, ctx(SUPER_ENV, []));
    expect(t.code, t.lines.join('\n')).toBe(0);
    expect(t.lines[0]).toMatch(/^TAGGED /);
    const ev = eventsOf(readStore(projectStoreRef(root, home)).rules[0]!).at(-1)!;
    expect(ev).toMatchObject({ op: 'edit', paths: ['engineering/code', 'engineering/test'], run: 'run-1' });
    expect(learnEdit(r.id!, { paths: ['nowhere/at-all'] }, ctx(SUPER_ENV, [])).code).toBe(1);
    // The same tags again: nothing written.
    expect(learnEdit(r.id!, { paths: ['engineering/code', 'engineering/test'] }, ctx(SUPER_ENV, [])).lines[0]).toMatch(/unchanged/);
  });

  it('an agent never sets always on a rule whose words say no always/never', () => {
    const r = learn('Run the linter before a push', { scope: 'project', quote: ['run the linter before a push'] }, ctx(SUPER_ENV, [turn('Please run the linter before a push.')]));
    expect(learnEdit(r.id!, { always: true }, ctx(SUPER_ENV, [])).code).toBe(1);
  });
});

// ─── tiny HTTP doubles ──────────────────────────────────────────────────────

function req(headers: Record<string, string>): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end('{}'); });
  return r;
}
function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { setHeader: () => void }).setHeader = () => {};
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}
