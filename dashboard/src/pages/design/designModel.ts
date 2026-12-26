/**
 * Studio (the Design tab): its pure half. The state the server sends (C5, mirrored), where the tab
 * is (its view, kept in the nav focus id), the component tree, the prototype's frame and size, and
 * the prototype bridge (C7). No React and no CSS: root vitest imports this file.
 */
import { resolveGo, type LinkScreen } from '../../lib/whiteboardDesignLinks';
import { frameToPin, pinToFrame } from '../../lib/whiteboardDesign';

// ─── the state (mirrors src/lib/whiteboards/design-state.ts) ─────────────────

export type Level = 'atom' | 'molecule' | 'organism' | 'screen' | 'frame';
export interface StateMaster { name: string; level: Level; folder: string | null; /** Its card on the system board (part comments ride on it); null when borrowed or from an older server. */ cardId?: string | null; uses: number; usedIn: { slug: string; name: string; cards: number }[]; variants: string[]; states: string[] }
export interface StateCard { id: string; theme: string | null; w: number; h: number }
export interface ResolvedLink { go: string; target: { flow: string; key: string } | 'back' | null; broken: boolean }
export interface StateDevice { master: string; key: string; size: [number, number] | null; cardIds: string[]; cards: StateCard[]; commentCount: number }
/** `devices`: the screen's other device layouts in the same frame (blocker 11). */
export interface StateScreen { key: string; master: string; variant: string | null; step: number | null; /** The owner's plain title (C3 takvim). */ title?: string; commentCount: number; cardIds: string[]; cards: StateCard[]; size: [number, number] | null; links: ResolvedLink[]; devices?: Partial<Record<'tablet' | 'desktop', StateDevice>> }
export interface StateGroup { name: string; screens: StateScreen[] }
export interface StateFlow { slug: string; title: string; group: string | null; groups: StateGroup[]; screenCount: number; openComments: number; themes: string[]; coverKey?: string }
/** One design (a folder of flows; each flow a section, `sub` its sub-folder). */
export interface StateDesign { id: string; name: string; folder: string | null; sections: { flow: string; sub: string | null }[]; screenCount: number; openComments: number }
export interface StateProblem { code: string; text: string; board?: string }
export interface DesignStateDto {
  rev: string;
  system: { slug: string; title: string; themes: string[]; defaultTheme: string | null; masters: StateMaster[] } | null;
  flows: StateFlow[];
  designs?: StateDesign[];
  archive: { slug: string; title: string }[];
  problems: StateProblem[];
}

/** One drawn page (src/lib/whiteboards/design-pages.ts). */
export interface PagePayload { css: string[]; body: string; scheme: 'light' | 'dark'; notice?: string; size: [number, number] | null; level: string; themeName: string | null; hasUx: boolean }
export interface Specimen { master: string; level: string; variants: string[]; states: string[]; props: Record<string, string>; ux: string | null; cardId?: string | null; tokens: string[]; page: PagePayload }
export interface ThemesView {
  themes: { name: string; scheme: 'light' | 'dark'; extends: string | null }[];
  rows: { key: string; group: string; values: Record<string, { value: string; inherited: boolean }> }[];
  /** Each theme's card on the system board (theme comments ride on it, C3 takvim); absent on an older server. */
  cards?: Record<string, string>;
  defaultTheme?: string | null;
}

// ─── where the tab is ────────────────────────────────────────────────────────

export type OverviewTab = 'flows' | 'screens' | 'components';
export type DeviceSize = 'phone' | 'tablet' | 'desktop';
export type DesignView =
  | { kind: 'overview'; tab: OverviewTab }
  | { kind: 'flow'; flow: string }
  /** A flow’s underlying board, reached with "Open in canvas". */
  | { kind: 'canvas'; flow: string }
  | { kind: 'screen'; flow: string; key: string }
  | { kind: 'proto'; flow: string; key: string }
  | { kind: 'component'; name: string }
  | { kind: 'theme' }
  | { kind: 'archive'; slug: string }
  /** Studio's Library (plan studio-video C1): every screen, image and video; Images and Videos are its chips. */
  | { kind: 'library'; filter: LibraryFilter }
  /** One Studio image or video. `comment`: open at that comment (a sent-comments card's click).
   *  `folder`: the folder it was opened from (its crumb, C8 studio-yapi); not part of its id. */
  | { kind: 'asset'; slug: string; comment?: string; folder?: string }
  /** One design: its sections (owner, 2026-12-09). */
  | { kind: 'design'; id: string }
  /** One asset folder: its images and videos. */
  | { kind: 'folder'; name: string };

export type LibraryFilter = 'all' | 'screen' | 'image' | 'video';
const LIBRARY_FILTERS: readonly LibraryFilter[] = ['all', 'screen', 'image', 'video'];

export const OVERVIEW: DesignView = { kind: 'overview', tab: 'flows' };

/** C8 studio-yapi: the folder an image's crumb names: the one it was opened from, else its first; null = none. */
export function assetCrumbFolder(v: DesignView, folders: readonly string[]): string | null {
  if (v.kind !== 'asset') return null;
  return v.folder ?? folders[0] ?? null;
}

/** The view as the nav focus id (`navigate('design', id)` opens it again). */
export function viewId(v: DesignView): string {
  switch (v.kind) {
    case 'overview': return v.tab === 'flows' ? '' : `overview:${v.tab}`;
    case 'flow': return `flow:${v.flow}`;
    case 'canvas': return `canvas:${v.flow}`;
    case 'screen': return `screen:${v.flow}/${v.key}`;
    case 'proto': return `proto:${v.flow}/${v.key}`;
    case 'component': return `component:${v.name}`;
    case 'theme': return 'theme';
    case 'archive': return `archive:${v.slug}`;
    case 'library': return v.filter === 'all' ? 'library' : `library:${v.filter}`;
    case 'asset': return v.comment ? `asset:${v.slug}~${v.comment}` : `asset:${v.slug}`;
    case 'design': return `design:${encodeURIComponent(v.id)}`;
    case 'folder': return `folder:${encodeURIComponent(v.name)}`;
  }
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;
const KEY = /^[a-z0-9][a-z0-9-]{0,63}(?::[a-z0-9][a-z0-9-]{0,63})?$/;

function safeDecode(s: string): string | null {
  try { const v = decodeURIComponent(s).trim(); return v && v.length <= 200 ? v : null; } catch { return null; }
}

/**
 * The owner's designs (one per folder of flows, sections inside). An older server sends none:
 * every flow is then a design of its own, as before.
 */
export function designsOf(s: DesignStateDto | undefined): StateDesign[] {
  if (!s) return [];
  if (s.designs) return s.designs;
  return s.flows.map((f) => ({ id: `flow:${f.slug}`, name: f.title, folder: null, sections: [{ flow: f.slug, sub: null }], screenCount: f.screenCount, openComments: f.openComments }));
}

/** The design a flow is a section of. */
export function designOfFlow(s: DesignStateDto | undefined, flow: string): StateDesign | undefined {
  return designsOf(s).find((d) => d.sections.some((x) => x.flow === flow));
}

/**
 * A screen card's cover: a small JPEG the server draws once and the browser keeps under the
 * flow's cover key (null: an older server without cover keys, so the caller draws the live page).
 */
export function coverUrl(f: StateFlow | undefined, cardId: string | null | undefined): string | null {
  if (!f?.coverKey || !cardId) return null;
  return `/api/design/cover/${encodeURIComponent(f.slug)}/${encodeURIComponent(cardId)}?k=${f.coverKey}`;
}

/** A focus id read back; anything unknown is the overview. An old board slug opens that flow. */
export function parseViewId(id: string | null | undefined): DesignView {
  const v = (id ?? '').trim();
  if (!v) return OVERVIEW;
  const at = v.indexOf(':');
  const head = at < 0 ? v : v.slice(0, at);
  const rest = at < 0 ? '' : v.slice(at + 1);
  const pair = (): { flow: string; key: string } | null => {
    const slash = rest.indexOf('/');
    if (slash < 0) return null;
    const flow = rest.slice(0, slash);
    const key = rest.slice(slash + 1);
    return SLUG.test(flow) && KEY.test(key) ? { flow, key } : null;
  };
  if (head === 'overview' && (rest === 'screens' || rest === 'components' || rest === 'flows')) return { kind: 'overview', tab: rest };
  if (head === 'flow' && SLUG.test(rest)) return { kind: 'flow', flow: rest };
  if (head === 'canvas' && SLUG.test(rest)) return { kind: 'canvas', flow: rest };
  if (head === 'screen') { const p = pair(); if (p) return { kind: 'screen', ...p }; }
  if (head === 'proto') { const p = pair(); if (p) return { kind: 'proto', ...p }; }
  if (head === 'component' && KEY.test(rest)) return { kind: 'component', name: rest };
  if (head === 'theme' && !rest) return { kind: 'theme' };
  if (head === 'archive' && SLUG.test(rest)) return { kind: 'archive', slug: rest };
  if (head === 'library' && (at < 0 || (LIBRARY_FILTERS as readonly string[]).includes(rest))) return { kind: 'library', filter: (at < 0 ? 'all' : rest) as LibraryFilter };
  if (head === 'asset' && SLUG.test(rest)) return { kind: 'asset', slug: rest };
  if (head === 'asset') {
    const [slug, comment] = rest.split('~');
    if (SLUG.test(slug) && /^c[0-9a-z]{6,24}$/.test(comment ?? '')) return { kind: 'asset', slug, comment };
  }
  if (head === 'design' && rest) { const id = safeDecode(rest); if (id) return { kind: 'design', id }; }
  if (head === 'folder' && rest) { const name = safeDecode(rest); if (name) return { kind: 'folder', name }; }
  if (at < 0 && SLUG.test(v)) return { kind: 'flow', flow: v };
  return OVERVIEW;
}

/** A copy string with its `{name}` slots filled (the app's `t()` hands the raw string). */
export function fmt(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? String(vars[k]) : all));
}

/** Narrower than this, Studio is a phone layout: a picker for the tree, the prototype full screen. */
export const NARROW_PX = 640;

// ─── lookups ─────────────────────────────────────────────────────────────────

export function flowOf(s: DesignStateDto | undefined, slug: string): StateFlow | undefined {
  return s?.flows.find((f) => f.slug === slug);
}

/** A flow's screens in play order: its groups in order, each by step. */
export function playOrder(f: StateFlow | undefined): StateScreen[] {
  return f ? f.groups.flatMap((g) => g.screens) : [];
}

/** Every entry point, including a restored flow link, opens the review directly.
 * Keep the flow view for empty boards, which still need their canvas action. */
export function reviewView(state: DesignStateDto | undefined, requested: DesignView): DesignView {
  if (requested.kind !== 'flow') return requested;
  const first = playOrder(flowOf(state, requested.flow))[0];
  return first ? { kind: 'screen', flow: requested.flow, key: first.key } : requested;
}

/** A flow review spans screen variants, device layouts and themes. Board notes and
 * comments on a master outside these screens never go into the batch. */
export function reviewTargets(order: readonly StateScreen[]) {
  const targets = new Map<string, { screen: StateScreen; size: DeviceSize; theme: 'light' | 'dark' }>();
  for (const screen of order) {
    for (const size of DEVICE_SIZES) {
      const layout = layoutAt(screen, size);
      if (!layout) continue;
      for (const id of layout.cardIds) {
        const theme = layout.cards.find(c => c.id === id)?.theme?.includes('dark') ? 'dark' : 'light';
        targets.set(id, { screen, size, theme });
      }
    }
  }
  return targets;
}

export function screenOf(s: DesignStateDto | undefined, flow: string, key: string): { flow: StateFlow; screen: StateScreen; group: string } | null {
  const f = flowOf(s, flow);
  if (!f) return null;
  for (const g of f.groups) {
    const screen = g.screens.find((x) => x.key === key);
    if (screen) return { flow: f, screen, group: g.name };
  }
  return null;
}

/** A screen's title: the owner's (C3 takvim), else its variant, else its master, as words (`ders-ekle` → Ders ekle). */
export function screenTitle(sc: { master: string; variant: string | null; title?: string }): string {
  if (sc.title && sc.title.trim()) return sc.title.trim();
  const raw = sc.variant ?? sc.master;
  const words = raw.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The card a screen is drawn from in a theme: that theme's card, else the first. */
export function cardFor(sc: StateScreen, theme: 'light' | 'dark'): StateCard | null {
  if (!sc.cards.length) return null;
  return sc.cards.find((c) => (c.theme ?? '').includes(theme)) ?? (theme === 'light' ? sc.cards.find((c) => !(c.theme ?? '').includes('dark')) : null) ?? sc.cards[0];
}

/** The flow board's cards as the link resolver sees them. */
function linkScreens(f: StateFlow): LinkScreen[] {
  return playOrder(f).map((s) => ({ key: s.key, master: s.master, variant: s.variant, step: s.step }));
}

/** Where a prototype click on `go` leads (C4's one resolver), or null when it leads nowhere. */
export function followGo(s: DesignStateDto, flow: string, go: string): { flow: string; key: string } | 'back' | null {
  const f = flowOf(s, flow);
  if (!f) return null;
  const flows: Record<string, LinkScreen[]> = {};
  for (const x of s.flows) flows[x.slug] = linkScreens(x);
  const r = resolveGo(go, { flow, screens: flows[flow], flows });
  return r.target;
}

// ─── sizes and frames ────────────────────────────────────────────────────────

export const DEVICE_WIDTH: Record<DeviceSize, number> = { phone: 390, tablet: 834, desktop: 1440 };
export const DEVICE_SIZES: readonly DeviceSize[] = ['phone', 'tablet', 'desktop'];

/** The size a design width is (≤ 600 phone, ≤ 1024 tablet, else desktop). */
export function sizeOfWidth(w: number | null | undefined): DeviceSize {
  if (!w || w <= 600) return 'phone';
  return w <= 1024 ? 'tablet' : 'desktop';
}

/**
 * The prototype's frame by the drawn width (Karar 11): a phone case up to 600, a tablet case up to
 * 1024 (a phone screen shown at Tablet size is a tablet, not a window), a plain window past it.
 */
export type FrameKind = 'phone' | 'tablet' | 'window';
export function frameOf(width: number): FrameKind {
  const size = sizeOfWidth(width);
  return size === 'desktop' ? 'window' : size;
}

/** The case around the screen: its bezel and its title bar, in screen px. */
export function frameChrome(kind: FrameKind): { bezel: number; head: number } {
  return kind === 'phone' ? { bezel: 12, head: 0 } : kind === 'tablet' ? { bezel: 16, head: 0 } : { bezel: 0, head: 28 };
}

/**
 * The layout a screen shows at a chosen size (blocker 11): its own at its own size, its device
 * layout when it has one for that size, else null (no layout for that size yet).
 */
export function layoutAt(screen: StateScreen, size: DeviceSize): StateScreen | null {
  const own = sizeOfWidth(screen.size?.[0] ?? DEVICE_WIDTH.phone);
  if (own === size) return screen;
  const d = size === 'phone' ? undefined : screen.devices?.[size];
  return d ? { ...screen, cardIds: d.cardIds, cards: d.cards, size: d.size, commentCount: d.commentCount } : null;
}

/**
 * The width a screen is drawn at in a chosen size: its own when it is that size, its device
 * layout's when it has one; a screen with no layout for that size keeps its own width (blocker 11:
 * a phone layout is never stretched to a desktop window).
 */
export function drawWidth(screen: StateScreen, size: DeviceSize): number {
  const own = screen.size?.[0] ?? DEVICE_WIDTH.phone;
  if (sizeOfWidth(own) === size) return own;
  const d = size === 'phone' ? undefined : screen.devices?.[size];
  if (d) return d.size?.[0] ?? DEVICE_WIDTH[size];
  return own;
}

/** A comment's size; an older comment without one is the screen's own size. */
export function commentSize(c: { size?: DeviceSize }, own: DeviceSize): DeviceSize {
  return c.size ?? own;
}

export function scaleToFit(w: number, h: number, boxW: number, boxH: number): number {
  if (w <= 0 || h <= 0 || boxW <= 0 || boxH <= 0) return 1;
  return Math.min(1, boxW / w, boxH / h);
}

// ─── pins (C8) ───────────────────────────────────────────────────────────────

/**
 * A prototype point (design px at the drawn width, scroll included) as a pin on the screen's card.
 * Drawn at another width than the card's, x is scaled to the card's width and y kept: the same
 * rule backwards ({@link pinToPoint}) puts the pin back exactly where it was left, in that size.
 */
export function pointToPin(point: { x: number; y: number }, drawW: number, card: { w: number; h: number }, size: [number, number] | null, hasUx: boolean): { ox: number; oy: number } {
  const designW = size?.[0] ?? card.w;
  const k = drawW > 0 ? designW / drawW : 1;
  return frameToPin({ x: point.x * k, y: point.y }, { width: card.w, height: card.h }, size ?? undefined, hasUx);
}

export function pinToPoint(pin: { ox: number; oy: number }, drawW: number, card: { w: number; h: number }, size: [number, number] | null, hasUx: boolean): { x: number; y: number } | null {
  const f = pinToFrame(pin, { width: card.w, height: card.h }, size ?? undefined, hasUx);
  if (!f) return null;
  const designW = size?.[0] ?? card.w;
  return { x: f.x * (designW > 0 ? drawW / designW : 1), y: f.y };
}

// ─── the component tree ──────────────────────────────────────────────────────

export interface FolderNode { name: string; path: string; masters: StateMaster[]; folders: FolderNode[]; total: number }
export interface LevelNode { level: 'atom' | 'molecule' | 'organism'; masters: StateMaster[]; folders: FolderNode[]; total: number }

const LEVELS = ['atom', 'molecule', 'organism'] as const;

/** Atoms, Molecules, Organisms, each into its folders (two levels), names sorted. */
export function componentTree(masters: readonly StateMaster[]): LevelNode[] {
  return LEVELS.map((level) => {
    const own = masters.filter((m) => m.level === level);
    const root: FolderNode = { name: '', path: '', masters: [], folders: [], total: 0 };
    for (const m of own) {
      const parts = (m.folder ?? '').split('/').map((p) => p.trim()).filter(Boolean).slice(0, 2);
      let node = root;
      let path = '';
      for (const p of parts) {
        path = path ? `${path}/${p}` : p;
        let next = node.folders.find((f) => f.name === p);
        if (!next) { next = { name: p, path, masters: [], folders: [], total: 0 }; node.folders.push(next); }
        node = next;
      }
      node.masters.push(m);
    }
    const count = (n: FolderNode): number => {
      n.folders.sort((a, b) => a.name.localeCompare(b.name));
      n.masters.sort((a, b) => a.name.localeCompare(b.name));
      n.total = n.masters.length + n.folders.reduce((k, f) => k + count(f), 0);
      return n.total;
    };
    count(root);
    return { level, masters: root.masters, folders: root.folders, total: root.total };
  });
}

/** The folder path a master sits in, as the component page's breadcrumb (`Atoms / Actions`). */
export function levelLabel(level: string): string {
  return level === 'atom' ? 'Atoms' : level === 'molecule' ? 'Molecules' : level === 'organism' ? 'Organisms' : level === 'frame' ? 'Frames' : 'Screens';
}

// ─── the prototype bridge (C7) ───────────────────────────────────────────────

export type ProtoMessage =
  | { type: 'dc-proto-go'; go: string }
  | { type: 'dc-proto-miss' }
  | { type: 'dc-proto-ready' }
  | { type: 'dc-proto-key'; key: 'ArrowLeft' | 'ArrowRight' | 'Escape' | 'c' | 'r' }
  | { type: 'dc-proto-point'; x: number; y: number }
  | { type: 'dc-proto-scroll'; y: number }
  | { type: 'dc-proto-part'; n: number; x: number; y: number; w: number; h: number }
  | { type: 'dc-proto-boxes'; boxes: { x: number; y: number; w: number; h: number }[] };

const KEYS: Record<string, 'ArrowLeft' | 'ArrowRight' | 'Escape' | 'c' | 'r'> = { ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Escape: 'Escape', c: 'c', C: 'c', r: 'r', R: 'r' };

/** The host's gate: only this frame's messages, only these shapes. */
export function readProtoMessage(event: { source: unknown; data: unknown }, frameWindow: unknown): ProtoMessage | null {
  if (!frameWindow || event.source !== frameWindow) return null;
  const d = event.data as Record<string, unknown> | null;
  if (!d || typeof d !== 'object') return null;
  switch (d.type) {
    case 'dc-proto-go': return typeof d.go === 'string' && d.go.length <= 300 ? { type: 'dc-proto-go', go: d.go } : null;
    case 'dc-proto-miss': return { type: 'dc-proto-miss' };
    case 'dc-proto-ready': return { type: 'dc-proto-ready' };
    case 'dc-proto-scroll': return typeof d.y === 'number' && Number.isFinite(d.y) && d.y >= 0 && d.y < 20000 ? { type: 'dc-proto-scroll', y: d.y } : null;
    case 'dc-proto-key': return typeof d.key === 'string' && KEYS[d.key] ? { type: 'dc-proto-key', key: KEYS[d.key] } : null;
    case 'dc-proto-point': {
      const x = d.x; const y = d.y;
      return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < 20000 && y < 20000 ? { type: 'dc-proto-point', x, y } : null;
    }
    case 'dc-proto-part': {
      const v = [d.n, d.x, d.y, d.w, d.h];
      if (!v.every((k): k is number => typeof k === 'number' && Number.isFinite(k))) return null;
      const [n, x, y, w, h] = v;
      return w > 0 && h > 0 ? { type: 'dc-proto-part', n, x, y, w, h } : null;
    }
    case 'dc-proto-boxes': {
      if (!Array.isArray(d.boxes) || d.boxes.length > 20) return null;
      const boxes = (d.boxes as unknown[]).flatMap((raw) => {
        const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const v = [b.x, b.y, b.w, b.h];
        if (!v.every((k): k is number => typeof k === 'number' && Number.isFinite(k) && Math.abs(k) < 20000)) return [];
        const [x, y, w, h] = v;
        return w > 0 && h > 0 ? [{ x, y, w, h }] : [];
      });
      return { type: 'dc-proto-boxes', boxes };
    }
    default: return null;
  }
}

/**
 * The frame's half: clicks on `[data-go]` go, other clicks miss, comment mode reports the
 * document point instead (design px, scroll included), ← → Esc C R reach the host even while the
 * frame has focus (never from a field), and its scroll top rides out so the host's pins move with
 * the page. The host answers with `dc-proto-mode` and `dc-proto-flash`, and asks `dc-proto-part`: the
 * box of the part under a document point, which the comment layer outlines; `dc-proto-boxes` asks for
 * the boxes of the parts at some paths (changedParts.ts: element children from the page's top).
 */
export const PROTO_BRIDGE = `(function () {
  var mode = 'nav';
  function post(m) { try { parent.postMessage(m, '*'); } catch (e) {} }
  var sy = -1;
  function scrolled() { var y = Math.max(0, window.scrollY || 0); if (y !== sy) { sy = y; post({ type: 'dc-proto-scroll', y: y }); } }
  window.addEventListener('scroll', scrolled, { passive: true });
  // Every new document starts in nav mode: say so on load, and the host answers with its mode.
  window.addEventListener('load', function () { post({ type: 'dc-proto-ready' }); scrolled(); });
  function flash() {
    var els = document.querySelectorAll('[data-go]');
    for (var i = 0; i < els.length; i++) { els[i].style.outline = '2px solid #7c5cff'; els[i].style.outlineOffset = '2px'; }
    setTimeout(function () { for (var j = 0; j < els.length; j++) { els[j].style.outline = ''; els[j].style.outlineOffset = ''; } }, 700);
  }
  // The control the point is in, else the block it is in; nothing when that is about the whole view.
  function part(x, y) {
    var el = document.elementFromPoint(x - window.scrollX, y - window.scrollY);
    if (!el) return null;
    var svg = el.closest('svg'); if (svg) el = svg;
    var room = window.innerWidth * window.innerHeight;
    var size = function (n) { var b = n.getBoundingClientRect(); return b.width * b.height; };
    var c = el.closest('a, button, label, [role="button"], [data-go]');
    if (c && size(c) < room / 4) el = c;
    while (el.parentElement && getComputedStyle(el).display === 'inline') el = el.parentElement;
    if (el === document.body || el === document.documentElement || size(el) > room * 0.7) return null;
    var r = el.getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height };
  }
  function at(path) {
    var kids = [].filter.call(document.body.children, function (n) { return !/^(STYLE|SCRIPT|LINK|TEMPLATE)$/.test(n.tagName); });
    var el = null;
    for (var i = 0; i < path.length; i++) { el = kids[path[i]]; if (!el) return null; kids = el.children; }
    // A wrapper that draws no box of its own is where its children are.
    var r = el && el.getBoundingClientRect();
    if (el && !(r.width * r.height)) {
      var all = document.createRange(); all.selectNodeContents(el); r = all.getBoundingClientRect();
    }
    return r ? { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height } : null;
  }
  window.addEventListener('message', function (e) {
    if (e.source !== parent) return;
    var d = e.data || {};
    if (d.type === 'dc-proto-mode') { mode = d.mode === 'comment' ? 'comment' : 'nav'; document.documentElement.style.cursor = mode === 'comment' ? 'crosshair' : ''; }
    else if (d.type === 'dc-proto-flash') flash();
    else if (d.type === 'dc-proto-part') { var b = part(Number(d.x) || 0, Number(d.y) || 0); if (b) post({ type: 'dc-proto-part', n: d.n, x: b.x, y: b.y, w: b.w, h: b.h }); }
    else if (d.type === 'dc-proto-boxes' && Array.isArray(d.paths)) { post({ type: 'dc-proto-boxes', boxes: d.paths.slice(0, 20).map(function (p) { return Array.isArray(p) ? at(p) : null; }).filter(Boolean) }); }
    // C4 takvim: the comment layer over the frame takes the wheel and the finger; it scrolls the page through here.
    else if (d.type === 'dc-proto-scrollto') { var y = Number(d.y); if (isFinite(y)) window.scrollTo(0, Math.max(0, y)); }
    else if (d.type === 'dc-proto-scrollby') { var dy = Number(d.dy); if (isFinite(dy)) window.scrollBy(0, Math.max(-4000, Math.min(4000, dy))); }
  });
  document.addEventListener('click', function (e) {
    if (mode === 'comment') {
      e.preventDefault(); e.stopPropagation();
      post({ type: 'dc-proto-point', x: e.clientX + (window.scrollX || 0), y: e.clientY + (window.scrollY || 0) });
      return;
    }
    var t = e.target && e.target.closest ? e.target.closest('[data-go]') : null;
    if (t) { e.preventDefault(); post({ type: 'dc-proto-go', go: t.getAttribute('data-go') || '' }); }
    else post({ type: 'dc-proto-miss' });
  }, true);
  document.addEventListener('keydown', function (e) {
    var a = document.activeElement;
    if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var k = e.key;
    if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Escape' || k === 'c' || k === 'C' || k === 'r' || k === 'R') { e.preventDefault(); post({ type: 'dc-proto-key', key: k }); }
  });
})();`;
