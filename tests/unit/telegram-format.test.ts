/**
 * Super text → Telegram: 4096 split with Turkish (and emoji) intact, reply sections, dream fences
 * as "Mac'te" lines, secrets and the hands-free login token never leave (plan AC9, A6, B1, M5, W6).
 */
import { describe, it, expect } from 'vitest';
import {
  markdownToTelegramHtml, redactSecrets, scrubLoginToken, splitReplySections, splitTelegramHtml,
  stripReplyMarks, toTelegramMessages, wouldRedact, REDACTED,
} from '../../src/lib/telegram/format.js';

const TR = 'Çağrı şöyle dedi: ılık İğdır üzümü, Göçük ve Şişli. ';

/** Every part is balanced HTML: each opened tag closed in the same part. */
function balanced(part: string): boolean {
  const stack: string[] = [];
  for (const m of part.matchAll(/<(\/?)([a-z]+)[^>]*>/g)) {
    if (m[1]) { if (stack.pop() !== m[2]) return false; } else stack.push(m[2]);
  }
  return stack.length === 0;
}
const visible = (html: string): string => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

describe('4096 split', () => {
  it('Turkish survives every split, nothing lost, every part ≤ 4096', () => {
    const text = TR.repeat(400); // ~ 22 000 chars
    const parts = splitTelegramHtml(text);
    expect(parts.length).toBeGreaterThan(4);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(4096);
    expect(parts.join(' ').replace(/\s+/g, ' ').trim()).toBe(text.replace(/\s+/g, ' ').trim());
    expect(parts.join('')).not.toContain('�');
  });

  it('never cuts a surrogate pair, an entity or a tag; open tags close and reopen', () => {
    const emoji = '🦊'.repeat(3000);
    for (const p of splitTelegramHtml(emoji)) {
      expect(p.length).toBeLessThanOrEqual(4096);
      expect(/[\ud800-\udbff]$/.test(p)).toBe(false);
      expect(/^[\udc00-\udfff]/.test(p)).toBe(false);
    }
    expect(splitTelegramHtml(emoji).join('')).toBe(emoji);
    const ents = '&amp;&lt;'.repeat(1200);
    for (const p of splitTelegramHtml(ents)) expect(/&[a-z]*$/.test(p)).toBe(false);
    const bold = `<b>${TR.repeat(200)}</b>`;
    const parts = splitTelegramHtml(bold);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) { expect(balanced(p)).toBe(true); expect(p.startsWith('<b>')).toBe(true); expect(p.length).toBeLessThanOrEqual(4096); }
    const pre = `<pre><code class="language-ts">${'const ğ = 1;\n'.repeat(600)}</code></pre>`;
    for (const p of splitTelegramHtml(pre)) { expect(balanced(p)).toBe(true); expect(p.length).toBeLessThanOrEqual(4096); }
  });

  it('prefers a paragraph break', () => {
    const a = 'a'.repeat(3000);
    const b = 'b'.repeat(3000);
    expect(splitTelegramHtml(`${a}\n\n${b}`)).toEqual([a, b]);
  });

  it('a short text is one part; empty is none', () => {
    expect(splitTelegramHtml('merhaba')).toEqual(['merhaba']);
    expect(splitTelegramHtml('')).toEqual([]);
  });

  it('the whole pipeline keeps Turkish and stays within the limit', () => {
    const md = `## Özet\n\n${`- ${TR}\n`.repeat(150)}`;
    const msgs = toTelegramMessages(md, { lang: 'tr' });
    for (const m of msgs) { expect(m.length).toBeLessThanOrEqual(4096); expect(balanced(m)).toBe(true); }
    expect(visible(msgs.join(''))).toContain('İğdır');
  });
});

describe('markdown → Telegram HTML', () => {
  it('bold, italic, code, links, headings, lists, quotes, ==mark==', () => {
    const html = markdownToTelegramHtml('# Başlık\n**kalın** ve *eğik* `kod` [site](https://ornek.com/a?b=1)\n- bir\n1. iki\n> alıntı\n==önemli== ==!kırık== ==+tamam==', { lang: 'tr' });
    expect(html).toContain('<b>Başlık</b>');
    expect(html).toContain('<b>kalın</b>');
    expect(html).toContain('<i>eğik</i>');
    expect(html).toContain('<code>kod</code>');
    expect(html).toContain('<a href="https://ornek.com/a?b=1">site</a>');
    expect(html).toContain('• bir');
    expect(html).toContain('1. iki');
    expect(html).toContain('<blockquote>alıntı</blockquote>');
    expect(html).toContain('<b>önemli</b> <b>kırık</b> <b>tamam</b>');
  });

  it('escapes HTML and refuses non-web links', () => {
    const html = markdownToTelegramHtml('<script>x</script> [a](javascript:alert(1)) [b](tg://x)', { lang: 'tr' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('href="javascript');
    expect(html).not.toContain('href="tg:');
  });

  it('dream fences become one "Mac\'te" line; pin/title/checkout views vanish; code stays or goes per option', () => {
    const md = [
      'Önce',
      '```dream-html', '<div class="dc-card"><h2>Haftalık rapor</h2><script>1</script></div>', '```',
      '```dream-view', '{"type":"insight","id":"wau"}', '```',
      '```dream-view', '{"type":"pin","id":"dev","facts":[]}', '```',
      '```dream-actions', '[{"label":"a"},{"label":"b"}]', '```',
      '```mermaid', 'graph TD; A-->B', '```',
      '```ts', 'const a = 1 < 2;', '```',
    ].join('\n');
    const html = markdownToTelegramHtml(md, { lang: 'tr' });
    expect(html).toContain("<i>Mac'te: Haftalık rapor</i>");
    expect(html).toContain("<i>Mac'te: wau</i>");
    expect(html).toContain("<i>Mac'te: 2 düğme</i>");
    expect(html).toContain("<i>Mac'te: bir diyagram</i>");
    expect(html).not.toContain('dev');
    expect(html).not.toContain('<script');
    expect(html).toContain('<pre><code class="language-ts">const a = 1 &lt; 2;</code></pre>');
    expect(markdownToTelegramHtml(md, { lang: 'tr', codeFences: 'mac' })).toContain("<i>Mac'te: ts kodu</i>");
  });
});

describe('reply sections (re: marks)', () => {
  it('cuts at line-start marks outside fences and strips them', () => {
    const text = 'giriş\n<!-- re:ab12cd -->\nbirinci\n<!-- re:k3f9q0, zz99zz -->\nikinci\n```\n<!-- re:xxxxxx -->\n```';
    const s = splitReplySections(text);
    expect(s.map((x) => x.refs)).toEqual([[], ['ab12cd'], ['k3f9q0', 'zz99zz']]);
    expect(s[1].text).toBe('birinci');
    expect(s[2].text).toContain('<!-- re:xxxxxx -->');
    expect(stripReplyMarks('<!-- re:ab12cd -->\ncevap')).toBe('cevap');
    expect(markdownToTelegramHtml('<!-- re:ab12cd -->\ncevap', { lang: 'tr' })).toBe('cevap');
  });
});

describe('secrets and the login token never leave', () => {
  const secrets = [
    '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ',
    'sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345',
    'sk-proj-abcdefghijklmnopqrstuvwxyz',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'AKIAABCDEFGHIJKLMNOP',
    'AIzaSyA-abcdefghijklmnopqrstuvwxyz01234',
    'xoxb-1234567890-abcdefghij',
    'sk_live_abcdefghijklmnop',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  ];
  it('each secret shape is replaced', () => {
    for (const s of secrets) {
      const out = redactSecrets(`değer: ${s} bitti`);
      expect(out, s).not.toContain(s);
      expect(out).toContain(REDACTED);
      expect(wouldRedact(`x ${s}`)).toBe(true);
    }
    expect(redactSecrets('-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----')).toBe(REDACTED);
    expect(redactSecrets('Authorization: Bearer abcdefghijklmnop1234')).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(redactSecrets('https://u:pa55word@host.com/x')).toBe(`https://${REDACTED}@host.com/x`);
    expect(redactSecrets('https://x.com/cb?code=1&access_token=abc123')).toBe(`https://x.com/cb?code=1&access_token=${REDACTED}`);
    expect(redactSecrets('PASSWORD="hunter2hunter2"')).toContain(REDACTED);
  });

  it('ordinary Turkish prose is untouched', () => {
    const prose = 'Bugün 3 iş bitti; şifre sayfası hazır, token sayısı 1200. Kişi: @mehmet.';
    expect(redactSecrets(prose)).toBe(prose);
    expect(wouldRedact(prose)).toBe(false);
  });

  it('the hands-free login token is scrubbed from any URL', () => {
    const url = 'https://abc-def.trycloudflare.com/login?t=Zx81kQ_pp-0aB9';
    expect(scrubLoginToken(`Link: ${url} gir`)).toBe('Link: https://abc-def.trycloudflare.com/login gir');
    expect(scrubLoginToken('https://h.example/login?x=1&t=abc#f')).toBe('https://h.example/login#f');
    expect(redactSecrets(url)).not.toContain('Zx81kQ');
    for (const m of toTelegramMessages(`Telefon linki: ${url}`, { lang: 'tr' })) expect(m).not.toContain('t=Zx81kQ');
  });
});

describe('emphasis (owner, 2026-11-09: bold heads and key words reach the phone)', () => {
  const STATUS = [
    'Şu an çalışan bir iş yok. Durum şöyle:',
    '',
    'Senden beklenenler:',
    '1. Canlı funnel **senin turunu bekliyor**.',
    '2. Kurum takvimi açık.',
    '',
    'Bugün canlıya çıkanlar:',
    '- Özel Hat kopma uyarısı herkese açıldı.',
  ].join('\n');

  it('a short "Başlık:" line opening a list is bold; a sentence ending in ":" is not', () => {
    const html = markdownToTelegramHtml(STATUS, { lang: 'tr' });
    expect(html).toContain('<b>Senden beklenenler:</b>');
    expect(html).toContain('<b>Bugün canlıya çıkanlar:</b>');
    expect(html).toContain('Şu an çalışan bir iş yok. Durum şöyle:');
    expect(html).not.toContain('<b>Şu an');
    expect(html).toContain('1. Canlı funnel <b>senin turunu bekliyor</b>.');
    expect(html).toContain('• Özel Hat');
  });

  it('a "Başlık:" line inside a paragraph, or not followed by a list, stays plain', () => {
    expect(markdownToTelegramHtml('Bir cümle.\nNotlar:\n- bir', { lang: 'tr' })).not.toContain('<b>');
    expect(markdownToTelegramHtml('Notlar:\nsadece metin', { lang: 'tr' })).not.toContain('<b>');
  });

  it('bold, headings, code and links', () => {
    const html = markdownToTelegramHtml('## Durum\n**Sonuç:** hazır, `npm test` geçti, [rapor](https://example.com/r).', { lang: 'tr' });
    expect(html).toBe('<b>Durum</b>\n<b>Sonuç:</b> hazır, <code>npm test</code> geçti, <a href="https://example.com/r">rapor</a>.');
  });

  it('a <b> an agent typed is shown, never obeyed: every <, >, & escaped', () => {
    const html = markdownToTelegramHtml('Yaz <b>bunu</b> & <script>x</script>\n\nBaşlık <i>:\n- a', { lang: 'tr' });
    expect(html).toContain('Yaz &lt;b&gt;bunu&lt;/b&gt; &amp; &lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toMatch(/<[a-z/]/); // no real tag at all: the head with markup in it stays plain
    expect(visible(html)).toContain('Yaz <b>bunu</b> & <script>x</script>');
  });

  it('a long bold message splits outside every tag, each part balanced', () => {
    const md = `Senden beklenenler:\n- **${'Çok önemli kalın bir cümle. '.repeat(250)}**`;
    const parts = toTelegramMessages(md, { lang: 'tr' });
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(4096);
      expect(balanced(p)).toBe(true);
      expect(p).not.toMatch(/<[^>]*$/); // never ends inside a tag
    }
    expect(parts[0].startsWith('<b>Senden beklenenler:</b>')).toBe(true);
    expect(parts[1].startsWith('<b>')).toBe(true); // the open bold is reopened
  });
});

// The owner's screenshot (10 Nov, kitup): "okuması çok güç". A nested list arrived as one wall.
const UPSELL_MD = [
  '**İadeler: Liven parayı geri veriyor, Headway reddetti.**',
  '- **Liven:** 6,93 $\'ın tamamını iade etti, 5-7 iş günü içinde karta yatacak.',
  '- **Headway:** İade politikalarına dayanıp reddetti.',
  '',
  'Net masrafımız 13,41 $ oldu.',
  '',
  '**Upsell\'lerde ne satıyorlar:**',
  '- **Headway:** Ödemeden hemen sonra iki teklif geliyor:',
  '  - 50 çok satan kitabın infografik özetleri: ilk ay 19,99 $',
  '  - Kendini tanıma çalışma kitabı: tek seferlik 9,99 $',
  '- **Liven:** Üç teklif var:',
  '  - Yapay zekâ arkadaşı "Livie": 49,99 $',
  '  - 29,99 $\'lık ömür boyu erişim',
  'Yani ikisi de yapay zekâ ve çalışma kitabı satıyor.',
].join('\n');

describe('readable on a phone (owner 2026-11-10)', () => {
  const NB = '    ';

  it('a sub-item gets its own marker and an indent Telegram keeps; a top item keeps the bullet', () => {
    const html = markdownToTelegramHtml(UPSELL_MD, { lang: 'tr', fold: false });
    expect(html).toContain(`\n${NB}◦ 50 çok satan kitabın infografik özetleri: ilk ay 19,99 $`);
    expect(html).toContain('\n• <b>Liven:</b> Üç teklif var:');
    // No sub-item is drawn with leading ASCII spaces (Telegram trims them) or the parent's bullet.
    expect(html).not.toMatch(/\n +•/);
  });

  it('a group with sub-items is followed by a blank line, and a bold head never sticks to the line above', () => {
    const html = markdownToTelegramHtml(UPSELL_MD, { lang: 'tr', fold: false });
    expect(html).toContain(`${NB}◦ Kendini tanıma çalışma kitabı: tek seferlik 9,99 $\n\n• <b>Liven:</b>`);
    expect(html).toContain(`${NB}◦ 29,99 $'lık ömür boyu erişim\n\nYani ikisi de`);
    expect(html.startsWith('<b>İadeler: Liven parayı geri veriyor, Headway reddetti.</b>\n• <b>Liven:</b>')).toBe(true);
    expect(markdownToTelegramHtml('Giriş satırı\n## Sonuç\nTamam', { lang: 'tr', fold: false })).toBe('Giriş satırı\n\n<b>Sonuç</b>\nTamam');
  });

  it('a third level gets its own marker and a deeper indent', () => {
    expect(markdownToTelegramHtml('- a\n  - b\n    - c', { lang: 'tr', fold: false })).toBe(`• a\n${NB}◦ b\n${NB}${NB}▪ c`);
  });

  it('a long routine or member result keeps its opening paragraphs open and folds the rest into one expandable quote', () => {
    const para = (n: number) => `Paragraf ${n}: ${'Çalışma kitabı ve ömür boyu erişim satıyorlar. '.repeat(5)}`;
    const md = [1, 2, 3, 4, 5, 6].map(para).join('\n\n');
    const html = markdownToTelegramHtml(md, { lang: 'tr', fold: true });
    expect(html.startsWith('Paragraf 1:')).toBe(true);
    expect(html).toContain('\n\n<blockquote expandable>Paragraf ');
    expect(html.endsWith('</blockquote>')).toBe(true);
    // Every word is still there, in order.
    expect(html.replace(/<\/?blockquote[^>]*>/g, '')).toBe(markdownToTelegramHtml(md, { lang: 'tr', fold: false }));
  });

  it('never folds a short answer, code, or a quote', () => {
    expect(markdownToTelegramHtml('Kısa cevap.\n\nİkinci satır.', { lang: 'tr', fold: true })).not.toContain('<blockquote');
    const withCode = `${'Uzun satır burada. '.repeat(40)}\n\n${'İkinci paragraf. '.repeat(40)}\n\n\`\`\`\nnpm test\n\`\`\``;
    expect(markdownToTelegramHtml(withCode, { lang: 'tr', fold: true })).not.toContain('expandable');
  });

  it('what the Super writes him never folds, whatever its length (owner 2026-11-11): folding is opt-in', () => {
    const md = Array.from({ length: 8 }, (_, i) => `Paragraf ${i}: ${'Upsell ekranlarında çalışma kitabı satıyorlar. '.repeat(6)}`).join('\n\n');
    expect(markdownToTelegramHtml(md, { lang: 'tr' })).not.toContain('<blockquote');
    for (const part of toTelegramMessages(md, { lang: 'tr' })) expect(part).not.toContain('expandable');
  });

  it('never folds inside a code block or a quote that has a blank line in it (Telegram would refuse the nesting)', () => {
    const para = 'Bu paragraf katlamanın hemen ardından gelir ve uzundur. '.repeat(8);
    const code = `\`\`\`ts\nfunction a() { return ${'1 + '.repeat(50)}1; }\n\nfunction b() { return ${'2 + '.repeat(80)}2; }\n\`\`\``;
    for (const md of [`Şöyle değiştirdim:\n\n${code}\n\n${para}\n\n${para}`, `Alıntı:\n\n> ${'bir '.repeat(60)}\n>\n> ${'iki '.repeat(80)}\n\n${para}\n\n${para}`]) {
      const html = markdownToTelegramHtml(md, { lang: 'tr', fold: true });
      const at = html.indexOf('<blockquote expandable>');
      if (at >= 0) {
        const before = html.slice(0, at);
        expect((before.match(/<pre>|<blockquote>/g) ?? []).length).toBe((before.match(/<\/pre>|<\/blockquote>/g) ?? []).length);
        expect(html.slice(at)).not.toMatch(/<\/?pre\b|<blockquote>/);
      }
    }
  });

  it('a continuation line under a list item keeps the next sub-item at its level', () => {
    expect(markdownToTelegramHtml('- ana madde\n  devam satırı\n  - alt madde', { lang: 'tr', fold: false })).toBe(`• ana madde\n  devam satırı\n${NB}◦ alt madde`);
  });

  it('a list nested with four spaces per level reads one level deep', () => {
    expect(markdownToTelegramHtml('- a\n    - b\n        - c\n- d', { lang: 'tr', fold: false })).toBe(`• a\n${NB}◦ b\n${NB}${NB}▪ c\n\n• d`);
  });

  it('a folded answer over 4096 splits with the expandable quote reopened, Turkish intact', () => {
    const md = Array.from({ length: 20 }, (_, i) => `Bölüm ${i}: ${TR.repeat(6)}`).join('\n\n');
    const parts = toTelegramMessages(md, { lang: 'tr', fold: true });
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts.slice(1)) expect(p.startsWith('<blockquote expandable>')).toBe(true);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(4096);
    expect(parts.join('')).toContain('İğdır');
  });
});

/** The two Ege replies of the owner's screenshot (2026-11-14), written by TELEGRAM_WRITING_RULE (B2). */
const EGE_2154 = [
  "**Karakterimi Ege Fitness'a göre yeniden yazdım, onayını bekliyor** 🤙",
  '',
  '**Kim**',
  '- Ege Cinel, eski burslu basketbolcu (UNLV)',
  '- Kanal UNSATISFIED, en çok izlenen video 1,55M',
  '',
  '**Aldım** (14 video okudum)',
  '- Açılış/kapanış sloganları, kanka/abicim dili, TR-EN karışık',
  '> **Ege Fitness**',
  '> Hayat bir maç. Yenilgiyi kabul ederim, denememeyi asla.',
  '',
  '**Almadım**',
  '- Hakaret, "it gibi çalış"',
  '- Uykuyu kısmak: dizin ve 30 dk kuralın izin vermez',
  '',
  '**Senden**',
  '- AI Team sayfasında yeni soulu onayla',
  '',
  'Haydi bakalım: bugün tartı + A seansı. Ege Fitness out, peace.',
].join('\n');
const EGE_2203 = [
  '**Evet kanka, şu an izliyorum** 🤙',
  '',
  '**Şu an**',
  '- 25 Eylül vlogundayım',
  '',
  "**Kuyrukta 8 video** (14 Kasım'a kadar)",
  '- Motor turu, kamp',
  '- Olympia Talha sırt antrenmanı',
  '- "Kendi yolunu nasıl bulursun"',
  '',
  '**Sonra**',
  '- Karakter analizini güncelleyip buraya yazarım',
  '> **Ayrıntı**',
  "> Paralel koşu 21:59'da başladı, son dönem videolarının altyazısını çekiyor. Bitince yeni soul yine AI Team'de onayına düşer.",
  '',
  'Haydi bakalım.',
].join('\n');

describe('B2: every element with one job (owner 2026-11-14)', () => {
  it('a list never glues to the sentences around it, the screenshot wall included', () => {
    expect(markdownToTelegramHtml('Selam Mehmet, Ege burada.\n- Tartı verisi yok\n- Bugün: A seansı\nBu ilk keşif seansı.', { lang: 'tr' }))
      .toBe('Selam Mehmet, Ege burada.\n\n• Tartı verisi yok\n• Bugün: A seansı\n\nBu ilk keşif seansı.');
  });

  it('a line that leads into its list keeps it: a colon, or a bold head with a note beside it', () => {
    expect(markdownToTelegramHtml('Paralel koşu sürüyor.\nKuyrukta 8 video var:\n- a\n- b', { lang: 'tr' })).toBe('Paralel koşu sürüyor.\nKuyrukta 8 video var:\n• a\n• b');
    expect(markdownToTelegramHtml('**Aldım** (14 video)\n- a', { lang: 'tr' })).toBe('<b>Aldım</b> (14 video)\n• a');
  });

  it('a quote opening with **Ayrıntı** opens folded; a speaker quote stays open', () => {
    expect(markdownToTelegramHtml('> **Ayrıntı**\n> uzun detay', { lang: 'tr' })).toBe('<blockquote expandable><b>Ayrıntı</b>\nuzun detay</blockquote>');
    expect(markdownToTelegramHtml('> **Details**\n> long detail', { lang: 'tr' })).toContain('<blockquote expandable>');
    expect(markdownToTelegramHtml('> **Ege Fitness**\n> Hayat bir maç.', { lang: 'tr' })).toBe('<blockquote><b>Ege Fitness</b>\nHayat bir maç.</blockquote>');
    // A lone head with nothing under it is no fold.
    expect(markdownToTelegramHtml('> **Ayrıntı**', { lang: 'tr' })).toBe('<blockquote><b>Ayrıntı</b></blockquote>');
  });

  it('code and a command block reach the phone as code', () => {
    expect(markdownToTelegramHtml('- `_dream_context/tmp/rapor.html`', { lang: 'tr' })).toBe('• <code>_dream_context/tmp/rapor.html</code>');
    expect(markdownToTelegramHtml("Mac'te kur:\n```bash\nnpm i -g ./x.tgz\n```", { lang: 'tr' })).toBe("Mac'te kur:\n<pre><code class=\"language-bash\">npm i -g ./x.tgz</code></pre>");
  });

  it('a table becomes one bullet per row (Telegram draws none)', () => {
    expect(markdownToTelegramHtml('| Ürün | Fiyat | Dönem |\n|---|---|---|\n| Liven | 19,99 $ | ay |\n| Headway | 9,99 $ | hafta |', { lang: 'tr' }))
      .toBe('• Liven: Fiyat 19,99 $ · Dönem ay\n• Headway: Fiyat 9,99 $ · Dönem hafta');
  });

  it('the two Ege replies draw as the agreed B2 look', () => {
    const a = markdownToTelegramHtml(EGE_2154, { lang: 'tr' });
    expect(a.startsWith("<b>Karakterimi Ege Fitness'a göre yeniden yazdım, onayını bekliyor</b> 🤙\n\n<b>Kim</b>\n• Ege Cinel")).toBe(true);
    expect(a).toContain('<b>Aldım</b> (14 video okudum)\n• Açılış');
    expect(a).toContain('<blockquote><b>Ege Fitness</b>\nHayat bir maç. Yenilgiyi kabul ederim, denememeyi asla.</blockquote>\n\n<b>Almadım</b>');
    expect(a.endsWith('• AI Team sayfasında yeni soulu onayla\n\nHaydi bakalım: bugün tartı + A seansı. Ege Fitness out, peace.')).toBe(true);
    const b = markdownToTelegramHtml(EGE_2203, { lang: 'tr' });
    expect(b).toContain('<b>Sonra</b>\n• Karakter analizini güncelleyip buraya yazarım\n<blockquote expandable><b>Ayrıntı</b>\nParalel koşu');
    expect(b.endsWith('</blockquote>\n\nHaydi bakalım.')).toBe(true);
    for (const html of [a, b]) expect(splitTelegramHtml(html)).toHaveLength(1);
  });
});

describe('local links never reach the phone as markup', () => {
  it('a link to a local file shows its label only', () => {
    const md = 'Hazır: [Super ekranı v3 videosu](_dream_context/tmp/super/super-jakob-v3/super-jakob-v3-tg.mp4) aşağıda.';
    const out = markdownToTelegramHtml(md, { lang: 'tr', blocks: 'hub' });
    expect(out).toBe('Hazır: Super ekranı v3 videosu aşağıda.');
    expect(out).not.toContain('](');
    expect(out).not.toContain('_dream_context/');
  });
  it('absolute, file: and spaced paths too', () => {
    for (const t of ['/Users/x/a.png', 'file:///Users/x/a.png', '<docs/my file.pdf>', '#bolum']) {
      expect(markdownToTelegramHtml(`[Şu dosya](${t})`, { lang: 'tr' })).toBe('Şu dosya');
    }
  });
  it('an https link stays a link', () => {
    expect(markdownToTelegramHtml('[site](https://example.com/a)', { lang: 'tr' })).toBe('<a href="https://example.com/a">site</a>');
  });
  it('a local picture leaks no path in the text', () => {
    const out = markdownToTelegramHtml('Bak ![ekran](tmp/ekran.png) şuna', { lang: 'tr', blocks: 'hub' });
    expect(out).not.toContain('tmp/ekran.png');
    expect(out).not.toContain('](');
  });
  it('a link written in backticks stays as written', () => {
    expect(markdownToTelegramHtml('`[a](docs/a.md)`', { lang: 'tr' })).toBe('<code>[a](docs/a.md)</code>');
  });
});
