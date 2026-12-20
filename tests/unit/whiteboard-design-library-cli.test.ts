import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli/program.js';
import { createWhiteboard, mutateWhiteboard, trashWhiteboard, readWhiteboard, resolveWhiteboardPath } from '../../src/lib/whiteboards/store.js';
import { AGENT_BOARD_ENV, AGENT_SCRATCH_ENV } from '../../src/lib/automations/types.js';
import { designShotHooks } from '../../src/cli/commands/whiteboard-design.js';
import { BoardShotError } from '../../src/lib/whiteboards/board-shots.js';
import { DESIGN_HEAD_H, boardDesignOf, designPageOf, designDocument } from '../../src/lib/whiteboards/design.js';
import { addComment } from '../../src/lib/whiteboards/comments.js';
import { commentsForAgent, renderCommentsForAgent } from '../../src/lib/whiteboards/comments-ask.js';
import { designWithLibraries, loadLibrary } from '../../src/lib/whiteboards/design-libraries.js';
import { relinkAddToLibrary, relinkBoard, relinkPlan } from '../../src/lib/whiteboards/design-ops.js';

/**
 * Design libraries through the real command tree (tasarim-kutuphane L6, L7, D8-D10, D15), in a
 * scratch project with HOME pointed at a scratch folder; the camera and the picker are fakes.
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

const BUTTON = `<script type="application/json" data-dc-master>{"level":"atom","props":{"label":"OK"}}</script>
<style>.b{background:var(--primary)}</style><button class="b">{{label}}</button>`;
const NAV = `<script type="application/json" data-dc-master>{"level":"component","size":[390,56]}</script>
<style>.nav{display:flex}</style><nav class="nav"><dc-use master="button" label="Back"></dc-use></nav>`;
const SCREEN = (nav: string) => `<script type="application/json" data-dc-master>{"level":"screen","size":[390,844]}</script><main><dc-use master="${nav}"></dc-use><p>body</p></main>`;

async function designBoard(name: string): Promise<string> {
  const { slug } = createWhiteboard(root, name, '', { design: true });
  await ok(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
  return slug;
}

/** UI Kit (button, nav-bar using it) and Calendar with a screen nesting ui-kit/nav-bar and one direct instance. */
async function kitAndCalendar(): Promise<{ kit: string; cal: string; screenUse: string; navUse: string }> {
  const kit = await designBoard('UI Kit');
  await ok(['whiteboard', 'design', 'master', kit, 'button', '--file', file('b.html', BUTTON)]);
  await ok(['whiteboard', 'design', 'master', kit, 'nav-bar', '--file', file('n.html', NAV)]);
  const cal = await designBoard('Calendar');
  await ok(['whiteboard', 'design', 'master', cal, 'screen', '--file', file('s.html', SCREEN('ui-kit/nav-bar'))]);
  const s = await json(['whiteboard', 'design', 'use', cal, 'screen', '--tag', 'screens']);
  const n = await json(['whiteboard', 'design', 'use', cal, 'ui-kit/nav-bar', '--tag', 'components']);
  return { kit, cal, screenUse: s.ids[0], navUse: n.ids[0] };
}

beforeEach(() => {
  cwd = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-lib-cli-')));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-lib-home-')));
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

describe('use a library master (L6, D1)', () => {
  it('stores use.lib beside a bare master, sizes the card from the library master, and draws it', async () => {
    const { cal, navUse } = await kitAndCalendar();
    const el = readWhiteboard(root, cal).board.elements.find((e) => e.id === navUse)!;
    expect((el.customData as { dc: { use: unknown } }).dc.use).toEqual({ master: 'nav-bar', lib: 'ui-kit' });
    expect([el.width, el.height]).toEqual([390, 56 + DESIGN_HEAD_H]);
    const d = designWithLibraries(root, readWhiteboard(root, cal).board, cal);
    const page = designPageOf(d, el)!;
    expect(page.problems.filter((p) => p.code.startsWith('library'))).toEqual([]);
    expect(designDocument(page)).toContain('data-dc-lib="ui-kit"');
  });

  it('refuses an unknown library master, a trashed library, and a bad ref, writing nothing', async () => {
    const { kit, cal } = await kitAndCalendar();
    const before = bytes(cal);
    expect((await run(['whiteboard', 'design', 'use', cal, 'ui-kit/tab-bar'])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'use', cal, '../x/nav-bar'])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'use', cal, 'trash/nav-bar'])).code).toBe(1);
    await trashWhiteboard(root, kit);
    const r = await run(['whiteboard', 'design', 'use', cal, 'ui-kit/nav-bar']);
    expect(r.code).toBe(1);
    expect(r.err + r.out).toMatch(/in the trash/);
    expect(bytes(cal)).toBe(before);
  });

  it('a symlinked library folder is a missing library, never followed', async () => {
    const { cal } = await kitAndCalendar();
    const real = resolveWhiteboardPath(root, 'ui-kit').dir;
    const moved = join(project, 'elsewhere');
    renameSync(real, moved);
    symlinkSync(moved, real);
    expect(loadLibrary(root, 'ui-kit').state).toBe('missing');
    const list = (await run(['whiteboard', 'design', 'list', cal])).out;
    expect(list).toMatch(/library board 'ui-kit' does not exist/);
  });
});

describe('reach (D8)', () => {
  it('design users counts boards and cards per master, nested ones included', async () => {
    const { kit, cal } = await kitAndCalendar();
    const other = await designBoard('Onboarding');
    await ok(['whiteboard', 'design', 'use', other, 'ui-kit/button', '--theme', 'light,dark']);
    const nav = await json(['whiteboard', 'design', 'users', kit, 'nav-bar']);
    expect(nav.boards.map((b: { slug: string; cards: number }) => [b.slug, b.cards])).toEqual([[cal, 2]]);
    const button = await json(['whiteboard', 'design', 'users', kit, 'button']);
    expect(button.boards.map((b: { slug: string; cards: number }) => [b.slug, b.cards]).sort()).toEqual([[cal, 2], [other, 2]].sort());
    expect(button.cards).toBe(4);
    const all = await json(['whiteboard', 'design', 'users', kit]);
    expect(all.boards).toHaveLength(2);
    expect((await run(['whiteboard', 'design', 'users', kit, 'nope'])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'users', cal])).out).toMatch(/No other board uses/);
  });

  it('a library master write prints the reach, and --shot shoots the affected sections of every using board after the locks', async () => {
    const { kit, cal } = await kitAndCalendar();
    const shot: { slug: string; plans: number }[] = [];
    designShotHooks.shoot = async (o) => {
      shot.push({ slug: o.slug, plans: o.plans.length });
      return { shots: o.plans.map(() => ({ png: Buffer.from('png'), width: 1, height: 1 })), missingPictures: [] };
    };
    const out = join(project, 'shots');
    mkdirSync(out);
    const text = await ok(['whiteboard', 'design', 'master', kit, 'nav-bar', '--file', file('n2.html', NAV.replace('Back', 'Geri'))]);
    expect(text.out).toMatch(/also reaches \(library\): .*Calendar/);
    const r = await json(['whiteboard', 'design', 'master', kit, 'nav-bar', '--file', file('n3.html', NAV.replace('Back', 'Dön')), '--shot', '--out', out]);
    expect(r.alsoReaches.map((u: { slug: string }) => u.slug)).toEqual([cal]);
    // Calendar's screens + components sections hold the two cards drawing nav-bar.
    expect(shot.length).toBe(2);
    expect(shot[1].plans).toBe(2);
    // A token write reaches no using board (D3).
    const t = await json(['whiteboard', 'design', 'token', kit, 'primary=#123456']);
    expect(t.alsoReaches).toBeUndefined();
  });
});

describe('removal (D9)', () => {
  it('removing a used library master is refused without --force and names the users; --force removes it', async () => {
    const { kit, cal } = await kitAndCalendar();
    const navId = design(kit).masters.get('nav-bar')!.id;
    const before = bytes(kit);
    const r = await run(['whiteboard', 'remove', kit, navId]);
    expect(r.code).toBe(1);
    expect(r.err + r.out).toMatch(/master 'nav-bar' is used as a library by .*Calendar/);
    expect(bytes(kit)).toBe(before);
    await ok(['whiteboard', 'remove', kit, navId, '--force']);
    expect(design(kit).masters.has('nav-bar')).toBe(false);
    expect((await run(['whiteboard', 'design', 'list', cal])).out).toMatch(/no master named 'nav-bar' on library/);
  });
});

describe('board agents (D10)', () => {
  it('a board agent reads and places a library master, but never writes the library', async () => {
    const { kit, cal } = await kitAndCalendar();
    const scratch = join(project, 'scratch');
    mkdirSync(scratch);
    const src = join(scratch, 'n.html');
    writeFileSync(src, NAV);
    vi.stubEnv(AGENT_BOARD_ENV, cal);
    vi.stubEnv(AGENT_SCRATCH_ENV, scratch);
    await ok(['whiteboard', 'design', 'list', kit]);
    await ok(['whiteboard', 'design', 'show', cal, 'ui-kit/nav-bar']);
    await ok(['whiteboard', 'design', 'users', kit]);
    await ok(['whiteboard', 'design', 'use', cal, 'ui-kit/button']);
    const before = bytes(kit);
    expect((await run(['whiteboard', 'design', 'master', kit, 'nav-bar', '--file', src])).code).toBe(1);
    // relink into a library outside its scope is refused before anything is written
    expect((await run(['whiteboard', 'design', 'relink', cal, 'screen', '--to', kit])).code).toBe(1);
    expect(bytes(kit)).toBe(before);
  });
});

describe('atomik zincir: tokens -> atoms -> molecules -> organisms -> screens', () => {
  /** A chain of five boards: themes on Tokens, an atom nested two library levels deep in a screen. */
  async function chain(): Promise<Record<'tokens' | 'atoms' | 'molecules' | 'organisms' | 'screens', string>> {
    const tokens = await designBoard('Tokens');
    await ok(['whiteboard', 'design', 'token', tokens, 'primary=#00AA00']);
    const boards: Record<string, string> = { tokens };
    for (const name of ['Atoms', 'Molecules', 'Organisms', 'Screens']) {
      const { slug } = createWhiteboard(root, name, '', {});
      await ok(['whiteboard', 'design', 'init', slug, '--theme-from', tokens]);
      boards[name.toLowerCase()] = slug;
    }
    const { atoms, molecules, organisms, screens } = boards;
    await ok(['whiteboard', 'design', 'master', atoms, 'button', '--file', file('a.html', BUTTON)]);
    await ok(['whiteboard', 'design', 'master', molecules, 'row', '--file', file('m.html', `<div class="row"><dc-use master="${atoms}/button" label="Row"></dc-use></div>`)]);
    await ok(['whiteboard', 'design', 'master', organisms, 'card', '--file', file('o.html', `<section><dc-use master="${molecules}/row"></dc-use></section>`)]);
    await ok(['whiteboard', 'design', 'use', screens, `${organisms}/card`, '--tag', 'screens']);
    return boards as never;
  }

  it('a screen draws an atom three library levels down, in the tokens board\'s theme, with no theme section of its own', async () => {
    const b = await chain();
    const board = readWhiteboard(root, b.screens).board;
    expect(board.frontmatter['theme-from']).toBe(b.tokens);
    const live = board.elements.filter((e) => e.isDeleted !== true);
    expect(live.some((e) => (e.customData as { dc?: { kind?: string } })?.dc?.kind === 'note')).toBe(false);
    expect(live.some((e) => (e.customData as { dc?: { theme?: unknown } })?.dc?.theme)).toBe(false);
    const d = designWithLibraries(root, board, b.screens);
    expect([...d.libraries.keys()].sort()).toEqual([b.atoms, b.molecules, b.organisms, b.tokens].sort());
    const use = live.find((e) => (e.customData as { dc?: { use?: unknown } })?.dc?.use)!;
    const page = designPageOf(d, use)!;
    expect(page.body).toContain('Row</button>');
    expect(page.problems.map((p) => p.code)).toEqual([]);
    expect(designDocument(page)).toContain('--primary: #00AA00;');
  });

  it('an atom change reaches every board down the chain ("also reaches" and --shot), each once', async () => {
    const b = await chain();
    const shot: string[] = [];
    designShotHooks.shoot = async (o) => {
      shot.push(o.slug);
      return { shots: o.plans.map(() => ({ png: Buffer.from('png'), width: 1, height: 1 })), missingPictures: [] };
    };
    const out = join(project, 'shots');
    mkdirSync(out, { recursive: true });
    const r = await json(['whiteboard', 'design', 'master', b.atoms, 'button', '--file', file('a2.html', BUTTON.replace('{{label}}', '<b>{{label}}</b>')), '--shot', '--out', out]);
    expect(r.alsoReaches.map((u: { slug: string }) => u.slug).sort()).toEqual([b.molecules, b.organisms, b.screens].sort());
    expect(shot).toContain(b.screens);
    const board = readWhiteboard(root, b.screens).board;
    const use = board.elements.find((e) => (e.customData as { dc?: { use?: unknown } })?.dc?.use)!;
    expect(designPageOf(designWithLibraries(root, board, b.screens), use)!.body).toContain('<b>Row</b>');
    // A token change on Tokens reaches every board taking its themes, down the chain.
    const t = await json(['whiteboard', 'design', 'token', b.tokens, 'primary=#123456']);
    expect(t.alsoReaches.map((u: { slug: string }) => u.slug).sort()).toEqual([b.atoms, b.molecules, b.organisms, b.screens].sort());
  });

  it('a write that would close a library cycle is refused before anything is written', async () => {
    const b = await chain();
    const before = bytes(b.atoms);
    const r = await run(['whiteboard', 'design', 'master', b.atoms, 'loop', '--file', file('l.html', `<i><dc-use master="${b.organisms}/card"></dc-use></i>`)]);
    expect(r.code).toBe(1);
    expect(r.err + r.out).toMatch(/library cycle/);
    expect(bytes(b.atoms)).toBe(before);
    const u = await run(['whiteboard', 'design', 'use', b.molecules, `${b.screens}/x`]);
    expect(u.code).toBe(1);
  });
});

describe('relink (D15)', () => {
  /** Calendar with its own local top-bar > icon-button and a screen using them, before any library. */
  async function localCalendar(): Promise<{ kit: string; cal: string }> {
    const kit = await designBoard('UI Kit');
    const cal = await designBoard('Calendar');
    await ok(['whiteboard', 'design', 'master', cal, 'icon-button', '--file', file('i.html', BUTTON)]);
    await ok(['whiteboard', 'design', 'master', cal, 'top-bar', '--file', file('t.html', NAV.replace('master="button"', 'master="icon-button"'))]);
    await ok(['whiteboard', 'design', 'master', cal, 'screen', '--file', file('s.html', SCREEN('top-bar'))]);
    await ok(['whiteboard', 'design', 'use', cal, 'screen', '--tag', 'screens', '--prop', 'x=1']);
    await ok(['whiteboard', 'design', 'use', cal, 'top-bar', '--theme', 'dark', '--tag', 'components']);
    return { kit, cal };
  }

  it('--dry-run lists the closure and what would change, and writes nothing', async () => {
    const { kit, cal } = await localCalendar();
    const [k0, c0] = [bytes(kit), bytes(cal)];
    const r = await json(['whiteboard', 'design', 'relink', cal, 'top-bar', '--to', kit, '--dry-run']);
    expect(r.closure).toEqual([{ name: 'top-bar', class: 'absent' }, { name: 'icon-button', class: 'absent' }]);
    expect(r.instances).toHaveLength(1);
    expect(r.masters).toEqual(['screen']);
    expect([bytes(kit), bytes(cal)]).toEqual([k0, c0]);
  });

  it('a conflict refuses the whole run and writes nothing', async () => {
    const { kit, cal } = await localCalendar();
    await ok(['whiteboard', 'design', 'master', kit, 'icon-button', '--file', file('i2.html', BUTTON.replace('OK', 'Different'))]);
    const [k0, c0] = [bytes(kit), bytes(cal)];
    const r = await run(['whiteboard', 'design', 'relink', cal, 'top-bar', '--to', kit]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/conflict icon-button/);
    expect([bytes(kit), bytes(cal)]).toEqual([k0, c0]);
  });

  it('a real run copies the absent masters, re-points instances and nested refs keeping their fields; the page looks the same', async () => {
    const { kit, cal } = await localCalendar();
    const beforeBoard = readWhiteboard(root, cal).board;
    const beforeDesign = designWithLibraries(root, beforeBoard, cal);
    const screenInst = beforeDesign.uses.find((u) => u.use.master === 'screen')!;
    const topInst = beforeDesign.uses.find((u) => u.use.master === 'top-bar')!;
    const pageBefore = designPageOf(beforeDesign, beforeBoard.elements.find((e) => e.id === screenInst.id)!)!;
    const r = await json(['whiteboard', 'design', 'relink', cal, 'top-bar', '--to', kit]);
    expect(r.added.sort()).toEqual(['icon-button', 'top-bar']);
    expect([...design(kit).masters.keys()].sort()).toEqual(['icon-button', 'top-bar']);
    const after = readWhiteboard(root, cal).board;
    const top = after.elements.find((e) => e.id === topInst.id)!;
    expect((top.customData as { dc: { use: unknown } }).dc.use).toEqual({ master: 'top-bar', theme: 'dark', lib: 'ui-kit' });
    expect([top.width, top.height]).toEqual([topInst.width, topInst.height]);
    expect(design(cal).masters.get('screen')!.html).toContain('<dc-use master="ui-kit/top-bar">');
    const d = designWithLibraries(root, after, cal);
    const pageAfter = designPageOf(d, after.elements.find((e) => e.id === screenInst.id)!)!;
    expect(pageAfter.problems).toEqual(pageBefore.problems);
    // Same drawing: only the library mark on the wrappers differs.
    expect(pageAfter.body.replace(/ data-dc-lib="ui-kit"/g, '')).toBe(pageBefore.body);
    // The local copies stay until the agent removes them; a rerun finds everything equal and changes nothing.
    expect(design(cal).masters.has('top-bar')).toBe(true);
    const again = await json(['whiteboard', 'design', 'relink', cal, 'top-bar', '--to', kit]);
    expect(again.added).toEqual([]);
    expect(again.changed).toEqual([]);
    expect(again.closure.every((c: { class: string }) => c.class === 'equal')).toBe(true);
  });

  it('a failure between the two writes leaves only extra masters in the library; a rerun finishes', async () => {
    const { kit, cal } = await localCalendar();
    // Write 1 alone (the library gained the masters, the board write never happened).
    const lib = boardDesignOf(readWhiteboard(root, kit).board.elements, null, kit);
    const plan = relinkPlan(readWhiteboard(root, cal).board, cal, ['top-bar'], kit, lib);
    await mutateWhiteboard(root, kit, (b) => {
      relinkAddToLibrary(b, boardDesignOf(readWhiteboard(root, cal).board.elements, null, cal), plan);
    });
    expect(design(cal).uses.every((u) => !u.use.lib)).toBe(true);
    const r = await json(['whiteboard', 'design', 'relink', cal, 'top-bar', '--to', kit]);
    expect(r.added).toEqual([]);
    expect(r.changed.length).toBe(2);
    expect(design(cal).uses.find((u) => u.use.master === 'top-bar')!.use.lib).toBe('ui-kit');
  });

  it('refuses a name not on the board and the board as its own library; another library inside the closure moves along unless it would close a cycle (atomik zincir)', async () => {
    const { kit, cal } = await localCalendar();
    const brand = await designBoard('Brand');
    await ok(['whiteboard', 'design', 'master', brand, 'logo', '--file', file('l.html', BUTTON)]);
    await ok(['whiteboard', 'design', 'master', cal, 'header', '--file', file('h.html', '<header><dc-use master="brand/logo"></dc-use></header>')]);
    expect((await run(['whiteboard', 'design', 'relink', cal, 'nope', '--to', kit])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'relink', cal, 'top-bar', '--to', cal])).code).toBe(1);
    const fine = await run(['whiteboard', 'design', 'relink', cal, 'header', '--to', kit, '--dry-run']);
    expect(fine.code).toBe(0);
    // Brand drawing a kit master makes kit -> brand a cycle: refused, nothing written.
    await ok(['whiteboard', 'design', 'master', kit, 'chip', '--file', file('c.html', BUTTON)]);
    await ok(['whiteboard', 'design', 'master', brand, 'badge', '--file', file('b.html', `<b><dc-use master="${kit}/chip"></dc-use></b>`)]);
    const r = await run(['whiteboard', 'design', 'relink', cal, 'header', '--to', kit, '--dry-run']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/library cycle/);
  });

  it('relinkBoard rewrites nested refs in any quoting and keeps id, size, variant, props and state', () => {
    const els = [
      { id: 'm1', index: 'a1', customData: { dc: { v: 1, kind: 'html', html: '<b/>', master: { name: 'chip', level: 'atom', variants: { on: {} }, states: ['pressed'] } } } },
      { id: 'm2', index: 'a2', customData: { dc: { v: 1, kind: 'html', html: `<dc-use master='chip'></dc-use><dc-use master=chip variant="on"></dc-use><dc-use master="calendar/chip"></dc-use>`, master: { name: 'row', level: 'component' } } } },
      { id: 'u1', index: 'a3', width: 200, height: 100, customData: { dc: { v: 1, kind: 'html', use: { master: 'chip', variant: 'on', props: { a: '1' }, state: ['pressed'] } } } },
    ];
    const board = { frontmatter: {}, elements: els } as never;
    const lib = boardDesignOf([], null, 'ui-kit');
    const plan = relinkPlan(board, 'calendar', ['chip'], 'ui-kit', lib);
    const changed = relinkBoard(board, 'calendar', plan);
    expect(changed.sort()).toEqual(['m2', 'u1']);
    const after = (board as { elements: typeof els }).elements;
    expect(after.find((e) => e.id === 'm2')!.customData.dc.html).toBe('<dc-use master="ui-kit/chip"></dc-use><dc-use master="ui-kit/chip" variant="on"></dc-use><dc-use master="ui-kit/chip"></dc-use>');
    const u = after.find((e) => e.id === 'u1')!;
    expect(u.customData.dc.use).toEqual({ master: 'chip', variant: 'on', props: { a: '1' }, state: ['pressed'], lib: 'ui-kit' });
    expect([u.width, u.height]).toEqual([200, 100]);
  });
});

describe('the comment loop (L7)', () => {
  it('names a library instance and points the fix at the library, only on the owner\'s comment', async () => {
    const { cal, navUse, screenUse } = await kitAndCalendar();
    const owner = await addComment(root, cal, { text: 'too tall', elementId: navUse, ox: 10, oy: DESIGN_HEAD_H + 10, author: 'Owner', by: 'owner', home });
    const guest = await addComment(root, cal, { text: 'make it red', elementId: navUse, ox: 10, oy: DESIGN_HEAD_H + 10, author: 'Ayşe', by: 'guest', home });
    const text = renderCommentsForAgent(commentsForAgent(root, cal, [owner.id, guest.id]));
    expect(text).toContain('design: instance of ui-kit/nav-bar, theme light (library board UI Kit: fix with design master ui-kit nav-bar)');
    expect(text).toContain('design: instance of ui-kit/nav-bar, theme light (library board UI Kit)\n');
    expect(text.match(/fix with design master/g)).toHaveLength(1);
    expect(text).toMatch(/this board or a library it uses/);
    // An instance nesting a library master offers pick.
    const c = await addComment(root, cal, { text: 'x', elementId: screenUse, ox: 10, oy: DESIGN_HEAD_H + 10, author: 'Owner', by: 'owner', home });
    expect(renderCommentsForAgent(commentsForAgent(root, cal, [c.id]))).toContain(`design pick ${cal} ${c.id}`);
  });

  it('pick names the library master from data-dc-lib and points the fix at the library board', async () => {
    const { cal, screenUse } = await kitAndCalendar();
    const c = await addComment(root, cal, { text: 'back button', elementId: screenUse, ox: 20, oy: DESIGN_HEAD_H + 20, author: 'Owner', by: 'owner', home });
    designShotHooks.pick = async (o) => {
      expect(o.html).toContain('data-dc-use="button" data-dc-lib="ui-kit"');
      return { path: ['screen', 'screen>nav-bar#1', 'screen>nav-bar#1>button#1'], uses: ['screen', 'nav-bar', 'button'], libs: ['', 'ui-kit', 'ui-kit'], crop: Buffer.from('png') };
    };
    const out = join(project, 'pick');
    mkdirSync(out);
    const r = await json(['whiteboard', 'design', 'pick', cal, c.id, '--out', out]);
    expect(r.picked).toBe('ui-kit/button');
    expect(r.uses).toEqual(['screen', 'ui-kit/nav-bar', 'ui-kit/button']);
    const text = await ok(['whiteboard', 'design', 'pick', cal, c.id, '--out', out]);
    expect(text.out).toMatch(/design users ui-kit button first, then design master ui-kit button/);
    // A forged data-dc-lib (page text) never becomes a design master line.
    designShotHooks.pick = async () => ({ path: ['screen', 'x'], uses: ['screen', 'button'], libs: ['', '../etc'], crop: Buffer.from('png') });
    const forged = await ok(['whiteboard', 'design', 'pick', cal, c.id, '--out', out]);
    expect(forged.out).not.toMatch(/\.\.\/etc/);
    expect(forged.out).toMatch(/design master calendar screen/);
  });
});
