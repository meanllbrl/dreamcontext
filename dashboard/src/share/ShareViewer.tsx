import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CaptureUpdateAction, Excalidraw, reconcileElements, restoreElements } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import './ShareViewer.css';
import {
  accessChip, accessOf, accessToast, ALIVE_HIDDEN_MS, ALIVE_MS, commentsRevOf, copyChip, copyIdOf, copyNote, fallbackOf, GUEST_COMMENT_TEXT_MAX, initialOf, initialViewer,
  kindLabel, moveTarget, nextPollMs, OFFLINE_LOST_TOAST, onAccess, onAlive, onBoard, onPoll, openCount, POLL_MS, POLL_TIMEOUT_MS, saveOutcome, tokenOfHash,
  EDGE_HEALTH_TIMEOUT_MS, shouldMove, type GuestAccess, type PollAnswer, type PollOpts, type ViewerState,
} from './viewerModel';
import {
  applyGuestLocks, applyRemote, applySaveAnswer, guestWriteInit, readSaveAnswer, replaceScene, SAVE_DEBOUNCE_MS, SavedSigs,
  trackServerLocks, type GuestEl,
} from './guestEdit';
import { NamePrompt } from './NamePrompt';
import { guestTx, useGuestComments } from './GuestComments';
import { CommentsLayer, type CommentsCanvasApi } from '../components/whiteboard/CommentsLayer';
import type { ReconcileFns } from '../components/whiteboard/sceneSync';
import { BoardPictures, isPictureOf } from '../components/whiteboard/boardPictures';

/**
 * A live link's board, for the guest (tunel-paylasim C7; wb-paylasim-yetki D1-D6). At View it is
 * today's live read-only viewer; at Edit the same Excalidraw runs as an editor of the plain drawing
 * (cards locked; a pasted, dropped or inserted picture goes up to `/__share/files/:id` before the save that carries it), saves 1 s after the last change and polls every 3 s. The level is
 * the server's: every `/__share/rev` answer carries it and a change replaces the whole scene. It
 * reads and writes only the share's own `/__share/*` routes; it never imports the dashboard.
 *
 * The same page is the copy a copy-backed link shows while the Mac sleeps (tahta-uyku-kopya D16,
 * D17), served by the edge at `/c/<cid>/`: view only, no comments, no rev poll; it asks
 * `/c/<cid>/__edge/alive` every 30 s and goes back through the link's door when the Mac is up.
 */

interface GuestWidget { kind?: string; title?: string; markdown?: string; items?: Array<{ text: string; done: boolean }> }
interface BoardBody { name?: string; rev?: string; access?: string; elements?: unknown[]; me?: { name?: unknown }; owner?: unknown; fallback?: unknown; savedAt?: unknown }

/** The copy's id when this page is the edge's copy (`/c/<cid>/`), else null (the live page). */
const COPY_ID = typeof location === 'object' ? copyIdOf(location.pathname) : null;
/** Where this page's data lives: the copy's own paths, or the live share's root. */
const BASE = COPY_ID ? `/c/${COPY_ID}` : '';
/** The guest's name for this link, kept on the live origin so a return to it pre-fills it (D17). */
const NAME_KEY = 'dc-share-name';
/** How long the D16 toast shows before the page moves to the copy. */
const MOVE_AFTER_TOAST_MS = 3_500;

/** The copy door's token: taken from `#t=` once (then stripped from the address), kept for this tab. */
function copyToken(): string | null {
  if (!COPY_ID) return null;
  const key = `dc-copy-t:${COPY_ID}`;
  const fromHash = tokenOfHash(location.hash);
  try {
    if (fromHash) {
      sessionStorage.setItem(key, fromHash);
      history.replaceState(null, '', location.pathname + location.search);
      return fromHash;
    }
    return tokenOfHash(`#t=${sessionStorage.getItem(key) ?? ''}`);
  } catch {
    return fromHash;
  }
}
const COPY_TOKEN = copyToken();

function storedName(): string {
  try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; }
}
function storeName(name: string): void {
  try { localStorage.setItem(NAME_KEY, name); } catch { /* private mode */ }
}

type GuestFile = { id: string; mimeType: string; dataURL: string; created: number };
type SceneEl = GuestEl & Record<string, unknown>;
type Api = {
  updateScene: (s: { elements?: readonly unknown[]; captureUpdate?: unknown }) => void;
  addFiles: (files: GuestFile[]) => void;
  scrollToContent: (target?: unknown, opts?: unknown) => void;
  getSceneElementsIncludingDeleted: () => readonly SceneEl[];
  getAppState: () => unknown;
  getFiles: () => Readonly<Record<string, { id?: unknown; mimeType?: unknown; dataURL?: unknown }>>;
};
type Toast = { lead: string; rest: string };
type SaveStatus = 'idle' | 'saving' | 'saved' | 'retry';

const FNS: ReconcileFns<SceneEl, unknown> = {
  restoreElements: (els, local) => restoreElements(els as never, local) as unknown as SceneEl[],
  reconcileElements: (local, remote, appState) => reconcileElements(local as never, remote as never, appState as never) as unknown as SceneEl[],
};

const TOAST_MS = 9_000;
const RETRY_MS = 3_000;

/** A read whose answer must START within {@link POLL_TIMEOUT_MS} (`timedOut` otherwise); once the
 *  headers are in, the body downloads as long as it takes (a big board on a slow phone, review r1).
 *  Any other failure is the guest's own network (status 0). */
async function ask(path: string): Promise<PollAnswer> {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  const timer = ctl ? window.setTimeout(() => { timedOut = true; ctl.abort(); }, POLL_TIMEOUT_MS) : 0;
  try {
    const r = await fetch(path, { cache: 'no-store', credentials: 'same-origin', ...(ctl ? { signal: ctl.signal } : {}) });
    window.clearTimeout(timer);
    let body: unknown = null;
    try { body = await r.json(); } catch { /* an edge error page */ }
    return { status: r.status, body };
  } catch {
    return timedOut ? { status: 0, body: null, timedOut: true } : { status: 0, body: null };
  } finally {
    window.clearTimeout(timer);
  }
}

/** True when the edge of `to` answers its health within {@link EDGE_HEALTH_TIMEOUT_MS}. */
async function edgeAnswers(to: string): Promise<boolean> {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? window.setTimeout(() => ctl.abort(), EDGE_HEALTH_TIMEOUT_MS) : 0;
  try {
    const r = await fetch(`${new URL(to).origin}/__edge/health`, { cache: 'no-store', mode: 'cors', credentials: 'omit', ...(ctl ? { signal: ctl.signal } : {}) });
    return r.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

/** How this page reads its misses (viewerModel {@link PollOpts}). */
const pollOpts = (fallback: string | null): PollOpts => ({ timeoutIsMiss: fallback !== null, neverGone: COPY_ID !== null });

async function write(path: string, method: 'PUT' | 'POST', payload: unknown): Promise<PollAnswer> {
  try {
    const r = await fetch(path, guestWriteInit(method, payload));
    let body: unknown = null;
    try { body = await r.json(); } catch { /* an edge error page */ }
    return { status: r.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

/** A picture's bytes up to this board (Edit only); rejects with `{status}` so BoardPictures can
 *  tell a refusal for good (a type or size the board does not take) from one that may pass. */
async function uploadPicture(id: string, bytes: Uint8Array, mimeType: string): Promise<void> {
  let r: Response;
  try {
    r = await fetch(`/__share/files/${encodeURIComponent(id)}`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'same-origin',
      headers: { 'Content-Type': mimeType }, body: bytes as BodyInit,
    });
  } catch {
    throw Object.assign(new Error('network'), { status: 0 });
  }
  if (!r.ok) throw Object.assign(new Error(`Request failed: ${r.status}`), { status: r.status });
}

/** The page only sends pictures; it reads them through its own `loadPictures`. */
const noDownload = (): Promise<never> => Promise.reject(Object.assign(new Error('not used'), { status: 404 }));

/** What the guest is told when a picture does not go up for good. */
const PICTURE_REFUSED_TOAST = { lead: 'Bu resim eklenemedi.', rest: 'Panoya PNG, JPEG, GIF ya da WebP resim eklenir, en çok 10 MB.' };

function dataUrlOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

const prefersDark = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
/** The phone layout (the page's own 600 px breakpoint): comment threads and the list open as sheets. */
function usePhone(): boolean {
  const query = '(max-width: 600px)';
  const [phone, setPhone] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return undefined;
    const mq = matchMedia(query);
    const on = () => setPhone(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return phone;
}
const nameOf = (body: BoardBody | null): string | null => (typeof body?.me?.name === 'string' && body.me.name ? body.me.name : null);
const ownerOf = (body: BoardBody | null): string | null => (typeof body?.owner === 'string' && body.owner ? body.owner : null);

const Icon = ({ d, size = 12 }: { d: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const EYE = <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>;
const PEN = <><path d="M4 20h4L19 9l-4-4L4 16v4z" /><path d="M14 6l4 4" /></>;
const CHAT = <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />;
const LOCK = <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>;
const INFO = <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>;

function WidgetCard({ dc, locked }: { dc: GuestWidget; locked: boolean }): ReactNode {
  return (
    <div className="sv-card">
      <b>{locked ? <Icon d={LOCK} /> : null}{kindLabel(dc.kind)}</b>
      {dc.title ? <span className="sv-card-title">{dc.title}</span> : null}
      {dc.kind === 'note' && dc.markdown ? <p className="sv-card-text">{dc.markdown}</p> : null}
      {dc.kind === 'todo' && dc.items?.length ? (
        <ul className="sv-card-list">
          {dc.items.map((it, i) => <li key={i} className={it.done ? 'done' : undefined}>{it.text}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

export function ClosedPage(): ReactNode {
  return (
    <main className="sv-closed">
      <h1>Bu paylaşım kapandı</h1>
      <p>Linki gönderen kişi paylaşımı kapattı ya da link hiç geçerli değildi. Yeniden görmek için ondan yeni bir link iste.</p>
      <p lang="en" className="sv-en">This share is closed, or the link was never valid. Ask the person who sent it for a new link.</p>
      <footer>dreamcontext canlı link</footer>
    </main>
  );
}

const SAVE_LABEL: Record<SaveStatus, string> = { idle: '', saving: 'Kaydediliyor…', saved: 'Kaydedildi', retry: 'Kaydedilemedi, yeniden deneniyor' };

export default function ShareViewer(): ReactNode {
  const [state, setState] = useState<ViewerState>(initialViewer);
  const [first, setFirst] = useState<BoardBody | null>(null);
  const [access, setAccess] = useState<GuestAccess>('view');
  const [me, setMe] = useState<string | null>(null);
  const [dark, setDark] = useState(prefersDark);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [toast, setToast] = useState<Toast | null>(null);
  const [askName, setAskName] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  // The copy (D16): when it was saved (the chip's HH:MM). The live page: where gone moves (D17).
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const savedAtRef = useRef<number | null>(null);
  const fallbackRef = useRef<string | null>(null);
  // The move check (D17): one edge ask at a time; leaving once the page is going for sure.
  const checkingRef = useRef(false);
  const leavingRef = useRef(false);
  const stateRef = useRef(state);
  const accessRef = useRef<GuestAccess>('view');
  const meRef = useRef<string | null>(null);
  const ownerRef = useRef<string | null>(null);
  const apiRef = useRef<Api | null>(null);
  const loaded = useRef(new Set<string>());
  // Pictures fetched before Excalidraw handed back its API wait here and go in when it does.
  const pending = useRef<GuestFile[]>([]);
  // The guest's own pictures (Edit): their bytes go up before the save that first names them.
  const pictures = useRef(new BoardPictures({ upload: uploadPicture, download: noDownload }));
  const saved = useRef(new SavedSigs());
  const serverLocked = useRef(new Set<string>());
  const saveTimer = useRef(0);
  const toastTimer = useRef(0);
  const inFlight = useRef(false);
  // Comments (W2): the layer's canvas API, the canvas box, the tool's place, the panel's asks.
  const [canvasApi, setCanvasApi] = useState<CommentsCanvasApi | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [toolSlot, setToolSlot] = useState<HTMLElement | null>(null);
  const [panelAsk, setPanelAsk] = useState(0);
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const barRef = useCallback((el: HTMLDivElement | null) => setBarSlot(el), []);
  // Desktop: the list is a fixed column right of the board (frame g-comment); the board gives it room.
  const [dockSlot, setDockSlot] = useState<HTMLElement | null>(null);
  const dockRef = useCallback((el: HTMLDivElement | null) => setDockSlot(el), []);
  const [docked, setDocked] = useState(false);
  const [panelCloseAsk, setPanelCloseAsk] = useState(0);
  const phone = usePhone();
  // A comment waiting for the name: resolved true when it is given, false when the guest backs out.
  const nameWaiter = useRef<((ok: boolean) => void) | null>(null);
  stateRef.current = state;
  accessRef.current = access;
  meRef.current = me;

  const showToast = useCallback((t: Toast) => {
    setToast(t);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  /**
   * Gone under a copy-backed link (D17): the page goes to the copy's door only when the edge
   * answers and `miss`, the Mac's answer that just turned the page gone, was not a good one
   * (`shouldMove`). Only the edge is asked here (at most {@link EDGE_HEALTH_TIMEOUT_MS}), so the
   * move stays inside AC 5's 20 s (review r2: a second rev ask added a full poll timeout).
   * Otherwise it is the guest's own network: the page keeps its last frame (and a pending Edit
   * save) and the polls carry on; a good answer from the Mac takes it back to open. An Edit
   * guest's unsaved change is named before a real move (D16), which waits for the toast to be
   * read. 'leaving' once the page is going; 'stay' or 'busy' (a check already in flight) keep
   * the polls running.
   */
  const moveOrStay = useCallback(async (to: string, miss: PollAnswer): Promise<'leaving' | 'stay' | 'busy'> => {
    if (leavingRef.current) return 'leaving';
    if (checkingRef.current) return 'busy';
    checkingRef.current = true;
    const edge = await edgeAnswers(to);
    checkingRef.current = false;
    if (!shouldMove(edge, miss)) return 'stay';
    leavingRef.current = true;
    window.clearTimeout(saveTimer.current);
    const api = apiRef.current;
    const unsaved = accessRef.current === 'edit' && api ? saved.current.changed(api.getSceneElementsIncludingDeleted()).length > 0 : false;
    if (unsaved) {
      showToast(OFFLINE_LOST_TOAST);
      window.setTimeout(() => location.replace(to), MOVE_AFTER_TOAST_MS);
    } else location.replace(to);
    return 'leaving';
  }, [showToast]);

  /** A miss (or a final answer): gone on a copy-backed link checks for the move instead of showing. */
  const settlePoll = useCallback((a: PollAnswer): ViewerState => {
    const next = onPoll(stateRef.current, a, Date.now(), pollOpts(fallbackRef.current)).state;
    const to = moveTarget(next, fallbackRef.current);
    if (to) { void moveOrStay(to, a); return stateRef.current; }
    stateRef.current = next;
    setState(next);
    return next;
  }, [moveOrStay]);

  const settleName = useCallback((ok: boolean) => {
    const w = nameWaiter.current;
    nameWaiter.current = null;
    w?.(ok);
  }, []);

  // Gone unmounts the canvas: its API and pictures are dropped, a reopen mounts a fresh one.
  useEffect(() => {
    if (state.phase !== 'gone') return;
    setCanvasApi(null);
    apiRef.current = null;
    loaded.current.clear();
    pending.current = [];
  }, [state.phase]);

  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => setDark(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);

  useEffect(() => () => { window.clearTimeout(saveTimer.current); window.clearTimeout(toastTimer.current); }, []);

  const loadPictures = useCallback(async (elements: readonly unknown[]) => {
    const ids: string[] = [];
    for (const el of elements) {
      const e = el as { type?: unknown; fileId?: unknown; isDeleted?: unknown };
      if (e?.type === 'image' && e.isDeleted !== true && typeof e.fileId === 'string' && !loaded.current.has(e.fileId)) ids.push(e.fileId);
    }
    for (const id of ids) {
      loaded.current.add(id);
      try {
        const r = await fetch(`${BASE}/__share/files/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
        if (!r.ok) { loaded.current.delete(id); continue; }
        const blob = await r.blob();
        // On the board already: never sent back up.
        pictures.current.markStored([id]);
        const file: GuestFile = { id, mimeType: blob.type, dataURL: await dataUrlOf(blob), created: Date.now() };
        if (apiRef.current) apiRef.current.addFiles([file]);
        else pending.current.push(file);
      } catch { loaded.current.delete(id); }
    }
  }, []);

  /** Put a scene on the canvas as the server's (never an undo step). */
  const putScene = useCallback((elements: readonly unknown[]) => {
    apiRef.current?.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
  }, []);

  /**
   * Fetch the board and apply it: `replace` (path c: a level change, a refused save) swaps the
   * whole scene; otherwise an Edit page folds it in (path a) and View swaps it as before.
   */
  const fetchBoard = useCallback(async (mode: 'poll' | 'replace' = 'poll'): Promise<BoardBody | null> => {
    const a = await ask(`${BASE}/__share/board`);
    const body = a.body as BoardBody | null;
    if (a.status === 200 && body && Array.isArray(body.elements) && typeof body.rev === 'string') {
      // The copy is always View; the live board names where its gone page moves.
      const level = COPY_ID ? 'view' : accessOf(body) ?? accessRef.current;
      if (COPY_ID) {
        const at = typeof body.savedAt === 'number' ? body.savedAt : null;
        savedAtRef.current = at;
        setSavedAt(at);
      } else fallbackRef.current = fallbackOf(body);
      ownerRef.current = ownerOf(body);
      const name = nameOf(body);
      if (name) setMe(name);
      setState((s) => onBoard(s, body.rev as string));
      const api = apiRef.current;
      if (!api) {
        accessRef.current = level;
        setAccess(level);
        trackServerLocks(serverLocked.current, body.elements);
        // The scene Excalidraw starts from is this one, restored the same way: nothing is unsaved.
        saved.current.reset(FNS.restoreElements(body.elements, null));
        setFirst(body);
      } else {
        const restored = FNS.restoreElements(body.elements, null);
        trackServerLocks(serverLocked.current, body.elements);
        if (mode === 'replace' || level !== 'edit') {
          const next = replaceScene(FNS, body.elements, serverLocked.current);
          saved.current.reset(restored);
          putScene(next);
        } else {
          const next = applyRemote(FNS, api.getSceneElementsIncludingDeleted(), body.elements, api.getAppState(), serverLocked.current);
          saved.current.take(restored);
          putScene(next);
        }
      }
      void loadPictures(body.elements);
      return body;
    }
    settlePoll(a);
    return null;
  }, [loadPictures, putScene, settlePoll]);

  /** The level moved (a poll, or a save refused with read_only / access_changed): path (c). */
  const changeLevel = useCallback(async (to: GuestAccess | null) => {
    const api = apiRef.current;
    const unsaved = api ? saved.current.changed(api.getSceneElementsIncludingDeleted()).length > 0 : false;
    window.clearTimeout(saveTimer.current);
    const body = await fetchBoard('replace');
    const level = (body && accessOf(body)) ?? to ?? accessRef.current;
    const from = accessRef.current;
    accessRef.current = level;
    setAccess(level);
    setSaveStatus('idle');
    // The name prompt stays only for a comment still waiting on it, where comments still exist.
    if (level === 'view') { setAskName(false); settleName(false); } else if (level !== 'edit' && !nameWaiter.current) setAskName(false);
    if (level !== from) showToast(accessToast(level, ownerRef.current, unsaved && level !== 'edit'));
  }, [fetchBoard, showToast, settleName]);

  const save = useCallback(async (): Promise<void> => {
    const api = apiRef.current;
    if (inFlight.current || accessRef.current !== 'edit' || !api || stateRef.current.phase === 'closed') return;
    let send = saved.current.changed(api.getSceneElementsIncludingDeleted());
    if (!send.length) { setSaveStatus((s) => (s === 'idle' ? s : 'saved')); return; }
    if (!meRef.current) { setAskName(true); return; }
    inFlight.current = true;
    setSaveStatus('saving');
    // A picture's bytes are on the board before the element naming them (the server keeps a new
    // picture only once it holds it). One refused for good leaves the scene, and the guest is told.
    pictures.current.remember(api.getFiles());
    let refused: string[];
    try {
      refused = await pictures.current.uploadPending(send);
    } catch {
      inFlight.current = false;
      setSaveStatus('retry');
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => { void save(); }, RETRY_MS);
      return;
    }
    if (refused.length) {
      const ids = new Set(refused);
      send = send.filter((el) => !isPictureOf(el, ids));
      const cur = apiRef.current;
      if (cur) putScene(cur.getSceneElementsIncludingDeleted().filter((el) => !isPictureOf(el, ids)));
      showToast(PICTURE_REFUSED_TOAST);
      if (!send.length) { inFlight.current = false; setSaveStatus('idle'); return; }
    }
    const a = await write('/__share/board', 'PUT', { elements: send });
    inFlight.current = false;
    const outcome = saveOutcome(a.status, a.body);
    if (outcome === 'saved') {
      const ans = readSaveAnswer(a.body);
      const now = apiRef.current;
      if (!ans || !now) { setSaveStatus('retry'); saveTimer.current = window.setTimeout(() => { void save(); }, RETRY_MS); return; }
      trackServerLocks(serverLocked.current, ans.elements);
      const next = applySaveAnswer(FNS, now.getSceneElementsIncludingDeleted(), ans, now.getAppState(), serverLocked.current);
      saved.current.take(FNS.restoreElements(ans.elements, null));
      putScene(next);
      if (ans.rev) setState((s) => onBoard(s, ans.rev as string));
      setSaveStatus('saved');
      // Changes made while this save was on its way go in the next one.
      if (saved.current.changed(now.getSceneElementsIncludingDeleted()).length) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => { void save(); }, SAVE_DEBOUNCE_MS);
      }
      return;
    }
    if (outcome === 'name') { meRef.current = null; setMe(null); setAskName(true); setSaveStatus('idle'); return; }
    if (outcome === 'level') { await changeLevel(null); return; }
    if (outcome === 'closed') { setState((s) => onPoll(s, { status: 410, body: null }, Date.now()).state); return; }
    if (outcome === 'refused') {
      await fetchBoard('replace');
      setSaveStatus('idle');
      showToast({ lead: 'Bu değişiklik kaydedilemedi.', rest: 'Pano son kaydedilen hâline döndü.' });
      return;
    }
    setSaveStatus('retry');
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void save(); }, RETRY_MS);
  }, [changeLevel, fetchBoard, putScene, showToast]);

  const scheduleSave = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void save(); }, SAVE_DEBOUNCE_MS);
  }, [save]);

  const submitName = useCallback(async (name: string) => {
    const a = await write('/__share/name', 'POST', { name });
    const body = a.body as { me?: { name?: unknown } } | null;
    if (a.status === 200 && typeof body?.me?.name === 'string') {
      storeName(body.me.name);
      meRef.current = body.me.name;
      setMe(body.me.name);
      setNameError(null);
      setAskName(false);
      settleName(true);
      void save();
      return;
    }
    const outcome = saveOutcome(a.status, a.body);
    if (outcome === 'closed') { settleName(false); setState((s) => onPoll(s, { status: 410, body: null }, Date.now()).state); return; }
    if (outcome === 'level') { setAskName(false); settleName(false); await changeLevel(null); return; }
    setNameError(a.status === 400 ? 'Bu ad kullanılamaz: 1-40 karakter, tek satır.' : 'Ad kaydedilemedi, yeniden dene.');
  }, [changeLevel, save, settleName]);

  const cancelName = useCallback(() => { setAskName(false); setNameError(null); settleName(false); }, [settleName]);

  /** A comment needs the name: asked once (the prompt), then every later write goes straight on. */
  const ensureName = useCallback((): Promise<boolean> => {
    if (meRef.current) return Promise.resolve(true);
    settleName(false);
    setNameError(null);
    setAskName(true);
    return new Promise<boolean>((resolve) => { nameWaiter.current = resolve; });
  }, [settleName]);

  const guest = useGuestComments(access !== 'view' && state.phase !== 'closed' && state.phase !== 'gone', {
    ensureName,
    nameLost: () => { meRef.current = null; setMe(null); },
    levelMoved: () => { void changeLevel(null); },
    closed: () => setState((s) => onPoll(s, { status: 410, body: null }, Date.now()).state),
  });
  const noteCommentsRev = guest.noteRev;

  // Desktop at Comment: the list opens with the page (frame g-comment); on a phone and at Edit it waits for the button.
  const panelOpened = useRef(false);
  useEffect(() => {
    if (!guest.loaded || panelOpened.current || phone || access !== 'comment') return;
    panelOpened.current = true;
    setPanelAsk((n) => n + 1);
  }, [guest.loaded, phone, access]);

  useEffect(() => { void fetchBoard(); }, [fetchBoard]);

  useEffect(() => {
    // The copy never asks the Mac's routes (D16): it has its own alive poll below.
    if (COPY_ID) return undefined;
    let stop = false;
    let t = 0;
    const tick = async () => {
      if (stop || leavingRef.current) return;
      if (stateRef.current.phase === 'closed') return;
      const a = await ask('/__share/rev');
      if (stop) return;
      const step = onPoll(stateRef.current, a, Date.now(), pollOpts(fallbackRef.current));
      const to = moveTarget(step.state, fallbackRef.current);
      if (to) {
        // A check in flight elsewhere (review r2) or a stay: the loop keeps its next tick.
        if (await moveOrStay(to, a) === 'leaving') return;
        if (!stop) t = window.setTimeout(tick, POLL_MS);
        return;
      }
      setState(step.state);
      if (step.state.phase === 'closed') return;
      const lvl = onAccess(accessRef.current, a);
      if (lvl.changed && apiRef.current) await changeLevel(lvl.access);
      else if (step.refetch) await fetchBoard();
      // A comment never moves the board's rev: the answer carries the comments file's own.
      noteCommentsRev(commentsRevOf(a));
      // Gone keeps asking, slower, and opens again when the board answers.
      t = window.setTimeout(tick, nextPollMs(step.state));
    };
    t = window.setTimeout(tick, POLL_MS);
    return () => { stop = true; window.clearTimeout(t); };
  }, [changeLevel, fetchBoard, moveOrStay, noteCommentsRev]);

  // The copy (D17): every 30 s (45 s hidden) ask whether the Mac is up; then back through the
  // link's door, which sends the guest live. A newer copy (the Mac up, its tunnel down) is shown.
  useEffect(() => {
    if (!COPY_ID) return undefined;
    let stop = false;
    let t = 0;
    const wait = () => (document.hidden ? ALIVE_HIDDEN_MS : ALIVE_MS);
    const tick = async () => {
      if (stop) return;
      const a = await ask(`${BASE}/__edge/alive`);
      if (stop) return;
      const next = onAlive(a, COPY_TOKEN);
      if (next === 'closed') { setState((s) => onPoll(s, { status: 401, body: null }, Date.now()).state); return; }
      if (next === 'live' && COPY_TOKEN) { location.replace(`/k/${COPY_TOKEN}`); return; }
      const at = a.status === 200 && a.body && typeof (a.body as { savedAt?: unknown }).savedAt === 'number' ? (a.body as { savedAt: number }).savedAt : null;
      if (at !== null && at !== savedAtRef.current) await fetchBoard('replace');
      t = window.setTimeout(tick, wait());
    };
    t = window.setTimeout(tick, wait());
    return () => { stop = true; window.clearTimeout(t); };
  }, [fetchBoard]);

  // At Edit the Comment tool sits in Excalidraw's own toolbar, after the drawing tools (frame g-edit).
  useEffect(() => {
    if (access !== 'edit' || !canvasApi) return undefined;
    const wrap = wrapRef.current;
    if (!wrap) return undefined;
    const slot = document.createElement('span');
    slot.className = 'sv-tool-slot';
    const place = () => {
      const row = wrap.querySelector('.App-toolbar-content') ?? wrap.querySelector('.App-toolbar .Stack_horizontal');
      if (row && slot.parentElement !== row) { row.appendChild(slot); setToolSlot(slot); }
    };
    place();
    const mo = new MutationObserver(place);
    mo.observe(wrap, { childList: true, subtree: true });
    return () => { mo.disconnect(); slot.remove(); setToolSlot(null); };
  }, [access, canvasApi]);

  useEffect(() => {
    if (first?.name) document.title = first.name;
  }, [first?.name]);

  // The column opening with the page narrows the board: the drawing is fitted again into what is left.
  const refitted = useRef(false);
  useEffect(() => {
    if (!docked || refitted.current) return undefined;
    refitted.current = true;
    const t = window.setTimeout(() => {
      try { apiRef.current?.scrollToContent(undefined, { fitToContent: true, animate: false }); } catch { /* not ready */ }
    }, 80);
    return () => window.clearTimeout(t);
  }, [docked]);

  const onChange = useCallback((elements: readonly unknown[]) => {
    if (accessRef.current !== 'edit') return;
    if (saved.current.changed(elements as readonly SceneEl[]).length) scheduleSave();
  }, [scheduleSave]);

  // An Edit guest pastes, drops and inserts pictures (owner, 2 Dec); below Edit no file is taken
  // (the server refuses one anyway; this only avoids showing what will not be kept).
  const onPaste = useCallback((data: { files?: Record<string, unknown> }) => accessRef.current === 'edit' || !(data?.files && Object.keys(data.files).length), []);

  if (state.phase === 'closed' || state.phase === 'gone') return <ClosedPage />;

  const edit = access === 'edit';
  // Comment and Edit both carry comments (Edit includes Comment, A2).
  const comments = access !== 'view';
  const open = openCount(guest.comments);
  const chipIcon = edit ? PEN : access === 'comment' ? CHAT : EYE;
  const dockShown = comments && !phone && docked;
  const initial = first ? applyGuestLocks((first.elements ?? []) as SceneEl[], serverLocked.current) : [];

  return (
    <div className={`sv-root${dark ? ' sv-dark' : ''}${edit ? ' sv-edit' : ''}${dockShown ? ' sv-docked' : ''}`}>
      <header className="sv-head">
        <span className="sv-name">{first?.name ?? ''}</span>
        {COPY_ID ? (
          <>
            {phone ? <span className="sv-spacer" /> : null}
            <span className="sv-chip sv-chip--off" data-testid="sv-offline"><span className="sv-moon" aria-hidden="true" />{copyChip(savedAt, phone)}</span>
            {phone ? null : <><span className="sv-spacer" /><span className="sv-off">{copyNote(!!COPY_TOKEN)}</span></>}
          </>
        ) : (
          <>
            <span className="sv-chip"><Icon d={chipIcon} />{accessChip(access)}</span>
            <span className="sv-spacer" />
          </>
        )}
        {edit && saveStatus !== 'idle' ? <span className="sv-saved" aria-live="polite">{SAVE_LABEL[saveStatus]}</span> : null}
        {comments ? (
          <button type="button" className="sv-count" data-testid="sv-comments" aria-label={`Yorumlar: ${open} açık`} aria-expanded={phone ? undefined : dockShown} onClick={() => (dockShown ? setPanelCloseAsk((n) => n + 1) : setPanelAsk((n) => n + 1))}>
            <Icon d={CHAT} size={14} />{open}
          </button>
        ) : null}
        {me ? (
          <span className="sv-me" title={`${me} (misafir)`}>
            <span className="sv-av" aria-hidden="true">{initialOf(me)}</span>
            <span className="sv-me-name">{me} <span className="sv-guest">(misafir)</span></span>
          </span>
        ) : null}
      </header>
      <div className="sv-canvas" ref={wrapRef}>
        {first ? (
          <Excalidraw
            excalidrawAPI={(api) => {
              apiRef.current = api as unknown as Api;
              setCanvasApi(api as unknown as CommentsCanvasApi);
              if (pending.current.length) { apiRef.current.addFiles(pending.current); pending.current = []; }
              try { apiRef.current.scrollToContent(undefined, { fitToContent: true, animate: false }); } catch { /* not ready */ }
            }}
            initialData={{ elements: initial, appState: { viewBackgroundColor: 'transparent' }, scrollToContent: true } as never}
            viewModeEnabled={!edit}
            onChange={onChange as never}
            onPaste={onPaste as never}
            theme={dark ? 'dark' : 'light'}
            validateEmbeddable={(link: string) => typeof link === 'string' && link.startsWith('dreamcontext://')}
            renderEmbeddable={((el: { customData?: { dc?: GuestWidget } }) => <WidgetCard dc={el.customData?.dc ?? {}} locked={edit} />) as never}
            UIOptions={{
              canvasActions: { changeViewBackgroundColor: false, clearCanvas: false, export: false, loadScene: false, saveToActiveFile: false, saveAsImage: false, toggleTheme: false },
              tools: { image: edit },
            }}
          />
        ) : <div className="sv-loading">Pano açılıyor…</div>}
        {/* At Comment the drawing tools are gone: the Comment tool gets its own small bar (frame g-comment). */}
        {access === 'comment' && first ? <div className="sv-tools" ref={barRef} /> : null}
        {comments && first ? (
          <CommentsLayer
            slug="share"
            comments={guest.comments}
            add={guest.add}
            act={guest.act}
            api={canvasApi}
            wrapRef={wrapRef}
            toolSlot={edit ? toolSlot : barSlot}
            phone={phone}
            panelAsk={panelAsk}
            panelCloseAsk={panelCloseAsk}
            handTool={!edit && !phone}
            dock={phone ? undefined : dockSlot}
            onPanel={setDocked}
            threadScrim={false}
            startThread={access === 'comment'}
            badge={false}
            canDelete={false}
            maxText={GUEST_COMMENT_TEXT_MAX}
            tx={guestTx}
            locale="tr-TR"
            toast={(m) => showToast({ lead: m, rest: '' })}
          />
        ) : null}
      </div>
      {comments && !phone && first ? <div className={`sv-dock${dockShown ? ' sv-dock--on' : ''}`} ref={dockRef} /> : null}
      {COPY_ID && phone
        ? <span className="sv-brand sv-brand--copy">{COPY_TOKEN ? 'Mac çevrimdışı · uyanınca canlıya döner' : 'Mac çevrimdışı · uyanınca linki yeniden aç'}</span>
        : <span className="sv-brand">dreamcontext canlı link</span>}
      {toast ? (
        <div className="sv-toast" role="status" onClick={() => setToast(null)}>
          <Icon d={INFO} size={16} />
          <span><b>{toast.lead}</b> {toast.rest}</span>
        </div>
      ) : null}
      {askName && comments ? <NamePrompt onSubmit={submitName} onCancel={cancelName} error={nameError} initial={storedName()} /> : null}
    </div>
  );
}
