import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { learn, locateRule, registerLearnCommand, type LearnContext } from '../../src/cli/commands/learn.js';

/**
 * The flags of `learn edit` reach `learn edit`, through the real commander wiring. `learn` and
 * `learn edit` share option names (--quote, --headline, ...); without positional options the parent
 * took them after the subcommand name, so an agent's edit saw no --quote ("--quote missing") however
 * it was passed. The other tests call the functions and never parse an argv. Synthetic: Orchard.
 */

let tmp: string;
let home: string;
let project: string;
let root: string;
let cwd: string;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-learn-flags-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  for (const d of ['core', 'knowledge/patterns', 'state']) mkdirSync(join(root, d), { recursive: true });
  mkdirSync(home, { recursive: true });
  cwd = process.cwd();
  process.chdir(project);
  for (const k of ['HOME', 'CLAUDE_CODE_SESSION_ID', 'DREAMCONTEXT_TAB_SESSION']) saved[k] = process.env[k];
  process.env.HOME = home;
  process.env.CLAUDE_CODE_SESSION_ID = 'sess-flags';
  process.env.DREAMCONTEXT_TAB_SESSION = 'tab-flags';
});
afterEach(() => {
  process.chdir(cwd);
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  process.exitCode = 0;
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

async function run(...argv: string[]): Promise<string> {
  const out: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => { out.push(a.join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...a) => { out.push(a.join(' ')); });
  const program = new Command().exitOverride();
  registerLearnCommand(program);
  await program.parseAsync(['node', 'dreamcontext', ...argv]);
  return out.join('\n');
}

const QUOTE = 'from now on reports open with the number, with the date';

describe('learn edit through the real argv', () => {
  it('an agent\'s --quote after "edit" is not swallowed by learn itself', async () => {
    const ctx: LearnContext = { contextRoot: root, home, env: { CLAUDE_CODE_SESSION_ID: 'sess-flags' }, now: new Date('2026-11-10T12:00:00.000Z'), turns: [] };
    const seeded = learn('Reports open with the number', { scope: 'project', quote: ['from now on reports open with the number'] }, ctx);
    const id = seeded.id;
    expect(id).toBeTruthy();
    for (const form of [['--quote', QUOTE], [`--quote=${QUOTE}`]]) {
      const text = await run('learn', 'edit', id!, '--base', 'e0', '--text', 'Reports open with the number and the date', ...form, '--why', 'he added the date');
      expect(text).not.toMatch(/missing/);
    }
  });

  it('learn --same / --replaces still read their --quote (the parent keeps its own flags)', async () => {
    const text = await run('learn', 'Reports open with the number', '--scope', 'project', '--quote', QUOTE, '--same', 'abcdefghij');
    expect(text).not.toMatch(/--quote "<his words>" is required/);
    const text2 = await run('learn', 'Reports open with the date', '--scope', 'project', `--quote=${QUOTE}`, '--replaces', 'abcdefghij');
    expect(text2).not.toMatch(/--quote "<his words>" is required/);
  });

  it('every subcommand gets the flags it declares, whichever of learn or the subcommand parsed them', async () => {
    const program = new Command().exitOverride();
    registerLearnCommand(program);
    const learnCmd = program.commands.find((c) => c.name() === 'learn')!;
    const seen: Record<string, Record<string, unknown>> = {};
    for (const name of ['edit', 'keep', 'drop']) {
      learnCmd.commands.find((c) => c.name() === name)!.action((_id: string, opts: Record<string, unknown>) => { seen[name] = opts; });
    }
    await program.parseAsync(['node', 'x', 'learn', 'edit', 'abc', '--base', 'e0', '--quote', 'one', '--quote', 'two', '--why', 'w', '--headline', 'H']);
    await program.parseAsync(['node', 'x', 'learn', 'keep', 'abc', '--quote', 'tut']);
    await program.parseAsync(['node', 'x', 'learn', 'drop', 'abc', '--quote=at']);
    expect(seen.edit).toMatchObject({ quote: ['one', 'two'], base: 'e0', why: 'w', headline: 'H' });
    expect(seen.keep!.quote).toBe('tut');
    expect(seen.drop!.quote).toBe('at');
  });
  it('`learn edit <id> --paths` tags the rule: the rule view the memory index reads carries them', async () => {
    const ctx: LearnContext = { contextRoot: root, home, env: { CLAUDE_CODE_SESSION_ID: 'sess-flags' }, now: new Date('2026-11-10T12:00:00.000Z'), turns: [] };
    const id = learn('Reports open with the number', { scope: 'project', quote: ['from now on reports open with the number'] }, ctx).id!;
    const paths = (): string[] | undefined => locateRule(ctx, id)?.view.paths;
    expect(paths()).toEqual([]);
    const text = await run('learn', 'edit', id, '--paths', 'design/ui', 'communication');
    expect(text).not.toMatch(/already carries/);
    expect(text).toMatch(/paths: design\/ui, communication/);
    expect(paths()).toEqual(['design/ui', 'communication']);
  });
});
