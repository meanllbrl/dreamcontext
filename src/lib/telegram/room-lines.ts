/**
 * The fixed lines a ROOM hears (a Telegram group, a Slack channel), in both languages, and how the
 * language of one is chosen. The one place for them: no surface keeps its own copy. Lines only the
 * owner reads (his private chat, his cards) are `ROOM_LINES` (rooms.ts), in HIS language.
 *
 * A line speaks the language of the message it answers: Turkish for a Turkish message, else English
 * (also when nothing tells: a file with no words). A line that answers no message (the group was
 * bound, the bot became or stopped being an admin) speaks the language last known in that room,
 * else the owner's, else English (`unaskedLang`, server/telegram/hub.ts).
 */
import { detectOwnerLanguage } from '../super/owner-language.js';
import { NO_OWNER_NAME, dative } from './rooms.js';

export type RoomLang = 'tr' | 'en';

const TR = {
  cannotAnswer: 'Şu an cevap veremedim.',
  /** The room agent could not answer, twice: the question went to the owner's Super (or waits on
   *  his card). Said once per question. */
  passedOn: (owner: string, inThread = false) => `Bu soruyu henüz cevaplayamadım. ${dative(owner)} ilettim, cevap ${inThread ? 'bu konuya' : 'buraya'} gelecek.`,
  askedOwner: (owner: string) => `${dative(owner)} özelden sordum.`,
  heldBehind: 'Önceki istek hâlâ onay bekliyor; bu istek ondan sonra sorulacak.',
  approved: (owner: string) => `${owner} onayladı, iş başladı.`,
  /** The message reached the agent (anyone's but a silenced person's). Said only when the
   *  ROOM_WORKING_EMOJI reaction on it did not land (an old Slack install without
   *  `reactions:write`, a group that turned reactions off). */
  started: 'Tamam, bakıyorum.',
  /** It reached the agent more than ROOM_LATE_MS after it was written (the Mac or its connection
   *  was away): a delay is never taken for work. */
  arrivedLate: 'Mesajın bana geç ulaştı, şimdi gördüm.',
  /** Said once per group, with his first own message there: his answers here are public to it. */
  ownVisible: 'Not: bu grupta bana yazdıklarına verdiğim cevapları gruptaki herkes görür. Gizli bir şey için bana özelden yaz.',
  refused: (owner: string) => `${owner} onaylamadı.`,
  notDelivered: 'Şu an iletemedim, tekrar soracağım.',
  /** An allowed person's request that never reached the Super (10 minutes): it is closed. */
  notReached: 'Bunu iletemedim, iş başlamadı. Lütfen biraz sonra yeniden yaz.',
  ownerOnly: (owner: string) => `Bu komutu yalnız ${owner} kullanabilir.`,
  /** The toast a press by anyone but the owner gets (G3, ≤ 200 chars). */
  notYourButton: (owner: string) => `Bu düğmeye yalnız ${owner} basabilir.`,
  bound: (bot: string) => `Bu grup bağlandı. Bir şey sormak için ${bot} diye etiketleyin.`,
  /** Bound, but Telegram's privacy mode keeps every @mention from the bot until it is an admin:
   *  only a reply to one of its messages (or a command) reaches it. Said, never left silent. */
  boundDeaf: 'Bu grup bağlandı, ama etiketleri henüz göremiyorum: Telegram onları bana ancak grup yöneticisiyken iletiyor. Beni yönetici yapın; o zamana kadar bir mesajıma yanıt vererek yazın.',
  /** The bot became an admin of a bound group: mentions reach it now. */
  nowHearing: (bot: string) => `Artık etiketleri görüyorum. Bir şey sormak için ${bot} diye etiketleyin.`,
  /** The bot lost its admin role in a bound group: mentions stop reaching it again. */
  deafAgain: 'Artık yönetici değilim: etiketleri göremiyorum. Bir mesajıma yanıt vererek yazın ya da beni yeniden yönetici yapın.',
  /** The owner's own request could not reach his Super: nothing is asked, he writes again. */
  ownNotDelivered: 'Şu an iletemedim; bir daha yazın.',
  /** A request whose text the owner's card could not show as written: never offered for a yes. */
  unshowable: 'Bu isteği iletemedim: içinde gösterilemeyen bir parça var. Gizli bilgi olmadan yeniden yazın.',
  /** A group voice note longer than one turn can hear. */
  voiceTooLong: 'Bu ses kaydı çok uzun; 5 dakikadan kısa bir kayıt gönderin.',
  // ── Person profiles (slack-izin-profili D8, D11) ──
  /** A new person, or a question outside their profile: the owner is asked first (once per card). */
  askingOwner: (owner: string) => `${dative(owner)} soruyorum.`,
  /** Slack: their first card waits in another room; these words are not kept, so no promise. */
  askedElsewhere: (owner: string) => `Seni ${dative(owner)} sordum; o cevap verince bunu burada yeniden yaz.`,
  /** A question a refusal line covers, or a draft the owner chose not to send. */
  cannotShare: 'Bunu paylaşamıyorum.',
  /** A silenced person hears this once per room, then nothing. */
  silent: 'Sana şu an cevap veremiyorum.',
  /** A room that cannot take a file: it went to the owner privately. */
  fileToOwner: (owner: string) => `Dosyayı ${dative(owner)} ilettim.`,
  // ── Slack app permissions ──
  /** The app may not read files (an install before `files:read`). */
  slackNoFiles: 'Bu mesajdaki dosyaları açamadım: uygulamanın dosya izni yok. Ayarlar › Slack\'ten bu ajanı yeniden ekle (Add to Slack), sonra tekrar etiketle.',
  /** The app may not post files (an install before `files:write`). */
  slackNoUpload: 'Dosyayı buraya koyamadım: uygulamanın dosya gönderme izni yok. Ayarlar › Slack\'ten bu ajanı yeniden ekle (Add to Slack).',
};

/** The owner as an English line names him: his name, else plain words. */
const who = (owner: string, start = false): string => (owner === NO_OWNER_NAME ? `${start ? 'The' : 'the'} owner` : owner);

const EN: typeof TR = {
  cannotAnswer: 'I couldn\'t answer just now.',
  passedOn: (owner, inThread = false) => `I couldn't answer this yet. I passed it to ${who(owner)}; the answer will come ${inThread ? 'in this thread' : 'here'}.`,
  askedOwner: (owner) => `I asked ${who(owner)} privately.`,
  heldBehind: 'The previous request is still waiting for approval; I\'ll ask about this one after it.',
  approved: (owner) => `${who(owner, true)} approved it, work has started.`,
  started: 'OK, I\'m on it.',
  arrivedLate: 'Your message reached me late; I\'ve only just seen it.',
  ownVisible: 'Note: everyone in this group sees my answers to what you write to me here. For anything private, message me directly.',
  refused: (owner) => `${who(owner, true)} didn't approve it.`,
  notDelivered: 'I couldn\'t pass this on just now, I\'ll ask again.',
  notReached: 'I couldn\'t pass this on, so the work did not start. Please write it again in a while.',
  ownerOnly: (owner) => `Only ${who(owner)} can use this command.`,
  notYourButton: (owner) => `Only ${who(owner)} can press this button.`,
  bound: (bot) => `This group is connected. Mention ${bot} to ask something.`,
  boundDeaf: 'This group is connected, but I can\'t see mentions yet: Telegram only passes them to me when I\'m a group admin. Make me an admin; until then, reply to one of my messages.',
  nowHearing: (bot) => `I can see mentions now. Mention ${bot} to ask something.`,
  deafAgain: 'I\'m no longer an admin, so I can\'t see mentions. Reply to one of my messages, or make me an admin again.',
  ownNotDelivered: 'I couldn\'t pass this on just now; please write it again.',
  unshowable: 'I couldn\'t pass this request on: part of it can\'t be shown. Please write it again without private details.',
  voiceTooLong: 'This voice message is too long; please send one under 5 minutes.',
  askingOwner: (owner) => `I'm asking ${who(owner)}.`,
  askedElsewhere: (owner) => `I've asked ${who(owner)} about you; once they answer, write this here again.`,
  cannotShare: 'I can\'t share this.',
  silent: 'I can\'t answer you right now.',
  fileToOwner: (owner) => `I sent the file to ${who(owner)}.`,
  slackNoFiles: 'I couldn\'t open the files in this message: the app has no file permission. Add this agent again in Settings › Slack (Add to Slack), then mention me again.',
  slackNoUpload: 'I couldn\'t post the file here: the app has no permission to send files. Add this agent again in Settings › Slack (Add to Slack).',
};

export const ROOM_SAYS: Readonly<Record<RoomLang, Readonly<typeof TR>>> = { tr: TR, en: EN };

/** The lines in `lang`; English when it is not known. */
export function roomSays(lang: RoomLang | null | undefined): Readonly<typeof TR> {
  return ROOM_SAYS[lang ?? 'en'];
}

/** Short everyday Turkish typed without Turkish letters: what the owner-language check leaves
 *  undecided ("merhaba", "funnel verisini at"): whole words, then endings (in an
 *  English dictionary only rare chemistry terms share them). */
const TR_SHORT = /(?:^|[^\p{L}])(?:merhaba|selam|selamlar|gunaydin|lutfen|tesekkurler|sagol|rapor|raporu|raporlar|raporlari|gonder|gonderir|goster|gosterir|hazirla|hazirlar|ozetle|ozet|anlat|yazar|nerede|hangi|kac|bugun|dunku|yarin|cevap|soru|listele|kampanya|hafta|haftalik|gunluk|hemen|\p{L}+[iu]yor(?:um|uz|sun|lar)?|\p{L}+[ae]bilir(?:im|iz|sin)?|\p{L}{2,}(?:s[iu]n[iu]|s[iu]nd[ae]n?|lar[iu](?:n[iae]?)?|leri(?:n[iae]?)?|l[ae]rd[ae]n?|imiz[ia]?|nin))(?!\p{L})/iu;

/** Names do not tell a message's language ("ping Gökçe", "@Çağrı"): mentions, and a capitalised
 *  word past the sentence's start unless it carries a Turkish suffix (`Gökçe'ye`). */
const MENTION = /@[\p{L}\p{N}._-]+/gu;
const NAME = /(?<=[^\s.!?:]\s)\p{Lu}\p{L}*(?:['’]s)?(?![\p{L}'’])/gu;

/** The language of a person's own words, or null when they do not tell. Never pass server-written
 *  text (a file line, a quote label): those are Turkish whoever writes. */
export function roomLang(text: string | null | undefined): RoomLang | null {
  const words = (text ?? '').replace(MENTION, ' ').replace(NAME, ' ');
  const l = detectOwnerLanguage(words);
  if (l) return l === 'Turkish' ? 'tr' : 'en';
  return TR_SHORT.test(words) ? 'tr' : null;
}

/** The language of a turn's messages: the newest one that tells. */
export function batchLang(lines: readonly { lang?: RoomLang | null }[]): RoomLang | null {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].lang) return lines[i].lang ?? null;
  return null;
}

/** The language kept on a request or a card; one from before it was kept is read from its words. */
export function keptLang(kept: { lang?: RoomLang; words: string | readonly string[] }): RoomLang | null {
  return kept.lang ?? roomLang(typeof kept.words === 'string' ? kept.words : kept.words.join('\n'));
}

/** The language a Telegram user's app is set to: for a tap, which has no words. */
export function tapLang(from: unknown): RoomLang | null {
  const code = (from as { language_code?: unknown } | null | undefined)?.language_code;
  return typeof code === 'string' ? (/^tr\b/i.test(code) ? 'tr' : 'en') : null;
}
