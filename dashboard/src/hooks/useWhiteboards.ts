import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi, useVault } from '../context/VaultContext';
import { RequestError } from '../api/client';
import { deliverDownload, deliveredNote, type ExportNote } from '../lib/exportDownload';
import type { WhiteboardCanvasApi, WhiteboardScene } from '../components/whiteboard/LazyWhiteboardCanvas';
import { BoardPictures, isPictureOf, liveFileIds, putOriginal, type PictureFile } from '../components/whiteboard/boardPictures';
import { FIT_INSETS, keepsSavedView, readViewport, readableTopView, readingStartView, viewportShowsAny, writeViewport, type BoardOpenAt } from '../components/whiteboard/boardPlace';
import { adoptBoardCards } from '../components/whiteboard/boardAgentScratch';
import { agentCardsOf } from '../components/whiteboard/agentCards';
import { sceneSignature } from '../components/whiteboard/sceneSync';
import { boardIsGone, listIsStale } from './whiteboardListSync';
import { noteCommentsRev } from './useBoardComments';
import { announceBoardWrite, boardWriteKey, followBoardWrites } from './boardWriteSignal';
import {
  POLL_INTERVAL_MS, WhiteboardSaveLoop, fitWhenReady, reasonOf, type SaveState, type SceneResponse,
} from './whiteboardSaveLoop';
import { DeltaSaver } from './whiteboardDelta';
import { syncLibraryRevs, takeMasterFocus } from './boardLibraryRecords';
import { onElementFocus, takeElementFocus } from '../lib/boardElementFocus';
import { designRoleOf } from '../lib/whiteboardDesign';
import { usePageCovered } from '../lib/pageCovered';

/** One row of `GET /api/whiteboards` (mirrors `WhiteboardSummary` in src/lib/whiteboards/store.ts). */
export interface WhiteboardSummary {
  slug: string;
  name: string;
  description: string;
  /** Live (non-deleted) element count. */
  elements: number;
  updatedAt: string;
  /** Set when the board does not parse. */
  corrupt?: string;
  /** The explorer group (frontmatter `group`); absent = Ungrouped. */
  group?: string;
  /** Open comments on the board (absent = none): the explorer row's badge. */
  comments?: number;
  /** `design` on a design board (frontmatter `kind`, C11): the "Design" badge. */
  kind?: string;
  /** Its place in Studio (frontmatter `design-role`): such a board lives in Studio, not in this list. */
  role?: 'system' | 'flow' | 'archive' | 'asset';
}

/** Studio (page `design`) opened from anywhere in this project's window: the agent nav bridge's event. */
export function openStudio(bus: EventTarget, id: string | null = null): void {
  bus.dispatchEvent(new CustomEvent('dreamcontext-agent-open-page', { detail: { page: 'design', ...(id ? { id } : {}) } }));
}

/** The "Design" badge shows only on a board marked `kind: design`. */
export function showsDesignBadge(board: { kind?: unknown } | null | undefined): boolean {
  return board?.kind === 'design';
}

interface WhiteboardDoc {
  name: string;
  description?: string;
  elements: readonly unknown[];
  appState?: Record<string, unknown>;
  rev: string;
  /** The board file's size in bytes (boardSize.ts warns near GitHub's 100 MB file limit). */
  bytes?: number;
  /** The board its design themes come from (frontmatter `theme-from`, atomik zincir). */
  themeFrom?: string;
}

/** Where a board lives, for the corrupt-board card (D2). */
export function whiteboardFilePath(slug: string): string {
  return `_dream_context/whiteboards/${slug}/${slug}.excalidraw.md`;
}

/** Paths for the `api` client, which adds the `/api` prefix itself: a literal `/api/…` here
 *  would request `/api/api/whiteboards`. Every whiteboard request goes through these. */
const LIST_PATH = '/whiteboards';
const boardUrl = (slug: string) => `${LIST_PATH}/${encodeURIComponent(slug)}`;
const pictureUrl = (slug: string, id: string) => `/api${boardUrl(slug)}/files/${encodeURIComponent(id)}`;

/** The refusal a picture route answered with, as the API client would have thrown it. */
async function pictureError(res: Response): Promise<RequestError> {
  let message = `Request failed: ${res.status}`;
  let code = '';
  try {
    const body = await res.json() as { message?: string; error?: string };
    if (body.message) message = body.message;
    if (body.error) code = body.error;
  } catch { /* non-JSON */ }
  return new RequestError(message, res.status, code);
}

/** A board's picture route pair. Raw bytes, so plain `fetch` with the vault header, as the API
 *  client sends it (`lib/agentDrop.ts` does the same for a dropped file). */
export function boardPictures(slug: string, vault: string | null): BoardPictures {
  const headers = (extra: Record<string, string> = {}) => ({ ...extra, ...(vault ? { 'X-Dreamcontext-Vault': vault } : {}) });
  return new BoardPictures({
    upload: async (id, bytes, mimeType) => {
      const res = await fetch(pictureUrl(slug, id), {
        method: 'POST',
        headers: headers({ 'Content-Type': mimeType }),
        body: bytes as BodyInit,
      });
      if (!res.ok) throw await pictureError(res);
    },
    download: async (id, size): Promise<PictureFile> => {
      const res = await fetch(size === 'small' ? `${pictureUrl(slug, id)}?size=small` : pictureUrl(slug, id), { headers: headers() });
      if (!res.ok) throw await pictureError(res);
      const blob = await res.blob();
      // The server's small copy names the original's size; anything else is the original.
      const w = Number(res.headers.get('X-Picture-Width'));
      const h = Number(res.headers.get('X-Picture-Height'));
      const original = res.headers.get('X-Picture-Copy') === 'small' && w > 0 && h > 0 ? { width: w, height: h } : undefined;
      const dataURL = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return { id, mimeType: blob.type, dataURL, blob, ...(original ? { original } : {}) };
    },
  });
}
const TRASH_PATH = `${LIST_PATH}/trash`;
const restoreUrl = (id: string) => `${TRASH_PATH}/${encodeURIComponent(id)}/restore`;

const LIST_KEY = ['whiteboards'] as const;
const TRASH_KEY = [...LIST_KEY, 'trash'] as const;
const GROUP_ORDER_KEY = [...LIST_KEY, 'group-order'] as const;
const GROUP_ORDER_PATH = `${LIST_PATH}/groups/order`;

export function useWhiteboardList(opts: { enabled?: boolean } = {}) {
  const api = useApi();
  return useQuery({
    queryKey: LIST_KEY,
    queryFn: async () => {
      const res = await api.get<WhiteboardSummary[] | { whiteboards: WhiteboardSummary[] }>(LIST_PATH);
      return Array.isArray(res) ? res : (res.whiteboards ?? []);
    },
    // Off where there is no project to have boards (the launcher's global agent form).
    enabled: opts.enabled ?? true,
  });
}

/**
 * The default board's slug (A15). The server ensures the board exists under the store lock and
 * returns its slug, so two windows opening Control Panel at once never make two boards; the
 * client never creates it itself. `enabled` is off when a deep link already names a board.
 */
export function useDefaultWhiteboard(enabled: boolean) {
  const api = useApi();
  const qc = useQueryClient();
  return useQuery({
    queryKey: [...LIST_KEY, 'default'],
    enabled,
    staleTime: Infinity,
    queryFn: async () => {
      const res = await api.get<{ slug: string }>(`${LIST_PATH}/default`);
      // The call may just have created it: the switcher's list should show it.
      void qc.invalidateQueries({ queryKey: LIST_KEY, exact: true });
      return res.slug;
    },
  });
}

export function useCreateWhiteboard() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; description: string; group?: string }) =>
      api.post<{ slug: string }>(LIST_PATH, input),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: LIST_KEY, exact: true }); },
  });
}

/** A new display name for a board; the slug stays. The tab shows it at once (the list is
 *  patched in place) and the server's answer settles it. */
export function useRenameWhiteboard() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { slug: string; name: string }) =>
      api.patch<{ slug: string; name: string }>(boardUrl(input.slug), { name: input.name }),
    onMutate: ({ slug, name }) => {
      qc.setQueryData<WhiteboardSummary[]>(LIST_KEY, (list) => list?.map((b) => (b.slug === slug ? { ...b, name: name.trim() } : b)));
    },
    onSettled: () => { void qc.invalidateQueries({ queryKey: LIST_KEY, exact: true }); },
  });
}

/** A group move refused or failed: the board, and the server's reason. */
export interface GroupMoveNote { board: string; reason: string; code: string }

/**
 * Move a board into a group (`null` = out of it). The list is patched at once and rolled back
 * on ANY error (a 409 `stale_group` / `owner_grouped`, a deleted board, a busy lock), then
 * re-read; `onRefused` gets a line to show. One move per board at a time (`scope`), so two
 * quick drags reach the server in order. `expectGroup` is always sent (`?? null`): the list
 * leaves an ungrouped board's `group` out, and an `undefined` would silently skip the check.
 */
export function useSetWhiteboardGroup(onRefused?: (note: GroupMoveNote) => void) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { slug: string; group: string | null; expectGroup: string | null | undefined }) =>
      api.patch<{ slug: string; group: string | null }>(boardUrl(input.slug), groupPatchBody(input.group, input.expectGroup)),
    onMutate: async ({ slug, group }) => {
      await qc.cancelQueries({ queryKey: LIST_KEY, exact: true });
      const before = qc.getQueryData<WhiteboardSummary[]>(LIST_KEY);
      qc.setQueryData<WhiteboardSummary[]>(LIST_KEY, (list) => list?.map((b) => (b.slug === slug ? withGroup(b, group) : b)));
      return { before };
    },
    onError: (err, { slug }, ctx) => {
      if (ctx?.before) qc.setQueryData(LIST_KEY, ctx.before);
      const name = ctx?.before?.find((b) => b.slug === slug)?.name ?? slug;
      onRefused?.({ board: name, reason: (err as Error).message, code: err instanceof RequestError ? err.code : '' });
    },
    onSettled: () => { void qc.invalidateQueries({ queryKey: LIST_KEY, exact: true }); },
    mutationKey: ['whiteboard-group'],
    scope: { id: 'whiteboard-group' },
  });
}

/** The PATCH body for a group move: both keys always present. */
export function groupPatchBody(group: string | null, expectGroup: string | null | undefined): { group: string | null; expectGroup: string | null } {
  return { group, expectGroup: expectGroup ?? null };
}

function withGroup(b: WhiteboardSummary, group: string | null): WhiteboardSummary {
  const { group: _old, ...rest } = b;
  return group ? { ...rest, group } : rest;
}

export interface GroupRenameResult { from: string; to: string | null; moved: string[]; skipped: string[]; failed: { slug: string; reason: string }[] }

/**
 * Rename, move or delete a folder. `moved` says where a board in `group` lands (undefined = not
 * in that folder), so a folder's sub-folders move on screen with it (explorerLogic's
 * `movedFolderPath`, the server's rule).
 */
export function useRenameWhiteboardGroup(moved: (group: string, from: string, to: string | null) => string | null | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { from: string; to: string | null }) =>
      api.post<GroupRenameResult>(`${LIST_PATH}/groups/rename`, input),
    onMutate: async ({ from, to }) => {
      await qc.cancelQueries({ queryKey: LIST_KEY, exact: true });
      const before = qc.getQueryData<WhiteboardSummary[]>(LIST_KEY);
      qc.setQueryData<WhiteboardSummary[]>(LIST_KEY, (list) => list?.map((b) => {
        const next = b.group ? moved(b.group, from, to) : undefined;
        return next === undefined ? b : withGroup(b, next);
      }));
      return { before };
    },
    onError: (_err, _input, ctx) => { if (ctx?.before) qc.setQueryData(LIST_KEY, ctx.before); },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: LIST_KEY, exact: true });
      // The server carried the group's place over to its new name.
      void qc.invalidateQueries({ queryKey: GROUP_ORDER_KEY, exact: true });
    },
    mutationKey: ['whiteboard-group'],
    scope: { id: 'whiteboard-group' },
  });
}

/**
 * The explorer's group order (`whiteboards/.groups.json`, synced with the brain like the boards'
 * groups), top first. A failed read is the empty order: groups then sort by name.
 */
/** `whiteboards/.groups.json`: the folder order and the empty folders (synced). */
export interface WhiteboardGroupsFile { order: string[]; empty: string[] }
const NO_GROUPS: WhiteboardGroupsFile = { order: [], empty: [] };

function useWhiteboardGroupsFile<R>(select: (f: WhiteboardGroupsFile) => R) {
  const api = useApi();
  return useQuery({
    queryKey: GROUP_ORDER_KEY,
    queryFn: async (): Promise<WhiteboardGroupsFile> => {
      const r = await api.get<{ order?: string[]; empty?: string[] }>(GROUP_ORDER_PATH);
      return { order: r.order ?? [], empty: r.empty ?? [] };
    },
    select,
  });
}

export function useWhiteboardGroupOrder() {
  return useWhiteboardGroupsFile((f) => f.order);
}

/** The empty folders the owner made (no board in them yet), shared with the team. */
export function useWhiteboardEmptyFolders() {
  return useWhiteboardGroupsFile((f) => f.empty);
}

/** Store a new group order; shown at once, rolled back if the write fails. */
export function useSetWhiteboardGroupOrder() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (order: string[]) => api.put<{ order: string[] }>(GROUP_ORDER_PATH, { order }),
    onMutate: async (order) => {
      await qc.cancelQueries({ queryKey: GROUP_ORDER_KEY, exact: true });
      const before = qc.getQueryData<WhiteboardGroupsFile>(GROUP_ORDER_KEY);
      qc.setQueryData<WhiteboardGroupsFile>(GROUP_ORDER_KEY, { ...(before ?? NO_GROUPS), order });
      return { before };
    },
    onError: (_err, _order, ctx) => { qc.setQueryData(GROUP_ORDER_KEY, ctx?.before ?? NO_GROUPS); },
    onSettled: () => { void qc.invalidateQueries({ queryKey: GROUP_ORDER_KEY, exact: true }); },
    scope: { id: 'whiteboard-group-order' },
  });
}

/** Make an empty folder (`add`) or forget one with the empty folders in it (`remove`); shown at once. */
export function useEditEmptyFolder() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (edit: { add: string } | { remove: string }) => api.post<{ empty: string[] }>(`${LIST_PATH}/groups/empty`, edit),
    onMutate: async (edit) => {
      await qc.cancelQueries({ queryKey: GROUP_ORDER_KEY, exact: true });
      const before = qc.getQueryData<WhiteboardGroupsFile>(GROUP_ORDER_KEY);
      const cur = before ?? NO_GROUPS;
      const fold = (x: string) => x.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ı/g, 'i');
      const empty = 'add' in edit
        ? (cur.empty.some((g) => fold(g) === fold(edit.add)) ? cur.empty : [...cur.empty, edit.add])
        : cur.empty.filter((g) => fold(g) !== fold(edit.remove) && !fold(g).startsWith(`${fold(edit.remove)}/`));
      qc.setQueryData<WhiteboardGroupsFile>(GROUP_ORDER_KEY, { ...cur, empty });
      return { before };
    },
    onError: (_err, _edit, ctx) => { qc.setQueryData(GROUP_ORDER_KEY, ctx?.before ?? NO_GROUPS); },
    onSettled: () => { void qc.invalidateQueries({ queryKey: GROUP_ORDER_KEY, exact: true }); },
    scope: { id: 'whiteboard-group-order' },
  });
}

export function useDeleteWhiteboard() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) => api.del<unknown>(boardUrl(slug)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: LIST_KEY, exact: true });
      void qc.invalidateQueries({ queryKey: TRASH_KEY });
    },
  });
}

/** One row of `GET /api/whiteboards/trash` (mirrors `TrashedWhiteboard` in src/lib/whiteboards/store.ts). */
export interface TrashedWhiteboard {
  id: string;
  slug: string;
  name: string;
  elements: number;
  deletedAt: string;
}

/** Deleted boards, newest first. They sit in a gitignored trash on this machine only. */
export function useWhiteboardTrash() {
  const api = useApi();
  return useQuery({
    queryKey: TRASH_KEY,
    queryFn: async () => (await api.get<{ trash: TrashedWhiteboard[] }>(TRASH_PATH)).trash ?? [],
  });
}

export function useRestoreWhiteboard() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.post<{ slug: string }>(restoreUrl(id), {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: LIST_KEY, exact: true });
      void qc.invalidateQueries({ queryKey: TRASH_KEY });
    },
  });
}

export type WhiteboardLoad =
  | { kind: 'loading' }
  | { kind: 'ready'; name: string; description: string; scene: WhiteboardScene; rev: string }
  /** D12: the file does not parse. Read-only card; nothing is ever written over it. */
  | { kind: 'corrupt'; reason: string; file: string }
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

/**
 * One open board: its first load, then the save + poll loop (D5, D11) for as long as it is
 * mounted. The loop itself lives in `whiteboardSaveLoop.ts`; this wires it to the API, the
 * canvas handle and the page's lifecycle (visibility, pagehide, unmount).
 */
/** `keepView`: false for a second view of the board (a chat's panel), whose fitted view is never
 *  kept as where the owner left the board (the page reopens where HE left it). */
/** `openAt: 'readable'` (Studio's flow canvas): a board too wide to read whole opens fitted to its width, top first.
 *  `openAt: 'start'` (the Whiteboard page): such a board opens at its beginning, at reading size. */
export function useWhiteboardEditor(slug: string, keepView = true, openAt: BoardOpenAt = 'fit') {
  const api = useApi();
  const qc = useQueryClient();
  const { isActive, vault } = useVault();
  const [load, setLoad] = useState<WhiteboardLoad>({ kind: 'loading' });
  // Bumped by `retry`: a failed first load (a timeout on a busy Mac) is asked for again on a tap.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const [saveState, setSaveState] = useState<SaveState>({ kind: 'saved' });
  const [bytes, setBytes] = useState<number | null>(null);
  /** The board its design themes come from (frontmatter, atomik zincir): the canvas draws its cards in them. */
  const [themeFrom, setThemeFrom] = useState<string | null>(null);
  const canvasRef = useRef<WhiteboardCanvasApi | null>(null);
  const loopRef = useRef<WhiteboardSaveLoop<unknown> | null>(null);
  // The board's pictures: bytes go up before the save that first carries them, and come down
  // for every picture the page lacks (boardPictures.ts).
  const pictures = useMemo(() => boardPictures(slug, vault), [slug, vault]);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  // Under the expanded Chat the page board stays mounted but stops its rev poll (C6); a write
  // signal that lands meanwhile is kept and applied when the cover lifts.
  const covered = usePageCovered();
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  // The one-time fit on open. This hook lives exactly as long as one board is open (the page
  // keys the editor on the slug), so "once per hook" is "once per board open".
  const fittedRef = useRef(false);
  /** Set once the open has placed the board (restored, fitted, or nothing to fit): only then is
   *  the view the owner's, worth keeping. A save before it would keep the pre-fit view. */
  const placedRef = useRef(false);
  /** `placedRef` for rendering: the canvas carries `data-loading` until the open has placed the
   *  board (tek-kenar C1 delta 2), so a project prepared out of sight never shows it unplaced. */
  const [placed, setPlaced] = useState(false);
  const cancelFitRef = useRef<(() => void) | null>(null);
  const expectContentRef = useRef(false);
  // Where the owner left this board (boardPlace.ts): kept on every poll tick and on close, put
  // back on open instead of the fit.
  const vaultRef = useRef(vault);
  vaultRef.current = vault;
  const saveViewport = useCallback(() => {
    const v = vaultRef.current;
    const canvas = canvasRef.current;
    if (!keepView || !v || !canvas || !placedRef.current) return;
    const st = canvas.excalidraw.getAppState();
    if (!(st.width > 0 && st.height > 0)) return;
    writeViewport(v, slug, { scrollX: st.scrollX, scrollY: st.scrollY, zoom: st.zoom.value, ...(openAt === 'start' ? { chosen: true as const } : {}) });
  }, [slug, keepView, openAt]);

  useEffect(() => {
    let cancelled = false;
    setLoad({ kind: 'loading' });
    setSaveState({ kind: 'saved' });
    setBytes(null);
    api.get<WhiteboardDoc>(boardUrl(slug)).then(
      (doc) => {
        if (cancelled) return;
        expectContentRef.current = Array.isArray(doc.elements)
          && doc.elements.some((el) => !(el as { isDeleted?: boolean } | null)?.isDeleted);
        if (Array.isArray(doc.elements)) pictures.markStored(liveFileIds(doc.elements));
        setBytes(typeof doc.bytes === 'number' ? doc.bytes : null);
        setThemeFrom(typeof doc.themeFrom === 'string' ? doc.themeFrom : null);
        if (vault) {
          adoptBoardCards(vault, slug, agentCardsOf(doc.elements));
        }
        setLoad({
          kind: 'ready',
          name: doc.name || slug,
          description: doc.description ?? '',
          scene: { elements: Array.isArray(doc.elements) ? doc.elements : [], appState: doc.appState },
          rev: doc.rev,
        });
      },
      (err: unknown) => {
        if (cancelled) return;
        if (vault) adoptBoardCards(vault, slug, []);
        const status = err instanceof RequestError ? err.status : undefined;
        if (status === 422) setLoad({ kind: 'corrupt', reason: reasonOf(err), file: whiteboardFilePath(slug) });
        else if (status === 404) setLoad({ kind: 'missing' });
        else setLoad({ kind: 'error', message: reasonOf(err) });
      },
    );
    return () => { cancelled = true; };
  }, [api, slug, vault, pictures, attempt]);

  const ready = load.kind === 'ready' ? load : null;

  useEffect(() => {
    if (!ready) return;
    const url = boardUrl(slug);
    // What disk holds, so a save sends only what changed (whiteboardDelta.ts).
    const disk = new DeltaSaver(
      (body) => api.put<{ rev: string; elements?: unknown[] }>(url, body),
      ready.scene.elements,
      ready.rev,
    );
    // The same board open elsewhere in this window (the page and a chat's panel): each write
    // here makes the others poll now, and theirs make this one poll (boardWriteSignal.ts).
    const writeKey = boardWriteKey(vault, slug);
    const follow = followBoardWrites(writeKey, () => {
      // Covered: the uncover poll below reads it.
      if (visible()) void loop.poll();
    });
    const loop = new WhiteboardSaveLoop<unknown>({
      snapshot: () => {
        const canvas = canvasRef.current;
        if (!canvas) return null;
        pictures.remember(canvas.excalidraw.getFiles());
        return { elements: canvas.getElements(), version: canvas.getSceneVersion() };
      },
      put: async (elements) => {
        // A picture's bytes are on disk before the element naming them is: no window ever
        // loads a board whose picture is not there yet. One refused for good leaves the scene.
        const refused = await pictures.uploadPending(elements);
        let out = elements;
        if (refused.length) {
          const ids = new Set(refused);
          out = elements.filter((el) => !isPictureOf(el, ids));
          canvasRef.current?.dropPictures(refused, pictures.refusal(refused[0]!) ?? '');
        }
        const res = await disk.save(out) as { rev: string; elements?: unknown[] };
        announceBoardWrite(writeKey, follow.id);
        return res;
      },
      getRev: async () => {
        const res = await api.get<{ rev: string; bytes?: number; boards?: string[]; commentsRev?: string; libs?: Record<string, string> }>(`${url}/rev`);
        if (typeof res.bytes === 'number') setBytes(res.bytes);
        // A design library this board uses changed (edited, trashed, restored): that one refetches.
        syncLibraryRevs(qc, vault, res.libs);
        // Comments changed elsewhere (the CLI, an agent, a teammate): the pins follow.
        noteCommentsRev(qc, slug, res.commentsRev);
        // A board deleted or made elsewhere: the list (tabs, All boards, explorer) follows now,
        // not at its next slow refresh (whiteboardListSync.ts).
        if (listIsStale(qc.getQueryData<WhiteboardSummary[]>(LIST_KEY), res.boards)) {
          void qc.invalidateQueries({ queryKey: LIST_KEY, exact: true });
        }
        return res.rev;
      },
      getScene: async (): Promise<SceneResponse> => {
        const token = disk.beginRead();
        const doc = await api.get<WhiteboardDoc>(url);
        const elements = Array.isArray(doc.elements) ? doc.elements : [];
        // A theme source set or cleared elsewhere (the CLI) follows with the scene.
        setThemeFrom(typeof doc.themeFrom === 'string' ? doc.themeFrom : null);
        disk.sawDisk(elements, doc.rev, token);
        return { rev: doc.rev, elements };
      },
      // The whole file each time; what disk purged since (old tombstones) leaves the scene too.
      applyRemote: (elements) => canvasRef.current?.applyRemoteElements(elements, disk.ids.takeGone()),
      onState: setSaveState,
    // What is on disk, signed like the snapshots: an open that changes nothing saves nothing.
    }, ready.rev, sceneSignature(ready.scene.elements));
    loopRef.current = loop;

    const visible = () => document.visibilityState === 'visible' && isActiveRef.current && !coveredRef.current;
    const interval = window.setInterval(() => {
      if (!visible()) return;
      void loop.poll();
      saveViewport();
    }, POLL_INTERVAL_MS);
    // Hidden or closing: the last view is kept too, not only the one at the last poll tick.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') { saveViewport(); loop.flush(); }
      else if (visible()) void loop.poll();
    };
    const onPageHide = () => { saveViewport(); loop.flush(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      follow.stop();
      loop.dispose();
      if (loopRef.current === loop) loopRef.current = null;
    };
  }, [api, qc, slug, vault, ready, saveViewport, pictures]);

  // The cover starting: what is drawn is saved now (as on a hidden tab), the view kept. The cover
  // lifting: one poll, so what moved underneath (a chat's write, the CLI) lands; scene and scroll
  // were never torn down.
  const wasCoveredRef = useRef(covered);
  useEffect(() => {
    const was = wasCoveredRef.current;
    wasCoveredRef.current = covered;
    const loop = loopRef.current;
    if (!loop || was === covered) return;
    if (covered) { saveViewport(); loop.flush(); return; }
    if (document.visibilityState === 'visible' && isActiveRef.current) void loop.poll();
  }, [covered, saveViewport]);

  // The open board itself is gone (deleted elsewhere, or never there): the list drops it too.
  const gone = boardIsGone(load, saveState);
  const goneFromDisk = load.kind === 'missing' || saveState.kind === 'deleted';
  useEffect(() => {
    if (goneFromDisk) void qc.invalidateQueries({ queryKey: LIST_KEY, exact: true });
  }, [qc, goneFromDisk]);

  // The final save on close runs in a LAYOUT cleanup: on unmount React runs this component's
  // layout cleanups before it unmounts the children, so the canvas (and its scene) is still
  // there. A passive cleanup runs after Excalidraw has already swapped in an empty Scene. The
  // passive cleanup above still disposes (a no-op by then) and clears the timers.
  useLayoutEffect(() => () => { loopRef.current?.dispose(); }, []);

  // A hidden project instance stops polling; coming back polls at once.
  useEffect(() => {
    if (isActive && document.visibilityState === 'visible') void loopRef.current?.poll();
  }, [isActive]);

  /** A board chip's click (lib/boardElementFocus): bring the elements it names into view. */
  const showRequested = useCallback((x: WhiteboardCanvasApi['excalidraw']): boolean => {
    const ids = takeElementFocus(vaultRef.current, slug);
    const targets = ids ? x.getSceneElements().filter((el) => ids.includes(el.id)) : [];
    if (!targets.length) return false;
    x.scrollToContent(targets, { fitToViewport: true, viewportZoomFactor: 0.8, maxZoom: 1, minZoom: 0.1, animate: false, canvasOffsets: FIT_INSETS });
    return true;
  }, [slug]);
  useEffect(() => onElementFocus(vault, slug, () => {
    const canvas = canvasRef.current;
    if (canvas && placedRef.current) showRequested(canvas.excalidraw);
  }), [vault, slug, showRequested]);

  const onApi = useCallback((canvas: WhiteboardCanvasApi | null) => {
    // The canvas is going away: last chance to send what it holds, before the handle is gone.
    if (!canvas) {
      saveViewport();
      loopRef.current?.flush();
      cancelFitRef.current?.();
      cancelFitRef.current = null;
      // A fit cancelled before it placed the board runs again on the next canvas (a remount).
      if (!placedRef.current) fittedRef.current = false;
    }
    // A second canvas before the open placed the board (the first Excalidraw was torn down
    // under it, e.g. a dev double mount): the fit waiting on the dead one moves to this one,
    // else it waits on an empty scene and gives up, and the board opens at 100%.
    if (canvas && canvas !== canvasRef.current && fittedRef.current && !placedRef.current) {
      cancelFitRef.current?.();
      cancelFitRef.current = null;
      fittedRef.current = false;
    }
    canvasRef.current = canvas;
    // Fit the content once, when the canvas is sized and the scene is in: opening Control
    // Panel, switching boards and a deep link all land centred. Never again for this open.
    if (canvas && !fittedRef.current) {
      fittedRef.current = true;
      const x = canvas.excalidraw;
      cancelFitRef.current = fitWhenReady({
        settled: () => { placedRef.current = true; setPlaced(true); },
        viewportReady: () => {
          const { width, height } = x.getAppState();
          return width > 0 && height > 0;
        },
        liveCount: () => x.getSceneElements().length,
        // Back where the owner left this board; else fit a big board, and centre a small one
        // at 100% rather than blowing one card up to 30x.
        fit: () => {
          // Opened from a library link ("UI Kit ›"): show that master, not where the board was left.
          const focus = takeMasterFocus(vaultRef.current, slug);
          const target = focus ? x.getSceneElements().find((el) => {
            const dc = (el.customData as { dc?: { master?: { name?: unknown } } } | undefined)?.dc;
            return designRoleOf(el) === 'master' && dc?.master?.name === focus;
          }) : undefined;
          if (target) {
            x.scrollToContent([target], { fitToViewport: true, viewportZoomFactor: 0.8, maxZoom: 1, minZoom: 0.1, animate: false, canvasOffsets: FIT_INSETS });
            x.updateScene({ appState: { selectedElementIds: { [target.id]: true } } as never });
            return;
          }
          if (showRequested(x)) return;
          const saved = vaultRef.current ? readViewport(vaultRef.current, slug) : null;
          const st = x.getAppState();
          if (saved && keepsSavedView(saved, openAt) && viewportShowsAny(saved, st.width, st.height, x.getSceneElements())) {
            x.updateScene({ appState: { scrollX: saved.scrollX, scrollY: saved.scrollY, zoom: { value: saved.zoom as never } } });
            return;
          }
          const top = openAt === 'readable' ? readableTopView(x.getSceneElements(), st.width, st.height, FIT_INSETS)
            : openAt === 'start' ? readingStartView(x.getSceneElements(), st.width, st.height, FIT_INSETS) : null;
          if (top) {
            x.updateScene({ appState: { scrollX: top.scrollX, scrollY: top.scrollY, zoom: { value: top.zoom as never } } });
            return;
          }
          x.scrollToContent(undefined, {
            fitToViewport: true, viewportZoomFactor: 0.9, maxZoom: 1, minZoom: 0.1, animate: false,
            canvasOffsets: FIT_INSETS,
          });
        },
      }, expectContentRef.current);
    }
  }, [slug, saveViewport, showRequested, openAt]);

  const onSceneChange = useCallback((elements: readonly unknown[]) => {
    // Hand the loop the changed scene itself: if the board closes before the debounce fires,
    // this is what the final save sends, whatever the torn-down canvas reads by then.
    const canvas = canvasRef.current;
    if (canvas) pictures.remember(canvas.excalidraw.getFiles());
    const version = canvas ? canvas.getSceneVersion() : sceneSignature(elements);
    loopRef.current?.notifyChange({ elements, version });
  }, [pictures]);

  /** Download the scene held in memory as an `.excalidraw` file: the way out when a save is
   *  refused for good or the board was deleted under us. */
  const exportFile = useCallback(async (): Promise<ExportNote | null> => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const elements = canvas.getElements().filter((el) => !(el as { isDeleted?: boolean }).isDeleted);
    // The pictures go along, as Excalidraw writes them, so the file opens whole anywhere: each
    // one held as its small copy comes down whole first (boardPictures.ts).
    const ids = liveFileIds(elements);
    await pictures.ensureFull(ids, (f) => putOriginal(canvas.excalidraw.getFiles() as Record<string, unknown>, f));
    // A picture still held small would leave the board as its small copy: say so, never export it.
    if (pictures.anySmall(ids)) return { text: 'Some pictures could not be loaded in full. Try again.' };
    const held = canvas.excalidraw.getFiles();
    const files = Object.fromEntries(ids.flatMap((id) => (held[id] ? [[id, held[id]]] : [])));
    const file = {
      type: 'excalidraw',
      version: 2,
      source: 'dreamcontext',
      elements,
      appState: { viewBackgroundColor: '#ffffff' },
      files,
    };
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    try {
      return deliveredNote(await deliverDownload(blob, `${slug}.excalidraw`));
    } catch (err) {
      return { text: reasonOf(err) };
    }
  }, [slug, pictures]);

  /** `gone`: the board is gone and closing it loses nothing (whiteboardListSync.ts): the page
   *  closes its tab and moves on. */
  /** Send what the board holds now (the writing field, before it hands a message over). */
  const flush = useCallback(() => { loopRef.current?.flush(); }, []);
  /** Send what the board holds now and wait for it to land (the Sync button, before it syncs). */
  const flushAndWait = useCallback(async () => { await loopRef.current?.flushAndWait(); }, []);
  /** Read the board from disk now (after a sync brought a teammate's drawing in). */
  const refresh = useCallback(async () => { await loopRef.current?.poll(); }, []);
  return { load, saveState, bytes, gone, onApi, onSceneChange, exportFile, pictures, flush, flushAndWait, refresh, retry, placed, themeFrom };
}
