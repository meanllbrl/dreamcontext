/**
 * An agent's OWN installed Slack app: the project's Super (`super`) or a member (its slug; a global
 * member's app lives in the `global` scope). The one lookup behind a post to a channel, the run's
 * SLACK note and the stop on the owner's Slack connector. Null when the agent has none (or its store
 * cannot be read): it then works as if Slack agents did not exist.
 */
import { homedir } from 'node:os';
import { memberScope } from '../agents/scope.js';
import { scopeOfContextRoot } from '../telegram/config.js';
import type { SlackAgentApp } from './contract.js';
import { readSlackApps } from './store.js';

export interface OwnSlackApp { scope: string; target: string; app: SlackAgentApp }

export function ownSlackApp(contextRoot: string, target: string, home: string = homedir()): OwnSlackApp | null {
  try {
    const scope = target !== 'super' && memberScope(contextRoot, target, home) === 'global' ? 'global' : scopeOfContextRoot(contextRoot);
    const app = readSlackApps(scope, home).apps?.agents[target];
    return app?.state === 'installed' ? { scope, target, app } : null;
  } catch { return null; }
}
