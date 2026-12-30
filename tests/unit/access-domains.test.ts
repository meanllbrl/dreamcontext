/**
 * Permission by DOMAIN (plans izin-domain D1-D10 and izin-genis C1, C2): the code gate decides whether
 * granted domains cover a message, the scope judge never reads a domain grant, the egress judge
 * does, and the Telegram card names what it grants. Fictional people only.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DOMAINS, DOMAIN_IDS, checkOf, covers, egressVerdict, failedCheck, gateVerdict, isDomainId, isGrantId, judgeLines, lastingGrant, onceOf, openNames, readCheck, readYes, scopeLines, writerLines, yesStands,
  type Check, type DomainMap, type GatePerson, type GrantId, type MessageDomain,
} from '../../src/lib/access/domains.js';
import { egressSystem, linesBlock, type ScopeVerdict } from '../../src/lib/access/judge.js';
import {
  CHOICE_LABELS, accessCardButtons, accessCardHtml, accessChoiceLabel, alwaysDoLabel, draftCardButtons, draftCardHtml, requestCardButtons, typedPromptHtml,
} from '../../src/lib/access/card-text.js';

const at = 1;
const grant = (...ids: (keyof DomainMap)[]): DomainMap => Object.fromEntries(ids.map((id) => [id, { state: 'grant', source: 'card', at }]));
const refuse = (...ids: (keyof DomainMap)[]): DomainMap => Object.fromEntries(ids.map((id) => [id, { state: 'refusal', source: 'card', at }]));
const person = (domains: DomainMap = {}, lines: GatePerson['lines'] = []): GatePerson => ({ status: 'allowed', lines, domains });
const found = (named: MessageDomain[], o: Partial<Check> = {}): Check => ({ named, refused: false, failed: false, of: checkOf('x', []), ...o });
const gate = (verdict: ScopeVerdict, domains: MessageDomain[], p: GatePerson | null) => gateVerdict(verdict, found(domains), p);

describe('the catalog (D1)', () => {
  it('is closed and ordered; Revenue and Spend sit under Data', () => {
    expect(DOMAIN_IDS).toEqual(['data', 'data.revenue', 'data.spend', 'work', 'product']);
    expect(DOMAINS.filter((d) => 'parent' in d).map((d) => [d.id, d.parent])).toEqual([['data.revenue', 'data'], ['data.spend', 'data']]);
    expect(isDomainId('data')).toBe(true);
    for (const bad of ['other', 'Data', 'data.', 'finance', 'all', 'files', '', null, 7]) expect(isDomainId(bad)).toBe(false);
    for (const id of [...DOMAIN_IDS, 'all', 'files']) expect(isGrantId(id)).toBe(true);
    for (const bad of ['other', 'private', 'secret', 'everything', null]) expect(isGrantId(bad)).toBe(false);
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

describe('lastingGrant: what a card offers for good (izin-genis D3)', () => {
  const offer = (named: MessageDomain[], p: GatePerson | null, wide = true, o: Partial<Check> = {}) => lastingGrant(found(named, o), p, { wide });
  it('the smallest yes that stops the next one: only the named domains the person lacks', () => {
    expect(offer(['data', 'data.spend'], person(grant('data')))).toEqual({ grants: ['data.spend'], refuses: ['data.spend'] });
    expect(offer(['data.revenue', 'data.spend'], person(grant('data')))).toEqual({ grants: ['data.revenue', 'data.spend'], refuses: ['data.revenue', 'data.spend'] });
  });
  it('something in no domain needs the wide choice, never on the card of a stranger', () => {
    expect(offer(['data.spend', 'other'], person())).toEqual({ grants: ['all'], refuses: ['data.spend'] });
    expect(offer(['data.spend', 'other'], person(), false)).toEqual({ grants: [], refuses: ['data.spend'] });
    expect(offer(['other', 'files'], person())).toEqual({ grants: ['all', 'files'], refuses: [] });
    expect(offer(['files'], person(grant('all')))).toEqual({ grants: ['files'], refuses: [] });
  });
  it('nothing for good where a yes would not stop it: personal data, a key, a refusal, a failed check', () => {
    for (const named of [['data', 'private'], ['data', 'secret']] as MessageDomain[][]) expect(offer(named, person()).grants).toEqual([]);
    expect(offer(['data', 'data.revenue'], person(refuse('data.revenue')))).toEqual({ grants: [], refuses: ['data'] });
    expect(offer(['data'], person(), true, { refused: true }).grants).toEqual([]);
    expect(lastingGrant(failedCheck(), person(), { wide: true })).toEqual({ grants: [], refuses: [] });
  });
  it('a Never can not take back a yes', () => {
    expect(offer(['data', 'data.spend'], person(grant('all')))).toEqual({ grants: [], refuses: [] });
  });
});

describe('covers: the one coverage rule (izin-genis C1)', () => {
  const all = person(grant('all'));
  it('every named domain granted; never a missing one, never `other` by domain', () => {
    expect(covers(found(['data']), person(grant('data')))).toBe(true);
    expect(covers(found(['data', 'work']), person(grant('data', 'work')))).toBe(true);
    expect(covers(found(['data', 'work']), person(grant('data')))).toBe(false);
    expect(covers(found(['data.revenue']), person(grant('data')))).toBe(false);
    expect(covers(found(['data', 'other']), person(grant('data')))).toBe(false);
    expect(covers(found([]), person(grant('data')))).toBe(false);
  });
  it('the wide choice covers every domain and what fits none, not files, personal data, a key or a refusal', () => {
    expect(covers(found(['data.revenue', 'work', 'other']), all)).toBe(true);
    expect(covers(found([]), all)).toBe(true);
    for (const d of ['files', 'private', 'secret'] as MessageDomain[]) expect(covers(found(['data', d]), all), d).toBe(false);
    expect(covers(found(['data.revenue']), person({ ...grant('all'), ...refuse('data.revenue') }))).toBe(false);
    expect(covers(found(['data', 'files']), person(grant('all', 'files')))).toBe(true);
  });
  it('nobody who is not allowed, no failed check, no typed "never" line', () => {
    for (const status of ['asked', 'silent', undefined] as const) expect(covers(found(['data']), { ...all, status })).toBe(false);
    expect(covers(failedCheck(), all)).toBe(false);
    expect(covers(found(['data'], { refused: true }), all)).toBe(false);
    expect(covers(found(['data']), null)).toBe(false);
  });
  it('"just this one" opens the named domains only, never a file, personal data or a key', () => {
    const check = found(['data.spend', 'other', 'files', 'private', 'secret']);
    expect(onceOf(check)).toEqual(['data.spend', 'other']);
    expect(onceOf(failedCheck())).toEqual([]);
    expect(covers(found(['data.spend', 'other']), person(), onceOf(check))).toBe(true);
    for (const d of ['files', 'private', 'secret'] as MessageDomain[]) expect(covers(found([d]), person(), [d]), d).toBe(false);
  });
});

describe('egressVerdict: the judge\'s pass never outranks a stop (izin-genis C2)', () => {
  const line = [{ kind: 'grant' as const, text: 'müşteri kayıtları' }];
  it('sends on pass or on cover, else a card', () => {
    expect(egressVerdict(found(['data']), true, person())).toBe('send');
    expect(egressVerdict(found(['data']), false, person(grant('data')))).toBe('send');
    expect(egressVerdict(found(['data', 'data.spend']), false, person(grant('data')))).toBe('card');
    expect(egressVerdict(found(['data.spend']), false, person(), ['data.spend'])).toBe('send');
  });
  it('a pass carries no revenue or spend he was not given, unless the judge had words of the owner to read', () => {
    const onlyData = person(grant('data'));
    for (const d of ['data.revenue', 'data.spend'] as const) {
      expect(egressVerdict(found(['data', d]), true, onlyData), d).toBe('card');
      expect(egressVerdict(found(['data', d]), true, person(grant('data', d))), d).toBe('send');
      expect(egressVerdict(found(['data', d]), true, onlyData, [d]), d).toBe('send');
      expect(egressVerdict(found(['data', d]), true, person(grant('all'))), d).toBe('send');
      expect(egressVerdict(found(['data', d]), true, person(grant('data'), line)), d).toBe('send');
      expect(egressVerdict(found(['data', d]), true, onlyData, [], true), d).toBe('send');
    }
    // One of the two given is not both; a stray Work beside a passed answer still asks nothing.
    expect(egressVerdict(found(['data.revenue', 'data.spend']), true, person(grant('data', 'data.spend')))).toBe('card');
    expect(egressVerdict(found(['data', 'work']), true, onlyData)).toBe('send');
  });
  it('a failed check, a refusal, a key or an unread file is a card whatever the judge says', () => {
    const all = person(grant('all'), line);
    expect(egressVerdict(failedCheck(), true, all)).toBe('card');
    expect(egressVerdict(found(['data'], { refused: true }), true, all)).toBe('card');
    expect(egressVerdict(found(['data.revenue']), true, person({ ...grant('all'), ...refuse('data.revenue') }))).toBe('card');
    expect(egressVerdict(found(['secret']), true, all)).toBe('card');
    expect(egressVerdict(found(['data', 'files']), true, all)).toBe('card');
    expect(egressVerdict(found(['files']), true, person(refuse('files')))).toBe('card');
    expect(egressVerdict(found(['data', 'files']), true, person(grant('files')))).toBe('send');
    expect(egressVerdict(found(['data']), true, { ...all, status: 'silent' })).toBe('card');
  });
  it('personal data goes only when the judge passes it AND he wrote a line of his own', () => {
    expect(egressVerdict(found(['private']), true, person(grant('all')))).toBe('card');
    expect(egressVerdict(found(['private']), true, person({}, line))).toBe('send');
    expect(egressVerdict(found(['private']), false, person({}, line))).toBe('card');
  });
});

describe('a stored check and a stored yes (izin-genis C1, C5)', () => {
  const since = 10;
  const of = checkOf('soru', []);
  const check: Check = { named: ['data'], refused: false, failed: false, of };
  it('anything absent, malformed or naming something unknown reads as failed', () => {
    expect(readCheck(check)).toEqual(check);
    for (const bad of [undefined, null, 'x', {}, { ...check, named: ['finance'] }, { ...check, failed: true }, { ...check, of: 'zz' }, { ...check, refused: 'no' }]) expect(readCheck(bad)).toEqual(failedCheck());
    expect(readYes({ basis: 'line', at: 1 })).toBeUndefined();
    expect(readYes({ basis: 'judge', at: 1 })).toBeUndefined();
    expect(readYes({ basis: 'press', at: 1 })).toEqual({ basis: 'press', at: 1 });
  });
  it('a press stands for its words until the person is silenced or deleted', () => {
    const req = { yes: { basis: 'press' as const, at: 20 }, check: failedCheck(), words: 'soru' };
    expect(yesStands(req, { ...person(), since })).toBe(true);
    expect(yesStands(req, { ...person(), status: 'silent', since })).toBe(false);
    expect(yesStands(req, { ...person(), since: null })).toBe(false);
    // Deleted, then wrote again: somebody he has not decided about.
    expect(yesStands(req, { ...person(), since: 30 })).toBe(false);
  });
  it('a grant stands while it covers the very words that were checked', () => {
    const req = { yes: { basis: 'grant' as const, at: 20 }, check, words: 'soru' };
    expect(yesStands(req, { ...person(grant('data')), since })).toBe(true);
    expect(yesStands(req, { ...person(), since })).toBe(false);
    expect(yesStands({ ...req, words: 'soru ve silme' }, { ...person(grant('data')), since })).toBe(false);
    expect(yesStands(req, { ...person(grant('data'), [{ kind: 'refusal', text: 'fiyat' }]), since })).toBe(false);
  });
  it('a line stands while every line it read is there and no "never" was written since', () => {
    const l = (id: string, kind: 'grant' | 'refusal', t: number) => ({ id, kind, text: id, at: t });
    const req = { yes: { basis: 'line' as const, at: 20, lines: ['a'] }, check, words: 'soru' };
    expect(yesStands(req, { ...person({}, [l('a', 'grant', 5), l('b', 'grant', 5)]), since })).toBe(true);
    expect(yesStands(req, { ...person({}, [l('b', 'grant', 5)]), since })).toBe(false);
    expect(yesStands(req, { ...person({}, [l('a', 'grant', 5), l('n', 'refusal', 25)]), since })).toBe(false);
  });
});

describe('what the writer and the card are told', () => {
  it('the wide choice is one line that keeps personal data and keys out; only the writer hears about files', () => {
    const p = person({ ...grant('all', 'files'), ...refuse('data.revenue') });
    const l = judgeLines(p);
    expect(l.map((x) => x.kind)).toEqual(['grant', 'refusal']);
    expect(l[0].text).toContain('kişisel verisi');
    expect(l[0].text).toContain('Şifre, anahtar');
    expect(JSON.stringify(l)).not.toContain('İçine bakılamayan');
    expect(writerLines(p).map((x) => x.text)).toContain('İçine bakılamayan dosyalar (video, ses, tablo, arşiv) gönderilebilir.');
    expect(linesBlock(scopeLines(person(grant('all'))))).toBe('(satır yok)');
  });
  it('names what is not open for the person', () => {
    expect(openNames(found(['data', 'data.revenue', 'data.spend']), person(grant('data')), 'tr')).toBe('Gelir + Harcama');
    expect(openNames(found(['data', 'data.revenue', 'data.spend']), person(grant('data')), 'en')).toBe('Revenue + Spend');
  });
});

describe('the Telegram card (D7, criterion 8)', () => {
  const view = { personLabel: 'Muhammed', roomTitle: '#test_dc', carrier: 'Slack', isNew: false, firstInRoom: false, words: ['3075 ru fiyatı nasıl?'], lines: [] };
  it('says the domain and offers to grant or refuse it', () => {
    expect(accessCardHtml({ ...view, names: ['data'] }, 'tr')).toContain('Domain: Veri ve analitik');
    expect(accessCardButtons({ grants: ['data'], refuses: ['data'], isNew: false, lang: 'tr' })).toEqual({
      rows: [['Hep cevap ver: Veri ve analitik'], ['Yalnız bu soruya', 'Kendim yazayım'], ['Verme: Veri ve analitik']],
      choices: ['always', 'once', 'typed', 'deny'],
    });
  });
  it('several domains join short; a new person\'s deny silences', () => {
    expect(accessCardButtons({ grants: ['data', 'data.revenue'], refuses: [], isNew: true, lang: 'tr' }).rows).toEqual([['Hep cevap ver: Veri + Gelir'], ['Yalnız bu soruya', 'Kendim yazayım'], ['Cevap verme']]);
    expect(accessCardHtml({ ...view, names: ['data', 'data.revenue'] }, 'tr')).toContain('Domain: Veri ve analitik + Gelir');
  });
  it('no domain: no Always, no Domain line, no topic', () => {
    expect(accessCardButtons({ grants: [], refuses: [], isNew: false, lang: 'tr' })).toEqual({ rows: [['Yalnız bu soruya', 'Kendim yazayım'], ['Verme']], choices: ['once', 'typed', 'deny'] });
    expect(accessCardHtml({ ...view, names: [] }, 'tr')).not.toContain('Domain');
  });
  it('an English owner: the same card and choices in English, the person\'s words exactly as written', () => {
    expect(accessCardHtml({ ...view, isNew: true, firstInRoom: true, names: ['data', 'data.revenue'] }, 'en')).toBe([
      '<b>Muhammed · #test_dc (Slack) · first time</b>',
      '<blockquote>3075 ru fiyatı nasıl?</blockquote>',
      'Domain: Data &amp; analytics + Revenue',
      '<i>Everyone in the room sees an answer given in the channel.</i>',
    ].join('\n'));
    expect(accessCardButtons({ grants: ['data'], refuses: ['data'], isNew: false, lang: 'en' })).toEqual({
      rows: [['Always answer Data & analytics'], ['Just this question', 'I\'ll write it'], ['Never Data & analytics']],
      choices: ['always', 'once', 'typed', 'deny'],
    });
    expect(accessCardButtons({ grants: ['data', 'work'], refuses: [], isNew: true, lang: 'en' }).rows).toEqual([['Always answer Data + Work'], ['Just this question', 'I\'ll write it'], ['Don\'t answer']]);
    expect(accessCardButtons({ grants: [], refuses: [], isNew: false, lang: 'en' }).rows).toEqual([['Just this question', 'I\'ll write it'], ['Don\'t answer this']]);
  });
  it('the English labels are the Mac card\'s own words, and a choice keeps its place in both languages', () => {
    const mac = readFileSync('dashboard/src/context/I18nContext.tsx', 'utf8');
    const en = (key: string) => new RegExp(`^\\s*'access\\.choice\\.${key}': '((?:[^'\\\\]|\\\\.)*)',`, 'm').exec(mac)![1].replace(/\\'/g, '\'');
    for (const c of ['once', 'typed', 'send', 'drop', 'cancel', 'approve', 'reject'] as const) expect(CHOICE_LABELS.en[c], c).toBe(en(c));
    const d = { grants: ['data'] as const, refuses: ['data'] as const, lang: 'en' as const };
    expect(accessChoiceLabel('always', { ...d, isNew: false })).toBe(en('always').replace('{domain}', 'Data & analytics'));
    expect(accessChoiceLabel('deny', { ...d, isNew: false })).toBe(en('deny.known').replace('{domain}', 'Data & analytics'));
    expect(accessChoiceLabel('deny', { ...d, isNew: true })).toBe(en('deny.new'));
    expect(accessChoiceLabel('deny', { grants: [], refuses: [], isNew: false, lang: 'en' })).toBe(en('deny.plain'));
    expect(alwaysDoLabel(['data'], 'en')).toBe(en('alwaysDo').replace('{domain}', 'Data & analytics'));
    for (const grants of [[], ['data'], ['data', 'work'], ['all', 'files']] as GrantId[][]) {
      expect(accessCardButtons({ grants, refuses: [], isNew: false, lang: 'en' }).choices).toEqual(accessCardButtons({ grants, refuses: [], isNew: false, lang: 'tr' }).choices);
      expect(requestCardButtons({ grants, lang: 'en' }).choices).toEqual(requestCardButtons({ grants, lang: 'tr' }).choices);
    }
  });
  it('the draft card and the typed prompt in both languages; a judge with no sentence says so in his', () => {
    const draft = { personLabel: 'Can', roomTitle: '#growth', carrier: 'Slack', draft: 'Gelir 12.400 TL.', why: '' };
    expect(draftCardHtml(draft, 'tr')).toBe('<b>Taslak · Can · #growth (Slack)</b>\n<blockquote>Gelir 12.400 TL.</blockquote>\nCan\'ın izninin dışına çıkıyor olabilir: kontrol edilemedi.');
    expect(draftCardHtml(draft, 'en')).toBe('<b>Draft · Can · #growth (Slack)</b>\n<blockquote>Gelir 12.400 TL.</blockquote>\nIt may go outside Can\'s permission: it could not be checked.');
    const none = { grants: [], refuses: [] };
    expect(draftCardButtons({ ...none, whole: true, lang: 'tr' }).rows).toEqual([['Gönder', 'Gönderme']]);
    expect(draftCardButtons({ ...none, whole: true, lang: 'en' }).rows).toEqual([['Send', 'Don\'t send']]);
    // The approved drawing: the lasting yes and no name what they save, on rows of their own.
    const both = { grants: ['data.revenue', 'data.spend'] as const, refuses: ['data.revenue', 'data.spend'] as const };
    expect(draftCardButtons({ ...both, whole: true, lang: 'tr' })).toEqual({ rows: [['Gönder', 'Gönderme'], ['Gönder ve hep ver: Gelir + Harcama'], ['Hiç verme: Gelir + Harcama']], choices: ['send', 'drop', 'always', 'deny'] });
    expect(draftCardButtons({ ...both, whole: true, lang: 'en' }).rows).toEqual([['Send', 'Don\'t send'], ['Send, and always share Revenue + Spend'], ['Never share Revenue + Spend']]);
    // A copy that cannot show the draft whole promises no send.
    expect(draftCardButtons({ ...both, whole: false, lang: 'tr' })).toEqual({ rows: [['Gönderme'], ['Hep ver: Gelir + Harcama'], ['Hiç verme: Gelir + Harcama']], choices: ['drop', 'always', 'deny'] });
    expect(draftCardHtml({ ...draft, open: 'Gelir + Harcama', why: 'uzun neden' }, 'tr')).toContain('açık olmayan: <b>Gelir + Harcama</b>');
    expect(draftCardHtml({ ...draft, open: 'Harcama', why: 'rapor.png içinde', files: ['rapor.png'] }, 'tr')).toContain('rapor.png içinde');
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
  it('the request card (Slack and Telegram alike) offers "Hep yap" after Onayla / Reddet only when it has a domain to grant', () => {
    expect(requestCardButtons({ lang: 'tr' })).toEqual({ rows: [['Onayla', 'Reddet']], choices: ['approve', 'reject'] });
    expect(requestCardButtons({ grants: [], lang: 'tr' }).choices).toEqual(['approve', 'reject']);
    expect(requestCardButtons({ grants: ['data'], lang: 'tr' })).toEqual({ rows: [['Onayla', 'Reddet'], ['Hep yap: Veri ve analitik']], choices: ['approve', 'reject', 'always'] });
  });
});
