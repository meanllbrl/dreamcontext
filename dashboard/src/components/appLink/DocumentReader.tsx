import { useInAppChat } from '../sleepy/chat/appChatContext';
import { ModelHtmlOff } from '../sleepy/chat/ModelHtmlOff';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { isMacPhoneSurface } from '../../lib/phoneSurface';
import { useQueryClient } from '@tanstack/react-query';
import { agentFileUrl, graphContentUrl } from '../../api/client';
import { useApi, useVaultId } from '../../context/VaultContext';
import { useI18n } from '../../context/I18nContext';
import { useTheme } from '../../context/ThemeContext';
import { revealPath } from '../../lib/reveal';
import { isValidAppLinkPath } from '../../lib/appLink';
import { agentFileKind } from '../../lib/agentFileKind';
import { resolveWikilinkTarget, type WikilinkCandidate } from '../../lib/wikilinks';
import { buildSandboxSrcdoc, SANDBOX_ALLOW, SCROLL_KEEP_BRIDGE, THEME_BRIDGE, themeMessage } from '../../lib/sandboxHtml';
import { pollMs } from '../../lib/windowActivity';
import { SELECTION_BRIDGE } from '../../lib/textSelection';
import { useFrameSelection } from '../sleepy/chat/SelectionBar';
import { pageDefaultCss } from '../../lib/pageDefaultCss';
import { OWN_CANVAS_CSS, pageOwnsPalette, pageTokens } from '../../lib/pageCanvas';
import { desktopScale, htmlFrameGeometry } from '../../lib/webDevice';
import { FIT_WIDE_BRIDGE } from '../../lib/fitWide';
import { PAGE_FIT_BRIDGE, readPageFit } from '../../lib/pageFit';
import {
  findLocalAssets, inlineLocalAssets, LINK_GUARD, MAX_ASSET_BYTES, MAX_TOTAL_BYTES,
} from '../../lib/htmlLocalAssets';
import { MarkdownPreview } from '../core/MarkdownPreview';
import {
  CHAT_HTML_KIT_CSS, CHAT_HTML_SANDBOX, HEIGHT_BRIDGE, HEIGHT_REQUEST_KEY, MAX_HTML_HEIGHT,
  KIT_BEHAVIOUR, readHeightMessage, resolveChatKitTokens,
} from '../sleepy/chat/chatHtmlKit';
import { inlineMediaKind, joinChildPath, useInlineMedia } from '../sleepy/chat/chatEntities';
import { FileActions } from '../sleepy/chat/FileActions';
import { FileUnavailable } from '../sleepy/chat/FileUnavailable';
import { InlineAudioPortals } from '../sleepy/chat/AgentAudio';
import { MediaEmbed } from '../sleepy/chat/MediaEmbed';
import { PdfViewer } from '../sleepy/chat/PdfViewer';
import { BoardEmbed, BoardFullscreen, type BoardShown } from '../sleepy/chat/BoardEmbed';
import { BoardFaceView, type DesignCardProps } from '../../pages/design/DesignCard';
import { whiteboardSlugOf } from '../../lib/boardFit';
import { CloseIcon } from '../whiteboard/PanelIcons';
import { fileNameOf, resolveDocumentRef, stripFrontmatter } from './viewerPaths';
import { ZOOM_BRIDGE } from '../layout/frameZoomBridge';
import { IMAGE_BRIDGE, mayOpenFromFrame, readImageMessage, releaseFrameFocus, type ImageMessage } from '../layout/frameImageBridge';
import { ImageViewer } from '../layout/ImageViewer';
import '../sleepy/chat/cards.css';
import '../sleepy/chat/overlays.css';
import './ViewerWindow.css';
import './DocumentReader.css';

/**
 * ONE FILE, READ — the type routing the viewer window has always done, lifted out so a page
 * popup and a wiki pane read a file exactly the way the window does (component reuse, not a
 * second reader): markdown formatted with its pictures, a PDF in the engine's viewer, a board
 * drawn, a picture or clip shown, a folder listed, plain text as text, and a web page in the
 * chat's strict sandbox.
 *
 * The reader holds NO history. Every link it follows — a document-relative link, a folder
 * entry, a resolved `[[wikilink]]` — is handed to `onOpen`, and the host decides what that
 * means (the window pushes it on its back stack and zooms pictures; a popup keeps its own
 * back/forward). See {@link readerLinkAction} for the triage a host applies to it.
 *
 * TWO MODES. Full-window (`embedded` false, the viewer window): a board and a PDF take the
 * whole window and close through `onClose`, as they always have; the host checks
 * {@link readerTakesWholeWindow} to leave its own chrome off for them. Embedded: everything
 * renders inline in the container — a PDF through PdfViewer's embedded mode, a board as its
 * inline embed that can still go fullscreen.
 *
 * Standalone: it needs no host chrome, so the board's side panel and the wiki card's in-card
 * reader both mount it as is (`embedded vaultReads hostFileActions variant="page"`).
 */

export interface DocumentReaderProps {
  /** The file, project-relative (what `/agent/file` and the reveal routes take). */
  path: string;
  /** A link inside the document was followed: a project-relative path, a picture, or a URL. */
  onOpen: (path: string) => void;
  /** Full-window kinds (board, PDF) close through this when not embedded. */
  onClose?: () => void;
  /** Render inline in a popup or pane instead of taking the window for a board or PDF. */
  embedded?: boolean;
  /**
   * A `[[wikilink]]` was clicked. Given, the host handles it entirely; absent, the reader
   * resolves it against the knowledge list and opens it through `onOpen`, or says it is not
   * found.
   */
  onWikilink?: (target: string) => void;
  /**
   * Read files under `_dream_context/` through the vault-scoped `/graph/content` route instead
   * of `/agent/file`. That route is not gated on the desktop app, so a browser dashboard can
   * still read a knowledge page or a task; files outside the vault keep `/agent/file`.
   */
  vaultReads?: boolean;
  /** The host's own chrome already carries the file's open / reveal buttons: the reader
   *  leaves its own (under a web page) off. */
  hostFileActions?: boolean;
  /**
   * Also read an ABSOLUTE path (`/…`, never with a `..` step): the board's web block names a
   * file anywhere on this computer. `/agent/file` still decides: outside the project it serves
   * nothing until the owner has allowed that exact file (the host asks first).
   */
  allowAbsolute?: boolean;
  /**
   * `page`: read as a PAGE, not an editor card — no frame or card background around the text,
   * body text at reading size, the line capped near 70 characters and centred, generous
   * margins (DocumentReader.css, `.doc-reader--page`). The board's side panel and the wiki
   * card use it; the viewer window does not pass it and keeps its look.
   */
  variant?: 'default' | 'page';
  /**
   * A web page posts its wheel and its pinch to the parent (the zoom bridge, `frameZoomBridge`):
   * a host that zooms the page in place (the Super stage's ZoomPane) still hears them while the
   * pointer is inside the page. Off by default: no other host listens.
   */
  zoomBridge?: boolean;
  /**
   * A web page FILLS the reader's box (the web card): the frame is the box's height and the page
   * scrolls inside itself, like a server page's frame. Off: the frame takes the page's reported
   * height, so a document reads in the column with the note right under its last line.
   */
  fill?: boolean;
  /** With `fill`: the page is laid out at the desktop width and scaled into its box (Super's
   *  presentation layouts), as a server page's frame is. */
  desktop?: boolean;
  /** A web page reports its own width (lib/pageFit.ts): the host's card takes it. */
  onPageFit?: (width: number) => void;
  /** A picture drawn small (a stage tile, a filmstrip slot, a floating card): the longest side in
   *  image pixels it needs, so the server sends a downscaled copy (`agentFileUrl`'s `thumb`).
   *  A host that zooms or goes full screen leaves it out and gets the original. */
  thumb?: number;
  /** A board shown by an agent's card: the screens of a design, or the place on a plain board. */
  shown?: BoardShown;
  /** The phone's full-screen viewer holds a design's Comment button and names its screen. */
  phone?: DesignCardProps['phone'];
}

const CONTEXT_PREFIX = '_dream_context/';

/** The vault-relative path `/graph/content` takes, when `vaultReads` applies to this file. */
function vaultPath(path: string, vaultReads: boolean): string | null {
  return vaultReads && path.startsWith(CONTEXT_PREFIX) && path.length > CONTEXT_PREFIX.length
    ? path.slice(CONTEXT_PREFIX.length)
    : null;
}

/** Board and PDF draw over the whole window in full-window mode, with their own chrome. */
export function readerTakesWholeWindow(path: string): boolean {
  const kind = agentFileKind(path);
  return kind === 'board' || kind === 'pdf';
}

/**
 * How a host should treat a path the reader handed to `onOpen`: a URL (`dreamcontext://`,
 * `https:`) is not a file and is the host's to route or ignore; a picture is zoomed over the
 * document; anything else is a document to read next.
 */
export function readerLinkAction(next: string): 'url' | 'image' | 'document' {
  if (/^[a-z][a-z0-9+.-]*:/i.test(next)) return 'url';
  if (inlineMediaKind(next) === 'image') return 'image';
  return 'document';
}

/** Copy this lane may not add to the shared dictionary yet: the key when it exists, else English. */
function useText(): (key: string, fallback: string) => string {
  const { t } = useI18n();
  return useCallback((key: string, fallback: string) => {
    const v = t(key);
    return v === key ? fallback : v;
  }, [t]);
}

export function DocumentReader({
  path, onOpen, onClose, embedded = false, onWikilink, vaultReads = false, hostFileActions = false,
  variant = 'default', allowAbsolute = false, zoomBridge = false, fill = false, desktop = false, onPageFit, thumb, shown, phone,
}: DocumentReaderProps) {
  const api = useApi();
  const { vault } = useVaultId();
  const queryClient = useQueryClient();
  const tx = useText();
  const [notice, setNotice] = useState<string | null>(null);
  const [boardFull, setBoardFull] = useState(false);
  const close = onClose ?? (() => {});

  // A notice is about the document it was raised on.
  useEffect(() => { setNotice(null); setBoardFull(false); }, [path]);

  const resolveWikilink = useCallback((target: string) => {
    setNotice(null);
    void queryClient.fetchQuery({
      // The Knowledge page's own query (hooks/useKnowledge.ts), so its cache answers.
      queryKey: ['knowledge'],
      queryFn: () => api.get<{ entries: WikilinkCandidate[] }>('/knowledge'),
    })
      .then((data) => data.entries, () => [] as WikilinkCandidate[])
      .then((entries) => {
        const resolved = resolveWikilinkTarget(target, entries);
        if (resolved) onOpen(resolved);
        else setNotice(`${tx('reader.wikilinkNotFound', 'Not found:')} ${target}`);
      });
  }, [api, queryClient, onOpen, tx]);

  const absoluteOk = allowAbsolute && path.startsWith('/') && !path.split('/').includes('..');
  if (!absoluteOk && !isValidAppLinkPath(path)) {
    return <p className="viewer-status viewer-status--error">{tx('viewer.invalid', 'This file can’t be opened here.')}</p>;
  }

  const name = fileNameOf(path);
  const kind = agentFileKind(path);
  const page = variant === 'page' ? ' doc-reader--page' : '';

  if (kind === 'board') {
    if (!embedded) return <BoardFullscreen path={path} {...shown} onClose={close} />;
    return (
      <div className={`doc-reader doc-reader--board${page}`}>
        <BoardFaceView slug={whiteboardSlugOf(path)} design={shown?.design} phone={phone}
          canvas={() => <BoardEmbed path={path} focus={shown?.focus} onOpenBoard={() => setBoardFull(true)} />} />
        {boardFull && <BoardFullscreen path={path} {...shown} onClose={() => setBoardFull(false)} />}
      </div>
    );
  }
  if (kind === 'pdf') {
    const inVault = vaultPath(path, vaultReads);
    const src = inVault ? graphContentUrl(vault, inVault, { raw: true }) : undefined;
    if (!embedded) return <PdfViewer path={path} label={name} src={src} onClose={close} />;
    return (
      <div className={`doc-reader doc-reader--pdf${page}`}>
        <PdfViewer path={path} label={name} src={src} embedded />
      </div>
    );
  }

  const media = path.toLowerCase().endsWith('.svg') ? 'image' : inlineMediaKind(path);
  return (
    <div className={`${embedded ? 'doc-reader doc-reader--embedded' : 'doc-reader'}${page}`}>
      {notice && (
        <p className="doc-reader-notice" role="status">
          <span>{notice}</span>
          <button type="button" className="doc-reader-notice-dismiss" onClick={() => setNotice(null)} aria-label={tx('reader.dismiss', 'Dismiss')} title={tx('reader.dismiss', 'Dismiss')}>
            {/* The window keeps its glyph; the page variant uses the panel's line icon. */}
            {page ? <CloseIcon size={14} /> : '✕'}
          </button>
        </p>
      )}
      {media ? <ViewerMedia key={path} path={path} kind={media} vaultReads={vaultReads} thumb={media === 'image' ? thumb : undefined} />
        : kind === 'html' ? (
          <HtmlPage key={path} path={path} embedded={embedded} vaultReads={vaultReads} fileActions={embedded && !hostFileActions} zoomBridge={zoomBridge} fill={fill} desktop={desktop} onPageFit={onPageFit} />
        ) : (
          <ViewerDocument key={path} path={path} onOpen={onOpen} onWikilink={onWikilink ?? resolveWikilink} vaultReads={vaultReads} />
        )}
    </div>
  );
}

/** A picture, clip or recording opened on its own. */
function ViewerMedia({ path, kind, vaultReads, thumb }: { path: string; kind: 'image' | 'video' | 'audio'; vaultReads: boolean; thumb?: number }) {
  const { vault } = useVaultId();
  const [failed, setFailed] = useState(false);
  // Consent changes what the server answers, so a granted file is requested again.
  const [reload, setReload] = useState(0);
  // The vault route serves raster pictures and clips, never an SVG (see graph.ts), so an SVG
  // keeps the file route.
  const inVault = path.toLowerCase().endsWith('.svg') ? null : vaultPath(path, vaultReads);
  const base = inVault ? graphContentUrl(vault, inVault, { raw: true }) : agentFileUrl(vault, path, { raw: true, thumb });
  const src = reload ? `${base}&reload=${reload}` : base;
  if (failed) {
    return <FileUnavailable src={src} kind={kind} onGranted={() => { setFailed(false); setReload((n) => n + 1); }} />;
  }
  if (kind === 'image') return <img className="viewer-media" src={src} alt={fileNameOf(path)} onError={() => setFailed(true)} />;
  return <MediaEmbed kind={kind} className="viewer-media" src={src} onError={() => setFailed(true)} />;
}

export interface DirEntry { name: string; kind: 'dir' | 'file'; size: number | null }
export type FileContent =
  | { path: string; type: 'text' | 'markdown'; content: string }
  | { path: string; type: 'dir'; entries: DirEntry[] };

/** What `/graph/content` answers for a vault file: markdown and text as `/agent/file` does,
 *  JSON parsed (or raw when it does not parse). */
type VaultContent =
  | { path: string; type: 'text' | 'markdown'; content: string }
  | { path: string; type: 'json'; data?: unknown; raw?: string };

/** How often an open web card asks whether its file changed (one `stat`, no bytes). */
export const FILE_WATCH_MS = 3000;

/** The file's text (or folder listing) from `/agent/file`, or from the vault route under
 *  `vaultReads`, refetched when the path changes. `watch` (a web card): also when the file changes
 *  on disk, read quietly behind what is shown, and nothing happens unless the text differs.
 *  `tooLarge`: the server refused it as over its
 *  cap (413), which a reader says in its own words rather than as "could not be read". Shared
 *  with the full-screen page viewer (layout/FrameViewer.tsx). */
export function useFileContent(path: string, vaultReads = false, watch = false) {
  const api = useApi();
  // Read through a ref: the provider hands out a new `t` on every render of its own, and a
  // refetch blanks the reader (an HTML page's frame unmounts and loads again).
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const [state, setState] = useState<{ loading: boolean; data: FileContent | null; error: string | null; tooLarge?: boolean }>(
    { loading: true, data: null, error: null },
  );
  useEffect(() => {
    let cancelled = false;
    setState({ loading: true, data: null, error: null });
    const inVault = vaultPath(path, vaultReads);
    const request: Promise<FileContent> = inVault
      ? api.get<VaultContent>(`/graph/content?path=${encodeURIComponent(inVault)}`).then((r): FileContent => (
        r.type === 'json'
          ? { path, type: 'text', content: typeof r.raw === 'string' ? r.raw : JSON.stringify(r.data, null, 2) }
          : { path, type: r.type, content: r.content }
      ))
      : api.get<FileContent>(`/agent/file?path=${encodeURIComponent(path)}`);
    request
      .then((data) => { if (!cancelled) setState({ loading: false, data, error: null }); })
      .catch((err: Error & { status?: number }) => {
        if (!cancelled) setState({ loading: false, data: null, error: err.message || tRef.current('viewer.failed'), tooLarge: err.status === 413 });
      });
    return () => { cancelled = true; };
  }, [api, path, vaultReads]);
  useEffect(() => {
    if (!watch || vaultPath(path, vaultReads)) return undefined;
    const url = `/agent/file?path=${encodeURIComponent(path)}`;
    let stopped = false;
    let timer = 0;
    let stamp: number | undefined;
    const tick = async () => {
      if (!document.hidden) {
        const seen = await api.get<{ mtimeMs?: number }>(`${url}&probe=1`).then((r) => r.mtimeMs, () => undefined);
        if (stopped) return;
        if (seen !== undefined && stamp !== undefined && seen !== stamp) {
          const data = await api.get<FileContent>(url).catch(() => null);
          if (stopped) return;
          if (data) {
            stamp = seen;
            setState((prev) => (prev.data?.type === data.type && 'content' in data && 'content' in prev.data && prev.data.content === data.content
              ? prev : { loading: false, data, error: null }));
          }
        } else if (seen !== undefined) stamp = seen;
      }
      if (!stopped) timer = window.setTimeout(() => { void tick(); }, pollMs(FILE_WATCH_MS));
    };
    void tick();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [api, path, vaultReads, watch]);
  return state;
}

/**
 * A picture's bytes as a `data:` URL, or null when it is not a picture or larger than `cap`.
 * The body is read as a stream and the read is cut the moment it passes the cap (or `signal`
 * aborts), so a page naming a 2 GB export never buffers more than `cap` of it.
 */
async function readAsDataUrl(url: string, cap: number, signal: AbortSignal): Promise<string | null> {
  const res = await fetch(url, { signal });
  if (!res.ok || !res.body) return null;
  const type = res.headers.get('content-type') ?? '';
  const declared = Number(res.headers.get('content-length'));
  if (!type.startsWith('image/') || declared > cap) { void res.body.cancel(); return null; }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) { void reader.cancel(); return null; }
    chunks.push(value);
  }
  const blob = new Blob(chunks as BlobPart[], { type: type.split(';')[0] });
  return new Promise((resolve) => {
    const fr = new FileReader();
    fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : null);
    fr.onerror = () => resolve(null);
    fr.readAsDataURL(blob);
  });
}

/** Run `jobs` with at most `limit` in flight, results in order. */
async function inTurn<T>(jobs: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  const lane = async () => { while (next < jobs.length) { const i = next++; out[i] = await jobs[i](); } };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, lane));
  return out;
}

/**
 * A project web page with its own pictures and stylesheets written in (lib/htmlLocalAssets.ts),
 * ready for the network-less sandbox: `html` stays null until every file the page names has
 * been read or refused. Each file goes through the SAME route a picture opened on its own does
 * (`/graph/content` for a vault file under `vaultReads`, else the project-scoped `/agent/file`),
 * so the project boundary and the one-file consent rules are the server's, unchanged. Shared
 * with the full-screen page viewer (layout/FrameViewer.tsx).
 */
export function useProjectHtml(path: string, vaultReads = false, watch = false) {
  const api = useApi();
  const { vault } = useVaultId();
  const state = useFileContent(path, vaultReads, watch);
  const raw = state.data && state.data.type !== 'dir' && typeof state.data.content === 'string'
    ? state.data.content : null;
  const [html, setHtml] = useState<{ raw: string; html: string } | null>(null);
  // Watching, a picture or stylesheet the page names counts as the page: its change re-reads them.
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!watch || raw === null) return undefined;
    const { images, styles } = findLocalAssets(raw, path);
    const files = [...images.map((p) => ({ p, q: '&raw=1&probe=1' })), ...styles.map((p) => ({ p, q: '&probe=1' }))];
    if (!files.length) return undefined;
    const stamps = new Map<string, number>();
    let stopped = false;
    let timer = 0;
    const tick = async () => {
      if (!document.hidden) {
        const seen = await inTurn(files.map(({ p, q }) => () => api.get<{ mtimeMs?: number }>(`/agent/file?path=${encodeURIComponent(p)}${q}`).then((r) => [p, r.mtimeMs] as const, () => [p, undefined] as const)), 4);
        if (stopped) return;
        let changed = false;
        for (const [p, at] of seen) {
          if (at === undefined) continue;
          if (stamps.has(p) && stamps.get(p) !== at) changed = true;
          stamps.set(p, at);
        }
        if (changed) setRevision((n) => n + 1);
      }
      if (!stopped) timer = window.setTimeout(() => { void tick(); }, pollMs(FILE_WATCH_MS));
    };
    void tick();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [api, raw, path, watch]);
  useEffect(() => {
    if (raw === null) return;
    const abort = new AbortController();
    const { images, styles } = findLocalAssets(raw, path);
    // Bytes still allowed for this page. Reads run a few at a time and each is capped at what
    // is left, so the whole page never holds more than the budget, however many files it names.
    let budget = MAX_TOTAL_BYTES;
    const take = (value: string | null): string | null => {
      if (value === null || value.length > budget) return null;
      budget -= value.length;
      return value;
    };
    const readText = (p: string): Promise<string | null> => {
      const inVault = vaultPath(p, vaultReads);
      const req = inVault
        ? api.get<VaultContent>(`/graph/content?path=${encodeURIComponent(inVault)}`)
        : api.get<FileContent>(`/agent/file?path=${encodeURIComponent(p)}`);
      return req.then((r) => ('content' in r && typeof r.content === 'string' ? r.content : null), () => null);
    };
    const readImage = (p: string): Promise<string | null> => {
      if (abort.signal.aborted || budget <= 0) return Promise.resolve(null);
      // The vault route never hands over an SVG as bytes (see graph.ts); its text is the picture.
      if (p.toLowerCase().endsWith('.svg')) {
        return readText(p).then((svg) => (svg === null ? null : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`));
      }
      const inVault = vaultPath(p, vaultReads);
      const url = inVault ? graphContentUrl(vault, inVault, { raw: true }) : agentFileUrl(vault, p, { raw: true });
      // base64 is 4/3 of the bytes: cap the read so its data URL can still fit what is left.
      return readAsDataUrl(url, Math.min(MAX_ASSET_BYTES, Math.floor((budget * 3) / 4)), abort.signal).catch(() => null);
    };
    type Read = { kind: 'style' | 'image'; p: string; v: string | null };
    void inTurn<Read>([
      ...styles.map((p) => async (): Promise<Read> => ({ kind: 'style', p, v: take(abort.signal.aborted ? null : await readText(p)) })),
      ...images.map((p) => async (): Promise<Read> => ({ kind: 'image', p, v: take(await readImage(p)) })),
    ], 4).then((results) => {
      if (abort.signal.aborted) return;
      const loaded = { images: new Map<string, string>(), styles: new Map<string, string>() };
      for (const r of results) if (r.v !== null) (r.kind === 'image' ? loaded.images : loaded.styles).set(r.p, r.v);
      setHtml({ raw, html: inlineLocalAssets(raw, path, loaded) });
    });
    return () => { abort.abort(); };
  }, [api, vault, raw, path, vaultReads, revision]);
  // Watching, the page on screen stays until the new one is ready: its frame is never blanked.
  const ready = raw !== null && (html?.raw === raw || watch) ? html?.html ?? null : null;
  return { ...state, loading: state.loading || (raw !== null && ready === null), html: ready };
}

/** Marks a reference this window has already resolved against the document's folder. */
const RESOLVED_ATTR = 'data-viewer-resolved';

/**
 * Rewrite every document-relative `img[src]` / `a[href]` to its project-relative path, so the
 * inline-media pass that runs right after (and the file route behind it) reads the file the
 * document meant. Marked once done: resolving a resolved path would apply the folder twice.
 */
function useDocumentRelativeRefs(ref: RefObject<HTMLElement | null>, docPath: string): void {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const rewrite = (el: Element, attr: 'src' | 'href') => {
      el.setAttribute(RESOLVED_ATTR, '1');
      const resolved = resolveDocumentRef(docPath, el.getAttribute(attr) ?? '');
      if (resolved) el.setAttribute(attr, resolved);
    };
    root.querySelectorAll(`img[src]:not([${RESOLVED_ATTR}]):not([data-chat-media])`).forEach((el) => rewrite(el, 'src'));
    root.querySelectorAll(`a[href]:not([${RESOLVED_ATTR}]):not([data-chat-media])`).forEach((el) => rewrite(el, 'href'));
  }); // every render, like the inline-media pass it feeds
}

/** A text document: markdown formatted with its media, plain text as text, a folder listed. */
function ViewerDocument({
  path, onOpen, onWikilink, vaultReads,
}: { path: string; onOpen: (path: string) => void; onWikilink: (target: string) => void; vaultReads: boolean }) {
  const api = useApi();
  const { t } = useI18n();
  const tx = useText();
  const state = useFileContent(path, vaultReads);
  const docRef = useRef<HTMLDivElement | null>(null);

  // Order matters: both are layout effects of THIS component, run in declaration order after
  // MarkdownPreview has written its blocks, so references are resolved before media is built.
  useDocumentRelativeRefs(docRef, path);
  const audioSlots = useInlineMedia(docRef, {
    onOpen,
    onReveal: (p) => revealPath(api, p),
    onGrant: (p) => api.post(isMacPhoneSurface() ? '/agent/phone-grant' : '/agent/grant', { path: p }).then(() => true, () => false),
  });

  const data = state.data;
  return (
    <div ref={docRef} className="viewer-doc">
      <InlineAudioPortals slots={audioSlots} />
      {state.loading && <p className="viewer-status">{t('viewer.loading')}</p>}
      {state.error && (state.tooLarge
        // A text preview is read whole, so it keeps its cap: the way out is the file's own app.
        ? (
          <p className="viewer-status viewer-status--error">
            {tx('reader.textTooLarge', 'This file is too large to preview here.')}{' '}
            <button type="button" className="viewer-inline-action" onClick={() => { void revealPath(api, path, 'auto'); }}>
              {tx('reader.openOnComputer', 'Open on computer')}
            </button>
          </p>
        )
        : <p className="viewer-status viewer-status--error">{t('viewer.failed')} {state.error}</p>)}
      {data?.type === 'markdown' && typeof data.content === 'string' && (
        <MarkdownPreview content={stripFrontmatter(data.content)} onWikilink={onWikilink} />
      )}
      {data?.type === 'text' && typeof data.content === 'string' && <pre className="viewer-text">{data.content}</pre>}
      {data?.type === 'dir' && (
        Array.isArray(data.entries) && data.entries.length > 0 ? (
          <div className="viewer-dir">
            {data.entries.map((e) => (
              <button
                type="button"
                key={e.name}
                className="viewer-dir-entry"
                onClick={() => onOpen(joinChildPath(path, e.name))}
                title={joinChildPath(path, e.name)}
              >
                <span className="viewer-dir-kind">{e.kind === 'dir' ? t('viewer.folder') : t('viewer.file')}</span>
                <span className="viewer-dir-name">{e.name}</span>
              </button>
            ))}
          </div>
        ) : <p className="viewer-status">{t('viewer.emptyFolder')}</p>
      )}
    </div>
  );
}

/** An app chat draws no supplied HTML (`appChatContext.ts`): the notice stands where the frame
 *  would have been. A wrapper, so the frame's own hooks never run in an app chat. */
function HtmlPage(props: Parameters<typeof HtmlPageLive>[0]) {
  return useInAppChat() ? <ModelHtmlOff compact /> : <HtmlPageLive {...props} />;
}

/**
 * A web page (`.html`/`.htm`), drawn in the CHAT's strict sandbox: scripts yes; same-origin,
 * network, navigation, popups and forms no (CSP `default-src 'none'`). Built the way the board's
 * HTML block builds it (whiteboard/htmlWidgetFrame.ts): the shared srcdoc builder with the kit
 * CSS and the height bridge, and WITHOUT the chat's reach bridge — nothing in the page can post
 * a keystroke or a click into the host. The page's own project-local pictures and stylesheets
 * are written INTO the document by the host ({@link useProjectHtml}), so they show while the CSP
 * still blocks every fetch; a link click does nothing (LINK_GUARD), which the line under the
 * frame says. The kit's runtime rides with its CSS (KIT_BEHAVIOUR, as in a chat block): a report
 * page's dc-graph is laid out and drawn and its dc-tabs switch. It touches only the page's own
 * markup; no network, no parent.
 */
function HtmlPageLive({
  path, vaultReads, fileActions, zoomBridge = false, fill = false, desktop = false, onPageFit,
}: { path: string; embedded: boolean; vaultReads: boolean; fileActions: boolean; zoomBridge?: boolean; fill?: boolean; desktop?: boolean; onPageFit?: (width: number) => void }) {
  const state = useProjectHtml(path, vaultReads, fill);
  // Too large to read whole and theme: the page itself, streamed by URL, as a browser opens it.
  if (state.tooLarge) return <StreamedPage path={path} fill={fill} fileActions={fileActions} />;
  return <ThemedPage path={path} state={state} fileActions={fileActions} zoomBridge={zoomBridge} fill={fill} desktop={desktop} onPageFit={onPageFit} />;
}

/**
 * A page over the themed reader's cap (`agentFileTextCap`, 8 MB: a funnel preview with its
 * pictures inline was 14 MB, 2026-12-21), drawn the way a browser opens a local file: its `src` is
 * the file route's `page=1`, which streams it under its own policy (opaque origin, nothing fetched,
 * `STREAMED_PAGE_CSP`), so its size never matters. No kit, theme or bridges: it is shown as its
 * author made it. A second load is the page navigating itself away, as in the themed frame.
 */
export function StreamedPage({ path, fill = false, fileActions = false, className, frameRef }: {
  path: string; fill?: boolean; fileActions?: boolean; className?: string; frameRef?: RefObject<HTMLIFrameElement | null>;
}) {
  const tx = useText();
  const { vault } = useVaultId();
  const loads = useRef(0);
  const [torn, setTorn] = useState(false);
  const src = agentFileUrl(vault, path, { page: true });
  useLayoutEffect(() => { loads.current = 0; setTorn(false); }, [src]);
  const frame = torn
    ? (
      <p className="viewer-status viewer-status--error" role="alert">
        {tx('reader.htmlNavigated', 'This page tried to open another web page, so it was stopped.')}
      </p>
    )
    : (
      <iframe
        ref={frameRef}
        className={className ?? 'doc-reader-html-frame'}
        data-streamed-page=""
        title={fileNameOf(path)}
        sandbox="allow-scripts"
        allow=""
        referrerPolicy="no-referrer"
        src={src}
        onLoad={() => { loads.current += 1; if (loads.current >= 2) setTorn(true); }}
        style={className || fill ? undefined : { height: STREAMED_PAGE_HEIGHT, minHeight: 0 }}
      />
    );
  if (className) return frame;
  return (
    <div className={fill ? 'doc-reader-html doc-reader-html--fill' : 'doc-reader-html'}>
      {fill ? <div className="doc-reader-html-box">{frame}</div> : frame}
      <div className="doc-reader-html-foot">
        <span className="doc-reader-html-note">
          {tx('reader.streamedNote', 'A large page, shown as it is: nothing is loaded from the web.')}
        </span>
        {fileActions && <FileActions path={path} compact />}
      </div>
    </div>
  );
}

/** A streamed page reports no height of its own (no bridge): a tall reading box, scrolled inside. */
const STREAMED_PAGE_HEIGHT = 720;

function ThemedPage({
  path, state, fileActions, zoomBridge = false, fill = false, desktop = false, onPageFit,
}: { path: string; state: ReturnType<typeof useProjectHtml>; fileActions: boolean; zoomBridge?: boolean; fill?: boolean; desktop?: boolean; onPageFit?: (width: number) => void }) {
  const tx = useText();
  const { t } = useI18n();
  const { resolved: theme } = useTheme();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  // The host-side element that takes focus back from the frame when a picture opens (releaseFrameFocus).
  const rootRef = useRef<HTMLDivElement | null>(null);
  useFrameSelection(frameRef);
  const loads = useRef(0);
  const [height, setHeight] = useState<number | null>(null);
  const [torn, setTorn] = useState(false);
  // A picture the owner clicked in the page: the app's own viewer, over the whole window.
  const [shot, setShot] = useState<ImageMessage | null>(null);
  const shotClosedAt = useRef(0);
  const frameArmedAt = useRef<number | null>(null);
  const html = state.html;
  // Filling at the desktop width: the scale its box's width asks for (a 0-wide box keeps the last).
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!fill || !desktop || !el) { setScale(null); return undefined; }
    const read = () => { if (el.clientWidth > 0) setScale(desktopScale(el.clientWidth)); };
    read();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fill, desktop, html]);

  // Read through a ref: a new callback must not rebuild the srcdoc (the frame would reload).
  const reportsFit = !!onPageFit;
  const pageFit = useRef(onPageFit);
  pageFit.current = onPageFit;

  // Built with the theme of that moment, never for a new one: the frame is told (below), since a
  // rebuilt srcdoc reloads the page and drops its scroll.
  const themeNow = useRef(theme);
  themeNow.current = theme;
  // A page with its own light-only palette is drawn on its own light canvas in both themes;
  // half-themed it was unreadable (lib/pageCanvas.ts).
  const ownCanvas = html !== null && pageOwnsPalette(html);
  const schemeOf = useCallback((t: 'light' | 'dark') => (ownCanvas ? 'light' : t), [ownCanvas]);
  const srcDoc = useMemo(
    () => (html === null ? null : buildSandboxSrcdoc({
      html, css: CHAT_HTML_KIT_CSS, scheme: schemeOf(themeNow.current),
      tokens: pageTokens(resolveChatKitTokens(), schemeOf(themeNow.current), themeNow.current),
      overrideCss: pageDefaultCss(fill) + (ownCanvas ? `\n${OWN_CANVAS_CSS}` : ''),
      headScript: [HEIGHT_BRIDGE, SELECTION_BRIDGE, LINK_GUARD, THEME_BRIDGE, SCROLL_KEEP_BRIDGE, ...(zoomBridge ? [ZOOM_BRIDGE, IMAGE_BRIDGE] : []), FIT_WIDE_BRIDGE, ...(reportsFit ? [PAGE_FIT_BRIDGE] : []), KIT_BEHAVIOUR].join('\n'),
    })),
    [html, zoomBridge, fill, reportsFit, ownCanvas, schemeOf],
  );
  const sendTheme = useCallback(() => {
    const scheme = schemeOf(themeNow.current);
    frameRef.current?.contentWindow?.postMessage(themeMessage(pageTokens(resolveChatKitTokens(), scheme, themeNow.current), scheme), '*');
  }, [schemeOf]);
  useEffect(sendTheme, [theme, sendTheme]);

  // The only message accepted: a height, from THIS frame's window (identity is the gate).
  useLayoutEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!frameRef.current?.contentWindow || event.source !== frameRef.current.contentWindow) return;
      const h = readHeightMessage(event.data);
      if (h !== null) setHeight(Math.min(MAX_HTML_HEIGHT, h));
      const w = readPageFit(event.data);
      if (w !== undefined) pageFit.current?.(w);
      const img = readImageMessage(event.data);
      if (img && mayOpenFromFrame({ now: Date.now(), closedAt: shotClosedAt.current, active: (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive, armedAt: frameArmedAt.current })) {
        frameArmedAt.current = null; // one open per click into the frame
        // The next click into it must move focus again, and arm again; `blur()` alone is a no-op in WebKit.
        releaseFrameFocus(frameRef.current, rootRef.current);
        setShot(img);
      }
    }
    // A click into the card moves the window's focus to its frame: that, and only that, arms one open.
    // Only a blur into the frame with the pointer over it: a page focusing itself (`focus()`, a hash)
    // while the user types in the chat or sits on the viewer is not a click.
    const arm = () => {
      const f = frameRef.current;
      if (f && document.activeElement === f && f.matches(':hover')) frameArmedAt.current = Date.now();
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('blur', arm);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('blur', arm);
    };
  }, []);

  useLayoutEffect(() => { loads.current = 0; setTorn(false); }, [srcDoc]);

  const onLoad = useCallback(() => {
    loads.current += 1;
    // A second load of the same srcdoc is the page navigating itself away.
    if (loads.current >= 2) { setTorn(true); return; }
    frameRef.current?.contentWindow?.postMessage({ [HEIGHT_REQUEST_KEY]: true }, '*');
    sendTheme(); // a flip while the page was still parsing
  }, [sendTheme]);

  const frame = srcDoc !== null && !torn && (
    <iframe
      ref={frameRef}
      className={scale ? 'doc-reader-html-frame doc-reader-html-frame--desktop' : 'doc-reader-html-frame'}
      data-desktop-scale={scale ? scale.toFixed(3) : undefined}
      title={fileNameOf(path)}
      sandbox={CHAT_HTML_SANDBOX}
      allow={SANDBOX_ALLOW}
      srcDoc={srcDoc}
      onLoad={onLoad}
      // Not filling: the floor is for before the page has reported; after, the frame is exactly
      // the page's height, so the note below sits right under a short page's last line. Filling:
      // the box's height, never the reported one (a 100vh page would report the frame's own).
      style={{ ...htmlFrameGeometry(fill, height, scale), colorScheme: schemeOf(theme) }}
    />
  );
  return (
    <div ref={rootRef} tabIndex={-1} className={fill ? 'doc-reader-html doc-reader-html--fill' : 'doc-reader-html'}>
      {state.loading && <p className="viewer-status">{t('viewer.loading')}</p>}
      {state.error && <p className="viewer-status viewer-status--error">{t('viewer.failed')} {state.error}</p>}
      {torn && (
        <p className="viewer-status viewer-status--error" role="alert">
          {tx('reader.htmlNavigated', 'This page tried to open another web page, so it was stopped.')}
        </p>
      )}
      {shot && (
        <ImageViewer
          src={shot.images[shot.index].src}
          alt={shot.images[shot.index].alt}
          caption={shot.images[shot.index].alt || undefined}
          step={shot.images.length > 1 ? {
            pos: `${shot.index + 1} / ${shot.images.length}`,
            onStep: (d) => setShot((s) => (s ? { ...s, index: (s.index + d + s.images.length) % s.images.length } : s)),
          } : undefined}
          onClose={() => { shotClosedAt.current = Date.now(); setShot(null); }}
        />
      )}
      {frame && (fill ? <div ref={boxRef} className="doc-reader-html-box">{frame}</div> : frame)}
      {srcDoc !== null && (
        <div className="doc-reader-html-foot">
          <span className="doc-reader-html-note">
            {tx('reader.htmlSandboxNote', 'Shown in a sandbox: pictures and stylesheets from this project are shown; nothing is loaded from the web, and links do not open.')}
          </span>
          {/* The window's bar already carries these; a popup or pane may not. */}
          {fileActions && <FileActions path={path} compact />}
        </div>
      )}
    </div>
  );
}
