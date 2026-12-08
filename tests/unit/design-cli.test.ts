import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli/program.js';
import { readWhiteboard } from '../../src/lib/whiteboards/store.js';
import { designShotHooks } from '../../src/cli/commands/whiteboard-design.js';
import { BoardShotError } from '../../src/lib/whiteboards/board-shots.js';
import { boardDesignOf } from '../../src/lib/whiteboards/design.js';

/**
 * `dreamcontext design` (Decision 18, AC7): a verb without a board writes to the system; a reusable
 * part, a theme or a token on a flow is refused with the system command; no system = the init hint.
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
const file = (name: string, text: string) => {
  const p = join(project, name);
  writeFileSync(p, text);
  return p;
};
const meta = (m: Record<string, unknown>) => `<script type="application/json" data-dc-master>${JSON.stringify(m)}</script>`;

beforeEach(() => {
  cwd = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-design-cli-')));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-design-cli-home-')));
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

describe('dreamcontext design', () => {
  it('without a system: master and flow create are refused with the init hint', async () => {
    const r = await run(['design', 'master', 'button', '--file', file('b.html', '<button>ok</button>')]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/design system init/);
    const f = await run(['design', 'flow', 'create', 'Takvim']);
    expect(f.code).toBe(1);
    expect(f.err).toMatch(/design system init/);
  });

  it('a one-name master goes to the system; a screen needs a flow', async () => {
    await ok(['design', 'system', 'init', '--preset', 'none']);
    const sys = JSON.parse((await ok(['design', 'status', '--json'])).out).system.slug as string;
    await ok(['design', 'master', 'chip', '--file', file('c.html', `${meta({ level: 'molecule', folder: 'Display' })}<span class="chip">x</span>`)]);
    const d = boardDesignOf(readWhiteboard(root, sys).board.elements, null, sys);
    expect(d.masters.get('chip')?.master.folder).toBe('Display');
    const s = await run(['design', 'master', 'ders-ekle', '--file', file('s.html', '<main></main>'), '--level', 'screen']);
    expect(s.code).toBe(1);
    expect(s.err).toMatch(/a screen is written to a flow/);
  });

  it('a reusable part, a theme file or a token on a flow is refused, naming the system command', async () => {
    await ok(['design', 'system', 'init', '--preset', 'none']);
    const flow = JSON.parse((await ok(['design', 'flow', 'create', 'Takvim', '--json'])).out).slug as string;
    const a = await run(['design', 'master', flow, 'pill', '--file', file('p.html', `${meta({ level: 'atom' })}<i></i>`)]);
    expect(a.code).toBe(1);
    expect(a.err).toMatch(/dreamcontext design master pill --file/);
    const t = await run(['whiteboard', 'design', 'token', flow, 'primary=#000']);
    expect(t.code).toBe(1);
    expect(t.err).toMatch(/dreamcontext design token/);
    // A screen is fine, placed in its group with design screen.
    await ok(['design', 'master', flow, 'ders-ekle', '--file', file('s.html', `${meta({ level: 'screen', size: [390, 844], variants: { bos: {} } })}<main></main>`)]);
    await ok(['design', 'screen', flow, 'ders-ekle', '--group', 'Ders ekle', '--step', '2']);
    await ok(['design', 'screen', flow, 'ders-ekle', '--variant', 'bos', '--group', 'Ders ekle', '--step', '3']);
    const bad = await run(['design', 'screen', flow, 'ders-ekle', '--variant', 'yok']);
    expect(bad.err).toMatch(/no variant 'yok'/);
    const m = boardDesignOf(readWhiteboard(root, flow).board.elements, null, flow).masters.get('ders-ekle')!.master;
    expect(m.screens).toEqual({ '*': { group: 'Ders ekle', step: 2 }, bos: { group: 'Ders ekle', step: 3 } });
  });

  it('role refuses a second system', async () => {
    await ok(['design', 'system', 'init', '--preset', 'none']);
    await ok(['whiteboard', 'create', 'Old kit']);
    const r = await run(['design', 'role', 'old-kit', 'system']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/already has a design system/);
    await ok(['design', 'role', 'old-kit', 'flow']);
  });

  it('status prints the counts the tab shows', async () => {
    await ok(['design', 'system', 'init', '--preset', 'none']);
    await ok(['design', 'master', 'button', '--file', file('b.html', `${meta({ level: 'atom', folder: 'Actions' })}<button>ok</button>`)]);
    const s = JSON.parse((await ok(['design', 'status', '--json'])).out);
    expect(s.counts).toMatchObject({ atoms: 1, molecules: 0, organisms: 0, flows: 0 });
    const txt = await ok(['design', 'status']);
    expect(txt.out).toMatch(/Atoms 1 · Molecules 0 · Organisms 0/);
  });
});
