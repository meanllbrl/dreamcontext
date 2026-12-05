/**
 * The phone Super chat's Agenda and Stage (direction B, owner 2026-12-05): the Stage page's rows
 * from the remote view (a set of pictures is one row, newest first; a page, a PDF and an https
 * link open; the Mac's live browser is listed as the Mac's and not counted), the edge swipe back,
 * the Agenda pill's waiting count, and the digest keeping a line's status for the phone.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/components/appLink/DocumentReader.js', () => ({ DocumentReader: () => null }));

const D = await import('../../dashboard/src/components/phone/PhoneSuperDoors.js');
const { readSuperDigest } = await import('../../dashboard/src/lib/superTypes.js');

const c = (id: string, kind: string, ref: string, title?: string) => ({ id, kind, ref, shape: 'square', place: 'float', ...(title ? { title } : {}) });

describe('stageEntries', () => {
  const stage = {
    containers: [
      c('chat-kid', 'chat', 'kid'),
      c('browser-1', 'browser', '', 'localhost:5173'),
      c('img-0', 'image', 'tmp/1.png'),
      c('img-1', 'image', 'tmp/2.png'),
      c('pdf-1', 'pdf', 'docs/notes.pdf', 'Release notes'),
      c('page-1', 'web', 'tmp/plan.html'),
      c('link-1', 'web', 'https://example.com/a', ''),
      c('task-1', 'task', ''),
    ],
    groups: [{ id: 'grp-1', name: 'Phone directions', cards: ['img-0', 'img-1'], place: 'float' }],
  } as never;

  it('lists newest first, a group as one row, and never the chat cards', () => {
    const rows = D.stageEntries(stage);
    expect(rows.map((r) => [r.id, r.what])).toEqual([
      ['task-1', 'mac'], ['link-1', 'link'], ['page-1', 'page'], ['pdf-1', 'pdf'], ['g:grp-1', 'pictures'], ['browser-1', 'mac'],
    ]);
    const set = rows.find((r) => r.id === 'g:grp-1')!;
    expect(set.title).toBe('Phone directions');
    expect(set.cards.map((x) => x.path)).toEqual(['tmp/1.png', 'tmp/2.png']);
    expect(rows.find((r) => r.id === 'page-1')!.cards[0]).toEqual({ path: 'tmp/plan.html', kind: 'html', title: 'plan.html' });
    expect(rows.find((r) => r.id === 'link-1')).toMatchObject({ url: 'https://example.com/a', title: 'example.com', cards: [] });
  });

  it('counts only what opens on the phone', () => {
    expect(D.stageCount(D.stageEntries(stage))).toBe(4);
    expect(D.stageEntries(null)).toEqual([]);
  });
});

describe('edgeBack', () => {
  it('is a rightward swipe that starts at the left edge', () => {
    expect(D.edgeBack(10, 120, 10)).toBe(true);
    expect(D.edgeBack(60, 120, 10)).toBe(false);
    expect(D.edgeBack(10, 50, 0)).toBe(false);
    expect(D.edgeBack(10, 100, 120)).toBe(false);
  });
});

describe('the Agenda on the phone', () => {
  const digest = readSuperDigest({
    key: 'k', ownerBatches: [], names: {}, waiting: [],
    pad: [
      { id: 'n1', section: 'waiting', text: 'Pick a direction', at: Date.now() - 60_000 },
      { id: 'n2', section: 'waiting', text: 'Install the cut', at: Date.now() - 120_000 },
      { id: 'n3', section: 'now', text: 'Almost there', at: 3, stage: 'almost', bornAt: 1, author: 'owner' },
    ],
  });

  it('the pill counts what waits on him', () => {
    expect(D.agendaWaiting(digest, 'Super Agent')).toBe(2);
    expect(D.agendaWaiting(null, 'Super Agent')).toBe(0);
  });

  it('the digest keeps a line\'s stage, day and author (the five statuses)', () => {
    expect(digest?.pad.find((p) => p.id === 'n3')).toMatchObject({ stage: 'almost', bornAt: 1, author: 'owner' });
  });

  it('a status goes to the phone\'s own door with { id, status }', async () => {
    const post = vi.fn(async () => ({}));
    await D.postPhonePadStatus({ post } as never, 'n3', 'done');
    expect(post).toHaveBeenCalledWith('/agent/super-stage/pad', { id: 'n3', status: 'done' });
    await D.postPhonePadStatus({ post } as never, 'n3', 'done', 'm:doctor');
    expect(post).toHaveBeenLastCalledWith('/agent/super-stage/pad?superId=m%3Adoctor', { id: 'n3', status: 'done' });
  });
});
