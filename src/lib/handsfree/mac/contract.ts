/**
 * Hands-free MAC MODE — the pinned contract (W1).
 *
 * The work stays on the laptop. While Mac mode is on, the same server process runs a second
 * HTTP listener (the "phone listener", 127.0.0.1 only) and a Cloudflare tunnel points at it.
 * Every socket that listener accepts is a PHONE socket: never loopback, never trusted for
 * being local, served only what `route-policy.ts` allows, with a Mac device session (its own store,
 * `~/.dreamcontext/handsfree-mac/`).
 *
 * Mirrored for the dashboard in `dashboard/src/components/handsfree/macContract.ts`; a drift
 * test (tests/unit/mac-contract-mirror.test.ts) keeps the two equal.
 */

// ─── WebSocket close codes ──────────────────────────────────────────────────

/** "Your device was signed out" (revoke-all, logout, password change): the phone stops
 *  reconnecting and goes to the login page. */
export const MAC_CLOSE_SIGNED_OUT = 4401;
/** "Hands-free ended" (Return, the auto-close): the phone stops reconnecting and reloads, so its
 *  service worker shows the off page. A kept device stays paired; a session device was signed out
 *  in the same Return and meets the login page once the Mac answers again. */
export const MAC_CLOSE_MODE_ENDED = 4411;
/** "Another screen took this chat": the loser stops its reconnect loop and offers "Buraya al". */
export const MAC_CLOSE_TAKEN_OVER = 4409;
/** "This chat is a Super Agent child now" (its project is handed over): a remote screen only
 *  watches it. The client stops its reconnect loop and shows the tab watch-only, with no
 *  composer and no "Buraya al" (that would only reopen into another 4403). */
export const MAC_CLOSE_HANDED_OVER = 4403;

// ─── Reattach values (the chat upgrade's `reattach=` query value) ───────────

/** An explicit tap ("Mac'te açık", "Buraya al"): adopt the live child even when another live
 *  screen holds it; the holder is closed with {@link MAC_CLOSE_TAKEN_OVER}. */
export const REATTACH_EVICT = '1';
/** Every AUTOMATIC open (a backoff reconnect, a page reload's roster restore): adopt a detached
 *  child at once; when a socket still looks open, ping it and wait up to
 *  {@link HOLDER_PROBE_MS} — no pong = half-open → adopt; a pong = a live holder → the NEW
 *  socket is closed with {@link MAC_CLOSE_TAKEN_OVER} and nothing is evicted. */
export const REATTACH_PASSIVE = 'passive';
export type ReattachValue = typeof REATTACH_EVICT | typeof REATTACH_PASSIVE;

/**
 * How long a passive upgrade may wait on the holder's pong. The upgrade can therefore take up
 * to this long to be decided, which must stay well under the client's CONNECT_TIMEOUT_MS
 * (15 000 ms, dashboard/src/components/sleepy/chatSession.ts).
 */
export const HOLDER_PROBE_MS = 3000;
/** The upgrade's `page=` value: which page load a chat socket belongs to. A page picks between its
 *  own two sockets itself: the new one takes the chat on its first frame, never on a probe. */
export const PAGE_PARAM = 'page';

// ─── The client's own liveness check (a phone coming back to the screen) ─────

/** A browser cannot send a WebSocket ping, and iOS keeps a frozen app's dead socket `OPEN`:
 *  coming back, the client sends `{type: APP_PING, n}` and the server answers at once with
 *  `{type: '_meta', subtype: APP_PONG, n}`. A late answer is not a dead
 *  link: the client opens a second socket beside the first and keeps whichever works. */
export const APP_PING = 'app_ping';
export const APP_PONG = 'app_pong';

/** A chat message carries its own id (`sayId`); the server answers `{type: '_meta', subtype: SAID, id}`
 *  once it has it, and the same frame with no id to every socket that joins: "this server answers",
 *  so a page never keeps what an older server took in silence. A page that heard no answer says it again on its next socket as `SAY_AGAIN`, a
 *  type of its own: a server that knows no ids ignores it instead of taking the message twice. */
export const SAID = 'said';
export const SAY_AGAIN = 'user_again';

/** The server's answer to an app ping frame, or null when `msg` is not one. */
export function appPongFrame(msg: { type?: unknown; n?: unknown }): string | null {
  if (msg.type !== APP_PING) return null;
  const n = typeof msg.n === 'number' && Number.isFinite(msg.n) ? msg.n : 0;
  return JSON.stringify({ type: '_meta', subtype: APP_PONG, n });
}

// ─── Status ─────────────────────────────────────────────────────────────────

/** `fixed` = the owner's own domain ("Gelişmiş"); `lease` = the dreamcontext.app address (D2). */
export type MacTunnelMode = 'quick' | 'fixed' | 'lease';
export type MacPhase = 'off' | 'starting' | 'on' | 'stopping';

/** Who opened this run (G12): `phone` only from a wake that passed the Mac's checks, `pairing`
 *  only from the owner's "Telefonu bağla" tap, everything else `mac`. No run closes when the
 *  owner writes on the Mac (7 Dec): every run ends on Return (C7). */
export const MAC_OPENED_BY = ['mac', 'phone', 'pairing'] as const;
export type MacOpenedBy = typeof MAC_OPENED_BY[number];

/** Why a start that should have used the dreamcontext.app address ran on a quick tunnel (D9).
 *  The values are `FALLBACK_REASONS` (address.ts); the panel shows their one line. */
export type MacAddressReason =
  | 'edge_unreachable' | 'edge_full' | 'banned' | 'client_too_old' | 'clock_skew' | 'lease_budget' | 'lease_unreachable' | 'edge_error'
  | 'program_download' | 'tunnel_blocked' | 'tunnel_failed' | 'listener_failed' | 'slow';

/** GET /api/handsfree/mac/address. `offer`: no address, no own domain, and the edge's health
 *  answered within ~3 s (D13): only then does "Telefonu bağla" register. */
export interface MacAddressInfo { registered: boolean; slug?: string; hostname?: string; offer: boolean; /** No address yet and the edge did not answer its health in ~3 s: the pairing goes on a quick tunnel and says so (D9). */ edgeDown?: boolean }

/** The phone's pinned IndexedDB record (C5): one database and store on the origin. */
export const PHONE_DB_NAME = 'dreamcontext-handsfree';
export const PHONE_DB_STORE = 'phone';
export const PHONE_DB_KEY = 'record';
export interface PhoneRecord {
  v: 1;
  /** The device's wake key (P-256, non-extractable CryptoKeyPair in the browser); `kid` as posted. */
  wakeKey?: { kid: string; key: unknown };
  /** The conversation the phone last sent in, with that conversation's own project. */
  lastChat?: { vault: string; conversationId: string; kind: 'chat' | 'super'; title: string };
  /** The text the off page saved, sent once the Mac is up (D19). `armedAt` is set only when a
   *  wake for it answered `starting` or `already_on`: the app delivers only an armed text, and
   *  only within {@link PHONE_PENDING_ARM_MS}, so a text left after "Mac'e ulaşılamadı" never
   *  goes to an agent on a later, unrelated open. */
  pending?: { id: string; text: string; savedAt: number; armedAt?: number };
}
/** How long after its wake answered an armed pending text may still be delivered. */
export const PHONE_PENDING_ARM_MS = 10 * 60 * 1000;
/** The pending text's ceiling (characters). */
export const PHONE_PENDING_MAX = 4000;
/** The app's hand-over to the off page (sessionStorage, this origin): a resume that found the
 *  Mac gone reloads into the off page, which then wakes the Mac as an opening would; a flag
 *  older than {@link PHONE_WAKE_ON_LOAD_MS} is ignored. */
export const PHONE_WAKE_ON_LOAD_KEY = 'dc-hf-wake-on-load';
export const PHONE_WAKE_ON_LOAD_MS = 30_000;
/** The IndexedDB version the phone's database opens with (one store, out-of-line key). */
export const PHONE_DB_VERSION = 1;

export interface MacBattery {
  /** 0-100, null when the machine reports no battery (a desktop Mac). */
  percent: number | null;
  charging: boolean;
}

/** GET /api/handsfree/mac/status. Never carries a secret (no passphrase, no token, no
 *  tunnel credentials); `url` is the public tunnel address, which is not a credential. */
export interface MacStatus {
  /** Mac mode can run on this machine (macOS). False elsewhere: the panel hides the hands-free
   *  button and settings card, and setup, start and the fixed address refuse. */
  supported: boolean;
  phase: MacPhase;
  /** Setup done: the sudoers drop-in is installed and a passphrase verifier exists. */
  setup: { sudoers: boolean; passphrase: boolean; passphraseKept: boolean };
  mode: MacTunnelMode;
  /** Who opened the running run; null while off. */
  openedBy: MacOpenedBy | null;
  /** A phone-opened run: the device that woke it. */
  wokenBy?: { deviceLabel: string };
  /** This Mac's dreamcontext.app address, when registered. */
  address: { slug: string; hostname: string } | null;
  /** The running run fell back to a quick tunnel for this reason (D9); null otherwise. */
  addressReason: MacAddressReason | null;
  /** The fixed address's hostname when one is set up, else null. */
  fixedHostname: string | null;
  /** The phone link's URL whenever it is up, hands-free on or off (D11). */
  url: string | null;
  /** The phone link (plan telefon-handsfree-ayir D11): up while a phone is paired and the app
   *  runs, independent of hands-free. `reason` says why it is on quick or cannot come up. */
  phone: MacPhoneLinkStatus;
  startedAt: string | null;
  battery: MacBattery;
  /** Sleep is allowed again (the battery threshold fired). */
  sleepAllowed: boolean;
  deviceCount: number;
  /** The last start/stop failure, a {@link MacErrorCode}. */
  lastError: MacErrorCode | null;
  /** The projects this run exposes (registered names, chosen at start): the phone sees and
   *  reaches only these. Empty while off. */
  exposedVaults: string[];
  /** The thermal governor: the last reading and how many processes it slows now. */
  thermal: MacThermal;
  /** Bag mode: while Mac mode is on, the mode THIS run uses; while off, the remembered choice
   *  (what the panel's switch is pre-set from and what a start without the field uses). */
  bagMode: boolean;
}

/** The phone link as the panel's Telefon row shows it. */
export interface MacPhoneLinkStatus {
  phase: 'off' | 'starting' | 'up' | 'retrying';
  url: string | null;
  mode: MacTunnelMode | null;
  reason: MacAddressReason | null;
  /** The owner's "Telefon ekle" window is open (D10): its QR can be shown and used. The panel's
   *  wait for the permanent address ends when this goes false. */
  pairing: boolean;
  /** Why the last try failed, kept until the link is up (a pairing that failed lets the link go,
   *  and `reason` with it). */
  failed?: MacAddressReason | null;
  /** One line to copy and send while something does not work: version, system, where it stands and
   *  why, no address and no name. Null while all is well. */
  detail?: string | null;
}

/** One signed-in phone as the sheet lists it (never the session id). */
export interface MacDevice {
  /** A short, stable label of the device record (first 8 hex of its id hash). */
  id: string;
  label: string;
  createdAt: string;
  /** Paired from an owner-minted QR or passphrase: stays paired across Returns (30 d sliding). */
  kept: boolean;
  pairedVia: 'qr' | 'passphrase';
  lastSeen: string;
  /** It holds a wake key: it can open hands-free from the phone (D7). */
  wake: boolean;
}

/** The phone's own chip: GET /api/handsfree/phone on a phone socket. */
export interface MacPhonePayload {
  mode: 'mac';
  /** Hands-free is on (power, Telegram, push). The phone itself is connected either way; absent
   *  (an older server, where the phone worked only during hands-free) reads as on. */
  handsfree?: boolean;
  battery: MacBattery;
  sleepAllowed: boolean;
  thermal: MacThermal;
  /** This run's Bag mode (the phone's "in the bag" chip and its once-per-run note). */
  bagMode: boolean;
  /** When this run started (ISO): the phone's note is dismissed per run by it. */
  startedAt: string | null;
  /** The run is on an address that never changes (dreamcontext.app or an own domain): the phone
   *  offers the install and makes its wake key only then. Set by the route, absent from an older server. */
  fixedHost?: boolean;
  /** The Mac holds THIS device's wake key (set by the route; absent from an older server). */
  wake?: boolean;
}

/** The readings that mean "very hot" (lib/heat.ts): one heavy step machine-wide, the hot chip. */
export const HEAT_HOT = ['serious', 'critical'] as const;

/** GET /api/agent/live-chats — names, never paths. */
export interface LiveChatWire {
  conversationId: string;
  /** A tool other than Claude (Track T): a screen adopting this chat must speak to it. */
  tool?: string;
  /** The registered vault name the child runs in (null when its folder is not registered). */
  vault: string | null;
  title: string | null;
  busy: boolean;
  /** What the drawer says (AC18): a question/permission waiting, a turn running, or idle. */
  state: 'working' | 'asking' | 'idle';
  /** The phone stack's last line (AC19): the question waiting, a permission's TOOL NAME only,
   *  else the newest assistant text's last line; whitespace collapsed, 140 chars. */
  lastLine: string | null;
  /** The list's age (AC21): when the chat last moved, epoch ms; null when unknown. */
  updatedAt: number | null;
}

/** GET /api/agent/live-chats's body: running chats, plus conversations still finishing after a
 *  takeover (`draining`, ids only) so the drawer lists neither of them as a past chat. */
export interface LiveChatsWire {
  chats: LiveChatWire[];
  draining: string[];
  /** One row per project handed over to its Super Agent, beside that project's own chats under
   *  `chats`: the two live together. Absent when no project is handed over. */
  supers?: SuperChatWire[];
  /** A parked Super session (taken back) of a chosen project: no chat a phone may open, so no
   *  list offers it. Absent when there is none. */
  parked?: string[];
  /** The open tabs of the phone's own roster the Mac does not run now, by conversation: the row's
   *  last line and time. Both null = nothing was ever said there; a chat it may not
   *  or cannot read has no entry. The field itself is absent only from an older server. */
  tails?: Record<string, ChatTailWire>;
}

/** An open chat's newest reply: its last line (as {@link LiveChatWire.lastLine}) and when, epoch ms.
 *  `vault` (with its title and tool) = the phone lists it as a row of that project even when no
 *  window there holds its tab; absent for an AI Team member's chat, which is its member row. */
export interface ChatTailWire { lastLine: string | null; updatedAt: number | null; vault?: string; title?: string; tool?: string }

/** The work a Super Agent gave out, as the phone is told it: a name (the Mac's job card title, never
 *  the prompt), a state, no prompt or path. `done`: the Super ended it. `stopped`: not ended, but
 *  no process runs it (a crash, a park, a Mac restart). Either way its transcript reads. */
export interface SuperJobWire { conversationId: string; title: string; state: 'working' | 'asking' | 'idle' | 'stopped' | 'done'; startedAt: number; lastLine?: string; updatedAt?: number }

/** The Super Agent row of a handed-over project. `live` false: the Mac's window is not running
 *  it right now, so the phone cannot open it. `jobs`: what it runs and what it just finished.
 *  `runningIds`: its children that are not ended (a tab holding one is never the owner's row).
 *  `childIds`: every conversation it owns, for History; an adopted chat it ended is the owner's. */
/** `unread`: the Super's replies he has not seen on any device (read-marks `unseenReplies`, the
 *  same line its chat's Unread divider reads); absent = none. */
export interface SuperChatWire extends LiveChatWire { vault: string; live: boolean; jobs: SuperJobWire[]; runningIds: string[]; childIds: string[]; unread?: number }

// ─── Error codes ────────────────────────────────────────────────────────────

export const MAC_ERROR_CODES = [
  'mac_not_setup',
  'mac_sudo_missing',
  'mac_already_on',
  'mac_not_on',
  'mac_tunnel_failed',
  'mac_probe_failed',
  'mac_binary_failed',
  'mac_admin_cancelled',
  'mac_fixed_not_setup',
  'mac_unsupported_platform',
  /** The fixed hostname already has a DNS record; setup again with `overwrite: true` to replace it. */
  'mac_hostname_in_use',
  /** Start named a project that is not registered (or whose folder is gone). */
  'mac_unknown_project',
  /** The edge refused or did not answer a registration (`detail` carries the edge's code). */
  'mac_register_failed',
  /** "Adresi bırak": the edge did not confirm the release; nothing local was deleted. */
  'mac_release_failed',
  /** A route only the owner's own tap on the Mac page may call (D16). */
  'owner_page_only',
] as const;
export type MacErrorCode = typeof MAC_ERROR_CODES[number];

// ─── Battery ────────────────────────────────────────────────────────────────

/** Discharging and at or below this → sleep is allowed again (disablesleep 0), no re-arm. */
export const MAC_BATTERY_FLOOR_PERCENT = 15;
export const MAC_BATTERY_POLL_MS = 60_000;

// ─── Thermal governor ───────────────────────────────────────────────────────

/** macOS `NSProcessInfo.thermalState`, 0..3. */
export const MAC_THERMAL_STATES = ['nominal', 'fair', 'serious', 'critical'] as const;
export type MacThermalState = typeof MAC_THERMAL_STATES[number];
/** How often the governor reads the thermal state. */
export const MAC_THERMAL_POLL_MS = 20_000;
/** Consecutive nominal (or unreadable) readings before every slowed process is released: 2 min. */
export const MAC_THERMAL_RELEASE_TICKS = 6;

export interface MacThermal {
  /** The last reading; null before the first one or when it could not be read. */
  state: MacThermalState | null;
  /** Processes slowed right now (clamped roots + inherited children). */
  slowed: number;
}

/**
 * Bag mode ("Çanta modu"), chosen at start and remembered: the governor may slow heavy
 * processes while hot. Normal mode reads the heat and slows nothing (keep-awake and Low Power
 * Mode stay on in both). A start that never chose one gets this (today's behaviour).
 */
export const MAC_BAG_MODE_DEFAULT = true;

// ─── The reachability probe ─────────────────────────────────────────────────

/**
 * The phone listener stamps this header (a per-start random value) on `/api/health`. Start
 * fetches `https://<url>/api/health` and requires it, which proves the tunnel reaches THIS
 * listener. It proves routing only: the value is public (any visitor sees it) and is never
 * used as a credential.
 */
export const MAC_PROBE_HEADER = 'X-Dreamcontext-Mac-Probe';
/** Marks every phone-listener response (the login page reads it to tell "refused" from a
 *  network error). */
export const MAC_SURFACE_HEADER = 'X-Dreamcontext-Surface';

// ─── Login token (the QR) ───────────────────────────────────────────────────

export const MAC_LOGIN_TOKEN_TTL_MS = 5 * 60_000;
/** The QR carries `https://<url>/login?t=<token>`. */
export const MAC_LOGIN_TOKEN_PARAM = 't';

// ─── Widget sign-in grant (a Home Screen widget's tap) ─────────────────────

/** iOS opens a widget's link in Safari, never in the Home Screen web app, and Safari keeps its
 *  own cookies. So every keyed widget answer carries a single-use grant in this header, and the
 *  widget's links go to `/login?g=<grant>#<deep link>`: the first tap signs Safari in (a kept
 *  device), later taps ride that cookie. */
export const WIDGET_GRANT_HEADER = 'X-Dreamcontext-Sign-In';
export const WIDGET_GRANT_PARAM = 'g';
/** A grant outlives several widget refreshes (iOS draws a widget late, and a tap uses the last drawing). */
export const WIDGET_GRANT_TTL_MS = 12 * 60 * 60_000;
/** Outstanding grants per widget key (one script copy feeds several Home Screen widgets). */
export const WIDGET_GRANTS_PER_KEY = 8;

/** Set on a PTY the server relays off the Mac (a run card from the phone or Telegram, plan H7):
 *  the CLI treats it as no terminal, so no terminal-only secret is printed into it. */
export const RELAYED_PTY_ENV = 'DREAMCONTEXT_RELAYED_PTY';

// ─── The phone listener's public routes (the API policy: route-policy.ts) ────

/** Reachable with no credential at all. */
export const MAC_PUBLIC_ROUTES: readonly string[] = [
  'GET /login',
  'POST /api/handsfree/login',
  'GET /api/health',
  'GET /manifest.webmanifest',
  // The service worker and its offline page load while signed out (the worker installs before
  // a session exists, and the offline page is what it shows when the Mac is not reachable).
  'GET /handsfree-sw.js',
  'GET /handsfree-offline.html',
  // The icons of the installed app (browsers fetch manifest icons without cookies).
  'GET /icons/icon-192.png',
  'GET /icons/icon-512.png',
  'GET /icons/apple-touch-icon-180.png',
];

/** Public by prefix: the phone app's opening screen (launch images iOS fetches without a session,
 *  the clip and its still). Fixed files drawn from the brand, nothing of the owner's. */
export const MAC_PUBLIC_PREFIXES: readonly string[] = ['GET /splash/'];

/** The only WebSockets the phone opens: the chat, and a run card's narrow terminal (plan H8:
 *  it reads only `session` + `card` and spawns only a pending record's argv). A free PTY, the
 *  Assistant and the browser mirror are refused. */
export const MAC_WS_PATHS: readonly string[] = ['/api/agent/chat', '/api/agent/run-terminal'];

/** The routes the main listener's Mac panel calls (desktop + loopback + same-site only). */
export const MAC_ROUTES = {
  status: 'GET /api/handsfree/mac/status',
  setup: 'POST /api/handsfree/mac/setup',
  start: 'POST /api/handsfree/mac/start',
  stop: 'POST /api/handsfree/mac/stop',
  qr: 'POST /api/handsfree/mac/qr',
  password: 'POST /api/handsfree/mac/password',
  devices: 'GET /api/handsfree/mac/devices',
  revokeAll: 'POST /api/handsfree/mac/devices/revoke-all',
  revokeDevice: 'POST /api/handsfree/mac/devices/:id/revoke',
  address: 'GET /api/handsfree/mac/address',
  register: 'POST /api/handsfree/mac/address',
  release: 'DELETE /api/handsfree/mac/address',
  prefs: 'POST /api/handsfree/mac/prefs',
  fixedSetup: 'POST /api/handsfree/mac/tunnel/fixed',
  fixedRemove: 'DELETE /api/handsfree/mac/tunnel/fixed',
  uninstall: 'POST /api/handsfree/mac/uninstall',
  pair: 'POST /api/handsfree/mac/pair',
  pairCancel: 'POST /api/handsfree/mac/pair/cancel',
} as const;

// ─── The remote Super stage (hands-free sekmeler W1) ─────────────────────────

/** The `_meta` frame subtype that carries a {@link SuperRemoteView} to a Super Agent mirror. */
export const SUPER_STAGE_FRAME = 'super_stage';

/** Why a card is drawn as a placeholder on a remote screen: it shows something only the Mac can
 *  reach (a loopback, private or link-local web address, the live browser, the terminals). */
export type RemoteBlocked = 'mac_only';

/** One card of the remote stage. Built from an ALLOWLIST (src/lib/super/remote-view.ts): `ref`
 *  is a child session id, a project-relative path, a slug or an https URL, never an absolute
 *  path; a blocked card carries no address at all. */
export interface RemoteContainer {
  id: string;
  kind: string;
  ref?: string;
  shape: string;
  size?: string;
  sizeBy?: 'owner';
  place: 'float' | 'others';
  pos?: { x: number; y: number };
  title?: string;
  min?: true;
  heldAt?: number;
  blocked?: RemoteBlocked;
  /** A design card's screens (whiteboards/design-shown.ts). */
  design?: { screens: { key: string; mark: 'new' | 'changed' | null; from: number | null; size?: 'phone' | 'tablet' | 'desktop' }[] };
  /** A plain whiteboard card's place. */
  focus?: { ids: string[]; changed?: true };
}

export interface RemoteGroup { id: string; name: string; cards: string[]; place: 'float' | 'others'; pos?: { x: number; y: number } }

export interface RemoteView { mode: string; card?: string; cards?: string[]; layout?: string; layoutBy?: 'owner'; chat?: 'bar'; auto?: true; by?: 'owner' }

/** A child as the remote stage draws it: its row and its clocks, never its brief, branch,
 *  worktree, prompt, MCP servers or settings. */
export interface RemoteChild { sessionId: string; row?: string; startedAt: number; finishedAt?: number; seenAt?: number; endedAt?: number }

/** What waits on the owner (the agenda's "waiting" rows and the question bar). `text` is the
 *  question as the owner reads it ('' on a permission). */
export interface RemoteWaiting { id: string; kind: string; state: string; createdAt: number; sessionId: string; text: string }

/** GET /api/agent/super-stage, the `super_stage` frame, and the body of every remote stage write. */
/** A team job with a card on the stage, as a remote screen may see it. */
export interface RemoteTeamJob {
  id: string;
  member: string;
  runId: string;
  startedAt: number;
  status: 'queued' | 'running' | 'asking' | 'done' | 'failed';
  /** The member's last line for this job, cut to 160 characters. */
  lastLine: string;
  sessionId?: string;
  resumable?: true;
}

export interface SuperRemoteView {
  vault: string;
  session: string | null;
  enabled: boolean;
  containers: RemoteContainer[];
  groups: RemoteGroup[];
  view: RemoteView;
  children: Record<string, RemoteChild>;
  pad: Array<{ id: string; section: string; text: string; at: number }>;
  waiting: RemoteWaiting[];
  ownerBatches: string[];
  /** Child names for the agenda (the Mac's card titles). */
  names: Record<string, string>;
  /** The team cards' jobs. */
  team?: RemoteTeamJob[];
  /** The queue head the job bar shows, or null. */
  head: { item: string; kind: string; text: string } | null;
  /** The presentation queue (task super-sahnesinde-sunum-sirasi, AC7): the same queue the Mac
   *  shows, its items' cards and the one on screen. Absent: empty. */
  presentQueue?: RemotePresentQueue;
  rotating?: true;
}

/** The stage's presentation queue as a remote screen sees it: ids, cards and the counter. */
export interface RemotePresentQueue { items: Array<{ id: string; cards: string[]; ask?: string }>; seen: number; showing?: string }
