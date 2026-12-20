import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli/program.js';
import { createWhiteboard, readWhiteboard } from '../../src/lib/whiteboards/store.js';
import { designShotHooks } from '../../src/cli/commands/whiteboard-design.js';
import { BoardShotError, measureDesignPages } from '../../src/lib/whiteboards/board-shots.js';
import { DESIGN_HEAD_H, FIT_MAX, boardDesignOf, designFieldsProblem, designPageOf, layoutSizeOf, problemsOf } from '../../src/lib/whiteboards/design.js';
import { applyFits, fitTargets, resizeInColumn } from '../../src/lib/whiteboards/design-ops.js';
import { makeWidgetElement, type WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';
import { findChromium } from '../../src/server/telegram/page-pdf.js';
import type { Whiteboard } from '../../src/lib/whiteboards/format.js';

/**
 * Owner, 2026-12-06: "bu mobil veya bilgisayar çerçeveleri eğer dikey kaydırma alanı varsa
 * mutlaka uzun olmalı ki tekseferde görebiliyim" — a scrolling screen is ONE tall frame, by
 * default; growing it moves only its own column.
 */

const PHONE = { name: 'home', level: 'screen' as const, size: [390, 844] as [number, number] };

const note = (id: string, x: number, y: number, w = 300, h = 200): WhiteboardElement =>
  ({ ...makeWidgetElement('note', { markdown: id }, { x, y, w, h }, `a${id}`), id });

function boardOf(elements: WhiteboardElement[]): Whiteboard {
  return { frontmatter: { kind: 'design' }, elements, appState: {}, files: {} } as unknown as Whiteboard;
}

function screenBoard(extra: WhiteboardElement[] = []): Whiteboard {
  const master = { ...makeWidgetElement('html', { master: PHONE, html: '<main>hi</main>' }, { x: 0, y: 0, w: 390, h: 844 + DESIGN_HEAD_H }, 'a0'), id: 'm1' };
  const use = { ...makeWidgetElement('html', { use: { master: 'home' } }, { x: 500, y: 0, w: 390, h: 844 + DESIGN_HEAD_H }, 'a1'), id: 'u1' };
  return boardOf([master, use, ...extra]);
}

const pos = (b: Whiteboard) => Object.fromEntries(b.elements.map((e) => [e.id, [e.x, e.y, e.width, e.height]]));

describe('the fit field and the layout size', () => {
  it('validates fit and lays a screen out at its measured height, never below its device height', () => {
    expect(designFieldsProblem({ kind: 'html', use: { master: 'x' }, fit: { h: 1600, key: 'abc' } })).toBeNull();
    expect(designFieldsProblem({ kind: 'html', use: { master: 'x' }, fit: { h: 10, key: 'abc' } })).toMatch(/fit is/);
    expect(designFieldsProblem({ kind: 'html', use: { master: 'x' }, fit: { h: FIT_MAX + 1, key: 'abc' } })).toMatch(/fit is/);
    expect(designFieldsProblem({ kind: 'note', fit: { h: 900, key: 'k' } })).toMatch(/html cards only/);
    expect(layoutSizeOf(PHONE, 1600)).toEqual([390, 1600]);
    expect(layoutSizeOf(PHONE, 500)).toEqual([390, 844]);
    expect(layoutSizeOf(PHONE, undefined)).toEqual([390, 844]);
    // A component with a size is a fixed box: it never grows.
    expect(layoutSizeOf({ name: 'c', level: 'component', size: [300, 200] }, 900)).toEqual([300, 200]);
  });

  it('draws the page at the tall size and checks the instance shape against it', () => {
    const b = screenBoard();
    const u = b.elements[1];
    (u.customData as { dc: Record<string, unknown> }).dc.fit = { h: 1600, key: 'k' };
    const d = boardDesignOf(b.elements);
    expect(designPageOf(d, u)!.size).toEqual([390, 1600]);
    // At device height the tall card reads as the wrong shape; at the tall height it is right.
    expect(problemsOf(d).some((p) => p.code === 'size-mismatch')).toBe(true);
    u.height = 1600 + DESIGN_HEAD_H;
    expect(problemsOf(boardDesignOf(b.elements)).some((p) => p.code === 'size-mismatch')).toBe(false);
  });
});

describe('resizeInColumn: growth moves only the card\'s own column', () => {
  it('moves the items below the card in its column by exactly what keeps the gap, and nothing beside it', () => {
    // card c at x 0-390; n1 right under it (same column), n2 further down the column,
    // n3 under a neighbour column (x 1000), n4 beside the card, n5 above it.
    const b = boardOf([
      note('c', 0, 100, 390, 872), note('n1', 0, 1012), note('n2', 50, 1400), note('n3', 1000, 1012), note('n4', 500, 100), note('n5', 0, -300),
    ]);
    const before = pos(b);
    const moved = resizeInColumn(b, 'c', 1500);
    const after = pos(b);
    expect(new Set(moved)).toEqual(new Set(['n1', 'n2']));
    const delta = 100 + 1500 + 40 - 1012;
    expect(after.n1[1]).toBe((before.n1[1] as number) + delta);
    expect(after.n2[1]).toBe((before.n2[1] as number) + delta);
    for (const id of ['n3', 'n4', 'n5']) expect(after[id]).toEqual(before[id]);
    expect(after.c).toEqual([0, 100, 390, 1500]);
  });

  it('pulls a wide card\'s own column along, and leaves a far column item where it is when nothing is reached', () => {
    const wide = boardOf([note('c', 0, 0, 390, 800), note('w', 0, 900, 1200, 200), note('under', 900, 1200), note('side', 900, 850, 200, 40)]);
    const before = pos(wide);
    expect(new Set(resizeInColumn(wide, 'c', 1000))).toEqual(new Set(['w', 'under']));
    expect(pos(wide).side).toEqual(before.side);
    const far = boardOf([note('c', 0, 0, 390, 800), note('f', 0, 3000)]);
    expect(resizeInColumn(far, 'c', 1500)).toEqual([]);
    expect(pos(far).f).toEqual([0, 3000, 300, 200]);
  });

  it('moves nothing when the card shrinks', () => {
    const b = boardOf([note('c', 0, 0, 390, 1500), note('n1', 0, 1540)]);
    expect(resizeInColumn(b, 'c', 800)).toEqual([]);
    expect(pos(b).n1).toEqual([0, 1540, 300, 200]);
  });
});

describe('applyFits', () => {
  it('stores the measurement, grows a taller screen, keeps one that fits, and skips a stale key', () => {
    const b = screenBoard([note('below', 500, 900)]);
    const targets = fitTargets(b);
    expect(targets.map((t) => t.id).sort()).toEqual(['m1', 'u1']);
    const key = targets[0].key;
    const changes = applyFits(b, [
      { id: 'u1', key, height: 1620 },
      { id: 'm1', key, height: 844 },
    ]);
    expect(changes.find((c) => c.id === 'u1')).toMatchObject({ from: 844, to: 1620, device: 844, moved: ['below'] });
    const u = b.elements.find((e) => e.id === 'u1')!;
    expect(u.height).toBe(1620 + DESIGN_HEAD_H);
    expect(u.width).toBe(390);
    expect((u.customData as { dc: { fit: unknown } }).dc.fit).toEqual({ h: 1620, key });
    expect(b.elements.find((e) => e.id === 'm1')!.height).toBe(844 + DESIGN_HEAD_H);
    expect(b.elements.find((e) => e.id === 'below')!.y).toBe(1620 + DESIGN_HEAD_H + 40);
    // Measured on a page that has changed since: left for the next measurement.
    expect(applyFits(b, [{ id: 'u1', key: 'stale', height: 3000 }])).toEqual([]);
    // Content that fits again: back to device height, nothing moves.
    expect(applyFits(b, [{ id: 'u1', key, height: 700 }])[0]).toMatchObject({ from: 1620, to: 844, moved: [] });
    expect(b.elements.find((e) => e.id === 'u1')!.height).toBe(844 + DESIGN_HEAD_H);
  });
});

// ─── the CLI, with a fake measurer ─────────────────────────────────────────────

let project: string;
let root: string;
let home: string;
let cwd: string;
const realHooks = { ...designShotHooks };

async function run(argv: string[]): Promise<{ code: number; out: string }> {
  const out: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  const error = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  process.exitCode = undefined;
  try { await createProgram().parseAsync(argv, { from: 'user' }); } finally { log.mockRestore(); error.mockRestore(); }
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  // eslint-disable-next-line no-control-regex
  return { code, out: out.join('\n').replace(/\u001b\[[0-9;]*m/g, '') };
}

/** Content height by marker: a page holding `data-rows="N"` is N*100 px tall. */
const fakeHeight = (html: string, device: number) => {
  const m = /data-rows="(\d+)"/.exec(html);
  return Math.max(device, m ? Number(m[1]) * 100 : device);
};

const screenSrc = (rows: number, w = 390, h = 844) => `<script type="application/json" data-dc-master>{"level":"screen","size":[${w},${h}]}</script>
<style>.s{display:flex;flex-direction:column;height:100%}</style><div class="s" data-rows="${rows}">rows</div>`;

beforeEach(() => {
  cwd = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-fit-')));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-fit-home-')));
  vi.stubEnv('HOME', home);
  vi.stubEnv('TMPDIR', home);
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  process.chdir(project);
  designShotHooks.shoot = async () => { throw new BoardShotError('no browser in tests'); };
  designShotHooks.pick = async () => { throw new BoardShotError('no browser in tests'); };
  designShotHooks.measure = async (pages) => pages.map((p) => ({ height: fakeHeight(p.html, p.height) }));
});
afterEach(() => {
  Object.assign(designShotHooks, realHooks);
  process.chdir(cwd);
  vi.unstubAllEnvs();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('design CLI: a scrolling screen becomes one tall frame by itself', () => {
  it('grows a scrolling phone and desktop screen on placement, keeps every other card where it was, and design list is clean', async () => {
    const { slug } = createWhiteboard(root, 'Kit', '', { design: true });
    expect((await run(['whiteboard', 'design', 'init', slug, '--preset', 'none'])).code).toBe(0);
    writeFileSync(join(project, 'phone.html'), screenSrc(16));
    writeFileSync(join(project, 'desk.html'), screenSrc(14, 1440, 900));
    expect((await run(['whiteboard', 'design', 'master', slug, 'phone', '--file', 'phone.html'])).code).toBe(0);
    expect((await run(['whiteboard', 'design', 'master', slug, 'desk', '--file', 'desk.html'])).code).toBe(0);
    const before = pos(readWhiteboard(root, slug).board);
    const r1 = await run(['whiteboard', 'design', 'use', slug, 'phone']);
    expect(r1.out).toMatch(/one tall frame now: content is 756px taller than its 844px device height, drawn 1600px tall/);
    const r2 = await run(['whiteboard', 'design', 'use', slug, 'desk']);
    expect(r2.code, r2.out).toBe(0);
    const board = readWhiteboard(root, slug).board;
    const d = boardDesignOf(board.elements);
    const [phoneUse, deskUse] = d.uses;
    const el = (id: string) => board.elements.find((e) => e.id === id)!;
    expect([el(phoneUse.id).width, el(phoneUse.id).height]).toEqual([390, 1600 + DESIGN_HEAD_H]);
    expect([el(deskUse.id).width, el(deskUse.id).height]).toEqual([1440, 1400 + DESIGN_HEAD_H]);
    // Masters grew too; everything init placed kept its position.
    const after = pos(board);
    for (const id of Object.keys(before)) {
      if (id === d.masters.get('phone')!.id || id === d.masters.get('desk')!.id) continue;
      expect(after[id], id).toEqual(before[id]);
    }
    const list = await run(['whiteboard', 'design', 'list', slug]);
    expect(list.out).toContain('No problems.');
    expect(list.out).not.toMatch(/clipped/);
  });

  it('design list names a screen changed since its measurement as clipped, and design fit repairs it', async () => {
    const { slug } = createWhiteboard(root, 'Kit', '', { design: true });
    await run(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
    writeFileSync(join(project, 'phone.html'), screenSrc(5));
    await run(['whiteboard', 'design', 'master', slug, 'phone', '--file', 'phone.html']);
    await run(['whiteboard', 'design', 'use', slug, 'phone']);
    // A hand edit of the master (the app's Edit code) changes the page without measuring it.
    const { mutateWhiteboard } = await import('../../src/lib/whiteboards/store.js');
    await mutateWhiteboard(root, slug, (b) => {
      const m = b.elements.find((e) => (e.customData as { dc?: { master?: unknown } })?.dc?.master)!;
      (m.customData as { dc: { html: string } }).dc.html = '<style>.s{height:100%}</style><div class="s" data-rows="20">long</div>';
    });
    const list = await run(['whiteboard', 'design', 'list', slug]);
    expect(list.out).toMatch(/content is 1156px taller than the frame, clipped; run `dreamcontext whiteboard design fit/);
    expect(list.out).not.toContain('No problems.');
    const fit = await run(['whiteboard', 'design', 'fit', slug]);
    expect(fit.code, fit.out).toBe(0);
    expect(fit.out).toMatch(/none is clipped/);
    expect((await run(['whiteboard', 'design', 'list', slug])).out).toContain('No problems.');
  });

  it('without a browser the write stands and says the heights were not measured; list warns instead of passing silently', async () => {
    designShotHooks.measure = async () => { throw new BoardShotError('no browser here'); };
    const { slug } = createWhiteboard(root, 'Kit', '', { design: true });
    await run(['whiteboard', 'design', 'init', slug, '--preset', 'none']);
    writeFileSync(join(project, 'phone.html'), screenSrc(16));
    const r = await run(['whiteboard', 'design', 'master', slug, 'phone', '--file', 'phone.html']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/screen heights not measured: no browser here/);
    expect((await run(['whiteboard', 'design', 'list', slug])).out).toMatch(/could not be measured now/);
  });
});

// ─── the real measurer ─────────────────────────────────────────────────────────

const doc = (body: string, css = '') => `<!doctype html><html><head><style>*{box-sizing:border-box}html,body{margin:0;height:100%}${css}</style></head><body>${body}</body></html>`;
const rows = (n: number) => Array.from({ length: n }, (_, i) => `<div style="height:100px">row ${i}</div>`).join('');

describe.skipIf(!findChromium())('measureDesignPages (a real browser)', () => {
  it('measures flowing content, a scrolling middle between bars, content under a fixed bottom bar, and ignores a 100vh layout', async () => {
    const r = await measureDesignPages([
      // Fits.
      { html: doc(rows(3)), width: 390, height: 844 },
      // Document overflow: 16 rows.
      { html: doc(rows(16)), width: 390, height: 844 },
      // Flex column: 60px top bar, scrolling middle with 16 rows, 80px tab bar.
      { html: doc(`<div style="display:flex;flex-direction:column;height:100%"><header style="height:60px;flex:none">top</header><main style="flex:1;min-height:0;overflow:auto">${rows(16)}</main><nav style="height:80px;flex:none">tabs</nav></div>`), width: 390, height: 844 },
      // A fixed 80px bottom bar over flowing content (no padding): the last row must clear it.
      { html: doc(`${rows(10)}<nav style="position:fixed;left:0;right:0;bottom:0;height:80px">tabs</nav>`), width: 390, height: 844 },
      // A 100vh block plus a 24px line overflows by 24px whatever the frame height: not content.
      { html: doc('<div style="height:100vh">hero</div><div style="height:24px">line</div>'), width: 390, height: 844 },
    ]);
    expect(r.map((x) => x.height)).toEqual([844, 1600, 60 + 1600 + 80, 1000 + 80, 844]);
    expect(r[4].viewportBound).toBe(true);
  }, 60_000);
});
