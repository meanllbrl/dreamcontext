import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inferDesignRoles, topFolder, type WhiteboardSummary } from '../../src/lib/whiteboards/store.js';
import { designsOf, type StateFlow } from '../../src/lib/whiteboards/design-state.js';
import { familyOf, suggestFolder } from '../../src/lib/studio/family.js';
import { coverJpeg } from '../../src/lib/whiteboards/design-covers.js';
import { initSystem, createFlow } from '../../src/lib/whiteboards/design-roles.js';
import { upsertMaster, placeUses } from '../../src/lib/whiteboards/design-ops.js';
import { designWithLibraries } from '../../src/lib/whiteboards/design-libraries.js';
import { designState } from '../../src/lib/whiteboards/design-state.js';
import { mutateWhiteboard } from '../../src/lib/whiteboards/store.js';
import { coverUrl, designsOf as clientDesigns, parseViewId, viewId, type DesignStateDto } from '../../dashboard/src/pages/design/designModel.js';

/** Studio Home (owner, 2026-12-09): one design per folder, covers cached once, assets filed by family. */

const row = (slug: string, extra: Partial<WhiteboardSummary> = {}): WhiteboardSummary => ({ slug, name: slug, description: '', elements: 0, updatedAt: '', kind: 'design', ...extra });

describe('a design is a folder of flows', () => {
  it('a bare design board outside the design folder is not a flow (an agent plan mockup)', () => {
    const rows = [
      row('pwa-01-components', { role: 'system', group: 'PWA' }),
      row('pwa-04-chat', { role: 'flow', group: 'PWA' }),
      row('pwa-02-today', { group: 'PWA/Eski' }),
      row('studio-video-8-aralik'),
      row('design-sekmesi', { group: 'designs' }),
    ];
    inferDesignRoles(rows, new Map());
    expect(rows.map((r) => r.role)).toEqual(['system', 'flow', 'flow', undefined, undefined]);
  });

  it('with the system in no folder, a bare board in no folder is still a flow', () => {
    const rows = [row('kit', { role: 'system' }), row('x')];
    inferDesignRoles(rows, new Map());
    expect(rows[1].role).toBe('flow');
  });

  it('topFolder reads the top level', () => {
    expect(topFolder('PWA/Eski')).toBe('PWA');
    expect(topFolder('')).toBeNull();
    expect(topFolder(undefined)).toBeNull();
  });

  it('designsOf groups flows by top folder, sub-folders label their sections, a loose flow stands alone', () => {
    const f = (slug: string, title: string, group: string | null, n = 2): StateFlow => ({ slug, title, group, groups: [], screenCount: n, openComments: 0, themes: [], coverKey: 'k' });
    const ds = designsOf([f('a', 'PWA 04 - Chat', 'Dreamcontext PWA'), f('b', 'PWA 02 - Today', 'Dreamcontext PWA/Eski'), f('c', 'PWA 02 - All chats', 'Dreamcontext PWA'), f('z', 'Loose', null, 5)]);
    expect(ds.map((d) => d.name)).toEqual(['Dreamcontext PWA', 'Loose']);
    expect(ds[0].sections).toEqual([{ flow: 'c', sub: null }, { flow: 'a', sub: null }, { flow: 'b', sub: 'Eski' }]);
    expect(ds[0].screenCount).toBe(6);
    expect(ds[1]).toMatchObject({ id: 'flow:z', folder: null, sections: [{ flow: 'z', sub: null }] });
  });
});

describe('the client model', () => {
  it('design and folder views round-trip through the nav id', () => {
    for (const v of [{ kind: 'design', id: 'folder:Dreamcontext PWA' }, { kind: 'folder', name: 'Reklam PR1' }] as const) expect(parseViewId(viewId(v))).toEqual(v);
  });
  it('an older server without designs: every flow is its own design', () => {
    const s = { rev: 'r', system: null, flows: [{ slug: 'a', title: 'A', group: 'X', groups: [], screenCount: 1, openComments: 0, themes: [] }], archive: [], problems: [] } as DesignStateDto;
    expect(clientDesigns(s).map((d) => d.id)).toEqual(['flow:a']);
    expect(coverUrl(s.flows[0], 'c1')).toBeNull(); // no cover key: the live page
    expect(coverUrl({ ...s.flows[0], coverKey: 'abc' }, 'c1')).toBe('/api/design/cover/a/c1?k=abc');
  });
});

describe('a new asset is filed with its family', () => {
  const existing = [
    { title: 'Reklam PR1: "Ödemelerini takip edemiyor musun?"', folders: ['Reklam PR1'] },
    { title: 'Reklam PR1 · BA kurgusu: "Ödemelerini takip edemiyor musun?"', folders: ['Reklam PR1'] },
    { title: 'Reklam PA2: "Hocam, geçen ay ödemedik mi?"', folders: ['Reklam PA2'] },
    { title: 'Reklam görseli HW1A: "Hocam ödev mi vardı?"', folders: ['Reklam görselleri'] },
    { title: 'Gerçek hoca UGC: Barış', folders: ['Gerçek hoca UGC'] },
    { title: 'Koçluk reeli KOC1', folders: ['Koçluk'] },
  ];
  it('reads a family from the title', () => {
    expect(familyOf('Reklam PR1 · VP kurgusu: "X"')).toBe('Reklam PR1');
    expect(familyOf('Gerçek hoca UGC: Ali')).toBe('Gerçek hoca UGC');
    expect(familyOf('Sprint 2 duyuru reeli')).toBeNull();
  });
  it('joins the folder its family sits in', () => {
    expect(suggestFolder('Reklam PR1 · VP kurgusu: "Ödemelerini…"', existing)).toBe('Reklam PR1');
    expect(suggestFolder('Reklam PA2-R: "Hocam (yeni CTA)"', existing)).toBe('Reklam PA2');
    expect(suggestFolder('Reklam görseli HW9B: "Yeni"', existing)).toBe('Reklam görselleri');
    expect(suggestFolder('Gerçek hoca UGC: Ayşe', existing)).toBe('Gerçek hoca UGC');
    expect(suggestFolder('Koçluk reeli KOC2', existing)).toBe('Koçluk');
  });
  it('a new number of a series joins the folder the series shares (Tilki: "Reklam videoları")', () => {
    const shared = [
      { title: 'Reklam PR1: "A"', folders: ['Reklam videoları'] },
      { title: 'Reklam PR12 · BA kurgusu: "B"', folders: ['Reklam videoları'] },
      { title: 'Reklam PA2-R: "C"', folders: ['Reklam videoları'] },
    ];
    expect(suggestFolder('Reklam PR13: "Yeni"', shared)).toBe('Reklam videoları');
    expect(suggestFolder('Reklam PA4 · VP kurgusu: "Yeni"', shared)).toBe('Reklam videoları');
  });
  it('a new family gets its own folder; PR13 never joins PR1; no family stays unfiled', () => {
    expect(suggestFolder('Reklam PR13 · BA kurgusu: "Yeni"', existing)).toBe('Reklam PR13');
    expect(suggestFolder('Sprint 3 duyuru reeli', existing)).toBeNull();
  });
});

describe('screen covers are drawn once and kept by content', () => {
  let project: string;
  let root: string;
  let dir: string;
  beforeEach(() => {
    project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-covers-')));
    root = join(project, '_dream_context');
    dir = join(project, 'covers');
    mkdirSync(join(root, 'core'), { recursive: true });
  });
  afterEach(() => rmSync(project, { recursive: true, force: true }));

  it('the second ask reads the disk; a change draws again; the flow cover key follows its board', async () => {
    await initSystem(root, { preset: 'starter' });
    const { slug } = await createFlow(root, 'Chat');
    await mutateWhiteboard(root, slug, (b) => { upsertMaster(b, { name: 'home', level: 'screen', size: [390, 844] }, '<div>Home</div>'); });
    await mutateWhiteboard(root, slug, (b) => { placeUses(b, { master: 'home', themes: [undefined], states: [[]], props: {}, drawn: designWithLibraries(root, b, slug) }); });
    const s1 = designState(root);
    const f1 = s1.flows.find((f) => f.slug === slug)!;
    const card = f1.groups[0]?.screens[0]?.cardIds[0];
    expect(card).toBeTruthy();
    let drawn = 0;
    const shoot = async (pages: readonly { html: string }[], opts: { onShot?: (i: number, b: Buffer | null) => void } = {}) => {
      const out = pages.map(() => { drawn++; return Buffer.from('jpeg'); });
      out.forEach((b, i) => opts.onShot?.(i, b));
      return out;
    };
    const a = await coverJpeg(root, slug, card!, { dir, shoot: shoot as never });
    const b = await coverJpeg(root, slug, card!, { dir, shoot: shoot as never });
    expect(a?.hash).toBe(b?.hash);
    expect(drawn).toBe(1);
    expect(readdirSync(dir).filter((n) => n.endsWith('.jpg'))).toHaveLength(1);
    await mutateWhiteboard(root, slug, (board) => { board.frontmatter = { ...board.frontmatter, description: 'changed' }; });
    const f2 = designState(root).flows.find((f) => f.slug === slug)!;
    expect(f2.coverKey).not.toBe(f1.coverKey);
    expect(existsSync(dir)).toBe(true);
  });
});
