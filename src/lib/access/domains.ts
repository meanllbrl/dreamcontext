/**
 * Permission DOMAINS (plan izin-domain D1-D3, D9, D10). Pure: the closed catalog, the lines the
 * judges read and THE in/out decision by domain.
 *
 * A person's permission is granted by domain, never by question or topic: the scope judge only
 * CLASSIFIES a message into catalog domains (or `other`), and whether the granted domains cover it
 * is decided here, in code ({@link gateVerdict}); the scope judge never reads a domain grant.
 *
 * - Sub-domains are separate: `data` does not include `data.revenue` or `data.spend`.
 * - `other` is never grantable; a message naming it keeps asking (fail closed). A named or
 *   identifiable person's personal data is in no domain (always `other`).
 */
import type { JudgeLine, ScopeResult, ScopeVerdict } from './judge.js';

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
export type MessageDomain = DomainId | 'other';

export const DOMAIN_IDS: readonly DomainId[] = DOMAINS.map((d) => d.id);
const ID_SET = new Set<string>(DOMAIN_IDS);

export function isDomainId(s: unknown): s is DomainId {
  return typeof s === 'string' && ID_SET.has(s);
}

export function domainOf(id: DomainId): DomainDef {
  return DOMAINS.find((d) => d.id === id)!;
}

export type DomainState = 'grant' | 'refusal';
export interface DomainEntry { state: DomainState; source: 'card' | 'typed' | 'page'; at: number }
export type DomainMap = Partial<Record<DomainId, DomainEntry>>;

/** What the gate reads of a person: their free-text lines and their domain states. */
export interface GatePerson { lines: readonly JudgeLine[]; domains?: DomainMap }

/**
 * Domain lines in the judges' words. `grants: true` renders grants AND refusals (egress, room
 * agent, approved-request text: D10); `grants: false` renders refusals only (the scope judge: D9,
 * a refusal can only narrow).
 */
export function domainLines(domains: DomainMap | undefined, o: { grants: boolean }): JudgeLine[] {
  const out: JudgeLine[] = [];
  for (const d of DOMAINS) {
    const e = domains?.[d.id];
    if (!e) continue;
    if (e.state === 'grant' && o.grants) out.push({ kind: 'grant', text: d.tr.line });
    if (e.state === 'refusal') out.push({ kind: 'refusal', text: `${d.tr.name} domainindeki bilgi verilmez.` });
  }
  return out;
}

/** A free-text line as a judge reads it: its kind and words, nothing else of the stored record. */
const asJudged = (lines: readonly JudgeLine[]): JudgeLine[] => lines.map((l) => ({ kind: l.kind, text: l.text }));

/** The scope judge's lines (D9): the free-text lines plus domain REFUSALS, never a domain grant. */
export function scopeLines(p: GatePerson | null): JudgeLine[] {
  if (!p) return [];
  return [...domainLines(p.domains, { grants: false }), ...asJudged(p.lines)];
}

/** The lines that check or shape an ANSWER (D10): domain grants and refusals, then free text. */
export function judgeLines(p: GatePerson | null): JudgeLine[] {
  if (!p) return [];
  return [...domainLines(p.domains, { grants: true }), ...asJudged(p.lines)];
}

/**
 * THE in/out decision (D9, SG3). `refused` when any domain the message names is refused or the
 * judge says refused; `inside` when the message names domains, none `other`, every one granted;
 * else the judge's verdict, whose `inside` counts only when the scope lines hold a grant line
 * (an `inside` with nothing to read can only be a model error or an injected instruction).
 * A failed judge (no domains) is never inside by domain.
 */
export function gateVerdict(judge: Pick<ScopeResult, 'verdict' | 'domains'>, person: GatePerson | null): ScopeVerdict {
  const msg = Array.isArray(judge.domains) ? judge.domains : [];
  const map = person?.domains ?? {};
  if (judge.verdict === 'refused') return 'refused';
  if (msg.some((d) => d !== 'other' && map[d]?.state === 'refusal')) return 'refused';
  if (coveredByGrants(msg, person)) return 'inside';
  if (judge.verdict === 'inside') return scopeLines(person).some((l) => l.kind === 'grant') ? 'inside' : 'outside';
  return 'outside';
}

/**
 * The owner's standing yes (rule 2juqp6yltw): the message names at least one domain, none
 * `other`, and every one is granted to this person. Covers an answer AND a request to do
 * something: a granted domain is never asked again, whatever the message wants done in it.
 */
export function coveredByGrants(msg: readonly MessageDomain[] | undefined, person: { domains?: DomainMap } | null): boolean {
  const map = person?.domains ?? {};
  const named: readonly MessageDomain[] = Array.isArray(msg) ? msg : [];
  return named.length > 0 && named.every((d) => d !== 'other' && map[d]?.state === 'grant');
}

/** The domains a card may offer to grant: named by the message, grantable, not yet granted (never `other`). */
export function missingDomains(msg: readonly MessageDomain[] | undefined, person: { domains?: DomainMap } | null): DomainId[] {
  const map = person?.domains ?? {};
  if (!Array.isArray(msg)) return [];
  const out: DomainId[] = [];
  for (const d of DOMAIN_IDS) if (msg.includes(d) && map[d]?.state !== 'grant' && map[d]?.state !== 'refusal') out.push(d);
  return out;
}

/** Domain names joined for a card: "Veri ve analitik + Gelir" (tr) or "Data & analytics + Revenue" (en). */
export function domainNames(ids: readonly DomainId[], lang: 'tr' | 'en'): string {
  return ids.map((id) => domainOf(id)[lang].name).join(' + ');
}
