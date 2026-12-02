/**
 * Which App widgets are on, and the sha256 of each one's phone key (telefon-widget r2, D5).
 * `~/.dreamcontext/widgets/apps.json` (0600, its folder 0700, never a symlink): the owner's store,
 * kept out of every agent session by deny rules and the owner-store write gate. The key itself is
 * never stored: the phone holds it, the Mac keeps only its hash.
 */
import { lstatSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { assertAppHash, readJsonStrict, writeJsonAtomic } from '../data-consent.js';

export interface WidgetEntry {
  on: boolean;
  /** sha256 hex of the phone key; absent until a phone was installed. */
  keySha256?: string;
  /** When the widget was turned on (ISO). */
  since: string;
}

export type WidgetStore = Record<string, WidgetEntry>;

export function widgetsDir(home: string): string {
  return join(home, '.dreamcontext', 'widgets');
}

export function widgetStorePath(home: string): string {
  return join(widgetsDir(home), 'apps.json');
}

/** The folder itself must not be a symlink (a planted link would carry the store elsewhere). */
function assertDir(home: string): void {
  try {
    if (lstatSync(widgetsDir(home)).isSymbolicLink()) throw new Error('the widgets folder is a symlink; refusing it');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

const HEX64 = /^[0-9a-f]{64}$/;

/** The store; missing or unreadable = empty (nothing on). */
export function readWidgetStore(home: string): WidgetStore {
  try {
    assertDir(home);
    const raw = readJsonStrict(widgetStorePath(home));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: WidgetStore = {};
    for (const [hash, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!/^[0-9a-f]{16}$/.test(hash) || !v || typeof v !== 'object') continue;
      const e = v as Record<string, unknown>;
      out[hash] = {
        on: e.on === true,
        ...(typeof e.keySha256 === 'string' && HEX64.test(e.keySha256) ? { keySha256: e.keySha256 } : {}),
        since: typeof e.since === 'string' ? e.since : new Date(0).toISOString(),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function write(home: string, store: WidgetStore): void {
  assertDir(home);
  writeJsonAtomic(widgetStorePath(home), store);
}

/** Turn an App's widget on (its key, if any, is kept: the phone already installed keeps working). */
export function setWidgetOn(home: string, hash: string, now: Date = new Date()): WidgetEntry {
  assertAppHash(hash);
  const store = readWidgetStore(home);
  const prev = store[hash];
  const entry: WidgetEntry = { on: true, ...(prev?.keySha256 ? { keySha256: prev.keySha256 } : {}), since: prev?.on ? prev.since : now.toISOString() };
  store[hash] = entry;
  write(home, store);
  return entry;
}

/** Turn it off: the entry and its key go, so a phone that still asks gets the same 404 as a stranger. */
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

/** Store the hash of the key a phone just received (the previous phone's key stops working). */
export function setWidgetKey(home: string, hash: string, key: string): boolean {
  assertAppHash(hash);
  const store = readWidgetStore(home);
  const e = store[hash];
  if (!e?.on) return false;
  store[hash] = { ...e, keySha256: keyHash(key) };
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
