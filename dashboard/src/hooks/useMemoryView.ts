import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { useMemoryVersionNumber } from '../memory-v1/version';
import { pollMs } from '../lib/windowActivity';

/**
 * The new memory in the app (plan hafiza-v2-arayuz C6): what the agent reads, the records, the
 * rules, the event-path tree, and the owner's writes. Every query waits for a V2 project, so a V1
 * brain never sends one of these requests. Types mirror src/lib/memory-view.ts.
 */

export interface CoreLine { id: string; text: string; alert: boolean }

export interface StartSection {
  id: string;
  title: string;
  source?: string;
  tokens: number;
  demoted: boolean;
  note?: string;
}

export interface StartViewPayload {
  version: 2;
  view: 'session' | 'subagent';
  total: number;
  budget: number | null;
  cut: boolean;
  sections: StartSection[];
  core?: { tokens: number; budget: number; lines: CoreLine[]; didNotFit: number };
}

export type RecordKind = 'fact' | 'decision' | 'value' | 'check' | 'alert';
export type RecordRowStatus = 'current' | 'replaced' | 'waiting' | 'answered';
export type RecordReach = 'core' | 'path' | 'asked' | 'sleep';

export interface RecordRow {
  id: string;
  kind: RecordKind;
  text: string;
  status: RecordRowStatus;
  scope: 'project' | 'me';
  reach: RecordReach;
  paths: string[];
  updatedAt: string;
  inCore: boolean;
  forYou: boolean;
  retired?: string;
}

export interface RecordCounts {
  all: number; fact: number; decision: number; value: number; check: number;
  waiting: number; current: number; replaced: number;
}

export interface HistoryStep {
  id?: string;
  text: string;
  at: string;
  by: string;
  because?: string;
  kind: 'record' | 'bullet';
  self?: boolean;
}

export interface RecordDetail extends RecordRow {
  writtenBy: { by: string; name?: string; session?: string; at: string };
  confirms: number;
  confidence: number;
  supersededBy?: string;
  because?: string;
  history: HistoryStep[];
}

export type RuleLayer = 'person' | 'person-global' | 'project' | 'member';

export interface RuleRow {
  id: string;
  text: string;
  status: 'active' | 'proposed';
  reach: 'always' | 'path' | 'message';
  paths: string[];
  updatedAt: string;
  /** The store's short headline, when it has one. */
  headline?: string;
}

export interface RuleGroup { layer: RuleLayer; member?: string; rows: RuleRow[] }
export interface RuleCounts { all: number; person: number; 'person-global': number; project: number; member: number; proposed: number }

export type PathTree = Record<string, Record<string, string>>;

export const MEMORY_VIEW_KEY = ['memory-view'] as const;

function useV2(): boolean {
  return useMemoryVersionNumber() === 2;
}

export function useStartView(view: 'session' | 'subagent') {
  const api = useApi();
  const on = useV2();
  return useQuery({
    queryKey: [...MEMORY_VIEW_KEY, 'start', view],
    queryFn: () => api.get<StartViewPayload>(`/memory/start?view=${view}`),
    enabled: on,
  });
}

export function useRecords() {
  const api = useApi();
  const on = useV2();
  return useQuery({
    queryKey: [...MEMORY_VIEW_KEY, 'records'],
    queryFn: () => api.get<{ version: 2; rows: RecordRow[]; counts: RecordCounts }>('/memory/records'),
    enabled: on,
  });
}

export function useRecord(id: string | null) {
  const api = useApi();
  const on = useV2();
  return useQuery({
    queryKey: [...MEMORY_VIEW_KEY, 'record', id],
    queryFn: () => api.get<{ version: 2; record: RecordDetail }>(`/memory/records/${encodeURIComponent(id ?? '')}`).then((r) => r.record),
    enabled: on && !!id,
  });
}

export function useRules() {
  const api = useApi();
  const on = useV2();
  return useQuery({
    queryKey: [...MEMORY_VIEW_KEY, 'rules'],
    queryFn: () => api.get<{ version: 2; groups: RuleGroup[]; counts: RuleCounts }>('/memory/rules'),
    enabled: on,
  });
}

export function useMemoryPaths() {
  const api = useApi();
  const on = useV2();
  return useQuery({
    queryKey: [...MEMORY_VIEW_KEY, 'paths'],
    queryFn: () => api.get<{ version: 2; tree: PathTree }>('/memory/paths').then((r) => r.tree),
    enabled: on,
    staleTime: Infinity,
  });
}

export interface RecordWrite {
  text: string;
  kind: 'fact' | 'decision' | 'value';
  scope?: 'project' | 'me';
  paths?: string[];
  supersedes?: string;
  because?: string;
}

/** Every write changes what the agent reads too: the whole memory view refetches. */
function useInvalidate() {
  const queryClient = useQueryClient();
  return () => { void queryClient.invalidateQueries({ queryKey: MEMORY_VIEW_KEY }); };
}

export function useWriteRecord() {
  const api = useApi();
  const done = useInvalidate();
  return useMutation({
    mutationFn: (w: RecordWrite) => api.post<{ id?: string; line: string }>('/memory/records', w),
    onSuccess: done,
  });
}

export function useRetireRecord() {
  const api = useApi();
  const done = useInvalidate();
  return useMutation({
    mutationFn: ({ id, because }: { id: string; because: string }) =>
      api.post<{ ok: true; id: string; line: string }>(`/memory/records/${encodeURIComponent(id)}/retire`, { because }),
    onSuccess: done,
  });
}

export interface RuleWrite { text: string; scope: 'project' | 'person' | 'person-global'; paths?: string[]; always?: boolean }

export function useNewRule() {
  const api = useApi();
  const done = useInvalidate();
  return useMutation({
    mutationFn: (w: RuleWrite) =>
      api.post<{ ok: true; id: string | null; status: string | null; scope: string | null; lines: string[] }>('/memory/rules', w),
    onSuccess: done,
  });
}

/** Keep, drop (a proposed one), undo (one in force) or reword one rule through the cards' own doors (`/api/learned/:id/*`). */
export function useRuleAction() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (w: { id: string; op: 'keep' | 'drop' | 'undo' } | { id: string; op: 'edit'; text: string }) =>
      api.post(`/learned/${encodeURIComponent(w.id)}/${w.op}`, w.op === 'edit' ? { text: w.text } : {}),
    onSuccess: (_r, w) => {
      void queryClient.invalidateQueries({ queryKey: MEMORY_VIEW_KEY });
      void queryClient.invalidateQueries({ queryKey: ['learned', w.id] });
    },
  });
}

// ─── Core as one explorer (plan core-tek-ekran C1, C3): types mirror src/lib/memory-explore.ts
// and src/lib/chat-memory.ts ───

export type ExploreKind =
  | 'Knowledge' | 'Pattern' | 'Feature'
  | 'Rule' | 'Preference'
  | 'Fact' | 'Decision' | 'Value' | 'Check' | 'Alert'
  | 'Core file' | 'Person';

export type ExploreGroup = 'waiting' | 'generated' | 'rules' | 'facts' | 'project';

export interface ExploreItem {
  key: string;
  kind: ExploreKind;
  group: ExploreGroup;
  browse: boolean;
  title: string;
  sub: string;
  topic: string;
  topics: string[];
  paths: string[];
  text: string;
  tags: string[];
  updatedAt: string;
  waiting: boolean;
  status?: string;
}

export interface ExploreIndex {
  version: 2;
  items: ExploreItem[];
  counts: Record<ExploreGroup, number>;
  builtMs: number;
}

export type TraceVia = 'start' | 'recall' | 'rules' | 'act-rule' | 'guide' | 'read' | 'search';
export type TraceLevel = 'delivered' | 'opened' | 'cited';

export interface TraceItem {
  key: string | null;
  kind: string;
  title: string;
  topic?: string;
  via: TraceVia;
  why?: string;
  level: TraceLevel;
  at: string;
  tokens: number;
  times: number;
  quote?: string;
  quoteAt?: string;
  partial: boolean;
}

export interface ChatTrace {
  version: 2;
  id: string;
  title: string;
  turns: number;
  tokens: number;
  start?: { tokens: number; coreIds: string[]; at: string; partial: boolean; cancelled: boolean };
  items: TraceItem[];
  readMs: number;
}

export interface ChatList { version: 2; current: string | null; chats: { id: string; title: string; updatedAt: string }[] }

export interface RuleHistoryStep { eid: string; at: string; op: 'create' | 'replace' | 'edit' | 'revert' | 'same'; text: string; why: string; revertable: boolean }

export function useExplore() {
  const api = useApi();
  const on = useV2();
  return useQuery({
    queryKey: [...MEMORY_VIEW_KEY, 'explore'],
    queryFn: () => api.get<ExploreIndex>('/memory/explore'),
    enabled: on,
    refetchOnWindowFocus: true,
  });
}

export function useChats() {
  const api = useApi();
  const on = useV2();
  return useQuery({
    queryKey: [...MEMORY_VIEW_KEY, 'chats'],
    queryFn: () => api.get<ChatList>('/memory/chats'),
    enabled: on,
    refetchOnWindowFocus: true,
  });
}

/** The chat's trace follows the chat while Core is open: on focus and every 15 s while visible. */
export function useChatTrace(id: string | null) {
  const api = useApi();
  const on = useV2();
  return useQuery({
    queryKey: [...MEMORY_VIEW_KEY, 'chat', id],
    queryFn: () => api.get<ChatTrace>(`/memory/chats/${encodeURIComponent(id ?? '')}`),
    enabled: on && !!id,
    refetchOnWindowFocus: true,
    refetchInterval: () => pollMs(15_000),
    retry: false,
  });
}

/** A rule's card and its change history (`GET /api/learned/:id`, the cards' own read). */
export function useRuleDetail(id: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['learned', id ?? '', 'history'],
    queryFn: () => api.get<{ card: { id: string; text?: string; headline?: string }; history?: RuleHistoryStep[] }>(`/learned/${encodeURIComponent(id ?? '')}`),
    enabled: !!id,
  });
}

export function useRevertRule() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, eid }: { id: string; eid: string }) => api.post(`/learned/${encodeURIComponent(id)}/revert/${encodeURIComponent(eid)}`, {}),
    onSuccess: (_r, w) => {
      void queryClient.invalidateQueries({ queryKey: MEMORY_VIEW_KEY });
      void queryClient.invalidateQueries({ queryKey: ['learned', w.id] });
    },
  });
}
