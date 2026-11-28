/**
 * The page's delta save (owner, 2026-11-28: a big board saves without a size wall): only what
 * would win over disk goes up, with `base` the rev that knowledge is of; a stale base folds the
 * whole board back and what disk then lacks goes up at once.
 */
import { describe, it, expect } from 'vitest';
import { DeltaSaver, DiskIdentities } from '../../dashboard/src/hooks/whiteboardDelta.js';

const el = (id: string, version = 1, versionNonce = 100, isDeleted = false) => ({ id, version, versionNonce, isDeleted });
const REV = (c: string) => c.repeat(40);

describe('DiskIdentities', () => {
  it('sends new, edited and deleted elements; never what disk holds or an older copy', () => {
    const ids = new DiskIdentities([el('a'), el('b', 3), el('c')]);
    const scene = [el('a'), el('b', 2), el('c', 2, 100, true), el('d')];
    expect(ids.changed(scene).map((e) => e.id)).toEqual(['c', 'd']);
    // Equal version: the lower nonce wins, as on the server.
    expect(ids.changed([el('a', 1, 50), el('a', 1, 500)]).map((e) => e.versionNonce)).toEqual([50]);
  });
});

describe('DeltaSaver', () => {
  it('sends only the change against the base, then adopts it', async () => {
    const bodies: { elements: readonly unknown[]; base: string }[] = [];
    const saver = new DeltaSaver(async (b) => { bodies.push(b); return { rev: REV(String(bodies.length)) }; }, [el('a'), el('b')], REV('0'));
    await saver.save([el('a'), el('b', 2)]);
    await saver.save([el('a'), el('b', 2)]);
    expect(bodies).toEqual([
      { elements: [el('b', 2)], base: REV('0') },
      { elements: [], base: REV('1') },
    ]);
  });

  it('a failed save adopts nothing: its change rides along with the next', async () => {
    let fail = true;
    const bodies: unknown[][] = [];
    const saver = new DeltaSaver(async (b) => {
      bodies.push([...b.elements]);
      if (fail) throw Object.assign(new Error('down'), { status: 503 });
      return { rev: REV('2') };
    }, [el('a')], REV('0'));
    await expect(saver.save([el('a', 2)])).rejects.toThrow('down');
    fail = false;
    await saver.save([el('a', 2), el('n')]);
    expect(bodies).toEqual([[el('a', 2)], [el('a', 2), el('n')]]);
  });

  it('disk moved under the page: the whole board comes back and what disk lacks goes up at once', async () => {
    const bodies: { elements: readonly unknown[]; base: string }[] = [];
    const answers = [
      // A hand edit on disk took `a` back to version 1 and added `x`: the merged board comes back.
      { rev: REV('5'), elements: [el('a'), el('n'), el('x', 4)] },
      { rev: REV('6') },
    ];
    const saver = new DeltaSaver(async (b) => { bodies.push(b); return answers.shift()!; }, [el('a', 2)], REV('0'));
    const res = await saver.save([el('a', 2), el('n')]);
    expect(bodies).toEqual([
      { elements: [el('n')], base: REV('0') },
      { elements: [el('a', 2)], base: REV('5') },
    ]);
    // The page still gets the merged board to fold in (`x`), and the newest rev.
    expect(res).toEqual({ rev: REV('6'), elements: [el('a'), el('n'), el('x', 4)] });
  });

  it('a polled scene replaces what disk is known to hold', async () => {
    const bodies: unknown[][] = [];
    const saver = new DeltaSaver(async (b) => { bodies.push([...b.elements]); return { rev: REV('9') }; }, [el('a')], REV('0'));
    saver.sawDisk([el('a', 3)], REV('8'));
    await saver.save([el('a', 3), el('b')]);
    expect(bodies).toEqual([[el('b')]]);
  });
});
