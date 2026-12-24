/**
 * Mirror of `src/lib/handsfree/mac/contract.ts` (hands-free Mac mode). The dashboard cannot
 * import from `src/` (separate bundle), so the values the client relies on are copied here and
 * `tests/unit/mac-contract-mirror.test.ts` fails when the two disagree.
 */

/** Signed out (revoke-all, logout, new password): to the login page. */
export const MAC_CLOSE_SIGNED_OUT = 4401;
/** Hands-free ended (Return, the auto-close): reload, the service worker shows the off page. */
export const MAC_CLOSE_MODE_ENDED = 4411;
/** Another screen took this chat: stop reconnecting, offer "Buraya al". */
export const MAC_CLOSE_TAKEN_OVER = 4409;
/** A Super Agent child now (its project is handed over): stop reconnecting, show it watch-only. */
export const MAC_CLOSE_HANDED_OVER = 4403;

/** An explicit tap: take the chat from whichever screen holds it. */
export const REATTACH_EVICT = '1';
/** Every automatic open: adopt a detached chat, never evict a live screen. */
export const REATTACH_PASSIVE = 'passive';

/** The longest a passive upgrade waits on the holder's pong (under the 15 s connect timeout). */
export const HOLDER_PROBE_MS = 3000;
/** The upgrade's `page=` value: which page load a chat socket belongs to. A page picks between its
 *  own two sockets itself: the new one takes the chat on its first frame, never on a probe. */
export const PAGE_PARAM = 'page';

/** The client's own liveness check on coming back to the screen (contract.ts `APP_PING`). */
export const APP_PING = 'app_ping';
export const APP_PONG = 'app_pong';
/** A message's own id, answered and said again (contract.ts). */
export const SAID = 'said';
export const SAY_AGAIN = 'user_again';

/** Dashboard-only: the desktop's status poller (`macStore.ts`) fires this on `window` when a run
 *  ends, whoever pressed Return: a chat pane the phone had taken over reattaches by itself and
 *  the agent surface re-reads its roster, where Return put the tabs the phone had open. */
export const MAC_MODE_ENDED_EVENT = 'dc:mac-mode-ended';

/** `fixed` = the owner's own domain ("Gelişmiş"); `lease` = the dreamcontext.app address. */
export type MacTunnelMode = 'quick' | 'fixed' | 'lease';
export type MacPhase = 'off' | 'starting' | 'on' | 'stopping';

/** Who opened the running run: `phone` (a verified wake), `pairing` ("Telefonu bağla"), `mac`. */
export const MAC_OPENED_BY = ['mac', 'phone', 'pairing'] as const;
export type MacOpenedBy = typeof MAC_OPENED_BY[number];

/** Why a start that should have used the dreamcontext.app address ran on a quick tunnel. */
export type MacAddressReason =
  | 'edge_unreachable' | 'edge_full' | 'banned' | 'client_too_old' | 'clock_skew' | 'lease_budget' | 'lease_unreachable' | 'edge_error'
  | 'program_download' | 'tunnel_blocked' | 'tunnel_failed' | 'listener_failed' | 'slow';

/** GET /api/handsfree/mac/address. */
export interface MacAddressInfo { registered: boolean; slug?: string; hostname?: string; offer: boolean; /** No address yet and the edge did not answer its health in ~3 s: the pairing goes on a quick tunnel and says so (D9). */ edgeDown?: boolean }

/** The phone's pinned IndexedDB record (one database and store on the origin). */
export const PHONE_DB_NAME = 'dreamcontext-handsfree';
export const PHONE_DB_STORE = 'phone';
export const PHONE_DB_KEY = 'record';
export const PHONE_DB_VERSION = 1;
export const PHONE_PENDING_ARM_MS = 10 * 60 * 1000;
export const PHONE_PENDING_MAX = 4000;
export const PHONE_WAKE_ON_LOAD_KEY = 'dc-hf-wake-on-load';
export const PHONE_WAKE_ON_LOAD_MS = 30_000;
export interface PhoneRecord {
  v: 1;
  /** The device's wake key: a non-extractable P-256 CryptoKeyPair; `kid` as posted. */
  wakeKey?: { kid: string; key: unknown };
  /** The conversation the phone last sent in, with that conversation's own project. */
  lastChat?: { vault: string; conversationId: string; kind: 'chat' | 'super'; title: string };
  /** The off page's text; delivered only when `armedAt` is set and recent. */
  pending?: { id: string; text: string; savedAt: number; armedAt?: number };
}

export interface MacBattery { percent: number | null; charging: boolean }

/** macOS thermalState, 0..3. */
export const MAC_THERMAL_STATES = ['nominal', 'fair', 'serious', 'critical'] as const;
export type MacThermalState = typeof MAC_THERMAL_STATES[number];
export const MAC_THERMAL_POLL_MS = 20_000;
export const MAC_THERMAL_RELEASE_TICKS = 6;
/** The last reading (null before the first / unreadable) and how many processes are slowed now. */
export interface MacThermal { state: MacThermalState | null; slowed: number }

/** Bag mode never chosen: on (the governor may slow heavy processes while hot). */
export const MAC_BAG_MODE_DEFAULT = true;

/** Offer Mac mode (the chrome's hands-free button, the settings card) unless the server said
 *  this machine cannot run it (`supported: false`, every OS but macOS). No reading yet, or an
 *  older server without the field, keeps the offer exactly as it always was on the Mac. */
export function macModeOffered(s: MacStatus | null): boolean {
  return s?.supported !== false;
}

export interface MacStatus {
  /** Mac mode can run on this machine (macOS); the server decides. Absent from an older server. */
  supported?: boolean;
  phase: MacPhase;
  setup: { sudoers: boolean; passphrase: boolean; passphraseKept?: boolean };
  mode: MacTunnelMode;
  /** Who opened the running run; null while off. Absent from an older server. */
  openedBy?: MacOpenedBy | null;
  wokenBy?: { deviceLabel: string };
  /** This Mac's dreamcontext.app address, when registered. */
  address?: { slug: string; hostname: string } | null;
  /** The running run fell back to a quick tunnel for this reason; null otherwise. */
  addressReason?: MacAddressReason | null;
  fixedHostname: string | null;
  url: string | null;
  /** The phone link, hands-free on or off (D11). Absent from an older server. */
  phone?: MacPhoneLinkStatus;
  startedAt: string | null;
  battery: MacBattery;
  sleepAllowed: boolean;
  deviceCount: number;
  lastError: string | null;
  /** The projects this run exposes (chosen at start); empty while off. */
  exposedVaults: string[];
  thermal: MacThermal;
  /** While on, this run's Bag mode; while off, the remembered choice the switch pre-sets from. */
  bagMode: boolean;
}

/** `pairing`: the owner's "Telefon ekle" window is open; absent from an older server. */
export interface MacPhoneLinkStatus { phase: 'off' | 'starting' | 'up' | 'retrying'; url: string | null; mode: MacTunnelMode | null; reason: MacAddressReason | null; pairing?: boolean; /** Why the last try failed, kept until the link is up. */ failed?: MacAddressReason | null; /** One line to copy and send; null while all is well. */ detail?: string | null }

/** POST /api/handsfree/mac/pair (D10): the status, the owner-minted QR URL, the passphrase when
 *  this tap minted one (shown once), and whether the permanent address could not be had now. */
export interface MacPairAnswer extends MacStatus { url: string; qrUrl: string; passphrase: string | null; addressNote?: boolean }

export interface MacDevice {
  id: string;
  label: string;
  createdAt: string;
  /** Stays paired across Returns (owner-minted pairing). Absent from an older server. */
  kept?: boolean;
  pairedVia?: 'qr' | 'passphrase';
  lastSeen?: string;
  /** Holds a wake key: can open hands-free from the phone. */
  wake?: boolean;
}

export interface MacPhonePayload { mode: 'mac'; /** Hands-free on; absent (an older server) reads as on. */ handsfree?: boolean; battery: MacBattery; sleepAllowed: boolean; thermal: MacThermal; bagMode: boolean; startedAt: string | null; fixedHost?: boolean; wake?: boolean }

/** The readings that mean "very hot": the panel's hot line and the phone's hot chip. */
export const HEAT_HOT = ['serious', 'critical'] as const;
export function isHotState(s: MacThermalState | null | undefined): boolean {
  return s != null && (HEAT_HOT as readonly string[]).includes(s);
}

export interface LiveChatWire { conversationId: string; vault: string | null; title: string | null; busy: boolean; state: 'working' | 'asking' | 'idle'; lastLine: string | null; updatedAt: number | null; tool?: 'codex' | 'antigravity'; /** Never on the wire: a row made from `tails`, a chat no process runs (`stoppedChatsOf`). */ stopped?: true }

export interface LiveChatsWire {
  chats: LiveChatWire[];
  draining: string[];
  /** One row per project handed over to its Super Agent, beside that project's own chats under
   *  `chats`: the two live together. Absent when no project is handed over. */
  supers?: SuperChatWire[];
  /** A parked Super session (taken back) of a chosen project: no chat a phone may open, so no
   *  list offers it. Absent when there is none. */
  parked?: string[];
  /** Each project's own logo as a stamp (its mtime); absent = it has none. */
  logos?: Record<string, number>;
  /** The open tabs of the phone's own roster the Mac does not run now, by conversation: the row's
   *  last line and time. Both null = nothing was ever said there; a chat it may not
   *  or cannot read has no entry. The field itself is absent only from an older server. */
  tails?: Record<string, ChatTailWire>;
}

/** An open chat's newest reply: its last line (as `LiveChatWire.lastLine`) and when, epoch ms.
 *  `vault` (with its title and tool) = the phone lists it as a row of that project even when no
 *  window there holds its tab; absent for an AI Team member's chat, which is its member row. */
export interface ChatTailWire { lastLine: string | null; updatedAt: number | null; vault?: string; title?: string; tool?: 'codex' | 'antigravity' }

/** The Super Agent row of a handed-over project; `live` false = the Mac runs no super chat now. */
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

// ─── The remote Super stage (src/lib/handsfree/mac/contract.ts) ─────────────

export const SUPER_STAGE_FRAME = 'super_stage';

export type RemoteBlocked = 'mac_only';

export interface RemoteContainer {
  id: string; kind: string; ref?: string; shape: string; size?: string; sizeBy?: 'owner';
  place: 'float' | 'others'; pos?: { x: number; y: number }; title?: string; min?: true; heldAt?: number;
  blocked?: RemoteBlocked;
}

export interface RemoteGroup { id: string; name: string; cards: string[]; place: 'float' | 'others'; pos?: { x: number; y: number } }

export interface RemoteView { mode: string; card?: string; cards?: string[]; layout?: string; layoutBy?: 'owner'; chat?: 'bar'; auto?: true; by?: 'owner' }

export interface RemoteChild { sessionId: string; row?: string; startedAt: number; finishedAt?: number; seenAt?: number; endedAt?: number }

export interface RemoteWaiting { id: string; kind: string; state: string; createdAt: number; sessionId: string; text: string }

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
  names: Record<string, string>;
  team?: RemoteTeamJob[];
  head: { item: string; kind: string; text: string } | null;
  presentQueue?: RemotePresentQueue;
  rotating?: true;
}

export interface RemotePresentQueue { items: Array<{ id: string; cards: string[]; ask?: string }>; seen: number; showing?: string }
