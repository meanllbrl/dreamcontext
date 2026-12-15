/**
 * A decision card always shows what it asks about (owner 2026-12-15: "Taslak bu kartın hemen
 * üstünde" on his phone with nothing above it, 4 times in one day). Two roots, both pinned here:
 *
 *  1. A NARRATION (words to the owner the CLI keeps as a `thinking` block on disk, its signature
 *     naming the kind `narration`) is text on every surface: the replayed transcript, the live
 *     frame, the server's "said", a child's reply. Ordinary thinking stays thinking.
 *  2. `super ask --body` carries what the answer is about INSIDE the card, and a card that points
 *     "above" / "in the tab" without one is refused naming the fix.
 *
 * Fictional words (synthetic-fixtures pattern); the signature heads mirror the CLI's real shape
 * (`08 04 12 .. 42 09 "narration"`), the rest is filler.
 */
import { describe, expect, it } from 'vitest';
import { narrationText, signatureKind, visibleBlockText } from '../../src/lib/narration.js';
import { narrationText as windowNarrationText } from '../../dashboard/src/lib/narration.js';
import { parseTranscriptHistory } from '../../src/lib/transcript-history.js';
import { assistantText } from '../../src/lib/assistant/chat-registry.js';
import { parseChatLine } from '../../dashboard/src/lib/chatProtocol.js';
import { MAX_ASK_BODY, askPointsAway, cleanAskSpec } from '../../src/lib/super/types.js';
import { buildAskBody } from '../../src/lib/super/ask-cli.js';

function signature(kind: 'narration' | 'thinking'): string {
  const head = Buffer.from([0x08, 0x04, 0x12, 0xaf, 0x0c, 0x0a, 0x11, 0x08, 0x14, 0x18, 0x02, 0x38, 0x01, 0x42, kind.length]);
  return Buffer.concat([head, Buffer.from(kind, 'latin1'), Buffer.alloc(120, 7)]).toString('base64');
}
const NARRATION = { type: 'thinking', thinking: 'The reply draft is ready: three short messages.\n\n', signature: signature('narration') };
const REASONING = { type: 'thinking', thinking: 'Let me check the template first.', signature: signature('thinking') };

describe('narration: words to the owner kept as thinking', () => {
  it('reads the kind from the signature head only', () => {
    expect(signatureKind(signature('narration'))).toBe('narration');
    expect(signatureKind(signature('thinking'))).toBe('thinking');
    expect(signatureKind('')).toBeNull();
    expect(signatureKind(undefined)).toBeNull();
    expect(signatureKind('%%%%not-base64%%%%%%')).toBeNull();
  });

  it('a narration is text, reasoning is not (server and window copies agree)', () => {
    expect(narrationText(NARRATION)).toBe('The reply draft is ready: three short messages.');
    expect(windowNarrationText(NARRATION)).toBe('The reply draft is ready: three short messages.');
    expect(narrationText(REASONING)).toBeNull();
    expect(windowNarrationText(REASONING)).toBeNull();
    expect(narrationText({ ...NARRATION, thinking: '  ' })).toBeNull();
    expect(visibleBlockText({ type: 'text', text: 'hi' })).toBe('hi');
    expect(visibleBlockText({ type: 'tool_use', id: 'x' })).toBeNull();
  });

  it('the replayed transcript draws a narration as text and keeps reasoning as thinking', () => {
    const line = JSON.stringify({ type: 'assistant', timestamp: '2026-01-05T10:00:00.000Z', message: { role: 'assistant', content: [NARRATION, REASONING] } });
    const items = parseTranscriptHistory(`${line}\n`);
    expect(items.map((i) => [i.kind, i.text])).toEqual([
      ['text', 'The reply draft is ready: three short messages.'],
      ['thinking', 'Let me check the template first.'],
    ]);
  });

  it('the server reads a narration as said (owed tracking, Telegram, chat topic)', () => {
    expect(assistantText({ type: 'assistant', message: { content: [NARRATION, { type: 'text', text: 'Card is open.' }] } }))
      .toBe('The reply draft is ready: three short messages.\nCard is open.');
    expect(assistantText({ type: 'assistant', message: { content: [REASONING] } })).toBe('');
  });

  it('the live frame of a narration is an assistant-text event', () => {
    const ev = parseChatLine(JSON.stringify({ type: 'assistant', session_id: 's', message: { role: 'assistant', content: [NARRATION] } }));
    expect(ev).toMatchObject({ kind: 'assistant-text', text: 'The reply draft is ready: three short messages.', narration: true });
    const plain = parseChatLine(JSON.stringify({ type: 'assistant', session_id: 's', message: { role: 'assistant', content: [REASONING] } }));
    expect(plain).toMatchObject({ kind: 'assistant-thinking' });
  });
});

const DRAFT = '**Message 1**\nNo need to write to the student yourself.\n\n**Message 2**\n```\nLesson planned!\nDate: 18 May 18:00\n```';

describe('super ask --body: the card carries what it asks about', () => {
  it('keeps the body whole, lines and all', () => {
    const r = cleanAskSpec({ questions: [{ question: 'Send the 2-message reply?', options: [{ label: 'Send' }, { label: 'Hold' }] }], body: `  ${DRAFT}\r\n` });
    expect(r.ok && r.spec.body).toBe(DRAFT);
  });

  it('refuses a body over the limit, never cuts it', () => {
    const r = cleanAskSpec({ questions: [{ question: 'Send?', options: [] }], body: 'x'.repeat(MAX_ASK_BODY + 1) });
    expect(r.ok).toBe(false);
    expect(cleanAskSpec({ questions: [{ question: 'Send?', options: [] }], body: 42 }).ok).toBe(false);
  });

  it('refuses a card that points above or at a tab without a body, naming --body', () => {
    const spec = (description: string) => ({ questions: [{ question: 'Hocaya 3 mesajlık cevap gönderilsin mi?', description, options: [{ label: 'Gönder' }] }] });
    for (const d of ['Taslak bu kartın hemen üstünde.', 'Taslak bu kartın üstünde duruyor.', 'The draft is right above this card.']) {
      expect(askPointsAway(spec(d))).toContain('--body');
    }
    expect(askPointsAway({ ...spec('Taslak bu kartın hemen üstünde.'), body: DRAFT })).toBeNull();
    expect(askPointsAway(spec('Gönderilince gerçek hocaya gider.'))).toBeNull();
    expect(askPointsAway(spec('Costs above 10% are flagged.'))).toBeNull();
    // Layout and comparison words are never a pointer (review: a design product asks where things go).
    for (const q of ['Arama çubuğu sekmelerin üstünde mi olsun?', 'Logo en üstte mi kalsın?', 'Kaydet düğmesi aşağıda mı dursun?',
      'Ayarlar sekmesinde yeni bir alan açayım mı?', 'Teklif bütçenin üstünde, kabul edelim mi?', 'Bu iş üstünde çalışayım mı?',
      'Should the search bar sit above the tabs?', 'Include the churn numbers in the report?', 'Musttekiler listesi kalsın mı?', 'Önizleme sekmesi eklensin mi?',
      'Hata mesajı kartın altında mı görünsün?', 'Kartın altında bir Gönder düğmesi olsun mu?', 'Kredi kartının üstündeki isim alanı zorunlu olsun mu?',
      'Önizleme paneli editörün üstünde mi olsun?', 'Should the preview sit above the editor?', 'Taslakta başlık üstte mi olsun?',
      'Önizlemeyi yeni sekmede mi açalım?', 'Taslakları listede en üstte mi gösterelim?', 'Drafts folder above Inbox in the sidebar?',
      'Taslak kaydedilince yukarıda bir bildirim çıksın mı?', 'Bu kartın üstündeki ikon kalsın mı?']) {
      expect(askPointsAway({ questions: [{ question: q, options: [{ label: 'Evet' }] }] }), q).toBeNull();
    }
  });

  it('the CLI puts --body into the card, with flags and with --json', () => {
    const flags = buildAskBody('Send the reply?', { title: 'Reply', option: ['Send::now'], body: DRAFT });
    expect((flags.ask as { body?: string }).body).toBe(DRAFT);
    const bodyOnly = buildAskBody('Send the reply?', { body: DRAFT });
    expect((bodyOnly.ask as { body?: string; questions: unknown[] }).body).toBe(DRAFT);
    const json = buildAskBody(undefined, { json: '{"questions":[{"question":"Send?","options":[]}]}', body: DRAFT });
    expect((json.ask as { body?: string }).body).toBe(DRAFT);
    expect(() => buildAskBody(undefined, { json: '-', body: '-' })).toThrow(/stdin/);
  });
});
