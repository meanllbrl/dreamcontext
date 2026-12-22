import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { isMacPhoneSurface } from '../../../lib/phoneSurface';
import { registerServiceWorker } from './phoneState';

/**
 * The phone's notification opt-in (Mac mode), in the session drawer. iPhone web push needs the
 * app on the Home Screen, a fixed https address (a quick tunnel's changes every start, which an
 * installed app cannot follow) and a tap to grant permission, so the row says which step is next.
 * Any other phone browser (Android Chrome, Firefox) subscribes from a plain tab, so there the
 * button shows on a quick address too (owner, 2026-10-17, on Android: no notification ever came):
 * the subscription lives until Mac mode ends, which signs the phone out anyway, and the next
 * start asks once more.
 */

export type PushOptInState =
  | 'hidden'        // not the phone surface, or this browser has no web push at all
  | 'quick'         // an iPhone on a quick tunnel address: notifications need the fixed address
  | 'install'       // an iPhone browser tab: add to Home Screen first
  | 'off'           // push works here (the iPhone app, or any other phone browser), not subscribed yet: offer the button
  | 'on'            // subscribed on this device
  | 'blocked';      // the owner said no (iOS Settings or the browser's site settings to undo)

export interface PushEnv {
  phone: boolean;
  /** iPhone / iPad: web push only for a Home Screen app, on one stable origin. */
  ios: boolean;
  hostname: string;
  standalone: boolean;
  pushSupported: boolean;
  permission: 'default' | 'granted' | 'denied';
  subscribed: boolean;
}

/** Pure: which step the opt-in row shows. */
export function pushOptInState(e: PushEnv): PushOptInState {
  if (!e.phone) return 'hidden';
  const quick = isQuickAddress(e.hostname);
  if (e.ios) {
    if (quick) return 'quick';
    if (!e.standalone) return 'install';
  }
  // Not an iPhone and no web push (an in-app browser, say): a fixed address would not help.
  if (!e.pushSupported) return 'hidden';
  if (e.permission === 'denied') return 'blocked';
  return e.permission === 'granted' && e.subscribed ? 'on' : 'off';
}

/** A quick tunnel's address, new on every Mac mode start. */
export function isQuickAddress(hostname: string): boolean {
  return /\.trycloudflare\.com$/i.test(hostname);
}

function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  // iPadOS reports a Mac; a Mac has no touch points.
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isStandalone(): boolean {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  } catch { return false; }
}

function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    return reg ? await reg.pushManager.getSubscription() : null;
  } catch { return null; }
}

/** The VAPID key the server signs with, as the bytes pushManager.subscribe wants. */
function keyBytes(b64u: string): Uint8Array {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64u.length % 4)) % 4);
  const raw = atob(b64);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Same bytes? (a subscription made for another VAPID key can never deliver) */
function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

/** This browser's subscription for the Mac's CURRENT key: one made for an older pair is replaced. */
async function subscriptionFor(reg: ServiceWorkerRegistration, publicKey: string): Promise<PushSubscription> {
  const want = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, want)) {
    await sub.unsubscribe().catch(() => false);
    sub = null;
  }
  return sub ?? reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want as BufferSource });
}

/** The Mac's copy of this device's subscription. Idempotent: the server keeps one per device. */
async function sendToMac(reg: ServiceWorkerRegistration): Promise<boolean> {
  const keyRes = await fetch('/api/handsfree/push/key', { credentials: 'same-origin', cache: 'no-store' });
  if (!keyRes.ok) return false;
  const { publicKey } = await keyRes.json() as { publicKey: string };
  const sub = await subscriptionFor(reg, publicKey);
  const put = await fetch('/api/handsfree/push/subscription', {
    method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub.toJSON()),
  });
  return put.ok;
}

/** Turn notifications on: permission (a user gesture), the subscription, and the server copy. */
export async function enablePush(): Promise<'on' | 'blocked' | 'failed'> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'failed';
  const reg = (await registerServiceWorker()) ?? (await navigator.serviceWorker.ready);
  return (await sendToMac(reg)) ? 'on' : 'failed';
}

/** The Mac's answer to "do you hold this phone's subscription?" (`GET /api/handsfree/push/subscription`). */
export interface MacPushStatus { publicKey: string; subscribed: boolean; endpointTag: string | null }

/** Pure: must this phone hand its subscription to the Mac? Yes when the Mac holds none, or one
 *  for another endpoint (an old install, an older key); `localTag` null = could not be computed,
 *  so hand it over (idempotent on the Mac). */
export function needsHandover(mac: Pick<MacPushStatus, 'subscribed' | 'endpointTag'>, localTag: string | null): boolean {
  return !mac.subscribed || !mac.endpointTag || localTag === null || mac.endpointTag !== localTag;
}

/** The same one-way tag the Mac computes (`endpointTag`, push-store.ts): sha256 hex, first 16. */
async function localEndpointTag(endpoint: string): Promise<string | null> {
  try {
    if (!crypto?.subtle) return null;
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  } catch { return null; }
}

/**
 * Keep the Mac holding THIS phone's subscription, silently (owner 2026-12-12: a Super question
 * at 16:22 found no device to push to). The Mac drops a phone's copy on Return, logout, a revoke,
 * an expired session and a new sign-in (a new device id), and the old resync ran only while the
 * notifications row was on screen, so after a new sign-in the Mac held nothing until the owner
 * happened to open that sheet. This runs on every open and every return of the app: with the
 * permission already granted it asks the Mac, makes the browser's subscription again if iOS lost
 * it (no prompt: the permission stands), and hands it over when the Mac has none or another one.
 * Resolves to "the Mac holds this phone's current subscription".
 */
export async function ensurePush(): Promise<boolean> {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  try {
    const reg = (await navigator.serviceWorker.getRegistration('/')) ?? (await registerServiceWorker()) ?? (await navigator.serviceWorker.ready);
    const res = await fetch('/api/handsfree/push/subscription', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return false;
    const mac = await res.json() as MacPushStatus;
    const sub = await subscriptionFor(reg, mac.publicKey);
    if (!needsHandover(mac, await localEndpointTag(sub.endpoint))) return true;
    const put = await fetch('/api/handsfree/push/subscription', {
      method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub.toJSON()),
    });
    return put.ok;
  } catch (err) {
    // A trace for the phone's connection log: iOS refusing a silent subscribe reads differently from a Mac that did not answer.
    console.warn('[push] could not hand the subscription to the Mac:', (err as Error)?.name ?? err);
    return false;
  }
}

// ─── One shared state for every row that shows it (the disc sheet, the drawer foot, the ask) ───

/** `held`: the Mac holds this phone's current subscription; `checked`: one check has answered
 *  (nothing asks him to turn notifications on before that, so the card never flashes). */
interface MacPushSnap { held: boolean; checked: boolean }
let snap: MacPushSnap = { held: false, checked: false };
let inflight: Promise<boolean> | null = null;
let lastCheck = 0;
const subs = new Set<() => void>();
const emit = () => { for (const l of subs) l(); };

/** A return to the app checks again at most this often (an open always checks). */
export const PUSH_RECHECK_MS = 30_000;

/** One check at a time; every caller gets its answer. */
export function syncPush(): Promise<boolean> {
  if (!inflight) {
    lastCheck = Date.now();
    inflight = ensurePush().then((on) => { snap = { held: on, checked: true }; emit(); return on; }).finally(() => { inflight = null; });
  }
  return inflight;
}

let keeperInstalled = false;

/** The app's one push keeper (WindowChrome, phone surface only): checks at the open, and on each
 *  return to the app (iOS can drop a subscription while the app is away). */
export function installPushKeeper(): void {
  if (keeperInstalled || typeof document === 'undefined' || !isMacPhoneSurface()) return;
  keeperInstalled = true;
  void syncPush();
  const onShown = () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck >= PUSH_RECHECK_MS) void syncPush();
  };
  document.addEventListener('visibilitychange', onShown);
  window.addEventListener('pageshow', onShown);
}

const SERVER_SNAP: MacPushSnap = { held: false, checked: false };
function useMacPush(): MacPushSnap {
  return useSyncExternalStore((l) => { subs.add(l); return () => { subs.delete(l); }; }, () => snap, () => SERVER_SNAP);
}

/** Tests only. */
export function _resetPushForTests(): void { snap = { held: false, checked: false }; inflight = null; lastCheck = 0; }

/** What the notification rows draw: the step, and the one action behind it. */
export function usePushOptIn() {
  const phone = isMacPhoneSurface();
  const mac = useMacPush();
  const [localSub, setLocalSub] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    // The keeper checks at the open; a row drawn where it is not installed checks once itself.
    if (phone) { if (!mac.checked) void syncPush(); return; }
    let live = true;
    void currentSubscription().then((s) => { if (live) setLocalSub(!!s); });
    return () => { live = false; };
  }, [phone, tick, mac.checked]);
  const subscribed = phone ? mac.held : localSub;

  const hostname = typeof location !== 'undefined' ? location.hostname : '';
  const state = pushOptInState({
    phone: isMacPhoneSurface(),
    ios: isIos(),
    hostname,
    standalone: isStandalone(),
    pushSupported: pushSupported(),
    permission: pushSupported() ? Notification.permission : 'default',
    subscribed,
  });

  const turnOn = useCallback(async () => {
    setBusy(true);
    setFailed(false);
    try {
      const out = await enablePush();
      if (out === 'failed') setFailed(true);
    } catch { setFailed(true); }
    // A check that started before the tap answers the old permission: wait it out, then ask again.
    if (phone) { await inflight?.catch(() => false); await syncPush(); }
    setBusy(false);
    setTick((n) => n + 1);
  }, [phone]);

  return {
    state,
    quick: isQuickAddress(hostname),
    busy,
    failed,
    turnOn,
    /** Has the browser never been asked (the one state a tap can fix with the system prompt)? */
    askable: pushSupported() && Notification.permission === 'default',
    checked: phone ? mac.checked : true,
  };
}

/** "Not now" on the ask card hides it this long; the settings row still offers the button. */
export const PUSH_ASK_LATER_MS = 3 * 24 * 60 * 60_000;
const ASK_LATER_KEY = 'dc.phone.pushAsk.later';

/** Pure: does the app show the one-tap card? Only once the first check answered, only while
 *  notifications are off here AND the system has never asked (a tap then shows its prompt; once he
 *  said no only iOS Settings can undo it, which the settings row says), and not right after "Not now". */
export function pushAskVisible(p: { state: PushOptInState; askable: boolean; checked: boolean; laterAt: number | null; now: number }): boolean {
  if (!p.checked || p.state !== 'off' || !p.askable) return false;
  return p.laterAt === null || p.now - p.laterAt >= PUSH_ASK_LATER_MS;
}

export function readAskLater(): number | null {
  try { const v = Number(localStorage.getItem(ASK_LATER_KEY)); return Number.isFinite(v) && v > 0 ? v : null; } catch { return null; }
}

export function writeAskLater(at: number): void {
  try { localStorage.setItem(ASK_LATER_KEY, String(at)); } catch { /* the card comes back next open */ }
}
