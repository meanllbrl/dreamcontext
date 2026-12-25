/**
 * talimat-yuku criterion 12b (K5, K8): the `<telegram-turn>` block through the REAL turn builder
 * (agent-chat's Super session, its claude child faked at `spawn`) and the REAL hub on a fake
 * Telegram transport. His Telegram message reaches the Super with the full block; the next one
 * carries the pointer; after a compaction the full block rides again; the Super's answer reaches
 * the bot as one message.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-tg-turn-home-`);
});

const spawned: Array<{ child: FakeChild }> = [];

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(() => true), end: vi.fn(), on: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
  pid = 4252;
}

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: vi.fn(() => {
      const child = new FakeChild();
      spawned.push({ child });
      return child as unknown as import('node:child_process').ChildProcess;
    }),
  };
});
vi.mock('../../src/lib/claude-accounts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-accounts.js')>();
  return { ...real, listClaudeAccounts: vi.fn(() => []) };
});
vi.mock('../../src/lib/claude-limit-rejections.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-limit-rejections.js')>();
  return { ...real, readAccountRejections: vi.fn(() => ({})) };
});
vi.mock('../../src/lib/claude-usage-probe.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-usage-probe.js')>();
  const probe = vi.fn(async () => ({ status: 'healthy-unmeasured', reason: 'test' }));
  return { ...real, probeAccountUsage: probe, probeAccountForDecision: probe };
});

const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
const { tmpdir, homedir } = await import('node:os');
const { join } = await import('node:path');
const { startChatSession } = await import('../../src/server/routes/agent-chat.js');
const reg = await import('../../src/lib/assistant/chat-registry.js');
const { SUPER_STATE_REL, readSuperState, resetSuperIndex } = await import('../../src/lib/super/store.js');
const { emptySuperState } = await import('../../src/lib/super/types.js');
const { _resetSuperInbox } = await import('../../src/lib/super/inbox.js');
const { TelegramHub, setTelegramHub } = await import('../../src/server/telegram/hub.js');
const { scopeOfContextRoot } = await import('../../src/lib/telegram/config.js');
const { resetWindowControl } = await import('../../src/lib/window-control.js');
const { FakeTelegram, textUpdate } = await import('../helpers/fake-telegram.js');
const { TELEGRAM_TURN_FULL, TELEGRAM_TURN_POINTER, TELEGRAM_TURN_OPEN } = await import('../../src/lib/super/telegram-turn.js');

class FakeWs extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  send = vi.fn();
  close = vi.fn();
}

const TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OWNER = 777;
const SID = '11111111-2222-4333-8444-555555555555';
let project: string; let root: string; let tg: InstanceType<typeof FakeTelegram>; let hub: InstanceType<typeof TelegramHub>;
const drained = () => new Promise((r) => setTimeout(r, 40));

const frames = (child: FakeChild): Array<Record<string, unknown>> => child.stdin.write.mock.calls
  .map(([chunk]) => { try { return JSON.parse(String(chunk)) as Record<string, unknown>; } catch { return null; } })
  .filter((f): f is Record<string, unknown> => !!f);
const userTexts = (child: FakeChild): string[][] => frames(child).filter((f) => f.type === 'user')
  .map((f) => ((f.message as { content: Array<{ text: string }> }).content).map((b) => b.text));
const out = (child: FakeChild, o: unknown) => child.stdout.emit('data', Buffer.from(`${JSON.stringify(o)}\n`));
/** The `<telegram-turn>` blocks of the n-th user frame that carries his message. */
const tgBlocks = (texts: string[]) => texts.filter((t) => t.startsWith(TELEGRAM_TURN_OPEN));

beforeEach(async () => {
  spawned.length = 0;
  project = mkdtempSync(join(tmpdir(), 'super-tg-turn-proj-'));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(homedir(), '.dreamcontext'), { recursive: true });
  writeFileSync(join(homedir(), '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme', path: project }] }));
  reg._resetChatRegistry(); resetWindowControl(); resetSuperIndex(); _resetSuperInbox();
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), ownerLanguage: 'Turkish' as const, session: SID, enabled: true }));
  await readSuperState(root);
  tg = new FakeTelegram(); tg.addBot(TOKEN, 'acme_super_bot');
  hub = new TelegramHub({
    textGraceMs: 0, sadeTickMs: 0, home: homedir(), fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {},
    vaults: () => [{ name: 'acme', contextRoot: root }], openLink: () => {}, injectorWaitMs: 2000,
  });
  await hub.start();
  setTelegramHub(hub);
  const s = await hub.beginPairing({ scope: scopeOfContextRoot(root), target: 'super', token: TOKEN, projectName: 'acme', contextRoot: root });
  await drained();
  tg.push(TOKEN, textUpdate(OWNER, `/start ${new URL(s.deepLink).searchParams.get('start')}`));
  await vi.waitFor(() => expect(hub.pairingPreview(s.pairingId)).not.toBeNull(), { timeout: 5000 });
  await hub.confirmPairing(s.pairingId, { botId: 123456, userId: OWNER });
  await drained();
});
afterEach(async () => {
  while (spawned.length) spawned.shift()!.child.emit('close', 0);
  setTelegramHub(null);
  await hub.stop();
  _resetSuperInbox();
  rmSync(project, { recursive: true, force: true });
  rmSync(join(homedir(), '.claude'), { recursive: true, force: true });
  rmSync(join(homedir(), '.dreamcontext'), { recursive: true, force: true });
});

describe('the <telegram-turn> block through the real turn builder and hub (criterion 12b)', () => {
  it('full on his first Telegram message, a pointer on the next, full again after a compaction; the answer reaches the bot', { timeout: 30_000 }, async () => {
    const ws = new FakeWs();
    startChatSession(ws as unknown as import('ws').WebSocket, project, {
      bypass: false, sessionId: SID, resumeId: '', model: '', effort: '', initialPrompt: '', deferPrompt: false,
      account: '', mode: 'super' as never, vault: 'acme',
    });
    const child = spawned[spawned.length - 1]!.child;
    out(child, { type: 'system', subtype: 'init', session_id: SID });

    /** His Telegram message, then the user frame that carried it (by its words). */
    const viaTelegram = async (words: string): Promise<string[]> => {
      tg.push(TOKEN, textUpdate(OWNER, words));
      let frame: string[] | undefined;
      await vi.waitFor(() => {
        frame = userTexts(child).find((f) => f.some((t) => t.includes(words)));
        expect(frame).toBeDefined();
      }, { timeout: 10_000 });
      return frame!;
    };
    const endTurn = () => out(child, { type: 'result', subtype: 'success', is_error: false, result: '' });

    // 1) First phone-bound turn of the session: the full block, last, never inside his words.
    const first = await viaTelegram('Ödeme adımı ne durumda?');
    expect(tgBlocks(first)).toEqual([TELEGRAM_TURN_FULL]);
    expect(first[first.length - 1]).toBe(TELEGRAM_TURN_FULL);
    expect(first[0]).not.toContain(TELEGRAM_TURN_OPEN);

    // The Super answers that message: the bot sends it as ONE message on his phone.
    const ref = /re:([a-z0-9]+)|ref="([a-z0-9]+)"/.exec(first.join('\n'));
    const re = ref?.[1] ?? ref?.[2];
    expect(re).toBeTruthy();
    const before = tg.sent().length;
    out(child, { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: `<!-- re:${re} -->\nÖdeme adımı düzeldi, testler geçti.` }] } });
    endTurn();
    await vi.waitFor(() => expect(tg.sent().slice(before).some((c) => String(c.params.text).includes('Ödeme adımı düzeldi'))).toBe(true), { timeout: 5000 });
    expect(tg.sent().slice(before).filter((c) => String(c.params.text).includes('Ödeme adımı düzeldi'))).toHaveLength(1);

    // 2) Next phone-bound turn of the same session: the pointer only.
    const second = await viaTelegram('Teşekkürler, bir de kart ekranı?');
    expect(tgBlocks(second)).toEqual([TELEGRAM_TURN_POINTER]);
    endTurn();

    // 3) A compaction: the session lost the full block, so it rides again.
    out(child, { type: 'system', subtype: 'compact_boundary' });
    const third = await viaTelegram('Kart ekranı bitti mi?');
    expect(tgBlocks(third)).toEqual([TELEGRAM_TURN_FULL]);
    endTurn();
  });
});
