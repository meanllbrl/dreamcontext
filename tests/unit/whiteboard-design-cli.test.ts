import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli/program.js';
import { createWhiteboard, listWhiteboards, mutateWhiteboard, readWhiteboard, renameWhiteboard, resolveWhiteboardPath } from '../../src/lib/whiteboards/store.js';
import { AGENT_BOARD_ENV, AGENT_SCRATCH_ENV } from '../../src/lib/automations/types.js';
import { designShotHooks } from '../../src/cli/commands/whiteboard-design.js';
import { BoardShotError } from '../../src/lib/whiteboards/board-shots.js';
import { DESIGN_POINTER, DESIGN_HEAD_H, boardDesignOf } from '../../src/lib/whiteboards/design.js';
import { addComment } from '../../src/lib/whiteboards/comments.js';
import { boardSections } from '../../src/lib/whiteboards/sections.js';
import { commentsForAgent, renderCommentsForAgent } from '../../src/lib/whiteboards/comments-ask.js';
import { renderBoardContext } from '../../src/lib/whiteboards/board-context.js';
import { quickEditUserMessage, QUICK_DESIGN_RULE } from '../../src/lib/whiteboards/quick-edit.js';

/**
 * `dreamcontext whiteboard design …` driven through the real command tree in a scratch project,
 * HOME pointed at a scratch folder; the camera and the picker are fakes.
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
const design = (slug: string) => boardDesignOf(readWhiteboard(root, slug).board.elements);
const json = async (argv: string[]) => {
  const r = await run([...argv, '--json']);
  expect(r.code, r.err || r.out).toBe(0);
  return JSON.parse(r.out);
};

const BUTTON = `<script type="application/json" data-dc-master>{"level":"atom","props":{"label":"OK"},"variants":{"danger":{"label":"Delete"}},"states":["hover","pressed"]}</script>
<style>.b{background:var(--primary);color:var(--on-primary);transition:transform var(--dur-fast) var(--ease-standard)}
[data-dc-state~=hover] > .b{filter:brightness(1.05)}[data-dc-state~=pressed] > .b{transform:scale(var(--press-scale))}</style>
<button class="b">{{label}}</button>`;

async function designBoard(name = 'Kit'): Promise<string> {
  const { slug } = createWhiteboard(root, name, '', { design: true });
  expect((await run(['whiteboard', 'design', 'init', slug, '--preset', 'none'])).code).toBe(0);
  return slug;
}

beforeEach(() => {
  cwd = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-design-cli-')));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-design-home-')));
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

describe('the design mark (C11)', () => {
  it('create --design and design init set kind: design; list --json carries it', async () => {
    expect((await run(['whiteboard', 'create', 'Calendar design', '--design'])).code).toBe(0);
    createWhiteboard(root, 'Plain');
    expect(bytes('calendar-design')).toMatch(/^"?kind"?: "?design"?$/m);
    const rows = await json(['whiteboard', 'list']);
    expect(rows.find((b: { slug: string }) => b.slug === 'calendar-design').kind).toBe('design');
    expect(rows.find((b: { slug: string }) => b.slug === 'plain').kind).toBeUndefined();
    expect((await run(['whiteboard', 'list'])).out).toMatch(/Calendar design.*\[design\]/);
    createWhiteboard(root, 'Later');
    expect((await run(['whiteboard', 'design', 'init', 'later', '--preset', 'none'])).code).toBe(0);
    expect(listWhiteboards(root).find((b) => b.slug === 'later')?.kind).toBe('design');
  });

  it('every design write verb refuses a plain board and writes nothing; reads say so and exit 0', async () => {
    const { slug } = createWhiteboard(root, 'Plain');
    const before = bytes(slug);
    const master = file('b.html', BUTTON);
    const theme = file('t.json', '{"tokens":{"primary":"#05f"}}');
    for (const argv of [
      ['whiteboard', 'design', 'theme', slug, 'light', '--file', theme],
      ['whiteboard', 'design', 'token', slug, 'primary=#000'],
      ['whiteboard', 'design', 'master', slug, 'button', '--file', master],
      ['whiteboard', 'design', 'use', slug, 'button'],
    ]) {
      const r = await run(argv);
      expect(r.code, argv.join(' ')).toBe(1);
      expect(r.err + r.out).toMatch(/not a design board: run `dreamcontext whiteboard design init/);
    }
    expect(bytes(slug)).toBe(before);
    const list = await run(['whiteboard', 'design', 'list', slug]);
    expect(list.code).toBe(0);
    expect(list.out).toMatch(/not a design board/);
  });

  it('an existing board without the field is byte-identical after list, show and a plain write', async () => {
    const { slug } = createWhiteboard(root, 'Old');
    expect((await run(['whiteboard', 'add', slug, 'note', '--text', 'hi'])).code).toBe(0);
    const before = bytes(slug);
    await run(['whiteboard', 'list']);
    await run(['whiteboard', 'show', slug]);
    expect(bytes(slug)).toBe(before);
    expect((await run(['whiteboard', 'add', slug, 'note', '--text', 'two'])).code).toBe(0);
    expect(bytes(slug)).not.toMatch(/^"?kind"?:/m);
  });

  it('an app PUT (elements replaced) and a rename keep the mark; a second init writes nothing', async () => {
    const slug = await designBoard();
    await mutateWhiteboard(root, slug, (b) => { b.elements = b.elements.slice(0, 2); });
    await renameWhiteboard(root, slug, 'Kit two');
    expect(bytes(slug)).toMatch(/^"?kind"?: "?design"?$/m);
    const before = bytes(slug);
    const again = await run(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
    expect(again.code).toBe(0);
    // the pruned starter placed nothing again only when everything is there; restore and compare
    const full = await designBoard('Full');
    const fullBefore = bytes(full);
    const r = await run(['whiteboard', 'design', 'init', full, '--preset', 'none']);
    expect(r.out).toMatch(/nothing written/);
    expect(bytes(full)).toBe(fullBefore);
    void before;
  });

  it('the pointer line reaches the board brief, quick edit and the comments list only on a marked board', async () => {
    const slug = await designBoard();
    const { slug: plain } = createWhiteboard(root, 'Plain');
    expect(renderBoardContext(root, slug, 'n1')).toContain(DESIGN_POINTER);
    expect(renderBoardContext(root, plain, 'n1')).not.toContain(DESIGN_POINTER);
    expect(quickEditUserMessage('x', '{}', 'n', undefined, undefined, undefined, null, true)).toContain(QUICK_DESIGN_RULE);
    expect(quickEditUserMessage('x', '{}', 'n', undefined, undefined, undefined, null, false)).not.toContain(QUICK_DESIGN_RULE);
    const c1 = await addComment(root, slug, { text: 'a', x: 0, y: 0, author: 'Owner', by: 'owner', home });
    const c2 = await addComment(root, plain, { text: 'a', x: 0, y: 0, author: 'Owner', by: 'owner', home });
    const marked = renderCommentsForAgent(commentsForAgent(root, slug, [c1.id]));
    expect(marked.split(DESIGN_POINTER).length).toBe(2);
    expect(renderCommentsForAgent(commentsForAgent(root, plain, [c2.id]))).not.toContain(DESIGN_POINTER);
  });
});

describe('design init', () => {
  it('starter places themes, frames, atoms in titled sections; a re-run adds nothing and keeps masters', async () => {
    const { slug } = createWhiteboard(root, 'Kit', '', { design: true });
    const first = await json(['whiteboard', 'design', 'init', slug, '--lang', 'tr']);
    expect(first.created.length).toBeGreaterThan(10);
    const d = design(slug);
    expect([...d.themes.keys()].sort()).toEqual(['dark', 'light']);
    expect(d.defaultTheme).toBe('light');
    expect(d.masters.has('button')).toBe(true);
    expect(d.masters.has('frame-desktop')).toBe(true);
    const text = bytes(slug);
    for (const title of ['Tema', 'Atomlar']) expect(text).toContain(title);
    // hand-edit a master, re-run: never overwritten, nothing written
    expect((await run(['whiteboard', 'design', 'master', slug, 'button', '--file', file('b.html', BUTTON)])).code).toBe(0);
    const before = bytes(slug);
    const again = await json(['whiteboard', 'design', 'init', slug, '--lang', 'tr']);
    expect(again.changed).toBe(false);
    expect(bytes(slug)).toBe(before);
    expect(design(slug).masters.get('button')!.html).toContain('{{label}}');
  });

  it('sections never overlap: themes, frames, atoms, then a component and a screen each sit under their own title', async () => {
    const { slug } = createWhiteboard(root, 'Bands', '', { design: true });
    expect((await run(['whiteboard', 'design', 'init', slug, '--lang', 'tr'])).code).toBe(0);
    const comp = '<script type="application/json" data-dc-master>{"level":"component"}</script><div>c</div>';
    const scr = '<script type="application/json" data-dc-master>{"level":"screen","size":[1440,900]}</script><div>s</div>';
    expect((await run(['whiteboard', 'design', 'master', slug, 'panel', '--file', file('c.html', comp)])).code).toBe(0);
    expect((await run(['whiteboard', 'design', 'master', slug, 'week', '--file', file('s.html', scr)])).code).toBe(0);
    expect((await run(['whiteboard', 'design', 'use', slug, 'week', '--theme', 'light,dark'])).code).toBe(0);
    // A full atoms row boxed in by the components section grows right, never into components.
    const atom = (n: string) => `<script type="application/json" data-dc-master>{"level":"atom"}</script><div>${n}</div>`;
    for (let i = 0; i < 14; i++) expect((await run(['whiteboard', 'design', 'master', slug, `a${i}`, '--file', file(`a${i}.html`, atom(`a${i}`))])).code).toBe(0);
    // Two-row sheets in the short atoms band push the sections below down instead of landing under everything.
    for (let i = 0; i < 4; i++) expect((await run(['whiteboard', 'design', 'use', slug, `a${i}`, '--theme', 'light,dark'])).code).toBe(0);
    for (let i = 0; i < 3; i++) expect((await run(['whiteboard', 'design', 'use', slug, 'panel', '--theme', 'light,dark'])).code).toBe(0);
    const order = boardSections(readWhiteboard(root, slug).board.elements).filter((s) => s.kind === 'tag').sort((a, b) => a.bbox.y - b.bbox.y).map((s) => s.tag);
    expect(order).toEqual(['theme', 'frames', 'atoms', 'components', 'screens']);
    const text = bytes(slug);
    // New sections take the board's title language when --lang is not given.
    expect(text).toContain('Ekranlar');
    expect(text).not.toContain('"Screens"');
    const secs = boardSections(readWhiteboard(root, slug).board.elements).filter((s) => s.kind === 'tag');
    expect(secs.map((s) => s.tag).sort()).toEqual(['atoms', 'components', 'frames', 'screens', 'theme']);
    for (const a of secs) for (const b of secs) {
      if (a === b) continue;
      const apart = a.bbox.x + a.bbox.w <= b.bbox.x || b.bbox.x + b.bbox.w <= a.bbox.x || a.bbox.y + a.bbox.h <= b.bbox.y || b.bbox.y + b.bbox.h <= a.bbox.y;
      expect(apart, `${a.tag} overlaps ${b.tag}`).toBe(true);
    }
  });

  it('theme files: standard keys filled from the preset and printed; the dark file extends the light', async () => {
    const { slug } = createWhiteboard(root, 'Acme', '', { design: true });
    const light = file('l.json', '{"tokens":{"primary":"#FF6B00","edge-w":"3px"}}');
    const dark = file('d.json', '{"tokens":{"bg":"#101010"}}');
    const r = await run(['whiteboard', 'design', 'init', slug, '--preset', 'none', '--theme-file', light, '--dark-file', dark, '--theme-name', 'acme', '--dark-name', 'acme-dark']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/theme acme: filled \d+ standard keys/);
    const d = design(slug);
    expect(d.defaultTheme).toBe('acme');
    expect(d.themes.get('acme-dark')!.theme.extends).toBe('acme');
    expect(d.themes.get('acme-dark')!.theme.tokens.primary).toBeUndefined();
    expect(d.themes.get('acme')!.theme.tokens['edge-w']).toBe('3px');
  });
});

describe('themes, tokens and masters', () => {
  it('token set and removal; a bad value is refused with nothing written', async () => {
    const slug = await designBoard();
    expect((await run(['whiteboard', 'design', 'token', slug, 'primary=#0055FF'])).code).toBe(0);
    expect(design(slug).themes.get('light')!.theme.tokens.primary).toBe('#0055FF');
    const before = bytes(slug);
    for (const bad of ['/*', '*/', 'a\\b', '"x"', 'x;y', 'x}', 'URL(x)', 'a\nb']) {
      expect((await run(['whiteboard', 'design', 'token', slug, `primary=${bad}`])).code, bad).toBe(1);
    }
    expect(bytes(slug)).toBe(before);
    expect((await run(['whiteboard', 'design', 'token', slug, 'primary=', '--theme', 'dark'])).code).toBe(0);
    const r = await run(['whiteboard', 'design', 'token', slug, 'primary=']);
    expect(r.out).toMatch(/missing base token/);
  });

  it('master upsert keeps id, position and size; --ux stored and printed; show --raw round trips', async () => {
    const slug = await designBoard();
    const src = file('b.html', BUTTON);
    const a = await json(['whiteboard', 'design', 'master', slug, 'button', '--file', src]);
    const el = () => readWhiteboard(root, slug).board.elements.find((e) => e.id === a.id)!;
    const { x, y, width } = el();
    const b = await json(['whiteboard', 'design', 'master', slug, 'button', '--file', src, '--ux', 'Press sinks 2px in 120ms']);
    expect(b.id).toBe(a.id);
    expect(b.created).toBe(false);
    expect([el().x, el().y, el().width]).toEqual([x, y, width]);
    const show = await run(['whiteboard', 'design', 'show', slug, 'button']);
    expect(show.out).toContain('ux: Press sinks 2px in 120ms');
    const raw = (await run(['whiteboard', 'design', 'show', slug, 'button', '--raw'])).out;
    const back = file('back.html', raw);
    await run(['whiteboard', 'design', 'master', slug, 'button', '--file', back]);
    expect((await run(['whiteboard', 'design', 'show', slug, 'button', '--raw'])).out).toBe(raw);
  });

  it('twins: an upsert updates the lowest-index card', async () => {
    const slug = await designBoard();
    const a = await json(['whiteboard', 'design', 'master', slug, 'button', '--file', file('b.html', BUTTON)]);
    await mutateWhiteboard(root, slug, (b) => {
      const orig = b.elements.find((e) => e.id === a.id)!;
      b.elements.push({ ...structuredClone(orig), id: 'twin1', index: 'zz', y: (orig.y as number) + 2000 });
    });
    const again = await json(['whiteboard', 'design', 'master', slug, 'button', '--file', file('b2.html', BUTTON.replace('{{label}}', '<i>{{label}}</i>'))]);
    expect(again.id).toBe(a.id);
    expect((await json(['whiteboard', 'design', 'list', slug])).problems.some((p: { code: string }) => p.code === 'twin')).toBe(true);
  });

  it('a secret-looking file and a symlinked file are refused', async () => {
    const slug = await designBoard();
    const before = bytes(slug);
    const secret = file('s.html', `<b>${'sk-ant-api03-' + 'A'.repeat(90)}</b>`);
    expect((await run(['whiteboard', 'design', 'master', slug, 'x', '--file', secret])).code).toBe(1);
    const real = file('real.html', '<b>x</b>');
    symlinkSync(real, join(project, 'link.html'));
    const r = await run(['whiteboard', 'design', 'master', slug, 'x', '--file', join(project, 'link.html')]);
    expect(r.code).toBe(1);
    expect(r.err + r.out).toMatch(/symlink/);
    expect(bytes(slug)).toBe(before);
  });
});

describe('design use', () => {
  it('--theme light,dark places two; --state places one frozen instance per state; undeclared state refused', async () => {
    const slug = await designBoard();
    await run(['whiteboard', 'design', 'master', slug, 'button', '--file', file('b.html', BUTTON)]);
    const two = await json(['whiteboard', 'design', 'use', slug, 'button', '--theme', 'light,dark']);
    expect(two.ids).toHaveLength(2);
    const grid = await json(['whiteboard', 'design', 'use', slug, 'button', '--theme', 'light,dark', '--state', 'default,hover,pressed']);
    expect(grid.ids).toHaveLength(6);
    const uses = design(slug).uses.filter((u) => grid.ids.includes(u.id));
    expect(uses.map((u) => (u.use.state ?? []).join()).sort()).toEqual(['default', 'default', 'hover', 'hover', 'pressed', 'pressed']);
    expect((await run(['whiteboard', 'design', 'use', slug, 'button', '--state', 'loading'])).code).toBe(1);
  });

  it('--replace keeps the id, refuses two themes and a non-instance', async () => {
    const slug = await designBoard();
    const m = await json(['whiteboard', 'design', 'master', slug, 'button', '--file', file('b.html', BUTTON)]);
    const one = await json(['whiteboard', 'design', 'use', slug, 'button']);
    const id = one.ids[0];
    const r = await json(['whiteboard', 'design', 'use', slug, 'button', '--variant', 'danger', '--replace', id]);
    expect(r.ids).toEqual([id]);
    expect(design(slug).uses.find((u) => u.id === id)!.use.variant).toBe('danger');
    expect((await run(['whiteboard', 'design', 'use', slug, 'button', '--theme', 'light,dark', '--replace', id])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'use', slug, 'button', '--replace', m.id])).code).toBe(1);
  });

  it('props are escaped text', async () => {
    const slug = await designBoard();
    await run(['whiteboard', 'design', 'master', slug, 'button', '--file', file('b.html', BUTTON)]);
    await run(['whiteboard', 'design', 'use', slug, 'button', '--prop', 'label=<b>Ayşe</b>']);
    const html = (await run(['whiteboard', 'design', 'show', slug, 'button', '--expanded', '--prop', 'label=<b>Ayşe</b>'])).out;
    expect(html).toContain('&lt;b&gt;Ayşe&lt;/b&gt;');
  });
});

describe('list, show, remove', () => {
  it('list names themes, masters by level, uses; show and remove carry design lines', async () => {
    const slug = await designBoard();
    await run(['whiteboard', 'design', 'master', slug, 'button', '--file', file('b.html', BUTTON)]);
    const u = await json(['whiteboard', 'design', 'use', slug, 'button']);
    const list = (await run(['whiteboard', 'design', 'list', slug])).out;
    expect(list).toMatch(/Themes[\s\S]*light[\s\S]*Masters: atoms[\s\S]*button[\s\S]*1 use/);
    const show = (await run(['whiteboard', 'show', slug, '--all'])).out;
    expect(show).toMatch(/master button \(atom, 1 use\)/);
    expect(show).toMatch(/use button/);
    expect(show).toMatch(/theme light \(\d+ tokens\)/);
    const mId = design(slug).masters.get('button')!.id;
    const rm = await run(['whiteboard', 'remove', slug, mId]);
    expect(rm.out).toMatch(/master 'button' removed: 1 instance now draw/);
    expect(rm.out).toContain(u.ids[0]);
  });
});

describe('board scope', () => {
  it('a board agent writes design on its own board only', async () => {
    const slug = await designBoard();
    const other = await designBoard('Other');
    const scratch = join(project, 'scratch');
    mkdirSync(scratch);
    const src = join(scratch, 'b.html');
    writeFileSync(src, BUTTON);
    vi.stubEnv(AGENT_BOARD_ENV, other);
    vi.stubEnv(AGENT_SCRATCH_ENV, scratch);
    const r = await run(['whiteboard', 'design', 'master', slug, 'button', '--file', src]);
    expect(r.code).toBe(1);
    const own = await run(['whiteboard', 'design', 'master', other, 'button', '--file', src]);
    expect(own.code, own.err).toBe(0);
    expect((await run(['whiteboard', 'design', 'master', other, 'button', '--file', file('b.html', BUTTON)])).code).toBe(1);
    expect((await run(['whiteboard', 'design', 'list', slug])).code).toBe(0);
  });
});

describe('--shot and pick', () => {
  it('shoots exactly the affected sections, after the lock is released', async () => {
    const slug = await designBoard();
    await run(['whiteboard', 'design', 'master', slug, 'button', '--file', file('b.html', BUTTON)]);
    await run(['whiteboard', 'design', 'use', slug, 'button', '--tag', 'screens']);
    const calls: { plans: number; locked: boolean }[] = [];
    designShotHooks.shoot = async (o) => {
      calls.push({ plans: o.plans.length, locked: existsSync(join(root, 'whiteboards', '.locks', `${slug}.lock`)) });
      expect(o.reducedMotion).toBe(true);
      return { shots: o.plans.map(() => ({ png: Buffer.from('png'), width: 1, height: 1 })), missingPictures: [] };
    };
    const out = join(project, 'shots');
    mkdirSync(out);
    const r = await json(['whiteboard', 'design', 'master', slug, 'button', '--file', file('b2.html', BUTTON.replace('OK', 'Go')), '--shot', '--out', out]);
    expect(calls).toEqual([{ plans: 2, locked: false }]);
    expect(r.sections).toHaveLength(2);
    expect(r.shots).toHaveLength(2);
    for (const f of r.shots) expect(existsSync(f)).toBe(true);
  });

  it('no browser: the write stands, shot skipped, exit 0', async () => {
    const slug = await designBoard();
    const r = await run(['whiteboard', 'design', 'token', slug, 'primary=#123456', '--shot']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/shot skipped: no browser in tests/);
    expect(design(slug).themes.get('light')!.theme.tokens.primary).toBe('#123456');
  });

  it('pick maps the pin into the frame and names the inner master; no browser lists the masters', async () => {
    const slug = await designBoard();
    await run(['whiteboard', 'design', 'master', slug, 'button', '--file', file('b.html', BUTTON)]);
    await run(['whiteboard', 'design', 'master', slug, 'scr', '--file', file('s.html', '<script type="application/json" data-dc-master>{"level":"screen","size":[800,600]}</script><main><dc-use master="button" variant="danger"></dc-use></main>')]);
    const u = await json(['whiteboard', 'design', 'use', slug, 'scr']);
    const el = readWhiteboard(root, slug).board.elements.find((e) => e.id === u.ids[0])!;
    expect(el.height).toBe(600 + DESIGN_HEAD_H);
    const c = await addComment(root, slug, { text: 'too red', elementId: el.id, ox: 400, oy: DESIGN_HEAD_H + 300, author: 'Owner', by: 'owner', home });
    const ids = renderCommentsForAgent(commentsForAgent(root, slug, [c.id]));
    expect(ids).toContain('design: instance of scr, theme light');
    expect(ids).toContain(`design pick ${slug} ${c.id}`);
    const seen: { x: number; y: number; w: number; h: number }[] = [];
    designShotHooks.pick = async (o) => {
      seen.push({ x: o.x, y: o.y, w: o.width, h: o.height });
      expect(o.html).toContain('data-dc-use="button/danger"');
      return { path: ['scr', 'scr>button#1'], uses: ['scr', 'button/danger'], crop: Buffer.from('png') };
    };
    const out = join(project, 'pick');
    mkdirSync(out);
    const r = await json(['whiteboard', 'design', 'pick', slug, c.id, '--out', out]);
    expect(seen).toEqual([{ x: 400, y: 300, w: 800, h: 600 }]);
    expect(r.picked).toBe('button/danger');
    // resized to twice the size: the same design point
    await mutateWhiteboard(root, slug, (b) => {
      const e = b.elements.find((x) => x.id === el.id)!;
      e.width = 1600; e.height = 1200 + DESIGN_HEAD_H; e.version = (e.version as number) + 1;
    });
    seen.length = 0;
    const c2 = await addComment(root, slug, { text: 'x', elementId: el.id, ox: 800, oy: DESIGN_HEAD_H + 600, author: 'Owner', by: 'owner', home });
    await json(['whiteboard', 'design', 'pick', slug, c2.id, '--out', out]);
    expect(seen[0]).toMatchObject({ x: 400, y: 300 });
    designShotHooks.pick = async () => { throw new BoardShotError('none'); };
    const none = await json(['whiteboard', 'design', 'pick', slug, c.id]);
    expect(none.masters).toEqual(expect.arrayContaining(['scr', 'button']));
  });
});
