import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWhiteboard, listWhiteboards, readWhiteboard, mutateWhiteboard } from '../../src/lib/whiteboards/store.js';
import { createFlow, initSystem, setBoardRole, systemBoard } from '../../src/lib/whiteboards/design-roles.js';
import { upsertMaster, upsertTheme, setTokens } from '../../src/lib/whiteboards/design-ops.js';
import { DesignError } from '../../src/lib/whiteboards/errors.js';
import {
  boardDesignRole, designBodyBox, designFieldsProblem, frameToPin, isReusableLevel, normalizeLevel, parseMasterSource, pinToFrame, printMasterSource,
} from '../../src/lib/whiteboards/design.js';
import { designState, stateCounts } from '../../src/lib/whiteboards/design-state.js';

/** C1 roles, C2 the agent's write gate, C3 meta, C8 the comment point, C5 the summary. */

describe('levels and meta (C3)', () => {
  it('a stored component reads as molecule; reusable levels', () => {
    expect(normalizeLevel('component')).toBe('molecule');
    expect(normalizeLevel(undefined)).toBe('molecule');
    expect(normalizeLevel('organism')).toBe('organism');
    expect(['atom', 'molecule', 'organism', 'component'].every(isReusableLevel)).toBe(true);
    expect(isReusableLevel('screen') || isReusableLevel('frame')).toBe(false);
  });
  it('folder and screens are checked; old files read unchanged', () => {
    const ok = { kind: 'html', master: { name: 'x', level: 'organism', folder: 'Takvim/Sheets', screens: { '*': { group: 'Ders ekle', step: 1 } } } };
    expect(designFieldsProblem(ok)).toBeNull();
    expect(designFieldsProblem({ kind: 'html', master: { name: 'x', folder: 'a/b/c' } })).toMatch(/at most 2/);
    expect(designFieldsProblem({ kind: 'html', master: { name: 'x', folder: ' Lead' } })).toMatch(/invalid folder/);
    expect(designFieldsProblem({ kind: 'html', master: { name: 'x', screens: { '*': { step: 1.5 } } } })).toMatch(/whole number/);
    expect(designFieldsProblem({ kind: 'html', master: { name: 'x', screens: { Bad: {} } } })).toMatch(/invalid key/);
    expect(designFieldsProblem({ kind: 'html', master: { name: 'x', level: 'component' } })).toBeNull();
  });
  it('the meta block carries folder and screens both ways', () => {
    const src = printMasterSource({ name: 'x', level: 'screen', folder: 'Takvim', screens: { a: { group: 'G', step: 2 } } }, '<div></div>');
    const back = parseMasterSource(src);
    expect(back.meta).toEqual({ level: 'screen', folder: 'Takvim', screens: { a: { group: 'G', step: 2 } } });
  });
});

describe('frameToPin is pinToFrame inverted (C8, ±1 px)', () => {
  const cases: { name: string; el: { width: number; height: number }; size: [number, number]; ux: boolean; p: { x: number; y: number } }[] = [
    { name: 'a phone card at 358/390', el: { width: 358, height: 358 * 844 / 390 + 28 }, size: [390, 844], ux: false, p: { x: 200, y: 400 } },
    { name: 'a 1440 screen shrunk to a desktop card', el: { width: 720, height: 450 + 28 }, size: [1440, 900], ux: false, p: { x: 1200, y: 640 } },
    { name: 'a tall screen (fit height), scrolled point', el: { width: 390, height: 2400 + 28 }, size: [390, 2400], ux: false, p: { x: 30, y: 2100 } },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const pin = frameToPin(c.p, c.el, c.size, c.ux);
      const back = pinToFrame(pin, c.el, c.size, c.ux)!;
      expect(Math.abs(back.x - c.p.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.y - c.p.y)).toBeLessThanOrEqual(1);
      expect(pin.ox).toBeLessThanOrEqual(designBodyBox(c.el, c.ux).w + 1);
    });
  }
});

let project: string;
let root: string;
beforeEach(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-design-roles-')));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

describe('roles (C1)', () => {
  it('system init makes one system; a second init writes nothing', async () => {
    const a = await initSystem(root);
    expect(a.created).toBe(true);
    const b = await initSystem(root);
    expect(b).toEqual({ slug: a.slug, created: false, cards: 0 });
    expect(systemBoard(root)).toBe(a.slug);
    expect(boardDesignRole(readWhiteboard(root, a.slug).board.frontmatter)).toBe('system');
  });
  it('two system inits at the same moment make exactly one (vault lock)', async () => {
    const [a, b] = await Promise.all([initSystem(root), initSystem(root)]);
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    expect(listWhiteboards(root).filter((x) => x.role === 'system')).toHaveLength(1);
  });
  it('role system on a second board is refused; flow takes the system theme', async () => {
    const sys = await initSystem(root);
    const other = createWhiteboard(root, 'Old UI', '', { design: true }).slug;
    await expect(setBoardRole(root, other, 'system')).rejects.toThrow(/already has a design system/);
    const r = await setBoardRole(root, other, 'flow');
    expect(r.themeFrom).toBe(sys.slug);
    expect(readWhiteboard(root, other).board.frontmatter['theme-from']).toBe(sys.slug);
  });
  it('flow create without a system is refused with the init hint', async () => {
    await expect(createFlow(root, 'Takvim')).rejects.toThrow(/design system init/);
  });
  it('a refused folder leaves no board behind, and a folder given is the flow\'s sidebar folder', async () => {
    await initSystem(root, { preset: 'none' });
    const before = listWhiteboards(root).map((b) => b.slug).sort();
    await expect(createFlow(root, 'Takvim', { folder: 'Takvim/' })).rejects.toThrow();
    expect(listWhiteboards(root).map((b) => b.slug).sort()).toEqual(before);
    const { slug } = await createFlow(root, 'Takvim', { folder: 'Lead' });
    expect(slug).toBe('takvim');
    expect(readWhiteboard(root, slug).board.frontmatter.group).toBe('Lead');
  });
  it('a system without themes of its own still makes a flow (no theme written on it), no orphan', async () => {
    const { slug: sys } = createWhiteboard(root, 'Kit', '', { design: true });
    await setBoardRole(root, sys, 'system');
    const { slug } = await createFlow(root, 'Finans');
    const fm = readWhiteboard(root, slug).board.frontmatter;
    expect(fm['design-role']).toBe('flow');
    expect(fm['theme-from']).toBeUndefined();
    expect(listWhiteboards(root).filter((b) => b.slug.startsWith('finans'))).toHaveLength(1);
  });
});

describe('the agent gate (C2)', () => {
  it('a reusable part, a theme and a token are refused on a flow, naming the system command', async () => {
    await initSystem(root, { preset: 'none' });
    const { slug } = await createFlow(root, 'Takvim');
    const err = await mutateWhiteboard(root, slug, (b) => { upsertMaster(b, { name: 'chip', level: 'molecule' }, '<i></i>'); }).catch((e) => e);
    expect(err).toBeInstanceOf(DesignError);
    expect((err as DesignError).code).toBe('reusable-on-flow');
    expect(String(err.message)).toMatch(/dreamcontext design master chip --file/);
    const t = await mutateWhiteboard(root, slug, (b) => { upsertTheme(b, { name: 'x', tokens: {} }, undefined); }).catch((e) => e);
    expect((t as DesignError).code).toBe('theme-on-flow');
    const k = await mutateWhiteboard(root, slug, (b) => { setTokens(b, undefined, [['primary', '#000']]); }).catch((e) => e);
    expect((k as DesignError).code).toBe('theme-on-flow');
    // A screen goes on the flow.
    await mutateWhiteboard(root, slug, (b) => { upsertMaster(b, { name: 'ders-ekle', level: 'screen', size: [390, 844] }, '<main></main>'); });
  });
  it('a board without a role is as before', async () => {
    const { slug } = createWhiteboard(root, 'Free', '', { design: true });
    await mutateWhiteboard(root, slug, (b) => { upsertMaster(b, { name: 'chip', level: 'atom' }, '<i></i>'); });
  });
});

describe('the summary (C5)', () => {
  it('a 3-variant screen master is 3 screens, grouped and ordered; counts', async () => {
    const sys = await initSystem(root, { preset: 'none' });
    await mutateWhiteboard(root, sys.slug, (b) => {
      upsertMaster(b, { name: 'button', level: 'atom', folder: 'Actions' }, '<button>ok</button>');
      upsertMaster(b, { name: 'tab-bar', level: 'organism', props: { to: '' } }, '<nav><a data-go="{{to}}">t</a></nav>');
    });
    const { slug } = await createFlow(root, 'Finans');
    await mutateWhiteboard(root, slug, (b) => {
      upsertMaster(b, {
        name: 'ekran', level: 'screen', size: [390, 844], variants: { ozet: {}, odemeler: {}, giderler: {} },
        screens: { ozet: { group: 'Özet', step: 1 }, odemeler: { group: 'Özet', step: 2 }, giderler: { group: 'Giderler', step: 3 } },
      }, `<main><dc-use master="${sys.slug}/tab-bar" to="ekran:odemeler"></dc-use><dc-use master="${sys.slug}/button" data-go="nowhere"></dc-use></main>`);
    });
    const { placeUses } = await import('../../src/lib/whiteboards/design-ops.js');
    const { designWithLibraries } = await import('../../src/lib/whiteboards/design-libraries.js');
    for (const v of ['ozet', 'odemeler', 'giderler']) {
      await mutateWhiteboard(root, slug, (b) => {
        placeUses(b, { master: 'ekran', variant: v, themes: ['light', 'dark'], states: [[]], props: {}, drawn: designWithLibraries(root, b, slug) });
      });
    }
    const s = designState(root);
    const f = s.flows.find((x) => x.slug === slug)!;
    expect(f.screenCount).toBe(3);
    expect(f.groups.map((g) => g.name)).toEqual(['Özet', 'Giderler']);
    expect(f.groups[0].screens.map((x) => x.key)).toEqual(['ekran:ozet', 'ekran:odemeler']);
    expect(f.groups[0].screens[0].cardIds).toHaveLength(2);
    const links = f.groups[0].screens[0].links;
    expect(links.find((l) => l.go === 'ekran:odemeler')?.target).toEqual({ flow: slug, key: 'ekran:odemeler' });
    expect(links.find((l) => l.go === 'nowhere')?.broken).toBe(true);
    expect(s.problems.some((p) => p.code === 'broken-link')).toBe(true);
    const c = stateCounts(s);
    expect(c).toMatchObject({ atoms: 1, organisms: 1, flows: 1, screens: 3 });
    expect(s.system?.masters.find((m) => m.name === 'button')?.folder).toBe('Actions');
    // Cached by rev: the same object until a board changes.
    expect(designState(root)).toBe(s);
  });
  it('an unreadable flow is a problem row, never a throw', async () => {
    await initSystem(root, { preset: 'none' });
    const { slug } = await createFlow(root, 'Bozuk');
    const { writeFileSync } = await import('node:fs');
    const { resolveWhiteboardPath } = await import('../../src/lib/whiteboards/store.js');
    writeFileSync(resolveWhiteboardPath(root, slug).file, '---\nname: Bozuk\ndesign-role: flow\n---\nnot a board');
    const s = designState(root);
    expect(s.problems.some((p) => p.code === 'unreadable')).toBe(true);
  });
});
