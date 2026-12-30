/**
 * People & permissions routes (slack-izin-profili C2, G2, C4). Page-called, vault-scoped
 * (`/api/access…`): the desktop page only, never a window token (a Super or a member run never
 * reaches a profile). A change that lets more leave (a new line, a removed refusal, allowing a
 * silent person, a ticked tool, and any row that reaches further once read together with the Slack
 * team's start: "Forget" and "Use team setting" can be that) needs the owner key the shell holds
 * (`fromOwnerPage`); one that narrows (removing a grant, silencing) needs only the page's own headers. Answering an
 * access or draft card from the Mac needs the owner key. Every row is `deny(SECRET)` on the phone.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { isDesktop } from '../desktop.js';
import { isCrossSiteRequest, isLoopback, isLoopbackHostHeader } from './agent-spawn-shared.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { fromPageHeaders } from './telegram.js';
import { telegramHub } from '../telegram/hub.js';
import { scopeOfContextRoot } from '../../lib/telegram/config.js';
import {
  LINE_ID_RE, PERSON_ID_RE, TOOL_NAME_RE, isMember, isStartId, personOf, readAccess, resolvePerson, startIdOf, writeAccess, type AccessChange, type AccessProof, type AccessStore, type Person, type PersonStatus,
} from '../../lib/access/profiles.js';
import { installedAgents } from '../../lib/slack/apps.js';
import { readSlackConfig } from '../../lib/slack/store.js';
import { listMcpTools } from '../../lib/access/mcp-list.js';
import { knownMcpServers } from '../../lib/super/lean-mcp.js';
import { CARD_ID_RE, openCards, type AccessCard, type CardChoice } from '../access/cards.js';
import { CHOICE_LABELS, accessCardButtons, accessChoiceLabel, alwaysDoLabel, cardAboutIds, jobSentence, draftCardButtons, draftChoiceLabel, macDraftChoices, requestCardButtons, type AccessButtonChoice, type JobSay } from '../../lib/access/card-text.js';
import { isDomainId, isGrantId, type DomainId, type GatePerson, type GrantId } from '../../lib/access/domains.js';
import { getAgent } from '../../lib/agents/store.js';
import type { Router } from '../router.js';

type Handler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string) => Promise<void>;

const WINDOW_TOKEN_HEADER = 'x-dreamcontext-window-token';

/** A run's call (a Super, a member, a child) carries its window key: never a profile reader or writer. */
const fromRun = (req: IncomingMessage) => req.headers[WINDOW_TOKEN_HEADER] !== undefined;

function pageReadOk(req: IncomingMessage): boolean {
  return isDesktop() && isLoopback(req) && isLoopbackHostHeader(req) && !isCrossSiteRequest(req) && !fromRun(req);
}

/** `?scope=global`: a global AI Team member's people; else this project's. */
function scopeOf(req: IncomingMessage, contextRoot: string): string {
  const q = new URL(req.url ?? '/', 'http://x').searchParams.get('scope');
  return q === 'global' ? 'global' : scopeOfContextRoot(contextRoot);
}

const people: Handler = async (req, res, _p, contextRoot) => {
  if (!pageReadOk(req)) { sendError(res, 403, 'owner_page_only', 'People and permissions are shown in the Mac app only.'); return; }
  const scope = scopeOf(req, contextRoot);
  const r = readAccess(scope);
  sendJson(res, 200, { people: peopleRows(r.store, contextRoot), team: teamRow(r.store, startOfScope(scope)), tools: r.store.tools, tamper: r.tamper });
};

/** The start this list may have: of the Slack workspace an agent of it is in now; null: none is. */
export function startOfScope(scope: string, home?: string): string | null {
  const team = readSlackConfig(home).config?.team?.id;
  return team && installedAgents(scope, home).length > 0 ? startIdOf(team) : null;
}

/** "Everyone in your Slack team" as the page draws it: its rows, none set yet included. */
export function teamRow(store: AccessStore, startId: string | null): { id: string; domains: NonNullable<Person['domains']> } | null {
  return startId ? { id: startId, domains: store.people[startId]?.domains ?? {} } : null;
}

/**
 * The People page's rows, newest first, each naming the agents the person asked by the name the
 * owner knows them by (`name: null` = the Super; a member that cannot be read keeps its slug).
 * `now`: their rows as every gate reads them, each from the team marked (`from`); `answers`: whether
 * they are answered at all with them. `teammate`: a full member, so the start reaches them. `follows`: a member with no choice of their own. The start is
 * no person and never a row here.
 */
export function peopleRows(store: AccessStore, contextRoot: string, home?: string, now: number = Date.now()) {
  const names = new Map<string, string>();
  const nameOf = (target: string): string | null => {
    if (target === 'super') return null;
    let title = names.get(target);
    if (title === undefined) {
      title = target;
      try { title = getAgent(contextRoot, target, home)?.title || target; } catch { /* the slug stands */ }
      names.set(target, title);
    }
    return title;
  };
  return Object.values(store.people).filter((p) => !isStartId(p.id)).sort((a, b) => b.since - a.since).map((p) => {
    const is = resolvePerson(store, p, now);
    const follows = isMember(p, now) && p.status !== 'silent' && !p.lines.length && !p.domains && !p.asks;
    return { ...p, asked: (p.asked ?? []).map((target) => ({ target, name: nameOf(target) })), now: is.domains, answers: is.status, teammate: isMember(p, now), follows };
  });
}

const mcpTools: Handler = async (req, res, _p, contextRoot) => {
  if (!pageReadOk(req)) { sendError(res, 403, 'owner_page_only', 'People and permissions are shown in the Mac app only.'); return; }
  const fresh = new URL(req.url ?? '/', 'http://x').searchParams.get('fresh') === '1';
  const projectRoot = dirname(contextRoot);
  let servers: Map<string, Record<string, unknown>>;
  try { servers = knownMcpServers(projectRoot); } catch { servers = new Map(); }
  const rows = await listMcpTools(projectRoot, servers, {}, fresh);
  sendJson(res, 200, { servers: rows });
};

/** The page's change, read strictly: one op, its own fields, nothing else. */
export function changeOf(b: Record<string, unknown>): AccessChange | null {
  const person = typeof b.person === 'string' && PERSON_ID_RE.test(b.person) ? b.person : null;
  switch (b.op) {
    case 'add-line':
      if (!person || (b.kind !== 'grant' && b.kind !== 'refusal') || typeof b.text !== 'string' || !b.text.trim()) return null;
      return { op: 'add-line', person, kind: b.kind, text: b.text };
    case 'remove-line':
      if (!person || typeof b.line !== 'string' || !LINE_ID_RE.test(b.line)) return null;
      return { op: 'remove-line', person, line: b.line };
    case 'status':
      if (!person || !['asked', 'allowed', 'silent'].includes(String(b.status))) return null;
      return { op: 'status', person, status: b.status as PersonStatus };
    case 'delete':
      return person ? { op: 'delete', person } : null;
    case 'domain': {
      // SG2: a row he can set and one of the four states; any other field is refused.
      const extra = Object.keys(b).some((k) => !['op', 'person', 'domain', 'state'].includes(k));
      if (!person || extra || !isGrantId(b.domain) || (b.state !== 'ask' && b.state !== 'grant' && b.state !== 'refusal' && b.state !== 'follow')) return null;
      // "Everything about the work" has no Never: that is "Stop answering".
      if (b.domain === 'all' && b.state === 'refusal') return null;
      return { op: 'domain', person, domain: b.domain, state: b.state };
    }
    case 'tools':
      if (!Array.isArray(b.tools) || b.tools.length > 200 || !b.tools.every((t) => typeof t === 'string' && TOOL_NAME_RE.test(t))) return null;
      return { op: 'tools', tools: b.tools as string[] };
    default:
      return null;
  }
}

const change: Handler = async (req, res, _p, contextRoot) => {
  if (fromRun(req) || !fromPageHeaders(req)) { sendError(res, 403, 'owner_page_only', 'Only the owner, in the app, changes who sees what.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const c = body ? changeOf(body) : null;
  if (!c) { sendError(res, 400, 'bad_body', 'Malformed change.'); return; }
  const proof: AccessProof = fromOwnerPage(req) ? { owner: true, via: 'page' } : { owner: false, via: 'page' };
  const scope = scopeOf(req, contextRoot);
  // The start: only its rows, and only for the workspace an agent of this list is in now.
  const start = 'person' in c && isStartId(c.person);
  if (start && (c.op !== 'domain' || c.person !== startOfScope(scope))) { sendError(res, 400, 'bad_body', 'Malformed change.'); return; }
  const r = writeAccess(scope, c, proof);
  if (!r.ok) {
    if (r.error === 'owner_required') { sendError(res, 403, 'owner_key_required', ownerRefusalMessage(req, 'This change lets more be shared: only the owner\'s own click in the app makes it.')); return; }
    sendError(res, r.error === 'not_found' ? 404 : 400, r.error, r.error === 'not_found' ? 'No such person or line.' : 'Malformed change.');
    return;
  }
  // What of theirs already waits on this goes now, each one checked again (izin-genis C6).
  const rooms = telegramHub()?.rooms;
  if (c.op === 'domain' && (c.state === 'grant' || c.state === 'follow')) { if (start) void rooms?.recheckTeam(scope, c.person).catch(() => undefined); else rooms?.recheckPerson(scope, c.person); }
  // Silenced or forgotten: every job of theirs is over, its words not kept.
  if (c.op === 'delete' || (c.op === 'status' && c.status === 'silent')) rooms?.endJobs(scope, c.person);
  sendJson(res, 200, { ok: true, ...(r.line ? { line: r.line } : {}) });
};

/** A card as the Mac shows it: the words, the draft, and its choices with their labels (the Mac
 *  builds its own words from the two lists, what an Always grants and what a Never refuses:
 *  plan izin-domain D8). The Mac shows a draft whole, so its Always always sends it too. `person`:
 *  the person as they stand now, for what of a draft is not open to them. `job`: what its yes says about
 *  the job (`RoomRunner.jobSay`); null: it opens none. */
export function cardView(c: AccessCard, person: GatePerson | null, job: JobSay | null = null): Record<string, unknown> {
  const { grants, refuses } = c;
  // The app is in English; it draws its own words and falls back to these.
  const lang = 'en' as const;
  const b = c.card === 'access' ? accessCardButtons({ grants, refuses, isNew: c.isNew, lang, job: !!job }) : c.card === 'request' ? requestCardButtons({ grants, lang }) : draftCardButtons({ grants, refuses, whole: true, lang });
  const label = (choice: AccessButtonChoice): string => {
    if (c.card === 'access') return accessChoiceLabel(choice, { grants, refuses, isNew: c.isNew, lang, job: !!job });
    if (c.card === 'draft') return draftChoiceLabel(choice, { grants, refuses, whole: true, lang });
    return choice === 'always' ? alwaysDoLabel(grants, lang) : CHOICE_LABELS[lang][choice];
  };
  return {
    id: c.id, card: c.card, target: c.target, roomTitle: c.roomTitle, carrier: c.carrier, person: c.person, personLabel: c.personLabel,
    isNew: c.isNew, firstInRoom: c.firstInRoom, words: c.words, topic: c.topic, kind: c.kind, at: c.at,
    grants, refuses, about: cardAboutIds(c, person),
    ...(job ? { job: { ...job, text: jobSentence(job, c.personLabel, lang) } } : {}),
    ...(c.draft !== undefined ? { draft: c.draft, why: c.why ?? '' } : {}),
    ...(c.files?.length ? { files: c.files } : {}),
    ...(c.voice?.text ? { voice: c.voice.text } : {}),
    ...(c.card === 'request' && c.summary !== undefined ? { summary: c.summary } : {}),
    // A Telegram copy rides this card (a Slack agent may have none): only then does the card say so.
    phone: c.tg !== undefined,
    choices: (c.card === 'draft' ? macDraftChoices(b.choices) : b.choices).map((choice) => ({ choice, label: label(choice) })),
  };
}

const cards: Handler = async (req, res, _p, contextRoot) => {
  if (!pageReadOk(req)) { sendError(res, 403, 'owner_page_only', 'These cards are shown in the Mac app only.'); return; }
  const out: Record<string, unknown>[] = [];
  for (const scope of [scopeOfContextRoot(contextRoot), 'global']) for (const c of openCards(scope)) out.push({ ...cardView(c, personOf(scope, c.person).person, telegramHub()?.rooms?.jobSay(scope, c) ?? null), scope: scope === 'global' ? 'global' : 'project' });
  out.sort((a, b) => Number(a.at) - Number(b.at));
  sendJson(res, 200, { cards: out });
};

/** The lists the pressed card showed: a press saves what he read, never what the card became since. */
function shownOf(b: Record<string, unknown> | null): { grants: GrantId[]; refuses: DomainId[]; job: boolean } | null | undefined {
  if (b?.grants === undefined && b?.refuses === undefined) return undefined;
  const { grants, refuses } = b;
  if (!Array.isArray(grants) || !Array.isArray(refuses) || !grants.every(isGrantId) || !refuses.every(isDomainId)) return null;
  // Did it say that its yes covers the job? Only then does a press open one.
  return { grants, refuses, job: b?.job === true };
}

const CHOICES = new Set<CardChoice>(['always', 'once', 'typed', 'deny', 'send', 'drop', 'approve', 'reject']);

const answer: Handler = async (req, res, params, contextRoot) => {
  if (fromRun(req) || !isDesktop() || !isLoopback(req) || !fromOwnerPage(req)) {
    sendError(res, 403, 'owner_key_required', ownerRefusalMessage(req, 'Only the owner\'s own click in the app answers this card.'));
    return;
  }
  if (!CARD_ID_RE.test(params.id ?? '')) { sendError(res, 400, 'bad_id', 'Malformed id.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const choice = body?.choice as CardChoice;
  if (!CHOICES.has(choice)) { sendError(res, 400, 'bad_body', 'Body must be { choice, text?, grants?, refuses? }.'); return; }
  const shown = shownOf(body);
  // A lasting choice names what it saves: without the lists it was pressed on, nothing is saved.
  if (shown === null || (shown === undefined && (choice === 'always' || choice === 'deny'))) { sendError(res, 400, 'bad_body', 'A lasting choice must name what the card showed: { grants, refuses }.'); return; }
  const text = typeof body?.text === 'string' ? body.text : undefined;
  const rooms = telegramHub()?.rooms;
  if (!rooms) { sendError(res, 503, 'telegram_unavailable', 'Telegram works only in the Mac app.'); return; }
  const scope = new URL(req.url ?? '/', 'http://x').searchParams.get('scope') === 'global' ? 'global' : scopeOfContextRoot(contextRoot);
  const r = await rooms.answerCard(scope, params.id, choice, 'mac', text, shown);
  if (!r.ok) {
    if (r.error === 'not_saved') { sendError(res, 500, r.error, 'It could not be saved, so nothing was sent. The card is still open.'); return; }
    sendError(res, r.error === 'stale' ? 409 : 400, r.error, r.error === 'stale' ? 'Bu istek artık geçerli değil.' : 'Kendim yazayım needs the line you write.');
    return;
  }
  sendJson(res, 200, { ok: true, label: r.label });
};

export function registerAccessRoutes(router: Router): void {
  router.get('/api/access/mcp-tools', mcpTools);
  router.get('/api/access/cards', cards);
  router.post('/api/access/cards/:id', answer);
  router.post('/api/access/change', change);
  router.get('/api/access', people);
}
