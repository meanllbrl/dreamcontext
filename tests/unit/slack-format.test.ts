import { describe, expect, it } from 'vitest';
import { markdownToSlack, slackText, splitSlack } from '../../src/lib/slack/format.js';
import { roomSystemPrompt, SLACK_FORMAT_RULE } from '../../src/lib/telegram/room-prompt.js';

const ZW = '​';
const md = (s: string) => markdownToSlack(s);

describe('markdownToSlack (slack-bicim)', () => {
  it('bold, italic, strike', () => {
    expect(md('**kalın** ve *italik* ve _italik_ ve ~~çizik~~')).toBe('*kalın* ve *italik* ve _italik_ ve ~çizik~');
    expect(md('__kalın__')).toBe('*kalın*');
    // The 18 Dec report: a Slack-style star label and a starred paragraph must stay bold, never slant.
    expect(md('- *17 Ara tam gün (UTC):* düşük\n\n*Kısmen. Düşüşün çoğu iOS kaynaklı, kalanı Android ve web tarafında.*'))
      .toBe('• *17 Ara tam gün (UTC):* düşük\n\n*Kısmen. Düşüşün çoğu iOS kaynaklı, kalanı Android ve web tarafında.*');
    // A whole sentence wrapped in underscores is not drawn italic; a short stress still is.
    expect(md('_Kısmen. Düşüşün çoğu iOS kaynaklı, kalanı Android ve web tarafında görüldü._')).toBe('Kısmen. Düşüşün çoğu iOS kaynaklı, kalanı Android ve web tarafında görüldü.');
    expect(md('bu _çok_ önemli')).toBe('bu _çok_ önemli');
    // A link's address is never touched by a mark rule.
    expect(md('[a](https://e.com/_reports/2026/december/weekly-summary-for-the-whole-team-final_)'))
      .toBe('<https://e.com/_reports/2026/december/weekly-summary-for-the-whole-team-final_|a>');
    expect(md('***ikisi***')).toBe('*_ikisi_*');
  });
  it('a mark touching a Turkish suffix keeps its boundary', () => {
    expect(md("**DAU**'da")).toBe("*DAU*'da");
    expect(md('**DAU**lar')).toBe(`*DAU*${ZW}lar`);
    expect(md('*önemli*dir')).toBe(`*önemli*${ZW}dir`);
  });
  it('a heading keeps a # that is part of a word', () => {
    expect(md('## Neden C#')).toBe('*Neden C#*');
    expect(md('## Başlık ##')).toBe('*Başlık*');
  });
  it('blank lines inside a code block are kept', () => {
    expect(md('```py\na = 1\n\n\ndef f():\n    pass\n```')).toBe('```\na = 1\n\n\ndef f():\n    pass\n```');
  });
  it('snake_case, 2*3*4 and a lone star stay as written', () => {
    expect(md('user_id ve snake_case_name')).toBe('user_id ve snake_case_name');
    expect(md('2*3*4 = 24')).toBe('2*3*4 = 24');
    expect(md('a * b')).toBe('a * b');
  });
  it('inline code is escaped, never read as marks', () => {
    expect(md('`**a** <b> & c`')).toBe('`**a** &lt;b&gt; &amp; c`');
    expect(md('çalıştır: `npm run build` sonra')).toBe('çalıştır: `npm run build` sonra');
  });
  it('a code block keeps its lines and spacing, drops the language and escapes', () => {
    const out = md('Önce:\n\n```ts\nif (a < b && c) {\n    **not bold**\n}\n```\n\nSonra.');
    expect(out).toBe('Önce:\n\n```\nif (a &lt; b &amp;&amp; c) {\n    **not bold**\n}\n```\n\nSonra.');
  });
  it('an unclosed code block is closed', () => {
    expect(md('```\nx')).toBe('```\nx\n```');
  });
  it('lists: bullets, nesting, numbers, tasks', () => {
    expect(md('- bir\n- **iki**\n  - alt\n* üç\n1. ilk\n2) ikinci\n- [ ] yap\n- [x] yapıldı'))
      .toBe('• bir\n• *iki*\n    ◦ alt\n• üç\n1. ilk\n2. ikinci\n• ☐ yap\n• ☑ yapıldı');
  });
  it('a quote stays a quote, its inside formatted', () => {
    expect(md('> **not:** dikkat\n> - madde')).toBe('> *not:* dikkat\n> • madde');
  });
  it('links: http(s) become Slack links, others stay as written', () => {
    expect(md('[rapor](https://x.example/r?a=1&b=2) ve <https://y.example>'))
      .toBe('<https://x.example/r?a=1&amp;b=2|rapor> ve <https://y.example>');
    expect(md('[kötü](javascript:alert(1))')).toBe('[kötü](javascript:alert(1))');
    expect(md('![grafik](https://x.example/g.png)')).toBe('<https://x.example/g.png|grafik>');
  });
  it('headings become bold lines, a rule a line', () => {
    expect(md('# Başlık\n\n## Alt **başlık**\n\n---\n\nmetin')).toBe('*Başlık*\n\n*Alt başlık*\n\n──────────\n\nmetin');
  });
  it('paragraph spacing survives, extra blank lines fold to one', () => {
    expect(md('bir\n\n\n\niki\nüç')).toBe('bir\n\niki\nüç');
  });
  it('a table becomes a code block', () => {
    expect(md('| Ad | Sayı |\n|---|---:|\n| Çağrı | 3 |\n\nson')).toBe('```\n| Ad | Sayı |\n| Çağrı | 3 |\n```\n\nson');
  });
  it('nothing becomes a mention or a broadcast', () => {
    const out = md('<!channel> <@U123> <https://x|y> & **<!here>**');
    expect(out).not.toMatch(/<[!@]/);
    expect(out).toContain('&lt;!channel&gt;');
    expect(out).toContain('*&lt;!here&gt;*');
  });
  it('an agent\'s own words keep Slack\'s mention forms (owner 2026-12-21)', () => {
    const own = (s: string) => markdownToSlack(s, { mentions: true });
    expect(own('Bakar mısınız <@U087FJ9FV5H> <@U07TLNQEQQL>')).toBe('Bakar mısınız <@U087FJ9FV5H> <@U07TLNQEQQL>');
    // A channel-wide ping only in a room say (`broadcast`); a routine's result keeps it escaped.
    expect(markdownToSlack('<!here> <!channel> bkz <#C0URUN|dreamco-pod>', { mentions: true, broadcast: true })).toBe('<!here> <!channel> bkz <#C0URUN|dreamco-pod>');
    expect(own('<!here> <!channel> bkz <#C0URUN|dreamco-pod>')).toBe('&lt;!here&gt; &lt;!channel&gt; bkz <#C0URUN|dreamco-pod>');
    expect(own('**<@U0CAN_X>**')).toBe('*&lt;@U0CAN_X&gt;*'); // not an id shape: stays text
    expect(own('**Sonuç** <@U0CAN>')).toBe('*Sonuç* <@U0CAN>');
    // A broadcast Slack does not have, code, and a quote never ping.
    expect(own('<!everyone> `<@U0CAN>`')).toBe('&lt;!everyone&gt; `&lt;@U0CAN&gt;`');
    expect(own('> <!channel> dedi ki <@U0CAN>')).toBe('> &lt;!channel&gt; dedi ki &lt;@U0CAN&gt;');
    expect(own('```\n<!channel>\n```')).toBe('```\n&lt;!channel&gt;\n```');
  });
  it('@Name of a channel member becomes a mention; an unknown name stays text', () => {
    const names = new Map([['mehmet', 'U01'], ['mehmet nuraydin', 'U01'], ['ilker', 'U02'], ['ali.veli', 'U03']]);
    const own = (s: string) => markdownToSlack(s, { mentions: true, names });
    expect(own('@Mehmet ve @İlker, bakın.')).toBe('<@U01> ve <@U02>, bakın.');
    expect(own('@Mehmet Nuraydın onaylar mısın')).toBe('<@U01> onaylar mısın');
    expect(own('- @ali.veli.')).toBe('• <@U03>.');
    expect(own('@Zeynep bilmiyor')).toBe('@Zeynep bilmiyor');
    // A first name and a surname that is no member's full name tags no one (never the wrong person).
    expect(own('@Mehmet Yılmaz gelsin')).toBe('@Mehmet Yılmaz gelsin');
    expect(own('@Mehmet Nuraydın Bey')).toBe('@Mehmet Nuraydın Bey');
    // Whatever the case, and dotted or dotless i: a surname that does not fit tags no one.
    expect(own('@mehmet yılmaz gelsin')).toBe('@mehmet yılmaz gelsin');
    expect(own('@MEHMET YILMAZ gelsin')).toBe('@MEHMET YILMAZ gelsin');
    expect(own('@mehmet Yılmaz gelsin')).toBe('@mehmet Yılmaz gelsin');
    // Any space in a line separates a surname: two spaces, a tab, a no-break space.
    expect(own('@Mehmet  Yılmaz gelsin')).toBe('@Mehmet  Yılmaz gelsin');
    expect(own('@Mehmet\tYılmaz')).toBe('@Mehmet\tYılmaz');
    expect(own('@Mehmet\u00a0Yılmaz gelsin')).toBe('@Mehmet\u00a0Yılmaz gelsin');
    expect(own('@Mehmet\u00a0Nuraydın\tve')).toBe('<@U01>\tve');
    // A fourth word is a surname too: a three-word member is never tagged for a longer name.
    const four = new Map([['ayşe', 'U04'], ['ayşe nur yilmaz', 'U04']]);
    expect(markdownToSlack('@Ayşe Nur Yılmaz Demir gelsin', { mentions: true, names: four })).toBe('@Ayşe Nur Yılmaz Demir gelsin');
    expect(markdownToSlack('@ayşe nur yılmaz demir', { mentions: true, names: four })).toBe('@ayşe nur yılmaz demir');
    expect(markdownToSlack('@Ayşe Nur Yılmaz bakar mısın', { mentions: true, names: four })).toBe('<@U04> bakar mısın');
    expect(own('@mehmet nuraydin, @MEHMET NURAYDIN ve @Ilker')).toBe('<@U01>, <@U01> ve <@U02>');
    // A full stop ends the name: the next sentence is not a surname.
    expect(own('@Mehmet. Yarın gel')).toBe('<@U01>. Yarın gel');
    expect(own('Tamam @Mehmet Nuraydın. Sonra')).toBe('Tamam <@U01>. Sonra');
    expect(own('mail: a@mehmet.com')).toBe('mail: a@mehmet.com');
    expect(own('`@Mehmet` ve > alıntı')).toBe('`@Mehmet` ve &gt; alıntı');
    expect(own('> @Mehmet dedi')).toBe('> @Mehmet dedi');
    // A Turkish suffix stays after the mention.
    expect(own("@Mehmet'e sordum, @İlker’in notu, @Mehmet Nuraydın'a")).toBe("<@U01>'e sordum, <@U02>’in notu, <@U01>'a");
    // An `@` inside an address is the link's, never a mention.
    expect(own('[profil](https://youtube.com/@mehmet)')).toBe('<https://youtube.com/@mehmet|profil>');
    expect(own('bkz https://medium.com/@mehmet/yazi ve x.com?u=@mehmet')).toBe('bkz https://medium.com/@mehmet/yazi ve x.com?u=@mehmet');
    expect(markdownToSlack('@Mehmet', { names })).toBe('@Mehmet'); // not the agent's words: no lookup
  });
  it('Turkish characters survive', () => {
    const t = 'Çağrı, şöyle güzel: ı İ ğ Ğ ü Ü ş Ş ö Ö ç Ç';
    expect(md(`**${t}**`)).toBe(`*${t}*`);
  });
  it('slackText still scrubs the home folder and secrets first', () => {
    expect(slackText('**yol:** /Users/someone/x', { home: '/Users/someone' })).toBe('*yol:* ~/x');
  });
});

describe('splitSlack keeps a code block whole on both sides', () => {
  it('a cut inside a code block closes and reopens it', () => {
    const code = Array.from({ length: 300 }, (_, i) => `satır ${i} ğüşiöç`).join('\n');
    const parts = splitSlack(md(`Kod:\n\n\`\`\`\n${code}\n\`\`\``), 1000);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(1000);
      expect((p.match(/^```/gm) ?? []).length % 2).toBe(0);
    }
    const lines = parts.join('\n').split('\n').filter((l) => l.startsWith('satır'));
    expect(lines).toHaveLength(300);
  });
  it('prefers a paragraph break', () => {
    const a = 'a'.repeat(600);
    const parts = splitSlack(`${a}\n\n${'b'.repeat(300)}\n${'c'.repeat(300)}`, 1000);
    expect(parts[0]).toBe(a);
  });
});

describe('the Slack room agent is told to write Markdown', () => {
  const base = { botName: 'Proje', roleLine: '', roomTitle: '#genel', brainReal: '/b' };
  it('only on Slack', () => {
    expect(roomSystemPrompt({ ...base, slack: true })).toContain(SLACK_FORMAT_RULE);
    expect(roomSystemPrompt(base)).not.toContain(SLACK_FORMAT_RULE);
  });
});
