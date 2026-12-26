import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pushFrame, tokensOfSession } from '../lib/window-control.js';
import { validateSuperWebUrl } from '../lib/super/web-url.js';
import { isWebRef, panelKindOf, type PanelCardKind } from '../lib/panel-ref.js';
import { designRefOf } from '../lib/super/board-ref.js';
import { boardCard, shownNote } from '../lib/whiteboards/board-card.js';
import { rememberShown } from '../lib/whiteboards/design-changes.js';
import type { BoardFocus, DesignShown } from '../lib/whiteboards/design-shown.js';
import { ownedLoopbackPorts } from './owned-ports.js';
import type { BrowserMirror } from './browser-mirror.js';
import type { GateAnswer, PageCheckSummary } from './report-gate.js';
import type { BrowserIdentity } from '../lib/browser-profiles.js';
import { captureOf, cdpOf, checkInput, panelHref, panelScale } from './panel-browser.js';
import { inspectOnPage } from './browser-inspect.js';
import { clipboardOnPage } from './browser-clipboard.js';

/**
 * A normal chat's right panel (task normal-sohbet-super-in-sag-panelini-paylasir, plan D2, C1).
 *
 * The Super page's panel shows what its agent presents and its live browser; a normal chat had
 * neither, so a browser result landed in the transcript as a screenshot. This is the chat's own
 * panel-only stage: the presentations its agent made (`dreamcontext present`) and when it last
 * asked for the Browser tab. It is keyed by the chat's pin id (the one its window token names),
 * lives in memory only, and is dropped when the chat's last process goes. It never holds a
 * child, an agenda or a queue: those stay the Super's.
 *
 * What the window shows is the window's: which tab is open, which picture,op is input | navigate | nav | viewport | watch | fluid | closed tabs. The
 * stage is the list it builds them from, pushed down the chat's own socket on every change
 * (`_meta` `chat_panel`) and read back by `state` after a reconnect.
 */

export interface PanelCard {
  /** Project-relative path, checked inside the project. */
  path: string;
  kind: PanelCardKind;
  /** Its label in the presentation (the file's name, or `--titles`). */
  title: string;
  /** A design's screens, or the place a plain board opens at (the Super card's own two fields). */
  design?: { screens: DesignShown[] };
  focus?: BoardFocus;
}

export type PanelLayout = 'spotlight' | 'compare' | 'filmstrip';

export interface PanelPresentation {
  id: string;
  title: string;
  cards: PanelCard[];
  layout?: PanelLayout;
  at: number;
}

export interface ChatStage {
  presentations: PanelPresentation[];
  /** When the agent last asked for the Browser tab (a web ref), 0 = never. */
  browserAt: number;
  /** The address it asked for then. */
  browserUrl?: string;
}

/** At most this many pictures in one presentation (the Super's MAX_OPEN_REFS). */
export const MAX_PANEL_REFS = 12;
/** Presentations a chat keeps; the oldest leaves first (its transcript row stays). */
export const MAX_PANEL_PRESENTATIONS = 30;
const MAX_TITLE = 120;
const MAX_REF = 1024;

interface Entry { projectRoot: string; stage: ChatStage }

const stages = new Map<string, Entry>();

const oneLine = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

export { isWebRef, panelKindOf, type PanelCardKind };

export type FileRef = { ok: true; path: string; kind: PanelCardKind } | { ok: false; error: string };

/**
 * A project file the panel may draw (C2): project-relative, no `..`, `.` or empty steps, no
 * backslash, not a symlink itself, its real path inside the project's real path, an existing
 * file of a kind the reader draws. The bytes still come only through `/agent/file`.
 */
export function checkFileRef(projectRoot: string, raw: string): FileRef {
  let ref = raw.trim();
  if (ref.startsWith('./')) ref = ref.slice(2);
  if (!ref || ref.length > MAX_REF || ref.includes('\0')) return { ok: false, error: 'a file is a project-relative path' };
  if (ref.startsWith('/') || ref.includes('\\') || ref.split('/').some((s) => s === '..' || s === '.' || s === '')) {
    return { ok: false, error: `${ref}: a file is a project-relative path with no ".." steps` };
  }
  const kind = panelKindOf(ref);
  if (!kind) return { ok: false, error: `${ref}: the panel shows images, PDFs, videos, HTML pages, Markdown and boards` };
  const abs = join(projectRoot, ref);
  try {
    if (lstatSync(abs).isSymbolicLink()) return { ok: false, error: `${ref}: a symbolic link is not shown` };
    const realRoot = realpathSync(projectRoot);
    const real = realpathSync(abs);
    if (real !== realRoot && !real.startsWith(realRoot + sep)) return { ok: false, error: `${ref}: outside this project` };
    if (!statSync(real).isFile()) return { ok: false, error: `${ref}: not a file` };
  } catch {
    return { ok: false, error: `${ref}: no such file in this project` };
  }
  return { ok: true, path: ref, kind };
}

/** The label a file gets in its presentation: its name without the extension. */
export function labelOf(path: string): string {
  const name = basename(path).replace(/\.excalidraw\.md$/i, '').replace(/\.[a-z0-9]+$/i, '');
  return name || basename(path);
}

/** A presentation's name: its title, the one card's label, or the shared part of its labels. */
export function presentationTitle(cards: readonly PanelCard[], title?: string): string {
  if (title) return title;
  if (cards.length === 1) return basename(cards[0].path);
  return `${cards.length} files`;
}

function entryOf(pinId: string, projectRoot: string): Entry {
  let e = stages.get(pinId);
  if (!e || e.projectRoot !== projectRoot) {
    e = { projectRoot, stage: { presentations: [], browserAt: 0 } };
    stages.set(pinId, e);
  }
  return e;
}

/** The chat's stage as the window reads it (an empty one when it has none). */
export function chatStage(pinId: string): ChatStage {
  const e = stages.get(pinId);
  return e ? { ...e.stage, presentations: [...e.stage.presentations] } : { presentations: [], browserAt: 0 };
}

/** The project a chat's stage belongs to, or null when it has none. */
export function chatStageRoot(pinId: string): string | null {
  return stages.get(pinId)?.projectRoot ?? null;
}

/** Push the stage down every live socket of the chat (C5). True when one took it. */
export function pushChatStage(pinId: string): boolean {
  const frame = { subtype: 'chat_panel', stage: chatStage(pinId) };
  let sent = false;
  for (const token of tokensOfSession(pinId)) if (pushFrame(token, frame)) sent = true;
  return sent;
}

export interface PresentArgs {
  refs: unknown;
  title?: unknown;
  titles?: unknown;
  layout?: unknown;
  /** A place on one plain whiteboard (`--at`). */
  at?: unknown;
}

export type PresentResult =
  | { ok: true; presented?: { id: string; title: string; count: number; kinds: PanelCardKind[]; paths: string[] }; browser?: { url: string }; check?: PageCheckSummary; note?: string; window: 'sent' | 'none' }
  | { ok: false; refusal: Extract<GateAnswer, { ok: false }>['body'] }
  | { ok: false; status: number; error: string; message: string; todo?: string };

const LAYOUTS: readonly PanelLayout[] = ['spotlight', 'compare', 'filmstrip'];

/**
 * `dreamcontext present <refs…>` for a normal chat: files become ONE presentation tab (several
 * pictures in one call are one tab, the Super's rule); a web address goes to this chat's Browser
 * tab, never a card (C3). All or nothing: one bad ref refuses the call.
 */
export async function presentToChat(pinId: string, projectRoot: string, args: PresentArgs, deps: { navigate?: (url: string) => Promise<boolean>; look?: (pages: string[]) => Promise<GateAnswer>; contextRoot?: string } = {}): Promise<PresentResult> {
  const raw = Array.isArray(args.refs) ? args.refs : [];
  if (!raw.length || raw.length > MAX_PANEL_REFS || raw.some((r) => typeof r !== 'string' || !r.trim())) {
    return { ok: false, status: 400, error: 'invalid_args', message: `name 1 to ${MAX_PANEL_REFS} files or one web address` };
  }
  const refs = (raw as string[]).map((r) => r.trim());
  const web = refs.filter(isWebRef);
  if (web.length > 1 || (web.length && refs.length > 1)) {
    return { ok: false, status: 400, error: 'invalid_args', message: 'a web address is presented on its own (one per call); files go together' };
  }
  if (web.length) {
    const href = panelHref(web[0], ownedLoopbackPorts());
    const checked = href.ok ? validateSuperWebUrl(href.href, ownedLoopbackPorts()) : null;
    if (!href.ok || !checked?.ok) {
      return { ok: false, status: 400, error: 'invalid_ref', message: `${web[0]}: an https page or a dev server on localhost (never this app's own ports)` };
    }
    const url = href.href;
    const went = deps.navigate ? await deps.navigate(url) : false;
    if (!went) {
      return {
        ok: false, status: 409, error: 'no_browser',
        message: 'this chat\'s browser is not running yet',
        todo: `open the page with your playwright browser_navigate tool (${url}): the owner's Browser tab on the right shows it live`,
      };
    }
    const e = entryOf(pinId, projectRoot);
    e.stage.browserAt = Date.now();
    e.stage.browserUrl = url;
    const sent = pushChatStage(pinId);
    return { ok: true, browser: { url }, window: sent ? 'sent' : 'none' };
  }
  const cards: PanelCard[] = [];
  const rawTitles = Array.isArray(args.titles) ? args.titles : [];
  if (rawTitles.length > refs.length || rawTitles.some((t) => typeof t !== 'string')) {
    return { ok: false, status: 400, error: 'invalid_args', message: 'titles: at most one label per file, in the files\' order' };
  }
  const contextRoot = deps.contextRoot ?? join(projectRoot, '_dream_context');
  const boardFile = (slug: string) => `${basename(contextRoot)}/whiteboards/${slug}/${slug}.excalidraw.md`;
  // A whiteboard by its slug, its file or `<design>/<screen>`: one card per board, its named screens beside it.
  const screens = new Map<string, string[]>();
  const slugs = new Map<string, string>();
  /** The label an agent gave a card: the first one among the refs that are this card. */
  const labels = new Map<string, string>();
  for (const [i, raw] of refs.entries()) {
    const board = dirname(contextRoot) === projectRoot ? designRefOf(raw, basename(contextRoot)) : null;
    const isBoard = !!board && checkFileRef(projectRoot, boardFile(board.slug)).ok;
    const r = isBoard ? boardFile(board.slug) : raw;
    if (isBoard) {
      slugs.set(r, board.slug);
      if (board.key) screens.set(r, [...(screens.get(r) ?? []), board.key]);
    }
    const f = checkFileRef(projectRoot, r);
    if (!f.ok) return { ok: false, status: 400, error: 'invalid_ref', message: f.error };
    const t = oneLine(String(rawTitles[i] ?? '')).slice(0, MAX_TITLE);
    if (t && !labels.has(f.path)) labels.set(f.path, t);
    const twin = cards.find((c) => c.path === f.path);
    if (twin) { twin.title = labels.get(f.path) ?? twin.title; continue; }
    cards.push({ path: f.path, kind: f.kind, title: t || labelOf(f.path) });
  }
  const at = typeof args.at === 'string' && args.at.trim() ? args.at.trim() : undefined;
  if (args.at !== undefined && (!at || cards.length !== 1 || !slugs.has(cards[0].path))) return { ok: false, status: 400, error: 'invalid_args', message: '--at names a place on ONE plain whiteboard: an element id, a tag or a section title' };
  const notes: string[] = [];
  const shownSets: Array<[string, DesignShown[]]> = [];
  let boardTitle: string | undefined;
  for (const c of cards) {
    const slug = slugs.get(c.path);
    if (!slug) continue;
    const b = await boardCard(contextRoot, slug, { keys: screens.get(c.path), at });
    if (!b.ok) return { ok: false, status: 404, error: at ? 'unknown_place' : 'unknown_screen', message: b.message };
    if (b.focus) c.focus = b.focus;
    if (!b.design) continue;
    c.design = b.design;
    shownSets.push([slug, b.design.screens]);
    notes.push(shownNote(slug, b.design.screens, b.source));
    // Its own name, not its slug, unless the agent gave one.
    if (b.title && !labels.has(c.path)) { c.title = b.title.slice(0, MAX_TITLE); if (cards.length === 1) boardTitle = c.title; }
  }
  const layout = typeof args.layout === 'string' && (LAYOUTS as readonly string[]).includes(args.layout) ? args.layout as PanelLayout : undefined;
  if (args.layout !== undefined && !layout) return { ok: false, status: 400, error: 'invalid_args', message: `layout is one of ${LAYOUTS.join(' | ')}` };
  const title = typeof args.title === 'string' && oneLine(args.title) ? oneLine(args.title).slice(0, MAX_TITLE) : undefined;
  // An agent's page is looked at before the owner sees it (report-gate.ts), the whole set at once.
  const pages = cards.filter((c) => c.kind === 'html').map((c) => c.path);
  const gate = pages.length && deps.look ? await deps.look(pages) : null;
  if (gate && !gate.ok) return { ok: false, refusal: gate.body };
  const e = entryOf(pinId, projectRoot);
  const p: PanelPresentation = { id: `p-${randomBytes(5).toString('hex')}`, title: presentationTitle(cards, title ?? boardTitle), cards, ...(layout ? { layout } : {}), at: Date.now() };
  // The same set presented again replaces its older self (one tab per presentation).
  const key = (x: PanelPresentation) => x.cards.map((c) => c.path).sort().join('\n');
  e.stage.presentations = [...e.stage.presentations.filter((x) => key(x) !== key(p)), p].slice(-MAX_PANEL_PRESENTATIONS);
  for (const [slug, set] of shownSets) rememberShown(contextRoot, slug, set);
  const sent = pushChatStage(pinId);
  return { ok: true, ...(notes.length ? { note: notes.join('. ') } : {}), presented: { id: p.id, title: p.title, count: cards.length, kinds: cards.map((c) => c.kind), paths: cards.map((c) => c.path) }, ...(gate?.check ? { check: gate.check } : {}), window: sent ? 'sent' : 'none' };
}

/** `dreamcontext present close [id|all]`: the agent takes a presentation (or all) off its panel. */
export function closeInChat(pinId: string, which: string): { ok: true; closed: number } {
  const e = stages.get(pinId);
  if (!e) return { ok: true, closed: 0 };
  const before = e.stage.presentations.length;
  e.stage.presentations = which === 'all' ? [] : e.stage.presentations.filter((p) => p.id !== which);
  const closed = before - e.stage.presentations.length;
  if (closed) pushChatStage(pinId);
  return { ok: true, closed };
}

/** The chat's last process went: its stage goes with it (D7). */
export function dropChatStage(pinId: string): void {
  stages.delete(pinId);
}

// ─── The chat's own browser, as the panel drives it (C4) ─────────────────────

interface BrowserEntry {
  mirror: BrowserMirror;
  busy: () => boolean;
  closeWanted: boolean;
  /** The Browser tab's body in CSS pixels and the window's pixel ratio (panel-browser.ts D10). */
  viewport: { width: number; height: number; scale: number } | null;
  /** The page the viewport was last put on: a page shown since gets it too. */
  sizedTab: string | null;
  /** Input batches reach Chrome in the order they came (a click, then the keys typed). */
  chain: Promise<unknown>;
  fastTimer: ReturnType<typeof setTimeout> | null;
  /** Whose browser this is and where its profile lives (plan chrome-cookie-aktar C3); absent = not importable. */
  who?: ChatBrowserWho;
}

/**
 * The session's browser identity, its override mode and its kept profile folder. Only a
 * `profile`-mode browser with a profile folder takes imported logins: an isolated or temp one
 * (its profile was busy, or the identity is off) would lose them, so the import says so.
 */
export interface ChatBrowserWho {
  identity: BrowserIdentity;
  mode: 'profile' | 'shared';
  profile: string | null;
}

const browsers = new Map<string, BrowserEntry>();

/** A chat process with a mirrored browser registers it; the returned function unregisters. */
export function registerChatBrowser(pinId: string, mirror: BrowserMirror, busy: () => boolean, who?: ChatBrowserWho): () => void {
  const entry: BrowserEntry = { mirror, busy, closeWanted: false, viewport: null, sizedTab: null, chain: Promise.resolve(), fastTimer: null, ...(who ? { who } : {}) };
  browsers.set(pinId, entry);
  return () => { if (browsers.get(pinId) === entry) browsers.delete(pinId); };
}

/**
 * The page drawn at the window's pixel ratio and captured at the pane's size in DEVICE pixels,
 * as the Super's panel does (panel-browser.ts sizeShown): before, Playwright's page was drawn
 * at 1x and a Retina pane stretched every picture to twice its size (owner, 30 Nov: the chat's
 * Browser tab still soft after the panel's was fixed). Chrome itself starts on a 2x surface
 * (browser-override.ts mergedConfig); without it the screencast stays 1x whatever is emulated.
 */
async function sizeChatPage(b: BrowserEntry): Promise<void> {
  if (!b.viewport) return;
  const { width, height, scale } = b.viewport;
  b.sizedTab = b.mirror.shownTab();
  await b.mirror.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  b.mirror.setCapture(captureOf(b.viewport));
}

/**
 * The chat browser's tabs changed (its mirror's onTabs): a page shown since the last viewport
 * (a tab the agent opened or moved to) gets the same size and ratio, or it would be Playwright's
 * 1280x720 at 1x again.
 */
export function noteChatBrowserTabs(pinId: string, mirror: BrowserMirror | null): void {
  const b = browsers.get(pinId);
  if (!b || b.mirror !== mirror || !b.viewport) return;
  const shown = mirror.shownTab();
  if (!shown || shown === b.sizedTab) return;
  void sizeChatPage(b);
}

/**
 * The agent's turn ended: a close the owner asked for mid-call goes through now (D7). Only the
 * process that registered this browser closes it (a displaced older process of the same pin
 * never does), and only once that process is idle; an owner op since the ✕ cancelled it.
 */
export function noteChatTurnEnd(pinId: string, mirror: BrowserMirror | null): void {
  const b = browsers.get(pinId);
  if (!b || b.mirror !== mirror || !b.closeWanted || b.busy()) return;
  b.closeWanted = false;
  void b.mirror.command('Browser.close');
}

const ATTACH_WAIT_MS = 1500;

/**
 * The chat's mirror attaches on the agent's first browser call; the owner's Browser tab or a web
 * `present` may come first. Attach now to the chat's own Chrome when it runs (its marker is
 * checked by the mirror); false when there is no page to drive, so the caller says so.
 */
async function pageReady(m: BrowserMirror): Promise<boolean> {
  if (m.shownPage()) return true;
  // The whole try (attach + its first page) fits one budget: the mirror's attach polls the port
  // for its long window, which is right for the agent's own tool call but never for a request he
  // or `present` is waiting on. The attach keeps going in the background and catches Chrome when
  // the agent starts it.
  const until = Date.now() + ATTACH_WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attached = await Promise.race([
    m.attachNow(),
    new Promise<boolean>((r) => { timer = setTimeout(() => r(false), ATTACH_WAIT_MS); timer.unref?.(); }),
  ]);
  clearTimeout(timer);
  if (!attached) return false;
  while (!m.shownPage() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  return !!m.shownPage();
}

/**
 * The chat's browser as the import target (plan chrome-cookie-aktar C3): its mirror and `who`,
 * live the way the Browser tab decides it (`pageReady`). `not_live`: no registered browser, or
 * its Chrome idle-closed; `temp_browser`: not on the identity's kept profile.
 */
export async function chatBrowserTarget(pinId: string, wantLive = true): Promise<{ ok: true; mirror: BrowserMirror; who: ChatBrowserWho } | { ok: false; reason: 'not_live' | 'temp_browser' }> {
  const b = browsers.get(pinId);
  if (!b) return { ok: false, reason: 'not_live' };
  if (wantLive && !(await pageReady(b.mirror))) return { ok: false, reason: 'not_live' };
  if (!b.who || b.who.mode !== 'profile' || !b.who.profile) return { ok: false, reason: 'temp_browser' };
  return { ok: true, mirror: b.mirror, who: b.who };
}

/** The registered entry's `who`, without attaching (the sheet's header and the button's state). */
export function chatBrowserWho(pinId: string): { registered: boolean; who: ChatBrowserWho | null } {
  const b = browsers.get(pinId);
  return { registered: !!b, who: b?.who ?? null };
}

/** Navigate the chat's browser to `url`; false when it has no running browser. */
export async function navigateChatBrowser(pinId: string, url: string): Promise<boolean> {
  const b = browsers.get(pinId);
  if (!b || !(await pageReady(b.mirror))) return false;
  b.closeWanted = false;
  return (await b.mirror.command('Page.navigate', { url })) !== null;
}

/**
 * One owner operation on the chat's browser (the panel's Browser tab): input, an address, back /
 * forward / reload, the viewport, or close. The CDP methods stay the mirror's allowlist.
 */
export async function chatBrowserOp(pinId: string, b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const entry = browsers.get(pinId);
  const op = typeof b.op === 'string' ? b.op : '';
  if (!entry) return op === 'close' ? { status: 200, body: { ok: true, state: 'closed' } } : { status: 409, body: { ok: false, error: 'no_browser', message: 'this chat has no browser running' } };
  const m = entry.mirror;
  // Anything he does on the browser after a deferred ✕ means he still wants it.
  if (op !== 'close' && op !== 'watch' && op !== 'fluid') {
    entry.closeWanted = false;
    if (!(await pageReady(m))) return { status: 409, body: { ok: false, error: 'no_browser', state: 'none', message: 'this chat has no browser running' } };
  }
  switch (op) {
    case 'input': {
      const c = checkInput(b.events);
      if (!c.ok) return { status: 400, body: { ok: false, error: 'invalid_input', field: c.field } };
      const run = async () => { for (const e of c.events) { const x = cdpOf(e, entry.viewport); await m.command(x.method, x.params); } };
      entry.chain = entry.chain.then(run, run);
      await entry.chain;
      // Faster frames while he drives, back to the normal pace 3 s after his last input.
      m.setFast(true);
      if (entry.fastTimer) clearTimeout(entry.fastTimer);
      entry.fastTimer = setTimeout(() => { entry.fastTimer = null; m.setFast(false); }, 3000);
      entry.fastTimer.unref?.();
      return { status: 200, body: { ok: true, state: 'live' } };
    }
    case 'navigate': {
      // The Browser tab's address row sends `url` (PanelBrowser); `to` is accepted too.
      const h = panelHref(b.url ?? b.to, ownedLoopbackPorts());
      if (!h.ok) return { status: 400, body: { ok: false, error: 'invalid_url', reason: h.reason } };
      const ok = (await m.command('Page.navigate', { url: h.href })) !== null;
      return { status: ok ? 200 : 409, body: ok ? { ok: true } : { ok: false, error: 'no_page' } };
    }
    case 'nav': {
      const to = b.to;
      if (to === 'reload') { await m.command('Page.reload', {}); return { status: 200, body: { ok: true } }; }
      if (to !== 'back' && to !== 'forward') return { status: 400, body: { ok: false, error: 'invalid_args' } };
      const h = await m.command('Page.getNavigationHistory', {}) as { currentIndex?: number; entries?: Array<{ id: number }> } | null;
      const at = (h?.currentIndex ?? 0) + (to === 'back' ? -1 : 1);
      const target = h?.entries?.[at];
      if (target) await m.command('Page.navigateToHistoryEntry', { entryId: target.id });
      return { status: 200, body: { ok: true } };
    }
    // Inspect: the owner picks an element on the page to talk about (browser-inspect.ts).
    case 'inspect':
      return inspectOnPage(m.command, b);
    // ⌘C/⌘X: the selection goes to his Mac clipboard through the window (browser-clipboard.ts);
    // a cut's delete runs in the input chain, after the keys he already typed.
    case 'copy':
    case 'cut':
      return clipboardOnPage(m.command, async (events) => {
        const run = async () => { for (const e of events) { const x = cdpOf(e, entry.viewport); await m.command(x.method, x.params); } };
        entry.chain = entry.chain.then(run, run);
        await entry.chain;
        return true;
      }, b);
    // The Super panel's frame pace and smooth mode: a chat's mirror keeps its own pace.
    case 'watch':
    case 'fluid':
      return { status: 200, body: { ok: true } };
    case 'viewport': {
      const w = Number(b.width);
      const h = Number(b.height);
      if (!Number.isInteger(w) || !Number.isInteger(h) || w < 200 || h < 200 || w > 4000 || h > 4000) return { status: 400, body: { ok: false, error: 'invalid_args' } };
      entry.viewport = { width: w, height: h, scale: panelScale(b.scale) };
      await sizeChatPage(entry);
      return { status: 200, body: { ok: true } };
    }
    case 'close': {
      // Never mid-call: the agent's step would fail under it. It closes at the turn's end.
      if (entry.busy()) { entry.closeWanted = true; return { status: 200, body: { ok: true, closing: 'after_agent' } }; }
      await m.command('Browser.close');
      return { status: 200, body: { ok: true, state: 'closed' } };
    }
    default:
      return { status: 400, body: { ok: false, error: 'invalid_args', message: 'op is input | navigate | nav | viewport | inspect | close' } };
  }
}

/** Tests only. */
export function resetChatPanelsForTests(): void {
  stages.clear();
  browsers.clear();
}
