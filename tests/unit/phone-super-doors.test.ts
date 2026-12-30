/**
 * The phone Super chat's Agenda and Stage (direction A, owner 2026-12-07): the Stage tab's rows
 * from the remote view (a set of pictures is one row, newest first; a page, a PDF and an https
 * link open; the Mac's live browser is listed as the Mac's and not counted), the header button's
 * waiting count and its channel from the pane to the header, and the digest keeping a line's
 * status for the phone.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/components/appLink/DocumentReader.js', () => ({ DocumentReader: () => null }));

const D = await import('../../dashboard/src/components/phone/PhoneSuperDoors.js');
const { readSuperDigest } = await import('../../dashboard/src/lib/superTypes.js');
const Info = await import('../../dashboard/src/components/phone/PhoneChatInfo.js');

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
    // Jobs are the Agenda's Working lines, never Stage rows.
    // Only a running job opens on the phone: an ended one would start again on the Mac.
    expect(['working', 'asking', 'idle', 'stopped', 'done'].filter((x) => D.jobRuns({ state: x as never }))).toEqual(['working', 'asking', 'idle']);
    expect(D.stageEntries(null)).toEqual([]);
  });

  it('opens a web card by what its file is', () => {
    const rows = D.stageEntries({
      containers: [
        c('w-pdf', 'web', 'out/x.pdf'),
        c('w-img', 'web', 'out/shot.PNG'),
        c('w-vid', 'web', 'out/demo.mp4'),
        c('w-md', 'web', 'notes/a.md'),
      ],
      groups: [],
    } as never);
    const kindOf = (id: string) => rows.find((r) => r.id === id)!.cards[0]?.kind;
    expect(rows.find((r) => r.id === 'w-pdf')!.what).toBe('pdf');
    expect(kindOf('w-pdf')).toBe('pdf');
    expect(kindOf('w-img')).toBe('image');
    expect(kindOf('w-vid')).toBe('video');
    expect(kindOf('w-md')).toBe('md');
  });

  it('lists a whiteboard card as the Mac\'s, since its ref is a board slug', () => {
    const rows = D.stageEntries({ containers: [c('wb-1', 'whiteboard', 'design-board', 'Design')], groups: [] } as never);
    expect(rows).toEqual([{ id: 'wb-1', title: 'Design', what: 'mac', cards: [] }]);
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

  it('the header button counts what waits on him', () => {
    expect(D.agendaWaiting(digest, 'Super Agent')).toBe(2);
    expect(D.agendaWaiting(null, 'Super Agent')).toBe(0);
    // A stopped brain sync is in the list, so it is in the number.
    expect(D.agendaWaiting(digest, 'Super Agent', [{ id: 'inb_1', kind: 'brain-sync-paused', title: 'x' }] as never)).toBe(3);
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

describe('the header button and the pane (one channel)', () => {
  it('the pane publishes its count per chat and withdraws it; a listener hears only a change', () => {
    const heard: number[] = [];
    const off = Info.onSuperDoor(() => heard.push(1));
    expect(Info.superDoorOf('s1')).toBeNull();
    Info.publishSuperDoor('s1', 2);
    Info.publishSuperDoor('s2', 5);
    expect(Info.superDoorOf('s1')).toBe(2);
    expect(Info.superDoorOf('s2')).toBe(5);
    Info.publishSuperDoor('s1', 2);
    expect(heard.length).toBe(2);
    Info.publishSuperDoor('s1', 0);
    expect(Info.superDoorOf('s1')).toBe(0);
    Info.publishSuperDoor('s1', null);
    Info.publishSuperDoor('s2', null);
    expect(Info.superDoorOf('s1')).toBeNull();
    expect(Info.superDoorOf(undefined)).toBeNull();
    off();
    Info.publishSuperDoor('s3', 1);
    expect(heard.length).toBe(5);
  });
});

describe('a Stage picture over the sheet (back closes the viewer only)', () => {
  const src = readFileSync(new URL('../../dashboard/src/components/phone/PhoneSuperDoors.tsx', import.meta.url), 'utf8');
  it('the viewer is its own layer, wrapped around PhonePresent', () => {
    expect(src).toMatch(/<ViewerLayer onClose=\{\(\) => setOpen\(null\)\}>\s*<PhonePresent/);
  });
  it('its history entry keeps the sheet\'s mark under it, so one back leaves the sheet open', () => {
    expect(src).toContain('pushState({ ...(window.history.state ?? {}), phoneViewer: mark }');
    expect(src).toContain("if (window.history.state?.phoneViewer !== mark) closeRef.current();");
    expect(src).toContain('if (window.history.state?.phoneViewer === mark) window.history.back();');
  });
  it('every phone layer\'s entry carries the chat\'s back mark under it, so closing one never opens the chat list', () => {
    const sheet = readFileSync(new URL('../../dashboard/src/components/sleepy/super/PhoneSheet.tsx', import.meta.url), 'utf8');
    expect(sheet).toContain('pushState({ ...(window.history.state ?? {}), phoneSheet: mark }');
    const chrome = readFileSync(new URL('../../dashboard/src/components/layout/WindowChrome.tsx', import.meta.url), 'utf8');
    // The chat mark's cleanup waits while a layer carrying it is still on top.
    expect(chrome).toContain('const layerOnTop = (s: { phoneSheet?: unknown; phoneViewer?: unknown } | null) => !!(s?.phoneSheet || s?.phoneViewer);');
    expect(chrome).toContain('if (s?.phoneChat === mark && layerOnTop(s)) return;');
  });
  it('Escape is caught before the sheet hears it', () => {
    expect(src).toContain("window.addEventListener('keydown', onKey, true)");
    expect(src).toContain('e.stopImmediatePropagation();');
  });
});

describe('the Super answer on the phone draws what it showed as itself (owner 12 Dec, "telefonda sunum")', () => {
  const k = (id: string, kind: string, ref: string, title?: string) => ({ id, kind, ref, ...(title ? { title } : {}) });
  it('every card the phone opens goes into ONE preview, in shown order; only what it cannot open stays a chip', async () => {
    const { phoneShowsOf } = await import('../../dashboard/src/components/sleepy/super/TurnCardTiles.js');
    const tiles = [
      { kind: 'card' as const, key: 'a', card: k('a', 'image', 'tmp/once.png', 'App alanı: önce') },
      { kind: 'reopen' as const, key: 'reopen:g', cards: [k('b', 'image', 'tmp/sonra.png'), k('v', 'video', 'tmp/clip.mp4')] },
      { kind: 'card' as const, key: 't', card: k('t', 'task', 'some-task', 'A task') },
      { kind: 'card' as const, key: 'w', card: k('w', 'web', 'https://example.com/report', 'Rapor') },
      { kind: 'card' as const, key: 'l', card: k('l', 'web', 'http://localhost:5173/', 'Dev') },
      { kind: 'card' as const, key: 'f', card: k('f', 'web', 'docs/page.html', 'Sayfa') },
      { kind: 'card' as const, key: 'gone', card: k('gone', 'image', 'tmp/gone.png') },
    ];
    const { cards, rest } = phoneShowsOf(tiles, new Set(['gone']));
    expect(cards.map((c) => [c.path, c.kind, c.title])).toEqual([
      ['tmp/once.png', 'image', 'App alanı: önce'], ['tmp/sonra.png', 'image', 'sonra.png'], ['tmp/clip.mp4', 'video', 'clip.mp4'],
      ['docs/page.html', 'html', 'Sayfa'],
    ]);
    // A page on the web or a local server stays a chip (its tap opens the page), never a viewer cell.
    expect(rest.map((t) => t.key)).toEqual(['t', 'w', 'l', 'gone']);
  });
  it('a chip and its Stage row open the same card the same way: ONE rule, phoneOpenOf (owner 10 Dec, "stage\'den açılıyor, çipten açılmıyor")', async () => {
    const { phoneShowsOf } = await import('../../dashboard/src/components/sleepy/super/TurnCardTiles.js');
    const cases: Array<[string, string]> = [
      ['image', 'tmp/a.png'], ['pdf', 'docs/x.pdf'], ['video', 'tmp/c.mp4'], ['board', 'boards/b.excalidraw.md'],
      ['web', 'tmp/plan.html'], ['web', 'https://example.com/r'], ['web', 'http://localhost:5173/'],
      ['task', 'some-task'], ['whiteboard', 'design-board'], ['browser', ''],
    ];
    for (const [kind, ref] of cases) {
      const opens = D.phoneOpenOf(kind, ref, 'T');
      const [row] = D.stageEntries({ containers: [c('x', kind, ref, 'T')], groups: [] } as never);
      const { cards, rest } = phoneShowsOf([{ kind: 'card' as const, key: 'x', card: { id: 'x', kind, ref, title: 'T' } }], new Set());
      const label = `${kind} ${ref}`;
      if (opens && 'card' in opens) {
        expect(row.cards, label).toEqual([opens.card]);
        expect(cards, label).toEqual([opens.card]);
      } else {
        expect(row.cards, label).toEqual([]);
        expect(cards, label).toEqual([]);
        expect(rest.length, label).toBe(1);
        expect(row.url, label).toBe(opens && 'url' in opens ? opens.url : undefined);
      }
    }
    // A local server is out of the phone's reach on both doors: the Mac's.
    expect(D.phoneOpenOf('web', 'http://localhost:5173/', 'Dev')).toBeNull();
    expect(D.phoneOpenOf('web', 'https://example.com/r', 'R')).toEqual({ url: 'https://example.com/r' });
    // The same file shown twice is drawn once and never left behind as a chip.
    const twice = phoneShowsOf([
      { kind: 'card' as const, key: 'a', card: { id: 'a', kind: 'image', ref: 'tmp/a.png' } },
      { kind: 'card' as const, key: 'b', card: { id: 'b', kind: 'image', ref: 'tmp/a.png' } },
    ], new Set());
    expect([twice.cards.length, twice.rest.length]).toEqual([1, 0]);
  });
  it('a chip left on the phone never opens the Mac\'s full-screen view (the blank dark viewer of the 10 Dec recording)', () => {
    const tsx = readFileSync(new URL('../../dashboard/src/components/sleepy/super/TurnCardTiles.tsx', import.meta.url), 'utf-8');
    expect(tsx).toMatch(/if \(phone\) \{[\s\S]*?phoneOpenOf\([\s\S]*?return url \? [\s\S]*?: null;\s*\}/);
  });
  it('the phone never reads the Mac stage\'s presentation row, and the viewer is the phone\'s own', () => {
    const tsx = readFileSync(new URL('../../dashboard/src/components/sleepy/super/TurnCardTiles.tsx', import.meta.url), 'utf-8');
    expect(tsx).toContain('const row = stage && !phone ? presentRowCards(tiles) : null;');
    expect(tsx).toMatch(/<ViewerLayer onClose=\{\(\) => setViewer\(null\)\}>\s*<PhonePresent/);
    expect(tsx).toContain('<PresentPreview cards={phone.cards}');
  });
});

describe('the Super\'s Scorecard in the Stage tab (plan super-yildiz D9)', () => {
  const src = readFileSync(new URL('../../dashboard/src/components/phone/PhoneSuperDoors.tsx', import.meta.url), 'utf8');
  it('main\'s sheet lists it first and opens the members\' card for `super`, one column, in place', () => {
    expect(src).toContain('onScorecard={scorecard ? () => setScoreOpen(true) : undefined}');
    expect(src).toContain('<ScorecardCard slug="super" variant="full" phone name={title} />');
    expect(src.indexOf('data-testid="phone-stage-scorecard-row"')).toBeLessThan(src.indexOf('{loading ?'));
    // Leaving the tab closes it; it never counts as a stage row.
    expect(src).toContain("useEffect(() => { if (tab !== 'stage') setScoreOpen(false); }, [tab]);");
    const pane = readFileSync(new URL('../../dashboard/src/components/sleepy/ChatPane.tsx', import.meta.url), 'utf8');
    expect(pane).toContain("scorecard={phoneSuperId === 'main'}");
  });
});
