/**
 * Old tombstones leave the board file (a large real board was 8796 tombstones of 9650
 * elements, 5.2 MB of 7.7 MB), and nothing they used to guard comes back: each purged id stays in
 * the board's purge ledger a day, so a stale copy from a page, a guest or a teammate's git copy
 * is refused; an Undo still on offer keeps its tombstone; a tombstone a write makes is never
 * dropped by that same write; an open page lets go of what disk dropped.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWhiteboard, guestJournalDir, mutateWhiteboard, quickJournalPath, readWhiteboard, resolveWhiteboardPath } from '../../src/lib/whiteboards/store.js';
import { emptyWhiteboard, parseWhiteboard, serializeWhiteboard } from '../../src/lib/whiteboards/format.js';
import {
  AGENT_GONE_KEY, AGENT_TOMBSTONE_KEEP_MS, PURGE_LEDGER_KEEP_MS, TOMBSTONE_KEEP_MS, expireLedger, mergeBoardElements, mergeElements, pruneTombstones, unionLedgers, type PurgeLedger,
} from '../../src/lib/whiteboards/merge.js';
import { mergeWhiteboardMd } from '../../src/lib/git-sync/semantic-merge.js';
import { makeWidgetElement, type WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';
import { tombstone } from '../../src/lib/whiteboards/ops.js';
import { DeltaSaver, DiskIdentities } from '../../dashboard/src/hooks/whiteboardDelta.js';
import { reconcileRemoteScene } from '../../dashboard/src/components/whiteboard/sceneSync.js';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 1);

function rect(id: string, version: number, updated: number, extra: Partial<WhiteboardElement> = {}): WhiteboardElement {
  return { id, type: 'rectangle', version, versionNonce: 1, index: `a${id}`, isDeleted: false, x: 0, y: 0, width: 10, height: 10, updated, ...extra };
}

describe('pruneTombstones', () => {
  it('drops old tombstones this write left alone; keeps young, live, pinned, unknown-age and just-made ones', () => {
    const bare = rect('e', 2, 0, { isDeleted: true });
    delete bare.updated;
    const els = [
      rect('a', 2, T0, { isDeleted: true }),
      rect('b', 2, T0, { isDeleted: true }),
      rect('c', 2, T0 + DAY, { isDeleted: true }),
      rect('d', 1, T0 - DAY),
      bare,
      rect('f', 3, 1, { isDeleted: true }), // made by THIS write (disk had f at 2), `updated` forged old
    ];
    const before = new Map(['a', 'b', 'c', 'd', 'e'].map((id) => [id, `${els.find((x) => x.id === id)!.version}:1`]));
    before.set('f', '2:1');
    const now = T0 + DAY + 1;
    const r = pruneTombstones(els, { now, keep: new Set(['b']), before });
    expect(r.elements.map((e) => e.id)).toEqual(['b', 'c', 'd', 'e', 'f']);
    expect(r.purged).toEqual({ a: [2, now] });
    expect(TOMBSTONE_KEEP_MS).toBe(DAY);
  });

  it("an agent's tombstone goes after minutes; a browser's stays the day (its Ctrl+Z); undone and deleted again is the browser's", () => {
    const agent = tombstone(rect('ag', 1, T0), T0);
    expect(agent.customData?.[AGENT_GONE_KEY]).toBe(2);
    const browser = rect('br', 2, T0, { isDeleted: true });
    // The owner undid the agent's deletion and deleted it again in the browser: a higher version.
    const again = { ...agent, version: 4, isDeleted: true };
    const els = [agent, browser, again].map((e, i) => ({ ...e, id: ['ag', 'br', 'again'][i] }));
    const before = new Map(els.map((e) => [e.id, `${e.version}:${e.versionNonce ?? 0}`]));
    expect(pruneTombstones(els, { now: T0 + AGENT_TOMBSTONE_KEEP_MS - 1, before }).dropped).toBe(0);
    const r = pruneTombstones(els, { now: T0 + AGENT_TOMBSTONE_KEEP_MS + 1, before });
    expect(r.elements.map((e) => e.id)).toEqual(['br', 'again']);
    expect(Object.keys(r.purged)).toEqual(['ag']);
    expect(AGENT_TOMBSTONE_KEEP_MS).toBe(10 * 60 * 1000);
  });
});

describe('mergeElements with the purge ledger', () => {
  const ledger: PurgeLedger = { ghost: [3, T0] };

  it('refuses a copy of a purged id not newer than its tombstone; takes a newer one, a new id and anything disk holds', () => {
    const disk = [rect('k', 3, T0 - 5)];
    const r = mergeElements(disk, [rect('ghost', 2, T0 - 10), rect('new', 1, 1), rect('k', 4, 1)], { purged: ledger });
    expect(r.elements.map((e) => `${e.id}:${e.version}`).sort()).toEqual(['k:4', 'new:1']);
    expect(r.refused).toEqual(['ghost']);
    expect(r.diskContributed).toBe(true);
    // Edited after the deletion (an Undo, a later edit): merges as it would have against the tombstone.
    expect(mergeElements(disk, [rect('ghost', 4, T0)], { purged: ledger }).elements.map((e) => e.id).sort()).toEqual(['ghost', 'k']);
  });

  it('never refuses by age: an old export dropped on the board, or a skewed clock, lands', () => {
    const old = [rect('x1', 1, T0 - 300 * DAY), rect('x2', 9, 1)];
    expect(mergeElements([], old, { purged: ledger }).elements.map((e) => e.id)).toEqual(['x1', 'x2']);
  });
});

describe('ledger upkeep', () => {
  it('expires day-old entries and unions per id by the higher version', () => {
    const now = T0 + PURGE_LEDGER_KEEP_MS + 10;
    expect(expireLedger({ a: [1, T0], b: [1, now] }, now)).toEqual({ b: [1, now] });
    const kept = { b: [1, now] } as PurgeLedger;
    expect(expireLedger(kept, now)).toBe(kept);
    expect(unionLedgers({ a: [2, 5], b: [1, 1] }, { a: [1, 9], c: [3, 3] })).toEqual({ a: [2, 9], b: [1, 1], c: [3, 3] });
  });

  it('a __proto__ id is never a ledger key', () => {
    const els = [rect('__proto__', 2, T0, { isDeleted: true })];
    expect(pruneTombstones(els, { now: T0 + 2 * DAY }).dropped).toBe(0);
    const back = parseWhiteboard(serializeWhiteboard({ ...emptyWhiteboard('B'), purged: { ok: [1, 1] } }).replace('"ok"', '"__proto__"'));
    expect(back.purged).toBeUndefined();
  });
});

describe('the store purges on every write', () => {
  let root: string;
  beforeEach(() => {
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-purge-')));
    root = join(project, '_dream_context');
    mkdirSync(root);
  });
  afterEach(() => rmSync(join(root, '..'), { recursive: true, force: true }));

  const note = (index: string, md: string) => makeWidgetElement('note', { markdown: md }, { x: 0, y: 0 }, index);

  it('drops old tombstones into the ledger, keeps an undoable deletion, and a stale save brings nothing back', async () => {
    const { slug } = createWhiteboard(root, 'Purge');
    const [a, b, c] = [note('a0', 'A'), note('a1', 'B'), note('a2', 'C')];
    await mutateWhiteboard(root, slug, (board) => { board.elements.push(a, b, c); }, { now: T0 });
    await mutateWhiteboard(root, slug, (board) => {
      board.elements = board.elements.map((el) => (el.id === c.id ? el : tombstone(el, T0)));
    }, { now: T0 });
    // A quick edit not undone pinned b (its Undo restores over the tombstone); an undone one pins nothing.
    writeFileSync(quickJournalPath(root, slug, { create: true }), `${JSON.stringify({ undone: false, changed: [b.id] })}\n${JSON.stringify({ undone: true, changed: [a.id] })}\n`);

    expect((await mutateWhiteboard(root, slug, () => {}, { now: T0 + AGENT_TOMBSTONE_KEEP_MS - 1 })).changed).toBe(false);
    const done = await mutateWhiteboard(root, slug, () => {}, { now: T0 + DAY + 1 });
    expect(done.purged).toBe(1);
    const board = readWhiteboard(root, slug).board;
    expect(board.elements.map((e) => e.id).sort()).toEqual([b.id, c.id].sort());
    expect(board.purged).toEqual({ [a.id]: [a.version + 1, T0 + DAY + 1] });
    // The ledger lives in the scene JSON, not the frontmatter.
    expect(readFileSync(resolveWhiteboardPath(root, slug).file, 'utf-8')).toContain('"dreamcontextPurged"');

    // A page that still had `a` live (loaded before the deletion) saves it back: refused, as the PUT route merges.
    let refused: string[] = [];
    await mutateWhiteboard(root, slug, (bd) => {
      const m = mergeElements(bd.elements, [{ ...a, version: a.version + 1, x: 99 }], { purged: bd.purged });
      refused = m.refused;
      bd.elements = m.elements;
    }, { now: T0 + DAY + 2 });
    expect(refused).toEqual([a.id]);
    expect(readWhiteboard(root, slug).board.elements.some((e) => e.id === a.id)).toBe(false);

    // A day on, the entry leaves the ledger (the key goes with its last entry).
    await mutateWhiteboard(root, slug, () => {}, { now: T0 + DAY + 1 + PURGE_LEDGER_KEEP_MS + 1 });
    expect(readWhiteboard(root, slug).board.purged).toBeUndefined();
  });

  it('a guest deletion with a forged old `updated` survives its own write, and its round pins it after', async () => {
    const { slug } = createWhiteboard(root, 'Guest');
    const a = note('a0', 'A');
    await mutateWhiteboard(root, slug, (board) => { board.elements.push(a); }, { now: T0 });
    // The guest's write: a tombstone whose `updated` claims 1970; its record lands in this write.
    const dir = guestJournalDir(root, { create: true });
    await mutateWhiteboard(root, slug, (board) => {
      board.elements = board.elements.map((el) => ({ ...el, isDeleted: true, version: el.version + 1, updated: 1 }));
    }, { now: T0 + 2 * DAY, beforeRename: () => writeFileSync(join(dir, `${slug}.AbCdEfGhIjKl.1.json`), JSON.stringify({ undoneAt: null, changed: [a.id] })) });
    expect(readWhiteboard(root, slug).board.elements.map((e) => e.id)).toEqual([a.id]);
    // Later writes: the round is still undoable, so the tombstone stays for the owner's Undo.
    await mutateWhiteboard(root, slug, () => {}, { now: T0 + 3 * DAY });
    expect(readWhiteboard(root, slug).board.elements.map((e) => e.id)).toEqual([a.id]);
  });
});

describe('git sync after a purge', () => {
  const doc = (elements: WhiteboardElement[], purged?: PurgeLedger) => serializeWhiteboard({ ...emptyWhiteboard('Board', ''), elements, ...(purged ? { purged } : {}) });

  it('a purged id stays gone unless the other copy is newer; an ancestor id changed since is kept; a new one is kept', () => {
    const base = [rect('a', 1, T0 - DAY), rect('k', 1, T0 - DAY), rect('e', 1, T0 - DAY)];
    const ours = [rect('k', 1, T0 - DAY)]; // purged a (in the ledger) and e (ledger expired)
    const theirs = [rect('a', 1, T0 - DAY), rect('k', 1, T0 - DAY), rect('e', 1, T0 - DAY), rect('old', 1, T0 - 9 * DAY)];
    const ledger = { a: [2, T0] } as PurgeLedger;
    expect(mergeBoardElements(base, ours, theirs, { ours: ledger }).map((e) => e.id).sort()).toEqual(['k', 'old']);
    // A teammate edited a past the deletion, and e since the ancestor: both kept (as the higher version always did).
    const edited = [rect('a', 5, T0), rect('k', 1, T0 - DAY), rect('e', 2, T0)];
    expect(mergeBoardElements(base, ours, edited, { ours: ledger }).map((e) => `${e.id}:${e.version}`).sort()).toEqual(['a:5', 'e:2', 'k:1']);
    // No ancestor (corrupt): only the ledger decides; everything else is kept.
    expect(mergeBoardElements(null, ours, theirs, { ours: ledger }).map((e) => e.id).sort()).toEqual(['e', 'k', 'old']);
  });

  it('mergeWhiteboardMd unions the ledgers and never resurrects', () => {
    const base = doc([rect('a', 1, T0 - DAY), rect('k', 1, T0 - DAY)]);
    const ours = doc([rect('k', 1, T0 - DAY)], { a: [2, T0] });
    const theirs = doc([rect('a', 1, T0 - DAY), rect('k', 1, T0 - DAY), rect('n', 1, T0 + 5)], { z: [1, T0 - 1] });
    for (const merged of [mergeWhiteboardMd(base, ours, theirs).merged!, mergeWhiteboardMd(base, theirs, ours).merged!]) {
      const board = parseWhiteboard(merged);
      expect(board.elements.map((e) => e.id).sort()).toEqual(['k', 'n']);
      expect(board.purged).toEqual({ a: [2, T0], z: [1, T0 - 1] });
    }
  });
});

describe('the open page lets go of what disk purged', () => {
  const el = (id: string, version = 1, isDeleted = false) => ({ id, version, versionNonce: 100, isDeleted });
  type El = ReturnType<typeof el>;
  // Excalidraw's reconcile keeps local-only elements; only the `gone` filter lets go of them.
  const keepAll = {
    restoreElements: (r: readonly unknown[]) => r as El[],
    reconcileElements: (l: readonly El[], r: readonly El[]) => [...r, ...l.filter((x) => !r.some((y) => y.id === x.id))],
  };

  it('never sends a tombstone of an id disk does not hold', () => {
    const ids = new DiskIdentities([el('a')]);
    expect(ids.changed([el('a', 2, true), el('x', 3, true), el('y')]).map((e) => e.id)).toEqual(['a', 'y']);
  });

  it('reports an id disk dropped, once, and the reconcile drops it from the scene', () => {
    const saver = new DeltaSaver(async () => ({ rev: 'r'.repeat(40) }), [el('a'), el('t', 2, true)], '0'.repeat(40));
    saver.sawDisk([el('a')], '1'.repeat(40), saver.beginRead());
    const gone = saver.ids.takeGone();
    expect([...gone]).toEqual(['t']);
    expect(saver.ids.takeGone().size).toBe(0);
    expect(reconcileRemoteScene(keepAll, [el('a'), el('t', 2, true), el('mine')], [el('a')], {}, gone).map((e) => e.id).sort()).toEqual(['a', 'mine']);
    expect(reconcileRemoteScene(keepAll, [el('a'), el('t', 2, true)], [el('a')], {}).map((e) => e.id).sort()).toEqual(['a', 't']);
  });

  it('a poll read before a save landed never reports what that save wrote as gone', async () => {
    const saver = new DeltaSaver(async () => ({ rev: 'r'.repeat(40) }), [el('a')], '0'.repeat(40));
    const token = saver.beginRead(); // the poll's GET starts
    await saver.save([el('a'), el('x')]); // a save of x lands meanwhile
    saver.sawDisk([el('a')], '1'.repeat(40), token); // the GET's older file, without x
    expect(saver.ids.takeGone().size).toBe(0);
    expect(reconcileRemoteScene(keepAll, [el('a'), el('x')], [el('a')], {}, saver.ids.takeGone()).map((e) => e.id).sort()).toEqual(['a', 'x']);
  });

  it('a save answer naming a refused ghost drops it, and it is not sent again', async () => {
    const bodies: (readonly unknown[])[] = [];
    const saver = new DeltaSaver(async (b) => { bodies.push(b.elements); return { rev: 'r'.repeat(40), gone: ['g'] }; }, [el('a')], '0'.repeat(40));
    await saver.save([el('a'), el('g', 2)]);
    expect(saver.ids.changed([el('a'), el('g', 2)])).toEqual([]);
    expect([...saver.ids.takeGone()]).toEqual(['g']);
    expect(bodies).toHaveLength(1);
  });

  it('an id disk holds again is not reported gone', () => {
    const ids = new DiskIdentities([el('a')]);
    ids.reset([]);
    ids.reset([el('a', 2)]);
    expect(ids.takeGone().size).toBe(0);
  });
});
