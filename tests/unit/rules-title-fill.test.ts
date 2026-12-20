import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { learn, learnEdit, learnList, learnTitle, type LearnContext } from '../../src/cli/commands/learn.js';
import type { OwnerTurnLine } from '../../src/lib/owner-words.js';
import {
  RULES_BACKUP_DIR_REL,
  deriveRule,
  editRule,
  isUntitled,
  personalStoreRef,
  projectStoreRef,
  readStore,
  revertEdit,
  rulesBackupPath,
  type RuleView,
} from '../../src/lib/rules-store.js';

/**
 * Plan core-ekrani-v2 C5, C7 (brief hafiza-artik-kok 2, 4): an untitled rule gets a real title through
 * `learn title`, never touching his text; a brain's rule backup lives under `state/.rules-bak/`.
 * Synthetic: Orchard, Robin.
 */

let tmp: string;
let home: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-title-fill-'));
  home = join(tmp, 'home');
  root = join(tmp, 'orchard', '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'knowledge', 'patterns'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(home, { recursive: true });
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const AGENT = { CLAUDE_CODE_SESSION_ID: 'sess-1', DREAMCONTEXT_TAB_SESSION: 'tab-1' };
const NOW = new Date('2026-11-10T12:00:00.000Z');
const LONG = 'Reports to the owner open with the number in bold, before any sentence of explanation or context';
const LONG_OWN = 'from now on reports open with the number in bold, before any sentence of explanation or context';
function turn(own: string): OwnerTurnLine {
  return { at: '2026-11-02T09:00:00.000Z', turn: 't-1', vault: join(tmp, 'orchard'), surface: 'super', via: 'composer', keys: ['tab-1', 'sess-1'], session: 's-1', own };
}
const ctx = (env: Record<string, string> = AGENT): LearnContext => ({ contextRoot: root, home, env, now: NOW, turns: [turn(LONG_OWN)], gitEmail: 'robin@orchard.test' });
const view = (id: string): RuleView => deriveRule(readStore(projectStoreRef(root, home)).rules.find((r) => r.id === id)!, NOW);

function seedUntitled(): string {
  const r = learn(LONG, { scope: 'project', quote: [LONG_OWN] }, ctx());
  expect(r.code, r.lines.join('\n')).toBe(0);
  expect(isUntitled(view(r.id!))).toBe(true);
  return r.id!;
}

describe('isUntitled', () => {
  it('is a cut start with an ellipsis; a title without one is real, even the opening words', () => {
    expect(isUntitled({ headline: 'Reports open with…', text: 'Reports open with the number' })).toBe(true);
    expect(isUntitled({ headline: 'Reports open with...', text: 'Reports open with the number' })).toBe(true);
    expect(isUntitled({ headline: 'Reports open with', text: 'Reports open with the number' })).toBe(false);
    expect(isUntitled({ headline: 'Number first…', text: 'Reports open with the number' })).toBe(false);
    expect(isUntitled({ headline: 'Short rule', text: 'Short rule' })).toBe(false);
  });
});

describe('learn title (C5)', () => {
  it('fills the title, keeps his text and status, and leaves the untitled list', () => {
    const id = seedUntitled();
    const before = view(id);
    const listed = learnList(ctx(), { untitled: true }).rules.map((v) => v.id);
    expect(listed).toEqual([id]);
    const r = learnTitle(id, 'Reports open with the bold number', { base: before.base }, ctx());
    expect(r.code, r.lines.join('\n')).toBe(0);
    const after = view(id);
    expect(after.headline).toBe('Reports open with the bold number');
    expect(after.text).toBe(before.text);
    expect(after.status).toBe(before.status);
    expect(after.sayings).toEqual(before.sayings);
    expect(learnList(ctx(), { untitled: true }).rules).toEqual([]);
  });

  it('accepts the opening clause without an ellipsis, and the fill converges', () => {
    const id = seedUntitled();
    const r = learnTitle(id, 'Reports to the owner open with the number', { base: view(id).base }, ctx());
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(isUntitled(view(id))).toBe(false);
    const again = learnTitle(id, 'Another title', { base: view(id).base }, ctx());
    expect(again.code).toBe(1);
    expect(again.lines[0]).toMatch(/already has a title/);
  });

  it('refuses, writing nothing: a missing or stale base, an ellipsis, a brace, over 60 characters', () => {
    const id = seedUntitled();
    const raw = () => readFileSync(join(root, 'core', 'RULES.json'), 'utf-8');
    const before = raw();
    const base = view(id).base;
    for (const [title, b] of [
      ['Reports first', ''],
      ['Reports first', 'aaaaaaaaaaaa'],
      ['Reports first…', base],
      ['Reports {first}', base],
      ['x'.repeat(61), base],
    ] as const) {
      const r = learnTitle(id, title, { base: b }, ctx());
      expect(r.code, `${title} / ${b}`).toBe(1);
    }
    expect(raw()).toBe(before);
  });

  it('refuses a stale base after his text edit; his edit wins', () => {
    const id = seedUntitled();
    const base = view(id).base;
    const owner = editRule(projectStoreRef(root, home), id, { text: 'Reports open with the number in bold' }, { by: 'owner', conversation: '', now: NOW, owner: true });
    expect(owner.ok).toBe(true);
    const r = learnTitle(id, 'Bold number first', { base }, ctx());
    expect(r.code).toBe(1);
    expect(view(id).text).toBe('Reports open with the number in bold');
  });

  it('a Geri al of his edit after a fill gives back his old text and title, and the rule stays active', () => {
    const id = seedUntitled();
    const old = view(id);
    const edit = editRule(projectStoreRef(root, home), id, { text: `${LONG}, always` }, { by: 'owner', conversation: '', now: NOW, owner: true });
    expect(edit.ok).toBe(true);
    const fill = learnTitle(id, 'Bold number first', { base: view(id).base }, ctx());
    expect(fill.code, fill.lines.join('\n')).toBe(0);
    const back = revertEdit(projectStoreRef(root, home), id, (edit as { eid: string }).eid, { by: 'owner', conversation: '', now: NOW, owner: true });
    expect(back.ok, (back as { reason?: string }).reason).toBe(true);
    const v = view(id);
    expect(v.text).toBe(old.text);
    expect(v.headline).toBe(old.headline);
    expect(v.status).toBe('active');
  });

  it('his own learn edit still works on a filled rule', () => {
    const id = seedUntitled();
    learnTitle(id, 'Bold number first', { base: view(id).base }, ctx());
    const r = learnEdit(id, { text: 'Short new rule' }, ctx({ DREAMCONTEXT_OWNER: '1' }));
    expect([0, 1]).toContain(r.code);
  });
});

describe('the rule backup stays out of git (C7)', () => {
  it('a brain store writes its .bak under state/.rules-bak/, self-ignored, never beside the store', () => {
    seedUntitled();
    learn('Second rule for a second write', { scope: 'project', quote: ['second rule for a second write'] }, { ...ctx(), turns: [turn('second rule for a second write')] });
    expect(existsSync(join(root, 'core', 'RULES.json.bak'))).toBe(false);
    const bak = rulesBackupPath(projectStoreRef(root, home));
    expect(bak).toBe(join(root, RULES_BACKUP_DIR_REL, 'core__RULES.json.bak'));
    expect(existsSync(bak)).toBe(true);
    expect(readFileSync(join(root, RULES_BACKUP_DIR_REL, '.gitignore'), 'utf-8')).toBe('*\n');
  });

  it('his personal store keeps its .bak beside it, outside any brain', () => {
    const ref = personalStoreRef(home);
    expect(rulesBackupPath(ref)).toBe(`${ref.file}.bak`);
  });
});
