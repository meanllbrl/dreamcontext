/**
 * What the owner's access and draft cards say (slack-izin-profili D11, approved drawing A). Pure:
 * the Telegram HTML, the button rows and the choice behind each button, in the OWNER's language
 * (`ownerLangOf`); the person's own words are never translated. The Mac card reads the same record
 * and draws the same words in the app's language (dashboard `AccessCards`, `access.*`).
 */
import { escapeHtml, redactSecrets, showsAsWritten } from '../telegram/format.js';
import { ROOM_LINES, oneLine } from '../telegram/rooms.js';
import type { RoomLang } from '../telegram/room-lines.js';
import { domainNames, grantName, grantShort, openGrants, type Check, type DomainId, type GatePerson, type GrantId } from './domains.js';

export type AccessButtonChoice = 'always' | 'once' | 'typed' | 'deny' | 'send' | 'drop' | 'cancel' | 'approve' | 'reject';

/** The labels a card's buttons show, by choice (the Mac shows the same words). */
export const CHOICE_LABELS: Readonly<Record<RoomLang, Readonly<Record<AccessButtonChoice, string>>>> = {
  tr: {
    always: 'Hep cevap ver',
    once: 'Yalnız bu soruya',
    typed: 'Kendim yazayım',
    deny: 'Cevap verme',
    send: 'Gönder',
    drop: 'Gönderme',
    cancel: 'Vazgeç',
    approve: 'Onayla',
    reject: 'Reddet',
  },
  en: {
    always: 'Always answer',
    once: 'Just this question',
    typed: 'I\'ll write it',
    deny: 'Don\'t answer',
    send: 'Send',
    drop: 'Don\'t send',
    cancel: 'Cancel',
    approve: 'Approve',
    reject: 'Decline',
  },
};

/** The labels that name what a lasting choice saves, and a known person's plain no. */
interface GrantLabels {
  alwaysDo: (d: string) => string; always: (d: string) => string; deny: (d: string) => string; denyPlain: string;
  /** A draft card: send this one and always share, only share from now on (the card could not show
   *  the draft whole, so it promises no send), never share. */
  sendAlways: (d: string) => string; share: (d: string) => string; never: (d: string) => string;
}
const GRANT_LABELS: Readonly<Record<RoomLang, GrantLabels>> = {
  tr: {
    alwaysDo: (d) => `Hep yap: ${d}`, always: (d) => `Hep cevap ver: ${d}`, deny: (d) => `Verme: ${d}`, denyPlain: 'Verme',
    sendAlways: (d) => `Gönder ve hep ver: ${d}`, share: (d) => `Hep ver: ${d}`, never: (d) => `Hiç verme: ${d}`,
  },
  en: {
    alwaysDo: (d) => `Always do ${d}`, always: (d) => `Always answer ${d}`, deny: (d) => `Never ${d}`, denyPlain: 'Don\'t answer this',
    sendAlways: (d) => `Send, and always share ${d}`, share: (d) => `Always share ${d}`, never: (d) => `Never share ${d}`,
  },
};

/**
 * A room request card's buttons, THE one set for a Slack channel and a Telegram group alike:
 * Onayla / Reddet, plus "Hep yap: <domain>" on a row of its own when a lasting yes would really stop
 * the next card (rule 2juqp6yltw, `lastingGrant`). Its index stays after Onayla / Reddet, so a press
 * on an older two-button card still means what it showed.
 */
export function requestCardButtons(o: { grants?: readonly GrantId[]; lang: RoomLang }): { rows: string[][]; choices: AccessButtonChoice[] } {
  const grants = o.grants ?? [];
  const say = CHOICE_LABELS[o.lang];
  if (!grants.length) return { rows: [[say.approve, say.reject]], choices: ['approve', 'reject'] };
  return { rows: [[say.approve, say.reject], [alwaysDoLabel(grants, o.lang)]], choices: ['approve', 'reject', 'always'] };
}

/** "Hep yap: Veri ve analitik": a request card's standing yes. */
export function alwaysDoLabel(grants: readonly GrantId[], lang: RoomLang): string {
  return GRANT_LABELS[lang].alwaysDo(buttonNames(grants, lang));
}

/** What a button names: the full name for one, short names for several ("Veri + Gelir"). */
function buttonNames(ids: readonly GrantId[], lang: RoomLang): string {
  return ids.length === 1 ? grantName(ids[0], lang) : ids.map((d) => grantShort(d, lang)).join(' + ');
}

/** "Cevap verme" for a new person; "Verme: <domain>" for a known one ("Verme" when nothing it names
 *  can be refused for good). */
function denyLabel(isNew: boolean, refuses: readonly DomainId[], lang: RoomLang): string {
  if (isNew) return CHOICE_LABELS[lang].deny;
  return refuses.length ? GRANT_LABELS[lang].deny(buttonNames(refuses, lang)) : GRANT_LABELS[lang].denyPlain;
}

/** "Hep cevap ver: Veri ve analitik" (plan izin-domain D7). */
function alwaysLabel(grants: readonly GrantId[], lang: RoomLang): string {
  return grants.length ? GRANT_LABELS[lang].always(buttonNames(grants, lang)) : CHOICE_LABELS[lang].always;
}

/** What the yes of a card that opens its job says (izin-varsayilan C9, the drawing). `yes`: Approve and
 *  "Just this job"; `rest`: Send in a job that went with no card; `adds`: Send of an answer that names
 *  something the running job does not open yet. `names`: what still asks, or what is added. */
export interface JobSay { kind: 'yes' | 'rest' | 'adds'; names: readonly DomainId[] }

/** Names inside a sentence: "revenue, spend and work" / "gelir, harcama ve iş". */
function inSentence(ids: readonly DomainId[], lang: RoomLang): string {
  const names = ids.map((d) => grantShort(d, lang).toLocaleLowerCase(lang));
  const and = lang === 'tr' ? ' ve ' : ' and ';
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')}${and}${names[names.length - 1]}`;
}

export function jobSentence(s: JobSay, person: string, lang: RoomLang): string {
  const who = oneLine(person).split(' ')[0] || oneLine(person);
  const names = inSentence(s.names, lang);
  if (lang === 'tr') {
    if (s.kind === 'adds') return `Tam bu yazı gider. Bu işin sonraki cevaplarında ${names} da olabilir.`;
    const still = names ? `; ${names} yine sorulur` : '';
    return s.kind === 'yes' ? `Ajan yapar. ${who} bu iş için konuşmaya ne eklerse sana sormadan sürer${still}.` : `Tam bu yazı gider. İşin kalanı sana sormadan sürer${still}.`;
  }
  if (s.kind === 'adds') return `Sends exactly this text. Later answers in this job may include ${names}.`;
  const still = names ? `; ${names} still ${s.names.length > 1 ? 'ask' : 'asks'}` : '';
  return s.kind === 'yes' ? `The agent does it. What ${who} adds about this job in the thread goes on without asking you${still}.` : `Sends exactly this text. The rest of this job goes on without asking you${still}.`;
}

/** "Just this job": a first-time card about a job, whose yes covers the whole of it. */
const ONCE_JOB: Readonly<Record<RoomLang, string>> = { tr: 'Yalnız bu iş', en: 'Just this job' };

/** The two lists behind a card's lasting choices (`lastingGrant`). */
export interface CardLists { grants: readonly GrantId[]; refuses: readonly DomainId[] }

/** A choice's Telegram label on an access card. */
export function accessChoiceLabel(c: AccessButtonChoice, o: CardLists & { isNew: boolean; lang: RoomLang; job?: boolean }): string {
  if (c === 'once' && o.job) return ONCE_JOB[o.lang];
  if (c === 'deny') return denyLabel(o.isNew, o.refuses, o.lang);
  if (c === 'always') return alwaysLabel(o.grants, o.lang);
  return CHOICE_LABELS[o.lang][c];
}

/** A choice's label on a draft card. `whole`: the card shows the draft whole, so "always" sends it. */
export function draftChoiceLabel(c: AccessButtonChoice, o: CardLists & { whole: boolean; lang: RoomLang }): string {
  const say = GRANT_LABELS[o.lang];
  if (c === 'always') return (o.whole ? say.sendAlways : say.share)(buttonNames(o.grants, o.lang));
  if (c === 'deny') return say.never(buttonNames(o.refuses, o.lang));
  return CHOICE_LABELS[o.lang][c];
}

export interface AccessCardView {
  personLabel: string;
  roomTitle: string;
  carrier: string;
  isNew: boolean;
  firstInRoom: boolean;
  words: readonly string[];
  /** What the card can grant or refuse for good (plan izin-domain D7): named from the catalog only. */
  names: readonly GrantId[];
  /** The person's lines, shown on a card for a known person. */
  lines: readonly { kind: 'grant' | 'refusal'; text: string }[];
  /** A card about a job: what its yes says. The phone's buttons are bare, so it stands in the text. */
  job?: JobSay;
}

/** The yes of a phone copy in words: the button's label, then what it does. */
export function jobLineHtml(label: string, s: JobSay, person: string, lang: RoomLang): string {
  return `<i>${escapeHtml(`${label}: ${jobSentence(s, person, lang)}`)}</i>`;
}

/** The most of a person's words a Telegram card quotes (Telegram's 4096 minus the frame). */
const QUOTE_MAX = 3000;

function quote(words: readonly string[]): string {
  const all = words.join('\n');
  return all.length > QUOTE_MAX ? `${all.slice(0, QUOTE_MAX)}…` : all;
}

/** Consent matches display: did a phone card show this message whole and exactly as written? A press
 *  on one that did not is his yes to an answer, never to words he could not read. */
export function accessShowsWhole(words: string): boolean {
  return words.length <= QUOTE_MAX && showsAsWritten(words);
}

/** What a card is about, on the phone and on the Mac alike: a draft by what stopped it (never by what
 *  its buttons can save), a question or a request by the domains it can grant or refuse. */
export function cardAboutIds(card: CardLists & { card: 'access' | 'draft' | 'request'; check: Check }, person: GatePerson | null): GrantId[] {
  if (card.card === 'draft') return openGrants(card.check, person);
  return [...new Set<GrantId>([...card.grants.filter((g) => g !== 'all'), ...card.refuses])];
}

/** The access card's Telegram HTML. */
export function accessCardHtml(v: AccessCardView, lang: RoomLang): string {
  const say = ROOM_LINES[lang];
  const head = `${oneLine(v.personLabel)} · ${oneLine(v.roomTitle)} (${v.carrier})${v.isNew ? ` · ${say.accessNew}` : ''}`;
  const lines = v.lines.length && !v.isNew
    ? `\n${escapeHtml(say.accessLines(oneLine(v.personLabel)))}: ${v.lines.map((l) => (l.kind === 'grant' ? `«${escapeHtml(l.text)}»` : `<s>${escapeHtml(l.text)}</s>`)).join(' · ')}`
    : '';
  return [
    `<b>${escapeHtml(head)}</b>`,
    `<blockquote>${escapeHtml(quote(v.words))}</blockquote>`,
    v.names.length ? `${escapeHtml(say.accessDomain)}: ${escapeHtml(domainNames(v.names, lang))}${lines}` : lines.trim(),
    ...(v.job ? [jobLineHtml(ONCE_JOB[lang], v.job, v.personLabel, lang)] : []),
    ...(v.firstInRoom ? [`<i>${escapeHtml(say.accessPublic)}</i>`] : []),
  ].filter(Boolean).join('\n');
}

/** The access card's buttons and the choice behind each, in order. "Hep cevap ver: <domain>" has a
 *  row of its own (its label is long) and is offered only when the card has something to grant. */
export function accessCardButtons(o: CardLists & { isNew: boolean; lang: RoomLang; job?: boolean }): { rows: string[][]; choices: AccessButtonChoice[] } {
  const label = (c: AccessButtonChoice) => accessChoiceLabel(c, o);
  const rows: AccessButtonChoice[][] = o.grants.length ? [['always'], ['once', 'typed'], ['deny']] : [['once', 'typed'], ['deny']];
  return { rows: rows.map((r) => r.map(label)), choices: rows.flat() };
}

/** "Kendim yazayım" waiting: the prompt and its one button. */
export function typedPromptHtml(personLabel: string, lang: RoomLang): { html: string; rows: string[][]; choices: AccessButtonChoice[] } {
  return { html: escapeHtml(ROOM_LINES[lang].accessTyped(oneLine(personLabel))), rows: [[CHOICE_LABELS[lang].cancel]], choices: ['cancel'] };
}

export interface DraftCardView {
  personLabel: string;
  roomTitle: string;
  carrier: string;
  draft: string;
  why: string;
  /** What the draft holds that is not open for the person ("Gelir + Harcama"), when it has a name. */
  open?: string;
  files?: readonly string[];
  voice?: { title: string; text: string } | null;
  /** A draft inside a running job: what Send opens for the rest of it. */
  job?: JobSay;
}

/** The draft card's Telegram HTML: the draft exactly as it would go, then why it was stopped. */
export function draftCardHtml(v: DraftCardView, lang: RoomLang): string {
  const body = [v.draft, ...(v.voice?.text ? [`🔊 ${v.voice.text}`] : []), ...(v.files ?? []).map((f) => `📎 ${f}`)].filter(Boolean).join('\n\n');
  return [
    `<b>${escapeHtml(ROOM_LINES[lang].draftHead(oneLine(v.personLabel), oneLine(v.roomTitle), v.carrier))}</b>`,
    `<blockquote>${escapeHtml(quote([body]))}</blockquote>`,
    ...(v.open ? [`${escapeHtml(ROOM_LINES[lang].draftOpen(oneLine(v.personLabel)))}: <b>${escapeHtml(v.open)}</b>`] : []),
    // Its name says it all, unless it sits in a file (or nothing it names can be granted).
    ...(v.open && !(v.files?.length && v.why) ? [] : [escapeHtml(v.open ? v.why : ROOM_LINES[lang].draftWhy(oneLine(v.personLabel), v.why || ROOM_LINES[lang].whyEmpty))]),
    ...(v.job ? [jobLineHtml(CHOICE_LABELS[lang].send, v.job, v.personLabel, lang)] : []),
  ].join('\n');
}

/** Consent matches display (the `consentable` rule): Gönder is offered on Telegram only when the
 *  card shows the draft whole and exactly as written; otherwise only Gönderme, and the Mac card
 *  (which shows it whole) can send it. */
export function draftShowsWhole(v: DraftCardView, lang: RoomLang): boolean {
  const body = [v.draft, ...(v.voice?.text ? [`🔊 ${v.voice.text}`] : []), ...(v.files ?? []).map((f) => `📎 ${f}`)].filter(Boolean).join('\n\n');
  if (body.length > QUOTE_MAX) return false;
  const html = draftCardHtml(v, lang);
  return redactSecrets(html) === html && showsAsWritten(body);
}

/**
 * The draft card's buttons (izin-genis C3, the drawing): Send and Don't send, then the lasting yes and
 * the lasting no on rows of their own, each only when it has something to save. Their index stays
 * after the first two, so a press on an older card still means what it showed.
 */
export function draftCardButtons(o: CardLists & { whole: boolean; lang: RoomLang }): { rows: string[][]; choices: AccessButtonChoice[] } {
  const rows: AccessButtonChoice[][] = [o.whole ? ['send', 'drop'] : ['drop'], ...(o.grants.length ? [['always' as const]] : []), ...(o.refuses.length ? [['deny' as const]] : [])];
  return { rows: rows.map((r) => r.map((x) => draftChoiceLabel(x, o))), choices: rows.flat() };
}

/** The same choices in the order the Mac card draws them (the approved drawing): the two that send,
 *  then the two that do not. Nothing there is pressed by index. */
export function macDraftChoices(choices: readonly AccessButtonChoice[]): AccessButtonChoice[] {
  return (['send', 'always', 'drop', 'deny'] as const).filter((x) => choices.includes(x));
}
