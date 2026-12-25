/**
 * Hands-free from Telegram (plan "Hands-free from Telegram", B5, C3, D2, D3, E3, E4, F3; W2 lane B).
 *
 *  - `/handsfree` on the Super's bot: two buttons, **Yalnız Telegram** (power only: lid closed,
 *    no tunnel) and **Telegram + telefon linki** (today's hands-free for THIS project; the bot
 *    sends the BARE origin, sign-in by passphrase). `/handsfree kapat` ends what it started.
 *  - Streaming is DERIVED, never stored: the live session is on and its `startedVia` names this
 *    binding. A Mac- or HTTP-started run has none and never streams.
 *  - Every end of a Telegram-started run is told once: "Hands-free kapandı: <neden>" (+ "(anahtarsız
 *    istek)" only for an HTTP stop without the owner key; a Mac-panel stop reads "Mac'ten
 *    kapatıldı"). Battery floor and heat are relayed; a new tunnel origin is re-sent.
 *  - Losing the binding that started Telegram-only hands-free ends it (C3, D3).
 *  - On Telegram, by itself (owner 2026-11-09): an authorized owner message to the Super's bot
 *    (the hub's presence fact, `onPresence`) starts power-only hands-free marked `auto` when
 *    nothing is on; it ends by itself ONLY when he types a message on the Mac in ANY dreamcontext
 *    chat, any project (`onBackAtMac`, `lib/telegram/back-at-mac.ts`; the keyboard, the mouse,
 *    the Telegram desktop app or the phone link never end it).
 *  - Manual hands-free is never automatic: a run started by the `/handsfree` buttons (either
 *    channel), the Mac panel or the phone link ends only by hand or `/handsfree kapat`.
 * Only the hub (after an authorized tap or message) starts hands-free with `startedVia`; no CLI
 * or HTTP path.
 */
import { both } from '../../lib/telegram/both.js';
import type { ButtonRecord, HandsfreeEvent, StartedVia } from '../../lib/telegram/contract.js';
import type { MacStatus } from '../../lib/handsfree/mac/contract.js';
import { LINES, keyOf, type BindingKey, type HubHandsfree, type TelegramHub } from './hub.js';
import { langOf } from '../rooms/owner-lang.js';

/** What the adapter needs of the live Mac session (`macSession()`), injectable for tests. */
export interface HandsfreeSessionLike {
  isOn(): boolean;
  readonly startedVia: StartedVia | null;
  readonly channel: 'telegram' | 'full' | null;
  startPowerOnly(v: StartedVia): Promise<MacStatus>;
  start(o: { vaults?: string[]; startedVia?: StartedVia }): Promise<MacStatus>;
  stop(o?: { reason?: string; keyed?: boolean }): Promise<void>;
  onEvent(fn: (e: HandsfreeEvent) => void): () => void;
  status(): { url: string | null; openedBy?: 'mac' | 'phone' | 'pairing' | null };
}

/** Ends the owner caused himself: no line. */
// 'failed' = a start that did not open: the caller that started it says so once, an ending line would double it (and repeat on every automatic retry).
const OWN_ENDS = new Set(['mac', 'telegram', 'back', 'failed']);

const REASONS = both<Record<string, string>>({
  tr: {
    mac: "Mac'ten kapatıldı",
    http: 'istekle kapatıldı',
    telegram: "Telegram'dan kapatıldı",
    tunnel: 'telefon bağlantısı koptu',
    binding_lost: 'Telegram bağlantısı kaldırıldı',
    shutdown: 'uygulama kapandı',
    crash: 'uygulama beklenmedik şekilde kapandı',
    failed: 'açılamadı',
  },
  en: {
    mac: 'turned off on the Mac',
    http: 'turned off by a request',
    telegram: 'turned off on Telegram',
    tunnel: 'the phone connection dropped',
    binding_lost: 'the Telegram connection was removed',
    shutdown: 'the app quit',
    crash: 'the app quit unexpectedly',
    failed: "couldn't be opened",
  },
});

export const HF_LINES = both({
  tr: {
    onlyTelegram: 'Yalnız Telegram',
    withLink: 'Telegram + telefon linki',
    alreadyOn: 'Hands-free zaten açık.',
    notStarted: "Hands-free açılamadı; Mac'e bakıp tekrar dene.",
    offer: 'Hands-free nasıl açılsın?',
    macOn: "Hands-free Mac'ten açık, cevaplar Telegram'a gelmiyor; Telegram'a almak için önce Mac'te kapatıp /handsfree yaz.",
    phoneOn: "Hands-free telefondaki uygulamadan açıldı; kapatmak için Mac'te Dönüş'e bas.",
    notSetup: "Hands-free için önce Mac'te bir kez kurulum gerekli; Mac'te hands-free ayarlarını aç.",
    telegramOn: "Hands-free açık: Mac kapağı kapalıyken de çalışır, bütün cevaplar buraya gelir.",
    linkOn: (origin: string) => `Hands-free açık, cevaplar buraya da gelir. Telefon linki: ${origin} (şifreni yalnız bu adrese yaz).`,
    newLink: (origin: string) => `Telefon linki değişti: ${origin} (şifreni yalnız bu adrese yaz).`,
    notOn: "Hands-free'yi buradan açmadın; kapatmak için Mac'e bak.",
    ended: (why: string, keyed: boolean) => `Hands-free kapandı: ${why}${keyed ? '' : ' (anahtarsız istek)'}; Mac artık uyuyabilir.`,
    battery: 'Pil düşük; Mac uyuyabilir, işler durabilir.',
    heat: 'Mac çok ısındı; işler yavaşlayabilir.',
    noGrant: "Mac'i uyanık tutamıyorum; izni Mac'te vermen gerekiyor.",
  },
  en: {
    onlyTelegram: 'Telegram only',
    withLink: 'Telegram + phone link',
    alreadyOn: 'Hands-free is already on.',
    notStarted: "Hands-free couldn't be turned on; check the Mac and try again.",
    offer: 'How should hands-free open?',
    macOn: 'Hands-free is on from the Mac, so answers do not come to Telegram; to get them here, turn it off on the Mac first, then write /handsfree.',
    phoneOn: 'Hands-free was turned on from the phone app; to turn it off, press Return on the Mac.',
    notSetup: 'Hands-free needs a one-time setup on the Mac first; open the hands-free settings there.',
    telegramOn: 'Hands-free is on: the Mac keeps working with its lid closed, and every answer comes here.',
    linkOn: (origin: string) => `Hands-free is on, answers come here too. Phone link: ${origin} (enter your password only at this address).`,
    newLink: (origin: string) => `The phone link changed: ${origin} (enter your password only at this address).`,
    notOn: "You didn't turn hands-free on from here; check the Mac to turn it off.",
    ended: (why: string, keyed: boolean) => `Hands-free ended: ${why}${keyed ? '' : ' (request without a key)'}; the Mac can sleep now.`,
    battery: 'Battery is low; the Mac may sleep and work may stop.',
    heat: 'The Mac is very hot; work may slow down.',
    noGrant: "I can't keep the Mac awake; you need to give the permission on the Mac.",
  },
});

export interface HandsfreeAdapterOpts {
}

export function handsfreeAdapter(session: () => HandsfreeSessionLike, opts: HandsfreeAdapterOpts = {}): HubHandsfree & { wire(hub: TelegramHub): () => void } {
  const matches = (v: StartedVia | null | undefined, scope: string, target: string) => !!v && v.scope === scope && v.target === target;
  /** Bindings already told the sleep permission is missing (once per process). */
  const noGrantTold = new Set<string>();
  let arming = false;
  /** The binding whose automatic run is starting right now. */
  let armingKey: BindingKey | null = null;
  /** He came back to the Mac while the run was still starting: end it once it is on. */
  let backWhileArming = false;
  /** The live run is one the hub started by itself (never one started by hand). */
  const autoRun = () => {
    const s = session();
    return s.isOn() && s.channel === 'telegram' && s.startedVia?.auto === true;
  };
  const endAuto = async () => {
    if (autoRun()) await session().stop({ reason: 'back', keyed: true });
  };
  return {
    onBackAtMac() {
      if (arming) { backWhileArming = true; return armingKey; }
      const v = session().startedVia;
      if (!autoRun() || !v) return null;
      void endAuto().catch(() => {});
      return keyOf(v.scope, v.target);
    },

    onPresence(hub: TelegramHub, key: BindingKey, via: 'telegram') {
      const ab = hub.active.get(key);
      if (!ab || ab.target !== 'super' || via !== 'telegram') return;
      const s = session();
      if (s.isOn() || arming) return;
      arming = true;
      armingKey = key;
      backWhileArming = false;
      void s.startPowerOnly({ scope: ab.scope, target: ab.target, auto: true })
        .then(async () => {
          arming = false;
          if (backWhileArming) { backWhileArming = false; await endAuto(); }
        })
        .catch(async (err) => {
          backWhileArming = false;
          const code = (err as { code?: string }).code;
          if ((code === 'mac_not_setup' || code === 'mac_sudo_missing') && !noGrantTold.has(key)) {
            noGrantTold.add(key);
            await hub.notice(ab, 'warn', HF_LINES[langOf(ab)].noGrant, true);
          }
        })
        .finally(() => { arming = false; });
    },

    streamsTo(scope, target) {
      const s = session();
      return s.isOn() && matches(s.startedVia, scope, target);
    },

    /** Any run on, however it started: the owner is away (`hub.ownerAway`). */
    isOn() {
      return session().isOn();
    },

    async onCommand(hub: TelegramHub, key: BindingKey, update: Record<string, unknown>) {
      const ab = hub.active.get(key);
      const text = String((update.message as { text?: unknown } | undefined)?.text ?? '').trim();
      if (!ab || ab.target !== 'super' || !/^\/handsfree(?:@\w+)?(?:\s|$)/i.test(text)) return false;
      const s = session();
      if (/\bkapat\b/i.test(text)) {
        if (s.isOn() && matches(s.startedVia, ab.scope, ab.target)) await s.stop({ reason: 'telegram', keyed: true });
        else await hub.notice(ab, 'info', HF_LINES[langOf(ab)].notOn);
        return true;
      }
      if (s.isOn() && !s.startedVia) { await hub.notice(ab, 'phone', s.status().openedBy === 'phone' ? HF_LINES[langOf(ab)].phoneOn : HF_LINES[langOf(ab)].macOn); return true; }
      await hub.sendButtons(ab, HF_LINES[langOf(ab)].offer, [[HF_LINES[langOf(ab)].onlyTelegram], [HF_LINES[langOf(ab)].withLink]], { kind: 'handsfree', singleUse: true });
      return true;
    },

    async onCallback(hub: TelegramHub, key: BindingKey, _rec: ButtonRecord, idx: number) {
      const ab = hub.active.get(key);
      if (!ab) return LINES.en.stale;
      const s = session();
      if (s.isOn()) return s.startedVia ? HF_LINES[langOf(ab)].alreadyOn : HF_LINES[langOf(ab)].macOn;
      const via: StartedVia = { scope: ab.scope, target: ab.target };
      try {
        if (idx === 0) {
          await s.startPowerOnly(via);
          await hub.notice(ab, 'info', HF_LINES[langOf(ab)].telegramOn);
          return `✓ ${HF_LINES[langOf(ab)].onlyTelegram}`;
        }
        // Every registered project (D18), as the panel's start.
        const st = await s.start({ startedVia: via });
        const origin = st.url ? new URL(st.url).origin : null;
        if (origin) await hub.notice(ab, 'phone', HF_LINES[langOf(ab)].linkOn(origin));
        return `✓ ${HF_LINES[langOf(ab)].withLink}`;
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === 'mac_not_setup' || code === 'mac_sudo_missing') { await hub.notice(ab, 'warn', HF_LINES[langOf(ab)].notSetup, true); return '✗'; }
        if (code === 'mac_already_on') { await hub.notice(ab, 'phone', HF_LINES[langOf(ab)].macOn); return '✗'; }
        await hub.notice(ab, 'warn', HF_LINES[langOf(ab)].notStarted, true);
        return '✗';
      }
    },

    onBindingLost(scope, target) {
      const s = session();
      if (s.isOn() && matches(s.startedVia, scope, target) && s.channel === 'telegram') void s.stop({ reason: 'binding_lost', keyed: true });
    },

    wire(hub: TelegramHub) {
      return session().onEvent((e) => {
        // A run started (by hand from the Mac panel or the phone link too): he is away now, so
        // every Super question and permission still open goes to its bot, once.
        if (e.type === 'started') { hub.flushAway(); return; }
        if (!e.startedVia) return;
        const ab = hub.active.get(keyOf(e.startedVia.scope, e.startedVia.target));
        if (!ab) return;
        if (e.type === 'ended') {
          // Only an end he did not cause is news (the link dropped, the app quit, it failed to
          // open); closing it himself, or coming back to the Mac, gets no note.
          if (!OWN_ENDS.has(e.reason)) void hub.noticeOnce(ab, 'warn', HF_LINES[langOf(ab)].ended(REASONS[langOf(ab)][e.reason] ?? e.reason, e.keyed), true);
        }
        else if (e.type === 'batteryFloor') void hub.noticeOnce(ab, 'warn', HF_LINES[langOf(ab)].battery, true);
        else if (e.type === 'heat') void hub.noticeOnce(ab, 'warn', HF_LINES[langOf(ab)].heat, true);
        else if (e.type === 'url') void hub.notice(ab, 'phone', HF_LINES[langOf(ab)].newLink(e.origin), true);
      });
    },
  };
}
