import { useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApiClient } from '../../../api/client';
import { kindsOfEndpoints, onKindsMoved } from '../../../lib/changeFeedHub';
import { GLOBAL_TEAM_VAULT } from '../../../lib/openAgents';
import { pollMs, useWindowActivity } from '../../../lib/windowActivity';
import type { SuperMemberSummary } from '../../../lib/superTypes';
import { readMemberHeld, readMemberSummaries } from './memberStageModel';

type Member = SuperMemberSummary & { pending: number };
interface MemberFacts { members: Member[]; held: string[] }

const NONE: Member[] = [];
const NO_HELD: string[] = [];

const MEMBER_POLL_MS = 15_000;
const MEMBER_KINDS = kindsOfEndpoints('/agent/sessions');

/**
 * Who wakes the member read (plan yeniden-indirme-kok W2): in a shown window the change hub,
 * which already asks every 5 s, re-reads it when one of `/agent/sessions`'s kinds moves; in a
 * hidden one (the hub does not ask there) and for the Global team's machine vault (not a
 * registry name, so `/api/changes` never answers for it) the 15 s timer, as before.
 */
export function memberPollDriver(visible: boolean, vault: string | null): 'hub' | 'timer' {
  return visible && !!vault && vault !== GLOBAL_TEAM_VAULT ? 'hub' : 'timer';
}

/** The one read of `GET /agent/sessions?summary=1` both hooks below read (one query key). */
function useMemberFacts(api: ApiClient, vault: string | null, enabled: boolean): MemberFacts | undefined {
  const qc = useQueryClient();
  const driver = memberPollDriver(useWindowActivity().visible, vault);
  const on = enabled && !!vault;
  const queryKey = useMemo(() => ['super-member-summaries', vault ?? ''], [vault]);
  useEffect(() => {
    if (!on || driver !== 'hub') return undefined;
    // While the hub is absent or failing, onKindsMoved's own fallback keeps the 15 s cadence.
    return onKindsMoved(MEMBER_KINDS, vault, () => { void qc.refetchQueries({ queryKey, exact: true }); }, MEMBER_POLL_MS);
  }, [on, driver, vault, qc, queryKey]);
  return useQuery({
    queryKey,
    queryFn: async (): Promise<MemberFacts> => {
      const raw = await api.get<unknown>('/agent/sessions?summary=1');
      return { members: readMemberSummaries(raw), held: readMemberHeld(raw) };
    },
    enabled: on,
    refetchInterval: driver === 'timer' ? pollMs(MEMBER_POLL_MS) : false,
    // Main's waiting work must start a cold member even while this window is in the background
    // (end review M3): react-query pauses an interval in a hidden tab unless told otherwise.
    refetchIntervalInBackground: true,
    staleTime: 5_000,
  }).data;
}

/**
 * This project's members as `GET /agent/sessions?summary=1` names them (plan-r10 1, 1d): what the
 * stage needs to start a cold member (`pending`), show the approval band (`approval`) and a global
 * member's project chip (`global`). The drawer reads the same route on its own.
 */
export function useMemberSummaries(api: ApiClient, vault: string | null, enabled: boolean): Member[] {
  return useMemberFacts(api, vault, enabled)?.members ?? NONE;
}

/**
 * Every session the project's member Supers hold (their own chats, their children, former ones),
 * from the server's records. A window reads only main's record at load and a member's only when it
 * opens it, so without this a restored tab of a member's helper is homed in a chat window (field
 * 2026-11-18). The same array until the poll answers something new; null until it first answers.
 */
export function useMemberHeldSessions(api: ApiClient, vault: string | null, enabled: boolean): readonly string[] | null {
  return useMemberFacts(api, vault, enabled)?.held ?? null;
}

/** An empty held list that keeps its identity across renders. */
export const NO_HELD_IDS: readonly string[] = NO_HELD;

/**
 * Which member-held list homes the sessions: the poll's once it has answered (it follows members
 * coming and going), else the one the roster read carried with the tabs. A poll that fails keeps
 * its last answer, so a reconnect never empties the list a window already had.
 */
export function heldUntilPolled(polled: readonly string[] | null, fromRoster: readonly string[]): readonly string[] {
  return polled ?? fromRoster;
}
