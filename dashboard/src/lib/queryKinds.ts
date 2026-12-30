/**
 * Which kinds of data each query reads (plan yeniden-indirme-kok C4), so the change hub refreshes
 * a query only when one of its kinds moved on the server, instead of every list every 15 s.
 *
 * Every query key prefix in `dashboard/src` has an entry (a test scans the source):
 *  - `endpoint` + `kinds`: refreshed by the hub. `kinds` must include every kind the server's
 *    `endpoint-kinds.ts` lists for that endpoint (tested).
 *  - `outside`: data no kind numbers (machine state, a remote service, a job the query follows
 *    on its own short interval, a detail view refreshed by hand). The hub never touches it.
 *  - `dispatch`: a poll that STARTS work rather than keeps a screen fresh (C4): it keeps its own
 *    background interval and is never tied to the hub.
 * The longest matching prefix wins; an `exact` entry matches only a key of its own length; a
 * `'*'` element matches any value. `vaultAt` names the key element holding the project NAME
 * when a window-level client (the phone's home, say) reads one project's data: the hub then
 * asks for that project's kinds too.
 * A key no entry matches is refreshed on ANY change of its scope (the safe default).
 */
import type { KindSet } from '../../../src/lib/live-data/kinds.js';

interface Base { key: readonly string[]; exact?: boolean; vaultAt?: number }
export type QueryKindEntry =
  | (Base & { endpoint: string; kinds: KindSet })
  | (Base & { outside: string; reason: string })
  | (Base & { dispatch: true; reason: string });

const on = (key: readonly string[], endpoint: string, kinds: KindSet, exact = false, vaultAt?: number): QueryKindEntry => ({ key, endpoint, kinds, ...(exact ? { exact } : {}), ...(vaultAt !== undefined ? { vaultAt } : {}) });
const KEYED_BY_REV = 'keyed by the design state\'s rev: a new rev is a new key, so the drawn page is never fetched again';
const out = (key: readonly string[], outside: string, reason: string): QueryKindEntry => ({ key, outside, reason });

const OWN_JOB = 'follows a running job on its own short interval while it runs';
const MACHINE = 'machine or Claude account state no file kind numbers; re-read on focus return and when its tab comes forward';

export const QUERY_KINDS: readonly QueryKindEntry[] = [
  // ── tasks
  on(['tasks'], '/tasks', { vault: ['tasks'] }),
  on(['task-assets'], '/tasks', { vault: ['tasks'] }),
  on(['task-overrides'], '/task-overrides', { vault: ['tasks'] }),
  on(['task-override-doc'], '/task-overrides/doc', { vault: ['tasks'] }),
  on(['tasks-containers'], '/tasks/containers', { vault: ['vault'] }),
  on(['tasks-sync-status'], '/tasks/sync-status', { vault: ['tasks', 'vault'] }),
  on(['tasks-token-status'], '/tasks/token-status', { vault: ['vault'] }),
  out(['tasks-sync-job'], 'sync job', OWN_JOB),
  on(['taxonomy'], '/taxonomy', { vault: ['tasks', 'knowledge'] }),
  on(['board'], '/board', { vault: ['tasks'] }),
  on(['roadmap'], '/roadmap', { vault: ['tasks', 'vault'] }),
  on(['objectives'], '/objectives', { vault: ['vault'] }),
  on(['agent-task-progress'], '/agent/task-progress', { vault: ['tasks', 'live'] }),
  out(['task-members'], 'task tracker', 'the members of a remote task tracker, kept five minutes'),

  // ── knowledge
  on(['knowledge'], '/knowledge', { vault: ['knowledge'] }, true),
  out(['knowledge'], 'open document', 'an open document is refreshed by hand: re-reading it would re-export an Excalidraw scene'),
  on(['knowledge-full'], '/knowledge', { vault: ['knowledge'] }),
  on(['knowledge-assets'], '/knowledge-assets', { vault: ['knowledge'] }),
  on(['knowledge-backlinks'], '/knowledge', { vault: ['knowledge'] }),
  on(['knowledge-trash'], '/knowledge/trash', { vault: ['knowledge'] }),
  on(['graph'], '/graph', { vault: ['knowledge', 'tasks', 'vault'] }),
  out(['recall'], 'search', 'a search answer for the words typed; re-asked when they change'),
  out(['docdetail'], 'open document', 'an open document is refreshed by hand'),

  // ── the rest of the vault
  on(['theses'], '/theses', { vault: ['vault'] }),
  on(['theses', 'summary'], '/theses/summary', { vault: ['vault'] }),
  on(['releases'], '/releases', { vault: ['vault', 'tasks'] }),
  on(['releases', 'names'], '/releases/names', { vault: ['vault'] }),
  on(['changelog'], '/changelog', { vault: ['vault'] }),
  on(['core'], '/core', { vault: ['vault'] }),
  on(['council'], '/council', { vault: ['vault'] }),
  on(['lab'], '/lab', { vault: ['vault'] }),
  on(['lab-credentials'], '/lab', { vault: ['vault'] }),
  out(['lab-sync-job'], 'sync job', OWN_JOB),
  on(['sleep'], '/sleep', { vault: ['vault'] }),
  on(['sleep-auto'], '/sleep', { vault: ['vault'] }),
  on(['sleep-eval-labels'], '/sleep-eval', { vault: ['vault'] }),
  on(['sleep-specialist-defaults'], '/sleep', { vault: ['vault'] }),
  // Memory version (plan hafiza-v2-ayar): the card follows a press on its own interval, the bar re-reads on its own timer.
  out(['memory-version'], 'memory version', OWN_JOB),
  out(['memory-version-bar'], 'memory version', 'the requires bar re-reads the mark on its own timer; no file kind numbers the mark'),
  on(['config'], '/config', { vault: ['vault'] }),
  on(['federation'], '/federation', { vault: ['vault'] }),
  on(['connections'], '/connections', { vault: ['vault'], global: ['connections', 'vaults'] }),

  // ── whiteboards, design, Studio
  on(['whiteboards'], '/whiteboards', { vault: ['whiteboards'] }),
  on(['whiteboard-pages'], '/whiteboards', { vault: ['whiteboards'] }),
  on(['whiteboard-thumb'], '/whiteboards', { vault: ['whiteboards'] }),
  on(['wb-design-users'], '/whiteboards', { vault: ['whiteboards'] }),
  out(['wb-lib-design'], 'board library', "refreshed by the open board's own rev poll; a focus or a remount never refetches"),
  on(['design'], '/design', { vault: ['whiteboards'] }),
  out(['design', '*', 'page'], 'design rev', KEYED_BY_REV),
  out(['board-face'], 'open door', 'asked once per door: a look marks a screen seen, so a set read again would drop the screen he is on'),
  out(['design', '*', 'specimen'], 'design rev', KEYED_BY_REV),
  out(['design', '*', 'themes'], 'design rev', KEYED_BY_REV),
  on(['studio'], '/studio', { vault: ['studio'] }),

  // ── automations, team, threads
  on(['automations'], '/automations', { vault: ['automations'], global: ['automations', 'agents'] }),
  on(['automations', 'threads-unread'], '/automations/threads/unread', { vault: ['automations'], global: ['threads'] }),
  on(['automations-feed'], '/automations/threads', { vault: ['automations'], global: ['threads', 'agents'] }),
  on(['automations-questions'], '/automations', { vault: ['automations'], global: ['automations', 'agents'] }),
  out(['automations-dispatcher'], 'dispatcher', MACHINE),
  out(['automations-run-job'], 'run job', OWN_JOB),
  on(['agents'], '/agents', { vault: ['automations'], global: ['agents'] }),
  on(['agents', 'inbox'], '/agents/inbox', { vault: ['automations', 'inbox'], global: ['agents'] }),
  on(['member-media'], '/agents', { vault: ['automations'], global: ['agents'] }),
  on(['global-agents'], '/launcher/global-agents', { global: ['agents'] }),
  on(['agent-teammates'], '/agent/teammates', { vault: ['super', 'automations'], global: ['agents'] }),
  on(['threads'], '/threads', { global: ['threads', 'agents', 'vaults'] }),
  out(['learned'], 'learned rule', 'a rule card refreshed by its own buttons'),

  // ── apps
  on(['apps'], '/apps', { vault: ['apps', 'automations'], global: ['agents', 'vaults'] }),
  on(['apps', 'request-card'], '/apps/requests', { vault: ['apps'] }),
  on(['apps', 'waiting'], '/apps/requests/waiting', { vault: ['apps'] }),
  on(['phone-apps'], '/apps', { vault: ['apps', 'automations'], global: ['agents', 'vaults'] }, false, 1),
  // The phone's Widgets tab (widget-ekleme-2 C4): the board and the Add widget sheet, re-read on `widgets`.
  on(['phone-widgets'], '/widgets', { global: ['widgets', 'supers', 'vaults', 'threads', 'agents'] }),
  out(['apps-install-status'], 'install job', OWN_JOB),
  out(['apps-shared'], 'shares service', 'the share service is remote; refreshed by its own buttons'),
  out(['app-store'], 'app store', 'a remote catalogue'),
  out(['app-widget'], 'app process', 'a running App answers for itself'),
  out(['app-share-people'], 'shares service', 'the share service is remote'),
  out(['guest-changes'], 'shares service', "a guest's round on a shared board, followed while the share sheet is open"),

  out(['memory-view'], 'machine', 'the Memory screen reads its own records and rules; re-read on focus return and after its own edits'),

  // ── live chats and the Super
  on(['drawer-live-chats'], '/agent/live-chats', { global: ['live', 'supers', 'agents', 'runs'] }),
  on(['remote-live-chats'], '/agent/live-chats', { global: ['live', 'supers', 'agents', 'runs'] }),
  on(['live-chats'], '/agent/live-chats', { global: ['live', 'supers', 'agents', 'runs'] }),
  on(['agent-sessions'], '/agent/sessions', { vault: ['live', 'super', 'automations'], global: ['agents'] }),
  on(['super-questions'], '/agent/super-questions', { vault: ['super'], global: ['supers'] }),
  { key: ['super-member-summaries'], dispatch: true, reason: "starts a cold member's waiting work from the main Super even in the background (AgentSurface)" },
  out(['super-member-record'], 'member record', OWN_JOB),
  out(['super-child-transcript'], 'transcript', OWN_JOB),
  out(['parked-chat-transcript'], 'transcript', 'a parked chat is read once; it does not move'),
  out(['agent-session-facts'], 'session', 'read when a chat opens'),

  // ── projects of this machine
  on(['vaults'], '/vaults', { global: ['vaults'] }),
  on(['remote-vaults'], '/vaults', { global: ['vaults'] }),
  on(['shell-projects-tunnel'], '/vaults', { global: ['vaults'] }),
  on(['launcher-status'], '/launcher/status', { global: ['vaults'] }),
  on(['launcher-federation-graph'], '/launcher/federation-graph', { global: ['vaults', 'connections'] }),
  on(['linked-repos'], '/linked-repos', { global: ['connections'] }),
  out(['peer-mentions'], 'peers', 'the connected projects a mention can name, read when the composer opens'),
  out(['launcher-defaults'], 'launcher', MACHINE),
  out(['launcher-discover'], 'launcher', 'a disk scan asked for by the launcher'),
  out(['launcher-github-repos'], 'GitHub', 'a remote list'),

  // ── machine and account state
  out(['agent'], 'Claude config', 'slash commands from the Claude config, read once'),
  out(['agent-account-rules'], 'accounts', MACHINE),
  out(['agent-capabilities'], 'tools', MACHINE),
  out(['agent-claude-accounts'], 'accounts', MACHINE),
  out(['agent-council-live'], 'council run', OWN_JOB),
  out(['agent-goal-live'], 'goal run', OWN_JOB),
  out(['agent-model-catalog'], 'models', MACHINE),
  out(['agent-model-config'], 'models', MACHINE),
  out(['openrouter-models'], 'OpenRouter models', 'a remote catalogue (searched on the server, cached 6 h); re-read after a connect'),
  out(['agent-runtime-tools'], 'tools', MACHINE),
  out(['agent-session-stats'], 'session', OWN_JOB),
  out(['agent-stats'], 'stats', 'a scan of the transcripts on its own interval'),
  out(['agent-tools'], 'tools', MACHINE),
  out(['agent-usage-limits'], 'accounts', MACHINE),
  out(['chat-html-kit'], 'static', 'a fixed kit'),
  out(['health'], 'server', 'the server handshake'),
  out(['notifications'], 'inbox', MACHINE),
  out(['telegram'], 'Telegram', 'a remote service'),
  out(['slack'], 'Slack', 'a remote service'),
  out(['access'], 'access', MACHINE),
  out(['assistant-status'], 'assistant', MACHINE),
  out(['sw-assistant-status'], 'assistant', MACHINE),
  out(['launcher-update-channel'], 'updates', MACHINE),
  out(['launcher-beta-features'], 'updates', MACHINE),
  out(['onboarding-readiness'], 'onboarding', 'a setup check re-asked by its own buttons'),
  out(['onboarding-agent-settings'], 'onboarding', MACHINE),
  out(['shares-edge'], 'shares service', 'the share service is remote'),
  out(['live-shares'], 'shares service', 'the share service is remote'),
];

/** The entry for a query key: longest matching prefix, an `exact` entry only at its own length. */
export function queryKindOf(queryKey: readonly unknown[]): QueryKindEntry | null {
  let best: QueryKindEntry | null = null;
  for (const e of QUERY_KINDS) {
    if (e.key.length > queryKey.length) continue;
    if (e.exact && e.key.length !== queryKey.length) continue;
    if (!e.key.every((k, i) => k === '*' || queryKey[i] === k)) continue;
    if (best === null || e.key.length > best.key.length || (e.key.length === best.key.length && e.exact && !best.exact)) best = e;
  }
  return best;
}
