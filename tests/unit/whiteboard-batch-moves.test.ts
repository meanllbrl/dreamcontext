import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli/program.js';
import { createWhiteboard, mutateWhiteboard, readWhiteboard, resolveWhiteboardPath } from '../../src/lib/whiteboards/store.js';
import { designShotHooks } from '../../src/cli/commands/whiteboard-design.js';
import { BoardShotError } from '../../src/lib/whiteboards/board-shots.js';
import { moveElements, parseMoves, shiftMoves } from '../../src/lib/whiteboards/ops.js';
import { boardDesignOf, parseMasterSource, printMasterSource } from '../../src/lib/whiteboards/design.js';
import type { WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';

/**
 * Batch work on a board in ONE step (tasarim-toplu-isler): `whiteboard shift` and
 * `whiteboard update --moves` share one move core (one lock, one write); `design show --all --raw
 * --out` writes every master and theme source from one read.
 */

const el = (id: string, x: number, y: number, extra: Partial<WhiteboardElement> = {}): WhiteboardElement => ({
  id, type: 'rectangle', x, y, width: 100, height: 50, version: 1, versionNonce: 1, index: `a${id}`, isDeleted: false, groupIds: [], ...extra,
} as WhiteboardElement);

describe('move core (unit)', () => {
  it('parseMoves takes to-rows and by-rows and refuses bad rows before anything moves', () => {
    expect(parseMoves('[{"id":"a","x":1,"y":2},{"id":"b","dx":0,"dy":30}]')).toEqual([{ id: 'a', x: 1, y: 2 }, { id: 'b', dx: 0, dy: 30 }]);
    expect(parseMoves('[{"id":"b","dy":5}]')).toEqual([{ id: 'b', dx: 0, dy: 5 }]);
    expect(() => parseMoves('{}')).toThrow(/JSON array/);
    expect(() => parseMoves('[]')).toThrow(/no element/);
    expect(() => parseMoves('[{"id":"a","x":1}]')).toThrow(/numbers/);
    expect(() => parseMoves('[{"id":"a","x":1,"y":1,"dx":2}]')).toThrow(/not both/);
    expect(() => parseMoves('[{"id":"a","x":1,"y":1},{"id":"a","x":2,"y":2}]')).toThrow(/twice/);
    expect(() => parseMoves('nope')).toThrow(/not JSON/);
  });

  it('moveElements moves each named element, carries bound text with its box, and refuses an unknown id whole', () => {
    const els = [el('box', 0, 0), el('t', 10, 10, { type: 'text', containerId: 'box' }), el('c', 500, 500), el('gone', 0, 0, { isDeleted: true })];
    const r = moveElements(els, [{ id: 'box', x: 100, y: 200 }, { id: 'c', dx: -5, dy: 5 }], 42);
    const by = new Map(r.elements.map((e) => [e.id, e]));
    expect([by.get('box')!.x, by.get('box')!.y]).toEqual([100, 200]);
    expect([by.get('t')!.x, by.get('t')!.y]).toEqual([110, 210]);
    expect([by.get('c')!.x, by.get('c')!.y]).toEqual([495, 505]);
    expect(by.get('box')!.version).toBe(2);
    expect(by.get('box')!.updated).toBe(42);
    expect(r.moved.sort()).toEqual(['box', 'c', 't']);
    expect(() => moveElements(els, [{ id: 'box', dx: 1, dy: 1 }, { id: 'gone', dx: 1, dy: 1 }])).toThrow(/'gone'.*nothing moved/);
    // A zero move writes nothing for that element.
    expect(moveElements(els, [{ id: 'c', dx: 0, dy: 0 }]).moved).toEqual([]);
  });

  it('shiftMoves picks every element whose top (or left) is past the line; bound text is left to its box', () => {
    const els = [el('above', 0, 99), el('on', 0, 100), el('below', 300, 400), el('t', 10, 410, { type: 'text', containerId: 'below' }), el('right', 900, 0)];
    expect(shiftMoves(els, { below: 100, dy: 50 }).map((m) => m.id)).toEqual(['on', 'below']);
    const both = shiftMoves(els, { below: 100, dy: 50, rightOf: 300, dx: 20 });
    expect(both).toEqual([{ id: 'on', dx: 0, dy: 50 }, { id: 'below', dx: 20, dy: 50 }, { id: 'right', dx: 20, dy: 0 }]);
  });

  it('a moved frame carries its children once; a child the batch names keeps its own move', () => {
    const els = [
      el('f', 0, 100, { type: 'frame', width: 400, height: 400 }),
      el('k1', 10, 50, { frameId: 'f' }),
      el('k2', 10, 300, { frameId: 'f' }),
      el('kt', 20, 310, { type: 'text', containerId: 'k2' }),
      el('k3', 10, 400, { frameId: 'f' }),
    ];
    const r = moveElements(els, [{ id: 'f', dx: 0, dy: 100 }, { id: 'k3', dx: 5, dy: 0 }]);
    const by = new Map(r.elements.map((e) => [e.id, e]));
    expect(by.get('k1')!.y).toBe(150);
    expect(by.get('k2')!.y).toBe(400);
    expect(by.get('kt')!.y).toBe(410);
    expect([by.get('k3')!.x, by.get('k3')!.y]).toEqual([15, 400]);
    // shift: the frame is below the line, so every child rides with it (k1 sits above the line),
    // and no child is listed on its own (it would move twice).
    const sh = shiftMoves(els, { below: 100, dy: 50 });
    expect(sh).toEqual([{ id: 'f', dx: 0, dy: 50 }]);
    const after = new Map(moveElements(els, sh).elements.map((e) => [e.id, e]));
    expect(['f', 'k1', 'k2', 'kt', 'k3'].map((id) => after.get(id)!.y)).toEqual([150, 100, 350, 360, 450]);
  });

  it('an arrow bound to moved elements follows them: whole when both ends move alike, else by its ends', () => {
    const arrow = (id: string, x: number, y: number, pts: number[][], s?: string, e?: string) => el(id, x, y, {
      type: 'arrow', points: pts, width: 0, height: 0,
      ...(s ? { startBinding: { elementId: s, focus: 0, gap: 1 } } : {}),
      ...(e ? { endBinding: { elementId: e, focus: 0, gap: 1 } } : {}),
    } as Partial<WhiteboardElement>);
    const els = [
      el('a', 0, 0), el('b', 0, 300), el('c', 300, 300),
      arrow('ab', 50, 50, [[0, 0], [0, 250]], 'a', 'b'),
      arrow('bc', 100, 325, [[0, 0], [100, 10], [200, 0]], 'b', 'c'),
      arrow('free', 500, 500, [[0, 0], [10, 10]]),
    ];
    // b moves down 100: ab's end stretches, bc's start moves (its middle and end points stay put).
    const r = moveElements(els, [{ id: 'b', dx: 0, dy: 100 }]);
    const by = new Map(r.elements.map((x) => [x.id, x]));
    expect([by.get('ab')!.x, by.get('ab')!.y, by.get('ab')!.points]).toEqual([50, 50, [[0, 0], [0, 350]]]);
    expect(by.get('ab')!.height).toBe(350);
    expect([by.get('bc')!.x, by.get('bc')!.y, by.get('bc')!.points]).toEqual([100, 425, [[0, 0], [100, -90], [200, -100]]]);
    expect(by.get('free')!.version).toBe(1);
    expect(r.moved.sort()).toEqual(['ab', 'b', 'bc']);
    // b and c move alike: bc moves whole, its shape unchanged.
    const w = new Map(moveElements(els, [{ id: 'b', dx: 0, dy: 100 }, { id: 'c', dx: 0, dy: 100 }]).elements.map((x) => [x.id, x]));
    expect([w.get('bc')!.y, w.get('bc')!.points]).toEqual([425, [[0, 0], [100, 10], [200, 0]]]);
    // shift leaves bound arrows to their bindings: below 200 moves b and c, and bc moves whole once.
    const sh = shiftMoves(els, { below: 200, dy: 100 });
    expect(sh.map((m) => m.id)).toEqual(['b', 'c', 'free']); // free is unbound: its own rule
    const s = new Map(moveElements(els, sh).elements.map((x) => [x.id, x]));
    expect([s.get('bc')!.y, s.get('bc')!.points]).toEqual([425, [[0, 0], [100, 10], [200, 0]]]);
    expect(s.get('ab')!.points).toEqual([[0, 0], [0, 350]]);
  });

  it('an arrow label rides with its arrow: by the same delta when the arrow moves whole, halfway when one end moves', () => {
    const els = [
      el('a', 0, 0), el('b', 0, 300), el('c', 300, 300),
      el('ab', 50, 50, { type: 'arrow', points: [[0, 0], [0, 250]], startBinding: { elementId: 'a', focus: 0, gap: 1 }, endBinding: { elementId: 'b', focus: 0, gap: 1 } } as Partial<WhiteboardElement>),
      el('abt', 40, 170, { type: 'text', containerId: 'ab' }),
      el('bc', 100, 325, { type: 'arrow', points: [[0, 0], [200, 0]], startBinding: { elementId: 'b', focus: 0, gap: 1 }, endBinding: { elementId: 'c', focus: 0, gap: 1 } } as Partial<WhiteboardElement>),
      el('bct', 190, 315, { type: 'text', containerId: 'bc' }),
    ];
    const s = new Map(moveElements(els, shiftMoves(els, { below: 200, dy: 100 })).elements.map((x) => [x.id, x]));
    expect([s.get('bct')!.x, s.get('bct')!.y]).toEqual([190, 415]);
    expect([s.get('abt')!.x, s.get('abt')!.y]).toEqual([40, 220]);
  });
});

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
const ok = async (argv: string[]) => {
  const r = await run(argv);
  expect(r.code, r.err || r.out).toBe(0);
  return r;
};
const json = async (argv: string[]) => JSON.parse((await ok([...argv, '--json'])).out);
const pos = (slug: string) => new Map(readWhiteboard(root, slug).board.elements.filter((e) => !e.isDeleted).map((e) => [e.id, [e.x, e.y]]));
const rev = (slug: string) => readFileSync(resolveWhiteboardPath(root, slug).file, 'utf-8');

beforeEach(() => {
  cwd = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-batch-')));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-batch-home-')));
  vi.stubEnv('HOME', home);
  vi.stubEnv('TMPDIR', home);
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  process.chdir(project);
  designShotHooks.shoot = async () => { throw new BoardShotError('no browser in tests'); };
});

afterEach(() => {
  process.chdir(cwd);
  Object.assign(designShotHooks, realHooks);
  vi.unstubAllEnvs();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

async function boardWith(n: number): Promise<string> {
  const { slug } = createWhiteboard(root, 'Batch', '');
  await mutateWhiteboard(root, slug, (b) => {
    for (let i = 0; i < n; i++) b.elements.push(el(`e${i}`, (i % 10) * 120, Math.floor(i / 10) * 80));
    b.elements.push(el('t0', 5, 5, { type: 'text', containerId: 'e0' } as Partial<WhiteboardElement>));
  });
  return slug;
}

describe('whiteboard shift (CLI)', () => {
  it('moves everything below the line in one write, bound text with its box', async () => {
    const slug = await boardWith(30);
    const before = pos(slug);
    const r = await json(['whiteboard', 'shift', slug, '--below', '80', '--dy', '400']);
    expect(r.moved).toBe(20);
    const after = pos(slug);
    for (const [id, [x, y]] of before) {
      const moved = id !== 't0' && (y as number) >= 80;
      expect(after.get(id), id).toEqual([x, (y as number) + (moved ? 400 : 0)]);
    }
    const text = await ok(['whiteboard', 'shift', slug, '--right-of', '1000', '--dx', '-10']);
    expect(text.out).toMatch(/Moved 3 elements on .* in one write/);
  });

  it('refuses half a pair and a non-number, writing nothing', async () => {
    const slug = await boardWith(3);
    const was = rev(slug);
    for (const argv of [['--below', '10'], ['--dy', '10'], ['--below', 'x', '--dy', '1'], []]) {
      const r = await run(['whiteboard', 'shift', slug, ...argv]);
      expect(r.code, argv.join(' ')).toBe(1);
    }
    expect(rev(slug)).toBe(was);
  });

  it('a line below everything moves nothing and writes nothing', async () => {
    const slug = await boardWith(3);
    const was = rev(slug);
    const r = await ok(['whiteboard', 'shift', slug, '--below', '99999', '--dy', '10']);
    expect(r.out).toMatch(/Nothing to move/);
    expect(rev(slug)).toBe(was);
  });
});

describe('whiteboard update --moves (CLI)', () => {
  it('applies a file of moves in one write; one unknown id moves nothing', async () => {
    const slug = await boardWith(10);
    const f = join(project, 'moves.json');
    writeFileSync(f, JSON.stringify([{ id: 'e0', x: 1000, y: 1000 }, { id: 'e5', dx: 0, dy: -20 }]));
    const r = await json(['whiteboard', 'update', slug, '--moves', f]);
    expect(r.moved).toBe(3);
    const p = pos(slug);
    expect(p.get('e0')).toEqual([1000, 1000]);
    expect(p.get('t0')).toEqual([1005, 1005]);
    expect(p.get('e5')).toEqual([600, -20]);

    const was = rev(slug);
    writeFileSync(f, JSON.stringify([{ id: 'e1', x: 0, y: 0 }, { id: 'nope', x: 0, y: 0 }]));
    const bad = await run(['whiteboard', 'update', slug, '--moves', f]);
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/'nope'.*nothing moved/);
    expect(rev(slug)).toBe(was);
  });

  it('--moves takes no id and no other change; update without an id or --moves is refused', async () => {
    const slug = await boardWith(2);
    const f = join(project, 'moves.json');
    writeFileSync(f, JSON.stringify([{ id: 'e0', x: 0, y: 0 }]));
    expect((await run(['whiteboard', 'update', slug, 'e0', '--moves', f])).code).toBe(1);
    expect((await run(['whiteboard', 'update', slug, '--moves', f, '--title', 'x'])).code).toBe(1);
    const r = await run(['whiteboard', 'update', slug]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/needs an element <id>/);
    // The single-id path still works.
    await ok(['whiteboard', 'update', slug, 'e1', '--at', '7,8']);
    expect(pos(slug).get('e1')).toEqual([7, 8]);
  });
});

describe('design show --all --raw --out (CLI)', () => {
  const MASTER = (label: string) => `<script type="application/json" data-dc-master>{"level":"atom","props":{"label":"${label}"}}</script>\n<button class="b">{{label}}</button>`;

  async function designBoard(): Promise<string> {
    const { slug } = createWhiteboard(root, 'Kit', '', { design: true });
    await ok(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
    for (const n of ['btn-a', 'btn-b', 'btn-c']) {
      const f = join(project, `${n}.html`);
      writeFileSync(f, MASTER(n));
      await ok(['whiteboard', 'design', 'master', slug, n, '--file', f, '--new']);
    }
    return slug;
  }

  it('writes every master as its show --raw text and every theme as JSON, from one read', async () => {
    const slug = await designBoard();
    const out = join(project, 'dump');
    const r = await json(['whiteboard', 'design', 'show', slug, '--all', '--raw', '--out', out]);
    const d = boardDesignOf(readWhiteboard(root, slug).board.elements, null, slug);
    expect(r.masters).toBe(d.masters.size);
    expect(r.themes).toBe(d.themes.size);
    const names = readdirSync(out).sort();
    for (const [n, m] of d.masters) {
      expect(names).toContain(`${n}.html`);
      const text = readFileSync(join(out, `${n}.html`), 'utf-8');
      // `show --raw` prints exactly printMasterSource (it writes to stdout, not console.log).
      expect(parseMasterSource(text).html.trim()).toBe(m.html.trim());
      expect(text.trimEnd()).toBe(printMasterSource(m.master, m.html).trimEnd());
    }
    for (const [n] of d.themes) expect(JSON.parse(readFileSync(join(out, `${n}.theme.json`), 'utf-8')).tokens).toBeTruthy();
    // Run again into the same folder: plain files are overwritten.
    await ok(['whiteboard', 'design', 'show', slug, '--all', '--raw', '--out', out]);
  });

  it('a hand-edited master or theme name that would leave --out is skipped and named, never written', async () => {
    const slug = await designBoard();
    const file = resolveWhiteboardPath(root, slug).file;
    const raw = readFileSync(file, 'utf-8');
    const bad = raw.replace(/("name":\s*")btn-c(")/g, '$1../../escaped$2');
    expect(bad).not.toBe(raw);
    writeFileSync(file, bad);
    const out = join(project, 'deep', 'out');
    mkdirSync(out, { recursive: true });
    const r = await run(['whiteboard', 'design', 'show', slug, '--all', '--raw', '--out', out, '--json']);
    expect(r.code).toBe(0);
    const res = JSON.parse(r.out);
    expect(res.skipped).toEqual([{ name: '../../escaped', kind: 'master' }]);
    expect(res.masters).toBe(2);
    expect(existsSync(join(project, 'escaped.html'))).toBe(false);
    expect(readdirSync(out).sort()).toEqual(expect.arrayContaining(['btn-a.html', 'btn-b.html']));
    expect(readdirSync(out).some((f) => f.includes('escaped'))).toBe(false);
  });

  it('refuses a symlinked folder, a symlinked file inside, and the wrong flag mix', async () => {
    const slug = await designBoard();
    const real = join(project, 'real');
    mkdirSync(real);
    const link = join(project, 'link');
    symlinkSync(real, link);
    const viaLink = await run(['whiteboard', 'design', 'show', slug, '--all', '--raw', '--out', link]);
    expect(viaLink.code).toBe(1);
    expect(readdirSync(real)).toEqual([]);

    const dir = join(project, 'dir');
    mkdirSync(dir);
    const secret = join(project, 'secret.txt');
    writeFileSync(secret, 'keep me');
    symlinkSync(secret, join(dir, 'btn-a.html'));
    const inside = await run(['whiteboard', 'design', 'show', slug, '--all', '--raw', '--out', dir]);
    expect(inside.code).toBe(1);
    expect(inside.err).toMatch(/not a plain file/);
    expect(readFileSync(secret, 'utf-8')).toBe('keep me');

    expect((await run(['whiteboard', 'design', 'show', slug, '--all', '--out', join(project, 'x')])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'show', slug, '--all', '--raw'])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'show', slug, 'btn-a', '--all', '--raw', '--out', join(project, 'y')])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'show', slug, 'btn-a', '--out', join(project, 'z')])).code).toBe(1);
    expect(existsSync(join(project, 'z'))).toBe(false);
    expect((await run(['whiteboard', 'design', 'show', slug])).code).toBe(1);
  });
});
