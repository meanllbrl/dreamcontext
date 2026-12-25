/**
 * A Telegram text to a Gemini Super (plan gemini-esitlik criterion 8, fake). The hub starts a
 * closed Super through `wakeHeadless` (start.ts wires headless-super.ts `wakeSuperHeadless`); a
 * member whose tool is Gemini gets its Super ON Gemini (`tool`, its own model, resumed by its
 * pane), and the owner's text reaches it through the Super's injector, which answers.
 *
 * The spawn is stood in (`_setHeadlessStartForTests`), as the rest of headless-super.test.ts does
 * for a member, since a member's real start needs its approval card. The full bridge turn on the
 * fake ACP agent is t3-bridge-mode-reopen.test.ts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const { wakeSuperHeadless, _resetHeadlessSuperForTests, _setHeadlessStartForTests, _setHeadlessGateForTests } = await import('../../src/server/headless-super.js');
const reg = await import('../../src/lib/assistant/chat-registry.js');
const { SUPER_STATE_REL, readSuperState, resetSuperIndex } = await import('../../src/lib/super/store.js');
const { emptySuperState } = await import('../../src/lib/super/types.js');
const { _setOpenLogHomeForTests } = await import('../../src/lib/window-open-log.js');
const { withTelegramRef } = await import('../../src/lib/telegram/contract.js');

let project: string;
let root: string;
let logHome: string;
let SID: string;

beforeEach(async () => {
  project = mkdtempSync(join(tmpdir(), 'tg-gemini-super-'));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(root, 'agents'), { recursive: true });
  logHome = mkdtempSync(join(tmpdir(), 'tg-gemini-super-log-'));
  _setOpenLogHomeForTests(logHome);
  reg._resetChatRegistry();
  _resetHeadlessSuperForTests();
  SID = randomUUID();
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), ownerLanguage: 'Turkish' as const, session: SID, enabled: true }));
  resetSuperIndex();
  await readSuperState(root);
});
afterEach(() => {
  _resetHeadlessSuperForTests();
  _setOpenLogHomeForTests(null);
  rmSync(project, { recursive: true, force: true });
  rmSync(logHome, { recursive: true, force: true });
});

describe("a Telegram text to a member's Gemini Super", () => {
  it('wakes the Super on Gemini, resumed by its pane, and the text gets a reply', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const said: string[] = [];
    _setHeadlessStartForTests((_ws, _root, opts) => {
      calls.push(opts as unknown as Record<string, unknown>);
      // The Gemini Super's bridge answers the owner's words with a turn and its result.
      reg.registerChatInjector(SID, {
        sessionId: SID, chatRegistryId: SID, interrupt: () => {},
        sendOwnerText: async (text: string) => { said.push(text); return { ok: true }; },
      });
    });
    _setHeadlessGateForTests(() => null);
    writeFileSync(join(root, 'agents', 'ege.md'), '---\nname: Ege\ntool: antigravity\nmodel: gemini-3.8-flash-high\n---\nPersonal trainer.\n');
    expect(await wakeSuperHeadless({ contextRoot: root, vault: 'acme', sessionId: SID, member: 'ege', waitMs: 500 })).toBe('started');
    expect(calls).toEqual([expect.objectContaining({ mode: 'super', agent: 'ege', tool: 'antigravity', model: 'gemini-3.8-flash-high', resumeId: SID, sessionId: '' })]);
    // Never a Claude alias on another tool.
    expect(calls[0]!.model).not.toMatch(/^(opus|sonnet|haiku|fable)/);
    const r = await reg.chatInjector(SID)!.sendOwnerText(withTelegramRef('tg0001', 'Selam'), { ref: 'tg0001', source: 'telegram-text' });
    expect(r.ok).toBe(true);
    expect(said.join('')).toContain('Selam');
  });

  it("a member on Claude keeps today's start: no tool", async () => {
    const calls: Array<Record<string, unknown>> = [];
    _setHeadlessStartForTests((_ws, _root, opts) => {
      calls.push(opts as unknown as Record<string, unknown>);
      reg.registerChatInjector(SID, { sessionId: SID, chatRegistryId: SID, sendOwnerText: async () => ({ ok: true }), interrupt: () => {} });
    });
    _setHeadlessGateForTests(() => null);
    writeFileSync(join(root, 'agents', 'ege.md'), '---\nname: Ege\nmodel: sonnet\n---\nPersonal trainer.\n');
    expect(await wakeSuperHeadless({ contextRoot: root, sessionId: SID, member: 'ege', waitMs: 500 })).toBe('started');
    expect(calls[0]).not.toHaveProperty('tool');
    expect(calls[0]).toMatchObject({ model: 'sonnet' });
  });
});
