import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli/program.js';
import { createWhiteboard, mutateWhiteboard, readWhiteboard, resolveWhiteboardPath, trashWhiteboard } from '../../src/lib/whiteboards/store.js';
import { designShotHooks } from '../../src/cli/commands/whiteboard-design.js';
import { BoardShotError } from '../../src/lib/whiteboards/board-shots.js';
import {
  affectedByLibrary, boardDesignOf, designDocument, designFieldsProblem, designPageOf, libraryRefs, linkLibraries, problemsOf, themeFromOfText,
  type DesignElementLike, type LibraryState, type RawLibrary,
} from '../../src/lib/whiteboards/design.js';
import { designWithLibraries } from '../../src/lib/whiteboards/design-libraries.js';

/**
 * Theme source (T1-T3): a design board takes its themes and shared CSS from another design board,
 * as masters come from a library. The pure resolution first, then the real command tree in a
 * scratch project (HOME pointed at a scratch folder; the camera is a fake).
 */

// ─── pure ──────────────────────────────────────────────────────────────────

const card = (id: string, dc: Record<string, unknown>, index: string): DesignElementLike => ({ id, index, customData: { dc: { kind: 'html', ...dc } } });
const theme = (id: string, name: string, tokens: Record<string, string>, extra: Record<string, unknown> = {}, index = 'a0') => card(id, { theme: { name, tokens, ...extra } }, index);
const source = (id: string, from: string, index = 'a0') => card(id, { theme: { name: 'source', tokens: {}, from } }, index);
const BUTTON = '<style>.b{background:var(--primary)}</style><button class="b">ok</button>';

function lib(slug: string, elements: DesignElementLike[], name = slug): LibraryState {
  return { slug, name, state: 'ok', design: boardDesignOf(elements, null, slug) };
}

const brand = lib('brand', [
  theme('t1', 'light', { primary: '#ff7100', bg: '#ffffff' }, { default: true, scheme: 'light' }, 'a0'),
  theme('t2', 'dark', { primary: '#ff8533' }, { extends: 'light', scheme: 'dark' }, 'a1'),
], 'Brand');
// The default theme carries the shared CSS (rebuilt with css on t1).
const brandWithCss = lib('brand', [
  card('t1', { theme: { name: 'light', tokens: { primary: '#ff7100', bg: '#ffffff' }, default: true }, css: '.shared{color:var(--primary)}' }, 'a0'),
  theme('t2', 'dark', { primary: '#ff8533' }, { extends: 'light', scheme: 'dark' }, 'a1'),
], 'Brand');

const userBoard = (extra: DesignElementLike[] = []) => [
  source('src', 'brand', 'a0'),
  card('m1', { master: { name: 'button', level: 'atom' }, html: BUTTON }, 'a1'),
  card('u1', { use: { master: 'button' } }, 'a2'),
  card('u2', { use: { master: 'button', theme: 'dark' } }, 'a3'),
  ...extra,
];

describe('theme source: pure resolution (T1)', () => {
  it('a source card validates: a board slug, no tokens', () => {
    expect(designFieldsProblem({ kind: 'html', theme: { name: 'source', tokens: {}, from: 'brand' } })).toBeNull();
    expect(designFieldsProblem({ kind: 'html', theme: { name: 'source', tokens: {}, from: '../x' } })).toMatch(/names a board/);
    expect(designFieldsProblem({ kind: 'html', theme: { name: 'source', tokens: {}, from: 'trash' } })).toMatch(/names a board/);
    expect(designFieldsProblem({ kind: 'html', theme: { name: 'source', tokens: { primary: '#000' }, from: 'brand' } })).toMatch(/holds no tokens/);
  });

  it('the source reaches its board as a library does', () => {
    expect([...libraryRefs(userBoard(), 'cal')]).toEqual(['brand']);
    expect([...libraryRefs(userBoard(), 'brand')]).toEqual([]);
  });

  it('borrows the source\'s themes, default and shared CSS; every card draws in them', () => {
    const d = boardDesignOf(userBoard(), new Map([['brand', brandWithCss]]), 'cal');
    expect(d.themeSource).toMatchObject({ slug: 'brand', name: 'Brand', state: 'ok', borrowed: true });
    expect([...d.themes.keys()]).toEqual(['light', 'dark']);
    expect(d.defaultTheme).toBe('light');
    expect(d.css).toBe('.shared{color:var(--primary)}');
    const el = userBoard().find((e) => e.id === 'u2')!;
    const doc = designDocument(designPageOf(d, el)!);
    expect(doc).toContain('--primary: #ff8533;');
    expect(doc).toContain('--bg: #ffffff;');
    expect(doc).toContain('.shared{color:var(--primary)}');
    expect(problemsOf(d).filter((p) => p.code.startsWith('theme-source'))).toEqual([]);
  });

  it('a source that is also a library adds its shared CSS once', () => {
    const elements = [...userBoard(), card('u3', { use: { master: 'x', lib: 'brand' } }, 'a4')];
    const withMaster = lib('brand', [
      card('t1', { theme: { name: 'light', tokens: { primary: '#ff7100' }, default: true }, css: '.shared{color:var(--primary)}' }, 'a0'),
      card('mx', { master: { name: 'x' }, html: '<p>x</p>' }, 'a1'),
    ]);
    const d = boardDesignOf(elements, new Map([['brand', withMaster]]), 'cal');
    const doc = designDocument(designPageOf(d, elements.find((e) => e.id === 'u3')!)!);
    expect(doc.split('.shared{color:var(--primary)}').length - 1).toBe(1);
  });

  it('the board\'s own theme cards stay, are drawn as their own and marked unused', () => {
    const own = theme('own', 'light', { primary: '#000000' }, {}, 'a5');
    const d = boardDesignOf(userBoard([own]), new Map([['brand', brand]]), 'cal');
    expect(d.themes.get('light')!.id).toBe('t1');
    expect(d.local.themes.get('light')!.id).toBe('own');
    expect(d.problems.map((p) => p.code)).toContain('theme-shadowed');
    const page = designPageOf(d, own)!;
    expect(page.body).toContain('Not used');
    expect(designDocument(page)).toContain('--primary: #000000;');
  });

  it('the source card shows the source\'s themes and names it (opens it, no master)', () => {
    const d = boardDesignOf(userBoard(), new Map([['brand', brand]]), 'cal');
    const page = designPageOf(d, userBoard()[0])!;
    expect(page.role).toBe('theme');
    expect(page.lib).toEqual({ slug: 'brand', name: 'Brand', master: '' });
    expect(page.body).toContain('Theme from Brand');
    expect(page.body).toContain('#ff7100');
    expect(page.body).toContain('#ff8533');
    expect(page.issue).toBeUndefined();
  });

  it('the source card lays every theme side by side, sized so none is cut off below the card', () => {
    const d = boardDesignOf(userBoard(), new Map([['brand', brand]]), 'cal');
    const page = designPageOf(d, userBoard()[0])!;
    // Two themes: two theme-card-wide columns, in one grid row.
    expect(page.size).toEqual([1200, 1000]);
    expect(page.body).toContain('class="ts" style="grid-template-columns:repeat(2,minmax(0,1fr))"');
    const grid = page.body.slice(page.body.indexOf('class="ts"'));
    expect(grid.indexOf('#ff7100')).toBeGreaterThan(-1);
    expect(grid.indexOf('#ff8533')).toBeGreaterThan(grid.indexOf('#ff7100'));
    expect(designDocument(page)).toContain('.ts{flex:1;display:grid');

    // A theme with many tokens makes the page taller, never cut: a long palette, big type, many settings.
    const tokens: Record<string, string> = {};
    for (let i = 0; i < 40; i++) tokens[`c${i}`] = '#123456';
    for (let i = 1; i <= 6; i++) tokens[`text-h${i}`] = `700 ${72 - i * 8}px/1.2 Inter`;
    for (let i = 0; i < 40; i++) tokens[`space-${i}`] = `${i * 4}px`;
    const big = lib('big', [theme('t1', 'light', tokens, { default: true }, 'a0'), theme('t2', 'dark', { c0: '#000000' }, { extends: 'light', scheme: 'dark' }, 'a1'), theme('t3', 'dim', { c0: '#222222' }, { extends: 'light', scheme: 'dark' }, 'a2')], 'Big');
    const tall = designPageOf(boardDesignOf([source('src', 'big', 'a0')], new Map([['big', big]]), 'cal'), source('src', 'big', 'a0'))!;
    expect(tall.size![0]).toBe(1800);
    // 8 swatch rows (~640) + 6 type rows (~320) + 40 settings rows (~720): well over a card's 1000.
    expect(tall.size![1]).toBeGreaterThan(1600);

    // Long colour values wrap their swatch labels and rem type sizes count as px: both make the page taller.
    const short: Record<string, string> = {};
    const long: Record<string, string> = {};
    for (let i = 0; i < 60; i++) { short[`c${i}`] = '#123456'; long[`c${i}`] = 'oklch(0.62 0.19 41.2 / 0.85)'; }
    short['text-h1'] = '700 2rem/1.1 Inter';
    long['text-h1'] = '700 4rem/1.1 Inter';
    const heightOf = (t: Record<string, string>) => {
      const l = lib('x', [theme('t1', 'light', t, { default: true }, 'a0')], 'X');
      return designPageOf(boardDesignOf([source('src', 'x', 'a0')], new Map([['x', l]]), 'cal'), source('src', 'x', 'a0'))!.size![1];
    };
    expect(heightOf(long)).toBeGreaterThan(heightOf(short) + 6 * 20);
  });

  it('a missing, trashed or loading source draws the board\'s own themes, names why, never locks', () => {
    const own = theme('own', 'light', { primary: '#000000' }, {}, 'a5');
    for (const state of ['missing', 'trashed', 'corrupt', 'unreachable'] as const) {
      const d = boardDesignOf(userBoard([own]), new Map([['brand', { slug: 'brand', state }]]), 'cal');
      expect(d.themeSource).toMatchObject({ state, borrowed: false });
      expect(d.themes.get('light')!.id).toBe('own');
      expect(d.problems.find((p) => p.code === `theme-source-${state}`)?.message).toMatch(/own themes are used meanwhile/);
      expect(designPageOf(d, userBoard()[0])!.issue).toEqual({ code: `library-${state}`, master: '', lib: 'brand' });
    }
    const loading = boardDesignOf(userBoard(), new Map([['brand', { slug: 'brand', state: 'loading' }]]), 'cal');
    expect(loading.themeSource?.state).toBe('loading');
    expect(loading.problems).toEqual([]);
    // Without any theme of its own, the preset fallback, with the problem.
    const bare = boardDesignOf(userBoard(), new Map([['brand', { slug: 'brand', state: 'missing' }]]), 'cal');
    expect(bare.problems.find((p) => p.code === 'theme-source-missing')?.message).toMatch(/preset tokens/);
  });

  it('atomik zincir: a chain of sources is followed to the board holding the themes (linkLibraries)', () => {
    const raw = new Map<string, RawLibrary>([
      ['tokens', { slug: 'tokens', name: 'Tokens', state: 'ok', elements: [theme('t1', 'light', { primary: '#00aa00' })] }],
      ['atoms', { slug: 'atoms', name: 'Atoms', state: 'ok', elements: [source('s', 'tokens')] }],
    ]);
    const d = boardDesignOf(userBoard().map((e) => (e.id === 'src' ? source('src', 'atoms') : e)), linkLibraries(raw, ['atoms'], 'cal'), 'cal');
    expect(d.themeSource).toMatchObject({ state: 'ok', borrowed: true, path: ['atoms', 'tokens'] });
    expect(d.themes.get('light')?.theme.tokens.primary).toBe('#00aa00');
    // A token change on tokens reaches this board's cards (it is down the theme chain).
    expect(affectedByLibrary(d, 'tokens', { theme: 'light' }).length).toBeGreaterThan(0);
  });

  it('atomik zincir: theme-from is read from a board file the way the store writes it (quoted key, CRLF), and checked', () => {
    expect(themeFromOfText('---\n"name": "Screen"\n"kind": "design"\n"theme-from": "pwa-00-tokens"\n---\n# x')).toBe('pwa-00-tokens');
    expect(themeFromOfText('---\r\nkind: design\r\ntheme-from: tokens\r\n---\r\n')).toBe('tokens');
    expect(themeFromOfText('---\n"theme-from": "../etc"\n---\n')).toBeNull();
    expect(themeFromOfText('---\n"theme-from": "trash"\n---\n')).toBeNull();
    expect(themeFromOfText('# no frontmatter\ntheme-from: tokens')).toBeNull();
  });

  it('atomik zincir: a theme chain coming back round is a cycle (linkLibraries)', () => {
    const raw = new Map<string, RawLibrary>([
      ['a', { slug: 'a', name: 'A', state: 'ok', elements: [source('s', 'b')] }],
      ['b', { slug: 'b', name: 'B', state: 'ok', elements: [source('s', 'cal')] }],
    ]);
    const d = boardDesignOf([source('src', 'a'), theme('own', 'light', { primary: '#111111' }, {}, 'a1')], linkLibraries(raw, ['a'], 'cal'), 'cal');
    expect(d.themeSource).toMatchObject({ state: 'cycle', borrowed: false });
    expect(d.problems.find((p) => p.code === 'theme-source-cycle')?.message).toMatch(/cal -> a -> b -> cal/);
  });

  it('a cycle (A from B, B from A) is refused with a problem; a source whose own source cannot be drawn is a chain problem', () => {
    const b = lib('brand', [theme('t1', 'light', { primary: '#ff7100' }), source('s', 'cal', 'a1')]);
    const cyc = boardDesignOf(userBoard(), new Map([['brand', b]]), 'cal');
    expect(cyc.themeSource).toMatchObject({ state: 'cycle', borrowed: false, via: 'cal' });
    expect(cyc.problems.find((p) => p.code === 'theme-source-cycle')?.message).toMatch(/a cycle/);
    const c = lib('brand', [theme('t1', 'light', { primary: '#ff7100' }), source('s', 'other', 'a1')]);
    const chain = boardDesignOf(userBoard(), new Map([['brand', c]]), 'cal');
    expect(chain.themeSource).toMatchObject({ state: 'chain', via: 'other' });
    expect(chain.problems.find((p) => p.code === 'theme-source-chain')?.message).toMatch(/takes its themes from 'other', which cannot be drawn/);
    const self = boardDesignOf([source('s', 'cal')], new Map(), 'cal');
    expect(self.themeSource?.state).toBe('self');
    const empty = boardDesignOf(userBoard(), new Map([['brand', lib('brand', [])]]), 'cal');
    expect(empty.themeSource?.state).toBe('empty');
  });

  it('a second source card is a twin; the first decides', () => {
    const d = boardDesignOf([...userBoard(), source('src2', 'other', 'a9')], new Map([['brand', brand]]), 'cal');
    expect(d.themeSource?.slug).toBe('brand');
    expect(d.problems.find((p) => p.code === 'twin')?.message).toMatch(/2 theme source cards/);
  });

  it('a token change on the source reaches every card here drawn in it; a master change stays D8', () => {
    const d = boardDesignOf(userBoard(), new Map([['brand', brand]]), 'cal');
    expect(affectedByLibrary(d, 'brand', { theme: 'dark' }).sort()).toEqual(['src', 'u2']);
    expect(affectedByLibrary(d, 'brand', { theme: 'light' }).sort()).toEqual(['m1', 'src', 'u1', 'u2']);
    expect(affectedByLibrary(d, 'brand', { css: true }).sort()).toEqual(['m1', 'src', 'u1', 'u2']);
    expect(affectedByLibrary(d, 'other', { theme: 'light' })).toEqual([]);
  });
});

// ─── the command tree ─────────────────────────────────────────────────────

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
const withLibs = (slug: string) => designWithLibraries(root, readWhiteboard(root, slug).board, slug);
const ok = async (argv: string[]) => {
  const r = await run(argv);
  expect(r.code, r.err || r.out).toBe(0);
  return r;
};
const json = async (argv: string[]) => JSON.parse((await ok([...argv, '--json'])).out);

async function designBoard(name: string): Promise<string> {
  const { slug } = createWhiteboard(root, name, '', { design: true });
  await ok(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
  return slug;
}

/** "UI UX" holds the brand theme; Calendar draws a button instance in its own preset theme. */
async function brandAndCalendar(): Promise<{ ui: string; cal: string; use: string }> {
  const ui = await designBoard('UI UX');
  await ok(['whiteboard', 'design', 'token', ui, 'primary=#FF7100']);
  const cal = await designBoard('Calendar');
  await ok(['whiteboard', 'design', 'master', cal, 'button', '--file', file('b.html', `<script type="application/json" data-dc-master>{"level":"atom"}</script>${BUTTON}`)]);
  const u = await json(['whiteboard', 'design', 'use', cal, 'button', '--tag', 'atoms']);
  return { ui, cal, use: u.ids[0] };
}

beforeEach(() => {
  cwd = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-theme-src-')));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-theme-src-home-')));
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

describe('design theme-source (T1, T2)', () => {
  it('--dry-run names the own themes that differ and writes nothing; the run sets the board\'s theme-from, no card', async () => {
    const { ui, cal, use } = await brandAndCalendar();
    const before = bytes(cal);
    const dry = await ok(['whiteboard', 'design', 'theme-source', cal, '--from', ui, '--dry-run']);
    expect(dry.out).toMatch(/own theme light: kept, not used; differs from ui-ux's in primary/);
    expect(dry.out).toMatch(/Dry run: nothing written/);
    expect(bytes(cal)).toBe(before);
    const r = await json(['whiteboard', 'design', 'theme-source', cal, '--from', ui]);
    expect(r).toMatchObject({ from: ui, changed: true, path: [ui] });
    // Atomik zincir: a property of the board, never a card or a theme section on it.
    const after = readWhiteboard(root, cal).board;
    expect(after.frontmatter['theme-from']).toBe(ui);
    expect(after.elements.filter((e) => e.isDeleted !== true && (e.customData as { dc?: { theme?: { from?: string } } })?.dc?.theme?.from)).toEqual([]);
    const d = withLibs(cal);
    expect(d.themeSource).toMatchObject({ slug: ui, state: 'ok', borrowed: true });
    const el = readWhiteboard(root, cal).board.elements.find((e) => e.id === use)!;
    expect(designDocument(designPageOf(d, el)!)).toContain('--primary: #FF7100;');
    // A re-run is a no-op; the plain form prints where the themes come from.
    expect((await json(['whiteboard', 'design', 'theme-source', cal, '--from', ui])).changed).toBe(false);
    expect((await ok(['whiteboard', 'design', 'theme-source', cal])).out).toMatch(/takes its themes from UI UX/);
    expect((await json(['whiteboard', 'design', 'list', cal])).themeSource).toMatchObject({ slug: ui, borrowed: true });
  });

  it('a token change on the source reaches and shoots the taking board; users lists it under themes', async () => {
    const { ui, cal } = await brandAndCalendar();
    await ok(['whiteboard', 'design', 'theme-source', cal, '--from', ui]);
    const users = await json(['whiteboard', 'design', 'users', ui]);
    expect(users.theme.map((u: { slug: string }) => u.slug)).toEqual([cal]);
    expect(users.boards.map((u: { slug: string }) => u.slug)).toEqual([cal]);
    expect((await ok(['whiteboard', 'design', 'users', ui])).out).toMatch(/themes: 1 board/);
    const shot: string[] = [];
    designShotHooks.shoot = async (o) => {
      shot.push(o.slug);
      return { shots: o.plans.map(() => ({ png: Buffer.from('png'), width: 1, height: 1 })), missingPictures: [] };
    };
    const out = join(project, 'shots');
    mkdirSync(out);
    const t = await json(['whiteboard', 'design', 'token', ui, 'primary=#123456', '--shot', '--out', out]);
    expect(t.alsoReaches.map((u: { slug: string }) => u.slug)).toEqual([cal]);
    expect(shot).toEqual([ui, cal]);
    const el = readWhiteboard(root, cal).board.elements.find((e) => (e.customData as { dc?: { use?: unknown } })?.dc?.use)!;
    expect(designDocument(designPageOf(withLibs(cal), el)!)).toContain('--primary: #123456;');
  });

  it('theme writes on the taking board are refused, naming the source', async () => {
    const { ui, cal } = await brandAndCalendar();
    await ok(['whiteboard', 'design', 'theme-source', cal, '--from', ui]);
    const before = bytes(cal);
    const t = await run(['whiteboard', 'design', 'token', cal, 'primary=#000000']);
    expect(t.code).toBe(1);
    expect(t.err + t.out).toMatch(new RegExp(`themes come from '${ui}'`));
    const th = await run(['whiteboard', 'design', 'theme', cal, 'light', '--file', file('t.json', '{"tokens":{"primary":"#000000"}}')]);
    expect(th.code).toBe(1);
    expect(bytes(cal)).toBe(before);
  });

  it('a cycle, a chain, itself and a missing or trashed source are refused, writing nothing', async () => {
    const { ui, cal } = await brandAndCalendar();
    const third = await designBoard('Nav');
    await ok(['whiteboard', 'design', 'theme-source', cal, '--from', ui]);
    const beforeUi = bytes(ui);
    const cycle = await run(['whiteboard', 'design', 'theme-source', ui, '--from', cal]);
    expect(cycle.code).toBe(1);
    expect(cycle.out).toMatch(/would be a cycle/);
    expect(bytes(ui)).toBe(beforeUi);
    expect((await run(['whiteboard', 'design', 'theme-source', third, '--from', third])).out).toMatch(/from itself/);
    expect((await run(['whiteboard', 'design', 'theme-source', third, '--from', 'nope'])).out).toMatch(/no board 'nope'/);
    // Atomik zincir: a chain is followed (Nav <- Calendar <- UI UX) ...
    const chain = await json(['whiteboard', 'design', 'theme-source', third, '--from', cal]);
    expect(chain.path).toEqual([cal, ui]);
    expect(withLibs(third).themeSource).toMatchObject({ state: 'ok', borrowed: true, path: [cal, ui] });
    // ... and one that comes back round is a cycle, refused.
    const back = await run(['whiteboard', 'design', 'theme-source', ui, '--from', third]);
    expect(back.code).toBe(1);
    expect(back.out).toMatch(/would be a cycle/);
    const gone = await designBoard('Gone');
    await trashWhiteboard(root, gone);
    expect((await run(['whiteboard', 'design', 'theme-source', third, '--from', gone])).out).toMatch(/in the trash/);
  });

  it('a trashed source leaves the taking board drawing its own themes with a problem; --clear takes them back', async () => {
    const { ui, cal } = await brandAndCalendar();
    await ok(['whiteboard', 'design', 'theme-source', cal, '--from', ui]);
    await trashWhiteboard(root, ui);
    const list = await json(['whiteboard', 'design', 'list', cal]);
    expect(list.themeSource).toMatchObject({ state: 'trashed', borrowed: false });
    expect(list.problems.map((p: { code: string }) => p.code)).toContain('theme-source-trashed');
    const c = await json(['whiteboard', 'design', 'theme-source', cal, '--clear']);
    expect(c.cleared).toBe(ui);
    expect(c.copied).toEqual([]);
    expect(readWhiteboard(root, cal).board.frontmatter['theme-from']).toBeUndefined();
    expect(withLibs(cal).themeSource).toBeNull();
  });

  it('atomik zincir: an older board\'s source card and stock theme section are tidied away by a re-run; own themes and edited notes stay', async () => {
    const { ui, cal } = await brandAndCalendar();
    // The older shape: a source CARD in a theme section, beside the stock note init placed.
    await mutateWhiteboard(root, cal, (b) => {
      b.elements.push({ ...b.elements.find((e) => (e.customData as { dc?: { theme?: unknown } })?.dc?.theme)!, id: 'oldsrc', index: 'a0V', version: 1, customData: { dc: { v: 1, kind: 'html', html: '', tag: 'theme', title: 'Theme source', theme: { name: 'source', tokens: {}, from: ui } } } } as never);
    });
    expect(withLibs(cal).themeSource).toMatchObject({ slug: ui, id: 'oldsrc', borrowed: true });
    expect((await ok(['whiteboard', 'design', 'theme-source', cal])).out).toMatch(/older board/);
    const live = () => readWhiteboard(root, cal).board.elements.filter((e) => e.isDeleted !== true);
    const note = live().find((e) => (e.customData as { dc?: { kind?: string } })?.dc?.kind === 'note')!;
    expect(note).toBeTruthy();
    const r = await json(['whiteboard', 'design', 'theme-source', cal, '--from', ui]);
    expect(r.tidied).toContain('oldsrc');
    expect(r.tidied).toContain(note.id);
    const ids = live().map((e) => e.id);
    expect(ids).not.toContain('oldsrc');
    expect(ids).not.toContain(note.id);
    // The board's own theme cards (real tokens) are kept, unused.
    expect(withLibs(cal).local.themes.size).toBeGreaterThan(0);
    expect(withLibs(cal).themeSource).toMatchObject({ slug: ui, borrowed: true, id: 'dc-theme-from' });
  });

  it('atomik zincir: the tidy keeps text someone wrote in the theme section; only the bare title goes', async () => {
    const ui = await designBoard('Tokens2');
    const { slug } = createWhiteboard(root, 'Older', '', { design: true });
    await ok(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
    // Own themes gone (only the stock note and the title left), plus a note someone wrote as plain text.
    await mutateWhiteboard(root, slug, (b) => {
      b.elements = b.elements.map((e) => ((e.customData as { dc?: { theme?: unknown } })?.dc?.theme ? { ...e, isDeleted: true, version: (e.version ?? 1) + 1 } : e));
      const title = b.elements.find((e) => e.type === 'text' && (e.customData as { dcTag?: string })?.dcTag === 'theme')!;
      b.elements.push({ ...title, id: 'mine', index: 'b0', text: 'Use orange only for the main action', originalText: 'Use orange only for the main action' } as never);
    });
    const r = await json(['whiteboard', 'design', 'theme-source', slug, '--from', ui]);
    const live = readWhiteboard(root, slug).board.elements.filter((e) => e.isDeleted !== true).map((e) => e.id);
    expect(live).toContain('mine');
    expect(r.tidied).not.toContain('mine');
  });

  it('atomik zincir: init --theme-from lays out no theme section, no note and no preset parts', async () => {
    const ui = await designBoard('Tokens');
    const { slug: screen } = createWhiteboard(root, 'Screen', '', {});
    const r = await json(['whiteboard', 'design', 'init', screen, '--theme-from', ui]);
    expect(r.marked).toBe(true);
    const b = readWhiteboard(root, screen).board;
    expect(b.frontmatter['theme-from']).toBe(ui);
    expect(b.elements.filter((e) => e.isDeleted !== true)).toEqual([]);
    expect(withLibs(screen).themeSource).toMatchObject({ slug: ui, borrowed: true });
  });

  it('--clear on a board with no own theme copies the source\'s in, so its look stays', async () => {
    const ui = await designBoard('UI UX');
    await ok(['whiteboard', 'design', 'token', ui, 'primary=#FF7100']);
    const { slug: bare } = createWhiteboard(root, 'Bare', '', { design: true });
    await ok(['whiteboard', 'design', 'theme-source', bare, '--from', ui]);
    // init on a board with a source places no theme of its own.
    await ok(['whiteboard', 'design', 'init', bare, '--preset', 'none']);
    expect(withLibs(bare).local.themes.size).toBe(0);
    // A --theme name is checked against the themes the board draws: the source's.
    await ok(['whiteboard', 'design', 'master', bare, 'button', '--file', file('b.html', `<script type="application/json" data-dc-master>{"level":"atom"}</script>${BUTTON}`)]);
    const placed = await json(['whiteboard', 'design', 'use', bare, 'button', '--theme', 'light,dark', '--tag', 'atoms']);
    expect(placed.ids.length).toBe(2);
    const bad = await run(['whiteboard', 'design', 'use', bare, 'button', '--theme', 'sepia']);
    expect(bad.code).toBe(1);
    expect(bad.err + bad.out).toMatch(new RegExp(`no theme named 'sepia' on this board \\(from ${ui}\\) \\(themes: light, dark\\)`));
    const c = await json(['whiteboard', 'design', 'theme-source', bare, '--clear']);
    expect(c.copied.length).toBe(2);
    const d = withLibs(bare);
    expect(d.themeSource).toBeNull();
    expect(d.themes.get('light')!.theme.tokens.primary).toBe('#FF7100');
    expect(d.defaultTheme).toBe('light');
    expect(d.css.length).toBeGreaterThan(0);
  });
});
