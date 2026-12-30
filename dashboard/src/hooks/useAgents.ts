import { pollMs } from '../lib/windowActivity';
import type { AgentFace } from '../../../src/lib/agents/figure.js';

/** How much an agent decides alone; mirrors `CHOOSABLE_AGENT_AUTONOMY` (src/lib/automations/types.ts).
 *  Ask is not a member level (owner 2026-11-18): a stored `ask` reads as Balanced (lib/memberLevel.ts). */
export type AgentAutonomy = 'balanced' | 'free';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { isConditionUnseen } from './useAutomations';
import { notePhotoVersions } from '../components/agents/photoVersions';
import { useVaultId } from '../context/VaultContext';
import { shrinkPhoto } from '../lib/shrinkPhoto';

/**
 * Agents: the dashboard's read and write surface over `/api/agents*` (`src/server/routes/agents.ts`).
 *
 * An AGENT is who does the work (a name, a face, a prompt, a model); an AUTOMATION is when and
 * what it is asked to do, and picks an agent. Every list here is the server's own
 * `listAgentTargets`, so a never-split legacy automation shows up as an agent too (`implicit`).
 *
 * TWO VERDICTS, NEVER ONE. `approvedForChat` says Chat, card chat and sub-agents may speak as it
 * (a bound automation's approval lends this); `approvedToRun` says something may EXECUTE its call
 * target here (a task assignment), which needs this Mac's direct grant. A surface that collapses
 * the two would let a chat-approved agent look runnable, which is exactly what the split exists
 * to stop. The shapes are hand-mirrored, like every hook in this folder: the dashboard has no
 * import path into `src/` for route types.
 */

/** Mirrors `EffortLevel`. */
export type AgentEffort = 'low' | 'medium' | 'high';

/** One automation that runs as this agent. */
export interface AgentUsageAutomation {
  slug: string;
  title: string;
  enabled: boolean;
  /** Null when paused, on-call, or without a valid schedule. */
  nextFireAt: string | null;
}

/** One task assigned to this agent. */
export interface AgentUsageTask {
  slug: string;
  name: string;
  status: string;
}

/** One row of `GET /api/agents` — mirrors `AgentSummary`. */
/** The change that waits for the owner's card (`src/lib/agents/pending-change.ts`). */
export interface PendingChange {
  member: string;
  by: 'background' | 'teammate' | 'unknown';
  who: string | null;
  at: string | null;
  fields: string[] | null;
  risks: string[];
  runsOnApproved: boolean;
}

export interface AgentSummary {
  slug: string;
  title: string;
  /** Server-checked: the photo resolves inside the photos dir right now. False ⇒ initials. */
  hasPhoto: boolean;
  /** That photo's version, for its address (photoVersions.ts); absent from an older server. */
  photoVersion?: string | null;
  /** Its prompt, capped server-side: who it is, in the owner's words. */
  description: string;
  /** Its soul flattened to one line, at most 160 chars, `''` when it has none. A preview only:
   *  an edit always loads the full soul from `AgentDetail.soul`. */
  soulExcerpt: string;
  /** Its one line "what it does" (frontmatter `summary`), written by the owner, never derived from
   *  the prompt; null (or absent from an older server) when he never wrote one. Unhashed. */
  summary?: string | null;
  /** The first line of its prompt, markdown markers stripped, at most 90 chars. */
  roleLine: string;
  model: string | null;
  effort: AgentEffort | null;
  /** The tool it runs on (its wire id, `/api/agent-runtime/tools`), and the account it is pinned to. */
  tool?: string;
  account?: string | null;
  /** Its home board, or null: where its work shows and its card lives. */
  whiteboard: string | null;
  /** `scope: board`: limited to its home board by its own file. Optional: an older server sends none. */
  boardOnly?: boolean;
  /** Limited to its board right now (its own `scope: board`, or held from before boards stopped limiting). */
  boardLimited?: boolean;
  /** The one question an older board agent owes: should it still be limited to its board? */
  boardQuestion?: boolean;
  shared: boolean;
  /** `reports_to` as written: the agent it reports to, or null (it reports to the owner). The
   *  tree's read rules (a missing manager, a loop) live in `src/lib/agents/tree.ts`. Unhashed. */
  reportsTo: string | null;
  /** `team` as written; drawn only on a lead (an agent someone reports to). Unhashed. */
  team: string | null;
  /** How much it decides alone (the permission mode of its sessions). Optional: an older server
   *  sends none, which reads as `balanced`. */
  autonomy?: AgentAutonomy;
  /** Its figure (stamped face, else the bare hash). */
  face?: AgentFace;
  approvedForChat: boolean;
  approvedToRun: boolean;
  /** Why it may not run, when `approvedToRun` is false. */
  approvalReason: string | null;
  /** A newer version waiting for the owner's card: who wrote it, when, which fields, what was
   *  flagged, and whether it keeps working on its last approved text meanwhile. Optional: an older
   *  server sends none. */
  pendingChange?: PendingChange | null;
  /** Its `call.enabled` (the AI Team on/off switch). Optional: an older server sends none. */
  enabled?: boolean;
  /** Its creator's login (`machine:<id>`, `unowned`); null on an unstamped file. Optional: an
   *  older server sends none. */
  owner?: string | null;
  /** How the owner reads in a sentence. */
  ownerLabel?: string | null;
  /** Someone else's agent: read-only here (no composer, no edit, no assign). */
  readOnly?: boolean;
  /** `global`: this machine's agent, listed in every project and kept out of every brain (AI Team
   *  v2 D1). Optional: an older server sends none, which reads as `project`. */
  scope?: 'project' | 'global';
  /** A member of all projects: when it was last talked with in this project. */
  lastTalkAt?: string | null;
  /** The owner's other machine runs it (same login, several machines). */
  runsElsewhere?: { machine: string; name: string } | null;
  /** Arrived by sync and was not created on this machine. */
  arrivedBySync?: boolean;
  /** Who authored the synced change that needs a re-approval. */
  syncedChangeBy?: string | null;
  /** Synthesised from a not-yet-split legacy automation file. */
  implicit: boolean;
  /** Its call settings differ from the defaults (shown read-only, never edited here). */
  hasCallSettings: boolean;
  usedBy: {
    automations: AgentUsageAutomation[];
    boards: string[];
    tasks: AgentUsageTask[];
  };
}

/** `GET /api/agents/:slug` — the summary, the full prompt, and the call-target review: every
 *  hashed field, call settings included, exactly what an Approve grants. */
export interface AgentDetail {
  agent: AgentSummary;
  prompt: string;
  learning: boolean;
  /** Its full soul (`## Soul`), `''` when it has none. Hashed: approved with its job. */
  soul: string;
  /** What it learned from its own runs, parsed. Read-only here; lessons newest first. */
  pattern: AgentPattern;
  /** `field: value` lines, the same text the CLI's review prints. */
  review: string;
  /** Its condition script (kosullu-otomasyon), drawn above the review; absent on an older backend. */
  condition?: string | null;
  conditionWake?: boolean;
  conditionError?: string | null;
  /** The hash of what this payload rendered: Approve sends it back as `shownHash`. */
  manifestHash?: string;
}

/** Mirrors `AutomationPattern`: the playbook and the dated lessons. */
export interface AgentPattern {
  playbook: string;
  lessons: { date: string; text: string }[];
}

/** What creating an agent sends. Identity only: nothing here edits call settings. */
export interface AgentIdentityDraft {
  title: string;
  prompt: string;
  slug?: string;
  model?: string | null;
  effort?: AgentEffort | null;
  /** A changed tool (its wire id) waits for the owner's approval. */
  tool?: string;
  account?: string | null;
  whiteboard?: string | null;
  /** Limit it to its home board (`scope: board`). Meaningless without a board. */
  boardOnly?: boolean;
  learning?: boolean;
  /** How it works. `''` clears it on an edit. Nothing records a template it started from. */
  soul?: string;
  /** How much it decides alone. Not on create (every new agent starts `balanced`). */
  autonomy?: AgentAutonomy;
}

/** An identity edit: every field optional, so a dialog that omits one never blanks it. */
export type AgentIdentityPatch = Partial<Omit<AgentIdentityDraft, 'slug'>>;

/** Everything an agent change can move: its row, its detail, the automations that run as it
 *  (their summaries carry its title and approval), and the tasks assigned to it. */
function invalidateAgent(queryClient: QueryClient, slug?: string): void {
  queryClient.invalidateQueries({ queryKey: ['agents'] });
  if (slug) queryClient.invalidateQueries({ queryKey: ['agents', slug] });
  queryClient.invalidateQueries({ queryKey: ['automations'] });
}

/** The roster. `enabled: false` reads nothing (a surface that only sometimes needs it). */
export function useAgents(opts: { enabled?: boolean } = {}) {
  const api = useApi();
  const { vault } = useVaultId();
  return useQuery({
    queryKey: ['agents'],
    queryFn: () => api.get<{ agents: AgentSummary[] }>('/agents').then((r) => { notePhotoVersions(vault, 'agent', r.agents); return r.agents; }),
    retry: 0,
    // Refreshed by the change hub when its kinds move; a hidden project's drawer rows re-read
    // it through `onKindsMoved` (DrawerFactsBridge), never on a timer (W2 C10).
    enabled: opts.enabled ?? true,
  });
}

/** One agent: summary, full prompt, and the review an Approve grants. */
export function useAgent(slug: string | null, opts: { fresh?: boolean } = {}) {
  const api = useApi();
  return useQuery({
    queryKey: ['agents', slug],
    queryFn: () => api.get<AgentDetail>(`/agents/${encodeURIComponent(slug ?? '')}`),
    enabled: !!slug,
    retry: 0,
    // `fresh`: an edit dialog writes back what it read, so it must never start from a copy.
    ...(opts.fresh ? { refetchOnMount: 'always' as const } : {}),
  });
}

/** A global agent as the launcher lists it (AI Team v2 D1): no project, so no usage. */
export interface GlobalAgentRow {
  slug: string;
  title: string;
  roleLine: string;
  description: string;
  face?: AgentFace;
  autonomy: AgentAutonomy;
  model: string | null;
  approvedToRun: boolean;
}

/** This machine's global agents, read without a project (the launcher). */
export function useGlobalAgents(opts: { enabled?: boolean } = {}) {
  const api = useApi();
  return useQuery({
    queryKey: ['global-agents'],
    queryFn: () => api.get<{ agents: GlobalAgentRow[] }>('/launcher/global-agents').then((r) => r.agents),
    retry: 0,
    enabled: opts.enabled ?? true,
  });
}

/** Create a global agent from the launcher, granted on this machine (no project needed). */
export function useCreateGlobalAgent() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (draft: AgentIdentityDraft) =>
      api.post<{ agent: GlobalAgentRow }>('/launcher/global-agents', draft).then((r) => r.agent),
    // Waited for: AI Team opens the new member as soon as this settles, and a page whose roster
    // does not hold it yet falls back to the first row.
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['global-agents'] }),
      queryClient.invalidateQueries({ queryKey: ['agents'] }),
    ]),
  });
}

/** Create an agent. The server grants it on this machine (the local author consents). */
export function useCreateAgentIdentity() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (draft: AgentIdentityDraft) =>
      api.post<{ agent: AgentSummary }>('/agents', draft).then((r) => r.agent),
    onSuccess: (agent) => invalidateAgent(queryClient, agent.slug),
  });
}

/**
 * Edit an agent's identity. The server re-approves exactly what was directly approved before and
 * is still what this edit produced; nothing else. A 409 `prompt_truncated` arrives as a
 * `RequestError` with that code.
 */
export function useUpdateAgentIdentity() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, patch }: { slug: string; patch: AgentIdentityPatch }) =>
      api.post<{ agent: AgentSummary }>(`/agents/${encodeURIComponent(slug)}/update`, patch).then((r) => r.agent),
    onSuccess: (_agent, { slug }) => invalidateAgent(queryClient, slug),
  });
}

/** Delete an agent. Refused with 409 `agent_in_use` while an automation still runs as it. */
export function useDeleteAgentIdentity() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (slug: string) =>
      api.post<{ ok: true; slug: string }>(`/agents/${encodeURIComponent(slug)}/delete`, {}),
    onSuccess: (_data, slug) => {
      invalidateAgent(queryClient, slug);
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

/** Upload an agent's photo as raw bytes. The photo is unhashed: it never re-approves or blocks. */
export function useUploadAgentIdentityPhoto() {
  const { vault } = useVaultId();
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, bytes }: { slug: string; bytes: Blob }) =>
      shrinkPhoto(bytes).then((small) => api.postBytes<{ agent: AgentSummary }>(`/agents/${encodeURIComponent(slug)}/photo`, small)).then((r) => r.agent),
    onSuccess: (agent, { slug }) => { notePhotoVersions(vault, 'agent', [agent]); invalidateAgent(queryClient, slug); },
  });
}

/** Take an agent's photo away: the face falls back to its figure. */
export function useRemoveAgentIdentityPhoto() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (slug: string) =>
      api.post<{ agent: AgentSummary }>(`/agents/${encodeURIComponent(slug)}/photo/remove`, {}).then((r) => r.agent),
    onSuccess: (_agent, slug) => { invalidateAgent(queryClient, slug); },
  });
}

/**
 * Approve the agent's CALL target as it stands right now, on this machine. Fired only after the
 * owner has seen the review (`AgentDetail.review`) in place; never from a browser dialog. Returns
 * the fresh summary, so "Approve and assign" can check `approvedToRun` before it assigns.
 */
export function useApproveAgent() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    // `shownHash`: the detail's `manifestHash`, as a routine's approve sends it (a condition is
    // stamped only on what was drawn; a moved disk answers 409 and the detail is re-read).
    mutationFn: ({ slug, shownHash, sessionId }: { slug: string; shownHash: string | undefined; sessionId?: string }) =>
      api.post<{ agent: AgentSummary }>(`/agents/${encodeURIComponent(slug)}/approve`, {
        ...(shownHash ? { shownHash } : {}), ...(sessionId ? { sessionId } : {}),
      }).then((r) => r.agent),
    onSuccess: (_agent, { slug }) => {
      invalidateAgent(queryClient, slug);
      // The approval can lift a blocked automation's gate too.
      queryClient.invalidateQueries({ queryKey: ['automations-feed'] });
    },
    onError: (err, { slug }) => {
      if (isConditionUnseen(err)) invalidateAgent(queryClient, slug);
    },
  });
}

/** The owner's answer to "<agent> was limited to its board before. Keep it there?" (`agents board-scope`). */
export function useAnswerBoardScope() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, keep }: { slug: string; keep: boolean }) =>
      api.post<{ agent: AgentSummary }>(`/agents/${encodeURIComponent(slug)}/board-scope`, { keep }).then((r) => r.agent),
    onSuccess: (_agent, { slug }) => invalidateAgent(queryClient, slug),
  });
}

/** One thing the Super Agent changed in a member (`src/lib/agents/amendments.ts`). */
export interface AgentAmendment {
  id: string;
  at: string;
  why: string;
  changes: Array<{ field: 'prompt' | 'soul' | 'job'; routine?: string; before: string; after: string }>;
  revertedAt?: string;
  /** Who wrote it: his own edit, the Super Agent, an in-app session, or a process (a member's own
   *  run, a routine). Optional: an older server sends none (read as the Super Agent). */
  by?: 'owner' | 'super' | 'session' | 'agent';
  /** His words this change carries out, as given. */
  quote?: string;
  /** A routine or member an agent created: a trace, no text to take back. */
  created?: true;
}

/** One rule this member follows because of his words (`dreamcontext learn --scope member`). */
export interface MemberRule {
  id: string;
  headline: string;
  text: string;
  quote: { text: string; at: string } | null;
  status: 'active' | 'proposed' | 'superseded' | 'undone' | 'invalid';
  by: string;
  /** When the rule last changed (its learn, an edit). */
  at: string;
}

/** The member's own active rules (`GET /api/agents/:slug/rules`), for its Learned tab. */
export function useMemberRules(slug: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['agents', slug, 'rules'],
    queryFn: () => api.get<{ rules: MemberRule[] }>(`/agents/${encodeURIComponent(slug ?? '')}/rules`).then((r) => r.rules),
    enabled: !!slug,
    retry: 0,
  });
}

/** Undo or rewrite one of its rules: his page only (the route refuses an agent's call). */
export function useRuleWrite(slug: string) {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (w: { id: string; op: 'undo' } | { id: string; op: 'edit'; text: string }) =>
      api.post(`/learned/${encodeURIComponent(w.id)}/${w.op}`, w.op === 'edit' ? { text: w.text } : {}),
    onSuccess: (_r, w) => {
      queryClient.invalidateQueries({ queryKey: ['agents', slug, 'rules'] });
      queryClient.invalidateQueries({ queryKey: ['learned', w.id] });
    },
  });
}

/** Write its one line "what it does" (null removes it). Unhashed: never asks for re-approval. */
export function useSetMemberSummary() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, summary }: { slug: string; summary: string | null }) =>
      api.post(`/agents/${encodeURIComponent(slug)}/summary`, { summary }),
    onSuccess: (_r, { slug }) => invalidateAgent(queryClient, slug),
  });
}

/** What the Super Agent changed in this member, newest first. Empty for almost everyone. */
export function useAgentAmendments(slug: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['agents', slug, 'amendments'],
    queryFn: () => api.get<{ amendments: AgentAmendment[] }>(`/agents/${encodeURIComponent(slug ?? '')}/amendments`).then((r) => r.amendments),
    enabled: !!slug,
    retry: 0,
  });
}

/** The owner takes a change back. The prompt, the review and the feed all read the new text. */
export function useRevertAmendment(slug: string) {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (id: string) =>
      api.post(`/agents/${encodeURIComponent(slug)}/amendments/${encodeURIComponent(id)}/revert`, {}),
    onSuccess: () => {
      invalidateAgent(queryClient, slug);
      queryClient.invalidateQueries({ queryKey: ['agents', slug, 'amendments'] });
    },
  });
}

/** Where an agent sits in the team. `null` clears a key, an absent key leaves it. */
export interface AgentPlacement {
  reportsTo?: string | null;
  team?: string | null;
}

/**
 * Place an agent in the team (its manager, its team's name). Unhashed on the server: it never
 * re-approves and never blocks anything; a loop or an unknown manager is refused with a 400.
 */
export function usePlaceAgent() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, placement }: { slug: string; placement: AgentPlacement }) =>
      api.post<{ agent: AgentSummary }>(`/agents/${encodeURIComponent(slug)}/place`, placement).then((r) => r.agent),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['agents'] }),
  });
}

/** The agents a picker may offer for conversation (Chat, sub-agents, the whiteboard). */
export function chatReadyAgents(agents: readonly AgentSummary[] | undefined): AgentSummary[] {
  return (agents ?? []).filter((a) => a.approvedForChat);
}

/** The approval as ONE quiet word, from the two verdicts. Three states, never two: chat-approved
 *  but not runnable is `cant-run`, never folded into `ready`; no chat means `needs-approval`
 *  whatever the run verdict says. */
export type AgentApprovalState = 'ready' | 'cant-run' | 'needs-approval';

export function approvalState(a: Pick<AgentSummary, 'approvedForChat' | 'approvedToRun'>): AgentApprovalState {
  if (!a.approvedForChat) return 'needs-approval';
  return a.approvedToRun ? 'ready' : 'cant-run';
}

/** One agent by slug from the roster, or null. */
export function findAgent(agents: readonly AgentSummary[] | undefined, slug: string | null | undefined): AgentSummary | null {
  if (!slug) return null;
  return (agents ?? []).find((a) => a.slug === slug) ?? null;
}

/** A posted file's kind, as the stage route classifies it. */
export type StageFileKind = 'doc' | 'board' | 'image' | 'data' | 'other';

/** `GET /api/agents/:slug/stage` — what the agent's stage draws around its live conversation.
 *  Mirrors `StageView` (src/server/routes/agents.ts). */
export interface AgentStageView {
  slug: string;
  title: string;
  face: AgentFace;
  autonomy: AgentAutonomy;
  homeSessionId: string | null;
  homeLive: boolean;
  owner: string | null;
  liveJobs: { slug: string; title: string; since: number; runId: string | null; lastLine: string | null }[];
  reports: { slug: string; id: string; runId: string; at: string; text: string; files: string[] }[];
  files: { path: string; kind: StageFileKind; at: string; slug: string }[];
  routines: { slug: string; title: string; enabled: boolean; nextFireAt: string | null; cadence: string; face: AgentFace }[];
  /** This machine's owner-inbox rows about this agent (M1). */
  inbox: OwnerInboxRow[];
  /** Its task-job steps running on this machine (M0 claims). A task session is shown read-only,
   *  never chatted. Absent from an older server. */
  taskJobs?: { taskId: string; taskSlug: string; taskName: string; step: string; role: string; round: number; phase: string; sessionId: string | null; claimedAt: string }[];
}

/** One past session in an agent's history (`GET /api/agents/:slug/history`). Mirrors
 *  `HistorySession` (src/lib/agents/history.ts). */
export interface AgentHistorySession {
  key: string;
  kind: 'run' | 'talk';
  source: string;
  title: string;
  startedAt: string;
  lastAt: string;
  status: 'ok' | 'failed' | 'skipped' | 'running' | 'waiting' | 'stopped' | null;
  durationMs: number | null;
  newestId: string | null;
  unread: boolean;
  hasDocument?: boolean;
  document?: { path: string; name: string; head?: string };
  claudeId?: string;
  resumable?: true;
  elsewhere?: true;
  truncated?: true;
  missing?: true;
  /** A run's rating request facts (W3 C9): its first terminal entry and whether it asks. */
  request?: { eligible: boolean; endedAt: string; status?: string };
  rows: Array<{ id: string; kind: 'user' | 'agent'; text: string; at: string; files?: string[]; origin?: 'answer' | 'failure' | 'note' }>;
}

/** One page of an agent's history, newest activity first. */
export interface AgentHistoryPage {
  sessions: AgentHistorySession[];
  nextBefore: string | null;
  unreadCount: number;
}

/** Read one page of an agent's history. `exclude` = the stage's own live session; `runsOnly` = routine runs. */
export function fetchAgentHistory(
  api: { get: <T>(path: string) => Promise<T> },
  slug: string,
  opts: { before?: string | null; exclude?: string | null; runsOnly?: boolean } = {},
): Promise<AgentHistoryPage> {
  const q = new URLSearchParams();
  if (opts.before) q.set('before', opts.before);
  if (opts.exclude) q.set('exclude', opts.exclude);
  // Routine runs only: a member's Super page, whose own conversation is the talk.
  if (opts.runsOnly) q.set('kind', 'run');
  const qs = q.toString();
  return api.get<AgentHistoryPage>(`/agents/${encodeURIComponent(slug)}/history${qs ? `?${qs}` : ''}`);
}

/** How often the stage re-reads its cards while it is on screen. */
export const STAGE_POLL_MS = 5000;

/** One agent's stage. Polled while mounted: a routine's run starts and ends on its own. */
export function useAgentStage(slug: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['agents', slug, 'stage'],
    queryFn: () => api.get<{ stage: AgentStageView }>(`/agents/${encodeURIComponent(slug ?? '')}/stage`).then((r) => r.stage),
    enabled: !!slug,
    retry: 0,
    refetchInterval: () => pollMs(STAGE_POLL_MS),
  });
}

// ─── Agent sync (AI Team v2, wave B1) ───────────────────────────────────────────────────────

/** `GET /api/agents/sync` — mirrors `handleAgentSyncState` (src/server/routes/agent-sync.ts). */
export interface AgentSyncState {
  switchOn: boolean;
  confirmedHere: boolean;
  active: boolean;
  confirmedAt: string | null;
  login: string;
  machine: { id: string; name: string };
  /** How many of this machine's files would start to sync. */
  filesToSync: number;
  /** Secret-scan hits in them: a `block` never pushes, a `warn` pushes once confirmed. */
  hits: { file: string; line: number; rule: string; severity: 'block' | 'warn' }[];
  unowned: string[];
  parked: string[];
}

/** One owner-inbox row — mirrors `InboxRow` (src/lib/owner-inbox.ts). */
export interface OwnerInboxRow {
  id: string;
  kind: 'secret-held' | 'app-data-held' | 'assigned-outside' | 'assigned-elsewhere' | 'renamed' | 'parked' | 'replaced-by-sync' | 'adopt-pattern' | 'unowned'
    // Task jobs (AI Team v2 C1): each dies when its task moves on. `ref` is the task slug.
    | 'task-start-missed' | 'task-orphaned' | 'task-stopped' | 'task-blocked' | 'task-plan'
    | 'task-question' | 'task-stalled' | 'task-review' | 'task-stuck'
    // The 24-hour background brain sync stopped on something only the owner settles (brain-auto-sync.ts).
    | 'brain-sync-paused';
  ref: string;
  agent: string | null;
  title: string;
  detail?: string;
  actions: ('start' | 'ignore' | 'adopt' | 'dismiss' | 'start-all' | 'review'
    | 'start-now' | 'reschedule' | 'stop' | 'let-finish' | 'continue' | 'take-over'
    | 'approve-plan' | 'change-plan' | 'one-more-round' | 'cancel' | 'open-task' | 'complete' | 'send-back')[];
  createdAt: string;
}

export function useAgentSync() {
  const api = useApi();
  return useQuery({
    queryKey: ['agents', 'sync'],
    queryFn: () => api.get<AgentSyncState>('/agents/sync'),
    retry: 0,
  });
}

/** Turn agent sync on (when off) and confirm it on THIS machine. */
export function useConfirmAgentSync() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<AgentSyncState>('/agents/sync/confirm', {}),
    onSuccess: () => invalidateAgent(queryClient),
  });
}

export function useOwnerInbox(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['agents', 'inbox'],
    queryFn: () => api.get<{ rows: OwnerInboxRow[] }>('/agents/inbox').then((r) => r.rows),
    enabled,
    retry: 0,
    // Hub-bound (its own `inbox` kind beside the agents'): no timer (W2 C10).
  });
}

export function useAnswerInbox() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, text }: { id: string; action: OwnerInboxRow['actions'][number]; text?: string }) =>
      api.post<{ ok: boolean; rows: OwnerInboxRow[] }>(`/agents/inbox/${encodeURIComponent(id)}`, text ? { action, text } : { action }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agents', 'inbox'] });
      // A task row's answer moves its task (C1): the board and the drawer follow.
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      invalidateAgent(queryClient);
    },
  });
}

/** Run this agent on this machine from now on (same login, several machines). */
export function useBringAgentHere() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) => api.post<{ active: unknown }>(`/agents/${encodeURIComponent(slug)}/bring-here`, {}),
    onSuccess: (_r, slug) => invalidateAgent(queryClient, slug),
  });
}
