/**
 * The Slack side of one project (slack-izin-profili C3, D1-D5): its socket, its pairing, its
 * channels as room carriers of the shared room runner, and the catch-up after the socket was down.
 *
 * A Slack room rides its agent's Telegram binding (D2): the carrier's `ab` is that binding, so the
 * owner's cards, his private replies and the way into that agent's Super are the Telegram ones,
 * unchanged. The Slack carrier adds only the room side: `say` and `line` into the channel's thread
 * (under the agent's own name), no typing, no file, no voice (a file goes to the owner privately).
 * A room is live only while: the app is paired, the agent is ON, the channel is ticked for it, and
 * its Telegram binding is live (not disabled or halted).
 */
import { homedir } from 'node:os';
import { readSlackApp, readCursor, updateCursor, listSlackScopes, tsAfter, tsOf } from '../../lib/slack/store.js';
import { admitChannelMessage, admitSlack, mentionsApp, pairingCodeOf, type Admitted, type SlackEventPayload } from '../../lib/slack/events.js';
import { SLACK_CATCHUP_MS, SLACK_DEAD_CHANNEL_ERRORS, SLACK_DEAD_THREAD_ERRORS, SLACK_LABEL_TTL_MS, slackRoomKey, type SlackApp, type SlackKind } from '../../lib/slack/contract.js';
import { SlackPairing } from '../../lib/slack/pairing.js';
import { SlackWeb, type FetchLike } from '../../lib/slack/web.js';
import { cleanLabel } from '../../lib/access/profiles.js';
import type { RoomCarrier } from '../rooms/carrier.js';
import type { ActiveBinding, TelegramHub } from '../telegram/hub.js';
import { displayNameFor } from '../telegram/identity.js';
import { SlackSocket, type SocketState, type WsFactory } from './socket.js';

/** What the Slack side ever says by itself (fixed lines, Turkish as the room lines). */
export const SLACK_LINES = {
  dmOnly: 'Bana bir kanalda etiketleyerek yaz.',
  pairPending: 'Kod doğru. Mac\'te "Bu sen misin" sorusunu onayla.',
  pairWrong: (left: number) => `Kod yanlış. ${left} hakkın kaldı.`,
  socketDisabled: 'Slack\'te Socket Mode kapatılmış.',
} as const;

const SEEN_MAX = 2000;
/** A catch-up window whose read failed is tried again after this long (and on every reconnect). */
const CATCHUP_RETRY_MS = 60_000;
/** The handled record outlives the catch-up floor by this much (a clock step, a late retry). */
const HANDLED_MARGIN_MS = 60 * 60 * 1000;

type Found = { channel: string; m: Parameters<typeof admitChannelMessage>[2] };
const DM_LINE_EVERY_MS = 60 * 60 * 1000;

export interface SlackHubDeps {
  fetch?: FetchLike;
  ws?: WsFactory;
  backoff?: (n: number) => number;
  now?: () => number;
}

export class SlackHub {
  readonly web: SlackWeb;
  readonly pairing: SlackPairing;
  readonly socket: SlackSocket;
  private seen = new Set<string>();
  private labels = new Map<string, { label: string; at: number }>();
  private dmTold = new Map<string, number>();
  private readonly now: () => number;
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly scope: string, private readonly tg: TelegramHub, private readonly deps: SlackHubDeps = {}) {
    this.now = deps.now ?? (() => Date.now());
    this.web = new SlackWeb({ ...(deps.fetch ? { fetch: deps.fetch } : {}), home: tg.home ?? homedir() });
    this.pairing = new SlackPairing(this.now);
    this.socket = new SlackSocket({
      web: this.web,
      appToken: () => this.app()?.appToken ?? null,
      onEvent: (p) => this.onEvent(p),
      onConnected: () => { void this.catchUp().catch(() => undefined); },
      ...(deps.ws ? { ws: deps.ws } : {}),
      ...(deps.backoff ? { backoff: deps.backoff } : {}),
    });
  }

  get home(): string { return this.tg.home; }

  /** The app as it is on disk now (null: absent or untrusted). */
  app(): SlackApp | null { return readSlackApp(this.scope, this.home).app; }

  get state(): SocketState { return this.socket.state; }

  start(): void { if (this.app()) this.socket.start(); }
  stop(): void { this.socket.stop(); if (this.retry) { clearTimeout(this.retry); this.retry = null; } }
  /** New tokens: a fresh socket. */
  restart(): void { if (this.app()) this.socket.restart(); else this.socket.stop(); }

  private channelCache: { at: number; list: { id: string; name: string }[] } | null = null;

  /** The channels the app is in (a minute's cache): what the owner can tick. Null: Slack did not answer. */
  async channelList(fresh = false): Promise<{ id: string; name: string }[] | null> {
    const app = this.app();
    if (!app) return null;
    if (!fresh && this.channelCache && this.now() - this.channelCache.at < 60_000) return this.channelCache.list;
    const r = await this.web.channels(app.botToken);
    if (!r.ok) return this.channelCache?.list ?? null;
    this.channelCache = { at: this.now(), list: r.channels };
    return r.channels;
  }

  // ── Carriers ──

  /** The Telegram binding an agent's Slack rides (D2): this project's, else a global member's. */
  bindingOf(target: string): ActiveBinding | null {
    for (const ab of this.tg.active.values()) if (ab.scope === this.scope && ab.target === target) return ab;
    for (const ab of this.tg.active.values()) if (ab.scope === 'global' && ab.target === target) return ab;
    return null;
  }

  /** Every ticked channel of every ON agent with a binding: the registry's Slack source. */
  carriers(): RoomCarrier[] {
    const app = this.app();
    if (!app) return [];
    const out: RoomCarrier[] = [];
    for (const [target, a] of Object.entries(app.agents)) {
      const ab = this.bindingOf(target);
      if (!ab) continue;
      for (const ch of a.channels) out.push(this.carrier(ab, target, ch.id));
    }
    return out;
  }

  /** Every channel ticked for an agent, on or off (the switch-off stops these). */
  carriersOf(target: string): RoomCarrier[] {
    const app = this.app();
    const ab = this.bindingOf(target);
    if (!app || !ab) return [];
    return (app.agents[target]?.channels ?? []).map((ch) => this.carrier(ab, target, ch.id));
  }

  carrier(ab: ActiveBinding, target: string, channel: string): RoomCarrier {
    const hub = this;
    const titleOf = (): string | null => {
      const ch = hub.app()?.agents[target]?.channels.find((c) => c.id === channel);
      return ch ? `#${ch.name}` : null;
    };
    const as = (): { username: string } => ({ username: displayNameFor({ scope: ab.scope, target: ab.target, contextRoot: ab.contextRoot, projectName: ab.projectName }, hub.home) });
    const post = async (kind: SlackKind, text: string, thread?: string): Promise<boolean> => {
      const app = hub.app();
      // A room kind goes only to a channel ticked for this agent in the live app (S3).
      if (!app || !app.agents[target]?.channels.some((c) => c.id === channel)) return false;
      const ok = await hub.web.send(kind, app.botToken, channel, text, { ...(thread ? { thread } : {}), as: as() });
      if (ok && thread) hub.answeredIn(channel, thread);
      return ok;
    };
    return {
      kind: 'slack',
      key: slackRoomKey(channel),
      ab,
      files: false,
      voices: false,
      title: titleOf,
      live: () => {
        const app = hub.app();
        if (!app || !app.ownerUserId || !app.agents[target]?.on || titleOf() === null) return false;
        return hub.tg.active.get(ab.key) === ab && !ab.disabled && !ab.halted;
      },
      isOwner: (personId) => {
        const app = hub.app();
        return !!app?.ownerUserId && personId === `slack:${app.teamId}:${app.ownerUserId}`;
      },
      say: (text, thread) => post('room-say', text, thread),
      line: (text, thread) => post('room-line', text, thread),
      typing: () => { /* Slack shows no typing for a bot's Web API posts */ },
      file: async () => false,
      voice: async () => false,
    };
  }

  // ── Events ──

  /** A thread the app answered in (catch-up reads it back for 24 h). */
  private answeredIn(channel: string, thread: string): void {
    updateCursor(this.scope, (cur) => {
      cur.threads[`${channel}:${thread}`] = this.now();
      const floor = this.now() - SLACK_CATCHUP_MS;
      for (const [k, at] of Object.entries(cur.threads)) if (at < floor) delete cur.threads[k];
    }, this.home);
  }

  /**
   * THE once-per-message gate, live or caught up, across restarts: a message is handed to a room
   * turn only if neither this process (`seen`) nor the cursor's `handled` record has it. Handing
   * it over records it in the cursor and moves the channel's newest-seen forward (never back),
   * in one write. A re-read window (a kept gap, a merged one, a restart) therefore never answers
   * twice, whatever it overlaps.
   */
  private firstTime(channel: string, ts: string): boolean {
    const k = `${channel}:${ts}`;
    if (this.seen.has(k)) return false;
    this.seen.add(k);
    if (this.seen.size > SEEN_MAX) { const first = this.seen.values().next().value; if (first !== undefined) this.seen.delete(first); }
    if (readCursor(this.scope, this.home).handled[k] !== undefined) return false;
    const keep = this.now() - SLACK_CATCHUP_MS - HANDLED_MARGIN_MS;
    updateCursor(this.scope, (cur) => {
      cur.handled[k] = this.now();
      for (const [h, at] of Object.entries(cur.handled)) if (at < keep) delete cur.handled[h];
      const was = cur.channels[channel];
      if (!was || tsAfter(ts, was)) cur.channels[channel] = ts;
    }, this.home);
    return true;
  }

  onEvent(payload: SlackEventPayload): void {
    const app = this.app();
    if (!app) return;
    const a = admitSlack(app, payload);
    if (a.kind === 'room') { void this.room(app, a); return; }
    if (a.kind === 'dm') void this.dm(app, a);
  }

  private async room(app: SlackApp, a: Extract<Admitted, { kind: 'room' }>): Promise<void> {
    if (!this.firstTime(a.channel, a.ts)) return;
    await this.roomAfterGate(app, a);
  }

  /** A message the once gate let through goes to its room's turn when the room is live. */
  private async roomAfterGate(app: SlackApp, a: Extract<Admitted, { kind: 'room' }>): Promise<void> {
    const ab = this.bindingOf(a.target);
    const runner = this.tg.rooms;
    if (!ab || !runner) return;
    const c = this.carrier(ab, a.target, a.channel);
    if (!c.live()) return;
    const author = await this.label(app, a.user, a.team, a.otherTeam);
    runner.onRoomMessage(c, { personId: a.personId, author, text: a.text, thread: a.thread });
  }

  private async dm(app: SlackApp, a: Extract<Admitted, { kind: 'dm' }>): Promise<void> {
    const code = pairingCodeOf(a.text);
    if (code) {
      const label = await this.label(app, a.user, a.team, a.team !== app.teamId);
      const r = this.pairing.onCode(a.user, a.team, app.teamId, code, label);
      if (r.result === 'pending') { await this.web.send('dm-line', app.botToken, a.channel, SLACK_LINES.pairPending); return; }
      if (r.result === 'wrong') { await this.web.send('dm-line', app.botToken, a.channel, SLACK_LINES.pairWrong(r.left)); return; }
      if (r.result === 'locked') return;
    }
    // Anything else in a DM: one fixed line, at most once an hour per person.
    const last = this.dmTold.get(a.user) ?? 0;
    if (this.now() - last < DM_LINE_EVERY_MS) return;
    this.dmTold.set(a.user, this.now());
    await this.web.send('dm-line', app.botToken, a.channel, SLACK_LINES.dmOnly);
  }

  /** A person's name as the cards and the room agent show it (a day's cache; another workspace marked). */
  async label(app: SlackApp, user: string, team: string, otherTeam: boolean): Promise<string> {
    const k = `${team}:${user}`;
    const hit = this.labels.get(k);
    if (hit && this.now() - hit.at < SLACK_LABEL_TTL_MS) return hit.label;
    let name = user;
    const r = await this.web.userInfo(app.botToken, user);
    if (r.ok) name = r.user.profile?.display_name || r.user.profile?.real_name || r.user.real_name || r.user.name || user;
    const label = cleanLabel(otherTeam ? `${cleanLabel(name).slice(0, 48)} (başka şirket)` : name) || user;
    this.labels.set(k, { label, at: this.now() });
    return label;
  }

  // ── Catch-up (D5) ──

  /**
   * One window (from, to] of a channel: its history and the replies of the threads the app
   * answered; only mentions of the app. Everything read is kept even when another part failed
   * (the once gate makes a re-read harmless); `whole` says whether the window must be read again.
   * A thread that will never read again is listed in `deadThreads`; a channel that will never read
   * again (`dead`) stops the read.
   */
  private async readWindow(app: SlackApp, channel: string, from: string, to: string | undefined, threads: Record<string, number>, floor: number): Promise<{ found: Found[]; whole: boolean; dead: boolean; deadThreads: string[] }> {
    const found: Found[] = [];
    const deadThreads: string[] = [];
    let whole = true;
    const h = await this.web.history(app.botToken, channel, from, to);
    if (!h.ok) {
      if (SLACK_DEAD_CHANNEL_ERRORS.has(h.error)) return { found, whole: false, dead: true, deadThreads };
      whole = false;
    } else {
      for (const m of h.messages) if (mentionsApp(m.text, app.botUserId)) found.push({ channel, m });
    }
    for (const [k, answered] of Object.entries(threads)) {
      const [c, thread] = k.split(':');
      if (c !== channel || answered < floor) continue;
      const r = await this.web.replies(app.botToken, channel, thread, from, to);
      if (!r.ok) {
        if (SLACK_DEAD_CHANNEL_ERRORS.has(r.error)) return { found, whole: false, dead: true, deadThreads };
        if (SLACK_DEAD_THREAD_ERRORS.has(r.error)) deadThreads.push(k); else whole = false;
        continue;
      }
      for (const m of r.messages) if (m.ts !== thread && mentionsApp(m.text, app.botUserId)) found.push({ channel, m });
    }
    return { found, whole, dead: false, deadThreads };
  }

  /** One retry of what a catch-up could not read (the next reconnect tries too). */
  private retryLater(): void {
    if (this.retry) return;
    this.retry = setTimeout(() => { this.retry = null; void this.catchUp().catch(() => undefined); }, CATCHUP_RETRY_MS);
    this.retry.unref?.();
  }

  /**
   * Every ticked channel of every ON agent read back from its cursor (at most 24 h), plus the
   * threads the app answered in those 24 h; only mentions of the app, oldest first, each once
   * (a live event and its caught-up copy make one turn). A channel with no cursor yet starts now.
   * Every page of a window is read; a window not read whole is kept in the cursor as a gap and
   * read again later (a minute on, and on every reconnect), so the live cursor moving on never
   * skips it. Re-reading is safe by construction: the cursor's `handled` record (firstTime) lets
   * each message start one turn, ever, and nothing at or before a channel's `starts` moment (it
   * became live then) is answered, even when the channel was switched OFF and ON mid-read.
   * A channel that will never read again (the app is out of it) drops its window and starts now.
   */
  async catchUp(): Promise<number> {
    const app = this.app();
    if (!app || !app.ownerUserId) return 0;
    const cur = readCursor(this.scope, this.home);
    const floor = this.now() - SLACK_CATCHUP_MS;
    const floorTs = tsOf(floor);
    const nowTs = tsOf(this.now());
    const clamp = (ts: string): string => (tsAfter(ts, floorTs) ? ts : floorTs);
    const found: Found[] = [];
    const started: string[] = [];
    const dead: string[] = [];
    const deadThreads: string[] = [];
    const gaps = new Map<string, { from: string; to: string } | null>();
    for (const [target, a] of Object.entries(app.agents)) {
      if (!a.on || !this.bindingOf(target)) continue;
      for (const ch of a.channels) {
        const at = cur.channels[ch.id];
        const gap = cur.gaps[ch.id];
        if (!at && !gap) { started.push(ch.id); continue; }
        let missed: { from: string; to: string } | null = null;
        let isDead = false;
        if (gap && tsAfter(gap.to, floorTs)) {
          const r = await this.readWindow(app, ch.id, clamp(gap.from), gap.to, cur.threads, floor);
          found.push(...r.found); deadThreads.push(...r.deadThreads);
          if (r.dead) isDead = true; else if (!r.whole) missed = gap;
        }
        if (at && !isDead) {
          const from = clamp(at);
          const r = await this.readWindow(app, ch.id, from, undefined, cur.threads, floor);
          found.push(...r.found); deadThreads.push(...r.deadThreads);
          // One kept window from the older gap's start to now: it may cover what the live path
          // answered meanwhile, which the once gate keeps from a second turn.
          if (r.dead) isDead = true; else if (!r.whole) missed = { from: missed ? missed.from : from, to: nowTs };
        }
        if (isDead) { dead.push(ch.id); missed = null; }
        gaps.set(ch.id, missed);
      }
    }
    updateCursor(this.scope, (c) => {
      for (const ch of started) if (!c.channels[ch]) c.channels[ch] = nowTs;
      for (const ch of dead) { c.channels[ch] = nowTs; c.starts[ch] = nowTs; }
      for (const k of deadThreads) delete c.threads[k];
      for (const [ch, g] of gaps) {
        // A channel that became live after this read began keeps only what follows its start.
        const start = c.starts[ch];
        const kept = g && start && !tsAfter(g.from, start) ? (tsAfter(g.to, start) ? { from: start, to: g.to } : null) : g;
        if (kept) c.gaps[ch] = kept; else delete c.gaps[ch];
      }
    }, this.home);
    if ([...gaps.values()].some(Boolean)) this.retryLater();
    const starts = readCursor(this.scope, this.home).starts;
    found.sort((x, y) => (tsAfter(String(x.m.ts), String(y.m.ts)) ? 1 : -1));
    let n = 0;
    const once = new Set<string>();
    for (const f of found) {
      const a = admitChannelMessage(app, f.channel, f.m);
      if (a.kind !== 'room') continue;
      const k = `${a.channel}:${a.ts}`;
      if (once.has(k) || this.seen.has(k)) continue;
      once.add(k);
      const start = starts[a.channel];
      if (start && !tsAfter(a.ts, start)) continue;
      if (!this.firstTime(a.channel, a.ts)) continue;
      n++;
      await this.roomAfterGate(app, a);
    }
    return n;
  }
}

// ── Every project's Slack hub (one per scope with an app file) ──

let hubs: SlackHubs | null = null;

export class SlackHubs {
  private map = new Map<string, SlackHub>();
  private unregister: (() => void) | null = null;

  constructor(readonly tg: TelegramHub, private readonly deps: SlackHubDeps = {}) {}

  /** The scope's hub (made when first asked). */
  of(scope: string): SlackHub {
    let h = this.map.get(scope);
    if (!h) { h = new SlackHub(scope, this.tg, this.deps); this.map.set(scope, h); }
    return h;
  }

  has(scope: string): boolean { return this.map.has(scope); }

  all(): SlackHub[] { return [...this.map.values()]; }

  /** Registers the Slack rooms with the runner and starts every scope that has an app file. */
  start(): void {
    if (!this.unregister && this.tg.rooms) {
      this.unregister = this.tg.rooms.registry.addSource(() => this.all().flatMap((h) => h.carriers()));
    }
    for (const scope of listSlackScopes(this.tg.home)) this.of(scope).start();
  }

  stop(): void {
    for (const h of this.map.values()) h.stop();
    this.unregister?.();
    this.unregister = null;
  }
}

export function slackHubs(): SlackHubs | null { return hubs; }
export function setSlackHubs(h: SlackHubs | null): void { hubs = h; }

/** Started with the server, after the Telegram hub (a Slack room rides a Telegram binding). */
export function startSlackHubs(tg: TelegramHub, deps: SlackHubDeps = {}): SlackHubs {
  if (hubs) return hubs;
  hubs = new SlackHubs(tg, deps);
  hubs.start();
  return hubs;
}

export function stopSlackHubs(): void {
  hubs?.stop();
  hubs = null;
}
