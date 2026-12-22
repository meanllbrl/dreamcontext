import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli/program.js';
import { createWhiteboard, mutateWhiteboard, readWhiteboard, resolveWhiteboardPath } from '../../src/lib/whiteboards/store.js';
import { designShotHooks } from '../../src/cli/commands/whiteboard-design.js';
import { BoardShotError } from '../../src/lib/whiteboards/board-shots.js';
import { boardDesignOf, designPageOf, designResetCss, screensProblem } from '../../src/lib/whiteboards/design.js';
import { addComment, listComments, mergeCommentsJson, parseComments, replyToComment, serializeComments, setCommentResolved, type BoardComment } from '../../src/lib/whiteboards/comments.js';
import { designWithLibraries } from '../../src/lib/whiteboards/design-libraries.js';
import { systemBoard } from '../../src/lib/whiteboards/design-roles.js';
import { designSpecimen, designThemes } from '../../src/lib/whiteboards/design-pages.js';
import { designState } from '../../src/lib/whiteboards/design-state.js';

/**
 * Tilki Takvim > Studio (plan tilki-takvim-studio): C2 the comment fields and their role gate, C3
 * screen titles and the card ids part and theme comments ride on, C5 a part's specimen sized to its
 * content, C6 `relink --from-library` pointing borrowed parts at the system.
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
const json = async (argv: string[]) => JSON.parse((await ok([...argv, '--json'])).out);
const file = (name: string, text: string) => {
  const p = join(project, name);
  writeFileSync(p, text);
  return p;
};
const meta = (m: Record<string, unknown>) => `<script type="application/json" data-dc-master>${JSON.stringify(m)}</script>`;
const bytes = (slug: string) => readFileSync(resolveWhiteboardPath(root, slug).file, 'utf-8');
const design = (slug: string) => boardDesignOf(readWhiteboard(root, slug).board.elements, null, slug);
const owner = { author: 'Mehmet', by: 'owner' as const };

beforeEach(() => {
  cwd = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-takvim-studio-')));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-takvim-studio-home-')));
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

/** A system with one part (`week-grid`) and a flow with one screen placed in it. */
async function systemAndFlow(): Promise<{ sys: string; flow: string; partCard: string; themeCard: string; screenCard: string }> {
  await ok(['design', 'system', 'init', '--preset', 'none']);
  await ok(['design', 'master', 'week-grid', '--file', file('w.html', `${meta({ level: 'component' })}<div class="wg">grid</div>`)]);
  const sys = systemBoard(root)!;
  const flow = (await json(['design', 'flow', 'create', 'Takvim'])).slug as string;
  await ok(['design', 'master', flow, 'ders-ekle', '--file', file('s.html', `${meta({ level: 'screen', size: [390, 844], variants: { bos: {} } })}<main><dc-use master="${sys}/week-grid"></dc-use></main>`)]);
  const u = await json(['whiteboard', 'design', 'use', flow, 'ders-ekle']);
  const s = designState(root);
  const partCard = s.system!.masters.find((m) => m.name === 'week-grid')!.cardId!;
  const themes = designThemes(root)!;
  const themeCard = themes.cards[themes.defaultTheme!]!;
  return { sys, flow, partCard, themeCard, screenCard: u.ids[0] };
}

describe('C2: comment fields by board role', () => {
  it('a part comment keeps its scheme, a token-row comment its token; a reply, a resolve and a merge keep both', async () => {
    const { sys, partCard, themeCard } = await systemAndFlow();
    const part = await addComment(root, sys, { ...owner, text: 'gap too big', elementId: partCard, x: 12, y: 30, ox: 12, oy: 30, w: 40, h: 20, scheme: 'dark' });
    expect(part).toMatchObject({ elementId: partCard, scheme: 'dark', w: 40, h: 20 });
    const tok = await addComment(root, sys, { ...owner, text: 'too pale', elementId: themeCard, x: 0, y: 0, ox: 0, oy: 0, token: 'text-muted' });
    expect(tok.token).toBe('text-muted');
    await replyToComment(root, sys, tok.id, { ...owner, text: 'agreed' });
    await setCommentResolved(root, sys, tok.id, true);
    const after = listComments(root, sys);
    expect(after.find((c) => c.id === tok.id)).toMatchObject({ token: 'text-muted', replies: [{ text: 'agreed' }] });
    expect(after.find((c) => c.id === part.id)).toMatchObject({ scheme: 'dark' });
    // A git merge where only the other side touched the comment keeps the token and the scheme.
    const base = serializeComments(after);
    const theirs = serializeComments(after.map((c) => ({ ...c, text: `${c.text}!` })));
    const merged = parseComments(mergeCommentsJson(base, base, theirs));
    expect(merged.find((c) => c.id === tok.id)).toMatchObject({ token: 'text-muted', text: 'too pale!' });
    expect(merged.find((c) => c.id === part.id)).toMatchObject({ scheme: 'dark' });
  });

  it('the gate: a token only on a theme card, a scheme only on a part card, neither on a flow; t never on a flow', async () => {
    const { sys, flow, partCard, themeCard, screenCard } = await systemAndFlow();
    await expect(addComment(root, sys, { ...owner, text: 'x', elementId: partCard, token: 'bg' })).rejects.toThrow(/only for a comment on a theme/);
    await expect(addComment(root, sys, { ...owner, text: 'x', elementId: themeCard, scheme: 'light' })).rejects.toThrow(/only for a comment on a part/);
    await expect(addComment(root, sys, { ...owner, text: 'x', elementId: partCard, scheme: 'sepia' })).rejects.toThrow(/light or dark/);
    await expect(addComment(root, sys, { ...owner, text: 'x', elementId: themeCard, token: 'Bad Token' })).rejects.toThrow(/token key/);
    await expect(addComment(root, flow, { ...owner, text: 'x', elementId: screenCard, scheme: 'dark' })).rejects.toThrow(/not a field of a comment on a flow/);
    await expect(addComment(root, flow, { ...owner, text: 'x', elementId: screenCard, t: 100 })).rejects.toThrow(/not a field/);
    // A plain board takes none of them, as before.
    const plain = createWhiteboard(root, 'Plain', '', { by: 'agent' }).slug;
    await expect(addComment(root, plain, { ...owner, text: 'x', x: 1, y: 1, w: 10, h: 10 })).rejects.toThrow(/Studio/);
    // The CLI goes through the same gate: a second on a flow is refused there too.
    const r = await run(['whiteboard', 'comments', 'add', flow, 'late', '--t', '1']);
    expect(r.code).toBe(1);
    expect(r.err + r.out).toMatch(/not a field of a comment on a flow/);
  });

  it('a region on a screen is kept; write bounds refuse an out-of-range place; an old file reads byte for byte', async () => {
    const { flow, screenCard } = await systemAndFlow();
    const c = await addComment(root, flow, { ...owner, text: 'move this', elementId: screenCard, x: 10, y: 1400, ox: 10, oy: 1400, w: 120, h: 60, size: 'phone' });
    expect(c).toMatchObject({ oy: 1400, w: 120, h: 60, size: 'phone' });
    await expect(addComment(root, flow, { ...owner, text: 'x', elementId: screenCard, ox: 10, oy: 30000, size: 'phone' })).rejects.toThrow(/oy is 0 to 20000/);
    await expect(addComment(root, flow, { ...owner, text: 'x', elementId: screenCard, ox: 10, oy: 10, w: 0, h: 10 })).rejects.toThrow(/region needs w and h/);
    await expect(addComment(root, flow, { ...owner, text: 'x', elementId: screenCard, ox: 10, oy: 10, w: 10, h: 25000 })).rejects.toThrow(/region needs w and h/);
    const old: BoardComment = { id: 'cabc12345', author: 'a', by: 'owner', at: '2026-12-08T00:00:00.000Z', x: -40, y: 2, elementId: 'e1', ox: -3, oy: 99999, text: 'x', replies: [] };
    const text = serializeComments([old]);
    expect(parseComments(text)).toEqual([old]);
  });
});

describe('C3: screen titles and card ids', () => {
  it('design screen --title stores a cleaned title beside group and step; "" clears it; the state shows it', async () => {
    const { flow } = await systemAndFlow();
    await ok(['design', 'screen', flow, 'ders-ekle', '--group', 'Planlama ve ekleme', '--step', '1', '--title', 'Ders ekle\n· boş  ']);
    await ok(['design', 'screen', flow, 'ders-ekle', '--variant', 'bos', '--group', 'Planlama ve ekleme', '--step', '2', '--title', 'Ders ekle · boş durum']);
    const m = design(flow).masters.get('ders-ekle')!.master;
    expect(m.screens).toEqual({ '*': { group: 'Planlama ve ekleme', step: 1, title: 'Ders ekle · boş' }, bos: { group: 'Planlama ve ekleme', step: 2, title: 'Ders ekle · boş durum' } });
    const sc = designState(root).flows.find((f) => f.slug === flow)!.groups[0]!.screens[0]!;
    expect(sc.title).toBe('Ders ekle · boş');
    await ok(['design', 'screen', flow, 'ders-ekle', '--title', '']);
    expect(design(flow).masters.get('ders-ekle')!.master.screens!['*']).toEqual({ group: 'Planlama ve ekleme', step: 1 });
    const long = await run(['design', 'screen', flow, 'ders-ekle', '--title', 'x'.repeat(121)]);
    expect(long.code).toBe(1);
  });

  it('screensProblem accepts a one-line title and refuses a control character or an over-long one', () => {
    expect(screensProblem({ '*': { group: 'A', step: 1, title: 'Hafta · boş' } })).toBeNull();
    expect(screensProblem({ '*': { title: 'a\nb' } })).toMatch(/title/);
    expect(screensProblem({ '*': { title: 'x'.repeat(121) } })).toMatch(/title/);
    expect(screensProblem({ '*': { title: '' } })).toMatch(/title/);
  });

  it('the specimen carries its part card id; the themes view its theme card ids and default', async () => {
    const { sys, partCard, themeCard } = await systemAndFlow();
    const ids = new Set(readWhiteboard(root, sys).board.elements.map((e) => e.id));
    expect(ids.has(partCard) && ids.has(themeCard)).toBe(true);
    expect(designSpecimen(root, 'week-grid')!.cardId).toBe(partCard);
    const t = designThemes(root)!;
    expect(Object.keys(t.cards).length).toBe(t.themes.length);
    expect(t.defaultTheme).toBe(t.themes[0]!.name);
  });
});

describe('C5: an unsized part\'s specimen is as tall as its content', () => {
  it('the specimen reset has no height:100% and no vertical centring; canvas cards and screens keep theirs', async () => {
    await systemAndFlow();
    const spec = designSpecimen(root, 'week-grid')!;
    const reset = spec.page.css.find((c) => c.includes('box-sizing'))!;
    expect(reset).not.toMatch(/height:100%/);
    expect(reset).not.toMatch(/align-items:center/);
    // Canvas cards keep today's rules, byte for byte.
    expect(designResetCss('component')).toMatch(/html,body\{margin:0;padding:0;height:100%\}/);
    expect(designResetCss('component')).toMatch(/align-items:center/);
    expect(designResetCss('screen', false, true)).toBe(designResetCss('screen'));
    expect(designResetCss('component', true, true)).toBe(designResetCss('component', true));
  });

  it('the dashboard mirror of design.ts is byte-identical', () => {
    const a = readFileSync(join(cwd, 'src/lib/whiteboards/design.ts'), 'utf-8');
    const b = readFileSync(join(cwd, 'dashboard/src/lib/whiteboardDesign.ts'), 'utf-8');
    expect(b).toBe(a);
  });
});

describe('C6: relink --from-library', () => {
  const BUTTON = `${meta({ level: 'atom', props: { label: 'OK' } })}<style>.b{background:var(--primary)}</style><button class="b">{{label}}</button>`;
  const BAR = `${meta({ level: 'component', size: [390, 56] })}<style>.nav{display:flex}</style><nav class="nav"><dc-use master="icon-button" label="Back"></dc-use></nav>`;
  async function designBoard(name: string): Promise<string> {
    const { slug } = createWhiteboard(root, name, '', { design: true });
    await ok(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
    return slug;
  }
  /** Kit and Calendar hold equal icon-button > top-bar; Odevler borrows Calendar's top-bar nested and as a card, and has a local part. */
  async function borrowing(): Promise<{ kit: string; cal: string; odev: string; screenUse: string; barUse: string; localUse: string }> {
    const kit = await designBoard('Kit');
    const cal = await designBoard('Calendar');
    for (const b of [kit, cal]) {
      await ok(['whiteboard', 'design', 'master', b, 'icon-button', '--file', file('i.html', BUTTON)]);
      await ok(['whiteboard', 'design', 'master', b, 'top-bar', '--file', file('t.html', BAR)]);
    }
    const odev = await designBoard('Odevler');
    await ok(['whiteboard', 'design', 'master', odev, 'chip', '--file', file('c.html', `${meta({ level: 'atom' })}<i>chip</i>`)]);
    await ok(['whiteboard', 'design', 'master', odev, 'screen', '--file', file('s.html', `${meta({ level: 'screen', size: [390, 844] })}<main><dc-use master="${cal}/top-bar"></dc-use><dc-use master="chip"></dc-use><p>body</p></main>`)]);
    const s = await json(['whiteboard', 'design', 'use', odev, 'screen']);
    const b = await json(['whiteboard', 'design', 'use', odev, `${cal}/top-bar`, '--theme', 'dark']);
    const l = await json(['whiteboard', 'design', 'use', odev, 'chip']);
    return { kit, cal, odev, screenUse: s.ids[0], barUse: b.ids[0], localUse: l.ids[0] };
  }

  it('--dry-run lists the borrowed names (and what they reach), the cards and masters it would change, and writes nothing', async () => {
    const { kit, cal, odev } = await borrowing();
    const before = [bytes(kit), bytes(cal), bytes(odev)];
    const r = await json(['whiteboard', 'design', 'relink', odev, '--from-library', cal, '--to', kit, '--dry-run']);
    expect(r.names).toEqual([{ name: 'top-bar', class: 'equal', direct: true }, { name: 'icon-button', class: 'equal', direct: false }]);
    expect(r.instances).toHaveLength(1);
    expect(r.masters).toEqual([{ name: 'screen', refs: 1 }]);
    expect(r.refused).toEqual([]);
    expect([bytes(kit), bytes(cal), bytes(odev)]).toEqual(before);
  });

  it('a real run points the nested use and the use card at the system; local uses stay; every screen draws the same', async () => {
    const { kit, cal, odev, screenUse, barUse, localUse } = await borrowing();
    const pageOf = () => {
      const b = readWhiteboard(root, odev).board;
      return designPageOf(designWithLibraries(root, b, odev), b.elements.find((e) => e.id === screenUse)!)!;
    };
    const before = pageOf();
    const localBefore = JSON.stringify(readWhiteboard(root, odev).board.elements.find((e) => e.id === localUse));
    const r = await json(['whiteboard', 'design', 'relink', odev, '--from-library', cal, '--to', kit]);
    expect(r.changed.sort()).toEqual([barUse, design(odev).masters.get('screen')!.id].sort());
    expect(design(odev).masters.get('screen')!.html).toContain(`<dc-use master="${kit}/top-bar">`);
    expect(design(odev).masters.get('screen')!.html).toContain('<dc-use master="chip">');
    const bar = readWhiteboard(root, odev).board.elements.find((e) => e.id === barUse)!;
    expect((bar.customData as { dc: { use: unknown } }).dc.use).toEqual({ master: 'top-bar', theme: 'dark', lib: kit });
    expect(JSON.stringify(readWhiteboard(root, odev).board.elements.find((e) => e.id === localUse))).toBe(localBefore);
    const after = pageOf();
    expect(after.problems).toEqual(before.problems);
    // Same drawing: only the library mark on the wrappers differs.
    const unmark = (s: string) => s.replace(new RegExp(` data-dc-lib="(${kit}|${cal})"`, 'g'), '');
    expect(unmark(after.body)).toBe(unmark(before.body));
    // Nobody borrows from Calendar any more.
    const users = await json(['whiteboard', 'design', 'users', cal]);
    expect(JSON.stringify(users)).not.toContain(odev);
  });

  it('a part that differs on --to (even one only reached) refuses the whole call and writes nothing', async () => {
    const { kit, cal, odev } = await borrowing();
    await ok(['whiteboard', 'design', 'master', kit, 'icon-button', '--file', file('i2.html', BUTTON.replace('OK', 'Different'))]);
    const before = [bytes(kit), bytes(odev)];
    const r = await run(['whiteboard', 'design', 'relink', odev, '--from-library', cal, '--to', kit]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/conflict icon-button/);
    expect([bytes(kit), bytes(odev)]).toEqual(before);
    // A name missing on --to refuses as well.
    const kit2 = await designBoard('Kit Two');
    const r2 = await run(['whiteboard', 'design', 'relink', odev, '--from-library', cal, '--to', kit2]);
    expect(r2.code).toBe(1);
    expect(r2.out).toMatch(/is not on kit-two/);
    // Masters named alongside --from-library are refused.
    expect((await run(['whiteboard', 'design', 'relink', odev, 'screen', '--from-library', cal, '--to', kit])).code).toBe(1);
    expect(bytes(odev)).toBe(before[1]);
  });
});

describe('relink: a master whose UX note ends in a space (Tilki ders-detay-oneri, 9 Dec)', () => {
  it('the dry run and the real run agree, and the real run finishes both writes', async () => {
    const mk = async (name: string) => {
      const { slug } = createWhiteboard(root, name, '', { design: true });
      await ok(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
      return slug;
    };
    const lib = await mk('Kit');
    const cal = await mk('Calendar');
    await ok(['whiteboard', 'design', 'master', cal, 'detail', '--file', file('d.html', `${meta({ level: 'component', ux: 'Ders detayı' })}<section>detail</section>`)]);
    await ok(['whiteboard', 'design', 'use', cal, 'detail']);
    // A note written before notes were cleaned on write: it ends in a space.
    await mutateWhiteboard(root, cal, (b) => {
      const el = b.elements.find((e) => (e.customData as { dc?: { master?: { name?: string } } } | undefined)?.dc?.master?.name === 'detail')!;
      (el.customData as { dc: { master: { ux: string } } }).dc.master.ux = 'Ders detayı ';
    });
    expect(design(cal).masters.get('detail')!.master.ux).toBe('Ders detayı ');
    const dry = await json(['whiteboard', 'design', 'relink', cal, 'detail', '--to', lib, '--dry-run']);
    expect(dry.refused).toEqual([]);
    const libBefore = bytes(lib);
    const r = await run(['whiteboard', 'design', 'relink', cal, 'detail', '--to', lib]);
    expect(r.code, r.err || r.out).toBe(0);
    expect(bytes(lib)).not.toBe(libBefore);
    expect(design(lib).masters.get('detail')!.master.ux).toBe('Ders detayı');
    expect([...design(cal).uses].every((u) => u.use.master !== 'detail' || u.use.lib === lib)).toBe(true);
  });
});

describe('relink --from-library after the source moved its own parts (Tilki finans-design, 9 Dec)', () => {
  it('a part the source already re-pointed at the system (nested `<to>/x`) still compares equal', async () => {
    const mk = async (name: string) => {
      const { slug } = createWhiteboard(root, name, '', { design: true });
      await ok(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
      return slug;
    };
    const kit = await mk('Kit');
    const cal = await mk('Calendar');
    await ok(['whiteboard', 'design', 'master', cal, 'icon-button', '--file', file('i.html', `${meta({ level: 'atom' })}<button>i</button>`)]);
    await ok(['whiteboard', 'design', 'master', cal, 'top-bar', '--file', file('t.html', `${meta({ level: 'component' })}<nav><dc-use master="icon-button"></dc-use></nav>`)]);
    const odev = await mk('Odevler');
    await ok(['whiteboard', 'design', 'master', odev, 'screen', '--file', file('s.html', `${meta({ level: 'screen', size: [390, 844] })}<main><dc-use master="${cal}/top-bar"></dc-use></main>`)]);
    await ok(['whiteboard', 'design', 'use', odev, 'screen']);
    // The source moves its parts first: its own top-bar now nests kit/icon-button.
    await ok(['whiteboard', 'design', 'relink', cal, 'top-bar', '--to', kit]);
    const dry = await json(['whiteboard', 'design', 'relink', odev, '--from-library', cal, '--to', kit, '--dry-run']);
    expect(dry.refused).toEqual([]);
    expect(dry.names.map((n: { name: string; class: string }) => `${n.name}:${n.class}`)).toEqual(['top-bar:equal', 'icon-button:equal']);
    await ok(['whiteboard', 'design', 'relink', odev, '--from-library', cal, '--to', kit]);
    expect(design(odev).masters.get('screen')!.html).toContain(`<dc-use master="${kit}/top-bar">`);
  });
});
