/**
 * The Telegram hub: the server half of the Telegram channel (W2 lane A).
 *
 * Started by `startDashboardServer` on the desktop only. One long-poll loop per ACTIVE binding
 * (W1 `poller.ts`: pid lock per token, start/wake drain, journal-before-confirm), plus a
 * short-lived loop per live PAIRING (the token is only polled for `/start <payload>` until the
 * native confirm). Everything that reaches a chat goes through the injector the chat registered
 * (`chat-registry.ts`), never a route; everything that leaves goes through the W1 transport
 * (redactor, link previews off, token never in an error).
 *
 * Super target (plan A3, B1, D1, E2, F5, F6, M1/N7, M2, A4, G5, H10):
 *  - an authorized text or file → the project's Super is on and has a session → its injector
 *    (or the Super window is reopened through its session link and the injector awaited) →
 *    `withTelegramRef(ref, text)` with the ref put in the store first; journaled, then confirmed;
 *  - the Super's answer → the sections whose `re:` names a routable Telegram ref (24 h hard cap
 *    from first injection), or the whole text when the turn held only Telegram text; while the
 *    owner is ON TELEGRAM (his latest message to this Super came through this bot, under 24 h,
 *    see `onTelegram`) every section, whatever ref it opens with (job results, owed answers);
 *    while Telegram-started hands-free is on, every answer (marks stripped);
 *  - typing while the turn runs (no server status message, owner 2026-11-15: the Super says its
 *    jobs, or he asks with /durum);
 *  - the Super chat's own permission / question prompts as buttons answered through the window
 *    (`hub_command answer_pending`), so the Mac card closes;
 *  - every loss of a binding sends a last message from the IN-MEMORY binding first (C3, D3).
 *
 * Every bot takes this one path (owner 2026-11-14, B2): a member's bot talks to that member's OWN
 * Super (`ensureMemberSuper`, born on its first message), the Super's bot to the project's main
 * Super (`superOf`). The manager goes through `manager.ts`.
 */
import { onOwnerLanguageMoved } from '../../lib/super/owner-lang.js';
import { both } from '../../lib/telegram/both.js';
import { phoneBound, phoneRoute, type PhoneRoute } from './route.js';
import { appendOpenLog } from '../../lib/window-open-log.js';
import { findLiveChat } from '../routes/agent-chat-live.js';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import {
  chatInjector, getChat, onChatAssistantText, onChatChange, onChatInjector, onChatTurnHint, onChatUserSent, telegramRefs,
  type AssistantTextFacts, type ChatEntry, type PendingQuestion,
} from '../../lib/assistant/chat-registry.js';
import { appLinkForContextRoot } from '../../lib/app-link.js';
import { listVaults } from '../../lib/vaults.js';
import { readSuperState, superIdOfMember } from '../../lib/super/store.js';
import { ensureMemberSuper, type MemberBirth } from '../../lib/super/member-birth.js';
import { memberScope } from '../../lib/agents/scope.js';
import type { SuperId, SuperState } from '../../lib/super/types.js';
import { isOwnerProse, OWNER_PROSE_MIN_CHARS, superKnownLanguage, superTurnCountsSoFar, superTurnFolds, superTurnMark, superTurnVerdict, type SuperTurnMark } from '../../lib/super/inbox.js';
import { telegramHold } from '../../lib/super/owner-text-gate.js';
import { noteUndelivered } from '../../lib/super/undelivered.js';
import type { OwnerLanguage } from '../../lib/super/owner-language.js';
import { superTokenOfSession, sendHubCommand } from '../../lib/window-control.js';
import { MSG_REF_RE, msgRef } from '../../lib/super/types.js';
import {
  CALLBACK_DATA_RE, MEMBER_TELEGRAM_COMMANDS, PAIRING_TTL_MS, TELEGRAM_COMMANDS, TG_ALLOWED_UPDATES, TG_REF_RE,
  TURN_ROUTABLE_MS, TYPING_EVERY_MS, telegramSideSource, withTelegramRef,
  type BotBinding, type ButtonRecord, type GroupBindPreview, type JournalEntry, type PairingPreview, type PairingStart,
  type TelegramHubApi, type TelegramScope, type TelegramStatusRow, type TelegramTarget, type TurnRecord,
} from '../../lib/telegram/contract.js';
import {
  bindingDir, isValidScope, isValidTarget, isValidToken, listBindings, readBinding, readPollState, readSade, readTurns,
  redactToken, removeBindingDir, scopeOfContextRoot, withKeptGroups, writeBinding, writePollState, writeSade, writeTurns,
  readRoom, writeRoom,
} from '../../lib/telegram/config.js';
import { writeAwayState } from '../../lib/telegram/away-state.js';
import { onOwnerAtMac, type OwnerWordsAt } from '../../lib/telegram/back-at-mac.js';
import { actorOf, admit, cleanLabel, commandOf, isAuthorized, mintPairingSecret, PairingBook, senderOf, StrangerCounter, type TgUpdateLike } from '../../lib/telegram/auth.js';
import { isGroupKind, oneLine, ownerName, ROOM_LINES, ROOM_WORKING_EMOJI, type GroupKind } from '../../lib/telegram/rooms.js';
import { roomLang, roomSays, tapLang, type RoomLang } from '../../lib/telegram/room-lines.js';
import { anyOwnerLang, knownOwnerLang, langOf, ownerLangOf } from '../rooms/owner-lang.js';
import type { RoomRunner } from './room-agent.js';
import { identityFor } from './identity.js';
import { TelegramTransport, type FetchLike, type UploadFile } from '../../lib/telegram/transport.js';
import { TelegramPoller, type PollStateIO, type UpdateDisposition } from '../../lib/telegram/poller.js';
import { hasHiddenChars, showHiddenChars } from '../../lib/hidden-chars.js';
import { escapeHtml, markedOnly, redactSecrets, showsAsWritten, splitReplySections, stripReplyMarks, toTelegramMessages } from '../../lib/telegram/format.js';
import { ALLOW_LABELS, SILENT, cardAbout, closedCardHtml, jobStatusHtml, noticeHtml, permissionHtml, voiceEchoHtml, type NoticeKind } from '../../lib/telegram/system-lines.js';
import {
  API_DOWN_LINE, HELD_CAP_MS, limitLine, limitTextReset, nextOccurrence, resetClock, NOTICE_ONCE_MS, OWNER_ACTIVE_MS, TEXT_GRACE_MS, agendaPinHtml, asksForText, emptyPinHtml, dayOf, isApiErrorText, isNight,
  mergeHeld, nightDigestMarkdown, statusBlocks, voiceDayAnswer, voiceOffMark, chatterRemains, isOnlyMarks, type StatusBlock,
} from './sade.js';
import { formatAskCardMessages, formatAskQuestionHtml, withDrawingNotes } from '../../lib/telegram/ask-format.js';
import { appendAskLog } from './ask-log.js';
import { asksForVoice, voiceAnswer } from '../../lib/telegram/voice-block.js';
import { sendVoiceSummary } from './voice-reply.js';
import { quietly, withQuiet } from './quiet.js';
import type { SpeakSummaryResult } from '../voice-speak.js';
import { cleanOwnerText, inboundTurnText, pickInboundMedia, saveInbound } from '../../lib/telegram/inbound.js';
import { parseReaction, shortQuote, telegramReactionNotes } from '../../lib/telegram/reactions.js';
import { displayNameFor, syncBotIdentity, type IdentityIssue, type JpegConverter } from './identity.js';
import { TextLedger, turnOf } from './sent-once.js';
import { PhoneLedger } from '../../lib/telegram/phone-ledger.js';
import { agentKey, answersPhoneOnly, anyAgentOn, ownerChannelOf, forgetOwnerChannelKey, noteOwnerChannelKey, ownerChannelOfKey, pushPhoneResult, type ChannelMark } from '../../lib/owner-channel.js';
import { phoneInFront } from '../../lib/handsfree/mac/phone-front.js';
import { agentDisplayName } from '../../lib/agent-identity.js';

/** What a `room-voice` or `room-file` send carries (`sendRoom`). */
export type RoomPayload = { kind: 'voice'; file: UploadFile; seconds: number } | { kind: 'file'; file: UploadFile; photo: boolean };

type Obj = Record<string, unknown>;

/** A Super answer Telegram refused, said back to the Super (undelivered.ts). */
const LOST_TEXT = 'One of your answers did not reach his phone: Telegram refused the message. It is on the Mac only.';
/** The refused section's own refs on its undelivered line (super-sessiz-kalmaz D5): the note
 *  tells the Super to re-send it under the first one, the only way it reaches the phone. */
const lostText = (refs: readonly string[]): string => {
  const own = [...new Set(refs.filter((r) => MSG_REF_RE.test(r)))];
  return own.length ? `${LOST_TEXT} refs=${own.join(',')}` : LOST_TEXT;
};
/** A turn whose only text was held (owner-text-gate.ts) waits this long for the Super's corrected
 *  answer before it says "ended silent": the correction turn may never be written (a turn that did
 *  not end cleanly, the answer to a feedback turn), and then he must still hear something. */
export const HELD_RETELL_GRACE_MS = 120_000;
/** "HH:MM" of an epoch ms on this machine's clock. */
const clockOf = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
/** How long a limit refusal waits for its pane's switch decision (an account probe takes seconds). */
const LIMIT_MOVING_WAIT_MS = 20_000;

/**
 * What the owner himself typed or said in one Telegram message (learning loop C3): the cleaned
 * text of a message (or of the caption under a file) that is not a forward, then a voice note's
 * transcript. Never the hub's header, anything forwarded (a forwarded voice note is somebody else
 * speaking), a quote ("Alıntı"), a replied-to message ("Yanıtlanan mesaj") or a saved file's path.
 * '' when there is none (the turn then writes no ledger line).
 */
export function telegramOwnText(msg: Obj, spoken: string | null): string {
  if (msg.forward_origin && typeof msg.forward_origin === 'object') return '';
  const wrote = typeof msg.text === 'string' && msg.text.trim() ? msg.text : typeof msg.caption === 'string' ? msg.caption : '';
  const typed = wrote.trim() ? cleanOwnerText(wrote).trim() : '';
  const said = spoken && spoken.trim() ? spoken.trim() : '';
  return [typed, said].filter(Boolean).join('\n\n');
}

/** A question sent without pictures: every drawing it carries is on the Mac. */
const NOTHING_DRAWN: ReadonlySet<string> = new Set();
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);

/** The pairing target the manager uses on the wire (W3 route proposal): never a member slug. */
export const MANAGER_PAIRING_TARGET = '@manager';
/** Telegram out of reach this long raises one Mac banner (a blip does not). */
export const REACH_BANNER_MS = 2 * 60_000;
/** The Mac's own banners about Telegram. */
export const BANNERS = both({
  tr: {
    lost: "Telegram'a ulaşılamıyor: bağlantı yavaş ya da kapalı (VPN?). Yeniden deneniyor; bu arada yazılanlar bağlanınca gelir.",
    back: 'Telegram bağlantısı geri geldi; bekleyen mesajlar işleniyor.',
    removed: 'Telegram bağlantısı kaldırıldı',
    tamper: "Telegram kaydı Mac'te değişti; bağlantı durduruldu.",
    stopped: 'Telegram bağlantısı durdu.',
  },
  en: {
    lost: "Telegram can't be reached: the connection is slow or off (VPN?). Trying again; what you write meanwhile arrives once it connects.",
    back: 'The Telegram connection is back; waiting messages are being handled.',
    removed: 'The Telegram connection was removed',
    tamper: "Telegram's record on the Mac changed; the connection was stopped.",
    stopped: 'The Telegram connection stopped.',
  },
});
/** How long a reopened Super has to register its injector (A3). */
export const INJECTOR_WAIT_MS = 45_000;
/** An owner message that cannot reach a closed Super waits this long for it, never dropped at the
 *  first failed open (owner 2026-11-15: four "açılamadı" lines while the Mac's window was hidden). */
export const INJECTOR_HOLD_MS = 2 * 60 * 60 * 1000;
/** A button tap is answered to Telegram within this, whatever its work costs: Telegram shows the
 *  spinner until then and gives up at about 15 s, and the owner taps again (owner 2026-11-26,
 *  "2/3 kere tıkladıktan sonra kabul ediyor": a window command took 7-35 s under load). Work that
 *  runs longer goes on after the answer, off the poll loop. */
export const TAP_ACK_MS = 1_500;
/** A message kept in the journal is delivered at the next start only this soon after it came. */
export const JOURNAL_REPLAY_MAX_MS = 24 * 60 * 60 * 1000;
/** While a message waits, the Super's link is opened again this often. */
export const INJECTOR_RETRY_MS = 2 * 60 * 1000;
/** A voice note whose local transcription did not answer is tried again after these pauses (a busy
 *  Mac: model reload, memory pressure, a full disk). At most 4 passes, about 2.5 minutes. */
export const VOICE_RETRY_DELAYS_MS: readonly number[] = [15_000, 45_000, 90_000];
/** "Tekrar dene" taps one voice note may take (owner 2026-11-15); past it he is told plainly. */
export const VOICE_TAP_MAX = 5;
/** The transcription failures a later pass can cure; a missing ffmpeg, no engine or a garbled
 *  take cannot. */
const VOICE_TRANSIENT = /stt_failed|stt_pressure|stt_load_failed/;
/** The last-message send never waits longer than this on a binding loss (D3). */
const LAST_MESSAGE_TIMEOUT_MS = 5_000;
/** Typing stops after this, whatever the turn does. */
const TURN_TYPING_CAP_MS = 2 * 60 * 60 * 1000;

export const LINES = both({
  tr: {
    superOff: "Bu projede Super kapalı; Mac'te açınca yazabilirsin.",
    cannotOpen: "Super Mac'te açılamadı; uygulamaya bakıp tekrar yaz.",
    holding: "Mac'te sohbet şu an açılamadı; mesajların bekliyor, açılınca sırayla iletirim.",
    heldExpired: "Bekleyen mesajların Mac'e ulaşmadı: sohbet iki saattir açılamadı. Uygulamaya bakıp tekrar gönder.",
    replaying: (n: number) => (n === 1 ? 'Uygulama yeniden başladı; bekleyen mesajını şimdi iletiyorum.' : `Uygulama yeniden başladı; bekleyen ${n} mesajını sırayla iletiyorum.`),
    voiceRetrying: 'Sesli notu şu an yazıya çeviremedim (Mac meşgul); birkaç dakika içinde yeniden deniyorum.',
    voiceFailed: "Sesli notu yazıya çeviremedim. Tekrar dene'ye bas ya da yazarak gönder.",
    voiceTapMax: (n: number) => `Bu sesli not ${n} kez denendi, yazıya çevrilemedi; yazarak gönder.`,
    voiceRetryTap: 'Yeniden deniyorum…',
    voiceGone: 'Bu sesli notun dosyası artık yok; yazarak gönder.',
    notWritten: "Mesajın Mac'e yazılamadı; tekrar gönder.",
    writtenNotDone: "Mesajın Mac'e yazıldı ama iş bitmedi; tekrar göndermeden önce Mac'e bak.",
    stale: 'Bu soru artık geçerli değil.',
    /** A tap from a keyboard the hub just redrew on the same message (a toggle, `⋯` / Geri): the
     *  question is still open, only that keyboard is gone (rich-asks D9). */
    redrawn: 'Düğmeler yenilendi, tekrar dokun.',
    working: '⏳ İşleniyor…',
    /** The window took an answer and did not confirm in time: it may have acted, so it is never sent twice. */
    unconfirmed: '✓ Gönderildi (Mac henüz onaylamadı)',
    waitingOnMac: "Mac'te seni bekliyor.",
    unknownCommand: 'Bu komut yok. Komutlar: /durum /gundem /dur /handsfree',
    bound: (who: string) => `Bağlandı: ${who}. Buradan yazabilirsin.`,
    unbound: () => "Telegram bağlantısı Mac'te kaldırıldı.",
    conflict: "Bu bot başka yerde de dinleniyor, bağlantı durdu; BotFather'da token'ı yenile.",
    tamper: "Bu botun Mac'teki kaydı değişti; güvenlik için bağlantı durdu.",
    endedSilent: "Bu tur cevap yazmadan bitti; tekrar yaz ya da Mac'e bak.",
    voiceMissing: "Sesli özet istedin ama cevapta ses kaydı yoktu, ses gönderilmedi. Tekrar «sesli özetle» yazabilirsin.",
    memberUnknownCommand: 'Bu komut yok. Bu botun komutları: /dur /durum',
    superOnlyCommand: (cmd: string) => `/${cmd} yalnız Super'in botunda var. Bu botun komutları: /dur /durum`,
    memberNotFound: "Bu üyeyi Mac'te bulamadım; üyenin Mac'te kayıtlı olduğundan emin ol.",
    memberOff: (who: string) => `${who} Mac'te kapalı; açınca buradan yazabilirsin.`,
    memberUnapproved: (who: string) => `${who} Mac'te onayını bekliyor; onaylayınca buradan yazabilirsin.`,
    memberNotOwner: (who: string) => `${who} bir ekip arkadaşının üyesi; buradan yazılamaz.`,
    intro: (who: string, project: string) => `Ben ${who} (${project} projesi). Buradan yazabilirsin.`,
    here: "Buradayım. Yaz, Super Mac'te okusun.",
    memberHere: "Buradayım. Yaz, Mac'te okusun.",
    confirmOnMac: "Mac'te onay bekleniyor: Mac'teki pencerede «Bağla»ya bas.",
    needFfmpeg: "Sesli not için ffmpeg gerekli: Mac'te brew install ffmpeg yaz.",
    tryAgain: '🔁 Tekrar dene',
    allowedOnce: '✓ İzin verildi (bir kez)',
    denied: '✗ Reddedildi',
    group: 'Grup',
    allProjects: 'Tüm projeler',
  },
  en: {
    superOff: 'Super is off in this project; you can write once you turn it on on the Mac.',
    cannotOpen: "Super couldn't be opened on the Mac; check the app and write again.",
    holding: "The chat on the Mac can't be opened right now; your messages are waiting, I'll pass them on in order once it opens.",
    heldExpired: "Your waiting messages didn't reach the Mac: the chat couldn't be opened for two hours. Check the app and send them again.",
    replaying: (n: number) => (n === 1 ? "The app restarted; I'm passing on your waiting message now." : `The app restarted; I'm passing on your ${n} waiting messages in order.`),
    voiceRetrying: "I couldn't transcribe the voice note right now (the Mac is busy); I'm trying again within a few minutes.",
    voiceFailed: "I couldn't transcribe the voice note. Tap Try again, or send it as text.",
    voiceTapMax: (n: number) => `This voice note was tried ${n} times and couldn't be transcribed; send it as text.`,
    voiceRetryTap: 'Trying again…',
    voiceGone: "This voice note's file is gone; send it as text.",
    notWritten: "Your message couldn't be written to the Mac; send it again.",
    writtenNotDone: "Your message reached the Mac but the work didn't finish; check the Mac before sending it again.",
    stale: 'This question is no longer valid.',
    redrawn: 'The buttons were refreshed, tap again.',
    working: '⏳ Working on it…',
    unconfirmed: '✓ Sent (the Mac has not confirmed yet)',
    waitingOnMac: 'Waiting for you on the Mac.',
    unknownCommand: 'No such command. Commands: /durum /gundem /dur /handsfree',
    bound: (who: string) => `Connected: ${who}. You can write here.`,
    unbound: () => 'The Telegram connection was removed on the Mac.',
    conflict: 'This bot is also being listened to somewhere else, so the connection stopped; renew the token in BotFather.',
    tamper: "This bot's record on the Mac changed; the connection stopped for safety.",
    endedSilent: 'This turn ended without an answer; write again or check the Mac.',
    voiceMissing: 'You asked for a spoken summary but the answer had no voice recording, so none was sent. You can ask for the voice summary again.',
    memberUnknownCommand: "No such command. This bot's commands: /dur /durum",
    superOnlyCommand: (cmd: string) => `/${cmd} is only on Super's bot. This bot's commands: /dur /durum`,
    memberNotFound: "I couldn't find this member on the Mac; make sure the member is registered there.",
    memberOff: (who: string) => `${who} is off on the Mac; once you turn it on you can write here.`,
    memberUnapproved: (who: string) => `${who} is waiting for your approval on the Mac; once you approve it you can write here.`,
    memberNotOwner: (who: string) => `${who} belongs to a teammate; you can't write to it here.`,
    intro: (who: string, project: string) => `I'm ${who} (${project} project). You can write here.`,
    here: "I'm here. Write, and Super reads it on the Mac.",
    memberHere: "I'm here. Write, and it is read on the Mac.",
    confirmOnMac: 'Waiting for your approval on the Mac: press Connect in the window there.',
    needFfmpeg: 'A voice note needs ffmpeg: on the Mac, type brew install ffmpeg.',
    tryAgain: '🔁 Try again',
    allowedOnce: '✓ Allowed (once)',
    denied: '✗ Denied',
    group: 'Group',
    allProjects: 'All projects',
  },
});

/** The Super a binding talks to: the project's main Super, or the member's own. */
export interface BoundSuper { root: string; id: SuperId }

// ─── Dependencies (tests inject fakes) ──────────────────────────────────────

export interface HubHandsfree {
  /** Streaming is DERIVED (E3): Telegram-started hands-free is on for exactly this binding. */
  streamsTo(scope: TelegramScope, target: TelegramTarget): boolean;
  /** `/handsfree` and its buttons (W2 lane B). Returns true when it handled the update. */
  onCommand?(hub: TelegramHub, key: BindingKey, update: Obj): Promise<boolean>;
  onCallback?(hub: TelegramHub, key: BindingKey, record: ButtonRecord, idx: number): Promise<string | null>;
  /** A binding is lost: Telegram-only hands-free it started ends (C3, D3). */
  onBindingLost?(scope: TelegramScope, target: TelegramTarget): void;
  /** An authorized owner message the hub injected into a Super (`onTelegram`). Only the hub calls
   *  it; it is how Telegram-only hands-free starts by itself. */
  onPresence?(hub: TelegramHub, key: BindingKey, via: 'telegram'): void;
  /** He wrote on the Mac, in any dreamcontext chat (`lib/telegram/back-at-mac.ts`): the automatic
   *  run ends, machine-wide. Returns the binding it tells itself (its own "back" line), or null. */
  onBackAtMac?(hub: TelegramHub): BindingKey | null;
  /** Any hands-free run is on (automatic, or started by hand from Telegram, the Mac panel or the
   *  phone link): the owner counts as away (`ownerAway`). */
  isOn?(): boolean;
}


export interface HubDeps {
  home?: string;
  fetchImpl?: FetchLike;
  baseUrl?: string;
  now?: () => number;
  /** Long-poll wait in seconds (tests: 0). */
  pollTimeoutS?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Registered projects: name + context root. */
  vaults?: () => { name: string; contextRoot: string }[];
  /** `open -g <link>`: reopens the Super window (A3). Only when `wakeHeadless` may not start it. */
  openLink?: (url: string) => void;
  /** Start a Super with no window (headless-super.ts `wakeSuperHeadless`; start.ts wires it, tests
   *  inject). Absent = only the window can start one (the old path). */
  wakeHeadless?: (o: { contextRoot: string; vault?: string; sessionId: string; member: string | null; home?: string }) => Promise<'live' | 'started' | 'refused'>;
  injectorWaitMs?: number;
  /** How long a tap's work may run before Telegram hears "working on it" (default `TAP_ACK_MS`). */
  tapAckMs?: number;
  /** How long an owner message waits for a closed Super (default `INJECTOR_HOLD_MS`). */
  injectorHoldMs?: number;
  /** How often a waiting message opens the Super's link again (default `INJECTOR_RETRY_MS`). */
  injectorRetryMs?: number;
  /** Pauses between automatic voice transcription passes (default `VOICE_RETRY_DELAYS_MS`). */
  voiceRetryDelaysMs?: readonly number[];
  /** Lane C: OGG file → transcript; throws `ffmpeg_missing` when ffmpeg is absent. */
  transcribeVoice?: (oggPath: string) => Promise<string>;
  handsfree?: HubHandsfree;
  /** Is he using the phone app right now (`phoneInFront`, the default)? Then the phone app is his
   *  channel: no bot sends or streams anything (owner 2026-12-11). Tests inject. */
  phoneInFront?: (vault?: string | null) => boolean;
  /** A member's own Super, born on its first message (tests inject; default `ensureMemberSuper`). */
  memberSuper?: (contextRoot: string, slug: string, home: string) => Promise<MemberBirth>;
  /** Mac banner (tamper, conflict, unkeyed unbind). */
  banner?: (title: string, body: string) => void;
  /** Binding a bot makes sure the launchd dispatcher exists (lane B). */
  ensureDispatcher?: () => void;
  /** A non-JPG member photo → JPG for `setMyProfilePhoto` (default: macOS `sips`; tests inject). */
  toJpeg?: JpegConverter;
  /** A `dream-voice` block → OGG/Opus (voice-speak.ts; tests inject). */
  speakSummary?: (text: string) => Promise<SpeakSummaryResult>;
  /** The owner's language for a Super session (default inbox.ts `superKnownLanguage`; tests inject). */
  ownerLanguage?: (sessionId: string) => OwnerLanguage | null;
  /** Does the Super's running turn count for him so far (notice.ts)? Tests set it; default: the inbox's. */
  turnCountsSoFar?: (sessionId: string) => boolean;
  /** The ended turn's verdict (notice.ts); tests set it. */
  turnVerdict?: (sessionId: string) => boolean | null;
  /** How long a Super text waits for a tool call or its end before it goes (default `TEXT_GRACE_MS`). */
  textGraceMs?: number;
  /** How often the agenda pins and the night's results are looked at (default 30 s; 0 = never, tests call `tickSade`). */
  sadeTickMs?: number;
}

export type BindingKey = string; // `${scope}/${target}`

/** Why an edit of the bot's own message failed. `gone`: Telegram says the message is not there or
 *  can no longer be edited, the only case a copy may be replaced. Anything else (a flood limit, a
 *  timeout, a 5xx) passes: try again later, never send a second copy. */
export type EditFailure = { gone: true } | { gone: false; why: string; retryAfterS?: number };
export function editFailureOf(err: unknown): EditFailure {
  const why = String((err as Error)?.message ?? err ?? 'unknown').replace(/\s+/g, ' ').slice(0, 200);
  if (/message to edit not found|message can'?t be edited|MESSAGE_ID_INVALID|message not found/i.test(why)) return { gone: true };
  const retry = (err as { retryAfter?: unknown })?.retryAfter;
  return { gone: false, why, ...(typeof retry === 'number' && retry > 0 ? { retryAfterS: retry } : {}) };
}
export const keyOf = (scope: TelegramScope, target: TelegramTarget): BindingKey => `${scope}/${target}`;

export interface ActiveBinding {
  key: BindingKey;
  scope: TelegramScope;
  target: TelegramTarget;
  binding: BotBinding;
  transport: TelegramTransport;
  poller: TelegramPoller | null;
  /** The poll loop's run: awaited before another loop takes this token's lock. */
  done: Promise<unknown>;
  /** The hub stopped this loop on purpose (unbind, re-pair, replace, shutdown): no lock retry. */
  halted?: boolean;
  /** Deliveries run one after another, in the order Telegram sent them (a photo, then "bunu düzelt"). */
  chain: Promise<void>;
  contextRoot: string | null;
  projectName: string;
  /** His language on this bot (`langOf`, rooms/owner-lang.ts); set by `activate`. */
  lang?: () => RoomLang;
  disabled?: TelegramStatusRow['disabledReason'];
  /** Its poll record once another bot (or none) holds its place (`pollIO`). */
  detachedPoll?: PollStateIO;
}

interface LivePairing {
  book: PairingBook;
  pairingId: string;
  scope: TelegramScope | 'manager';
  target: TelegramTarget;
  token: string;
  projectName: string;
  contextRoot: string | null;
  transport: TelegramTransport;
  poller: TelegramPoller;
  done: Promise<unknown>;
  botId: number;
  botUsername: string;
  /** Bindings on the same token this pairing paused; given back if it is never confirmed. */
  paused?: ActiveBinding[];
  /** The manager's own loop yielded this token to the pairing (re-key): resumed if unconfirmed. */
  managerYielded?: boolean;
  /** Manager pairings: getMe's `can_manage_bots` at paste (null = not said), carried to the
   *  manager's mode value on confirm. */
  canManageBots?: boolean | null;
}

/** One Telegram message's live turn (status, typing, final line). In memory only. */
interface TgTurn {
  ref: string;
  key: BindingKey;
  chatId: number;
  sessionId: string;
  startedAt: number;
  typing: ReturnType<typeof setInterval> | null;
  answered: boolean;
  /** A text of this turn was held from the phone (owner-text-gate.ts): its end waits
   *  `HELD_RETELL_GRACE_MS` for the corrected answer before it calls the turn silent. */
  held?: boolean;
  /** His message asked for a spoken summary (`asksForVoice`), and whether a `dream-voice` block
   *  of this turn reached the voice reply (spoken or its text fallback). */
  wantsVoice: boolean;
  voiced: boolean;
}

// ─── The hub ────────────────────────────────────────────────────────────────

/** One Super turn as Telegram saw it: when it began, and the newest message the bot had posted in
 *  its chat by then (-1 until read, in line with the sends before it). */
/** An event line shorter than this may update a job's status message (`foldEvent`). */
export const EVENT_LINE_MAX = 200;
/** A status message touched within this long takes an event line. */
export const EVENT_FOLD_MS = 12 * 60 * 60 * 1000;

/** The event lines a status message shows under its block fit in this many characters (the
 *  newest first in, an older one leaves when they no longer fit). */
export const EVENT_NOTES_MAX_CHARS = 1200;

/** What a job's status message shows: its block, then the event lines folded into it, oldest
 *  first. A line the block itself now says is not repeated under it. */
function statusWant(e: { lines: readonly string[]; done: boolean; notes: string[] }, lang: RoomLang): string {
  const html = jobStatusHtml(e.lines, e.done, lang);
  const said = new Set(e.lines.map((l) => l.replace(/\s+/g, ' ').trim().toLowerCase()));
  const shown: string[] = [];
  let room = EVENT_NOTES_MAX_CHARS;
  for (const n of [...e.notes].reverse()) {
    if (said.has(n.toLowerCase())) continue;
    if (n.length > room) break;
    room -= n.length;
    shown.unshift(n);
  }
  return shown.length ? `${html}\n${shown.map((n) => `<i>${escapeHtml(n)}</i>`).join('\n')}` : html;
}

export interface SuperTurnSpan { startedAt: number; before: number }

/**
 * Edits one of the hub's own messages in place: 'ok' (also when nothing changed), 'gone' (Telegram
 * says the message is not there or can no longer be edited: a new one may replace it), 'failed'
 * (a timeout, a 429, a network blip: the edit may still have landed, so nothing replaces it).
 */
async function editInPlace(ab: ActiveBinding, messageId: number, html: string): Promise<'ok' | 'gone' | 'failed'> {
  return ab.transport.editMessageText(ab.binding.chatId, messageId, html).then(() => 'ok' as const, (err) => {
    const m = String((err as Error)?.message ?? err);
    if (/not modified/i.test(m)) return 'ok' as const;
    return /message to edit not found|message can't be edited|message_id_invalid|message not found/i.test(m) ? 'gone' as const : 'failed' as const;
  });
}

export class TelegramHub implements TelegramHubApi {
  readonly home: string;
  readonly now: () => number;
  readonly strangers = new StrangerCounter();
  readonly active = new Map<BindingKey, ActiveBinding>();
  private pairings = new Map<string, LivePairing>();
  private buttons = new Map<string, ButtonRecord & { key: BindingKey; data?: Obj; hubEdited?: boolean }>();
  private turns = new Map<string, TgTurn>();
  /** Super chat pin id → the binding that routes it. */
  private superSessions = new Map<string, BindingKey>();
  /** Super chats a finished refresh found in no binding: no `<telegram-turn>` block for them
   *  (cleared when a binding starts). */
  private unboundSessions = new Set<string>();
  /** Per Super chat: what the running turn's owner inputs were (fallback rule, plan "Which answer"). */
  private turnInputs = new Map<string, { telegram: Set<string>; mac: boolean }>();
  /** Per Super chat: its texts still being sent, chained so they reach Telegram in the order the
   *  Super wrote them; a turn's end waits on it before it may call the turn silent. */
  private textChains = new Map<string, Promise<void>>();
  /** The Super's own ask offered to Telegram in its running turn (`ownAskOffered`): cleared at
   *  the turn's end; a text queued after it reads it as it is queued. */
  private askInTurn = new Map<string, { landed: boolean; inTurn?: boolean; held?: boolean }>();
  /** Per Super chat: its own question cards asked in the running turn, held until the turn's text
   *  is final (`sendAfterTurn`), so the phone reads the explanation first, then the question. */
  private cardsAfterTurn = new Map<string, { sends: Array<(turns: TgTurn[]) => Promise<boolean>>; timer: ReturnType<typeof setTimeout> | null }>();
  /** When each Super session's running turn began (wall clock, as a queue item's `createdAt`). */
  private turnStartedAt = new Map<string, number>();
  /** Per Super chat: how many sends LANDED on Telegram so far, so a held turn's end can tell whether
   *  any answer came after it. Born on a landed send, dies with the chat (`gone`). */
  private landedCount = new Map<string, number>();
  /** Per Super chat: how many answers carrying a `dream-voice` block went (`answerFor`), so a held
   *  turn's end can tell whether the corrected answer was spoken. Dies with the chat (`gone`). */
  private voicedCount = new Map<string, number>();
  /** Per Super chat, its newest short unmarked text of his Telegram turn (finding 5): sent at the
   *  turn's end only if nothing came after it; a later text means it was a step between tools.
   *  Dies on the next text, the turn's end or the chat's death. */
  private tails = new Map<string, { text: string; turns: TgTurn[]; inputs: { telegram: Set<string>; mac: boolean } | undefined; mark: SuperTurnMark; turn: number; cards: number; counts?: boolean }>();
  /** Where the owner's LATEST message to a binding's agent came from is NOT kept here: it is the
   *  agent's one record in `lib/owner-channel.ts` (owner 8 Dec 2026, per agent: Telegram, the
   *  phone app or the Mac). `injectText` marks `telegram`; his phone and Mac words mark theirs in
   *  the chat route; typing on the Mac marks every agent `mac` (`noteOwnerAtMac`). Read through
   *  {@link channelOf}. */
  /** Per Super chat: its turn's text waiting for the turn's last word (telegram-sade: one turn,
   *  one message). `interim` = a tool call came after it. Memory only. */
  private held = new Map<string, { text: string; inputs: { telegram: Set<string>; mac: boolean } | undefined; mark: SuperTurnMark; turn: number; cards: number; ask: { landed: boolean; inTurn?: boolean; held?: boolean } | undefined; interim: boolean; timer: ReturnType<typeof setTimeout> | null }>();
  /** `${binding}:${job id}` → that job's one status message (telegram-sade). Memory only. */
  /** Per `${binding}:${job id}`: a job's ONE status message. `lines`/`done` are its block, `notes`
   *  the event lines folded into it (`foldEvent`), kept in its phone-ledger unit too (`keepStatus`):
   *  a restart does not forget them. Never pinned (owner 2026-11-26: only a question is pinned). */
  private statusMsgs = new Map<string, { messageId?: number; shown: string; want: string; at: number; lines: string[]; done: boolean; notes: string[] }>();
  /** Per status message: its draws, one at a time (`drawStatus`). */
  private statusChains = new Map<string, Promise<boolean>>();
  /** Per bot: the agenda pin's look in progress (`refreshPin` runs one at a time). */
  private pinChains = new Map<string, Promise<void>>();
  /** D12: `${binding}|limit|${reset}` keys whose Turkish limit line went (in memory: a restart
   *  inside the same reset may say it once more). */
  private readonly limitSeen = new Set<string>();
  /** Per binding: the day he asked for voice there (`dayOf`), until he asks for text. */
  private voiceDays = new Map<BindingKey, string>();
  private sadeTimer: ReturnType<typeof setInterval> | null = null;
  private unsubs: Array<() => void> = [];
  /** Loops being stopped whose lock the next `activate` must wait for. */
  private waitTokens: Promise<unknown>[] = [];
  private started = false;

  constructor(readonly deps: HubDeps = {}) {
    this.home = deps.home ?? homedir();
    this.now = deps.now ?? Date.now;
  }

  // ── Lifecycle ──

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.unsubs.push(
      onChatAssistantText((sid, text, facts) => this.queueAssistantText(sid, text, facts)),
      onChatChange((c) => this.onChatChange(c.entry, c.from)),
      onChatUserSent((sid, _text, source) => this.noteUserSent(sid, source)),
      onChatTurnHint((sid, hint) => this.onTurnHint(sid, hint)),
      onOwnerAtMac((at, where) => this.backAtMac(at, where)),
      telegramRefs.onTelegramRefDropped((id, ref, written) => this.onRefDropped(id, ref, written)),
      telegramRefs.onTelegramRefWritten((id, ref) => this.onRefWritten(id, ref)),
    );
    for (const row of listBindings(this.home)) {
      if (!row.read.ok) continue;
      this.activate(row.scope, row.target, row.read.binding);
    }
    this.manager?.start();
    // Requests he already said yes to that a stop left waiting go on (izin-genis C5).
    this.rooms?.resumeRooms('telegram');
    this.unsubs.push(onOwnerLanguageMoved(() => this.syncProfileLanguages()));
    const tickMs = this.deps.sadeTickMs ?? 30_000;
    if (tickMs > 0) { this.sadeTimer = setInterval(() => { void this.tickSade().catch(() => {}); }, tickMs); this.sadeTimer.unref?.(); }
    // Every bot already bound is brought up to date once per start: a bot bound before a release
    // that added a profile field (the Super's command menu, 2026-11-08) gets it here.
    void (async () => { for (const ab of [...this.active.values()]) await this.syncProfile(ab); })();
  }

  /** Last identity issue per binding (name or photo not set), for the status row. */
  private identityIssues = new Map<BindingKey, IdentityIssue>();
  /** One "Telegram'a ulaşılamıyor" banner per outage, for every poller of this hub (they share
   *  the network): set when it is shown, cleared with a "geri geldi" banner once all answer. */
  private reachBannered = false;
  private identityChains = new Map<BindingKey, Promise<void>>();

  /** The language of the command menu this process set, by bot id and menu kind: once per start
   *  and language (a bot rebound from the Super to a member, or back, gets the new menu). */
  private commandsSet = new Map<string, RoomLang>();
  /** The language each binding's profile was last brought up to date in. */
  private profileLang = new Map<BindingKey, RoomLang>();

  /** His language moved (a message, a language rule): each bot set in the old one takes the new. */
  syncProfileLanguages(): void {
    for (const ab of this.active.values()) {
      const was = this.profileLang.get(ab.key);
      if (was && was !== langOf(ab)) void this.syncProfile(ab);
    }
  }

  /**
   * Brings a bound bot's Telegram profile up to date: its command menu, then its name,
   * short line and photo from its member (identity.ts). The ONE step every path runs: hub start,
   * a pairing bind, a manager bind, a member's title or photo change. A field added to a bot's
   * profile goes here, so no path can set it once and forget it on the others. Never throws.
   */
  syncProfile(ab: ActiveBinding): Promise<void> {
    const prev = this.identityChains.get(ab.key) ?? Promise.resolve();
    const next = prev.then(async () => {
      const live = () => this.active.get(ab.key) === ab && !ab.disabled && !ab.halted;
      if (!live()) return;
      this.profileLang.set(ab.key, langOf(ab));
      await this.syncCommands(ab);
      if (!live()) return;
      const issue = await syncBotIdentity({
        scope: ab.scope, target: ab.target, botId: ab.binding.botId, transport: ab.transport, contextRoot: ab.contextRoot, projectName: ab.projectName, lang: langOf(ab),
      }, this.home, this.deps.toJpeg, live).catch(() => undefined);
      // Removed or replaced meanwhile: nothing is recorded for a binding that is gone.
      if (!live()) { this.identityIssues.delete(ab.key); return; }
      if (issue) this.identityIssues.set(ab.key, issue); else this.identityIssues.delete(ab.key);
    });
    this.identityChains.set(ab.key, next);
    return next;
  }

  private vaults(): { name: string; contextRoot: string }[] {
    return this.deps.vaults?.() ?? listVaults(this.home).map((v) => ({ name: v.name, contextRoot: join(v.path, '_dream_context') }));
  }

  /**
   * The bot's command menu, set once per start per bot: the Super's four (/dur /durum /gundem
   * /handsfree), a member's two (/dur /durum, its own Super's work; commands.ts).
   * A refusal is logged and retried at the next bind or start, never blocking either.
   */
  private async syncCommands(ab: ActiveBinding): Promise<void> {
    const isSuper = ab.target === 'super';
    const lang = langOf(ab);
    const done = `${ab.binding.botId}:${isSuper ? 'super' : 'member'}`;
    if (this.commandsSet.get(done) === lang) return;
    try {
      await ab.transport.setMyCommands((isSuper ? TELEGRAM_COMMANDS : MEMBER_TELEGRAM_COMMANDS)[lang]);
      this.commandsSet.set(done, lang);
    } catch (err) {
      console.warn(`[telegram] could not set the command menu of the ${isSuper ? 'super' : 'member'} bot @${ab.binding.botUsername}: ${redactToken((err as Error)?.message ?? String(err), ab.binding.token)}`);
    }
  }

  /** A member's title or photo changed: every bot bound to it takes the new one. */
  refreshIdentity(target: TelegramTarget): void {
    for (const ab of this.active.values()) if (ab.target === target) void this.syncProfile(ab);
  }

  /** The device-level manager (manager.ts `wireManager`). */
  manager: import('./manager.js').TelegramManager | null = null;
  /** A managed bot whose first message failed (it cannot write before the owner's /start): what its
   *  intro names once he presses Start (C4). Memory only: after a restart it answers "Buradayım". */
  readonly awaitingStart = new Map<BindingKey, { name: string; projectName: string }>();

  async stop(): Promise<void> {
    for (const u of this.unsubs.splice(0)) u();
    this.manager?.stop();
    for (const ab of this.active.values()) { this.halt(ab); this.offTelegram(ab); }
    for (const p of this.pairings.values()) p.poller.stop();
    for (const t of this.turns.values()) if (t.typing) clearInterval(t.typing);
    this.turns.clear();
    if (this.sadeTimer) clearInterval(this.sadeTimer);
    this.sadeTimer = null;
    for (const h of this.held.values()) if (h.timer) clearTimeout(h.timer);
    this.held.clear();
    for (const c of this.cardsAfterTurn.values()) if (c.timer) clearTimeout(c.timer);
    this.cardsAfterTurn.clear();
    this.pairings.clear();
    this.started = false;
  }

  transportFor(token: string): TelegramTransport {
    return new TelegramTransport({ token, fetchImpl: this.deps.fetchImpl, baseUrl: this.deps.baseUrl });
  }

  /** Name + context root for a scope (a project), null for `global` / unknown. */
  projectOf(scope: TelegramScope): { name: string; contextRoot: string } | null {
    if (scope === 'global') return null;
    for (const v of this.vaults()) if (scopeOfContextRoot(v.contextRoot) === scope) return v;
    return null;
  }

  /** A binding's poll.json, for its poller and its journal. The file belongs to the bot bound there
   *  NOW: a bot replaced or removed while it still handles an update goes on in memory. Its last
   *  write would leave its own offset (every bot counts its own update ids) to the next bot, whose
   *  messages below that offset would never come. The same bot bound again keeps the file. */
  private pollIO(ab: ActiveBinding): PollStateIO {
    const dir = bindingDir(ab.scope, ab.target, this.home);
    const io = (): PollStateIO => (this.active.get(ab.key)?.binding.botId === ab.binding.botId
      ? { read: () => readPollState(dir, this.home), write: (s) => writePollState(dir, s, this.home) }
      : (ab.detachedPoll ??= memoryPollState()));
    return { read: () => io().read(), write: (s) => io().write(s) };
  }

  /** Starts serving one hub-written binding. */
  activate(scope: TelegramScope, target: TelegramTarget, binding: BotBinding): ActiveBinding {
    const key = keyOf(scope, target);
    const prev = this.active.get(key);
    if (prev) this.halt(prev);
    // A new binding for the key starts with no pending Start; bindManaged sets it again after this.
    this.awaitingStart.delete(key);
    const project = this.projectOf(scope);
    const ab: ActiveBinding = {
      key, scope, target, binding, transport: this.transportFor(binding.token), poller: null, done: Promise.resolve(), chain: Promise.resolve(),
      contextRoot: project?.contextRoot ?? null, projectName: project?.name ?? '',
    };
    // A bot whose project is gone speaks the language he is known by elsewhere.
    ab.lang = () => { const at = this.superOf(ab); return at ? ownerLangOf(at) : this.anyLang(); };
    ab.transport.lang = ab.lang;
    // The bot's phone ledger: what it put in the chat, kept across restarts (phone-ledger.ts).
    ab.transport.ledger = PhoneLedger.forDir(bindingDir(scope, target, this.home), this.home, this.now);
    this.active.set(key, ab);
    this.unboundSessions.clear();
    this.rateHook?.activated(ab);
    this.recoverJournal(ab);
    let reported = false;
    ab.poller = new TelegramPoller({
      transport: ab.transport,
      token: binding.token,
      state: this.pollIO(ab),
      allowedUpdates: TG_ALLOWED_UPDATES,
      onUpdate: (u) => this.onUpdate(key, u),
      onStop: (why) => { reported = true; if (why !== 'stopped') void this.loseBinding(key, why === 'conflict' ? 'conflict' : 'unauthorized'); },
      onReach: () => this.noteReach(),
      home: this.home,
      now: this.now,
      sleep: this.deps.sleep,
      timeoutS: this.deps.pollTimeoutS,
    });
    // One loop per token: the previous loop on this key (or a pairing's) lets go of the lock first.
    const before = Promise.all([prev?.done, ...this.waitTokens.splice(0)]);
    // A token lock still held (the tick, a crashed run inside the lock's stale window) makes
    // `run()` return 'conflict' WITHOUT polling or reporting: retry until it frees, never deaf.
    const loop = async (): Promise<unknown> => {
      for (let attempt = 0; ; attempt++) {
        if (this.active.get(key) !== ab || ab.disabled || ab.halted) return 'stopped';
        reported = false;
        const why = await ab.poller!.run();
        if (why !== 'conflict' || reported || ab.halted) return why;
        await new Promise((r) => { const t = setTimeout(r, Math.min(30_000, 2_000 * (attempt + 1))); t.unref?.(); });
      }
    };
    ab.done = before.then(loop);
    return ab;
  }

  /** Bindings a pairing paused poll again (expired or voided without a confirm). */
  private resumePaused(paused: ActiveBinding[] | undefined, after: Promise<unknown>, managerYielded = false): void {
    if (managerYielded) void after.then(() => this.manager?.start());
    for (const ab of paused ?? []) {
      if (this.active.get(ab.key) !== ab || ab.disabled) continue;
      this.waitTokens.push(after);
      this.activate(ab.scope, ab.target, ab.binding);
    }
  }

  /** Stops a binding's loop on purpose (no lock retry afterwards). */
  halt(ab: ActiveBinding): void {
    ab.halted = true;
    ab.poller?.stop();
    // The failing loop is gone: the next outage gets its banner again (no "back" banner here,
    // nothing came back).
    if (this.unreachableSince() === null) this.reachBannered = false;
  }

  /** Shutdown: stop every loop and drop the token locks synchronously (the run's own finally
   *  releases them again, harmlessly). */
  releaseNow(): void {
    for (const ab of this.active.values()) { this.halt(ab); ab.poller?.release(); }
    for (const p of this.pairings.values()) { p.poller.stop(); p.poller.release(); }
    this.manager?.releaseNow();
  }

  /** Since when the longest-failing poller of this hub (bindings and the manager) has not
   *  reached Telegram; null while every one answers. */
  private unreachableSince(): number | null {
    const all = [...[...this.active.values()].map((ab) => (ab.disabled || ab.halted ? null : ab.poller?.unreachableSince() ?? null)), this.manager?.unreachableSince() ?? null];
    const out = all.filter((v): v is number => v !== null);
    return out.length ? Math.min(...out) : null;
  }

  /** A poller's reach changed: one banner when Telegram has been out of reach for
   *  `REACH_BANNER_MS`, one when it answers again (never silent, owner 2026-11-25). */
  noteReach(): void {
    const since = this.unreachableSince();
    if (since !== null && !this.reachBannered && this.now() - since >= REACH_BANNER_MS) {
      this.reachBannered = true;
      this.deps.banner?.('Telegram', BANNERS[this.anyLang()].lost);
    } else if (since === null && this.reachBannered) {
      this.reachBannered = false;
      this.deps.banner?.('Telegram', BANNERS[this.anyLang()].back);
    }
  }

  status(): TelegramStatusRow[] {
    const rows: TelegramStatusRow[] = [];
    for (const ab of this.active.values()) {
      const asks = this.liveGroupAsks(ab).map((a) => ({ id: a.id, title: a.title }));
      const out = ab.disabled || ab.halted ? null : ab.poller?.unreachableSince() ?? null;
      rows.push({
        scope: ab.scope, target: ab.target, state: ab.disabled ? 'disabled' : 'active', botUsername: ab.binding.botUsername,
        ...(ab.binding.managed ? { managed: true } : {}), ...(ab.disabled ? { disabledReason: ab.disabled } : {}),
        ...(this.awaitingStart.has(ab.key) ? { awaitingStart: true as const } : {}),
        ...(this.identityIssues.has(ab.key) ? { identityIssue: this.identityIssues.get(ab.key) } : {}),
        ...(ab.binding.groups?.length ? { groups: ab.binding.groups.map((g) => ({ chatId: g.chatId, title: g.title, boundAt: g.boundAt })) } : {}),
        ...(asks.length ? { groupAsks: asks } : {}),
        ...(out !== null ? { unreachableSince: new Date(out).toISOString() } : {}),
      });
    }
    for (const p of this.pairings.values()) {
      if (p.scope === 'manager') continue;
      const cur = p.book.current();
      // Pending = someone sent the link's /start and the native confirm is due (never before).
      if (!cur?.pendingUser || this.active.has(keyOf(p.scope, p.target))) continue;
      rows.push({ scope: p.scope, target: p.target, state: 'pending', botUsername: p.botUsername, userLabel: cur.pendingUser.label });
    }
    return rows;
  }

  // ── Pairing (B4, A1, C4) ──

  async beginPairing(input: { scope: TelegramScope | 'manager'; target: TelegramTarget; token: string; projectName: string; contextRoot?: string | null }): Promise<PairingStart> {
    const { scope, target, token } = input;
    if (!isValidToken(token)) throw new HubError(400, 'bad_token', 'That is not a bot token.');
    if (scope !== 'manager' && (!isValidScope(scope) || !isValidTarget(target))) throw new HubError(400, 'bad_target', 'Unknown target.');
    const transport = this.transportFor(token);
    let me;
    try {
      me = await transport.getMe();
      const hook = await transport.getWebhookInfo();
      if (hook?.url) throw new HubError(409, 'webhook_set', 'This bot has a webhook set; remove it in BotFather or with deleteWebhook first.');
    } catch (err) {
      if (err instanceof HubError) throw err;
      throw new HubError(400, 'bot_unreachable', redactToken((err as Error).message, token));
    }
    const botId = Number(me.id);
    const botUsername = String(me.username ?? '');
    if (!Number.isSafeInteger(botId) || !/^[A-Za-z0-9_]{1,64}$/.test(botUsername)) throw new HubError(400, 'bot_unreachable', 'Telegram did not name the bot.');
    // A bot already bound to ANOTHER target is refused (one bot, one target).
    for (const ab of this.active.values()) {
      if (ab.binding.botId === botId && !(scope !== 'manager' && ab.scope === scope && ab.target === target)) throw new HubError(409, 'bot_in_use', 'This bot is already connected to something else on this Mac.');
    }
    // A new bind for the target voids its previous pairing (B4).
    for (const [id, p] of [...this.pairings]) {
      if (p.scope === scope && p.target === target) { p.poller.stop(); this.pairings.delete(id); await p.done; this.resumePaused(p.paused, p.done, p.managerYielded); }
    }
    const book = new PairingBook(this.now);
    const pairing = book.mint({ scope: scope === 'manager' ? 'global' : scope, target: scope === 'manager' ? MANAGER_PAIRING_TARGET : target, botId, botUsername });
    const poller = new TelegramPoller({
      transport,
      token,
      state: memoryPollState(),
      allowedUpdates: ['message'],
      onUpdate: async (u) => { await this.onPairingUpdate(pairing.pairingId, u); return 'accepted'; },
      home: this.home,
      now: this.now,
      sleep: this.deps.sleep,
      timeoutS: this.deps.pollTimeoutS,
    });
    // An active binding polling the same token holds its lock: stop it while pairing anew.
    const managerYielded = scope === 'manager' ? (await this.manager?.yieldToken(token)) ?? false : false;
    const same = [...this.active.values()].filter((ab) => ab.binding.token === token);
    for (const ab of same) this.halt(ab);
    await Promise.all(same.map((ab) => ab.done));
    const live: LivePairing = {
      book, pairingId: pairing.pairingId, scope, target: scope === 'manager' ? MANAGER_PAIRING_TARGET : target, token,
      projectName: input.projectName, contextRoot: input.contextRoot ?? null, transport, poller, done: Promise.resolve(), botId, botUsername,
    };
    this.pairings.set(pairing.pairingId, live);
    live.done = poller.run().then((why) => {
      // A lock held elsewhere (e.g. the manager re-paired with its own live token): this pairing
      // cannot serve; whatever it paused polls again.
      if (why === 'conflict' && this.pairings.get(pairing.pairingId) === live) { this.pairings.delete(pairing.pairingId); this.resumePaused(live.paused, Promise.resolve(), live.managerYielded); }
      return why;
    });
    // Never confirmed in its 10 minutes: the loop stops and a binding it paused polls again.
    const expiry = setTimeout(() => {
      if (this.pairings.get(pairing.pairingId) !== live) return;
      this.pairings.delete(pairing.pairingId);
      live.poller.stop();
      this.resumePaused(same, live.done, managerYielded);
    }, PAIRING_TTL_MS + 1_000);
    expiry.unref?.();
    live.paused = same;
    live.managerYielded = managerYielded;
    const out: PairingStart = { pairingId: pairing.pairingId, deepLink: `https://t.me/${botUsername}?start=${pairing.payload}`, botUsername, expiresAt: pairing.expiresAt };
    if (scope === 'manager') {
      // The guide's step 3 hint (C1); the gate is the manager row's mode value (C2), never this.
      const can = (me as { can_manage_bots?: unknown }).can_manage_bots;
      live.canManageBots = can === true ? true : can === false ? false : null;
      out.canManageBots = live.canManageBots;
    }
    return out;
  }

  private async onPairingUpdate(pairingId: string, u: Obj): Promise<void> {
    const live = this.pairings.get(pairingId);
    if (!live) return;
    const out = live.book.onStart(u as unknown as TgUpdateLike);
    const chatId = Number(obj(obj(u.message)?.chat)?.id);
    if (out.result === 'pending' && Number.isSafeInteger(chatId)) {
      await live.transport.sendMessage(chatId, escapeHtml(LINES[live.contextRoot ? ownerLangOf({ root: live.contextRoot, id: 'main' }) : this.anyLang()].confirmOnMac)).catch(() => {});
    }
  }

  pairingPreview(pairingId: string): PairingPreview | null {
    const live = this.pairings.get(pairingId);
    const p = live?.book.preview(pairingId);
    if (!live || !p || !p.pendingUser) return null;
    return { projectName: live.projectName, target: live.target, botUsername: live.botUsername, botId: live.botId, userId: p.pendingUser.userId, userLabel: p.pendingUser.label };
  }

  /** The vault the pairing was minted in (AA1): null for the manager. */
  pairingContext(pairingId: string): { contextRoot: string | null; scope: TelegramScope | 'manager' } | null {
    const live = this.pairings.get(pairingId);
    return live ? { contextRoot: live.contextRoot, scope: live.scope } : null;
  }

  async confirmPairing(pairingId: string, shown: { botId: number; userId: number }): Promise<'ok' | 'gone' | 'mismatch'> {
    const live = this.pairings.get(pairingId);
    if (!live) return 'gone';
    const out = live.book.confirm(pairingId, shown);
    if (out.result !== 'ok') return out.result;
    this.pairings.delete(pairingId);
    live.poller.stop();
    this.waitTokens.push(live.done);
    const user = out.pairing.pendingUser!;
    const fields = { token: live.token, botId: live.botId, botUsername: live.botUsername, chatId: user.chatId, userId: user.userId, boundAt: new Date(this.now()).toISOString() };
    if (live.scope === 'manager') {
      // The paired user id becomes the OWNER ID (X2); a new token for the same bot re-keys (AA3).
      // The pairing loop lets go of the token's lock before the manager's own loop takes it.
      this.waitTokens = this.waitTokens.filter((p) => p !== live.done);
      await live.done;
      const b = await this.adoptManager(fields);
      await this.manager?.onPairingConfirmed(b, live.canManageBots ?? null);
      return 'ok';
    }
    // A confirmed bind that replaces an active one: the old bot says its last word first (C3).
    const key = keyOf(live.scope, live.target);
    const old = this.active.get(key);
    if (old && old.binding.botId !== live.botId) await this.lastMessage(old, 'info', LINES[langOf(old)].unbound());
    if (old) this.halt(old);
    if (old && (old.binding.botId !== live.botId || old.binding.chatId !== user.chatId || old.binding.userId !== user.userId)) {
      removeBindingDir(live.scope, live.target, this.home);
    }
    const binding = writeBinding(live.scope, live.target, withKeptGroups(live.scope, live.target, fields, this.home), this.home);
    const ab = this.activate(live.scope, live.target, binding);
    try { this.deps.ensureDispatcher?.(); } catch { /* the bind sheet names it; never fails the bind */ }
    void this.afterBound(ab, displayNameFor(ab, this.home));
    return 'ok';
  }

  /** The manager's adoption of its own pairing: `manager.ts` writes it (kept out of the Super path). */
  private async adoptManager(fields: Omit<BotBinding, 'v' | 'bindingHash'>): Promise<BotBinding> {
    const { writeManagerBinding } = await import('../../lib/telegram/config.js');
    return writeManagerBinding(fields, this.home);
  }

  async afterBound(ab: ActiveBinding, who: string): Promise<void> {
    await this.notice(ab, 'info', LINES[langOf(ab)].bound(who));
    await this.syncProfile(ab);
  }

  // ── Losing a binding (C3, D3) ──

  async unbind(scope: TelegramScope, target: TelegramTarget, opts: { keyed: boolean; replaceManagedToken?: (botId: number) => Promise<void> }): Promise<void> {
    const key = keyOf(scope, target);
    const ab = this.active.get(key);
    for (const [id, p] of [...this.pairings]) if (p.scope === scope && p.target === target) { p.poller.stop(); this.pairings.delete(id); }
    this.awaitingStart.delete(key);
    if (ab) {
      // The route only takes the owner's own page (fromPageHeaders), whose Remove button never sends the key: an unkeyed unbind is his own click, so the last line is quiet.
      await this.lastMessage(ab, 'info', LINES[langOf(ab)].unbound(), false);
      this.halt(ab);
      this.offTelegram(ab);
      this.active.delete(key);
      this.deps.handsfree?.onBindingLost?.(scope, target);
      if (ab.binding.managed && opts.replaceManagedToken) await opts.replaceManagedToken(ab.binding.botId).catch(() => { /* manager.ts marks the row */ });
    }
    removeBindingDir(scope, target, this.home);
    if (!opts.keyed) this.deps.banner?.('Telegram', BANNERS[ab ? langOf(ab) : this.anyLang()].removed);
  }

  private async loseBinding(key: BindingKey, why: 'conflict' | 'unauthorized' | 'tamper'): Promise<void> {
    const ab = this.active.get(key);
    if (!ab || ab.disabled) return;
    ab.disabled = why;
    this.halt(ab);
    this.offTelegram(ab);
    if (why !== 'unauthorized') await (why === 'conflict' ? this.lastMessage(ab, 'warn', LINES[langOf(ab)].conflict, true) : this.lastMessage(ab, 'access', LINES[langOf(ab)].tamper, true));
    // A 401 on a bot the manager made: the manager token may be out (Z4, AA3).
    if (why === 'unauthorized' && ab.binding.managed) this.manager?.raise('unauthorized');
    this.deps.handsfree?.onBindingLost?.(ab.scope, ab.target);
    this.deps.banner?.('Telegram', why === 'tamper' ? BANNERS[langOf(ab)].tamper : BANNERS[langOf(ab)].stopped);
  }

  /** Best-effort, from the in-memory binding, never longer than 5 s (D3). */
  private async lastMessage(ab: ActiveBinding, kind: NoticeKind, line: string, loud = false): Promise<void> {
    await Promise.race([
      ab.transport.sendMessage(ab.binding.chatId, noticeHtml(kind, line), loud ? {} : SILENT).catch(() => {}),
      new Promise((r) => { const t = setTimeout(r, LAST_MESSAGE_TIMEOUT_MS); t.unref?.(); }),
    ]);
  }

  /** The file still says what the hub wrote (tamper alarm). */
  private intact(ab: ActiveBinding): boolean {
    const r = readBinding(ab.scope, ab.target, this.home);
    return r.ok && r.binding.bindingHash === ab.binding.bindingHash;
  }

  // ── Sending ──

  async send(ab: ActiveBinding, html: string, extra: Obj = {}): Promise<{ message_id: number; text?: string }> {
    const sent = await (ab.transport.sendMessage(ab.binding.chatId, html, withQuiet(extra)) as Promise<{ message_id: number; text?: string }>);
    // What a reaction to it quotes (reactions.ts): the first words Telegram shows, memory only.
    if (Number.isSafeInteger(sent?.message_id) && typeof sent.text === 'string' && sent.text.trim()) {
      this.sentQuotes.set(msgKey(ab, sent.message_id), shortQuote(sent.text));
      if (this.sentQuotes.size > 2000) this.sentQuotes.delete(this.sentQuotes.keys().next().value as string);
    }
    return sent;
  }

  /** message id → the short quote of what the hub sent there (a reaction's note). Memory only. */
  private sentQuotes = new Map<string, string>();

  /** Markdown → one or more Telegram messages. */
  /** `blocks: 'hub'` only from a caller that draws the blocks itself afterwards (the Super's
   *  answer paths call `answerExtras`); every other caller (notices) keeps "Mac'te" lines.
   *  `reply.answers`: the owner turn this text answers; when he wrote again since, the first
   *  message is a native Telegram reply to his (B2). */
  async sendMarkdown(ab: ActiveBinding, md: string, reply?: { ref: string; quote?: string; answers?: string }, blocks: 'hub' | 'mac' = 'mac', fold: boolean | 'answer' = false): Promise<void> {
    // A Super's answer folds its `**Ayrıntı**` quote, never the answer or a state line (`'answer'`,
    // owner 2026-11-21, replacing the 2026-11-14 "never folds"); a question reads whole; a routine's forwarded result folds long.
    const first = this.replyParamsFor(ab, reply?.answers);
    let n = 0;
    for (const html of toTelegramMessages(redactSecrets(md), { blocks, fold, lang: langOf(ab) })) {
      const sent = await this.send(ab, html, n++ === 0 && first ? first : {});
      if (reply && Number.isSafeInteger(sent?.message_id)) this.noteReply(ab, sent.message_id, { ref: reply.ref, quote: reply.quote ?? md, from: 'super' });
    }
  }

  async reply(ab: ActiveBinding, line: string): Promise<void> {
    await this.send(ab, escapeHtml(line)).catch(() => {});
  }

  /** A fixed system line: meaning emoji + one italic sentence (`noticeHtml`). Silent unless
   *  `loud` (the owner has to do something). The only way the hub says a warning or a state. */
  async notice(ab: ActiveBinding, kind: NoticeKind, sentence: string, loud = false): Promise<void> {
    await this.send(ab, noticeHtml(kind, sentence), loud ? {} : SILENT).catch(() => {});
  }

  /** `notice`, but the same sentence on the same bot goes at most once a day (Doc 2026-11-21:
   *  the same hands-free, battery and error lines came up to 20 times). True when it went now. */
  async noticeOnce(ab: ActiveBinding, kind: NoticeKind, sentence: string, loud = false): Promise<boolean> {
    // The phone ledger keeps the day, so a restart does not say it again (phone-ledger.ts `once`).
    const l = this.ledgerOf(ab);
    const key = `notice|${sentence}`;
    // Taken while it is on its way (a second call does not send it twice), kept only once it
    // LANDED: a failed send must not hide the warning for a day (review r1).
    if (!l.once(ab.binding.chatId, key, NOTICE_ONCE_MS)) return false;
    const landed = await this.send(ab, noticeHtml(kind, sentence), loud ? {} : SILENT).then(() => true, () => false);
    if (!landed) l.unOnce(ab.binding.chatId, key);
    return landed;
  }

  /** The binding's phone ledger (one in memory for a binding made without `activate`: tests). */
  ledgerOf(ab: ActiveBinding): PhoneLedger {
    return ab.transport.ledger ?? (ab.transport.ledger = PhoneLedger.memory(this.now));
  }

  // ── Inbound ──

  // ── The Super a binding talks to (one path for every bot, owner 2026-11-14) ──

  /** The project a binding talks in: its own, or for a global member the first registered project
   *  that sees it (named residual: one project per global member). */
  rootOf(ab: ActiveBinding): string | null {
    if (ab.contextRoot) return ab.contextRoot;
    if (ab.scope !== 'global' || ab.target === 'super') return null;
    for (const v of listVaults(this.home)) {
      const root = join(v.path, '_dream_context');
      try { if (memberScope(root, ab.target, this.home) === 'global') return root; } catch { /* next */ }
    }
    return null;
  }

  /** The Super of a binding: main for the Super's bot, the member's own for a member's bot. */
  superOf(ab: ActiveBinding): BoundSuper | null {
    const root = this.rootOf(ab);
    if (!root) return null;
    return { root, id: ab.target === 'super' ? 'main' : superIdOfMember(ab.target) };
  }

  /** The live binding whose bot talks to this Super (`vault`'s main, or a member's own), or null.
   *  The chat's own mapping first; else the bindings, by the Super they talk to and its project. */
  bindingOfSuper(vault: string, id: SuperId, sessionId?: string): ActiveBinding | null {
    if (sessionId) {
      const ab = this.bindingOfSession(sessionId);
      if (ab && !ab.disabled && this.superOf(ab)?.id === id) return ab;
    }
    let vroot: string | null = null;
    try { const v = listVaults(this.home).find((x) => x.name === vault); vroot = v ? join(v.path, '_dream_context') : null; } catch { vroot = null; }
    for (const ab of this.active.values()) {
      if (ab.disabled) continue;
      const b = this.superOf(ab);
      if (b && b.id === id && (ab.projectName === vault || (vroot !== null && b.root === vroot))) return ab;
    }
    return null;
  }

  /** The bound Super's record, or null (no project, unreadable). A member's unborn Super reads empty. */
  async readBound(ab: ActiveBinding): Promise<SuperState | null> {
    const b = this.superOf(ab);
    if (!b) return null;
    try { return await readSuperState(b.root, b.id); } catch { return null; }
  }

  /** A member's own Super, born on its first message, judged on every one (`ensureMemberSuper`). */
  /** A member's own Super session by slug (born on first use), or why not; no notice (Slack's caller tells the Mac). */
  async memberSessionOf(root: string, slug: string): Promise<{ ok: true; session: string } | { ok: false; error: string }> {
    const birth = this.deps.memberSuper
      ?? (async (r: string, s2: string, home: string) => {
        const { stopMemberSuper } = await import('../routes/super.js');
        return ensureMemberSuper(r, s2, home, { stopSuper: stopMemberSuper });
      });
    try {
      const r = await birth(root, slug, this.home);
      return r.ok ? { ok: true, session: r.session } : { ok: false, error: r.error };
    } catch { return { ok: false, error: 'unknown_member' }; }
  }

  private async memberSession(ab: ActiveBinding, root: string): Promise<string | null> {
    const birth = this.deps.memberSuper
      ?? (async (r: string, slug: string, home: string) => {
        const { stopMemberSuper } = await import('../routes/super.js');
        return ensureMemberSuper(r, slug, home, { stopSuper: stopMemberSuper });
      });
    let r: MemberBirth;
    try { r = await birth(root, ab.target, this.home); } catch { r = { ok: false, status: 404, error: 'unknown_member', message: '' }; }
    if (r.ok) return r.session;
    const line = r.error === 'member_off' ? LINES[langOf(ab)].memberOff(ab.target)
      : r.error === 'member_unapproved' ? LINES[langOf(ab)].memberUnapproved(ab.target)
        : r.error === 'not_owner' ? LINES[langOf(ab)].memberNotOwner(ab.target) : LINES[langOf(ab)].memberNotFound;
    await this.notice(ab, r.error === 'unknown_member' ? 'warn' : 'info', line, r.error === 'unknown_member');
    return null;
  }

  async onUpdate(key: BindingKey, u: Obj): Promise<UpdateDisposition> {
    const ab = this.active.get(key);
    if (!ab || ab.disabled) return 'accepted';
    // A group's update takes its own branch, before anything private can see it (tg-grup G1): only
    // the room runner and the bind / unbind / owner-command handlers ever read it.
    if (obj(u.my_chat_member) || isGroupUpdate(u)) { await this.onGroupUpdate(ab, u); return 'accepted'; }
    if (!isAuthorized(u as unknown as TgUpdateLike, ab.binding)) {
      // G3: a press by anyone but the owner reaches no record and no handler; he sees one toast.
      const cb = obj(u.callback_query);
      if (cb) await ab.transport.answerCallbackQuery(String(cb.id ?? ''), roomSays(tapLang(cb.from)).notYourButton(await this.ownerNameOf(ab))).catch(() => {});
      this.strangers.note(u as unknown as TgUpdateLike);
      return 'accepted';
    }
    if (!this.intact(ab)) { await this.loseBinding(key, 'tamper'); return 'accepted'; }
    if (u.message_reaction) { await this.onReaction(ab, u); return 'accepted'; }
    const cb = obj(u.callback_query);
    if (cb) { await this.onCallback(ab, cb); return 'accepted'; }
    const msg = obj(u.message);
    if (!msg) return 'accepted';
    // A reply to a rating prompt is his note (W3 E7): taken before any run or session lookup.
    if (this.rateHook && await this.rateHook.onReply(ab, Number(u.update_id), msg)) return 'accepted';
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    // "Kendim yazayım" waiting (slack-izin-profili D11): his next private text or voice note, never
    // a reply to something else and never a command, is the person's line.
    if (this.captureHook && !msg.reply_to_message && !text.startsWith('/') && await this.captureHook(ab, msg)) return 'accepted';
    // A reply to a live run's output goes to that run's stdin before anything else (W4, H6).
    if (this.messageHook && await this.messageHook(ab, msg)) return 'accepted';
    if (text.startsWith('/')) {
      // The owner's first /start on a bot the manager just made (bare or with any payload): the
      // intro it could not send before (C4). Past isAuthorized above: a stranger's changes nothing.
      const intro = /^\/start(?:@\w+)?(?:\s|$)/.test(text) ? this.awaitingStart.get(key) : undefined;
      if (intro) {
        this.awaitingStart.delete(key);
        await this.reply(ab, LINES[langOf(ab)].intro(intro.name, intro.projectName));
        return 'accepted';
      }
      if (await this.deps.handsfree?.onCommand?.(this, key, u)) return 'accepted';
      if (this.commandHook && await this.commandHook(ab, u)) return 'accepted';
      const isSuper = ab.target === 'super';
      if (/^\/start(?:@\w+)?(?:\s|$)/.test(text)) { await this.reply(ab, isSuper ? LINES[langOf(ab)].here : LINES[langOf(ab)].memberHere); return 'accepted'; }
      const cmd = /^\/([a-z_]+)/i.exec(text)?.[1]?.toLowerCase() ?? '';
      await this.notice(ab, 'info', isSuper ? LINES[langOf(ab)].unknownCommand : cmd === 'gundem' || cmd === 'handsfree' ? LINES[langOf(ab)].superOnlyCommand(cmd) : LINES[langOf(ab)].memberUnknownCommand);
      return 'accepted';
    }
    if (text && this.interceptText && await this.interceptText(ab, msg)) return 'accepted';
    return this.onOwnerMessage(ab, Number(u.update_id), msg);
  }

  // ── Groups (tg-grup C1-C5, D1-D10) ──

  /** The room runner (`room-agent.ts`, wired by start.ts). Null: groups are read by nobody. */
  rooms: RoomRunner | null = null;

  /** A `/bagla` the owner wrote in an unbound group, waiting for the Mac's native confirm (D3).
   *  Memory only: a restart voids it (he writes /bagla again). */
  private groupAsks = new Map<string, { id: string; key: BindingKey; chatId: number; title: string; at: number }>();

  private liveGroupAsks(ab: ActiveBinding): { id: string; key: BindingKey; chatId: number; title: string; at: number }[] {
    const out = [];
    for (const [id, a] of [...this.groupAsks]) {
      if (this.now() - a.at > PAIRING_TTL_MS) { this.groupAsks.delete(id); continue; }
      if (a.key === ab.key) out.push(a);
    }
    return out;
  }

  /** The owner's first name, as Telegram shows his private chat (a group hears "Mehmet onayladı").
   *  Asked once per binding; a neutral word when Telegram does not say. */
  private ownerNames = new Map<BindingKey, string>();
  async ownerNameOf(ab: ActiveBinding): Promise<string> {
    const have = this.ownerNames.get(ab.key);
    if (have) return have;
    const chat = await ab.transport.call<{ first_name?: string; username?: string }>('getChat', { chat_id: ab.binding.chatId }).catch(() => null);
    const name = ownerName(oneLine(chat?.first_name ?? chat?.username ?? '', 32));
    if (chat) this.ownerNames.set(ab.key, name);
    return name;
  }

  /** The session of the Super a binding talks to, or null (the owner was told why): main's when it
   *  is on, a member's own (born on its first use). */
  async sessionOfBound(ab: ActiveBinding): Promise<string | null> {
    const root = this.rootOf(ab);
    if (!root) return null;
    if (ab.target === 'super') {
      const state = await this.readBound(ab);
      return state?.enabled && state.session ? state.session : null;
    }
    return this.memberSession(ab, root);
  }

  /**
   * THE one way to a group (G4): only a {@link GroupKind}, only to a group this binding permits,
   * never a button (no call here carries a keyboard). A voice (`room-voice`) and a file
   * (`room-file`) ride only an approved request's result (`RoomRunner.say`); `html` is then their
   * caption. Every other sender of the hub has no target and reaches the private chat only. True
   * when Telegram took it.
   */
  async sendRoom(ab: ActiveBinding, chatId: number, kind: GroupKind, html: string, payload?: RoomPayload): Promise<boolean> {
    if (!isGroupKind(kind)) throw new Error('not a group kind');
    if (!Number.isSafeInteger(chatId) || chatId >= 0 || !(ab.binding.groups ?? []).some((g) => g.chatId === chatId)) return false;
    if (this.active.get(ab.key) !== ab || ab.disabled || ab.halted) return false;
    const took = (p: Promise<unknown>): Promise<boolean> => p.then(() => true, () => false);
    if (kind === 'room-typing') return took(ab.transport.sendChatAction(chatId, html === 'record_voice' ? 'record_voice' : 'typing'));
    // The working reaction on a message of this group (`html` = its message id).
    if (kind === 'room-react') {
      const mid = Number(html);
      return Number.isSafeInteger(mid) && mid > 0 ? took(ab.transport.setMessageReaction(chatId, mid, ROOM_WORKING_EMOJI)) : false;
    }
    if (kind === 'room-voice') {
      if (!payload || payload.kind !== 'voice') return false;
      return took(ab.transport.sendVoice(chatId, payload.file, { ...(html ? { caption: html } : {}), duration: Math.max(1, Math.ceil(payload.seconds)) }));
    }
    if (kind === 'room-file') {
      if (!payload || payload.kind !== 'file') return false;
      // A picture Telegram will not take as a photo (too big, an odd shape) goes as a document.
      if (payload.photo && await took(ab.transport.sendPhoto(chatId, payload.file, html || undefined))) return true;
      return took(ab.transport.sendDocument(chatId, payload.file, html || undefined));
    }
    if (!html.trim()) return false;
    return took(ab.transport.sendMessage(chatId, html, {}));
  }

  /** A file to the owner's PRIVATE chat (a Slack room takes no file: slack-izin-profili D4). */
  async sendPrivateFile(ab: ActiveBinding, file: UploadFile, photo: boolean): Promise<boolean> {
    if (this.active.get(ab.key) !== ab || ab.disabled || ab.halted) return false;
    const took = (p: Promise<unknown>): Promise<boolean> => p.then(() => true, () => false);
    if (photo && await took(ab.transport.sendPhoto(ab.binding.chatId, file))) return true;
    return took(ab.transport.sendDocument(ab.binding.chatId, file));
  }

  /** Writes the binding's groups (hub only, C2) and makes the live binding the one written. */
  private writeGroups(ab: ActiveBinding, groups: NonNullable<BotBinding['groups']>): void {
    const { v: _v, bindingHash: _h, groups: _g, ...fields } = ab.binding;
    ab.binding = writeBinding(ab.scope, ab.target, { ...fields, ...(groups.length ? { groups } : {}) }, this.home);
  }

  /** A group's update (G1): service messages first (D3), then the owner's bind and unbind, the
   *  owner-only commands (D8), and an addressed message of a permitted group to its room (D5). */
  private async onGroupUpdate(ab: ActiveBinding, u: Obj): Promise<void> {
    const mcm = obj(u.my_chat_member);
    if (mcm) {
      const chatId = Number(obj(mcm.chat)?.id);
      const member = obj(mcm.new_chat_member);
      const left = member && Number(obj(member.user)?.id) === ab.binding.botId && (member.status === 'left' || member.status === 'kicked');
      if (left && this.boundGroup(ab, chatId)) { await this.removeGroup(ab, chatId, 'left'); return; }
      // Made admin, or no longer admin, in a bound group: whether its mentions reach the bot
      // changes with it (privacy mode). Said once, only when it truly changed.
      const isSelf = member && Number(obj(member.user)?.id) === ab.binding.botId;
      const was = String(obj(mcm.old_chat_member)?.status ?? '');
      const now = String(member?.status ?? '');
      const admin = (s: string) => s === 'administrator' || s === 'creator';
      if (isSelf && this.boundGroup(ab, chatId) && admin(was) !== admin(now) && (now === 'member' || admin(now))) {
        const me = await ab.transport.call<{ can_read_all_group_messages?: unknown }>('getMe').catch(() => null);
        if (me && typeof me === 'object' && me.can_read_all_group_messages === true) return;
        const says = roomSays(await this.unaskedLang(ab, chatId));
        await this.sendRoom(ab, chatId, 'room-line', escapeHtml(admin(now) ? says.nowHearing(`@${ab.binding.botUsername}`) : says.deafAgain));
      }
      return;
    }
    const cb = obj(u.callback_query);
    if (cb) {
      // No button is ever sent to a group (G4): a tap there reaches nothing.
      const presser = obj(cb.from);
      const own = Number(presser?.id) === ab.binding.userId && presser?.is_bot !== true;
      await ab.transport.answerCallbackQuery(String(cb.id ?? ''), own ? LINES[langOf(ab)].stale : roomSays(tapLang(presser)).notYourButton(await this.ownerNameOf(ab))).catch(() => {});
      return;
    }
    const msg = obj(u.message);
    const chat = obj(msg?.chat);
    const chatId = Number(chat?.id);
    if (!msg || !Number.isSafeInteger(chatId)) return;
    const bound = this.boundGroup(ab, chatId);
    // The old group became a supergroup: its binding moves, only from a message of the bound old id.
    const to = Number(msg.migrate_to_chat_id);
    if (msg.migrate_to_chat_id !== undefined) {
      if (bound && Number.isSafeInteger(to) && to < 0 && !this.boundGroup(ab, to)) {
        const lang = this.knownRoomLang(ab, chatId);
        this.rooms?.stop(ab, chatId);
        this.writeGroups(ab, (ab.binding.groups ?? []).map((g) => (g.chatId === chatId ? { ...g, chatId: to } : g)));
        // The same people under a new id: the language they write in moves with them.
        if (lang) try { writeRoom(ab.scope, ab.target, { ...readRoom(ab.scope, ab.target, to, this.home), lang }, this.home); } catch { /* the next message tells it again */ }
      }
      return;
    }
    if (Array.isArray(msg.new_chat_members)) {
      const names = (msg.new_chat_members as Obj[]).filter((m) => m && m.is_bot !== true).map((m) => oneLine(String(m.first_name ?? m.username ?? ''), 40)).filter(Boolean);
      if (bound && names.length) await this.notice(ab, 'info', (await this.ownerLines(ab)).joined(bound.title, names.join(', ')));
      return;
    }
    if (obj(msg.left_chat_member)) {
      if (bound && Number(obj(msg.left_chat_member)?.id) === ab.binding.botId) await this.removeGroup(ab, chatId, 'left');
      return;
    }
    const upd = u as unknown as TgUpdateLike;
    const actor = actorOf(upd, ab.binding);
    if (actor === 'stranger') { this.strangers.note(upd); return; }
    const text = typeof msg.text === 'string' ? msg.text : '';
    const c = commandOf(text);
    const forMe = c && (c.bot === null || c.bot.toLowerCase() === ab.binding.botUsername.toLowerCase());
    if (c && forMe && (c.cmd === 'bagla' || c.cmd === 'birak')) {
      // Only the owner binds or unbinds; anyone else's word changes nothing and gets no answer.
      if (actor !== 'owner' || !this.intact(ab)) return;
      if (c.cmd === 'bagla') await this.askGroupBind(ab, chatId, cleanLabel(String(chat?.title ?? '')) || LINES[langOf(ab)].group);
      else if (bound) await this.removeGroup(ab, chatId, 'owner');
      return;
    }
    if (!bound) return;
    const admitted = admit(upd, ab.binding);
    // Not addressed to the bot: never read, stored or journaled (D4).
    if (!admitted || admitted.room.kind !== 'group') return;
    if (!this.intact(ab)) { await this.loseBinding(ab.key, 'tamper'); return; }
    if (c && c.bot !== null && ['dur', 'durum', 'gundem', 'handsfree', 'start'].includes(c.cmd)) {
      // D8: the owner's commands answer in his private chat; a member hears one fixed line.
      if (actor !== 'owner') { await this.sendRoom(ab, chatId, 'room-line', escapeHtml(roomSays(roomLang(text)).ownerOnly(await this.ownerNameOf(ab)))); return; }
      const priv = { ...u, message: { ...msg, chat: { id: ab.binding.chatId, type: 'private' }, text: `/${c.cmd}` } };
      if (await this.deps.handsfree?.onCommand?.(this, ab.key, priv)) return;
      if (this.commandHook && await this.commandHook(ab, priv)) return;
      return;
    }
    this.rooms?.onMessage(ab, chatId, msg);
  }

  /** The language last known in a group, from its room record, or null. */
  private knownRoomLang(ab: ActiveBinding, chatId: number): RoomLang | null {
    try { return readRoom(ab.scope, ab.target, chatId, this.home).lang ?? null; } catch { return null; }
  }

  /** The language of a group line that answers no message (bound, admin gained or lost): the last
   *  one known in the group, else the owner's, else null (English). Read only: no Super is born for it. */
  private async unaskedLang(ab: ActiveBinding, chatId: number): Promise<RoomLang | null> {
    const known = this.knownRoomLang(ab, chatId);
    if (known) return known;
    return knownOwnerLang(this.superOf(ab));
  }

  /** The owner's language where no one bot speaks (a Mac banner, the manager's bot): the first
   *  bound Super that knows it, else a member's, else a project of this Mac (his first bot has no
   *  bound one yet), else English. */
  anyLang(): RoomLang {
    const bots = [...this.active.values()].sort((a, b) => Number(b.target === 'super') - Number(a.target === 'super'));
    return anyOwnerLang([...bots.map((ab) => this.superOf(ab)), ...this.vaults().map((v) => ({ root: v.contextRoot, id: 'main' as const }))]);
  }

  /** The fixed lines the owner reads about a group, in his language. */
  private async ownerLines(ab: ActiveBinding): Promise<typeof ROOM_LINES['en']> {
    return ROOM_LINES[await ownerLangOf(this.superOf(ab))];
  }

  private boundGroup(ab: ActiveBinding, chatId: number): { chatId: number; title: string } | null {
    return (ab.binding.groups ?? []).find((g) => g.chatId === chatId) ?? null;
  }

  /** D3: the owner's `/bagla` in a group opens the Mac's native confirm (Settings › Telegram). */
  private async askGroupBind(ab: ActiveBinding, chatId: number, title: string): Promise<void> {
    if (!Number.isSafeInteger(chatId) || chatId >= 0) return;
    if (this.boundGroup(ab, chatId)) { await this.notice(ab, 'info', (await this.ownerLines(ab)).alreadyBound(title)); return; }
    for (const [id, a] of [...this.groupAsks]) if (a.key === ab.key && a.chatId === chatId) this.groupAsks.delete(id);
    const id = mintPairingSecret();
    this.groupAsks.set(id, { id, key: ab.key, chatId, title, at: this.now() });
    const say = await this.ownerLines(ab);
    await this.notice(ab, 'info', say.bindAsked(title), true);
    this.deps.banner?.('Telegram', say.bindBanner(title));
  }

  /** What Rust shows for a group bind (D3); null when the id is wrong, expired or used. */
  groupBindPreview(id: string): GroupBindPreview | null {
    const a = this.groupAsks.get(id);
    if (!a || this.now() - a.at > PAIRING_TTL_MS) return null;
    const ab = this.active.get(a.key);
    if (!ab || ab.disabled) return null;
    const ident = ab.target === 'super' ? null : identityFor({ scope: ab.scope, target: ab.target, contextRoot: ab.contextRoot, projectName: ab.projectName }, this.home, langOf(ab));
    return {
      projectName: ab.projectName, target: ab.target, targetLabel: ab.target === 'super' ? agentDisplayName({ target: 'super', projectName: ab.projectName }) : ident?.name ?? ab.target,
      botUsername: ab.binding.botUsername, botId: ab.binding.botId, chatId: a.chatId, title: a.title,
    };
  }

  /** The vault a group bind belongs to (the route checks it against the page's vault). */
  groupBindContext(id: string): { contextRoot: string | null } | null {
    const a = this.groupAsks.get(id);
    const ab = a ? this.active.get(a.key) : undefined;
    return ab ? { contextRoot: ab.contextRoot } : null;
  }

  /** The owner's click on the native confirm (D3): binds only if what he was shown still matches. */
  async confirmGroupBind(id: string, shown: { botId: number; chatId: number }): Promise<'ok' | 'gone' | 'mismatch'> {
    const a = this.groupAsks.get(id);
    if (!a || this.now() - a.at > PAIRING_TTL_MS) return 'gone';
    const ab = this.active.get(a.key);
    if (!ab || ab.disabled || ab.halted) return 'gone';
    if (shown.botId !== ab.binding.botId || shown.chatId !== a.chatId) return 'mismatch';
    this.groupAsks.delete(id);
    if (!this.intact(ab)) { await this.loseBinding(ab.key, 'tamper'); return 'gone'; }
    if (!this.boundGroup(ab, a.chatId)) {
      this.writeGroups(ab, [...(ab.binding.groups ?? []), { chatId: a.chatId, title: a.title, boundAt: new Date(this.now()).toISOString() }]);
    }
    // Privacy mode (every bot's default, managed ones too): a plain @mention never reaches a bot
    // that is not an admin. The group and the owner are told how to reach it, never left silent.
    const hears = await this.hearsMentions(ab, a.chatId);
    const says = roomSays(await this.unaskedLang(ab, a.chatId));
    await this.sendRoom(ab, a.chatId, 'room-line', escapeHtml(hears === false ? says.boundDeaf : says.bound(`@${ab.binding.botUsername}`)));
    await this.notice(ab, 'info', (await this.ownerLines(ab)).groupBound(a.title));
    if (hears === false) await this.notice(ab, 'warn', (await this.ownerLines(ab)).groupDeaf(a.title), true);
    return 'ok';
  }

  /**
   * Does Telegram hand this bot a plain @mention in this group? Yes when privacy mode is off for
   * the bot (`getMe.can_read_all_group_messages`) or the bot is the group's admin (admins get every
   * message). Null when Telegram does not say (a failed call): no claim either way.
   */
  async hearsMentions(ab: ActiveBinding, chatId: number): Promise<boolean | null> {
    const me = await ab.transport.call<{ can_read_all_group_messages?: unknown }>('getMe').catch(() => null);
    if (me && typeof me === 'object' && me.can_read_all_group_messages === true) return true;
    const m = await ab.transport.call<{ status?: unknown }>('getChatMember', { chat_id: chatId, user_id: ab.binding.botId }).catch(() => null);
    if (!m || typeof m !== 'object' || typeof m.status !== 'string') return null;
    return m.status === 'administrator' || m.status === 'creator';
  }

  /** A group stops: removed from the binding, its room stopped (a running turn killed, waiting
   *  requests dropped), the owner told. `settings` and `owner` also make the bot leave the group. */
  async removeGroup(ab: ActiveBinding, chatId: number, why: 'left' | 'owner' | 'settings'): Promise<boolean> {
    const g = this.boundGroup(ab, chatId);
    if (!g) return false;
    this.rooms?.stop(ab, chatId);
    this.writeGroups(ab, (ab.binding.groups ?? []).filter((x) => x.chatId !== chatId));
    if (why !== 'left') await ab.transport.call('leaveChat', { chat_id: chatId }).catch(() => {});
    await this.notice(ab, 'info', (await this.ownerLines(ab)).groupLeft(g.title));
    return true;
  }

  /** "Gruptan çıkar" (Settings): the vault's own page names the target and the group. */
  async removeGroupOf(scope: TelegramScope, target: TelegramTarget, chatId: number): Promise<boolean> {
    const ab = this.active.get(keyOf(scope, target));
    if (!ab || ab.disabled) return false;
    return this.removeGroup(ab, chatId, 'settings');
  }

  /**
   * His reaction on one of the bot's messages (owner 2026-11-09): a NOTE for the agent's next
   * turn, never a turn of its own, never an answer, never an approval (reactions.ts). Reached
   * only past `isAuthorized`. A removal drops that message's note.
   */
  private async onReaction(ab: ActiveBinding, u: Obj): Promise<void> {
    const r = parseReaction(u);
    if (!r || r.chatId !== ab.binding.chatId || r.userId !== ab.binding.userId) return;
    // Only what the bot sent: a reaction on his own message quotes nothing.
    const mapped = this.replyOf(ab, r.messageId);
    const quote = this.sentQuotes.get(msgKey(ab, r.messageId)) ?? (mapped?.from === 'super' ? mapped.quote : null);
    // The bound Super's next turn reads it (main's, or the member's own).
    const session = (await this.readBound(ab))?.session ?? null;
    if (session) telegramReactionNotes.add(`super:${session}`, r.messageId, r.emojis, quote, this.now());
  }

  /** The journal, for a branch outside the hub (the rating note, rate.ts). */
  editJournal(ab: ActiveBinding, fn: (pending: JournalEntry[]) => JournalEntry[]): void {
    this.journal(ab, fn);
  }

  /**
   * A voice note of his saved and transcribed with the retry ladder, for a branch outside a Super
   * turn (the rating note). Null when the message holds no voice note.
   */
  async hearVoice(ab: ActiveBinding, msg: Obj, contextRoot: string): Promise<{ ok: true; text: string } | { ok: false } | null> {
    const media = pickInboundMedia(msg);
    if (!media || (media.kind !== 'voice' && media.kind !== 'audio')) return null;
    const saved = await saveInbound({ transport: ab.transport, contextRoot, media, now: this.now(), lang: langOf(ab) });
    if (!saved.ok) return { ok: false };
    const heard = await this.transcribeVoiceNote(ab, saved.path, true);
    return heard.ok ? heard : { ok: false };
  }

  private journal(ab: ActiveBinding, fn: (pending: JournalEntry[]) => JournalEntry[]): void {
    const io = this.pollIO(ab);
    const s = io.read();
    io.write({ ...s, pending: fn(s.pending) });
  }

  /**
   * Leftovers from the last run (E2, F5). A message of his that never reached any Super (no ref:
   * it was still waiting for its Super to start when the app stopped or restarted) is DELIVERED
   * now, in order, never lost (owner 2026-11-16: "yeniden başlattığımda da çalışmadı"); it was
   * handed to nobody, so it cannot arrive twice. Anything else (handed to a Super that then died,
   * or kept without its words) gets one notice per kind, as before. Then cleared.
   */
  private recoverJournal(ab: ActiveBinding): void {
    const io = this.pollIO(ab);
    const s = io.read();
    if (!s.pending.length) return;
    const replay = s.pending.filter((e) => this.replayable(ab, e));
    // A note to a rating prompt has its own rule (W3 E7): replayed within its run's window.
    const notes = this.rateHook ? s.pending.filter((e) => e.kind === 'rate-note') : [];
    const lines = s.pending.filter((e) => !replay.includes(e) && !notes.includes(e)).map((e) => (e.written ? LINES[langOf(ab)].writtenNotDone : LINES[langOf(ab)].notWritten));
    io.write({ ...s, pending: [...replay, ...notes] });
    for (const e of notes) this.rateHook!.replay(ab, e);
    void (async () => { for (const l of new Set(lines)) await this.notice(ab, 'warn', l, true); })();
    if (!replay.length) return;
    void this.notice(ab, 'info', LINES[langOf(ab)].replaying(replay.length));
    for (const e of replay) {
      ab.chain = ab.chain.then(() => this.replayOwnerMessage(ab, e)).catch(() => { /* one failed link never stops the next */ });
    }
  }

  /** A journal entry delivered at the next start: his own text or media, never handed to a Super,
   *  younger than `JOURNAL_REPLAY_MAX_MS`, and still from the paired account. */
  private replayable(ab: ActiveBinding, e: JournalEntry): boolean {
    if (e.written || e.ref || !e.msg || (e.kind !== 'text' && e.kind !== 'media')) return false;
    if (this.now() - e.at > JOURNAL_REPLAY_MAX_MS) return false;
    return isAuthorized({ update_id: e.updateId, message: e.msg } as unknown as TgUpdateLike, ab.binding);
  }

  /** One kept message, delivered as it would have been: its Super resolved now (started if it
   *  sleeps), its wait counted from now. */
  private async replayOwnerMessage(ab: ActiveBinding, e: JournalEntry): Promise<void> {
    const drop = () => this.journal(ab, (p) => p.filter((x) => x.updateId !== e.updateId));
    const msg = e.msg as Obj;
    const root = this.rootOf(ab);
    if (!root) { drop(); await this.notice(ab, 'warn', LINES[langOf(ab)].notWritten, true); return; }
    let session: string | null;
    if (ab.target === 'super') {
      const state = await this.readBound(ab);
      if (!state?.enabled || !state.session) { drop(); await (this.superOff ? this.superOff(ab) : this.notice(ab, 'info', LINES[langOf(ab)].superOff)); return; }
      session = state.session;
    } else {
      session = await this.memberSession(ab, root);
      if (!session) { drop(); return; }
    }
    this.journal(ab, (p) => p.map((x) => (x.updateId === e.updateId ? { ...x, at: this.now() } : x)));
    try {
      await this.deliver(ab, e.updateId, msg, session, root);
    } catch {
      drop();
      await this.notice(ab, 'warn', LINES[langOf(ab)].notWritten, true);
    }
  }

  private async onOwnerMessage(ab: ActiveBinding, updateId: number, msg: Obj): Promise<UpdateDisposition> {
    const root = this.rootOf(ab);
    if (!root) { if (ab.target !== 'super') await this.notice(ab, 'warn', LINES[langOf(ab)].memberNotFound, true); return 'accepted'; }
    let session: string | null;
    if (ab.target === 'super') {
      const state = await this.readBound(ab);
      if (!state?.enabled || !state.session) { await (this.superOff ? this.superOff(ab) : this.notice(ab, 'info', LINES[langOf(ab)].superOff)); return 'accepted'; }
      session = state.session;
    } else {
      // A member's own Super: born on the first message, judged on every one (off, unapproved).
      session = await this.memberSession(ab, root);
      if (!session) return 'accepted';
    }
    const media = pickInboundMedia(msg);
    // His message itself is kept until a Super takes it: a restart meanwhile delivers it (recoverJournal).
    this.journal(ab, (p) => [...p, { updateId, kind: media ? 'media' : 'text', written: false, at: this.now(), msg }]);
    // Confirmed now (journaled); delivered in order behind the previous message.
    const sid = session;
    ab.chain = ab.chain.then(() => this.deliver(ab, updateId, msg, sid, root).catch(async () => {
      this.journal(ab, (p) => p.filter((e) => e.updateId !== updateId));
      await this.notice(ab, 'warn', LINES[langOf(ab)].notWritten, true);
    })).catch(() => { /* one failed link never stops the next delivery */ });
    return 'accepted';
  }

  private async deliver(ab: ActiveBinding, updateId: number, msg: Obj, sessionId: string, root: string): Promise<void> {
    const drop = () => this.journal(ab, (p) => p.filter((e) => e.updateId !== updateId));
    const paths: string[] = [];
    let spoken: string | null = null;
    const media = pickInboundMedia(msg);
    if (media) {
      const saved = await saveInbound({ transport: ab.transport, contextRoot: root, media, now: this.now(), lang: langOf(ab) });
      if (!saved.ok) { await this.notice(ab, 'file', saved.line, true); if (!msg.text && !msg.caption) { drop(); return; } }
      else if (media.kind === 'voice' || media.kind === 'audio') {
        // Tried again while the Mac is busy; a note no pass cured waits on his "Tekrar dene"
        // button, never as a bare file path in the agent's turn (owner 2026-11-15).
        const heard = await this.transcribeVoiceNote(ab, saved.path, true);
        if (heard.ok) {
          spoken = heard.text;
          await this.send(ab, voiceEchoHtml(spoken, langOf(ab)), SILENT).catch(() => {});
        } else {
          if (heard.retryable) await this.offerVoiceRetry(ab, saved.path, sessionId, 1, msg.forward_origin ? inboundTurnText({ forward_origin: msg.forward_origin }) : '');
          if (!msg.text && !msg.caption) { drop(); return; }
        }
      } else paths.push(saved.path);
    }
    let text = inboundTurnText(msg, paths);
    if (spoken) text = `🎙 ${spoken}${text ? `\n\n${text}` : ''}`;
    if (!text.trim()) { drop(); return; }
    // A hub-built header (a reply to a bot message, an agenda line's "Yaz", W5 M4/N6) goes first.
    const head = this.turnPrefix ? this.turnPrefix(ab, msg) : '';
    if (head) text = `${head}\n\n${text}`;
    // His own words beside the turn (C3): the header, quotes, forwards and file paths stay out.
    const arrivedAt = this.pollIO(ab).read().pending.find((e) => e.updateId === updateId)?.at ?? this.now();
    const ref = await this.injectText(ab, updateId, text, sessionId, null, telegramOwnText(msg, spoken), { arrivedAt });
    // A hold cut short by a stop or a replaced binding keeps its journal entry: the next start
    // reports it (recoverJournal) instead of it vanishing.
    if (!ref) { if (this.serving(ab)) drop(); return; }
    const mid = Number(msg.message_id);
    if (Number.isSafeInteger(mid)) {
      this.noteReply(ab, mid, { ref, quote: inboundTurnText(msg, []) || (spoken ?? ''), from: 'owner' });
      this.noteOwnerMessage(ab, ref, mid);
    }
  }

  /**
   * A voice note → its transcript. With `ladder`, a failure a later pass can cure (whisper not
   * answering, memory pressure, the model reloading) is tried again after `VOICE_RETRY_DELAYS_MS`,
   * and he hears once that it is being retried. `retryable` false = no tap can cure it (no ffmpeg,
   * he was told how to install it).
   */
  private async transcribeVoiceNote(ab: ActiveBinding, path: string, ladder: boolean): Promise<{ ok: true; text: string } | { ok: false; retryable: boolean }> {
    const delays = ladder ? (this.deps.voiceRetryDelaysMs ?? VOICE_RETRY_DELAYS_MS) : [];
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => { const h = setTimeout(r, ms); h.unref?.(); }));
    let told = false;
    for (let pass = 0; ; pass++) {
      try {
        if (!this.deps.transcribeVoice) throw new Error('no_transcriber');
        const text = ((await this.deps.transcribeVoice(path)) ?? '').trim();
        if (text) return { ok: true, text };
        // An EMPTY transcript under load is a failure, never "nothing said": it takes the same
        // retry path (the 21:45 note of 2026-11-15 was dropped in silence this way).
        throw new Error('stt_failed');
      } catch (err) {
        const code = String((err as Error)?.message ?? '');
        if (/ffmpeg_missing/.test(code)) {
          await this.notice(ab, 'warn', LINES[langOf(ab)].needFfmpeg, true);
          return { ok: false, retryable: false };
        }
        if (!VOICE_TRANSIENT.test(code) || pass >= delays.length || !this.started) return { ok: false, retryable: true };
        if (!told) { told = true; await this.notice(ab, 'info', LINES[langOf(ab)].voiceRetrying); }
        await sleep(delays[pass]);
      }
    }
  }

  /** "Sesli notu yazıya çeviremedim" with a "Tekrar dene" button bound to that note's file and
   *  Super; past `VOICE_TAP_MAX` tries a plain line instead. `forwarded`: the forward's own label when
   *  somebody else speaks in it, kept with the button so a later transcript is never his words. */
  private async offerVoiceRetry(ab: ActiveBinding, path: string, sessionId: string, tries: number, forwarded: string): Promise<void> {
    if (tries > VOICE_TAP_MAX) { await this.notice(ab, 'warn', LINES[langOf(ab)].voiceTapMax(VOICE_TAP_MAX), true); return; }
    await this.sendButtons(ab, noticeHtml('warn', LINES[langOf(ab)].voiceFailed), [[LINES[langOf(ab)].tryAgain]], { kind: 'voice-retry', sessionId, singleUse: true }, { path, tries, ...(forwarded ? { forwarded } : {}) })
      .catch(() => this.notice(ab, 'warn', LINES[langOf(ab)].voiceFailed, true));
  }

  /**
   * His "Tekrar dene" tap: the same file transcribed again, in this binding's order; heard, it goes
   * to the agent as the voice note it was (echo + 🎙 turn); not heard, a fresh button. Its own cap
   * (`VOICE_TAP_MAX`), never the agent's `voice retry` cap. Reached only past the tap check.
   */
  private voiceRetryTap(ab: ActiveBinding, rec: ButtonRecord & { data?: Obj }): string {
    const path = typeof rec.data?.path === 'string' ? rec.data.path : '';
    const tries = Number(rec.data?.tries) || 1;
    const forwarded = typeof rec.data?.forwarded === 'string' ? rec.data.forwarded : '';
    const sessionId = rec.sessionId ?? '';
    if (!path || !sessionId || !existsSync(path)) return LINES[langOf(ab)].voiceGone;
    ab.chain = ab.chain.then(async () => {
      const heard = await this.transcribeVoiceNote(ab, path, false);
      if (!heard.ok) { if (heard.retryable) await this.offerVoiceRetry(ab, path, sessionId, tries + 1, forwarded); return; }
      await this.send(ab, voiceEchoHtml(heard.text, langOf(ab)), SILENT).catch(() => {});
      await this.injectText(ab, this.syntheticUpdateId(), `🎙 ${heard.text}${forwarded ? `\n\n${forwarded}` : ''}`, sessionId, null, forwarded ? '' : heard.text, { arrivedAt: this.now() });
    }).catch(() => { /* one failed link never stops the next delivery */ });
    return LINES[langOf(ab)].voiceRetryTap;
  }

  // ── Native reply (B2): an answer to an OLDER owner message is a Telegram reply to it. Memory only. ──

  /** `${key}:${ref}` → the owner's Telegram message that opened that turn. */
  private ownerMsgOfRef = new Map<string, number>();
  /** Per binding: the owner's latest message id. */
  private lastOwnerMsg = new Map<BindingKey, number>();

  private noteOwnerMessage(ab: ActiveBinding, ref: string, messageId: number): void {
    this.ownerMsgOfRef.set(`${ab.key}:${ref}`, messageId);
    if (this.ownerMsgOfRef.size > 2000) this.ownerMsgOfRef.delete(this.ownerMsgOfRef.keys().next().value as string);
    this.lastOwnerMsg.set(ab.key, messageId);
  }

  /** The `reply_parameters` an answer to `ref` carries: only when the owner wrote again since that
   *  message (an answer to his latest one reads in place, a quote would be noise). */
  private replyParamsFor(ab: ActiveBinding, ref: string | undefined): Obj | null {
    if (!ref) return null;
    const mid = this.ownerMsgOfRef.get(`${ab.key}:${ref}`);
    if (mid === undefined || this.lastOwnerMsg.get(ab.key) === mid) return null;
    return { reply_parameters: { message_id: mid, allow_sending_without_reply: true } };
  }

  // ── Replies (M4, N6): message_id → what a reply to it means. Memory only (it holds a quote). ──

  private replies = new Map<string, { ref: string; quote: string; from: 'super' | 'owner' }>();

  noteReply(ab: ActiveBinding, messageId: number, entry: { ref: string; quote: string; from: 'super' | 'owner' }): void {
    this.replies.set(msgKey(ab, messageId), entry);
    if (this.replies.size > 2000) this.replies.delete(this.replies.keys().next().value as string);
  }

  replyOf(ab: ActiveBinding, messageId: number): { ref: string; quote: string; from: 'super' | 'owner' } | null {
    return this.replies.get(msgKey(ab, messageId)) ?? null;
  }

  /** The owner's own message under `ref` in this binding's chat (the newest), or null: what a
   *  spoken summary replies to. Read from this binding's entries only. */
  ownerMessageOf(ab: ActiveBinding, refs: readonly (string | null | undefined)[]): number | null {
    const head = msgKey(ab, '');
    // In order: the first ref that names one of his messages wins (a part ref never does: it falls
    // through to the turn's own ref).
    for (const ref of refs) {
      if (!ref) continue;
      let found: number | null = null;
      for (const [k, e] of this.replies) {
        if (e.from !== 'owner' || e.ref !== ref || !k.startsWith(head)) continue;
        const mid = Number(k.slice(head.length));
        if (Number.isSafeInteger(mid) && (found === null || mid > found)) found = mid;
      }
      if (found !== null) return found;
    }
    return null;
  }

  /**
   * One owner-facing answer to Telegram: its text as before, then its `dream-voice` block spoken as
   * a voice bubble (plan telegram-sesli-ozet, C4a; one block per text, `voiceAnswer`). True when
   * anything landed.
   * A failed text send throws, as `sendMarkdown` does; the voice never throws.
   */
  async sendAnswer(ab: ActiveBinding, md: string, sessionId: string | null, reply: { ref: string; quote?: string; answers?: string } | undefined, blocks: 'hub' | 'mac', replyRefs: readonly (string | null | undefined)[] = []): Promise<boolean> {
    return (await this.sendAnswerSpoken(ab, md, sessionId, reply, blocks, replyRefs)).landed;
  }

  /** `sendAnswer`, also saying whether a voice was sent (its block, or a voice day's own words). */
  private async sendAnswerSpoken(...[ab, raw, sessionId, reply, blocks, replyRefs = []]: Parameters<TelegramHub['sendAnswer']>): Promise<{ landed: boolean; voiced: boolean; voiceOff: boolean }> {
    // The Super's own off switch (`<!-- voice:off -->`): he asked for text in words the matcher
    // missed; the voice day ends before this answer goes, so this answer is text already.
    const { text: md, off: voiceOff } = voiceOffMark(raw);
    if (voiceOff) this.voiceDays.delete(ab.key);
    let { text, voice } = voiceAnswer(md);
    // A voice day (he asked for voice there today): an answer with no block speaks its own words,
    // its bold line and every web link beside it (Doc 2026-11-21, item 7; a voice never says a link).
    if (!voice && this.voiceDayOn(ab)) {
      const spoken = voiceDayAnswer(text);
      if (spoken) { voice = spoken.voice; text = spoken.text; }
    }
    let landed = false;
    // The result and its pictures as one message (owner 2026-11-25, "sonuç albümün yazısı"): only
    // an answer to his latest message (a reply-quote rides on a text message alone).
    const album = text.trim() && blocks === 'hub' && this.answerAlbum && !this.replyParamsFor(ab, reply?.answers)
      ? await this.answerAlbum(ab, text, sessionId ?? '').catch(() => null) : null;
    if (album !== null) {
      if (reply) this.noteReply(ab, album, { ref: reply.ref, quote: reply.quote === raw ? text : reply.quote ?? text, from: 'super' });
      landed = true;
    } else if (text.trim()) {
      await this.sendMarkdown(ab, text, reply ? { ...reply, quote: reply.quote === raw ? text : reply.quote } : undefined, blocks, 'answer');
      landed = true;
    }
    if (text.trim() && album === null) await this.answerExtras?.(ab, text, sessionId ?? '').catch(() => {});
    if (voice) {
      const spoke = await sendVoiceSummary(this, ab, voice, {
        replyTo: this.ownerMessageOf(ab, replyRefs),
        sessionId,
      });
      landed = spoke || landed;
    }
    return { landed, voiced: !!voice, voiceOff };
  }

  /** `sendAnswer` for a Super text of these turns: once it returns, an answer that had a voice to
   *  send (its `dream-voice` block, or a voice day speaking its words; review r1) marks them voiced
   *  (the voice reply lands its voice or its line + text; a text send that throws never reached
   *  it), read at turn end. */
  private async answerFor(turns: readonly TgTurn[], ...args: Parameters<TelegramHub['sendAnswer']>): Promise<boolean> {
    const { landed, voiced, voiceOff } = await this.sendAnswerSpoken(...args);
    if (voiceOff) for (const t of turns) t.wantsVoice = false;
    if (voiced) {
      for (const t of turns) t.voiced = true;
      const sid = args[2];
      if (landed && sid) this.voicedCount.set(sid, (this.voicedCount.get(sid) ?? 0) + 1);
    }
    return landed;
  }

  /** W5 seams, set by `wireTelegramW5`: commands (/dur /durum /gundem), the header a turn opens
   *  with, and what an answer's blocks become (pictures, buttons). */
  commandHook: ((ab: ActiveBinding, update: Obj) => Promise<boolean>) | null = null;
  turnPrefix: ((ab: ActiveBinding, msg: Obj) => string) | null = null;
  answerExtras: ((ab: ActiveBinding, text: string, sessionId: string) => Promise<void>) | null = null;
  /** A short answer whose only extras are its pictures, sent as ONE album with the answer as its
   *  caption (blocks.ts `sendCaptionedAnswer`): the message id, or null = send it the usual way. */
  answerAlbum: ((ab: ActiveBinding, text: string, sessionId: string) => Promise<number | null>) | null = null;
  /** A text that answers the hub itself (a rich ask's "Not ekle", W5): never a turn. */
  interceptText: ((ab: ActiveBinding, msg: Obj) => Promise<boolean>) | null = null;
  /** "Kendim yazayım" (slack-izin-profili D11): the room runner's capture of his next private message. */
  captureHook: ((ab: ActiveBinding, msg: Obj) => Promise<boolean>) | null = null;
  /** A prompt richer than one single-select question (multi-select, several questions, M3). */
  richQuestion: ((ab: ActiveBinding, sessionId: string, q: PendingQuestion) => Promise<boolean>) | null = null;
  /** W5: the drawings a rich send already put on Telegram (by request id), for a text fallback. */
  richDrawn: ((id: string) => ReadonlySet<string> | undefined) | null = null;
  /** "Bu projede Super kapalı" with a Super'i aç button (N5). */
  superOff: ((ab: ActiveBinding) => Promise<void>) | null = null;
  /** The owner just turned away (`flushAway`): the Super-side senders (asks.ts) send what is still
   *  open, each once (their own sent guards). */
  readonly awayFlushers = new Set<(ab: ActiveBinding) => Promise<void>>();
  /** A Super turn ended and every message it sent is out (in line with its sends). asks.ts brings
   *  a question card this turn buried back to the bottom. */
  readonly turnEnders = new Set<(ab: ActiveBinding, sessionId: string, turn: SuperTurnSpan) => Promise<void>>();
  /** Super session → its running turn (memory only; gone at idle and at gone). */
  private turnSpans = new Map<string, SuperTurnSpan>();

  /** The answer paths leave the blocks to `answerExtras` only when it is wired. */
  private extrasMode(): 'hub' | 'mac' { return this.answerExtras ? 'hub' : 'mac'; }

  /** The live Telegram turn of a Super chat (its ref), or null. */
  telegramTurnOf(sessionId: string): string | null {
    for (const t of this.turns.values()) if (t.sessionId === sessionId) return t.ref;
    return null;
  }

  /** Writes one owner turn into the project's Super under a fresh Telegram ref (B1, D1): the
   *  window reopened when needed; the ref put in the store BEFORE the text goes; turns.json,
   *  status and typing begun. False = it did not reach the Super (the owner was told). */
  async injectText(ab: ActiveBinding, updateId: number, text: string, sessionId: string, as: { kind: 'run-report'; cardRef: string } | { kind: 'schedule' } | { kind: 'room-request'; requestId: string; member?: { still: () => boolean } } | null = null, own = '', hold: { arrivedAt: number } | null = null): Promise<string | false> {
    const drop = () => this.journal(ab, (p) => p.filter((e) => e.updateId !== updateId));
    // Only a caller on `ab.chain` (his message, his voice tap) may wait for a closed Super: a button
    // handler runs inside the poll loop and keeps the 45 s fail-fast, as do run reports and schedules.
    let inj: ReturnType<typeof chatInjector>;
    // A person's request (izin-genis C7): the room runner tries again and tells him once, not this.
    const member = as?.kind === 'room-request' ? as.member : undefined;
    if (hold) {
      const r = await this.holdInjector(ab, sessionId, hold.arrivedAt);
      if (r === 'stopped') return false;
      if (r === 'expired') return false;
      inj = r;
    } else {
      // Only his own message may reopen the Super's window; a run report or a schedule never
      // opens one (owner 2026-11-30: an automation popped a second app window over his work).
      inj = await this.waitInjector(ab, sessionId, { window: as === null });
      if (!inj) { if (!member) await this.notice(ab, 'warn', LINES[langOf(ab)].cannotOpen, true); return false; }
    }
    // The Super may have taken a minute to wake: his permission is read again right before it goes.
    if (member && !member.still()) return false;
    const ref = this.mintRef(ab);
    telegramRefs.put(inj.chatRegistryId, ref, { updateId, at: this.now(), written: false, kind: as?.kind ?? 'text', ...(as?.kind === 'run-report' ? { cardRef: as.cardRef } : {}), ...(as?.kind === 'room-request' ? { requestId: as.requestId } : {}) });
    // Handed to a Super now: his words leave the journal (a replay could only repeat them).
    this.journal(ab, (p) => p.map((e) => { if (e.updateId !== updateId) return e; const { msg: _m, ...rest } = e; return { ...rest, ref, chatRegistryId: inj.chatRegistryId }; }));
    const dir = bindingDir(ab.scope, ab.target, this.home);
    const turns = readTurns(dir, this.home);
    const fresh = turns.turns.filter((t) => this.now() - t.firstAt < TURN_ROUTABLE_MS);
    const rec: TurnRecord = { ref, updateId, chatId: ab.binding.chatId, sessionId, firstAt: this.now() };
    writeTurns(dir, { v: 1, turns: [...fresh, rec].slice(-500) }, this.home);
    this.superSessions.set(sessionId, ab.key);
    // A voice day starts with his asking for voice there and ends with his asking for text.
    if (!as && asksForText(own)) this.voiceDays.delete(ab.key);
    else if (!as && asksForVoice(own)) this.voiceDays.set(ab.key, dayOf(this.now()));
    this.beginTurn(ab, ref, sessionId, !as && (asksForVoice(own) || this.voiceDayOn(ab))); // his own words only, never a card's question
    // `own` only for a message he wrote (`deliver`); a card tap, a run report or a schedule has none.
    // His own room message (an own request) carries his words too: they count as his word there.
    const r = await inj.sendOwnerText(withTelegramRef(ref, text), { ref, source: as ? as.kind : 'telegram-text', ...((!as || as.kind === 'room-request') && own.trim() ? { own } : {}) });
    if (!r.ok) {
      telegramRefs.forget(inj.chatRegistryId, ref);
      this.endTurn(ref);
      drop();
      if (!member) await this.notice(ab, 'warn', LINES[langOf(ab)].notWritten, true);
      return false;
    }
    // A run report or a scheduled job is the app's, not a message he wrote: it moves no presence.
    if (!as) {
      noteOwnerChannelKey(this.agentKeyOf(ab), 'telegram', this.now());
      // He is writing: the night's results come now, before his answer.
      void this.flushNight(ab, true).catch(() => {});
      try { this.deps.handsfree?.onPresence?.(this, ab.key, 'telegram'); } catch { /* best-effort */ }
      this.flushAway();
      writeAwayState(this.ownerAway(), this.home, this.now());
    }
    return ref;
  }

  /** The Super binding of a project by vault name, or null. */
  superBindingOfVault(vault: string): ActiveBinding | null {
    for (const ab of this.active.values()) if (ab.target === 'super' && !ab.disabled && ab.projectName === vault && ab.contextRoot) return ab;
    return null;
  }

  /** A synthetic update id for turns the hub writes from a button (no Telegram message behind them). */
  private synth = 0;
  syntheticUpdateId(): number { this.synth -= 1; return this.synth; }

  /** A fresh 6-char base-36 ref, never one already in turns.json (B1). */
  private mintRef(ab: ActiveBinding): string {
    const taken = new Set(readTurns(bindingDir(ab.scope, ab.target, this.home), this.home).turns.map((t) => t.ref));
    for (;;) {
      const ref = randomInt(0, 36 ** 6).toString(36).padStart(6, '0');
      if (TG_REF_RE.test(ref) && !taken.has(ref) && !this.turns.has(ref)) return ref;
    }
  }

  /** A binding's current wait for a closed Super: its deadline counted from the FIRST waiting
   *  message's arrival, told once when it starts and once when it runs out. */
  private holding = new Map<BindingKey, { deadline: number; reported: boolean }>();

  /** This binding is still the live one of a running hub. */
  private serving(ab: ActiveBinding): boolean {
    return this.started && this.active.get(ab.key) === ab && !ab.disabled && !ab.halted;
  }

  /**
   * The injector for an owner message on `ab.chain`: the window reopened as `waitInjector` does,
   * and when it does not come up the message WAITS (owner 2026-11-15) — the link opened again every
   * `INJECTOR_RETRY_MS`, served the moment the Super registers. One spell per binding: it starts at
   * the first waiting message's arrival and lasts `INJECTOR_HOLD_MS`; messages queued behind it share
   * that deadline (order holds, none waits past it) and he hears "bekliyor" once and, if it runs out,
   * "ulaşmadı" once. `stopped` = the hub stopped or the binding was replaced: nothing said.
   */
  private async holdInjector(ab: ActiveBinding, sessionId: string, arrivedAt: number): Promise<NonNullable<ReturnType<typeof chatInjector>> | 'stopped' | 'expired'> {
    // Queued behind a stop: no link reopened, no "bekliyor" line, the journal keeps it.
    if (!this.serving(ab)) return 'stopped';
    let spell = this.holding.get(ab.key);
    // A message that arrived after the last spell ran out opens a new one.
    if (spell && arrivedAt > spell.deadline) { this.holding.delete(ab.key); spell = undefined; }
    let inj = spell && this.now() >= spell.deadline ? chatInjector(sessionId) : await this.waitInjector(ab, sessionId);
    if (!inj && !spell) {
      spell = { deadline: arrivedAt + (this.deps.injectorHoldMs ?? INJECTOR_HOLD_MS), reported: false };
      this.holding.set(ab.key, spell);
      await this.notice(ab, 'warn', LINES[langOf(ab)].holding, true);
    }
    const retryMs = this.deps.injectorRetryMs ?? INJECTOR_RETRY_MS;
    while (!inj && spell && this.serving(ab) && this.now() < spell.deadline) {
      inj = await this.registeredWithin(sessionId, Math.min(retryMs, Math.max(0, spell.deadline - this.now())));
      if (!inj && this.serving(ab) && this.now() < spell.deadline) inj = await this.waitInjector(ab, sessionId);
    }
    // Served only while this binding is still the live one: a re-pair or token refresh meanwhile
    // replays the message on the new binding (recoverJournal), so this chain must not write it too.
    if (inj && this.serving(ab)) { this.holding.delete(ab.key); return inj; }
    if (!this.serving(ab)) { if (this.holding.get(ab.key) === spell) this.holding.delete(ab.key); return 'stopped'; }
    if (spell && !spell.reported) { spell.reported = true; await this.notice(ab, 'warn', LINES[langOf(ab)].heldExpired, true); }
    return 'expired';
  }

  /** The injector if the Super registers within `ms`, else null. Opens nothing. */
  private registeredWithin(sessionId: string, ms: number): Promise<ReturnType<typeof chatInjector>> {
    const have = chatInjector(sessionId);
    if (have || ms <= 0) return Promise.resolve(have);
    return new Promise((resolve) => {
      const off = onChatInjector((sid) => { if (sid === sessionId) { clearTimeout(timer); off(); resolve(chatInjector(sid)); } });
      const timer = setTimeout(() => { off(); resolve(null); }, ms);
      timer.unref?.();
    });
  }

  /** The live injector; else the Super started by the server itself, with no window (owner
   *  2026-11-16: a slept or closed Super never woke from Telegram, because only a window could
   *  start it); else, when the server may not start it, the window reopened through its session
   *  link and awaited (A3). `window: false` (work nobody at the Mac asked for: a run report, a
   *  schedule) stops before that last step: it never opens a window. */
  private async waitInjector(ab: ActiveBinding, sessionId: string, opts: { window: boolean } = { window: true }) {
    return this.injectorFor({ root: this.rootOf(ab), scope: ab.scope, target: ab.target, projectName: ab.projectName }, sessionId, opts);
  }

  /**
   * The injector of an agent's Super, by the agent rather than a bot (slack-uye-botlari C2: a Slack
   * agent may have no Telegram bot): the live one, else the Super woken headless, else (`window`)
   * its window reopened. The Telegram path calls it through `waitInjector`, unchanged.
   */
  async injectorFor(who: { root: string | null; scope: string; target: string; projectName?: string | undefined }, sessionId: string, opts: { window: boolean } = { window: true }) {
    const have = chatInjector(sessionId);
    if (have) return have;
    const root = who.root;
    if (root && this.deps.wakeHeadless) {
      const vault = (this.deps.vaults?.() ?? []).find((v) => v.contextRoot === root)?.name ?? (who.scope !== 'global' ? who.projectName : undefined);
      const woke = await this.deps.wakeHeadless({ contextRoot: root, sessionId, member: who.target === 'super' ? null : who.target, home: this.home, ...(vault ? { vault } : {}) }).catch(() => 'refused' as const);
      if (woke !== 'refused') {
        const inj = await this.registeredWithin(sessionId, this.deps.injectorWaitMs ?? INJECTOR_WAIT_MS);
        if (inj) return inj;
      }
    }
    if (!opts.window) return null;
    // A member's own Super opens on its stage through the same session link (AgentSurface).
    const link = root ? appLinkForContextRoot(root, { kind: 'session', claudeId: sessionId } as never, this.home) : null;
    if (!link) return null;
    const asked = this.now();
    appendOpenLog('telegram_open', { session: sessionId.slice(0, 8) }, this.home);
    return new Promise<ReturnType<typeof chatInjector>>((resolve) => {
      let done = false;
      const finish = (v: ReturnType<typeof chatInjector>) => {
        if (done) return;
        done = true; clearTimeout(timer);
        appendOpenLog(v ? 'telegram_opened' : 'telegram_open_timeout', { session: sessionId.slice(0, 8), ms: this.now() - asked }, this.home);
        // Timed out: keep listening a while, so the log says whether (and when) it opened after all.
        if (!v) {
          const lateOff = onChatInjector((sid) => {
            if (sid !== sessionId) return;
            lateOff(); clearTimeout(lateTimer);
            appendOpenLog('telegram_opened_late', { session: sessionId.slice(0, 8), ms: this.now() - asked }, this.home);
          });
          const lateTimer = setTimeout(() => lateOff(), 5 * 60_000);
          lateTimer.unref?.();
        }
        off(); resolve(v);
      };
      const off = onChatInjector((sid) => { if (sid === sessionId) finish(chatInjector(sid)); });
      const timer = setTimeout(() => finish(null), this.deps.injectorWaitMs ?? INJECTOR_WAIT_MS);
      timer.unref?.();
      try { (this.deps.openLink ?? openInBackground)(link); } catch { finish(null); }
    });
  }

  private onRefWritten(chatRegistryId: string, ref: string): void {
    for (const ab of this.active.values()) {
      const s = this.pollIO(ab).read();
      if (!s.pending.some((e) => e.ref === ref && e.chatRegistryId === chatRegistryId && !e.written)) continue;
      this.journal(ab, (p) => p.map((e) => (e.ref === ref && e.chatRegistryId === chatRegistryId ? { ...e, written: true } : e)));
    }
  }

  private onRefDropped(chatRegistryId: string, ref: string, written: boolean): void {
    // A dropped ref's turn is over, whatever happened to it: its typing and status stop.
    const t = this.turns.get(ref);
    if (t && (!written || getChat(chatRegistryId)?.status === 'gone' || !getChat(chatRegistryId))) this.endTurn(ref);
    for (const ab of this.active.values()) {
      const s = this.pollIO(ab).read();
      const hit = s.pending.find((e) => e.ref === ref && e.chatRegistryId === chatRegistryId);
      if (!hit) continue;
      this.journal(ab, (p) => p.filter((e) => e !== hit && !(e.ref === ref && e.chatRegistryId === chatRegistryId)));
      // Settled on a clean result while the chat lives = done. Otherwise the owner is told (F5).
      const entry = getChat(chatRegistryId);
      const clean = written && !!entry && entry.status !== 'gone';
      if (!clean) void this.notice(ab, 'warn', written ? LINES[langOf(ab)].writtenNotDone : LINES[langOf(ab)].notWritten, true);
    }
  }

  // ── Turn status: typing and the final line ──

  private beginTurn(ab: ActiveBinding, ref: string, sessionId: string, wantsVoice = false): void {
    const turn: TgTurn = { ref, key: ab.key, chatId: ab.binding.chatId, sessionId, startedAt: this.now(), typing: null, answered: false, wantsVoice, voiced: false };
    this.turns.set(ref, turn);
    const tick = () => {
      // Never forever: a chat that died mid-turn, or a turn past its cap, stops typing.
      const live = getChat(sessionId);
      if (!live || live.status === 'gone' || this.now() - turn.startedAt > TURN_TYPING_CAP_MS) { this.endTurn(ref); return; }
      void ab.transport.sendChatAction(ab.binding.chatId, 'typing').catch(() => {});
    };
    tick();
    turn.typing = setInterval(tick, TYPING_EVERY_MS);
    turn.typing.unref?.();
  }

  private endTurn(ref: string): TgTurn | null {
    const t = this.turns.get(ref);
    if (!t) return null;
    if (t.typing) clearInterval(t.typing);
    t.typing = null;
    this.turns.delete(ref);
    return t;
  }

  // No status message (owner 2026-11-15): Telegram carries only what the Super itself writes. The
  // jobs of a turn are said by the Super, or asked for with /durum (commands.ts `statusText`).

  private noteUserSent(sessionId: string, source: string | undefined): void {
    // Presence is not read here: only words typed on the Mac end it (`backAtMac`), whichever chat.
    if (!this.superSessions.has(sessionId)) return;
    const cur = this.turnInputs.get(sessionId) ?? { telegram: new Set<string>(), mac: false };
    // A scheduled job's turn answers on Telegram like his own text there (super-rutin C5).
    if (!telegramSideSource(source)) cur.mac = true;
    this.turnInputs.set(sessionId, cur);
  }

  private onChatChange(entry: ChatEntry, from: string): void {
    const key = this.superSessions.get(entry.sessionId);
    if (!key) return;
    const ab = this.active.get(key);
    // A card, the turn's end or the chat's end: the text this turn wrote goes first, in order.
    if (entry.status === 'asking' || entry.status === 'idle' || entry.status === 'gone') {
      this.flushHeld(entry.sessionId, entry.status === 'asking');
      // Then the turn's own question cards: its text is final, so they go UNDER it.
      this.releaseAfterTurn(entry.sessionId);
    }
    if (entry.status === 'asking' && entry.pendingQuestion && ab) void this.sendPrompt(ab, entry.sessionId, entry.pendingQuestion).catch(() => {});
    if ((entry.status === 'working' || entry.status === 'starting') && !this.turnStartedAt.has(entry.sessionId)) this.turnStartedAt.set(entry.sessionId, Date.now());
    if ((entry.status === 'idle' || entry.status === 'gone') && from !== entry.status) {
      this.askInTurn.delete(entry.sessionId);
      this.turnStartedAt.delete(entry.sessionId);
    }
    if (entry.status === 'gone') {
      this.tails.delete(entry.sessionId);
      this.landedCount.delete(entry.sessionId);
      this.voicedCount.delete(entry.sessionId);
      this.turnSpans.delete(entry.sessionId);
      for (const t of [...this.turns.values()]) if (t.sessionId === entry.sessionId) this.endTurn(t.ref);
    }
    if (entry.status !== 'idle' && entry.status !== 'gone' && !this.turnSpans.has(entry.sessionId) && ab) {
      // What the bot had posted when this turn began, read in line with the sends before it.
      const span: SuperTurnSpan = { startedAt: this.now(), before: -1 };
      this.turnSpans.set(entry.sessionId, span);
      this.queueSend(entry.sessionId, async () => { span.before = ab.transport.lastSentMessageId(ab.binding.chatId); return false; });
    }
    if (entry.status === 'idle' && from !== 'idle') {
      this.turnInputs.delete(entry.sessionId);
      // The turn's last short text, if it still is the last: his answer. Queued after every text
      // of the turn, so it is read once they all went their way.
      const sid = entry.sessionId;
      // The turn is over: its own verdict (notice.ts) decides the held tail's sound.
      const verdict = (this.deps.turnVerdict ?? superTurnVerdict)(sid);
      this.queueSend(sid, async () => {
        const tail = this.tails.get(sid);
        this.tails.delete(sid);
        return tail ? this.onAssistantText(sid, tail.text, { turns: tail.turns, inputs: tail.inputs, mark: tail.mark, turn: tail.turn, cards: tail.cards, tail: true, counts: verdict ?? tail.counts ?? true }) : false;
      });
      // After everything this turn sent (in line with its sends): a card it buried comes back.
      const span = this.turnSpans.get(entry.sessionId);
      this.turnSpans.delete(entry.sessionId);
      if (span && ab && !ab.disabled && this.turnEnders.size) {
        this.queueSend(entry.sessionId, async () => {
          for (const f of [...this.turnEnders]) await f(ab, entry.sessionId, span).catch(() => {});
          return false;
        });
      }
      // The agenda pin follows what the turn moved.
      if (ab && !ab.disabled) this.queueSend(entry.sessionId, async () => { await this.refreshPin(ab).catch(() => {}); return false; });
      // Every text of this turn was emitted before its `result`: the ones still sending are here.
      const sending = this.textChains.get(entry.sessionId);
      for (const t of [...this.turns.values()]) {
        if (t.sessionId !== entry.sessionId) continue;
        this.endTurn(t.ref);
        if (!ab) continue;
        void (async () => {
          await sending;
          // No turn-end receipt: the answer is already there. Only a turn that ended with no text
          // for the owner says one plain line (it failed or stopped while he waits). A turn whose
          // text was held first waits for the Super's corrected answer: nothing landed in the
          // grace = he got nothing, so he hears that.
          if (t.answered) {
            // He asked for a voice and the answer carried no block (owner 2026-11-16: a member said
            // "sesli mesaj gidiyor" with none): say so, never let a claim stand for the voice.
            if (t.wantsVoice && !t.voiced) await this.notice(ab, 'warn', LINES[langOf(ab)].voiceMissing, true);
            return;
          }
          if (t.held) {
            const before = this.landedCount.get(sid) ?? 0;
            const voicedBefore = this.voicedCount.get(sid) ?? 0;
            await (this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => { const h = setTimeout(r, ms); h.unref?.(); })))(HELD_RETELL_GRACE_MS);
            if ((this.landedCount.get(sid) ?? 0) > before) {
              // The corrected answer came (in a turn of its own): a voice he asked for that it did not carry is told.
              if (t.wantsVoice && !t.voiced && (this.voicedCount.get(sid) ?? 0) === voicedBefore) await this.notice(ab, 'warn', LINES[langOf(ab)].voiceMissing, true);
              return;
            }
          }
          await this.notice(ab, 'warn', LINES[langOf(ab)].endedSilent, true);
        })();
      }
    }
  }

  // ── Outbound: which answer goes back (B1, M1, N7, E3) ──

  /** The send-time route of this binding for these refs (route.ts): the hub's send path and the
   *  turn builder's `<telegram-turn>` decision both read it. */
  routeOf(ab: ActiveBinding, refs: readonly string[]): PhoneRoute {
    return phoneRoute({ streams: this.streams(ab), wide: this.onTelegram(ab), routable: (r) => this.routable(ab, r) }, refs);
  }

  /** Can a turn of this Super chat with these refs reach his phone through its bot? (talimat-yuku
   *  K2: the `<telegram-turn>` block rides iff it can.) Synchronous, read as the turn is written.
   *  No binding known for the chat yet (a restart, a New session): the send path refreshes the map
   *  before it sends, so the answer may still reach the phone; while any bot is live the block
   *  rides (fail-safe) and the map refreshes for the next turn. A chat a finished refresh found in
   *  no binding, or no live bot at all: no. */
  phoneBoundNow(sessionId: string, refs: readonly string[]): boolean {
    const ab = this.bindingOfSession(sessionId);
    if (!ab) {
      if (this.unboundSessions.has(sessionId)) return false;
      void this.refreshSuperSessions().then(() => {
        if (!this.superSessions.has(sessionId)) this.unboundSessions.add(sessionId);
      }).catch(() => { /* unreadable: no binding */ });
      return [...this.active.values()].some((b) => !b.disabled);
    }
    if (ab.disabled) return false;
    return phoneBound(this.routeOf(ab, refs));
  }

  /** Is `ref` a Telegram ref of this binding, still routable (24 h hard cap from first injection)? */
  routable(ab: ActiveBinding, ref: string): boolean {
    return readTurns(bindingDir(ab.scope, ab.target, this.home), this.home).turns.some((t) => t.ref === ref && this.now() - t.firstAt < TURN_ROUTABLE_MS);
  }

  /** A Telegram owner turn of this Super chat is in flight (W4: a run card posted in it is sent). */
  hasTelegramTurn(sessionId: string): boolean {
    return [...this.turns.values()].some((t) => t.sessionId === sessionId);
  }

  bindingOfSession(sessionId: string): ActiveBinding | null {
    const key = this.superSessions.get(sessionId);
    if (key) return this.active.get(key) ?? null;
    return null;
  }

  /** Refreshes the Super chat → binding map from each bound project's state (streaming needs it
   *  for chats no Telegram text has reached yet). */
  async refreshSuperSessions(): Promise<void> {
    for (const ab of this.active.values()) {
      // Main's or the member's own: unreadable or unborn, nothing routes.
      const s = await this.readBound(ab);
      if (s?.session) this.superSessions.set(s.session, ab.key);
    }
  }

  /** He wrote on the Mac, in any dreamcontext chat of any project (owner 2026-11-09): the automatic
   *  Telegram part ends machine-wide, silently (owner 2026-11-09: no unprompted mode note; the
   *  answers simply stop coming to Telegram). A hands-free run started by hand is never touched
   *  (`onBackAtMac` ends only an `auto` run). */
  private backAtMac(at: number, where: OwnerWordsAt = 'mac'): void {
    // Every agent's channel is already `mac` (`noteOwnerAtMac` marks them before its listeners).
    try { this.deps.handsfree?.onBackAtMac?.(this); } catch { /* best-effort */ }
    // A runner reads it: a plain automation's question goes to Telegram only while he is away.
    // Not for words from the phone app (end review): read while the app is in front it would say
    // "at the Mac", and nothing rewrites it when the app's lease lapses with no beacon (a tunnel
    // gone dark), so automation questions would stop reaching Telegram for a day.
    if (where === 'phone') return;
    writeAwayState(this.ownerAway(), this.home, at);
  }

  /** The owner is ON TELEGRAM for this Super binding: his latest message to it came through
   *  this bot, under 24 h ago (N7's cap). Derived from the hub's own injections and the chats'
   *  owner turns only: no CLI, route or agent text can set it. */
  onTelegram(ab: ActiveBinding, o: { resultLater?: boolean } = {}): boolean {
    if (!o.resultLater && this.phoneHasHim(ab)) return false;
    const p = this.channelOf(ab);
    return !!p && p.via === 'telegram' && this.now() - p.at < TURN_ROUTABLE_MS;
  }

  /** He is using the phone app right now (owner 2026-12-11: "mobil uygulamayı kullanıyorum ama
   *  bildirimler hala telegramdan geliyor"): the phone app is his channel and wins over every
   *  automatic Telegram path (answers, questions, status, streaming). A reply to a message he
   *  wrote ON Telegram still answers there (`routable`); put the app down and today's rule is back. */
  private phoneHasHim(ab: ActiveBinding): boolean {
    try { return (this.deps.phoneInFront ?? phoneInFront)(ab.projectName ?? null); } catch { return false; }
  }

  /** The binding's agent's last channel (`lib/owner-channel.ts`), or null (no record). */
  channelOf(ab: ActiveBinding): ChannelMark | null {
    return ownerChannelOfKey(this.agentKeyOf(ab));
  }

  /** The agent a binding talks to, as `owner-channel.ts` keys it: its Super (main's, or the
   *  member's own); a bot with no project yet is its own agent. */
  agentKeyOf(ab: ActiveBinding): string {
    const agent = this.superOf(ab);
    return agent ? agentKey(agent.root, agent.id) : `\u0000binding:${ab.key}`;
  }

  /** Its bot stopped (unbound, lost, the hub stopped): a `telegram` record would keep the phone
   *  quiet with nothing on Telegram to carry it (end review r1), so it is dropped; the agent falls
   *  back to the Mac's rule until he writes it again. */
  private offTelegram(ab: ActiveBinding): void {
    const key = this.agentKeyOf(ab);
    if (ownerChannelOfKey(key)?.via === 'telegram') forgetOwnerChannelKey(key);
  }

  /** THE per-agent gate on a question, a permission or a prompt of THIS binding's own agent. */
  awayFor(ab: ActiveBinding): boolean {
    return !ab.disabled && this.agentAway(ab, this.channelOf(ab));
  }

  /** The same gate for an item the bot `ab` CARRIES that belongs to another agent of its project
   *  (a member's item mirrored on main's queue; end review r5): the ITEM's agent decides, never the
   *  carrying bot's, so main's bot and the member's own bot answer alike. */
  awayForAgentOn(ab: ActiveBinding, superId: string): boolean {
    const root = this.rootOf(ab);
    return !ab.disabled && this.agentAway(ab, root ? ownerChannelOf(root, superId) : null);
  }

  /** ONE rule for every agent (owner 8 Dec 2026): written from the phone → the phone app only,
   *  even while a hands-free run is on (that run is what lets the phone be pushed; end review r2);
   *  written on Telegram → Telegram; no record of its own, or the Mac → today's machine-wide rule
   *  (`ownerAway`: on Telegram with any bot, or a hands-free run; end review r6). */
  private agentAway(ab: ActiveBinding, m: ChannelMark | null): boolean {
    if (m?.via === 'phone' || this.phoneHasHim(ab)) return false;
    try { if (this.deps.handsfree?.isOn?.()) return true; } catch { /* unknown: the channel decides */ }
    if (m?.via === 'telegram' && this.now() - m.at < TURN_ROUTABLE_MS) return true;
    return this.ownerAway();
  }

  /** Is this bot (main's) owed a flush: he is on Telegram with its own agent, or with any member
   *  of its project whose mirrored items it carries? */
  awayForProject(ab: ActiveBinding): boolean {
    if (this.awayFor(ab)) return true;
    const root = this.rootOf(ab);
    return !ab.disabled && ab.target === 'super' && !!root && !this.phoneHasHim(ab) && anyAgentOn(root, 'telegram', TURN_ROUTABLE_MS, this.now());
  }

  /** His last message to this binding's agent came from the phone app. */
  onPhone(ab: ActiveBinding): boolean {
    return this.channelOf(ab)?.via === 'phone';
  }

  /** Hands-free streams this binding's answers to its bot, unless he last wrote its agent from the
   *  phone: then the phone app carries them (owner 8 Dec 2026). Every streaming check reads this. */
  streams(ab: ActiveBinding): boolean {
    if (this.onPhone(ab) || this.phoneHasHim(ab)) return false;
    try { return this.deps.handsfree?.streamsTo(ab.scope, ab.target) === true; } catch { return false; }
  }

  /** THE gate on every Super-side question and permission sent to Telegram (owner 2026-11-09,
   *  "Yalnız uzaktayken"): the owner is AWAY while Telegram's automatic part is on for him (his
   *  latest owner message to a Super bot came through Telegram, `onTelegram`, and no typing on the
   *  Mac ended it) or while any hands-free run is on, automatic or started by hand. At the Mac the
   *  Mac card is the only one: the senders (the `asks.ts` sink and child permissions, `sendPrompt`)
   *  send nothing and mark nothing sent, so `flushAway` can send it later. Machine-wide, like
   *  back-at-Mac. AI Team member bots never read it (their rule: questions and failures always). */
  ownerAway(o: { resultLater?: boolean } = {}): boolean {
    let on = false;
    try { on = this.deps.handsfree?.isOn?.() === true; } catch { /* unknown: the presence fact decides */ }
    let phone = false;
    // `resultLater`: the channel is picked now for an answer that comes after the app may be closed
    // (a routine). With hands-free off no push follows him then, so the app in front does not count.
    if (on || !o.resultLater) {
      try { phone = (this.deps.phoneInFront ?? phoneInFront)(); } catch { /* unknown: not on the phone */ }
    }
    if (!phone && on) return true;
    // The phone app in front carries ITS projects (owner 2026-12-11); every other bot keeps
    // today's rule, so a project the phone does not carry still reaches him on Telegram.
    for (const ab of this.active.values()) {
      if (ab.disabled || (phone && this.phoneHasHim(ab))) continue;
      if (on || this.onTelegram(ab, { resultLater: !on && o.resultLater })) return true;
    }
    return false;
  }

  /** The owner turned away (a Telegram owner message, a hands-free run starting): every Super
   *  question and permission still open goes to its bot now, once. Idempotent: each sender keeps
   *  its own sent guard, so a call on every Telegram message re-sends nothing. Coming back to the
   *  Mac withdraws nothing already sent; those buttons still answer. */
  flushAway(): void {
    if (!this.ownerAway()) return;
    writeAwayState(true, this.home, this.now());
    for (const ab of [...this.active.values()]) {
      // Only the bots of agents he is on Telegram with (owner 8 Dec 2026: per agent).
      if (ab.disabled || !this.superOf(ab) || !this.awayForProject(ab)) continue;
      void (async () => {
        const s = await this.readBound(ab);
        if (s?.enabled && s.session) {
          this.superSessions.set(s.session, ab.key);
          const own = getChat(s.session);
          if (own?.status === 'asking' && own.pendingQuestion) await this.sendPrompt(ab, s.session, own.pendingQuestion).catch(() => {});
        }
        for (const f of [...this.awayFlushers]) await f(ab).catch(() => {});
      })();
    }
  }

  private turnsOf(sessionId: string): TgTurn[] {
    return [...this.turns.values()].filter((t) => t.sessionId === sessionId);
  }

  /**
   * One send for this Super chat, after the ones before it (a text, a card, a text: in that order).
   * The running turn is read NOW, as the Super writes; it counts as having spoken only when `send`
   * says a message LANDED on Telegram (a failed send leaves the turn silent, so its end says so).
   * The turn's end waits on this chain before it judges.
   */
  queueSend(sessionId: string, send: (turns: TgTurn[]) => Promise<boolean>, fromHold = false): void {
    // Anything else this chat sends (a card, a picture, a turn's end) goes after the text the turn
    // already wrote: the held text is let out first, in order.
    if (!fromHold) this.flushHeld(sessionId, true);
    const turns = this.turnsOf(sessionId);
    const next = (this.textChains.get(sessionId) ?? Promise.resolve())
      .then(() => send(turns))
      .then((landed) => {
        if (!landed) return;
        for (const t of turns) t.answered = true;
        this.landedCount.set(sessionId, (this.landedCount.get(sessionId) ?? 0) + 1);
      })
      .catch(() => { /* best-effort: nothing landed, the turn stays silent */ });
    this.textChains.set(sessionId, next);
    void next.then(() => { if (this.textChains.get(sessionId) === next) this.textChains.delete(sessionId); });
  }

  /**
   * The Super's own ask is being offered to Telegram (asks.ts): when the running turn wrote it,
   * its texts queued after it see the returned mark, set `landed` once the card is on his phone.
   * An ask from an earlier turn (a retry, the turn-away flush) or one offered outside a turn
   * marks nothing: the running turn's texts are its own answer.
   */
  ownAskOffered(sessionId: string, createdAt: number): { landed: boolean; inTurn?: boolean; held?: boolean } {
    if (!this.inRunningTurn(sessionId, createdAt)) return { landed: false };
    let m = this.askInTurn.get(sessionId);
    if (!m) { m = { landed: false, inTurn: true }; this.askInTurn.set(sessionId, m); }
    return m;
  }

  /** Was `at` (ms) inside the Super's running turn? A question it escalated then is that turn's
   *  own card, so the short finding the turn held just before rides inside it (`takeTail`). */
  inRunningTurn(sessionId: string, at: number | undefined): boolean {
    const status = getChat(sessionId)?.status;
    const began = this.turnStartedAt.get(sessionId);
    return (status === 'working' || status === 'starting' || status === 'asking') && began !== undefined && at !== undefined && at >= began;
  }

  /**
   * The Super's own question card, asked in its running turn (asks.ts `offerItem`): it goes once
   * the turn's text is final, so the text that explains it reaches the phone FIRST, whether the
   * Super wrote it before the `super ask` call or after it (owner 2026-12-01, kitUP: "önce soru
   * sonra açıklaması geliyor"). Final = the turn ends, pauses on a question (`asking`), or the chat
   * goes; a turn that keeps working long after it lets the card go at `HELD_CAP_MS`, never later.
   * A chat not in a turn sends at once. True = held for the turn's end.
   */
  sendAfterTurn(sessionId: string, send: (turns: TgTurn[]) => Promise<boolean>): boolean {
    const status = getChat(sessionId)?.status;
    if (status !== 'working' && status !== 'starting') { this.queueSend(sessionId, send); return false; }
    // The text written before the card leaves its hold now, in order, as any other send would.
    this.flushHeld(sessionId, true);
    const m = this.askInTurn.get(sessionId);
    if (m) m.held = true;
    let c = this.cardsAfterTurn.get(sessionId);
    if (!c) {
      const timer = setTimeout(() => this.releaseAfterTurn(sessionId), HELD_CAP_MS);
      timer.unref?.();
      c = { sends: [], timer };
      this.cardsAfterTurn.set(sessionId, c);
    }
    c.sends.push(send);
    return true;
  }

  /** The held question cards of this chat go now, after the text already queued, in the order asked. */
  private releaseAfterTurn(sessionId: string): void {
    const c = this.cardsAfterTurn.get(sessionId);
    if (!c) return;
    this.cardsAfterTurn.delete(sessionId);
    if (c.timer) clearTimeout(c.timer);
    for (const send of c.sends) this.queueSend(sessionId, send);
  }

  /**
   * The Super's own card is about to go and the running turn held a short line just before it
   * (`tails`): that line is the card's finding (owner 2026-11-25: "sorunun bilgisi yukarıda
   * kalıyor"), so it goes INSIDE the card's one message, never as a bubble above it. Null = no
   * such line, or one the owner-text gate holds (then it takes its usual way, `flushTail`).
   */
  async takeTail(sessionId: string): Promise<string | null> {
    const tail = this.tails.get(sessionId);
    if (!tail) return null;
    const text = stripReplyMarks(tail.text).replace(/\*\*|__|`/g, '').replace(/\s*\n\s*/g, ' ').trim();
    const lang = (this.deps.ownerLanguage ?? superKnownLanguage)(sessionId);
    if (!text || telegramHold(text, { lang })) { await this.flushTail(sessionId); return null; }
    this.tails.delete(sessionId);
    return text;
  }

  /** A question's message pinned (owner 2026-11-25, "sabit çubuk"): the bar above the chat shows
   *  the question that waits on him and one tap goes to it; the question itself never moves.
   *  Silent. True when Telegram pinned it. */
  async pinQuestion(ab: ActiveBinding, messageId: number): Promise<boolean> {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return false;
    return ab.transport.call('pinChatMessage', { chat_id: ab.binding.chatId, message_id: messageId, disable_notification: true }).then(() => true, () => false);
  }

  /** The answered question leaves the bar (the agenda pin, if any, is the bar again). */
  async unpinQuestion(ab: ActiveBinding, messageId: number): Promise<boolean> {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return false;
    return ab.transport.call('unpinChatMessage', { chat_id: ab.binding.chatId, message_id: messageId }).then(() => true, () => false);
  }

  /** The Super's own card is about to go (asks.ts `offerItem`, in line with its texts): a short
   *  line it held before the card (`tails`) was its word to him, not a step between tools, so it
   *  goes first and the phone reads line, then card (owner 2026-11-18, kitUP). */
  async flushTail(sessionId: string): Promise<void> {
    const tail = this.tails.get(sessionId);
    if (!tail) return;
    this.tails.delete(sessionId);
    await this.onAssistantText(sessionId, tail.text, { turns: tail.turns, inputs: tail.inputs, mark: tail.mark, turn: tail.turn, cards: tail.cards, tail: true }).catch(() => false);
  }

  /** A limit refusal this pane answers by moving to another account (the switch is owed and
   *  will be performed): read once the pane decided, at most `LIMIT_MOVING_WAIT_MS`. */
  private async limitMoving(sessionId: string): Promise<boolean> {
    const ask = findLiveChat(sessionId)?.limitMoving;
    if (!ask) return false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const late = new Promise<boolean>((done) => { timer = setTimeout(() => done(false), LIMIT_MOVING_WAIT_MS); timer.unref?.(); });
    try { return await Promise.race([ask().catch(() => false), late]); } finally { if (timer) clearTimeout(timer); }
  }

  /** One Super text: its turn's inputs read now, as it is written, never after a send. */
  private queueAssistantText(sessionId: string, raw: string, facts?: AssistantTextFacts): void {
    const inputs = this.turnInputs.get(sessionId);
    const mark = superTurnMark(sessionId);
    const ask = this.askInTurn.get(sessionId);
    const turn = turnOf(sessionId);
    const cards = this.textsSent.cardsOf(sessionId, turn);
    // D12: the usage-limit text, as the whole text, reaches him as one Turkish line, once per
    // (binding, reset); no model turn. A report that quotes it inside other words goes as written.
    // The refusal frame itself (`facts.limit`) is one whatever its wording, its reset read off the
    // frame (this machine's clock, the bot's zone).
    const limit = limitTextReset(raw) ?? (facts?.limit ? { reset: facts.limitResetsAtMs ? clockOf(facts.limitResetsAtMs) : '', zone: '' } : null);
    if (limit) {
      this.queueSend(sessionId, async (turns) => {
        const ab = this.bindingOfSession(sessionId);
        if (!ab || ab.disabled || !(this.onTelegram(ab) || this.telegramTurnOf(sessionId))) return false;
        // The pane moves to an account with room and runs the refused turn there (owner
        // 2026-11-25: "bizim kullanım sınırımız yok"): he hears nothing, and the turn's end says
        // no "ended silent" either: its answer comes from the resent turn.
        if (await this.limitMoving(sessionId)) {
          for (const t of turns) t.answered = true;
          return false;
        }
        const clock = resetClock(limit.reset);
        const key = `${ab.key}|limit|${clock ? nextOccurrence(clock, this.now()) : limit.reset}|${limit.zone}`;
        if (this.limitSeen.has(key)) return false;
        this.limitSeen.add(key);
        if (this.limitSeen.size > 200) this.limitSeen.delete(this.limitSeen.values().next().value as string);
        const resumes = findLiveChat(sessionId)?.resumeArmed?.() === true;
        const landed = await this.send(ab, noticeHtml('warn', limitLine(clock, resumes, langOf(ab))), {}).then(() => true, () => false);
        if (!landed) this.limitSeen.delete(key);
        return landed;
      });
      return;
    }
    // Any other line the CLI wrote in the model's place ("No response requested.", an error in a
    // form `isApiErrorText` does not know) is never words for him either; the turn's end tells him
    // when it left him with nothing.
    if (facts?.cliOwn && !isApiErrorText(raw)) return;
    // A raw model or network error is never words for him: one plain sentence, once a day.
    if (isApiErrorText(raw)) {
      this.queueSend(sessionId, async () => {
        const ab = this.bindingOfSession(sessionId);
        if (!ab || ab.disabled || !(this.onTelegram(ab) || this.telegramTurnOf(sessionId))) return false;
        // Spoken only when it went now: a turn whose line was already said today stays silent,
        // and its end says so (review r1: he must still learn his message got no answer).
        return this.noticeOnce(ab, 'warn', API_DOWN_LINE[langOf(ab)], true);
      });
      return;
    }
    // A job's status block is its one message, edited in place, at once (never held).
    const { rest: text, blocks } = statusBlocks(raw);
    for (const b of blocks) this.queueSend(sessionId, () => this.jobStatus(sessionId, b));
    if (!text.trim()) return;
    // Hands-free streaming reads every text as it comes.
    const bound = this.bindingOfSession(sessionId);
    if (bound && this.streams(bound)) {
      this.queueSend(sessionId, (turns) => this.onAssistantText(sessionId, text, { turns, inputs, mark, turn, cards }));
      return;
    }
    // One turn, one message: the text waits for the turn's last word (a tool call after it makes
    // it a line between calls; the end of the message, the turn's end or another send lets it out).
    const prev = this.held.get(sessionId);
    if (prev?.timer) clearTimeout(prev.timer);
    const h = { text: prev ? mergeHeld(prev.text, text, prev.interim) : text, inputs, mark, turn, cards, ask, interim: false, timer: null as ReturnType<typeof setTimeout> | null };
    this.held.set(sessionId, h);
    h.timer = setTimeout(() => this.flushHeld(sessionId), this.deps.textGraceMs ?? TEXT_GRACE_MS);
    h.timer.unref?.();
  }

  /** The model started a tool call (the held text is a line between calls: it waits for the
   *  answer, at most `HELD_CAP_MS`) or ended its message (the held text is the answer: it goes). */
  private onTurnHint(sessionId: string, hint: 'tool' | 'end'): void {
    const h = this.held.get(sessionId);
    if (!h) return;
    if (hint === 'end') { this.flushHeld(sessionId); return; }
    if (h.timer) clearTimeout(h.timer);
    h.interim = true;
    h.timer = setTimeout(() => this.flushHeld(sessionId), HELD_CAP_MS);
    h.timer.unref?.();
  }

  /**
   * The held text of this chat goes now, through the one sender, in order. `beforeOther` = it is
   * let out because something else goes (a job status, a card, a picture): a line written before
   * a tool call that is only chatter ("Bakıyorum.") does not go then (review r1, AC2); it stays
   * held as its reply mark alone, so the answer after it still answers his message. A held text
   * of reply marks only never goes.
   */
  private flushHeld(sessionId: string, beforeOther = false): void {
    const h = this.held.get(sessionId);
    if (!h) return;
    if (beforeOther && h.interim) {
      const mark = chatterRemains(h.text);
      if (mark !== null) { h.text = mark; return; }
    }
    this.held.delete(sessionId);
    if (h.timer) clearTimeout(h.timer);
    if (isOnlyMarks(h.text)) return;
    this.queueSend(sessionId, (turns) => {
      // Owner 2026-11-18 ("tekrara düşme"): on his phone the card IS the question. A short line,
      // with no reply mark, the turn writes after its own ask landed ("seçimlerini bekliyorum") only says it again;
      // the Super's prompt forbids it, and here it never reaches Telegram (the Mac still draws
      // it). A real report after the card (owner-prose length) still goes. A card held for the
      // turn's end (`sendAfterTurn`) counts too: it goes right after this text.
      if ((h.ask?.landed || h.ask?.held) &&h.text.trim().length < OWNER_PROSE_MIN_CHARS && !splitReplySections(h.text).some((s) => s.refs.length)) return Promise.resolve(false);
      return this.onAssistantText(sessionId, h.text, { turns, inputs: h.inputs, mark: h.mark, turn: h.turn, cards: h.cards });
    }, true);
  }

  /** One job's status message (telegram-sade, owner 2026-11-21 17:15): sent once, silently, and
   *  edited in place on every later block of the same id; a new one only when the old one cannot
   *  be edited any more. Sent at first only while he is on Telegram or in a Telegram turn. */
  private async jobStatus(sessionId: string, b: StatusBlock): Promise<boolean> {
    let ab = this.bindingOfSession(sessionId);
    // Just after a start the Super's session may not be read yet (as `onAssistantText`).
    if (!ab) { await this.refreshSuperSessions(); ab = this.bindingOfSession(sessionId); }
    if (!ab || !this.serving(ab)) return false;
    const key = `${ab.key}:${b.id}`;
    const had = this.statusMsgs.get(key);
    if (had) { had.lines = b.lines; had.done = b.done; had.want = statusWant(had, langOf(ab)); had.at = this.now(); }
    else {
      // Its message from before a restart (phone ledger): edited, never a second one.
      const kept = this.ledgerOf(ab).unit(ab.binding.chatId, `status:${b.id}`)?.messageIds.at(-1);
      if (kept === undefined && !(this.onTelegram(ab) || this.telegramTurnOf(sessionId) || this.streams(ab))) return false;
      const st = kept !== undefined ? this.ledgerOf(ab).unitState(ab.binding.chatId, `status:${b.id}`) : null;
      const e = { shown: '', want: '', at: this.now(), lines: b.lines, done: b.done, notes: st?.notes ?? [], ...(kept !== undefined ? { messageId: kept } : {}) };
      e.want = statusWant(e, langOf(ab));
      this.statusMsgs.set(key, e);
    }
    for (const [k, v] of [...this.statusMsgs]) if (k.startsWith(`${ab.key}:`) && this.now() - v.at > NOTICE_ONCE_MS) this.statusMsgs.delete(k);
    return this.drawStatus(ab, key);
  }

  /** A status message's notes written to its phone-ledger unit (after a restart the next block
   *  draws the same lines). */
  private keepStatus(ab: ActiveBinding, key: string): void {
    const e = this.statusMsgs.get(key);
    if (!e) return;
    this.ledgerOf(ab).setUnitState(ab.binding.chatId, `status:${key.slice(ab.key.length + 1)}`, { notes: e.notes });
  }

  /**
   * An event the Super tells about a job that has a status message (owner 2026-11-25: "başladı,
   * C yeniden, B hazır, B kapandı" came as eight bubbles): a short line of a server event turn,
   * with no Telegram message of his in flight, updates that status message in place (its last
   * line) instead of a new bubble. Never a result: a long text, a picture, a block or a question
   * goes as a message. Called only with the turn's last word that passed the same checks as a
   * message (the language gate, never an interim line between tool calls), redacted like one.
   * Its job: the one running job of this bot, or with several the one the line names (its id or
   * its first line); a line tied to no job goes as a message. Every folded line stays on the
   * status message, its later blocks too. True when it was folded (the status message shows it).
   */
  private async foldEvent(ab: ActiveBinding, text: string, turns: readonly TgTurn[], mark: SuperTurnMark, held: (part: string) => boolean): Promise<boolean> {
    if (turns.length || !mark.event) return false;
    const line = redactSecrets(stripReplyMarks(text)).replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
    if (!line || line.length >= EVENT_LINE_MAX || /!\[|```|~~~|\]\(/.test(text) || held(line)) return false;
    const running = [...this.statusMsgs].filter(([k, v]) => k.startsWith(`${ab.key}:`) && !v.done && v.messageId !== undefined && this.now() - v.at <= EVENT_FOLD_MS);
    const low = line.toLowerCase();
    const named = (k: string, v: { lines: string[] }): boolean => {
      const id = k.slice(ab.key.length + 1).toLowerCase();
      const title = (v.lines[0] ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
      return (id.length >= 2 && low.includes(id)) || (title.length >= 3 && low.includes(title));
    };
    const tied = running.length === 1 ? running : running.filter(([k, v]) => named(k, v));
    if (tied.length !== 1) return false;
    const [key, e] = tied[0];
    e.notes.push(line);
    // Only the lines it can show are kept (characters, never a count).
    let room = EVENT_NOTES_MAX_CHARS;
    let from = e.notes.length;
    while (from > 0 && e.notes[from - 1].length <= room) { room -= e.notes[from - 1].length; from--; }
    e.notes = e.notes.slice(from);
    e.want = statusWant(e, langOf(ab));
    this.keepStatus(ab, key);
    return this.drawStatus(ab, key);
  }

  /**
   * The ONE writer of a job's status message (review r3: a retry and a new block raced and the
   * phone ended on an older state). Each message has what it should show (`want`) and what Telegram
   * confirmed (`shown`); its draws run one at a time and always read the entry fresh, so the last
   * block wins. A timeout or a 429 leaves `want` waiting for the next look (`tickSade`); a message
   * Telegram says is gone is sent again; never a second message otherwise. True when the message
   * shows `want` now.
   */
  private drawStatus(ab: ActiveBinding, key: string): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      for (let guard = 0; guard < 5; guard++) {
        const e = this.statusMsgs.get(key);
        if (!e || !this.serving(ab)) return false;
        if (e.messageId !== undefined && e.shown === e.want) return true;
        const target = e.want;
        if (e.messageId !== undefined) {
          const edit = await editInPlace(ab, e.messageId, target);
          if (edit === 'failed') return false;
          const now = this.statusMsgs.get(key);
          if (!now) return false;
          if (edit === 'gone') { if (now.messageId === e.messageId) { now.messageId = undefined; now.shown = ''; } continue; }
          if (now.messageId === e.messageId) now.shown = target;
          continue;
        }
        const sent = await this.send(ab, target, SILENT).catch(() => null);
        if (!sent || !Number.isSafeInteger(sent.message_id)) return false;
        const now = this.statusMsgs.get(key);
        if (!now) return false;
        now.messageId = sent.message_id; now.shown = target;
        // Its message is the job's unit in the phone ledger: after a restart the next block edits it.
        this.ledgerOf(ab).noteUnit(ab.binding.chatId, `status:${key.slice(ab.key.length + 1)}`, 'status', [sent.message_id]);
        if (now.notes.length) this.keepStatus(ab, key);
      }
      return false;
    };
    const next = (this.statusChains.get(key) ?? Promise.resolve(false)).then(run, run).catch(() => false);
    this.statusChains.set(key, next);
    void next.then(() => { if (this.statusChains.get(key) === next) this.statusChains.delete(key); });
    return next;
  }

  /** Status messages still waiting on an edit that failed (a timeout, a 429): drawn again. */
  private async retryStatusEdits(ab: ActiveBinding): Promise<void> {
    if (!this.serving(ab)) return;
    for (const [key, v] of [...this.statusMsgs]) {
      if (!key.startsWith(`${ab.key}:`)) continue;
      // A message that could not be edited for a day is let go (a blocked bot, a chat gone).
      if (this.now() - v.at > NOTICE_ONCE_MS) { this.statusMsgs.delete(key); continue; }
      if (v.messageId !== undefined && v.shown !== v.want) await this.drawStatus(ab, key);
    }
  }

  /** He asked for voice on this bot today and has not asked for text since. */
  voiceDayOn(ab: ActiveBinding): boolean {
    return this.voiceDays.get(ab.key) === dayOf(this.now());
  }

  /** The pinned agenda and the night's results, looked at on a timer (and at a turn's end). */
  async tickSade(): Promise<void> {
    // A language rule is written by another process: seen here.
    this.syncProfileLanguages();
    for (const ab of [...this.active.values()]) {
      if (ab.disabled) continue;
      await this.retryStatusEdits(ab).catch(() => {});
      await this.refreshPin(ab).catch(() => {});
      await this.flushNight(ab).catch(() => {});
    }
  }

  /**
   * The ONE pinned agenda message of a Super bot (owner 2026-11-21 17:31): drawn from the Super's
   * agenda card, edited in place when it changes (an edit never rings), pinned silently once. Made
   * only once the agenda holds something while he is away; kept up to date from then on.
   */
  async refreshPin(ab: ActiveBinding): Promise<void> {
    // One at a time per bot (review r1: the timer and a turn's end both saw no pin and both pinned).
    const prev = this.pinChains.get(ab.key) ?? Promise.resolve();
    const next = prev.then(() => this.refreshPinNow(ab)).catch(() => {});
    this.pinChains.set(ab.key, next);
    await next;
    if (this.pinChains.get(ab.key) === next) this.pinChains.delete(ab.key);
  }

  private async refreshPinNow(ab: ActiveBinding): Promise<void> {
    // A stopped or replaced hub does nothing (a turn's end queued this before `stop`): it would read
    // the project's state after it is gone and send on a binding no longer served.
    if (ab.target !== 'super' || !ab.contextRoot || !this.serving(ab)) return;
    const dir = bindingDir(ab.scope, ab.target, this.home);
    let file = readSade(dir, this.home);
    // No pin yet and he is at the Mac: nothing to make, nothing to read.
    if (!file.pin && !this.ownerAway()) return;
    const s = await readSuperState(ab.contextRoot).catch(() => null);
    if (!s?.enabled || !this.serving(ab)) return;
    file = readSade(dir, this.home);
    const html = agendaPinHtml(s, this.now(), langOf(ab)) ?? (file.pin ? emptyPinHtml(langOf(ab)) : null);
    if (!html || file.pin?.html === html) return;
    if (file.pin) {
      const edit = await editInPlace(ab, file.pin.messageId, html);
      if (edit === 'ok') { writeSade(dir, { ...readSade(dir, this.home), pin: { messageId: file.pin.messageId, html } }, this.home); return; }
      // A slow or refused edit may still have landed: the next look tries again, never a second pin.
      if (edit === 'failed') return;
    } else if (!this.ownerAway()) return;
    const old = file.pin?.messageId;
    const sent = await this.send(ab, html, SILENT).catch(() => null);
    if (!sent || !Number.isSafeInteger(sent.message_id)) return;
    writeSade(dir, { ...readSade(dir, this.home), pin: { messageId: sent.message_id, html } }, this.home);
    // The old pin (deleted by him, or too old to edit) is unpinned: ONE pinned agenda.
    if (old !== undefined) await ab.transport.call('unpinChatMessage', { chat_id: ab.binding.chatId, message_id: old }).catch(() => {});
    await ab.transport.call('pinChatMessage', { chat_id: ab.binding.chatId, message_id: sent.message_id, disable_notification: true }).catch(() => {});
  }

  /** It is night and he is not writing: results of turns he did not open wait for the morning. */
  private nightHolds(ab: ActiveBinding): boolean {
    if (!isNight(this.now()) || this.streams(ab)) return false;
    const p = this.channelOf(ab);
    return !(p && p.via === 'telegram' && this.now() - p.at < OWNER_ACTIVE_MS);
  }

  private holdForMorning(ab: ActiveBinding, md: string): void {
    const dir = bindingDir(ab.scope, ab.target, this.home);
    const f = readSade(dir, this.home);
    writeSade(dir, { ...f, night: [...(f.night ?? []), { at: this.now(), md }] }, this.home);
  }

  /** The night's results as ONE message, once the night is over or he writes. */
  async flushNight(ab: ActiveBinding, force = false): Promise<boolean> {
    if (!this.serving(ab)) return false;
    const dir = bindingDir(ab.scope, ab.target, this.home);
    const f = readSade(dir, this.home);
    if (!f.night?.length || (!force && this.nightHolds(ab))) return false;
    writeSade(dir, { v: 1, ...(f.pin ? { pin: f.pin } : {}) }, this.home);
    try { return await this.sendAnswer(ab, nightDigestMarkdown(f.night, langOf(ab)), null, undefined, this.extrasMode()); } catch {
      // Not sent: kept for the next look.
      const now = readSade(dir, this.home);
      writeSade(dir, { ...now, night: [...f.night, ...(now.night ?? [])] }, this.home);
      return false;
    }
  }

  /** True when a message of this text landed on Telegram. A text of a turn that does not count for
   *  him so far (notice.ts, okunmadi-sayisi C7) goes without sound; the decision is taken now, at
   *  emit time (a held tail keeps the one taken when it was written). */
  async onAssistantText(sessionId: string, whole: string, at?: { turns: TgTurn[]; inputs: { telegram: Set<string>; mac: boolean } | undefined; mark?: SuperTurnMark; turn?: number; cards?: number; tail?: boolean; counts?: boolean }): Promise<boolean> {
    const counts = at?.counts ?? (this.deps.turnCountsSoFar ?? superTurnCountsSoFar)(sessionId);
    return quietly(!counts, () => this.onAssistantTextNow(sessionId, whole, at ? { ...at, counts } : { turns: this.turnsOf(sessionId), inputs: this.turnInputs.get(sessionId), counts }));
  }

  private async onAssistantTextNow(sessionId: string, whole: string, at?: { turns: TgTurn[]; inputs: { telegram: Set<string>; mac: boolean } | undefined; mark?: SuperTurnMark; turn?: number; cards?: number; tail?: boolean; counts?: boolean }): Promise<boolean> {
    // A new text: the short one held before it was a step between tools, never his answer.
    if (!at?.tail) this.tails.delete(sessionId);
    const turns = at?.turns ?? this.turnsOf(sessionId);
    const turn = at?.turn ?? turnOf(sessionId);
    const cards = at?.cards ?? this.textsSent.cardsOf(sessionId, turn);
    const inputs = at ? at.inputs : this.turnInputs.get(sessionId);
    let ab = this.bindingOfSession(sessionId);
    if (!ab) { await this.refreshSuperSessions(); ab = this.bindingOfSession(sessionId); }
    if (!ab || ab.disabled) return false;
    // A server-opened event turn the Mac folds into one quiet line (a permission decision, a
    // note, row chatter) is not for the owner: nothing of it goes out. The same call the Mac
    // folds by; a result he waits on, a job waiting on him, an owed answer are owner batches.
    // A reply written for him (`isOwnerProse`) goes out whatever the turn: the Mac draws it too.
    const mark = at?.mark ?? superTurnMark(sessionId);
    // A recap retells, for the Mac he just came back to, what his phone was already sent (owner
    // 25 Nov, "telegram mesajları hala kalabalık ve tekrara düşüyor"): none of it goes again, by
    // any path below (sections, hands-free, the held tail). A section under a `re:` mark is an
    // owed answer, not a retelling: only those go.
    const text = mark.recap ? markedOnly(whole) : whole;
    if (mark.recap && !text) return false;
    if (!isOwnerProse(text)) {
      const st = await this.readBound(ab);
      if (st && superTurnFolds(mark, st.ownerBatches)) return false;
    }
    // A text not in his language never reaches the phone (owner-text-gate.ts). The turn's end asks
    // the Super to write it again (card-feedback.ts); a turn whose text was held waits for that
    // answer before it calls itself silent.
    const lang = (this.deps.ownerLanguage ?? superKnownLanguage)(sessionId);
    const hold = (part: string): boolean => {
      if (!telegramHold(part, { lang })) return false;
      for (const t of turns) t.held = true;
      return true;
    };
    // THE routing decision (route.ts, talimat-yuku K2): the turn builder asks the same function
    // whether a turn's answer can reach the phone, so its Telegram rules follow what goes here.
    const sections = splitReplySections(text);
    const route = this.routeOf(ab, sections.flatMap((s) => s.refs));
    if (route.streams) {
      const all = stripReplyMarks(text);
      if (!all.trim() || hold(all)) return false;
      const refs = sections.flatMap((s) => s.refs);
      try {
        return await this.onceThisTurn(ab, sessionId, all, refs, turn, cards, () => this.answerFor(turns, ab!, all, sessionId, { ref: msgRef(whole), quote: all, answers: turns[0]?.ref }, this.extrasMode(), [...refs, ...turns.map((t) => t.ref)]));
      } catch (e) {
        noteUndelivered(sessionId, 'text', lostText(refs));
        throw e;
      }
    }
    // A short text with no reply mark is the Super talking to itself between tool calls ("No rm in
    // the command ... Allowing.", Doc's report finding 5) until the turn proves it the last word:
    // it waits for the turn's end and goes, by the rules below, only if nothing came after it.
    if (!at?.tail && !isOwnerProse(text) && !sections.some((s) => s.refs.length)) {
      if (text.trim()) this.tails.set(sessionId, { text, turns, inputs, mark, turn, cards, ...(at?.counts !== undefined ? { counts: at.counts } : {}) });
      return false;
    }
    // A short event line about a running job updates its status message, never a new bubble.
    if (await this.foldEvent(ab, text, turns, mark, hold)) return true;
    // On Telegram, every owner-facing section goes, whatever ref it opens with (a job's result
    // under a Mac ref, an owed answer), and they go TOGETHER as one message (Doc 2026-11-21: 913
    // bubbles came within 3 s of the one before), a reply to the first message they answer.
    // A section answering only phone messages stays the phone's (owner 8 Dec 2026: a result goes
    // where its message came from): never this bot, and the phone is pushed for it instead.
    const wide = route.wide;
    const mapped = sections.map((s) => ({ s, hit: s.refs.find((r) => route.routedRefs.includes(r)) }));
    if (wide) {
      for (const { s, hit } of mapped) if (!hit && s.text.trim() && answersPhoneOnly(s.refs)) pushPhoneResult(sessionId, s.refs[0]!);
    }
    const going = mapped.filter(({ s, hit }) => (hit || (wide && !answersPhoneOnly(s.refs))) && s.text.trim());
    if (going.length) {
      // A section in the wrong language is held, never sent (owner-text-gate.ts); the rest go together.
      const sending = going.filter(({ s }) => !hold(s.text));
      // A section tried (landed or not) is this text's one way out: never sent again as a whole.
      if (!sending.length) return false;
      const body = sending.map(({ s }) => s.text.trim()).join('\n\n');
      // A result of a turn he did not open, at night while he is not writing: the morning's message.
      if (!turns.length && this.nightHolds(ab)) { this.holdForMorning(ab, body); return true; }
      const hit = sending.find((g) => g.hit)?.hit;
      const refs = sending.flatMap(({ s }) => s.refs);
      try {
        return await this.onceThisTurn(ab, sessionId, body, refs, turn, cards, () => this.answerFor(turns, ab!, body, sessionId, { ref: msgRef(whole), quote: body, answers: hit ?? turns[0]?.ref }, this.extrasMode(),
          [hit, ...refs, ...turns.map((t) => t.ref)]));
      } catch { noteUndelivered(sessionId, 'text', lostText(refs)); return false; }
    }
    // A section with a ref that is not his to see here: this text's one way out was that.
    if (sections.some((s) => s.refs.length)) return false;
    // No `re:` section: the whole text, only when the turn held Telegram text alone.
    if (!turns.length || inputs?.mac || !text.trim() || hold(text)) return false;
    try {
      return await this.onceThisTurn(ab, sessionId, text, [], turn, cards, () => this.answerFor(turns, ab!, text, sessionId, { ref: msgRef(whole), answers: turns[0]?.ref }, this.extrasMode(), turns.map((t) => t.ref)));
    } catch (e) {
      noteUndelivered(sessionId, 'text', LOST_TEXT);
      throw e;
    }
  }

  /** A question card of the Super was queued for its chat (asks.ts `offerItem`): a text written
   *  after it that only re-says what went before it is not sent (`onceThisTurn`). */
  noteQuestionCard(sessionId: string): void { this.textsSent.noteCard(sessionId); }

  /** One answer reaches the chat once per turn (sent-once.ts `TextLedger`): a text written after
   *  a question card that re-says what went before the card is dropped, never sent; one that
   *  fails to land is given back so a later one saying the same may still go. */
  /** What this hub's answers already said, per turn (`onceThisTurn`). */
  private readonly textsSent = new TextLedger();

  private async onceThisTurn(ab: ActiveBinding, sessionId: string, text: string, refs: readonly string[], turn: number, cards: number, send: () => Promise<boolean>): Promise<boolean> {
    const claim = this.textsSent.claim(ab.key, sessionId, text, refs, turn, cards);
    if (!claim) return false;
    let landed = false;
    try { landed = await send(); return landed; } finally { if (!landed) this.textsSent.release(ab.key, sessionId, claim); }
  }

  // ── Buttons (plan "Button integrity") ──

  /** Sends a message with buttons and binds them: random id, message id, text hash, single use. */
  async sendButtons(ab: ActiveBinding, html: string, labels: string[][], rec: Omit<ButtonRecord, 'id' | 'botId' | 'chatId' | 'messageId' | 'textHash' | 'options'>, data?: Obj, urlRows: unknown[][] = []): Promise<string> {
    const id = randomBytes(8).toString('hex');
    let idx = 0;
    const keyboard: unknown[][] = labels.map((row) => row.map((label) => ({ text: label, callback_data: `a:${id}:${idx++}` })));
    keyboard.push(...urlRows);
    const sent = await this.send(ab, html, { reply_markup: { inline_keyboard: keyboard } });
    this.buttons.set(id, {
      ...rec, id, key: ab.key, botId: ab.binding.botId, chatId: ab.binding.chatId, messageId: sent.message_id,
      textHash: sha256(typeof sent.text === 'string' ? sent.text : ''), options: idx, ...(data ? { data } : {}),
    });
    return id;
  }

  /** Does this message still carry live buttons of the hub (none used, none closed)? */
  buttonsLive(ab: ActiveBinding, messageId: number): boolean {
    for (const b of this.buttons.values()) if (b.key === ab.key && b.messageId === messageId) return true;
    return false;
  }

  /** A live (unpressed, in-memory) card for this room request: records do not survive a restart. */
  hasRequestCard(requestId: string): boolean {
    for (const b of this.buttons.values()) if (b.kind === 'room-request' && b.requestId === requestId) return true;
    return false;
  }

  /** The message a button record was sent on (`sendButtons`' id), or null. */
  buttonMessageId(recId: string): number | null {
    return this.buttons.get(recId)?.messageId ?? null;
  }

  /** The same message turned into another view: its text and buttons edited in one call, the
   *  records it had die, a FRESH one is bound to it (hub-edited, so the tap check accepts the
   *  edit). False when Telegram refuses the edit; the old buttons then stay as they were. */
  async editButtons(ab: ActiveBinding, messageId: number, html: string, labels: string[][], rec: Omit<ButtonRecord, 'id' | 'botId' | 'chatId' | 'messageId' | 'textHash' | 'options'>, data?: Obj): Promise<boolean> {
    return (await this.rebindButtons(ab, messageId, html, labels, rec, data)) === true;
  }

  /** {@link editButtons}, saying WHY a refused edit failed (a card's copy taken back after a
   *  restart, asks.ts: only a message that is gone may be replaced; a passing failure retries). */
  async rebindButtons(ab: ActiveBinding, messageId: number, html: string, labels: string[][], rec: Omit<ButtonRecord, 'id' | 'botId' | 'chatId' | 'messageId' | 'textHash' | 'options'>, data?: Obj): Promise<true | EditFailure> {
    const id = randomBytes(8).toString('hex');
    let idx = 0;
    const keyboard = labels.map((row) => row.map((label) => ({ text: label, callback_data: `a:${id}:${idx++}` })));
    let failed = null as EditFailure | null;
    const edited = await ab.transport.editMessageText(ab.binding.chatId, messageId, html, { reply_markup: { inline_keyboard: keyboard } }).catch((err) => { failed = editFailureOf(err); return null; });
    if (edited === null) return failed ?? { gone: false, why: 'refused' };
    const plain = html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const text = typeof (edited as Obj | undefined)?.text === 'string' ? String((edited as Obj).text) : plain;
    for (const b of [...this.buttons.values()]) if (b.key === ab.key && b.messageId === messageId) this.buttons.delete(b.id);
    this.buttons.set(id, {
      ...rec, id, key: ab.key, botId: ab.binding.botId, chatId: ab.binding.chatId, messageId, textHash: sha256(text), options: idx, hubEdited: true,
      ...(data ? { data } : {}),
    });
    return true;
  }

  /** The question on this message was answered elsewhere: its text says so and its buttons go
   *  (an edit with no reply_markup removes the keyboard; every record bound to it dies). */
  async closeAnswered(ab: ActiveBinding, messageId: number, html: string): Promise<boolean> {
    return (await this.closeEdit(ab, messageId, html)) === true;
  }

  /** {@link closeAnswered}, saying why it failed. A message already showing exactly this text
   *  counts as closed. */
  async closeEdit(ab: ActiveBinding, messageId: number, html: string): Promise<true | EditFailure> {
    for (const b of [...this.buttons.values()]) if (b.key === ab.key && b.messageId === messageId) this.buttons.delete(b.id);
    return ab.transport.editMessageText(ab.binding.chatId, messageId, html).then(() => true as const, (err) => {
      return /message is not modified/i.test(String((err as Error)?.message ?? '')) ? true as const : editFailureOf(err);
    });
  }

  /** A message of the hub's gone from the chat (an old copy of a card sent again below), its
   *  buttons with it. False when Telegram refuses (a bot may delete its own message for 48 h). */
  async deleteMessage(ab: ActiveBinding, messageId: number): Promise<boolean> {
    for (const b of [...this.buttons.values()]) if (b.key === ab.key && b.messageId === messageId) this.buttons.delete(b.id);
    return ab.transport.call('deleteMessage', { chat_id: ab.binding.chatId, message_id: messageId }).then(() => true, () => false);
  }

  /** A multi-select toggle (P4): the message's buttons re-drawn under a FRESH record bound to the
   *  same message and text; the records it replaces die. Only the hub edits its own messages. */
  async reissueButtons(ab: ActiveBinding, messageId: number, labels: string[][], rec: Omit<ButtonRecord, 'id' | 'botId' | 'chatId' | 'messageId' | 'textHash' | 'options'>, data?: Obj): Promise<string | null> {
    const old = [...this.buttons.values()].filter((b) => b.key === ab.key && b.messageId === messageId);
    if (!old.length) return null;
    const id = randomBytes(8).toString('hex');
    let idx = 0;
    const keyboard = labels.map((row) => row.map((label) => ({ text: label, callback_data: `a:${id}:${idx++}` })));
    await ab.transport.call('editMessageReplyMarkup', { chat_id: ab.binding.chatId, message_id: messageId, reply_markup: { inline_keyboard: keyboard } });
    for (const b of old) this.buttons.delete(b.id);
    this.buttons.set(id, {
      ...rec, id, key: ab.key, botId: ab.binding.botId, chatId: ab.binding.chatId, messageId, textHash: old[0].textHash, options: idx, hubEdited: true,
      ...(data ? { data } : {}),
    });
    return id;
  }

  /** A tap: every binding checked, consumed on first use (single-use records). */
  private async onCallback(ab: ActiveBinding, cb: Obj): Promise<void> {
    // A star or "Not ekle" under a run's result (W3 C12): never an `a:` record.
    if (this.rateHook && this.rateHook.isRateTap(typeof cb.data === 'string' ? cb.data : '')) { await this.rateHook.onTap(ab, cb); return; }
    const id = typeof cb.id === 'string' ? cb.id : '';
    const m = CALLBACK_DATA_RE.exec(typeof cb.data === 'string' ? cb.data : '');
    const rec = m ? this.buttons.get(m[1]) : undefined;
    const message = obj(cb.message);
    const idx = m ? Number(m[2]) : -1;
    // G3: who pressed, and where, BEFORE any record or handler: only the owner, only in the chat
    // the record was bound to. Anyone else gets a toast only; the message is not touched.
    const presser = obj(cb.from);
    const pressChat = Number(obj(message?.chat)?.id);
    if (Number(presser?.id) !== ab.binding.userId || presser?.is_bot === true || (rec && pressChat !== rec.chatId) || pressChat !== ab.binding.chatId) {
      await ab.transport.answerCallbackQuery(id, roomSays(tapLang(presser)).notYourButton(await this.ownerNameOf(ab))).catch(() => {});
      return;
    }
    const ok = !!rec && rec.key === ab.key && rec.botId === ab.binding.botId && rec.chatId === ab.binding.chatId
      && Number(message?.message_id) === rec.messageId && (message?.edit_date === undefined || rec.hubEdited === true)
      && sha256(typeof message?.text === 'string' ? message.text : '') === rec.textHash && idx >= 0 && idx < rec.options;
    if (!ok) {
      // The record is gone because the hub redrew this message's keyboard (his phone still showed
      // the old one): the question is open, so never "no longer valid".
      const says = LINES[langOf(ab)];
      const redrawn = !rec && [...this.buttons.values()].some((x) => x.key === ab.key && x.hubEdited === true && x.messageId === Number(message?.message_id));
      await ab.transport.answerCallbackQuery(id, redrawn ? says.redrawn : says.stale).catch(() => {});
      return;
    }
    if (rec!.singleUse) this.buttons.delete(rec!.id);
    const started = this.now();
    const work = this.handleButton(ab, rec!, idx).catch(() => LINES[langOf(ab)].stale as string | null);
    const finish = async (answer: string | null, late: boolean): Promise<void> => {
      if (!late) await ab.transport.answerCallbackQuery(id, answer ?? undefined).catch(() => {});
      if (answer && rec!.singleUse) {
        // The card becomes ONE line: what he picked, and what it was about (telegram-sade, Doc C3).
        await ab.transport.editMessageText(ab.binding.chatId, rec!.messageId, closedCardHtml(answer, cardAbout(String(message?.text ?? '')))).catch(() => {});
      } else if (late && answer && !/^[✓↺]/.test(answer)) {
        // His toast said "working on it": an outcome that is not a delivery reaches him as a line.
        await this.reply(ab, answer).catch(() => {});
      }
    };
    // Telegram hears back within TAP_ACK_MS whatever the work costs; slower work goes on after it.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quick = await Promise.race([
      work.then((answer) => ({ answer })),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), this.deps.tapAckMs ?? TAP_ACK_MS); }),
    ]);
    clearTimeout(timer);
    if (quick) { await finish(quick.answer, false); return; }
    await ab.transport.answerCallbackQuery(id, LINES[langOf(ab)].working).catch(() => {});
    const kind = rec!.kind;
    const tail = work.then(async (answer) => {
      appendAskLog(this.home, `tap ${kind} answered at once; its work took ${this.now() - started} ms`);
      await finish(answer, true);
    }).catch(() => {});
    this.lateTaps.add(tail);
    void tail.finally(() => this.lateTaps.delete(tail));
  }
  /** Taps whose work outlived their answer to Telegram (TAP_ACK_MS), still running. */
  readonly lateTaps = new Set<Promise<void>>();

  private async handleButton(ab: ActiveBinding, rec: ButtonRecord & { data?: Obj }, idx: number): Promise<string | null> {
    if (rec.kind === 'handsfree') return this.deps.handsfree?.onCallback?.(this, ab.key, rec, idx) ?? LINES[langOf(ab)].stale;
    if (rec.kind === 'voice-retry') return this.voiceRetryTap(ab, rec);
    if (rec.kind === 'room-request') return this.rooms ? this.rooms.onButton(ab, rec, idx) : LINES[langOf(ab)].stale;
    if (rec.kind === 'access') return this.rooms ? this.rooms.onAccessButton(ab, rec, idx) : LINES[langOf(ab)].stale;
    if ((rec.kind === 'permission' || rec.kind === 'question') && rec.data?.queue !== true) {
      const sessionId = rec.sessionId ?? '';
      const entry = getChat(sessionId);
      const pending = [entry?.pendingQuestion, ...(entry?.earlierPending ?? [])].find((p) => p?.requestId === rec.requestId);
      if (!pending) return LINES[langOf(ab)].stale;
      const token = superTokenOfSession(sessionId) ?? (await import('../../lib/window-control.js')).tokenOfSession(sessionId);
      if (!token) return LINES[langOf(ab)].waitingOnMac;
      // A card that could not show its command whole offered Reddet only (its `choices`).
      const choices = Array.isArray(rec.data?.choices) ? rec.data.choices as string[] : null;
      const allow = choices ? choices[idx] === 'once' : idx === 0;
      const args = rec.kind === 'permission'
        ? { kind: 'permission', requestId: rec.requestId, choice: allow ? 'allow_once' : 'deny' }
        : { kind: 'question', requestId: rec.requestId, picked: { [String(rec.data?.question ?? '')]: String((rec.data?.labels as string[] | undefined)?.[idx] ?? '') } };
      const r = await sendHubCommand(token, 'answer_pending', args);
      if (!r.ok) return r.error === 'no_window' ? (r.sent === true ? LINES[langOf(ab)].unconfirmed : LINES[langOf(ab)].waitingOnMac) : LINES[langOf(ab)].stale;
      return rec.kind === 'permission' ? (allow ? LINES[langOf(ab)].allowedOnce : LINES[langOf(ab)].denied) : `✓ ${String((rec.data?.labels as string[] | undefined)?.[idx] ?? '')}`;
    }
    return this.extraButton ? this.extraButton(ab, rec, idx) : LINES[langOf(ab)].stale;
  }

  /** Kaldır on a managed target revokes its token through the manager first (X6); manager.ts sets it. */
  replaceManagedToken: ((botId: number) => Promise<void>) | undefined = undefined;
  /** Settings → Telegram (W3 route proposal); manager.ts widens it. */
  managerStatus(): { manager: TelegramStatusRow | null; bots: { projectName: string; target: string; label: string; botUsername: string; state: string }[]; alarm?: 'conflict' | 'unauthorized' | 'tamper'; notice?: string } {
    const bots = [...this.active.values()].map((ab) => ({
      projectName: ab.scope === 'global' ? LINES[this.anyLang()].allProjects : ab.projectName, target: ab.target,
      label: ab.target === 'super' ? 'Super' : ab.target, botUsername: ab.binding.botUsername, state: ab.disabled ? 'disabled' : 'active',
    }));
    return { manager: this.managerNow(), bots };
  }
  managerRow: (() => TelegramStatusRow | null) | null = null;

  /**
   * The manager's row as Settings must see it: a manager pairing whose /start arrived is
   * `pending` with the user's label (that row is what raises the native confirm), else the bound
   * manager. Every status surface reads the manager through here, never `managerRow` alone:
   * `status()` skips manager pairings, so without this the confirm never came (2026-11-08).
   */
  managerNow(): TelegramStatusRow | null {
    for (const p of this.pairings.values()) {
      if (p.scope !== 'manager') continue;
      const cur = p.book.current();
      if (!cur?.pendingUser) continue;
      return { scope: 'global', target: MANAGER_PAIRING_TARGET, state: 'pending', botUsername: p.botUsername, userLabel: cur.pendingUser.label };
    }
    return this.managerRow ? this.managerRow() : null;
  }
  removeManager: ((keyed?: boolean) => Promise<void>) | undefined = undefined;

  /** Further button kinds (answer.ts asks, approvals) plug in here. */
  extraButton: ((ab: ActiveBinding, rec: ButtonRecord & { data?: Obj }, idx: number) => Promise<string | null>) | null = null;
  /** W4 (runs.ts): an owner message the run cards take (a reply into a live run). True = handled. */
  messageHook: ((ab: ActiveBinding, msg: Obj) => Promise<boolean>) | null = null;
  /** W3 (rate.ts): a run's stars, his note to their prompt, its replay, a binding brought up. */
  rateHook: {
    isRateTap: (data: string) => boolean;
    onTap: (ab: ActiveBinding, cb: Obj) => Promise<void>;
    onReply: (ab: ActiveBinding, updateId: number, msg: Obj) => Promise<boolean>;
    replay: (ab: ActiveBinding, e: JournalEntry) => void;
    activated: (ab: ActiveBinding) => void;
  } | null = null;

  /** The Super chat's own pending prompt as buttons (permission: allow once / deny only). */
  private async sendPrompt(ab: ActiveBinding, sessionId: string, q: PendingQuestion): Promise<void> {
    // A member's own Super asks the owner through the main Super's bot, as before (one place
    // closes it, asks.ts): its bot never sends that prompt a second time.
    if (this.superOf(ab)?.id !== 'main') return;
    // At the Mac: the Mac card only, and nothing marked sent (`flushAway` sends it if he turns away).
    // Taken on the phone ledger (in memory: a prompt's buttons die with the process, so after a
    // restart it goes again).
    if (!this.awayFor(ab) || !this.ledgerOf(ab).claim(ab.binding.chatId, `prompt|${q.requestId}`)) return;
    await this.sendPendingQuestion(ab, sessionId, q);
  }

  /** Shared with child permissions (A4): the prompt as a buttoned message, or the Mac line. */
  async sendPendingQuestion(ab: ActiveBinding, sessionId: string, q: PendingQuestion, prefix = ''): Promise<void> {
    if (q.isPermission) {
      // An Allow only for a command the message shows whole and as it is (G2): else Reddet and the Mac.
      const command = q.fullText ?? q.text;
      const whole = shownWhole(command);
      const body = `${prefix}${permissionHtml(q.toolName, visibleCommand(command), undefined, langOf(ab))}${whole ? '' : `\n${escapeHtml(NOT_SHOWN_WHOLE_LINE[langOf(ab)])}`}`;
      await this.sendButtons(ab, body, whole ? [[ALLOW_LABELS[langOf(ab)].once, ALLOW_LABELS[langOf(ab)].deny]] : [[ALLOW_LABELS[langOf(ab)].deny]], { kind: 'permission', requestId: q.requestId, sessionId, singleUse: true }, { choices: whole ? ['once', 'deny'] : ['deny'] });
      return;
    }
    const qs = q.questions ?? [];
    // Option previews are pictures: the rich path (W5) sends them before the buttons.
    const previews = !!this.richQuestion && qs.some((x) => x.options.some((o) => typeof o.preview === 'string' && o.preview.trim()));
    if (qs.length === 1 && !qs[0].multiSelect && qs[0].options.length > 0 && qs[0].options.length <= 8 && !previews) {
      const labels = qs[0].options.map((o) => o.label);
      await this.sendButtons(ab, formatAskQuestionHtml(withDrawingNotes(qs[0], 0, NOTHING_DRAWN, langOf(ab)), { title: q.title, project: ab.projectName, lang: langOf(ab), prefix }), labels.map((l) => [l.slice(0, 60)]), { kind: 'question', requestId: q.requestId, sessionId, singleUse: true }, { question: qs[0].question, labels });
      return;
    }
    if (this.richQuestion && await this.richQuestion(ab, sessionId, q).catch(() => false)) return;
    if (qs.length) {
      // Text after a rich send that failed part way (its drawings may be on Telegram already) or
      // that never ran: each drawing says where it truly is, and the log says why it is text.
      const drawn = this.richDrawn?.(q.requestId);
      const wanted = qs.reduce((n, x) => n + x.options.filter((o) => o.preview?.trim()).length, 0);
      if (drawn) appendAskLog(this.home, `${q.requestId} question sent as text: the picture card did not go whole`);
      else if (wanted) appendAskLog(this.home, `${q.requestId} pictures 0/${wanted} NOT ALL SENT (sent as text: this card has no picture path)`);
      for (const html of formatAskCardMessages(qs.map((x, i) => withDrawingNotes(x, i, drawn ?? NOTHING_DRAWN, langOf(ab))), { title: q.title, project: ab.projectName, lang: langOf(ab), prefix, footer: escapeHtml(LINES[langOf(ab)].waitingOnMac) })) await this.send(ab, html).catch(() => {});
      return;
    }
    await this.reply(ab, `${prefix ? `${prefix} ` : ''}❓ ${redactSecrets(q.text).slice(0, 300)}\n${LINES[langOf(ab)].waitingOnMac}`);
  }
}

// ─── Consent matches display (uye-bildirim G2, K4) ──────────────────────────────────────────────

/** The most of a command a Telegram message shows: more would be consent to text he never saw. */
export const TG_COMMAND_MAX = 1500;
/** Does a message show this command whole and as it is: it fits, the redactor changes nothing, and
 *  no hidden or direction-changing character is in it? Only then may a card offer any Allow. */
export function shownWhole(command: string): boolean {
  return command.length <= TG_COMMAND_MAX && showsAsWritten(command) && !hasHiddenChars(command);
}

/** A command as a Telegram card draws it: secrets redacted, every hidden or direction-changing
 *  character drawn as a visible escape (as the profile's rules are), cut at the message's size. */
export function visibleCommand(command: string): string {
  return showHiddenChars(redactSecrets(command)).slice(0, TG_COMMAND_MAX);
}

/** The line a card says when it cannot show the command whole: no Allow there, the Mac has it. */
export const NOT_SHOWN_WHOLE_LINE = both({
  tr: "Komutun tamamı burada gösterilemiyor: Mac'te izin ver.",
  en: "The whole command can't be shown here: allow it on the Mac.",
});

export class HubError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** THE key of a message the hub remembers (G2): its binding, its CHAT and its id. Every message
 *  these maps hold is in the private chat; a group's message id N can never resolve one. */
export function msgKey(ab: Pick<ActiveBinding, 'key' | 'binding'>, messageId: number | string, chatId: number = ab.binding.chatId): string {
  return `${ab.key}:${chatId}:${messageId}`;
}

/** Any update whose chat is not a private chat (a group, a supergroup, a channel): the group
 *  branch takes it, whatever it is (G1). */
export function isGroupUpdate(u: Obj): boolean {
  const chat = senderOf(u as unknown as TgUpdateLike).chat;
  return !!chat && chat.type !== 'private';
}

/** A poll that keeps no file: a pairing (nothing is bound yet), a bot no longer bound. */
function memoryPollState(): PollStateIO {
  let s = { v: 1 as const, offset: 0, seenIds: [] as number[], notifiedIds: [] as number[], pending: [] as JournalEntry[] };
  return { read: () => s, write: (n) => { s = { ...n, v: 1 }; } };
}

/** `open -g <dreamcontext://…>`: argv, never a shell. Shared with the Super schedule (super-schedule.ts). */
export function openInBackground(url: string): void {
  if (!/^dreamcontext:\/\//.test(url)) return;
  const child = spawn('/usr/bin/open', ['-g', url], { stdio: 'ignore', detached: true });
  child.on('error', () => { /* no open: the wait times out */ });
  child.unref();
}

// ─── The process's hub ──────────────────────────────────────────────────────

let hub: TelegramHub | null = null;
export function telegramHub(): TelegramHub | null { return hub; }
export function setTelegramHub(h: TelegramHub | null): void { hub = h; }
