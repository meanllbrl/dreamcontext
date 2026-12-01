/**
 * Picture records (task hafiza-resimleri…): one record per picture bytes, described once, safe paths,
 * and the transcript scan that records sightings and applies only explicit approvals.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captionAllowed, captionRecord, parseCaption } from '../../src/lib/media/caption.js';
import { ingestSessions } from '../../src/lib/media/ingest.js';
import { promptPictures } from '../../src/lib/media/prompt.js';
import { agentPictureRefs, ownerPictureRefs, parseTranscriptPictures } from '../../src/lib/media/scan.js';
import { listRecords, markCurrent, readPictureFile, recordPicture } from '../../src/lib/media/store.js';
import { fakePng, mediaWorld, type MediaWorld } from '../helpers/media-fixtures.js';

let w: MediaWorld | null = null;
afterEach(() => { w?.cleanup(); w = null; });

const okCall = (caption: string, subjects: string[]) => {
  let calls = 0;
  const call = async () => { calls++; return { ok: true, text: JSON.stringify({ caption, subjects }), usd: 0.0008 }; };
  return { call, count: () => calls };
};

describe('records', () => {
  it('the same bytes are one record wherever seen; a second sighting adds its words, keeps the first time', () => {
    w = mediaWorld();
    const a = w.pic('a.png', 'same');
    const b = w.pic('copy-of-a.png', 'same');
    const r1 = recordPicture(w.root, { path: a, context: 'ilk paywall', at: '2026-11-01T00:00:00Z' })!;
    const r2 = recordPicture(w.root, { path: b, context: 'aynı resim tekrar' })!;
    expect(r1.created).toBe(true);
    expect(r2.created).toBe(false);
    expect(listRecords(w.root)).toHaveLength(1);
    expect(r2.record.taken).toBe('2026-11-01T00:00:00Z');
    expect(r2.record.context).toContain('ilk paywall');
    expect(r2.record.context).toContain('aynı resim tekrar');
  });

  it('refuses a symlinked picture, a non-image, an empty file and a path outside the allowed folders', () => {
    w = mediaWorld();
    const real = w.pic('real.png');
    const link = join(w.drops, 'link.png');
    symlinkSync(real, link);
    expect(readPictureFile(w.root, link)).toBeNull();
    const txt = join(w.drops, 'not.png');
    writeFileSync(txt, 'hello');
    expect(readPictureFile(w.root, txt)).toBeNull();
    const empty = join(w.drops, 'empty.png');
    writeFileSync(empty, '');
    expect(readPictureFile(w.root, empty)).toBeNull();
    expect(readPictureFile(w.root, '/etc/hosts')).toBeNull();
    expect(readPictureFile(w.root, real)).not.toBeNull();
  });

  it('never reads a symlinked record file', () => {
    w = mediaWorld();
    const r = recordPicture(w.root, { path: w.pic('x.png') })!;
    const media = join(w.root, 'media');
    const outside = join(w.project, 'outside.md');
    writeFileSync(outside, '---\npicture: /x.png\nhash: abc\n---\n');
    symlinkSync(outside, join(media, 'aaaaaaaaaaaa.md'));
    expect(listRecords(w.root).map((x) => x.id)).toEqual([r.record.id]);
  });

  it('markCurrent needs a subject and a readable picture', () => {
    w = mediaWorld();
    const p = w.pic('p.png');
    expect(() => markCurrent(w!.root, p, '  ')).toThrow(/subject/);
    expect(() => markCurrent(w!.root, join(w!.drops, 'missing.png'), 'paywall')).toThrow(/no picture/);
  });
});

describe('caption: once per picture, only where the recall mode lets it leave the Mac', () => {
  it('describes once and reuses the record (no second model call for the same bytes)', async () => {
    w = mediaWorld();
    const fake = okCall('A purple paywall with three price cards.', ['paywall']);
    const rec = recordPicture(w.root, { path: w.pic('p.png', 'k') })!.record;
    const first = await captionRecord(w.root, rec, true, { call: fake.call });
    expect(first.by).toBe('haiku');
    expect(first.record.captionUsd).toBe(0.0008);
    expect(first.record.subjects).toContain('paywall');
    const again = recordPicture(w.root, { path: w.pic('p-copy.png', 'k') })!.record;
    const second = await captionRecord(w.root, again, true, { call: fake.call });
    expect(second.by).toBe('cached');
    expect(fake.count()).toBe(1);
  });

  it('raw and off recall modes, and DREAMCONTEXT_MEDIA_CAPTION=0, never call the model', async () => {
    expect(captionAllowed('raw')).toBe(false);
    expect(captionAllowed('off')).toBe(false);
    expect(captionAllowed('haiku')).toBe(true);
    expect(captionAllowed('hybrid', { DREAMCONTEXT_MEDIA_CAPTION: '0' })).toBe(false);
    w = mediaWorld();
    const fake = okCall('x', []);
    const rec = recordPicture(w.root, { path: w.pic('Screenshot_paywall.png') })!.record;
    const out = await captionRecord(w.root, rec, false, { call: fake.call });
    expect(fake.count()).toBe(0);
    expect(out.by).toBe('words');
    expect(out.record.caption).toContain('paywall');
  });

  it('an unusable answer falls back to words and is retried by a later run', async () => {
    w = mediaWorld();
    const rec = recordPicture(w.root, { path: w.pic('p.png') })!.record;
    const bad = await captionRecord(w.root, rec, true, { call: async () => ({ ok: true, text: 'no json', usd: 0.0004 }) });
    expect(bad.by).toBe('words');
    const good = okCall('Paywall.', ['paywall']);
    const fixed = await captionRecord(w.root, bad.record, true, { call: good.call });
    expect(fixed.by).toBe('haiku');
  });

  it('parses the JSON answer and normalizes subjects', () => {
    expect(parseCaption('```json\n{"caption":"A screen.","subjects":["Kitup Paywall","paywall"]}\n```')).toEqual({ caption: 'A screen.', subjects: ['kitup-paywall', 'paywall'] });
    expect(parseCaption('nothing')).toBeNull();
  });
});

describe('transcript scan', () => {
  const line = (o: Record<string, unknown>): string => JSON.stringify(o);
  const user = (text: string, ts: string) => line({ type: 'user', timestamp: ts, message: { role: 'user', content: text } });
  const agent = (text: string, ts: string, cwd: string) => line({ type: 'assistant', timestamp: ts, cwd, message: { role: 'assistant', content: [{ type: 'text', text }] } });

  it('finds owner picture lines, bare drop paths and the agent\'s ![…](path) pictures', () => {
    expect(ownerPictureRefs('[Picture 1: /tmp/a.png]\nbu paywall\n/tmp/b.jpg', '/p')).toEqual(['/tmp/a.png', '/tmp/b.jpg']);
    expect(agentPictureRefs('işte: ![paywall v2](tmp/v2.png) ve [link](x.md)', '/p')).toEqual([{ path: '/p/tmp/v2.png', alt: 'paywall v2' }]);
  });

  it('applies an explicit approval of the one picture the agent just showed; earlier same-subject pictures become old', async () => {
    w = mediaWorld();
    const v1 = w.pic('v1.png');
    const v2 = w.pic('v2.png');
    const fin = w.pic('final.png');
    const tr = join(w.project, 's.jsonl');
    writeFileSync(tr, [
      user('kitup funnel için paywall yap', '2026-11-29T10:00:00Z'),
      agent(`İlk deneme: ![paywall v1](${v1})`, '2026-11-29T10:01:00Z', w.project),
      user('başlığı büyüt', '2026-11-29T10:02:00Z'),
      agent(`![paywall v2](${v2})`, '2026-11-29T10:03:00Z', w.project),
      user('rengi yeşil yap', '2026-11-29T10:04:00Z'),
      agent(`Son hali: ![paywall final](${fin})`, '2026-11-29T10:05:00Z', w.project),
      user('tamam güncel bu', '2026-11-29T10:06:00Z'),
    ].join('\n'));
    const call = okCall('Kitup funnel paywall screen.', ['kitup-paywall']).call;
    const report = await ingestSessions(w.root, [{ sessionId: 's', transcriptPath: tr }], { captionAllowed: true, deps: { call } });
    expect(report.newRecords).toBe(3);
    expect(report.applied).toHaveLength(1);
    expect(report.applied[0]!.superseded).toBe(2);
    const byPic = new Map(listRecords(w.root).map((r) => [r.picture, r]));
    expect(byPic.get(fin)!.status).toBe('current');
    expect(byPic.get(v1)!.status).toBe('superseded');
    expect(byPic.get(v2)!.supersededBy).toBe(byPic.get(fin)!.id);

    // A later explicit approval of v2 (by the agent's CLI) is not undone by a re-scan.
    markCurrent(w.root, v2, 'kitup-paywall');
    const again = await ingestSessions(w.root, [{ sessionId: 's', transcriptPath: tr }], { captionAllowed: true, deps: { call } });
    expect(again.applied).toHaveLength(0);
    expect(listRecords(w.root).find((r) => r.status === 'current')!.picture).toBe(v2);
  });

  it('a vague approval, or one after two pictures, is a candidate, never applied', () => {
    const tp = parseTranscriptPictures([
      agent('![a](/tmp/a.png) ![b](/tmp/b.png)', '2026-11-29T10:00:00Z', '/p'),
      user('bu olsun', '2026-11-29T10:01:00Z'),
      user('tamam', '2026-11-29T10:02:00Z'),
    ].join('\n'), '/p');
    expect(tp.approvals).toHaveLength(1);
    expect(tp.approvals[0]!.pictures).toEqual(['/tmp/a.png', '/tmp/b.png']);
  });
});

describe('per prompt', () => {
  it('records the owner\'s pictures, shows the current one, and nudges on an approval', () => {
    w = mediaWorld();
    const fin = w.pic('final.png', 'fin');
    recordPicture(w.root, { path: fin, caption: 'Northwind paywall, final.', captionBy: 'agent', subjects: ['northwind-paywall'] });
    markCurrent(w.root, fin, 'northwind-paywall');
    const sent = w.pic('owner.png', 'owner');
    const out = promptPictures(w.root, { rawPrompt: `[Picture 1: ${sent}]\nfinal bu`, search: 'final bu', cwd: w.project });
    expect(out.created).toHaveLength(1);
    expect(out.nudge).toContain('dreamcontext media current');
    expect(out.nudge).toContain(sent);
    const ask = promptPictures(w.root, { rawPrompt: "paywall'u göster", search: "paywall'u göster", cwd: w.project });
    expect(ask.block).toContain('_dream_context/tmp/agent-drops/final.png');
    expect(ask.block).toContain('GEÇERLİ');
    expect(promptPictures(w.root, { rawPrompt: "paywall'u göster", search: "paywall'u göster", cwd: w.project, recallOff: true }).block).toBeNull();
  });

  it('a bare image path in a prompt that is not readable records nothing and never throws', () => {
    w = mediaWorld();
    mkdirSync(join(w.root, 'media'), { recursive: true });
    writeFileSync(join(w.drops, 'fake.png'), fakePng('z').subarray(0, 4));
    const out = promptPictures(w.root, { rawPrompt: `${join(w.drops, 'fake.png')}\n/nope/missing.png`, search: '', cwd: w.project });
    expect(out.created).toEqual([]);
  });
});
