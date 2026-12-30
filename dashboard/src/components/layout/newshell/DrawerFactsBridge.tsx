import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi, useInstanceEvent } from '../../../context/VaultContext';
import { useAgents } from '../../../hooks/useAgents';
import { useAgentFeed, useAutomations } from '../../../hooks/useAutomations';
import { identitiesOf, membersOf } from '../../../hooks/useDrawerProjects';
import { AGENT_SURFACE_EXPANDED_EVENT } from '../../../lib/agentSettings';
import { DRAWER_SURFACE_EVENT, type DrawerSurfaceState } from '../../../lib/drawerIntents';
import { onWindowActivity } from '../../../lib/windowActivity';
import { startPulsedPoll, type PulsedPoll } from '../../../lib/pulsedPoll';
import { buildRoster, ekipPulseKey, type EkipSummary, type TeamAgent } from '../../aiteam/teamModel';
import { useVaultSuperRecords } from '../../sleepy/super/superRecordStore';
import { publishServerUnread, rereadOnMemberSeen } from '../../sleepy/super/superUnreadStore';
import { DRAWER_POLL_MS, headlessRowsOf, type DrawerFacts } from './drawerModel';
import { kindsOfEndpoints, onKindsMoved } from '../../../lib/changeFeedHub';

/** What the drawer rows read: the summary, the roster and the routines (W2 C10). */
const DRAWER_KINDS = kindsOfEndpoints('/agent/sessions', '/agents', '/automations', '/automations/threads');

/**
 * Facts up (D5): what the window's chat drawer shows under this project. Mounted in every
 * new-shell `ProjectInstance`, beside `RollupBridge` and before `AgentSurface`, so its listener
 * is in place before the surface's first ring. Published for hidden instances too: the drawer
 * lists every project, not just the one on screen.
 *
 * The Ekip row (plan-r10 1d) reads `GET /agent/sessions?summary=1` `members` (owner and routine
 * work only, counted on the server) and the agents' names and faces. The headless roster
 * (`buildRoster`) is kept only for in-flight headless `team` jobs and a routine's question.
 * While the drawer is on screen a move of the kinds it reads re-reads them (the change hub; the
 * 15 s cadence only while the hub is absent or failing). Renders nothing.
 */
export function DrawerFactsBridge({ vault, drawerVisible, onFacts }: {
  vault: string;
  drawerVisible: boolean;
  onFacts?: (vault: string, facts: DrawerFacts) => void;
}) {
  const api = useApi();
  const agentsQ = useAgents();
  const automationsQ = useAutomations();
  const agentsRef = useRef(agentsQ.refetch);
  agentsRef.current = agentsQ.refetch;
  const automationsRef = useRef(automationsQ.refetch);
  automationsRef.current = automationsQ.refetch;
  const { data: feed } = useAgentFeed();
  const team = useMemo(
    () => headlessRowsOf(buildRoster((agentsQ.data ?? []) as TeamAgent[], automationsQ.data ?? [], feed)),
    [agentsQ.data, automationsQ.data, feed],
  );
  const identities = useMemo(() => identitiesOf(agentsQ.data ?? []), [agentsQ.data]);
  const [members, setMembers] = useState<EkipSummary[] | undefined>(undefined);
  // The set of agents: a member made or deleted re-reads the summary at once, so a deleted member
  // leaves the Team list with the delete, not at the next change answer.
  const agentSet = useMemo(() => (agentsQ.data ?? []).map((a) => a.slug).sort().join('\n'), [agentsQ.data]);
  // The project's Super records as pushed live: an owner answer closes its item (and main's
  // mirror) there first, and the summary is re-read at once, never at the next poll.
  const records = useVaultSuperRecords(vault);
  const pulse = useMemo(() => ekipPulseKey(records), [records]);
  const poller = useRef<PulsedPoll | null>(null);
  useEffect(() => {
    const p = startPulsedPoll(
      (current) => api.get<{ members?: unknown; mainUnread?: unknown }>('/agent/sessions?summary=1').then((summary) => {
        if (!current()) return;
        setMembers(membersOf(summary));
        // Main Super's count, the server's one rule (okunmadi-sayisi C8); absent from an older server.
        publishServerUnread(vault, typeof summary?.mainUnread === 'number' ? summary.mainUnread : null);
      }),
      // No timer: a counted reply is written to the Super's read marks (`state/.super`), so it moves
      // the `super` kind and `offMoves` below re-reads, whether or not the project's pane is mounted.
      () => null,
    );
    poller.current = p;
    // While the drawer shows, a move of what the rows read re-reads them (this tab may be hidden,
    // so its query client is not settled by the hub: the roster queries are refetched here too).
    const offMoves = drawerVisible
      ? onKindsMoved(DRAWER_KINDS, vault, () => { p.poke(); void agentsRef.current(); void automationsRef.current(); }, DRAWER_POLL_MS)
      : () => undefined;
    // Back in front: read at once (plan r4 D8), a member's answer may have landed meanwhile.
    const offFocus = onWindowActivity((next, prev) => { if (next.focused && !prev.focused) p.poke(); });
    // A member's stage was just read: its number on the row goes now, not 15 s later.
    const offSeen = rereadOnMemberSeen(vault, () => p.poke());
    return () => { p.stop(); if (poller.current === p) poller.current = null; offFocus(); offSeen(); offMoves(); };
  }, [api, drawerVisible, agentSet, vault]);
  // The server count dies with the reader that keeps it fresh: an evicted or closed project falls
  // back to its pane's count (none), never a stale number on the drawer, rail or tabs.
  useEffect(() => () => publishServerUnread(vault, null), [vault]);
  const firstPulse = useRef(true);
  useEffect(() => {
    // The mount's own read already covers the first key.
    if (firstPulse.current) { firstPulse.current = false; return; }
    poller.current?.poke();
  }, [pulse]);
  const [surface, setSurface] = useState<DrawerSurfaceState>({ superSelected: false });
  const [chatOpen, setChatOpen] = useState(false);
  useInstanceEvent<DrawerSurfaceState>(DRAWER_SURFACE_EVENT, (s) => { if (s) setSurface(s); });
  useInstanceEvent<boolean>(AGENT_SURFACE_EXPANDED_EVENT, (open) => setChatOpen(open === true));

  // Primitive keys: arrays rebuilt with the same rows must not re-render the window.
  const teamKey = team.map((m) => `${m.slug}:${m.status}:${m.superOnly ? 1 : 0}:${m.preview ?? ''}`).join('|');
  const ekipKey = JSON.stringify([members ?? null, identities]);
  const windowsKey = JSON.stringify([surface.activeWindowId, surface.windows, surface.shown, surface.member, surface.superMarks, surface.chats, surface.activeChatId, surface.memberWaits ?? null, !!surface.terminal]);
  useEffect(() => {
    onFacts?.(vault, {
      ...(surface.superOn !== undefined ? { superOn: surface.superOn } : {}),
      superSelected: surface.superSelected, chatOpen, team,
      ...(members ? { members, identities } : {}),
      ...(surface.windows ? { windows: surface.windows, activeWindowId: surface.activeWindowId } : {}),
      ...(surface.shown ? { shown: surface.shown } : {}),
      ...(surface.member ? { member: surface.member } : {}),
      ...(surface.superMarks ? { superMarks: surface.superMarks } : {}),
      ...(surface.chats ? { chats: surface.chats } : {}),
      ...(surface.activeChatId ? { activeChatId: surface.activeChatId } : {}),
      ...(surface.terminal ? { terminal: true as const } : {}),
      // What main's record holds for each member: a refusal or a stalled job the member's own
      // summary never reports still reaches the side menu's red count.
      ...(surface.memberWaits ? { waits: surface.memberWaits } : {}),
    });
    // `team`, the members and the windows are read through their keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault, onFacts, surface.superOn, surface.superSelected, chatOpen, teamKey, ekipKey, windowsKey]);
  return null;
}
