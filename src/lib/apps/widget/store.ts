/**
 * Which App widgets are on, the owner's consent for each, and the sha256 of each App's phone key
 * (telefon-widget r2 D5; widget-coklu-gorsel D3, D14, D15, G2).
 * `~/.dreamcontext/widgets/apps.json` (0600, its folder 0700, never a symlink): the owner's store,
 * kept out of every agent session by deny rules and the owner-store write gate. The key itself is
 * never stored: the phone holds it, the Mac keeps only its hash.
 *
 * One entry per App: `on` = at least one widget on (it drives the key check), `widgets` = each
 * widget's own on, consent time and the sha of the declaration the owner consented to. An entry
 * written before multi-widget has no `widgets` map: its legacy `main` is served as before until
 * the owner's first tap in the new sheet writes the map (the legacy arm of {@link servable}).
 */
import { lstatSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { assertAppHash, readJsonStrict, writeJsonAtomic } from '../data-consent.js';
import { WIDGET_ID_RE, type WidgetDecl } from './doc.js';

export interface WidgetConsent {
  on: boolean;
  /** When the owner tapped "Telefona gönder" (ISO). */
  consentAt?: string;
  /** sha256 of the declaration consented to ({@link declSha}). */
  declSha?: string;
}

export interface WidgetEntry {
  /** At least one widget of the App is on. */
  on: boolean;
  /** sha256 hex of the phone key; absent until a phone was installed. */
  keySha256?: string;
  /** When the App's first widget was turned on (ISO); absent on an entry that lost it ("eski kurulum"). */
  since?: string;
  /** The phone script version the last install page handed out (absent = a phone installed before v2, if any). */
  scriptV?: 1 | 2;
  /** Per widget (absent = an entry written before multi-widget: the legacy arm). */
  widgets?: Record<string, WidgetConsent>;
}

export type WidgetStore = Record<string, WidgetEntry>;

export function widgetsDir(home: string): string {
  return join(home, '.dreamcontext', 'widgets');
}

export function widgetStorePath(home: string): string {
  return join(widgetsDir(home), 'apps.json');
}

/** Converted widget images (D13): `<sha16>.jpg`, served only with the App's key. */
export function widgetImgDir(home: string): string {
  return join(widgetsDir(home), 'img');
}

/** The folder itself must not be a symlink (a planted link would carry the store elsewhere). */
export function assertWidgetsDir(home: string): void {
  for (const dir of [widgetsDir(home), widgetImgDir(home)]) {
    try {
      if (lstatSync(dir).isSymbolicLink()) throw new Error('a widgets folder is a symlink; refusing it');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** The store; missing or unreadable = empty (nothing on). Keeps `widgets`, `scriptV`, `consentAt`, `declSha`. */
export function readWidgetStore(home: string): WidgetStore {
  try {
    assertWidgetsDir(home);
    const raw = readJsonStrict(widgetStorePath(home));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: WidgetStore = {};
    for (const [hash, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!/^[0-9a-f]{16}$/.test(hash) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
      const e = v as Record<string, unknown>;
      const entry: WidgetEntry = {
        on: e.on === true,
        ...(typeof e.keySha256 === 'string' && HEX64.test(e.keySha256) ? { keySha256: e.keySha256 } : {}),
        ...(typeof e.since === 'string' && !Number.isNaN(Date.parse(e.since)) ? { since: e.since } : {}),
        ...(e.scriptV === 1 || e.scriptV === 2 ? { scriptV: e.scriptV } : {}),
      };
      // "No map" = the own property is absent; `widgets: {}` is a map (strict arm, nothing served).
      if (own(e, 'widgets')) {
        const map: Record<string, WidgetConsent> = {};
        const m = e.widgets;
        if (m && typeof m === 'object' && !Array.isArray(m)) {
          for (const id of Object.keys(m)) {
            if (!WIDGET_ID_RE.test(id)) continue;
            const w = (m as Record<string, unknown>)[id];
            if (!w || typeof w !== 'object' || Array.isArray(w)) continue;
            const c = w as Record<string, unknown>;
            map[id] = {
              on: c.on === true,
              ...(typeof c.consentAt === 'string' ? { consentAt: c.consentAt } : {}),
              ...(typeof c.declSha === 'string' && HEX64.test(c.declSha) ? { declSha: c.declSha } : {}),
            };
          }
        }
        entry.widgets = map;
      }
      out[hash] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

function write(home: string, store: WidgetStore): void {
  assertWidgetsDir(home);
  writeJsonAtomic(widgetStorePath(home), store);
}

/** The tool a widget runs, as far as consent cares (D15): its id, method and path. */
export interface DeclTool { id: string; method: string; path: string }

/** sha256 of what the owner consents to: the widget id, its tool's id, method and path, and its params in key order. */
export function declSha(decl: Pick<WidgetDecl, 'id' | 'params'>, tool: DeclTool): string {
  const params = Object.keys(decl.params ?? {}).sort().map((k) => [k, (decl.params as Record<string, unknown>)[k]]);
  return createHash('sha256').update(JSON.stringify([decl.id, tool.id, tool.method, tool.path, params]), 'utf-8').digest('hex');
}

/** A declared widget as {@link servable} needs it. */
export interface DeclState { id: string; legacy?: boolean; declSha: string }

export type Servable = 'on' | 'changed' | 'off';

/**
 * G2, the one decision every summary and image route (fixed and quick) and every hold uses:
 * a widget's doc reaches the phone only when it is on AND consented AND its declaration is the one
 * consented to. Strict arm: the entry has a `widgets` map (own property), the widget's `on` is
 * true, `consentAt` is a string and `declSha` equal ('changed' when it differs). Legacy arm, only
 * while the entry has NO map: the entry is on and the widget is the legacy `main`.
 */
export function servable(entry: WidgetEntry | undefined, decl: DeclState): Servable {
  if (!entry || entry.on !== true) return 'off';
  if (own(entry, 'widgets')) {
    const map = entry.widgets ?? {};
    if (!own(map, decl.id)) return 'off';
    const w = map[decl.id];
    if (!w || w.on !== true || typeof w.consentAt !== 'string') return 'off';
    return w.declSha === decl.declSha ? 'on' : 'changed';
  }
  return decl.legacy === true && decl.id === 'main' ? 'on' : 'off';
}

/**
 * The map as it stands, the legacy `main` written out (consent = `since`) when the entry has none.
 * null = an entry on the legacy arm whose declarations carry no legacy `main` (the manifest failed
 * to load, or the author moved to `widgets[]`): no map can be written from it without dropping the
 * owner's consent and the phone key, so every writer leaves such an entry as it is.
 */
function mapOf(entry: WidgetEntry | undefined, decls: readonly DeclState[]): Record<string, WidgetConsent> | null {
  if (entry && own(entry, 'widgets')) return { ...(entry.widgets ?? {}) };
  const map: Record<string, WidgetConsent> = {};
  if (!entry?.on) return map;
  const legacy = decls.find((d) => d.legacy && d.id === 'main');
  if (!legacy) return null;
  map.main = { on: true, consentAt: entry.since ?? new Date(0).toISOString(), declSha: legacy.declSha };
  return map;
}

function put(store: WidgetStore, hash: string, prev: WidgetEntry | undefined, map: Record<string, WidgetConsent>, now: Date): WidgetEntry | null {
  const anyOn = Object.values(map).some((w) => w.on === true);
  if (!anyOn) { delete store[hash]; return null; }
  const entry: WidgetEntry = {
    on: true,
    ...(prev?.keySha256 ? { keySha256: prev.keySha256 } : {}),
    ...(prev?.on && prev.since ? { since: prev.since } : prev?.on ? {} : { since: now.toISOString() }),
    ...(prev?.scriptV ? { scriptV: prev.scriptV } : {}),
    widgets: map,
  };
  store[hash] = entry;
  return entry;
}

/**
 * The sheet's first open (D15): an entry still on the legacy arm gets its map written with the
 * current declaration, so a later change of that declaration is "changed" like any other.
 */
export function materializeWidgetMap(home: string, hash: string, decls: readonly DeclState[]): void {
  assertAppHash(hash);
  const store = readWidgetStore(home);
  const prev = store[hash];
  if (!prev?.on || own(prev, 'widgets')) return;
  const map = mapOf(prev, decls);
  if (!map) return;
  put(store, hash, prev, map, new Date());
  write(home, store);
}

/** The owner's "Telefona gönder" (D15): the widget on, consent recorded for this declaration, in one step. */
export function setWidgetConsent(home: string, hash: string, decl: DeclState, decls: readonly DeclState[], now: Date = new Date()): WidgetEntry {
  assertAppHash(hash);
  const store = readWidgetStore(home);
  const prev = store[hash];
  // A legacy entry no map can be written from starts an empty one: the key stays, the new widget is the only one on.
  const map = mapOf(prev, decls) ?? {};
  map[decl.id] = { on: true, consentAt: now.toISOString(), declSha: decl.declSha };
  const entry = put(store, hash, prev, map, now)!;
  write(home, store);
  return entry;
}

/**
 * Turn one widget off; the last one off removes the entry and its key (as before).
 * false = nothing to turn off (no entry, an id the map does not hold, or a legacy entry no map can
 * be written from): the store is not touched.
 */
export function setOneWidgetOff(home: string, hash: string, id: string, decls: readonly DeclState[], now: Date = new Date()): boolean {
  assertAppHash(hash);
  const store = readWidgetStore(home);
  const prev = store[hash];
  if (!prev) return false;
  const map = mapOf(prev, decls);
  if (!map || !own(map, id)) return false;
  // Turning off keeps nothing for later: the next on asks for consent again.
  delete map[id];
  put(store, hash, prev, map, now);
  write(home, store);
  return true;
}

/** Turn every widget of an App off: the entry and its key go, so a phone that still asks gets the same 404 as a stranger. */
export function setWidgetOff(home: string, hash: string): void {
  assertAppHash(hash);
  const store = readWidgetStore(home);
  if (!(hash in store)) return;
  delete store[hash];
  write(home, store);
}

/** A new phone key (256 bits, base64url). */
export function newWidgetKey(): string {
  return randomBytes(32).toString('base64url');
}

export function keyHash(key: string): string {
  return createHash('sha256').update(key, 'utf-8').digest('hex');
}

/** Store the hash of the key a phone just received (the previous phone's key stops working) and the script version it got; the map is kept. */
export function setWidgetKey(home: string, hash: string, key: string, scriptV: 1 | 2 = 2): boolean {
  assertAppHash(hash);
  const store = readWidgetStore(home);
  const e = store[hash];
  if (!e?.on) return false;
  store[hash] = { ...e, keySha256: keyHash(key), scriptV };
  write(home, store);
  return true;
}

/** Constant-time: does `key` match the stored hash? */
export function keyMatches(entry: WidgetEntry | undefined, key: string): boolean {
  if (!entry?.on || !entry.keySha256) return false;
  const a = Buffer.from(keyHash(key), 'hex');
  const b = Buffer.from(entry.keySha256, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The installed script version: null when no phone has a key; a key without a version is a v1 phone (installed before this work). */
export function installedScriptV(entry: WidgetEntry | undefined): 1 | 2 | null {
  if (!entry?.keySha256) return null;
  return entry.scriptV ?? 1;
}
