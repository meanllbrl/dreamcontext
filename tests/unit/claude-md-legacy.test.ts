/**
 * The old marked `<!-- dreamcontext:start -->` block older versions wrote into CLAUDE.md.
 *
 * Contract (plan baslangic-baglami C5): beside the current fence it is removed; alone it is
 * replaced in place by the current fenced block; ambiguous markers leave it alone; the owner's
 * text around it stays byte-equal; a backup with the original mode comes first and no backup
 * means no write; temp file + rename, a failed rename leaves the file as it was; the second run
 * is a no-op; AGENTS.md and a symlinked CLAUDE.md are never touched.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { memoryTemplatePath } from '../../src/lib/memory-local-half.js';
import { tmpdir } from 'node:os';
import {
  installInstructions, refreshManagedInstructionsBlock,
} from '../../src/cli/commands/install-claude-md.js';
import {
  LEGACY_END, LEGACY_START, legacyWriteHooks, planLegacyMigration,
} from '../../src/lib/claude-md-legacy.js';

const START = '<!-- dreamcontext:claude:start -->';
const END = '<!-- dreamcontext:claude:end -->';
// The fixture project has no V2 mark: its block is written from V1's template (plan hafiza-v2-ayar,
// 8a99127b4's bytes in assets/memory-v1/templates); the V2 block is pinned in the memory-v2 tests.
const TEMPLATE = readFileSync(memoryTemplatePath('CLAUDE.md', 1), 'utf-8');
const CURRENT = `${START}\n${TEMPLATE.trim()}\n${END}`;

const OWNER_HEAD = '# Owner rules\n\nKeep me exactly, ünlü harfler dahil.   \n\n';
const OWNER_TAIL = '\n\n## Owner tail\nstill mine\n';
const OLD = `${LEGACY_START}\n<system_instructions>\nold dreamcontext text\n</system_instructions>\n${LEGACY_END}`;

let root: string;
const claudeMd = (): string => join(root, 'CLAUDE.md');
const backups = (): string[] => readdirSync(root).filter((f) => f.startsWith('CLAUDE.md.bak-'));
const temps = (): string[] => readdirSync(root).filter((f) => f.includes('.dctmp-'));

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-claude-md-legacy-')));
});
afterEach(() => {
  delete legacyWriteHooks.beforeBackup;
  delete legacyWriteHooks.beforeRename;
  rmSync(root, { recursive: true, force: true });
});

describe('planLegacyMigration (pure)', () => {
  it('no old block: nothing to do', () => {
    expect(planLegacyMigration(OWNER_HEAD + CURRENT, START, END, CURRENT)).toEqual({ kind: 'none' });
  });
  it('the AGENTS.md start marker (suffixed) never matches', () => {
    const agents = '<!-- dreamcontext:start (managed by `dreamcontext install --tool codex`; edits inside are replaced) -->\nx\n<!-- dreamcontext:end -->';
    expect(planLegacyMigration(agents, START, END, CURRENT)).toEqual({ kind: 'none' });
  });
  it('a start with no end is ambiguous', () => {
    expect(planLegacyMigration(`${OWNER_HEAD}${LEGACY_START}\nx\n`, START, END, CURRENT).kind).toBe('ambiguous');
  });
  it('two old blocks are ambiguous', () => {
    expect(planLegacyMigration(`${OLD}\n\n${OLD}\n`, START, END, CURRENT).kind).toBe('ambiguous');
  });
  it('an old block inside the current fence is left to the fence refresh', () => {
    const inside = `${START}\nbody\n${OLD}\n${END}\n`;
    expect(planLegacyMigration(inside, START, END, CURRENT)).toEqual({ kind: 'none' });
  });
  it('CRLF: the line breaks after a removed block go, the owner bytes stay', () => {
    const text = `own\r\n\r\n${OLD}\r\n\r\n${CURRENT}\r\n`;
    const plan = planLegacyMigration(text, START, END, CURRENT);
    expect(plan).toEqual({ kind: 'change', next: `own\r\n\r\n${CURRENT}\r\n`, legacy: 'removed' });
  });
});

describe('refreshManagedInstructionsBlock with the old block', () => {
  it('both blocks: the old one goes, owner text byte-equal, backup with the same mode, second run no-op', () => {
    const before = OWNER_HEAD + OLD + '\n\n' + CURRENT + OWNER_TAIL;
    writeFileSync(claudeMd(), before, 'utf-8');
    chmodSync(claudeMd(), 0o640);

    const r = refreshManagedInstructionsBlock(root);
    expect(r.action).toBe('refreshed');
    expect(r.legacy).toBe('removed');
    const after = readFileSync(claudeMd(), 'utf-8');
    expect(after).toBe(OWNER_HEAD + CURRENT + OWNER_TAIL);
    expect(after.includes(LEGACY_START)).toBe(false);
    expect(statSync(claudeMd()).mode & 0o777).toBe(0o640);

    expect(backups()).toHaveLength(1);
    expect(r.backup).toBe(join(root, backups()[0]!));
    expect(readFileSync(r.backup!, 'utf-8')).toBe(before);
    expect(statSync(r.backup!).mode & 0o777).toBe(0o640);
    expect(temps()).toEqual([]);

    const again = refreshManagedInstructionsBlock(root);
    expect(again.action).toBe('unchanged');
    expect(again.backup).toBeUndefined();
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(after);
    expect(backups()).toHaveLength(1);
  });

  it('only the old block: replaced in place by the current block, owner text byte-equal', () => {
    writeFileSync(claudeMd(), OWNER_HEAD + OLD + OWNER_TAIL, 'utf-8');
    const r = refreshManagedInstructionsBlock(root);
    expect(r.action).toBe('migrated');
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(OWNER_HEAD + CURRENT + OWNER_TAIL);
    expect(backups()).toHaveLength(1);
    expect(refreshManagedInstructionsBlock(root).action).toBe('unchanged');
  });

  it('a file that is only the old block ends with the current block', () => {
    writeFileSync(claudeMd(), OLD + '\n', 'utf-8');
    expect(refreshManagedInstructionsBlock(root).action).toBe('migrated');
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(CURRENT + '\n');
  });

  it('only the current block: today\'s behaviour, no backup', () => {
    writeFileSync(claudeMd(), OWNER_HEAD + CURRENT + OWNER_TAIL, 'utf-8');
    expect(refreshManagedInstructionsBlock(root).action).toBe('unchanged');
    expect(backups()).toEqual([]);
  });

  it('ambiguous markers: the old text stays, a warning says why, the fence still refreshes', () => {
    const stale = `${START}\nstale\n${END}`;
    const before = `${OWNER_HEAD}${LEGACY_START}\nno end here\n\n${stale}${OWNER_TAIL}`;
    writeFileSync(claudeMd(), before, 'utf-8');
    const r = refreshManagedInstructionsBlock(root);
    expect(r.action).toBe('refreshed');
    expect(r.warning).toMatch(/no end marker/);
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(`${OWNER_HEAD}${LEGACY_START}\nno end here\n\n${CURRENT}${OWNER_TAIL}`);
    expect(backups()).toEqual([]);
  });

  it('two old blocks and no fence: nothing written', () => {
    const before = `${OLD}\n\n${OLD}\n`;
    writeFileSync(claudeMd(), before, 'utf-8');
    const r = refreshManagedInstructionsBlock(root);
    expect(r.action).toBe('absent');
    expect(r.warning).toMatch(/more than one/);
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(before);
  });

  it('a symlinked CLAUDE.md is refused and its target untouched', () => {
    const real = join(root, 'real.md');
    writeFileSync(real, OLD + '\n', 'utf-8');
    symlinkSync(real, claudeMd());
    expect(refreshManagedInstructionsBlock(root).action).toBe('not-a-file');
    expect(readFileSync(real, 'utf-8')).toBe(OLD + '\n');
  });

  it('AGENTS.md is never touched', () => {
    const agents = join(root, 'AGENTS.md');
    writeFileSync(agents, OLD + '\n', 'utf-8');
    writeFileSync(claudeMd(), OLD + '\n', 'utf-8');
    refreshManagedInstructionsBlock(root);
    expect(readFileSync(agents, 'utf-8')).toBe(OLD + '\n');
  });

  it('a failed backup writes nothing', () => {
    const before = OWNER_HEAD + OLD + OWNER_TAIL;
    writeFileSync(claudeMd(), before, 'utf-8');
    legacyWriteHooks.beforeBackup = () => { throw new Error('disk full'); };
    const r = refreshManagedInstructionsBlock(root);
    expect(r.action).toBe('failed');
    expect(r.warning).toMatch(/no backup/);
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(before);
    expect(backups()).toEqual([]);
    expect(temps()).toEqual([]);
  });

  it('a failed rename removes the temp file and leaves the file as it was', () => {
    const before = OWNER_HEAD + OLD + OWNER_TAIL;
    writeFileSync(claudeMd(), before, 'utf-8');
    legacyWriteHooks.beforeRename = () => { throw new Error('rename refused'); };
    const r = refreshManagedInstructionsBlock(root);
    expect(r.action).toBe('failed');
    expect(r.warning).toMatch(/could not rewrite/);
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(before);
    expect(temps()).toEqual([]);
  });
});

describe('installInstructions with the old block', () => {
  it('only the old block: migrated without asking append/replace', async () => {
    writeFileSync(claudeMd(), OWNER_HEAD + OLD + OWNER_TAIL, 'utf-8');
    const r = await installInstructions(root, 'claude');
    expect(r.action).toBe('updated');
    expect(r.legacy).toBe('migrated');
    expect(r.backup).toBeDefined();
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(OWNER_HEAD + CURRENT + OWNER_TAIL);
  });

  it('both blocks: the old one goes and the fence is current', async () => {
    writeFileSync(claudeMd(), OWNER_HEAD + OLD + '\n\n' + `${START}\nstale\n${END}` + OWNER_TAIL, 'utf-8');
    const r = await installInstructions(root, 'claude');
    expect(r.legacy).toBe('removed');
    const after = readFileSync(claudeMd(), 'utf-8');
    expect(after.startsWith(OWNER_HEAD)).toBe(true);
    expect(after.includes(LEGACY_START)).toBe(false);
    expect(after.includes(CURRENT)).toBe(true);
    expect(after.endsWith(OWNER_TAIL)).toBe(true);
    expect((await installInstructions(root, 'claude')).backup).toBeUndefined();
  });

  it('a file with no old block keeps today\'s path (no backup)', async () => {
    writeFileSync(claudeMd(), OWNER_HEAD + CURRENT + OWNER_TAIL, 'utf-8');
    const r = await installInstructions(root, 'claude');
    expect(r.action).toBe('updated');
    expect(r.backup).toBeUndefined();
    expect(existsSync(claudeMd())).toBe(true);
  });

  it('an explicit skip leaves an old-block-only file alone', async () => {
    const before = OWNER_HEAD + OLD + OWNER_TAIL;
    writeFileSync(claudeMd(), before, 'utf-8');
    const r = await installInstructions(root, 'claude', 'skip');
    expect(r.action).toBe('skipped');
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(before);
    expect(backups()).toEqual([]);
  });

  it('a failed backup beside the fence writes nothing, so the warning stays true', async () => {
    const before = OWNER_HEAD + OLD + '\n\n' + `${START}\nstale\n${END}` + OWNER_TAIL;
    writeFileSync(claudeMd(), before, 'utf-8');
    legacyWriteHooks.beforeBackup = () => { throw new Error('disk full'); };
    const r = await installInstructions(root, 'claude');
    expect(r.action).toBe('skipped');
    expect(r.warning).toMatch(/no backup/);
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(before);
  });
});
