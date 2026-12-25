/**
 * Person permission profiles (slack-izin-profili C2, D7, G2, G3).
 *
 * One store per project, shared by every agent and both carriers:
 * `~/.dreamcontext/access/<scope>/people.json`, 0600 in 0700 folders, outside the brain and every
 * room's working folder (a room agent never reads it). A person is a carrier identity
 * (`tg:<userId>` | `slack:<teamId>:<userId>`), a label, a status (`asked` · `allowed` · `silent`)
 * and lines in the owner's own words: a grant ("gelir hariç uygulama metrikleri verilebilir") or a
 * refusal ("gelir verilmez"). Since plan izin-domain a person's permission is granted by DOMAIN
 * (`domains.ts`: Data & analytics, Revenue, Spend, Work & status, Product & docs; since izin-genis
 * also `all`, everything about the work, and `files`, files nobody can look into), each `grant` or
 * `refusal` (absent = ask; `all` has no refusal); a card never writes a topic line again, old ones
 * stay valid as written.
 * The store also holds the data tools the owner ticked for answering people (D9), and, since
 * izin-varsayilan, one reserved record per Slack workspace: the START every full member of it
 * follows for each row he did not set for them ({@link startIdOf}). It is a record like a person's,
 * in the same file under the same hash, so whatever loses his people loses the start with them.
 * Everybody who decides something reads the RESOLVED person ({@link personOf}).
 *
 * THE one writer is {@link writeAccess}. A change goes through only with a proof: the owner's press
 * on a card (Telegram, presser-checked; the Mac, with the owner key), his captured next private text
 * for a card, or the profiles route. WIDENING changes (a line added, a refusal removed, a silent or
 * new person allowed, a tool ticked, and anything after which some RESOLVED row reaches further: a
 * person deleted or set back to the team's setting while the start gives more) need an owner proof;
 * NARROWING ones (a grant removed, silenced, a tool unticked) go keyless. Nothing else (no CLI verb, agent route, room or
 * judge output) reaches it.
 *
 * Tamper: the file's hash is checked against its own content AND the hash this process last
 * wrote. A file someone else wrote is never adopted: every person reads `asked`, no tool is
 * ticked, and the caller tells the owner once.
 */
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJsonUnder, writeJsonUnder } from '../telegram/config.js';
import { HIDDEN_CHARS } from '../hidden-chars.js';
import { GRANT_IDS, isGrantId, reaches, stateOf, withTeam, type AskMap, type CutMap, type DomainMap, type GrantId } from './domains.js';

export const PERSON_ID_RE = /^(?:tg:\d{1,20}|slack:[TE][A-Z0-9]{2,20}:[UW][A-Z0-9]{2,20})$/;
/** A project scope, or `global` (a global AI Team member's bot keeps its own people), as Telegram's. */
export const ACCESS_SCOPE_RE = /^(?:[0-9a-f]{16}|global)$/;
export const LINE_ID_RE = /^[a-z0-9]{8}$/;
/** A data tool by its full Claude Code name: `mcp__<server>__<tool>`. Never a wildcard. */
export const TOOL_NAME_RE = /^mcp__[a-z0-9_-]{1,40}__[A-Za-z0-9_.-]{1,80}$/;
/** A line in the owner's words: one sentence, never a page. */
export const LINE_MAX = 300;
export const LABEL_MAX = 64;
/** An agent a person asked: `super` or a member slug, the room carrier's own target name. */
export const AGENT_TARGET_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ASKED_MAX = 6;
/** How long Slack's last word that somebody is a full member counts, when it cannot be asked again. */
export const MEMBER_KEEP_MS = 7 * 24 * 3_600_000;

const SLACK_ID_RE = /^slack:([TE][A-Z0-9]{2,20}):([UW][A-Z0-9]{2,20})$/;
/** The reserved user of the start's record; Slack's own ids are longer. */
const START_USER = 'UTEAM';

/** The record every full member of a Slack workspace starts from (izin-varsayilan C1). */
export const startIdOf = (team: string): string => `slack:${team}:${START_USER}`;
export const isStartId = (id: string): boolean => SLACK_ID_RE.exec(id)?.[2] === START_USER;
/** The Slack workspace of a person's id; null on another carrier. */
export const workspaceOf = (id: string): string | null => SLACK_ID_RE.exec(id)?.[1] ?? null;

export type PersonStatus = 'asked' | 'allowed' | 'silent';
export type LineSource = 'card' | 'typed' | 'page';

export interface AccessLine {
  id: string;
  kind: 'grant' | 'refusal';
  text: string;
  source: LineSource;
  at: number;
}

export interface Person {
  id: string;
  label: string;
  carrier: 'telegram' | 'slack';
  status: PersonStatus;
  lines: AccessLine[];
  /** Where the person was seen (`<room title>` as the carrier shows it), newest first. */
  seen: string[];
  /** The agents the person wrote to (`super` or a member's slug), newest first. Older files lack it. */
  asked?: string[];
  since: number;
  /** A Slack user of another workspace (Slack Connect). */
  otherTeam?: true;
  /** The person's domain states (plan izin-domain C2); absent = ask for every domain. Kept inside
   *  `people`, so the file's hash covers it. */
  domains?: DomainMap;
  /** Own "Ask me" rows (C3): they stand against the team's Always. Beside `domains`, so an older
   *  version keeps them. */
  asks?: AskMap;
  /** When his act last made a row narrower, or silenced them (`person`): what ends a job's yes. */
  cuts?: CutMap;
  /** When Slack last said they are a full member of their id's workspace (C4). Only the hub's own
   *  lookup writes it (the `seen` op). */
  member?: number;
}

export interface AccessStore {
  v: 1;
  people: Record<string, Person>;
  /** The data tools the agents may use to answer people (D9), by full name. */
  tools: string[];
}

export const emptyAccess = (): AccessStore => ({ v: 1, people: {}, tools: [] });

export function accessBase(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'access');
}

export function accessFile(scope: string, home: string = homedir()): string {
  if (!ACCESS_SCOPE_RE.test(scope)) throw new Error('invalid access scope');
  return join(accessBase(home), scope, 'people.json');
}

const HIDDEN = new RegExp(`[${HIDDEN_CHARS}\\ufe00-\\ufe0f\\u{e0000}-\\u{e007f}]`, 'gu');

/** A line as stored: hidden characters out, one line, at most LINE_MAX. */
export function cleanLine(text: string): string {
  return String(text ?? '').replace(HIDDEN, '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LINE_MAX);
}

/** A label as stored: one short line, no brackets. */
export function cleanLabel(text: string): string {
  return String(text ?? '').replace(HIDDEN, '').replace(/[\r\n\t]+/g, ' ').replace(/[<>«»[\]{}]/g, '').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
}

function isLine(v: unknown): v is AccessLine {
  const l = v as Record<string, unknown> | null;
  return !!l && typeof l.id === 'string' && LINE_ID_RE.test(l.id) && (l.kind === 'grant' || l.kind === 'refusal')
    && typeof l.text === 'string' && l.text.length > 0 && l.text.length <= LINE_MAX
    && (l.source === 'card' || l.source === 'typed' || l.source === 'page') && typeof l.at === 'number';
}

/** The domains as the gate reads them: an unknown id (an older or newer binary's) or a bad entry is
 *  dropped, never adopted and never a tamper (the next write of this binary leaves it out). */
function cleanDomains(v: unknown): DomainMap | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: DomainMap = {};
  for (const [k, e] of Object.entries(v as Record<string, unknown>)) {
    const x = e as Record<string, unknown> | null;
    if (!isGrantId(k) || !x || typeof x !== 'object' || (k === 'all' && x.state !== 'grant')) continue;
    if ((x.state !== 'grant' && x.state !== 'refusal') || (x.source !== 'card' && x.source !== 'typed' && x.source !== 'page') || typeof x.at !== 'number') continue;
    out[k] = { state: x.state, source: x.source, at: x.at };
  }
  return Object.keys(out).length ? out : undefined;
}

const SOURCES: readonly unknown[] = ['card', 'typed', 'page'];

/** Own "Ask me" rows as read: an entry out of shape still reads as Ask me, never dropped. */
function cleanAsks(v: unknown): AskMap | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: AskMap = {};
  for (const [k, e] of Object.entries(v as Record<string, unknown>)) {
    if (!isGrantId(k)) continue;
    const x = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
    out[k] = { source: SOURCES.includes(x.source) ? x.source as LineSource : 'page', at: typeof x.at === 'number' ? x.at : 0 };
  }
  return Object.keys(out).length ? out : undefined;
}

function cleanCuts(v: unknown): CutMap | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: CutMap = {};
  for (const [k, at] of Object.entries(v as Record<string, unknown>)) if ((isGrantId(k) || k === 'person') && typeof at === 'number') out[k] = at;
  return Object.keys(out).length ? out : undefined;
}

function isPerson(id: string, v: unknown): v is Person {
  const p = v as Record<string, unknown> | null;
  return !!p && p.id === id && PERSON_ID_RE.test(id) && typeof p.label === 'string' && p.label.length <= LABEL_MAX
    && (p.carrier === 'telegram' || p.carrier === 'slack') && (p.status === 'asked' || p.status === 'allowed' || p.status === 'silent')
    && Array.isArray(p.lines) && (p.lines as unknown[]).every(isLine)
    && Array.isArray(p.seen) && (p.seen as unknown[]).every((s) => typeof s === 'string' && s.length <= 80)
    && (p.asked === undefined || (Array.isArray(p.asked) && (p.asked as unknown[]).every((a) => typeof a === 'string' && AGENT_TARGET_RE.test(a))))
    && typeof p.since === 'number' && (p.otherTeam === undefined || p.otherTeam === true)
    && (p.domains === undefined || (!!p.domains && typeof p.domains === 'object' && !Array.isArray(p.domains)));
}

function isStore(v: unknown): v is AccessStore & { hash?: string } {
  const s = v as Record<string, unknown> | null;
  if (!s || s.v !== 1 || !s.people || typeof s.people !== 'object' || Array.isArray(s.people) || !Array.isArray(s.tools)) return false;
  if (!(s.tools as unknown[]).every((t) => typeof t === 'string' && TOOL_NAME_RE.test(t))) return false;
  return Object.entries(s.people as Record<string, unknown>).every(([id, p]) => isPerson(id, p));
}

function hashOf(store: AccessStore): string {
  return createHash('sha256').update(JSON.stringify({ v: store.v, people: store.people, tools: store.tools })).digest('hex');
}

/** What this process last wrote, per file: a file whose hash differs was written by someone else. */
const written = new Map<string, string>();

export interface AccessRead {
  store: AccessStore;
  /** The file exists but this process cannot trust it: everyone reads `asked`, no tool ticked. */
  tamper: boolean;
}

/** The store (fresh when absent). Never throws. */
export function readAccess(scope: string, home: string = homedir()): AccessRead {
  let file: string;
  try { file = accessFile(scope, home); } catch { return { store: emptyAccess(), tamper: false }; }
  const r = readJsonUnder(accessBase(home), file);
  if (!r.ok) return { store: emptyAccess(), tamper: r.reason !== 'absent' };
  if (!isStore(r.value)) return { store: emptyAccess(), tamper: true };
  const { hash, ...body } = r.value;
  const store: AccessStore = { v: 1, people: body.people, tools: body.tools };
  const known = written.get(file);
  if (typeof hash !== 'string' || hash !== hashOf(store) || (known !== undefined && known !== hash)) return { store: emptyAccess(), tamper: true };
  if (known === undefined) written.set(file, hash);
  // AFTER the hash check: only the domains this binary knows, in a well-formed entry, are read.
  for (const p of Object.values(store.people)) {
    const d = cleanDomains(p.domains);
    if (d) p.domains = d; else delete p.domains;
    const asks = cleanAsks(p.asks);
    if (asks) p.asks = asks; else delete p.asks;
    const cuts = cleanCuts(p.cuts);
    if (cuts) p.cuts = cuts; else delete p.cuts;
    if (typeof p.member !== 'number') delete p.member;
  }
  return { store, tamper: false };
}

/** A person as every gate reads them: their own rows, the team's for the rest. `known`: he answered
 *  them himself (the status as stored), whatever the start gives. */
export type ResolvedPerson = Person & { known: PersonStatus };

/** Does Slack's last word still count them a full member of their workspace? */
export function isMember(p: Pick<Person, 'member'>, now: number): boolean {
  return p.member !== undefined && now - p.member <= MEMBER_KEEP_MS;
}

/** The start of a person's own workspace, if he set one. */
export function startOf(store: AccessStore, personId: string): Person | null {
  const team = workspaceOf(personId);
  return team && !isStartId(personId) ? store.people[startIdOf(team)] ?? null : null;
}

/** THE resolved person of a store (C2). `member`: count them a member whatever the record says
 *  (what a change may open, never what is read). */
export function resolvePerson(store: AccessStore, p: Person, now: number, member = false): ResolvedPerson {
  return { ...withTeam(p, member || isMember(p, now) ? startOf(store, p.id) : null), known: p.status };
}

/** One person as the gate reads them: `asked` when unknown or when the store is not trusted. The
 *  start itself is nobody. */
export function personOf(scope: string, personId: string, home: string = homedir(), now: number = Date.now()): { person: ResolvedPerson | null; tamper: boolean } {
  const r = readAccess(scope, home);
  const p = isStartId(personId) ? undefined : r.store.people[personId];
  return { person: p ? resolvePerson(r.store, p, now) : null, tamper: r.tamper };
}

// ── The one writer ──

/** Who is behind a change. `owner: true` only from a presser-checked Telegram card, the Mac card
 *  or page with the owner key, or his captured private text. `observed`: the server noting a
 *  person it saw (a new `asked` record or a fresher label), never a line or a status. */
export type AccessProof =
  | { owner: true; via: LineSource }
  | { owner: false; via: 'page' }
  | { owner: false; via: 'observed' };

export type AccessChange =
  | { op: 'seen'; person: string; label: string; carrier: 'telegram' | 'slack'; where: string; agent?: string; otherTeam?: boolean; /** Slack's own word: when it said they are a full member, or false; absent = it could not say. */ member?: number | false }
  | { op: 'add-line'; person: string; kind: 'grant' | 'refusal'; text: string }
  | { op: 'remove-line'; person: string; line: string }
  | { op: 'status'; person: string; status: PersonStatus }
  | { op: 'delete'; person: string }
  | { op: 'tools'; tools: string[] }
  /** A row's state (plan izin-domain C2, izin-genis C1; `all` is never refused). `ask`: his own
   *  "Ask me" for them; `follow`: no choice of its own, the team's setting (C3). */
  | { op: 'domain'; person: string; domain: GrantId; state: 'ask' | 'grant' | 'refusal' | 'follow' };

export type AccessWriteResult = { ok: true; store: AccessStore; line?: AccessLine } | { ok: false; error: 'owner_required' | 'not_found' | 'invalid' };

/** How far a resolved person reaches on one row: 2 answered, 1 asked about, 0 never. */
function reach(p: ResolvedPerson, row: GrantId): 0 | 1 | 2 {
  if (stateOf(p, row) === 'refusal') return 0;
  // `all` reaches what fits no domain.
  return p.status === 'allowed' && reaches(p, row === 'all' ? 'other' : row) ? 2 : 1;
}

/**
 * Does a change open a row the start gives (SG1)? The resolved person before and after, every id of
 * the workspace read as a member however old Slack's word is, and somebody deleted read as somebody
 * who writes again: with their own Never and Ask me gone, the start is all that is left.
 */
function opensByStart(store: AccessStore, c: Extract<AccessChange, { op: 'status' | 'delete' | 'domain' }>): boolean {
  const p = store.people[c.person];
  const start = p ? startOf(store, c.person) : null;
  if (!p || !start) return false;
  const after = structuredClone(p);
  if (c.op === 'delete') { Object.assign(after, { status: 'asked', lines: [] }); delete after.domains; delete after.asks; }
  else if (c.op === 'status') after.status = c.status;
  else setRow(after, c.domain, c.state, 'page', 0);
  const was = resolvePerson(store, p, 0, true);
  const now = resolvePerson(store, after, 0, true);
  // A typed "never" goes with the record, and the start answers them by itself from then on.
  if (c.op === 'delete' && now.status === 'allowed' && p.lines.some((l) => l.kind === 'refusal')) return true;
  return GRANT_IDS.some((row) => reach(now, row) > reach(was, row) && (c.op === 'domain' || reach(now, row) === 2));
}

/** One row of a stored record, set. An own "Everything" takes the own Ask me rows with it (never
 *  the unread files': it does not reach them). */
function setRow(p: Person, row: GrantId, state: 'ask' | 'grant' | 'refusal' | 'follow', source: LineSource, at: number): void {
  const domains = { ...p.domains };
  const asks = { ...p.asks };
  delete domains[row];
  delete asks[row];
  if (state === 'grant' || state === 'refusal') domains[row] = { state, source, at };
  // The start has nothing to follow: its Ask me is no choice at all.
  else if (state === 'ask' && !isStartId(p.id)) asks[row] = { source, at };
  if (row === 'all' && state === 'grant') for (const id of GRANT_IDS) if (id !== 'files') delete asks[id];
  if (Object.keys(domains).length) p.domains = domains; else delete p.domains;
  if (Object.keys(asks).length) p.asks = asks; else delete p.asks;
}

/** Does this change let more leave than before? (needs the owner). */
export function widens(store: AccessStore, c: AccessChange): boolean {
  if (c.op === 'status' || c.op === 'delete' || c.op === 'domain') { if (opensByStart(store, c)) return true; }
  switch (c.op) {
    case 'seen': return false;
    case 'add-line': return true;
    case 'remove-line': {
      const l = store.people[c.person]?.lines.find((x) => x.id === c.line);
      return l?.kind === 'refusal';
    }
    case 'status': return c.status === 'allowed' && store.people[c.person]?.status !== 'allowed';
    case 'delete': return false;
    case 'tools': return c.tools.some((t) => !store.tools.includes(t));
    case 'domain': {
      // SG1: a grant widens when it is new OR the person is still `asked` (a grant there allows
      // them); lifting a refusal widens. A refusal, or clearing a grant, narrows.
      const p = store.people[c.person];
      const cur = p?.domains?.[c.domain]?.state;
      if (c.state === 'grant') return cur !== 'grant' || p?.status === 'asked';
      if (c.state === 'ask' || c.state === 'follow') return cur === 'refusal';
      return false;
    }
  }
}

function lineId(): string {
  const b = randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += (b[i] % 36).toString(36);
  return s;
}

/** What his act made narrower, stamped on the record (C3): each row that reaches less now, and the
 *  domain he set to Ask me ("By domain" is no such row: it counts only when it took something back). A row that only widened gets none, so an "Always" ends no job. */
function stampCuts(p: Person, was: ResolvedPerson, now: ResolvedPerson, at: number, asked?: GrantId): void {
  for (const row of GRANT_IDS) if ((row === asked && row !== 'all') || reach(now, row) < reach(was, row)) p.cuts = { ...p.cuts, [row]: at };
}

/**
 * THE writer (G2). Reads the store fresh (a tampered one starts empty: its content is never
 * adopted), applies one change if its proof allows it, writes, and returns the new store.
 */
export function writeAccess(scope: string, change: AccessChange, proof: AccessProof, home: string = homedir(), now: number = Date.now()): AccessWriteResult {
  let file: string;
  try { file = accessFile(scope, home); } catch { return { ok: false, error: 'invalid' }; }
  const store = readAccess(scope, home).store;
  if (proof.via === 'observed' && change.op !== 'seen') return { ok: false, error: 'owner_required' };
  // The start is no person: it has rows and nothing else.
  if ('person' in change && isStartId(change.person) && change.op !== 'domain') return { ok: false, error: 'invalid' };
  if (widens(store, change) && !proof.owner) return { ok: false, error: 'owner_required' };
  let line: AccessLine | undefined;
  switch (change.op) {
    case 'seen': {
      if (!PERSON_ID_RE.test(change.person)) return { ok: false, error: 'invalid' };
      const label = cleanLabel(change.label) || change.person;
      const where = cleanLabel(change.where).slice(0, 80);
      const agent = change.agent && AGENT_TARGET_RE.test(change.agent) ? change.agent : '';
      const member = typeof change.member === 'number' && workspaceOf(change.person) !== null ? change.member : undefined;
      const p = store.people[change.person];
      if (!p) {
        store.people[change.person] = {
          id: change.person, label, carrier: change.carrier, status: 'asked', lines: [], seen: where ? [where] : [],
          ...(agent ? { asked: [agent] } : {}), since: now,
          ...(change.otherTeam ? { otherTeam: true as const } : {}), ...(member !== undefined ? { member } : {}),
        };
      } else {
        // Slack's "no" counts at once; when it could not say, its last word stands.
        const fresh = change.member === undefined || p.member === member;
        const same = p.label === label && (!where || p.seen[0] === where) && (!agent || p.asked?.[0] === agent) && fresh;
        if (same) return { ok: true, store };
        if (member !== undefined) p.member = member; else if (change.member === false) delete p.member;
        p.label = label;
        if (where) p.seen = [where, ...p.seen.filter((s) => s !== where)].slice(0, 6);
        if (agent) p.asked = [agent, ...(p.asked ?? []).filter((a) => a !== agent)].slice(0, ASKED_MAX);
      }
      break;
    }
    case 'add-line': {
      const p = store.people[change.person];
      const text = cleanLine(change.text);
      if (!p || !text) return { ok: false, error: p ? 'invalid' : 'not_found' };
      line = { id: lineId(), kind: change.kind, text, source: proof.via === 'observed' ? 'page' : proof.via, at: now };
      p.lines = [...p.lines.filter((l) => !(l.kind === change.kind && l.text === text)), line];
      // A line the owner wrote is his yes to answering this person at all (D11).
      if (p.status === 'asked' && change.kind === 'grant') p.status = 'allowed';
      break;
    }
    case 'remove-line': {
      const p = store.people[change.person];
      if (!p) return { ok: false, error: 'not_found' };
      if (!p.lines.some((l) => l.id === change.line)) return { ok: false, error: 'not_found' };
      p.lines = p.lines.filter((l) => l.id !== change.line);
      break;
    }
    case 'status': {
      const p = store.people[change.person];
      if (!p) return { ok: false, error: 'not_found' };
      if (p.status === change.status) break;
      const was = resolvePerson(store, p, now);
      p.status = change.status;
      const is = resolvePerson(store, p, now);
      // Silenced, or not answered any more: whatever ran on his yes to this person is over.
      if (change.status === 'silent' || (was.status === 'allowed' && is.status !== 'allowed')) p.cuts = { ...p.cuts, person: now };
      stampCuts(p, was, is, now);
      break;
    }
    case 'delete': {
      if (!store.people[change.person]) return { ok: false, error: 'not_found' };
      delete store.people[change.person];
      break;
    }
    case 'tools': {
      if (!change.tools.every((t) => TOOL_NAME_RE.test(t))) return { ok: false, error: 'invalid' };
      store.tools = [...new Set(change.tools)].sort();
      break;
    }
    case 'domain': {
      // SG2: a known row and one of the four states, nothing else.
      const { domain, state } = change;
      if (!isGrantId(domain) || !['ask', 'grant', 'refusal', 'follow'].includes(state) || (domain === 'all' && state === 'refusal')) return { ok: false, error: 'invalid' };
      const start = isStartId(change.person);
      if (start && (state === 'follow' || !PERSON_ID_RE.test(change.person))) return { ok: false, error: 'invalid' };
      // His first press on the start makes its record.
      const p = store.people[change.person] ?? (start && state !== 'ask' && proof.owner
        ? { id: change.person, label: 'Slack team', carrier: 'slack' as const, status: 'allowed' as const, lines: [], seen: [], since: now } : undefined);
      if (!p) return !start ? { ok: false, error: 'not_found' } : state === 'ask' ? { ok: true, store } : { ok: false, error: 'owner_required' };
      // Under an own "Everything" a row is Always or Never: nothing there asks.
      if (state === 'ask' && domain !== 'all' && domain !== 'files' && p.domains?.all?.state === 'grant') return { ok: false, error: 'invalid' };
      // Idempotent: a choice that already stands changes nothing.
      if (state === 'ask' ? !p.domains?.[domain] && (start || !!p.asks?.[domain]) : state === 'follow' && !p.domains?.[domain] && !p.asks?.[domain]) return { ok: true, store };
      const team = start ? workspaceOf(p.id) : null;
      // Read as members, all of them: a cut outlives a membership that lapses.
      const theirs = team ? Object.values(store.people).filter((x) => x.id !== p.id && workspaceOf(x.id) === team).map((x) => ({ x, was: resolvePerson(store, x, now, true) })) : [];
      const was = resolvePerson(store, p, now);
      setRow(p, domain, state, proof.via === 'observed' ? 'page' : proof.via, now);
      store.people[p.id] = p;
      // A row he granted is his yes to answering this person at all (as a grant line).
      if (p.status === 'asked' && state === 'grant') p.status = 'allowed';
      stampCuts(p, was, resolvePerson(store, p, now), now, state === 'ask' ? domain : undefined);
      for (const { x, was: before } of theirs) stampCuts(x, before, resolvePerson(store, x, now, true), now);
      break;
    }
  }
  const hash = hashOf(store);
  writeJsonUnder(accessBase(home), file, { ...store, hash }, home);
  written.set(file, hash);
  return { ok: true, store, ...(line ? { line } : {}) };
}

/** Tests only: forget what this process wrote (a restart). */
export function _resetAccessMemory(): void { written.clear(); }
