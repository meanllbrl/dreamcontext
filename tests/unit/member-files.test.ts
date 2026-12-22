/**
 * A member's "Files and media" in the panel (plan uye-medya-gecmisi r3, criteria 6-12):
 *  - Overview's row: four newest tiles and "N ›", the one-line empty sentence, skeletons, the
 *    failed line with Retry;
 *  - the full view: chips with counts (zero-count chips absent), date groups, grid for Media /
 *    Boards / Pages, list for Docs / Links, the empty view, "‹ Overview" back; never a tab of the bar;
 *  - opening: every Decision 10 extension's kind maps to its viewer target, pages render in
 *    FrameViewer through CardFullscreenView;
 *  - origins: a task origin is a button calling onTask, a chat origin is text;
 *  - a broken thumbnail falls back to its type card; Profile has no Files row.
 * No DOM in this repo (plain Node vitest): structure is rendered with renderToStaticMarkup, the
 * press wiring is pinned in source, and every press is exercised in the observed check
 * (scripts/verify/member-files.mjs).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { mediaBucketOf } from '../../src/lib/agents/member-media.js';

vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}), post: async () => ({}) }),
  useVaultId: () => ({ vault: 'v' }),
  useVault: () => ({ id: 'v' }),
}));

const {
  MemberFilesRowView, MemberFilesViewBody, MediaTile, MediaRow, openTargetOf, dateGroupOf, itemsOf, isListChip, FILES_ROW_TILES,
} = await import('../../dashboard/src/components/sleepy/super/MemberFiles.js');
type Item = import('../../dashboard/src/components/sleepy/super/MemberFiles.js').MediaItem;
type Media = import('../../dashboard/src/components/sleepy/super/MemberFiles.js').MemberMedia;
const { memberTabsOf, memberTab, setMemberTab, resetMemberTabs } = await import('../../dashboard/src/components/sleepy/super/memberTabs.js');
const { shownTab } = await import('../../dashboard/src/components/sleepy/super/MemberPanel.js');
const { I18nProvider } = await import('../../dashboard/src/context/I18nContext.js');

const NOW = new Date(2026, 11, 3, 15, 0, 0);
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const noop = () => {};

function item(id: string, extra: Partial<Item>): Item {
  return { id, bucket: 'media', kind: 'image', path: `out/${id}.png`, name: `${id}.png`, at: daysAgo(0), origin: { type: 'chat' }, ...extra };
}
function mediaOf(items: Item[]): Media {
  const counts = { media: 0, docs: 0, boards: 0, pages: 0, links: 0 };
  for (const i of items) counts[i.bucket] += 1;
  return { items, counts };
}

const SAMPLE: Item[] = [
  item('a', {}),
  item('b', { bucket: 'pages', kind: 'html', path: 'out/b.html', name: 'b.html', at: daysAgo(0) }),
  item('c', { bucket: 'boards', kind: 'board', path: '_dream_context/whiteboards/f/f.excalidraw.md', name: 'f.excalidraw.md', at: daysAgo(2), origin: { type: 'routine', routine: 'r', label: 'Morning note' } }),
  item('d', { bucket: 'docs', kind: 'pdf', path: 'out/d.pdf', name: 'd.pdf', at: daysAgo(3), size: 2048, origin: { type: 'task', task: 'q1-prices', label: 'Q1 fiyatlar' } }),
  item('e', { bucket: 'docs', kind: 'text', path: 'out/e.md', name: 'e.md', at: daysAgo(20) }),
  item('f', { bucket: 'media', kind: 'video', path: 'out/f.mp4', name: 'f.mp4', at: daysAgo(400) }),
];

const wrap = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, null, el));
const count = (html: string, needle: string) => html.split(needle).length - 1;
const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');
const SUPER = 'dashboard/src/components/sleepy/super/';

beforeEach(() => { resetMemberTabs(); });

describe('Overview row (criterion 6, 11)', () => {
  const row = (media: Media | null, failed = false) => wrap(createElement(MemberFilesRowView, {
    media, failed, name: 'Key Metrics', onAll: noop, onRetry: noop, onOpen: noop, onTask: noop,
  }));

  it('shows the four newest tiles and "N ›" with the total', () => {
    const html = row(mediaOf(SAMPLE));
    expect(html).toContain('Files and media');
    expect(html).toContain('data-testid="member-files-strip"');
    expect(count(html, 'data-testid="member-files-tile"')).toBe(FILES_ROW_TILES);
    for (const id of ['a', 'b', 'c', 'd']) expect(html).toContain(`data-id="${id}"`);
    expect(html).not.toContain('data-id="e"');
    expect(html).toMatch(/data-testid="member-files-all"[^>]*>6 ›</);
  });

  it('no items: the one-line empty sentence with the member name, no "N ›"', () => {
    const html = row(mediaOf([]));
    expect(html).toContain('data-testid="member-files-empty"');
    expect(html).toContain('Nothing made yet. What Key Metrics makes in its chat and routines collects here.');
    expect(html).not.toContain('member-files-all');
  });

  it('loading draws tile skeletons; a failed fetch draws the failed line with Retry', () => {
    const loading = row(null);
    expect(loading).toContain('data-testid="member-files-loading"');
    expect(count(loading, 'class="mf-skel"')).toBe(FILES_ROW_TILES);
    const failed = row(null, true);
    expect(failed).toContain("Files couldn&#x27;t load");
    expect(failed).toContain('data-testid="member-files-error-retry"');
  });

  it('Retry refetches and "N ›" opens the files page (wiring)', () => {
    const s = src(`${SUPER}MemberFiles.tsx`);
    expect(s).toContain("onAll={() => setMemberTab(member, 'files')} onRetry={() => { void q.refetch(); }}");
    expect(s).toContain("onRetry={() => { void q.refetch(); }} onOpen={open} onTask={onTask} />");
    expect(s).toContain('data-testid="member-files-all" onClick={onAll}');
  });
});

describe('Full view (criterion 7, 11)', () => {
  const view = (media: Media | null, failed = false) => wrap(createElement(MemberFilesViewBody, {
    media, failed, name: 'Key Metrics', onRetry: noop, onOpen: noop, onTask: noop, now: NOW,
  }));

  it('chips with counts, zero-count chips absent, opens on All', () => {
    const html = view(mediaOf(SAMPLE));
    expect(html).toContain('data-chip="all"');
    expect(html).toMatch(/member-files-chip-all"[^>]*>All<span class="mf-chip-n">6</);
    expect(html).toMatch(/member-files-chip-media"[^>]*>Media<span class="mf-chip-n">2</);
    expect(html).toMatch(/member-files-chip-docs"[^>]*>Docs<span class="mf-chip-n">2</);
    expect(html).toMatch(/member-files-chip-boards"[^>]*>Boards<span class="mf-chip-n">1</);
    expect(html).toMatch(/member-files-chip-pages"[^>]*>Pages<span class="mf-chip-n">1</);
    expect(html).not.toContain('member-files-chip-links');
  });

  it('groups Today / This week / month / year, newest first, a grid on All', () => {
    const html = view(mediaOf(SAMPLE));
    const groups = [...html.matchAll(/data-group="([^"]+)"/g)].map((m) => m[1]);
    expect(groups).toEqual(['today', 'week', 'm10', 'y2025']);
    expect(html).toContain('>Today</h4>');
    expect(html).toContain('>This week</h4>');
    expect(html).toContain('>November</h4>');
    expect(html).toContain('>2025</h4>');
    expect(count(html, 'data-testid="member-files-tile"')).toBe(6);
    expect(html).not.toContain('data-testid="member-files-row"');
  });

  it('Docs and Links are lists; Media, Boards and Pages are grids', () => {
    expect(isListChip('docs')).toBe(true);
    expect(isListChip('links')).toBe(true);
    for (const c of ['all', 'media', 'boards', 'pages'] as const) expect(isListChip(c)).toBe(false);
    expect(itemsOf(SAMPLE, 'docs').map((i) => i.id)).toEqual(['d', 'e']);
    expect(itemsOf(SAMPLE, 'all')).toHaveLength(6);
    const rowHtml = wrap(createElement(MediaRow, { item: SAMPLE[3], onOpen: noop, onTask: noop }));
    expect(rowHtml).toContain('data-testid="member-files-row"');
    expect(rowHtml).toContain('>PDF</span>');
    expect(rowHtml).toContain('2 KB');
  });

  it('empty: three tile outlines and the sentence; loading: skeletons; failed: Retry', () => {
    const empty = view(mediaOf([]));
    expect(empty).toContain('data-testid="member-files-empty"');
    expect(empty).toMatch(/mf-empty-tiles" aria-hidden="true"><span><\/span><span><\/span><span><\/span>/);
    expect(empty).toContain('Files, boards, pages, pictures and links Key Metrics makes in its chat and routines collect here.');
    expect(view(null)).toContain('data-testid="member-files-loading"');
    expect(view(null, true)).toContain('data-testid="member-files-error-retry"');
  });

  it('"‹ Overview" returns; the bar never lists a Files tab; files is open in both places', () => {
    const s = src(`${SUPER}MemberFiles.tsx`);
    expect(s).toContain(`data-testid="member-files-back" onClick={() => setMemberTab(member, 'overview')}`);
    setMemberTab('v::km', 'files');
    expect(memberTab('v::km')).toBe('files');
    setMemberTab('v::km', 'overview');
    expect(memberTab('v::km')).toBe('overview');
    expect(memberTabsOf('project')).not.toContain('files');
    expect(memberTabsOf('global')).not.toContain('files');
    expect(shownTab('files', 'project')).toBe('files');
    expect(shownTab('files', 'global')).toBe('files');
    const panel = src(`${SUPER}MemberPanel.tsx`);
    expect(panel).toContain("only: <MemberFilesView slug={info.slug} onTask={(task) => info.onTask(task)} />");
    expect(panel).toContain('head: <FilesBackBar member={member} />');
  });

  it('dateGroupOf: today, the last 7 days, a month this year, a year', () => {
    expect(dateGroupOf(daysAgo(0), NOW, 'en').key).toBe('today');
    expect(dateGroupOf(daysAgo(6), NOW, 'en').key).toBe('week');
    expect(dateGroupOf(daysAgo(8), NOW, 'en').key).toBe('m10');
    expect(dateGroupOf(daysAgo(400), NOW, 'en')).toEqual({ key: 'y2025', label: '2025' });
    expect(dateGroupOf('nope', NOW, 'en').key).toBe('older');
  });
});

describe('Opening (criterion 8)', () => {
  const EXPECT: Record<string, 'fullscreen' | 'panel' | 'external'> = {
    png: 'fullscreen', jpg: 'fullscreen', jpeg: 'fullscreen', gif: 'fullscreen', webp: 'fullscreen', svg: 'fullscreen',
    mp4: 'panel', mov: 'panel', webm: 'panel', mp3: 'panel', m4a: 'panel', wav: 'panel',
    pdf: 'fullscreen', md: 'panel', txt: 'panel', csv: 'panel', tsv: 'panel',
    html: 'fullscreen', htm: 'fullscreen',
  };

  it('every Decision 10 extension: server kind -> viewer target', () => {
    for (const [ext, target] of Object.entries(EXPECT)) {
      const k = mediaBucketOf(`out/x.${ext}`);
      expect(k, ext).not.toBeNull();
      expect(openTargetOf(k!.kind), ext).toBe(target);
    }
    expect(openTargetOf(mediaBucketOf('_dream_context/whiteboards/f/f.excalidraw.md')!.kind)).toBe('fullscreen');
    expect(openTargetOf(mediaBucketOf('https://neonbi.com/d')!.kind)).toBe('external');
  });

  it('the switch is exhaustive (a never check) and pages open in CardFullscreenView, never ChatPane', () => {
    const s = src(`${SUPER}MemberFiles.tsx`);
    expect(s).toContain('const never: never = kind;');
    const opener = src(`${SUPER}MemberFilesOpener.tsx`);
    expect(opener).toContain('<CardFullscreenView subject={{ kind, path: item.path, title: item.name }} onClose={onClose} />');
    expect(opener).toContain('<SlideOver mode="file" path={item.path}');
    expect(opener).toContain('createPortal(');
    const full = src(`${SUPER}CardFullscreenView.tsx`);
    expect(full).toMatch(/FrameViewer[^\n]*kind: 'html'/);
    expect(s).toContain("if (openTargetOf(item.kind) === 'external') { if (item.url) void openExternalUrl(item.url); return; }");
  });
});

describe('Origins and tiles (criterion 9, 12)', () => {
  it('a task origin is a button that calls onTask; a chat origin is text; a routine shows its title', () => {
    const task = wrap(createElement(MediaRow, { item: SAMPLE[3], onOpen: noop, onTask: noop }));
    expect(task).toMatch(/<button type="button" class="mf-origin-link" data-testid="member-files-task" data-task="q1-prices">Task: Q1 fiyatlar<\/button>/);
    const chat = wrap(createElement(MediaTile, { item: SAMPLE[0], onOpen: noop, onTask: noop }));
    expect(chat).toContain('<span class="mf-origin-text">In chat</span>');
    expect(chat).not.toContain('member-files-task');
    const routine = wrap(createElement(MediaTile, { item: SAMPLE[2], onOpen: noop, onTask: noop }));
    expect(routine).toContain('<span class="mf-origin-text">Morning note</span>');
    expect(src(`${SUPER}MemberFiles.tsx`)).toContain('onClick={(e) => { e.stopPropagation(); onTask(o.task); }}');
  });

  it('a project picture shows its thumbnail; a failed one falls back to the type card', () => {
    const pic = wrap(createElement(MediaTile, { item: SAMPLE[0], onOpen: noop, onTask: noop }));
    expect(pic).toContain('data-testid="member-files-thumb"');
    expect(pic).toContain('loading="lazy"');
    const s = src(`${SUPER}MemberFiles.tsx`);
    expect(s).toContain("const picture = item.kind === 'image' && !!item.path && !broken;");
    expect(s).toContain('onError={() => setBroken(true)}');
    const page = wrap(createElement(MediaTile, { item: SAMPLE[1], onOpen: noop, onTask: noop }));
    expect(page).toContain('data-testid="member-files-type"');
    expect(page).toContain('>Page</span>');
    expect(page).not.toContain('<img');
  });

  it('a link tile shows its host, never a remote <img>; names are React text', () => {
    const link = item('l', { bucket: 'links', kind: 'link', path: undefined, url: 'https://neonbi.com/d', name: '<b>NeonBI</b>' });
    const html = wrap(createElement(MediaTile, { item: link, onOpen: noop, onTask: noop }));
    expect(html).toContain('>neonbi.com</span>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>NeonBI</b>');
    expect(src(`${SUPER}MemberFiles.tsx`)).not.toContain('dangerouslySetInnerHTML');
  });
});

describe('Profile (criterion 10)', () => {
  it('Profile has no Files row or sub-page; MemberProfile has no FilesSection', () => {
    const body = src('dashboard/src/components/aiteam/member/ProfileBody.tsx');
    expect(body).not.toContain('teamFiles');
    expect(body).not.toContain("case 'files'");
    expect(body).not.toContain('FilesSection');
    const prof = src('dashboard/src/components/aiteam/member/MemberProfile.tsx');
    expect(prof).not.toContain('function FilesSection');
    expect(prof).not.toContain('BrainFileViewer');
  });
});
