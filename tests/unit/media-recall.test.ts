/**
 * Picture recall measurement (task hafiza-resimleri…): the owner's scenario, before and after.
 *
 * Before = what recall can do without a version record: (a) today's product has no picture record
 * at all, so nothing comes back; (b) even with captions alone (a picture "meaning"), the drafts look
 * like the final and a draft ranks first. After = the approved final comes back FIRST and every
 * draft is printed only as "eski, geçerli olan: <final>". Guarded here so it never regresses.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { CORPUS_TYPES, buildCorpus } from '../../src/lib/recall.js';
import { mediaSearch, picturesBlock, pictureIntent, approvalPhrase, statusLabel } from '../../src/lib/media/recall.js';
import { listRecords, markCurrent, recordPicture, readRecord } from '../../src/lib/media/store.js';
import { LATER_QUERY, PAYWALL_DRAFTS, PAYWALL_FINAL, mediaWorld, type MediaWorld } from '../helpers/media-fixtures.js';

let w: MediaWorld | null = null;
afterEach(() => { w?.cleanup(); w = null; });

function seed(world: MediaWorld): { drafts: string[]; final: string } {
  const drafts: string[] = [];
  let t = Date.parse('2026-11-20T10:00:00Z');
  for (const d of PAYWALL_DRAFTS) {
    const p = world.pic(d.name);
    recordPicture(world.root, { path: p, source: 'agent', session: 's1', caption: d.caption, captionBy: 'agent', subjects: d.subjects, at: new Date(t += 60_000).toISOString() });
    drafts.push(p);
  }
  // The final is the OLDEST-looking one by caption length and NOT the newest file: recency must not decide.
  const final = world.pic(PAYWALL_FINAL.name);
  recordPicture(world.root, { path: final, source: 'agent', session: 's1', caption: PAYWALL_FINAL.caption, captionBy: 'agent', subjects: PAYWALL_FINAL.subjects, at: new Date(t += 60_000).toISOString() });
  return { drafts, final };
}

describe("owner's scenario: one funnel, four paywall drafts, the approved final", () => {
  it('before, no picture record (today): recall returns no picture at all', () => {
    w = mediaWorld();
    for (const d of PAYWALL_DRAFTS) w.pic(d.name);
    w.pic(PAYWALL_FINAL.name);
    expect(mediaSearch(w.root, LATER_QUERY)).toEqual([]);
  });

  it('before, captions without a version record: a draft comes back first', () => {
    w = mediaWorld();
    const { final } = seed(w);
    const hits = mediaSearch(w.root, LATER_QUERY);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.path).not.toBe(final);
    const rank = hits.findIndex((h) => h.path === final);
    // eslint-disable-next-line no-console
    console.log(`[media eval] before (captions only): final at rank ${rank < 0 ? 'none' : rank + 1} of ${hits.length}, top-1 = ${hits[0]!.path.split('/').pop()}`);
  });

  it('after the approval: the final is first and every draft names it as the current one', () => {
    w = mediaWorld();
    const { drafts, final } = seed(w);
    const res = markCurrent(w.root, final, 'northwind-paywall');
    expect(res.superseded.map((r) => r.picture).sort()).toEqual([...drafts].sort());
    const hits = mediaSearch(w.root, LATER_QUERY, { topK: 5 });
    expect(hits[0]!.path).toBe(final);
    expect(hits[0]!.record.status).toBe('current');
    expect(statusLabel(hits[0]!)).toBe('GEÇERLİ');
    for (const h of hits.slice(1)) {
      expect(h.record.status).toBe('superseded');
      expect(statusLabel(h)).toBe(`eski, geçerli olan: ${h.current!.display}`);
      expect(h.current!.path).toBe(final);
      expect(h.current!.display).toBe('_dream_context/tmp/agent-drops/paywall-final.png');
    }
    const block = picturesBlock(hits)!;
    expect(block.indexOf('paywall-final.png')).toBeLessThan(block.indexOf('eski'));
    // eslint-disable-next-line no-console
    console.log(`[media eval] after: final at rank 1 of ${hits.length}; drafts marked old: ${hits.slice(1).length}/${hits.length - 1}`);
  });

  it('a query that only a draft matches still brings the current picture, first', () => {
    w = mediaWorld();
    const { final } = seed(w);
    markCurrent(w.root, final, 'northwind-paywall');
    const hits = mediaSearch(w.root, 'paywall timer göster');
    expect(hits[0]!.path).toBe(final);
    expect(hits[0]!.viaDraft).toBe(true);
    expect(hits[1]!.record.status).toBe('superseded');
  });

  it('a later approval of another picture moves "current" there, and back', () => {
    w = mediaWorld();
    const { drafts, final } = seed(w);
    markCurrent(w.root, final, 'northwind-paywall');
    markCurrent(w.root, drafts[1]!, 'northwind-paywall');
    const all = listRecords(w.root);
    expect(all.filter((r) => r.status === 'current').map((r) => r.picture)).toEqual([drafts[1]]);
    expect(all.find((r) => r.picture === final)!.supersededBy).toBe(all.find((r) => r.picture === drafts[1])!.id);
    markCurrent(w.root, final, 'northwind-paywall');
    expect(listRecords(w.root).filter((r) => r.status === 'current').map((r) => r.picture)).toEqual([final]);
  });

  it('the approved picture is kept in the brain; drafts are not copied', () => {
    w = mediaWorld();
    const { final } = seed(w);
    const res = markCurrent(w.root, final, 'northwind-paywall');
    expect(res.current.kept).toMatch(/^media\/files\/[0-9a-f]{12}\.png$/);
    expect(readRecord(w.root, res.current.id)!.kept).toBe(res.current.kept);
    expect(res.superseded.every((r) => !r.kept)).toBe(true);
  });

  it('a question that is not about a picture shows none (one shared word is not enough)', () => {
    w = mediaWorld();
    const { final } = seed(w);
    markCurrent(w.root, final, 'northwind-paywall');
    expect(mediaSearch(w.root, 'paywall fiyatını yüzde on düşür')).toEqual([]);
  });
});

describe('no regression: pictures stay out of the main recall corpus', () => {
  it('CORPUS_TYPES has no media, and a vault with picture records builds the same corpus', () => {
    expect(CORPUS_TYPES).not.toContain('media');
    w = mediaWorld();
    const before = buildCorpus(w.root).length;
    const { final } = seed(w);
    markCurrent(w.root, final, 'northwind-paywall');
    expect(buildCorpus(w.root).length).toBe(before);
  });
});

describe('intent and approval words', () => {
  it('reads a picture ask in Turkish and English', () => {
    for (const q of ["paywall'u göster", 'o ekran görüntüsü', 'show me the paywall', 'görseli at']) expect(pictureIntent(q)).toBe(true);
    expect(pictureIntent('fiyatı düşür')).toBe(false);
  });
  it('reads an explicit approval, not a passing ok', () => {
    for (const t of ['tamam güncel bu', 'final bu', 'bu olsun', 'tamam, son hali bu', "this is the final one", 'go with this one']) expect(approvalPhrase(t)).toBe(true);
    for (const t of ['tamam', 'ok devam', 'bunu düzelt', 'güncel değil bu']) expect(approvalPhrase(t)).toBe(false);
  });
});
