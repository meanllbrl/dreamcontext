/**
 * Sending in the owner's name (owner 2026-12-23, loosened 2026-12-25): the owner's own Slack
 * connector (an MCP tool) writes from the OWNER's account. An agent that has its own Slack app once
 * reached for it to post to another channel, and the message went out in the owner's name although
 * they had not wanted that. So the PreToolUse gate asks here before a connector call that writes.
 *
 * Facts first, words second:
 *  1. Whose turn it is. The server reads every turn of a chat and notes whether it proved the owner
 *     typed it (the same proof as `super room post`). In any other turn (somebody else's request, a
 *     server turn, a job's result) nothing goes, whatever was said before.
 *  2. Where it goes. A direct message to a person has no other way out (the agent's app cannot write
 *     there), so in the owner's turn it goes with no special wording. Everything else is a channel.
 *  3. A channel post goes in their name when they want that: said in any ordinary wording, or a plain
 *     yes after the agent said it goes from their account. It holds for that conversation; said for
 *     good ("hep", "always") it holds for the project. Their latest word wins, and a no closes both.
 *
 * The same marks say when the running turn, or the whole job, is SOMEBODY ELSE'S (izin-varsayilan):
 * then what spends, publishes or deletes waits for the owner too ({@link othersJobAt}, super/owner-step.ts).
 *
 * A child has only its own chat: it opens when the owner types there, never by its brief. A routine's
 * run has no turn of the owner's: its approved prompt is read instead ({@link SLACK_AS_OWNER_ENV}).
 *
 * Light: the PreToolUse gate loads this on every call. No network.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { foldTr } from '../model-facts.js';
import type { GrantedStep } from '../super/owner-step.js';

/** Set by the runner on a routine whose approved prompt asks for the owner's own name. */
export const SLACK_AS_OWNER_ENV = 'DREAMCONTEXT_SLACK_AS_OWNER';
/** `~/.dreamcontext/<this>/`: an owner store, no agent may write it (`member-file-guard.ts`). */
export const SLACK_AS_OWNER_DIR = 'slack-as-owner';
/** The owner's turn ends with the next turn; this only bounds one long turn (and a server that stopped). */
export const SLACK_AS_OWNER_MS = 2 * 60 * 60 * 1000;
const KEY_RE = /^[A-Za-z0-9_-]{6,80}$/;

// ─── What the words say ───────────────────────────────────────────────────────

// Three widths, on purpose: a wish is read narrowly (a plain request, about a Slack message), a no
// widely (any mention of the name or account), and a doubt takes an earlier wish back.

/** The owner's own name or account, as the owner says it in a wish. */
const MINE = new RegExp([
  String.raw`\b(?:benim|kendi) (?:slack )?(?:adima|adimla|adimdan|ismimle|ismimden|hesabimi|hesabimdan|hesabimla|agzimdan)\b|(?:^|\b(?:slack|kisisel|bunu|sunu|onu|mesaji?) |#\S+ |'[yn]?[ae] )(?:hesabimdan|hesabimla|ismimle)\b`,
  String.raw`(?<!\b(?:her|ilk|son|bir|bu) )\b(?:adimla|adima|benden) (?=gonder|yaz|at|yolla|paylas|ilet|gitsin)|\bben (?:yazmisim|gondermisim|atmisim) gibi\b`,
  String.raw`\b(?:as me|as myself|on my behalf|(?:in|under|with|use) my (?:own )?name|(?:from|with|using|use|through|via) my (?:own )?(?:slack account|slack|account))\b`,
].join('|'));
/** Any mention of it, for a no: "hesabımı kullanma", "don't touch my Slack account", "stop using my name". */
const MINE_ANY = new RegExp(`${MINE.source}|${[
  String.raw`\b(?:benim|kendi|slack) (?:slack )?(?:adim|ismim|hesabim|agzim)(?:[iae]|la|le|dan|den)?\b|\b(?:hesabim(?:i|dan|la)|ismimi|slack'?im(?:[ie]|den|le)|benim yerime)\b|\badimi(?= kullan)`,
  String.raw`\bmy slack\b|\b(?:us(?:e|ing)|touch(?:ing)?|leave|keep|stay out of|in|under|from|with) my (?:own )?(?:name|account)\b`,
].join('|')}`);
/** The same, as an agent says it to the owner: "senin hesabından", "from your account". */
const YOURS = /\b(?:senin|sizin) (?:kendi )?(?:slack )?(?:ad|ism|hesab)in(?:iz)?(?:a|la|le|dan|den)\b|\bin your (?:own )?name\b|\b(?:from|with|using) your (?:own )?(?:slack account|slack|account)\b/;
/** The agent's own name or app, as the owner says it to the agent, and as the agent says it. */
const THEIR_APP = /\bkendi (?:slack )?(?:(?:ad|ism|hesab)in|uygulaman)(?:iz)?(?:a|la|le|dan|den)\b|\bas yourself\b|\bin your own name\b|\b(?:from|with|as) (?:your own (?:account|app|bot)|your (?:app|bot)|the bot)\b/;
const MY_APP = /\buygulama|\bbot|\bapp\b|\bkendi (?:slack )?(?:ad|ism|hesab)im|\bas myself\b|\bmy (?:own )?(?:slack )?(?:name|account)\b/;

/**
 * A plain request to send, the only form a wish is read from: "yaz", "gönderir misin", "yazabilirsin",
 * "gitsin", "post it". A verb told, denied or put under a condition is none of these.
 */
const ASKS = new RegExp([
  String.raw`\b(?:gonder|yaz|yolla|paylas|ilet|duyur|cevapla|soyle|(?:cevap|haber|mesaj) ver|share et|at(?! (?:work|the|a)\b))(?:in|iver|sana|sene|[aeiu]?r m[iu]s[iu]n(?:iz)?|y?[ae]bilir(?:sin(?:iz)?| m[iu]s[iu]n(?:iz)?)|s[ae]n[ae]|m[ae]n[iu]? (?:istiyorum|lazim|gerek)|m[ae]y[ae] devam)?\b`,
  String.raw`\b(?:git|gonderil|yazil|atil|paylasil)s[iu]n(?:lar)?\b`,
  String.raw`\b(?:send|post|write|reply|share|schedule|publish|announce|message|dm|(?:should|must|will|can|to) go|goes?(?= (?:out )?(?:in|from|under|as)\b))\b`,
].join('|'));
/** Told or denied: "benim adıma yaz demiştim". No request, and no change to what holds. */
const TOLD = /\b(?:de(?:di|mis|me[dm]|yen)\w*|iste(?:di|mis)\w*|who|said|told|says?)\b/;
/** Limited or conditional: "yazacaksan önce sor", "only when I ask". A doubt. */
const LIMITED = /\b(?:\w+(?:[rz]|c[ae]k|iyor)s[ae](?:m|n|k|niz)?|\w+[dt][iu]g[iu]m(?:d[ae]| zaman)|yalniz\w*|sadece|ancak|only|if|when|until)\b/;
/** Sending waits for the owner's yes: a doubt too. Read over the whole message. */
const ON_APPROVAL = /\bonay(?!liyorum|ladim|li\b)|\bsor(?!ma|un)|\bbana (?:danis|goster)|\bben (?:de(?:meden|yince)|soyle)|\bizn|\bizin (?:al|iste)|\bapprov|\bi (?:say|ok|confirm|agree)\b|\bsay so\b|\bpermission|\b(?:ask|check with|show) me\b|\blet me (?:see|check|read)\b/;
/** A text or a service that is no Slack message: "benim ağzımdan bir taslak yaz", "write an email as me". */
const NOT_SLACK = /\b(?:taslak|blog|makale|mektup|yazisi|yorum|imza\w*|linkedin\w*|twitter\w*|tweet|e-?posta\w*|e-?mail\w*|stripe\w*|github\w*|notion\w*|whatsapp\w*|telegram\w*|an? draft|draft (?:an?|me)|article|essay|letter|comment|sign|log ?in)\b/;
/** The agent says that it sends: "göndereyim mi", "gider", "it will go". */
const SENDS = /\b(?:gonder|yaz(?!is)|yolla|paylas|ilet(?!is)|duyur|git(?:sin|me)|gid(?:er|ec)|at(?:ar|ayim|acag)|send|post|writ|reply|share|schedul|publish|go(?:es)?\b)/;
/** ...and asks for the yes in a question of its own: "Onaylıyor musun?", "OK?". */
const ASKS_YES = /\bonay|\b(?:olur|uygun|tamam) m[iu]\b|\bok(?:ay)?\b|\bapprove|\bconfirm/;
/** It takes something FROM the account, or the account is another service's: no wish to write. */
const READS_FROM = /\b(?:oku(?:yup)?|bul(?:up)?|bak(?:ip)?|cek(?:ip)?|ozetle(?:yip)?|al(?:ip)?|ac(?:ip)?|giris|gelen|gmail|google|mail|e-?posta|read|get|pull|fetch|find|summar\w+)\b/;
/** What may stand beside the name when it is the whole answer: "evet, benim adımla olsun". */
const FILLER = /\b(?:evet|tamam|olur|olsun|hep|her zaman|bu sefer|lutfen|kullan(?:abilirsin)?|slack(?:'?t[ea])?|yes|ok|always|this time|please)\b|[^\w]/g;
/**
 * A no. Read wide on purpose: a sentence that names the account and refuses, forbids or says "ask
 * first" is never a wish, whatever its verb. Turkish: a negated verb of sending anywhere (not its
 * "-mak", "-manı", "-mayı" noun, not its past), any negated verb at the end of the clause.
 */
const NO_TR = new RegExp([
  String.raw`\b(?:gonder|yaz(?!is)|at|yolla|paylas|ilet(?!is)|duyur|cevapla|konus|git|gid|kullan|yap|ol)\w*?m(?:[ae](?!k|n[iua]?\b|y[aeiu]\b|d[iu]|m[iu]s)|[iu]yor)`,
  String.raw`\w{2}m[ae](?:yin(?:iz)?|z\w*)?\W*$`,
  String.raw`m[ae]y[iu] (?:birak|kes|durdur|kapat)|m[ae]y[ae] son|m[ae]kt[ae]n vazgec|\b(?:gerek|izin\w*) yok\b|m[ae]k yok\b|m[ae] bile\b|\byasak|\bistem(?:iyor|em|ez|ed)|\bdeme(?:di|mis)`,
].join('|'));
const NO_EN = /\b(?:not|never|no|nobody|nothing|none|cannot|dont|cant|wont|stop|quit|avoid|refrain|hold off|leave\b.*\balone|(?:keep|stay)\b.*\bout of|forbid\w*|unless|instead of|rather than|ask me|check with me|before (?:you|post|send|writ|repl|shar)\w*|without(?! (?:asking|waiting)))\b|n't\b/;
/** Turkish puts these behind what they refuse: "benim adımla değil", never "onunla değil benim adımla". */
const NO_BEHIND = /^(?: ?\S+){0,3}? ?\b(?:degil|yerine)\b/;
/** Told as something that happened, and asked about. */
const PAST = /\b(?:git|gonder|gonderil|yaz|yazil|at|atil|yolla|paylas)(?:[td][iu](?:n|niz|m|k)?|m[iu]s(?:sin|siniz|ler)?|iyor(?:sun|lar)?)\b|\b(?:did|was|were|went|sent|posted|wrote)\b/;
const WHY = /\b(?:neden|niye|nicin|why)\b/;
/** A no may close softly: "benim adıma yazma, olur mu?". */
const SOFT = /[ ,]*(?:\b(?:olur mu|tamam mi|anlastik mi|lutfen|ok|okay|please))?\W*$/;
/** Words for somebody else: "Tell Fatih not to sign anything in my name". */
const TO_OTHERS = /^(?:please )?(?:tell|ask|remind|warn) (?!me\b)\S+ (?:not|never) to\b/;
const LASTING = /\b(?:hep|her zaman|daima|surekli|bundan (?:sonra|boyle)|artik|bir daha|asla|always|from now on|every time|never|any ?more|no longer)\b/;

/** `yes`: in the owner's name; `own`: under the agent's own; `no`: never in the owner's name. */
export type OwnNameWord = 'yes' | 'own' | 'no';
/** `ask`: a wish with a limit or a condition. It opens nothing and takes an earlier yes back. */
export interface OwnNameSaid { word: OwnNameWord | 'ask'; lasting: boolean }

const plain = (s: string): string => foldTr(s).replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
const sentencesOf = (text: string): string[] => text.split(/\n|(?<=[.!?;])\s+/).map(plain).filter(Boolean);
/** The owner's own lines: a quoted line or a pasted block is somebody's text, not their wish. */
const typedOnly = (text: string): string => text.replace(/<pasted_content\b[\s\S]*?(?:<\/pasted_content[^>]*>|$)/gi, '\n').replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/^\s*>.*$/gm, '');
const clausesOf = (sentence: string): string[] => sentence.split(/[,:;]| (?:ama|fakat|but|and|then|sonra|that|saying) /);
/** Does `s` refuse the account `name` names? "not" and "no" are Turkish words too (a note, a number). */
function refused(s: string, name: RegExp): boolean {
  const m = name.exec(s);
  if (!m) return NO_TR.test(s) || NO_EN.test(s);
  const rest = s.replace(name, ' ');
  return NO_TR.test(rest) || (/\b(?:my|me|myself|your)\b/.test(m[0]) && NO_EN.test(s.replace(/\b(?:don't|do not) (?:forget|wait|hesitate)\b/g, ' ')))
    || NO_BEHIND.test(s.slice(m.index + m[0].length));
}

/** One sentence of the owner's about their own name: a wish, a no, a doubt, `told` (a complaint, a story), or null. */
function wordIn(sentence: string): 'yes' | 'no' | 'ask' | 'told' | null {
  let out: 'yes' | 'ask' | 'told' | null = null;
  const whole = sentence.replace(SOFT, '');
  const alone = (t: string): boolean => t.replace(MINE, '').replace(FILLER, '') === '';
  for (const clause of clausesOf(whole)) {
    if (!MINE_ANY.test(clause)) continue;
    // Nothing but the name: it takes the sentence around it ("Fatih'e yaz, benim adımla").
    const s = alone(clause) ? whole : clause;
    if (WHY.test(s)) out ??= 'told';
    else if (refused(s, MINE_ANY)) { if (!TO_OTHERS.test(sentence)) return 'no'; }
    else if (LIMITED.test(s) || ON_APPROVAL.test(s)) out = 'ask';
    else if (PAST.test(s) || TOLD.test(s)) out ??= 'told';
    else if (out !== 'ask' && MINE.test(s) && !READS_FROM.test(s) && !NOT_SLACK.test(whole) && (ASKS.test(s) || alone(s))) out = 'yes';
  }
  return out;
}

/** What these words say about the owner's own name on Slack, or null when they say nothing. A no wins, then a doubt. */
export function ownNameSaid(text: string): OwnNameSaid | null {
  const all = sentencesOf(typedOnly(text)).map((s) => ({ s, word: wordIn(s) }));
  const as = (word: OwnNameSaid['word'], from: ReadonlyArray<{ s: string }>): OwnNameSaid | null => (from.length ? { word, lasting: from.some((r) => LASTING.test(r.s)) } : null);
  const yes = all.filter((r) => r.word === 'yes');
  return as('no', all.filter((r) => r.word === 'no'))
    ?? as('ask', all.filter((r) => r.word === 'ask' || (yes.length > 0 && (ON_APPROVAL.test(r.s) || /^(?:but )?only\b|^(?:ama )?(?:yalniz|sadece)\b/.test(r.s)))))
    ?? as('yes', yes)
    // "Neden benim adımla gitti? Bir daha olmasın."
    ?? (all.some((r) => r.word === 'told') ? as('no', all.filter(({ s }) => clausesOf(s).some((c) => !WHY.test(c) && !MINE_ANY.test(c) && refused(c, MINE_ANY)))) : null)
    ?? as('own', all.filter(({ s }) => clausesOf(s).some((c) => THEIR_APP.test(c) && ASKS.test(c) && !refused(c, THEIR_APP) && !PAST.test(c))));
}

/** Do these words ask for a message in the owner's own name or from their own account? */
export const asksOwnName = (text: string): boolean => ownNameSaid(text)?.word === 'yes';

/** A bare go-ahead ("evet, gönder") or a bare no: it answers what the agent said last. */
const GO_RE = /^(?:evet|tamam|olur|aynen|onayliyorum|ok|okay|yes|yep|sure|go|go ahead|send|send it|gonder|yolla|yaz|at|yap)(?:[\s,.!]+(?:evet|tamam|olur|gonder|gonderebilirsin|yazabilirsin|yolla|yaz|at|yap|gitsin|hemen|lutfen|send|send it|go|go ahead|please))*[\s.!]*$/;
const STOP_RE = /^(?:hayir|yok|olmaz|dur|vazgec|gonderme|yazma|atma|no|nope|don'?t|stop|cancel)\b/;

/** Did the agent's last words say that a message GOES from the owner's account, and only that? */
function saidFromYours(said: string): boolean {
  const all = sentencesOf(said);
  const at = all.findIndex((s) => YOURS.test(s) && SENDS.test(s) && !READS_FROM.test(s) && !refused(s, YOURS) && !PAST.test(s) && !LIMITED.test(s.replace(/\bistersen(?:iz)?\b|\bif you (?:want|like)\b/g, '')));
  // "Kendi adımla mı, senin hesabından mı?", and a later question about something else, leave a yes unclear.
  return at >= 0 && !all.some((s) => MY_APP.test(s)) && !all.slice(at + 1).some((s) => s.endsWith('?') && !SENDS.test(s) && !ASKS_YES.test(s));
}

// ─── The marks ────────────────────────────────────────────────────────────────

/** `turn`: when the owner's running turn began, 0 in any other turn; `word`: their last word, and when.
 *  `others`: this turn works on somebody else's request; `job`: the whole conversation is a job such a
 *  turn gave out, with the one step the owner approved for it. */
interface Mark { seen: number; turn: number; word?: OwnNameWord; at?: number; others?: true; job?: { granted?: GrantedStep } }

const fileOf = (key: string, home: string): string => join(home, '.dreamcontext', SLACK_AS_OWNER_DIR, `${key}.json`);
/** The project's lasting word; the dot keeps it apart from every conversation's key. */
const projectFile = (scope: string, home: string): string => fileOf(`p.${scope}`, home);

function readMark(file: string): Mark | null {
  try {
    if (!lstatSync(file).isFile()) return null;
    const v = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    const word = v.word === 'yes' || v.word === 'own' || v.word === 'no' ? v.word : undefined;
    const job = v.job && typeof v.job === 'object' ? v.job as { granted?: Partial<GrantedStep> } : null;
    const granted = typeof job?.granted?.step === 'string' ? { step: job.granted.step, exact: job.granted.exact !== false } : undefined;
    return {
      // One said in an old file's room has no date (`writeMark`): it counts before any dated one.
      seen: v.seen === undefined ? Infinity : num(v.seen), turn: num(v.turn), ...(word ? { word, at: num(v.at) } : {}),
      ...(v.others === true ? { others: true as const } : {}), ...(job ? { job: granted ? { granted } : {} } : {}),
    };
  } catch { return null; }
}
/** Whole or not at all: a mark that goes missing would lift a job's gate. False when it was not kept;
 *  an old turn mark never outlives a failed write (the connector stays stopped). */
function writeMark(file: string, mark: Mark, home: string): boolean {
  const next = `${file}.${randomBytes(6).toString('hex')}.new`;
  try {
    mkdirSync(join(home, '.dreamcontext', SLACK_AS_OWNER_DIR), { recursive: true, mode: 0o700 });
    writeFileSync(next, `${JSON.stringify(mark)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(next, file);
    return true;
  } catch {
    try { rmSync(next, { force: true }); } catch { /* nothing to take away */ }
    // Whose work it is must stand, and no turn of the owner's outlives this: said in the room the old
    // file has, which a full disk still allows. A plain mark goes, so the connector stays stopped.
    const held = readMark(file);
    const others = mark.others || held?.others;
    if (!others && !mark.job && !held?.job) { if (!mark.turn) try { rmSync(file, { force: true }); } catch { /* nothing to take away */ } return false; }
    try {
      const room = statSync(file).size;
      const text = JSON.stringify({ ...(others ? { others: true } : {}), ...(mark.job || held?.job ? { job: {} } : {}) });
      const fd = text.length <= room ? openSync(file, 'r+') : null;
      if (fd !== null) try { writeSync(fd, text.padEnd(room)); } finally { closeSync(fd); }
    } catch { /* no old file to say it in */ }
    return false;
  }
}
/** One conversation has several ids and gains more as it goes: the mark written last is the true one. */
const conversationMark = (keys: readonly string[], home: string): Mark | null => keys
  .filter((k) => KEY_RE.test(k)).map((k) => readMark(fileOf(k, home)))
  .reduce<Mark | null>((a, b) => (b && (!a || b.seen > a.seen) ? b : a), null);

export interface SlackTurn {
  /** What the server proved the owner typed, or null. */
  own: string | null;
  /** Is the running turn the owner's? Not when their words joined a turn on somebody else's request. */
  turn: boolean;
  /** The agent's last words to the owner, for a plain yes or no. */
  said?: string;
  /** The project (`scopeOfContextRoot`), for a lasting word. */
  project?: string | null;
  /** The turn works on somebody else's request, or on what came of one. */
  others?: boolean;
}

/** One turn of a conversation. Never throws: a mark that cannot be written leaves the connector stopped. */
export function noteSlackAsOwner(keys: readonly string[], t: SlackTurn, home: string = homedir(), now: number = Date.now()): void {
  const before = conversationMark(keys, home);
  let word: Pick<Mark, 'word' | 'at'> = before?.word ? { word: before.word, at: before.at } : {};
  let turn = t.turn;
  if (t.own !== null) {
    const said = ownNameSaid(t.own);
    const bare = plain(t.own);
    if (said) {
      // The agent's own name, or a doubt, takes a yes back; it never softens a no.
      const next: OwnNameWord = said.word === 'ask' ? 'own' : said.word;
      if (next !== 'own' || before?.word !== 'no') word = { word: next, at: now };
      const file = t.project ? projectFile(t.project, home) : null;
      const held = file ? readMark(file)?.word : undefined;
      if (file && !(next === 'own' && held === 'no')) {
        if (said.lasting && said.word !== 'ask') writeMark(file, { seen: now, turn: 0, word: next, at: now }, home);
        // A no or a doubt takes a lasting wish back in every conversation: dated, so an older wish of any chat loses to it.
        else if (held === 'yes' && (said.word === 'no' || said.word === 'ask')) writeMark(file, { seen: now, turn: 0, word: 'own', at: now }, home);
      }
    } else if (t.said && saidFromYours(t.said)) {
      if (GO_RE.test(bare)) word = { word: 'yes', at: now };
      // Not this message: what holds for the conversation is untouched.
      else if (STOP_RE.test(bare)) turn = false;
    }
  }
  const mark: Mark = { seen: now, turn: turn ? now : 0, ...word, ...(t.others ? { others: true as const } : {}), ...(before?.job ? { job: before.job } : {}) };
  for (const key of new Set(keys)) if (KEY_RE.test(key)) writeMark(fileOf(key, home), mark, home);
}

/** A child's conversation is a job somebody else asked for, with the step the owner approved for it. The
 *  server writes it when it starts the job or moves it on, and nothing takes it back: his own turn
 *  there opens that turn, an approved step that step. False: it could not be kept. */
export function noteOthersJob(key: string, job: { granted?: GrantedStep }, home: string = homedir(), now: number = Date.now()): boolean {
  if (!KEY_RE.test(key)) return false;
  const file = fileOf(key, home);
  return writeMark(file, { ...(readMark(file) ?? { turn: 0 }), seen: now, job }, home);
}

/** Is this child's conversation a job somebody else asked for, by its own mark? For a record that takes back
 *  a child it no longer held. */
export const isOthersJob = (key: string, home: string = homedir()): boolean => KEY_RE.test(key) && !!readMark(fileOf(key, home))?.job;

/** Did this conversation's last turn work on somebody else's request? As the mark kept it, also after
 *  a restart; undefined when there is none. */
export const lastTurnOthers = (keys: readonly string[], home: string = homedir()): boolean | undefined => {
  const c = conversationMark(keys, home);
  return c ? c.others === true : undefined;
};

/** Is this conversation working for somebody else now, and what did the owner approve for it? Null:
 *  it is not, or the owner typed the running turn. */
export function othersJobAt(keys: readonly string[], home: string = homedir(), now: number = Date.now()): { granted: GrantedStep | null } | null {
  const c = conversationMark(keys, home);
  if (!c || (!c.others && !c.job)) return null;
  if (c.turn > 0 && c.turn <= now + 60_000 && now - c.turn < SLACK_AS_OWNER_MS) return null;
  return { granted: c.job?.granted ?? null };
}

/** Why a message may not go from the owner's account: whose turn it is, their no, or a channel. */
export type SlackStop = 'turn' | 'no' | 'channel';

/** May this conversation write from the owner's account now? Null: yes. */
export function slackAsOwnerStop(
  keys: readonly string[], o: { direct: boolean; project?: string | null }, home: string = homedir(), now: number = Date.now(),
): SlackStop | null {
  const c = conversationMark(keys, home);
  if (!c || c.turn <= 0 || c.turn > now + 60_000 || now - c.turn >= SLACK_AS_OWNER_MS) return 'turn';
  const p = o.project ? readMark(projectFile(o.project, home)) : null;
  const [last, older] = (p?.at ?? 0) > (c.at ?? 0) ? [p?.word, c.word] : [c.word ?? p?.word, p?.word];
  const word = last === 'own' && older === 'no' ? 'no' : last;
  if (word === 'no') return 'no';
  return o.direct || word === 'yes' ? null : 'channel';
}

/** The owner's lasting no: it closes a routine too, whatever its prompt says. */
export const slackNeverAsOwner = (project: string, home: string = homedir()): boolean => readMark(projectFile(project, home))?.word === 'no';

// ─── The tool ─────────────────────────────────────────────────────────────────

const READS = new Set(['get', 'list', 'read', 'search', 'find', 'fetch', 'lookup', 'view', 'download', 'info', 'history']);
const WRITES = new Set([
  'send', 'post', 'schedule', 'publish', 'reply', 'broadcast', 'forward', 'share', 'create', 'update', 'edit', 'delete', 'remove',
  'add', 'upload', 'invite', 'kick', 'join', 'leave', 'open', 'archive', 'unarchive', 'rename', 'set', 'pin', 'unpin', 'react', 'write', 'complete',
]);
const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** The tool's own part: after the server in the double form, after the last "slack" in Gemini's. */
function toolWords(toolName: string): string[] {
  if (/^mcp__.+?__./i.test(toolName)) return wordsOf(toolName.replace(/^mcp__.+?__/i, ''));
  const all = wordsOf(toolName);
  return all.slice(all.lastIndexOf('slack') + 1);
}

/**
 * Is this an MCP tool that WRITES to Slack? By its name (`mcp__<server>__<tool>` in Claude and
 * Codex, `mcp_<server>_<tool>` in Gemini): a Slack server or tool whose first known verb writes
 * (`slack_send_message`, `chat_postMessage`). Reads, searches and a draft that is not sent are
 * free, and so is a name with no verb known here.
 */
export function slackWriteTool(toolName: string): boolean {
  if (!/^mcp_/i.test(toolName) || !/slack/i.test(toolName)) return false;
  const tool = toolWords(toolName);
  const verb = tool.find((w) => READS.has(w) || WRITES.has(w));
  if (!verb || READS.has(verb)) return false;
  // A draft waits in Slack until the owner sends it; sending or scheduling one (`send_draft`) is a send.
  if (tool.includes('draft') && (tool.includes('message') || !['send', 'post', 'schedule', 'publish'].includes(verb))) return false;
  return true;
}

/** A person (`U…`, `W…`) or the direct message with them (`D…`). A group message (`G…`, `C…`) is a channel. */
const PERSON_RE = /^[DUW][A-Z0-9]{7,}$/;

/**
 * Does this call send a message to ONE person? Every place the input names must be a person or a
 * direct message; opening one (`user_ids` with a single person and no channel) counts too. Anything
 * that cannot be told from the input, and every write that is not a message, is a channel.
 */
export function slackDirectMessage(toolName: string, input: unknown): boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const tool = toolWords(toolName);
  const verb = tool.find((w) => WRITES.has(w)) ?? '';
  const sends = ['send', 'post', 'schedule', 'reply', 'write'].includes(verb) || (verb === 'add' && tool.includes('message'));
  const opens = ['create', 'open'].includes(verb) && tool.some((w) => /^conversations?$|^dm$|^im$/.test(w));
  if (!sends && !opens) return false;
  const places = Object.entries(input as Record<string, unknown>)
    .filter(([k, v]) => /channel|conversation|user|recipient|target|room|^to$/i.test(k) && typeof v !== 'boolean' && v !== null && v !== undefined && v !== '')
    .flatMap(([, v]) => (Array.isArray(v) ? (v.length === 1 ? v : [null]) : [v]));
  return places.length > 0 && places.every((p) => typeof p === 'string' && PERSON_RE.test(p.trim()));
}

/** The refusal: why, what to do instead, and how the owner's account opens. */
export function slackAsOwnerRefusal(o: { tool: string; app: string; who: 'agent' | 'child' | 'routine'; why?: SlackStop }): string {
  const lead = `Not sent: \`${o.tool}\` writes from the owner's own Slack account, in the owner's name, and you have your own Slack app ("${o.app}").`;
  const post = '`dreamcontext super room post <#channel> "<text>"`';
  const ask = 'say in one line that it goes from their account, and a plain yes they type in this chat opens it (a pressed card does not)';
  const instead = o.who === 'child'
    ? `Put the finished text, the person or channel and any file in your report: the Super Agent that gave you this job sends it (a channel with ${post}).`
    : o.who === 'routine'
      ? `Your result goes to a channel through your own app: \`dreamcontext automations edit <routine> --post slack:<channel id>\` (the owner approves it once). A one-time post to another channel is ${post}, on the owner's own request in your chat, not from a run.`
      : `Write to a channel as yourself, when the owner asks for it: ${post} (\`--file <path>\` for a file). The answer to a channel request goes with \`dreamcontext super room say\`.`;
  const his = o.who === 'routine'
    ? o.why === 'no'
      ? 'The owner said that nothing goes in their name; only they can take that back, in their own chat.'
      : 'It goes in the owner\'s name only when this routine\'s approved prompt asks for that, in any wording.'
    : o.why === 'no'
      ? `The owner said no to messages in their name, and that holds until they say otherwise. If this one needs their account, ${ask}.`
      : o.why === 'channel'
        ? `A direct message to a person goes through with no question; this is a channel, or its input does not show a person's id (U…) or a direct message's (D…). If the owner wants a channel post in their own name, any wording of theirs is enough; if you are not sure, ${ask}.`
        : 'The running turn is not one the owner typed (somebody else\'s request, a job\'s result, a server turn), so their account stays closed. In a turn they type, a direct message to a person goes with no special wording, and a channel post when they want their own name.';
  return [lead, instead, his, 'Reading, searching and an unsent draft stay open.'].join(' ');
}
