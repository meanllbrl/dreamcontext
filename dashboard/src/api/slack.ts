import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { isDesktop } from '../lib/desktop';
import { pollMs } from '../lib/windowActivity';
import type { SlackAppView, SlackAgent, SlackChannel } from '../../../src/lib/slack/contract.js';

/**
 * Settings › Slack, a member's Slack section and the routine dialog's places (slack-izin-profili
 * C3, C5): every Slack route the window calls, in ONE place. Shapes mirror
 * `src/server/routes/slack.ts`. No route ever returns a token: the two keys go out once in the
 * save POST and the page drops them as soon as it answers.
 *
 * A change that lets an agent answer more (save the keys, confirm the pairing, switch an agent
 * ON, tick a channel) goes with the owner key (`ownerPost`); one that narrows (OFF, untick,
 * disconnect) and minting a pairing code go with the page's own headers.
 */

export type { SlackAppView, SlackAgent, SlackChannel };

/** The socket's state as the hub reports it ('idle' = no hub or nothing saved yet). */
export type SlackState = 'idle' | 'connecting' | 'open' | 'down' | 'disabled' | 'bad_token' | 'stopped';

export interface SlackStatus {
  app: SlackAppView | null;
  tamper: boolean;
  state: SlackState;
  /** The channels the app is in; null when it is not connected or Slack could not list them. */
  channels: SlackChannel[] | null;
  manifestLink: string;
  /** The app's name in Slack, how people mention it. */
  appName: string;
  /** Present with `?target=`: the agent asked about and whether it has its Telegram bot. */
  target?: string;
  bot?: boolean;
}

export interface SlackPairingStart { pairingId: string; code: string; expiresAt: number }
export interface SlackPairingPreview {
  pending: { userId: string; label: string; teamName: string } | null;
  /** The minted code is still valid (not used, not expired). */
  live: boolean;
}

export interface RoutineTargets {
  groups: { chatId: number; title: string; bot: string }[];
  /** null: the app is connected but Slack's channel list could not be read right now. */
  channels: SlackChannel[] | null;
}

/** The Super's key in the app's agents (its Telegram binding's target). */
export const SUPER_TARGET = 'super';

const enc = encodeURIComponent;

export function slackRoutes(api: ReturnType<typeof useApi>) {
  return {
    status: (target?: string) => api.get<SlackStatus>(`/slack${target ? `?target=${enc(target)}` : ''}`),
    saveKeys: (botToken: string, appToken: string) => api.ownerPost<{ ok: true; app: SlackAppView }>('/slack/tokens', { botToken, appToken }),
    mintPairing: () => api.post<SlackPairingStart>('/slack/pairing', {}),
    pairing: (id: string) => api.get<SlackPairingPreview>(`/slack/pairing/${enc(id)}`),
    confirmPairing: (id: string, userId: string) => api.ownerPost<{ ok: true; ownerLabel: string }>(`/slack/pairing/${enc(id)}/confirm`, { userId }),
    switchAgent: (target: string, on: boolean) => {
      const body = { target, on };
      return on ? api.ownerPost<{ ok: true; agent: SlackAgent }>('/slack/agent', body) : api.post<{ ok: true; agent: SlackAgent }>('/slack/agent', body);
    },
    tickChannel: (target: string, channel: string, tick: boolean) => {
      const body = { target, channel, tick };
      return tick ? api.ownerPost<{ ok: true; agent: SlackAgent }>('/slack/agent', body) : api.post<{ ok: true; agent: SlackAgent }>('/slack/agent', body);
    },
    disconnect: () => api.post<{ ok: true }>('/slack/disconnect', {}),
    targets: () => api.get<RoutineTargets>('/slack/targets'),
  };
}

export const SLACK_KEY = ['slack'] as const;

/** The app, its socket and its channels; `target` adds whether that agent has its Telegram bot. */
export function useSlackStatus(target?: string) {
  const api = useApi();
  return useQuery({
    queryKey: [...SLACK_KEY, 'status', target ?? ''],
    queryFn: () => slackRoutes(api).status(target),
    retry: 0,
    enabled: isDesktop(),
    // The socket connects and drops on its own; the page follows it.
    refetchInterval: () => pollMs(5_000),
  });
}

/** The places a routine's result can go (the routine dialog). */
export function useRoutineTargets(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: [...SLACK_KEY, 'targets'],
    queryFn: () => slackRoutes(api).targets(),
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

/** The agent that owns a channel, or null (one channel, one agent). */
export function ownerOfChannel(app: SlackAppView | null | undefined, channel: string): string | null {
  for (const [target, a] of Object.entries(app?.agents ?? {})) if (a.channels.some((c) => c.id === channel)) return target;
  return null;
}
