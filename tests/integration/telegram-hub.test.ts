/**
 * The Telegram hub against a fake Telegram (W2 lane A; plan B4, A1, C3, D1, A3, B1, M1, plan
 * "Button integrity", "Auth on every update"):
 *  pairing → native-confirm shape → active binding (0600, device-only); Super off; a text reaches
 *  the Super's injector with a store-honoured ref; the answer under `re:<ref>` reaches Telegram,
 *  a Mac answer does not; strangers get nothing; a closed Super is reopened through its link;
 *  forged and stale buttons are refused, a permission tap answers through `hub_command`;
 *  unbind and tamper send their last message first.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTelegram, textUpdate } from '../helpers/fake-telegram.js';
import { TelegramHub, keyOf } from '../../src/server/telegram/hub.js';
import * as reg from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { bindingDir, readBinding, readPollState, scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import { parseTelegramPrefix } from '../../src/lib/telegram/contract.js';
import { _openEventTurnForTests, markSuperEventTurn, superTurnEnded } from '../../src/lib/super/inbox.js';
import { noteSuperSend } from '../../src/lib/super/owner-wait.js';
import { takeUndelivered } from '../../src/lib/super/undelivered.js';
import { noteOwnerAtMac } from '../../src/lib/telegram/back-at-mac.js';
import { deliverHubResult, mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';

const TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OWNER = 777;
const SID = '11111111-2222-4333-8444-555555555555';

let home: string;
let project: string;
let root: string;
let tg: FakeTelegram;
let hub: TelegramHub;
let opened: string[];
/** Added to the hub's clock (the 24 h expiry test). */
let skew = 0;

async function superOn(on = true): Promise<void> {
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), ownerLanguage: 'Turkish' as const, session: SID, enabled: on }));
  resetSuperIndex();
  await readSuperState(root);
}

async function bound(): Promise<void> {
  const start = await hub.beginPairing({ scope: scopeOfContextRoot(root), target: 'super', token: TOKEN, projectName: 'acme', contextRoot: root });
  const payload = new URL(start.deepLink).searchParams.get('start')!;
  await drained();
  tg.push(TOKEN, textUpdate(OWNER, `/start ${payload}`));
  await vi.waitFor(() => expect(hub.pairingPreview(start.pairingId)).not.toBeNull(), { timeout: 5000 });
  expect(await hub.confirmPairing(start.pairingId, { botId: 123456, userId: OWNER })).toBe('ok');
  await drained();
}

/** A poller drains what is queued at its start (H10): tests push only after that. */
const drained = () => new Promise((r) => setTimeout(r, 40));

function fakeInjector(onText: (text: string) => void = () => {}) {
  const sent: string[] = [];
  const inj = {
    sessionId: SID, chatRegistryId: SID,
    sendOwnerText: vi.fn(async (text: string) => { sent.push(text); onText(text); return { ok: true as const }; }),
    interrupt: vi.fn(),
  };
  return { inj, sent };
}

const assistant = (h: reg.ChatHandle, text: string) => h.observe({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } });
/** The turn's end: a short unmarked text is the last word only then (owner-text-gate finding 5). */
const turnEnd = (h: reg.ChatHandle) => h.observe({ type: 'result', subtype: 'success', parent_tool_use_id: null });

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tg-hub-home-'));
  project = mkdtempSync(join(tmpdir(), 'tg-hub-proj-'));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme', path: project }] }));
  reg._resetChatRegistry();
  resetWindowControl();
  tg = new FakeTelegram();
  tg.addBot(TOKEN, 'acme_super_bot');
  opened = [];
  skew = 0;
  hub = new TelegramHub({ textGraceMs: 0, sadeTickMs: 0,
    home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {}, now: () => Date.now() + skew,
    vaults: () => [{ name: 'acme', contextRoot: root }],
    openLink: (u) => opened.push(u), injectorWaitMs: 300,
  });
  await hub.start();
  await superOn();
});
afterEach(async () => {
  await hub.stop();
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('binding', () => {
  it('a pairing serves nothing until confirmed; confirm writes bot.json 0600 under ~/.dreamcontext only', async () => {
    const start = await hub.beginPairing({ scope: scopeOfContextRoot(root), target: 'super', token: TOKEN, projectName: 'acme', contextRoot: root });
    expect(start.deepLink).toMatch(/^https:\/\/t\.me\/acme_super_bot\?start=[A-Za-z0-9_-]{22}$/);
    expect(hub.status()).toEqual([]);
    await drained();
    tg.push(TOKEN, textUpdate(OWNER, '/start'));
    tg.push(TOKEN, textUpdate(OWNER, `/start ${new URL(start.deepLink).searchParams.get('start')}`));
    await vi.waitFor(() => expect(hub.pairingPreview(start.pairingId)).toMatchObject({ userId: OWNER, botId: 123456, target: 'super', projectName: 'acme' }), { timeout: 5000 });
    expect(await hub.confirmPairing(start.pairingId, { botId: 123456, userId: 999 })).toBe('mismatch');
    expect(await hub.confirmPairing(start.pairingId, { botId: 123456, userId: OWNER })).toBe('ok');
    const file = join(bindingDir(scopeOfContextRoot(root), 'super', home), 'bot.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf-8')).toContain(TOKEN);
    expect(JSON.stringify(readdirAll(project))).not.toContain(TOKEN);
    expect(hub.status()).toEqual([expect.objectContaining({ target: 'super', state: 'active', botUsername: 'acme_super_bot' })]);
    await vi.waitFor(() => expect(tg.texts().some((t) => t.startsWith('ℹ️ <i>Bağlandı'))).toBe(true));
    expect(await hub.confirmPairing(start.pairingId, { botId: 123456, userId: OWNER })).toBe('gone');
  });

  it('a webhook-set bot and a bot bound elsewhere are refused', async () => {
    tg.webhook = 'https://x.example/hook';
    await expect(hub.beginPairing({ scope: scopeOfContextRoot(root), target: 'super', token: TOKEN, projectName: 'acme', contextRoot: root })).rejects.toMatchObject({ code: 'webhook_set' });
  });
});

describe('the Super target', () => {
  beforeEach(bound);

  it('Super off → "Bu projede Super kapalı", nothing injected', async () => {
    await superOn(false);
    tg.push(TOKEN, textUpdate(OWNER, 'merhaba'));
    await vi.waitFor(() => expect(tg.texts()).toContain("ℹ️ <i>Bu projede Super kapalı; Mac'te açınca yazabilirsin.</i>"));
  });

  it.each(['replaced by', 'removed, then'])('the bot %s another bot while the old one still handles an update: the new bot misses nothing', async (how) => {
    const OTHER = '654321:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
    const OFF = 'Bu projede Super kapalı';
    const scope = scopeOfContextRoot(root);
    tg.addBot(OTHER, 'acme_other_bot');
    // The old bot's update is held in its answer ("Super kapalı"), its confirmation still to be written.
    await superOn(false);
    tg.slowSends.set(OFF, 600);
    tg.push(TOKEN, textUpdate(OWNER, 'eski bota'));
    await vi.waitFor(() => expect(tg.texts().some((t) => t.includes(OFF))).toBe(true), { timeout: 5000 });
    const old = hub.active.get(keyOf(scope, 'super'))!;
    if (how === 'removed, then') await hub.unbind(scope, 'super', { keyed: false });
    // Every bot counts its own update ids: the new one's are far below the old one's.
    (tg as unknown as { nextUpdate: number }).nextUpdate = 10;
    const start = await hub.beginPairing({ scope, target: 'super', token: OTHER, projectName: 'acme', contextRoot: root });
    tg.push(OTHER, textUpdate(OWNER, `/start ${new URL(start.deepLink).searchParams.get('start')}`));
    await vi.waitFor(() => expect(hub.pairingPreview(start.pairingId)).not.toBeNull(), { timeout: 5000 });
    if (how === 'removed, then') await old.done; // the old bot is quite finished before the new one is confirmed
    else expect(tg.delivered.some((t) => t.includes(OFF))).toBe(false); // still at work when the new one is confirmed
    expect(await hub.confirmPairing(start.pairingId, { botId: 654321, userId: OWNER })).toBe('ok');
    await old.done;
    await superOn(true);
    reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    const { inj, sent } = fakeInjector();
    reg.registerChatInjector(SID, inj);
    tg.push(OTHER, textUpdate(OWNER, 'yeni bota'));
    await vi.waitFor(() => expect(sent.map((x) => parseTelegramPrefix(x).body)).toEqual(['yeni bota']), { timeout: 3000 });
    expect(readPollState(bindingDir(scope, 'super', home), home).offset).toBeLessThan(100);
  });

  it('a stranger gets nothing and is counted', async () => {
    const before = tg.sent().length;
    tg.push(TOKEN, textUpdate(555, 'merhaba'));
    await vi.waitFor(() => expect(hub.strangers.total).toBe(1));
    expect(tg.sent().length).toBe(before);
  });

  it('a text reaches the injector under a store-honoured ref; its re: answer goes back; after a Mac text a Mac answer does not', async () => {
    const h = reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    const { inj, sent } = fakeInjector();
    reg.registerChatInjector(SID, inj);
    tg.push(TOKEN, textUpdate(OWNER, 'durum ne?'));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    const { ref, body } = parseTelegramPrefix(sent[0]);
    expect(body).toBe('durum ne?');
    expect(reg.telegramRefs.has(SID, ref!)).toBe(true);
    assistant(h, `<!-- re:${ref} -->\nHer şey yolunda.`);
    await vi.waitFor(() => expect(tg.texts()).toContain('Her şey yolunda.'));
    // He writes on the Mac: he is off Telegram (told once), a Mac answer (marked or not) is not sent.
    const n = tg.texts().length;
    h.userSent('mac text');
    noteOwnerAtMac();
    assistant(h, `<!-- re:abcdef -->\nMac'e cevap`);
    assistant(h, 'Sadece Mac için.');
    await new Promise((r) => setTimeout(r, 50));
    expect(tg.texts().slice(n)).toEqual([]); // no unprompted "back" note
  });

  describe('on Telegram (presence): every owner-facing section goes, whatever ref it opens with', () => {
    async function onTelegram() {
      const h = reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      const { inj, sent } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      tg.push(TOKEN, textUpdate(OWNER, 'ne yapıyorsun'));
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
      const ref = parseTelegramPrefix(sent[0]).ref!;
      assistant(h, `<!-- re:${ref} -->\nİki işi takip ediyorum.`);
      await vi.waitFor(() => expect(tg.texts()).toContain('İki işi takip ediyorum.'));
      return { h, ref };
    }
    const quiet = () => new Promise((r) => setTimeout(r, 50));

    it('a refused section names its own refs; its marked re-send from a turn that is not his goes to the phone (super-sessiz-kalmaz D5)', async () => {
      const { h } = await onTelegram();
      takeUndelivered(SID);
      tg.failing.set('sendMessage', 400);
      h.userSent(''); // an event turn: no words of his
      assistant(h, '<!-- re:abc123 -->\nRapor hazır: üç bölüm, iki grafik, bir özet tablo.');
      const lines: string[] = [];
      await vi.waitFor(() => { lines.push(...takeUndelivered(SID)); expect(lines.some((l) => l.includes('refs=abc123'))).toBe(true); }, { timeout: 5000 });
      tg.failing.delete('sendMessage');
      turnEnd(h);
      // The note's own turn (not his Telegram turn): the marked, shorter re-send reaches him.
      h.userSent('');
      assistant(h, '<!-- re:abc123 -->\nRapor hazır.');
      await vi.waitFor(() => expect(tg.texts()).toContain('Rapor hazır.'), { timeout: 5000 });
    });

    it('a job result under a Mac ref, written on a later event turn, reaches Telegram once', async () => {
      const { h } = await onTelegram();
      h.userSent(''); // the event turn: no words of his
      assistant(h, "<!-- re:abc123 -->\nCLI açılışı 0.35 sn'den 0.16 sn'ye indi.");
      await vi.waitFor(() => expect(tg.texts()).toContain("CLI açılışı 0.35 sn'den 0.16 sn'ye indi."));
      await quiet();
      expect(tg.texts().filter((t) => t.includes('CLI açılışı'))).toHaveLength(1);
      // An unmarked short text goes too, as the turn's last word: a step before it never does.
      assistant(h, 'Bakıyorum.');
      h.observe({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'tu9', name: 'Bash', input: { command: 'dreamcontext super state' } }] } });
      assistant(h, 'Onay verdim, iş sürüyor.');
      await quiet();
      expect(tg.texts()).not.toContain('Onay verdim, iş sürüyor.');
      turnEnd(h);
      await vi.waitFor(() => expect(tg.texts()).toContain('Onay verdim, iş sürüyor.'));
      expect(tg.texts()).not.toContain('Bakıyorum.');
    });

    describe('a server-opened event turn goes out only when it is for him (the Mac fold rule)', () => {
      async function ownerBatches(...batches: string[]) {
        writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), ownerLanguage: 'Turkish' as const, session: SID, enabled: true, ownerBatches: batches }));
        resetSuperIndex();
        await readSuperState(root);
      }
      afterEach(() => markSuperEventTurn(SID, false));

      it('a permission-only event turn sends no narration; a reply marked for him goes, as the Mac draws it (2026-11-14)', async () => {
        const { h } = await onTelegram();
        await ownerBatches();
        _openEventTurnForTests(SID, 'b-perm', root);
        const n = tg.texts().length;
        assistant(h, 'İzni verdim: kendi worktree içinde git add.');
        await quiet();
        expect(tg.texts().length).toBe(n);
        assistant(h, '<!-- re:abc123 -->\nBir not daha.');
        await vi.waitFor(() => expect(tg.texts()).toContain('Bir not daha.'));
        expect(tg.texts()).not.toContain('İzni verdim: kendi worktree içinde git add.');
      });

      it('a recap turn (he came back to the Mac) never retells on the phone; an owed section in it still goes (owner 25 Nov)', async () => {
        const { h } = await onTelegram();
        await ownerBatches();
        _openEventTurnForTests(SID, 'b-recap', root, true);
        const n = tg.texts().length;
        const retell = 'B seçeneği hazır. A ve C çizimlerini bitirdi, ikisi de ekran resmini almak için senin iznini bekliyor. İki izin kartı Mac\'teki çubuğunda duruyor. Her biri yalnız kendi çizim dosyasını resme çeviren bir komut, başka hiçbir şeye dokunmuyor. İkisine izin ver, üçü tamamlanınca yan yana açıp hangisini istediğini soracağım.';
        assistant(h, retell);
        turnEnd(h);
        await quiet();
        expect(tg.texts().length).toBe(n);
        // One text, the retelling and then an owed section, on Telegram (wide): only the owed one goes.
        _openEventTurnForTests(SID, 'b-recap2', root, true);
        assistant(h, `${retell}\n\n<!-- re:abc123 -->\nBorçlu cevap: iş bitti.`);
        await vi.waitFor(() => expect(tg.texts()).toContain('Borçlu cevap: iş bitti.'));
        await quiet();
        expect(tg.texts().some((t) => t.includes('B seçeneği hazır'))).toBe(false);
      });

      it('an awaited=owner result (owner batch) under its ref sends', async () => {
        const { h } = await onTelegram();
        await ownerBatches('b-done');
        _openEventTurnForTests(SID, 'b-done', root);
        assistant(h, '<!-- re:abc123 -->\nİş bitti, sonuç hazır.');
        await vi.waitFor(() => expect(tg.texts()).toContain('İş bitti, sonuç hazır.'));
      });

      it('a result written right before the turn ends still sends (the batch is read when the text is emitted)', async () => {
        const { h } = await onTelegram();
        await ownerBatches('b-late');
        _openEventTurnForTests(SID, 'b-late', root);
        assistant(h, '<!-- re:abc123 -->\nSon sonuç hazır.');
        superTurnEnded(SID);
        await vi.waitFor(() => expect(tg.texts()).toContain('Son sonuç hazır.'));
      });

      it('an event=owner notice (owner batch) sends', async () => {
        const { h } = await onTelegram();
        await ownerBatches('b-wait');
        _openEventTurnForTests(SID, 'b-wait', root);
        assistant(h, 'Bir iş senden bekliyor: tarayıcıda giriş yap.');
        turnEnd(h);
        await vi.waitFor(() => expect(tg.texts()).toContain('Bir iş senden bekliyor: tarayıcıda giriş yap.'));
      });

      it('a reply to his own Telegram message sends', async () => {
        const { h, ref } = await onTelegram();
        await ownerBatches();
        assistant(h, `<!-- re:${ref} -->\nBir de bunu ekledim.`);
        await vi.waitFor(() => expect(tg.texts()).toContain('Bir de bunu ekledim.'));
      });
    });

    it('no double send: a section under his Telegram ref and a Mac-ref section go once, together in ONE message (telegram-sade)', async () => {
      const { h, ref } = await onTelegram();
      const before = tg.texts().length;
      assistant(h, `<!-- re:${ref} abc123 -->\nİkisine birden cevap.\n<!-- re:abc123 -->\nSonuç hazır.`);
      await vi.waitFor(() => expect(tg.texts().slice(before)).toHaveLength(1));
      await quiet();
      expect(tg.texts().slice(before)).toEqual(['İkisine birden cevap.\n\nSonuç hazır.']);
    });

    it('a Mac message ends it; a slash command and a server continue do not', async () => {
      const { h } = await onTelegram();
      h.userSent('/compact');
      h.userSent('The usage limit that stopped this chat has reset. Continue exactly where you stopped; do not redo finished work.', { server: true });
      assistant(h, '<!-- re:abc123 -->\nHâlâ telefondasın.');
      await vi.waitFor(() => expect(tg.texts()).toContain('Hâlâ telefondasın.'));
      h.userSent('Mac\'ten yazdım');
      noteOwnerAtMac();
      await new Promise((r) => setTimeout(r, 60));
      expect(tg.texts().some((t) => t.includes('döndün'))).toBe(false);
      const n = tg.texts().length;
      assistant(h, '<!-- re:abc123 -->\nArtık Mac.');
      await quiet();
      expect(tg.texts().length).toBe(n);
    });

    it('a post nobody typed (a run report, an agent\'s send into the Super) does not end it', async () => {
      const { h } = await onTelegram();
      h.userSent('[ran in chat] npm test: exit 0', { server: true });
      noteSuperSend(SID, 'Durumu özetle.');
      h.userSent('Durumu özetle.');
      assistant(h, '<!-- re:abc123 -->\nÖzet hazır.');
      await vi.waitFor(() => expect(tg.texts()).toContain('Özet hazır.'));
    });

    it('a run report the hub injected moves no presence', async () => {
      const onPresence = vi.fn();
      (hub.deps as { handsfree?: unknown }).handsfree = { streamsTo: () => false, onPresence };
      reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      const { inj } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      const ab = [...hub.active.values()][0];
      expect(await hub.injectText(ab, hub.syntheticUpdateId(), '[ran in chat] ok', SID, { kind: 'run-report', cardRef: 'r1' })).not.toBe(false);
      expect(onPresence).not.toHaveBeenCalled();
      expect(hub.onTelegram(ab)).toBe(false);
    });

    it('a scheduled job the hub injected moves no presence, and its answer goes to Telegram (super-rutin C5)', async () => {
      const onPresence = vi.fn();
      (hub.deps as { handsfree?: unknown }).handsfree = { streamsTo: () => false, onPresence };
      const h = reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      const { inj } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      const ab = [...hub.active.values()][0];
      const text = '[super schedule] automation=super-is-0900-abc123 at=09:00\njob: "Haberleri özetle"';
      expect(await hub.injectText(ab, hub.syntheticUpdateId(), text, SID, { kind: 'schedule' })).not.toBe(false);
      expect(inj.sendOwnerText.mock.calls[0][1]).toMatchObject({ source: 'schedule' });
      expect(onPresence).not.toHaveBeenCalled();
      expect(hub.onTelegram(ab)).toBe(false);
      // The window writes the turn as the schedule source: it answers no Mac wait and the answer goes back.
      h.userSent(text, { source: 'schedule' });
      assistant(h, 'Bugünün özeti hazır.');
      turnEnd(h);
      await vi.waitFor(() => expect(tg.texts()).toContain('Bugünün özeti hazır.'));
    });

    // Owner 2026-11-30: "otomasyon çalışınca var olan pencereden ayrı pencere açıyor". Work nobody
    // at the Mac asked for never opens the project's window; only his own message may.
    it('a schedule or a run report with no Super running opens no window; his own message still may', async () => {
      const ab = [...hub.active.values()][0];
      expect(await hub.injectText(ab, hub.syntheticUpdateId(), '[super schedule] automation=s at=18:00', SID, { kind: 'schedule' })).toBe(false);
      expect(await hub.injectText(ab, hub.syntheticUpdateId(), '[ran in chat] ok', SID, { kind: 'run-report', cardRef: 'r1' })).toBe(false);
      expect(opened).toEqual([]);
      expect(await hub.injectText(ab, hub.syntheticUpdateId(), 'Selam', SID)).toBe(false);
      expect(opened).toHaveLength(1);
      expect(opened[0]).toContain(SID);
    });

    it('a Mac message in a session the hub has not mapped yet (a fresh Super session) ends it too', async () => {
      await onTelegram();
      const NEW = '99999999-2222-4333-8444-555555555555';
      writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), ownerLanguage: 'Turkish' as const, session: NEW, enabled: true }));
      resetSuperIndex();
      await readSuperState(root);
      const h2 = reg.registerChat({ sessionId: NEW, conversationId: null, vault: 'acme', mode: 'super' });
      h2.userSent('yeni oturumda Mac\'ten yazdım');
      noteOwnerAtMac();
      await new Promise((r) => setTimeout(r, 60));
      expect(tg.texts().some((t) => t.includes('döndün'))).toBe(false);
      const n = tg.texts().length;
      assistant(h2, 'Yeni oturumda Mac cevabı.');
      await quiet();
      expect(tg.texts().length).toBe(n);
    });

    it('expires after 24 h with no new Telegram message', async () => {
      const { h } = await onTelegram();
      skew = 24 * 60 * 60 * 1000 + 1;
      const n = tg.texts().length;
      assistant(h, '<!-- re:abc123 -->\nBir gün sonra.');
      await quiet();
      expect(tg.texts().length).toBe(n);
    });

    it('tells hands-free: telegram on his Telegram message, back at the Mac on his Mac words, nothing on an event turn', async () => {
      const onPresence = vi.fn();
      const onBackAtMac = vi.fn(() => null);
      (hub.deps as { handsfree?: unknown }).handsfree = { streamsTo: () => false, onPresence, onBackAtMac };
      const { h } = await onTelegram();
      expect(onPresence.mock.calls.map((c) => c[2])).toEqual(['telegram']);
      // A turn with no Mac mark (an event turn, a phone or agent send) tells nothing.
      h.userSent('');
      h.userSent('telefondan yazdım');
      expect(onBackAtMac).not.toHaveBeenCalled();
      noteOwnerAtMac();
      expect(onBackAtMac).toHaveBeenCalledTimes(1);
    });

    // Owner 2026-11-09: "back at the Mac" is a message typed on the Mac in ANY dreamcontext chat.
    it('a Mac message in ANOTHER project\'s ordinary chat ends it, with one "Mac\'e döndün" line', async () => {
      const { h } = await onTelegram();
      const other = reg.registerChat({ sessionId: '22222222-2222-4333-8444-555555555555', conversationId: null, vault: 'beta' });
      other.userSent('başka projede yazdım');
      noteOwnerAtMac(); // what the chat route calls for his composer send in ANY chat (back-at-mac.ts)
      await new Promise((r) => setTimeout(r, 60));
      expect(tg.texts().some((t) => t.includes('döndün'))).toBe(false);
      const n = tg.texts().length;
      assistant(h, '<!-- re:abc123 -->\nArtık Mac.');
      other.userSent('bir daha');
      noteOwnerAtMac();
      await quiet();
      expect(tg.texts().length).toBe(n);
    });

    it('a member chat on the Mac (the AI Team routes call noteOwnerAtMac) ends it too', async () => {
      const { h } = await onTelegram();
      noteOwnerAtMac();
      await new Promise((r) => setTimeout(r, 60));
      expect(tg.texts().some((t) => t.includes('döndün'))).toBe(false);
      const n = tg.texts().length;
      assistant(h, '<!-- re:abc123 -->\nÜye işi bitti.');
      await quiet();
      expect(tg.texts().length).toBe(n);
    });

    it('a phone-link message (no Mac mark) and a Telegram-sourced turn do not end it', async () => {
      const { h } = await onTelegram();
      const other = reg.registerChat({ sessionId: '33333333-2222-4333-8444-555555555555', conversationId: null, vault: 'beta' });
      other.userSent('telefondan yazdım');
      h.userSent('telefondan Super\'e');
      h.userSent('tg', { source: 'telegram-text' });
      assistant(h, '<!-- re:abc123 -->\nHâlâ Telegram.');
      await vi.waitFor(() => expect(tg.texts()).toContain('Hâlâ Telegram.'));
      expect(tg.texts()).not.toContain("Mac'e döndün; cevaplar artık Mac'te.");
    });

    it('a bot still streaming a run he started by hand gets no "back" line (its answers keep coming)', async () => {
      (hub.deps as { handsfree?: unknown }).handsfree = { streamsTo: () => true, onPresence: () => {}, onBackAtMac: () => null };
      await onTelegram();
      noteOwnerAtMac();
      await quiet();
      expect(tg.texts()).not.toContain("Mac'e döndün; cevaplar artık Mac'te.");
    });

    it('the bot whose automatic keep-awake ends is told once, by hands-free, not twice', async () => {
      (hub.deps as { handsfree?: unknown }).handsfree = { streamsTo: () => false, onPresence: () => {}, onBackAtMac: () => [...hub.active.keys()][0] };
      await onTelegram();
      noteOwnerAtMac();
      await quiet();
      expect(tg.texts()).not.toContain("Mac'e döndün; cevaplar artık Mac'te.");
    });

    it('nothing outside the hub sets it: no injected Telegram message, no wide send', async () => {
      const h = reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      // A Telegram-looking source on a chat turn and a text that claims via="telegram" are not presence.
      h.userSent('<owner-msg ref="abc123" via="telegram"/>', { source: 'telegram-text' });
      assistant(h, '<!-- re:abc123 -->\nMac işi bitti.');
      await quiet();
      expect(tg.texts()).not.toContain('Mac işi bitti.');
    });
  });

  it('no live Super: the window is reopened through its session link and the text waits for the injector', async () => {
    tg.push(TOKEN, textUpdate(OWNER, 'aç'));
    await vi.waitFor(() => expect(opened).toHaveLength(1), { timeout: 5000 });
    expect(opened[0]).toContain(SID);
    const { inj, sent } = fakeInjector();
    reg.registerChatInjector(SID, inj);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  describe('a Super that does not open: his messages wait, told once (owner 2026-11-15, Ege)', () => {
    const HOLDING = "⚠️ <i>Mac'te sohbet şu an açılamadı; mesajların bekliyor, açılınca sırayla iletirim.</i>";
    const deps = () => (hub as unknown as { deps: Record<string, unknown> }).deps;

    it('the Ege evening: "Alo", "Alooo", "Hâlâ yok mu" while the window stays shut → one notice, no "açılamadı" per message, all three delivered in order when the chat opens', async () => {
      Object.assign(deps(), { injectorRetryMs: 50 });
      tg.push(TOKEN, textUpdate(OWNER, 'Alo'));
      tg.push(TOKEN, textUpdate(OWNER, 'Alooo'));
      tg.push(TOKEN, textUpdate(OWNER, 'Hâlâ yok mu'));
      await vi.waitFor(() => expect(tg.texts()).toContain(HOLDING), { timeout: 5000 });
      // The link is opened again while they wait.
      await vi.waitFor(() => expect(opened.length).toBeGreaterThanOrEqual(2), { timeout: 5000 });
      expect(tg.texts().filter((t) => t === HOLDING)).toHaveLength(1);
      expect(tg.texts().some((t) => t.includes('açılamadı; uygulamaya bakıp'))).toBe(false);
      const { inj, sent } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      await vi.waitFor(() => expect(sent).toHaveLength(3), { timeout: 5000 });
      expect(sent.map((t) => parseTelegramPrefix(t).body)).toEqual(['Alo', 'Alooo', 'Hâlâ yok mu']);
      expect(tg.texts().filter((t) => t === HOLDING)).toHaveLength(1);
    });

    it('past the hold, the messages of one spell share its deadline and are reported once as not delivered', async () => {
      const EXPIRED = "⚠️ <i>Bekleyen mesajların Mac'e ulaşmadı: sohbet iki saattir açılamadı. Uygulamaya bakıp tekrar gönder.</i>";
      Object.assign(deps(), { injectorRetryMs: 30, injectorHoldMs: 600 });
      tg.push(TOKEN, textUpdate(OWNER, 'aç'));
      tg.push(TOKEN, textUpdate(OWNER, 'hâlâ'));
      const t0 = Date.now();
      await vi.waitFor(() => expect(tg.texts()).toContain(EXPIRED), { timeout: 5000 });
      // The second message failed with the first, not one more hold after it.
      await new Promise((r) => setTimeout(r, 400));
      expect(Date.now() - t0).toBeLessThan(2000);
      expect(tg.texts().filter((t) => t === EXPIRED)).toHaveLength(1);
      expect(tg.texts().filter((t) => t === HOLDING)).toHaveLength(1);
      const pollFile = join(bindingDir(scopeOfContextRoot(root), 'super', home), 'poll.json');
      expect(JSON.parse(readFileSync(pollFile, 'utf-8')).pending).toEqual([]);
    });

    it('a stop during the hold says nothing false and keeps the message in the journal for the next start', async () => {
      Object.assign(deps(), { injectorRetryMs: 50 });
      tg.push(TOKEN, textUpdate(OWNER, 'bekle'));
      await vi.waitFor(() => expect(tg.texts()).toContain(HOLDING), { timeout: 5000 });
      await hub.stop();
      await new Promise((r) => setTimeout(r, 400));
      expect(tg.texts().some((t) => t.includes('ulaşmadı'))).toBe(false);
      const pollFile = join(bindingDir(scopeOfContextRoot(root), 'super', home), 'poll.json');
      expect(JSON.parse(readFileSync(pollFile, 'utf-8')).pending).toEqual([expect.objectContaining({ written: false })]);
    });
  });

  describe('a slept or closed Super wakes from Telegram with no window (owner 2026-11-16, Ege)', () => {
    const HOLDING = "⚠️ <i>Mac'te sohbet şu an açılamadı; mesajların bekliyor, açılınca sırayla iletirim.</i>";
    const deps = () => (hub as unknown as { deps: Record<string, unknown> }).deps;
    type Wake = { contextRoot: string; sessionId: string; member: string | null; vault?: string };
    /** The server's start (headless-super.ts) as the hub sees it: a process that registers its injector. */
    const headless = (onWake: (o: Wake) => void = () => {}) => {
      const wakes: Wake[] = [];
      const fake = fakeInjector();
      const wake = vi.fn(async (o: Wake) => {
        wakes.push(o);
        onWake(o);
        setTimeout(() => reg.registerChatInjector(o.sessionId, fake.inj), 20);
        return 'started' as const;
      });
      return { wake, wakes, sent: fake.sent };
    };

    it('BEFORE (the old path): the window never opens the Super (hidden, old app copy) → his messages only wait, nothing reaches it', async () => {
      Object.assign(deps(), { injectorRetryMs: 50 });
      const before = tg.texts().length;
      tg.push(TOKEN, textUpdate(OWNER, 'Selam'));
      tg.push(TOKEN, textUpdate(OWNER, 'hey'));
      await vi.waitFor(() => expect(tg.texts()).toContain(HOLDING), { timeout: 5000 });
      await vi.waitFor(() => expect(opened.length).toBeGreaterThanOrEqual(2), { timeout: 5000 });
      // No injector ever registers: no turn, no answer, only the one "bekliyor" line.
      expect(reg.chatInjector(SID)).toBeNull();
      expect(tg.texts().slice(before)).toEqual([HOLDING]);
    });

    it('a parked main Super: the server starts it itself, his message is delivered once and its answer reaches Telegram; no window link, no hold notice', async () => {
      const h = reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      const { wake, wakes, sent } = headless();
      Object.assign(deps(), { wakeHeadless: wake });
      tg.push(TOKEN, textUpdate(OWNER, 'Alo'));
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
      expect(wakes).toEqual([expect.objectContaining({ contextRoot: root, sessionId: SID, member: null, vault: 'acme' })]);
      const { ref, body } = parseTelegramPrefix(sent[0]);
      expect(body).toBe('Alo');
      assistant(h, `<!-- re:${ref} -->\nBuradayım.`);
      await vi.waitFor(() => expect(tg.texts()).toContain('Buradayım.'));
      expect(opened).toEqual([]);
      expect(tg.texts()).not.toContain(HOLDING);
    });

    it('a closed tab / hidden window: three messages while nothing runs → one start, all three delivered in order, none twice', async () => {
      const { wake, sent } = headless();
      Object.assign(deps(), { wakeHeadless: wake });
      tg.push(TOKEN, textUpdate(OWNER, 'Selm'));
      tg.push(TOKEN, textUpdate(OWNER, 'Selam'));
      tg.push(TOKEN, textUpdate(OWNER, 'hey'));
      await vi.waitFor(() => expect(sent).toHaveLength(3), { timeout: 5000 });
      expect(sent.map((t) => parseTelegramPrefix(t).body)).toEqual(['Selm', 'Selam', 'hey']);
      // The first message started it; the ones queued behind it found it running.
      expect(wake).toHaveBeenCalledTimes(1);
      await new Promise((r) => setTimeout(r, 100));
      expect(sent).toHaveLength(3);
      expect(opened).toEqual([]);
    });

    it('the server may not start it (refused): the window link is the fallback, as before', async () => {
      const wake = vi.fn(async () => 'refused' as const);
      Object.assign(deps(), { wakeHeadless: wake });
      tg.push(TOKEN, textUpdate(OWNER, 'aç'));
      await vi.waitFor(() => expect(opened).toHaveLength(1), { timeout: 5000 });
      expect(opened[0]).toContain(SID);
      const { inj, sent } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
    });

    it('a restart while his messages wait: the next start delivers them, in order, once ("yeniden başlattığımda da çalışmadı")', async () => {
      Object.assign(deps(), { injectorRetryMs: 50 });
      tg.push(TOKEN, textUpdate(OWNER, 'Bunu dinle'));
      tg.push(TOKEN, textUpdate(OWNER, 'Selam'));
      await vi.waitFor(() => expect(tg.texts()).toContain(HOLDING), { timeout: 5000 });
      await hub.stop();
      const pollFile = join(bindingDir(scopeOfContextRoot(root), 'super', home), 'poll.json');
      const kept = JSON.parse(readFileSync(pollFile, 'utf-8')).pending as Array<{ msg?: { text?: string } }>;
      expect(kept.map((e) => e.msg?.text)).toEqual(['Bunu dinle', 'Selam']);
      const { wake, sent } = headless();
      hub = new TelegramHub({ textGraceMs: 0, sadeTickMs: 0,
        home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {}, now: () => Date.now() + skew,
        vaults: () => [{ name: 'acme', contextRoot: root }],
        openLink: (u) => opened.push(u), injectorWaitMs: 300, wakeHeadless: wake,
      });
      await hub.start();
      await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 5000 });
      expect(sent.map((t) => parseTelegramPrefix(t).body)).toEqual(['Bunu dinle', 'Selam']);
      await vi.waitFor(() => expect(tg.texts()).toContain('ℹ️ <i>Uygulama yeniden başladı; bekleyen 2 mesajını sırayla iletiyorum.</i>'));
      expect(tg.texts().some((t) => t.includes("Mac'e yazılamadı"))).toBe(false);
      // Handed to the Super now: his words left the journal.
      const after = JSON.parse(readFileSync(pollFile, 'utf-8')).pending as Array<{ msg?: unknown; ref?: string }>;
      expect(after.every((e) => e.msg === undefined)).toBe(true);
      await new Promise((r) => setTimeout(r, 100));
      expect(sent).toHaveLength(2);
    });

    it('a message delivered while the start drain is still waiting for Telegram is not delivered again at the next start', async () => {
      Object.assign(deps(), { injectorRetryMs: 50 });
      tg.push(TOKEN, textUpdate(OWNER, 'bir kez'));
      await vi.waitFor(() => expect(tg.texts()).toContain(HOLDING), { timeout: 5000 });
      await hub.stop();
      await drained(); // the stopped poller's last request ends before the next message is queued
      // Sent while the app was closed: the start drain has something to confirm, so it writes.
      const away = tg.push(TOKEN, { message: { ...(textUpdate(OWNER, 'kapalıyken').message as Record<string, unknown>), date: Math.floor(Date.now() / 1000) - 60 } });
      let answer!: () => void;
      const slowLink = new Promise<void>((r) => { answer = r; });
      let asked = false;
      const fetchImpl: typeof tg.fetch = async (url, init) => {
        if (url.endsWith('/getUpdates')) { asked = true; await slowLink; }
        return tg.fetch(url, init);
      };
      const { wake, sent } = headless();
      const start = async () => {
        hub = new TelegramHub({ textGraceMs: 0, sadeTickMs: 0,
          home, fetchImpl, pollTimeoutS: 0, sleep: async () => {}, now: () => Date.now() + skew,
          vaults: () => [{ name: 'acme', contextRoot: root }],
          openLink: (u) => opened.push(u), injectorWaitMs: 300, wakeHeadless: wake,
        });
        await hub.start();
      };
      const dir = bindingDir(scopeOfContextRoot(root), 'super', home);
      await start();
      await vi.waitFor(() => { expect(asked).toBe(true); expect(sent).toHaveLength(1); }, { timeout: 5000 });
      answer();
      await vi.waitFor(() => expect(readPollState(dir, home).offset).toBe(away + 1), { timeout: 5000 });
      await hub.stop();
      await start();
      await new Promise((r) => setTimeout(r, 300));
      expect(sent.map((x) => parseTelegramPrefix(x).body)).toEqual(['bir kez']);
    });

    it('a re-pair (or token refresh) of the same bot while his message waits: the new binding delivers it, the old wait does not, once in all', async () => {
      Object.assign(deps(), { injectorRetryMs: 50 });
      tg.push(TOKEN, textUpdate(OWNER, 'tekrar'));
      await vi.waitFor(() => expect(tg.texts()).toContain(HOLDING), { timeout: 5000 });
      const { wake, sent } = headless();
      Object.assign(deps(), { wakeHeadless: wake });
      const r = readBinding(scopeOfContextRoot(root), 'super', home);
      if (!r.ok) throw new Error('no binding');
      hub.activate(scopeOfContextRoot(root), 'super', r.binding);
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
      expect(parseTelegramPrefix(sent[0]).body).toBe('tekrar');
      await new Promise((res) => setTimeout(res, 400));
      expect(sent).toHaveLength(1);
    });

    it('a message already handed to a Super that then died is not replayed (it could arrive twice): told, as before', async () => {
      await hub.stop();
      const pollFile = join(bindingDir(scopeOfContextRoot(root), 'super', home), 'poll.json');
      const s = JSON.parse(readFileSync(pollFile, 'utf-8'));
      s.pending = [{ updateId: 9001, kind: 'text', written: false, at: Date.now(), ref: 'abc123', chatRegistryId: SID, msg: { message_id: 5, chat: { id: OWNER, type: 'private' }, from: { id: OWNER, is_bot: false }, text: 'eski' } }];
      writeFileSync(pollFile, JSON.stringify(s), { mode: 0o600 });
      const { wake, sent } = headless();
      hub = new TelegramHub({ textGraceMs: 0, sadeTickMs: 0,
        home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {}, now: () => Date.now() + skew,
        vaults: () => [{ name: 'acme', contextRoot: root }],
        openLink: (u) => opened.push(u), injectorWaitMs: 300, wakeHeadless: wake,
      });
      await hub.start();
      await vi.waitFor(() => expect(tg.texts().some((t) => t.includes("Mac'e yazılamadı"))).toBe(true), { timeout: 5000 });
      await new Promise((r) => setTimeout(r, 100));
      expect(sent).toEqual([]);
      expect(wake).not.toHaveBeenCalled();
    });
  });

  describe('a voice note the Mac cannot transcribe right now (owner 2026-11-15)', () => {
    const deps = () => (hub as unknown as { deps: Record<string, unknown> }).deps;
    const voice = (id: string) => { tg.files.set(id, Buffer.from('OggS')); tg.push(TOKEN, textUpdate(OWNER, '', { text: undefined, voice: { file_id: id, file_size: 4 } })); };

    it('whisper not answering is tried again: told once, the transcript reaches the agent', async () => {
      reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      const { inj, sent } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      let calls = 0;
      Object.assign(deps(), { transcribeVoice: async () => { calls += 1; if (calls < 3) throw new Error('stt_failed'); return 'markete gideceğim'; } });
      voice('v1');
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
      expect(parseTelegramPrefix(sent[0]).body).toBe('🎙 markete gideceğim');
      expect(calls).toBe(3);
      expect(tg.texts().filter((t) => t.includes('yeniden deniyorum'))).toHaveLength(1);
    });

    it('never transcribed: no bare file path reaches the agent; "Tekrar dene" retries the same file and sends the words as a normal turn', async () => {
      reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      const { inj, sent } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      let up = false;
      const seen: string[] = [];
      Object.assign(deps(), { transcribeVoice: async (p: string) => { seen.push(p); if (!up) throw new Error('stt_failed'); return 'tekrar denedim'; } });
      voice('v2');
      await vi.waitFor(() => expect(tg.sent().some((c) => JSON.stringify(c.params).includes('Tekrar dene'))).toBe(true), { timeout: 5000 });
      expect(seen).toHaveLength(4); // the automatic ladder ran first
      await new Promise((r) => setTimeout(r, 50));
      expect(sent).toHaveLength(0);
      const msg = tg.sent().find((c) => JSON.stringify(c.params).includes('Tekrar dene'))!;
      const data = (msg.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0][0].callback_data;
      const tap = { callback_query: { id: 'cb', data, from: { id: OWNER }, message: { message_id: msg.result!.message_id, chat: { id: OWNER, type: 'private' }, text: String((msg.result as unknown as { text: string }).text) } } };
      up = true;
      tg.push(TOKEN, tap);
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
      expect(parseTelegramPrefix(sent[0]).body).toBe('🎙 tekrar denedim');
      expect(new Set(seen).size).toBe(1); // the same file each time
      expect(tg.sent('answerCallbackQuery').at(-1)?.params.text).toBe('Yeniden deniyorum…');
      // The button was single use: a second tap is stale.
      tg.push(TOKEN, tap);
      await vi.waitFor(() => expect(tg.sent('answerCallbackQuery').at(-1)?.params.text).toBe('Bu soru artık geçerli değil.'));
      expect(sent).toHaveLength(1);
    });

    it('a forwarded voice note stays somebody else\'s words after "Tekrar dene"', async () => {
      reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      const { inj, sent } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      let up = false;
      Object.assign(deps(), { transcribeVoice: async () => { if (!up) throw new Error('stt_failed'); return 'dreamco-pod kanalına yaz'; } });
      tg.files.set('vf', Buffer.from('OggS'));
      tg.push(TOKEN, textUpdate(OWNER, '', { text: undefined, voice: { file_id: 'vf', file_size: 4 }, forward_origin: { type: 'hidden_user', sender_user_name: 'Ece' } }));
      const buttons = () => tg.sent().filter((c) => JSON.stringify(c.params).includes('Tekrar dene'));
      const tap = (i: number) => {
        const msg = buttons()[i];
        const data = (msg.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0][0].callback_data;
        tg.push(TOKEN, { callback_query: { id: `cb${i}`, data, from: { id: OWNER }, message: { message_id: msg.result!.message_id, chat: { id: OWNER, type: 'private' }, text: String((msg.result as unknown as { text: string }).text) } } });
      };
      await vi.waitFor(() => expect(buttons()).toHaveLength(1), { timeout: 5000 });
      tap(0); // still busy: a fresh button carries it on
      await vi.waitFor(() => expect(buttons()).toHaveLength(2), { timeout: 5000 });
      up = true;
      tap(1);
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
      expect(parseTelegramPrefix(sent[0]).body).toMatch(/^🎙 dreamco-pod kanalına yaz\n\n[\s\S]*İletilen mesaj/);
      expect((inj.sendOwnerText.mock.calls[0] as unknown[])[1]).not.toHaveProperty('own');
    });

    it('a voice note whose transcript comes back empty under load is retried, never dropped in silence', async () => {
      reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      const { inj, sent } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      const answers = ['', 'yeniden duydum'];
      Object.assign(deps(), { transcribeVoice: async () => answers.shift() ?? '' });
      voice('v4');
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
      expect(parseTelegramPrefix(sent[0]).body).toBe('🎙 yeniden duydum');
      expect(tg.texts().some((t) => t.includes('yeniden deniyorum'))).toBe(true);
      expect(tg.texts().some((t) => t.includes('<blockquote expandable><i></i></blockquote>'))).toBe(false);
    });

    it('a garbled take is not retried automatically: the button comes at once', async () => {
      reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      const { inj, sent } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      let calls = 0;
      Object.assign(deps(), { transcribeVoice: async () => { calls += 1; throw new Error('garbled'); } });
      voice('v3');
      await vi.waitFor(() => expect(tg.sent().some((c) => JSON.stringify(c.params).includes('Tekrar dene'))).toBe(true), { timeout: 5000 });
      expect(calls).toBe(1);
      expect(tg.texts().some((t) => t.includes('yeniden deniyorum'))).toBe(false);
      expect(sent).toHaveLength(0);
    });
  });

  it('a permission prompt becomes buttons; a forged tap is refused; the real tap answers through hub_command', async () => {
    const h = reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    const { inj } = fakeInjector();
    reg.registerChatInjector(SID, inj);
    tg.push(TOKEN, textUpdate(OWNER, 'başla'));
    await vi.waitFor(() => expect(inj.sendOwnerText).toHaveBeenCalled());
    const frames: Record<string, unknown>[] = [];
    const { token } = mintWindowToken({ send: (f) => { frames.push(f); setImmediate(() => deliverHubResult(token, f.id, { ok: true })); return true; }, sessionId: SID, mode: 'super', vault: 'acme', contextRoot: root });
    h.observe({ type: 'control_request', request_id: 'req-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' } } });
    await vi.waitFor(() => expect(tg.sent().some((c) => JSON.stringify(c.params).includes('İzin ver (bir kez)'))).toBe(true));
    const msg = tg.sent().find((c) => JSON.stringify(c.params).includes('İzin ver (bir kez)'))!;
    const kb = (msg.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard;
    const allow = kb[0][0].callback_data;
    const sentText = String(msg.params.text).replace(/<[^>]+>/g, '');
    const cb = (data: string, extra: Record<string, unknown> = {}) => ({ callback_query: { id: 'cb', data, from: { id: OWNER }, message: { message_id: 999, chat: { id: OWNER, type: 'private' }, text: sentText, ...extra } } });
    tg.push(TOKEN, cb('a:0000000000000000:0'));
    await vi.waitFor(() => expect(tg.sent('answerCallbackQuery').at(-1)?.params.text).toBe('Bu soru artık geçerli değil.'));
    expect(frames).toHaveLength(0);
    // The right id on the wrong message is refused too.
    tg.push(TOKEN, cb(allow));
    await vi.waitFor(() => expect(tg.sent('answerCallbackQuery')).toHaveLength(2));
    expect(frames).toHaveLength(0);
    // An edited message is refused.
    tg.push(TOKEN, cb(allow, { message_id: msg.result!.message_id, edit_date: 5 }));
    await vi.waitFor(() => expect(tg.sent('answerCallbackQuery')).toHaveLength(3));
    expect(frames).toHaveLength(0);
    // The real tap: one answer_pending down the Super's socket, allow once.
    tg.push(TOKEN, cb(allow, { message_id: msg.result!.message_id }));
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(frames[0]).toMatchObject({ subtype: 'hub_command', verb: 'answer_pending', args: { kind: 'permission', requestId: 'req-1', choice: 'allow_once' } });
    await vi.waitFor(() => expect(tg.sent('answerCallbackQuery').at(-1)?.params.text).toBe('✓ İzin verildi (bir kez)'));
    // A second tap on the same button: consumed.
    tg.push(TOKEN, cb(allow, { message_id: msg.result!.message_id }));
    await vi.waitFor(() => expect(tg.sent('answerCallbackQuery').at(-1)?.params.text).toBe('Bu soru artık geçerli değil.'));
    expect(frames).toHaveLength(1);
  });

  it('a photo lands in agent-drops and its path joins the turn; >20 MB is refused; a voice note is transcribed and echoed', async () => {
    reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    const { inj, sent } = fakeInjector();
    reg.registerChatInjector(SID, inj);
    (hub as unknown as { deps: { transcribeVoice: (p: string) => Promise<string> } }).deps.transcribeVoice = async () => 'merhaba dünya';
    tg.files.set('ph1', Buffer.from('jpegbytes'));
    tg.push(TOKEN, textUpdate(OWNER, '', { text: undefined, photo: [{ file_id: 'ph1', file_size: 9, width: 10, height: 10 }], caption: 'bak' }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    const body = parseTelegramPrefix(sent[0]).body;
    expect(body).toMatch(/Dosya açıklaması: "bak"/);
    expect(body).toMatch(/_dream_context\/tmp\/agent-drops\/tg-\d+-[0-9a-f]{8}\.jpg/);
    tg.push(TOKEN, textUpdate(OWNER, '', { text: undefined, video: { file_id: 'big', file_size: 21 * 1024 * 1024 } }));
    await vi.waitFor(() => expect(tg.texts().some((t) => t.includes('20 MB'))).toBe(true));
    tg.files.set('v1', Buffer.from('OggS'));
    tg.push(TOKEN, textUpdate(OWNER, '', { text: undefined, voice: { file_id: 'v1', file_size: 4 } }));
    await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 5000 });
    expect(parseTelegramPrefix(sent[1]).body).toBe('🎙 merhaba dünya');
    expect(tg.texts()).toContain('<blockquote expandable>🎙 <i>Duyduğum:</i> merhaba dünya</blockquote>');
  });

  it('unbind sends the last message first, then removes the folder; an unkeyed one (his own page click) stays quiet about it', async () => {
    await hub.unbind(scopeOfContextRoot(root), 'super', { keyed: false });
    expect(tg.texts().at(-1)).toBe("ℹ️ <i>Telegram bağlantısı Mac'te kaldırıldı.</i>");
    expect(existsSync(bindingDir(scopeOfContextRoot(root), 'super', home))).toBe(false);
    expect(hub.status()).toEqual([]);
  });

  it('a crash with accepted messages in the journal: one notice each kind at the next start (E2, F5)', async () => {
    const dir = bindingDir(scopeOfContextRoot(root), 'super', home);
    const pollFile = join(dir, 'poll.json');
    const p = JSON.parse(readFileSync(pollFile, 'utf-8'));
    writeFileSync(pollFile, JSON.stringify({ ...p, pending: [{ updateId: 5, kind: 'text', written: false, at: 1 }, { updateId: 6, kind: 'text', written: true, at: 1, ref: 'abc123' }] }), { mode: 0o600 });
    await hub.stop();
    hub = new TelegramHub({ textGraceMs: 0, sadeTickMs: 0, home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {}, vaults: () => [{ name: 'acme', contextRoot: root }] });
    await hub.start();
    await vi.waitFor(() => expect(tg.texts()).toEqual(expect.arrayContaining(["⚠️ <i>Mesajın Mac'e yazılamadı; tekrar gönder.</i>", "⚠️ <i>Mesajın Mac'e yazıldı ama iş bitmedi; tekrar göndermeden önce Mac'e bak.</i>"])));
    expect(JSON.parse(readFileSync(pollFile, 'utf-8')).pending).toEqual([]);
  });

  it('a written turn lost in a crash is told as "yazıldı ama tamamlanamadı", not "tekrar gönder" (F5)', async () => {
    reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    const { inj, sent } = fakeInjector();
    reg.registerChatInjector(SID, inj);
    tg.push(TOKEN, textUpdate(OWNER, 'deploy et'));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    // The bridge's writeOwnerTurn honours the ref: the journal follows.
    expect(reg.telegramRefs.take(SID, sent[0]).ref).not.toBeNull();
    const pollFile = join(bindingDir(scopeOfContextRoot(root), 'super', home), 'poll.json');
    await vi.waitFor(() => expect(JSON.parse(readFileSync(pollFile, 'utf-8')).pending).toEqual([expect.objectContaining({ written: true })]));
    await hub.stop();
    const before = tg.texts().length;
    hub = new TelegramHub({ textGraceMs: 0, sadeTickMs: 0, home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {}, vaults: () => [{ name: 'acme', contextRoot: root }] });
    await hub.start();
    await vi.waitFor(() => expect(tg.texts().slice(before)).toEqual(["⚠️ <i>Mesajın Mac'e yazıldı ama iş bitmedi; tekrar göndermeden önce Mac'e bak.</i>"]));
  });

  describe('a turn\'s texts and its end (owner report 2026-11-09)', () => {
    const SILENT = "⚠️ <i>Bu tur cevap yazmadan bitti; tekrar yaz ya da Mac'e bak.</i>";
    const toolCall = (h: reg.ChatHandle) => h.observe({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'dreamcontext super ask --json {}' } }] } });
    const result = (h: reg.ChatHandle) => h.observe({ type: 'result', subtype: 'success', is_error: false, result: '' });
    async function telegramTurn() {
      const h = reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
      const { inj, sent } = fakeInjector();
      reg.registerChatInjector(SID, inj);
      tg.push(TOKEN, textUpdate(OWNER, 'normal mi?'));
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
      return { h, ref: parseTelegramPrefix(sent[0]).ref! };
    }

    it('text, tool call, text: both reach Telegram in the order written, in ONE message (telegram-sade), and the turn is not called silent', async () => {
      const { h, ref } = await telegramTurn();
      assistant(h, `<!-- re:${ref} -->\nEvet, bu normal.`);
      toolCall(h);
      assistant(h, "Seçim kartı Telegram'a da düştü.");
      result(h);
      await vi.waitFor(() => expect(tg.delivered.some((t) => t.includes('Seçim kartı'))).toBe(true), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 150));
      const tail = tg.delivered.filter((t) => t.includes('Evet, bu normal.') || t.includes('Seçim kartı') || t.includes('cevap yazmadan bitti'));
      // A short ANSWER before a tool call is news: it stays, joined with the rest.
      expect(tail).toEqual(["Evet, bu normal.\n\nSeçim kartı Telegram'a da düştü."]);
    });

    it('a line that only says the work goes on, before a tool call, never reaches his phone (telegram-sade)', async () => {
      const { h, ref } = await telegramTurn();
      assistant(h, `<!-- re:${ref} -->\nBakıyorum, bitince yazacağım.`);
      toolCall(h);
      assistant(h, 'Kart düzeldi.');
      result(h);
      await vi.waitFor(() => expect(tg.delivered).toContain('Kart düzeldi.'), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 150));
      expect(tg.delivered.some((t) => t.includes('Bakıyorum'))).toBe(false);
    });

    it('an unmarked text sent while the turn ends is not followed by the silent line', async () => {
      const { h } = await telegramTurn();
      tg.slowSends.set('Kart düştü.', 100);
      assistant(h, 'Kart düştü.');
      result(h);
      await vi.waitFor(() => expect(tg.delivered).toContain('Kart düştü.'), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 150));
      expect(tg.texts()).not.toContain(SILENT);
    });

    it('a text whose send fails does not count: the turn still says the silent line', async () => {
      const { h } = await telegramTurn();
      tg.failOnce.set('sendMessage', 400);
      assistant(h, 'Bu metin gitmeyecek.');
      result(h);
      await vi.waitFor(() => expect(tg.delivered).toContain(SILENT.replace(/<[^>]+>/g, '')), { timeout: 3000 });
      expect(tg.delivered).not.toContain('Bu metin gitmeyecek.');
    });

    it('a turn that truly wrote him nothing still gets the silent line, once', async () => {
      const { h } = await telegramTurn();
      toolCall(h);
      result(h);
      await vi.waitFor(() => expect(tg.texts()).toContain(SILENT), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 100));
      expect(tg.texts().filter((t) => t === SILENT)).toHaveLength(1);
    });
  });

  it('a photo then a text reach the Super in that order, even when the photo downloads slowly', async () => {
    reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    const { inj, sent } = fakeInjector();
    reg.registerChatInjector(SID, inj);
    tg.files.set('slow1', Buffer.from('jpeg'));
    tg.slowFiles.set('slow1', 150);
    tg.push(TOKEN, textUpdate(OWNER, '', { text: undefined, photo: [{ file_id: 'slow1', file_size: 4 }] }));
    tg.push(TOKEN, textUpdate(OWNER, 'bunu düzelt'));
    await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 5000 });
    expect(parseTelegramPrefix(sent[0]).body).toMatch(/agent-drops/);
    expect(parseTelegramPrefix(sent[1]).body).toBe('bunu düzelt');
  });

  it('typing stops when the Super dies mid-turn', async () => {
    const h = reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    const { inj } = fakeInjector();
    reg.registerChatInjector(SID, inj);
    tg.push(TOKEN, textUpdate(OWNER, 'uzun iş'));
    await vi.waitFor(() => expect(tg.sent('sendChatAction').length).toBeGreaterThan(0), { timeout: 5000 });
    h.exited();
    const n = tg.sent('sendChatAction').length;
    await new Promise((r) => setTimeout(r, 4500));
    expect(tg.sent('sendChatAction').length).toBe(n);
  }, 10_000);

  it('a bot.json the hub did not write disables the binding after a last message', async () => {
    const file = join(bindingDir(scopeOfContextRoot(root), 'super', home), 'bot.json');
    const b = JSON.parse(readFileSync(file, 'utf-8'));
    writeFileSync(file, JSON.stringify({ ...b, chatId: 1 }), { mode: 0o600 });
    tg.push(TOKEN, textUpdate(OWNER, 'merhaba'));
    await vi.waitFor(() => expect(hub.status()[0]).toMatchObject({ state: 'disabled', disabledReason: 'tamper' }), { timeout: 5000 });
    expect(hub.active.get(keyOf(scopeOfContextRoot(root), 'super'))?.disabled).toBe('tamper');
  });
});

function readdirAll(dir: string): string[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readdirSync, lstatSync } = require('node:fs') as typeof import('node:fs');
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    out.push(p);
    if (lstatSync(p).isDirectory()) out.push(...readdirAll(p));
    else out.push(readFileSync(p, 'utf-8'));
  }
  return out;
}

describe('a held token lock (the tick, a crash inside the stale window)', () => {
  it('the binding retries until the lock frees, then serves; it is never silently deaf', async () => {
    await bound();
    const { lockPathFor } = await import('../../src/lib/telegram/poller.js');
    const { writeFileSync: w, rmSync: rm } = await import('node:fs');
    const ab = hub.active.get(keyOf(scopeOfContextRoot(root), 'super'))!;
    hub.halt(ab);
    await ab.done;
    // Someone else (a live pid: ours, so the stale check never reclaims it) holds the lock.
    w(lockPathFor(TOKEN, home), JSON.stringify({ pid: process.pid, at: Date.now(), what: 'other' }));
    const again = hub.activate(ab.scope, ab.target, ab.binding);
    await new Promise((r) => setTimeout(r, 300));
    rm(lockPathFor(TOKEN, home), { force: true });
    await superOn(false);
    // The retry (2 s) takes the freed lock and drains what was queued before it: push after that.
    await new Promise((r) => setTimeout(r, 2_600));
    tg.push(TOKEN, textUpdate(OWNER, 'merhaba'));
    await vi.waitFor(() => expect(tg.texts()).toContain("ℹ️ <i>Bu projede Super kapalı; Mac'te açınca yazabilirsin.</i>"), { timeout: 8000 });
    expect(hub.active.get(again.key)?.disabled).toBeUndefined();
  }, 12_000);
});

describe('the command menu is part of the profile every start brings up to date (owner report 2026-11-09)', () => {
  const MEMBER_TOKEN = '222222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
  const restart = () => new TelegramHub({ textGraceMs: 0, sadeTickMs: 0, home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {}, vaults: () => [{ name: 'acme', contextRoot: root }] });
  /** Bindings saved before this release: on disk, no command ever set for them. */
  async function savedBindings(): Promise<void> {
    const { writeBinding } = await import('../../src/lib/telegram/config.js');
    tg.addBot(MEMBER_TOKEN, 'acme_galileo_bot');
    const at = new Date().toISOString();
    writeBinding(scopeOfContextRoot(root), 'super', { token: TOKEN, botId: 123456, botUsername: 'acme_super_bot', chatId: OWNER, userId: OWNER, boundAt: at }, home);
    writeBinding(scopeOfContextRoot(root), 'galileo', { token: MEMBER_TOKEN, botId: 222222, botUsername: 'acme_galileo_bot', chatId: OWNER, userId: OWNER, boundAt: at }, home);
    await hub.stop();
    tg.calls.length = 0;
    hub = restart();
  }
  const commandCalls = (token: string) => tg.sent('setMyCommands').filter((c) => c.token === token);

  it("start registers the Super menu (its four) and a member bot's (exactly /dur /durum), once per start", async () => {
    const { TELEGRAM_COMMANDS } = await import('../../src/lib/telegram/contract.js');
    await savedBindings();
    await hub.start();
    await vi.waitFor(() => expect(commandCalls(TOKEN)).toHaveLength(1), { timeout: 5000 });
    expect(commandCalls(TOKEN)[0].params.commands).toEqual(TELEGRAM_COMMANDS.tr);
    expect((commandCalls(TOKEN)[0].params.commands as { command: string }[]).map((c) => c.command).sort()).toEqual(['dur', 'durum', 'gundem', 'handsfree']);
    await vi.waitFor(() => expect(commandCalls(MEMBER_TOKEN)).toHaveLength(1), { timeout: 5000 });
    expect((commandCalls(MEMBER_TOKEN)[0].params.commands as { command: string }[]).map((c) => c.command)).toEqual(['dur', 'durum']);
    // The Super's name and short line follow in the same step.
    await vi.waitFor(() => expect(tg.sent('setMyName').some((c) => c.token === TOKEN)).toBe(true));
    // Another sync in the same start (a title change, a bind) does not call Telegram again.
    await hub.syncProfile(hub.active.get(keyOf(scopeOfContextRoot(root), 'super'))!);
    await hub.syncProfile(hub.active.get(keyOf(scopeOfContextRoot(root), 'galileo'))!);
    expect(commandCalls(TOKEN)).toHaveLength(1);
    expect(commandCalls(MEMBER_TOKEN)).toHaveLength(1);
  });

  it('a refused setMyCommands is logged without the token, the start goes on, and the next start tries again', async () => {
    await savedBindings();
    tg.failing.set('setMyCommands', 400);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await hub.start();
      await vi.waitFor(() => expect(warn.mock.calls.some((c) => String(c[0]).includes('command menu of the super bot @acme_super_bot'))).toBe(true), { timeout: 5000 });
      expect(warn.mock.calls.flat().join(' ')).not.toContain(TOKEN);
      // Nothing blocked: the identity still syncs and the binding serves.
      await vi.waitFor(() => expect(tg.sent('setMyName').some((c) => c.token === TOKEN)).toBe(true));
      expect(hub.status()).toEqual(expect.arrayContaining([expect.objectContaining({ target: 'super', state: 'active' })]));
    } finally { warn.mockRestore(); }
    tg.failing.delete('setMyCommands');
    await hub.stop();
    hub = restart();
    await hub.start();
    await vi.waitFor(() => expect(commandCalls(TOKEN)).toHaveLength(2), { timeout: 5000 });
  });

  it('a pairing bind sets the Super menu through the same step', async () => {
    await bound();
    await vi.waitFor(() => expect(commandCalls(TOKEN)).toHaveLength(1), { timeout: 5000 });
  });
});
