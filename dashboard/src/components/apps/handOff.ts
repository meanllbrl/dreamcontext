import { preparePrompt } from '../../lib/agentPrompt';
import { requestDelegateAgent } from '../../lib/delegateAgent';
import { loadPart } from '../../lib/parts';
import type { askAgent as AskAgent } from './askAgent';

/**
 * A job handed to Claude (app-ux-genel K6): Share, Publish the update, Let Claude set it up and the
 * after-install settings each open a NEW chat tab named for the job, sent at once and brought to
 * the front. Never a prefill into whatever chat is open: that landed differently every time and
 * waited unsent. Resolves false when no chat could start (the caller says so where he clicked).
 *
 * Its own module (telefon-kucuk-paket C2): the phone's App cards need it, never the composer that
 * `askAgent` prefills.
 */
export async function handOff(bus: EventTarget, vault: string, title: string, line: string, opts: { reuse?: boolean } = {}): Promise<boolean> {
  const pp = await preparePrompt(vault, line);
  return requestDelegateAgent(bus, { title, prompt: pp.inline, promptToken: pp.token, bypass: false, reveal: true, ...(opts.reuse ? { reuse: true } : {}) });
}

/**
 * `askAgent` through the `appAsk` part (it reaches the composer): a tap, so a failed load reloads
 * the page once. On the desk the part is registered and this runs in the same tick.
 */
export function askAgentSoon(...args: Parameters<typeof AskAgent>): void {
  void loadPart('appAsk', { tapped: true }).then((m) => m.askAgent(...args), (err: unknown) => {
    console.warn('[apps] could not load the ask:', err);
  });
}
