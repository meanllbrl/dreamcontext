/**
 * Plan hafiza-olcum-araclarla B8: the sleep packet lists a twin that differs by a Turkish suffix or a rephrasing
 * (stemmed Dice), not only word-for-word alike pairs; unrelated records and short texts stay off the list, and the
 * write door's own merge bar is untouched. Fictional records.
 */
import { describe, expect, it } from 'vitest';
import { foldRecords, recordKey, stemSimilarity, textSimilarity, type RecordEvent } from '../../src/lib/records-store.js';
import { PACKET_TWIN_MIN, PACKET_TWIN_STEM_MIN, packetRecords } from '../../src/lib/sleep-packet.js';

let n = 0;
const write = (text: string, scope = 'project'): RecordEvent => {
  n += 1;
  return { eid: `e-${n}`, id: `r-${String(n).padStart(10, '0')}`, ev: 'write', at: `2026-12-16T01:00:0${n % 10}.000Z`, by: 'agent', kind: 'fact', text, key: recordKey('fact', `${text}#${n}`), paths: [], scope, confidence: 0.6 } as RecordEvent;
};

const A1 = 'Duyuru videosunda özellikler önem sırasına göre listelenir: ekip görünümü, puanlama, yorumla eğitme';
const A2 = 'Tanıtım videosunda özellikler önem sırasıyla sıralanır: ekip görünümü, puanlama, yorum yoluyla eğitim';
const B1 = "npm'den yayın bırakıldı: acme artık npm ile dağıtılmıyor (hesap askıya alındı); doğrudan indirme ile dağıtılacak";
const B2 = 'npm üzerinden yayın durduruldu: hesap askıya alındığı için acme artık npm ile dağıtılmayacak; dağıtım doğrudan indirme yoluyla';
const C = 'Telefon uygulamasında bildirimler uygulama içinde gelir, sistem bildirimi gönderilmez';

describe('packet twins (B8)', () => {
  it('stemmed pairs reach the stem bar where word Jaccard does not', () => {
    for (const [a, b] of [[A1, A2], [B1, B2]]) {
      expect(textSimilarity(a, b)).toBeLessThan(PACKET_TWIN_MIN);
      expect(stemSimilarity(a, b)).toBeGreaterThanOrEqual(PACKET_TWIN_STEM_MIN);
    }
    expect(stemSimilarity(A1, C)).toBeLessThan(PACKET_TWIN_STEM_MIN);
  });
  it('texts under 4 stems never pair by stems', () => {
    expect(stemSimilarity('npm yayın', 'npm yayını')).toBe(0);
  });
  it('the packet lists both suffix twins, not the unrelated record, and never across scopes', () => {
    const events = [write(A1), write(A2), write(B1), write(B2), write(C), write(A1, 'person:someone')];
    const r = packetRecords(foldRecords(events), events);
    const pairs = r.twins.map((t) => [t.a, t.b].sort().join('~'));
    const id = (i: number) => events[i]!.id;
    expect(pairs).toContain([id(0), id(1)].sort().join('~'));
    expect(pairs).toContain([id(2), id(3)].sort().join('~'));
    expect(r.twins.some((t) => t.a === id(4) || t.b === id(4))).toBe(false);
    expect(r.twins.some((t) => t.a === id(5) || t.b === id(5))).toBe(false);
  });
});
