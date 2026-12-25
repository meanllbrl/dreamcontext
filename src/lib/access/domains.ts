/**
 * Permission DOMAINS (plans izin-domain D1-D3, D9, D10 and izin-genis C1, C2). Pure: the closed
 * catalog, the lines the judges read and THE one decision over what a check found.
 *
 * A person's permission is granted by domain, never by question or topic: a judge only CLASSIFIES
 * what it reads (a message, an answer, a file) into catalog domains, `other`, `private` or
 * `secret`. Whether his grants cover that is decided here, in code, once for a question, a
 * request, an answer and a file alike ({@link covers}, {@link egressVerdict}); the scope judge
 * never reads a domain grant.
 *
 * - Sub-domains are separate: `data` does not include `data.revenue` or `data.spend`.
 * - `all` ("Everything about the work") covers every domain and `other`; a refusal wins over it.
 *   `files` ("Files that can't be checked") is its own grant, never part of `all`.
 * - Personal data (`private`) and keys (`secret`) are in no grant.
 */
import { createHash } from 'node:crypto';
import type { JudgeLine, ScopeVerdict } from './judge.js';

export interface DomainDef {
  id: string;
  parent?: string;
  en: { name: string; short: string; examples: string };
  tr: { name: string; short: string; examples: string; line: string };
}

const PERSONAL = 'Bir kişinin kişisel verisi (e-posta, telefon, adres, ödeme bilgisi, tek bir kullanıcının kaydı) hiçbir domaine dahil değildir.';

/** The catalog, in display order. Ids are stable (they are stored in profiles and cards). */
export const DOMAINS = [
  {
    id: 'data',
    en: { name: 'Data & analytics', short: 'Data', examples: 'Prices, funnel metrics, products, markets, user counts, tests, campaign results' },
    tr: {
      name: 'Veri ve analitik',
      short: 'Veri',
      examples: 'fiyatlar, funnel metrikleri, ürünler, pazarlar, kullanıcı sayıları, segmentler, kohortlar, eventler, testler, kampanya sonuçları',
      line: `Veri ve analitik domainindeki her bilgi verilebilir: her ürün, pazar, funnel, fiyat, metrik, kullanıcı sayısı, segment, test ve kampanya sonucu. Gelir ve harcama bu domaine dahil değildir, ayrıca verilmedikçe. ${PERSONAL}`,
    },
  },
  {
    id: 'data.revenue',
    parent: 'data',
    en: { name: 'Revenue', short: 'Revenue', examples: 'Earnings, sales, subscription income, LTV, ROAS' },
    tr: {
      name: 'Gelir',
      short: 'Gelir',
      examples: 'kazanç, satışlar, abonelik geliri, LTV, ROAS, ödemeler',
      line: `Gelir domainindeki her bilgi verilebilir: kazanç, satış, abonelik geliri, LTV, ROAS, ödemeler. ${PERSONAL}`,
    },
  },
  {
    id: 'data.spend',
    parent: 'data',
    en: { name: 'Spend', short: 'Spend', examples: 'Ad spend, budgets, costs, CPI and CPA' },
    tr: {
      name: 'Harcama',
      short: 'Harcama',
      examples: 'reklam harcaması, bütçeler, maliyetler, CPI, CPA, faturalar',
      line: `Harcama domainindeki her bilgi verilebilir: reklam harcaması, bütçe, maliyet, CPI, CPA, faturalar. ${PERSONAL}`,
    },
  },
  {
    id: 'work',
    en: { name: 'Work & status', short: 'Work', examples: 'Tasks, plans, progress, deadlines, releases' },
    tr: {
      name: 'İş ve durum',
      short: 'İş',
      examples: 'görevler, planlar, ilerleme, son tarihler, kimin ne yaptığı, sürümler',
      line: `İş ve durum domainindeki her bilgi verilebilir: görevler, planlar, ilerleme, son tarihler, kimin ne yaptığı, sürümler. ${PERSONAL}`,
    },
  },
  {
    id: 'product',
    en: { name: 'Product & docs', short: 'Product', examples: 'How the product works, features, decisions, docs, designs' },
    tr: {
      name: 'Ürün ve belgeler',
      short: 'Ürün',
      examples: 'ürünün nasıl çalıştığı, özellikler, kararlar, belgeler, tasarımlar, kod',
      line: `Ürün ve belgeler domainindeki her bilgi verilebilir: ürünün nasıl çalıştığı, özellikler, kararlar, belgeler, tasarımlar, kod. ${PERSONAL}`,
    },
  },
] as const satisfies readonly DomainDef[];

export type DomainId = (typeof DOMAINS)[number]['id'];
/** The two wide grants beside the catalog: everything about the work, and files nobody can look into. */
export type WideId = 'all' | 'files';
/** What a person can be granted (stored in profiles and cards). `all` has no refusal of its own. */
export type GrantId = DomainId | WideId;
/**
 * What a check may find in a message, an answer or a file. Beyond the catalog: `files` (a file whose
 * content could not be looked at: added in code, never by a judge), `other` (about the work, in no
 * domain), and the two nothing ever grants: `private` (a customer's or another person's personal
 * data) and `secret` (a password, key, token or login link).
 */
export type MessageDomain = DomainId | 'files' | 'other' | 'private' | 'secret';

export const DOMAIN_IDS: readonly DomainId[] = DOMAINS.map((d) => d.id);
const ID_SET = new Set<string>(DOMAIN_IDS);
/** What a judge may name. */
export const JUDGE_DOMAINS: readonly MessageDomain[] = [...DOMAIN_IDS, 'other', 'private', 'secret'];
const MESSAGE_SET = new Set<string>([...JUDGE_DOMAINS, 'files']);

export function isDomainId(s: unknown): s is DomainId {
  return typeof s === 'string' && ID_SET.has(s);
}

export function isGrantId(s: unknown): s is GrantId {
  return isDomainId(s) || s === 'all' || s === 'files';
}

export function isMessageDomain(s: unknown): s is MessageDomain {
  return typeof s === 'string' && MESSAGE_SET.has(s);
}

const WIDE: Readonly<Record<WideId, { en: string; tr: string }>> = {
  all: { en: 'Everything about the work', tr: 'İşle ilgili her şey' },
  files: { en: 'Files that can\'t be checked', tr: 'İçine bakılamayan dosyalar' },
};

export function domainOf(id: DomainId): DomainDef {
  return DOMAINS.find((d) => d.id === id)!;
}

export type DomainState = 'grant' | 'refusal';
export interface DomainEntry { state: DomainState; source: 'card' | 'typed' | 'page'; at: number }
export type DomainMap = Partial<Record<GrantId, DomainEntry>>;

/** A typed line as the checks read it: `id` and `at` only where it comes from the store. */
export type GateLine = JudgeLine & { id?: string; at?: number };

/** What the gate reads of a person: their status, free-text lines and domain states. */
export interface GatePerson { status?: 'asked' | 'allowed' | 'silent'; lines: readonly GateLine[]; domains?: DomainMap }

/**
 * Domain lines in the judges' words. `grants: true` renders grants AND refusals (egress, room
 * agent, approved-request text: D10); `grants: false` renders refusals only (the scope judge: D9,
 * a refusal can only narrow). `files` (the writer's text only) says whether a file nobody can look
 * into may go: a judge never decides that, code does.
 */
export function domainLines(domains: DomainMap | undefined, o: { grants: boolean; files?: boolean }): JudgeLine[] {
  const out: JudgeLine[] = [];
  const all = domains?.all?.state === 'grant';
  if (all && o.grants) out.push({ kind: 'grant', text: `İşle ilgili her bilgi verilebilir: veri, gelir, harcama, görevler, ürün, belgeler ve bunların dışında kalan iş konuları. ${PERSONAL} Şifre, anahtar ve giriş linki de dahil değildir.` });
  for (const d of DOMAINS) {
    const e = domains?.[d.id];
    if (!e) continue;
    if (e.state === 'grant' && o.grants && !all) out.push({ kind: 'grant', text: d.tr.line });
    if (e.state === 'refusal') out.push({ kind: 'refusal', text: `${d.tr.name} domainindeki bilgi verilmez.` });
  }
  const f = o.files ? domains?.files : undefined;
  if (f) out.push(f.state === 'grant' ? { kind: 'grant', text: 'İçine bakılamayan dosyalar (video, ses, tablo, arşiv) gönderilebilir.' } : { kind: 'refusal', text: 'İçine bakılamayan dosya (video, ses, tablo, arşiv) gönderilmez.' });
  return out;
}

/** A free-text line as a judge reads it: its kind and words, nothing else of the stored record. */
const asJudged = (lines: readonly JudgeLine[]): JudgeLine[] => lines.map((l) => ({ kind: l.kind, text: l.text }));

/** The scope judge's lines (D9): the free-text lines plus domain REFUSALS, never a domain grant. */
export function scopeLines(p: GatePerson | null): JudgeLine[] {
  if (!p) return [];
  return [...domainLines(p.domains, { grants: false }), ...asJudged(p.lines)];
}

/** The lines that check an ANSWER (D10): domain grants and refusals, then free text. */
export function judgeLines(p: GatePerson | null): JudgeLine[] {
  if (!p) return [];
  return [...domainLines(p.domains, { grants: true }), ...asJudged(p.lines)];
}

/** The same lines for the agent that WRITES the answer: it also hears about files nobody can check. */
export function writerLines(p: GatePerson | null): JudgeLine[] {
  if (!p) return [];
  return [...domainLines(p.domains, { grants: true, files: true }), ...asJudged(p.lines)];
}

// ── The check, and the one rule over it (plan izin-genis C1, C2) ──

/**
 * What a judge found, whole: never pass a bare list of domains around, it would lose that something
 * was refused or that the check failed. `of` is what it read ({@link checkOf}): a check counts only
 * for those words and the typed lines of that moment.
 */
export interface Check { named: MessageDomain[]; refused: boolean; failed: boolean; of: string }

/** A check that holds nothing up: read as "nobody looked". */
export const failedCheck = (): Check => ({ named: [], refused: false, failed: true, of: '' });

/** One hash of the words a check read and the person's typed lines at that time. */
export function checkOf(words: string, lines: readonly JudgeLine[]): string {
  return createHash('sha256').update(JSON.stringify(['dreamcontext-access-check-v1', words, asJudged(lines).map((l) => [l.kind, l.text])])).digest('hex');
}

/** THE reader of a stored check. Absent, out of shape or naming something unknown: failed. */
export function readCheck(v: unknown): Check {
  const c = v as Record<string, unknown> | null | undefined;
  if (!c || typeof c !== 'object' || !Array.isArray(c.named) || !(c.named as unknown[]).every(isMessageDomain)
    || typeof c.refused !== 'boolean' || c.failed !== false || typeof c.of !== 'string' || !/^[0-9a-f]{64}$/.test(c.of)) return failedCheck();
  return { named: [...new Set(c.named as MessageDomain[])], refused: c.refused, failed: false, of: c.of };
}

/** The domains a yes to ONE question carries to its answer: never personal data, a key or an unread file. */
export function onceOf(check: Check): MessageDomain[] {
  return check.failed ? [] : check.named.filter((d) => d === 'other' || isDomainId(d));
}

const stateOf = (person: { domains?: DomainMap }, id: MessageDomain | 'all'): DomainState | undefined => (isGrantId(id) ? person.domains?.[id]?.state : undefined);

/**
 * THE coverage rule: does what he granted cover everything the check named? Covers an answer, a
 * question AND a request to do something: what he granted is never asked again. A refusal, a failed
 * check, personal data and keys are never covered; `all` covers every domain and `other`, never
 * `files`. A check that names nothing is covered only for a person with `all`.
 */
export function covers(check: Check, person: GatePerson | null, once: readonly MessageDomain[] = []): boolean {
  if (!person || person.status !== 'allowed' || check.failed || check.refused) return false;
  const named = check.named;
  if (named.some((d) => d === 'private' || d === 'secret' || stateOf(person, d) === 'refusal')) return false;
  const all = stateOf(person, 'all') === 'grant';
  if (!named.length) return all;
  return named.every((d) => stateOf(person, d) === 'grant' || (d !== 'files' && (all || once.includes(d))));
}

/**
 * THE in/out decision for a message (D9, SG3): refused when he refused a domain it names or the
 * judge says so; inside when his grants cover it; else the judge's word, whose `inside` counts only
 * when there is a typed grant line to read (an `inside` with nothing to read can only be a model
 * error or an injected instruction). A failed check is never inside.
 */
export function gateVerdict(verdict: ScopeVerdict, check: Check, person: GatePerson | null): ScopeVerdict {
  if (check.refused || verdict === 'refused' || (person && check.named.some((d) => stateOf(person, d) === 'refusal'))) return 'refused';
  if (check.failed) return 'outside';
  if (covers(check, person)) return 'inside';
  if (verdict === 'inside') return scopeLines(person).some((l) => l.kind === 'grant') ? 'inside' : 'outside';
  return 'outside';
}

/** Does what a check found touch something he said never to share, in his words or by domain? */
export function saidNever(check: Check, person: GatePerson | null): boolean {
  return check.refused || (!!person && check.named.some((d) => stateOf(person, d) === 'refusal'));
}

/** The domains that are grants of their own inside another one (Revenue and Spend). */
const SUB_DOMAINS: readonly MessageDomain[] = DOMAINS.flatMap((d) => ('parent' in d ? [d.id] : []));

/**
 * THE decision for an answer about to go to a person (C2), in this order. The judge's `pass` never
 * outranks the first stops: a failed check, a refusal, a key, a file nobody could look into, or
 * personal data he has not written a line about. Nor does it carry revenue or spend the person was
 * not given, unless the judge had his own words to read (`words`: a line he typed, or the question
 * he let through): with nothing to read, such a `pass` can only be a model error or an injected
 * instruction, as an `inside` is in {@link gateVerdict}.
 */
export function egressVerdict(check: Check, pass: boolean, person: GatePerson | null, once: readonly MessageDomain[] = [], words = person?.lines.some((l) => l.kind === 'grant') ?? false): 'send' | 'card' {
  if (!person || person.status !== 'allowed' || check.failed) return 'card';
  if (saidNever(check, person)) return 'card';
  if (check.named.includes('secret')) return 'card';
  if (check.named.includes('files') && stateOf(person, 'files') !== 'grant') return 'card';
  if (check.named.includes('private') && !(pass && person.lines.some((l) => l.kind === 'grant'))) return 'card';
  if (covers(check, person, once)) return 'send';
  const money = check.named.filter((d) => SUB_DOMAINS.includes(d));
  return pass && (words || !money.length || covers({ ...check, named: money }, person, once)) ? 'send' : 'card';
}

/**
 * The lasting choices a card may offer (D3). `grants`: the SMALLEST yes that really stops the next
 * one: the named domains he lacks, or the wide choice when something fits no domain (`wide` false
 * for a new person or one of another workspace: one tap must not open everything to a stranger);
 * none when a yes could not stop it. `refuses`: the named real domains the person neither has nor
 * is refused, so a Never can not take back a yes.
 */
export function lastingGrant(check: Check, person: GatePerson | null, o: { wide: boolean }): { grants: GrantId[]; refuses: DomainId[] } {
  const p = person ?? { lines: [] };
  const all = stateOf(p, 'all') === 'grant';
  const lacks = DOMAIN_IDS.filter((d) => check.named.includes(d) && stateOf(p, d) !== 'grant' && !all);
  const refuses = lacks.filter((d) => stateOf(p, d) !== 'refusal');
  const never = check.failed || check.refused || check.named.some((d) => d === 'private' || d === 'secret' || stateOf(p, d) === 'refusal');
  if (never) return { grants: [], refuses };
  const files: GrantId[] = check.named.includes('files') && stateOf(p, 'files') !== 'grant' ? ['files'] : [];
  if (check.named.includes('other') && !all) return { grants: o.wide ? ['all', ...files] : [], refuses };
  return { grants: [...lacks, ...files], refuses };
}

// ── His yes, and what it rests on (C5) ──

/** `press`: he pressed a card that showed these very words. `line`: a line he typed covers it.
 *  `grant`: his domain grants cover it. */
export interface Yes { basis: 'press' | 'line' | 'grant'; at: number; /** `line`: the ids of the typed grant lines it read. */ lines?: string[]; /** `press` on the request's own card, which showed these words to him whole. */ card?: true }

export function readYes(v: unknown): Yes | undefined {
  const y = v as Record<string, unknown> | null | undefined;
  if (!y || typeof y !== 'object' || (y.basis !== 'press' && y.basis !== 'line' && y.basis !== 'grant') || typeof y.at !== 'number') return undefined;
  const lines = Array.isArray(y.lines) && (y.lines as unknown[]).every((l) => typeof l === 'string') ? y.lines as string[] : undefined;
  if (y.basis === 'line' && !lines?.length) return undefined;
  return { basis: y.basis, at: y.at, ...(lines ? { lines } : {}), ...(y.card === true ? { card: true as const } : {}) };
}

/**
 * THE test of a yes given earlier, asked again right before anything goes by it. `since`: when the
 * person's record began (null: no record any more); a record made after the yes is somebody he
 * deleted and who wrote again.
 */
export function yesStands(req: { yes?: Yes; check?: Check; words: string }, person: GatePerson & { since: number | null }): boolean {
  const yes = req.yes;
  if (!yes || person.since === null || person.since > yes.at || person.status === 'silent') return false;
  // A press stands for exactly the words its card showed, whatever they name.
  if (yes.basis === 'press') return true;
  const check = req.check ?? failedCheck();
  if (person.status !== 'allowed' || check.failed || check.refused || check.named.some((d) => stateOf(person, d) === 'refusal')) return false;
  if (yes.basis === 'line') {
    return (yes.lines ?? []).every((id) => person.lines.some((l) => l.id === id && l.kind === 'grant'))
      && !person.lines.some((l) => l.kind === 'refusal' && (l.at ?? Infinity) > yes.at);
  }
  return covers(check, person) && check.of === checkOf(req.words, person.lines);
}

// ── Names ──

/** One grant's full name ("Revenue", "Everything about the work"). */
export function grantName(id: GrantId, lang: 'tr' | 'en'): string {
  return isDomainId(id) ? domainOf(id)[lang].name : WIDE[id][lang];
}

/** Its short name, where several share a button. */
export function grantShort(id: GrantId, lang: 'tr' | 'en'): string {
  return isDomainId(id) ? domainOf(id)[lang].short : WIDE[id][lang];
}

/** Names joined for a card: "Veri ve analitik + Gelir" (tr) or "Data & analytics + Revenue" (en). */
export function domainNames(ids: readonly GrantId[], lang: 'tr' | 'en'): string {
  return ids.map((id) => grantName(id, lang)).join(' + ');
}

/** What an answer named that he has not granted, or refused: what its card is about. */
export function openGrants(check: Check, person: GatePerson | null): GrantId[] {
  const p = person ?? { lines: [] };
  const all = stateOf(p, 'all') === 'grant';
  const ids: GrantId[] = DOMAIN_IDS.filter((d) => check.named.includes(d) && (stateOf(p, d) === 'refusal' || (!all && stateOf(p, d) !== 'grant')));
  if (check.named.includes('other') && !all) ids.push('all');
  if (check.named.includes('files') && stateOf(p, 'files') !== 'grant') ids.push('files');
  return ids;
}

/** The same by name, for the card's own line: "Gelir + Harcama". */
export function openNames(check: Check, person: GatePerson | null, lang: 'tr' | 'en'): string {
  return openGrants(check, person).map((id) => grantShort(id, lang)).join(' + ');
}
