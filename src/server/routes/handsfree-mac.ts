import { EventEmitter } from 'node:events';
import { pageLang, type PageLang } from '../apps/widget-install-page.js';
import { HF_MAC, macOwnerLang } from '../../lib/handsfree/mac/words.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { carriesOwnOrigin } from '../owner-page.js';
import { hasOwnerKey } from '../owner-key.js';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { PowerRunner } from '../../lib/handsfree/mac/power.js';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import type { Router } from '../router.js';
import { isDesktop, ownsPhoneConnection } from '../desktop.js';
import { isLoopback } from './agent-spawn-shared.js';
import { AUTH_COOKIE } from '../network-auth.js';
import { notifyViaBundle } from '../../lib/automations/notifier.js';
import { listVaults } from '../../lib/vaults.js';
import { handedOverChildRoot, isHandedOverChild, superEntry, superOfSession } from '../../lib/super/store.js';
import { deviceIdHash, ensureMacHandsfreeDir, generatePassphrase, hashPassphrase, macHandsfreeAuth, onDeviceRevoked, onDeviceSessionsChanged, onKeptDevicesChanged, onMacSignIn, onWakeKeysChanged, setMacRunHeld } from '../handsfree-auth.js';
import { processAwakeHold } from '../shares/awake.js';
import { setPhoneActivitySink } from '../phone-activity.js';
import { isPhoneSocket, macExposedVaults, macPublicOrigin, setMacExposedVaults, setMacHostMode, setMacProbeNonce, setMacPublicOrigin } from '../phone-origin.js';
import { fromOwnerPage } from './assistant.js';
import { EdgeClient, edgeOrigin } from '../../lib/handsfree/mac/edge-client.js';
import { setMacPhoneSource } from '../handsfree-login.js';
import { phoneChatNote } from '../chat-socket-log.js';
import { phoneDeviceShowing, releasePhoneSessions } from './agent-chat.js';
import { landPhoneRosterOnDesktop } from './agent-sessions.js';
import { getChat, isBackgroundStep, listChats, onChatChange } from '../../lib/assistant/chat-registry.js';
import { channelIs, chatAnswersPhone, setPhoneResultSink } from '../../lib/owner-channel.js';
import { telegramHub } from '../telegram/hub.js';
import { TURN_ROUTABLE_MS } from '../../lib/telegram/contract.js';
import { loadOrCreateVapid, sendPush, type VapidKeys } from '../../lib/handsfree/mac/push.js';
import { PushStore, endpointTag, setVerifyPushOrigin, subscriptionRefusal } from '../../lib/handsfree/mac/push-store.js';
import { chatIdOf, PushNotifier, phonePushVaults, threadOfSession, type PushNotifierDeps } from '../../lib/handsfree/mac/push-notifier.js';
import { phoneFront, phoneInFront, setPhoneCarries } from '../../lib/handsfree/mac/phone-front.js';
import { setPhoneCarriesAgent } from '../../lib/telegram/back-at-mac.js';
import { setOwnerQuestionSinks } from '../../lib/super/owner-question.js';
import { ringPriorityPost, setThreadAnswerSink, setThreadPrioritySink } from '../../lib/threads/notify.js';
import { isMainWork, memberTurnOrigin, superKnownLanguage, superTurnRefs } from '../../lib/super/inbox.js';
import { finishIsOwnerNews, lookedAtSince, setLastInputProbe } from '../../lib/assistant/notch-inbox.js';
import { macActivity, pollMacActivity, type MacActivity } from '../../lib/handsfree/mac/at-mac.js';
import { watchMacSleep } from '../../lib/handsfree/mac/sleep-watch.js';
import { postReadMark } from '../../lib/threads/read.js';
import { sendOwnerNotice } from '../../lib/telegram/owner-notice.js';
import { sessionSpeaker } from '../../lib/agent-identity.js';
import { SUPER_POST_AUTHOR } from '../../lib/threads/ref-shape.js';
import { noticeFace } from '../../lib/super/notice-face.js';
import { MacModeError, MacSession, type MacSessionDeps } from '../../lib/handsfree/mac/session.js';
import { isValidHostname } from '../../lib/handsfree/mac/tunnel.js';
import { MAC_THERMAL_STATES, type MacErrorCode, type MacThermalState, type MacTunnelMode } from '../../lib/handsfree/mac/contract.js';
import { PHONE_LOG_INTERVAL_MS, PHONE_LOG_MAX_BYTES, parsePhoneLog, writePhoneLog } from '../../lib/handsfree/mac/phone-log.js';
import { isScratchHome } from '../../lib/scratch-home.js';

/**
 * Mac mode's routes (`/api/handsfree/mac/*`): the desktop's Hands-free sheet and the CLI drive
 * the session through these. MAIN listener only — the phone listener's allow-list never names
 * them — and behind the laptop gate (desktop, loopback, loopback Host, same-site, no forwarded
 * header, no credential). Secrets: the passphrase is returned ONCE (setup, password) and the QR
 * URL on demand; the tunnel credentials are never returned at all.
 */

// ─── The laptop gate ────────────────────────────────────────────────────────

const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function carriesNetworkToken(req: IncomingMessage): boolean {
  const cookie = req.headers.cookie ?? '';
  if (cookie.split(';').some((p) => p.split('=')[0].trim() === AUTH_COOKIE)) return true;
  try {
    return new URL(req.url || '/', 'http://localhost').searchParams.has('token');
  } catch {
    return true;
  }
}

/** Why a laptop hands-free request is refused, or null when it may pass. */
export function laptopRouteRefusal(req: IncomingMessage): { status: number; code: string; message: string } | null {
  if (!isDesktop()) return { status: 403, code: 'desktop_only', message: 'Hands-free mode is driven from the desktop app.' };
  if (!isLoopback(req)) return { status: 403, code: 'loopback_only', message: 'Hands-free mode is only reachable from this machine.' };
  if (carriesNetworkToken(req)) return { status: 403, code: 'loopback_only', message: 'Hands-free routes refuse network-token requests.' };
  if (req.headers['x-forwarded-for'] || req.headers.forwarded || req.headers['x-real-ip']) {
    return { status: 403, code: 'loopback_only', message: 'Hands-free routes refuse forwarded (tailnet or proxy) requests.' };
  }
  if (typeof req.headers.authorization === 'string' && req.headers.authorization.trim()) {
    return { status: 403, code: 'loopback_only', message: 'Hands-free routes take no credential.' };
  }
  const host = req.headers.host ?? '';
  if (!LOCAL_HOST_RE.test(host)) return { status: 403, code: 'loopback_only', message: 'Hands-free routes answer only on a loopback host name.' };
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = req.headers.origin;
    if (origin && !LOCAL_ORIGIN_RE.test(origin)) return { status: 403, code: 'forbidden', message: 'Cross-site request blocked.' };
    const site = req.headers['sec-fetch-site'];
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return { status: 403, code: 'forbidden', message: 'Cross-site request blocked.' };
  }
  return null;
}

let listener: { start: () => Promise<{ port: number }>; stop: () => Promise<void> } | null = null;

/** index.ts hands in the phone listener's controls once the main server runs. */
export function configureMacListener(next: { start: () => Promise<{ port: number }>; stop: () => Promise<void> } | null): void {
  listener = next;
}

let session: MacSession | null = null;

function notify(title: string, body: string): void {
  try { notifyViaBundle(title, body); } catch { /* a banner never blocks Mac mode */ }
}

/**
 * VERIFY SEAM: `DREAMCONTEXT_MAC_VERIFY_PUSH_ORIGIN=http://127.0.0.1:<port>` lets the verify's
 * local fake push service be subscribed (the store accepts only real push services otherwise).
 * Honoured only for a scratch HOME under the temp dir, like the power seam.
 */
function verifyPushSeam(): void {
  const origin = process.env.DREAMCONTEXT_MAC_VERIFY_PUSH_ORIGIN;
  if (!origin || !isScratchHome()) return;
  // A verify runs at a Mac somebody is using: his keyboard must not hold its pushes.
  activityOverride ??= () => null;
  try { if (/^http:\/\/127\.0\.0\.1:\d+$/.test(new URL(origin).origin)) setVerifyPushOrigin(new URL(origin).origin); } catch { /* not a URL */ }
}

/**
 * VERIFY SEAM (scripts/verify/handsfree-mac.mjs): `DREAMCONTEXT_MAC_VERIFY_POWER_LOG=<file>` swaps
 * the pmset/sudo runner for one that only LOGS what it would run (a verify cannot answer an
 * admin prompt). It polls the battery every 2 s and reads it from `<file>.batt` when that exists, so
 * the verify can drain it below the floor (AC13). Honoured only when HOME is in a temp folder
 * ({@link isScratchHome}), never on the owner's real machine state.
 */
export function verifyPowerSeam(): Partial<MacSessionDeps> {
  const log = process.env.DREAMCONTEXT_MAC_VERIFY_POWER_LOG;
  if (!log) return {};
  if (!isScratchHome()) return {};
  const state = { sleep: 0, b: 0, c: 1 };
  const run: PowerRunner = async (file, args) => {
    const line = [file, ...args].join(' ');
    appendFileSync(log, line + '\n');
    const m = /pmset -([abc]) (disablesleep|lowpowermode) ([01])$/.exec(line);
    if (m && !args.includes('-l')) {
      if (m[2] === 'disablesleep') state.sleep = Number(m[3]);
      else if (m[1] === 'b') state.b = Number(m[3]); else state.c = Number(m[3]);
    }
    if (line === '/usr/bin/pmset -g custom') return { code: 0, stdout: `Battery Power:\n lowpowermode         ${state.b}\nAC Power:\n lowpowermode         ${state.c}\n`, stderr: '' };
    if (line === '/usr/bin/pmset -g') return { code: 0, stdout: `System-wide power settings:\n SleepDisabled\t\t${state.sleep}\n`, stderr: '' };
    if (line === '/usr/bin/pmset -g batt') {
      // `<log>.batt`, when present, is the battery reading (the verify drains it for AC13).
      const batt = existsSync(`${log}.batt`) ? readFileSync(`${log}.batt`, 'utf8') : "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t87%; charging; present: true";
      return { code: 0, stdout: batt, stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  // A verify must never slow the owner's real processes: the reading is `<log>.thermal` when that
  // holds exactly one of the four states (the verify flips it to `serious`), else nominal, and no
  // real process may ever become a root (no `taskpolicy -b`), whatever the reading.
  return {
    powerRun: run, batteryPollMs: 2000, sudoersInstalled: () => true, installSudoers: async () => 'ok', removeSudoers: async () => 'ok',
    readThermal: async () => verifyThermalReading(log),
    thermalFilter: () => false,
    thermalPollMs: 2000,
    ...verifyFakeTunnelSeam(),
  };
}

/** The verify's thermal reading: `<log>.thermal`, one of the four states exactly, else nominal. */
export function verifyThermalReading(log: string): MacThermalState {
  let t = '';
  try { t = readFileSync(`${log}.thermal`, 'utf8').trim(); } catch { /* missing: nominal */ }
  return (MAC_THERMAL_STATES as readonly string[]).includes(t) ? t as MacThermalState : 'nominal';
}

/**
 * VERIFY SEAM: `DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1` (with the power seam, so a scratch HOME
 * only) replaces cloudflared with a loopback stand-in: the address is the phone listener itself
 * and the probe passes. It brings the panel's running state up without a Cloudflare tunnel (a
 * quick tunnel can be rate-limited); nothing leaves the machine.
 */
function verifyFakeTunnelSeam(): Partial<MacSessionDeps> {
  if (process.env.DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL !== '1') return {};
  // `..._FAKE_TUNNEL_MODE=fixed`: the stand-in plays a fixed address (the Home Screen widgets' host).
  const fixed = process.env.DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL_MODE === 'fixed';
  return {
    ...(fixed ? { setHostMode: (m: MacTunnelMode | null) => setMacHostMode(m ? 'fixed' : null) } : {}),
    ensureBinary: async () => '/usr/bin/true',
    probe: async () => true,
    makeSupervisor: (o, e) => ({
      pid: null,
      url: null,
      start: async () => {
        const url = `http://127.0.0.1:${o.phonePort}`;
        e.onUrl(url, false);
        return { child: new EventEmitter() as never, url, mode: 'quick' as const };
      },
      stop: async () => {},
    }),
  };
}

/** Each exposed project's phone tabs into its desktop roster: COPIED at Return (the phone stays
 *  connected), MOVED when the phone link goes down for good (D5). A registered NAME only (never a
 *  path); a project that fails is logged and the others still land. */
async function landPhoneTabs(vaults: readonly string[], o: { waitMs: number; copy?: boolean }): Promise<number> {
  const registered = new Map(listVaults().map((v) => [v.name, v.path]));
  let n = 0;
  for (const name of vaults) {
    const path = registered.get(name);
    if (!path) continue;
    try { n += await landPhoneRosterOnDesktop(join(path, '_dream_context'), o); } catch (err) {
      console.warn(`[handsfree-mac] the phone's tabs of ${name} did not land: ${(err as Error).message}`);
    }
  }
  return n;
}

/** The process's Mac session (created on first use) over the real OS adapters. */
export function macSession(): MacSession {
  if (!session) {
    const deps: MacSessionDeps = {
      auth: () => macHandsfreeAuth(),
      hashPassphrase: (p) => hashPassphrase(p),
      generatePassphrase: () => generatePassphrase(),
      startListener: () => { if (!listener) throw new Error('the dashboard server is not running'); return listener.start(); },
      stopListener: () => (listener ? listener.stop() : Promise.resolve()),
      setPublicOrigin: setMacPublicOrigin,
      setProbeNonce: setMacProbeNonce,
      setPhoneSource: setMacPhoneSource,
      setExposedVaults: setMacExposedVaults,
      setHostMode: setMacHostMode,
      // D18: every registered project whose folder exists, read at each start.
      listProjects: () => listVaults().filter((v) => existsSync(v.path)).map((v) => v.name),
      edgeClient: () => new EdgeClient({ origin: edgeOrigin() }),
      ownsPhone: ownsPhoneConnection(),
      releasePhoneSessions,
      landPhoneTabs,
      phoneChatNote,
      // D8: a phone in use keeps an awake Mac awake, on the process's one caffeinate.
      awake: processAwakeHold(),
      notify,
      // The first very-hot reading of a run: one phone push (the owner-question pattern below).
      onHeat: (_s, run) => {
        try {
          const r = armPushNotifier().pushMacHeat({
            key: `heat:${run.startedAt}`,
            title: 'Mac is very hot',
            body: run.bagMode
              ? 'Heavy steps now run one at a time. If you can, take the Mac out of the bag.'
              : 'Heavy steps now run one at a time; nothing was stopped.',
          });
          void r.done.catch((err) => { console.warn('[handsfree-push] heat push failed:', (err as Error)?.message ?? err); });
          return r.targeted;
        } catch (err) {
          console.warn('[handsfree-push] heat push failed:', (err as Error)?.message ?? err);
          return 0;
        }
      },
      ...verifyPowerSeam(),
    };
    const s = new MacSession(deps);
    session = s;
    // G6: a session (non-kept) device is admitted only while a full run holds the phone link.
    setMacRunHeld(() => (session === s ? s.runHeld() : true));
    // D8: an authenticated phone request or socket keeps an awake Mac awake (kept devices only).
    setPhoneActivitySink((h) => { if (session === s) s.touchPhone(h); });
    // D2: `paired` is decided again on every device change (a sign-in, "Çıkar", "Hepsini çıkar",
    // a new passphrase); the last kept phone gone takes the link down within the event (G3).
    onKeptDevicesChanged(() => { if (session === s) void s.phoneLink().sync(); });
    onDeviceSessionsChanged(() => { if (session === s) void s.phoneLink().sync(); });
    // AC14: every new phone sign-in posts a notification on the Mac; a used "Telefon ekle" QR
    // closes the pairing window (the kept phone holds the link from here).
    onMacSignIn((label) => {
      if (session === s) s.phoneSignedIn();
      const W = HF_MAC[macOwnerLang()];
      notify(W.signedInTitle, W.signedIn(label));
    });
    // D7: the wake keys reach the edge on every change; the standby follows them.
    onWakeKeysChanged(() => { if (session === s) s.wakeKeysChanged(); });
    // A revoked device loses its push subscription at once (not only at the next prune).
    onDeviceRevoked((h) => { phoneFront.forget(h); try { macPushStore().remove(h); } catch { /* the prune catches it */ } });
    s.syncStandby();
  }
  return session;
}

/** Tests only. */
export function setMacSessionForTests(next: MacSession | null): void {
  session = next;
}

/** Is Mac mode on in this process? */
export function macModeOn(): boolean {
  return session?.isOn() ?? false;
}

/**
 * Where the CLI finds this desktop server: `~/.dreamcontext/handsfree-mac/server.json`
 * `{pid, port}` (0600). Written at boot by the desktop server only.
 */
export function writeMacServerHint(port: number, home: string = homedir()): void {
  try {
    const dir = join(home, '.dreamcontext', 'handsfree-mac');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, 'server.json'), JSON.stringify({ pid: process.pid, port }), { mode: 0o600 });
  } catch { /* the CLI then says to open the app */ }
}

const STATUS: Record<MacErrorCode, number> = {
  mac_not_setup: 409, mac_sudo_missing: 409, mac_already_on: 409, mac_not_on: 409,
  mac_tunnel_failed: 502, mac_probe_failed: 502, mac_binary_failed: 502, mac_admin_cancelled: 409,
  mac_fixed_not_setup: 409, mac_unsupported_platform: 400, mac_hostname_in_use: 409, mac_unknown_project: 400,
  mac_register_failed: 502, mac_release_failed: 502, owner_page_only: 403,
};

function fail(res: ServerResponse, err: unknown): void {
  if (err instanceof MacModeError) {
    // A register/release refusal names the edge's code as `reason` (the panel's one line).
    if (err.detail) { sendJson(res, STATUS[err.code] ?? 409, { error: err.code, message: err.message, reason: err.detail }); return; }
    sendError(res, STATUS[err.code] ?? 409, err.code, err.message);
    return;
  }
  console.error('[handsfree-mac] failed:', (err as Error)?.message ?? err);
  sendError(res, 500, 'internal_error', 'Mac mode failed.');
}

type Handler = (req: IncomingMessage, res: ServerResponse, params?: Record<string, string>) => Promise<void>;

/** Every Mac route: the laptop gate first; nothing reaches a handler from a tunnel or a page.
 *  `longMs`: a route that may outlive the server's 30 s socket timeout (start downloads the
 *  pinned binary the first time; setup waits on the admin prompt; the fixed address on a
 *  browser login) extends ITS request's timeout only. */
function guarded(fn: Handler, longMs = 0): Handler {
  return async (req, res, params) => {
    const r = laptopRouteRefusal(req);
    if (r) { sendError(res, r.status, r.code, r.message); return; }
    if (longMs) { try { req.setTimeout(longMs); res.setTimeout(longMs); } catch { /* a test double */ } }
    res.setHeader('Cache-Control', 'no-store');
    try { await fn(req, res, params); } catch (err) { fail(res, err); }
  };
}

/**
 * D16: what only the owner's own tap on the Mac page may do (register, release, a pairing run,
 * an owner-minted QR or passphrase). Today's `fromOwnerPage`: the app's own Origin,
 * `Sec-Fetch-Site: same-origin`, and the owner key only the desktop shell holds. An agent's
 * `curl`, the CLI and a script never hold the key.
 */
export function ownerAct(req: IncomingMessage): boolean {
  return fromOwnerPage(req);
}

/** The `owner_page_only` refusal (403). */
function refuseNotOwner(res: ServerResponse): void {
  sendError(res, 403, 'owner_page_only', 'Only your own tap in the dreamcontext app on this Mac can do this.');
}

export const handsfreeMacRoutes = {
  status: guarded(async (_req, res) => { sendJson(res, 200, macSession().status()); }),
  setup: guarded(async (req, res) => {
    const b = await parseJsonBody(req);
    const out = await macSession().setup({ newPassphrase: b?.newPassphrase === true, ownerMinted: ownerAct(req) });
    sendJson(res, 200, { ...macSession().status(), passphrase: out.passphrase });
  }, 5 * 60_000),
  start: guarded(async (req, res) => {
    // Omitted `vaults` = every registered project (D18); given = a narrowing, checked here.
    const b = await parseJsonBody(req);
    let vaults: string[] | undefined;
    if (b?.vaults !== undefined) {
      const raw: unknown[] = Array.isArray(b.vaults) ? b.vaults : [];
      vaults = [...new Set(raw.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean))];
      const registered = new Map(listVaults().map((v) => [v.name, v.path]));
      const unknown = vaults.filter((v) => !registered.has(v) || !existsSync(registered.get(v)!));
      if (unknown.length) {
        sendError(res, 400, 'mac_unknown_project', `Not a registered project: ${unknown.join(', ')}.`);
        return;
      }
      if (!vaults.length) vaults = undefined;
    }
    // Bag mode: true / false, or omitted = the remembered choice.
    if (b?.bagMode !== undefined && typeof b.bagMode !== 'boolean') {
      sendError(res, 400, 'invalid_bag_mode', 'bagMode must be true or false.');
      return;
    }
    // Every run is the owner's hands-free (power, Telegram, push); pairing is its own route (D10).
    sendJson(res, 200, await macSession().start({ ...(vaults ? { vaults } : {}), ...(typeof b?.bagMode === 'boolean' ? { bagMode: b.bagMode } : {}) }));
  }, 5 * 60_000),
  // D10: "Telefonu bağla" / "Telefon ekle", the owner's own tap only (G2): a passphrase only when
  // none exists, the address when the Mac has none, the link's `pairing` reason, an owner-minted
  // QR. Never hands-free, never the administrator prompt. A fresh lease probe can take 90 s.
  pair: guarded(async (req, res) => {
    if (!ownerAct(req)) { refuseNotOwner(res); return; }
    const out = await macSession().pair();
    sendJson(res, 200, { ...macSession().status(), url: out.url, qrUrl: out.url, passphrase: out.passphrase, addressNote: out.addressNote });
  }, 5 * 60_000),
  // "Vazgeç": the pairing window closes and its QR can no longer be used (the link may stay for a paired phone).
  pairCancel: guarded(async (req, res) => {
    if (!ownerAct(req)) { refuseNotOwner(res); return; }
    await macSession().cancelPair();
    sendJson(res, 200, macSession().status());
  }),
  address: guarded(async (_req, res) => { sendJson(res, 200, await macSession().address()); }),
  register: guarded(async (req, res) => {
    if (!ownerAct(req)) { refuseNotOwner(res); return; }
    sendJson(res, 200, await macSession().register());
  }, 60_000),
  release: guarded(async (req, res) => {
    if (!ownerAct(req)) { refuseNotOwner(res); return; }
    await macSession().release();
    sendJson(res, 200, macSession().status());
  }, 60_000),
  revokeDevice: guarded(async (_req, res, params) => {
    const id = params?.id ?? '';
    if (!/^[0-9a-f]{8}$/.test(id)) { sendError(res, 400, 'invalid_device', 'Unknown device.'); return; }
    const n = macSession().revokeDevice(id);
    if (!n) { sendError(res, 404, 'not_found', 'No such device.'); return; }
    sendJson(res, 200, { revoked: n });
  }),
  // Every end is announced to the bot that started it (E3): the Mac panel's own page says
  // "Mac'ten kapatıldı"; a request with no Origin is an HTTP stop, keyed only with the owner key.
  stop: guarded(async (req, res) => {
    const fromPanel = carriesOwnOrigin(req);
    await macSession().stop({ reason: fromPanel ? 'mac' : 'http', keyed: fromPanel || hasOwnerKey(req) });
    sendJson(res, 200, macSession().status());
  }),
  // `ownerMinted` (C4): only the owner's own tap mints what pairs a KEPT device.
  qr: guarded(async (req, res) => { sendJson(res, 200, { url: macSession().mintQr({ ownerMinted: ownerAct(req) }) }); }),
  password: guarded(async (req, res) => { sendJson(res, 200, { passphrase: await macSession().setPassword({ ownerMinted: ownerAct(req) }) }); }),
  devices: guarded(async (_req, res) => { sendJson(res, 200, { devices: macSession().devices() }); }),
  revokeAll: guarded(async (_req, res) => { sendJson(res, 200, { revoked: macSession().revokeAll() }); }),
  prefs: guarded(async (req, res) => {
    const b = await parseJsonBody(req);
    if (typeof b?.bagMode !== 'boolean') { sendError(res, 400, 'invalid_bag_mode', 'bagMode must be true or false.'); return; }
    macSession().setBagPref(b.bagMode);
    sendJson(res, 200, macSession().status());
  }),
  /** `dreamcontext notify` (owner 2026-12-17): an agent's notice to every signed-in phone. Says
   *  how many it went to and why none, so the CLI never drops the phone silently. */
  notify: guarded(async (req, res) => {
    const b = await parseJsonBody(req);
    const vault = listVaults().find((v) => v.name === b?.vault);
    if (!vault) { sendError(res, 400, 'unknown_vault', 'vault must be a registered project name.'); return; }
    if (typeof b?.title !== 'string' || !b.title.trim()) { sendError(res, 400, 'invalid_title', 'title must be a non-empty string.'); return; }
    const member = typeof b.member === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(b.member) ? b.member : null;
    let conversationId: string | null = null;
    try { conversationId = superEntry(join(vault.path, '_dream_context'), member ? `m:${member}` : 'main').session ?? null; } catch { /* the project page */ }
    const r = armPushNotifier().pushOwnerNotice({
      vault: vault.name, conversationId, title: b.title, body: typeof b.body === 'string' ? b.body : '', who: member ? 'member' : 'super', member, from: callerChats(b.from),
      // Held while he is at the Mac, and no phone to take it once he leaves: his bot does.
      ...(b.telegramLater === true ? { instead: () => {
        void sendOwnerNotice({ contextRoot: join(vault.path, '_dream_context'), member, title: b.title as string, body: typeof b.body === 'string' ? b.body : '' })
          .then((t) => { if (!t.sent) console.warn(`[handsfree-push] a held notice reached no channel: ${t.why}`); })
          .catch((err) => { console.warn('[handsfree-push] a held notice failed on Telegram:', (err as Error)?.message ?? err); });
      } } : {}),
    });
    const pushed = await r.done;
    sendJson(res, 200, { push: r.push, pushed, inApp: r.inApp, inAppCovered: r.inAppCovered, held: r.held, why: r.why });
  }),
  /** A run's Priority post (`automations post --priority`): the run is another process, and only
   *  the app reaches his phone. It names the post; what is said is read from the post itself. */
  threadPost: guarded(async (req, res) => {
    const b = await parseJsonBody(req);
    armPushNotifier();
    sendJson(res, 200, typeof b?.ref === 'string' ? ringPriorityPost(b.ref) : { banner: false, phone: 0 });
  }),
  fixedSetup: guarded(async (req, res) => {
    const b = await parseJsonBody(req);
    const hostname = typeof b?.hostname === 'string' ? b.hostname.trim().toLowerCase() : '';
    if (!isValidHostname(hostname)) { sendError(res, 400, 'invalid_hostname', 'Give a hostname on a domain in your Cloudflare account, like phone.example.com.'); return; }
    let loginUrl: string | null = null;
    const rec = await macSession().setupFixed(hostname, (u) => {
      loginUrl = u;
      const W = HF_MAC[macOwnerLang()];
      notify(W.cloudflareTitle, W.cloudflare);
    }, { overwriteDns: b?.overwrite === true });
    sendJson(res, 200, { hostname: rec.hostname, loginUrl });
  }, 15 * 60_000),
  fixedRemove: guarded(async (_req, res) => { macSession().removeFixed(); sendJson(res, 200, macSession().status()); }),
  uninstall: guarded(async (_req, res) => {
    await macSession().uninstall();
    // The Mac dir is gone with vapid.json and push.json: the next setup makes a new pair, never the cached one.
    pushStore = null;
    vapid = null;
    sendJson(res, 200, { ok: true });
  }, 5 * 60_000),
};

// ─── Push (the phone's notifications) ───────────────────────────────────────

let pushStore: PushStore | null = null;
let vapid: VapidKeys | null = null;
let pushSendOverride: PushNotifierDeps['send'] | null = null;
/** Tests and the verify seam only: the owner's real keyboard must not decide them. */
let activityOverride: (() => MacActivity | null) | null = null;

/** The phones' subscriptions (`~/.dreamcontext/handsfree-mac/push.json`, 0600). */
export function macPushStore(): PushStore {
  if (!pushStore) pushStore = new PushStore({ dir: ensureMacHandsfreeDir() });
  return pushStore;
}

function macVapid(): VapidKeys {
  if (!vapid) vapid = loadOrCreateVapid(ensureMacHandsfreeDir());
  return vapid;
}

/** Tests only: a store over a scratch dir, and a fake push service. */
export function setPushForTests(next: { store?: PushStore | null; vapid?: VapidKeys | null; send?: PushNotifierDeps['send'] | null; activity?: (() => MacActivity | null) | null }): void {
  if (next.store !== undefined) pushStore = next.store;
  if (next.vapid !== undefined) vapid = next.vapid;
  if (next.send !== undefined) pushSendOverride = next.send;
  if (next.activity !== undefined) activityOverride = next.activity;
}

let notifier: PushNotifier | null = null;

/** The registry chats these ids name, by tab or by conversation. */
function callerChats(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const named = new Set(ids.slice(0, 4).filter((x) => typeof x === 'string'));
  return listChats().filter((e) => named.has(e.sessionId) || (e.conversationId && named.has(e.conversationId))).map((e) => e.sessionId);
}

/** Does this chat's agent (a main or member Super) answer him on Telegram now: his last message to
 *  it came through its bot, under the 24 h routing cap (`lib/owner-channel.ts`)? Then its turn and
 *  its own prompt go to that bot and the phone is not pushed for them. */
export function superTelegramCarries(sessionId: string): boolean {
  // The phone app in front wins (owner 2026-12-11): it carries everything while he uses it.
  if (phoneInFront()) return false;
  const s = superOfSession(sessionId);
  return !!s && channelIs(s.root, s.superId, 'telegram', TURN_ROUTABLE_MS);
}

/** Telegram surely carries this child's permission, so the phone may stay quiet (end reviews r3-r6):
 *  the agent that owns the child (main, or a member) was last written on Telegram, so its gate is
 *  open (hub `awayFor` / `awayForAgentOn`, the same rule for whichever bot carries it), AND its
 *  project's main bot is live: main's bot carries main's children and every member item that is not
 *  his own talk, and is the fallback when a member's own bot is gone. Anything less: the phone is
 *  pushed (a double send at worst, never none). */
export function childTelegramCarries(childSessionId: string): boolean {
  if (phoneInFront()) return false;
  const owner = handedOverChildRoot(childSessionId);
  if (!owner || !channelIs(owner.root, owner.superId, 'telegram', TURN_ROUTABLE_MS)) return false;
  const root = resolve(owner.root);
  const hub = telegramHub();
  return !!hub && [...hub.active.values()].some((ab) => ab.target === 'super' && !ab.disabled && !!ab.contextRoot && resolve(ab.contextRoot) === root);
}

/** The three pushes, fed by the chat registry. Armed once per process. The app in front gets them
 *  in-app, the app away an iOS notification, hands-free on or off (owner 2026-12-17). */
export function armPushNotifier(): PushNotifier {
  if (notifier) return notifier;
  verifyPushSeam();
  // The phone app in front carries only the projects the phone link exposes to it (the hub's
  // per-bot gate), hands-free on or off: what its banner shows does not also go to Telegram.
  setPhoneCarries((vault) => macExposedVaults().includes(vault));
  // The same projects, by agent key: his words from the phone app move only their agents off
  // Telegram (back-at-mac.ts `noteOwnerOnPhone`).
  setPhoneCarriesAgent((key) => {
    if (!session?.isOn()) return false;
    const root = key.split('\u0000')[0];
    // A record's root is the project's `_dream_context` (super store); the project path is accepted too.
    const v = listVaults().find((x) => resolve(join(x.path, '_dream_context')) === root || resolve(x.path) === root);
    return !!v && macExposedVaults().includes(v.name);
  });
  notifier = new PushNotifier({
    // The phone app away (background, closed) gets an iOS notification for every project the phone
    // carries, hands-free on or off (owner 2026-12-17), plus a run's own projects.
    exposed: () => phonePushVaults(session?.runVaults() ?? [], macExposedVaults()),
    // The in-app banner is the app's own, never hands-free's (owner 2026-12-13).
    inAppVaults: () => macExposedVaults(),
    store: () => macPushStore(),
    deviceValid: (h) => macHandsfreeAuth().store.isValidDeviceHash(h),
    showingDevice: (sid) => { const ref = threadOfSession(sid); return ref ? phoneFront.readerOf(ref) : phoneDeviceShowing(sid); },
    superSession: (vault) => {
      const v = listVaults().find((x) => x.name === vault);
      if (!v) return null;
      const idx = superEntry(join(v.path, '_dream_context'));
      return idx.enabled && idx.session ? idx.session : null;
    },
    ownerLanguage: (vault) => {
      const v = listVaults().find((x) => x.name === vault);
      const sid = v ? superEntry(join(v.path, '_dream_context')).session : null;
      return sid ? superKnownLanguage(sid) : null;
    },
    superChild: (id) => isHandedOverChild(id),
    childSuper: (id) => {
      const ref = handedOverChildRoot(id);
      // Its permission lands where the phone draws Allow and Deny: the project's main Super chat
      // (`super-questions`, main's record), as before; a member's own chat only when main has none.
      return ref ? { session: superEntry(ref.root, 'main').session ?? superEntry(ref.root, ref.superId).session } : null;
    },
    // A step of background work ending is not the job's end: the notch keeps one row for it, the
    // phone must not ring for each (owner 2026-12-22).
    turnIsNews: (e) => finishIsOwnerNews(e) && !isBackgroundStep(e),
    macActivity: () => (activityOverride ?? macActivity)(),
    pollMacActivity: async () => (activityOverride ? activityOverride() : pollMacActivity()),
    watchSleep: (onSleep) => (activityOverride ? () => {} : watchMacSleep(onSleep)),
    seenOnMac: (where, since, input) => lookedAtSince(where, since, input),
    answersPhone: (sid) => chatAnswersPhone(sid, superTurnRefs(sid)),
    // Who a Super session speaks as (agent-identity.ts): a member by its name, the project's
    // main agent by the project's name (owner 2026-12-13: never "Super" on the phone).
    memberOf: (sid) => {
      const who = sessionSpeaker(sid);
      if (!who) return null;
      return who.who === 'member' ? { name: who.name, mainWork: isMainWork(memberTurnOrigin(sid)), who: 'member' } : { name: who.name, mainWork: false, who: 'super' };
    },
    faceOf: ({ vault, chat, member }) => {
      const v = listVaults().find((x) => x.name === vault);
      return v ? noticeFace(join(v.path, '_dream_context'), vault, member ?? (chat ? sessionSpeaker(chat)?.slug ?? null : null)) : {};
    },
    telegramCarries: (sid) => superTelegramCarries(sid),
    childTelegramCarries: (sid) => childTelegramCarries(sid),
    front: phoneFront,
    // A phone with no subscription has no push behind the banner: the app went without taking a notice, so what
    // still waits on him goes to Telegram as the `away` route sends it.
    inAppMissed: () => { if (!phoneInFront()) { try { telegramHub()?.flushAway(); } catch { /* best-effort */ } } },
    send: (sub, payload) => (pushSendOverride ?? ((x, p) => sendPush(x, p, { vapid: macVapid(), contact: macPublicOrigin() ?? 'mailto:handsfree@dreamcontext.ai' })))(sub, payload),
  });
  const n = notifier;
  setLastInputProbe(async () => (activityOverride ? activityOverride() : await pollMacActivity())?.lastInputAt ?? null);
  onChatChange((c) => { void n.onChange(c).catch((err) => { console.warn('[handsfree-push] notifier failed:', (err as Error)?.message ?? err); }); });
  // A question the Super Agent put to the owner has no registry edge: it pushes from here.
  setOwnerQuestionSinks({
    push: (q) => {
      const r = n.pushOwnerQuestion(q);
      void r.done.catch((err) => { console.warn('[handsfree-push] owner question failed:', (err as Error)?.message ?? err); });
      return r.targeted;
    },
  });
  // A result owed to a phone message while that agent answers him on Telegram (owner-channel.ts).
  setPhoneResultSink(({ sessionId, ref }) => {
    const e = getChat(sessionId);
    if (!e) return 0;
    const who = sessionSpeaker(sessionId);
    const r = n.pushPhoneResult({ vault: e.vault, sessionId, conversationId: chatIdOf(e), ref, title: who?.name ?? e.title ?? 'Claude', ...(who ? { who: who.who } : {}) });
    void r.done.catch((err) => { console.warn('[handsfree-push] phone result failed:', (err as Error)?.message ?? err); });
    return r.targeted;
  });
  // What rings from Threads (`lib/threads/notify.ts`): a Priority post, and an answer to his words.
  const threadFace = (slug: string | undefined) => (!slug ? {} : slug === SUPER_POST_AUTHOR ? { who: 'super' as const } : { who: 'member' as const, member: slug });
  setThreadPrioritySink((p) => {
    const { ref, slug } = p;
    const r = n.pushThreadPriority({ vault: p.vault, author: p.author, ...threadFace(slug), ...(ref ? { key: ref, seen: () => postReadMark(ref) !== null } : {}) });
    void r.done.catch((err) => { console.warn('[handsfree-push] thread priority failed:', (err as Error)?.message ?? err); });
    return r.targeted;
  });
  setThreadAnswerSink((p) => {
    // An answer from a project not on the phone is a bodyless line there: it names no one, so it rings nothing.
    if (p.from !== p.vault && !macExposedVaults().includes(p.from)) return 0;
    const r = n.pushThreadAnswer({
      vault: p.vault, author: p.author, ...(p.from === p.vault ? threadFace(p.slug) : {}), ref: p.ref, entryId: p.entryId,
      toPhone: p.fromPhone, seen: () => (postReadMark(p.ref) ?? '') >= p.entryId,
    });
    void r.done.catch((err) => { console.warn('[handsfree-push] thread answer failed:', (err as Error)?.message ?? err); });
    return r.targeted;
  });
  // A signed-out device loses its subscription with it (logout, revoke, revoke-all, a password).
  onDeviceSessionsChanged(() => { try { macPushStore().prune((h) => macHandsfreeAuth().store.isValidDeviceHash(h)); } catch (err) { console.warn('[handsfree-push] prune failed:', (err as Error)?.message ?? err); } });
  return n;
}

/** Read a JSON body of at most `max` bytes, or null (too big, not JSON). */
function readSmallJson(req: IncomingMessage, max: number): Promise<unknown> {
  return new Promise((resolveBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (v: unknown) => { if (!done) { done = true; resolveBody(v); } };
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) { finish(null); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => { try { finish(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { finish(null); } });
    req.on('error', () => finish(null));
  });
}

/** Like {@link readSmallJson}, but says WHY it has nothing: a body over `max` (413) is not a
 *  body that is not JSON (400). */
function readBoundedJson(req: IncomingMessage, max: number): Promise<{ ok: true; value: unknown } | { ok: false; tooLarge: boolean }> {
  return new Promise((resolveBody) => {
    const declared = Number(req.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > max) { resolveBody({ ok: false, tooLarge: true }); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (v: { ok: true; value: unknown } | { ok: false; tooLarge: boolean }) => { if (!done) { done = true; resolveBody(v); } };
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) { finish({ ok: false, tooLarge: true }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => { try { finish({ ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); } catch { finish({ ok: false, tooLarge: false }); } });
    req.on('error', () => finish({ ok: false, tooLarge: false }));
  });
}

/** The phone's own push routes: a Mac-mode phone socket only (the gate demanded a device session);
 *  the device is the cookie's, never anything in the body. */
function phoneOnly(fn: (req: IncomingMessage, res: ServerResponse, device: string) => Promise<void>): Handler {
  return async (req, res) => {
    const device = isPhoneSocket(req) ? deviceIdHash(req) : null;
    if (!device || !macHandsfreeAuth().store.isValidDeviceHash(device)) { sendError(res, 404, 'not_found', 'Only a signed-in phone has push routes.'); return; }
    res.setHeader('Cache-Control', 'no-store');
    try { await fn(req, res, device); } catch (err) { fail(res, err); }
  };
}

export const handsfreePushRoutes = {
  key: phoneOnly(async (_req, res) => { sendJson(res, 200, { publicKey: macVapid().publicKey }); }),
  /** `GET /api/handsfree/push/subscription`: does the Mac hold a subscription for THIS phone, and
   *  which (the endpoint's one-way tag, never the endpoint). The phone app asks on every open and
   *  every return, and hands its subscription over again when the answer is no or another one
   *  (owner 2026-12-12: a Super question found no device to push to after a new sign-in). */
  status: phoneOnly(async (_req, res, device) => {
    const sub = macPushStore().get(device);
    sendJson(res, 200, { publicKey: macVapid().publicKey, subscribed: !!sub, endpointTag: sub ? endpointTag(sub.endpoint) : null });
  }),
  subscribe: phoneOnly(async (req, res, device) => {
    const body = await readSmallJson(req, 4096);
    const refusal = body === null ? 'The body must be a JSON push subscription of at most 4 KB.' : subscriptionRefusal(body);
    if (refusal) { sendError(res, 400, 'invalid_subscription', refusal); return; }
    macPushStore().put(device, body as { endpoint: string; keys: { p256dh: string; auth: string } });
    sendJson(res, 200, { ok: true });
  }),
  unsubscribe: phoneOnly(async (_req, res, device) => { sendJson(res, 200, { ok: true, removed: macPushStore().remove(device) }); }),
  /** `POST /api/handsfree/phone/away`: the app was hidden (owner 2026-12-11). It is no longer in
   *  front, and what waited for it in-app goes out as iOS notifications now (`phone-front.ts`). */
  away: phoneOnly(async (_req, res, device) => {
    const flushed = phoneFront.away(device);
    // He put the phone app down: what waited on him while it carried everything goes to Telegram
    // now, as it would have without the app (each sender's own guard: nothing goes twice).
    if (!phoneInFront()) { try { telegramHub()?.flushAway(); } catch { /* best-effort */ } }
    sendJson(res, 200, { ok: true, flushed });
  }),
};

/**
 * `POST /api/handsfree/device-key` (C5, D7): a KEPT device's wake key, set once. The device is
 * the cookie's; the body is `{kid, jwk}` (P-256 public JWK, no `d`). `409 wake_key_set` when the
 * record has one (a copied cookie never installs its own key), `403 not_kept` for a session device.
 */
export const handsfreeDeviceKeyRoute = phoneOnly(async (req, res, device) => {
  const body = await readSmallJson(req, 2048);
  const r = macHandsfreeAuth().store.setWakeKey(device, body);
  if (r === 'ok') { sendJson(res, 200, { ok: true }); return; }
  if (r === 'wake_key_set') { sendError(res, 409, 'wake_key_set', 'This device already has a wake key; pair it again for a new one.'); return; }
  if (r === 'not_kept') { sendError(res, 403, 'not_kept', 'Only an installed, paired app can open hands-free from the phone.'); return; }
  if (r === 'bad_key') { sendError(res, 400, 'invalid_key', 'The body must be {kid, jwk} with a P-256 public key.'); return; }
  sendError(res, 404, 'not_found', 'Unknown device.');
});

// ─── "Telefonda aç" (app-sabit-pwa C5, D9) ───────────────────────────────────

/** What the open route needs; index.ts wires the App host root. */
export type PhoneAppOpener = (appHash: string, deviceId: string, lang: PageLang) => Promise<
  { ok: true; url: string } | { ok: false; status: number; code: string; message: string; step?: 'address' | 'reach' }
>;

let phoneAppOpener: PhoneAppOpener | null = null;

/** index.ts hands in the App host root's `openForPhone` (null: no App hosts on this server). */
export function configurePhoneAppOpen(next: PhoneAppOpener | null): void {
  phoneAppOpener = next;
}

const APP_HASH_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * `POST /api/handsfree/apps/:hash/open` (C5): a KEPT device (`403 not_kept` for a session device)
 * gets an owner-open ticket for one App of an exposed project, once the App's permanent host
 * answers (`404` / `409 no_fixed_address` / `409 app_stopped` / `409 host_cap` / `409 edge_full` /
 * `503 host_not_ready`). Answers `{url}` = the App host's install page. The ticket rides only in
 * that URL; it is never logged.
 */
export function handsfreeAppOpenRoute(req: IncomingMessage, res: ServerResponse, params: Record<string, string>): Promise<void> {
  return phoneOnly(async (_req, out, device) => {
    _req.resume();
    if (!macHandsfreeAuth().store.isKeptDeviceHash(device)) { sendError(out, 403, 'not_kept', 'Only the installed, paired dreamcontext app opens an App on the phone.'); return; }
    const hash = params.hash ?? '';
    if (!APP_HASH_RE.test(hash) || !phoneAppOpener) { sendError(out, 404, 'not_found', 'No such app.'); return; }
    const r = await phoneAppOpener(hash, device, pageLang(_req));
    if (r.ok) { sendJson(out, 200, { url: r.url }); return; }
    // `step` (host_not_ready only): where the open stands, the phone's progress line.
    if (r.step) { sendJson(out, r.status, { error: r.code, message: r.message, step: r.step }); return; }
    sendError(out, r.status, r.code, r.message);
  })(req, res);
}

/**
 * VERIFY SEAM: under the fake tunnel (scratch HOME only) the App host probe is the stand-in's, so
 * it always answers. Null on the owner's real machine.
 */
export function verifyAppHostProbeSeam(): ((host: string) => Promise<boolean>) | null {
  if (process.env.DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL !== '1' || !process.env.DREAMCONTEXT_MAC_VERIFY_POWER_LOG || !isScratchHome()) return null;
  return async () => true;
}

/** When each device last sent its log (device hash → epoch ms). */
const phoneLogStamps = new Map<string, number>();

/** Tests only. */
export function resetPhoneLogStampsForTests(): void { phoneLogStamps.clear(); }

/**
 * `POST /api/handsfree/phone-log`: the phone's connection log, for the agent to read when the
 * owner says the phone misbehaved (lib/handsfree/mac/phone-log.ts). A signed-in phone only, one
 * upload per device per 10 s, 64 KB, the shape checked key by key.
 */
export const handsfreePhoneLogRoute = phoneOnly(async (req, res, device) => {
  // Stamped BEFORE any await: two quick taps are one upload and one 429, never two files.
  const now = Date.now();
  const last = phoneLogStamps.get(device);
  if (last !== undefined && now - last < PHONE_LOG_INTERVAL_MS) { sendError(res, 429, 'too_soon', 'One log every 10 seconds.'); return; }
  phoneLogStamps.set(device, now);
  const body = await readBoundedJson(req, PHONE_LOG_MAX_BYTES);
  if (!body.ok) {
    phoneLogStamps.delete(device);
    if (body.tooLarge) sendError(res, 413, 'too_large', 'The log must be at most 64 KB.');
    else sendError(res, 400, 'invalid_log', 'The body must be JSON.');
    return;
  }
  const parsed = parsePhoneLog(body.value);
  if (!parsed.ok) { phoneLogStamps.delete(device); sendError(res, 400, 'invalid_log', `Refused: ${parsed.reason}.`); return; }
  writePhoneLog(parsed.log, device, homedir());
  sendJson(res, 201, { ok: true, events: parsed.log.events.length });
});

export function registerHandsfreeMacRoutes(router: Router): void {
  armPushNotifier();
  router.get('/api/handsfree/push/key', handsfreePushRoutes.key);
  router.get('/api/handsfree/push/subscription', handsfreePushRoutes.status);
  router.put('/api/handsfree/push/subscription', handsfreePushRoutes.subscribe);
  router.delete('/api/handsfree/push/subscription', handsfreePushRoutes.unsubscribe);
  router.post('/api/handsfree/phone/away', handsfreePushRoutes.away);
  router.post('/api/handsfree/phone-log', handsfreePhoneLogRoute);
  router.post('/api/handsfree/device-key', handsfreeDeviceKeyRoute);
  router.post('/api/handsfree/apps/:hash/open', handsfreeAppOpenRoute);
  router.get('/api/handsfree/mac/address', handsfreeMacRoutes.address);
  router.post('/api/handsfree/mac/address', handsfreeMacRoutes.register);
  router.delete('/api/handsfree/mac/address', handsfreeMacRoutes.release);
  router.post('/api/handsfree/mac/prefs', handsfreeMacRoutes.prefs);
  router.post('/api/handsfree/mac/notify', handsfreeMacRoutes.notify);
  router.post('/api/handsfree/mac/thread-post', handsfreeMacRoutes.threadPost);
  router.post('/api/handsfree/mac/devices/:id/revoke', handsfreeMacRoutes.revokeDevice);
  router.get('/api/handsfree/mac/status', handsfreeMacRoutes.status);
  router.post('/api/handsfree/mac/setup', handsfreeMacRoutes.setup);
  router.post('/api/handsfree/mac/start', handsfreeMacRoutes.start);
  router.post('/api/handsfree/mac/stop', handsfreeMacRoutes.stop);
  router.post('/api/handsfree/mac/pair', handsfreeMacRoutes.pair);
  router.post('/api/handsfree/mac/pair/cancel', handsfreeMacRoutes.pairCancel);
  router.post('/api/handsfree/mac/qr', handsfreeMacRoutes.qr);
  router.post('/api/handsfree/mac/password', handsfreeMacRoutes.password);
  router.get('/api/handsfree/mac/devices', handsfreeMacRoutes.devices);
  router.post('/api/handsfree/mac/devices/revoke-all', handsfreeMacRoutes.revokeAll);
  router.post('/api/handsfree/mac/tunnel/fixed', handsfreeMacRoutes.fixedSetup);
  router.delete('/api/handsfree/mac/tunnel/fixed', handsfreeMacRoutes.fixedRemove);
  router.post('/api/handsfree/mac/uninstall', handsfreeMacRoutes.uninstall);
}
