import { signalsOf, type SuperSignal } from '../lib/super/signals.js';
import { applySignal } from '../lib/super/proactive.js';
import { keyOfRef, readSuperState, superOfChild } from '../lib/super/store.js';
import { noteChildBrowserCall, superSanitizeOpts, writeSuper } from '../lib/super/inbox.js';
import { validateSuperWebUrl } from '../lib/super/web-url.js';
import { ownedLoopbackPorts } from './owned-ports.js';
import { openAgentTab } from './panel-browser.js';
import { dirname } from 'node:path';

/**
 * The server's eye on a chat's output for the Super Agent's stage (jarvis plan r9, §3 S1-S2).
 * Installed on EVERY chat process that is not the super chat itself: a delegated child is not
 * registered as one when its process starts (the window confirms the delegation after), and an
 * adopted child ran long before the hand-over. So each frame first asks, from memory, whether
 * this chat is a super child right now; a chat that is not returns at once.
 *
 * A signal becomes a card edit (`applySignal`, the noise rules live there) written only when it
 * changes the record. Browser calls come in bursts: one look per child per BROWSER_LOOK_MS.
 */

const BROWSER_LOOK_MS = 2_000;

export interface SuperSignalObserver {
  observe(frame: Record<string, unknown>): void;
}

/** The app closed this child's dev server: its site card leaves the stage as if the child had dropped its pin. */
export function noteDevServerClosed(chatId: string): void {
  const root = keyOfRef(superOfChild(chatId));
  if (!root) return;
  void (async () => {
    const probe = JSON.parse(JSON.stringify(await readSuperState(root, superSanitizeOpts())));
    if (!applySignal(probe, chatId, { kind: 'devserver-drop' }, Date.now())) return;
    await writeSuper(root, (s) => { applySignal(s, chatId, { kind: 'devserver-drop' }, Date.now()); });
  })().catch(() => { /* the card stays; the child drops it itself */ });
}

export function createSuperSignalObserver(chatRegistryId: string, browserServer: string | null): SuperSignalObserver {
  let lastBrowserLook = 0;
  let chain: Promise<void> = Promise.resolve();
  /** Addresses this child already opened as a tab: a pin repeated in a later message (or one the
   *  owner closed) never opens it again. */
  const tabbed = new Set<string>();
  /**
   * The main Super's child pinned a dev server: it opens as a tab of the owner's panel browser,
   * not a web card (owner 2026-11-27). Same gate as a card: the Super holds the screen and this
   * chat is its child. A browser that cannot start falls back to the card.
   */
  const openTab = (contextRoot: string, url: string): void => {
    if (tabbed.has(url)) return;
    tabbed.add(url);
    chain = chain.then(async () => {
      const cur = await readSuperState(contextRoot, superSanitizeOpts());
      if (!cur.enabled || !Object.prototype.hasOwnProperty.call(cur.children, chatRegistryId)) { tabbed.delete(url); return; }
      const r = await openAgentTab(dirname(contextRoot), url, { show: false });
      if (!r.ok) {
        tabbed.delete(url);
        await writeSuper(contextRoot, (s) => { applySignal(s, chatRegistryId, { kind: 'devserver', url }, Date.now()); });
      }
    }).catch(() => { tabbed.delete(url); });
  };
  const apply = (root: string, signals: SuperSignal[]): void => {
    chain = chain.then(async () => {
      const cur = await readSuperState(root, superSanitizeOpts());
      const probe = JSON.parse(JSON.stringify(cur));
      const now = Date.now();
      if (!signals.map((sig) => applySignal(probe, chatRegistryId, sig, now)).some(Boolean)) return;
      await writeSuper(root, (s) => { for (const sig of signals) applySignal(s, chatRegistryId, sig, Date.now()); });
    }).catch(() => { /* the next frame tries again */ });
  };
  return {
    observe(frame) {
      const ref = superOfChild(chatRegistryId);
      const root = keyOfRef(ref);
      if (!root || !ref) return;
      const raw = signalsOf(frame, browserServer);
      if (!raw.length) return;
      const signals: SuperSignal[] = [];
      for (const sig of raw) {
        if (sig.kind === 'browser') {
          noteChildBrowserCall(chatRegistryId);
          const now = Date.now();
          if (now - lastBrowserLook < BROWSER_LOOK_MS) continue;
          lastBrowserLook = now;
          signals.push(sig);
        } else if (sig.kind === 'devserver') {
          // The super `web` rule, with this process's own ports refused at this moment.
          const w = validateSuperWebUrl(sig.url, ownedLoopbackPorts());
          if (w.ok && w.kind === 'url') {
            if (ref.superId === 'main') openTab(ref.root, w.href);
            else signals.push({ kind: 'devserver', url: w.href });
          }
        } else {
          signals.push(sig);
        }
      }
      if (signals.length) apply(root, signals);
    },
  };
}
