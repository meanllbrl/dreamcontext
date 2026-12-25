/**
 * Permission by DOMAIN (plan izin-domain D1-D10, criteria 1, 2, 8): the code gate decides whether
 * granted domains cover a message, the scope judge never reads a domain grant, the egress judge
 * does, and the Telegram card names what it grants. Fictional people only.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DOMAINS, DOMAIN_IDS, coveredByGrants, gateVerdict, isDomainId, judgeLines, missingDomains, scopeLines, type DomainId, type DomainMap, type GatePerson, type MessageDomain,
} from '../../src/lib/access/domains.js';
import { egressSystem, linesBlock, type ScopeVerdict } from '../../src/lib/access/judge.js';
import {
  CHOICE_LABELS, accessCardButtons, accessCardHtml, accessChoiceLabel, alwaysDoLabel, draftCardButtons, draftCardHtml, requestCardButtons, typedPromptHtml,
} from '../../src/lib/access/card-text.js';

const at = 1;
const grant = (...ids: (keyof DomainMap)[]): DomainMap => Object.fromEntries(ids.map((id) => [id, { state: 'grant', source: 'card', at }]));
const person = (domains: DomainMap = {}, lines: GatePerson['lines'] = []): GatePerson => ({ lines, domains });
const gate = (verdict: ScopeVerdict, domains: MessageDomain[], p: GatePerson | null) => gateVerdict({ verdict, domains }, p);

describe('the catalog (D1)', () => {
  it('is closed and ordered; Revenue and Spend sit under Data', () => {
    expect(DOMAIN_IDS).toEqual(['data', 'data.revenue', 'data.spend', 'work', 'product']);
    expect(DOMAINS.filter((d) => 'parent' in d).map((d) => [d.id, d.parent])).toEqual([['data.revenue', 'data'], ['data.spend', 'data']]);
    expect(isDomainId('data')).toBe(true);
    for (const bad of ['other', 'Data', 'data.', 'finance', '', null, 7]) expect(isDomainId(bad)).toBe(false);
  });
});

describe('gateVerdict (D9, criterion 1)', () => {
  const data = person(grant('data'));
  it('a Data question for a Data grant is inside, even when the judge says outside («3075 he fiyatı nedir»)', () => {
    expect(gate('outside', ['data'], data)).toBe('inside');
  });
  it('a sub-domain is not in its parent: Data + Revenue with only Data falls to the judge', () => {
    expect(gate('outside', ['data', 'data.revenue'], data)).toBe('outside');
  });
  it('`other` keeps a message asking; an e-mail list question is never inside by domain', () => {
    expect(gate('outside', ['data', 'other'], data)).toBe('outside');
    expect(gate('inside', ['data', 'other'], data)).toBe('outside');
  });
  it('a refused domain refuses, whatever the judge says; the judge\'s refused stands', () => {
    const p = person({ ...grant('data'), 'data.revenue': { state: 'refusal', source: 'card', at } });
    expect(gate('inside', ['data.revenue'], p)).toBe('refused');
    expect(gate('inside', ['data', 'data.revenue'], p)).toBe('refused');
    expect(gate('refused', ['data'], data)).toBe('refused');
  });
  it('no domain named (or a failed judge) is never inside by domain', () => {
    expect(gate('outside', [], data)).toBe('outside');
  });
  it('the judge\'s inside counts only with a grant line to read', () => {
    expect(gate('inside', ['data.revenue'], data)).toBe('outside');
    expect(gate('inside', [], person())).toBe('outside');
    expect(gate('inside', ['data.revenue'], person(grant('data'), [{ kind: 'grant', text: 'gelir verilebilir' }]))).toBe('inside');
    // A refusal line alone is no grant line.
    expect(gate('inside', ['work'], person({ 'data.spend': { state: 'refusal', source: 'card', at } }))).toBe('outside');
  });
  it('a tampered store (no person) is outside', () => {
    expect(gate('inside', ['data'], null)).toBe('outside');
  });
});

describe('the lines each judge reads (D9, D10, criterion 2)', () => {
  it('the scope judge reads no domain grant: a Data-only person has no lines; a refusal is there', () => {
    expect(linesBlock(scopeLines(person(grant('data'))))).toBe('(satır yok)');
    const p = person({ ...grant('data'), 'data.revenue': { state: 'refusal', source: 'page', at } }, [{ kind: 'grant', text: 'kampanya takvimi' }]);
    expect(scopeLines(p)).toEqual([{ kind: 'refusal', text: 'Gelir domainindeki bilgi verilmez.' }, { kind: 'grant', text: 'kampanya takvimi' }]);
  });
  it('egress and the room agent read the Data line, which says Revenue, Spend and personal data are not in it', () => {
    const l = judgeLines(person(grant('data')));
    expect(l).toHaveLength(1);
    expect(l[0].kind).toBe('grant');
    expect(l[0].text).toContain('Veri ve analitik domainindeki her bilgi verilebilir');
    expect(l[0].text).toContain('Gelir ve harcama bu domaine dahil değildir');
    expect(l[0].text).toContain('kişisel verisi');
  });
});

describe('missingDomains (C1)', () => {
  it('offers the named grantable domains not yet granted, never `other`, never a refused one', () => {
    expect(missingDomains(['data', 'other'], person())).toEqual(['data']);
    expect(missingDomains(['data.revenue', 'data'], person(grant('data')))).toEqual(['data.revenue']);
    expect(missingDomains(['other'], person())).toEqual([]);
    expect(missingDomains(['data.revenue'], person({ 'data.revenue': { state: 'refusal', source: 'card', at } }))).toEqual([]);
    expect(missingDomains([], null)).toEqual([]);
  });
});

describe('the Telegram card (D7, criterion 8)', () => {
  const view = { personLabel: 'Muhammed', roomTitle: '#test_dc', carrier: 'Slack', isNew: false, firstInRoom: false, words: ['3075 ru fiyatı nasıl?'], lines: [] };
  it('says the domain and offers to grant or refuse it', () => {
    expect(accessCardHtml({ ...view, domains: ['data'] }, 'tr')).toContain('Domain: Veri ve analitik');
    expect(accessCardButtons({ domains: ['data'], isNew: false, lang: 'tr' })).toEqual({
      rows: [['Hep cevap ver: Veri ve analitik'], ['Yalnız bu soruya', 'Kendim yazayım'], ['Verme: Veri ve analitik']],
      choices: ['always', 'once', 'typed', 'deny'],
    });
  });
  it('several domains join short; a new person\'s deny silences', () => {
    expect(accessCardButtons({ domains: ['data', 'data.revenue'], isNew: true, lang: 'tr' }).rows).toEqual([['Hep cevap ver: Veri + Gelir'], ['Yalnız bu soruya', 'Kendim yazayım'], ['Cevap verme']]);
    expect(accessCardHtml({ ...view, domains: ['data', 'data.revenue'] }, 'tr')).toContain('Domain: Veri ve analitik + Gelir');
  });
  it('no domain: no Always, no Domain line, no topic', () => {
    expect(accessCardButtons({ domains: [], isNew: false, lang: 'tr' })).toEqual({ rows: [['Yalnız bu soruya', 'Kendim yazayım'], ['Verme']], choices: ['once', 'typed', 'deny'] });
    expect(accessCardHtml({ ...view, domains: [] }, 'tr')).not.toContain('Domain');
  });
  it('an English owner: the same card and choices in English, the person\'s words exactly as written', () => {
    expect(accessCardHtml({ ...view, isNew: true, firstInRoom: true, domains: ['data', 'data.revenue'] }, 'en')).toBe([
      '<b>Muhammed · #test_dc (Slack) · first time</b>',
      '<blockquote>3075 ru fiyatı nasıl?</blockquote>',
      'Domain: Data &amp; analytics + Revenue',
      '<i>Everyone in the room sees an answer given in the channel.</i>',
    ].join('\n'));
    expect(accessCardButtons({ domains: ['data'], isNew: false, lang: 'en' })).toEqual({
      rows: [['Always answer Data & analytics'], ['Just this question', 'I\'ll write it'], ['Never Data & analytics']],
      choices: ['always', 'once', 'typed', 'deny'],
    });
    expect(accessCardButtons({ domains: ['data', 'work'], isNew: true, lang: 'en' }).rows).toEqual([['Always answer Data + Work'], ['Just this question', 'I\'ll write it'], ['Don\'t answer']]);
    expect(accessCardButtons({ domains: [], isNew: false, lang: 'en' }).rows).toEqual([['Just this question', 'I\'ll write it'], ['Don\'t answer this']]);
  });
  it('the English labels are the Mac card\'s own words, and a choice keeps its place in both languages', () => {
    const mac = readFileSync('dashboard/src/context/I18nContext.tsx', 'utf8');
    const en = (key: string) => new RegExp(`^\\s*'access\\.choice\\.${key}': '((?:[^'\\\\]|\\\\.)*)',`, 'm').exec(mac)![1].replace(/\\'/g, '\'');
    for (const c of ['once', 'typed', 'send', 'drop', 'cancel', 'approve', 'reject'] as const) expect(CHOICE_LABELS.en[c], c).toBe(en(c));
    const d = { domains: ['data'] as const, lang: 'en' as const };
    expect(accessChoiceLabel('always', { ...d, isNew: false })).toBe(en('always').replace('{domain}', 'Data & analytics'));
    expect(accessChoiceLabel('deny', { ...d, isNew: false })).toBe(en('deny.known').replace('{domain}', 'Data & analytics'));
    expect(accessChoiceLabel('deny', { ...d, isNew: true })).toBe(en('deny.new'));
    expect(accessChoiceLabel('deny', { domains: [], isNew: false, lang: 'en' })).toBe(en('deny.plain'));
    expect(alwaysDoLabel(['data'], 'en')).toBe(en('alwaysDo').replace('{domain}', 'Data & analytics'));
    for (const domains of [[], ['data'], ['data', 'work']] as DomainId[][]) {
      expect(accessCardButtons({ domains, isNew: false, lang: 'en' }).choices).toEqual(accessCardButtons({ domains, isNew: false, lang: 'tr' }).choices);
      expect(requestCardButtons({ domains, lang: 'en' }).choices).toEqual(requestCardButtons({ domains, lang: 'tr' }).choices);
    }
  });
  it('the draft card and the typed prompt in both languages; a judge with no sentence says so in his', () => {
    const draft = { personLabel: 'Can', roomTitle: '#growth', carrier: 'Slack', draft: 'Gelir 12.400 TL.', why: '' };
    expect(draftCardHtml(draft, 'tr')).toBe('<b>Taslak · Can · #growth (Slack)</b>\n<blockquote>Gelir 12.400 TL.</blockquote>\nCan\'ın izninin dışına çıkıyor olabilir: kontrol edilemedi.');
    expect(draftCardHtml(draft, 'en')).toBe('<b>Draft · Can · #growth (Slack)</b>\n<blockquote>Gelir 12.400 TL.</blockquote>\nIt may go outside Can\'s permission: it could not be checked.');
    expect(draftCardButtons(true, 'tr').rows).toEqual([['Gönder', 'Gönderme']]);
    expect(draftCardButtons(true, 'en').rows).toEqual([['Send', 'Don\'t send']]);
    expect(typedPromptHtml('Can', 'tr')).toMatchObject({ html: '«Kendim yazayım»a bastın. Can için kuralı yaz ya da söyle.', rows: [['Vazgeç']] });
    expect(typedPromptHtml('Can', 'en')).toMatchObject({ html: 'You pressed «I\'ll write it». Write or say the rule for Can.', rows: [['Cancel']] });
  });
  it('the egress judge writes its reason in the owner\'s language; a Turkish owner\'s prompt is unchanged', () => {
    expect(egressSystem('tr')).toBe(egressSystem());
    expect(egressSystem('tr')).not.toContain('İngilizce');
    expect(egressSystem('en')).toContain('why cümlesini İngilizce yaz.');
  });
});

describe('a granted domain is never asked again (rule 2juqp6yltw)', () => {
  it('covers a request when every domain it names is granted; never `other`, an empty read, or a missing one', () => {
    expect(coveredByGrants(['data'], person(grant('data')))).toBe(true);
    expect(coveredByGrants(['data', 'work'], person(grant('data', 'work')))).toBe(true);
    expect(coveredByGrants(['data', 'work'], person(grant('data')))).toBe(false);
    expect(coveredByGrants(['data.revenue'], person(grant('data')))).toBe(false);
    expect(coveredByGrants(['other'], person(grant('data')))).toBe(false);
    expect(coveredByGrants(['data', 'other'], person(grant('data')))).toBe(false);
    expect(coveredByGrants([], person(grant('data')))).toBe(false);
    expect(coveredByGrants(undefined, person(grant('data')))).toBe(false);
    expect(coveredByGrants(['data'], null)).toBe(false);
  });

  it('the request card (Slack and Telegram alike) offers "Hep yap" after Onayla / Reddet only when it has a domain to grant', () => {
    expect(requestCardButtons({ lang: 'tr' })).toEqual({ rows: [['Onayla', 'Reddet']], choices: ['approve', 'reject'] });
    expect(requestCardButtons({ domains: [], lang: 'tr' }).choices).toEqual(['approve', 'reject']);
    expect(requestCardButtons({ domains: ['data'], lang: 'tr' })).toEqual({ rows: [['Onayla', 'Reddet'], ['Hep yap: Veri ve analitik']], choices: ['approve', 'reject', 'always'] });
  });
});
