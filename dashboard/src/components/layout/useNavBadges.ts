import { useEffect, useState } from 'react';
import { useAgentUnread } from '../../hooks/useAutomations';
import { useThesesSummary } from '../../hooks/useTheses';
import { useInstanceEvent } from '../../context/VaultContext';
import { useAppsWaiting } from '../../hooks/useAppsWaiting';
import { useAgentCapabilities } from '../../hooks/useAgentCapabilities';
import { AGENT_SURFACE_EXPANDED_EVENT, agentSurfaceSettings, onAgentSettings, readAgentSettings } from '../../lib/agentSettings';
import { PROJECT_ROLLUP_EVENT } from '../../lib/projectRollup';
import type { ProjectRollup } from '../sleepy/agentStatus';

/** Whether Chat is offered here, as the last project of this window to learn it was told. */
let lastDesktop = false;

/**
 * What the project's navigation shows beside its rows: the AI Team's unread, whether the
 * learning layer is off, whether Chat is offered, the live-chat rollup and whether the chat
 * overlay is open. Moved out of `Sidebar` unchanged, so the classic sidebar and
 * the new shell's `Rail` read ONE set of badges.
 */
export function useNavBadges() {
  // PROJECT-WIDE unread in the agents channel. The rail is the only place a
  // message is visible from another page, so without this an agent that fired
  // while the user was in Tasks is a thing they find out about tomorrow.
  // Per MACHINE, like every other thread read mark — a teammate reading it on
  // their laptop must not clear this badge here.
  // The count alone (C5): the whole feed is fetched only while the Agents page is open.
  const { data: agentFeed } = useAgentUnread();
  const agentUnread = agentFeed?.unread ?? 0;
  // Hypotheses is in the rail for everyone, on or off. It used to be hidden
  // while the learning layer was disabled, which made the layer undiscoverable
  // by exactly the people who had never turned it on: the page that explains it
  // and carries its enable button was only reachable once it was already
  // enabled. Off now reads as a dimmed item with an "off" tag, and the page
  // itself is the explainer + switch.
  // `=== false`, never `!enabled`: the field is undefined until the query
  // resolves, and a rail that says "off" for a beat before flipping to on is
  // worse than one that simply doesn't label it yet.
  const { data: thesesData } = useThesesSummary();
  const learningOff = thesesData?.enabled === false;
  // The Chat row shows under the SAME gate as the corner FAB — desktop, and the surface
  // enabled in Settings — so the rail never offers a launcher that opens nothing.
  const { data: caps } = useAgentCapabilities();
  const [chatEnabled, setChatEnabled] = useState<boolean>(() => agentSurfaceSettings(readAgentSettings()).enabled);
  useEffect(() => onAgentSettings((cfg) => setChatEnabled(agentSurfaceSettings(cfg).enabled)), []);
  // A project opened for the first time has not heard its own answer yet. Until it does the
  // rail keeps the window's last one (the same app, the same machine): dropping the Chat row for
  // those few frames moved every row under it up a slot and back (owner, 2026-11-22).
  if (caps) lastDesktop = !!caps.desktop;
  const showChat = (caps ? !!caps.desktop : lastDesktop) && chatEnabled;
  // Live chats in THIS project, and whether one of them wants you. The surface publishes the
  // rollup on change only; it starts at zero sessions, so a rail mounted with it never misses
  // a count that mattered.
  const [chatRollup, setChatRollup] = useState<{ live: number; waiting: number }>({ live: 0, waiting: 0 });
  useInstanceEvent<ProjectRollup>(PROJECT_ROLLUP_EVENT, (r) => setChatRollup({ live: r.live, waiting: r.waiting }));
  // While the overlay covers the page, Chat is where the user IS — one active row, not two.
  const [chatOpen, setChatOpen] = useState(false);
  useInstanceEvent<boolean>(AGENT_SURFACE_EXPANDED_EVENT, (open) => setChatOpen(open === true));
  // Apps: a dot when something from a person this account works with waits (K1, S2).
  const appsWaiting = useAppsWaiting();
  return { agentUnread, learningOff, showChat, chatRollup, chatOpen, appsWaiting };
}
