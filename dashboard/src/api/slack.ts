import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { isDesktop } from '../lib/desktop';
import { pollMs } from '../lib/windowActivity';
import type { SlackAgentStatus, SlackChannel, SlackHostView, SlackStatusView } from '../../../src/lib/slack/contract.js';

/**
 * Settings › Slack, a member's Slack section and the routine dialog's places (slack-uye-botlari
 * C4 O2): every Slack route the window calls, in ONE place. Shapes mirror
 * `src/server/routes/slack.ts`. No route ever returns a token: the configuration token pair goes
 * out once in the save POST and the page drops it as soon as it answers.
 *
 * Every change (save the token, Add to Slack, mute or unmute a channel, Remove from Slack,
 * Disconnect) goes with the owner key (`ownerPost`).
 */

export type { SlackAgentStatus, SlackChannel, SlackHostView, SlackStatusView };

export interface RoutineTargets {
  groups: { chatId: number; title: string; bot: string }[];
  /** The routine agent's own channels; null: it is in Slack but the list could not be read right now. */
  channels: SlackChannel[] | null;
  /** The agent asked about and whether it has its own app in Slack. */
  agent?: string;
  inSlack?: boolean;
}

/** The Super's key among the agents. */
export const SUPER_TARGET = 'super';

const enc = encodeURIComponent;

export function slackRoutes(api: ReturnType<typeof useApi>) {
  return {
    status: () => api.get<SlackStatusView>('/slack'),
    saveConfig: (access: string, refresh: string) => api.ownerPost<{ ok: true }>('/slack/config', { access, refresh }),
    /** Creates the agent's app when it has none and returns Slack's Allow page. */
    add: (target: string) => api.ownerPost<{ ok: true; url: string }>('/slack/add', { target }),
    mute: (target: string, channel: string, muted: boolean) => api.ownerPost<{ ok: true }>('/slack/mute', { target, channel, muted }),
    remove: (target: string) => api.ownerPost<{ ok: true }>('/slack/remove', { target }),
    disconnect: () => api.ownerPost<{ ok: true }>('/slack/disconnect', {}),
    /** Try again: the Slack address starts anew now; the answer is its state. */
    retryHost: () => api.ownerPost<{ host: SlackHostView }>('/slack/host/retry', {}),
    targets: (target?: string) => api.get<RoutineTargets>(`/slack/targets${target ? `?target=${enc(target)}` : ''}`),
  };
}

export const SLACK_KEY = ['slack'] as const;

/** The Mac's Slack connection and this project's agents in Slack. */
export function useSlackStatus() {
  const api = useApi();
  return useQuery({
    queryKey: [...SLACK_KEY, 'status'],
    queryFn: () => slackRoutes(api).status(),
    retry: 0,
    enabled: isDesktop(),
    // An Allow pressed in the browser and the Slack address coming up land on their own.
    // While the Slack address is on its way its steps move every few seconds.
    refetchInterval: (q) => pollMs(q.state.data?.connected && !q.state.data.host.up && q.state.data.host.available ? 2_000 : 5_000),
  });
}

/** The places a routine's result can go (the routine dialog); `target` = the routine's agent. */
export function useRoutineTargets(enabled = true, target?: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: [...SLACK_KEY, 'targets', target ?? ''],
    queryFn: () => slackRoutes(api).targets(target ?? undefined),
    retry: 0,
    enabled: enabled && isDesktop(),
    staleTime: 30_000,
  });
}

/** Refetches the Slack state; the promise settles when the new state has landed (a control
 *  stays busy until then, so it never re-enables on the copy from before its own change). */
export function useInvalidateSlack(): () => Promise<void> {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: SLACK_KEY }).catch(() => undefined);
}

/** One agent's record, or null (not in Slack yet). */
export function agentOf(s: SlackStatusView | undefined, target: string): SlackAgentStatus | null {
  return s?.agents.find((a) => a.target === target) ?? null;
}

/** The other installed agents that are in a channel too (the "also Atlas, Conor" chip). */
export function othersIn(s: SlackStatusView | undefined, channel: string, target: string): SlackAgentStatus[] {
  return (s?.agents ?? []).filter((a) => a.target !== target && a.state === 'installed' && (a.channels ?? []).some((c) => c.id === channel));
}

/** Slack's own link that opens an app (its bot) in the Slack app or the browser. */
export const slackAppLink = (appId: string) => `https://slack.com/app_redirect?app=${enc(appId)}`;

/** Slack's page listing the apps and the configuration tokens. */
export const SLACK_APPS_PAGE = 'https://api.slack.com/apps';
