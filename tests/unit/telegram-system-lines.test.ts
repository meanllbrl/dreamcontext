import { describe, it, expect } from 'vitest';
import { closedCardHtml, cardAbout, CLOSED_CARD_MAX, voiceEchoHtml, statusLineHtml, noticeHtml, NOTICE_EMOJI, SILENT, STATUS_NAME_MAX, VOICE_ECHO_MAX } from '../../src/lib/telegram/system-lines.js';
import { telegramHtmlToPlain } from '../../src/lib/telegram/format.js';
import { LINES } from '../../src/server/telegram/hub.js';
import { HF_LINES } from '../../src/server/telegram/handsfree.js';
import { CMD_LINES } from '../../src/server/telegram/commands.js';
import { RUN_LINES } from '../../src/server/telegram/runs.js';
import { PHONE_LINES } from '../../src/server/telegram/present.js';
import { SAVE_LINES } from '../../src/lib/telegram/inbound.js';

describe('telegram system lines', () => {
  it('voice echo is one folded quote led by its label (owner 2026-11-21: collapsible, small when closed)', () => {
    expect(voiceEchoHtml('merhaba\n dünya', 'tr')).toBe('<blockquote expandable>🎙 <i>Duyduğum:</i> merhaba dünya</blockquote>');
  });
  it('voice echo escapes markup and cuts a very long transcript', () => {
    expect(voiceEchoHtml('a <b> & c', 'tr')).toContain('a &lt;b&gt; &amp; c');
    const long = voiceEchoHtml('x'.repeat(VOICE_ECHO_MAX + 500), 'tr');
    expect(long.length).toBeLessThan(VOICE_ECHO_MAX + 100);
  });
  it('voice echo plain fallback keeps order, no tags', () => {
    expect(telegramHtmlToPlain(voiceEchoHtml('a <b> & c', 'tr'))).toBe('🎙 Duyduğum: a <b> & c');
  });
  it('status row: icon, italic name, status word, no bold', () => {
    const h = statusLineHtml('running', 'UA Testler: manuel testler', undefined, 'tr');
    expect(h).toBe('⏳ <i>UA Testler: manuel testler</i> · çalışıyor');
    expect(h).not.toContain('<b>');
  });
  it('status row covers done and stuck, with a note', () => {
    expect(statusLineHtml('done', 'Paywall', undefined, 'tr')).toBe('✅ <i>Paywall</i> · bitti');
    expect(statusLineHtml('waiting', 'Paywall', 'izin bekliyor', 'tr')).toBe('✋ <i>Paywall</i> · seni bekliyor · izin bekliyor');
  });
  it('status row truncates a long name to one line with an ellipsis and escapes it', () => {
    const h = statusLineHtml('running', `${'ç'.repeat(80)}\n<x>`, undefined, 'tr');
    expect(h).toContain('…</i>');
    expect(h).not.toContain('\n');
    expect(Array.from(h.match(/<i>(.*)<\/i>/)![1]).length).toBeLessThanOrEqual(STATUS_NAME_MAX);
    expect(statusLineHtml('running', '<x> & y', undefined, 'tr')).toContain('&lt;x&gt; &amp; y');
  });
  it('status row plain fallback is readable', () => {
    expect(telegramHtmlToPlain(statusLineHtml('stuck', 'A & B', undefined, 'tr'))).toBe('⚠ A & B · takıldı');
  });
  it('status rows are sent silently', () => {
    expect(SILENT).toEqual({ disable_notification: true });
  });

  describe('notice: meaning emoji first, one italic sentence', () => {
    const kinds = [['info', 'ℹ️'], ['warn', '⚠️'], ['file', '📎'], ['phone', '📱'], ['access', '🔒'], ['wait', '⏳']] as const;
    for (const [kind, emoji] of kinds) {
      it(`${kind} → ${emoji}`, () => {
        expect(NOTICE_EMOJI[kind]).toBe(emoji);
        expect(noticeHtml(kind, 'Bir şey oldu.')).toBe(`${emoji} <i>Bir şey oldu.</i>`);
        expect(telegramHtmlToPlain(noticeHtml(kind, 'A & B'))).toBe(`${emoji} A & B`);
      });
    }
    it('escapes markup and keeps it on one line', () => {
      expect(noticeHtml('info', 'a <b>\n  c')).toBe('ℹ️ <i>a &lt;b&gt; c</i>');
    });
  });

  describe('every fixed line is one plain sentence with no emoji of its own and no old "back" note', () => {
    const fixed: string[] = [
      LINES.tr.superOff, LINES.tr.cannotOpen, LINES.tr.notWritten, LINES.tr.writtenNotDone, LINES.tr.unknownCommand, LINES.tr.conflict, LINES.tr.tamper, LINES.tr.endedSilent,
      LINES.tr.bound('Ali'), LINES.tr.unbound(),
      HF_LINES.tr.macOn, HF_LINES.tr.notSetup, HF_LINES.tr.telegramOn, HF_LINES.tr.linkOn('https://a.trycloudflare.com'), HF_LINES.tr.newLink('https://a.trycloudflare.com'),
      HF_LINES.tr.notOn, HF_LINES.tr.ended('telefon bağlantısı koptu', true), HF_LINES.tr.battery, HF_LINES.tr.heat, HF_LINES.tr.noGrant,
      // A button caption (`*Btn`) is a glyph and a word, not a sentence: the agenda's own buttons.
      ...Object.entries(CMD_LINES.tr).filter(([k]) => !k.endsWith('Btn')).map(([, v]) => (typeof v === 'function' ? v('x') : v)),
      RUN_LINES.tr.noPhone, RUN_LINES.tr.refused, RUN_LINES.tr.secretHere, PHONE_LINES.tr.starting, PHONE_LINES.tr.offer, SAVE_LINES.tr.tooLarge,
    ];
    it('no embedded emoji (the helper adds it) and no newline', () => {
      for (const l of fixed) {
        expect(l, l).not.toMatch(/\n/);
        expect(l, l).not.toMatch(/\p{Extended_Pictographic}/u);
      }
    });
    it('the unprompted "back at the Mac" notes are gone', () => {
      expect('back' in LINES.tr).toBe(false);
      expect('back' in HF_LINES.tr).toBe(false);
    });
    it('the old "başka yerden açık; telefon linki Mac\'te" wording is gone', () => {
      for (const l of fixed) expect(l).not.toMatch(/başka yerden/);
    });
  });
});

describe('permission prompt (one shape for the Super and its jobs)', () => {
  it('puts the ask in bold on its own line, the job under it, then the command', async () => {
    const { permissionHtml } = await import('../../src/lib/telegram/system-lines.js');
    expect(permissionHtml('Bash', 'npm test', 'Ödeme testlerini düzelt', 'tr')).toBe('🔐 <b>İzin istiyor: Bash</b>\n<i>Ödeme testlerini düzelt</i>\n<pre>npm test</pre>');
    expect(permissionHtml('Bash', 'a < b', undefined, 'tr')).toBe('🔐 <b>İzin istiyor: Bash</b>\n<pre>a &lt; b</pre>');
    expect(permissionHtml('Bash', 'x', 'iş · uzun', 'tr')).not.toContain('· İzin');
    expect(permissionHtml('Bash', 'x', `${'i'.repeat(50)} sk-ant-api03-${'C'.repeat(40)}`, 'tr')).not.toContain('sk-ant');
  });
  it('a closed card is one line of at most 60 visible characters, Turkish intact (telegram-sade, Doc C3)', () => {
    const html = closedCardHtml('✓ Cevaplandı: Yeşil', cardAbout('❓ <b>Hangi renk?</b>\nMor mu, yeşil mi?'));
    expect(html).toBe('<b>✓ Cevaplandı: Yeşil</b> · <i>Hangi renk?</i>');
    const long = closedCardHtml(`✓ Cevaplandı: ${'Çok uzun bir cevap şöyle ğüşıöç '.repeat(4)}`, 'İçerik üretim hattı nasıl kurulsun?');
    expect(long).not.toContain('\n');
    expect(Array.from(telegramHtmlToPlain(long)).length).toBeLessThanOrEqual(CLOSED_CARD_MAX);
    expect(telegramHtmlToPlain(long)).toContain('ğüşıöç');
    expect(closedCardHtml('Bu kart kapandı', 'a < b & "c"')).toBe('<b>Bu kart kapandı</b> · <i>a &lt; b &amp; &quot;c&quot;</i>');
    expect(closedCardHtml(`✓ Cevaplandı: sk-ant-api03-${'C'.repeat(40)}`)).not.toContain('sk-ant-api03-CCCC');
  });
});
