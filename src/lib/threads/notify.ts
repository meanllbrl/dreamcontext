import { homedir } from 'node:os';
import { notifyViaBundle, NOTIFY_SOUND_OK } from '../automations/notifier.js';
import { readThreadDetail } from './feed.js';

/**
 * What rings from Threads (plan threads C8, Decision 11; owner 26 Dec). Two things only: a Priority
 * post (the poster's own mark: a plan that waits for his yes, something broken, a deadline today) and
 * an agent's answer to something he wrote there. Every other post only counts as unread. Callers:
 * the server's post write (the `thread-post` verb) and {@link ringPriorityPost} for a run's post; a
 * post file written any other way never rings.
 *
 * A Priority post is one desktop banner and one phone push, each naming the author and NEVER the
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

/** The words of a Priority post's notice on the Mac. */
export const NEEDS_YOU = 'Needs you in Threads';

/** Posts already rung by this process. */
const rung = new Set<string>();
const KEEP = 500;
function keep(set: Set<string>, key: string): void {
  set.add(key);
  if (set.size > KEEP) set.delete(set.values().next().value as string);
}

export interface NotifyPriorityDeps {
  home?: string;
  /** Tests: the desktop banner. */
  banner?: (title: string, body: string, home: string) => boolean;
}

const oneLine = (s: string): string => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

/**
 * Fire one banner and one phone push for a Priority post. Never throws; returns what went out.
 * Text: the author's name as the title, {@link NEEDS_YOU} as the body. A post rings once.
 */
export function notifyPriorityPost(p: ThreadPriorityPush, deps: NotifyPriorityDeps = {}): { banner: boolean; phone: number } {
  const home = deps.home ?? homedir();
  const author = oneLine(p?.author) || 'Threads';
  const vault = oneLine(p?.vault);
  if (p?.ref) {
    if (rung.has(p.ref)) return { banner: false, phone: 0 };
    keep(rung, p.ref);
  }
  let banner = false;
  try {
    banner = (deps.banner ?? ((t, b, h) => notifyViaBundle(t, b, h, { sound: NOTIFY_SOUND_OK })))(author, NEEDS_YOU, home);
  } catch { banner = false; }
  let phone = 0;
  if (sink && vault) {
    try { phone = Number(sink({ vault, author, ...(p.slug ? { slug: p.slug } : {}), ...(p.ref ? { ref: p.ref } : {}) })) || 0; } catch { phone = 0; }
  }
  return { banner, phone };
}

/**
 * Ring a run's Priority post by its ref. A run posts from its own process, so what is said is read
 * from the post itself, never from the caller: no such post (a job the Super gave a member is not
 * one), a plain one or one he has read rings nothing.
 */
export function ringPriorityPost(ref: string, deps: NotifyPriorityDeps = {}): { banner: boolean; phone: number } {
  const post = readThreadDetail(ref, deps.home ? { home: deps.home } : {})?.post;
  if (!post || post.priority !== 'priority' || !post.unread) return { banner: false, phone: 0 };
  return notifyPriorityPost({ vault: post.project, author: post.author.name, slug: post.author.agent ?? post.author.slug, ref }, deps);
}

// ─── An answer to something he wrote ─────────────────────────────────────────

export interface ThreadAnswerPush {
  /** The project of the post he wrote under (where a tap lands). */
  vault: string;
  /** The project of the one who answers. */
  from: string;
  author: string;
  slug: string;
  ref: string;
  /** The answer's own entry: one ring each, and read once his mark passes it. */
  entryId: string;
  /** He wrote it on the phone: the answer goes there wherever he is. */
  fromPhone: boolean;
}

export type ThreadAnswerSink = (p: ThreadAnswerPush) => number | void;
let answerSink: ThreadAnswerSink | null = null;

/** Wire (or, with null, unwire) the phone push of an answer. */
export function setThreadAnswerSink(fn: ThreadAnswerSink | null): void { answerSink = fn; }

/** Where he last wrote under a post from Threads, by ref (this server's life). */
const said = new Map<string, 'composer' | 'phone'>();

/** His words landed under a post, from this surface. */
export function noteOwnerSaid(ref: string, via: 'composer' | 'phone'): void {
  said.delete(ref);
  said.set(ref, via);
  if (said.size > KEEP) said.delete(said.keys().next().value as string);
}

/** Where he last wrote under this post, or null (not since the app started). */
export function ownerSaidVia(ref: string): 'composer' | 'phone' | null { return said.get(ref) ?? null; }

/** One phone push for an agent's answer. The words stay in Threads. Never throws. */
export function notifyThreadAnswer(p: Omit<ThreadAnswerPush, 'fromPhone'>): number {
  try { return Number(answerSink?.({ ...p, author: oneLine(p.author) || 'Threads', fromPhone: ownerSaidVia(p.ref) === 'phone' })) || 0; } catch { return 0; }
}
