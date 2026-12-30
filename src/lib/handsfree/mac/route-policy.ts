/**
 * Hands-free MAC MODE — what the phone may reach (the audit table).
 *
 * EXHAUSTIVE: every route the dashboard server registers (`buildRouter().list()`) has a row,
 * keyed exactly as registered (`METHOD /api/pattern`, `:name` / `*name` params), with allow or
 * deny and the reason. The phone listener's gate matches a request against the router (first
 * match wins, the same match the handler runs on) and reads this row; a route with NO row is
 * refused (fail closed), and `tests/unit/route-policy.test.ts` fails the build when a registered
 * route is unclassified, so a new route can never silently reach the phone.
 *
 * The default is the whole dashboard: a signed-in phone can already run a bypass-mode chat on
 * this Mac, so the dashboard API adds no capability. What stays laptop-only is administration of
 * the Mac itself (Mac mode, windows, the Assistant, installers, secrets, voice, Finder/Terminal),
 * Settings and the launcher, and anything that lists or reaches ANOTHER registered project (one
 * project per hands-free run; the gate also refuses a request naming another vault).
 *
 * `body` says what an allowed route can send: `json`; `media` (raster images, audio, video or a
 * PDF from a fixed type table, nothing that runs script; an SVG there goes out sandboxed); or
 * `sandboxed` (any other body, always with `Content-Security-Policy: default-src 'none';
 * sandbox`). A test asserts every `sandboxed` row's handler really sends that header.
 *
 * `scope` says which project an allowed route acts on (AC16, the projects exposed at start: every registered project, D18):
 * `request` = the project the gate resolved (header / `?vault=`, checked against the chosen
 * set); `none` = no project (the phone's own session, push, health, display preferences);
 * `cross:filter` = it reads several projects and the handler itself narrows the answer to the
 * chosen ones (or to the request project's own connections). Every deny row that would reach
 * another project is `cross:deny`. A handler that takes a vault from a body, query or path is
 * never `request`: it is `cross:deny` unless it checks the value with `isMacExposed`.
 */

import { MAC_PUBLIC_PREFIXES, MAC_PUBLIC_ROUTES } from './contract.js';

export type RouteBody = 'json' | 'media' | 'sandboxed' | 'none';
export type RouteScope = 'request' | 'none' | 'cross:filter' | 'cross:deny';

export interface RoutePolicy {
  allow: boolean;
  why: string;
  body: RouteBody;
  scope: RouteScope;
}

const allow = (why: string, body: RouteBody = 'json', scope: RouteScope = 'request'): RoutePolicy => ({ allow: true, why, body, scope });
/** An allowed route that acts on no project. */
const agnostic = (why: string, body: RouteBody = 'json'): RoutePolicy => allow(why, body, 'none');
/** An allowed route that reads several projects; its handler narrows the answer itself. */
const filtered = (why: string, body: RouteBody = 'json'): RoutePolicy => allow(why, body, 'cross:filter');
const deny = (why: string, scope?: RouteScope): RoutePolicy => ({ allow: false, why, body: 'none', scope: scope ?? (why === OTHER_PROJECTS ? 'cross:deny' : 'none') });

// ─── Deny reasons (each row names one) ──────────────────────────────────────

const MAC_ADMIN = 'laptop-only: Mac mode administration (setup, start/stop, password, devices, tunnel) is driven from the laptop';
const SERVER_ADMIN = 'laptop-only: shuts the dashboard server down';
const WINDOW = 'laptop-only: drives the desktop app\'s own windows';
const SUPER = 'laptop-only: the Super Agent hand-over drives this Mac\'s Chat screen and the project\'s chats';
const ASSISTANT = 'laptop-only: the dreamcontext Assistant belongs to this Mac\'s desktop session (it drives every project and the screen)';
const INSTALL = 'laptop-only: installs, updates or downloads software on this Mac';
const SECRET = 'laptop-only: writes or reveals a secret, key or token';
const SIGN_IN = 'laptop-only: signs an account in or out on this Mac';
const SCORECARD_SETUP = 'laptop-only: criteria, goal and adopting a held lesson are set at the machine';
const SCORECARD_RETRY = 'laptop-only: re-running a check or a lesson draft is started at the machine; a note rated from the phone still drafts its lesson';
const OTHER_PROJECTS = 'laptop-only: lists, opens, registers or changes other projects on this Mac (the phone reaches only the projects exposed at start)';
const LAUNCHER = 'laptop-only: launcher administration (projects, logos, app updates, its settings)';
const SETTINGS = 'laptop-only: Settings (the phone shows no Settings page)';
const VOICE = 'laptop-only: this Mac\'s microphone, speaker and voice setup';
const DESKTOP = 'laptop-only: acts on the Mac\'s desktop (Finder, Terminal, Downloads, macOS banners, file grants)';
const BRAIN_WRITE = 'laptop-only: brain sync writes (git remote, fetch, sync) run from the laptop';
const ONBOARDING = 'laptop-only: first-run setup of this Mac';
const STUDIO_MAC = 'laptop-only: Studio renders, generations (spend), layer writes and briefs run from the owner\'s own click on the Mac (S2, S3)';
const LIVE_LINK = 'laptop-only: live links (a public link to one app or board) are opened, listed and closed on the laptop';

// ─── Allow reasons ──────────────────────────────────────────────────────────

const READ = 'read of this project\'s own data; side-effect free';
const PROJECT_WRITE = 'a change to this project\'s own data, the same as the dashboard on the laptop';
const CHAT = 'the chat surface the phone exists for';
const QUICK_EDIT = 'a quick edit of this project\'s board by a no-tool Claude turn: the phone already runs bypass chats on this Mac, so it adds no capability';
const STAGE = 'the remote stage, read and arrange only; the Mac window stays the Super\'s bridge';

export const ROUTE_POLICY: Readonly<Record<string, RoutePolicy>> = {
  // Health and the phone's own sign-in
  'GET /api/health': agnostic('public: the build version only on a phone socket (and the reachability probe value); side-effect free'),
  'GET /api/changes': filtered('change numbers per kind of data (no content): the registered projects exposed to the phone only, by name; side-effect free on the brain (a signed-in phone\'s ask is also its app-in-front beat and hands it its waiting in-app notices, phone-front.ts)'),
  'POST /api/handsfree/login': agnostic('public: the phone signs in (rate-limited, scrypt-gated)'),
  'POST /api/handsfree/logout': agnostic('the phone signs itself out (only its own device)'),
  'GET /api/handsfree/phone': agnostic('the phone\'s Mac chip (battery, sleep allowed, heat state, Bag mode and when the run started); side-effect free'),
  'GET /api/handsfree/push/key': agnostic('the VAPID public key the phone subscribes with; side-effect free'),
  'GET /api/handsfree/push/subscription': agnostic('does the Mac hold this phone\'s own push subscription (device id from its cookie): yes/no, the VAPID public key and the endpoint\'s one-way tag, never the endpoint; side-effect free'),
  'PUT /api/handsfree/push/subscription': agnostic('the phone stores its own push subscription (device id from its cookie, never the body)'),
  'DELETE /api/handsfree/push/subscription': agnostic('the phone removes its own push subscription'),
  'POST /api/handsfree/phone/away': agnostic('the phone says its app was hidden (its own device only): its waiting in-app notices go out as iOS notifications'),
  'POST /api/handsfree/phone-log': agnostic('the phone sends its own connection log to this Mac (signed-in phone only, 64 KB, shape-checked, no message text)'),
  'GET /api/handsfree/mac/status': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/setup': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/start': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/stop': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/pair': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/pair/cancel': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/qr': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/password': deny(MAC_ADMIN),
  'GET /api/handsfree/mac/devices': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/devices/revoke-all': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/devices/:id/revoke': deny(MAC_ADMIN),
  'GET /api/handsfree/mac/address': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/address': deny(MAC_ADMIN),
  'DELETE /api/handsfree/mac/address': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/prefs': deny(MAC_ADMIN),
  // app-sabit-pwa C5 "Telefonda aç": a kept device mints its own owner-open ticket for ONE App. The
  // handler resolves the App by its hash and checks the App's stored project with isMacExposed.
  'POST /api/handsfree/apps/:hash/open': filtered('the paired phone opens one App of an exposed project on its own permanent address (kept device only; the handler checks the App record\'s project with isMacExposed)'),
  'POST /api/handsfree/device-key': agnostic('the installed app posts its own wake key once (kept device only, from its cookie, never the body; set once, 409 after)'),
  'POST /api/handsfree/mac/tunnel/fixed': deny(MAC_ADMIN),
  'DELETE /api/handsfree/mac/tunnel/fixed': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/uninstall': deny(MAC_ADMIN),
  'POST /api/handsfree/mac/notify': deny('laptop-only: `dreamcontext notify --owner` on this Mac pushes an agent\'s notice to the phones; a phone never sends one'),
  'POST /api/handsfree/mac/thread-post': deny('laptop-only: a routine on this Mac says its Priority post is written; a phone never sends one'),
  'POST /api/admin/shutdown': deny(SERVER_ADMIN),
  // Live links: opening a public link is the owner's own click on the laptop; the list, the
  // reveal and the close stay there too (shares are this Mac's, never the phone's).
  'GET /api/shares': deny(LIVE_LINK),
  'POST /api/shares': deny(LIVE_LINK),
  'POST /api/shares/:id/reveal': deny(SECRET),
  'POST /api/shares/:id/access': deny(LIVE_LINK),
  'POST /api/shares/:id/close': deny(LIVE_LINK),
  'POST /api/shares/:id/renew': deny(SECRET),
  'POST /api/shares/:id/password': deny(SECRET),
  'POST /api/shares/:id/guests/:chain/revoke': deny(LIVE_LINK),
  // The board copy on the owner's Cloudflare account (tahta-uyku-kopya G2): a key to his account.
  'GET /api/shares/edge': deny(SECRET),
  'POST /api/shares/edge/connect': deny(SECRET),
  'POST /api/shares/edge/disconnect': deny(LIVE_LINK),

  // Tasks
  'GET /api/tasks': allow(READ),
  'POST /api/tasks': allow(PROJECT_WRITE),
  'GET /api/tasks/sync-status': allow(READ),
  'POST /api/tasks/sync': allow('syncs this project\'s tasks with its configured backend, as the dashboard does'),
  'POST /api/tasks/sync-jobs': allow('starts this project\'s task sync job'),
  'GET /api/tasks/sync-jobs/current': allow(READ),
  'POST /api/tasks/sync-test': allow('tests this project\'s backend connection with the stored token (the token is never returned)'),
  'GET /api/tasks/members': allow(READ),
  'GET /api/tasks/containers': allow(READ),
  'POST /api/tasks/provision': allow('creates this project\'s task containers on its backend, as the dashboard does'),
  'GET /api/tasks/token-status': allow('read: whether a token is set, never the token; side-effect free'),
  'POST /api/tasks/token': deny(SECRET),
  'GET /api/task-overrides': allow(READ),
  'GET /api/task-overrides/doc': allow(READ),
  'PUT /api/task-overrides/doc': allow(PROJECT_WRITE),
  'POST /api/task-overrides/fields': allow(PROJECT_WRITE),
  'DELETE /api/task-overrides/fields/:key': allow(PROJECT_WRITE),
  'POST /api/task-overrides/statuses': allow(PROJECT_WRITE),
  'DELETE /api/task-overrides/statuses/:key': allow(PROJECT_WRITE),
  'GET /api/tasks/:slug/assets': allow(READ),
  'GET /api/tasks/:slug/assets/raw': allow('read of a file in this project (a task attachment): a raster image, audio, video or PDF from a fixed type table (anything else is 415), images sandboxed, never the PDF', 'media'),
  'POST /api/tasks/:slug/assets': deny('laptop-only: attaching a file to a task is a desktop/laptop upload, like the agent file drop'),
  'GET /api/tasks/:slug': allow(READ),
  'GET /api/tasks/:slug/readiness': allow(READ),
  'DELETE /api/tasks/:slug': allow(PROJECT_WRITE),
  'PATCH /api/tasks/:slug': allow(PROJECT_WRITE),
  'POST /api/tasks/:slug/changelog': allow(PROJECT_WRITE),
  'POST /api/tasks/:slug/suggestion/accept': allow(PROJECT_WRITE),
  'POST /api/tasks/:slug/suggestion/dismiss': allow(PROJECT_WRITE),
  'POST /api/tasks/:slug/objectives/move': allow(PROJECT_WRITE),
  'POST /api/tasks/:slug/assign-agent': allow(PROJECT_WRITE),
  'POST /api/tasks/:slug/agent-action': allow('the owner answers its task\'s agent job from the drawer (start now, stop, continue, approve), as its inbox row does; a teammate\'s agent is refused not_owner'),
  'POST /api/tasks/:slug/objection': allow(PROJECT_WRITE),
  'POST /api/tasks/:slug/filing-approval': allow(PROJECT_WRITE),
  'POST /api/tasks/:slug/insert': allow(PROJECT_WRITE),

  // Sleep
  'GET /api/sleep': allow(READ),
  'PATCH /api/sleep': allow(PROJECT_WRITE),
  'GET /api/sleep/specialists': allow(READ),
  'GET /api/sleep/auto': allow(READ),
  'PUT /api/sleep/auto': allow(PROJECT_WRITE),
  'POST /api/sleep/auto/cancel': allow(PROJECT_WRITE),

  // Core and knowledge
  'GET /api/core': allow(READ),
  'GET /api/core/people': allow(READ),
  'GET /api/core/people/:slug': allow(READ),
  'PUT /api/core/people/:slug': allow(PROJECT_WRITE),
  'GET /api/core/:filename': allow(READ),
  'PUT /api/core/:filename': allow(PROJECT_WRITE),
  'GET /api/knowledge': allow(READ),
  'GET /api/knowledge-assets/*slug': allow(READ),
  'GET /api/knowledge/*slug': allow(READ),
  'PATCH /api/knowledge/*slug': allow(PROJECT_WRITE),
  // The Knowledge notebook (C7): writes are project writes; the trash list and backlinks read.
  'POST /api/knowledge': allow(PROJECT_WRITE),
  'GET /api/knowledge/trash': allow(READ),
  'POST /api/knowledge/trash/:id/restore': allow(PROJECT_WRITE),
  'GET /api/knowledge/*slug/backlinks': allow(READ),
  'PUT /api/knowledge/*slug/body': allow(PROJECT_WRITE),
  'POST /api/knowledge/*slug/move': allow(PROJECT_WRITE),
  'DELETE /api/knowledge/*slug': allow(PROJECT_WRITE),

  // Recall
  'GET /api/recall/haiku': allow('a recall query over this project; side-effect free'),
  'GET /api/recall': allow('a recall query over this project; side-effect free'),
  'POST /api/agents/work/select': deny('laptop-only: a member\'s hook asks the running app'),
  'POST /api/recall/prompt': deny('laptop-only: an agent hook on this Mac hands its prompt recall to the running app (the phone has GET /api/recall)'),
  // Memory version (plan hafiza-v2-ayar): the requires bar reads it on every surface; the move is pressed in Settings.
  'GET /api/memory/version': allow(READ),
  'POST /api/memory/v2': deny(SETTINGS),
  'POST /api/memory/v2/claim': deny(SETTINGS),
  // The new memory seen and written in the app (plan hafiza-v2-arayuz D11, D12): the phone reads it and
  // writes a record, a rule or a file's reach through the same owner-only doors as the laptop.
  'GET /api/memory/start': allow(READ),
  'GET /api/memory/records': allow(READ),
  'GET /api/memory/records/:id': allow(READ),
  'GET /api/memory/rules': allow(READ),
  'GET /api/memory/paths': allow(READ),
  // Core as one explorer (plan core-tek-ekran): the index, and what memory did in a chat; a phone is
  // told no run (the chat list withholds runs, a trace of one answers 404).
  'GET /api/memory/explore': allow(READ),
  'GET /api/memory/chats': allow(READ),
  'GET /api/memory/chats/:id': allow(READ),
  'POST /api/memory/records': allow(PROJECT_WRITE),
  'POST /api/memory/records/:id/retire': allow(PROJECT_WRITE),
  'POST /api/memory/rules': allow(PROJECT_WRITE),
  'POST /api/memory/files/tags': allow(PROJECT_WRITE),

  // Brain sync (the Brain page reads; every write stays on the laptop)
  'POST /api/brain/auth/device/start': deny(SIGN_IN),
  'POST /api/brain/auth/device/poll': deny(SIGN_IN),
  'GET /api/brain/auth/status': agnostic('read: the signed-in GitHub login name, never the token; side-effect free'),
  'POST /api/brain/auth/token': deny(SECRET),
  'POST /api/brain/auth/project-token': deny(SECRET),
  'DELETE /api/brain/auth/project-token': deny(SECRET),
  'POST /api/brain/auth/logout': deny(SIGN_IN),
  'GET /api/brain/team/updates': filtered('read: brain-sync counters per project, narrowed to the chosen projects on a phone; side-effect free'),
  'POST /api/brain/team/fetch': deny(BRAIN_WRITE, 'cross:deny'),
  'GET /api/brain/status': allow(READ),
  'POST /api/brain/sync': deny(BRAIN_WRITE),
  'GET /api/brain/settings': allow(READ),
  'POST /api/brain/settings': deny(BRAIN_WRITE),
  'POST /api/brain/origin/create': deny(BRAIN_WRITE),
  'POST /api/brain/origin/preview': deny(BRAIN_WRITE),
  'POST /api/brain/origin/attach': deny(BRAIN_WRITE),
  'POST /api/brain/origin/update': deny(BRAIN_WRITE),
  'POST /api/brain/origin/detach': deny(BRAIN_WRITE),
  'POST /api/brain/scrub/ignore': deny(BRAIN_WRITE),

  // Linked repos
  'GET /api/linked-repos': allow(READ),
  'POST /api/linked-repos/link': deny(OTHER_PROJECTS),
  'POST /api/linked-repos/clone': deny(OTHER_PROJECTS),
  'POST /api/linked-repos/unlink': deny(OTHER_PROJECTS),

  // Graph, council, config
  'GET /api/graph': allow(READ),
  'GET /api/graph/content': allow('read of a file in this project: JSON, or (raw=1) a PDF/image/audio/video from a fixed type table, images sandboxed', 'media'),
  'GET /api/council': allow(READ),
  'GET /api/council/:debateId': allow(READ),
  'GET /api/council/:debateId/:personaSlug/research/:researchSlug': allow(READ),
  'GET /api/config': allow(READ),
  'PATCH /api/config': deny(SETTINGS),

  // Launcher
  'GET /api/launcher/discover': deny(OTHER_PROJECTS),
  'GET /api/launcher/detect': deny(OTHER_PROJECTS),
  'GET /api/launcher/defaults': deny(LAUNCHER),
  'GET /api/launcher/catalog': deny(LAUNCHER),
  'GET /api/launcher/global-agents': deny(LAUNCHER),
  'POST /api/launcher/global-agents': deny(LAUNCHER),
  'POST /api/launcher/register': deny(OTHER_PROJECTS),
  'POST /api/launcher/scaffold': deny(OTHER_PROJECTS),
  'GET /api/launcher/agent-settings': agnostic('read: the Agents page display preferences; side-effect free'),
  'POST /api/launcher/agent-settings': deny(LAUNCHER),
  'GET /api/launcher/ui-settings': agnostic('read: the dashboard\'s display preferences; side-effect free'),
  'POST /api/launcher/ui-settings': deny(LAUNCHER),
  'GET /api/launcher/status': deny(OTHER_PROJECTS),
  'GET /api/launcher/logo': deny(OTHER_PROJECTS),
  'POST /api/launcher/logo': deny(LAUNCHER),
  'POST /api/launcher/logo/remove': deny(LAUNCHER),
  'POST /api/launcher/touch': deny(OTHER_PROJECTS),
  'POST /api/launcher/unregister': deny(OTHER_PROJECTS),
  'POST /api/launcher/update': deny(INSTALL),
  'POST /api/launcher/upgrade': deny(INSTALL),
  'GET /api/launcher/upgrade/status': deny(INSTALL),
  'GET /api/launcher/self-update': deny(INSTALL),
  'POST /api/launcher/self-update': deny(INSTALL),
  'GET /api/launcher/update-channel': deny(INSTALL),
  'GET /api/launcher/beta-features': agnostic('the Mac\'s Beta switch as one boolean: the phone draws the same beta-only surfaces as the Mac; side-effect free'),
  'POST /api/launcher/update-channel': deny(INSTALL),
  'POST /api/launcher/app-update-check': deny(INSTALL),
  'POST /api/launcher/relaunch': deny(LAUNCHER),
  'GET /api/launcher/federation-graph': deny(OTHER_PROJECTS),
  'POST /api/launcher/connection': deny(OTHER_PROJECTS),
  'POST /api/launcher/connection/remove': deny(OTHER_PROJECTS),
  'POST /api/launcher/sync': deny(OTHER_PROJECTS),
  'POST /api/launcher/sync/remove': deny(OTHER_PROJECTS),
  'GET /api/launcher/github/repos': deny(OTHER_PROJECTS),
  'POST /api/launcher/clone': deny(OTHER_PROJECTS),
  'GET /api/launcher/clone/status': deny(OTHER_PROJECTS),
  'POST /api/launcher/clone/cancel': deny(OTHER_PROJECTS),

  // The Assistant and window control
  'GET /api/assistant/status': deny(ASSISTANT),
  'GET /api/assistant/rollup': deny(ASSISTANT),
  'GET /api/assistant/glance': deny(ASSISTANT),
  'POST /api/assistant/answer': deny(ASSISTANT),
  'POST /api/assistant/delegations/dismiss': deny(ASSISTANT),
  'GET /api/assistant/inbox': deny(ASSISTANT),
  'POST /api/assistant/inbox/dismiss': deny(ASSISTANT),
  'POST /api/assistant/inbox/seen': deny(ASSISTANT),
  'POST /api/assistant/inbox/mute': deny(ASSISTANT),
  'POST /api/assistant/presence': deny(ASSISTANT),
  'POST /api/assistant/create': deny(ASSISTANT),
  'GET /api/assistant/profile': deny(ASSISTANT),
  'POST /api/assistant/profile': deny(ASSISTANT),
  'GET /api/assistant/avatar': deny(ASSISTANT),
  'POST /api/assistant/avatar': deny(ASSISTANT),
  'DELETE /api/assistant/avatar': deny(ASSISTANT),
  'GET /api/assistant/proposals': deny(ASSISTANT),
  'POST /api/assistant/proposals/:id': deny(ASSISTANT),
  'POST /api/assistant/windows': deny(ASSISTANT),
  'POST /api/assistant/windows/release': deny(ASSISTANT),
  'GET /api/assistant/windows': deny(ASSISTANT),
  'POST /api/assistant/open': deny(ASSISTANT),
  'POST /api/assistant/commands/:id/bind': deny(ASSISTANT),
  'POST /api/assistant/commands/:id/claim': deny(ASSISTANT),
  'POST /api/assistant/commands/:id/result': deny(ASSISTANT),
  'GET /api/assistant/projects': deny(ASSISTANT),
  'GET /api/assistant/sessions': deny(ASSISTANT),
  'GET /api/assistant/watch': deny(ASSISTANT),
  'GET /api/assistant/recall': deny(ASSISTANT),
  'GET /api/assistant/index': deny(ASSISTANT),
  'GET /api/assistant/read': deny(ASSISTANT),
  'POST /api/assistant/broadcast': deny(ASSISTANT),
  'POST /api/assistant/ui/:verb': deny(ASSISTANT),
  'POST /api/assistant/look': deny(ASSISTANT),
  'POST /api/assistant/apps': deny(ASSISTANT),
  'POST /api/assistant/app-open': deny(ASSISTANT),
  'POST /api/assistant/app-do': deny(ASSISTANT),
  'POST /api/assistant/app-shot': deny(ASSISTANT),
  'POST /api/window/:verb': deny(WINDOW),
  'GET /api/window/hello': deny(WINDOW),
  'GET /api/agent/earlier-copy': deny(WINDOW),
  'POST /api/agent/earlier-copy/close': deny(WINDOW),
  'POST /api/super/v/:verb': deny(SUPER),
  'GET /api/super/state': deny(SUPER),
  'POST /api/super/enable': deny(SUPER),
  'POST /api/super/disable': deny(SUPER),
  'POST /api/super/layout': deny(SUPER),
  'POST /api/super/activity': deny(SUPER),
  'POST /api/super/recap': deny(SUPER),
  'POST /api/super/fresh': deny(SUPER),
  'POST /api/super/end': deny(SUPER),
  'POST /api/super/seen': deny(SUPER),
  'POST /api/super/owed/drop': deny(SUPER),
  'POST /api/super/pad': deny(SUPER),
  'GET /api/super/first-read': deny(SUPER),
  'POST /api/super/first-read': deny(SUPER),
  'POST /api/super/pad/add': deny(SUPER),
  'POST /api/super/pad/remove': deny(SUPER),
  // Later (bekleyen-sonra C4): the Mac's own Today only; never the phone list (out of scope).
  'POST /api/super/later': deny(SUPER),
  // The Super panel's browser is the Mac's (super-sag-panel D12, G1).
  'POST /api/super/browser': deny(SUPER),
  'POST /api/panel/v/:verb': deny(WINDOW),
  'GET /api/chat-panel/state': allow(`${CHAT}: one chat's panel (what its agent presented); side-effect free`),
  'POST /api/chat-panel/browser': deny('laptop-only: a chat\'s browser is driven from the Mac (the phone watches it)'),
  'GET /api/browser-import/sources': deny('laptop-only: the owner\'s Chrome logins are brought in from the Mac app with its owner key (plan chrome-cookie-aktar G1)'),
  'GET /api/browser-import/state': deny('laptop-only: the owner\'s Chrome logins are brought in from the Mac app with its owner key (plan chrome-cookie-aktar G1)'),
  'POST /api/browser-import/sites': deny('laptop-only: the owner\'s Chrome logins are brought in from the Mac app with its owner key (plan chrome-cookie-aktar G1)'),
  'POST /api/browser-import/import': deny('laptop-only: the owner\'s Chrome logins are brought in from the Mac app with its owner key (plan chrome-cookie-aktar G1)'),
  'POST /api/browser-import/remove': deny('laptop-only: the owner\'s Chrome logins are brought in from the Mac app with its owner key (plan chrome-cookie-aktar G1)'),
  // The Super never reads past days through it: it has `super state`.
  'GET /api/super/agenda-day': deny(SUPER),
  'GET /api/super/agenda-days': deny(SUPER),
  'POST /api/super/open': deny(SUPER),
  'POST /api/super/member': deny(SUPER),
  // The Global team's home is prepared from the Mac's side menu only (plan ekip-penceresi-v2 C5 G4).
  'POST /api/global-team/open': deny(SUPER),
  // The bar's in-place answer can write a grant and the owner's words into a member's Super, so it
  // takes the shell's owner key, which the phone never holds; the phone answers through its own
  // phone-questions route (question and permission only, never a grant).
  'POST /api/super/owner-answer': deny('laptop-only: answers an owner item from this Mac\'s bar and may write a grant; it needs the desktop shell\'s owner key, and the phone answers through its own questions route'),

  // The chat's mascot
  'GET /api/sleepy/video': agnostic('read: the mascot clip (mp4 from a fixed set); side-effect free', 'media'),
  'GET /api/sleepy/anim': agnostic('read: the mascot animation (webp from a fixed set); side-effect free', 'media'),

  // Agent surface (chat)
  'GET /api/agent/capabilities': agnostic(`${CHAT}: what this host offers; side-effect free`),
  'GET /api/agent/model-config': agnostic(`${CHAT}: models and efforts; side-effect free`),
  'GET /api/agent/model-catalog': agnostic(`${CHAT}: each tool's models per signed-in account (Settings > Models); read from a catalog file, side-effect free`),
  'GET /api/agent/tools': agnostic(`${CHAT}: which tools a chat can run on, their readiness and models; asks codex --version once per installed file; side-effect free`),
  'GET /api/agent-runtime/tools': agnostic(`${CHAT}: every registered tool as data: label, readiness, capability states, accounts by id and label, models with live capacity marks; no emails, no tokens; side-effect free`),
  // OpenRouter models (plan openrouter-modeller C3): connecting one is a Settings change on the Mac;
  // the phone's picker reads the connected ones from /api/agent-runtime/tools.
  'GET /api/openrouter/models': deny(SETTINGS),
  'GET /api/openrouter/connected': deny(SETTINGS),
  'POST /api/openrouter/connected': deny(SETTINGS),
  'DELETE /api/openrouter/connected': deny(SETTINGS),
  'GET /api/agent/usage-limits': agnostic(`${CHAT}: the cached usage reading; side-effect free`),
  'GET /api/agent/stats': deny(OTHER_PROJECTS),
  'POST /api/agent/stats/price': deny(SETTINGS),
  'GET /api/agent/accounts': agnostic(`${CHAT}: the account list (no credentials); side-effect free`),
  'POST /api/agent/accounts/adopt': deny(SIGN_IN),
  'POST /api/agent/accounts/login': deny(SIGN_IN),
  'POST /api/agent/accounts/relogin': deny(SIGN_IN),
  'POST /api/agent/accounts/preferred': agnostic(`${CHAT}: which signed-in account new chats use`),
  'POST /api/agent/accounts/reorder': agnostic(`${CHAT}: the order accounts are tried in`),
  'POST /api/agent/accounts/refresh': agnostic(`${CHAT}: re-reads the accounts' usage`),
  'POST /api/agent/accounts/remove': deny(SIGN_IN),
  'POST /api/agent/accounts/auto-switch': agnostic(`${CHAT}: switch accounts at a limit`),
  'POST /api/agent/accounts/switch-policy': agnostic(`${CHAT}: how accounts are switched`),
  'POST /api/agent/accounts/owner-only': agnostic(`${CHAT}: which accounts unattended agent work may use`),
  'POST /api/agent/accounts/agent-threshold': agnostic(`${CHAT}: how full an account may be before unattended agent work waits`),
  'GET /api/agent/accounts/rules': agnostic(`${CHAT}: each tool's account limit rules (no credentials); side-effect free`),
  'POST /api/agent/accounts/rules': agnostic(`${CHAT}: one tool's account limit rules`),
  // Per-tool accounts (Track T W2): each row is its Claude twin's class.
  'GET /api/agent/accounts/codex': agnostic(`${CHAT}: the Codex account list and cached windows (no credentials); side-effect free`),
  'POST /api/agent/accounts/codex/login': deny(SIGN_IN),
  'POST /api/agent/accounts/codex/adopt': deny(SIGN_IN),
  'POST /api/agent/accounts/codex/remove': deny(SIGN_IN),
  'POST /api/agent/accounts/codex/reorder': agnostic(`${CHAT}: the order Codex accounts are tried in`),
  'POST /api/agent/accounts/codex/refresh': agnostic(`${CHAT}: re-reads the Codex accounts' usage`),
  'GET /api/agent/accounts/antigravity': agnostic(`${CHAT}: the Antigravity account list and cached windows (no credentials); side-effect free`),
  'POST /api/agent/accounts/antigravity/login': deny(SIGN_IN),
  'POST /api/agent/accounts/antigravity/remove': deny(SIGN_IN),
  'POST /api/agent/accounts/antigravity/reorder': agnostic(`${CHAT}: the order Antigravity accounts are tried in`),
  'POST /api/agent/accounts/antigravity/refresh': agnostic(`${CHAT}: re-reads the Antigravity accounts' usage`),
  'POST /api/agent/tool-handoff': deny('laptop-only: sends a conversation\'s text to another vendor, after a confirm on this Mac'),
  // MCP management (task mcp-management): Settings' matrix, probes, sign-ins and store edits are
  // the owner window's alone (they spawn `claude` and save commands that run on every spawn).
  'GET /api/agent/mcp/overview': deny(SETTINGS),
  'GET /api/agent/mcp/codex': deny(SETTINGS),
  'GET /api/agent/mcp/antigravity': deny(SETTINGS),
  'POST /api/agent/mcp/check': deny(SETTINGS),
  'POST /api/agent/mcp/codex/connect': deny(SIGN_IN),
  'POST /api/agent/mcp/connect': deny(SIGN_IN),
  'GET /api/agent/mcp/connect/:ticket': deny(SIGN_IN),
  'DELETE /api/agent/mcp/connect/:ticket': deny(SIGN_IN),
  'POST /api/agent/mcp/server': deny(SETTINGS),
  'POST /api/agent/mcp/server/remove': deny(SETTINGS),
  'POST /api/agent/mcp/server/move': deny(SETTINGS),
  'POST /api/agent/mcp/import': deny(SETTINGS),
  // Owner window only since task mcp-management (requireOwnerWindow), so never the phone's.
  'GET /api/agent/mcp/project': deny(SETTINGS),
  'POST /api/agent/mcp/project/adopt': deny(SETTINGS),
  'POST /api/agent/mcp/project/remove': deny(SETTINGS),
  'GET /api/agent/session-model': allow(`${CHAT}: one chat's model; side-effect free`),
  'GET /api/agent/session-stats': allow(`${CHAT}: one chat's token stats; side-effect free`),
  'GET /api/agent/chat-history': allow(`${CHAT}: one chat's transcript; side-effect free`),
  'GET /api/agent/chat-of': allow(`${CHAT}: which chat of this project a conversation id belongs to (ids only); side-effect free`),
  'GET /api/agent/live-chats': allow(`${CHAT}: this project's running chats (names, never paths); side-effect free`),
  'GET /api/agent/super-questions': allow(`${CHAT}: a handed-over project's open Super Agent questions, each with its card (the child's question as it asks it); side-effect free`),
  'POST /api/agent/super-answer': allow(`${CHAT}: the owner answers a child's question the Super Agent escalated; the Mac window answers it through the child's own session`),
  'POST /api/agent/super-permission': allow(`${CHAT}: the owner allows or denies a Super child's permission request that waits for him; the Mac window answers it through the child's own session`),
  'GET /api/agent/super-read': allow(`${CHAT}: what the owner has read in the Super Agent's chat; side-effect free`),
  'POST /api/agent/super-read': allow(`${CHAT}: marks messages of the Super Agent's chat read, add-only (an empty body starts a project's record)`),
  'GET /api/agent/super-stage': allow(`${STAGE}; side-effect free`),
  'POST /api/agent/super-stage/layout': allow(`${STAGE}: an allowlist of arranging keys (no close, group or Others)`),
  'POST /api/agent/super-stage/seen': allow(`${STAGE}: the agenda's seen marks`),
  'POST /api/agent/super-wake': allow(`${CHAT}: starts a handed-over project's Super Agent that runs no process, the way a Telegram message does (the window's own gate; never a hand-over)`),
  'POST /api/agent/super-stage/pad': allow(`${STAGE}: the owner's status on one agenda line ({ id, status }), marked for his next message`),
  'POST /api/agent/super-stage/later': allow(`${STAGE}: Later on one Waiting row of main's agenda ({ key, until } or { key, clear }), the Mac's own setLater checks`),
  'GET /api/agent/slash-commands': allow(`${CHAT}: the slash command list; side-effect free`),
  'GET /api/agent/chat-sessions': allow(`${CHAT}: this project's past chats; side-effect free`),
  'GET /api/agent/bg-output': allow(`${CHAT}: a background shell's output; side-effect free`),
  'GET /api/agent/file': allow(`${CHAT}: a file inside this project: JSON, or (raw=1) media from a fixed type table, an SVG sandboxed. Outside the project the phone reads MEDIA only (raster image, audio, video), decided on the real path: under this project's own linked repos and their worktrees without asking, anywhere else after a one-tap phone grant; a file inside a project not exposed at start is refused. Desktop grants never count here`, 'media'),
  'GET /api/agent/board-assets': allow(`${CHAT}: a board's images inside this project; side-effect free`),
  'POST /api/agent/reveal': deny(DESKTOP),
  'POST /api/agent/grant': deny(DESKTOP),
  // The phone's own one-tap consent for ONE outside media file (task hands-free-phone-shows-every-
  // picture…): held in memory for that device only, never written to the desktop's grant file,
  // and refused for a file inside a project not exposed at start.
  'POST /api/agent/phone-grant': allow(`${CHAT}: the phone allows one media file outside the project for this device only (in memory, ends with its session); other projects refused`),
  'GET /api/agent/loopback-grants': deny(DESKTOP),
  'POST /api/agent/loopback-grant': deny(DESKTOP),
  'POST /api/agent/web-session': deny(DESKTOP),
  'GET /api/agent/goal-live': allow(`${CHAT}: a Develop run's live map; side-effect free`),
  'GET /api/agent/teammates': allow(`${CHAT}: the chat's sub-agents; side-effect free`),
  'GET /api/agent/teammate-history': allow(`${CHAT}: one sub-agent's transcript; side-effect free`),
  'GET /api/agent/council-live': allow(`${CHAT}: a council's live state; side-effect free`),
  'GET /api/agent/task-progress': allow(`${CHAT}: the shelf's task progress; side-effect free`),
  'GET /api/agent/session-facts': allow(`${CHAT}: the shelf's branch and checkout; side-effect free`),
  'POST /api/agent/open-terminal': deny(DESKTOP),
  'POST /api/agent/open-full-disk-access': deny(DESKTOP),
  'POST /api/agent/install': deny(INSTALL),
  'GET /api/agent/install/status': deny(INSTALL),
  'GET /api/onboarding/readiness': deny(ONBOARDING),
  'POST /api/onboarding/fix': deny(ONBOARDING),
  'POST /api/onboarding/fix/cancel': deny(ONBOARDING),
  'POST /api/onboarding/agents': deny(ONBOARDING),
  'GET /api/onboarding/github-probe': deny(ONBOARDING),
  'POST /api/agent/prompt': filtered(`${CHAT}: hands an opening prompt to a new chat (the body's vault is checked with isMacExposed)`),
  // A photo or any file from the phone (task hands-free-phone-shows-every-picture…, any type since
  // 2026-10-27): an image is decided by its bytes and named by the server; another file keeps its
  // sanitized basename behind a server prefix, stored as bytes (a zip is never extracted). Placed
  // in the project's gitignored tmp, capped per device in the handler (photo 10 MB, file 25 MB,
  // 2 in flight, 30 a minute, 500 MB of phone files per project).
  'POST /api/agent/drop': allow(`${CHAT}: a photo or file from the phone (stored as bytes, never extracted, in this project's gitignored tmp under a server-chosen prefix; phone caps: photo 10 MB, file 25 MB, 2 in flight, 30/min per device)`),
  'POST /api/agent/drop-path': deny('the desktop composer\'s "Attach files…": it reads a file by its path on the Mac, which a phone must never name'),
  'POST /api/agent/pick-paths': deny('the composer\'s file picker opens a dialog on the Mac; the phone has its own sheet'),
  'GET /api/notifications': deny(DESKTOP),
  'POST /api/notify': deny(DESKTOP),
  // "Back at the Mac": only the app page on this Mac counts (server/mac-owner.ts); the phone link's
  // copy of the page must never end the automatic Telegram part.
  'POST /api/mac-owner/input': deny('laptop-only: the owner wrote on this Mac (ends the automatic Telegram part); the phone link never counts'),
  // A secret card filled on the phone (plan G2, H9, I5): only for an OPEN server record of a chat
  // of an exposed project, matched by {sessionId, cardRef}; the handler writes only that record's
  // file and the keys it declared, under that chat's project. Without a matching record: 403/409.
  'POST /api/agent/secret': filtered(`${CHAT}: a pending secret card's value, written only to the file and keys the card declared (record matched by session + cardRef; the record's project must be exposed)`),
  // The chat's run/secret card records (plan I1, J4): the record's project must be exposed, else 404.
  'GET /api/agent/cards': filtered(`${CHAT}: a chat's run and secret card records (what the agent wrote, never a path); side-effect free`),
  // The owner's card actions where he is (sahip-karti-yerinde K4, Gate G1): each needs the shell's
  // owner key on this Mac (`fromOwnerPage`), which the phone link never holds; the phone keeps its
  // own run route (device session) and the secret route above.
  'POST /api/agent/card-ticket': deny('laptop-only: a run card\'s single-use ticket needs the owner key of the app on this Mac'),
  'POST /api/agent/cards/checklist-submit': deny('laptop-only: a checklist submit is relayed by the vault window on this Mac with the owner key'),
  'POST /api/agent/cards/not-needed': deny('laptop-only: closing a child\'s card needs the owner key of the app on this Mac'),
  'GET /api/agent/cards/state': deny('laptop-only: a card\'s folder and held results are read with the owner key of the app on this Mac'),
  // Telegram bindings (W2, plan A1, AA1, AB): never from a phone; the Rust-called id routes act on
  // the vault their id was minted in, never the request's.
  'GET /api/telegram': deny(SECRET),
  'POST /api/telegram/:target/bind': deny(SECRET),
  'DELETE /api/telegram/:target': deny(SECRET),
  'GET /api/telegram-pairing/:id': deny(SECRET, 'cross:deny'),
  'POST /api/telegram-pairing/:id/confirm': deny(SECRET, 'cross:deny'),
  'GET /api/telegram-manager/status': deny(SECRET, 'cross:deny'),
  'POST /api/telegram-manager/bind': deny(SECRET, 'cross:deny'),
  'DELETE /api/telegram-manager': deny(SECRET, 'cross:deny'),
  'GET /api/telegram/:target/forward': deny(SECRET),
  'POST /api/telegram/:target/forward/request': deny(SECRET),
  'POST /api/telegram/:target/forward': deny(SECRET),
  'POST /api/telegram/:target/creation/request': deny(SECRET),
  'POST /api/telegram/:target/readopt/request': deny(SECRET),
  'GET /api/telegram/:target/readopt': deny(SECRET),
  'GET /api/telegram-forward/:id/preview': deny(SECRET, 'cross:deny'),
  'POST /api/telegram-forward/:id/confirm': deny(SECRET, 'cross:deny'),
  'POST /api/telegram-creation/:id/start': deny(SECRET, 'cross:deny'),
  'GET /api/telegram-readopt/:id/preview': deny(SECRET, 'cross:deny'),
  'GET /api/telegram-group/:id': deny(SECRET, 'cross:deny'),
  'POST /api/telegram-group/:id/confirm': deny(SECRET, 'cross:deny'),
  'DELETE /api/telegram/:target/groups/:chatId': deny(SECRET),
  'GET /api/access': deny(SECRET),
  'GET /api/access/mcp-tools': deny(SECRET),
  'GET /api/access/cards': deny(SECRET),
  'POST /api/access/cards/:id': deny(SECRET),
  'POST /api/access/change': deny(SECRET),
  // Slack (slack-uye-botlari): the configuration token, each agent's own app (add, mute,
  // remove) and the channels it is in. Setup and its reads stay on this Mac, like Telegram's.
  'GET /api/slack': deny(SECRET),
  'GET /api/slack/targets': deny(SECRET),
  'POST /api/slack/config': deny(SECRET),
  'POST /api/slack/add': deny(SECRET),
  'POST /api/slack/mute': deny(SECRET),
  'POST /api/slack/remove': deny(SECRET),
  'POST /api/slack/disconnect': deny(SECRET),
  'POST /api/slack/host/retry': deny(SECRET),
  'POST /api/telegram-readopt/:id/start': deny(SECRET, 'cross:deny'),
  // The ONE voice route the phone reaches (task the-hands-free-phone-sends-a-voice-message…): its
  // take, recorded on the phone, transcribed by the engine the owner chose on this Mac (local
  // whisper, or OpenRouter when the cloud was chosen, 2026-10-27). Capped per phone socket
  // in the handler (4 MB, 2 minutes by the WAV header, 1 in flight, 12 a minute); the vocabulary
  // that primes whisper is the request project's. Read-aloud, warm, focus and setup stay here.
  'POST /api/agent/voice/stt': allow(`${CHAT}: a voice message from the phone, transcribed by this Mac's chosen dictation engine (phone caps: 4 MB, 2 min, 1 in flight, 12/min)`),
  // The phone's live take (owner 2026-12-05, a voice message is never lost): appended while it
  // is recorded, kept on this Mac as a file, transcribed in parts. Every route checks the take
  // belongs to the request project; a ref is 128 random bits, never a path; a per-socket gate.
  'POST /api/agent/voice/chip-take': allow(`${CHAT}: keep a voice note attached to a message on this Mac before its words come, so a restart never loses it (a WAV, the phone's dictation cap)`),
  'POST /api/agent/voice/take': allow(`${CHAT}: open a live voice message on this Mac (kept as a file under ~/.dreamcontext/voice-notes)`),
  'PUT /api/agent/voice/take/:ref/chunk': allow(`${CHAT}: the next few seconds of a live voice message, appended at a byte offset (2 MB a piece, 3 hours a take)`),
  'GET /api/agent/voice/take/:ref': allow(`${CHAT}: what this Mac holds of a voice message and its transcript; side-effect free (a transcription a restart cut short is resumed by finish)`),
  'POST /api/agent/voice/take/:ref/finish': allow(`${CHAT}: close a voice message and transcribe it in parts with this Mac's chosen dictation engine`),
  'GET /api/agent/voice/take/:ref/audio': allow(`${CHAT}: play back a voice message the owner sent from this project (audio/wav, byte ranges); side-effect free`, 'media'),
  'DELETE /api/agent/voice/take/:ref': allow(`${CHAT}: throw away a voice message still being recorded (a sent one is kept)`),
  // The desktop app's own unfinished recordings: listed, claimed and closed on this Mac only.
  'GET /api/agent/voice/takes': deny(VOICE),
  'POST /api/agent/voice/takes/settle': deny(VOICE),
  'POST /api/agent/voice/take/:ref/claim': deny(VOICE),
  'POST /api/agent/voice/take/:ref/delivered': deny(VOICE),
  'POST /api/agent/voice/tts': deny(VOICE),
  // An agent's `dream-voice` answer as a voice message on the phone too (owner 2026-12-12, "Dinleyemiyorum"):
  // the audio goes back to the requester, never to this Mac's speaker; made once per text and
  // stored, spent through this Mac's own `ttsGate`.
  'POST /api/agent/voice/summary': agnostic(`${CHAT}: an agent's spoken answer (a dream-voice block), made once by this Mac's read-aloud model and stored; \`make: false\` only reads what is stored`),
  'GET /api/agent/voice/summary/:id/audio': agnostic(`${CHAT}: play back a stored spoken answer (audio/wav, byte ranges, a 32-hex id); side-effect free`, 'media'),
  'POST /api/agent/voice/warm': deny(VOICE),
  // A chat's agent retranscribes its own take (`dreamcontext voice retry`): a CLI on this Mac,
  // never the phone. The handler refuses the phone socket too.
  'POST /api/agent/voice/retranscribe': deny(VOICE),
  'POST /api/agent/voice/log': deny(VOICE),
  'POST /api/agent/voice/focus': deny(VOICE),
  'GET /api/agent/voice/status': deny(VOICE),
  'GET /api/agent/voice/dictation': deny(VOICE),
  'POST /api/agent/voice/dictation': deny(INSTALL),
  'PUT /api/agent/voice/config': deny(VOICE),
  'POST /api/agent/download': deny(DESKTOP),
  'GET /api/agent/sessions': allow(`${CHAT}: the phone's own tab roster, or (\`?of=desktop\`) the Mac window's chat tabs narrowed to title, id, pane, kind and bypass for seeding; side-effect free`),
  'PUT /api/agent/sessions': allow(`${CHAT}: the phone's own tab roster`),
  'PUT /api/agent/sessions/window-order': deny(DESKTOP),
  'GET /api/agent/context-handoff-default': deny(SETTINGS),
  'GET /api/vaults': filtered('read: only the chosen projects, by name (never a path, never another project); side-effect free'),

  // Peers and federation (this project's own connections)
  'GET /api/connections': filtered('read: the request project\'s own connections (peer names); side-effect free'),
  'POST /api/connections': deny(OTHER_PROJECTS),
  'DELETE /api/connections/:vault': deny(OTHER_PROJECTS),
  'GET /api/peer/peers': filtered('read: the request project\'s own connected peers (names); side-effect free'),
  'GET /api/peer/logo': filtered('read: a logo of one of the request project\'s own connected peers, always sandboxed; side-effect free', 'sandboxed'),
  'GET /api/peer/mail': allow(READ),
  'POST /api/peer/send': deny(OTHER_PROJECTS),
  'POST /api/peer/mail/:id/status': allow(PROJECT_WRITE),
  'GET /api/federation/inbox': filtered('read: the request project\'s own federation inbox; side-effect free'),
  'POST /api/federation/sync': deny(OTHER_PROJECTS),

  // Preferences
  'GET /api/brain-settings': allow(READ),
  'PUT /api/brain-settings': allow(PROJECT_WRITE),
  'GET /api/roadmap-prefs': allow(READ),
  'PUT /api/roadmap-prefs': allow(PROJECT_WRITE),
  'GET /api/lab-prefs': allow(READ),
  'PUT /api/lab-prefs': allow(PROJECT_WRITE),
  'GET /api/whiteboard-prefs': allow(READ),
  'PUT /api/whiteboard-prefs': allow(PROJECT_WRITE),
  'GET /api/team-draft': allow(READ),
  'PUT /api/team-draft': allow(PROJECT_WRITE),
  'GET /api/board-chats': allow(READ),
  'PUT /api/board-chats/:id': allow(PROJECT_WRITE),
  'DELETE /api/board-chats/:id': allow(PROJECT_WRITE),

  // Roadmap
  'GET /api/roadmap': allow(READ),
  'GET /api/roadmap/priority': allow(READ),
  'POST /api/roadmap/scoring/start': allow(PROJECT_WRITE),
  'POST /api/roadmap/scoring/stop': allow(PROJECT_WRITE),
  'GET /api/objectives': allow(READ),
  'POST /api/objectives': allow(PROJECT_WRITE),
  'PATCH /api/objectives/:slug': allow(PROJECT_WRITE),
  'DELETE /api/objectives/:slug': allow(PROJECT_WRITE),
  'POST /api/objectives/:slug/dependencies': allow(PROJECT_WRITE),
  'DELETE /api/objectives/:slug/dependencies/:to': allow(PROJECT_WRITE),
  'POST /api/objectives/:slug/suggestion/accept': allow(PROJECT_WRITE),
  'POST /api/objectives/:slug/suggestion/dismiss': allow(PROJECT_WRITE),

  // Lab
  'GET /api/lab': allow(READ),
  'POST /api/lab/sync': allow('refreshes this project\'s insights from their sources with the stored credentials (never returned)'),
  'POST /api/lab/sync-jobs': allow('starts this project\'s insight sync job'),
  'GET /api/lab/sync-jobs/current': allow(READ),
  'GET /api/lab/credentials': deny(SECRET),
  'POST /api/lab/credentials': deny(SECRET),
  'GET /api/lab/boards': allow(READ),
  'POST /api/lab/boards': allow(PROJECT_WRITE),
  'GET /api/lab/boards/:slug': allow(READ),
  'PUT /api/lab/boards/:slug': allow(PROJECT_WRITE),
  'DELETE /api/lab/boards/:slug': allow(PROJECT_WRITE),
  'GET /api/lab/caches': allow(READ),
  'GET /api/lab/explorer/:slug': allow(READ),
  'GET /api/lab/blocks': allow(READ),
  'GET /api/lab/blocks/:slug': allow(READ),
  'PUT /api/lab/blocks/:slug': allow(PROJECT_WRITE),
  'GET /api/lab/:slug': allow(READ),
  'PATCH /api/lab/:slug/tweaks': allow(PROJECT_WRITE),
  'PATCH /api/lab/:slug/binding': allow(PROJECT_WRITE),

  // Agents
  'GET /api/agents': allow(READ),
  'POST /api/agents': allow(PROJECT_WRITE),
  // Agent sync (B1): reading the state and the inbox is free; confirming publishes this machine's
  // private agents to the team, so it is decided at the machine itself.
  'GET /api/agents/sync': allow(READ),
  'POST /api/agents/sync/confirm': deny('publishes this machine\'s private agents to the team: confirmed at the machine'),
  'GET /api/agents/inbox': allow(READ),
  'POST /api/agents/inbox/:id': allow('the owner answers a row waiting on this machine (start, ignore, adopt), as on the laptop'),
  'POST /api/agents/:slug/bring-here': deny('moves where an agent runs: decided at the machine that will run it'),
  'GET /api/agents/:slug': allow(READ),
  'POST /api/agents/:slug/update': allow(PROJECT_WRITE),
  'POST /api/agents/:slug/enabled': allow('the owner turns this project\'s member on or off (the Ekip list switch), as on the laptop; it never re-approves'),
  'POST /api/agents/:slug/delete': allow(PROJECT_WRITE),
  'POST /api/agents/:slug/approve': allow('the owner approves this project\'s agent, as on the laptop'),
  'POST /api/agents/:slug/board-scope': allow('the owner answers whether an old board agent stays limited to its board, as on the laptop; a session cannot call it'),
  'POST /api/agents/:slug/place': allow(PROJECT_WRITE),
  'POST /api/agents/:slug/summary': allow(PROJECT_WRITE),
  'GET /api/agents/:slug/stage': allow('read: an agent\'s stage (its live work, reports, files, routines); side-effect free'),
  'GET /api/agents/:slug/scorecard': filtered('read: one member\'s scorecard, narrowed to the chosen projects on a phone; side-effect free'),
  'POST /api/agents/:slug/scorecard/rate': allow('he rates a run, or takes a lesson out of the prompt, from the phone as on the laptop'),
  'POST /api/agents/:slug/scorecard/lessons/:id/undo': allow('he rates a run, or takes a lesson out of the prompt, from the phone as on the laptop'),
  'POST /api/agents/:slug/scorecard/criteria': deny(SCORECARD_SETUP),
  'POST /api/agents/:slug/scorecard/goal': deny(SCORECARD_SETUP),
  'POST /api/agents/:slug/scorecard/watch': deny(SCORECARD_SETUP),
  'POST /api/agents/:slug/scorecard/lessons/:id/use': deny(SCORECARD_SETUP),
  'POST /api/agents/:slug/scorecard/verdict': deny(SCORECARD_SETUP),
  'POST /api/agents/:slug/scorecard/fresh': deny(SCORECARD_SETUP),
  'POST /api/agents/:slug/scorecard/move': deny(SCORECARD_SETUP),
  'POST /api/agents/:slug/scorecard/check': deny(SCORECARD_RETRY),
  'POST /api/agents/:slug/scorecard/draft': deny(SCORECARD_RETRY),
  'GET /api/agents/:slug/media': allow('read: names, kinds, times and origins of what one member made, only files the file route would serve to this caller; no file contents; side-effect free'),
  'GET /api/agents/:slug/history': allow('read: one page of an agent\'s runs and talks (the stage pane); side-effect free beyond pruning its own machine-local index of glances'),
  'GET /api/agents/:slug/amendments': allow('read: what the Super Agent changed in a member, with the text before and after; side-effect free'),
  'GET /api/agents/:slug/permissions': allow('read: a member\'s autonomy level and the "Always allowed" rules the owner gave it, secrets redacted; side-effect free'),
  // Removing a rule is owner proof (the shell's owner key, uye-bildirim G2): the phone never has it.
  'POST /api/agents/:slug/permissions/remove': deny('laptop-only: removing a member\'s always-allowed rule needs the desktop shell\'s owner key'),
  'POST /api/agents/:slug/amendments/:id/revert': allow('the owner takes a change back, as on the laptop; it only restores text this machine recorded'),
  'GET /api/agents/:slug/photo': allow('read: an agent photo (png/jpeg/gif/webp by magic bytes); side-effect free', 'media'),
  'GET /api/project-logo': allow('read: the request project\'s own logo, links refused, always sandboxed; side-effect free', 'sandboxed'),
  'POST /api/agents/:slug/photo': allow(PROJECT_WRITE),
  'POST /api/agents/:slug/photo/remove': allow(PROJECT_WRITE),

  // Automations
  'GET /api/automations': allow(READ),
  'POST /api/automations': allow(PROJECT_WRITE),
  'GET /api/automations/runs': allow(READ),
  'GET /api/automations/dispatcher': allow('read: whether the scheduler is installed; side-effect free'),
  'POST /api/automations/dispatcher/install': deny(INSTALL),
  'POST /api/automations/dispatcher/uninstall': deny(INSTALL),
  'GET /api/automations/questions': allow(READ),
  'POST /api/automations/questions/:id': allow(PROJECT_WRITE),
  'GET /api/automations/queue': allow(READ),
  'GET /api/automations/attention': allow(READ),
  'POST /api/automations/attention/ack': allow(PROJECT_WRITE),
  'GET /api/automations/threads': allow(READ),
  'GET /api/automations/threads/unread': allow(READ),
  'POST /api/automations/threads/read': allow(PROJECT_WRITE),
  'POST /api/automations/threads/say': allow(PROJECT_WRITE),
  // Threads (plan threads C4): one feed across projects. On a phone every handler answers C2's
  // phone view (exposed projects only; a reply or hand-off line from a project not on the phone is a
  // bodyless line) and refuses a ref or target outside them with isMacExposed (403 phone_unavailable).
  // Every POST also needs the signed-in phone on the tunnel's own origin (owner proof).
  'GET /api/threads': filtered('read: the Threads feed narrowed to the exposed projects (phone view); side-effect free'),
  'GET /api/threads/unread': filtered('read: the Threads unread count and channel counts over the exposed projects only; side-effect free'),
  'GET /api/threads/targets': filtered('read: the mention picker over the exposed projects, never a global agent on a phone; side-effect free'),
  'GET /api/threads/:ref': filtered('read: one post of an exposed project (the handler checks the ref\'s project with isMacExposed); side-effect free'),
  'POST /api/threads/read': filtered('marks one post (or a batch seen in the feed) of an exposed project read on this Mac (one ref checked with isMacExposed; a batch only reaches posts of the phone view)'),
  'POST /api/threads/say': filtered(`${CHAT}: the owner's reply and hand-offs under a post; the post's project and every target's are checked with isMacExposed, global agents refused`),
  'POST /api/threads/channels': agnostic('the owner opens, renames or archives a Threads channel (a machine-level list of names, no project data)'),
  'GET /api/automations/reply-job/:id': allow(READ),
  'GET /api/automations/:slug/thread': allow(READ),
  'POST /api/automations/:slug/thread/reply': allow(PROJECT_WRITE),
  'GET /api/automations/:slug/session': allow(READ),
  'GET /api/automations/:slug': allow(READ),
  'POST /api/automations/:slug/run': allow('runs this project\'s automation now, as on the laptop'),
  'POST /api/automations/:slug/approve': allow('the owner approves this project\'s automation, as on the laptop'),
  'POST /api/automations/:slug/reject': allow('the owner turns down this project\'s automation from its chat card, as on the laptop'),
  'GET /api/automations/:slug/card': allow(READ),
  'GET /api/learned/:id': allow(READ),
  'POST /api/learned/:id/undo': allow('the owner undoes a rule an agent learned from him, from its chat card, as on the laptop'),
  'POST /api/learned/:id/revert/:eid': allow('the owner puts back one change of a rule from its chat card, like Undo on the laptop'),
  'POST /api/learned/:id/keep': deny('laptop-only: a rule waiting for his word is kept on the Mac, where he reads the whole card'),
  'POST /api/learned/:id/edit': deny('laptop-only: a rule is rewritten on the Mac, where he reads the whole rule'),
  'GET /api/agents/:slug/rules': allow(READ),
  'POST /api/learned/:id/drop': deny('laptop-only: a rule waiting for his word is dropped on the Mac, where he reads the whole card'),
  'POST /api/automations/:slug/enable': allow(PROJECT_WRITE),
  'POST /api/automations/:slug/disable': allow(PROJECT_WRITE),
  'POST /api/automations/:slug/update': allow(PROJECT_WRITE),
  'POST /api/automations/:slug/delete': allow(PROJECT_WRITE),
  'GET /api/automations/:slug/photo': allow('read: an automation photo (png/jpeg/gif/webp by magic bytes); side-effect free', 'media'),
  'POST /api/automations/:slug/photo': allow(PROJECT_WRITE),
  'GET /api/automations/:slug/flow': allow(READ),

  // Theses and learning
  'GET /api/theses': allow(READ),
  'GET /api/theses/summary': allow(READ),
  'POST /api/theses': allow(PROJECT_WRITE),
  'POST /api/theses/:slug/predictions': allow(PROJECT_WRITE),
  'POST /api/theses/:slug/evidence': allow(PROJECT_WRITE),
  'POST /api/theses/:slug/status': allow(PROJECT_WRITE),
  'POST /api/theses/:slug/links': allow(PROJECT_WRITE),
  'DELETE /api/theses/:slug/links/:kind/:target': allow(PROJECT_WRITE),
  'POST /api/theses/:slug/changelog': allow(PROJECT_WRITE),
  'POST /api/theses/:slug/promote': allow(PROJECT_WRITE),
  'GET /api/theses/:slug': allow(READ),
  'PATCH /api/theses/:slug': allow(PROJECT_WRITE),
  'DELETE /api/theses/:slug': allow(PROJECT_WRITE),
  'POST /api/learning/enable': allow(PROJECT_WRITE),
  'POST /api/learning/disable': allow(PROJECT_WRITE),

  // Boards and whiteboards
  'GET /api/board': allow(READ),
  'GET /api/chat/html-kit': allow(`${CHAT}: the dream-html kit; side-effect free`),
  'PUT /api/board/shared': allow(PROJECT_WRITE),
  'PUT /api/board/local': allow(PROJECT_WRITE),
  'GET /api/design/state': allow(READ),
  'GET /api/design/rev': allow(READ),
  'GET /api/design/page/:slug/:card': allow(READ),
  'GET /api/design/cover/:slug/:card': allow(READ),
  'GET /api/design/specimen/:master': allow(READ),
  'GET /api/design/themes': allow(READ),
  'GET /api/design/changes/:flow': allow(READ),
  'POST /api/design/seen': allow(PROJECT_WRITE),
  'POST /api/design/system': allow(PROJECT_WRITE),
  'POST /api/design/flows': allow(PROJECT_WRITE),
  // Studio (plan studio-video decision 18): the phone browses, watches and comments; render,
  // layers, briefs and every generation step are the Mac's (S2, S3).
  'GET /api/studio/library': allow(READ),
  'GET /api/studio/assets/:slug': allow(`${READ}; the project path is dropped on the phone`),
  'GET /api/studio/assets/:slug/v/:n': allow('side-effect free read of a Studio version, a file inside this project: a raster image or a video (S1, sniffed, nosniff, never SVG)', 'media'),
  'GET /api/studio/assets/:slug/thumb/:n': allow('side-effect free read of a Studio poster, a file inside this project: a small JPEG (S1, nosniff)', 'media'),
  'GET /api/studio/assets/:slug/file': allow('side-effect free read of a Studio file, a file inside this project through S1: raster image, video or audio inside the asset\'s own folders (never SVG, nosniff)', 'media'),
  'GET /api/studio/assets/:slug/path': deny('laptop-only: a path on the Mac\'s disk, for Show in Finder'),
  'POST /api/studio/assets/:slug/render': deny(STUDIO_MAC),
  'POST /api/studio/assets/:slug/layers/:id': deny(STUDIO_MAC),
  'POST /api/studio/brief': deny(STUDIO_MAC),
  'POST /api/studio/assets/:slug/folders': allow(PROJECT_WRITE),
  'POST /api/studio/assets/:slug/current': allow(PROJECT_WRITE),
  'GET /api/whiteboards': allow(READ),
  'POST /api/whiteboards': allow(PROJECT_WRITE),
  'GET /api/whiteboards/default': allow(READ),
  'GET /api/whiteboards/pages': allow(READ),
  'GET /api/whiteboards/trash': allow(READ),
  'POST /api/whiteboards/trash/:id/restore': allow(PROJECT_WRITE),
  'POST /api/whiteboards/groups/rename': allow(PROJECT_WRITE),
  'GET /api/whiteboards/groups/order': allow(READ),
  'PUT /api/whiteboards/groups/order': allow(PROJECT_WRITE),
  'POST /api/whiteboards/groups/empty': allow(PROJECT_WRITE),
  'GET /api/whiteboards/:slug/rev': allow(READ),
  'GET /api/whiteboards/:slug/design': allow(READ),
  'GET /api/whiteboards/:slug/design-users': allow(READ),
  'GET /api/whiteboards/:slug/comments': allow(READ),
  'POST /api/whiteboards/:slug/comments': allow(PROJECT_WRITE),
  'POST /api/whiteboards/:slug/comments/:id': allow(PROJECT_WRITE),
  // The quick edit (plan tahta-hizli-duzenle D14): the signed-in phone already runs bypass chats
  // on this Mac, so starting one adds no capability; an app is refused by deniedForEveryone.
  'GET /api/whiteboards/quick-edit/status': allow(READ),
  'POST /api/whiteboards/:slug/quick-edit': allow(QUICK_EDIT),
  'GET /api/whiteboards/:slug/quick-edit/last': allow(READ),
  'GET /api/whiteboards/:slug/quick-edit/:job': allow(READ),
  'POST /api/whiteboards/:slug/quick-edit/:job/stop': allow(QUICK_EDIT),
  'POST /api/whiteboards/:slug/quick-edit/:edit/undo': allow(QUICK_EDIT),
  'GET /api/whiteboards/:slug/guest-changes': allow(READ),
  'POST /api/whiteboards/:slug/guest-undo': allow(PROJECT_WRITE),
  'POST /api/whiteboards/:slug/files/:id': allow(PROJECT_WRITE),
  'GET /api/whiteboards/:slug/files/:id': allow('read: a board file, always sent with the sandbox CSP; side-effect free', 'sandboxed'),
  'GET /api/whiteboards/:slug': allow(READ),
  'PUT /api/whiteboards/:slug': allow(PROJECT_WRITE),
  'PATCH /api/whiteboards/:slug': allow(PROJECT_WRITE),
  'DELETE /api/whiteboards/:slug': allow(PROJECT_WRITE),

  // Versions and releases
  'GET /api/version-check': allow('read: the cached update nudge; side-effect free'),
  'GET /api/taxonomy': allow(READ),
  'GET /api/changelog': allow(READ),
  'GET /api/releases': allow(READ),
  'GET /api/releases/names': allow(READ),
  'GET /api/releases/unreleased': allow(READ),
  'GET /api/releases/active': allow(READ),
  'PUT /api/releases/active': allow(PROJECT_WRITE),
  'GET /api/releases/:version': allow(READ),
  'POST /api/releases': allow(PROJECT_WRITE),
  'PATCH /api/releases/:version': allow(PROJECT_WRITE),
  'DELETE /api/releases/:version': allow(PROJECT_WRITE),
  // Light mode's Auto reads THIS Mac's memory and power source for its own windows; the
  // phone's light mode is the phone's business (its request is refused locally, Auto stays off).
  'GET /api/app/machine': deny('laptop-only: this Mac\'s memory and power source, for its own windows\' Light mode'),
  // The sleep-eval test set is copies of this brain's past sleep rounds and stays on this Mac
  // (task: uyku-ve-gorev-acma-olculur…, "yalnız yerel, yayımlanmaz"); its labelling deck is a
  // desktop Tasks-screen surface.
  'GET /api/sleep-eval/labels': deny('laptop-only: the sleep-eval test set is local copies of past sleep rounds'),
  'POST /api/sleep-eval/labels': deny('laptop-only: labels the local sleep-eval test set'),
  // dreamcontext Apps (src/server/routes/apps.ts): app windows are Mac windows. The phone sees
  // the apps of the projects exposed to it (no paths); everything that opens, stops, reads logs
  // or calls a backend stays on the laptop.
  'GET /api/apps': allow('the app list of the projects exposed to the phone only, without paths or logs (the phone shows "opens in the Mac app"); side-effect free'),
  'POST /api/apps/launch-window': deny(WINDOW, 'cross:deny'),
  'GET /api/apps/running': deny(WINDOW),
  'POST /api/apps/embed-check': deny(WINDOW),
  'POST /api/apps/:slug/say': deny(WINDOW),
  'POST /api/apps/:slug/data-share': deny(WINDOW),
  'POST /api/apps/:slug/sync-pause': deny(WINDOW),
  'DELETE /api/apps/:slug/sync-pause': deny(WINDOW),
  'GET /api/apps/:slug/chats': deny(WINDOW),
  'POST /api/apps/:slug/chats/close': deny(WINDOW),
  'POST /api/apps/:slug/chats/title': deny(WINDOW),
  'POST /api/apps/:slug/launch': deny(WINDOW),
  'POST /api/apps/:slug/stop': deny(WINDOW),
  'GET /api/apps/:slug/status': deny(WINDOW),
  'GET /api/apps/:slug/logs': deny(SECRET),
  'GET /api/apps/:slug/icon': allow('the raster icon of an App of a project exposed to the phone (404 otherwise), the same picture the Mac list draws; side-effect free', 'media'),
  'POST /api/apps/:slug/logo': deny(WINDOW),
  'POST /api/apps/:slug/logo/reset': deny(WINDOW),
  'POST /api/apps/:slug/snapshot': deny(DESKTOP),
  'POST /api/apps/:slug/call': deny(WINDOW),
  'POST /api/apps/:slug/mcp-request': deny(SECRET),
  'POST /api/apps/:slug/schedules/:id': deny(WINDOW),
  // Phone widgets (widget-ekleme-2 G0, G1): the phone adds, previews and removes an App widget of the
  // request project; consent and the install link (a key goes to a phone) need a KEPT phone (403 not_kept).
  // The Mac sheet's status and refresh stay at the Mac.
  'GET /api/apps/:slug/widget': deny(LIVE_LINK),
  'POST /api/apps/:slug/widget': allow('turns one App widget of this project off (the safe direction); the old {on:true} for a legacy App is a KEPT phone or the owner page only; the handler refuses a share socket'),
  'POST /api/apps/:slug/widget/install': allow('a one-time Home Screen page for one App widget of this project; only a KEPT phone (403 not_kept), the key only in that page'),
  'POST /api/apps/:slug/widget/refresh': deny(LIVE_LINK),
  'POST /api/apps/:slug/widget/preview': allow('one read of one App widget of this project for the Add sheet; nothing is kept for the phone'),
  'POST /api/apps/:slug/widget/consent': allow("adds one App widget of this project to the board with the owner's consent to its declaration; only a KEPT phone (403 not_kept)"),
  // The phone's Widgets board (widget-ekleme-2 C2, C6): every exposed project's widgets; the handler
  // narrows every read and write to the projects exposed to the phone (isMacExposed).
  'GET /api/widgets/board': filtered('the Widgets board: dreamcontext and App widgets of the exposed projects only, no key or key-bearing URL; side-effect free but for the one-time first-open seed of dreamcontext\'s two widgets'),
  'POST /api/widgets/board': filtered('reorders widgets on the board; every named widget must be on the phone\'s own board (403 otherwise)'),
  'POST /api/widgets/size': filtered('resizes one widget on the phone\'s own board to one of its allowed sizes'),
  'GET /api/widgets/gallery': filtered('the Add widget list: dreamcontext and App widgets of the exposed projects only; side-effect free, runs no App tool'),
  'POST /api/widgets/dc': filtered('adds or removes dreamcontext\'s own widget of a project the handler checks with isMacExposed'),
  'POST /api/widgets/dc/install': filtered('a one-time Home Screen page for dreamcontext\'s widgets of an exposed project, on the fixed host only; KEPT phone only (403 not_kept)'),
  'DELETE /api/apps/:slug': deny(WINDOW),
  'GET /api/apps/shared': deny(WINDOW),
  'POST /api/apps/shared/accept': deny(WINDOW),
  'POST /api/apps/install/preview': deny(SECRET),
  'POST /api/apps/install': deny(SECRET),
  'GET /api/apps/trash': deny(WINDOW),
  'POST /api/apps/trash/restore': deny(WINDOW),
  'POST /api/apps/:slug/publish/grant': deny(SECRET),
  'GET /api/apps/:slug/store': deny(WINDOW),
  'POST /api/apps/:slug/publish': deny(SECRET),
  'GET /api/apps/:slug/config': deny(SECRET),
  'POST /api/apps/:slug/config': deny(SECRET),
  'POST /api/apps/:slug/update/check': deny(WINDOW),
  'POST /api/apps/:slug/update/undo': deny(WINDOW),
  'POST /api/apps/:slug/update': deny(WINDOW),
  'POST /api/apps/:slug/auto-update': deny(WINDOW),
  'POST /api/apps/:slug/detach': deny(WINDOW),
  'POST /api/apps/:slug/uninstall': deny(SECRET),
  // An agent's app request (app-onay-karti G7): asked, read and decided on the Mac only.
  'POST /api/apps/requests': deny(SECRET),
  'GET /api/apps/requests/:id': deny(SECRET),
  'GET /api/apps/requests/:id/logo': deny(WINDOW),
  'GET /api/apps/requests/waiting': deny(WINDOW),
  'GET /api/apps/requests/card/:proposal': deny(WINDOW),
  'POST /api/apps/requests/card/:proposal/shown': deny(WINDOW),
  // app-ux-genel: the chat card's receipt, what waits, install progress, the job's grant check,
  // settings candidates, who has my app and one more person. All the Mac's.
  'POST /api/apps/requests/card/:proposal/receipt': deny(WINDOW),
  'GET /api/apps/shared/waiting': deny(WINDOW),
  'GET /api/apps/install/status': deny(WINDOW),
  'POST /api/apps/:slug/publish/grant/check': deny(SECRET),
  'GET /api/apps/:slug/config/suggest': deny(WINDOW),
  'GET /api/apps/:slug/share/people': deny(WINDOW),
  'POST /api/apps/:slug/share/invite': deny(WINDOW),
};

/** The row for a matched route (`method` as registered, `path` the registered pattern), or
 *  null when the route is unclassified (the caller refuses it). HEAD reads its GET row. */
export function routePolicyFor(method: string, path: string): RoutePolicy | null {
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  return ROUTE_POLICY[`${m} ${path}`] ?? null;
}

// ─── The phone listener's classifier ────────────────────────────────────────

/** How the phone listener's gate treats one request. */
export type MacRouteClass = 'public' | 'device' | 'unavailable';

/** The router's first match for a request (the same match its handler runs on), or null. */
export type RouteMatcher = (method: string, pathname: string) => { method: string; path: string } | null;

const PUBLIC_SET = new Set(MAC_PUBLIC_ROUTES);

/**
 * Classify one phone-listener request. `MAC_PUBLIC_ROUTES` are public; any non-API path is the
 * app shell (device: a session is required); an `/api` path is matched against the router and
 * allowed only when its row says so. No match, no row, a deny row, or a path the router cannot
 * decode is `unavailable`. HEAD reads its GET row.
 */
export function classifyMacRoute(method: string, pathname: string, match: RouteMatcher): MacRouteClass {
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  if (PUBLIC_SET.has(`${m} ${pathname}`)) return 'public';
  if (!pathname.includes('..') && /\.[a-z0-9]+$/i.test(pathname) && MAC_PUBLIC_PREFIXES.some((x) => `${m} ${pathname}`.startsWith(x))) return 'public';
  if (pathname !== '/api' && !pathname.startsWith('/api/')) return 'device';
  let hit: { method: string; path: string } | null;
  try { hit = match(m, pathname); } catch { return 'unavailable'; }
  if (!hit) return 'unavailable';
  return routePolicyFor(hit.method, hit.path)?.allow ? 'device' : 'unavailable';
}
