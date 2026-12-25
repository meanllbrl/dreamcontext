import { homedir } from 'node:os';
import { notifyViaBundle, NOTIFY_SOUND_OK } from '../automations/notifier.js';

/**
 * Threads Priority push, the core (plan threads C8, Decision 11). The server's post write (the
 * `thread-post` verb) is the ONLY caller: a post file written any other way never rings.
 *
 * One desktop banner and one phone push, each naming the author and "Priority" and NEVER the
 * title or the body (a banner shows on a locked screen). The phone half is a sink the server wires
 * (`setThreadPrioritySink`, to `PushNotifier.pushThreadPriority`), which honours the exposed-vault
 * filter itself.
 */

export interface ThreadPriorityPush {
  /** The vault the post was written in (a global agent's: the vault it runs in). */
  vault: string;
  /** The author's display name. */
  author: string;
  /** The author's posts folder: `_super`, or a member's slug (the phone draws its face). */
  slug?: string;
  /** The post, so a phone rung later knows whether he read it meanwhile. */
  ref?: string;
}

/** The phone push: returns how many devices it targeted. */
export type ThreadPrioritySink = (p: ThreadPriorityPush) => number | void;

let sink: ThreadPrioritySink | null = null;

/** Wire (or, with null, unwire) the phone push. */
export function setThreadPrioritySink(fn: ThreadPrioritySink | null): void {
  sink = fn;
}

export interface NotifyPriorityDeps {
  home?: string;
  /** Tests: the desktop banner. */
  banner?: (title: string, body: string, home: string) => boolean;
}

const oneLine = (s: string): string => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

/**
 * Fire one banner and one phone push for a Priority post. Never throws; returns what went out.
 * Text: the author's name as the title, "Priority" as the body.
 */
export function notifyPriorityPost(p: ThreadPriorityPush, deps: NotifyPriorityDeps = {}): { banner: boolean; phone: number } {
  const home = deps.home ?? homedir();
  const author = oneLine(p?.author) || 'Threads';
  const vault = oneLine(p?.vault);
  let banner = false;
  try {
    banner = (deps.banner ?? ((t, b, h) => notifyViaBundle(t, b, h, { sound: NOTIFY_SOUND_OK })))(author, 'Priority', home);
  } catch { banner = false; }
  let phone = 0;
  if (sink && vault) {
    try { phone = Number(sink({ vault, author, ...(p.slug ? { slug: p.slug } : {}), ...(p.ref ? { ref: p.ref } : {}) })) || 0; } catch { phone = 0; }
  }
  return { banner, phone };
}
