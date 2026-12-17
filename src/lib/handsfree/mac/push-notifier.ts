import { superDecidesPermission, type ChatChange, type ChatEntry } from '../../assistant/chat-registry.js';
import { buildAppLink } from '../../app-link.js';
import type { PushStore } from './push-store.js';
import type { SendOutcome, PushSubscriptionLike } from './push.js';
import type { PhoneFront } from './phone-front.js';
import { messageLine } from '../../message-preview.js';

/**
 * Hands-free Mac mode — the three pushes. Server-side, because a phone in a pocket runs no
 * script: the chat registry's changes are read here and exactly three edges push.
 *
 *   question    → asking, an AskUserQuestion (a NEW requestId while still asking pushes again)
 *   permission  → asking, a tool permission prompt (the TOOL NAME only, never its command/path)
 *   turn        → working|asking → idle on a top-level result the owner did not interrupt
 *
 * SUPER AGENT HANDED OVER (owner 2026-10-24): in that project only the Super Agent's own chat
 * pushes (its turn, its prompt) plus the questions it puts to the owner (`pushOwnerQuestion`: its
 * `super ask`, a child question it escalated). Its children and every other chat of the project
 * stay quiet on the phone, as on the laptop: they report to the Super, not to him. The one
 * exception is the laptop's too: a child's PERMISSION prompt (only the owner may answer one),
 * opening the Super's chat. A project not handed over pushes as before.
 *
 * Plus one Mac push: the first very-hot reading of a hands-free run (`pushMacHeat`).
 *
 * THE IN-APP NOTICE IS NOT HANDS-FREE'S (owner 2026-12-13, "Ben uygulama içindeyken neden
 * bildirim almiyorum"): the phone link carries every project with hands-free off too, so a phone
 * with the app in front gets the same notices as the app's own banner (`inAppVaults`), whether
 * or not a run is on. The iOS notification is NOT hands-free's either (owner 2026-12-17): the
 * app in front gets the notch in-app, the app in the background or closed gets the iOS
 * notification, for every project the phone carries (`phonePushVaults`).
 *
 * Nothing else pushes. Only the projects the phone carries (or a run exposes), never
 * twice for one requestId or one turn, at most {@link PER_DEVICE_PER_MIN} a minute per device,
 * and never to a device whose phone shows that chat on screen right now (D2: the suppression is
 * HERE, because iOS revokes a subscription whose pushes show no notification).
 */

export type PushKind = 'question' | 'permission' | 'turn' | 'mac' | 'thread' | 'notice';

/** The owner notice's session id: no chat has it, so a phone showing a chat never suppresses it. */
export const OWNER_NOTICE_SESSION = '\u0000owner-notice';

/** The Threads priority push's session id: no chat has it, so a phone showing a chat never suppresses it. */
export const THREAD_PRIORITY_SESSION = '\u0000threads-priority';

/** The heat push's session id: no chat has it, so no phone that shows a chat suppresses it. */
export const MAC_HEAT_SESSION = '\u0000mac-heat';

export interface PushPayload {
  kind: PushKind;
  vault: string;
  conversationId: string | null;
  title: string;
  body: string;
  /** Where a tap lands: the project's chat (D10 deep link), else the project. */
  url: string;
  /** Who speaks, when an agent does (`agent-identity.ts`): the project's main agent (titled with
   *  the project's name, drawn with its logo) or an AI Team member. Absent = an ordinary chat. */
  who?: 'super' | 'member';
}

export interface PushNotifierDeps {
  /** The projects that get an iOS notification (`phonePushVaults`: the phone's and a run's; empty = none). */
  exposed: () => readonly string[];
  /** The projects the phone app carries (the phone link's, hands-free on or off): a device with
   *  the app in front gets their notices in-app. Absent = only `exposed`. */
  inAppVaults?: () => readonly string[];
  store: () => PushStore;
  /** Is this device (id hash) still signed in? A signed-out device is never pushed. */
  deviceValid: (deviceHash: string) => boolean;
  /** The device whose phone has this chat (registry session id) open on screen, if any. */
  showingDevice: (sessionId: string) => string | null;
  send: (sub: PushSubscriptionLike, payload: PushPayload) => Promise<SendOutcome>;
  /** The handed-over Super Agent session (pin id) of a project, or null when it is not handed
   *  over. Absent = never handed over. */
  superSession?: (vault: string) => string | null;
  /** Is this conversation a child of a handed-over Super Agent? Absent = none is. */
  superChild?: (id: string) => boolean;
  /** This child's Super, ANY Super of any project (main or a member), found from the
   *  child itself, never from the vault's name: `session` is the chat its permission lands in.
   *  Null = not a child. Absent = only `superChild` against the project's main Super decides.
   *  (Owner 2026-12-11: a Tilki Super child's "Turn finished" reached the phone while the notch,
   *  which asks the child, kept it quiet.) */
  childSuper?: (id: string) => { session: string | null } | null;
  /** THE NOTCH'S OWN RULE for a finished turn (`notch-inbox.ts` `finishIsOwnerNews`): the phone
   *  gets exactly the turns the notch shows (owner 2026-12-11: "sadece notch seviyesi"). Absent =
   *  every turn this notifier allows. */
  turnIsNews?: (entry: ChatEntry) => boolean;
  /** The agent a Super session speaks as (`agent-identity.ts` `sessionSpeaker`): a MEMBER Super
   *  (plan r4 D6) with its name and whether the turn now ending is main Super's work, or the
   *  project's main agent (`who: 'super'`) with the project's name. Read synchronously at the
   *  edge. Absent / null = an ordinary chat. A missing `who` is a member. */
  memberOf?: (sessionId: string) => { name: string; mainWork: boolean; who?: 'super' | 'member' } | null;
  /** Does this chat's agent answer him on Telegram now (his last message to it came through its
   *  bot, `lib/owner-channel.ts`)? Then Telegram carries it and the phone is not pushed (owner
   *  8 Dec 2026: one channel per agent, never both). Absent = never. */
  telegramCarries?: (sessionId: string) => boolean;
  /** The same for a CHILD: is the Super that owns it (main, or a member) answering him on Telegram
   *  now? Absent = never. */
  childTelegramCarries?: (childSessionId: string) => boolean;
  /** An in-app notice with no push to fall back to (the phone holds no subscription) was never taken by the app:
   *  what Telegram held back while the app was in front may go there now. */
  inAppMissed?: () => void;
  /** Which phones have the app in front, and their in-app queue (`phone-front.ts`). A device in
   *  front gets the notice inside the app instead of an iOS notification (owner 2026-12-11).
   *  Absent = no phone is ever in front: every notice is a push, as before. */
  front?: Pick<PhoneFront, 'inFront' | 'frontDevices' | 'queue'>;
  /** The owner's language for this project (its Super's), so the notice reads as the notch does.
   *  Absent / null = English. */
  ownerLanguage?: (vault: string) => NoticeLanguage | null;
  now?: () => number;
}

/** Where one notice goes: iOS notifications, and devices whose app is in front (in-app). */
interface Targets {
  push: Array<[string, PushSubscriptionLike]>;
  inApp: Array<[string, PushSubscriptionLike | null]>;
}

export const PER_DEVICE_PER_MIN = 30;
const DEDUP_KEEP = 500;
const BODY_CAP = 140;

const clip = (s: string, n = BODY_CAP) => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1).trimEnd()}…` : flat;
};

/** The D10 link: `/?vault=<v>&open=dreamcontext://project/<v>/session/<id>`, or the project. */
export function pushUrl(vault: string, conversationId: string | null): string {
  const base = `/?vault=${encodeURIComponent(vault)}`;
  if (!conversationId) return base;
  try {
    return `${base}&open=${encodeURIComponent(buildAppLink({ kind: 'session', vault, claudeId: conversationId }))}`;
  } catch {
    return base;
  }
}

/** The words of a notice in the owner's language (the notch speaks his language too). Unknown =
 *  English, as before. */
const WORDS = {
  English: { permission: 'Permission needed', wantsTool: (t: string) => `Claude wants to use ${t}`, asking: 'Claude is asking', question: 'Claude has a question for you.', finished: 'Turn finished', answered: 'Answered', onPhone: 'allow or deny it on your phone' },
  Turkish: { permission: 'İzin gerekiyor', wantsTool: (t: string) => `Claude ${t} kullanmak istiyor`, asking: 'Claude soruyor', question: 'Claude sana bir şey soruyor.', finished: 'İşini bitirdi', answered: 'Cevap verdi', onPhone: 'telefondan izin ver ya da reddet' },
} as const;
export type NoticeLanguage = keyof typeof WORDS;

/** The push for one registry change, or null when this change is not one of the three. A Super
 *  session is titled with the agent it speaks as (owner 2026-12-13, `agent-identity.ts`): the
 *  project's main agent by the project's name, a member by its own; a member's turn says only that
 *  it answered (no reply text on the lock screen, plan r4 D6). `lang` is the owner's language for
 *  this project (null = English). */
export function pushFor(change: ChatChange, member: { name: string; who?: 'super' | 'member' } | null = null, lang: NoticeLanguage | null = null): { key: string; payload: Omit<PushPayload, 'url'> } | null {
  const e: ChatEntry = change.entry;
  const w = WORDS[lang ?? 'English'];
  const who = member ? (member.who ?? 'member') : null;
  const base = { vault: e.vault, conversationId: e.conversationId, ...(who ? { who } : {}) };
  if (e.status === 'asking' && e.pendingQuestion) {
    const q = e.pendingQuestion;
    if (q.isPermission) {
      return { key: `ask:${e.sessionId}:${q.requestId}`, payload: { ...base, kind: 'permission', title: `${w.permission} · ${clip(e.vault, 40)}`, body: clip(w.wantsTool(q.toolName)) } };
    }
    return { key: `ask:${e.sessionId}:${q.requestId}`, payload: { ...base, kind: 'question', title: member ? clip(member.name, 80) : `${w.asking} · ${clip(e.vault, 40)}`, body: clip(q.text || w.question) } };
  }
  if (e.status === 'idle' && (change.from === 'working' || change.from === 'asking') && e.lastTurn && !e.lastTurn.interrupted) {
    if (member && who === 'super') return { key: `turn:${e.sessionId}:${e.lastTurn.resultSeq}`, payload: { ...base, kind: 'turn', title: clip(member.name, 80), body: w.finished } };
    if (member) return { key: `turn:${e.sessionId}:${e.lastTurn.resultSeq}`, payload: { ...base, kind: 'turn', title: clip(member.name, 80), body: lang === 'English' ? w.answered : WORDS.Turkish.answered } };
    // A chat of his own: drawn with its project's icon (never a letter cut from its text), titled
    // by what the chat is about as a person reads it (`📷 Photo`, never `[Picture 1: /Users/…`),
    // else by the project (owner 2026-12-14).
    return { key: `turn:${e.sessionId}:${e.lastTurn.resultSeq}`, payload: { ...base, who: 'super', kind: 'turn', title: clip(messageLine(e.title, 80) || e.vault || 'Claude', 80), body: w.finished } };
  }
  return null;
}

/** The projects whose notch-level notices become an iOS notification when the phone app is not in
 *  front: every project the paired phone carries (the phone link's), plus a hands-free run's own.
 *  NOT hands-free's alone (owner 2026-12-17, "uygulamadan dışarıdayken hiçbir bildirim telefonuma
 *  gelmiyor"): since the phone link left hands-free (12 Dec, telefon-handsfree-ayir) he uses the
 *  phone app with hands-free off, and a push gated on the run reached nothing. */
export function phonePushVaults(runVaults: readonly string[], carried: readonly string[]): string[] {
  return [...new Set([...runVaults, ...carried])];
}

/** May this chat push while its project's Super Agent is `superSession` (null = not handed over)?
 *  The Super's own chat and the owner's chats do; only the Super's children stay quiet
 *  (`superChild`: the Super answers them). */
export function superAllows(superSession: string | null, e: Pick<ChatEntry, 'sessionId' | 'conversationId'>, superChild: (id: string) => boolean): boolean {
  if (!superSession || e.sessionId === superSession || e.conversationId === superSession) return true;
  return !superChild(e.sessionId) && !(e.conversationId && superChild(e.conversationId));
}

/** One line per push that did not land: the push service's host and the device's hash prefix, never
 *  the endpoint path (it is the subscription's secret capability). */
function logPushMiss(kind: string, out: { status: number | null; gone: boolean; error?: string }, endpoint: string, device: string): void {
  let host = '?';
  try { host = new URL(endpoint).host; } catch { /* stored endpoints are validated; keep '?' */ }
  console.warn(`[handsfree-push] ${kind} not delivered: ${out.status ?? out.error ?? 'error'}${out.gone ? ' (subscription dropped)' : ''} host=${host} device=${device.slice(0, 8)}`);
}

export class PushNotifier {
  private readonly sent = new Set<string>();
  private readonly order: string[] = [];
  private readonly recent = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(private readonly d: PushNotifierDeps) {
    this.now = d.now ?? Date.now;
  }

  /** Feed one registry change. Resolves once every push it caused was attempted. */
  async onChange(change: ChatChange): Promise<number> {
    if (!this.reaches(change.entry.vault)) return 0;
    // Read before anything else: the member's next turn may overwrite the origin (plan r4 D6).
    const member = this.d.memberOf?.(change.entry.sessionId) ?? null;
    let lang: NoticeLanguage | null = null;
    try { lang = this.d.ownerLanguage?.(change.entry.vault) ?? null; } catch { /* English */ }
    const p = pushFor(change, member, lang);
    // A member's turn of main Super's work is not his news, on the phone either.
    if (p && member?.mainWork && p.payload.kind === 'turn') return 0;
    if (!p || !p.payload.vault) return 0;
    const sup = this.d.superSession?.(p.payload.vault) ?? null;
    const onTg = (sid: string | null): boolean => { try { return !!sid && this.d.telegramCarries?.(sid) === true; } catch { return false; } };
    const onTgChild = (sid: string | null): boolean => { try { return !!sid && this.d.childTelegramCarries?.(sid) === true; } catch { return false; } };
    const ownerOf = (sid: string | null) => { try { return sid ? this.d.childSuper?.(sid) ?? null : null; } catch { return null; } };
    const owner = ownerOf(change.entry.sessionId) ?? ownerOf(change.entry.conversationId);
    if (owner || !superAllows(sup, change.entry, this.d.superChild ?? (() => false))) {
      const target = owner ? owner.session : sup;
      // The one exception, as on the laptop (the queue head's permission rings): a permission
      // that waits for the OWNER, so a child would otherwise wait on it unseen. It pushes even to a
      // phone showing the Super's chat (suppressed only by the CHILD's own screen, which the phone
      // never shows), and the tap opens the Super's chat, where the phone draws it with Allow and
      // Deny (GET /api/agent/super-questions). A Bypass child's permission is its Super's to decide
      // first: no push now; if it falls to the owner, owner-question.ts announces it then.
      if (!target || p.payload.kind !== 'permission') return 0;
      if (superDecidesPermission(change.entry, change.entry.pendingQuestion)) return 0;
      // The Super that OWNS this child decides (main, or a member that started it): when he last
      // wrote that Super on Telegram, its bot carries the permission; else the phone does (end review r3).
      if (onTgChild(change.entry.sessionId) || onTgChild(change.entry.conversationId)) return 0;
      return this.deliver(p.key, change.entry.sessionId, { ...p.payload, conversationId: target, body: clip(`${p.payload.body} · ${WORDS[lang ?? 'English'].onPhone}`) }).done;
    }
    // Only the turns the notch shows reach the phone (an Assistant run, a hand-off: never).
    if (p.payload.kind === 'turn' && this.d.turnIsNews) {
      try { if (!this.d.turnIsNews(change.entry)) return 0; } catch { /* unknown: the rule above decides */ }
    }
    // This chat's agent answers him on Telegram: its bot carries the turn and the prompt.
    if (onTg(change.entry.sessionId) || onTg(change.entry.conversationId)) return 0;
    return this.deliver(p.key, change.entry.sessionId, p.payload).done;
  }

  /**
   * A result owed to a message he wrote from the phone, while that agent now answers him on
   * Telegram (owner 8 Dec 2026: a result goes where its message came from). The hub keeps it off
   * the bot and calls this; one `turn` push into that chat, once per (chat, ref).
   */
  pushPhoneResult(r: { vault: string; sessionId: string; conversationId: string | null; ref: string; title: string; who?: 'super' | 'member' }): { targeted: number; done: Promise<number> } {
    if (!this.reaches(r.vault)) return { targeted: 0, done: Promise.resolve(0) };
    return this.deliver(`origin:${r.sessionId}:${r.ref}`, r.sessionId, { kind: 'turn', vault: r.vault, conversationId: r.conversationId, title: clip(r.title || 'Claude', 80), body: 'Cevap verdi', ...(r.who ? { who: r.who } : {}) });
  }

  /**
   * A question the Super Agent put to the owner (`super queue ask`, `super ask`: no registry
   * edge of its own, `lib/super/owner-question.ts`). A `question` push into the super chat, once
   * per key. `targeted` = the devices it goes to, known before any send.
   */
  pushOwnerQuestion(q: { vault: string; sessionId: string; key: string; title: string; body: string; who?: 'super' | 'member' }): { targeted: number; done: Promise<number> } {
    if (!this.reaches(q.vault)) return { targeted: 0, done: Promise.resolve(0) };
    return this.deliver(q.key, q.sessionId, { kind: 'question', vault: q.vault, conversationId: q.sessionId, title: clip(q.title, 80), body: clip(q.body), ...(q.who ? { who: q.who } : {}) });
  }

  /**
   * The Mac got very hot (macOS serious/critical) during this run: one push to the project page,
   * never a path, command or chat text. Same filter as every push (signed-in device, rate limit,
   * pruning); the key is spent only when a device was targeted, so a reading before any phone
   * subscribed is retried at the next one.
   */
  pushMacHeat(h: { key: string; title: string; body: string }): { targeted: number; done: Promise<number> } {
    const vault = this.d.exposed()[0];
    if (!vault || this.sent.has(h.key)) return { targeted: 0, done: Promise.resolve(0) };
    const payload: PushPayload = { kind: 'mac', vault, conversationId: null, title: clip(h.title, 80), body: clip(h.body), url: pushUrl(vault, null) };
    const targets = this.targetsFor(MAC_HEAT_SESSION, vault);
    const targeted = targets.push.length + targets.inApp.length;
    if (targeted === 0) return { targeted: 0, done: Promise.resolve(0) };
    this.remember(h.key);
    return { targeted, done: this.dispatch(targets, payload) };
  }

  /**
   * A Priority post in Threads (plan threads C8), written through this Mac's server: one push that
   * names the author and says "Priority", never the post's title or body. Only an exposed project's
   * post pushes; the same device filter as every push. `key` is the post's own ref when known.
   */
  pushThreadPriority(p: { vault: string; author: string; key?: string }): { targeted: number; done: Promise<number> } {
    if (!this.reaches(p.vault)) return { targeted: 0, done: Promise.resolve(0) };
    const key = `thread:${p.key ?? `${p.vault}:${p.author}:${this.now()}`}`;
    return this.deliver(key, THREAD_PRIORITY_SESSION, { kind: 'thread', vault: p.vault, conversationId: null, title: clip(p.author || 'Threads', 80), body: 'Priority' });
  }

  /**
   * An agent reaching the owner on purpose (`dreamcontext notify`, owner 2026-12-17: a reminder or
   * a report has to reach him wherever he is). One `notice` to every signed-in phone: in-app on an
   * app in front, an iOS notification otherwise. Never suppressed by the chat a phone shows (its own
   * session id), never deduplicated (each call is its own notice). `why` says why nothing went.
   */
  pushOwnerNotice(n: { vault: string; conversationId: string | null; title: string; body: string; who?: 'super' | 'member' }): { push: number; inApp: number; inAppCovered: boolean; why: string | null; done: Promise<number> } {
    const none = (why: string) => ({ push: 0, inApp: 0, inAppCovered: false, why, done: Promise.resolve(0) });
    if (!this.reaches(n.vault)) return none('the phone app does not carry this project');
    const targets = this.targetsFor(OWNER_NOTICE_SESSION, n.vault);
    // Read after targetsFor, which drops a signed-out device's subscription.
    const subscribed = this.d.store().entries().length > 0;
    if (targets.push.length + targets.inApp.length === 0) {
      return none(subscribed ? 'the phone got too many notices this minute; try again shortly' : 'no signed-in phone has notifications on');
    }
    const payload: PushPayload = { kind: 'notice', vault: n.vault, conversationId: n.conversationId, title: clip(n.title, 80), body: clip(n.body), url: pushUrl(n.vault, n.conversationId), ...(n.who ? { who: n.who } : {}) };
    // In-app is covered only when every app in front falls back to its own push if it goes away
    // before taking the notice; one with no subscription could lose it, so Telegram still goes.
    const inAppCovered = targets.inApp.length > 0 && targets.inApp.every(([, sub]) => !!sub);
    return { push: targets.push.length, inApp: targets.inApp.length, inAppCovered, why: null, done: this.dispatch(targets, payload) };
  }

  /** Can a notice of this project reach a phone at all: an iOS notification (`exposed`
   *  project) or the banner of an app in front (a project the phone carries). */
  private reaches(vault: string): boolean {
    if (!vault) return false;
    if (this.d.exposed().includes(vault)) return true;
    return !!this.d.front?.frontDevices().length && !!this.d.inAppVaults?.().includes(vault);
  }

  private deliver(key: string, sessionId: string, base: Omit<PushPayload, 'url'>): { targeted: number; done: Promise<number> } {
    if (this.sent.has(key)) return { targeted: 0, done: Promise.resolve(0) };
    this.remember(key);
    const payload: PushPayload = { ...base, url: pushUrl(base.vault, base.conversationId) };
    const targets = this.targetsFor(sessionId, base.vault);
    return { targeted: targets.push.length + targets.inApp.length, done: this.dispatch(targets, payload) };
  }

  /**
   * The devices a notice for this chat goes to: signed in (others pruned), not showing it. A
   * device whose app is in front gets it in-app (no iOS notification on top of the app he is
   * in, owner 2026-12-11), subscribed or not; any other subscribed device gets the push, under
   * the rate limit. A project outside `exposed` reaches the apps in front only, with
   * no push to fall back to.
   */
  private targetsFor(sessionId: string, vault: string): Targets {
    const pushes = this.d.exposed().includes(vault);
    const store = this.d.store();
    const showing = this.d.showingDevice(sessionId);
    const subs = new Map(store.entries());
    const front = new Set<string>();
    for (const device of this.d.front?.frontDevices() ?? []) {
      if (!this.d.deviceValid(device) || device === showing) continue;
      front.add(device);
    }
    const out: Targets = { push: [], inApp: [...front].map((d) => [d, (pushes ? subs.get(d) : null) ?? null]) };
    for (const [device, sub] of subs) {
      if (!this.d.deviceValid(device)) { store.remove(device); continue; }
      if (!pushes || showing === device || front.has(device)) continue;
      if (this.allow(device)) out.push.push([device, sub]);
    }
    return out;
  }

  /** Push to the away devices; queue in-app for the ones in front, falling back to their push
   *  when the app does not take it (it went away first). Resolves to the pushes that landed. */
  private dispatch(t: Targets, payload: PushPayload): Promise<number> {
    for (const [device, sub] of t.inApp) {
      this.d.front!.queue(device, payload, () => {
        if (!sub) { this.d.inAppMissed?.(); return; }
        if (!this.allow(device)) return;
        void this.sendTo([[device, sub]], payload).catch((err) => { console.warn('[handsfree-push] in-app fallback push failed:', (err as Error)?.message ?? err); });
      });
    }
    return this.sendTo(t.push, payload);
  }

  private sendTo(targets: Array<[string, PushSubscriptionLike]>, payload: PushPayload): Promise<number> {
    const store = this.d.store();
    let pushed = 0;
    return Promise.all(targets.map(async ([device, sub]) => {
      const out = await this.d.send(sub, payload);
      if (!out.ok) logPushMiss(payload.kind, out, sub.endpoint, device);
      if (out.gone) store.remove(device);
      else if (out.ok) pushed++;
    })).then(() => pushed);
  }

  private remember(key: string): void {
    this.sent.add(key);
    this.order.push(key);
    while (this.order.length > DEDUP_KEEP) this.sent.delete(this.order.shift()!);
  }

  private allow(device: string): boolean {
    const now = this.now();
    const times = (this.recent.get(device) ?? []).filter((t) => now - t < 60_000);
    if (times.length >= PER_DEVICE_PER_MIN) { this.recent.set(device, times); return false; }
    times.push(now);
    this.recent.set(device, times);
    return true;
  }
}
