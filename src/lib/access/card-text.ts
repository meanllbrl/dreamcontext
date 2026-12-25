/**
 * What the owner's access and draft cards say (slack-izin-profili D11, approved drawing A). Pure:
 * the Telegram HTML, the button rows and the choice behind each button, in the OWNER's language
 * (`ownerLangOf`); the person's own words are never translated. The Mac card reads the same record
 * and draws the same words in the app's language (dashboard `AccessCards`, `access.*`).
 */
import { escapeHtml, redactSecrets, showsAsWritten } from '../telegram/format.js';
import { ROOM_LINES, oneLine } from '../telegram/rooms.js';
import type { RoomLang } from '../telegram/room-lines.js';
import { domainNames, domainOf, type DomainId } from './domains.js';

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

/** The labels that name the card's domains, and a known person's plain no. */
const DOMAIN_LABELS: Readonly<Record<RoomLang, { alwaysDo: (d: string) => string; always: (d: string) => string; deny: (d: string) => string; denyPlain: string }>> = {
  tr: { alwaysDo: (d) => `Hep yap: ${d}`, always: (d) => `Hep cevap ver: ${d}`, deny: (d) => `Verme: ${d}`, denyPlain: 'Verme' },
  en: { alwaysDo: (d) => `Always do ${d}`, always: (d) => `Always answer ${d}`, deny: (d) => `Never ${d}`, denyPlain: 'Don\'t answer this' },
};

/**
 * A room request card's buttons, THE one set for a Slack channel and a Telegram group alike:
 * Onayla / Reddet, plus "Hep yap: <domain>" on a row of its own when the request names grantable
 * domains the person does not have yet (rule 2juqp6yltw). Its index stays after Onayla / Reddet,
 * so a press on an older two-button card still means what it showed.
 */
export function requestCardButtons(o: { domains?: readonly DomainId[]; lang: RoomLang }): { rows: string[][]; choices: AccessButtonChoice[] } {
  const domains = o.domains ?? [];
  const say = CHOICE_LABELS[o.lang];
  if (!domains.length) return { rows: [[say.approve, say.reject]], choices: ['approve', 'reject'] };
  return { rows: [[say.approve, say.reject], [alwaysDoLabel(domains, o.lang)]], choices: ['approve', 'reject', 'always'] };
}

/** "Hep yap: Veri ve analitik": a request card's standing yes for its domains. */
export function alwaysDoLabel(domains: readonly DomainId[], lang: RoomLang): string {
  return DOMAIN_LABELS[lang].alwaysDo(buttonDomains(domains, lang));
}

/** A card's domains on a button: the full name for one, short names for several ("Veri + Gelir"). */
function buttonDomains(domains: readonly DomainId[], lang: RoomLang): string {
  return domains.length === 1 ? domainOf(domains[0])[lang].name : domains.map((d) => domainOf(d)[lang].short).join(' + ');
}

/** "Cevap verme" for a new person; "Verme: <domain>" for a known one ("Verme" when it has none). */
function denyLabel(isNew: boolean, domains: readonly DomainId[], lang: RoomLang): string {
  if (isNew) return CHOICE_LABELS[lang].deny;
  return domains.length ? DOMAIN_LABELS[lang].deny(buttonDomains(domains, lang)) : DOMAIN_LABELS[lang].denyPlain;
}

/** "Hep cevap ver: Veri ve analitik" (plan izin-domain D7). */
function alwaysLabel(domains: readonly DomainId[], lang: RoomLang): string {
  return domains.length ? DOMAIN_LABELS[lang].always(buttonDomains(domains, lang)) : CHOICE_LABELS[lang].always;
}

/** A choice's Telegram label on an access card. */
export function accessChoiceLabel(c: AccessButtonChoice, o: { domains: readonly DomainId[]; isNew: boolean; lang: RoomLang }): string {
  if (c === 'deny') return denyLabel(o.isNew, o.domains, o.lang);
  if (c === 'always') return alwaysLabel(o.domains, o.lang);
  return CHOICE_LABELS[o.lang][c];
}

export interface AccessCardView {
  personLabel: string;
  roomTitle: string;
  carrier: string;
  isNew: boolean;
  firstInRoom: boolean;
  words: readonly string[];
  /** The domains the card grants or refuses (plan izin-domain D7): named from the catalog only. */
  domains: readonly DomainId[];
  /** The person's lines, shown on a card for a known person. */
  lines: readonly { kind: 'grant' | 'refusal'; text: string }[];
}

/** The most of a person's words a Telegram card quotes (Telegram's 4096 minus the frame). */
const QUOTE_MAX = 3000;

function quote(words: readonly string[]): string {
  const all = words.join('\n');
  return all.length > QUOTE_MAX ? `${all.slice(0, QUOTE_MAX)}…` : all;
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
    v.domains.length ? `${escapeHtml(say.accessDomain)}: ${escapeHtml(domainNames(v.domains, lang))}${lines}` : lines.trim(),
    ...(v.firstInRoom ? [`<i>${escapeHtml(say.accessPublic)}</i>`] : []),
  ].filter(Boolean).join('\n');
}

/** The access card's buttons and the choice behind each, in order. "Hep cevap ver: <domain>" has a
 *  row of its own (its label is long) and is offered only when the card has a domain to grant. */
export function accessCardButtons(o: { domains: readonly DomainId[]; isNew: boolean; lang: RoomLang }): { rows: string[][]; choices: AccessButtonChoice[] } {
  const label = (c: AccessButtonChoice) => accessChoiceLabel(c, o);
  const rows: AccessButtonChoice[][] = o.domains.length ? [['always'], ['once', 'typed'], ['deny']] : [['once', 'typed'], ['deny']];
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
  files?: readonly string[];
  voice?: { title: string; text: string } | null;
}

/** The draft card's Telegram HTML: the draft exactly as it would go, then why it was stopped. */
export function draftCardHtml(v: DraftCardView, lang: RoomLang): string {
  const body = [v.draft, ...(v.voice?.text ? [`🔊 ${v.voice.text}`] : []), ...(v.files ?? []).map((f) => `📎 ${f}`)].filter(Boolean).join('\n\n');
  return [
    `<b>${escapeHtml(ROOM_LINES[lang].draftHead(oneLine(v.personLabel), oneLine(v.roomTitle), v.carrier))}</b>`,
    `<blockquote>${escapeHtml(quote([body]))}</blockquote>`,
    escapeHtml(ROOM_LINES[lang].draftWhy(oneLine(v.personLabel), v.why || ROOM_LINES[lang].whyEmpty)),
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

export function draftCardButtons(whole: boolean, lang: RoomLang): { rows: string[][]; choices: AccessButtonChoice[] } {
  const say = CHOICE_LABELS[lang];
  return whole
    ? { rows: [[say.send, say.drop]], choices: ['send', 'drop'] }
    : { rows: [[say.drop]], choices: ['drop'] };
}
