/**
 * The widget store (widget-coklu-gorsel D14, D15, G2): per-widget on/consent/declSha, the legacy
 * arm for an entry written before multi-widget, and the one `servable` decision.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  declSha, installedScriptV, keyMatches, materializeWidgetMap, readWidgetStore, servable, setOneWidgetOff,
  setWidgetConsent, setWidgetKey, setWidgetOff, widgetStorePath, type DeclState,
  boardSlots, dcEntryForKey, dcSeeded, dcSourceKey, markDcSeeded, markThreadsSeeded, placeDcWidget, setDcKey, setWidgetSize,
  threadsSeeded, THREADS_ID, THREADS_SIZES, THREADS_SOURCE, unplaceDcWidget, AGENTS_SCRIPT_V, isOldCopy, SIGNIN_SCRIPT_V, TAP_SCRIPT_V,
} from '../../src/lib/apps/widget/store.js';

const H = '0123456789abcdef';
let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-wstore-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function writeRaw(v: unknown): void {
  mkdirSync(join(home, '.dreamcontext', 'widgets'), { recursive: true });
  writeFileSync(widgetStorePath(home), JSON.stringify(v));
}

const tool = { id: 'widget', method: 'GET', path: '/widget' };
const shaOf = (id: string, params?: Record<string, string>) => declSha({ id, ...(params ? { params } : {}) }, tool);
const legacyMain: DeclState = { id: 'main', legacy: true, declSha: shaOf('main') };
const authoredMain: DeclState = { id: 'main', declSha: shaOf('main') };
const kilo: DeclState = { id: 'kilo', declSha: shaOf('kilo', { gorunum: 'kilo' }) };
const mutfak: DeclState = { id: 'mutfak', declSha: shaOf('mutfak', { gorunum: 'mutfak' }) };

describe('declSha', () => {
  it('changes with the tool method, path, id and params, not with params key order', () => {
    const a = declSha({ id: 'k', params: { a: '1', b: 2 } }, tool);
    expect(declSha({ id: 'k', params: { b: 2, a: '1' } }, tool)).toBe(a);
    expect(declSha({ id: 'k', params: { a: '1', b: 3 } }, tool)).not.toBe(a);
    expect(declSha({ id: 'k', params: { a: '1', b: 2 } }, { ...tool, method: 'POST' })).not.toBe(a);
    expect(declSha({ id: 'k', params: { a: '1', b: 2 } }, { ...tool, path: '/w2' })).not.toBe(a);
    expect(declSha({ id: 'k', params: { a: '1', b: 2 } }, { ...tool, id: 'other' })).not.toBe(a);
  });
});

describe('servable (G2) truth table', () => {
  it('no entry, entry off: off', () => {
    expect(servable(undefined, kilo)).toBe('off');
    expect(servable({ on: false, widgets: { kilo: { on: true, consentAt: 'x', declSha: kilo.declSha } } }, kilo)).toBe('off');
  });

  it('strict arm: on + consent + same declSha = on; differing declSha = changed; off or no consent = off', () => {
    const e = (w: object) => ({ on: true, widgets: { kilo: w } });
    expect(servable(e({ on: true, consentAt: '2026-12-04T10:00:00Z', declSha: kilo.declSha }), kilo)).toBe('on');
    expect(servable(e({ on: true, consentAt: '2026-12-04T10:00:00Z', declSha: mutfak.declSha }), kilo)).toBe('changed');
    expect(servable(e({ on: false, consentAt: '2026-12-04T10:00:00Z', declSha: kilo.declSha }), kilo)).toBe('off');
    expect(servable(e({ on: true, declSha: kilo.declSha }), kilo)).toBe('off');
    expect(servable(e({ on: true, consentAt: 'x', declSha: kilo.declSha }), mutfak)).toBe('off');
  });

  it('an empty map is a map: nothing served, not even a legacy main', () => {
    expect(servable({ on: true, widgets: {} }, legacyMain)).toBe('off');
  });

  it('legacy arm only without a map, only for the legacy main', () => {
    expect(servable({ on: true, since: '2026-12-01T00:00:00Z' }, legacyMain)).toBe('on');
    expect(servable({ on: true }, authoredMain)).toBe('off');
    expect(servable({ on: true }, kilo)).toBe('off');
  });

  it('reads the map by own property only', () => {
    writeRaw({ [H]: { on: true, widgets: JSON.parse('{"__proto__": {"on": true, "consentAt": "x"}}') } });
    const e = readWidgetStore(home)[H];
    expect(e.widgets).toEqual({});
    expect(servable(e, { id: 'constructor', declSha: 'x' })).toBe('off');
    expect(servable({ on: true, widgets: Object.create({ kilo: { on: true, consentAt: 'x', declSha: kilo.declSha } }) }, kilo)).toBe('off');
  });
});

describe('the store', () => {
  it('AC2: an entry written by the v1 code serves its main with no owner action, and its key still matches', () => {
    // Exactly what telefon-widget r2 wrote: {on, keySha256, since}.
    const key = 'k'.repeat(43);
    const keySha = createHash('sha256').update(key).digest('hex');
    writeRaw({ [H]: { on: true, keySha256: keySha, since: '2026-12-02T20:00:00.000Z' } });
    const e = readWidgetStore(home)[H];
    expect(Object.prototype.hasOwnProperty.call(e, 'widgets')).toBe(false);
    expect(servable(e, legacyMain)).toBe('on');
    expect(keyMatches(e, key)).toBe(true);
    expect(installedScriptV(e)).toBe(1);
  });

  it('the first tap writes a real map; from then on the legacy arm is gone', () => {
    writeRaw({ [H]: { on: true, since: '2026-12-02T20:00:00.000Z' } });
    setWidgetConsent(home, H, kilo, [legacyMain, kilo], new Date('2026-12-04T10:00:00Z'));
    const e = readWidgetStore(home)[H];
    expect(e.widgets).toEqual({
      main: { on: true, consentAt: '2026-12-02T20:00:00.000Z', declSha: legacyMain.declSha },
      // A new widget goes on top of the board (widget-ekleme-2 C1); the legacy one keeps no order yet.
      kilo: { on: true, consentAt: '2026-12-04T10:00:00.000Z', declSha: kilo.declSha, order: -1 },
    });
    expect(e.since).toBe('2026-12-02T20:00:00.000Z');
    // main's declaration changes after the map exists: changed (consent_needed), not silently served.
    expect(servable(e, { ...legacyMain, declSha: shaOf('main', { x: '1' }) })).toBe('changed');
  });

  it('materialize writes the legacy main with the current declaration, once', () => {
    writeRaw({ [H]: { on: true, since: '2026-12-02T20:00:00.000Z', keySha256: 'a'.repeat(64) } });
    materializeWidgetMap(home, H, [legacyMain]);
    const e = readWidgetStore(home)[H];
    expect(e.widgets?.main).toEqual({ on: true, consentAt: '2026-12-02T20:00:00.000Z', declSha: legacyMain.declSha });
    expect(e.keySha256).toBe('a'.repeat(64));
    const before = readFileSync(widgetStorePath(home), 'utf-8');
    materializeWidgetMap(home, H, [{ ...legacyMain, declSha: 'b'.repeat(64) }]);
    expect(readFileSync(widgetStorePath(home), 'utf-8')).toBe(before);
  });

  it('one widget off keeps the key; the last one off deletes the entry and the key', () => {
    setWidgetConsent(home, H, kilo, [kilo, mutfak]);
    setWidgetConsent(home, H, mutfak, [kilo, mutfak]);
    expect(setWidgetKey(home, H, 'k'.repeat(43))).toBe(true);
    setOneWidgetOff(home, H, 'kilo', [kilo, mutfak]);
    let e = readWidgetStore(home)[H];
    expect(e.on).toBe(true);
    expect(keyMatches(e, 'k'.repeat(43))).toBe(true);
    expect(servable(e, kilo)).toBe('off');
    expect(servable(e, mutfak)).toBe('on');
    setOneWidgetOff(home, H, 'mutfak', [kilo, mutfak]);
    e = readWidgetStore(home)[H];
    expect(e).toBeUndefined();
  });

  it('a legacy entry is never rewritten from declarations without a legacy main (failed manifest, or moved to widgets[])', () => {
    writeRaw({ [H]: { on: true, since: '2026-12-02T20:00:00.000Z', keySha256: 'a'.repeat(64) } });
    const before = readFileSync(widgetStorePath(home), 'utf-8');
    const authoredMain = { id: 'main', declSha: shaOf('main', {}) };
    for (const decls of [[], [authoredMain], [kilo, mutfak]]) {
      materializeWidgetMap(home, H, decls);
      expect(setOneWidgetOff(home, H, 'main', decls)).toBe(false);
      expect(setOneWidgetOff(home, H, 'kilo', decls)).toBe(false);
      expect(readFileSync(widgetStorePath(home), 'utf-8')).toBe(before);
    }
    // The owner's "Telefona gönder" on the moved App: the key stays, only the consented widget is on.
    setWidgetConsent(home, H, authoredMain, [authoredMain], new Date('2026-12-04T10:00:00Z'));
    const e = readWidgetStore(home)[H];
    expect(e.keySha256).toBe('a'.repeat(64));
    expect(e.since).toBe('2026-12-02T20:00:00.000Z');
    expect(e.widgets).toEqual({ main: { on: true, consentAt: '2026-12-04T10:00:00.000Z', declSha: authoredMain.declSha, order: -1 } });
  });

  it('turning off an id the map does not hold writes nothing', () => {
    setWidgetConsent(home, H, kilo, [kilo, mutfak]);
    const before = readFileSync(widgetStorePath(home), 'utf-8');
    expect(setOneWidgetOff(home, H, 'mutfak', [kilo, mutfak])).toBe(false);
    expect(setOneWidgetOff(home, H, 'nope', [kilo, mutfak])).toBe(false);
    expect(readFileSync(widgetStorePath(home), 'utf-8')).toBe(before);
  });

  it('a legacy entry: turning main off removes it', () => {
    writeRaw({ [H]: { on: true, since: '2026-12-02T20:00:00.000Z' } });
    setOneWidgetOff(home, H, 'main', [legacyMain]);
    expect(readWidgetStore(home)[H]).toBeUndefined();
  });

  it('the map survives an install, which records scriptV 5 (taps land signed in)', () => {
    setWidgetConsent(home, H, kilo, [kilo]);
    setWidgetKey(home, H, 'k'.repeat(43));
    const e = readWidgetStore(home)[H];
    expect(e.scriptV).toBe(5);
    expect(installedScriptV(e)).toBe(5);
    expect(e.widgets?.kilo.on).toBe(true);
    // and a consent after the install keeps both
    setWidgetConsent(home, H, mutfak, [kilo, mutfak]);
    const e2 = readWidgetStore(home)[H];
    expect(e2.scriptV).toBe(5);
    expect(e2.keySha256).toBe(e.keySha256);
    expect(Object.keys(e2.widgets ?? {})).toEqual(['kilo', 'mutfak']);
  });

  it('review r1 (old-client-migration-boundary): a v3 copy of the agents widget is old for it, not for an App; its install records v5', () => {
    const v3 = { on: true, keySha256: 'a'.repeat(64), scriptV: 3 as const };
    expect(isOldCopy(v3, AGENTS_SCRIPT_V)).toBe(true);
    expect(isOldCopy(v3)).toBe(false); // an App's tap-link copy stays fine
    expect(isOldCopy({ ...v3, scriptV: 4 }, AGENTS_SCRIPT_V)).toBe(false);
    expect(TAP_SCRIPT_V).toBeLessThan(AGENTS_SCRIPT_V);
    placeDcWidget(home, 'threads', THREADS_ID, 'medium');
    expect(setDcKey(home, 'threads', 'k'.repeat(43))).toBe(true);
    const after = readWidgetStore(home)[THREADS_SOURCE];
    expect(after.scriptV).toBe(5);
    expect(isOldCopy(after, AGENTS_SCRIPT_V)).toBe(false);
    // v5: a copy below it opens Safari's password page on a tap, so every copy is old for it.
    expect(isOldCopy({ ...v3, scriptV: 4 }, SIGNIN_SCRIPT_V)).toBe(true);
    expect(isOldCopy(after, SIGNIN_SCRIPT_V)).toBe(false);
  });

  it('no phone key: no script version; a missing since is absent, never 1970', () => {
    writeRaw({ [H]: { on: true } });
    const e = readWidgetStore(home)[H];
    expect(installedScriptV(e)).toBeNull();
    expect(e.since).toBeUndefined();
  });

  it('setWidgetOff removes every widget and the key', () => {
    setWidgetConsent(home, H, kilo, [kilo]);
    setWidgetOff(home, H);
    expect(readWidgetStore(home)).toEqual({});
  });

  it('a symlinked img folder makes the store unreadable (nothing on)', () => {
    setWidgetConsent(home, H, kilo, [kilo]);
    symlinkSync(tmpdir(), join(home, '.dreamcontext', 'widgets', 'img'));
    expect(readWidgetStore(home)).toEqual({});
  });
});

describe('threads-widget T1: the Threads source in the store', () => {
  it('adds on top at medium, resizes only to its sizes, removes with its key', () => {
    const v = join(home, 'projects', 'alpha');
    mkdirSync(v, { recursive: true });
    placeDcWidget(home, v, 'waiting', 'medium');
    placeDcWidget(home, 'threads', THREADS_ID);
    const slots = boardSlots(readWidgetStore(home));
    expect(slots[0]).toMatchObject({ source: THREADS_SOURCE, id: 'threads', size: 'medium' });
    expect(readWidgetStore(home)[THREADS_SOURCE].dc).toEqual({ scope: 'threads' });
    expect(setWidgetSize(home, THREADS_SOURCE, 'threads', 'large', THREADS_SIZES)).toBe(true);
    expect(boardSlots(readWidgetStore(home))[0].size).toBe('large');
    expect(setDcKey(home, 'threads', 'K'.repeat(43))).toBe(true);
    expect(dcEntryForKey(readWidgetStore(home), 'K'.repeat(43))?.source).toBe(THREADS_SOURCE);
    expect(() => placeDcWidget(home, 'threads', 'waiting')).toThrow();
    expect(() => placeDcWidget(home, v, 'threads')).toThrow();
    expect(unplaceDcWidget(home, 'threads', THREADS_ID)).toBe(true);
    expect(readWidgetStore(home)[THREADS_SOURCE]).toBeUndefined();
    expect(dcEntryForKey(readWidgetStore(home), 'K'.repeat(43))).toBeNull();
  });

  it('seeding marks keep each other (board.json is read, merged, written)', () => {
    markDcSeeded(home);
    markThreadsSeeded(home);
    expect([dcSeeded(home), threadsSeeded(home)]).toEqual([true, true]);
    const fresh = mkdtempSync(join(tmpdir(), 'dc-wstore-'));
    try {
      markThreadsSeeded(fresh);
      markDcSeeded(fresh);
      expect([dcSeeded(fresh), threadsSeeded(fresh)]).toEqual([true, true]);
    } finally { rmSync(fresh, { recursive: true, force: true }); }
  });

  it('the reader keeps a scope only under its own key', () => {
    const v = join(home, 'projects', 'alpha');
    mkdirSync(v, { recursive: true });
    const vk = dcSourceKey(v);
    const on = { on: true, widgets: { threads: { on: true }, waiting: { on: true } } };
    writeRaw({
      [THREADS_SOURCE]: { ...on, dc: { vault: v } },
      [vk]: { ...on, dc: { scope: 'threads' } },
      [H]: { ...on, dc: { scope: 'threads', vault: v } },
    });
    const s = readWidgetStore(home);
    expect(s[THREADS_SOURCE].dc).toBeUndefined();
    expect(s[vk].dc).toBeUndefined();
    expect(s[H].dc).toBeUndefined();
    writeRaw({ [THREADS_SOURCE]: { ...on, dc: { scope: 'threads' } }, [vk]: { ...on, dc: { vault: v } } });
    const ok = readWidgetStore(home);
    expect(ok[THREADS_SOURCE].dc).toEqual({ scope: 'threads' });
    expect(ok[vk].dc).toEqual({ vault: v });
  });
});
