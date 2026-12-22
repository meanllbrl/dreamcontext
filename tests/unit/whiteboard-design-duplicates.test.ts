import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli/program.js';
import { createWhiteboard, readWhiteboard, resolveWhiteboardPath } from '../../src/lib/whiteboards/store.js';
import { designShotHooks } from '../../src/cli/commands/whiteboard-design.js';
import { checkDesignDuplicates } from '../../src/cli/commands/doctor.js';
import { BoardShotError } from '../../src/lib/whiteboards/board-shots.js';
import { boardDesignOf, rewriteUseRefs, useRefsOf } from '../../src/lib/whiteboards/design.js';
import { duplicateLines, duplicateReport, htmlLikeness, isScreenMaster, nameKey, nameStem, placeholderKind, similarMasters, suffixKind, themeInName } from '../../src/lib/whiteboards/design-duplicates.js';

/**
 * Repeated masters (master-tekrar): the name and HTML likeness rules, the `design master` guard,
 * the `design list` and doctor group, and `design merge` through the real command tree in a
 * scratch project (HOME pointed at a scratch folder, no camera).
 */
let project: string;
let root: string;
let home: string;
let cwd: string;
const realHooks = { ...designShotHooks };

async function run(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  const error = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { err.push(a.map(String).join(' ')); });
  process.exitCode = undefined;
  try {
    await createProgram().parseAsync(argv, { from: 'user' });
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  // eslint-disable-next-line no-control-regex
  const strip = (s: string[]) => s.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
  return { code, out: strip(out), err: strip(err) };
}

const file = (name: string, text: string) => {
  const p = join(project, name);
  writeFileSync(p, text);
  return p;
};
const bytes = (slug: string) => readFileSync(resolveWhiteboardPath(root, slug).file, 'utf-8');
const design = (slug: string) => boardDesignOf(readWhiteboard(root, slug).board.elements, null, slug);
const ok = async (argv: string[]) => {
  const r = await run(argv);
  expect(r.code, r.err || r.out).toBe(0);
  return r;
};
const json = async (argv: string[]) => JSON.parse((await ok([...argv, '--json'])).out);

/** A nav bar long enough to compare by markup; `who` changes one word. */
const BAR_BODY = (who: string) => `<style>.bar{display:flex;gap:var(--space-2);background:var(--surface)} .bar a{color:var(--text);padding:var(--space-2)}</style>
<nav class="bar"><a href="#">Takvim</a><a href="#">Öğrenciler</a><a href="#">Ödevler</a><a href="#">Koçluk</a><a href="#">Finans</a><a href="#">${who}</a><span class="who">{{aud}}</span></nav>`;
const BAR = (meta: string, who = 'Bildirimler') => `<script type="application/json" data-dc-master>${meta}</script>\n${BAR_BODY(who)}`;
const BAR_META = '{"level":"component","size":[390,84],"props":{"aud":"bireysel"},"variants":{"kurum":{"aud":"kurum"}}}';
const PLAIN_META = '{"level":"component","size":[390,84],"props":{"aud":"bireysel"}}';
const OTHER = `<script type="application/json" data-dc-master>{"level":"atom"}</script><button class="b">{{label}}</button><style>.b{background:var(--primary)}</style>`;

async function designBoard(name: string, lang = 'en'): Promise<string> {
  const { slug } = createWhiteboard(root, name, '', { design: true });
  await ok(['whiteboard', 'design', 'init', slug, '--preset', 'none', '--lang', lang]);
  return slug;
}

beforeEach(() => {
  cwd = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-dup-')));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-dup-home-')));
  vi.stubEnv('HOME', home);
  vi.stubEnv('TMPDIR', home);
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  process.chdir(project);
  designShotHooks.shoot = async () => { throw new BoardShotError('no browser in tests'); };
  designShotHooks.pick = async () => { throw new BoardShotError('no browser in tests'); };
});
afterEach(() => {
  Object.assign(designShotHooks, realHooks);
  process.chdir(cwd);
  vi.unstubAllEnvs();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('names and markup', () => {
  it('strips theme, width, round and device tails, never the first part', () => {
    expect(nameStem('nav-arti-1440')).toEqual({ stem: 'nav-arti', tail: ['1440'] });
    expect(nameStem('nav-tilki-koyu-390-3ec6').stem).toBe('nav-tilki');
    expect(nameStem('menu-v2').stem).toBe('menu');
    expect(nameStem('nav-glass-a-telefon').stem).toBe('nav-glass-a');
    expect(nameStem('dark').stem).toBe('dark');
    expect(nameStem('button-group').stem).toBe('button-group');
    // A page or an audience is not a tail: those are found by markup.
    expect(nameStem('nav-baslik-finans').stem).toBe('nav-baslik-finans');
    expect(suffixKind('beef')).toBeNull();
    expect(suffixKind('9c43')).toBe('round');
    expect(themeInName('bar-koyu')).toBe('dark');
    expect(themeInName('bar-light-390')).toBe('light');
    expect(themeInName('dark-mode-toggle')).toBeNull();
  });

  it('calls one-word-apart markup alike, a different part not, and a tiny master never', () => {
    expect(htmlLikeness(BAR_BODY('Bildirimler'), BAR_BODY('Ayarlar'))).toBeGreaterThanOrEqual(0.8);
    expect(htmlLikeness(BAR_BODY('Bildirimler'), OTHER)).toBe(0);
    expect(htmlLikeness('<b>{{x}}</b>', '<b>{{x}}</b>')).toBe(0);
  });

  it('reads and rewrites a nested use with its variant as the renderer reads it', () => {
    const html = '<dc-use master="kit/a" variant="x" label="Hi"></dc-use><dc-use master=b></dc-use><dc-use master="c" variant="y" variant="z"></dc-use>';
    expect(useRefsOf(html)).toEqual([{ master: 'kit/a', variant: 'x' }, { master: 'b' }, { master: 'c', variant: 'y' }]);
    const out = rewriteUseRefs(html, (m) => (m === 'kit/a' ? { master: 'kit/k', variant: null } : m === 'b' ? { master: 'k', variant: 'v' } : m === 'c' ? { master: 'k', variant: 'w' } : null));
    expect(useRefsOf(out)).toEqual([{ master: 'kit/k' }, { master: 'k', variant: 'v' }, { master: 'k', variant: 'w' }]);
    expect(out).toContain('label="Hi"');
  });

  it('groups by stem and by markup, keeps the plainest name, lists theme names and unused masters', () => {
    const d = boardDesignOf([], null, 'x');
    const put = (name: string, html: string) => d.masters.set(name, { id: name, master: { name }, html });
    put('nav-arti', BAR_BODY('A'));
    put('nav-arti-390', '<b>+</b>');
    put('nav-arti-dark', '<b>+</b>');
    put('baslik-finans', BAR_BODY('Finans'));
    put('baslik-ogrenciler', BAR_BODY('Öğrenciler'));
    put('loner', OTHER);
    const r = duplicateReport('x', d, new Map([['nav-arti-390', 5]]));
    // The plainest name stays over the most drawn.
    const g = r.groups.find((x) => x.masters.includes('nav-arti-390'))!;
    expect(g.keep).toBe('nav-arti');
    expect(g.reasons).toContain('name');
    expect(g.merge).toBe(`dreamcontext whiteboard design merge x nav-arti ${g.masters.slice(1).join(' ')}`);
    expect(r.themeNamed).toEqual([{ master: 'nav-arti-dark', theme: 'dark' }]);
    expect(r.unused).toContain('loner');
    expect(r.unused).not.toContain('nav-arti-390');
  });
});

describe('fewer false alarms: chains, screens, steps, shared sheets, stand-in logos', () => {
  const words = (from: number, n: number) => Array.from({ length: n }, (_, i) => `<i>w${from + i}</i>`).join('');
  const blank = () => boardDesignOf([], null, 'x');
  const put = (d: ReturnType<typeof blank>, name: string, html: string, meta: Record<string, unknown> = {}) =>
    d.masters.set(name, { id: name, master: { name, ...meta }, html });

  it('never grows a group along a chain: a~b and b~c but a not ~c stay apart', () => {
    // 100 words each, sliding by 8: neighbours are alike, the two ends are not.
    const d = blank();
    put(d, 'alfa', `<div>${words(0, 100)}</div>`);
    put(d, 'beta', `<div>${words(8, 100)}</div>`);
    put(d, 'gama', `<div>${words(16, 100)}</div>`);
    expect(htmlLikeness(d.masters.get('alfa')!.html, d.masters.get('beta')!.html)).toBeGreaterThanOrEqual(0.8);
    expect(htmlLikeness(d.masters.get('alfa')!.html, d.masters.get('gama')!.html)).toBeLessThan(0.8);
    const r = duplicateReport('x', d, new Map());
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].masters).toHaveLength(2);
    expect(r.groups[0].masters).toContain('beta');
  });

  it('compares screens by name only: two pages with one shell are not one part', () => {
    const d = blank();
    put(d, 'takvim-sayfasi', `<main>${words(0, 60)}<p>Takvim</p></main>`, { level: 'screen' });
    put(d, 'finans-sayfasi', `<main>${words(0, 60)}<p>Finans</p></main>`, { level: 'screen' });
    put(d, 'ogrenci-sayfasi', `<main>${words(0, 60)}<p>Ogrenci</p></main>`, { size: [390, 844] });
    put(d, 'takvim-sayfasi-1440', `<main>${words(0, 60)}<p>Takvim</p></main>`, { level: 'screen' });
    expect(isScreenMaster({ size: [390, 844] })).toBe(true);
    expect(isScreenMaster({ level: 'component', size: [1440, 72] })).toBe(false);
    const r = duplicateReport('x', d, new Map());
    expect(r.groups.map((g) => g.masters.sort())).toEqual([['takvim-sayfasi', 'takvim-sayfasi-1440']]);
    expect(r.groups[0].reasons).toEqual(['name']);
    // A new screen is never refused for its markup either.
    expect(similarMasters(d, 'odev-sayfasi', `<main>${words(0, 60)}<p>Odev</p></main>`, { level: 'screen' })).toEqual([]);
    expect(similarMasters(d, 'odev-parcasi', `<main>${words(0, 60)}<p>Odev</p></main>`)).toEqual([]);
  });

  it('reads a bare number as a step of a flow, the same step at two widths as one part', () => {
    expect(nameKey('ekran-yol-odeme-1')).not.toBe(nameKey('ekran-yol-odeme-2'));
    expect(nameKey('ekran-yol-odeme-1')).toBe(nameKey('ekran-yol-odeme-1-390'));
    expect(nameKey('bar-dark')).toBe(nameKey('bar'));
    const d = blank();
    for (const n of ['ekran-yol-1', 'ekran-yol-2', 'ekran-yol-3', 'ekran-yol-1-390']) put(d, n, `<p>${n}</p>`, { level: 'screen' });
    put(d, 'frame-phone', '<div></div>', { level: 'frame' });
    put(d, 'frame-desktop', '<div></div>', { level: 'frame' });
    const r = duplicateReport('x', d, new Map());
    // The shipped presets are never a repeat; only step 1 at two widths is.
    expect(r.groups.map((g) => g.masters.sort())).toEqual([['ekran-yol-1', 'ekran-yol-1-390']]);
  });

  it('does not count one pasted stylesheet as the same markup', () => {
    const sheet = `<style>${Array.from({ length: 40 }, (_, i) => `.c${i}{color:red;padding:${i}px}`).join('')}</style>`;
    const badge = `<script type="application/json" data-dc-master>{"level":"component"}</script>${sheet}<div class="rozet" style="width:98px;height:28px;outline:3px solid orange">Yeni</div>`;
    const strip = `<script type="application/json" data-dc-master>{"level":"component"}</script>${sheet}<div style="position:absolute;left:0;top:0;bottom:0;width:212px;background:#fff"></div>`;
    expect(htmlLikeness(badge, strip)).toBe(0);
  });

  const LOGO = '<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>';
  const navWith = (brand: string, tail: string, from = 0) => `<style>.na__fox{width:24px;height:24px;border-radius:50%}</style><nav class="na"><div class="na__brand">${brand}<b>Tilki</b></div>${words(from, 40)}<p>${tail}</p></nav>`;

  it('tells a stand-in logo from a real one', () => {
    expect(placeholderKind('nav-glass-a', navWith('<span class="na__fox">T</span>', 'x'))).toBe('logo');
    expect(placeholderKind('nav', '<header><span class="logo">LOGO</span></header>')).toBe('logo');
    expect(placeholderKind('nav-tilki', navWith('<dc-use master="tilki-maskot" w="24"></dc-use>', 'x'))).toBeNull();
    // A single letter that is not the brand (an avatar, a tab) is content.
    expect(placeholderKind('profil', '<div class="avatar"><span class="ini">M</span></div>')).toBeNull();
    expect(placeholderKind('kart-placeholder', '<div>Kart</div>')).toBe('other');
  });

  it('keeps the real part over a stand-in, and names the real logo for an all-stand-in group', () => {
    const d = blank();
    put(d, 'tilki-maskot', `<img alt="Tilki" src="data:image/png;base64,AAAA">${LOGO}`, { level: 'atom' });
    // The stand-in has the plainest name; the real one carries a width tail and still stays.
    put(d, 'nav-ust', navWith('<span class="na__fox">T</span>', 'x'));
    put(d, 'nav-ust-1440', navWith('<dc-use master="tilki-maskot" w="24"></dc-use>', 'x'));
    put(d, 'nav-glass-a', navWith('<span class="na__fox">T</span>', 'glass', 500));
    put(d, 'nav-glass-a-telefon', navWith('<span class="na__fox">T</span>', 'glass', 500));
    const r = duplicateReport('x', d, new Map());
    const ust = r.groups.find((g) => g.masters.includes('nav-ust'))!;
    expect(ust.keep).toBe('nav-ust-1440');
    expect(ust.placeholder).toBeUndefined();
    const glass = r.groups.find((g) => g.masters.includes('nav-glass-a'))!;
    expect(glass.masters.sort()).toEqual(['nav-glass-a', 'nav-glass-a-telefon']);
    expect(glass.placeholder).toBe(true);
    expect(glass.realPart).toBe('tilki-maskot');
    const lines = duplicateLines(r).join('\n');
    expect(lines).toContain('placeholder logo (a letter); real part: tilki-maskot');
    expect(lines).toContain('nest the real logo <dc-use master="tilki-maskot">');
  });
});

describe('design master refuses a new repeat (item 1)', () => {
  it('names the stem twin and the --variant path, writes nothing, and --new passes in one step', async () => {
    const b = await designBoard('Kit');
    await ok(['whiteboard', 'design', 'master', b, 'nav-arti', '--file', file('a.html', BAR(BAR_META))]);
    const before = bytes(b);
    const r = await run(['whiteboard', 'design', 'master', b, 'nav-arti-390', '--file', file('o.html', OTHER)]);
    expect(r.code).toBe(1);
    expect(r.err + r.out).toMatch(/nav-arti \(same name stem\)/);
    expect(r.err + r.out).toMatch(/design use kit nav-arti --variant <v>/);
    expect(r.err + r.out).toMatch(/--new/);
    expect(bytes(b)).toBe(before);
    await ok(['whiteboard', 'design', 'master', b, 'nav-arti-390', '--file', file('o.html', OTHER), '--new']);
    expect(design(b).masters.has('nav-arti-390')).toBe(true);
    // An update of a master that exists is never checked.
    await ok(['whiteboard', 'design', 'master', b, 'nav-arti-390', '--file', file('o2.html', OTHER.replace('primary', 'surface'))]);
  });

  it('refuses almost the same HTML under another name, and a theme in the name', async () => {
    const b = await designBoard('Kit');
    await ok(['whiteboard', 'design', 'master', b, 'baslik-finans', '--file', file('a.html', BAR(BAR_META, 'Finans'))]);
    const r = await run(['whiteboard', 'design', 'master', b, 'baslik-ogrenciler', '--file', file('b.html', BAR(BAR_META, 'Öğrenciler'))]);
    expect(r.code).toBe(1);
    expect(r.err + r.out).toMatch(/baslik-finans \(\d+% the same HTML\)/);
    const t = await run(['whiteboard', 'design', 'master', b, 'toast-dark', '--file', file('t.html', OTHER)]);
    expect(t.code).toBe(1);
    expect(t.err + t.out).toMatch(/a theme is never a separate master/);
    expect(t.err + t.out).toMatch(/--theme dark/);
  });

  it('checks the libraries the board uses too', async () => {
    const kit = await designBoard('UI Kit');
    await ok(['whiteboard', 'design', 'master', kit, 'bar', '--file', file('a.html', BAR(BAR_META))]);
    const cal = await designBoard('Calendar');
    await ok(['whiteboard', 'design', 'use', cal, 'ui-kit/bar']);
    const r = await run(['whiteboard', 'design', 'master', cal, 'bar-1440', '--file', file('o.html', OTHER)]);
    expect(r.code).toBe(1);
    expect(r.err + r.out).toMatch(/ui-kit\/bar \(same name stem\)/);
    expect(r.err + r.out).toMatch(/design show ui-kit bar --raw/);
    expect(similarMasters(boardDesignOf([], null, 'z'), 'bar-1440', OTHER)).toEqual([]);
  });
});

/** UI Kit: bar (variant kurum), bar-dark, bar-390, bar-kurum; Calendar draws them as a library. */
async function repeated(): Promise<{ kit: string; cal: string; darkUse: string; kurumUse: string; plainUse: string }> {
  const kit = await designBoard('UI Kit', 'tr');
  await ok(['whiteboard', 'design', 'master', kit, 'bar', '--file', file('a.html', BAR(BAR_META))]);
  for (const n of ['bar-dark', 'bar-390', 'bar-kurum']) await ok(['whiteboard', 'design', 'master', kit, n, '--file', file(`${n}.html`, BAR(PLAIN_META)), '--new']);
  // A screen on the kit nests a copy; another kit master's use stays.
  await ok(['whiteboard', 'design', 'master', kit, 'screen', '--file', file('s.html', '<script type="application/json" data-dc-master>{"level":"screen","size":[390,844]}</script><main><dc-use master="bar-390"></dc-use><p>body</p></main>')]);
  await ok(['whiteboard', 'design', 'use', kit, 'bar-kurum']);
  const cal = await designBoard('Calendar');
  await ok(['whiteboard', 'design', 'master', cal, 'week', '--file', file('w.html', '<script type="application/json" data-dc-master>{"level":"screen","size":[390,844]}</script><main><dc-use master="ui-kit/bar-dark"></dc-use></main>')]);
  const darkUse = (await json(['whiteboard', 'design', 'use', cal, 'ui-kit/bar-dark'])).ids[0];
  const kurumUse = (await json(['whiteboard', 'design', 'use', cal, 'ui-kit/bar-kurum'])).ids[0];
  const plainUse = (await json(['whiteboard', 'design', 'use', cal, 'ui-kit/bar-390'])).ids[0];
  return { kit, cal, darkUse, kurumUse, plainUse };
}

describe('design list and doctor show possible duplicates (item 2)', () => {
  it('lists the group with its merge preview, the theme-named and the unused', async () => {
    const { kit } = await repeated();
    await ok(['whiteboard', 'design', 'master', kit, 'lonely', '--file', file('l.html', OTHER)]);
    const out = (await ok(['whiteboard', 'design', 'list', kit])).out;
    expect(out).toMatch(/Possible duplicates/);
    expect(out).toMatch(/4 masters, one part\? bar, bar-390, bar-dark, bar-kurum/);
    expect(out).toMatch(/design merge ui-kit bar bar-390 bar-dark bar-kurum/);
    expect(out).toMatch(/theme in the name .*bar-dark/);
    expect(out).toMatch(/unused .*lonely/);
    const j = await json(['whiteboard', 'design', 'list', kit]);
    expect(j.possibleDuplicates.groups[0].keep).toBe('bar');
    const doc = checkDesignDuplicates(root);
    const row = doc.find((c) => c.name === `Design duplicates: ${kit}`)!;
    expect(row.status).toBe('warn');
    expect(row.supportedFixes).toContain('dreamcontext whiteboard design merge ui-kit bar bar-390 bar-dark bar-kurum');
  });

  it('doctor says nothing is repeated on a clean design board, and nothing without one', async () => {
    expect(checkDesignDuplicates(root)).toEqual([]);
    const b = await designBoard('Kit');
    await ok(['whiteboard', 'design', 'master', b, 'bar', '--file', file('a.html', BAR(BAR_META))]);
    await ok(['whiteboard', 'design', 'use', b, 'bar']);
    expect(checkDesignDuplicates(root).map((c) => c.status)).toEqual(['ok']);
  });
});

describe('design merge (item 4)', () => {
  it('previews by default and writes nothing', async () => {
    const { kit, cal } = await repeated();
    const before = [bytes(kit), bytes(cal)];
    const r = await ok(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-dark', 'bar-390', 'bar-kurum']);
    expect(r.out).toMatch(/bar-dark -> bar · theme dark/);
    expect(r.out).toMatch(/inside screen: bar-390 -> bar/);
    expect(r.out).toMatch(/inside week: ui-kit\/bar-dark -> ui-kit\/bar/);
    expect(r.out).toMatch(/bar-kurum -> bar\/kurum/);
    expect(r.out).toMatch(/Preview: nothing written/);
    expect([bytes(kit), bytes(cal)]).toEqual(before);
    const j = await json(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-dark', 'bar-390', 'bar-kurum']);
    expect(j.preview).toBe(true);
    expect(j.boards.sort()).toEqual([cal, kit].sort());
    expect(j.archive).toBeNull();
  });

  it('--apply archives first, re-points every use (variant, theme, nested, library), then removes the copies', async () => {
    const { kit, cal, darkUse, kurumUse, plainUse } = await repeated();
    const r = await json(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-dark', 'bar-390', 'bar-kurum', '--apply']);
    expect(r.removed.sort()).toEqual(['bar-390', 'bar-dark', 'bar-kurum']);
    const k = design(kit);
    expect([...k.masters.keys()].sort()).toEqual(['bar', 'screen']);
    expect(useRefsOf(k.masters.get('screen')!.html)).toEqual([{ master: 'bar' }]);
    expect(k.uses.map((u) => u.use)).toEqual([{ master: 'bar', variant: 'kurum' }]);
    const c = design(cal);
    const use = (id: string) => c.uses.find((u) => u.id === id)!.use;
    expect(use(darkUse)).toEqual({ master: 'bar', lib: kit, theme: 'dark' });
    expect(use(kurumUse)).toEqual({ master: 'bar', lib: kit, variant: 'kurum' });
    expect(use(plainUse)).toEqual({ master: 'bar', lib: kit });
    expect(useRefsOf(c.masters.get('week')!.html)).toEqual([{ master: 'ui-kit/bar' }]);
    // Restorable: the archive board holds every folded master as it was.
    const a = design(r.archive);
    expect([...a.masters.keys()].sort()).toEqual(['bar-390', 'bar-dark', 'bar-kurum']);
    expect(readWhiteboard(root, r.archive).board.frontmatter.kind).toBe('design');
    // Nothing is left that names a folded master.
    const list = await json(['whiteboard', 'design', 'list', cal]);
    expect(list.problems.filter((p: { message: string }) => /bar-(dark|390|kurum)/.test(p.message))).toEqual([]);
  });

  it('finds its marked archive again on a renamed board, and the checks skip it', async () => {
    const { kit } = await repeated();
    const first = await json(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-dark', '--apply']);
    expect(readWhiteboard(root, first.archive).board.frontmatter['archive-of']).toBe(kit);
    // Renamed: the display name changes, the slug stays; the next merge uses the same archive.
    const { renameWhiteboard } = await import('../../src/lib/whiteboards/store.js');
    await renameWhiteboard(root, kit, 'Renamed Kit');
    const preview = await json(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-390']);
    expect(preview.archive).toBe(first.archive);
    expect(preview.boards).not.toContain(first.archive);
    const second = await json(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-390', '--apply']);
    expect(second.archive).toBe(first.archive);
    expect([...design(first.archive).masters.keys()].sort()).toEqual(['bar-390', 'bar-dark']);
    // Repeats on an archive are expected: no doctor row, no list group, no guard.
    expect(checkDesignDuplicates(root).some((c) => c.name.includes(first.archive))).toBe(false);
    expect((await ok(['whiteboard', 'design', 'list', first.archive])).out).not.toMatch(/Possible duplicates/);
    await ok(['whiteboard', 'design', 'master', first.archive, 'bar-light', '--file', file('x.html', BAR(PLAIN_META))]);
  });

  it('design archive marks a hand-made archive: the checks skip it, merge keeps its copies there; --clear undoes it', async () => {
    const { kit } = await repeated();
    const arc = await designBoard('Kit old rounds');
    await ok(['whiteboard', 'design', 'master', arc, 'menu-a', '--file', file('m1.html', BAR(PLAIN_META))]);
    expect((await run(['whiteboard', 'design', 'master', arc, 'menu-b', '--file', file('m2.html', BAR(PLAIN_META))])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'archive', arc])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'archive', arc, '--of', arc])).code).toBe(1);
    await ok(['whiteboard', 'design', 'archive', arc, '--of', kit]);
    expect(readWhiteboard(root, arc).board.frontmatter['archive-of']).toBe(kit);
    // Rounds go in without --new, and nothing about them is reported.
    await ok(['whiteboard', 'design', 'master', arc, 'menu-b', '--file', file('m2.html', BAR(PLAIN_META))]);
    expect(checkDesignDuplicates(root).some((c) => c.name.includes(arc))).toBe(false);
    expect((await ok(['whiteboard', 'design', 'list', arc])).out).not.toMatch(/Possible duplicates/);
    const r = await json(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-390', '--apply']);
    expect(r.archive).toBe(arc);
    expect(design(arc).masters.has('bar-390')).toBe(true);
    await ok(['whiteboard', 'design', 'archive', arc, '--clear']);
    expect(checkDesignDuplicates(root).some((c) => c.name === `Design duplicates: ${arc}`)).toBe(true);
  });

  it('an archived copy nesting a later drop never blocks that merge, and keeps drawing its own copy', async () => {
    const kit = await designBoard('Kit');
    await ok(['whiteboard', 'design', 'master', kit, 'btn', '--file', file('b.html', BAR(PLAIN_META))]);
    await ok(['whiteboard', 'design', 'master', kit, 'btn-dark', '--file', file('bd.html', BAR(PLAIN_META)), '--new']);
    await ok(['whiteboard', 'design', 'master', kit, 'card', '--file', file('c.html', '<div class="c"><dc-use master="btn"></dc-use></div>')]);
    await ok(['whiteboard', 'design', 'master', kit, 'card-dark', '--file', file('cd.html', '<div class="c"><dc-use master="btn-dark"></dc-use></div>'), '--new']);
    const first = await json(['whiteboard', 'design', 'merge', kit, 'card', 'card-dark', '--apply']);
    expect(useRefsOf(design(first.archive).masters.get('card-dark')!.html)).toEqual([{ master: `${kit}/btn-dark` }]);
    // The child pair doctor lists next: not refused by the archived parent.
    const second = await json(['whiteboard', 'design', 'merge', kit, 'btn', 'btn-dark', '--apply']);
    expect(second.archive).toBe(first.archive);
    expect(second.removed).toEqual(['btn-dark']);
    // The archived parent now nests the archived child: the snapshot still draws.
    const a = design(first.archive);
    expect(useRefsOf(a.masters.get('card-dark')!.html)).toEqual([{ master: 'btn-dark' }]);
    expect(a.masters.has('btn-dark')).toBe(true);
  });

  it('re-points another board\'s archive like any board, so its snapshot never dangles', async () => {
    const kit = await designBoard('Kit');
    await ok(['whiteboard', 'design', 'master', kit, 'btn', '--file', file('b.html', BAR(PLAIN_META))]);
    await ok(['whiteboard', 'design', 'master', kit, 'btn-dark', '--file', file('bd.html', BAR(PLAIN_META)), '--new']);
    const app = await designBoard('App');
    await ok(['whiteboard', 'design', 'master', app, 'hdr', '--file', file('h.html', `<header><dc-use master="${kit}/btn"></dc-use></header>`)]);
    await ok(['whiteboard', 'design', 'master', app, 'hdr-dark', '--file', file('hd.html', `<header><dc-use master="${kit}/btn-dark"></dc-use></header>`), '--new']);
    const first = await json(['whiteboard', 'design', 'merge', app, 'hdr', 'hdr-dark', '--apply']);
    expect(useRefsOf(design(first.archive).masters.get('hdr-dark')!.html)).toEqual([{ master: `${kit}/btn-dark` }]);
    const second = await json(['whiteboard', 'design', 'merge', kit, 'btn', 'btn-dark', '--apply']);
    expect(second.archive).not.toBe(first.archive);
    expect(second.removed).toEqual(['btn-dark']);
    expect(second.boards).toContain(first.archive);
    expect(useRefsOf(design(first.archive).masters.get('hdr-dark')!.html)).toEqual([{ master: `${kit}/btn` }]);
  });

  it('re-points an ordinary board that is merely named "... archive"; only the mark makes an archive', async () => {
    const { kit } = await repeated();
    const blog = await designBoard('Blog archive');
    expect(blog).toBe('blog-archive');
    const id = (await json(['whiteboard', 'design', 'use', blog, 'ui-kit/bar-dark'])).ids[0];
    const r = await json(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-dark', '--apply']);
    expect(r.boards).toContain(blog);
    expect(r.removed).toEqual(['bar-dark']);
    expect(design(blog).uses.find((u) => u.id === id)!.use).toEqual({ master: 'bar', lib: kit, theme: 'dark' });
  });

  it('waits for a board that does not parse but names the board, in the preview and on --apply', async () => {
    const { kit, cal } = await repeated();
    const calFile = resolveWhiteboardPath(root, cal).file;
    const good = readFileSync(calFile, 'utf-8');
    expect(good).toContain(`"lib": "${kit}"`);
    writeFileSync(calFile, good.replace(`"lib": "${kit}"`, `"lib": "${kit}" BROKEN`));
    const before = bytes(kit);
    const r = await run(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-dark', '--apply']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(new RegExp(`${cal} does not parse and names ${kit}`));
    expect(bytes(kit)).toBe(before);
    // A broken board that never names the kit does not hold the merge up.
    writeFileSync(calFile, good);
    const other = createWhiteboard(root, 'Notes', '').slug;
    writeFileSync(resolveWhiteboardPath(root, other).file, '---\nbroken: [\n---\n');
    await ok(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-dark']);
  });

  it('refuses a difference the kept master has no variant for, until --map says what it becomes', async () => {
    const kit = await designBoard('Kit');
    await ok(['whiteboard', 'design', 'master', kit, 'menu-bireysel', '--file', file('a.html', BAR(PLAIN_META))]);
    await ok(['whiteboard', 'design', 'master', kit, 'menu-kurum', '--file', file('b.html', BAR(PLAIN_META)), '--new']);
    await ok(['whiteboard', 'design', 'use', kit, 'menu-kurum']);
    const before = bytes(kit);
    const r = await run(['whiteboard', 'design', 'merge', kit, 'menu-bireysel', 'menu-kurum', '--apply']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/has no variant 'kurum'/);
    expect(r.out).toMatch(/--map menu-kurum=/);
    expect(bytes(kit)).toBe(before);
    const bad = await run(['whiteboard', 'design', 'merge', kit, 'menu-bireysel', 'menu-kurum', '--map', 'menu-kurum=nope']);
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/has no variant 'nope'/);
    const ok2 = await json(['whiteboard', 'design', 'merge', kit, 'menu-bireysel', 'menu-kurum', '--map', 'menu-kurum=', '--apply']);
    expect(ok2.removed).toEqual(['menu-kurum']);
    expect(ok2.archive).toBe('kit-archive');
    expect(design(kit).uses.map((u) => u.use)).toEqual([{ master: 'menu-bireysel' }]);
  });

  it('refuses a cycle, the kept master among the drops, an unknown name, a library ref and a missing theme', async () => {
    const kit = await designBoard('Kit');
    await ok(['whiteboard', 'design', 'master', kit, 'bar', '--file', file('a.html', BAR(PLAIN_META))]);
    await ok(['whiteboard', 'design', 'master', kit, 'bar-390', '--file', file('b.html', BAR(PLAIN_META)), '--new']);
    await ok(['whiteboard', 'design', 'master', kit, 'wrap', '--file', file('w.html', '<div><dc-use master="bar-390"></dc-use></div>')]);
    await ok(['whiteboard', 'design', 'master', kit, 'bar', '--file', file('a2.html', `${BAR(PLAIN_META)}<dc-use master="wrap"></dc-use>`)]);
    const cyc = await run(['whiteboard', 'design', 'merge', kit, 'bar', 'bar-390']);
    expect(cyc.code).toBe(1);
    expect(cyc.out).toMatch(/would draw itself/);
    expect((await run(['whiteboard', 'design', 'merge', kit, 'bar', 'bar'])).out).toMatch(/cannot also be merged away/);
    expect((await run(['whiteboard', 'design', 'merge', kit, 'bar', 'ghost'])).out).toMatch(/no master named 'ghost'/);
    expect((await run(['whiteboard', 'design', 'merge', kit, 'bar', 'other/bar-390'])).code).toBe(1);
    // A dark copy drawn on a board with no dark theme cannot keep its look: refused.
    const b2 = createWhiteboard(root, 'Bare', '', { design: true }).slug;
    await ok(['whiteboard', 'design', 'master', b2, 'tab', '--file', file('t.html', BAR(PLAIN_META))]);
    await ok(['whiteboard', 'design', 'master', b2, 'tab-dark', '--file', file('t2.html', BAR(PLAIN_META)), '--new']);
    await ok(['whiteboard', 'design', 'use', b2, 'tab-dark']);
    const nt = await run(['whiteboard', 'design', 'merge', b2, 'tab', 'tab-dark']);
    expect(nt.code).toBe(1);
    expect(nt.out).toMatch(/has no dark theme/);
  });
});
