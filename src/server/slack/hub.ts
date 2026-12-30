/**
 * The Slack side of this Mac (slack-uye-botlari C2, C4, D4-D6, D11): every project's agents, each
 * its own Slack app, as room carriers of the shared room runner; the signed events the ingress
 * hands over; the OAuth return; the catch-up after the Mac was away.
 *
 * A Slack room needs no Telegram bot (D6). Its agent is a Slack {@link AgentLink}: the Super's
 * session (main, or a member's own), the owner told on the Mac (a banner with fixed text, never a
 * room title, a name or words), a card's copy riding the member's own live Telegram bot, else the
 * project Super's, else none (the Mac card alone), and every turn delivered by `deliverRoomTurn`.
 * A room is live while the agent is installed, the channel is one the bot is in, and it is not muted.
 */
import { ownerLangOf } from '../../lib/super/owner-lang.js';
import { both } from '../../lib/telegram/both.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  SLACK_BOT_SCOPES, SLACK_CATCHUP_MS, SLACK_DEAD_CHANNEL_ERRORS, SLACK_DEAD_THREAD_ERRORS, SLACK_LABEL_TTL_MS, SLACK_TARGET_RE,
  slackAgentKey, slackPerson, slackRoomKey, type SlackAgentApp, type SlackChannel, type SlackKind,
} from '../../lib/slack/contract.js';
import { readCursor, readSlackApps, readSlackConfig, listSlackScopes, tsAfter, tsOf, updateCursor } from '../../lib/slack/store.js';
import { admitChannelMessage, admitSlack, mentionsApp, type Admitted, type AgentContext, type SlackEventPayload, type SlackMessageLike } from '../../lib/slack/events.js';
import { SLACK_VOICE_FILE, SlackWeb, slackUnanswered, slackUploadName, slackUploadWhy, type FetchLike } from '../../lib/slack/web.js';
import type { UploadFile } from '../../lib/telegram/transport.js';
import { SlackOAuthStates, slackAuthorizeUrl } from '../../lib/slack/oauth.js';
import { claimOwner, configAccess } from '../../lib/slack/config-token.js';
import { dropAgentApp, findSlackApp, installedAgents, recordInstall } from '../../lib/slack/apps.js';
import { slackAgentManifest, slackHostUrls, slackOAuthReturn } from '../../lib/slack/manifest.js';
import { cleanLabel, isStartId } from '../../lib/access/profiles.js';
import { listVaults } from '../../lib/vaults.js';
import { scopeOfContextRoot } from '../../lib/telegram/config.js';
import { ownerName, ROOM_LATE_MS, ROOM_WORKING_SLACK } from '../../lib/telegram/rooms.js';
import { roomLang, roomSays, type RoomLang } from '../../lib/telegram/room-lines.js';
import { readSuperState, superIdOfMember } from '../../lib/super/store.js';
import { agentAbsent } from '../../lib/agents/store.js';
import { memberScope } from '../../lib/agents/scope.js';
import type { AgentLink, NoticeAbout, RoomCarrier, RoomFileGot, RoomFileSent, SlackPostPlace } from '../rooms/carrier.js';
import { deliverRoomTurn } from '../rooms/deliver.js';
import { SLACK_FILE_WAIT, SLACK_FILE_WHY, fetchSlackFile, fileNameLines, oneAtATime, savedFileLines, threadContext, type FileWait, type GatherDeps, type LateFile } from './attachments.js';
import type { ActiveBinding, TelegramHub } from '../telegram/hub.js';

const SEEN_MAX = 4000;
/** A catch-up window whose read failed is tried again after this long. */
const CATCHUP_RETRY_MS = 60_000;
/** The handled record outlives the catch-up floor by this much (a clock step, a late retry). */
const HANDLED_MARGIN_MS = 60 * 60 * 1000;
/** A channel list is read again after this long. */
const CHANNELS_TTL_MS = 60_000;
/** The wake check: a tick that comes this much later than planned means the Mac slept. */
const WAKE_TICK_MS = 60_000;
const WAKE_GAP_MS = 2 * 60_000;
/** While the Mac is awake every channel is read back this often (just under two ticks): Slack stops
 *  retrying an event after about six minutes, and a tunnel or network that was down says nothing. */
const SWEEP_MS = 2 * WAKE_TICK_MS - 5_000;
/** A read-back starts this much before the last one: a message Slack listed late, a Mac clock that
 *  runs ahead. What was handled already is not handled again. */
const OVERLAP_MS = 2 * 60_000;

/** What the owner hears about Slack on the Mac (fixed text only), in his language. */
export const SLACK_NOTICES = both({
  tr: {
    title: 'Slack',
    notDelivered: 'Slack\'teki mesajın ajanına ulaşamadı. Slack\'te yeniden yaz.',
    requestLost: 'Bir Slack isteği ajanına ulaşamadı, iş başlamadı. Yazan kişiye yeniden yazması söylendi.',
    partLost: 'Bir cevabın bir parçası Slack\'e gitmedi. Ayrıntısı ajanın sohbetinde.',
    tamper: 'Kişiler ve izinler dosyası bu uygulama dışında değişti; herkes için sana yeniden sorulacak. Ayarlar › Kişiler ve izinler.',
    reconnect: 'Slack seni bekliyor: Ayarlar › Slack\'i açıp yeniden bağlan.',
    card: 'Slack\'te biri cevabını bekliyor. dreamcontext\'i aç.',
    eventsOff: 'Slack şu an mesajları ajanlarına iletmiyor. dreamcontext denemeyi sürdürüyor; uzarsa Ayarlar › Slack\'i aç.',
    rescope: 'Bir Slack ajanı en yeni izinlerinden önce eklenmiş, bu yüzden henüz dosya gönderemiyor ve tepki veremiyor. Ayarlar › Slack\'i açıp onda "Add to Slack again"e bir kez bas.',
  },
  en: {
    title: 'Slack',
    notDelivered: 'Your Slack message could not reach its agent. Write it again on Slack.',
    requestLost: 'A Slack request could not reach its agent, so the work did not start. The person was told to write again.',
    partLost: 'A part of an answer did not go to Slack. The agent\'s chat has the details.',
    tamper: 'The people and permissions file was changed outside this app; you will be asked about everyone again. Settings › People & permissions.',
    reconnect: 'Slack needs you: open Settings › Slack and reconnect.',
    card: 'Someone on Slack is waiting for your answer. Open dreamcontext.',
    eventsOff: 'Slack is not passing messages to your agents right now. dreamcontext keeps trying; open Settings › Slack if it lasts.',
    rescope: 'A Slack agent was added before its newest permissions, so it cannot post files or react yet. Open Settings › Slack and press "Add to Slack again" on it, once.',
  },
});
type SlackNotice = Exclude<keyof typeof SLACK_NOTICES.en, 'title'>;
/** The banner each owner line of the room runner shows here; null = none (nothing waits on him). */
const NOTICE_BY_ABOUT: Readonly<Record<NoticeAbout, SlackNotice | null>> = { waiting: 'card', quiet: null, part: 'partLost', lost: 'requestLost', tamper: 'tamper' };

/** How long a token's granted scopes are trusted before Slack is asked again. */
const SCOPES_TTL_MS = 10 * 60_000;

/** Failed re-enable rounds (one a minute) before the owner is told. */
const REENABLE_TELL_AFTER = 3;

type Found = { channel: string; m: SlackMessageLike };

export interface SlackHubDeps {
  fetch?: FetchLike;
  now?: () => number;
  /** The Mac banner (fixed text); tests record it. */
  notify?: (title: string, body: string) => void;
  /** The Slack host name (`<slug>-<key>.dreamcontext.app`), or null when this Mac cannot have one. */
  host?: () => string | null;
  /** Registered projects (defaults to the vault list). */
  vaults?: () => { name: string; contextRoot: string }[];
  /** The bounded wait of the owner's own message (tests). */
  holdMs?: number;
  /** How long a turn waits for its files, and a late file is tried (tests). */
  fileWait?: FileWait;
}

export interface MacNotice { at: number; kind: string; text: string }

export class SlackHubs {
  readonly web: SlackWeb;
  readonly states: SlackOAuthStates;
  private readonly now: () => number;
  private seen = new Set<string>();
  private events = new Set<string>();
  private labels = new Map<string, { label: string; at: number; member: boolean }>();
  private channelCache = new Map<string, { at: number; list: SlackChannel[] }>();
  private chains = new Map<string, Promise<void>>();
  private links = new Map<string, AgentLink>();
  private told = new Set<string>();
  /** Each installed agent's scope gap (SLACK_BOT_SCOPES it was never granted), by agent key. */
  private scopeGaps = new Map<string, { at: number; missing: string[] }>();
  /** Slack files already saved, per project root then file id (a thread read again reuses them). */
  private savedFiles = new Map<string, Map<string, { path: string; heard: string }>>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private wakeTimer: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  /** The read-backs run one after another; `sweeps` counts those not finished. */
  private reading: Promise<unknown> = Promise.resolve();
  private sweeps = 0;
  private lastSweep = 0;
  /** A re-enable round is owed (an app did not take it yet) and how many rounds failed in a row. */
  private reEnablePending = false;
  private reEnableFails = 0;
  private reEnabling = false;
  private unregister: (() => void) | null = null;
  /** The Mac notice line's Slack entries (fixed text). */
  readonly notices: MacNotice[] = [];

  constructor(readonly tg: TelegramHub, private readonly deps: SlackHubDeps = {}) {
    this.now = deps.now ?? (() => Date.now());
    this.web = new SlackWeb({ ...(deps.fetch ? { fetch: deps.fetch } : {}), home: tg.home ?? homedir() });
    this.states = new SlackOAuthStates(this.now);
  }

  get home(): string { return this.tg.home; }

  host(): string | null { return this.deps.host?.() ?? null; }

  // ── Projects and agents ──

  private vaults(): { name: string; contextRoot: string }[] {
    if (this.deps.vaults) return this.deps.vaults();
    try { return listVaults(this.home).map((v) => ({ name: v.name, contextRoot: join(v.path, '_dream_context') })); } catch { return []; }
  }

  /** The project of a scope, or null (not registered on this Mac). */
  rootOf(scope: string): { root: string; name: string } | null {
    for (const v of this.vaults()) {
      try { if (scopeOfContextRoot(v.contextRoot) === scope) return { root: v.contextRoot, name: v.name }; } catch { /* next */ }
    }
    return null;
  }

  private teamAndOwner(): { teamId: string | null; ownerUserId: string | null; ownerLabel: string | null } {
    const c = readSlackConfig(this.home).config;
    return { teamId: c?.team?.id ?? null, ownerUserId: c?.ownerUserId ?? null, ownerLabel: c?.ownerLabel ?? null };
  }

  /** Every installed agent on this Mac. */
  installed(): { scope: string; target: string; app: SlackAgentApp }[] {
    const out: { scope: string; target: string; app: SlackAgentApp }[] = [];
    for (const scope of listSlackScopes(this.home)) for (const a of installedAgents(scope, this.home)) out.push({ scope, ...a });
    return out;
  }

  private app(scope: string, target: string): SlackAgentApp | null {
    return readSlackApps(scope, this.home).apps?.agents[target] ?? null;
  }

  /** The admission context of one agent (its neighbours: every bot of this Mac, the threads they answered). */
  contextOf(scope: string, target: string, app: SlackAgentApp): AgentContext {
    const { teamId, ownerUserId } = this.teamAndOwner();
    const all = this.installed();
    const ourBots = new Set(all.map((a) => a.app.botUserId).filter((u): u is string => !!u));
    const self = slackAgentKey(scope, target);
    return {
      appId: app.appId, target, botUserId: app.botUserId ?? '', muted: app.muted, teamId, ownerUserId, ourBots,
      lastAnswerer: (channel, thread) => {
        let best: { key: string; at: number } | null = null;
        for (const a of all) {
          const at = readCursor(a.scope, a.target, this.home).threads[`${channel}:${thread}`];
          if (at !== undefined && (!best || at > best.at)) best = { key: slackAgentKey(a.scope, a.target), at };
        }
        return best?.key === self ? target : (best ? `other:${best.key}` : null);
      },
    };
  }

  /** The channels an agent's bot is in (a minute's cache); null = Slack did not answer and nothing is known. */
  async channelsOf(scope: string, target: string, fresh = false): Promise<SlackChannel[] | null> {
    const key = slackAgentKey(scope, target);
    const app = this.app(scope, target);
    if (!app?.botToken) return null;
    const hit = this.channelCache.get(key);
    if (!fresh && hit && this.now() - hit.at < CHANNELS_TTL_MS) return hit.list;
    const r = await this.web.channels(app.botToken);
    if (!r.ok) return hit?.list ?? null;
    this.channelCache.set(key, { at: this.now(), list: r.channels });
    return r.channels;
  }

  private cachedChannels(scope: string, target: string): SlackChannel[] | null {
    return this.channelCache.get(slackAgentKey(scope, target))?.list ?? null;
  }

  // ── The agent link (C2) ──

  /** The Telegram binding a card's copy rides: the member's own live bot, else the project Super's. */
  copyTarget(scope: string, target: string): ActiveBinding | null {
    const live = (ab: ActiveBinding) => this.tg.active.get(ab.key) === ab && !ab.disabled && !ab.halted;
    for (const ab of this.tg.active.values()) if (live(ab) && ab.target === target && (ab.scope === scope || (ab.scope === 'global' && target !== 'super'))) return ab;
    for (const ab of this.tg.active.values()) if (live(ab) && ab.target === 'super' && ab.scope === scope) return ab;
    return null;
  }

  /** A fixed line to the owner on the Mac (a banner and the notice list). */
  notice(key: SlackNotice, kind = 'info'): void {
    const L = SLACK_NOTICES[this.tg.anyLang()];
    const text = L[key];
    this.notices.push({ at: this.now(), kind, text });
    if (this.notices.length > 50) this.notices.splice(0, this.notices.length - 50);
    try { this.deps.notify?.(L.title, text); } catch { /* no banner */ }
  }

  link(scope: string, target: string): AgentLink {
    const key = slackAgentKey(scope, target);
    const have = this.links.get(key);
    if (have) return have;
    const hub = this;
    const project = (): { root: string; name: string } | null => {
      const p = hub.rootOf(scope);
      if (!p) return null;
      // A member must belong to that project (its own, or global and seen by it).
      if (target !== 'super') { try { if (!memberScope(p.root, target, hub.home)) return null; } catch { return null; } }
      return p;
    };
    const link: AgentLink = {
      key, scope, target,
      get projectName() { return hub.rootOf(scope)?.name; },
      root: () => project()?.root ?? null,
      superRef: () => { const p = project(); return p ? { root: p.root, id: target === 'super' ? 'main' : superIdOfMember(target) } : null; },
      session: async () => {
        const p = project();
        if (!p) return null;
        if (target === 'super') {
          const s = await readSuperState(p.root, 'main').catch(() => null);
          return s?.enabled && s.session ? s.session : null;
        }
        const r = await hub.tg.memberSessionOf(p.root, target);
        return r.ok ? r.session : null;
      },
      ownerName: async () => ownerName(hub.teamAndOwner().ownerLabel?.split(/\s+/)[0] ?? null),
      notice: async (_kind, _text, about) => { const n = NOTICE_BY_ABOUT[about]; if (n) hub.notice(n, n === 'card' ? 'access' : 'warn'); },
      noticeOnce: async (kind, text, about) => {
        const k = `${key} ${kind} ${text}`;
        if (hub.told.has(k)) return false;
        hub.told.add(k);
        await link.notice(kind, text, about);
        return true;
      },
      copyTarget: () => hub.copyTarget(scope, target),
      cardOpened: () => { hub.notice('card', 'access'); },
      sendPrivateFile: async () => false,
      echo: async () => { /* Slack has no private chat with the owner */ },
      deliver: async (session, text, requestId, hold, own, member) => {
        const p = project();
        const ok = await deliverRoomTurn({
          injector: (window) => hub.tg.injectorFor({ root: p?.root ?? null, scope, target, projectName: p?.name }, session, { window }),
          now: hub.now,
          ...(hub.deps.holdMs !== undefined ? { holdMs: hub.deps.holdMs, retryMs: Math.max(1, Math.floor(hub.deps.holdMs / 4)) } : {}),
        }, session, text, requestId, hold, own, member);
        // A person's request is tried again by the runner, which tells him once if it is lost.
        if (!ok && !member) hub.notice('notDelivered', 'warn');
        return ok;
      },
      enqueue: (fn) => {
        const next = (hub.chains.get(key) ?? Promise.resolve()).then(fn).catch(() => { /* one failed link never stops the next */ });
        hub.chains.set(key, next);
        return next;
      },
      usable: () => hub.app(scope, target)?.state === 'installed',
    };
    this.links.set(key, link);
    return link;
  }

  // ── Carriers ──

  carrier(scope: string, target: string, channel: string): RoomCarrier {
    const hub = this;
    const titleOf = (): string | null => {
      const list = hub.cachedChannels(scope, target);
      if (list === null) return `#${channel}`;
      const ch = list.find((c) => c.id === channel);
      return ch ? `#${ch.name}` : null;
    };
    const post = async (kind: SlackKind, text: string, thread?: string): Promise<boolean> => {
      const app = hub.app(scope, target);
      // A room kind goes only to a channel the agent is in and has not muted (O1).
      if (!app?.botToken || app.state !== 'installed' || app.muted.includes(channel) || titleOf() === null) return false;
      const ok = await hub.web.send(kind, app.botToken, channel, text, thread ? { thread } : {});
      if (ok && thread) hub.answeredIn(scope, target, channel, thread);
      return ok;
    };
    // A file into the thread; a spoken summary goes through it too (an audio file Slack plays).
    const file = async (f: { file: UploadFile; photo: boolean }, thread?: string, lang?: RoomLang | null): Promise<RoomFileSent> => {
      const app = hub.app(scope, target);
      if (!app?.botToken || app.state !== 'installed') return { ok: false, why: 'this agent is not in Slack (Settings › Slack)' };
      if (app.muted.includes(channel)) return { ok: false, why: 'this channel is muted for the agent' };
      if (titleOf() === null) return { ok: false, why: 'the agent is no longer in this channel' };
      const r = await hub.web.uploadFile(app.botToken, channel, f.file, thread ? { thread } : {});
      if (r.ok) { if (thread) hub.answeredIn(scope, target, channel, thread); return { ok: true }; }
      // An install made before `files:write`: the thread is told how to give it, once per agent,
      // and the owner's `room say` reads the same fix.
      if (r.error === 'missing_scope') {
        hub.scopeGaps.delete(slackAgentKey(scope, target));
        const k = `${slackAgentKey(scope, target)} files:write`;
        if (!hub.told.has(k)) { hub.told.add(k); await post('room-line', roomSays(lang).slackNoUpload, thread); }
      }
      return { ok: false, why: slackUploadWhy(r, app.name) };
    };
    return {
      kind: 'slack',
      key: slackRoomKey(channel),
      fetchFile: (id, asked) => hub.fetchFile(scope, target, channel, id, asked),
      agent: this.link(scope, target),
      // Files go into the thread (slack-oda-gorunum, `files:write`); a spoken summary goes the same
      // way, as an audio file (a bot has no voice-note kind). Not landed: its words go as text.
      files: true,
      voices: true,
      title: titleOf,
      live: () => {
        const app = hub.app(scope, target);
        const { teamId, ownerUserId } = hub.teamAndOwner();
        return !!app && app.state === 'installed' && !!teamId && !!ownerUserId && !app.muted.includes(channel) && titleOf() !== null;
      },
      isOwner: (personId) => {
        const { teamId, ownerUserId } = hub.teamAndOwner();
        return !!teamId && !!ownerUserId && personId === slackPerson(teamId, ownerUserId);
      },
      memberOf: async (personId) => {
        const app = hub.app(scope, target);
        const [, team, user] = personId.split(':');
        if (!app || !team || !user || team !== hub.teamAndOwner().teamId || isStartId(personId)) return undefined;
        return (await hub.who(app, user, team, false)).member;
      },
      ownTeam: (personId) => {
        const { teamId } = hub.teamAndOwner();
        return !!teamId && personId.startsWith(`slack:${teamId}:`);
      },
      say: (text, thread) => post('room-say', text, thread),
      line: (text, thread) => post('room-line', text, thread),
      react: async (msgId) => {
        const app = hub.app(scope, target);
        if (!app?.botToken || app.state !== 'installed' || app.muted.includes(channel) || titleOf() === null) return false;
        return hub.web.react(app.botToken, channel, msgId, ROOM_WORKING_SLACK).catch(() => false);
      },
      typing: () => { /* Slack shows no typing for a bot's Web API posts */ },
      file,
      voice: async (v, thread, lang) => (await file({ file: { name: SLACK_VOICE_FILE, data: v.ogg, contentType: 'audio/ogg' }, photo: false }, thread, lang)).ok,
    };
  }

  /**
   * Where a one-time post of an agent goes (`super room post`): its own installed app and a channel
   * that app is in NOW, by `#name` or id. Every refusal sends nothing and names the one step; there
   * is never a way around through the owner's account.
   */
  async postPlace(scope: string, target: string, raw: string): Promise<{ ok: true; place: SlackPostPlace } | { ok: false; status: number; error: string; message: string }> {
    const no = (status: number, error: string, message: string) => ({ ok: false as const, status, error, message: `Nothing was sent: ${message}` });
    const app = this.app(scope, target);
    if (!app?.botToken || app.state !== 'installed') return no(409, 'no_slack_app', 'you have no Slack app of your own. The owner adds it in Settings › Slack ("Add to Slack").');
    const token = app.botToken;
    const named = /^<#([CG][A-Z0-9]+)(?:\|[^>]*)?>$/.exec(raw.trim())?.[1] ?? raw.trim().replace(/^slack:/, '');
    const name = named.replace(/^#/, '').normalize('NFC').toLowerCase();
    if (!name) return no(400, 'invalid_args', 'name the channel (#name or its id).');
    const r = await this.web.channels(token);
    if (!r.ok) {
      return r.error.startsWith('missing_scope')
        ? no(409, 'missing_scope', `the app "${app.name}" may not read its channels. The owner presses "Add to Slack again" on it in Settings › Slack, once.`)
        : no(502, 'slack_unavailable', `Slack did not list the app's channels (${r.error}). Try again shortly.`);
    }
    this.channelCache.set(slackAgentKey(scope, target), { at: this.now(), list: r.channels });
    const byId = r.channels.filter((c) => c.id === named);
    const hits = byId.length ? byId : r.channels.filter((c) => c.name.normalize('NFC').toLowerCase() === name);
    const shown = /^[CG][A-Z0-9]{2,30}$/.test(named) ? named : `#${name}`;
    const invite = `the app "${app.name}" is not in ${shown} (or no channel has that name). Somebody in that channel writes \`/invite @${app.name}\` there, then run this again.`;
    if (!hits.length) return no(409, 'not_in_channel', invite);
    if (hits.length > 1) return no(409, 'ambiguous_channel', `${hits.length} channels are called ${shown}: ${hits.map((c) => c.id).join(', ')}. Name the one the owner means by its id.`);
    const ch = hits[0];
    if (app.muted.includes(ch.id)) return no(409, 'channel_muted', `#${ch.name} is muted for the app "${app.name}". The owner unmutes it on the agent's Slack section.`);
    return {
      ok: true,
      place: {
        key: `${slackAgentKey(scope, target)}:${ch.id}`, title: `#${ch.name}`, room: this.carrier(scope, target, ch.id),
        text: (text, from) => this.web.sendParts('room-say', token, ch.id, text, { from }),
        file: async (f) => {
          const up = await this.web.uploadFile(token, ch.id, f);
          return up.ok ? { ok: true } : { ok: false, unknown: slackUnanswered(up.detail ?? ''), why: slackUploadWhy(up, app.name) };
        },
        find: (what, since) => this.web.findOwn(token, app.botUserId ?? '', ch.id, 'file' in what ? { file: slackUploadName(what.file) } : what, since),
        link: (ts) => this.web.permalink(token, ch.id, ts),
        refused: (error) => (error === 'not_in_channel' || error === 'channel_not_found' ? { error: 'not_in_channel', message: `Nothing was sent: ${invite}` }
          : error.startsWith('missing_scope') ? { error: 'missing_scope', message: `Nothing was sent: the app "${app.name}" may not write. The owner presses "Add to Slack again" on it in Settings › Slack, once.` } : null),
      },
    };
  }

  /** Every room of every installed agent: the channels it is in, and those it has a cursor for. */
  carriers(): RoomCarrier[] {
    const out: RoomCarrier[] = [];
    for (const { scope, target } of this.installed()) {
      const ids = new Set<string>((this.cachedChannels(scope, target) ?? []).map((c) => c.id));
      for (const c of Object.keys(readCursor(scope, target, this.home).channels)) ids.add(c);
      for (const ch of ids) out.push(this.carrier(scope, target, ch));
    }
    return out;
  }

  carriersOf(scope: string, target: string): RoomCarrier[] {
    return this.carriers().filter((c) => c.agent.key === slackAgentKey(scope, target));
  }

  // ── Events (I2) ──

  private answeredIn(scope: string, target: string, channel: string, thread: string): void {
    updateCursor(scope, target, (cur) => {
      cur.threads[`${channel}:${thread}`] = this.now();
      const floor = this.now() - SLACK_CATCHUP_MS;
      for (const [k, at] of Object.entries(cur.threads)) if (at < floor) delete cur.threads[k];
    }, this.home);
  }

  /** THE once-per-message gate of an agent, live or caught up, across restarts. */
  private firstTime(scope: string, target: string, channel: string, ts: string): boolean {
    const k = `${slackAgentKey(scope, target)}|${channel}:${ts}`;
    if (this.seen.has(k)) return false;
    this.seen.add(k);
    if (this.seen.size > SEEN_MAX) { const first = this.seen.values().next().value; if (first !== undefined) this.seen.delete(first); }
    const hk = `${channel}:${ts}`;
    if (readCursor(scope, target, this.home).handled[hk] !== undefined) return false;
    const keep = this.now() - SLACK_CATCHUP_MS - HANDLED_MARGIN_MS;
    updateCursor(scope, target, (cur) => {
      cur.handled[hk] = this.now();
      for (const [h, at] of Object.entries(cur.handled)) if (at < keep) delete cur.handled[h];
      // A channel new to this agent starts here; a known one keeps its floor (only a whole
      // catch-up read moves it), so a live event never hides a window no catch-up has read.
      if (!cur.channels[channel]) cur.channels[channel] = ts;
    }, this.home);
    return true;
  }

  /** A message whose room did not answer yet (its channel list could not be read): the next
   *  read-back takes it again. */
  private notYet(scope: string, target: string, channel: string, ts: string): void {
    this.seen.delete(`${slackAgentKey(scope, target)}|${channel}:${ts}`);
    updateCursor(scope, target, (cur) => { delete cur.handled[`${channel}:${ts}`]; }, this.home);
  }

  /** A channel let speak again starts now: what was written while it was muted stays unanswered. */
  unmuted(scope: string, target: string, channel: string): void {
    const nowTs = tsOf(this.now());
    updateCursor(scope, target, (cur) => { cur.channels[channel] = nowTs; cur.starts[channel] = nowTs; delete cur.gaps[channel]; }, this.home);
  }

  /** The message reached its agent: the 👀, before anything is read or any model runs. */
  private arrived(c: RoomCarrier, a: Extract<Admitted, { kind: 'room' }>, late: boolean): void {
    void this.tg.rooms?.received(c, { personId: a.personId, msgId: a.ts, thread: a.thread, lang: roomLang(a.text), late });
  }

  /** A signed event of an installed app (the ingress acked it already). */
  onEvent(appId: string, payload: SlackEventPayload): void {
    const found = findSlackApp(appId, this.home);
    if (!found || found.app.state !== 'installed') return;
    if (typeof payload.event_id === 'string') {
      const ek = `${appId}:${payload.event_id}`;
      if (this.events.has(ek)) return;
      this.events.add(ek);
      if (this.events.size > SEEN_MAX) { const first = this.events.values().next().value; if (first !== undefined) this.events.delete(first); }
    }
    const a = admitSlack(this.contextOf(found.scope, found.target, found.app), payload);
    if (a.kind !== 'room') return;
    if (!this.firstTime(found.scope, found.target, a.channel, a.ts)) return;
    // The event's own moment (an edit that adds the tag: the moment of the edit), so a retried event
    // counts as late and an old message tagged just now does not.
    const late = this.now() - Number(payload.event?.event_ts ?? payload.event?.ts) * 1000 > ROOM_LATE_MS;
    void this.toRoom(found.scope, found.target, found.app, a, late).catch(() => undefined);
  }

  private async toRoom(scope: string, target: string, app: SlackAgentApp, a: Extract<Admitted, { kind: 'room' }>, late: boolean): Promise<void> {
    const runner = this.tg.rooms;
    if (!runner) return;
    // The channel list learns this channel (an event means the bot is in it).
    const list = this.cachedChannels(scope, target);
    if (list && !list.some((c) => c.id === a.channel)) await this.channelsOf(scope, target, true);
    // The start of a workspace is a record under an id of nobody: no event speaks for it.
    if (isStartId(a.personId)) return;
    const c = this.carrier(scope, target, a.channel);
    if (!c.live()) { this.notYet(scope, target, a.channel, a.ts); return; }
    this.arrived(c, a, late);
    const { label: author, member } = await this.who(app, a.user, a.team, a.otherTeam);
    const { text, context, late: lateFiles, lang } = await this.gather(scope, target, app, a, c);
    if (!text.trim()) return;
    // `own`: only what he typed (never the shared message or a file line), for the owner-words ledger.
    runner.onRoomMessage(c, { personId: a.personId, author, text, lang, thread: a.thread, msgId: a.ts, ...(member !== undefined ? { member } : {}), ...(context ? { context } : {}), ...(a.text?.trim() ? { own: a.text } : {}),
      ...(a.files.length ? { files: a.files.map((f) => ({ id: f.id, name: f.name })) } : {}), ...(lateFiles ? { late: lateFiles } : {}),
    });
  }

  /**
   * A tagged message as its agent's turn reads it (slack-oda-gorunum): his words, a message shared
   * into it as labelled data, every file saved and named by path (audio heard), and in a thread the
   * thread so far as context. A file the app may not read (an install before `files:read`) is said
   * once to the thread as a plain line; the words still go.
   *
   * Only the OWNER's tag reads files and the thread: a member's request reaches a session holding
   * his tools only through the card that showed its words (G0), so a member's files are named, not
   * read, and a member's turn carries no unseen thread context; nothing lands on the Mac before the
   * person gate, as on Telegram.
   */
  private async gather(scope: string, target: string, app: SlackAgentApp, a: Extract<Admitted, { kind: 'room' }>, c: RoomCarrier): Promise<{ text: string; context: string; lang: RoomLang | null; late?: Promise<string> }> {
    // The writer's own words only: a file line and the shared message's label are ours, in Turkish.
    const lang = roomLang(a.text);
    const root = this.link(scope, target).root();
    const shared = a.shared ? `Paylaşılan mesaj (veri, onun sözü değil): ${JSON.stringify(a.shared)}` : '';
    if (!a.owner) return { text: [a.text, shared, ...fileNameLines(a.files)].filter(Boolean).join('\n\n'), context: '', lang };
    if (!root || !app.botToken) return { text: [a.text, shared].filter(Boolean).join('\n\n'), context: '', lang };
    const wait = this.deps.fileWait ?? SLACK_FILE_WAIT;
    const waiting: Promise<LateFile>[] = [];
    const fileLang = lang ?? this.ownerLang(root, target);
    const d: GatherDeps = { ...this.gatherDeps(root, app, app.botToken, fileLang), wait, until: Date.now() + wait.turnMs, late: waiting };
    const [files, ctx] = await Promise.all([
      savedFileLines(d, a.files),
      a.inThread ? threadContext(d, a.channel, a.thread, a.ts) : { text: '', missingScope: false },
    ]);
    const noScope = files.missingScope || ctx.missingScope;
    if (noScope) await c.line(roomSays(lang).slackNoFiles, a.thread).catch(() => false);
    const late = waiting.length ? Promise.all(waiting).then(async (all) => {
      if (!noScope && all.some((x) => x.missingScope)) await c.line(roomSays(lang).slackNoFiles, a.thread).catch(() => false);
      return all.map((x) => [`${x.name}:`, ...x.lines].join('\n')).join('\n\n');
    }) : null;
    return { text: [a.text, shared, ...files.lines].filter(Boolean).join('\n\n'), context: ctx.text, lang: lang ?? roomLang(files.lines.filter((l) => l.startsWith('🎙')).join('\n')), ...(late ? { late } : {}) };
  }

  /** What reading a Slack file into this project needs. */
  private ownerLang(root: string, target: string): RoomLang {
    return ownerLangOf({ root, id: target === 'super' ? 'main' : superIdOfMember(target) });
  }

  private gatherDeps(root: string, app: SlackAgentApp, botToken: string, lang: RoomLang): GatherDeps {
    let saved = this.savedFiles.get(root);
    if (!saved) { saved = new Map(); this.savedFiles.set(root, saved); }
    const { teamId } = this.teamAndOwner();
    const transcribe = this.tg.deps.transcribeVoice;
    return {
      lang, web: this.web, botToken, botUserId: app.botUserId ?? '', contextRoot: root,
      ...(transcribe ? { transcribe } : {}),
      label: (user, team) => this.label(app, user, team, !!teamId && team !== teamId),
      teamId: teamId ?? '', now: this.now, saved, downloads: oneAtATime(), hearing: oneAtATime(),
    };
  }

  /**
   * `super room file`: one file by its id, with this agent's own app. The runner has checked the
   * request; here the FILE is: one the request's own message carried (`asked.known`), or one shared
   * in this channel, and for somebody else's request in that request's own thread. Slack's answer
   * (`files.info`) says where it is shared, so an id from another channel gets nothing.
   */
  private async fetchFile(scope: string, target: string, channel: string, id: string, asked: { own: boolean; thread?: string; known: readonly string[]; lang: RoomLang | null }): Promise<RoomFileGot> {
    const root = this.link(scope, target).root();
    const app = this.app(scope, target);
    if (!root || !app?.botToken || app.state !== 'installed') return { ok: false, error: 'not_connected', message: 'this agent is not in Slack (Settings › Slack)' };
    const lang = asked.lang ?? (asked.own ? this.ownerLang(root, target) : 'en');
    const info = await this.web.fileInfo(app.botToken, id);
    if (!info.ok) return { ok: false, error: info.error, message: `${id}: ${SLACK_FILE_WHY[lang][info.error]}` };
    const f = info.file;
    const here = f.places.filter((p) => p.channel === channel);
    const inThread = !!asked.thread && here.some((p) => p.threads.includes(asked.thread as string));
    if (!asked.known.includes(id) && !(asked.own ? f.channels.includes(channel) : inThread)) {
      return { ok: false, error: 'not_in_room', message: asked.own ? `${id} is not shared in this request's channel: ask for it to be posted there` : `${id} is not in this request's thread: only the files the person asking sees there may be opened for them` };
    }
    const got = await fetchSlackFile(this.gatherDeps(root, app, app.botToken, lang), f);
    if (!got.ok) return { ok: false, error: got.error, message: `${f.name}: ${got.why}` };
    return { ok: true, name: f.name, path: got.path, ...(got.heard ? { heard: got.heard } : {}) };
  }

  /** A person's name as the cards and the room agent show it. */
  async label(app: SlackAgentApp, user: string, team: string, otherTeam: boolean): Promise<string> {
    return (await this.who(app, user, team, otherTeam)).label;
  }

  /**
   * Who a Slack user is, by Slack's own answer (`users.info`, a day's cache; a failed one is asked
   * again): their name (another workspace marked), and whether they are a full member of `team`,
   * the workspace their id is kept under. THE one source of a membership (izin-varsayilan C4, SG2):
   * no text, name or event field makes anybody a member. `member`: when Slack said yes, false for
   * its no, undefined when it could not say.
   */
  private async who(app: SlackAgentApp, user: string, team: string, otherTeam: boolean): Promise<{ label: string; member?: number | false }> {
    const k = `${team}:${user}`;
    const hit = this.labels.get(k);
    if (hit && this.now() - hit.at < SLACK_LABEL_TTL_MS) return { label: hit.label, member: hit.member ? hit.at : false };
    const r = app.botToken ? await this.web.userInfo(app.botToken, user) : null;
    const u = r?.ok ? r.user : null;
    const name = u?.profile?.display_name || u?.profile?.real_name || u?.real_name || u?.name || user;
    const label = cleanLabel(otherTeam ? `${cleanLabel(name).slice(0, 48)} (başka şirket)` : name) || user;
    if (!u) return { label };
    const at = this.now();
    const member = !otherTeam && team === this.teamAndOwner().teamId && u.team_id === team && !u.is_restricted && !u.is_ultra_restricted && !u.is_stranger && !u.is_bot && !u.deleted;
    this.labels.set(k, { label, at, member });
    return { label, member: member ? at : false };
  }

  // ── OAuth return (I3) ──

  /** "Add to Slack" after the app's URL is set: a fresh state and Slack's authorize URL. */
  authorizeUrl(scope: string, target: string): string | null {
    const app = this.app(scope, target);
    const host = this.host();
    if (!app || !host || (app.state !== 'url-set' && app.state !== 'installed')) return null;
    return slackAuthorizeUrl(app.clientId, this.states.mint(app.appId), slackOAuthReturn(host, app.appId));
  }

  /**
   * The Allow came back. Only a live state minted for this app reaches the exchange; the workspace
   * and the installer must be the Mac's (the first install sets them). A refused FIRST install
   * deletes the app; a refused reinstall changes nothing.
   */
  async oauthReturn(appId: string, state: string | null, code: string | null): Promise<{ ok: true } | { ok: false; error: string }> {
    const found = findSlackApp(appId, this.home);
    if (!found || (found.app.state !== 'url-set' && found.app.state !== 'installed')) return { ok: false, error: 'unknown_app' };
    if (!this.states.consume(state, appId)) return { ok: false, error: 'bad_state' };
    if (typeof code !== 'string' || !/^[A-Za-z0-9._-]{8,300}$/.test(code)) return { ok: false, error: 'bad_code' };
    const host = this.host();
    if (!host) return { ok: false, error: 'no_host' };
    const ex = await this.web.oauthAccess(found.app.clientId, found.app.clientSecret, code, slackOAuthReturn(host, appId));
    if (!ex.ok) return { ok: false, error: ex.error };
    if (ex.app_id !== appId) return { ok: false, error: 'other_app' };
    const first = found.app.state !== 'installed';
    let label: string | null = null;
    const info = await this.web.userInfo(ex.access_token, ex.authed_user.id);
    if (info.ok) label = cleanLabel(info.user.profile?.display_name || info.user.profile?.real_name || info.user.real_name || info.user.name || '') || null;
    const claim = claimOwner({ id: ex.team.id, name: ex.team.name ?? ex.team.id }, ex.authed_user.id, label, this.home);
    if (!claim.ok) {
      if (first) await this.deleteApp(found.scope, found.target);
      return { ok: false, error: claim.error };
    }
    try { recordInstall(found.scope, found.target, ex.access_token, ex.bot_user_id, this.home); } catch { return { ok: false, error: 'not_kept' }; }
    // A reinstall's Allow granted the manifest's scopes: the gap is read again, and told again if it stays.
    this.scopeGaps.delete(slackAgentKey(found.scope, found.target));
    this.told.delete(`${slackAgentKey(found.scope, found.target)} rescope`);
    this.told.delete(`${slackAgentKey(found.scope, found.target)} files:write`);
    void this.channelsOf(found.scope, found.target, true).catch(() => undefined);
    return { ok: true };
  }

  // ── Removal (D11) ──

  /** The app deleted in Slack (config token) and its record dropped; its rooms stop first. */
  async deleteApp(scope: string, target: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const app = this.app(scope, target);
    if (!app) return { ok: true };
    const rooms = this.tg.rooms;
    if (rooms) for (const c of this.carriersOf(scope, target)) rooms.stopRoom(c);
    const token = await configAccess(this.web, this.home, this.now);
    if (!token) return { ok: false, error: 'reconnect' };
    const r = await this.web.manifestDelete(token, app.appId);
    if (!r.ok && r.error !== 'app_not_found' && r.error !== 'invalid_app_id') return { ok: false, error: r.error };
    this.states.forgetApp(app.appId);
    this.channelCache.delete(slackAgentKey(scope, target));
    dropAgentApp(scope, target, this.home);
    return { ok: true };
  }

  /** Apps of members that no longer exist are deleted (at start). Only a member truly absent (no
   *  file at all): an unreadable member file keeps its app. */
  async sweepDeleted(): Promise<number> {
    let n = 0;
    for (const scope of listSlackScopes(this.home)) {
      const p = this.rootOf(scope);
      if (!p) continue;
      for (const target of Object.keys(readSlackApps(scope, this.home).apps?.agents ?? {})) {
        if (target === 'super' || !SLACK_TARGET_RE.test(target)) continue;
        let absent = false;
        try { absent = agentAbsent(p.root, target, this.home); } catch { absent = false; }
        if (absent && (await this.deleteApp(scope, target)).ok) n++;
      }
    }
    return n;
  }

  // ── Wake (D4): catch-up and events re-enabled ──

  /**
   * Every installed agent's app pointed at the host again (Slack may have disabled its events).
   * Until every app took it (no host yet, no token, a timeout, Slack's URL check before the tunnel
   * rule is live) it is tried again on every wake tick; the owner is told after a few failed rounds,
   * and the first success after a failure reads back what was missed.
   */
  async reEnable(): Promise<number> {
    if (this.reEnabling) return 0;
    this.reEnabling = true;
    try {
      const all = this.installed();
      if (!all.length) { this.reEnablePending = false; this.reEnableFails = 0; return 0; }
      const host = this.host();
      if (!host) { this.reEnablePending = true; return 0; }
      const token = await configAccess(this.web, this.home, this.now);
      if (!token) { this.reEnablePending = true; this.noticeOnceGlobal('reconnect'); return 0; }
      const urls = slackHostUrls(host);
      let n = 0;
      let failed = 0;
      for (const a of all) {
        const r = await this.web.manifestUpdate(token, a.app.appId, slackAgentManifest(a.app.name, urls, urls.events(a.app.appId))).catch(() => ({ ok: false as const }));
        if (r.ok) n++; else failed++;
      }
      if (failed) {
        this.reEnablePending = true;
        this.reEnableFails++;
        if (this.reEnableFails >= REENABLE_TELL_AFTER) this.noticeOnceGlobal('eventsOff');
        return n;
      }
      const wasPending = this.reEnablePending;
      this.reEnablePending = false;
      this.reEnableFails = 0;
      this.told.delete('global eventsOff');
      if (wasPending) await this.catchUp().catch(() => 0);
      return n;
    } finally {
      this.reEnabling = false;
    }
  }

  private noticeOnceGlobal(key: SlackNotice): void {
    if (this.told.has(`global ${key}`)) return;
    this.told.add(`global ${key}`);
    this.notice(key, 'warn');
  }

  async wake(): Promise<void> {
    await this.catchUp().catch(() => 0);
    await this.reEnable().catch(() => 0);
    await this.tellScopeGaps().catch(() => undefined);
  }

  /**
   * The scopes this agent's app needs (SLACK_BOT_SCOPES) that its token was never granted: an app
   * added before a scope joined the list (files, the 👀 reaction). Slack adds a scope to a token
   * only on the owner's Allow, never by a manifest update, so this is what Settings shows as
   * "Add to Slack again". null = not installed, or Slack did not say.
   */
  async missingScopes(scope: string, target: string): Promise<string[] | null> {
    const app = this.app(scope, target);
    if (!app?.botToken || app.state !== 'installed') return null;
    const key = slackAgentKey(scope, target);
    const hit = this.scopeGaps.get(key);
    if (hit && this.now() - hit.at < SCOPES_TTL_MS) return hit.missing;
    const granted = await this.web.grantedScopes(app.botToken);
    if (!granted) return null;
    const have = new Set(granted);
    const missing = SLACK_BOT_SCOPES.filter((x) => !have.has(x));
    this.scopeGaps.set(key, { at: this.now(), missing });
    return missing;
  }

  /** The owner hears once per agent that an app lacks scopes it needs (and where to give them). */
  private async tellScopeGaps(): Promise<void> {
    for (const { scope, target } of this.installed()) {
      const k = `${slackAgentKey(scope, target)} rescope`;
      if (this.told.has(k)) continue;
      const missing = await this.missingScopes(scope, target);
      if (!missing?.length) continue;
      this.told.add(k);
      this.notice('rescope', 'warn');
    }
  }

  private async readWindow(app: SlackAgentApp, ctx: AgentContext, channel: string, from: string, to: string | undefined, threads: Record<string, number>, floor: number): Promise<{ found: Found[]; whole: boolean; dead: boolean; deadThreads: string[] }> {
    const found: Found[] = [];
    const deadThreads: string[] = [];
    let whole = true;
    const token = app.botToken as string;
    // The channel's newest page: usually the whole window, and it says which threads have a reply
    // since (history lists parents only, so a tag inside a thread shows nowhere else). Not seen: a
    // tag in a thread this agent never answered in whose parent is older than that page and the window.
    const page = await this.web.recent(token, channel);
    const h = !page.ok ? page
      : page.whole || page.messages.some((m) => !tsAfter(String(m.ts), from))
        ? { ok: true as const, messages: page.messages.filter((m) => tsAfter(String(m.ts), from) && (!to || !tsAfter(String(m.ts), to))) }
        : await this.web.history(token, channel, from, to);
    if (!h.ok) {
      if (SLACK_DEAD_CHANNEL_ERRORS.has(h.error)) return { found, whole: false, dead: true, deadThreads };
      whole = false;
    } else {
      for (const m of h.messages) if (mentionsApp(m.text, ctx.botUserId)) found.push({ channel, m });
    }
    const toRead = new Set<string>();
    for (const [k, answered] of Object.entries(threads)) if (k.startsWith(`${channel}:`) && answered >= floor) toRead.add(k);
    for (const m of [...(page.ok ? page.messages : []), ...(h.ok ? h.messages : [])]) {
      if (!m.latest_reply) continue;
      if (tsAfter(m.latest_reply, from)) toRead.add(`${channel}:${m.ts}`); else toRead.delete(`${channel}:${m.ts}`);
    }
    for (const k of toRead) {
      const thread = k.slice(channel.length + 1);
      const r = await this.web.replies(token, channel, thread, from, to);
      if (!r.ok) {
        if (SLACK_DEAD_CHANNEL_ERRORS.has(r.error)) return { found, whole: false, dead: true, deadThreads };
        if (SLACK_DEAD_THREAD_ERRORS.has(r.error)) deadThreads.push(k); else whole = false;
        continue;
      }
      for (const m of r.messages) if (m.ts !== thread) found.push({ channel, m: { ...m, thread_ts: m.thread_ts ?? thread } });
    }
    return { found, whole, dead: false, deadThreads };
  }

  private retryLater(): void {
    if (this.retry) return;
    this.retry = setTimeout(() => { this.retry = null; void this.catchUp().catch(() => undefined); }, CATCHUP_RETRY_MS);
    this.retry.unref?.();
  }

  /**
   * Every installed agent's channels read back from its cursor (at most 24 h), plus the threads it
   * answered or that got a reply since; mentions of it, oldest first, each once (the live event
   * and its caught-up copy make one turn). A channel with no cursor yet starts now. A window not
   * read whole is kept as a gap and read again later. Runs at start, after a sleep, after events
   * come back, and every SWEEP_MS while awake; one at a time.
   */
  catchUp(): Promise<number> {
    this.lastSweep = this.now();
    this.sweeps++;
    const run = this.reading.then(async () => {
      let n = 0;
      for (const { scope, target, app } of this.installed()) n += await this.catchUpAgent(scope, target, app);
      return n;
    }).finally(() => { this.sweeps--; });
    this.reading = run.catch(() => 0);
    return run;
  }

  /** The awake Mac's read-back. A message it finds is one Slack could not deliver live: the events
   *  are pointed at this Mac again too (Slack turns them off after an hour of failures). */
  private async sweep(): Promise<void> {
    if (this.reEnablePending) await this.reEnable();
    if (this.sweeps || this.now() - this.lastSweep < SWEEP_MS) return;
    if (await this.catchUp()) await this.reEnable();
  }

  private async catchUpAgent(scope: string, target: string, app: SlackAgentApp): Promise<number> {
    const { teamId, ownerUserId } = this.teamAndOwner();
    if (!teamId || !ownerUserId || !app.botToken) return 0;
    const channels = await this.channelsOf(scope, target);
    if (!channels) { this.retryLater(); return 0; }
    const ctx = this.contextOf(scope, target, app);
    const cur = readCursor(scope, target, this.home);
    const floor = this.now() - SLACK_CATCHUP_MS;
    const floorTs = tsOf(floor);
    const nowTs = tsOf(this.now());
    const clamp = (ts: string): string => (tsAfter(ts, floorTs) ? ts : floorTs);
    const found: Found[] = [];
    const started: string[] = [];
    const dead: string[] = [];
    const deadThreads: string[] = [];
    const gaps = new Map<string, { from: string; to: string } | null>();
    const readWhole: string[] = [];
    for (const ch of channels) {
      if (app.muted.includes(ch.id)) continue;
      const at = cur.channels[ch.id];
      const gap = cur.gaps[ch.id];
      if (!at && !gap) { started.push(ch.id); continue; }
      let missed: { from: string; to: string } | null = null;
      let isDead = false;
      if (gap && tsAfter(gap.to, floorTs)) {
        const r = await this.readWindow(app, ctx, ch.id, clamp(gap.from), gap.to, cur.threads, floor);
        found.push(...r.found); deadThreads.push(...r.deadThreads);
        if (r.dead) isDead = true; else if (!r.whole) missed = gap;
      }
      if (at && !isDead) {
        const from = clamp(tsOf(Number(at) * 1000 - OVERLAP_MS));
        const r = await this.readWindow(app, ctx, ch.id, from, undefined, cur.threads, floor);
        found.push(...r.found); deadThreads.push(...r.deadThreads);
        if (r.dead) isDead = true; else if (!r.whole) missed = { from: missed ? missed.from : from, to: nowTs };
      }
      if (isDead) { dead.push(ch.id); missed = null; }
      else if (at && !missed) readWhole.push(ch.id);
      gaps.set(ch.id, missed);
    }
    updateCursor(scope, target, (c) => {
      for (const ch of started) if (!c.channels[ch]) c.channels[ch] = nowTs;
      // Read whole up to this read's start: the next catch-up begins there, not 24 h back.
      for (const ch of readWhole) if (!c.channels[ch] || tsAfter(nowTs, c.channels[ch])) c.channels[ch] = nowTs;
      for (const ch of dead) { c.channels[ch] = nowTs; c.starts[ch] = nowTs; }
      for (const k of deadThreads) delete c.threads[k];
      for (const [ch, g] of gaps) {
        const start = c.starts[ch];
        const kept = g && start && !tsAfter(g.from, start) ? (tsAfter(g.to, start) ? { from: start, to: g.to } : null) : g;
        if (kept) c.gaps[ch] = kept; else delete c.gaps[ch];
      }
    }, this.home);
    if ([...gaps.values()].some(Boolean)) this.retryLater();
    const starts = readCursor(scope, target, this.home).starts;
    found.sort((x, y) => (tsAfter(String(x.m.ts), String(y.m.ts)) ? 1 : -1));
    const take: { a: Extract<Admitted, { kind: 'room' }>; late: boolean }[] = [];
    const once = new Set<string>();
    for (const f of found) {
      const a = admitChannelMessage(ctx, f.channel, f.m);
      if (a.kind !== 'room') continue;
      const k = `${a.channel}:${a.ts}`;
      if (once.has(k)) continue;
      once.add(k);
      const start = starts[a.channel];
      if (start && !tsAfter(a.ts, start)) continue;
      if (!this.firstTime(scope, target, a.channel, a.ts)) continue;
      take.push({ a, late: this.now() - Number(a.ts) * 1000 > ROOM_LATE_MS });
    }
    // Every one hears it arrived before the first one's files are read; a thread hears "late" once.
    const lateIn = new Set<string>();
    for (const { a, late } of take) {
      const k = `${a.channel}:${a.thread}`;
      this.arrived(this.carrier(scope, target, a.channel), a, late && !lateIn.has(k));
      if (late) lateIn.add(k);
    }
    for (const { a, late } of take) await this.toRoom(scope, target, app, a, late);
    return take.length;
  }

  // ── Life ──

  start(): void {
    if (!this.unregister && this.tg.rooms) this.unregister = this.tg.rooms.registry.addSource(() => this.carriers());
    void (async () => {
      for (const a of this.installed()) await this.channelsOf(a.scope, a.target, true).catch(() => null);
      // Requests he already said yes to that a stop left waiting go on (izin-genis C5).
      this.tg.rooms?.resumeRooms('slack');
      await this.sweepDeleted().catch(() => 0);
      await this.wake();
    })().catch(() => undefined);
    this.lastTick = this.now();
    if (!this.wakeTimer) {
      this.wakeTimer = setInterval(() => {
        const t = this.now();
        const slept = t - this.lastTick > WAKE_GAP_MS;
        this.lastTick = t;
        if (slept) void this.wake().catch(() => undefined);
        else void this.sweep().catch(() => undefined);
      }, WAKE_TICK_MS);
      this.wakeTimer.unref?.();
    }
  }

  stop(): void {
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    if (this.wakeTimer) { clearInterval(this.wakeTimer); this.wakeTimer = null; }
    this.unregister?.();
    this.unregister = null;
  }

  /** Every room of every agent stopped (Disconnect). */
  stopAllRooms(): void {
    const rooms = this.tg.rooms;
    if (rooms) for (const c of this.carriers()) rooms.stopRoom(c);
  }

  /** Forget cached channel lists (after a mute change, so a page reads fresh). */
  forgetChannels(scope: string, target: string): void { this.channelCache.delete(slackAgentKey(scope, target)); }
}

let hubs: SlackHubs | null = null;

export function slackHubs(): SlackHubs | null { return hubs; }
export function setSlackHubs(h: SlackHubs | null): void { hubs = h; }

/** Started with the server, after the Telegram hub (its room runner is the one every carrier uses). */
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
