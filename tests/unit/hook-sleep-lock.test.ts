/**
 * The prompt hook while a sleep runs, through the built CLI: a chat beside it keeps its memory block
 * (it had none, on any tool, for as long as the sleep lock was held); only the cycle's own prompts
 * get nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCliWithStdin } from '../helpers/cli-stdin.js';

const CLI = join(__dirname, '..', '..', 'dist', 'index.js');
let dir: string;

beforeAll(() => {
  if (!existsSync(CLI)) throw new Error('build the CLI first (npm run build:cli)');
  dir = mkdtempSync(join(tmpdir(), 'dc-hook-sleep-'));
  const brain = join(dir, 'proj', '_dream_context');
  for (const d of ['core', 'state', 'knowledge']) mkdirSync(join(brain, d), { recursive: true });
  mkdirSync(join(dir, 'home'));
  writeFileSync(join(brain, 'knowledge', 'invoice-rounding.md'), '---\nname: invoice-rounding\ndescription: How invoice totals are rounded for the Orbit ledger export\ntype: knowledge\n---\n\n# Invoice rounding\n\nInvoice totals are rounded half-even before the ledger export.\n');
  writeFileSync(join(brain, 'knowledge', 'office-plants.md'), '---\nname: office-plants\ndescription: Watering days\ntype: knowledge\n---\n\n# Office plants\n\nWater on Monday.\n');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function hook(asleep: boolean, args: string[] = [], extra: Record<string, string> = {}): string {
  writeFileSync(join(dir, 'proj', '_dream_context', 'state', '.sleep.json'), JSON.stringify({ debt: 0, sleep_started_at: asleep ? new Date().toISOString() : null }));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(dir, 'home'), DREAMCONTEXT_VERSION_CHECK: '0', DREAMCONTEXT_AUTO_UPGRADE: '0', DREAMCONTEXT_RECALL_MODE: 'raw', DREAMCONTEXT_SERVER_PID: String(process.pid) };
  for (const k of ['DREAMCONTEXT_AUTO_SLEEP', 'DREAMCONTEXT_MEMORY_HOOK', 'CLAUDE_CODE_SESSION_ID']) delete env[k];
  return runCliWithStdin(CLI, ['hook', 'user-prompt-submit', ...args], JSON.stringify({ session_id: `s-${asleep}-${args.length}`, prompt: 'How are invoice totals rounded for the ledger export?' }), { cwd: join(dir, 'proj'), env: { ...env, ...extra }, timeout: 20_000 });
}

describe('the prompt hook while the brain sleeps', () => {
  for (const [tool, args] of [['Claude', []], ['Codex and Gemini', ['--format', 'codex']]] as [string, string[]][]) {
    it(`a ${tool} chat gets the same memory block as when it is awake`, () => {
      expect(hook(false, args)).toContain('invoice-rounding.md');
      const asleep = hook(true, args);
      expect(asleep).toContain('Memory recall (');
      expect(asleep).toContain('invoice-rounding.md');
    });
  }

  it("the sleep cycle's own prompts still get none", () => {
    expect(hook(true, [], { DREAMCONTEXT_AUTO_SLEEP: '1' })).not.toContain('Memory recall (');
  });
});
