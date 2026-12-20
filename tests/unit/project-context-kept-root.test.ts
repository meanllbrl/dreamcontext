/**
 * masaustu-proje-hiz (owner 2026-12-08, Mac): selecting a project showed "Loading project..." for
 * seconds. The whole project waited for `/api/health` only to learn its root, and with the
 * server's loop busy that answer took 0.2 to 16 s. The root is now kept per project: a project
 * opened before draws at once, and health confirms it behind.
 */
import { describe, expect, it } from 'vitest';
import {
  initialProjectState, keepRoot, readKeptRoot, settleProjectState,
} from '../../dashboard/src/context/ProjectContext';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
}

describe('the kept project root', () => {
  it('a first open waits for health; an open after one draws at once', () => {
    const s = memStore();
    expect(initialProjectState('Tilki', s)).toEqual({ kind: 'loading' });
    keepRoot('Tilki', '/p/tilki/_dream_context', s);
    const st = initialProjectState('Tilki', s);
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.value.contextRoot).toBe('/p/tilki/_dream_context');
      expect(st.value.projectId).not.toBe('');
    }
  });

  it('keeps each project on its own key', () => {
    const s = memStore();
    keepRoot('Tilki', '/a', s);
    keepRoot('dreamcontext', '/b', s);
    expect(readKeptRoot('Tilki', s)).toBe('/a');
    expect(readKeptRoot('dreamcontext', s)).toBe('/b');
    expect(readKeptRoot('Second-brain', s)).toBeNull();
  });

  it('the same root from health keeps the drawn state as it is (no redraw)', () => {
    const s = memStore();
    keepRoot('Tilki', '/a', s);
    const drawn = initialProjectState('Tilki', s);
    expect(settleProjectState(drawn, '/a')).toBe(drawn);
  });

  it('a moved root replaces the state, so the subtree remounts on the new id', () => {
    const s = memStore();
    keepRoot('Tilki', '/a', s);
    const drawn = initialProjectState('Tilki', s);
    const next = settleProjectState(drawn, '/moved');
    expect(next).not.toBe(drawn);
    expect(next.kind === 'ready' && next.value.contextRoot).toBe('/moved');
    expect(next.kind === 'ready' && drawn.kind === 'ready' && next.value.projectId !== drawn.value.projectId).toBe(true);
  });

  it('a failed health keeps a drawn project; with nothing drawn it renders unscoped as before', () => {
    const s = memStore();
    keepRoot('Tilki', '/a', s);
    const drawn = initialProjectState('Tilki', s);
    expect(settleProjectState(drawn, null)).toBe(drawn);
    expect(settleProjectState({ kind: 'loading' }, null)).toEqual({ kind: 'ready', value: { contextRoot: '', projectId: '' } });
  });

  it('storage that throws is silent: the open waits as before', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); } };
    expect(readKeptRoot('Tilki', broken)).toBeNull();
    expect(() => keepRoot('Tilki', '/a', broken)).not.toThrow();
    expect(initialProjectState('Tilki', null)).toEqual({ kind: 'loading' });
  });
});
