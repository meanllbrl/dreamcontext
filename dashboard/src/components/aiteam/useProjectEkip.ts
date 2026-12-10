import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi, useVaultId } from '../../context/VaultContext';
import { useAgents } from '../../hooks/useAgents';
import { identitiesOf, membersOf } from '../../hooks/useDrawerProjects';
import { onWindowActivity } from '../../lib/windowActivity';
import { startPulsedPoll, type PulsedPoll } from '../../lib/pulsedPoll';
import { buildEkip, ekipPulseKey, memberWaitCounts, projectEkip, type EkipMember, type EkipSummary } from './teamModel';
import { useVaultSuperRecords } from '../sleepy/super/superRecordStore';
import { fetchSuperState } from '../sleepy/super/superApi';
import { rereadOnMemberSeen } from '../sleepy/super/superUnreadStore';
import { DRAWER_POLL_MS } from '../layout/newshell/drawerModel';
import { kindsOfEndpoints, onKindsMoved } from '../../lib/changeFeedHub';

/** What the Ekip list reads: the sessions summary and the Super's state. */
const EKIP_KINDS = kindsOfEndpoints('/agent/sessions', '/super');

/**
 * This project's Ekip rows as the side menu draws them (plan ai-team-alt-ekranlar, Decision 3):
 * `GET /agent/sessions?summary=1` members + what each member has waiting in the Super's queue,
 * folded by `buildEkip`. The classic rail's Team row and the Team window's list read the SAME
 * rows, so the list's marks always add up to the row's mark.
 */
export function useProjectEkip(): EkipMember[] {
  const api = useApi();
  const { vault: vaultId } = useVaultId();
  const agentsQ = useAgents();
  const [summaries, setSummaries] = useState<EkipSummary[] | undefined>(undefined);
  // What each member has waiting in main's record (its mirrors, its routines): the red count
  // counts every item, not just the summary's one `asking` (a refused or stalled job is there only).
  const [waits, setWaits] = useState<Record<string, number>>({});

  // The project's Super records as pushed live (`ekipPulseKey`): an owner answer re-reads both at
  // once, so the row leaves red with his answer, never at the next poll.
  const records = useVaultSuperRecords(vaultId);
  const pulse = useMemo(() => ekipPulseKey(records), [records]);
  const poller = useRef<PulsedPoll | null>(null);
  useEffect(() => {
    const p = startPulsedPoll(
      (current) => Promise.all([
        api.get<{ members?: unknown }>('/agent/sessions?summary=1').then(
          (s) => { if (current()) setSummaries(membersOf(s)); },
          () => { /* the last answer stays */ },
        ),
        // Unreadable (null): the last counts stay, like the summary's.
        fetchSuperState(api).then((st) => { if (current() && st) setWaits(memberWaitCounts(st.enabled ? st.queue : [])); }),
      ]),
      () => null,
    );
    poller.current = p;
    // A move of the summary's or the Super record's kinds re-reads both (W2 C10), no timer.
    const offMoves = onKindsMoved(EKIP_KINDS, vaultId, () => p.poke(), DRAWER_POLL_MS);
    // Back in front: read at once (plan r4 D8).
    const offFocus = onWindowActivity((next, prev) => { if (next.focused && !prev.focused) p.poke(); });
    // A member's stage was just read: its number in the list goes now, not at the next poll.
    const offSeen = rereadOnMemberSeen(vaultId, () => p.poke());
    return () => { p.stop(); if (poller.current === p) poller.current = null; offFocus(); offSeen(); offMoves(); };
  }, [api, vaultId]);
  const firstPulse = useRef(true);
  useEffect(() => {
    // The mount's own read already covers the first key.
    if (firstPulse.current) { firstPulse.current = false; return; }
    poller.current?.poke();
  }, [pulse]);

  const all = useMemo(() => buildEkip(summaries, identitiesOf(agentsQ.data ?? []), [], waits), [summaries, agentsQ.data, waits]);
  // Always the project in view: it counts a global member's approval.
  return useMemo(() => projectEkip(all, true), [all]);
}
