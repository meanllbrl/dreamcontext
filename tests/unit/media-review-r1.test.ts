/**
 * Guards for the end review's round-1 classes (task hafiza-resimleri…):
 *   1 a caption write never undoes an approval made during the model call;
 *   2 a negated or questioned phrase is never an approval, and an unattended scan never replaces a set final;
 *   3 an approval never marks another product's final old through a shared generic subject;
 *   4 a subject is the same in any case (IQ / iq / İq).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captionRecord } from '../../src/lib/media/caption.js';
import { ingestSessions } from '../../src/lib/media/ingest.js';
import { approvalPhrase, mediaSearch } from '../../src/lib/media/recall.js';
import { listRecords, markCurrent, normalizeSubject, readRecord, recordPicture } from '../../src/lib/media/store.js';
import { mediaWorld, type MediaWorld } from '../helpers/media-fixtures.js';

let w: MediaWorld | null = null;
afterEach(() => { w?.cleanup(); w = null; });

describe('class 1: a caption written after the model call keeps an approval made meanwhile', () => {
  it('media current during the call survives the caption write', async () => {
    w = mediaWorld();
    const fin = w.pic('final.png');
    const rec = recordPicture(w.root, { path: fin, subjects: ['kitup-paywall'] })!.record;
    const world = w;
    const call = async () => {
      markCurrent(world.root, fin, 'kitup-paywall'); // the agent follows the nudge while Haiku runs
      return { ok: true, text: JSON.stringify({ caption: 'Kitup paywall final.', subjects: ['paywall'] }), usd: 0.0008 };
    };
    const out = await captionRecord(w.root, rec, true, { call });
    expect(out.by).toBe('haiku');
    const now = readRecord(w.root, rec.id)!;
    expect(now.status).toBe('current');
    expect(now.kept).toMatch(/^media\/files\//);
    expect(now.caption).toBe('Kitup paywall final.');
    expect(now.subjects).toEqual(['kitup-paywall', 'paywall']);
  });

  it('the words fallback after a failed call keeps it too', async () => {
    w = mediaWorld();
    const fin = w.pic('final.png');
    const rec = recordPicture(w.root, { path: fin })!.record;
    const world = w;
    const call = async () => { markCurrent(world.root, fin, 'x'); return { ok: false, text: '', usd: 0 }; };
    await captionRecord(w.root, rec, true, { call });
    expect(readRecord(w.root, rec.id)!.status).toBe('current');
    expect(readRecord(w.root, rec.id)!.captionBy).toBe('words');
  });
});

describe('class 2: negation and questions are not approvals; a set final is not replaced unattended', () => {
  it('rejects negated, questioned and unrelated phrases', () => {
    for (const t of ['bu final değil', 'bu güncel mi?', 'bu güncel değil, eskisi daha iyi', 'final bu değil', 'this is not approved', 'use this library instead', "that's not the final one", 'final bu mu']) {
      expect(approvalPhrase(t), t).toBe(false);
    }
    for (const t of ['tamam güncel bu', 'final bu', 'bu olsun', 'approved', 'go with this one']) expect(approvalPhrase(t), t).toBe(true);
  });

  it('the scan reports, never applies, an approval that would leave a subject with two current pictures', async () => {
    w = mediaWorld();
    const old = w.pic('old-final.png');
    recordPicture(w.root, { path: old, subjects: ['kitup-paywall'], caption: 'Kitup paywall.', captionBy: 'agent' });
    markCurrent(w.root, old, 'kitup-paywall');
    const next = w.pic('new.png');
    recordPicture(w.root, { path: next, subjects: ['kitup-paywall'], caption: 'Kitup paywall v2.', captionBy: 'agent' });
    const tr = join(w.project, 's.jsonl');
    writeFileSync(tr, [
      JSON.stringify({ type: 'assistant', timestamp: '2026-11-29T10:00:00Z', message: { content: [{ type: 'text', text: `![v2](${next})` }] } }),
      JSON.stringify({ type: 'user', timestamp: '2026-11-29T10:01:00Z', message: { role: 'user', content: 'final bu' } }),
    ].join('\n'));
    const r = await ingestSessions(w.root, [{ sessionId: 's', transcriptPath: tr }], { captionAllowed: false });
    expect(r.applied).toEqual([]);
    expect(r.candidates[0]!.why).toMatch(/already has a current picture/);
    const currents = listRecords(w.root).filter((x) => x.status === 'current');
    expect(currents.map((x) => x.picture)).toEqual([old]);
  });
});

describe('class 3: a shared generic subject never supersedes another product\'s final', () => {
  it('approving the kitup final keeps the IQ final current', () => {
    w = mediaWorld();
    const iq = w.pic('iq.png');
    recordPicture(w.root, { path: iq, subjects: ['iq-paywall', 'paywall'], caption: 'IQ paywall final.', captionBy: 'agent' });
    markCurrent(w.root, iq, 'iq-paywall');
    const kit = w.pic('kitup.png');
    recordPicture(w.root, { path: kit, subjects: ['kitup-paywall', 'paywall'], caption: 'Kitup paywall final.', captionBy: 'agent' });
    markCurrent(w.root, kit, 'paywall');
    const byPic = new Map(listRecords(w.root).map((r) => [r.picture, r]));
    expect(byPic.get(iq)!.status).toBe('current');
    expect(byPic.get(kit)!.status).toBe('current');
    expect(mediaSearch(w.root, 'iq paywall göster')[0]!.path).toBe(iq);
  });

  it('naming it in --drafts still supersedes it', () => {
    w = mediaWorld();
    const a = w.pic('a.png');
    recordPicture(w.root, { path: a, subjects: ['x-paywall'] });
    markCurrent(w.root, a, 'x-paywall');
    const b = w.pic('b.png');
    markCurrent(w.root, b, 'y-paywall', { drafts: [a] });
    expect(listRecords(w.root).find((r) => r.picture === a)!.status).toBe('superseded');
  });
});

describe('class 4: one subject in any case', () => {
  it('folds I/İ/ı and trims a dash left by the length cut', () => {
    expect(normalizeSubject('IQ-Paywall')).toBe('iq-paywall');
    expect(normalizeSubject('iq paywall')).toBe('iq-paywall');
    expect(normalizeSubject('KITUP')).toBe('kitup');
    expect(normalizeSubject('İzmir Şubesi')).toBe('izmir-şubesi');
    const long = `${'a'.repeat(79)}-b`;
    expect(normalizeSubject(long).endsWith('-')).toBe(false);
    expect(normalizeSubject(normalizeSubject(long))).toBe(normalizeSubject(long));
  });

  it('media current --subject IQ-Paywall supersedes drafts tagged iq-paywall', () => {
    w = mediaWorld();
    const d = w.pic('d.png');
    recordPicture(w.root, { path: d, subjects: ['iq-paywall'] });
    markCurrent(w.root, w.pic('f.png'), 'IQ-Paywall');
    expect(listRecords(w.root).find((r) => r.picture === d)!.status).toBe('superseded');
  });
});

describe('records survive text that looks like a heading', () => {
  it('a caption with a "## " line round-trips whole', () => {
    w = mediaWorld();
    const r = recordPicture(w.root, { path: w.pic('h.png'), caption: 'line one\n## Words\nline three', captionBy: 'agent', context: 'ctx' })!.record;
    const back = readRecord(w.root, r.id)!;
    expect(back.caption).toContain('line three');
    expect(back.context).toBe('ctx');
  });
});

describe('round 2 redesign: the unattended scan applies only a whole-turn approval', () => {
  it('Turkish suffixed and qualified rejections are never clear approvals', async () => {
    const { clearApproval } = await import('../../src/lib/media/recall.js');
    for (const t of ['bu final değildi', 'final bu değildi', 'bu güncel değilmiş, eskisi daha iyi', 'bu final olmaz', 'bu final olmadı', 'bu olsun dedim ama vazgeçtim', 'bu final değil', 'bu güncel mi?', 'bu final, logoyu büyütür müsün?']) {
      expect(clearApproval(t), t).toBe(false);
    }
    for (const t of ['tamam güncel bu', 'final bu', 'bu final', 'bu olsun', 'tamam, son hali bu', 'güncel olan bu', 'evet bu olsun!', 'this is the final one', 'approved', 'go with this one']) {
      expect(clearApproval(t), t).toBe(true);
    }
  });
});

describe('round 2 redesign: status belongs to a record\'s own subject', () => {
  it('approving under a generic subject leaves another product\'s drafts and their pointers alone', () => {
    w = mediaWorld();
    const iqFinal = w.pic('iq-final.png');
    const iqDraft = w.pic('iq-draft.png');
    recordPicture(w.root, { path: iqDraft, subjects: ['iq-paywall', 'paywall'] });
    recordPicture(w.root, { path: iqFinal, subjects: ['iq-paywall', 'paywall'] });
    markCurrent(w.root, iqFinal, 'iq-paywall');
    const iqOther = w.pic('iq-other.png');
    recordPicture(w.root, { path: iqOther, subjects: ['iq-paywall', 'paywall'] });
    const kit = w.pic('kitup.png');
    recordPicture(w.root, { path: kit, subjects: ['paywall'] });
    markCurrent(w.root, kit, 'paywall');
    const by = new Map(listRecords(w.root).map((r) => [r.picture, r]));
    const iqId = by.get(iqFinal)!.id;
    expect(by.get(iqFinal)!.status).toBe('current');
    expect(by.get(iqDraft)!.supersededBy).toBe(iqId);
    expect(by.get(iqOther)!.status).toBe('draft');
  });

  it('the scan never applies an approval whose subject is a single generic word', async () => {
    w = mediaWorld();
    const p = w.pic('mock.png');
    recordPicture(w.root, { path: p, subjects: ['paywall'], caption: 'A paywall mock-up.', captionBy: 'agent' });
    const tr = join(w.project, 's.jsonl');
    writeFileSync(tr, [
      JSON.stringify({ type: 'assistant', timestamp: '2026-11-29T10:00:00Z', message: { content: [{ type: 'text', text: `![m](${p})` }] } }),
      JSON.stringify({ type: 'user', timestamp: '2026-11-29T10:01:00Z', message: { role: 'user', content: 'final bu' } }),
    ].join('\n'));
    const r = await ingestSessions(w.root, [{ sessionId: 's', transcriptPath: tr }], { captionAllowed: false });
    expect(r.applied).toEqual([]);
    expect(r.candidates[0]!.why).toMatch(/too generic/);
  });
});

describe('round 3: an unattended approval stamps only its own session\'s drafts', () => {
  it('funnel A\'s "final bu" never stamps funnel B\'s drafts that share the subject name', async () => {
    w = mediaWorld();
    const bDraft = w.pic('b-quiz-draft.png');
    recordPicture(w.root, { path: bDraft, session: 's1', subjects: ['onboarding-quiz'], caption: 'Funnel B quiz draft.', captionBy: 'agent' });
    const aDraft = w.pic('a-quiz-draft.png');
    const aFinal = w.pic('a-quiz-final.png');
    recordPicture(w.root, { path: aDraft, session: 's2', subjects: ['onboarding-quiz'], caption: 'Funnel A quiz draft.', captionBy: 'agent' });
    recordPicture(w.root, { path: aFinal, session: 's2', subjects: ['onboarding-quiz'], caption: 'Funnel A quiz final.', captionBy: 'agent' });
    const tr = join(w.project, 's2.jsonl');
    writeFileSync(tr, [
      JSON.stringify({ type: 'assistant', timestamp: '2026-11-29T10:00:00Z', message: { content: [{ type: 'text', text: `![d](${aDraft})` }] } }),
      JSON.stringify({ type: 'user', timestamp: '2026-11-29T10:01:00Z', message: { role: 'user', content: 'renk değişsin' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-11-29T10:02:00Z', message: { content: [{ type: 'text', text: `![f](${aFinal})` }] } }),
      JSON.stringify({ type: 'user', timestamp: '2026-11-29T10:03:00Z', message: { role: 'user', content: 'final bu' } }),
    ].join('\n'));
    const r = await ingestSessions(w.root, [{ sessionId: 's2', transcriptPath: tr }], { captionAllowed: false });
    expect(r.applied).toHaveLength(1);
    const by = new Map(listRecords(w.root).map((x) => [x.picture, x]));
    expect(by.get(aFinal)!.status).toBe('current');
    expect(by.get(aDraft)!.status).toBe('superseded');
    expect(by.get(bDraft)!.status).toBe('draft');
    expect(by.get(bDraft)!.supersededBy).toBeUndefined();
  });

  it('the agent\'s media current still sweeps the whole subject', () => {
    w = mediaWorld();
    const d = w.pic('d.png');
    recordPicture(w.root, { path: d, session: 'other', subjects: ['kitup-paywall'] });
    markCurrent(w.root, w.pic('f.png'), 'kitup-paywall');
    expect(listRecords(w.root).find((r) => r.picture === d)!.status).toBe('superseded');
  });
});
