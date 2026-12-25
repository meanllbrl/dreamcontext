/**
 * Run and secret cards over Telegram (plan G2, G3, H3, H6, H7, I3, I5, J1, J4).
 *
 * A run card the Super posts while a Telegram turn of it is in flight (or while Telegram-started
 * hands-free streams) becomes ONE message: the full command as an escaped `<pre>` (what is shown
 * is what runs: the bytes are hashed into the button record), its folder, the agent's `why`
 * labelled as the agent's words, and Çalıştır / Çalıştır, çıktıyı ajana verme / İptal. No
 * Çalıştır when the command holds an invisible or control character, a run of 8+ spaces, or
 * anything the redactor would rewrite: the phone page runs it instead.
 *
 * A tap starts the card's run in the SERVER's run registry (never a string from Telegram), only if
 * the newest record of that card id in that chat is still this cardRef and still open, and the
 * command bytes still hash alike; else "Kart değişti" and the card is sent again. Output: one
 * message edited at most every 2 s with the last ~3500 characters (ANSI stripped, redacted;
 * nothing at all when the owner withheld the output). A separate, never-edited message carries
 * the Ctrl-C button, so the output edits never break that button's integrity check.
 *
 * Input: a REPLY to the output message, plain text, goes to stdin only through the registry's
 * fail-closed rule (`relayLine`: ECHO on, no secret-shaped prompt, no output after the edit it
 * answers). Anything else is refused with the phone link. A secret card becomes "Şifre gerekiyor"
 * with a URL button to the phone page card (bare tunnel origin, sign-in by passphrase), never a
 * field: Telegram never takes a value. A checklist or an MCP card (sahip-karti-yerinde K1) is one
 * plain line, "Mac'te yapılır.": no phone link, no secret line.
 *
 * The generic Run callback runs ONLY THE SUPER'S OWN cards (K4): it refuses, on the server, a
 * card whose session is not this binding's Super chat, or that a child's owner item stands for.
 * A CHILD's run card (run-kart-telefon) gets its own ▶ Çalıştır on its owner-card message
 * (asks.ts `sendOwnerCard`, offered by `childRunOffer`), pressed through `pressChildRun`: the same
 * press check (`checkPress`: open, newest, the shown bytes, showable, the drawn folder), plus the
 * item being open in THIS Super's queue. The run goes through the registry like any other, so its
 * result reaches the child and his press closes what waited on it (delivery.ts). A run starts in
 * the card's working folder (K5).
 */
import { both } from '../../lib/telegram/both.js';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { buildAppLink } from '../../lib/app-link.js';
import { getCard, newestCard, onCardsChange, openCards, type CardRecordEntry } from '../../lib/cards/records.js';
import type { ChecklistViewSpec, McpViewSpec, RunViewSpec, SecretViewSpec } from '../../lib/chat-view-spec.js';
import { OWNER_CARD_TELEGRAM_LINE, type OwnerCardHandle } from '../../lib/super/types.js';
import { readSuperState } from '../../lib/super/store.js';
import { memberMirrorTarget } from '../../lib/super/answer.js';
import { ownerCardLookup } from '../owner-receipts.js';
import { cardRootOf, pressRoot, resolveCardRecord } from '../routes/run-terminal.js';
import { escapeHtml, redactSecrets, showsAsWritten, wouldRedact } from '../../lib/telegram/format.js';
import { looksSecret } from '../../lib/ops-card.js';
import type { ButtonRecord } from '../../lib/telegram/contract.js';
import { lastLine, relayLine, runOfSession, SECRET_PROMPT_RE, startRun, type Run } from '../runs/registry.js';
import { setTelegramRunSink } from '../runs/delivery.js';
import { LINES, shownWhole, type ActiveBinding, type TelegramHub } from './hub.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import { langOf } from '../rooms/owner-lang.js';

type Obj = Record<string, unknown>;

export const RUN_LINES = both({
  tr: {
    openOnPhone: 'Telefonda aç',
    runOnPhone: 'Telefonda çalıştır',
    enterOnPhone: 'Telefonda gir',
    enterSecret: 'Şifreyi gir',
    runBtn: 'Çalıştır',
    runPrivateBtn: 'Çalıştır, çıktıyı ajana verme',
    cancelBtn: 'İptal',
    keepOffBtn: 'Vazgeç',
    folder: 'Klasör',
    agentNote: 'Ajanın notu',
    ask: '▶️ Bu komut Mac\'te çalıştırılsın mı?',
    shell: 'Bir kabuk komutu olarak, kartın klasöründe çalışır.',
    noButton: "Bu komutta görünmeyen ya da gizlenecek karakterler var; buradan çalıştırılamaz. Telefon sayfasından ya da Mac'ten çalıştır.",
    changed: 'Kart değişti; yenisini gönderiyorum.',
    busy: 'Bu sohbette zaten bir komut çalışıyor.',
    started: (withheld: boolean): string => (withheld ? '✓ Çalışıyor (çıktı ajana verilmeyecek)' : '✓ Çalışıyor'),
    cancelled: '✗ İptal edildi',
    running: '⏳ Çalışıyor…',
    hidden: '⏳ Çalışıyor. Çıktı burada gösterilmiyor; telefon sayfasından görebilirsin.',
    stopHint: 'Durdurmak için:',
    stopped: '✓ Ctrl-C gönderildi',
    exited: (code: number | null) => (code === null ? 'Bitti (çıkış kodu yok).' : `Bitti · exit ${code}`),
    refused: "Bu yanıtı komuta yazamam (şifre ya da gizli bir şey istiyor olabilir); telefon linkinden gir.",
    changedOutput: 'Çıktı değişti, tekrar bak.',
    secretPrompt: 'Şifre istiyor: telefon linkinden gir.',
    noPhone: "Telefon linki kapalı; /handsfree yazıp 'Telegram + telefon linki'ni seçersen bu kartın düğmesi çalışır.",
    browser: "Mac'te tarayıcı açıldıysa giriş oradan yapılmalı.",
    secret: (title: string, file: string) => `🔑 Şifre gerekiyor: ${title} → ${file}`,
    secretHere: 'Şifreyi buraya yazma; kartın Şifreyi gir düğmesini kullan.',
    checklist: (title: string) => `📋 ${title}`,
    mcp: (names: string) => `🔌 Bağlanacak: ${names}`,
    notHere: "Bu kart buradan çalıştırılamaz; Mac'te çalıştır.",
    noFolder: "Kartın klasörü doğrulanamadı; Mac'ten çalıştır.",
    /** The card's folder moved since the message: asked once more, in plain words, never as an error. */
    folderAsk: (folder: string) => `Bu kart artık ${folder} klasöründe çalışacak. Emin misin?`,
    folderAsked: 'Klasör değişti; onayını soruyorum.',
    folderAskFailed: "Kartın klasörü değişti ama onay sorusu gönderilemedi; hiçbir şey çalışmadı. Kartı Mac'ten çalıştır.",
    oldButton: "Bu düğme eski bir sürümden; hiçbir şey çalışmadı. Kartı Mac'te çalıştır.",
    childChanged: "Kart değişti ya da kapandı; hiçbir şey çalışmadı. Mac'te karta bak.",
    childNotHere: "Bu kart bu Super'in açık bir işine ait değil; hiçbir şey çalışmadı.",
    childMacOnly: "Bu kartı Mac'te çalıştır.",
  },
  en: {
    openOnPhone: 'Open on the phone',
    runOnPhone: 'Run on the phone',
    enterOnPhone: 'Enter on the phone',
    enterSecret: 'Enter the password',
    runBtn: 'Run',
    runPrivateBtn: "Run, don't give the agent the output",
    cancelBtn: 'Cancel',
    keepOffBtn: "Don't run",
    folder: 'Folder',
    agentNote: "The agent's note",
    ask: '▶️ Run this command on the Mac?',
    shell: "Runs as a shell command, in the card's folder.",
    noButton: "This command has characters that are invisible or would be hidden, so it can't be run from here. Run it from the phone page or the Mac.",
    changed: "The card changed; I'm sending the new one.",
    busy: 'A command is already running in this chat.',
    started: (withheld: boolean) => (withheld ? '✓ Running (the agent will not get the output)' : '✓ Running'),
    cancelled: '✗ Cancelled',
    running: '⏳ Running…',
    hidden: '⏳ Running. The output is not shown here; you can see it on the phone page.',
    stopHint: 'To stop it:',
    stopped: '✓ Ctrl-C sent',
    exited: (code: number | null) => (code === null ? 'Finished (no exit code).' : `Finished · exit ${code}`),
    refused: "I can't type this answer into the command (it may be asking for a password or something secret); enter it from the phone link.",
    changedOutput: 'The output changed, look again.',
    secretPrompt: 'It asks for a password: enter it from the phone link.',
    noPhone: "The phone link is off; write /handsfree and pick 'Telegram + phone link', and this card's button will work.",
    browser: 'If a browser opened on the Mac, sign in there.',
    secret: (title: string, file: string) => `🔑 Password needed: ${title} → ${file}`,
    secretHere: "Don't write the password here; use the card's Enter password button.",
    checklist: (title: string) => `📋 ${title}`,
    mcp: (names: string) => `🔌 To connect: ${names}`,
    notHere: "This card can't be run from here; run it on the Mac.",
    noFolder: "The card's folder couldn't be verified; run it on the Mac.",
    folderAsk: (folder: string) => `This card will now run in the ${folder} folder. Are you sure?`,
    folderAsked: "The folder changed; I'm asking you to confirm.",
    folderAskFailed: "The card's folder changed but the confirmation couldn't be sent; nothing ran. Run the card on the Mac.",
    oldButton: 'This button is from an older version; nothing ran. Run the card on the Mac.',
    childChanged: 'The card changed or closed; nothing ran. Look at the card on the Mac.',
    childNotHere: "This card doesn't belong to an open job of this Super; nothing ran.",
    childMacOnly: 'Run this card on the Mac.',
  },
});

/** Characters a shown command may not hold (H3, I5): C0/C1, bidi and zero-width, and their kin. */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u200b-\u200d\ufeff\u2028\u2029\u3164\u00ad]/;
/**
 * THE rule for "what is shown is what runs" (sahip-karti-yerinde K4), on the server, for every
 * surface: a command holding a character that can draw as something else (UNSAFE_CHARS) or a run
 * of 8+ spaces is never run from a card. The card-ticket mint and every run start ask it
 * (card-actions.ts, run-terminal.ts `runFor`); Telegram adds its own redaction rule below.
 * Mirrored for drawing in dashboard/src/lib/unsafeChars.ts (drift test there).
 */
export function commandShowableAsIs(command: string): boolean {
  return !UNSAFE_CHARS.test(command) && !/ {8,}/.test(command);
}

/** Telegram may offer Çalıştır: shown as is, and nothing in it the redactor would rewrite. */
export function commandShowable(command: string): boolean {
  return commandShowableAsIs(command) && showsAsWritten(command);
}

const sha = (t: string) => createHash('sha256').update(t).digest('hex');

/** Why a press ran nothing: `changed` (the card is not the one the message drew), or a line. */
type PressCheck = { ok: true; live: CardRecordEntry; root: string } | { ok: false; changed: true } | { ok: false; changed?: false; line: string }
  | { ok: false; changed?: false; moved: string; live: CardRecordEntry; spec: RunViewSpec };

/**
 * THE press check of a Telegram Run button, the Super's own card and a child's alike: the card
 * is still open and the newest of its id, its command is byte for byte the one the message drew
 * (`cmdHash`) and still showable (`whole`: also short enough to show whole, for a child's card),
 * and the folder the message drew is the folder now (`pressRoot`). Anything else runs nothing.
 */
async function checkPress(live: CardRecordEntry | null, cardRef: string, data: Obj | undefined, whole: boolean, lang: RoomLang): Promise<PressCheck> {
  const newest = live ? newestCard(live.sessionId, 'run', live.id) : null;
  const spec = live?.kind === 'run' ? live.spec as RunViewSpec : undefined;
  if (!live || live.state !== 'open' || newest?.cardRef !== cardRef || !spec || sha(spec.command) !== data?.cmdHash
    || !commandShowable(spec.command) || (whole && !shownWhole(spec.command))) return { ok: false, changed: true };
  // The folder this message drew is the folder now, or nothing runs (end review r2).
  // A button from before this release drew no folder: say so plainly, never "folder changed".
  if (typeof data?.root !== 'string' || !data.root) return { ok: false, line: RUN_LINES[lang].oldButton };
  const press = await pressRoot(live, data.root);
  if (!press.ok) {
    if (press.why === 'no_folder' || !press.current) return { ok: false, line: RUN_LINES[lang].noFolder };
    // Moved: the caller asks once more with the folder it is now (dev 960fd4528), never runs.
    return { ok: false, moved: press.current.path, live, spec };
  }
  return { ok: true, live, root: press.root };
}

/**
 * THE one gate of a child's Run on Telegram (run-kart-telefon): "may THIS binding run this
 * message's item's crew card?", asked by the offer and by the press alike with the same binding,
 * so a Run is never offered where its press would refuse (end review r1, r2). The binding is the
 * main Super's own, enabled bot (a member's own bot gets no Run: its owner-card buttons are the
 * Super's record's). `itemId` is the item the message was sent for in that binding's record: the
 * Super's own `owner` item (the card's lookup names this very
 * item and this Super's session), or a team member's `member` mirror of one (its member item is
 * the lookup's item, under that member Super's session). `closed`: that item, or the card's newest
 * item, is no longer open; `not_here`: it stands for no card of this Super or its team.
 */
export async function childCardOwnership(ab: Pick<ActiveBinding, 'target' | 'disabled' | 'contextRoot'>, itemId: string, postingSession: string, cardRef: string): Promise<'ok' | 'closed' | 'not_here'> {
  const contextRoot = ab.contextRoot;
  if (ab.target !== 'super' || ab.disabled || !contextRoot) return 'not_here';
  const l = ownerCardLookup(postingSession, cardRef);
  const s = await readSuperState(contextRoot).catch(() => null);
  if (!l || !s?.enabled || !s.session) return 'not_here';
  const mine = s.queue.find((q) => q.id === itemId && q.card?.cardRef === cardRef && q.card.postingSession === postingSession
    && (q.kind === 'owner' || (q.kind === 'member' && q.of === 'owner')));
  if (!mine) return 'not_here';
  if (mine.state === 'done') return 'closed';
  if (mine.kind === 'owner') {
    if (l.superSession !== s.session) return 'not_here';
    return l.itemId === itemId && l.itemOpen ? 'ok' : 'closed';
  }
  const t = await memberMirrorTarget(contextRoot, itemId).catch(() => null);
  if (!t) return 'closed';
  if (t.session !== l.superSession) return 'not_here';
  return t.item.id === l.itemId && l.itemOpen ? 'ok' : 'closed';
}

/** Why a child's run card gets no Run on Telegram (each says its own line, asks.ts). */
export type ChildRunNoOffer = 'not_showable' | 'no_folder' | 'unavailable';

/** What a child's run card may offer on Telegram (run-kart-telefon K1): ▶ Çalıştır whenever its
 *  item is this Super's open crew card (`childCardOwnership`), its command is shown whole and as
 *  written, and its folder is proven, exactly as the Super's own card (no guess from the
 *  command's words). Otherwise the reason: the Mac or the phone page runs it. */
export async function childRunOffer(ab: Pick<ActiveBinding, 'target' | 'disabled' | 'contextRoot'>, h: OwnerCardHandle, itemId: string): Promise<{ root: string; folder: string; cmdHash: string } | { none: ChildRunNoOffer }> {
  if (h.spec.type !== 'run') return { none: 'unavailable' };
  if (await childCardOwnership(ab, itemId, h.postingSession, h.cardRef) !== 'ok') return { none: 'unavailable' };
  const { rec } = resolveCardRecord(h.postingSession, h.cardRef);
  if (!rec || rec.kind !== 'run' || rec.state !== 'open') return { none: 'unavailable' };
  const spec = rec.spec as RunViewSpec;
  if (!commandShowable(spec.command) || !shownWhole(spec.command)) return { none: 'not_showable' };
  const root = await cardRootOf(rec).catch(() => null);
  if (!root) return { none: 'no_folder' };
  return { root, folder: `${basename(root)}${spec.cwd ? ` · ${spec.cwd}` : ''}`, cmdHash: sha(spec.command) };
}
const OUTPUT_EDIT_MS = 2000;
const OUTPUT_CHARS = 3500;

interface LiveOutput {
  run: Run;
  ab: ActiveBinding;
  messageId: number;
  editedSeq: number;
  lastEditAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  promptNoted: boolean;
  browserNoted: boolean;
  off: Array<() => void>;
}

export interface RunCardsDeps {
  /** The hands-free tunnel origin when the phone link is on (bare, no login token). */
  phoneOrigin: () => string | null;
  /** Streaming is on for this Super binding (Telegram-started hands-free). */
  streams: (ab: ActiveBinding) => boolean;
  now?: () => number;
}

/** The phone page URL that lands on a chat (H9): bare origin + vault + the session link. */
export function phoneCardUrl(origin: string, vault: string, sessionId: string): string | null {
  try {
    const link = buildAppLink({ kind: 'session', vault, claudeId: sessionId });
    const u = new URL(origin);
    u.pathname = '/';
    u.search = '';
    u.hash = '';
    u.searchParams.set('vault', vault);
    u.searchParams.set('open', link);
    return u.toString();
  } catch { return null; }
}

/** How long after a secret card was shown a pasted value is still taken as an answer to it. */
export const SECRET_REMINDER_MS = 60 * 60 * 1000;

/**
 * A Telegram text that looks like a pasted secret: a known key shape (the redactor's rules or the
 * ops-card detector), or one bare word of 10+ characters mixing letters and digits (a password).
 * Ordinary sentences, even with a domain-like word ("kalıyor.mu"), are not.
 */
export function looksLikePastedSecret(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (wouldRedact(t) || looksSecret(t)) return true;
  if (/\s/.test(t) || t.length < 10 || t.length > 256 || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return false;
  return /\p{L}/u.test(t) && /\d/.test(t);
}

export function wireRunCards(hub: TelegramHub, deps: RunCardsDeps): () => void {
  const announced = new Set<string>();
  /** Chats whose secret card this binding was shown, with when (the reminder reads them). */
  const secretSessions = new Map<string, { key: string; at: number }>();
  const outputs = new Map<number, LiveOutput>(); // by output message id
  const now = deps.now ?? Date.now;

  const phoneButton = (rec: CardRecordEntry, label: string): Obj | null => {
    const origin = deps.phoneOrigin();
    const url = origin ? phoneCardUrl(origin, rec.vault, rec.sessionId) : null;
    return url ? { reply_markup: { inline_keyboard: [[{ text: label, url }]] } } : null;
  };

  const sendPhoneLink = async (ab: ActiveBinding, rec: CardRecordEntry, line: string, label: string = RUN_LINES[langOf(ab)].openOnPhone): Promise<void> => {
    const extra = phoneButton(rec, label);
    if (extra) await hub.send(ab, escapeHtml(line), extra).catch(() => {});
    // Loud: the agent waits on him here. The line's own leading emoji is dropped (the notice adds one).
    else await hub.notice(ab, 'phone', `${line.replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '')} ${RUN_LINES[langOf(ab)].noPhone}`, true);
  };

  /** Cards told once that their folder could not be proven (a retry announces it later). */
  const noFolderNoted = new Set<string>();

  /** False when the card's folder could not be proven now: nothing with a Run was sent, so a
   *  later change may announce it again (the caller lets go of its `announced` mark). */
  const announceRun = async (ab: ActiveBinding, rec: CardRecordEntry): Promise<boolean> => {
    const spec = rec.spec as RunViewSpec;
    // The folder it runs in, as the Mac draws it (the slot, the bar): the card root's name, then
    // ` · <cwd>` when the card has one. A root that cannot be proven gets no Run here.
    const root = await cardRootOf(rec);
    if (!root) {
      if (!noFolderNoted.has(rec.cardRef)) {
        noFolderNoted.add(rec.cardRef);
        // Same cap as `announced`: the mark set never grows past it.
        if (noFolderNoted.size > 500) noFolderNoted.delete(noFolderNoted.values().next().value as string);
        await hub.notice(ab, 'info', RUN_LINES[langOf(ab)].noFolder, true);
      }
      return false;
    }
    // Its folder was read: a later failure to read it speaks again.
    noFolderNoted.delete(rec.cardRef);
    const folder = `${basename(root)}${spec.cwd ? ` · ${spec.cwd}` : ''}`;
    const parts = [
      `<b>${escapeHtml(RUN_LINES[langOf(ab)].ask)}</b>`,
      // Redacted before the escape, as every Telegram text is: a secret never leaves in clear.
      `<pre>${escapeHtml(redactSecrets(spec.command))}</pre>`,
      `${RUN_LINES[langOf(ab)].folder}: <code>${escapeHtml(folder)}</code>`,
      escapeHtml(RUN_LINES[langOf(ab)].shell),
      ...(spec.why ? [`${RUN_LINES[langOf(ab)].agentNote}: ${escapeHtml(redactSecrets(spec.why))}`] : []),
    ];
    if (!commandShowable(spec.command)) {
      await sendPhoneLink(ab, rec, RUN_LINES[langOf(ab)].noButton, RUN_LINES[langOf(ab)].runOnPhone);
      return true;
    }
    // The button keeps the folder this message DREW: the press runs there or nowhere (`pressRoot`).
    await hub.sendButtons(ab, parts.join('\n'), [[RUN_LINES[langOf(ab)].runBtn], [RUN_LINES[langOf(ab)].runPrivateBtn], [RUN_LINES[langOf(ab)].cancelBtn]], {
      kind: 'run', sessionId: rec.sessionId, cardRef: rec.cardRef, singleUse: true,
    }, { cmdHash: sha(spec.command), cardId: rec.id, root });
    return true;
  };

  /** "Bu kart artık X klasöründe çalışacak. Emin misin?" with Çalıştır / Vazgeç: the folder shown is
   *  the button's root, so the folder he agrees to is the folder that runs (`pressRoot`). */
  const askFolder = async (ab: ActiveBinding, rec: CardRecordEntry, spec: RunViewSpec, root: string, withheld: boolean): Promise<void> => {
    const folder = `${basename(root)}${spec.cwd ? ` · ${spec.cwd}` : ''}`;
    const parts = [
      `<b>${escapeHtml(RUN_LINES[langOf(ab)].folderAsk(folder))}</b>`,
      `<pre>${escapeHtml(redactSecrets(spec.command))}</pre>`,
    ];
    await hub.sendButtons(ab, parts.join('\n'), [[RUN_LINES[langOf(ab)].runBtn], [RUN_LINES[langOf(ab)].keepOffBtn]], {
      kind: 'run', sessionId: rec.sessionId, cardRef: rec.cardRef, singleUse: true,
    }, { cmdHash: sha(spec.command), cardId: rec.id, root, withheld, confirm: true });
  };

  const announceSecret = async (ab: ActiveBinding, rec: CardRecordEntry): Promise<void> => {
    const spec = rec.spec as SecretViewSpec;
    secretSessions.set(rec.sessionId, { key: ab.key, at: now() });
    await sendPhoneLink(ab, rec, RUN_LINES[langOf(ab)].secret(spec.title, spec.file), RUN_LINES[langOf(ab)].enterSecret);
  };

  /** A checklist or an MCP card: one plain line, done on the Mac (no phone link, no value). */
  const announceMacOnly = async (ab: ActiveBinding, rec: CardRecordEntry): Promise<void> => {
    const head = rec.kind === 'checklist'
      ? RUN_LINES[langOf(ab)].checklist((rec.spec as ChecklistViewSpec).title)
      : RUN_LINES[langOf(ab)].mcp((rec.spec as McpViewSpec).servers.join(', '));
    const line = rec.kind === 'checklist' ? OWNER_CARD_TELEGRAM_LINE[langOf(ab)].checklist : OWNER_CARD_TELEGRAM_LINE[langOf(ab)].mcp;
    await hub.send(ab, `${escapeHtml(redactSecrets(head))}\n${escapeHtml(line)}`);
  };

  /** Each of the four kinds by name (sahip-karti-yerinde K1): a new kind is a compile error here. */
  /** True once the card was announced for good (false: try again on a later change). */
  const announce = async (ab: ActiveBinding, rec: CardRecordEntry): Promise<boolean> => {
    switch (rec.kind) {
      case 'run': return announceRun(ab, rec);
      case 'secret': await announceSecret(ab, rec); return true;
      case 'checklist':
      case 'mcp': await announceMacOnly(ab, rec); return true;
      default: { const never: never = rec.kind; void never; return true; }
    }
  };

  const onChange = (sessionId: string): void => {
    const ab = hub.bindingOfSession(sessionId);
    if (!ab || ab.disabled) return;
    if (!hub.hasTelegramTurn(sessionId) && !deps.streams(ab)) return;
    for (const rec of openCards(sessionId)) {
      if (rec.rebuilt || rec.run || announced.has(rec.cardRef)) continue;
      // Marked before the await (two changes never announce one card twice), let go when its
      // folder could not be proven yet, so a later change retries (a single git failure is no
      // card left without its Run for ever).
      announced.add(rec.cardRef);
      if (announced.size > 500) announced.delete(announced.values().next().value as string);
      void announce(ab, rec)
        .then((done) => { if (!done) announced.delete(rec.cardRef); })
        .catch(() => { announced.delete(rec.cardRef); /* the Mac card is still there */ });
    }
  };

  const editOutput = async (o: LiveOutput, final: { code: number | null } | null = null): Promise<void> => {
    if (o.timer) { clearTimeout(o.timer); o.timer = null; }
    const seq = o.run.seq();
    const body = o.run.withheld
      ? escapeHtml(final ? RUN_LINES[langOf(o.ab)].exited(final.code) : RUN_LINES[langOf(o.ab)].hidden)
      : `${final ? `<b>${escapeHtml(RUN_LINES[langOf(o.ab)].exited(final.code))}</b>\n` : ''}<pre>${escapeHtml(redactSecrets(o.run.textTail().slice(-OUTPUT_CHARS)) || '…')}</pre>`;
    o.lastEditAt = now();
    await o.ab.transport.editMessageText(o.ab.binding.chatId, o.messageId, body).catch(() => {});
    o.editedSeq = seq;
  };

  const scheduleEdit = (o: LiveOutput): void => {
    if (o.timer) return;
    const wait = Math.max(0, OUTPUT_EDIT_MS - (now() - o.lastEditAt));
    o.timer = setTimeout(() => { o.timer = null; void editOutput(o); }, wait);
    o.timer.unref?.();
  };

  const followRun = async (ab: ActiveBinding, rec: CardRecordEntry, run: Run): Promise<void> => {
    const sent = await hub.send(ab, escapeHtml(run.withheld ? RUN_LINES[langOf(ab)].hidden : RUN_LINES[langOf(ab)].running));
    await hub.sendButtons(ab, escapeHtml(RUN_LINES[langOf(ab)].stopHint), [['Ctrl-C']], { kind: 'run', sessionId: rec.sessionId, cardRef: rec.cardRef, singleUse: false }, { ctrlC: true, runId: run.runId }).catch(() => '');
    const o: LiveOutput = { run, ab, messageId: sent.message_id, editedSeq: run.seq(), lastEditAt: 0, timer: null, promptNoted: false, browserNoted: false, off: [] };
    outputs.set(o.messageId, o);
    o.off.push(run.onOutput(() => {
      if (!run.withheld) scheduleEdit(o);
      const tail = run.textTail();
      if (!o.promptNoted && SECRET_PROMPT_RE.test(lastLine(tail))) {
        o.promptNoted = true;
        void sendPhoneLink(ab, rec, RUN_LINES[langOf(ab)].secretPrompt, RUN_LINES[langOf(ab)].enterOnPhone);
      }
      if (!o.browserNoted && /https?:\/\/(?:localhost|127\.0\.0\.1)[:/]/.test(tail)) {
        o.browserNoted = true;
        const t = setTimeout(() => { if (!run.ended()) void hub.notice(ab, 'info', RUN_LINES[langOf(ab)].browser, true); }, 5000);
        t.unref?.();
      }
    }));
    o.off.push(run.onExit((_report, code) => {
      for (const f of o.off) f();
      void editOutput(o, { code }).finally(() => { setTimeout(() => outputs.delete(o.messageId), 60_000).unref?.(); });
    }));
  };

  const prevButton = hub.extraButton;
  hub.extraButton = async (ab, rec: ButtonRecord & { data?: Obj }, idx) => {
    // A child's owner card names its Run among its `choices` (asks.ts); its other buttons are asks.ts's.
    if (rec.kind === 'owner-card' && Array.isArray(rec.data?.choices) && rec.data.choices[idx] === 'run') return pressChildRun(ab, rec);
    if (rec.kind !== 'run') return prevButton ? prevButton(ab, rec, idx) : LINES[langOf(ab)].stale;
    const sessionId = rec.sessionId ?? '';
    const cardRef = rec.cardRef ?? '';
    if (rec.data?.ctrlC === true) {
      const run = runOfSession(sessionId);
      if (!run || run.cardRef !== cardRef || run.runId !== rec.data.runId || run.ended()) return LINES[langOf(ab)].stale;
      run.interrupt();
      return RUN_LINES[langOf(ab)].stopped;
    }
    // The folder-change ask (`confirm`) has two buttons: Çalıştır, Vazgeç; the card message three.
    const confirm = rec.data?.confirm === true;
    if (confirm ? idx === 1 : idx === 2) return RUN_LINES[langOf(ab)].cancelled;
    const withheld = confirm ? rec.data?.withheld === true : idx === 1;
    // G1 (K4): Run only for the bound Super's OWN card (main's, or a member's own Super on its
    // bot), through this very binding; never a child's card
    // (an owner item stands for it: its own message carries its Run, `pressChildRun`).
    const own = hub.bindingOfSession(sessionId);
    if (!own || own.key !== ab.key || ownerCardLookup(sessionId, cardRef)) return RUN_LINES[langOf(ab)].notHere;
    const live = getCard(sessionId, cardRef);
    const check = await checkPress(live, cardRef, rec.data, false, langOf(ab));
    if (!check.ok) {
      // Moved: ask once more with the folder it is now. Its Çalıştır runs THERE (that folder is
      // its button's root) or, moved again, asks again; nothing runs from this tap.
      if ('moved' in check) {
        void askFolder(ab, check.live, check.spec, check.moved, withheld).catch(() => hub.notice(ab, 'info', RUN_LINES[langOf(ab)].folderAskFailed, true).catch(() => {}));
        return RUN_LINES[langOf(ab)].folderAsked;
      }
      if (!check.changed) return check.line;
      const fresh = live ? newestCard(sessionId, 'run', live.id) : null;
      if (fresh && fresh.state === 'open' && fresh.cardRef !== cardRef) void announceRun(ab, fresh).catch(() => {});
      return RUN_LINES[langOf(ab)].changed;
    }
    const run = startRun(sessionId, cardRef, 'telegram', { withheld, root: check.root });
    if ('refused' in run) return run.refused === 'busy' ? RUN_LINES[langOf(ab)].busy : run.refused === 'closed' ? LINES[langOf(ab)].stale : LINES[langOf(ab)].waitingOnMac;
    void followRun(ab, check.live, run).catch(() => { /* the run goes on; its report still arrives */ });
    return RUN_LINES[langOf(ab)].started(withheld);
  };

  /**
   * ▶ Çalıştır on a CHILD's owner-card message (run-kart-telefon): the hub already proved the
   * owner, the chat, the message and its text, and spent the single-use record. Here: the item
   * the message was sent for is still this Super's open crew card (`childCardOwnership`, the
   * offer's own predicate), then the shared press check. The run is the registry's: its result is
   * held for and delivered to the child, and the press closes the waits on it (delivery.ts `acted`).
   */
  const pressChildRun = async (ab: ActiveBinding, rec: ButtonRecord & { data?: Obj }): Promise<string> => {
    const sessionId = rec.sessionId ?? '';
    const cardRef = rec.cardRef ?? '';
    const owned = await childCardOwnership(ab, String(rec.data?.item ?? ''), sessionId, cardRef);
    if (owned !== 'ok') return owned === 'closed' ? RUN_LINES[langOf(ab)].childChanged : RUN_LINES[langOf(ab)].childNotHere;
    const { rec: live } = resolveCardRecord(sessionId, cardRef);
    const check = await checkPress(live, cardRef, rec.data, true, langOf(ab));
    // A child's card whose folder moved: its folder question is the Mac's (the confirm button serves the Super's own card only).
    if (!check.ok) return 'moved' in check ? RUN_LINES[langOf(ab)].childMacOnly : check.changed ? RUN_LINES[langOf(ab)].childChanged : check.line;
    const run = startRun(sessionId, cardRef, 'telegram', { root: check.root });
    if ('refused' in run) return run.refused === 'busy' ? RUN_LINES[langOf(ab)].busy : run.refused === 'closed' ? RUN_LINES[langOf(ab)].childChanged : LINES[langOf(ab)].waitingOnMac;
    void followRun(ab, check.live, run).catch(() => { /* the run goes on; its report still arrives */ });
    return RUN_LINES[langOf(ab)].started(false);
  };

  const prevHook = hub.messageHook;
  hub.messageHook = async (ab, msg) => {
    if (prevHook && await prevHook(ab, msg)) return true;
    const replyTo = (msg.reply_to_message as Obj | undefined)?.message_id;
    const o = typeof replyTo === 'number' ? outputs.get(replyTo) : undefined;
    if (o && o.ab.key === ab.key && !o.run.ended()) {
      // Only plain text reaches stdin; a voice, photo or document reply is a normal turn (I3).
      if (typeof msg.text !== 'string' || !msg.text.trim() || msg.text.startsWith('/')) return false;
      const r = await relayLine(o.run, msg.text, o.editedSeq);
      if (r.ok) return true;
      const rec = getCard(o.run.sessionId, o.run.cardRef);
      if (r.why === 'output_changed') { await editOutput(o); await hub.notice(ab, 'info', RUN_LINES[langOf(ab)].changedOutput); return true; }
      if (rec) await sendPhoneLink(ab, rec, RUN_LINES[langOf(ab)].refused, RUN_LINES[langOf(ab)].enterOnPhone);
      else await hub.notice(ab, 'access', RUN_LINES[langOf(ab)].refused, true);
      return true;
    }
    // A pasted secret while a secret card waits: it still goes on as a normal turn (never
    // swallowed, never into a file), and the owner is reminded where the value goes (G2). Only
    // a text that LOOKS like a secret, and only for a card still open and shown recently: an
    // ordinary message never draws the reminder, and a card left open for hours stops catching.
    if (typeof msg.text === 'string' && !msg.text.startsWith('/') && looksLikePastedSecret(msg.text)) {
      const t = now();
      for (const [sid, s] of secretSessions) {
        if (t - s.at > SECRET_REMINDER_MS || !openCards(sid, 'secret').length) { secretSessions.delete(sid); continue; }
        if (s.key === ab.key) { await hub.notice(ab, 'access', RUN_LINES[langOf(ab)].secretHere, true); break; }
      }
    }
    return false;
  };

  // The report of a Telegram-started run goes back through the hub under a fresh ref (H5, J1).
  setTelegramRunSink({
    async deliverRunReport(sessionId, cardRef, text) {
      const ab = hub.bindingOfSession(sessionId);
      if (!ab || ab.disabled) return false;
      return (await hub.injectText(ab, hub.syntheticUpdateId(), text, sessionId, { kind: 'run-report', cardRef })) !== false;
    },
  });

  const offCards = onCardsChange(onChange);
  return () => {
    offCards();
    setTelegramRunSink(null);
    hub.extraButton = prevButton;
    hub.messageHook = prevHook;
    for (const o of outputs.values()) { for (const f of o.off) f(); if (o.timer) clearTimeout(o.timer); }
    outputs.clear();
  };
}
