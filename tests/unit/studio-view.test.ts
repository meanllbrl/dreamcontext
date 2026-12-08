/**
 * C8 (plan studio-video): every view state is produced here, each with its words and buttons from
 * the one table; the dashboard draws only these.
 */
import { describe, expect, it } from 'vitest';
import { assetCopy, assetView, genCopy, layerCopy, layerView, libraryCopy, libraryView, PHONE_ONLY_MAC } from '../../src/lib/studio/view.js';

describe('Library states', () => {
  it('empty, empty-kind, no-results, results', () => {
    expect(libraryView({ total: 0, kindTotal: 0, shown: 0, query: '', kind: 'all' })).toBe('empty');
    expect(libraryView({ total: 3, kindTotal: 0, shown: 0, query: '', kind: 'video' })).toBe('empty-kind');
    expect(libraryView({ total: 3, kindTotal: 0, shown: 0, query: '', kind: 'image' })).toBe('empty-kind');
    expect(libraryView({ total: 3, kindTotal: 3, shown: 0, query: 'zzz', kind: 'all' })).toBe('no-results');
    expect(libraryView({ total: 3, kindTotal: 3, shown: 2, query: '', kind: 'all' })).toBe('results');
  });
  it('the empty kind says "No videos yet" / "No images yet" with New and Add existing', () => {
    for (const [kind, title] of [['video', 'No videos yet'], ['image', 'No images yet']] as const) {
      const c = libraryCopy('empty-kind', kind);
      expect(c.title).toBe(title);
      expect(c.buttons.map((b) => b.action)).toEqual(['new', 'add-existing']);
    }
    expect(libraryCopy('no-results', 'all', 'mavi').buttons.map((b) => b.action)).toContain('clear-search');
    expect(libraryCopy('empty', 'all').buttons.length).toBeGreaterThan(0);
  });
});

describe('asset states', () => {
  it('problem, no-version, rendering, failed, ready', () => {
    expect(assetView({ problem: true, versions: 3, job: null })).toBe('problem');
    expect(assetView({ problem: false, versions: 0, job: null })).toBe('no-version');
    expect(assetView({ problem: false, versions: 2, job: 'running' })).toBe('rendering');
    expect(assetView({ problem: false, versions: 2, job: 'failed' })).toBe('failed');
    expect(assetView({ problem: false, versions: 2, job: null })).toBe('ready');
  });
  it('each has its words', () => {
    expect(assetCopy('problem', { kind: 'video', problem: 'no linked repo named x', fix: 'dreamcontext link add x <path>' }).body).toContain('dreamcontext link add x');
    expect(assetCopy('no-version', { kind: 'video', canRender: true }).buttons[0]!.action).toBe('render');
    expect(assetCopy('no-version', { kind: 'image' }).buttons.map((b) => b.action)).toContain('open-generate');
    expect(assetCopy('rendering', { kind: 'video', n: 6, progress: 0.42 }).title).toBe('Rendering r6 · 42%');
    expect(assetCopy('failed', { kind: 'video', n: 6 }).title).toBe('Render r6 failed');
  });
});

describe('generation and layer states', () => {
  it('every gen state has a title', () => {
    for (const v of ['no-key', 'idle', 'proposed', 'running', 'done', 'failed'] as const) expect(genCopy(v).title).toBeTruthy();
    expect(genCopy('no-key').buttons[0]!.action).toBe('set-key');
    expect(genCopy('proposed').title).toBe('Claude suggests');
  });
  it('a finished or failed card names its result or what fal said', () => {
    expect(genCopy('done', { result: { version: 3 } }).body).toBe('v3 is the current version now, in the version strip.');
    expect(genCopy('done', { result: { asset: 'kapak-2' } }).body).toBe('Saved as studio:kapak-2 in the Library.');
    expect(genCopy('done', { result: { layer: 'music' } }).body).toMatch(/music layer uses the new file/);
    expect(genCopy('failed', { error: 'fal answered FAILED' }).body).toBe('fal said: fal answered FAILED. It is not retried on its own: change it and approve again.');
    expect(genCopy('failed').buttons).toEqual([{ action: 'change', label: 'Change' }]);
    expect(genCopy('running').title).toBe('Generating');
  });
  it('no map, read-only, writable, map problem', () => {
    expect(layerView({ map: false, drives: false })).toBe('no-map');
    expect(layerView({ map: true, drives: false })).toBe('read-only');
    expect(layerView({ map: true, drives: true })).toBe('writable');
    expect(layerView({ map: true, drives: true, problem: true })).toBe('map-problem');
    expect(layerCopy('no-map').title).toBe('No layer map yet: ask Claude to add one');
    expect(layerCopy('read-only').title).toBe('Ask Claude to change');
  });
  it('the phone line', () => {
    expect(PHONE_ONLY_MAC).toBe('Open on the Mac to render or generate');
  });
});
