/**
 * The Slack side's real neighbours (slack-uye-botlari C3): the ingress listener, the lease
 * keeper's Slack host, the Mac banner, and the routes' host hooks. Desktop only (started after the
 * Telegram hub, whose room runner every carrier shares).
 */
import { notifyViaBundle } from '../../lib/automations/notifier.js';
import { readSlackConfig } from '../../lib/slack/store.js';
import { slackHostKey } from '../../lib/slack/config-token.js';
import type { SlackHostView } from '../../lib/slack/contract.js';
import type { LeaseKeeper } from '../../lib/handsfree/mac/lease-keeper.js';
import { macSession } from '../routes/handsfree-mac.js';
import { configureSlackHost } from '../routes/slack.js';
import type { TelegramHub } from '../telegram/hub.js';
import { slackHubs, startSlackHubs, stopSlackHubs } from './hub.js';
import { SlackIngress, setSlackIngress, slackIngress } from './ingress.js';

function keeperOrNull(): LeaseKeeper | null {
  try { return macSession().leaseKeeper(); } catch { return null; }
}

export async function startSlackSide(tg: TelegramHub): Promise<void> {
  const ingress = new SlackIngress({ hub: () => slackHubs() });
  await ingress.start();
  setSlackIngress(ingress);
  const keeper = keeperOrNull();
  const want = (on: boolean): void => {
    if (!keeper) return;
    let key: string;
    try { key = slackHostKey(); } catch { return; }
    void keeper.setSlack(on ? { key, port: ingress.port, setProbeNonce: (n) => ingress.setProbeNonce(n) } : null).catch(() => undefined);
  };
  const view = (): SlackHostView => {
    if (!keeper || !keeper.available()) return { available: false, up: false, why: 'no_address' };
    const s = keeper.slackHost();
    return { available: true, up: s.up, why: s.up ? null : (s.refused ? 'refused' : 'starting') };
  };
  configureSlackHost({ view, want });
  startSlackHubs(tg, {
    host: () => keeper?.slackHost().host ?? null,
    notify: (title, body) => { try { notifyViaBundle(title, body); } catch { /* no banner */ } },
  });
  // Wanted from the moment the configuration token is saved until Disconnect.
  if (readSlackConfig().config?.cfg) want(true);
}

export function stopSlackSide(): void {
  stopSlackHubs();
  configureSlackHost(null);
  const i = slackIngress();
  setSlackIngress(null);
  void i?.stop();
}
