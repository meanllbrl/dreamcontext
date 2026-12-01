/**
 * The ways pictures leave a board (dashboard/src/components/whiteboard/pictureExits.ts): every
 * exit is held in the board's own Excalidraw, judged by the action Excalidraw runs, so one that
 * would carry a picture's small copy does nothing until the originals are in.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EXIT_ACTIONS, exitPictureIds, exportDialogOpen, findExcalidrawApp, guardExits, type ExcalidrawAppLike,
} from '../../dashboard/src/components/whiteboard/pictureExits';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const img = (id: string, fileId: string, extra: Record<string, unknown> = {}) => ({ id, type: 'image', fileId, ...extra });

describe('Excalidraw: every action that takes pictures off the board is an exit', () => {
  // Read the Excalidraw the dashboard ships: an action whose body reads `app.files`, or runs
  // another exit's perform (cut runs copy), takes the canvas's picture bytes with it.
  const dist = readFileSync(join(__dirname, '../../dashboard/node_modules/@excalidraw/excalidraw/dist/dev/index.js'), 'utf8');
  const blocks = [...dist.matchAll(/var (action\w+) = register\(\{\s*name: "(\w+)"([\s\S]*?)\n\}\);/g)]
    .map((m) => ({ variable: m[1]!, name: m[2]!, body: m[3]! }));

  it('finds the actions (the reading still matches this Excalidraw)', () => {
    expect(blocks.length).toBeGreaterThan(50);
    expect(blocks.map((b) => b.name)).toContain('copy');
  });

  it('each one is guarded; loadScene only hands the files back on a failed load', () => {
    const readers = new Set(blocks.filter((b) => b.body.includes('app.files')).map((b) => b.name));
    for (let grew = true; grew;) {
      grew = false;
      for (const b of blocks) {
        if (readers.has(b.name)) continue;
        if (blocks.some((o) => readers.has(o.name) && b.body.includes(`${o.variable}.perform(`))) { readers.add(b.name); grew = true; }
      }
    }
    readers.delete('loadScene');
    expect([...readers].sort()).toEqual(Object.keys(EXIT_ACTIONS).sort());
  });

  it('the export dialog\'s image buttons go through the App\'s onExportImage', () => {
    expect(dist).toMatch(/__publicField\(this, "onExportImage", async \(type, elements, opts\) =>/);
    expect(dist).toMatch(/onExportImage: this\.onExportImage/);
    // The DOM copy and cut run the copy and cut actions through executeAction.
    expect(dist).toMatch(/this\.actionManager\.executeAction\(actionCut, "keyboard", event\)/);
    expect(dist).toMatch(/this\.actionManager\.executeAction\(actionCopy, "keyboard", event\)/);
  });
});

function fakeApp() {
  const ran: string[] = [];
  const action = (name: string) => ({ name, perform: () => { ran.push(name); return { done: name }; } });
  const actions: Record<string, ReturnType<typeof action>> = {};
  for (const name of [...Object.keys(EXIT_ACTIONS), 'undo']) actions[name] = action(name);
  const module = { copy: actions.copy!, copyAsPng: actions.copyAsPng!, undo: actions.undo! };
  const am = {
    actions,
    executeAction(a: { name: string; perform: (...x: unknown[]) => unknown }, _source?: string, value?: unknown) {
      return a.perform(scene, state, value, app);
    },
    handleKeyDown(name: string) {
      const a = this.actions[name]!;
      return a.perform(scene, state, null, app);
    },
  };
  const app = {
    actionManager: am,
    onExportImage: async (type: string) => { ran.push(`export:${type}`); return 'file'; },
  };
  const scene = [img('i1', A), img('i2', B)];
  const state: { selectedElementIds: Record<string, boolean> } = { selectedElementIds: { i1: true } };
  return { app, am, module, ran, scene, state };
}

describe('guardExits', () => {
  it('holds a key, a palette or menu run and an export that would carry a small picture', async () => {
    const f = fakeApp();
    const asked: string[][] = [];
    guardExits(f.app as unknown as ExcalidrawAppLike, (ids) => { asked.push(ids); return ids.includes(A); });
    // Key path: the registry.
    expect(f.am.handleKeyDown('cut')).toBe(false);
    // Palette, context menu, DOM copy: executeAction with Excalidraw's own module action.
    expect(f.am.executeAction(f.module.copy)).toBe(false);
    f.state.selectedElementIds = {};
    expect(f.am.executeAction(f.module.copyAsPng)).toBe(false);
    expect(await f.app.onExportImage('png', [img('i1', A)], {})).toBeUndefined();
    expect(f.ran).toEqual([]);
    expect(asked).toEqual([[A], [A], [A, B], [A]]);
  });

  it('lets every exit run when nothing it carries is small, and never judges another action', async () => {
    const f = fakeApp();
    const asked: string[][] = [];
    guardExits(f.app as unknown as ExcalidrawAppLike, (ids) => { asked.push(ids); return false; });
    f.am.handleKeyDown('saveFileToDisk');
    f.am.executeAction(f.module.copy);
    f.am.executeAction(f.module.undo);
    expect(await f.app.onExportImage('svg', [img('i2', B)], {})).toBe('file');
    expect(f.ran).toEqual(['saveFileToDisk', 'copy', 'undo', 'export:svg']);
    expect(asked).toEqual([[A, B], [A], [B]]);
  });

  it('a second guard replaces the first, and the undo puts Excalidraw back as it was', async () => {
    const f = fakeApp();
    const before = { ...f.am.actions };
    const execute = f.am.executeAction;
    const exportImage = f.app.onExportImage;
    guardExits(f.app as unknown as ExcalidrawAppLike, () => true);
    const undo = guardExits(f.app as unknown as ExcalidrawAppLike, () => false);
    f.am.executeAction(f.module.copy);
    expect(f.ran).toEqual(['copy']);
    undo();
    expect(f.am.actions).toEqual(before);
    expect(f.am.executeAction).toBe(execute);
    expect(f.app.onExportImage).toBe(exportImage);
  });
});

describe('findExcalidrawApp', () => {
  it('walks React\'s record of the element up to the App', () => {
    const f = fakeApp();
    const el = { '__reactFiber$x1': { stateNode: el0(), return: { stateNode: null, return: { stateNode: f.app, return: null } } } };
    expect(findExcalidrawApp(el as unknown as Element)).toBe(f.app);
  });

  it('is null for an element React did not render, or no App above it', () => {
    expect(findExcalidrawApp(null)).toBeNull();
    expect(findExcalidrawApp({} as Element)).toBeNull();
    expect(findExcalidrawApp({ '__reactFiber$x': { stateNode: {}, return: null } } as unknown as Element)).toBeNull();
  });
});
function el0() { return { tagName: 'DIV' }; }

describe('exitPictureIds', () => {
  const scene = [img('i1', A), img('i2', B, { frameId: 'f' }), { id: 'f', type: 'frame' }, img('i3', C), img('i4', C, { isDeleted: true })];

  it('a selection carries its pictures and a selected frame its children', () => {
    expect(exitPictureIds(scene, { i1: true }, 'selection')).toEqual([A]);
    expect(exitPictureIds(scene, { f: true }, 'selection')).toEqual([B]);
    expect(exitPictureIds(scene, { i1: true, i3: false }, 'selection')).toEqual([A]);
  });

  it('nothing selected: a copy carries nothing, a copy as image the whole board', () => {
    expect(exitPictureIds(scene, {}, 'selection')).toEqual([]);
    expect(exitPictureIds(scene, undefined, 'selection-or-board')).toEqual([A, B, C]);
  });

  it('the board scope is every live picture, whatever is selected', () => {
    expect(exitPictureIds(scene, { i1: true }, 'board')).toEqual([A, B, C]);
  });
});

describe('exportDialogOpen', () => {
  it('is true for the image and file export dialogs only', () => {
    expect(exportDialogOpen({ name: 'imageExport' })).toBe(true);
    expect(exportDialogOpen({ name: 'jsonExport' })).toBe(true);
    expect(exportDialogOpen({ name: 'help' })).toBe(false);
    expect(exportDialogOpen(null)).toBe(false);
  });
});
