import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli/program.js';
import { readWhiteboard } from '../../src/lib/whiteboards/store.js';
import { designShotHooks } from '../../src/cli/commands/whiteboard-design.js';
import { BoardShotError } from '../../src/lib/whiteboards/board-shots.js';
import {
  areasOutside,
  boardDesignOf,
  expandUse,
  inlinePictures,
  pictureBox,
  pictureDensity,
  pictureHtml,
  pictureIds,
  parseMasterSource,
  type MasterPicture,
} from '../../src/lib/whiteboards/design.js';
import { goValues } from '../../src/lib/whiteboards/design-links.js';
import { locateBoardFile } from '../../src/lib/whiteboards/files.js';
import { isOldGroup, itemOfSelector, itemProp, parseArea } from '../../src/lib/whiteboards/design-link-write.js';
import { assetCrumbFolder } from '../../dashboard/src/pages/design/designModel.js';
import { STUDIO_CHAT_LINE } from '../../src/lib/studio/pointer.js';
import { patchStudio } from '../../src/lib/studio/asset.js';
import { setBoardRole } from '../../src/lib/whiteboards/design-roles.js';

/**
 * studio-yapi W1: picture screens (design master --picture), the link writer as a gate, a flow
 * always in a design, studio add files to a folder, moved assets closed for writing, the asset
 * crumb's folder, and the Studio line routing a product screen to a design screen.
 */

let project: string;
let home: string;
let root: string;
let cwd: string;
const realHooks = { ...designShotHooks };

async function run(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  const error = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { err.push(a.map(String).join(' ')); });
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => { out.push(String(chunk)); return true; });
  process.exitCode = undefined;
  try {
    await createProgram().parseAsync(argv, { from: 'user' });
  } finally {
    log.mockRestore();
    error.mockRestore();
    write.mockRestore();
  }
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  // eslint-disable-next-line no-control-regex
  const strip = (s: string[]) => s.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
  return { code, out: strip(out), err: strip(err) };
}
const ok = async (argv: string[]) => {
  const r = await run(argv);
  expect(r.code, r.err || r.out).toBe(0);
  return r;
};
const bad = async (argv: string[], re: RegExp) => {
  const r = await run(argv);
  expect(r.code, r.out).toBe(1);
  expect(r.err).toMatch(re);
  return r;
};
const file = (name: string, text: string | Buffer) => {
  const p = join(project, name);
  writeFileSync(p, text);
  return p;
};
/** A header-only PNG of w x h (the writer reads the size from IHDR); `seed` makes distinct bytes. */
const png = (name: string, w: number, h: number, seed = 0) => {
  const b = Buffer.alloc(33 + 4);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b.writeUInt32BE(seed, 33);
  return file(name, b);
};
const meta = (m: Record<string, unknown>) => `<script type="application/json" data-dc-master>${JSON.stringify(m)}</script>`;
const status = async () => JSON.parse((await ok(['design', 'status', '--json'])).out);
const masterOf = (flow: string, name: string) => boardDesignOf(readWhiteboard(root, flow).board.elements, null, flow).masters.get(name)!;
const codes = (s: { problems: { code: string }[] }) => s.problems.map((p) => p.code);

async function withFlow(name = 'Takvim', design = 'App'): Promise<string> {
  await ok(['design', 'system', 'init']);
  return JSON.parse((await ok(['design', 'flow', 'create', name, '--design', design, '--json'])).out).slug as string;
}
async function htmlScreen(flow: string, name: string, body: string, group = 'Ana', step = '1') {
  await ok(['design', 'master', flow, name, '--file', file(`${name}.html`, `${meta({ level: 'screen', size: [390, 844] })}${body}`)]);
  await ok(['design', 'screen', flow, name, '--group', group, '--step', step]);
  await ok(['whiteboard', 'design', 'use', flow, name]);
}

beforeEach(() => {
  cwd = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-studio-yapi-')));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-studio-yapi-home-')));
  vi.stubEnv('HOME', home);
  vi.stubEnv('TMPDIR', home);
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  process.chdir(project);
  designShotHooks.shoot = async () => { throw new BoardShotError('no browser in tests'); };
  designShotHooks.pick = async () => { throw new BoardShotError('no browser in tests'); };
  designShotHooks.measure = async () => { throw new BoardShotError('no browser in tests'); };
});
afterEach(() => {
  Object.assign(designShotHooks, realHooks);
  process.chdir(cwd);
  vi.unstubAllEnvs();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('picture meta (C1, pure)', () => {
  it('density and the design box for phone and desktop', () => {
    expect(pictureDensity(390, 'phone')).toEqual({ density: 1, matched: true });
    expect(pictureDensity(780, 'phone')).toEqual({ density: 2, matched: true });
    expect(pictureDensity(1170, 'phone')).toEqual({ density: 3, matched: true });
    expect(pictureDensity(1440, 'desktop')).toEqual({ density: 1, matched: true });
    expect(pictureDensity(2880, 'desktop')).toEqual({ density: 2, matched: true });
    expect(pictureDensity(1574, 'phone')).toEqual({ density: 1, matched: false });
    expect(pictureBox([1179, 2556], 'phone')).toEqual({ size: [390, 845], density: 3, matched: true });
    expect(pictureBox([1170, 4260], 'phone').size).toEqual([390, 1420]);
    expect(pictureBox([1120, 700], 'desktop')).toEqual({ size: [1120, 700], density: 1, matched: false });
  });

  it('round trips through the master source; the HTML holds one link per area, in percent', () => {
    const p: MasterPicture = { light: 'a'.repeat(40), dark: 'b'.repeat(40), density: 3, px: [1170, 2532], areas: [{ x: 0, y: 2400, w: 585, h: 132, go: 'takvim/hafta' }] };
    const html = pictureHtml(p, [390, 844], 'Ana');
    const src = `${meta({ level: 'screen', size: [390, 844], picture: p, nav: false })}${html}`;
    const parsed = parseMasterSource(src);
    expect(parsed.meta.picture).toEqual(p);
    expect(goValues(html)).toEqual(['takvim/hafta']);
    expect(html).toContain('left:0%;top:94.787%;width:50%;height:5.213%');
    expect(pictureIds(html).sort()).toEqual(['a'.repeat(40), 'b'.repeat(40)]);
  });

  it('inlinePictures picks the scheme, falls back to light, and draws a frame when bytes are missing', () => {
    const p: MasterPicture = { light: 'a'.repeat(40), dark: 'b'.repeat(40), density: 1, px: [390, 844] };
    const html = pictureHtml(p, [390, 844], 'Ana');
    const urls: Record<string, string> = { ['a'.repeat(40)]: 'data:image/png;base64,QQ==', ['b'.repeat(40)]: 'data:image/png;base64,Qg==' };
    expect(inlinePictures(html, 'light', (id) => urls[id] ?? null)).toContain('src="data:image/png;base64,QQ=="');
    expect(inlinePictures(html, 'dark', (id) => urls[id] ?? null)).toContain('src="data:image/png;base64,Qg=="');
    expect(inlinePictures(html, 'dark', (id) => (id === 'a'.repeat(40) ? urls[id]! : null))).toContain('base64,QQ==');
    expect(inlinePictures(html, 'light', () => null)).toContain('dc-picture-missing');
    expect(inlinePictures(html, 'light', () => 'javascript:alert(1)')).toContain('dc-picture-missing');
  });

  it('areasOutside and the area parser', () => {
    const p: MasterPicture = { light: 'a'.repeat(40), density: 1, px: [390, 844], areas: [{ x: 0, y: 0, w: 10, h: 10, go: 'x' }, { x: 300, y: 800, w: 100, h: 10, go: 'y' }] };
    expect(areasOutside(p).map((a) => a.go)).toEqual(['y']);
    expect(parseArea('1,2.4,3,4')).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    expect(() => parseArea('1,2,3')).toThrow(/x,y,w,h/);
    expect(() => parseArea('1,2,0,4')).toThrow(/width and a height/);
    expect(() => parseArea('-1,2,3,4')).toThrow(/x,y,w,h/);
  });

  it('item props fold Turkish, old groups are named Eski', () => {
    expect(itemProp('Öğrenciler')).toBe('go-ogrenciler');
    expect(itemProp('Ödev Takibi')).toBe('go-odev-takibi');
    expect(() => itemProp('***')).toThrow(/--item/);
    expect(itemOfSelector('text=Takvim')).toBe('Takvim');
    expect(itemOfSelector('[data-tab=takvim]')).toBe('takvim');
    expect(itemOfSelector('#ders')).toBe('ders');
    expect(itemOfSelector('.tab')).toBeNull();
    expect(isOldGroup('Dreamcontext PWA/Eski')).toBe(true);
    expect(isOldGroup('Dreamcontext PWA/ESKİ')).toBe(true);
    expect(isOldGroup('Dreamcontext PWA')).toBe(false);
    expect(isOldGroup(null)).toBe(false);
  });
});

describe('design master --picture (criteria 1, 2, 14)', () => {
  it('light + dark + desktop make one screen with two theme cards and a desktop device', async () => {
    const flow = await withFlow();
    await ok(['design', 'master', flow, 'ana', '--picture', png('a.png', 1170, 2532, 1), '--picture-dark', png('b.png', 1170, 2532, 2)]);
    await ok(['design', 'screen', flow, 'ana', '--group', 'Ana', '--step', '1']);
    await ok(['design', 'master', flow, 'ana', '--device', 'desktop', '--picture', png('c.png', 2880, 1800, 3)]);
    const s = await status();
    const sc = s.flows.find((f: { slug: string }) => f.slug === flow).groups.flatMap((g: { screens: unknown[] }) => g.screens).find((x: { master: string }) => x.master === 'ana');
    expect(sc.size).toEqual([390, 844]);
    expect(sc.cards).toHaveLength(2);
    expect(sc.devices.desktop.size).toEqual([1440, 900]);
    expect(codes(s)).not.toContain('picture-missing');
    const m = masterOf(flow, 'ana').master;
    expect(m.picture).toMatchObject({ density: 3, px: [1170, 2532] });
    expect(m.picture!.dark).toBeTruthy();
    // A picture whose bytes are gone is named.
    rmSync(locateBoardFile(root, flow, m.picture!.dark!).file);
    expect(codes(await status())).toContain('picture-missing');
  });

  it('a tall capture keeps its height (it scrolls inside the frame), capped at the screen maximum', async () => {
    const flow = await withFlow();
    const r = await ok(['design', 'master', flow, 'uzun', '--picture', png('u.png', 1170, 4260)]);
    expect(r.out).toMatch(/1170x4260 px @3 = 390x1420/);
    expect(masterOf(flow, 'uzun').master.size).toEqual([390, 1420]);
  });

  it('refuses a dark picture of another size, both flags, --file with --picture, and a picture on no flow', async () => {
    const flow = await withFlow();
    await bad(['design', 'master', flow, 'ana', '--picture', png('a.png', 1170, 2532), '--picture-dark', png('b.png', 1170, 2000, 1)], /one pair of the same size/);
    await bad(['design', 'master', flow, 'ana', '--picture', png('a.png', 1170, 2532), '--picture-dark', png('b.png', 1170, 2532, 1), '--no-dark'], /cannot go together/);
    await bad(['design', 'master', flow, 'ana', '--picture', png('a.png', 1170, 2532), '--file', file('x.html', '<main></main>')], /never both/);
    await bad(['design', 'master', 'ana', '--picture', png('a.png', 1170, 2532)], /goes on a flow/);
    await bad(['design', 'master', flow, 'yok', '--picture-dark', png('b.png', 1170, 2532, 1)], /no light picture yet/);
  });

  it('criterion 14: a light rewrite at a new size with a stored dark is refused; at the same size the dark is kept; --no-dark drops it', async () => {
    const flow = await withFlow();
    await ok(['design', 'master', flow, 'ana', '--picture', png('a.png', 1170, 2532, 1), '--picture-dark', png('b.png', 1170, 2532, 2)]);
    const dark = masterOf(flow, 'ana').master.picture!.dark;
    await bad(['design', 'master', flow, 'ana', '--picture', png('c.png', 1170, 3000, 3)], /--picture-dark <file>\) or drop it \(--no-dark\)/);
    const same = await ok(['design', 'master', flow, 'ana', '--picture', png('d.png', 1170, 2532, 4)]);
    expect(same.out).toMatch(/dark kept/);
    expect(masterOf(flow, 'ana').master.picture!.dark).toBe(dark);
    const gone = await ok(['design', 'master', flow, 'ana', '--picture', png('e.png', 1170, 3000, 5), '--no-dark']);
    expect(gone.out).toMatch(/dark picture dropped/);
    expect(masterOf(flow, 'ana').master.picture!.dark).toBeUndefined();
  });
});

describe('design link add (criteria 3, 4, 7)', () => {
  it('an area on a picture screen is a link; a picture rewrite keeps it; rm removes it; outside is reported', async () => {
    const flow = await withFlow();
    await ok(['design', 'master', flow, 'ana', '--picture', png('a.png', 1170, 2532, 1)]);
    await ok(['design', 'screen', flow, 'ana', '--group', 'Ana', '--step', '1']);
    await htmlScreen(flow, 'hafta', '<main>hafta</main>', 'Ana', '2');
    await ok(['design', 'link', 'add', flow, 'ana', 'hafta', '--area', '0,2400,585,132']);
    const again = JSON.parse((await ok(['design', 'link', 'add', flow, 'ana', 'hafta', '--area', '0,2400,585,132', '--json'])).out);
    expect(again.area).toBe(1);
    const html = () => masterOf(flow, 'ana').html;
    expect(goValues(html())).toEqual(['hafta']);
    await ok(['design', 'master', flow, 'ana', '--picture', png('b.png', 1170, 2532, 2)]);
    expect(goValues(html())).toEqual(['hafta']);
    await ok(['design', 'master', flow, 'ana', '--picture', png('c.png', 1170, 2000, 3)]);
    const st = await status();
    expect(codes(st)).toContain('area-outside');
    // The number an agent reads is the one rm takes: status, links and rm name it with its box.
    expect(st.problems.find((x: { code: string }) => x.code === 'area-outside').text).toMatch(/#1 0,2400,585,132 → hafta.*--area 1/);
    const links = await ok(['design', 'links', flow]);
    expect(links.out).toMatch(/#1 0,2400,585,132 → hafta\s+outside the picture/);
    expect(JSON.parse((await ok(['design', 'links', flow, '--json'])).out).find((r: { area?: number }) => r.area === 1)).toMatchObject({ screen: 'ana', box: '0,2400,585,132', go: 'hafta', outside: true });
    // A restore brings the old picture back and keeps today's link areas.
    const lightNow = masterOf(flow, 'ana').master.picture!.light;
    await ok(['design', 'version', 'restore', flow, 'ana', '1']);
    expect(masterOf(flow, 'ana').master.picture!.light).not.toBe(lightNow);
    expect(goValues(html())).toEqual(['hafta']);
    await bad(['design', 'link', 'rm', flow, 'ana', '--area', '2'], /--area is 1-1/);
    const rm = await ok(['design', 'link', 'rm', flow, 'ana', '--area', '1']);
    expect(rm.out).toMatch(new RegExp(`undo: dreamcontext design link add ${flow} ana hafta --area 0,2400,585,132`));
    expect(goValues(html())).toEqual([]);
    expect(codes(await status())).not.toContain('area-outside');
  });

  it('refuses a target that is no screen, a folded -desktop layout and a bare part target; back is fine', async () => {
    const flow = await withFlow();
    await htmlScreen(flow, 'ana', '<main><a id="git">Git</a></main>');
    await htmlScreen(flow, 'hafta', '<main>h</main>', 'Ana', '2');
    await ok(['design', 'master', flow, 'hafta', '--device', 'desktop', '--file', file('hd.html', '<main>desk</main>')]);
    await bad(['design', 'link', 'add', flow, 'ana', '#git', 'hafte'], /hafte is not a screen: the nearest on .*hafta/);
    await bad(['design', 'link', 'add', flow, 'ana', '#git', 'hafta-desktop'], /not a screen.*hafta/);
    await bad(['design', 'link', 'add', flow, 'ana', '#git', 'yok/hafta'], /no flow 'yok'/);
    await ok(['design', 'link', 'add', flow, 'ana', '#git', 'back']);
    await ok(['design', 'link', 'add', flow, 'ana', '#git', 'hafta']);
    expect(goValues(masterOf(flow, 'ana').html)).toEqual(['hafta']);
    await ok(['design', 'master', 'tab-bar', '--file', file('t.html', `${meta({ level: 'organism' })}<nav><a>Takvim</a></nav>`)]);
    await bad(['design', 'link', 'add', 'system', 'tab-bar', 'text=Takvim', 'hafta'], /needs <flow>\/<screen> or back/);
  });

  it('an Eski target is refused from a current flow unless --old', async () => {
    const flow = await withFlow();
    const old = JSON.parse((await ok(['design', 'flow', 'create', 'Eski takvim', '--design', 'App/Eski', '--json'])).out).slug as string;
    await htmlScreen(flow, 'ana', '<main><a id="git">Git</a></main>');
    await htmlScreen(old, 'liste', '<main>l</main>');
    await bad(['design', 'link', 'add', flow, 'ana', '#git', `${old}/liste`], /old section.*--old/);
    await ok(['design', 'link', 'add', flow, 'ana', '#git', `${old}/liste`, '--old']);
  });

  it('a nav part leads nowhere until linked; with --variant each role carries its own target', async () => {
    const flow = await withFlow();
    await htmlScreen(flow, 'kurum-takvim', '<main>k</main>');
    await htmlScreen(flow, 'bireysel-takvim', '<main>b</main>', 'Ana', '2');
    await ok(['design', 'master', 'tab-bar', '--file', file('t.html', `${meta({ level: 'organism', variants: { kurum: {}, bireysel: {} } })}<nav><a>Takvim</a></nav>`)]);
    await ok(['design', 'nav', 'tab-bar']);
    expect(codes(await status())).toContain('nav-unlinked');
    await bad(['design', 'link', 'add', 'system', 'tab-bar', 'text=Takvim', `${flow}/kurum-takvim`, '--variant', 'veli'], /no variant 'veli'/);
    await ok(['design', 'link', 'add', 'system', 'tab-bar', 'text=Takvim', `${flow}/kurum-takvim`, '--variant', 'kurum']);
    await ok(['design', 'link', 'add', 'system', 'tab-bar', 'text=Takvim', `${flow}/bireysel-takvim`, '--variant', 'bireysel']);
    expect(codes(await status())).not.toContain('nav-unlinked');
    const s = await status();
    const sys = s.system.slug as string;
    const d = boardDesignOf(readWhiteboard(root, sys).board.elements, null, sys);
    expect(goValues(expandUse(d, { master: 'tab-bar', variant: 'kurum' }).body)).toEqual([`${flow}/kurum-takvim`]);
    expect(goValues(expandUse(d, { master: 'tab-bar', variant: 'bireysel' }).body)).toEqual([`${flow}/bireysel-takvim`]);
  });
});

describe('a flow is a section of a design (criteria 5, 7)', () => {
  it('lands in the one design, is refused with several, --design wins; outside one is a problem', async () => {
    await ok(['design', 'system', 'init']);
    // The first flow with no design makes one named after it; the next joins it.
    const one = JSON.parse((await ok(['design', 'flow', 'create', 'App', '--json'])).out);
    expect(one.design).toBe('App');
    const two = JSON.parse((await ok(['design', 'flow', 'create', 'Iki', '--json'])).out);
    expect(two.design).toBe('App');
    await ok(['design', 'flow', 'create', 'Uc', '--design', 'Panel']);
    await bad(['design', 'flow', 'create', 'Dort'], /2 designs \(App, Panel\)/);
    // A flow outside every design (an old board given the role by hand) is named; --design files it.
    await ok(['whiteboard', 'create', 'Gevsek']);
    await setBoardRole(root, 'gevsek', 'flow');
    expect(codes(await status())).toContain('flow-outside-design');
    await bad(['design', 'role', 'gevsek', 'flow'], /2 designs/);
    await ok(['design', 'role', 'gevsek', 'flow', '--design', 'App']);
    expect(codes(await status())).not.toContain('flow-outside-design');
  });
});

describe('Studio: default folder, moved assets, crumb, the Studio line (criteria 6, 8, 9, 10)', () => {
  it('studio add with no folder and no family files to Images or Videos and names --folder', async () => {
    const r = await ok(['studio', 'add', 'Kapak', '--kind', 'image', '--json']);
    expect(JSON.parse(r.out).folder).toBe('Images');
    const v = await ok(['studio', 'add', 'Tanitim', '--kind', 'video']);
    expect(v.out).toMatch(/filed in "Videos".*--folder/);
  });

  it('a moved asset refuses writes with the design command, is hidden, and a gone screen is moved-unresolved', async () => {
    const flow = await withFlow();
    await ok(['design', 'master', flow, 'ana', '--picture', png('a.png', 1170, 2532, 1), '--picture-dark', png('b.png', 1170, 2532, 2)]);
    await ok(['design', 'screen', flow, 'ana', '--group', 'Ana', '--step', '1']);
    const slug = JSON.parse((await ok(['studio', 'add', 'Ana ekran', '--kind', 'image', '--folder', 'Ekranlar', '--json'])).out).slug as string;
    await bad(['studio', 'set', slug, '--moved-to', `${flow}/yok`], /not a screen/);
    await ok(['studio', 'set', slug, '--moved-to', `${flow}/ana`]);
    await bad(['studio', 'version', 'add', slug, png('n.png', 10, 10)], new RegExp(`design master ${flow} ana --picture <file> --picture-dark <file>`));
    await bad(['studio', 'folder', 'add', slug, 'Baska'], /a design screen now/);
    const folders = JSON.parse((await ok(['studio', 'folder', 'list', '--json'])).out);
    expect(folders.flatMap((f: { assets: string[] }) => f.assets)).not.toContain(slug);
    const { assetState, libraryState } = await import('../../src/lib/studio/state.js');
    expect(assetState(root, slug)?.moved).toEqual({ flow, key: 'ana' });
    const lib = libraryState(root);
    expect(JSON.stringify(lib)).not.toContain(slug);
    // The screen goes: the asset comes back with a note, and status names it.
    await patchStudio(root, slug, { movedTo: `${flow}/gitti` });
    expect(codes(await status())).toContain('moved-unresolved');
    expect(JSON.stringify(libraryState(root))).toContain('moved screen not found');
    await ok(['studio', 'set', slug, '--moved-to', '']);
    expect(codes(await status())).not.toContain('moved-unresolved');
    await ok(['studio', 'folder', 'add', slug, 'Baska']);
  });

  it('the asset crumb names the folder it was opened from, else its first', () => {
    expect(assetCrumbFolder({ kind: 'asset', slug: 'x', folder: 'Tanitim' }, ['A'])).toBe('Tanitim');
    expect(assetCrumbFolder({ kind: 'asset', slug: 'x' }, ['A', 'B'])).toBe('A');
    expect(assetCrumbFolder({ kind: 'asset', slug: 'x' }, [])).toBeNull();
    expect(assetCrumbFolder({ kind: 'library', filter: 'all' }, ['A'])).toBeNull();
  });

  it('the Studio line says a product screen is a design screen and files with --folder', () => {
    expect(STUDIO_CHAT_LINE).toMatch(/An app screen is never a Studio image but a screen of its design/);
    expect(STUDIO_CHAT_LINE).toMatch(/--folder/);
  });
});
