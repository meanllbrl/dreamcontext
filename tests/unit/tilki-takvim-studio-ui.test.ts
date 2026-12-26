/**
 * Tilki Takvim > Studio, the dashboard half (plan tilki-takvim-studio, Lane A):
 *  - the shared comment layer: a click is a point, a drag a region, corners in any order; the
 *    pins and boxes it draws;
 *  - flow navigation groups all screens and parts without a preliminary gallery.
 *  - the wiring, pinned in source: flow -> review, canvas -> board, part and theme comments carry
 *    the specimen's scheme and the token row.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import type { DesignStateDto, StateFlow, StateMaster, StateScreen } from '../../dashboard/src/pages/design/designModel.js';

vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}), post: async () => ({}) }),
  useVaultId: () => 'v',
  useVault: () => ({ id: 'v', vault: 'v', isActive: true, bus: new EventTarget() }),
}));

const { isRegion, boxOf, CommentOverlay } = await import('../../dashboard/src/pages/design/studio/CommentOverlay.js');
const { reviewView } = await import('../../dashboard/src/pages/design/designModel.js');
const { FlowOverview, partsOfFlow } = await import('../../dashboard/src/pages/design/studio/FlowOverview.js');
const { I18nProvider } = await import('../../dashboard/src/context/I18nContext.js');
const { QueryClient, QueryClientProvider } = await import('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js');

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../../dashboard/src/${p}`, import.meta.url)), 'utf8');

const scr = (key: string, step: number | null, title?: string, commentCount = 0): StateScreen => ({
  key, master: `m-${key}`, variant: null, step, title, commentCount, cardIds: [], cards: [], size: [390, 844], links: [],
});
const master = (name: string, folder: string | null, flows: string[]): StateMaster => ({
  name, level: 'molecule', folder, uses: flows.length, usedIn: flows.map((slug) => ({ slug, name: slug, cards: 2 })), variants: [], states: [],
});

function flowOf(groups: { name: string; screens: StateScreen[] }[]): StateFlow {
  return { slug: 'calendar-design', title: 'Takvim', group: null, groups, screenCount: groups.reduce((n, g) => n + g.screens.length, 0), openComments: 0, themes: ['light'] };
}

function stateWith(f: StateFlow, masters: StateMaster[] = []): DesignStateDto {
  return {
    rev: 'r1',
    system: { slug: 'tilki-bilesenleri', title: 'Tilki', themes: ['light', 'dark'], defaultTheme: 'light', masters },
    flows: [f], archive: [], problems: [],
  };
}

function render(node: unknown): string {
  const qc = new QueryClient();
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(I18nProvider, null, node)));
}

describe('the shared comment layer', () => {
  it('a gesture under the drag threshold is a point, past it a region', () => {
    expect(isRegion({ x: 10, y: 10 }, { x: 11, y: 12 })).toBe(false);
    expect(isRegion({ x: 10, y: 10 }, { x: 40, y: 10 })).toBe(true);
    expect(isRegion({ x: 10, y: 10 }, { x: 10, y: 60 })).toBe(true);
  });

  it('a drag covers the same box whichever corner it starts from', () => {
    expect(boxOf({ x: 10, y: 20 }, { x: 60, y: 120 })).toEqual({ x: 10, y: 20, w: 50, h: 100 });
    expect(boxOf({ x: 60, y: 120 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, w: 50, h: 100 });
  });

  it('tells its host when the page under it is scrolled: a drag there is never the host\'s', () => {
    const html = (at?: number) => render(createElement(CommentOverlay, { commenting: true, marks: [], onMark: () => {}, onPick: () => {}, scroll: at === undefined ? undefined : { at, by: () => {} } }));
    expect(html(40)).toContain('data-scrolled');
    expect(html(0)).not.toContain('data-scrolled');
    expect(html()).not.toContain('data-scrolled');
  });

  it('draws a pin for a point, a numbered box for a region, and the draft box', () => {
    const html = render(createElement(CommentOverlay, {
      commenting: true, onMark: () => {}, onPick: () => {},
      marks: [{ id: 'a', n: 1, x: 5, y: 6, label: 'c1' }, { id: 'b', n: 2, x: 10, y: 20, w: 30, h: 40, label: 'c2' }],
      draftBox: { x: 1, y: 2, w: 3, h: 4 },
    }));
    expect(html).toContain('data-commenting');
    expect(html).toMatch(/class="dsn-pin std-pin"[^>]*style="left:5px;top:6px"/);
    expect(html).toMatch(/class="std-region"[^>]*style="left:10px;top:20px;width:30px;height:40px"/);
    expect(html).toMatch(/std-region--drag" style="left:1px;top:2px;width:3px;height:4px"/);
  });
});

describe("a flow's review", () => {
  it('opens the first available screen and preserves a link to a specific screen', () => {
    const f = flowOf([{ name: 'Blank', screens: [] }, { name: 'Week', screens: [scr('hafta', 1), scr('liste', 2)] }]);
    const s = stateWith(f);
    expect(reviewView(s, {kind:'flow', flow:f.slug})).toEqual({kind:'screen', flow:f.slug, key:'hafta'});
    const linked = {kind:'screen', flow:f.slug, key:'liste'} as const;
    expect(reviewView(s, linked)).toBe(linked);
  });

  it('lists the parts this flow uses, by folder, the unfiled last', () => {
    const groups = partsOfFlow([
      master('serbest', null, ['calendar-design']),
      master('hafta-izgarasi', 'Takvim/Izgaralar', ['calendar-design']),
      master('odev-karti', 'Odevler', ['odevler-design']),
      master('gun-izgarasi', 'Takvim/Izgaralar', ['calendar-design', 'odevler-design']),
    ], 'calendar-design');
    expect(groups.map((g) => [g.folder, g.parts.map((p) => p.name)])).toEqual([
      ['Takvim/Izgaralar', ['hafta-izgarasi', 'gun-izgarasi']],
      [null, ['serbest']],
    ]);
  });

  it('draws the groups in order, a long group in full with nothing to press for the rest', () => {
    const long = Array.from({ length: 14 }, (_, i) => scr(`g${i}`, i + 1));
    const f = flowOf([{ name: '1 · Görünümler', screens: long }, { name: '4 · Planlama ve ekleme', screens: [scr('ders-ekle', 1, 'Ders ekle · boş')] }]);
    const html = render(createElement(FlowOverview, { state: stateWith(f), flow: f.slug, go: () => {} }));
    expect(html.indexOf('1 · Görünümler')).toBeLessThan(html.indexOf('4 · Planlama ve ekleme'));
    expect(html.match(/<optgroup/g)).toHaveLength(2);
    expect(html).not.toContain('dsn-flow-more');
    expect(html).toContain('1 · Ders ekle · boş');
    expect(html).toContain('value="g0"');
    expect(html).toContain('value="g13"');
    expect(html).not.toContain('std-tile');
  });

  it('a group of any size lists every screen, never a "+n"', () => {
    const f = flowOf([{ name: 'Other', screens: Array.from({ length: 5 }, (_, i) => scr(`s${i}`, i + 1)) }]);
    const html = render(createElement(FlowOverview, { state: stateWith(f), flow: f.slug, go: () => {} }));
    expect(html).not.toContain('dsn-flow-more');
    expect(html.match(/<option value="s\d+"/g)).toHaveLength(5);
  });

  it('a flow with no screens says so and points at its canvas', () => {
    const f = flowOf([]);
    const blank = {kind:'flow', flow:f.slug} as const;
    expect(reviewView(stateWith(f), blank)).toBe(blank);
    const html = render(createElement(FlowOverview, { state: stateWith(f), flow: f.slug, go: () => {} }));
    expect(html).toContain('data-testid="dsn-flow-empty"');
  });
});

describe('the wiring', () => {
  const page = src('pages/DesignPage.tsx');
  const sys = src('pages/design/SystemPages.tsx');

  it('a flow opens the review, the canvas is its own view with "Open in canvas"', () => {
    expect(page).toContain('reviewView(state, requested)');
    expect(page).toMatch(/case 'canvas': return <FlowCanvas /);
    expect(page).toMatch(/go\(\{ kind: 'canvas', flow: v\.flow \}\)\} data-testid="dsn-open-canvas"/);
    // A new flow is empty: it opens on its canvas, where screens are drawn.
    expect(page).toMatch(/go\(\{ kind: 'canvas', flow: r\.slug \}\)/);
  });

  it('a part comment rides on the part card with its specimen scheme; a token comment on the default theme card', () => {
    expect(sys).toMatch(/comments\.add\(\{ \.\.\.what, elementId: cardId, ox: [^}]*scheme: d\.scheme/);
    expect(sys).toMatch(/comments\.add\(\{ \.\.\.what, elementId: defaultCard, \.\.\.\(d\.token \? \{ token: d\.token \} : \{\}\) \}\)/);
  });

  it('screens, parts and the theme share one comment layer and one comments column', () => {
    for (const f of ['pages/design/ScreenStage.tsx', 'pages/design/SystemPages.tsx', 'pages/design/studio/AssetPage.tsx']) {
      expect(src(f)).toContain('<CommentOverlay');
    }
    expect(src('pages/design/ScreenStage.tsx')).toContain('<CommentsPanel');
    expect(sys.match(/<CommentsPanel/g)).toHaveLength(2);
  });
});

describe('end review r1 fixes', () => {
  it('a specimen is laid out at one fixed width, so a part comment means the same spot at any pane width', () => {
    const sys = src('pages/design/SystemPages.tsx');
    expect(sys).toContain('export const SPECIMEN_W = 480;');
    // A phone stacks the themes (legible scale), and the figure's own chrome is left out of the column.
    expect(sys).toContain('const cols = narrow ? 1 :');
    expect(sys).toContain('- FIGURE_CHROME');
    expect(sys).toContain('const width = SPECIMEN_W;');
    expect(sys).not.toMatch(/Math\.max\(320, Math\.round\(w\)\)/);
  });

  it('out of comment mode a region lets clicks through to the prototype; only its badge opens the note', () => {
    const css = src('pages/design/studio/Studio.css');
    expect(css).toContain('.std-overlay:not([data-commenting]) > .std-region { pointer-events: none; }');
    expect(css).toContain('.std-overlay:not([data-commenting]) > .std-region i { pointer-events: auto;');
  });

  it('pressed toggles and counts use the ink token, never the fill; one neutral comment icon', () => {
    const css = src('pages/DesignPage.css');
    expect(css.match(/\.dsn-btn\[data-on\]\s*\{/g)).toHaveLength(1);
    expect(css).toMatch(/\.dsn-btn\[data-on\] \{[^}]*color: var\(--color-accent-ink\)/);
    expect(css).toMatch(/\.dsn-token-bubble \.dsn-icon-btn\[data-n\] \{ color: var\(--color-accent-ink\)/);
    expect(src('pages/design/SystemPages.tsx')).not.toContain('💬');
    for (const f of ['pages/design/ScreenStage.tsx', 'pages/design/studio/AssetPage.tsx', 'pages/design/SystemPages.tsx']) {
      expect(src(f)).not.toContain('function CommentGlyph');
    }
  });
});
