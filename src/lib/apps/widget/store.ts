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
import { lstatSync, realpathSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { assertAppHash, readJsonStrict, writeJsonAtomic } from '../data-consent.js';
import { WIDGET_ID_RE, WIDGET_SIZES, type WidgetDecl, type WidgetSize } from './doc.js';
import { isSafeInsightSlug } from '../../lab/store.js';

export interface WidgetConsent {
  on: boolean;
  /** When the owner tapped "Telefona gönder" (ISO). */
  consentAt?: string;
  /** sha256 of the declaration consented to ({@link declSha}). */
  declSha?: string;
  /** Its place on the phone's Widgets board: lower is higher up, one order over every source (widget-ekleme-2 C1). */
  order?: number;
  /** The size it is drawn at on the board (one of its declared sizes). */
  size?: WidgetSize;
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
  /** A dreamcontext source (widget-ekleme-2 D8): the vault root (realpath) whose Super it shows,
   *  keyed {@link dcSourceKey} of that root; or one Lab insight of a vault (insight-widget D1),
   *  keyed {@link labSourceKey}. No App path ever writes such an entry. */
  dc?: DcScope;
}

/** What a dreamcontext source shows: a vault's Super widgets, or one Lab insight of a vault. */
export type DcScope = { vault: string } | { lab: { vault: string; slug: string } };

/** The vault of a Super source (null for an insight source). */
export const dcVaultOf = (e: WidgetEntry | undefined): string | null => (e?.dc && 'vault' in e.dc ? e.dc.vault : null);
/** The insight of an insight source (null otherwise). */
export const dcLabOf = (e: WidgetEntry | undefined): { vault: string; slug: string } | null => (e?.dc && 'lab' in e.dc ? e.dc.lab : null);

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
const isSize = (v: unknown): v is WidgetSize => typeof v === 'string' && (WIDGET_SIZES as readonly string[]).includes(v);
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
        ...(e.dc && typeof e.dc === 'object' && typeof (e.dc as { vault?: unknown }).vault === 'string' && (e.dc as { vault: string }).vault.startsWith('/')
          ? { dc: { vault: (e.dc as { vault: string }).vault } } : {}),
      };
      // An insight source is kept only under its own key, for an absolute vault and a safe slug:
      // a copied or edited entry never shows another insight than the one its key names.
      if (e.dc && typeof e.dc === 'object' && 'lab' in (e.dc as object)) {
        const lab = (e.dc as { lab?: unknown }).lab as { vault?: unknown; slug?: unknown } | null;
        if (!lab || typeof lab.vault !== 'string' || !lab.vault.startsWith('/') || typeof lab.slug !== 'string'
          || !isSafeInsightSlug(lab.slug) || labKeyOf(lab.vault, lab.slug) !== hash) continue;
        entry.dc = { lab: { vault: lab.vault, slug: lab.slug } };
      }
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
              ...(typeof c.order === 'number' && Number.isFinite(c.order) ? { order: c.order } : {}),
              ...(isSize(c.size) ? { size: c.size } : {}),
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
export function setWidgetConsent(home: string, hash: string, decl: DeclState, decls: readonly DeclState[], now: Date = new Date(), place?: { size?: WidgetSize; sizes?: readonly WidgetSize[] }): WidgetEntry {
  assertAppHash(hash);
  assertNotDc(readWidgetStore(home)[hash]);
  const store = readWidgetStore(home);
  const prev = store[hash];
  // A legacy entry no map can be written from starts an empty one: the key stays, the new widget is the only one on.
  const map = mapOf(prev, decls) ?? {};
  const was = map[decl.id];
  // A re-consent ("Needs your OK") keeps its place and size; a new one goes on top (C1).
  const order = typeof was?.order === 'number' ? was.order : topOrder(store);
  const size = was?.size && (!place?.sizes || place.sizes.includes(was.size)) ? was.size : pickSize(place?.size, place?.sizes);
  map[decl.id] = { on: true, consentAt: now.toISOString(), declSha: decl.declSha, order, ...(size ? { size } : {}) };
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

// ─── The phone's Widgets board (widget-ekleme-2 C1, D8) ──────────────────────────────────

/** An App path never writes a dreamcontext source's entry (C1: a dc key and an App hash never share a record). */
function assertNotDc(entry: WidgetEntry | undefined): void {
  if (entry?.dc) throw new Error('that key is a dreamcontext widget source, not an App');
}

/** The order that puts a widget on top: below every order the store holds, over every source. */
function topOrder(store: WidgetStore): number {
  let min = 0;
  for (const e of Object.values(store)) for (const w of Object.values(e.widgets ?? {})) if (typeof w.order === 'number' && w.order < min) min = w.order;
  return min - 1;
}

/** The size asked for when the widget allows it, else its first allowed size. */
function pickSize(asked: WidgetSize | undefined, sizes: readonly WidgetSize[] | undefined): WidgetSize | undefined {
  if (!sizes?.length) return asked;
  return asked && sizes.includes(asked) ? asked : sizes[0];
}

/** dreamcontext's own widgets (D2). */
export const DC_WIDGET_IDS = ['waiting', 'now'] as const;
export type DcWidgetId = (typeof DC_WIDGET_IDS)[number];
export const DC_WIDGET_SIZES: Readonly<Record<DcWidgetId, readonly WidgetSize[]>> = { waiting: ['small', 'medium', 'large'], now: ['small', 'medium'] };
export const isDcWidgetId = (v: unknown): v is DcWidgetId => typeof v === 'string' && (DC_WIDGET_IDS as readonly string[]).includes(v);

/** A vault root as the dc source records it: its realpath (the folder may be gone: the path as given). */
export function dcVaultRoot(root: string): string {
  try { return realpathSync(root); } catch { return root; }
}

/** One vault's dreamcontext source key (D8): 16 hex of sha256('dc:' + realpath(root)). */
export function dcSourceKey(vaultRoot: string): string {
  return createHash('sha256').update(`dc:${dcVaultRoot(vaultRoot)}`, 'utf-8').digest('hex').slice(0, 16);
}

/** The one widget id of an insight source. */
export const LAB_WIDGET_ID = 'insight';

/** 16 hex of sha256('lab:' + vault realpath + ':' + slug), the vault already resolved. */
export function labKeyOf(vaultReal: string, slug: string): string {
  return createHash('sha256').update(`lab:${vaultReal}:${slug}`, 'utf-8').digest('hex').slice(0, 16);
}

/** One insight's source key (insight-widget D1): one per (project, insight). */
export function labSourceKey(vaultRoot: string, slug: string): string {
  return labKeyOf(dcVaultRoot(vaultRoot), slug);
}

/**
 * Add one insight of a vault as a widget (insight-widget D4): on top, at the asked size when the
 * render allows it. Already on: nothing moves.
 */
export function placeLabWidget(home: string, vaultRoot: string, slug: string, sizes: readonly WidgetSize[], size?: WidgetSize): { key: string; entry: WidgetEntry } {
  if (!isSafeInsightSlug(slug)) throw new Error('bad insight slug');
  const vault = dcVaultRoot(vaultRoot);
  const key = labKeyOf(vault, slug);
  const store = readWidgetStore(home);
  const prev = store[key];
  if (prev && !dcLabOf(prev)) throw new Error('that key belongs to another source');
  const map = { ...(prev?.widgets ?? {}) };
  if (!map[LAB_WIDGET_ID]?.on) map[LAB_WIDGET_ID] = { on: true, order: topOrder(store), size: pickSize(size, sizes)! };
  const entry: WidgetEntry = {
    on: true,
    ...(prev?.keySha256 ? { keySha256: prev.keySha256 } : {}),
    since: prev?.since ?? new Date().toISOString(),
    ...(prev?.scriptV ? { scriptV: prev.scriptV } : {}),
    widgets: map,
    dc: { lab: { vault, slug } },
  };
  store[key] = entry;
  write(home, store);
  return { key, entry };
}

/**
 * Remove one widget of a dreamcontext source by its key (an insight source's card may be gone or
 * hidden, so it is never looked up by vault). The last one removed drops the entry and its Home
 * Screen key. false = not on, or the key is an App's.
 */
export function unplaceByKey(home: string, key: string, id: string): boolean {
  const store = readWidgetStore(home);
  const prev = store[key];
  if (!prev?.dc || !prev.widgets?.[id]) return false;
  const map = { ...prev.widgets };
  delete map[id];
  if (!Object.values(map).some((w) => w.on)) delete store[key];
  else store[key] = { ...prev, widgets: map };
  write(home, store);
  return true;
}

/** Store an insight source's new Home Screen key (the earlier copy stops). */
export function setLabKey(home: string, key: string, phoneKey: string): boolean {
  const store = readWidgetStore(home);
  const e = store[key];
  if (!dcLabOf(e) || !e.on) return false;
  store[key] = { ...e, keySha256: keyHash(phoneKey), scriptV: 2 };
  write(home, store);
  return true;
}

/**
 * Add one of a vault's dreamcontext widgets (D4): on top of the board, at the asked size when
 * allowed. Already on: nothing moves. No consent: the data is his own (D8).
 */
export function placeDcWidget(home: string, vaultRoot: string, id: DcWidgetId, size?: WidgetSize): WidgetEntry {
  const key = dcSourceKey(vaultRoot);
  const store = readWidgetStore(home);
  const prev = store[key];
  if (prev && !dcVaultOf(prev)) throw new Error('that key belongs to an App');
  const map = { ...(prev?.widgets ?? {}) };
  if (!map[id]?.on) map[id] = { on: true, order: topOrder(store), size: pickSize(size, DC_WIDGET_SIZES[id])! };
  const entry: WidgetEntry = {
    on: true,
    ...(prev?.keySha256 ? { keySha256: prev.keySha256 } : {}),
    since: prev?.since ?? new Date().toISOString(),
    ...(prev?.scriptV ? { scriptV: prev.scriptV } : {}),
    widgets: map,
    dc: { vault: dcVaultRoot(vaultRoot) },
  };
  store[key] = entry;
  write(home, store);
  return entry;
}

/**
 * Remove one of a vault's dreamcontext widgets; the last one removed drops the entry and its
 * Home Screen key (as an App's last off does). false = it was not on.
 */
export function unplaceDcWidget(home: string, vaultRoot: string, id: DcWidgetId): boolean {
  const key = dcSourceKey(vaultRoot);
  const store = readWidgetStore(home);
  const prev = store[key];
  if (!dcVaultOf(prev) || !prev!.widgets?.[id]) return false;
  const map = { ...prev!.widgets };
  delete map[id];
  if (!Object.values(map).some((w) => w.on)) delete store[key];
  else store[key] = { ...prev!, widgets: map };
  write(home, store);
  return true;
}

/** Store the dc source's new Home Screen key (C2 `/dc/install`): the earlier copy stops. */
export function setDcKey(home: string, vaultRoot: string, key: string): boolean {
  const k = dcSourceKey(vaultRoot);
  const store = readWidgetStore(home);
  const e = store[k];
  if (!dcVaultOf(e) || !e.on) return false;
  store[k] = { ...e, keySha256: keyHash(key), scriptV: 2 };
  write(home, store);
  return true;
}

/** The dc entry whose Home Screen key this is (constant-time against each dc entry; G6). */
export function dcEntryForKey(store: WidgetStore, key: string): { source: string; entry: WidgetEntry } | null {
  let hit: { source: string; entry: WidgetEntry } | null = null;
  for (const [source, entry] of Object.entries(store)) {
    if (!entry.dc) continue;
    // Every dc entry is compared (no early exit), so the time says nothing about which matched.
    if (keyMatches(entry, key) && !hit) hit = { source, entry };
  }
  return hit;
}

/** One board slot: a source key (an App hash or a dc source key), a widget id, its order and size. */
export interface BoardSlot { source: string; id: string; order: number; size?: WidgetSize; consentAt?: string }

/** Every widget on, by board order (C1 `boardOrder`): a widget with no order yet (written before the board) goes on top, newest first. */
export function boardSlots(store: WidgetStore): BoardSlot[] {
  const out: Array<BoardSlot & { has: boolean }> = [];
  for (const [source, e] of Object.entries(store)) {
    if (!e.on || !e.widgets) continue;
    for (const [id, w] of Object.entries(e.widgets)) {
      if (!w.on) continue;
      out.push({ source, id, order: typeof w.order === 'number' ? w.order : Number.NEGATIVE_INFINITY, has: typeof w.order === 'number', ...(w.size ? { size: w.size } : {}), ...(w.consentAt ? { consentAt: w.consentAt } : {}) });
    }
  }
  return out
    .sort((a, b) => (a.has !== b.has ? (a.has ? 1 : -1) : a.has ? a.order - b.order : (b.consentAt ?? '').localeCompare(a.consentAt ?? '')))
    .map(({ has: _h, ...slot }) => slot);
}

/**
 * Reorder (C1 `reorderNamed`): the named widgets take the order slots they already hold, in the
 * posted sequence; every other widget keeps its slot. A named widget that is not on = false,
 * nothing written. A widget with no order yet first gets one above the rest.
 */
export function reorderNamed(home: string, named: ReadonlyArray<{ source: string; id: string }>): boolean {
  const store = readWidgetStore(home);
  const seen = new Set<string>();
  for (const n of named) {
    const k = `${n.source}:${n.id}`;
    if (seen.has(k) || !store[n.source]?.widgets?.[n.id]?.on) return false;
    seen.add(k);
  }
  // Orders written out first (the legacy ones on top, newest first), so every slot is a number.
  const slots = boardSlots(store);
  const missing = slots.filter((s) => !Number.isFinite(s.order));
  let top = topOrder(store);
  for (const s of [...missing].reverse()) { store[s.source].widgets![s.id] = { ...store[s.source].widgets![s.id], order: top }; top--; }
  const held = named.map((n) => store[n.source].widgets![n.id].order as number).sort((a, b) => a - b);
  named.forEach((n, i) => { store[n.source].widgets![n.id] = { ...store[n.source].widgets![n.id], order: held[i] }; });
  write(home, store);
  return true;
}

/** Resize one widget (C1 `setWidgetSize`): only to one of its allowed sizes. false = not on, or not allowed. */
export function setWidgetSize(home: string, source: string, id: string, size: WidgetSize, allowed: readonly WidgetSize[]): boolean {
  if (!allowed.includes(size)) return false;
  const store = readWidgetStore(home);
  const w = store[source]?.widgets?.[id];
  if (!w?.on) return false;
  store[source].widgets![id] = { ...w, size };
  write(home, store);
  return true;
}

/** `~/.dreamcontext/widgets/board.json`: the board's own marks (the dc seed, D3). Never touched by a remove. */
function boardMarksPath(home: string): string {
  return join(widgetsDir(home), 'board.json');
}

/** The board was seeded once with dreamcontext's two widgets (D3): a later empty board stays empty. */
export function dcSeeded(home: string): boolean {
  try {
    assertWidgetsDir(home);
    const raw = readJsonStrict(boardMarksPath(home)) as { dcSeeded?: unknown } | null;
    return raw?.dcSeeded === true;
  } catch { return false; }
}

export function markDcSeeded(home: string): void {
  assertWidgetsDir(home);
  writeJsonAtomic(boardMarksPath(home), { dcSeeded: true });
}
