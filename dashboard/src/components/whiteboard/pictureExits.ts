import { liveFileIds } from './boardPictures';

/**
 * The ways pictures leave a board in Excalidraw 0.18 (task: a board's pictures come small,
 * 2026-11-25). Each reads the bytes the canvas holds (`app.files`) the moment it runs, so one that
 * runs while a picture it carries is still its small copy would carry the copy.
 *
 * They are held in ONE place: the board's own Excalidraw. Every exit is an action run by that
 * board's ActionManager (a key through its registry, the palette, the context menu and the DOM
 * copy and cut through `executeAction`), or the export dialog's image buttons (`onExportImage`).
 * {@link guardExits} wraps exactly those on the board's own App, so an exit is judged by what
 * Excalidraw runs, whatever started it, and a board never judges another's.
 *
 * `selection`: what is selected (a frame brings its children), nothing when nothing is (copy,
 * cut). `selection-or-board`: the same, the whole board when nothing is selected (copy as PNG or
 * SVG). `board`: every picture (save to disk).
 *
 * No React and no Excalidraw import, so root vitest runs it as it is.
 */
export type ExitScope = 'selection' | 'selection-or-board' | 'board';

/** Excalidraw's actions that take pictures off the board (they read `app.files`), by name.
 *  tests/unit/whiteboard-picture-exits.test.ts reads Excalidraw itself to keep this whole. */
export const EXIT_ACTIONS: Readonly<Record<string, ExitScope>> = {
  copy: 'selection',
  cut: 'selection',
  copyAsPng: 'selection-or-board',
  copyAsSvg: 'selection-or-board',
  saveFileToDisk: 'board',
  saveToActiveFile: 'board',
};

/**
 * The pictures an exit carries: the selected elements and the children of a selected frame;
 * the whole board for `board`, and for `selection-or-board` when nothing is selected.
 */
export function exitPictureIds(
  elements: readonly unknown[],
  selected: Readonly<Record<string, boolean>> | undefined,
  scope: ExitScope,
): string[] {
  const ids = Object.keys(selected ?? {}).filter((id) => selected![id]);
  if (scope === 'board' || (ids.length === 0 && scope === 'selection-or-board')) return liveFileIds(elements);
  if (ids.length === 0) return [];
  const chosen = new Set(ids);
  return liveFileIds(elements.filter((raw) => {
    const el = raw as { id?: unknown; frameId?: unknown } | null;
    return !!el && (chosen.has(el.id as string) || (typeof el.frameId === 'string' && chosen.has(el.frameId)));
  }));
}

/** Whether the canvas has an export dialog open (its buttons export every picture). */
export function exportDialogOpen(openDialog: unknown): boolean {
  const name = (openDialog as { name?: unknown } | null)?.name;
  return name === 'imageExport' || name === 'jsonExport';
}

interface AppStateLike { selectedElementIds?: Readonly<Record<string, boolean>> }
interface ActionLike {
  name: string;
  perform: (elements: readonly unknown[], appState: AppStateLike, value: unknown, app: unknown) => unknown;
}
interface ActionManagerLike {
  actions: Record<string, ActionLike>;
  executeAction: (action: ActionLike, source?: string, value?: unknown) => unknown;
}
/** The part of Excalidraw's App class the guard touches. */
export interface ExcalidrawAppLike {
  actionManager: ActionManagerLike;
  onExportImage: (type: string, elements: readonly unknown[], opts: unknown) => Promise<unknown>;
}

function isApp(node: unknown): node is ExcalidrawAppLike {
  const am = (node as { actionManager?: Partial<ActionManagerLike> } | null)?.actionManager;
  return !!am && typeof am.executeAction === 'function' && !!am.actions && typeof am.actions === 'object'
    && typeof (node as { onExportImage?: unknown }).onExportImage === 'function';
}

/**
 * The Excalidraw App that renders `container` (its `.excalidraw` element), found through React's
 * own record of the element. Null when it is not there (another Excalidraw version): the board
 * then asks for no small copies at all (WhiteboardCanvas), so nothing can leave small.
 */
export function findExcalidrawApp(container: Element | null): ExcalidrawAppLike | null {
  if (!container) return null;
  const key = Object.keys(container).find((k) => k.startsWith('__reactFiber$'));
  let fiber = key ? (container as unknown as Record<string, { stateNode?: unknown; return?: unknown } | undefined>)[key] : undefined;
  for (let depth = 0; fiber && depth < 50; depth += 1) {
    if (isApp(fiber.stateNode)) return fiber.stateNode;
    fiber = fiber.return as typeof fiber;
  }
  return null;
}

/** True when the exit carrying `pictureIds` must not run now (one of them is still small). */
export type HoldExit = (pictureIds: string[]) => boolean;

const GUARD = Symbol.for('dreamcontext.pictureExits');

/**
 * Hold every exit of this board while a picture it carries is small: its exit actions are
 * replaced in the board's registry (keys), `executeAction` runs the registered one for an exit
 * name (palette, context menu, copy and cut), and the export dialog's image buttons are wrapped.
 * A held exit does nothing (`hold` tells the owner and fetches the originals). Returns the undo.
 */
export function guardExits(app: ExcalidrawAppLike, hold: HoldExit): () => void {
  const am = app.actionManager;
  const marked = am as unknown as Record<symbol, (() => void) | undefined>;
  marked[GUARD]?.();
  const saved: [string, ActionLike][] = [];
  for (const [name, scope] of Object.entries(EXIT_ACTIONS)) {
    const action = am.actions[name];
    if (!action) continue;
    saved.push([name, action]);
    am.actions[name] = {
      ...action,
      perform: (elements, appState, value, owner) => (
        hold(exitPictureIds(elements, appState?.selectedElementIds, scope)) ? false : action.perform(elements, appState, value, owner)
      ),
    };
  }
  const execute = am.executeAction;
  am.executeAction = (action, source, value) => {
    const own = action && Object.prototype.hasOwnProperty.call(EXIT_ACTIONS, action.name) ? am.actions[action.name] ?? action : action;
    return execute.call(am, own, source, value);
  };
  const exportImage = app.onExportImage;
  app.onExportImage = async (type, elements, opts) => {
    if (hold(liveFileIds(elements))) return undefined;
    return exportImage(type, elements, opts);
  };
  const undo = () => {
    if (marked[GUARD] !== undo) return;
    for (const [name, action] of saved) am.actions[name] = action;
    am.executeAction = execute;
    app.onExportImage = exportImage;
    delete marked[GUARD];
  };
  marked[GUARD] = undo;
  return undo;
}
