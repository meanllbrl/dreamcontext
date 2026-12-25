import { describe, expect, it } from 'vitest';
import {
  ASK_WORDS, WHY_MAX, drawingCaption, drawingTag, formatAskCardMessages, formatAskQuestion, formatAskQuestionHtml, jobLabel,
  partition, sentences, withDrawingNotes,
  type AskCardOpts, type AskCardQuestion, type AskQuestionOut, type PartKey,
} from '../../src/lib/telegram/ask-format.js';
import { markdownToTelegramHtml, redactSecrets, telegramHtmlToPlain } from '../../src/lib/telegram/format.js';
import { TG_TEXT_MAX } from '../../src/lib/telegram/contract.js';
import { richQuestionsOf } from '../../src/server/telegram/rich-asks.js';
import { registryQuestions, readPendingQuestion } from '../../src/lib/assistant/chat-registry.js';
import { GOLDEN_PROJECT, GOLDEN_QUESTION, GOLDEN_TITLE } from '../helpers/ask-golden.js';

const card = {
  question: 'Bozuk iki ödeme testini düzelteyim mi?',
  description: 'Ürün sağlam, test eski kalmış: önceden ödenmiş parayı saymıyor.',
  options: [
    { label: 'Evet, testi düzelt', description: 'Küçük iş, yerel commit, push yok' },
    { label: 'Şimdilik bırak', description: 'Testler kırmızı kalır' },
  ],
};

const plain = (html: string): string => telegramHtmlToPlain(html).replace(/\s+/g, ' ').trim();
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const foldOf = (html: string): string => /<blockquote expandable>([\s\S]*?)<\/blockquote>/.exec(html)?.[1] ?? '';
const outsideFold = (html: string): string => html.replace(/<blockquote expandable>[\s\S]*?<\/blockquote>/g, '');

/** C3: every unit of every part has exactly one place, the parts lose and repeat nothing, and
 *  each place shows what it holds (open outside the fold, fold inside it, report/mac nowhere). */
function checkPartition(q: AskCardQuestion, opts: AskCardOpts, out: AskQuestionOut): void {
  const sources: [PartKey, string][] = [];
  const finding = opts.finding?.trim() ? opts.finding : '';
  if (finding) sources.push(['finding', finding]);
  if (q.description?.trim()) sources.push(['description', q.description]);
  (q.options ?? []).forEach((o, oi) => { if (o.description?.trim()) sources.push([`option:${oi}`, o.description]); });
  for (const [part, src] of sources) {
    const mine = out.placed.filter((u) => u.part === part);
    // An option note is trimmed first (its drawing note is read off its start).
    let want = partition(redactSecrets(part.startsWith('option:') ? src.trim() : src)).map((u) => u.md).join(' ');
    // The drawing note leads its option's text on the label line, not as a unit.
    if (part.startsWith('option:')) want = want.replace(/^Çizimi Mac'te \(Telegram'a çizilemedi\)\.\s*/u, '');
    // Splits keep every character: the units, in order, are the source's units.
    // A hard cut (a sentence with no space) ends its open part with "…" and the rest follows with no space.
    const got = want.includes('…') ? mine.map((u) => u.md).join(' ') : mine.map((u) => u.md).join(' ').replace(/… /g, '');
    expect(flat(got), part).toBe(flat(want));
  }
  if (!opts.report) expect(out.placed.some((u) => u.place === 'report')).toBe(false);
  const fold = plain(foldOf(out.html));
  const open = plain(outsideFold(out.html));
  const shown = (md: string): string => plain(markdownToTelegramHtml(md, { lang: 'tr' }));
  const visible = new Set(out.placed.filter((u) => u.place === 'open' || u.place === 'fold').map((u) => shown(u.md)));
  for (const u of out.placed) {
    const text = shown(u.md);
    if (!text) continue;
    if (u.place === 'open') expect(open, `open ${u.part}`).toContain(text);
    if (u.place === 'fold') expect(fold, `fold ${u.part}`).toContain(text);
    // A unit long enough to be its own words is nowhere when it is left to the report or the Mac.
    if ((u.place === 'report' || u.place === 'mac') && text.length > 40 && !visible.has(text)) expect(plain(out.html)).not.toContain(text);
  }
  if (out.placed.some((u) => u.place === 'mac')) expect(out.html).toContain(MAC_LINE);
}

/** C4: balanced tags from Telegram's set, no quote or pre inside a quote. */
const TG_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'code', 'pre', 'a', 'blockquote', 'tg-spoiler', 'span']);
function checkHtml(html: string): void {
  const stack: string[] = [];
  for (const m of html.matchAll(/<(\/?)([a-z-]+)(?:\s[^>]*)?>/g)) {
    const [, close, tag] = m;
    expect(TG_TAGS.has(tag), tag).toBe(true);
    if (close) { expect(stack.pop(), html).toBe(tag); continue; }
    if (tag === 'blockquote' || tag === 'pre') expect(stack.includes('blockquote'), 'nested in a quote').toBe(false);
    stack.push(tag);
  }
  expect(stack).toEqual([]);
}

const { restOnMac: MAC_LINE, drawingOnMac: DRAWING_ON_MAC } = ASK_WORDS.tr;
function check(q: AskCardQuestion, opts: AskCardOpts = { lang: 'tr' }): AskQuestionOut {
  const out = formatAskQuestion(q, opts);
  checkPartition(q, opts, out);
  checkHtml(out.html);
  return out;
}

const golden = withDrawingNotes(GOLDEN_QUESTION, 0, new Set(['0:0', '0:1']), 'tr');
const goldenOpts = { lang: 'tr' as const, title: GOLDEN_TITLE, project: GOLDEN_PROJECT };
const GOLDEN_HEAD = [
  '❓ <b>Today satırları: tıklama tek iş + satırı yazı kutusuna çip olarak koyma</b>',
  '<i>dreamcontext</i>',
  'Today satırında soru sorma hangi yönle yapılsın?',
  '',
  'Sorun: Today satırına tıklamak aynı anda iki iş yapıyor (sohbeti filtreliyor ve ayrıntıyı açıyor).',
];
const GOLDEN_OPTIONS = [
  '<b>Yön A: her satırda ↩ (Önerilen)</b>',
  'Bedeli: ajanda satırında ayrıntı tıklamayla değil ··· ile açılır.',
  '',
  '<b>Yön B: seç, sonra toplu sor</b>',
  'Bedeli: bir satır için 2 tık fazla, eylem yine gizli.',
];

describe('the 27 Nov question (owner: "eşşek yüküyle yazı var")', () => {
  it('with its report on the phone: title, project, the question once, ONE "Sorun:" sentence, each option its cost, no Ayrıntı (sonra.png)', () => {
    const out = check(golden, { ...goldenOpts, report: true });
    expect(out.html).toBe([...GOLDEN_HEAD, '', ...GOLDEN_OPTIONS].join('\n'));
    expect(out.fits).toBe(true);
    expect(out.html).not.toContain('soruyor');
    expect(out.html).not.toContain('…');
  });

  it('without a report: the rest of the description and the options\' other sentences fold whole under Ayrıntı (sonra-raporsuz.png)', () => {
    const out = check(golden, goldenOpts);
    expect(out.html).toBe([
      ...GOLDEN_HEAD,
      '',
      '<blockquote expandable><b>Ayrıntı</b>',
      'Working satırlarını mesaja eklemenin hiç yolu yok, var olan tek düğme de saatin üstünde gizli duruyor.',
      '',
      "• Tıklama tek iş yapar: ajanda satırı kendi konuşmasını açar (17 Kas'ta onayladığın filtre), iş satırı canlı sohbetini açar.",
      '• Her satırın ilk satırında görünür bir ↩ düğmesi olur: Write, seni bekleyen satırda Answer (26 Kas kuralın aynen kalıyor). Düğme satırı yazı kutusuna, imlecin olduğu yere renkli bir çip olarak koyar. Liste kıpırdamaz, sohbet filtrelenmez.',
      '• Working satırları (iş ve ekip üyesinin işi) de çip olur; her çip mesajda kendi bölümünü açar, Super her birine ayrı cevap verir.',
      '• Ardı ardına sorma: ↩, yaz, Enter. Ya da üç satırı tek mesajda sor. Bugün satır başına ~4 adım gerekiyor, iş satırında hiç yol yok; A ile 3 adım.',
      "• Senin bir kuralını değiştiriyor: 17 Kas'ta 'ayrıntı bir tık uzakta' demiştin. A'da ayrıntı tıklamayla değil, fare üstünde çıkan ··· ile açılıyor; çünkü tıklama artık tek iş yapıyor.",
      '<b>Yön A: her satırda ↩ (Önerilen)</b>: Bir satır = bir tık. Görünür, dokunmatik ekranda hep açık.',
      '<b>Yön B: seç, sonra toplu sor</b>: Satırlarda düğme yok. Dairenin üstüne gelince kutucuk çıkar, işaretlenen satırlar alttaki ↩ Write çubuğuyla tek seferde çip olur.</blockquote>',
      '',
      ...GOLDEN_OPTIONS,
    ].join('\n'));
    expect(out.html).not.toContain('…');
  });

  it('a report that only partly reached the phone says the rest is on the Mac', () => {
    const out = check(golden, { ...goldenOpts, report: true, reportMissed: true });
    expect(out.html).toBe([...GOLDEN_HEAD, '', ...GOLDEN_OPTIONS, '', MAC_LINE].join('\n'));
  });
});

describe('formatAskQuestion', () => {
  it('draws the title, the question, ONE sentence of why, then one block per described option', () => {
    expect(check(card, { lang: 'tr', title: 'Ödeme testi → düzeltme' }).html).toBe([
      '❓ <b>Ödeme testi → düzeltme</b>',
      'Bozuk iki ödeme testini düzelteyim mi?',
      '',
      'Ürün sağlam, test eski kalmış: önceden ödenmiş parayı saymıyor.',
      '',
      '<b>Evet, testi düzelt</b>',
      'Küçük iş, yerel commit, push yok',
      '',
      '<b>Şimdilik bırak</b>',
      'Testler kırmızı kalır',
    ].join('\n'));
  });

  it('no title: the question is the bold line, said once; neither: "Bir sorum var"', () => {
    expect(check({ question: 'Devam?' }).html).toBe('❓ <b>Devam?</b>');
    expect(check({ question: 'Devam?' }, { lang: 'tr', title: '  devam? ' }).html).toBe('❓ <b>devam?</b>');
    expect(check({ question: '' }).html).toBe('❓ <b>Bir sorum var</b>');
  });

  it('names the project that asks, escaped, on one italic line under the bold line', () => {
    expect(check({ question: 'Devam?' }, { lang: 'tr', title: 'Fiyat', project: 'kitup <dreamco>' }).html).toBe('❓ <b>Fiyat</b>\n<i>kitup &lt;dreamco&gt;</i>\nDevam?');
    expect(formatAskCardMessages([{ question: 'A?' }, { question: 'B?' }], { lang: 'tr', project: 'lina' }).every((m) => m.includes('<i>lina</i>'))).toBe(true);
  });

  it('the job that asks (D3): only without a title, its model/effort group dropped, never "soruyor"', () => {
    expect(check({ question: 'Devam?' }, { lang: 'tr', project: 'p', job: 'İş adı · plan opus/high' }).html).toBe('❓ <b>Devam?</b>\n<i>p · İş adı</i>');
    expect(check({ question: 'Devam?' }, { lang: 'tr', project: 'p', job: 'İş adı · plan opus/high', title: 'T' }).html).toBe('❓ <b>T</b>\n<i>p</i>\nDevam?');
    expect(check({ question: 'Devam?' }, { lang: 'tr', project: 'p', asker: 'Atlas', title: 'T' }).html).toBe('❓ <b>T</b>\n<i>p · Atlas</i>\nDevam?');
  });

  it('jobLabel: drops a last "word/word" group only, clips at a word boundary without "…"', () => {
    expect(jobLabel('Plan · Telegram soru · plan opus/high')).toBe('Plan · Telegram soru');
    expect(jobLabel('Rapor · TR/EN çeviri')).toBe('Rapor · TR/EN çeviri');
    expect(jobLabel('Tek parça iş')).toBe('Tek parça iş');
    const long = jobLabel(`${'x'.repeat(30)} ${'y'.repeat(60)}`);
    expect(long).toBe('x'.repeat(30));
    expect(jobLabel('ş'.repeat(100))).toBe('ş'.repeat(80));
    expect(jobLabel(undefined)).toBe('');
  });

  it('adds no empty lines for missing descriptions, and skips undescribed options', () => {
    expect(check({ question: 'Q?', options: [{ label: 'A' }, { label: 'B', description: '  ' }] }).html).toBe('❓ <b>Q?</b>');
    expect(check({ question: 'Q?', options: [{ label: 'A' }, { label: 'B', description: 'why' }] }).html).toBe('❓ <b>Q?</b>\n\n<b>B</b>\nwhy');
    expect(check({ question: 'Q?', description: 'd' }).html).toBe('❓ <b>Q?</b>\n\nd');
  });

  it('escapes every plain part once and redacts secrets (D13)', () => {
    const html = check({
      question: 'a <b> & c?',
      description: 'key sk-ant-abcdefghijklmnopqrstuvwxyz0123 "q" & <i>',
      options: [{ label: '<x>', description: '"q" & <i>' }],
    }, { lang: 'tr', title: '<t>', asker: 'iş & <l>', project: 'p' }).html;
    expect(html).toBe([
      '❓ <b>&lt;t&gt;</b>',
      '<i>p · iş &amp; &lt;l&gt;</i>',
      'a &lt;b&gt; &amp; c?',
      '',
      'key [gizli] &quot;q&quot; &amp; &lt;i&gt;',
      '',
      '<b>&lt;x&gt;</b>',
      '&quot;q&quot; &amp; &lt;i&gt;',
    ].join('\n'));
    expect(html).not.toMatch(/&amp;(?:amp|lt|gt|quot);/);
    expect(html).not.toContain('sk-ant-');
  });

  it('keeps prefix, suffix and footer in place', () => {
    expect(check({ question: 'Q?', description: 'd' }, { lang: 'tr', prefix: 'P ', suffix: ' (1/2)', footer: '<i>f</i>' }).html)
      .toBe('P ❓ <b>Q?</b> (1/2)\n\nd\n<i>f</i>');
    expect(check({ question: 'Q?' }, { lang: 'tr', title: 'T', suffix: ' (1/2)' }).html).toBe('❓ <b>T</b>\nQ? (1/2)');
  });

  it('a no-button card: one message per question, title first, footer last, labels kept', () => {
    const msgs = formatAskCardMessages([card, { question: 'İkinci?' }], { lang: 'tr', title: 'T', footer: 'F' });
    expect(msgs).toHaveLength(2);
    expect(msgs[0].startsWith('❓ <b>T</b>\nBozuk iki ödeme testini düzelteyim mi? (1/2)')).toBe(true);
    expect(msgs[0]).toContain('<b>Şimdilik bırak</b>');
    expect(msgs[0]).not.toContain('\nF');
    expect(msgs[1]).toBe('❓ <b>İkinci?</b> (2/2)\nF');
  });
});

describe('the open why (D4)', () => {
  it('"Sorun:" never ends a sentence, an apostrophe never does', () => {
    expect(sentences("Sorun: bu kırık. 17 Kas'ta karar verdin. son")).toEqual(['Sorun: bu kırık.', "17 Kas'ta karar verdin. son"]);
  });

  it('a source that opens with a list opens its first item\'s first sentence', () => {
    expect(check({ question: 'Q?', description: '- İlk madde burada. İkinci cümle.\n- İkinci madde.' }).html)
      .toBe('❓ <b>Q?</b>\n\nİlk madde burada.\n\n<blockquote expandable><b>Ayrıntı</b>\nİkinci cümle.\n\n• İkinci madde.</blockquote>');
  });

  it('a heading, code, quote or table first goes to the fold; the first text sentence opens', () => {
    expect(check({ question: 'Q?', description: '## Başlık\n\nAsıl cümle bu. Devamı var.' }).html)
      .toBe('❓ <b>Q?</b>\n\nAsıl cümle bu.\n\n<blockquote expandable><b>Ayrıntı</b>\n<b>Başlık</b>\n\nDevamı var.</blockquote>');
    const out = check({ question: 'Q?', description: '```\nkod satırı\n```\n\n> alıntı\n\nCümle bir.' });
    expect(outsideFold(out.html)).toContain('Cümle bir.');
    expect(foldOf(out.html)).toContain('<code>kod satırı</code>');
    expect(foldOf(out.html)).toContain('alıntı');
  });

  it('the Super\'s finding is the why; the description then folds', () => {
    const out = check({ question: 'Q?', description: 'Açıklama cümlesi.' }, { lang: 'tr', finding: 'Bulgu cümlesi burada. İkinci bulgu.' });
    expect(out.html).toBe('❓ <b>Q?</b>\n\nBulgu cümlesi burada.\n\n<blockquote expandable><b>Ayrıntı</b>\nİkinci bulgu.\nAçıklama cümlesi.</blockquote>');
  });

  it('a sentence over 160 is cut at its last comma within 140, the rest folded, never with "…"', () => {
    const s = `Bu cümle uzun, ${'kelime '.repeat(15)}ve virgül burada, ${'sonra '.repeat(15)}bitti.`;
    const out = check({ question: 'Q?', description: s });
    const open = out.placed.find((u) => u.place === 'open')!;
    expect(open.md.endsWith('virgül burada,')).toBe(true);
    expect(out.html).not.toContain('…');
  });

  it('a cut never falls inside a bold, code or link span', () => {
    const s = `${'kelime '.repeat(18)}**kalın bir parça burada duruyor** ${'devam '.repeat(10)}son.`;
    const out = check({ question: 'Q?', description: s });
    const open = out.placed.find((u) => u.place === 'open')!;
    expect(open.md).toBe(`${'kelime '.repeat(18)}`.trim());
    expect(foldOf(out.html)).toContain('<b>kalın bir parça burada duruyor</b>');
  });
});

describe('the options (D6)', () => {
  it('the cost sentence opens, wherever it stands; the others fold', () => {
    const out = check({ question: 'Q?', options: [{ label: 'X', description: 'Önce bu. Bedeli: iki tık. Sonra şu.' }] });
    expect(out.html).toBe('❓ <b>Q?</b>\n\n<blockquote expandable><b>Ayrıntı</b>\n<b>X</b>: Önce bu. Sonra şu.</blockquote>\n\n<b>X</b>\nBedeli: iki tık.');
  });

  it('no cost word: the first sentence opens; a long one is cut within 70', () => {
    const out = check({ question: 'Q?', options: [{ label: 'X', description: `${'uzun '.repeat(25)}bitti. İkinci.` }] });
    const open = out.placed.find((u) => u.part === 'option:0' && u.place === 'open')!;
    expect([...open.md].length).toBeLessThanOrEqual(70);
  });
});

describe('an option\'s drawing is named by its letter (owner 2026-11-11: "hangisi sade hangisi?")', () => {
  const q = { question: 'Sade hâline mi geçsin?', options: [
    { label: 'Sade hâline geçsin', description: 'Tek başlık', preview: '<div>a</div>' },
    { label: 'Şu anki gibi kalsın', preview: '<div>b</div>' },
    { label: 'Başka', description: 'Notuna yaz' },
  ] };

  it('the letter follows the option\'s place, and the caption is "A · label"', () => {
    expect([0, 1, 2].map(drawingTag)).toEqual(['A', 'B', 'C']);
    expect(drawingCaption(1, '  Şu anki\n gibi kalsın ')).toBe('B · Şu anki gibi kalsın');
  });

  it('a drawn option\'s block carries the same letter as its picture; with no note it has no block (owner 2026-11-18)', () => {
    const html = check(withDrawingNotes(q, 0, new Set(['0:0', '0:1']), 'tr')).html;
    expect(html).toBe('❓ <b>Sade hâline mi geçsin?</b>\n\n<b>A · Sade hâline geçsin</b>\nTek başlık\n\n<b>Başka</b>\nNotuna yaz');
  });

  it('the letter is left out when the label stands on it ("Yön A"), kept when the label names another ("Yön B" on drawing A)', () => {
    expect(check(withDrawingNotes({ question: 'Q?', options: [{ label: 'Yön A: x', description: 'Bedeli: y.', preview: '<p/>' }] }, 0, new Set(['0:0']), 'tr')).html)
      .toBe('❓ <b>Q?</b>\n\n<b>Yön A: x</b>\nBedeli: y.');
    expect(check(withDrawingNotes({ question: 'Q?', options: [{ label: 'Yön B: x', description: 'Bedeli: y.', preview: '<p/>' }] }, 0, new Set(['0:0']), 'tr')).html)
      .toBe('❓ <b>Q?</b>\n\n<b>A · Yön B: x</b>\nBedeli: y.');
  });

  it('a card whose options are only drawings (kitUP, 2026-11-18): the text is the question and its description, nothing else', () => {
    const kit = { question: 'Raf hangi hâliyle kalsın?', description: 'Öneri B: rakam küçük ve okunur.', options: [
      { label: 'B: küçük rakam kapağın solunda (öneri)', preview: '<img src="shots/b.png">' },
      { label: 'A: bugünkü büyük soluk rakam', preview: '<img src="shots/a.png">' },
      { label: 'C: numaralı liste sütunları', preview: '<img src="shots/c.png">' },
    ] };
    expect(check(withDrawingNotes(kit, 0, new Set(['0:0', '0:1', '0:2']), 'tr'), { lang: 'tr', suffix: ' (1/3)' }).html)
      .toBe('❓ <b>Raf hangi hâliyle kalsın?</b> (1/3)\n\nÖneri B: rakam küçük ve okunur.');
  });

  it('a drawing that did not go has no letter and says it is on the Mac, on its label line', () => {
    const html = check(withDrawingNotes(q, 0, new Set(['0:0']), 'tr')).html;
    expect(html).toContain('<b>A · Sade hâline geçsin</b>\nTek başlık');
    expect(html).toContain("<b>Şu anki gibi kalsın</b>: Çizimi Mac'te (Telegram'a çizilemedi).");
  });

  it('two options with one label: the letter follows the option that was drawn, never its label', () => {
    const two = { question: 'Hangisi?', options: [{ label: 'Kart', preview: '<p>1</p>' }, { label: 'Kart', preview: '<p>2</p>' }] };
    const html = check(withDrawingNotes(two, 0, new Set(['0:1']), 'tr')).html;
    expect(html).not.toContain('B · Kart');
    expect(html).not.toContain('A · Kart');
    expect(html).toContain("<b>Kart</b>: Çizimi Mac'te");
  });
});

describe('length (D7): folds, never cuts, the Mac line at the limit', () => {
  const long = 'Uzun bir cümle burada duruyor ve devam ediyor. '.repeat(120);
  const q = { question: 'Uzun mu?', description: long, options: Array.from({ length: 8 }, (_, i) => ({ label: `Seçenek ${i}`, description: `Bedeli: ${i}. ${long}` })) };

  it('over the limit: the fold leaves from its end, then the costs, never "…", the question and labels stay', () => {
    const out = check(q, { lang: 'tr', title: 'Başlık' });
    expect(out.fits).toBe(true);
    expect(out.html.length).toBeLessThanOrEqual(TG_TEXT_MAX);
    expect(out.html).toContain('Uzun mu?');
    expect(out.html).toContain(MAC_LINE);
    expect(out.html).not.toContain('…');
    for (let i = 0; i < 8; i++) expect(out.html).toContain(`<b>Seçenek ${i}</b>`);
    // The first option's cost stays open while only the fold had to give way.
    expect(out.placed.find((u) => u.part === 'option:0' && u.place === 'open')).toBeDefined();
  });

  it('max 400: the floor stays (head, question, Mac line), the labels go first only with buttons', () => {
    const out = check(withDrawingNotes({ ...q, options: q.options.slice(0, 3) }, 0, new Set(), 'tr'), { lang: 'tr', title: 'Başlık', max: 400 });
    expect(out.fits).toBe(true);
    expect(out.html.length).toBeLessThanOrEqual(400);
    expect(out.html.startsWith('❓ <b>Başlık</b>\nUzun mu?')).toBe(true);
    expect(out.html).toContain(MAC_LINE);
    const floor = formatAskQuestion(q, { lang: 'tr', title: 'Başlık', max: 0 });
    expect(floor.fits).toBe(false);
    expect(floor.html).toBe(`❓ <b>Başlık</b>\nUzun mu?\n\n${MAC_LINE}`);
    // The Mac-answered text path keeps its labels: it has no buttons to carry them.
    const text = formatAskQuestion(q, { lang: 'tr', title: 'Başlık', max: 0, keyboard: false });
    for (let i = 0; i < 8; i++) expect(text.html).toContain(`<b>Seçenek ${i}</b>`);
  });

  it('an uncuttable word wall is cut hard at the limit; over the message limit its rest goes behind the Mac line', () => {
    const out = check({ question: 'Q?', description: 'ç'.repeat(5000) }, { lang: 'tr', title: 'T', max: 400 });
    expect(out.fits).toBe(true);
    expect(out.html).toBe(`❓ <b>T</b>\nQ?\n\n${'ç'.repeat(WHY_MAX - 1)}…\n\n${MAC_LINE}`);
  });
});

describe('property (C3, C4, C6): seeded random cards', () => {
  let seed = 0x27c0ffee;
  const rnd = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (a: number, b: number): number => a + Math.floor(rnd() * (b - a + 1));
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)];
  const WORDS = ['satır', 'tık', 'ğüşıöç', 'Today', 'çip', '&', '<b>', '"q"', "Kas'ta", 'Bedeli:', '**kalın söz**', '`kod`', '[bağ](https://x.y)', 'düğme', 'ŞİMDİ', '17'];
  const sentence = (): string => {
    const n = int(2, 22);
    const w = Array.from({ length: n }, () => pick(WORDS));
    w[0] = w[0].replace(/^./, (c) => c.toLocaleUpperCase('tr'));
    return `${w.join(pick([' ', ' ', ', ']))}${pick(['.', '.', '!', '?'])}`;
  };
  const text = (maxLen: number): string => {
    if (maxLen === 0 || rnd() < 0.15) return '';
    const parts: string[] = [];
    let len = 0;
    const want = int(1, maxLen);
    while (len < want) {
      const kind = rnd();
      const block = kind < 0.55 ? Array.from({ length: int(1, 4) }, sentence).join(' ')
        : kind < 0.85 ? Array.from({ length: int(1, 5) }, () => `${pick(['- ', '* ', '1. '])}${sentence()}`).join('\n')
          : kind < 0.92 ? `## ${sentence()}` : kind < 0.97 ? '```\nkod 1\nkod 2\n```' : `> ${sentence()}`;
      parts.push(block);
      len += block.length;
    }
    return parts.join('\n\n').slice(0, Math.max(maxLen, 1));
  };

  it('fits means within max; not fitting only when even the floor is over; every unit placed once', () => {
    for (let n = 0; n < 160; n++) {
      const q: AskCardQuestion = {
        question: text(int(0, 1) ? 1500 : 120).replace(/\s+/g, ' ').slice(0, 1500) || 'Soru?',
        description: text(pick([0, 300, 2000])),
        options: Array.from({ length: int(1, 8) }, (_, i) => ({ label: `Seçenek ${i} ${pick(WORDS)}`.slice(0, 60), description: text(pick([0, 80, 300])) })),
      };
      const report = rnd() < 0.4;
      const opts: AskCardOpts = {
        lang: 'tr',
        title: rnd() < 0.7 ? text(200).replace(/\s+/g, ' ').slice(0, 200) : undefined,
        project: 'p',
        finding: rnd() < 0.3 ? text(1000) : undefined,
        report, reportMissed: report && rnd() < 0.5,
        keyboard: rnd() < 0.8,
        max: pick([TG_TEXT_MAX, 3800, 1900, 950, 475]),
      };
      const out = check(q, opts);
      const floor = formatAskQuestion(q, { ...opts, max: 0 }).html.length;
      if (out.fits) expect(out.html.length).toBeLessThanOrEqual(opts.max!);
      else expect(floor).toBeGreaterThan(opts.max!);
      if (floor <= opts.max!) expect(out.fits).toBe(true);
      expect(out.html).not.toContain('soruyor');
      // The formatter writes no "…" (nothing above was clipped: label <= 60, title <= 200).
      if (!`${q.question}`.includes('…')) expect(out.html).not.toContain('…');
    }
  });
});

describe('descriptions reach the senders', () => {
  it('a child AskUserQuestion keeps its title, description and option descriptions', () => {
    const pq = readPendingQuestion({
      type: 'control_request', request_id: 'r1',
      request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { title: 'Ödeme testi', questions: [card] } },
    });
    expect(pq?.title).toBe('Ödeme testi');
    expect(pq?.questions?.[0].description).toBe(card.description);
    expect(pq?.questions?.[0].options[1].description).toBe('Testler kırmızı kalır');
    expect(registryQuestions([{ question: 'Q', options: [] }])?.[0]).not.toHaveProperty('description');
  });

  it('rich questions carry the descriptions', () => {
    const [q] = richQuestionsOf([card]);
    expect(q.description).toBe(card.description);
    expect(q.options[0].description).toBe('Küçük iş, yerel commit, push yok');
  });
});

describe('reviewer notes (telegram-soru-kucukler)', () => {
  const Q = { question: 'Hangi yön?', options: [{ label: 'A', description: 'Bedeli: kısa.' }, { label: 'B', description: 'Bedeli: uzun.' }] };

  it('shortens a 140 KB text in linear time', () => {
    const sentence = 'Bu cümle uzun bir ayrıntı anlatıyor ve yine de bitmiyor, çünkü metin çok büyük. ';
    const big = sentence.repeat(Math.ceil(140_000 / sentence.length));
    const t0 = performance.now();
    const out = formatAskQuestion({ ...Q, description: big }, { lang: 'tr', title: 'T', max: 4000 });
    const ms = performance.now() - t0;
    expect(out.fits).toBe(true);
    expect(out.html.length).toBeLessThanOrEqual(4000);
    expect(ms).toBeLessThan(100);
  });

  it('keeps the "drawing on the Mac" note when the option lines are dropped', () => {
    const q = { ...Q, options: [{ label: 'A', description: `${DRAWING_ON_MAC} Bedeli: kısa.` }, { label: 'B', description: 'Bedeli: uzun.' }] };
    const big = 'Uzun bir cümle burada duruyor ve fazla yer tutuyor. '.repeat(60);
    const out = formatAskQuestion({ ...q, description: big }, { lang: 'tr', title: 'T', max: 110 });
    expect(out.html).not.toContain('<b>B</b>'); // the label lines went...
    expect(out.html).toContain(`<b>A</b>: ${DRAWING_ON_MAC}`); // ...the drawing note did not
  });

  it('cuts a space-less sentence hard at the limit, whole characters only', () => {
    const link = `https://ornek.com/${'ç'.repeat(100)}😀${'ş'.repeat(100)}`;
    const out = formatAskQuestion({ ...Q, description: link }, { lang: 'tr', title: 'T' });
    const open = out.placed.find((u) => u.place === 'open' && u.part === 'description')!;
    const cps = [...open.md];
    expect(cps.length).toBeLessThanOrEqual(WHY_MAX);
    expect(open.md.endsWith('…')).toBe(true);
    expect(open.md).not.toMatch(/[\ud800-\udbff]$|^[\udc00-\udfff]/);
    expect(out.placed.filter((u) => u.part === 'description').map((u) => u.md.replace(/…$/, '')).join('')).toBe(link);
  });

  it('keeps the line breaks of a multi-line question', () => {
    const out = formatAskQuestion({ question: 'Birinci satır\nİkinci satır\n\n\n\nÜçüncü', options: [] }, { lang: 'tr', title: 'T' });
    expect(out.html).toContain('Birinci satır\nİkinci satır\n\nÜçüncü');
  });
});
