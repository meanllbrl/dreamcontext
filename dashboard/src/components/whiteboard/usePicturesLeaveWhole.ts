import { useCallback, useRef, type RefObject } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { putOriginal, type BoardPictures } from './boardPictures';
import { exitPictureIds, exportDialogOpen, findExcalidrawApp, guardExits } from './pictureExits';

interface AppStateLike {
  selectedElementIds?: Readonly<Record<string, boolean>>;
  openDialog?: unknown;
}

/** What the owner is told when an exit waits for its pictures. */
export const PICTURES_LOADING_NOTE = 'Pictures are still loading in full. Try again in a moment.';

export interface PicturesLeaveWhole {
  /** The call `handleChange` makes with each appState: fetches ahead. Cheap when nothing is small. */
  onAppState: (elements: readonly unknown[], appState: AppStateLike) => void;
  /** Put the guard on this board's own Excalidraw; returns its undo. Until it is on (and if it
   *  cannot be), the board asks for no small copies, so nothing can leave small. */
  guard: () => () => void;
}

/**
 * A picture the canvas draws from its small copy still LEAVES the board whole (task: a board's
 * pictures come small, 2026-11-25):
 *  - every exit of THIS board (copy, cut, copy as PNG or SVG, save to disk, the export dialog) is
 *    held while a picture it carries is small, in the board's own Excalidraw (pictureExits.ts):
 *    it does nothing, the owner is told to try again, and its originals are fetched. Never
 *    replayed later: a clipboard write outside the owner's gesture is refused by WebKit;
 *  - the originals are fetched ahead of an exit: the selected pictures (a frame's children too)
 *    the moment they are selected, every picture when an export dialog opens. Nothing else (a
 *    right-click, a menu, help) fetches them: a big board stays light.
 */
export function usePicturesLeaveWhole(
  apiRef: RefObject<ExcalidrawImperativeAPI | null>,
  picturesRef: RefObject<BoardPictures | undefined>,
  wrapRef: RefObject<HTMLElement | null>,
): PicturesLeaveWhole {
  const ensure = useCallback((ids: readonly string[]): Promise<void> => {
    const api = apiRef.current;
    const store = picturesRef.current;
    if (!api || !store || !store.anySmall(ids)) return Promise.resolve();
    return store.ensureFull(ids, (f) => putOriginal(api.getFiles() as Record<string, unknown>, f));
  }, [apiRef, picturesRef]);

  const exportOpen = useRef(false);
  const onAppState = useCallback((elements: readonly unknown[], appState: AppStateLike) => {
    const store = picturesRef.current;
    if (!store) return;
    const open = exportDialogOpen(appState.openDialog);
    if (open && !exportOpen.current) void ensure(exitPictureIds(elements, undefined, 'board'));
    exportOpen.current = open;
    const sel = appState.selectedElementIds;
    if (!sel || !Object.keys(sel).length) return;
    const ids = exitPictureIds(elements, sel, 'selection');
    if (ids.length) void ensure(ids);
  }, [ensure, picturesRef]);

  const guard = useCallback((): (() => void) => {
    const store = picturesRef.current;
    const app = findExcalidrawApp(wrapRef.current?.querySelector('.excalidraw') ?? null);
    if (!store || !app) {
      if (!app) console.warn('whiteboard: the exit guard could not be put on; pictures come whole');
      return () => {};
    }
    const undo = guardExits(app, (ids) => {
      if (!store.anySmall(ids)) return false;
      void ensure(ids);
      apiRef.current?.setToast({ message: PICTURES_LOADING_NOTE, closable: true, duration: 3000 });
      return true;
    });
    store.allowSmall(true);
    return () => { store.allowSmall(false); undo(); };
  }, [apiRef, picturesRef, wrapRef, ensure]);

  return { onAppState, guard };
}
