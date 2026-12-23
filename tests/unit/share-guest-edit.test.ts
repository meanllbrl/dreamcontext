/**
 * wb-paylasim-yetki G4: the Edit guest page converges on the server's truth by exactly three
 * apply paths (dashboard/src/share/guestEdit.ts), run here against Excalidraw's REAL
 * `restoreElements` + `reconcileElements` (tests/helpers/excalidraw-real.ts), never a model.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setShareLangForTests } from '../../dashboard/src/share/words.js';
import {
  applyGuestLocks, applyRemote, applySaveAnswer, elementSig, guestWriteInit, readSaveAnswer, replaceScene, SavedSigs,
  trackServerLocks, type GuestEl,
} from '../../dashboard/src/share/guestEdit.js';
import { accessOf, accessToast, onAccess, saveOutcome, initialOf } from '../../dashboard/src/share/viewerModel.js';
import { guestScene } from '../../src/lib/whiteboards/guest-view.js';
import { stripTombstone } from '../../src/lib/whiteboards/merge.js';
import { makeWidgetElement, type WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';
import { excalidraw, loadExcalidraw, unloadExcalidraw } from '../helpers/excalidraw-real.js';

beforeAll(loadExcalidraw, 180_000);
afterAll(unloadExcalidraw);

type El = GuestEl & Record<string, unknown>;

const fns = () => {
  const { restoreElements, reconcileElements } = excalidraw();
  return {
    restoreElements: (els: readonly unknown[], local: null) => restoreElements(els, local) as unknown as El[],
    reconcileElements: (local: readonly El[], remote: readonly El[], appState: unknown) => reconcileElements(local, remote, appState) as unknown as El[],
  };
};
const APP = { editingTextElement: null, newElement: null, resizingElement: null, selectedElementIds: {} } as unknown;

function base(id: string, type: string, index: string, extra: Record<string, unknown> = {}): WhiteboardElement {
  const el: WhiteboardElement = {
    id, type, index, version: 3, versionNonce: 100, isDeleted: false, x: 10, y: 10, width: 80, height: 40, angle: 0,
    strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid',
    roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, boundElements: null,
    updated: 1, link: null, locked: false, ...extra,
  };
  if (type === 'arrow' || type === 'line' || type === 'freedraw') {
    el.points = [[0, 0], [30, 5], [60, 20]];
    if (type === 'freedraw') { el.pressures = []; el.simulatePressure = true; }
    else { el.startBinding = null; el.endBinding = null; el.startArrowhead = null; el.endArrowhead = type === 'arrow' ? 'arrow' : null; el.lastCommittedPoint = null; }
  }
  if (type === 'text') {
    Object.assign(el, { text: 'guest words', originalText: 'guest words', fontSize: 20, fontFamily: 5, textAlign: 'left', verticalAlign: 'top', containerId: null, autoResize: true, lineHeight: 1.25 });
  }
  return el;
}

/** The local scene as Excalidraw holds it after loading these server copies. */
function loaded(server: readonly WhiteboardElement[]): El[] {
  return fns().restoreElements(guestScene(server, 'edit'), null);
}

function bumped(el: El, patch: Record<string, unknown> = {}): El {
  return { ...el, ...patch, version: el.version + 1, versionNonce: el.versionNonce + 1 };
}

const byId = (els: readonly El[], id: string) => els.find((e) => e.id === id);

setShareLangForTests('tr');

describe('guestEdit path (a): server tombstones from guestScene remove the shape', () => {
  it('arrow, line, freedraw and text tombstones each remove the shape from the local scene', () => {
    const disk = [base('ar', 'arrow', 'a0'), base('ln', 'line', 'a1'), base('fd', 'freedraw', 'a2'), base('tx', 'text', 'a3'), base('keep', 'rectangle', 'a4')];
    const local = loaded(disk);
    const deleted = disk.map((e) => (e.id === 'keep' ? e : stripTombstone({ ...e, isDeleted: true, version: 9, versionNonce: 5 })));
    const scene = guestScene(deleted, 'edit');
    // The projection carries full-schema tombstones with no text payload.
    const tomb = scene.find((e) => e.id === 'tx')!;
    expect(tomb.isDeleted).toBe(true);
    expect(tomb.text).toBe('');
    expect(tomb.type).toBe('text');
    const next = applyRemote(fns(), local, scene, APP, new Set());
    for (const id of ['ar', 'ln', 'fd', 'tx']) expect(byId(next, id)!.isDeleted).toBe(true);
    expect(byId(next, 'keep')!.isDeleted).toBe(false);
  });

  it('an unsaved local edit survives a poll that brings the older server copy', () => {
    const disk = [base('r1', 'rectangle', 'a0')];
    const local = loaded(disk);
    const mine = local.map((e) => bumped(e, { x: 500 }));
    const next = applyRemote(fns(), mine, guestScene(disk, 'edit'), APP, new Set());
    expect(byId(next, 'r1')!.x).toBe(500);
  });
});

describe('guestEdit path (b): every dropped id is server-wins', () => {
  it('a dropped copy at a higher local version ends as the server copy', () => {
    const disk = [base('r1', 'rectangle', 'a0'), base('r2', 'rectangle', 'a1')];
    const local = loaded(disk).map((e) => bumped(e, { x: 777 }));
    const server = guestScene(disk, 'edit');
    const next = applySaveAnswer(fns(), local, { elements: server, dropped: ['r1'] }, APP, new Set());
    expect(byId(next, 'r1')!.x).toBe(10);
    expect(byId(next, 'r1')!.version).toBe(3);
    // r2 was accepted (the server copy at its old version does not undo the local edit).
    expect(byId(next, 'r2')!.x).toBe(777);
  });

  it('a dropped live copy over a server tombstone ends deleted', () => {
    const live = base('r1', 'rectangle', 'a0');
    const local = loaded([live]).map((e) => bumped(e, { x: 50 }));
    const tomb = stripTombstone({ ...live, isDeleted: true, version: 2, versionNonce: 1 });
    const next = applySaveAnswer(fns(), local, { elements: guestScene([tomb], 'edit'), dropped: ['r1'] }, APP, new Set());
    expect(byId(next, 'r1')!.isDeleted).toBe(true);
  });

  it('a dropped equal-version lower-nonce local copy ends as the server copy', () => {
    const disk = [base('r1', 'rectangle', 'a0', { versionNonce: 900 })];
    const local = loaded(disk).map((e) => ({ ...e, x: 333, versionNonce: 1 }));
    const next = applySaveAnswer(fns(), local, { elements: guestScene(disk, 'edit'), dropped: ['r1'] }, APP, new Set());
    expect(byId(next, 'r1')!.x).toBe(10);
    expect(byId(next, 'r1')!.versionNonce).toBe(900);
  });

  it('a dropped new id the server has no copy of leaves the scene', () => {
    const disk = [base('r1', 'rectangle', 'a0')];
    const local = [...loaded(disk), ...fns().restoreElements([base('pic', 'rectangle', 'a1')], null)];
    const next = applySaveAnswer(fns(), local, { elements: [], dropped: ['pic'] }, APP, new Set());
    expect(byId(next, 'pic')).toBeUndefined();
    expect(byId(next, 'r1')).toBeDefined();
  });

  it('no version moves on an apply (nothing is re-indexed)', () => {
    const disk = [base('a', 'rectangle', 'a0'), base('b', 'rectangle', 'a1'), base('c', 'rectangle', 'a2')];
    const local = loaded(disk).map((e) => (e.id === 'b' ? bumped(e, { x: 1 }) : e));
    const before = new Map(local.map((e) => [e.id, e.version]));
    const next = applySaveAnswer(fns(), local, { elements: guestScene(disk, 'edit').filter((e) => e.id === 'b'), dropped: ['b'] }, APP, new Set());
    for (const e of next) expect(e.version).toBe(e.id === 'b' ? 3 : before.get(e.id));
  });
});

describe('guestEdit locks and path (c)', () => {
  it('a widget is locked without a version bump and stays at the server version after an apply', () => {
    const w = makeWidgetElement('task', { ref: 'x', title: 'Görev' }, { x: 0, y: 0 }, 'a0');
    w.version = 4; w.versionNonce = 40;
    const server = guestScene([w, base('r1', 'rectangle', 'a1')], 'edit');
    const local = applyGuestLocks(fns().restoreElements(server, null), new Set());
    const card = byId(local, w.id)!;
    expect(card.locked).toBe(true);
    expect(card.version).toBe(4);
    const next = applyRemote(fns(), local, server, APP, new Set());
    expect(byId(next, w.id)!.locked).toBe(true);
    expect(byId(next, w.id)!.version).toBe(4);
  });

  it('an owner-locked shape is locked; the lock follows the server', () => {
    const locks = new Set<string>();
    const disk = [base('r1', 'rectangle', 'a0', { locked: true })];
    trackServerLocks(locks, guestScene(disk, 'edit'));
    expect([...locks]).toEqual(['r1']);
    trackServerLocks(locks, guestScene([{ ...disk[0], locked: false, version: 4 }], 'edit'));
    expect(locks.size).toBe(0);
  });

  it('path (c) replaces the whole scene, unsaved edits dropped', () => {
    const server = guestScene([base('r1', 'rectangle', 'a0')], 'view');
    const next = replaceScene(fns(), server, new Set());
    expect(next.map((e) => [e.id, e.x, e.version])).toEqual([['r1', 10, 3]]);
  });
});

describe('guestEdit save diff', () => {
  it('sends only what moved; a server copy taken from a poll is never echoed back', () => {
    const sigs = new SavedSigs();
    const disk = [base('a', 'rectangle', 'a0'), base('b', 'rectangle', 'a1')];
    const local = loaded(disk);
    sigs.reset(local);
    expect(sigs.changed(local)).toEqual([]);
    const ownerCopy = { ...disk[1], version: 8, versionNonce: 7, x: 99 };
    const after = applyRemote(fns(), local, guestScene([disk[0], ownerCopy], 'edit'), APP, new Set());
    sigs.take(fns().restoreElements(guestScene([ownerCopy], 'edit'), null));
    expect(sigs.changed(after)).toEqual([]);
    const edited = after.map((e) => (e.id === 'a' ? bumped(e, { x: 5 }) : e));
    expect(sigs.changed(edited).map((e) => e.id)).toEqual(['a']);
    expect(elementSig(edited[0])).not.toBe(elementSig(after[0]));
  });

  it('a new element erased before any save is not sent', () => {
    const sigs = new SavedSigs();
    sigs.reset([]);
    expect(sigs.changed([{ id: 'n', type: 'rectangle', version: 2, versionNonce: 1, isDeleted: true }])).toEqual([]);
  });
});

describe('guest page answers and writes', () => {
  it('every write is JSON with a same-origin referrer (the server checks Origin, G2)', () => {
    const init = guestWriteInit('PUT', { elements: [] });
    expect(init.referrerPolicy).toBe('same-origin');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(init.credentials).toBe('same-origin');
  });

  it('a save answer maps to what the page does', () => {
    expect(saveOutcome(200, {})).toBe('saved');
    expect(saveOutcome(409, { error: 'name_required' })).toBe('name');
    expect(saveOutcome(403, { error: 'read_only' })).toBe('level');
    expect(saveOutcome(403, { error: 'access_changed' })).toBe('level');
    expect(saveOutcome(400, { error: 'bad_element' })).toBe('refused');
    expect(saveOutcome(413, { error: 'too_large' })).toBe('refused');
    expect(saveOutcome(410, { error: 'share_closed' })).toBe('closed');
    expect(saveOutcome(401, null)).toBe('closed');
    for (const s of [0, 429, 503, 530, 403]) expect(saveOutcome(s, null)).toBe('retry');
    expect(readSaveAnswer({ elements: [], dropped: ['x', 3] })).toEqual({ elements: [], dropped: ['x'] });
    expect(readSaveAnswer({ elements: {} })).toBeNull();
  });

  it('a level change in a rev answer is noticed; a missing level changes nothing', () => {
    expect(onAccess('edit', { status: 200, body: { rev: 'r', access: 'view' } })).toEqual({ access: 'view', changed: true });
    expect(onAccess('view', { status: 200, body: { rev: 'r', access: 'edit' } })).toEqual({ access: 'edit', changed: true });
    expect(onAccess('edit', { status: 200, body: { rev: 'r' } })).toEqual({ access: 'edit', changed: false });
    expect(onAccess('edit', { status: 530, body: { access: 'view' } })).toEqual({ access: 'edit', changed: false });
    expect(accessOf({ access: 'admin' })).toBeNull();
  });

  it('the lowered toast names the owner and says unsaved drawing was not kept', () => {
    expect(accessToast('view', 'Mehmet', true)).toEqual({ lead: 'Mehmet yetkini değiştirdi:', rest: 'artık yalnız görüntüleyebilirsin. Henüz kaydedilmemiş son çizimin kaydedilmedi.' });
    expect(accessToast('edit', null, false)).toEqual({ lead: 'Yetkin değişti:', rest: 'artık düzenleyebilirsin.' });
    expect(initialOf('  ışıl')).toBe('I');
    expect(initialOf('ilknur')).toBe('İ');
  });
});
