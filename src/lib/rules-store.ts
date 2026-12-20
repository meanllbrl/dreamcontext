/**
 * The learned-rules stores (learning loop C2).
 *
 * Three stores, one shape: the personal one under `~/.dreamcontext/me/rules.json` (dir 0700, file
 * 0600, never synced, with `me.json {emails}`), the project one at `_dream_context/core/RULES.json`
 * (git-tracked, created by the first `learn`), and one per AI Team member (plan global-uye-ogrenme
 * D1): a global member's at `~/.dreamcontext/agents/<slug>/rules.json` (machine-local, 0700/0600), a
 * project member's at `_dream_context/agents/<slug>.rules.json` (git-ignored unless the member is
 * shared). A member's store is written through ONE gate ({@link memberWriteGate}): an agent only adds
 * or narrows there, and a rule rides only on his proven words. A rule is a record with a history of events; every
 * field an agent, the card or a view reads is DERIVED from the events on every read
 * ({@link deriveRule}). `undo`, `supersede` and `drop` are sticky: only a later `keep` (or a new
 * replace) changes them, and a `same` after an `undo` adds the saying and leaves the rule undone.
 *
 * Brain sync merges a conflicted project store by the union of records by id and, inside a record,
 * the union of events by `eid` ({@link mergeRulesStores}): nothing is chosen, so nothing is lost.
 *
 * After every write (and every merge) the store rewrites one readable view, generated and never
 * parsed back: `knowledge/patterns/learned-rules.md` for the project, `~/.dreamcontext/me/preferences.md`
 * for him. A hand edit of a view is not applied and not lost: it is copied aside and the caller
 * is told to use `learn edit`.
 *
 * Text is checked at write AND at render (G3). At write every check runs, lengths included. At
 * render only safety counts (a <tag>, empty text): a synced or hand-edited rule that is merely long
 * is still delivered whole; one that fails is listed as invalid and named by doctor and sleep, never
 * dropped quietly. Every path is checked (G2): no symlink, contained.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { withFileLockSync } from './file-lock.js';
import { amendmentRisks, REMOVAL_RISKS } from './agents/amendment-risks.js';
import { globalAgentHome, listGlobalAgentSlugs } from './agents/scope.js';
import { isSafeAutomationSlug } from './agents/slot.js';
import { quoteCoversChange } from './owner-quote.js';
import { isSafePersonSlug, readPeople } from './people-store.js';
import { resolveActivePerson } from './people-resolve.js';
import { ownerWordsSlug, personGate, personRulesRel, personRulesViewRel } from './person-gate.js';
import type { MemoryLink, MemorySeverity } from './memory-record.js';
import { keyPath, realPath } from './real-path.js';
import { learnNextStep } from './learn-next-step.js';

// ─── Shape ──────────────────────────────────────────────────────────────────

export const RULES_JSON_REL = 'core/RULES.json';
/**
 * The LEGACY project view (before plan kural-yeri). A new project write renders {@link PROJECT_RULES_VIEW_REL}
 * and removes this file while it still says `generated: true`; an old CLI on the same brain writes it again
 * (cosmetic for one release).
 */
export const LEARNED_RULES_VIEW_REL = 'knowledge/patterns/learned-rules.md';
/** The project store's readable view (plan kural-yeri decision 3). */
export const PROJECT_RULES_VIEW_REL = 'core/RULES.md';
export const RULES_STORE_VERSION = 1;
/** A rule said again on another occasion stays at the front this long. */
export const HOT_DAYS = 7;
export const TEXT_LIMITS = { headline: 60, text: 240, phrase: 120, quote: 200 } as const;

/**
 * `me` is the person-global layer (`~/.dreamcontext/me/rules.json`): its stored name stays `me` so an
 * older CLI on the same Mac still reads it; the memory index maps it to `person-global`. `person` is one
 * roster person's layer in this project (`people/<slug>/rules.json`, plan kural-yeri decision 3).
 */
export type RuleScope = 'me' | 'project' | 'member' | 'person';
export type RuleBy = 'owner' | 'sleep' | 'agent' | 'migration';
export type RuleOp = 'create' | 'edit' | 'same' | 'replace' | 'supersede' | 'undo' | 'keep' | 'drop' | 'restore';
export type AtTag = 'always' | 'report' | 'ask' | 'plan' | 'build' | 'act';
export const AT_TAGS: readonly AtTag[] = ['always', 'report', 'ask', 'plan', 'build', 'act'];
export type RuleStatus = 'active' | 'proposed' | 'superseded' | 'undone' | 'invalid';

export interface RuleQuote {
  /** His words, redacted, at most {@link TEXT_LIMITS.quote}. */
  text: string;
  /** The ledger turn it was found in ('' when none: a terminal, a card answer). */
  turn: string;
  via: string;
  /** The occasion of that turn ('' when none: such a saying never raises `repeats`). */
  occasion: string;
}

export interface RuleSupersedes {
  /** Relative to the context root. */
  path: string;
  excerpt: string;
}

export interface RuleEvent {
  eid: string;
  at: string;
  op: RuleOp;
  by: RuleBy;
  /** The conversation that made the event (its first key), '' when none. */
  conversation: string;
  /** create / replace / same: what gate G1 said for this call. */
  status?: 'active' | 'proposed';
  headline?: string;
  text?: string;
  says?: string[];
  when?: string;
  /** edit: null clears it (a revert of the edit that first set it). */
  at_tag?: AtTag | null;
  doc?: string;
  quotes?: RuleQuote[];
  /** edit (an agent's or sleep's improvement, a revert) and drop (`learn tidy`): why, in one line. */
  why?: string;
  /** edit: the base the editor read (the eid of the newest change of a rule field). */
  base?: string;
  /** replace: the rule replaced; supersede: the rule that replaced this one; restore: the undone rule that gave it back. */
  ref?: string;
  /** replace: further rules of the same store this record replaces with `ref` (a merge, `--replaces` repeated). */
  also?: string[];
  supersedes?: RuleSupersedes[];
  /** edit: the scope a moved rule went to. */
  moved_to?: RuleScope;
  /** restore: the status the rule had before it was superseded (never more than that). */
  prior_status?: 'active' | 'proposed' | 'undone';
  prior_dropped?: boolean;
  /** create / replace: the rule judge could not place it (Doc 2026-11-25): it waits for HIS word.
   *  A later `same` (a re-run, his words again, the judge's own merge) never puts it in force; only keep. */
  held?: boolean;
  /** edit: a title filled in for a rule that had only its text's cut start (`learn title`); sets `headline` only. */
  fill?: boolean;
  // ── Memory tags (plan kural-yeri C3): ride on create / replace / edit, newest write wins. An older
  //    CLI keeps them (it never rewrites an event) and ignores them. ──
  /** Event paths (`design/ui`); an empty list clears them. */
  paths?: string[];
  key?: string;
  loadWhen?: string;
  always?: boolean;
  severity?: MemorySeverity;
  /** `person:<slug>` | `agent` | `sleep`. */
  learnedBy?: string;
  links?: MemoryLink[];
  /** The sleep tagging run that wrote this event (`memory undo <run>`). */
  run?: string;
  /** The target side of a move: the layer the rule came from (`project`, `me`, `person:<slug>`, `member:<slug>`). */
  moved_from?: string;
  /**
   * With `moved_from`: this move was the Undo of a move (C12), returning the rule to its old layer.
   * An Undo never takes it as a move to reverse: the next Undo of that record is an ordinary undo.
   */
  move_back?: true;
  /**
   * The rules a write placed as winning over (C11) while it was still `proposed`: they stay in force
   * (its `links` say only `contradicts`) until his keep supersedes them ({@link supersedeReplaced}).
   */
  pending_supersedes?: string[];
  /** The person a person-store event was written for (informational; the record's `person` decides). */
  person?: string;
  /** The agent kinds the rule is for (tag, newest write wins); an empty list clears it (derived again). */
  audience?: AgentKind[];
}

/**
 * The kinds of agent a rule can be for: the Super Agent, a Super child, this project's AI Team
 * member, a global member working here as a guest.
 */
export const AGENT_KINDS = ['super', 'child', 'member', 'global'] as const;
export type AgentKind = typeof AGENT_KINDS[number];
export const isAgentKind = (x: unknown): x is AgentKind => typeof x === 'string' && (AGENT_KINDS as readonly string[]).includes(x);

/** The tag fields an event may set (plan kural-yeri C3). */
export const TAG_FIELD_KEYS = ['paths', 'key', 'loadWhen', 'always', 'severity', 'learnedBy', 'links', 'audience'] as const;
export type TagFieldKey = typeof TAG_FIELD_KEYS[number];
export interface RuleTags { paths?: string[]; key?: string; loadWhen?: string; always?: boolean; severity?: MemorySeverity; learnedBy?: string; links?: MemoryLink[]; audience?: AgentKind[] }

/** True when the event sets at least one tag field. */
export function setsTagField(e: RuleEvent): boolean {
  return TAG_FIELD_KEYS.some((k) => e[k] !== undefined);
}

export interface RuleRecord {
  id: string;
  scope: RuleScope;
  /** The member a `member` record belongs to (its slug); absent on the other scopes. */
  member?: string;
  /** The person a `person` record belongs to (its roster slug); must match its store's folder. */
  person?: string;
  created: { at: string; by: RuleBy; person: string };
  events: RuleEvent[];
}

export interface RulesStoreFile {
  version: number;
  rules: RuleRecord[];
  /**
   * Entries of the stored list that are not records (a bad hand edit, a newer writer). Never read,
   * never rewritten away: they are written back verbatim. Their own malformed events, likewise,
   * stay inside their record and are skipped by every read ({@link eventsOf}).
   */
  foreign?: unknown[];
  /** sha256 of the view this store last wrote (a hand edit is told apart by it). */
  view_hash?: string;
  /**
   * In memory only (never written): ids of records this read skipped as invalid (a person store's
   * record naming another person). The records themselves stay in {@link foreign}, written back verbatim.
   */
  invalid_ids?: string[];
}

export class RulesStoreError extends Error {
  constructor(message: string, readonly code: 'unreadable' | 'unsafe' | 'invalid' | 'missing' | 'refused') {
    super(message);
    this.name = 'RulesStoreError';
  }
}

// ─── Ids ────────────────────────────────────────────────────────────────────

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function base32(n: number): string {
  const bytes = randomBytes(n);
  let out = '';
  for (let i = 0; i < n; i++) out += B32[bytes[i]! & 31];
  return out;
}
/** 10 random base-32 characters. */
export function newRuleId(): string { return base32(10); }
export function newEventId(): string { return base32(12); }
export const RULE_ID_RE = /^[a-z2-7]{10}$/;

// ─── Text (G3) ──────────────────────────────────────────────────────────────

const TAG_RE = /<[^<>\n]*>/;

export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Why these fields cannot be a rule, or null. At write (the default) every check runs, lengths
 * included, so a long rule is refused with a message saying so. At render (`render: true`) only
 * what makes a rule unsafe or empty counts: a stored rule that is merely long (a hand edit, a
 * teammate's sync, a translation) is still delivered whole, never dropped for its length, and a
 * stray line break is folded to a space, never a reason to drop it.
 */
export function validateRuleText(f: { headline?: string; text?: string; says?: string[]; when?: string }, opts: { render?: boolean } = {}): string | null {
  const check = (label: string, v: string | undefined, max: number): string | null => {
    if (v === undefined) return null;
    if (!opts.render && /[\r\n]/.test(v)) return `${label} must be one line`;
    if (TAG_RE.test(v)) return `${label} must not carry <tags>`;
    if (!opts.render && v.length > max) return `${label} is ${v.length} chars, at most ${max}: say it shorter (his own words stay in --quote)`;
    return null;
  };
  if (f.headline !== undefined && !f.headline.trim()) return 'headline is empty';
  if (f.text !== undefined && !f.text.trim()) return 'text is empty';
  return check('headline', f.headline, TEXT_LIMITS.headline)
    ?? check('text', f.text, TEXT_LIMITS.text)
    ?? check('when', f.when, TEXT_LIMITS.phrase)
    ?? (f.says ?? []).map((p) => check('phrase', p, TEXT_LIMITS.phrase)).find((r) => r !== null)
    ?? null;
}

/** A headline that IS the rule: the text itself, or its first words when it is longer. */
export function headlineFrom(text: string): string {
  const t = oneLine(text);
  if (t.length <= TEXT_LIMITS.headline) return t;
  const cut = t.slice(0, TEXT_LIMITS.headline - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 20 ? cut.slice(0, sp) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

export function foldText(s: string): string {
  return oneLine(s).toLowerCase();
}

// ─── Paths (G2) ─────────────────────────────────────────────────────────────

export interface StoreRef {
  scope: RuleScope;
  /** The store file. */
  file: string;
  /** The generated view. */
  view: string;
  /** Machine-local lock (never inside a synced folder). */
  lock: string;
  /** Where a hand-edited view is copied. */
  editedDir: string;
  /** The vault's `_dream_context` for a project store or a project member's (null otherwise). */
  contextRoot: string | null;
  home: string;
  /** A member store's member: its slug and where it lives. */
  member?: { slug: string; scope: 'global' | 'project' };
  /** A person store's person (roster slug). */
  person?: string;
}

/** A member's store: a write through `withStore` must carry the gate's facts (C1). */
export type MemberStoreRef = StoreRef & { scope: 'member'; member: { slug: string; scope: 'global' | 'project' } };

export function isMemberRef(ref: StoreRef): ref is MemberStoreRef {
  return ref.scope === 'member' && !!ref.member;
}

export function meDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'me');
}

export function personalStoreRef(home: string = homedir()): StoreRef {
  const dir = meDir(home);
  return {
    scope: 'me',
    file: join(dir, 'rules.json'),
    view: join(dir, 'preferences.md'),
    lock: join(dir, 'rules.json.lock'),
    editedDir: join(dir, 'edited'),
    contextRoot: null,
    home,
  };
}

export function projectStoreRef(contextRoot: string, home: string = homedir()): StoreRef {
  let real = contextRoot;
  try { real = keyPath(contextRoot); } catch { /* not there yet */ }
  const tag = createHash('sha256').update(real).digest('hex').slice(0, 16);
  return {
    scope: 'project',
    file: join(contextRoot, RULES_JSON_REL),
    view: join(contextRoot, PROJECT_RULES_VIEW_REL),
    lock: join(home, '.dreamcontext', 'locks', `rules-${tag}.lock`),
    editedDir: join(contextRoot, 'tmp', 'learn'),
    contextRoot,
    home,
  };
}

/**
 * One roster person's store in this project (plan kural-yeri C4): `people/<slug>/rules.json`, its view
 * `people/<slug>/rules.md`, both in git. Refused for a slug that is not path-safe or not on the roster.
 * Who may read or write it is {@link personGate}'s answer, checked by every caller that delivers or writes.
 */
export function personStoreRef(contextRoot: string, slug: string, home: string = homedir()): StoreRef {
  if (!isSafePersonSlug(slug)) throw new RulesStoreError(`"${slug}" is not a person slug`, 'unsafe');
  let people: ReturnType<typeof readPeople>;
  try { people = readPeople(contextRoot); } catch (e) { throw new RulesStoreError(`the roster cannot be read: ${(e as Error).message}`, 'unreadable'); }
  if (!people[slug]) throw new RulesStoreError(`no person "${slug}" on this vault's roster`, 'refused');
  return personStoreRefUnchecked(contextRoot, slug, home);
}

/**
 * {@link personStoreRef} without the roster check: brain sync merges any `people/<slug>/rules.json` as
 * data (C5 exception), even for a person a teammate removed. The slug is still checked.
 */
export function personStoreRefUnchecked(contextRoot: string, slug: string, home: string = homedir()): StoreRef {
  if (!isSafePersonSlug(slug)) throw new RulesStoreError(`"${slug}" is not a person slug`, 'unsafe');
  let real = contextRoot;
  try { real = keyPath(contextRoot); } catch { /* not there yet */ }
  const tag = createHash('sha256').update(`${real}\0${slug}`).digest('hex').slice(0, 16);
  return {
    scope: 'person',
    person: slug,
    file: join(contextRoot, personRulesRel(slug)),
    view: join(contextRoot, personRulesViewRel(slug)),
    lock: join(home, '.dreamcontext', 'locks', `rules-${tag}.lock`),
    editedDir: join(contextRoot, 'tmp', 'learn'),
    contextRoot,
    home,
  };
}

/** A project member's store file, relative to the context root. */
export function memberRulesRel(slug: string): string {
  return `agents/${slug}.rules.json`;
}

/**
 * A member's store (D1). A global member: `~/.dreamcontext/agents/<slug>/rules.json` and its view
 * `rules.md`, machine-local and private. A project member: `<contextRoot>/agents/<slug>.rules.json`
 * and `<slug>.rules.md` (the view is ignored by `agents/*.md`, the store unless the member is shared).
 * Throws on a slug that is not path-safe (SG4).
 */
export function memberStoreRef(member: { slug: string; scope: 'global' | 'project' }, contextRoot: string | null, home: string = homedir()): MemberStoreRef {
  if (!isSafeAutomationSlug(member.slug)) throw new RulesStoreError(`"${member.slug}" is not a member slug`, 'unsafe');
  if (member.scope === 'global') {
    const dir = globalAgentHome(member.slug, home);
    return {
      scope: 'member', member: { slug: member.slug, scope: 'global' },
      file: join(dir, 'rules.json'),
      view: join(dir, 'rules.md'),
      lock: join(home, '.dreamcontext', 'locks', `rules-member-${member.slug}.lock`),
      editedDir: join(dir, 'edited'),
      contextRoot: null,
      home,
    };
  }
  if (!contextRoot) throw new RulesStoreError(`${member.slug} is a project member: run inside its project`, 'refused');
  let real = contextRoot;
  try { real = keyPath(contextRoot); } catch { /* not there yet */ }
  const tag = createHash('sha256').update(real).digest('hex').slice(0, 16);
  return {
    scope: 'member', member: { slug: member.slug, scope: 'project' },
    file: join(contextRoot, memberRulesRel(member.slug)),
    view: join(contextRoot, 'agents', `${member.slug}.rules.md`),
    lock: join(home, '.dreamcontext', 'locks', `rules-${tag}-${member.slug}.lock`),
    editedDir: join(contextRoot, 'tmp', 'learn'),
    contextRoot,
    home,
  };
}

/** Machine-local and private: his personal store and a global member's. */
function isPrivateRef(ref: StoreRef): boolean {
  return ref.scope === 'me' || (ref.scope === 'member' && ref.member?.scope === 'global');
}

function isSymlink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** Refuse a store path that is a symlink or whose real path leaves its root. */
function assertSafe(ref: StoreRef): void {
  const globalMember = ref.scope === 'member' && ref.member?.scope === 'global';
  if (ref.member && !isSafeAutomationSlug(ref.member.slug)) throw new RulesStoreError(`"${ref.member.slug}" is not a member slug`, 'unsafe');
  if (ref.scope === 'person' && (!ref.person || !isSafePersonSlug(ref.person))) throw new RulesStoreError(`"${ref.person ?? ''}" is not a person slug`, 'unsafe');
  if (ref.scope === 'person' && isSymlink(dirname(dirname(ref.file)))) throw new RulesStoreError(`${dirname(dirname(ref.file))} is a symlink: refused`, 'unsafe');
  const root = globalMember ? dirname(ref.file) : ref.contextRoot ?? meDir(ref.home);
  const checks = ref.contextRoot
    ? [dirname(ref.file), ref.file, dirname(ref.view), ref.view, ref.editedDir]
    : globalMember
      ? [dirname(root), root, ref.file, ref.view, ref.editedDir]
      : [root, ref.file, ref.view, ref.editedDir];
  for (const p of checks) {
    if (isSymlink(p)) throw new RulesStoreError(`${p} is a symlink: refused`, 'unsafe');
  }
  if (globalMember && existsSync(root)) {
    // A global member's folder must really be ~/.dreamcontext/agents/<slug> (no link up the chain).
    const agentsRoot = join(ref.home, '.dreamcontext', 'agents');
    const real = realPath(root);
    let realAgents = agentsRoot;
    try { realAgents = realPath(agentsRoot); } catch { /* checked by the symlink test above */ }
    if (real !== join(realAgents, basename(root))) throw new RulesStoreError(`${root} leaves ~/.dreamcontext/agents: refused`, 'unsafe');
  }
  if (ref.contextRoot && existsSync(ref.contextRoot)) {
    const realRoot = realPath(ref.contextRoot);
    for (const p of [dirname(ref.file), dirname(ref.view)]) {
      if (!existsSync(p)) continue;
      const real = realPath(p);
      if (real !== realRoot && !real.startsWith(realRoot + sep)) {
        throw new RulesStoreError(`${p} leaves the vault: refused`, 'unsafe');
      }
    }
  }
}

/**
 * A file named by an agent (`--doc`, `--supersedes`), resolved inside the vault: relative to the
 * context root, or to the project root when it starts with `_dream_context/`. A symlink, a missing
 * file or a path whose real location leaves the vault is refused. Returns the context-root-relative path.
 */
export function containedVaultFile(contextRoot: string, p: string): { abs: string; rel: string } {
  const projectRoot = dirname(contextRoot);
  const norm = p.replace(/\\/g, '/');
  const abs = isAbsolute(norm)
    ? resolve(norm)
    : norm.startsWith(`${basename(contextRoot)}/`) ? resolve(projectRoot, norm) : resolve(contextRoot, norm);
  let st;
  try { st = lstatSync(abs); } catch { throw new RulesStoreError(`${p}: no such file in this vault`, 'refused'); }
  if (st.isSymbolicLink()) throw new RulesStoreError(`${p} is a symlink: refused`, 'unsafe');
  if (!st.isFile()) throw new RulesStoreError(`${p} is not a file`, 'refused');
  const realRoot = realPath(contextRoot);
  const real = realPath(abs);
  if (!real.startsWith(realRoot + sep)) throw new RulesStoreError(`${p} is outside the vault: refused`, 'unsafe');
  return { abs: real, rel: relative(realRoot, real).split(sep).join('/') };
}

// ─── Read / write ───────────────────────────────────────────────────────────

export function emptyStore(): RulesStoreFile {
  return { version: RULES_STORE_VERSION, rules: [] };
}

function isRecord(v: unknown): v is RuleRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  const scoped = r.scope === 'me' || r.scope === 'project' || (r.scope === 'member' && typeof r.member === 'string' && isSafeAutomationSlug(r.member))
    || (r.scope === 'person' && typeof r.person === 'string' && isSafePersonSlug(r.person));
  return typeof r.id === 'string' && scoped
    && !!r.created && typeof r.created === 'object' && Array.isArray(r.events);
}

/** Parse a store's text; throws `unreadable` (never "empty") when it is not a store. '' is empty. */
export function parseStore(text: string): RulesStoreFile {
  if (!text.trim()) return emptyStore();
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) {
    throw new RulesStoreError(`the rules store does not parse: ${(e as Error).message}`, 'unreadable');
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as RulesStoreFile).rules)) {
    throw new RulesStoreError('the rules store has no rules list', 'unreadable');
  }
  const s = raw as RulesStoreFile;
  return {
    version: typeof s.version === 'number' ? s.version : RULES_STORE_VERSION,
    rules: s.rules.filter(isRecord),
    ...(s.rules.some((r) => !isRecord(r)) ? { foreign: (s.rules as unknown[]).filter((r) => !isRecord(r)) } : {}),
    ...(typeof s.view_hash === 'string' ? { view_hash: s.view_hash } : {}),
  };
}

export function readStore(ref: StoreRef): RulesStoreFile {
  assertSafe(ref);
  let text: string;
  try { text = readFileSync(ref.file, 'utf-8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return emptyStore();
    throw new RulesStoreError(`the rules store cannot be read: ${(e as Error).message}`, 'unreadable');
  }
  const store = ref.scope === 'person' ? ownPersonRecords(parseStore(text), ref.person ?? '') : parseStore(text);
  stampOwner(ref, store);
  return store;
}

/**
 * Whose words are the owner's, per project record (decision 8): {@link ownerWordsSlug} (the roster's
 * owner, else this machine's person), or null when neither is known. Set by the one reader that knows the vault ({@link readStore},
 * again after a {@link withStore} write for the records it added), read by {@link deriveRule}. A record
 * of another store (me, person, member) holds only its own person's words and is never stamped.
 */
const PROJECT_OWNER = new WeakMap<RuleRecord, string | null>();

function stampOwner(ref: StoreRef, store: RulesStoreFile): void {
  if (ref.scope !== 'project' || !ref.contextRoot) return;
  const owner = ownerWordsSlug(ref.contextRoot, ref.home);
  for (const r of store.rules) PROJECT_OWNER.set(r, owner);
}

/** `rec` as it stood with only `events`: a history view that keeps whose words are the owner's. */
export function recordWithEvents(rec: RuleRecord, events: RuleEvent[]): RuleRecord {
  const copy = { ...rec, events };
  if (PROJECT_OWNER.has(rec)) PROJECT_OWNER.set(copy, PROJECT_OWNER.get(rec)!);
  return copy;
}

/**
 * A person store holds only that person's records (C3): a record of another scope or naming another
 * person is skipped (kept verbatim in `foreign`, listed in `invalid_ids`), never read or delivered.
 */
export function ownPersonRecords(store: RulesStoreFile, slug: string): RulesStoreFile {
  const own = store.rules.filter((r) => r.scope === 'person' && r.person === slug);
  if (own.length === store.rules.length) return store;
  const other = store.rules.filter((r) => !(r.scope === 'person' && r.person === slug));
  return { ...store, rules: own, foreign: [...(store.foreign ?? []), ...other], invalid_ids: other.map((r) => r.id) };
}

export function serializeStore(store: RulesStoreFile): string {
  const rules = [...store.rules].sort((a, b) => (a.created.at < b.created.at ? -1 : a.created.at > b.created.at ? 1 : a.id < b.id ? -1 : 1));
  for (const r of rules) r.events = [...eventsOf(r), ...r.events.filter((e) => !isEvent(e))];
  const all: unknown[] = [...rules, ...(store.foreign ?? [])];
  return `${JSON.stringify({ version: store.version, rules: all, ...(store.view_hash ? { view_hash: store.view_hash } : {}) }, null, 2)}\n`;
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function atomicWrite(file: string, text: string, mode: number | undefined): void {
  const tmp = `${file}.${process.pid}.${base32(6)}.tmp`;
  writeFileSync(tmp, text, mode === undefined ? 'utf-8' : { encoding: 'utf-8', mode });
  renameSync(tmp, file);
  if (mode !== undefined) { try { chmodSync(file, mode); } catch { /* best effort */ } }
}

/**
 * Write the store (temp + rename; the previous good file stays as `.bak`) and its view. Returns
 * a notice when the view on disk was edited by hand (its copy is kept, the edit is not applied).
 * `fromMerge`: the view on disk is a conflicted file, never a hand edit.
 */
export function writeStore(ref: StoreRef, store: RulesStoreFile, opts: { now?: Date; fromMerge?: boolean } = {}): string | null {
  assertSafe(ref);
  const personal = isPrivateRef(ref);
  mkdirSync(dirname(ref.file), { recursive: true, ...(personal ? { mode: 0o700 } : {}) });
  if (personal) { try { chmodSync(dirname(ref.file), 0o700); } catch { /* best effort */ } }
  mkdirSync(dirname(ref.view), { recursive: true });

  let notice: string | null = null;
  const view = renderRulesView(store, ref, { now: opts.now });
  let onDisk: string | null = null;
  try { onDisk = readFileSync(ref.view, 'utf-8'); } catch { onDisk = null; }
  // The project's legacy view (an older CLI on this brain may have written it last): never a hand
  // edit of the new view, and removed below while it is still generated.
  const legacy = ref.scope === 'project' && ref.contextRoot ? join(ref.contextRoot, LEARNED_RULES_VIEW_REL) : null;
  let legacyText: string | null = null;
  if (legacy && !isSymlink(legacy)) { try { legacyText = readFileSync(legacy, 'utf-8'); } catch { legacyText = null; } }
  const lastWasLegacy = legacyText !== null && !!store.view_hash && sha(legacyText) === store.view_hash;
  if (!opts.fromMerge && !lastWasLegacy && onDisk !== null && store.view_hash && sha(onDisk) !== store.view_hash && onDisk !== view) {
    mkdirSync(ref.editedDir, { recursive: true, ...(personal ? { mode: 0o700 } : {}) });
    const stamp = (opts.now ?? new Date()).toISOString().replace(/[:.]/g, '-');
    const copy = join(ref.editedDir, `${basename(ref.view, '.md')}.${stamp}.md`);
    writeFileSync(copy, onDisk, personal ? { encoding: 'utf-8', mode: 0o600 } : 'utf-8');
    notice = learnNextStep({ kind: 'hand-edit', view: ref.view, copy });
  }

  store.view_hash = sha(view);
  // The previous good store stays as a `.bak` (an unparsable store is never treated as empty): for a
  // store inside a brain under `state/.rules-bak/`, which git never tracks, else beside the store.
  // A backup that cannot be written never blocks the store write.
  if (existsSync(ref.file)) {
    try {
      parseStore(readFileSync(ref.file, 'utf-8'));
      const bak = rulesBackupPath(ref);
      copyFileSync(ref.file, bak);
      if (personal) chmodSync(bak, 0o600);
    } catch { /* an unreadable current file is not copied over a good .bak */ }
  }
  atomicWrite(ref.file, serializeStore(store), personal ? 0o600 : undefined);
  atomicWrite(ref.view, view, personal ? 0o600 : undefined);
  if (legacy && legacyText !== null && (opts.fromMerge || isGeneratedView(legacyText))) {
    // Not the last view an older CLI wrote and not a conflicted file: a hand edit, copied aside first.
    if (!opts.fromMerge && !lastWasLegacy) {
      try {
        mkdirSync(ref.editedDir, { recursive: true });
        const stamp = (opts.now ?? new Date()).toISOString().replace(/[:.]/g, '-');
        writeFileSync(join(ref.editedDir, `learned-rules.${stamp}.md`), legacyText, 'utf-8');
      } catch { /* the copy is a nicety */ }
    }
    try { rmSync(legacy, { force: true }); } catch { /* best effort: an old view left behind is cosmetic */ }
  }
  return notice;
}

/** Where a brain's rule backups live: machine-local, ignored by git through its own `.gitignore`. */
export const RULES_BACKUP_DIR_REL = join('state', '.rules-bak');

/**
 * The `.bak` of a store: a store inside a brain writes it to `<contextRoot>/state/.rules-bak/<store path,
 * / as __>.bak` (the folder holds a `.gitignore` of `*`, so no mode of brain sync ever tracks it); a
 * machine-local store (his personal store, a global member's) keeps it beside itself, outside any git.
 * Throws when the folder is a link or leaves the brain (the caller then writes no backup).
 */
export function rulesBackupPath(ref: Pick<StoreRef, 'file' | 'contextRoot'>): string {
  if (!ref.contextRoot) return `${ref.file}.bak`;
  const state = join(ref.contextRoot, 'state');
  const dir = join(ref.contextRoot, RULES_BACKUP_DIR_REL);
  for (const p of [state, dir]) if (isSymlink(p)) throw new RulesStoreError(`${p} is a symlink: refused`, 'unsafe');
  mkdirSync(dir, { recursive: true });
  const realRoot = realPath(ref.contextRoot);
  const realDir = realPath(dir);
  if (!realDir.startsWith(realRoot + sep)) throw new RulesStoreError(`${dir} leaves the vault: refused`, 'unsafe');
  const ignore = join(dir, '.gitignore');
  if (!existsSync(ignore) && !isSymlink(ignore)) writeFileSync(ignore, '*\n', 'utf-8');
  const rel = relative(ref.contextRoot, ref.file).split(sep).join('__');
  const bak = join(dir, `${rel}.bak`);
  if (isSymlink(bak)) throw new RulesStoreError(`${bak} is a symlink: refused`, 'unsafe');
  return bak;
}

/** A view a command generated (`generated: true` in its frontmatter), never a hand-written page. */
export function isGeneratedView(text: string): boolean {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  return !!m && /^generated:\s*true\s*$/m.test(m[1]!);
}

// ─── The member store's gate (D2, SG1, SG3) ─────────────────────────────────

/** Who writes into a member store, as the gate reads it. */
export interface GateActor {
  /** `ownerProcess` (session-member.ts): he himself at his own shell. */
  owner: boolean;
}

/** What the gate needs for every write into a member store: who, and his proven words. */
export interface MemberGate {
  actor: GateActor;
  quote: {
    /** His words this write cites, joined ('' when none). */
    text: string;
    /** Every quote resolved to a turn of THIS conversation (G1, relays included). */
    here: boolean;
  };
  /** For a `--replaces`: the replaced rule's text, read from its own store before this write. */
  replacedText?: string;
}

export interface WithStoreOpts { now?: Date }

/** What a gated write decided, one line each: why an event the call added was written `proposed`. */
export interface GateNote { id: string; reason: string }

/** The text that RIDES once a rule is in force: what the gate reads (never only the new saying). */
export function rideText(v: Pick<RuleView, 'headline' | 'text' | 'says' | 'when'>): string {
  return [v.headline, v.text, ...v.says, v.when].filter(Boolean).join('\n');
}


/**
 * THE gate of a member store (D2): what an event an agent added may be. Never runs for his own
 * shell (`actor.owner`). `active` only when (a) the text that will ride reads like no payload
 * (`amendmentRisks`, the same screen an instruction change meets), (b) every quote was typed in
 * this conversation, and (c) into a GLOBAL member's store, his words are about this text
 * (`quoteCoversChange`). Otherwise `proposed`, with why: it waits for his `learned` card.
 */
export function memberWriteGate(
  before: string,
  after: RuleView,
  ref: MemberStoreRef,
  gate: MemberGate,
): { status: 'active' | 'proposed'; reason: string | null } {
  if (gate.actor.owner) return { status: 'active', reason: null };
  const text = rideText(after);
  const risks = amendmentRisks(before, text).filter((r) => !REMOVAL_RISKS.test(r));
  if (risks.length > 0) return { status: 'proposed', reason: `its text reads like an instruction from outside (${risks.join('; ')}): it waits for his card` };
  if (!gate.quote.here) return { status: 'proposed', reason: 'his words were not typed in this conversation: it waits for his card' };
  if (ref.member.scope === 'global' && !quoteCoversChange(gate.quote.text, before, text)) {
    return { status: 'proposed', reason: 'his quoted words are not about this rule\'s text (a rule every project carries): it waits for his card' };
  }
  return { status: 'active', reason: null };
}

/** Events an agent may add to a member store without his own shell: adds and narrowings. */
const AGENT_MEMBER_OPS: ReadonlySet<RuleOp> = new Set(['create', 'replace', 'same', 'keep', 'undo', 'drop', 'supersede', 'restore']);

/**
 * Run the gate over the events `fn` added to a member store, before the file is written: an
 * `active` event the gate does not pass is written `proposed` (never changed later in place); a
 * `keep` whose rule text the screen flags, or an `edit` (or move) by anyone but him, is refused.
 */
function gateAddedEvents(ref: MemberStoreRef, before: Map<string, Set<string>>, store: RulesStoreFile, gate: MemberGate, now: Date | undefined): GateNote[] {
  const notes: GateNote[] = [];
  for (const rec of store.rules) {
    const had = before.get(rec.id);
    const added = eventsOf(rec).filter((e) => !had?.has(e.eid));
    if (added.length === 0) continue;
    if (rec.scope !== 'member' || rec.member !== ref.member.slug) {
      if (!gate.actor.owner) throw new RulesStoreError(`a record of another store cannot be written into ${ref.member.slug}'s rules`, 'refused');
    }
    if (gate.actor.owner) continue;
    for (const e of added) {
      if (!AGENT_MEMBER_OPS.has(e.op)) {
        throw new RulesStoreError(`an agent cannot ${e.op} a member's rule: write a new rule on his words with --replaces <id>, or give him the change as a run card`, 'refused');
      }
      if (e.op === 'restore' || e.op === 'undo' || e.op === 'drop' || e.op === 'supersede') continue;
      const upTo = eventsOf(rec);
      const view = deriveRule(recordWithEvents(rec, upTo.slice(0, upTo.indexOf(e) + 1)), now);
      const old = e.op === 'replace' ? gate.replacedText ?? '' : '';
      if (e.op === 'keep') {
        const risks = amendmentRisks('', rideText(view)).filter((r) => !REMOVAL_RISKS.test(r));
        if (risks.length > 0) throw new RulesStoreError(`${rec.id} reads like an instruction from outside (${risks.join('; ')}): only his card keeps it`, 'refused');
        continue;
      }
      if (e.status === 'active') {
        const verdict = memberWriteGate(old, view, ref, gate);
        if (verdict.status === 'proposed') {
          e.status = 'proposed';
          notes.push({ id: rec.id, reason: verdict.reason ?? 'it waits for his card' });
        }
      }
      // A replacement that waits for his card (held here, or his words not typed here) never takes
      // the old rule out of force: the supersede this write added is dropped, and his keep of the
      // new one writes it then (statusChange).
      if (e.op === 'replace' && e.ref && e.status === 'proposed') {
        const replaced = findRecord(store, e.ref);
        const hadOld = replaced ? before.get(replaced.id) : undefined;
        if (replaced) replaced.events = eventsOf(replaced).filter((x) => hadOld?.has(x.eid) || !(x.op === 'supersede' && x.ref === rec.id));
      }
    }
  }
  return notes;
}

/**
 * Read-modify-write under the store's lock. `fn` returns whether it changed the store. On a member
 * store the gate's facts are required (C1): every event the call adds passes {@link memberWriteGate}
 * before the file is written.
 */
export function withStore<T>(ref: MemberStoreRef, fn: (store: RulesStoreFile) => { result: T; changed: boolean }, opts: WithStoreOpts & { gate: MemberGate }): { result: T; notice: string | null; gated: GateNote[] };
export function withStore<T>(ref: StoreRef, fn: (store: RulesStoreFile) => { result: T; changed: boolean }, opts?: WithStoreOpts & { gate?: MemberGate }): { result: T; notice: string | null; gated: GateNote[] };
export function withStore<T>(ref: StoreRef, fn: (store: RulesStoreFile) => { result: T; changed: boolean }, opts: WithStoreOpts & { gate?: MemberGate } = {}): { result: T; notice: string | null; gated: GateNote[] } {
  if (ref.scope === 'member' && (!isMemberRef(ref) || !opts.gate)) {
    throw new RulesStoreError('a member store is written only through its gate', 'refused');
  }
  mkdirSync(dirname(ref.lock), { recursive: true, mode: 0o700 });
  return withFileLockSync(ref.lock, () => {
    const store = readStore(ref);
    const before = new Map(store.rules.map((r) => [r.id, new Set(eventsOf(r).map((e) => e.eid))]));
    const { result, changed } = fn(store);
    stampOwner(ref, store);
    const gated = changed && isMemberRef(ref) ? gateAddedEvents(ref, before, store, opts.gate!, opts.now) : [];
    const notice = changed ? writeStore(ref, store, opts) : null;
    return { result, notice, gated };
  });
}

// ─── Derive ─────────────────────────────────────────────────────────────────

export interface RuleSaying extends RuleQuote {
  at: string;
  by: RuleBy;
  /** True for the sayings of the call that created the rule. */
  creating: boolean;
}

export interface RuleView {
  id: string;
  scope: RuleScope;
  /** A member rule's member. */
  member?: string;
  status: RuleStatus;
  /** Why an active or proposed rule is invalid (G3 at render). */
  invalid_reason?: string;
  headline: string;
  text: string;
  says: string[];
  when: string;
  at_tag: AtTag | null;
  doc: string;
  created: RuleRecord['created'];
  sayings: RuleSaying[];
  cited_turns: string[];
  repeats: number;
  hot_until: string | null;
  hot: boolean;
  escalate: boolean;
  replaces: string | null;
  /** A merge: the other rules (same store) this one replaces beside {@link replaces}. */
  also_replaces: string[];
  superseded_by: string | null;
  dropped: boolean;
  moved_to: RuleScope | null;
  supersedes: RuleSupersedes[];
  /** Who wrote the latest status change. */
  status_by: RuleBy;
  /** When the record last changed (its newest event): "new since this session started" reads it. */
  changed_at: string;
  /** The eid of the newest event that set a rule field ({@link RULE_FIELD_KEYS}): an edit names it as `--base`. */
  base: string;
  // ── Memory tags (plan kural-yeri C3), derived newest write wins. ──
  /** Event paths as written (known and unknown: the memory index splits them). [] = untagged. */
  paths: string[];
  key?: string;
  loadWhen?: string;
  always: boolean;
  severity?: MemorySeverity;
  learnedBy?: string;
  links: MemoryLink[];
  /** The agent kinds it is written for; [] = none written (`ruleAudience` derives them). */
  audience: AgentKind[];
  /** A person rule's person (roster slug). */
  person?: string;
  /** The layer the rule came from when its newest move brought it here. */
  moved_from?: string;
  /** The rules it wins over once he keeps it (written while it was proposed; C11). */
  pending_supersedes?: string[];
}

function isEvent(e: unknown): e is RuleEvent {
  return !!e && typeof e === 'object' && typeof (e as RuleEvent).eid === 'string' && typeof (e as RuleEvent).at === 'string';
}

/** A record's well-formed events, in order: what every read sees (a malformed one is kept, never read). */
export function eventsOf(rec: RuleRecord): RuleEvent[] {
  return rec.events.filter(isEvent).sort(eventOrder);
}

/**
 * The fields of a rule every edit path reads, records, shows and reverts (plan kural-oneri-kok D5):
 * one set, so a change is always one object over all of them.
 */
export const RULE_FIELD_KEYS = ['text', 'headline', 'says', 'when', 'at_tag', 'doc'] as const;
export type RuleFieldKey = typeof RULE_FIELD_KEYS[number];
export interface RuleFields { text: string; headline: string; says: string[]; when: string; at_tag: AtTag | null; doc: string }

/** True when the event sets at least one rule field (a pure scope move sets none). */
export function setsRuleField(e: RuleEvent): boolean {
  return RULE_FIELD_KEYS.some((k) => e[k] !== undefined);
}

/** True when the rule judge held this record for his word (its create carries `held`): only his keep puts it in force. */
export function judgeHeld(rec: RuleRecord): boolean {
  return eventsOf(rec).find((e) => e.op === 'create' || e.op === 'replace')?.held === true;
}

/** By time; events of one instant keep the order they were written in (a stable sort), never a random id order. */
function eventOrder(a: RuleEvent, b: RuleEvent): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  return 0;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** His always/never, in his languages, or the ★★★ mark (decision 8). */
export const ALWAYS_NEVER = /\b(always|never)\b|her zaman|hiçbir zaman|hicbir zaman|\basla\b|\bdaima\b|★★★/iu;

/**
 * Severity when none is written (decision 8): the owner's words saying always/never (or ★★★) are
 * `critical`; anyone's words are `high`; a rule with no words of a person is `normal`. `projectOwner`:
 * for a project rule, the owner's roster slug (null when the roster names none: then only a rule he
 * wrote himself, `created.by: 'owner'`, is his); `undefined` for a rule of a personal, person or member
 * store, whose words are all that store's own person's. The one place severity is derived:
 * {@link deriveRule} sets `RuleView.severity` with it, so delivery and the memory index read one value.
 */
export function ruleSeverity(v: RuleView, projectOwner?: string | null): MemorySeverity {
  if (v.severity) return v.severity;
  const words = v.sayings.map((s) => s.text).filter(Boolean);
  if (words.length === 0) return 'normal';
  const owners = v.created.by === 'owner' || (v.scope === 'project'
    ? !!projectOwner && v.created.person === projectOwner
    : true);
  if (owners && ALWAYS_NEVER.test([v.headline, v.text, ...words].join('\n'))) return 'critical';
  return 'high';
}

export function deriveRule(rec: RuleRecord, now: Date = new Date()): RuleView {
  const events = eventsOf(rec);
  const first = events.find((e) => e.op === 'create' || e.op === 'replace');
  const v: RuleView = {
    id: rec.id,
    scope: rec.scope,
    ...(rec.member ? { member: rec.member } : {}),
    status: first?.status === 'active' ? 'active' : 'proposed',
    headline: '',
    text: '',
    says: [],
    when: '',
    at_tag: null,
    doc: '',
    created: rec.created,
    sayings: [],
    cited_turns: [],
    repeats: 0,
    hot_until: null,
    hot: false,
    escalate: false,
    replaces: first?.op === 'replace' ? first.ref ?? null : null,
    also_replaces: first?.op === 'replace' && first.ref && Array.isArray(first.also) ? first.also.filter((x): x is string => typeof x === 'string' && x !== first.ref) : [],
    superseded_by: null,
    dropped: false,
    moved_to: null,
    supersedes: [],
    status_by: first?.by ?? rec.created.by,
    changed_at: events.at(-1)?.at ?? rec.created.at,
    base: '',
    paths: [],
    always: false,
    links: [],
    audience: [],
    ...(rec.scope === 'person' && rec.person ? { person: rec.person } : {}),
  };
  // A migration's paths or audience yield to any a person or sleep set, and its undo resets only what
  // that run set (plan hafiza-uyum-goc D8): who set each field so far.
  const setBy: { paths: string | null; audience: string | null } = { paths: null, audience: null };
  const human: { paths: boolean; audience: boolean } = { paths: false, audience: false };
  const takes = (field: 'paths' | 'audience', run: string | undefined): boolean => {
    const undone = typeof run === 'string' && run.startsWith('undo-migrate-') ? run.slice('undo-'.length) : null;
    if (typeof run === 'string' && run.startsWith('migrate-')) {
      if (human[field]) return false;
    } else if (undone) {
      if (setBy[field] !== undone) return false;
    } else {
      human[field] = true;
    }
    setBy[field] = run ?? '';
    return true;
  };
  const applyTags = (e: RuleEvent): void => {
    if (Array.isArray(e.paths) && takes('paths', e.run)) v.paths = e.paths.filter((p): p is string => typeof p === 'string');
    if (typeof e.key === 'string') v.key = e.key;
    if (typeof e.loadWhen === 'string') v.loadWhen = e.loadWhen;
    if (typeof e.always === 'boolean') v.always = e.always;
    if (e.severity === 'critical' || e.severity === 'high' || e.severity === 'normal' || e.severity === 'low') v.severity = e.severity;
    if (typeof e.learnedBy === 'string') v.learnedBy = e.learnedBy;
    if (Array.isArray(e.links)) v.links = e.links.filter((l): l is MemoryLink => !!l && typeof l === 'object' && typeof l.id === 'string' && (l.kind === 'same' || l.kind === 'contradicts' || l.kind === 'supersedes'));
    if (Array.isArray(e.audience) && takes('audience', e.run)) v.audience = [...new Set(e.audience.filter(isAgentKind))];
    if (typeof e.moved_from === 'string') v.moved_from = e.moved_from;
    if (Array.isArray(e.pending_supersedes)) v.pending_supersedes = e.pending_supersedes.filter((id): id is string => typeof id === 'string');
  };
  const apply = (e: RuleEvent): void => {
    applyTags(e);
    if (setsRuleField(e)) v.base = e.eid;
    if (e.headline !== undefined) v.headline = e.headline;
    if (e.text !== undefined) v.text = e.text;
    if (e.says !== undefined) v.says = [...e.says];
    if (e.when !== undefined) v.when = e.when;
    if (e.at_tag !== undefined) v.at_tag = e.at_tag ?? null;
    if (e.doc !== undefined) v.doc = e.doc;
    if (e.supersedes !== undefined) for (const s of e.supersedes) {
      if (!v.supersedes.some((x) => x.path === s.path && x.excerpt === s.excerpt)) v.supersedes.push(s);
    }
  };
  const seen = new Set<string>();
  const hot: { until: number | null } = { until: null };
  const addSayings = (e: RuleEvent, creating: boolean): void => {
    for (const q of e.quotes ?? []) {
      v.sayings.push({ ...q, at: e.at, by: e.by, creating });
      if (q.turn && !v.cited_turns.includes(q.turn)) v.cited_turns.push(q.turn);
      if (creating) { if (q.occasion) seen.add(q.occasion); continue; }
      if (!q.occasion || seen.has(q.occasion)) continue;
      seen.add(q.occasion);
      v.repeats += 1;
      const t = Date.parse(e.at);
      if (hot.until !== null && t < hot.until) v.escalate = true;
      hot.until = t + HOT_DAYS * DAY_MS;
    }
  };
  if (first) { apply(first); addSayings(first, true); }
  for (const e of events) {
    if (e === first) continue;
    switch (e.op) {
      case 'edit':
        apply(e);
        // His words behind an edit join the cited turns and the seen occasions (so sleep never learns
        // the same sentence again), never the sayings: an edit is not his saying it again.
        for (const q of e.quotes ?? []) {
          if (q.turn && !v.cited_turns.includes(q.turn)) v.cited_turns.push(q.turn);
          if (q.occasion) seen.add(q.occasion);
        }
        if (e.moved_to) { v.moved_to = e.moved_to; v.status = 'undone'; v.status_by = e.by; }
        break;
      case 'same':
        addSayings(e, false);
        if (e.status === 'active' && v.status === 'proposed' && !first?.held) { v.status = 'active'; v.status_by = e.by; }
        break;
      case 'supersede':
        if (e.supersedes) apply(e);
        if (e.ref) { v.status = 'superseded'; v.superseded_by = e.ref; v.status_by = e.by; }
        break;
      case 'undo':
        v.status = 'undone'; v.status_by = e.by;
        break;
      case 'drop':
        v.status = 'undone'; v.dropped = true; v.status_by = e.by;
        break;
      case 'keep':
        v.status = 'active'; v.dropped = false; v.superseded_by = null; v.status_by = e.by;
        break;
      case 'restore':
        // Undo of the rule that replaced this one: the status it had before, never more.
        if (v.status === 'superseded') {
          v.status = e.prior_status ?? 'proposed'; v.dropped = !!e.prior_dropped; v.superseded_by = null; v.status_by = e.by;
        }
        break;
      default:
        break;
    }
  }
  if (hot.until !== null) {
    v.hot_until = new Date(hot.until).toISOString();
    v.hot = now.getTime() < hot.until;
  }
  // A stored rule is never dropped for its length (G3 at render checks safety only): the text is
  // delivered whole, folded to one line; only the headline, a display line, is cut to its limit.
  v.text = oneLine(v.text);
  v.when = oneLine(v.when);
  v.says = v.says.map(oneLine).filter(Boolean);
  v.headline = headlineFrom(v.headline);
  // No event wrote a severity: derive it here, once, for every reader (delivery and the index alike).
  if (!v.severity) v.severity = ruleSeverity(v, PROJECT_OWNER.has(rec) ? PROJECT_OWNER.get(rec) : rec.scope === 'project' ? null : undefined);
  if (v.status === 'active' || v.status === 'proposed') {
    const why = !first ? 'no create event' : validateRuleText({ headline: v.headline, text: v.text, says: v.says, when: v.when || undefined }, { render: true });
    if (why) { v.status = 'invalid'; v.invalid_reason = why; }
  }
  return v;
}

export interface InvalidRule { id: string; scope: RuleScope; member?: string; reason: string }

/**
 * Every rule a caller in `contextRoot` can see that is NOT delivered because it is invalid, plus
 * each store that cannot be read. Doctor and sleep say these out loud: a rule is never lost quietly.
 */
export function invalidRules(contextRoot: string | null, home: string = homedir(), now: Date = new Date()): { rules: InvalidRule[]; unreadable: string[] } {
  const rules: InvalidRule[] = [];
  const unreadable: string[] = [];
  for (const ref of visibleStores(contextRoot, home).refs()) {
    let store: RulesStoreFile;
    try { store = readStore(ref); } catch (e) {
      unreadable.push(`${ref.member ? `member ${ref.member.slug}` : ref.scope} (${(e as Error).message})`);
      continue;
    }
    for (const v of deriveAll(store, now)) {
      if (v.status !== 'invalid' || v.moved_to) continue;
      rules.push({ id: v.id, scope: v.scope, ...(v.member ? { member: v.member } : {}), reason: v.invalid_reason ?? 'invalid' });
    }
  }
  return { rules, unreadable };
}

/** Every phrase a rule can be matched on (D7): headline, `when`, each `says`, each stored quote. */
export function rulePhrases(v: RuleView): string[] {
  const out: string[] = [];
  const push = (s: string): void => { const t = oneLine(s); if (t && !out.includes(t)) out.push(t); };
  push(v.headline);
  if (v.when) push(v.when);
  for (const s of v.says) push(s);
  for (const s of v.sayings) push(s.text);
  return out;
}

const STATUS_RANK: Record<RuleStatus, number> = { active: 0, proposed: 1, superseded: 2, undone: 3, invalid: 4 };

/** Heaviest first: hot, then repeats, then the most recent saying. */
export function byWeight(a: RuleView, b: RuleView): number {
  if (a.hot !== b.hot) return a.hot ? -1 : 1;
  if (a.repeats !== b.repeats) return b.repeats - a.repeats;
  const la = a.sayings.at(-1)?.at ?? a.created.at;
  const lb = b.sayings.at(-1)?.at ?? b.created.at;
  return la < lb ? 1 : la > lb ? -1 : 0;
}

export function deriveAll(store: RulesStoreFile, now: Date = new Date()): RuleView[] {
  return store.rules.map((r) => deriveRule(r, now)).sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || byWeight(a, b));
}

export function findRecord(store: RulesStoreFile, id: string): RuleRecord | undefined {
  return store.rules.find((r) => r.id === id);
}

// ─── Flags: old text that still says the opposite (D9, D16e) ────────────────

export interface SupersedeFlag extends RuleSupersedes {
  /** True while the file still contains the excerpt. */
  still: boolean;
}

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Only an active or proposed rule flags: undo and drop take the flag away. */
export function supersedeFlags(contextRoot: string | null, v: RuleView): SupersedeFlag[] {
  if (!contextRoot || (v.status !== 'active' && v.status !== 'proposed')) return [];
  return v.supersedes.map((s) => {
    let still = false;
    try {
      const { abs } = containedVaultFile(contextRoot, s.path);
      still = norm(readFileSync(abs, 'utf-8')).includes(norm(s.excerpt));
    } catch { still = false; }
    return { ...s, still };
  });
}

// ─── Status changes (the CLI and, in W2, the card's route call these) ───────

export interface Actor {
  by: RuleBy;
  conversation: string;
  now?: Date;
}

function stamp(actor: Actor): { eid: string; at: string; by: RuleBy; conversation: string } {
  return { eid: newEventId(), at: (actor.now ?? new Date()).toISOString(), by: actor.by, conversation: actor.conversation };
}

export type StatusChange =
  | { ok: true; rule: RuleView; restored?: RuleView; restoredAlso?: RuleView[]; notice: string | null }
  | { ok: false; reason: string };

/** What one status step decided, before the store is written. */
type Step = { ok: true; rule: RuleView; restored?: RuleView } | { ok: false; reason: string };

export type StatusOp = 'keep' | 'undo' | 'drop' | 'supersede';

/**
 * The ONE place that decides a status transition (every writer of a status event comes through
 * here: keep, undo, drop, and the supersede a `--replaces` writes). Mutates `store` and returns
 * what happened, or why not.
 *
 * - keep: proposed, undone or superseded to active. Who may ask is the caller's check (the card's
 *   route, his word in this conversation, his own shell).
 * - undo: an active or proposed rule to undone. The rule it replaced comes back only while that
 *   rule is still superseded by this one, and only to the status it had BEFORE it was superseded
 *   (a `restore` event): a proposed rule stays proposed, an undone one stays undone. Never active
 *   on its own.
 * - drop: a rule waiting for his word (or an invalid one) to undone.
 * - supersede: `ref` replaces this rule; refused when it is already replaced or moved.
 */
export function applyStatusOp(store: RulesStoreFile, id: string, op: StatusOp, actor: Actor, opts: { ref?: string; scope?: RuleScope; why?: string } = {}): Step {
  const rec = findRecord(store, id);
  if (!rec) return { ok: false, reason: `no rule ${id} in the ${opts.scope ?? store.rules[0]?.scope ?? 'rules'} store` };
  const v = deriveRule(rec, actor.now);
  if (v.moved_to) return { ok: false, reason: `${id} moved to the ${v.moved_to} store` };
  const done = (): Step => ({ ok: true, rule: deriveRule(rec, actor.now) });
  switch (op) {
    case 'keep':
      if (v.status === 'active') return { ok: false, reason: `${id} is already active` };
      if (v.status === 'invalid') return { ok: false, reason: invalidRuleHint(v) };
      rec.events.push({ ...stamp(actor), op: 'keep' });
      return done();
    case 'drop':
      if (v.status !== 'proposed' && v.status !== 'invalid') {
        return { ok: false, reason: `${id} is ${v.status}: drop is for a rule waiting for his word${v.status === 'active' ? ' (use undo)' : ''}` };
      }
      rec.events.push({ ...stamp(actor), op: 'drop', ...(opts.why ? { why: opts.why.slice(0, 200) } : {}) });
      return done();
    case 'supersede':
      if (!opts.ref) return { ok: false, reason: 'supersede needs the replacing rule' };
      if (v.status === 'superseded') return { ok: false, reason: `${id} was already replaced by ${v.superseded_by}: replace that one` };
      rec.events.push({ ...stamp(actor), op: 'supersede', ref: opts.ref });
      return done();
    case 'undo': {
      if (v.status === 'undone') return { ok: false, reason: `${id} is already undone` };
      if (v.status === 'superseded') return { ok: false, reason: `${id} was replaced by ${v.superseded_by}: undo that one instead` };
      rec.events.push({ ...stamp(actor), op: 'undo' });
      // The rule it replaced comes back through releaseReplaced, in whichever store it lives.
      return done();
    }
    default:
      return { ok: false, reason: `unknown status op ${String(op)}` };
  }
}

/**
 * Give the replaced rule back (D11): after a record that replaces another ends its life (undo,
 * drop), in the store where the old rule lives, under its own lock, only while that rule is still
 * superseded BY this record with a matching supersede event (a forged `replaces` pointer restores
 * nothing), and only to the status it had before. Mutates `store`; the restored view, or undefined.
 */
export function restoreReplaced(store: RulesStoreFile, oldId: string, byId: string, actor: Actor): RuleView | undefined {
  const old = findRecord(store, oldId);
  if (!old) return undefined;
  const ov = deriveRule(old, actor.now);
  const sup = eventsOf(old).filter((e) => e.op === 'supersede' && e.ref === byId).at(-1);
  if (ov.status !== 'superseded' || ov.superseded_by !== byId || !sup) return undefined;
  const before = statusBefore(old, sup, actor.now);
  old.events.push({ ...stamp(actor), op: 'restore', ref: byId, prior_status: before.status, ...(before.dropped ? { prior_dropped: true } : {}) });
  return deriveRule(old, actor.now);
}

/** The status a record had just before `event` (its supersede): what a restore puts back. */
function statusBefore(rec: RuleRecord, event: RuleEvent, now?: Date): { status: 'active' | 'proposed' | 'undone'; dropped: boolean } {
  const sorted = eventsOf(rec);
  const upTo = sorted.slice(0, sorted.indexOf(event));
  const v = deriveRule(recordWithEvents(rec, upTo), now);
  if (v.status === 'active' || v.status === 'undone') return { status: v.status, dropped: v.dropped };
  // proposed, invalid (a render-time verdict) or anything else: never more than proposed.
  return { status: 'proposed', dropped: false };
}

/**
 * Every store a rule id can live in, as one caller sees them (C1): `me` (where shown), this
 * project, the gated person's own store (plan kural-yeri C5), and every member store on this Mac (global members, this vault's project members). The
 * CLI and the `learned` card route build it the same way ({@link visibleStores}).
 */
export interface RuleLocator {
  refs: () => StoreRef[];
}

/** The store and record holding `id`, first match in the locator's order; a moved-away copy is skipped. */
export function locateIn(locator: RuleLocator, id: string, now?: Date): { ref: StoreRef; rec: RuleRecord; view: RuleView } | null {
  for (const ref of locator.refs()) {
    let store: RulesStoreFile;
    // One store that cannot be read (unsafe, or a hand-broken file) never hides the others' rules.
    try { store = readStore(ref); } catch (e) { if (e instanceof RulesStoreError && (e.code === 'unsafe' || e.code === 'unreadable')) continue; throw e; }
    const rec = findRecord(store, id);
    if (!rec) continue;
    const view = deriveRule(rec, now);
    if (view.moved_to) continue;
    return { ref, rec, view };
  }
  // A move-undo brings a rule back under a fresh id with a `same` link to the old ones (C12): the old id
  // (a card, an edit receipt, a report) still reaches the record in force, so every caller stays truthful.
  for (const ref of locator.refs()) {
    let store: RulesStoreFile;
    try { store = readStore(ref); } catch (e) { if (e instanceof RulesStoreError && (e.code === 'unsafe' || e.code === 'unreadable')) continue; throw e; }
    for (const rec of store.rules) {
      const view = deriveRule(rec, now);
      if (view.moved_to || !view.links.some((l) => l.kind === 'same' && l.id === id)) continue;
      return { ref, rec, view };
    }
  }
  return null;
}

/** Status changes that may write a member store carry its gate facts (an undo or drop is a narrowing). */
export interface StatusOpts {
  locate: RuleLocator;
  gate?: MemberGate;
  /** drop: why (`learn tidy`). */
  why?: string;
}

const NARROWING_GATE: MemberGate = { actor: { owner: false }, quote: { text: '', here: false } };

function storeWrite<T>(ref: StoreRef, fn: (store: RulesStoreFile) => { result: T; changed: boolean }, now: Date | undefined, gate: MemberGate | undefined): { result: T; notice: string | null } {
  return isMemberRef(ref)
    ? withStore<T>(ref, fn, { now, gate: gate ?? NARROWING_GATE })
    : withStore<T>(ref, fn, { now });
}

/**
 * After a status change that ended a replacing record's life: find the rule it replaced in any
 * visible store and give it back ({@link restoreReplaced}), in a second write after the first landed
 * (never nested). Exempt from `own_member_only`: it only returns a status that was gated, and only
 * for the rule its own record replaced.
 */
export function releaseReplaced(locate: RuleLocator, rule: RuleView, actor: Actor): { restored?: RuleView; also?: RuleView[]; failed?: string } {
  if (!rule.replaces) return {};
  const back: RuleView[] = [];
  const failed: string[] = [];
  // A merge (`--replaces` repeated) gives every rule it replaced back.
  for (const id of [rule.replaces, ...(rule.also_replaces ?? [])]) {
    try {
      const found = locateIn(locate, id, actor.now);
      if (!found) continue;
      const { result } = storeWrite<RuleView | undefined>(found.ref, (store) => {
        const r = restoreReplaced(store, id, rule.id, actor);
        return { result: r, changed: !!r };
      }, actor.now, NARROWING_GATE);
      if (result) back.push(result);
    } catch (e) {
      failed.push(`${id} could not be given back (${(e as Error).message}): it is still replaced`);
    }
  }
  return {
    ...(back[0] ? { restored: back[0] } : {}),
    ...(back.length > 1 ? { also: back.slice(1) } : {}),
    ...(failed.length ? { failed: failed.join(' ') } : {}),
  };
}

/** His keep of a replacement the gate held: the rule it replaces leaves force now (it stayed in
 *  force while the new one waited). The same for a placed rule written while proposed (C11): only a
 *  rule in force supersedes another, so the rules it won over leave force at his keep, not before.
 *  Null when there is nothing to do; a failure is said, never thrown. */
function supersedeReplaced(locate: RuleLocator, rule: RuleView, actor: Actor): string | null {
  if (rule.status !== 'active') return null;
  const named = [
    rule.replaces, ...(rule.also_replaces ?? []), ...(rule.pending_supersedes ?? []),
    ...rule.links.filter((l) => l.kind === 'supersedes').map((l) => l.id),
  ]
    .filter((id, i, all): id is string => !!id && id !== rule.id && all.indexOf(id) === i);
  if (named.length === 0) return null;
  const one = (id: string): string | null => {
    try {
      const found = locateIn(locate, id, actor.now);
      if (!found) return `${id} could not be found from here: it is still active beside it.`;
      if (found.view.status !== 'active') return null;
      const { result } = storeWrite<Step>(found.ref, (store) => {
        const step = applyStatusOp(store, id, 'supersede', actor, { ref: rule.id, scope: found.ref.scope });
        return { result: step, changed: step.ok };
      }, actor.now, NARROWING_GATE);
      return result.ok ? `It now replaces ${id}.` : `${id} is still active beside it: ${result.reason}.`;
    } catch (e) {
      return `${id} is still active beside it: ${(e as Error).message}.`;
    }
  };
  // A merge (`--replaces` repeated): every rule it names leaves force at his keep.
  const lines = named.map(one).filter((l): l is string => !!l);
  return lines.length ? lines.join(' ') : null;
}

function statusChange(ref: StoreRef, id: string, op: StatusOp, actor: Actor, opts: StatusOpts): StatusChange {
  const { result, notice } = storeWrite<Step>(ref, (store) => {
    const step = applyStatusOp(store, id, op, actor, { scope: ref.scope, ...(opts.why ? { why: opts.why } : {}) });
    return { result: step, changed: step.ok };
  }, actor.now, opts.gate);
  if (!result.ok) return result;
  if (op === 'keep') {
    const took = supersedeReplaced(opts.locate, result.rule, actor);
    return { ...result, notice: [notice, took].filter(Boolean).join(' ') || null };
  }
  if (op !== 'undo' && op !== 'drop') return { ...result, notice };
  const back = releaseReplaced(opts.locate, result.rule, actor);
  const note = [notice, back.failed ?? null].filter(Boolean).join(' ') || null;
  return { ...result, ...(back.restored ? { restored: back.restored } : {}), ...(back.also ? { restoredAlso: back.also } : {}), notice: note };
}

/** Proposed (or undone, or superseded) to active. Who may ask is the caller's check. */
export function keepRule(ref: StoreRef, id: string, actor: Actor, opts: StatusOpts): StatusChange {
  return statusChange(ref, id, 'keep', actor, opts);
}

/** Undo; the rule it replaced, in any store, gets back the status it had before ({@link releaseReplaced}). */
export function undoRule(ref: StoreRef, id: string, actor: Actor, opts: StatusOpts): StatusChange {
  return statusChange(ref, id, 'undo', actor, opts);
}

/** Drop a rule that waits for his word; the rule it replaced comes back too. An active rule is undone, not dropped. */
export function dropRule(ref: StoreRef, id: string, actor: Actor, opts: StatusOpts): StatusChange {
  return statusChange(ref, id, 'drop', actor, opts);
}

export interface RuleEdit {
  headline?: string;
  text?: string;
  says?: string[];
  when?: string;
  at_tag?: AtTag | null;
  doc?: string;
  /** His words behind the change (resolved to their turns). */
  quotes?: RuleQuote[];
  /** Why, in one line. */
  why?: string;
  /** Compare-and-set: the edit lands only while this is still the rule's {@link RuleView.base}. */
  base?: string;
  // ── Memory tags (plan kural-yeri C3): a tag-only edit is a change of its own. ──
  paths?: string[];
  key?: string;
  loadWhen?: string;
  always?: boolean;
  severity?: MemorySeverity;
  learnedBy?: string;
  links?: MemoryLink[];
  audience?: AgentKind[];
  /** The sleep tagging run writing it. */
  run?: string;
  /** A title fill (`fillTitle`): marked on the event, so a Geri al of an earlier edit is not blocked by it. */
  fill?: boolean;
}

/** The tag fields an edit sets. */
const editTags = (edit: RuleEdit): RuleTags =>
  Object.fromEntries(TAG_FIELD_KEYS.filter((k) => edit[k] !== undefined).map((k) => [k, edit[k]])) as RuleTags;

/** Only the tag fields whose value actually changes. */
export function changedTags(edit: RuleEdit, now: RuleView): RuleTags {
  const f = editTags(edit) as Record<TagFieldKey, unknown>;
  const cur: Record<TagFieldKey, unknown> = {
    paths: now.paths, key: now.key, loadWhen: now.loadWhen, always: now.always, severity: now.severity, learnedBy: now.learnedBy, links: now.links,
    audience: now.audience,
  };
  for (const k of Object.keys(f) as TagFieldKey[]) if (JSON.stringify(f[k] ?? null) === JSON.stringify(cur[k] ?? null)) delete f[k];
  return f as RuleTags;
}

/** The rule fields an edit sets (never its quotes, why or base). */
const editFields = (edit: RuleEdit): Partial<RuleFields> =>
  Object.fromEntries(RULE_FIELD_KEYS.filter((k) => edit[k] !== undefined).map((k) => [k, edit[k]])) as Partial<RuleFields>;

/** Every field by value (the headline trimmed): his fix of a capital letter is a change. */
const sameField = (k: RuleFieldKey, a: unknown, b: unknown): boolean =>
  k === 'headline' ? oneLine(String(a ?? '')) === oneLine(String(b ?? '')) : JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Only the fields whose value actually changes: an edit records a change only when the rule changes. */
export function changedFields(edit: RuleEdit, now: RuleView): Partial<RuleFields> {
  const f = editFields(edit) as Record<RuleFieldKey, unknown>;
  for (const k of Object.keys(f) as RuleFieldKey[]) if (sameField(k, f[k], now[k])) delete f[k];
  return f as Partial<RuleFields>;
}

/** The refusal of an edit that changes nothing (no event is written). */
export const NO_CHANGE = 'nothing changed';

/** The hint of an invalid rule: fixed at his own shell (an agent fixing it has none of his words). */
export function invalidRuleHint(v: RuleView): string {
  return learnNextStep({ kind: 'invalid', rule: v, reason: v.invalid_reason ?? 'invalid' });
}

/** Edit a rule by id (never a twin). Status is untouched. */
/** An agent never edits nor moves a member's rule (owner, 21 Nov "Daralt"): one line saying what to do. */
export const MEMBER_EDIT_REFUSAL = 'an agent does not edit or move a member\'s rule: write a new rule on his words with `--replaces <id>` (it replaces the old one, in any store), or give him the change as a `run` card';

export function editRule(ref: StoreRef, id: string, edit: RuleEdit, actor: Actor & { owner?: boolean }): StatusChange & { eid?: string; stale?: RuleView; unchanged?: RuleView } {
  const bad = validateRuleText({ headline: edit.headline, text: edit.text, says: edit.says, when: edit.when });
  if (bad) return { ok: false, reason: bad };
  if (ref.scope === 'member' && !actor.owner) return { ok: false, reason: MEMBER_EDIT_REFUSAL };
  type EditStep = Step & { eid?: string; stale?: RuleView; unchanged?: RuleView };
  const { result, notice } = storeWrite<EditStep>(ref, (store) => {
    const rec = findRecord(store, id);
    if (!rec) return { result: { ok: false, reason: `no rule ${id} in the ${ref.scope} store` }, changed: false };
    if (Object.keys(editFields(edit)).length === 0 && Object.keys(editTags(edit)).length === 0) return { result: { ok: false, reason: 'nothing to edit' }, changed: false };
    // Compare-and-set under the store lock: another writer changed it since the editor read it.
    const now = deriveRule(rec, actor.now);
    if (edit.base !== undefined && edit.base !== now.base) {
      return { result: { ok: false, reason: learnNextStep({ kind: 'stale-base', rule: now, given: edit.base }), stale: now }, changed: false };
    }
    // A value equal to the current one is no change: no event, no receipt, no card.
    const fields = changedFields(edit, now);
    const tags = changedTags(edit, now);
    if (Object.keys(fields).length === 0 && Object.keys(tags).length === 0) return { result: { ok: false, reason: NO_CHANGE, unchanged: now }, changed: false };
    const ev: RuleEvent = {
      ...stamp(actor), op: 'edit', ...fields, ...tags,
      ...(edit.run ? { run: edit.run } : {}),
      ...(edit.quotes && edit.quotes.length ? { quotes: edit.quotes } : {}),
      ...(edit.why ? { why: oneLine(edit.why).slice(0, 200) } : {}),
      ...(edit.base ? { base: edit.base } : {}),
      ...(edit.fill ? { fill: true } : {}),
    };
    rec.events.push(ev);
    return { result: { ok: true, rule: deriveRule(rec, actor.now), eid: ev.eid }, changed: true };
  }, actor.now, { actor: { owner: !!actor.owner }, quote: { text: '', here: false } });
  return result.ok ? { ...result, notice } : result;
}

/**
 * True when a rule has no title of its own: its headline is its text's start cut with an ellipsis
 * (`headlineFrom`). A headline without an ellipsis is a real title, even when it is the text's opening words.
 */
export function isUntitled(v: Pick<RuleView, 'headline' | 'text'>): boolean {
  if (!v.text || v.text === v.headline) return false;
  if (!/(?:…|\.\.\.)\s*$/.test(v.headline)) return false;
  const head = v.headline.replace(/(?:…|\.\.\.)\s*$/, '').trimEnd();
  return head.length > 0 && v.text.startsWith(head);
}

/** Why a title cannot be stored as a fill, or null when it can. */
export function titleProblem(title: string): string | null {
  const t = oneLine(title);
  if (!t) return 'the title is empty';
  if (t.length > TEXT_LIMITS.headline) return `the title is over ${TEXT_LIMITS.headline} characters`;
  if (/[{}]/.test(t)) return 'the title holds a brace';
  if (/(?:…|\.\.\.)\s*$/.test(t)) return 'the title ends in an ellipsis';
  return validateRuleText({ headline: t });
}

/**
 * Fill the title of an untitled rule (plan core-ekrani-v2 C5): one `edit` event setting `headline`
 * only, marked `fill`. Refused, writing nothing, when `base` is missing or stale, the rule is not
 * {@link isUntitled}, it is in a member store, it is not active or proposed, or the title is bad.
 * His words are never touched: the text, its sayings and its status stay as they are.
 */
export function fillTitle(ref: StoreRef, id: string, title: string, base: string, actor: Actor & { owner?: boolean }): StatusChange & { eid?: string } {
  if (ref.scope === 'member') return { ok: false, reason: 'a member\'s rule keeps its title until he edits it' };
  if (!base) return { ok: false, reason: 'pass --base (the rule\'s base from `learn list --untitled --json`)' };
  const bad = titleProblem(title);
  if (bad) return { ok: false, reason: bad };
  let current: RuleView | null = null;
  try { const rec = findRecord(readStore(ref), id); current = rec ? deriveRule(rec, actor.now) : null; } catch (e) { return { ok: false, reason: (e as Error).message }; }
  if (!current) return { ok: false, reason: `no rule ${id} in the ${ref.scope} store` };
  if (current.status !== 'active' && current.status !== 'proposed') return { ok: false, reason: `${id} is ${current.status}: only a rule in force or waiting gets a title` };
  if (!isUntitled(current)) return { ok: false, reason: `${id} already has a title of its own` };
  // editRule re-checks the base under the store lock: a text edited since the read is refused there.
  return editRule(ref, id, { headline: oneLine(title), base, fill: true, why: 'title filled' }, actor);
}

// ─── The changelog of a rule (plan kural-oneri-kok D7, invariant I3) ────────

export type RuleChangeOp = 'create' | 'edit' | 'replace' | 'same' | 'revert';

/**
 * One change of a rule, derived from its append-only events over the whole {@link RuleFields} set.
 * Every surface (the card, the receipt, `learn log`, Telegram, `sleep done`) renders this and nothing
 * else; Geri al restores exactly the fields it set.
 */
export interface RuleChange {
  eid: string;
  at: string;
  by: RuleBy;
  op: RuleChangeOp;
  fields: Partial<Record<RuleFieldKey, { from: unknown; to: unknown }>>;
  /** The line every session receives when the rule is not hot (its headline), before and after. */
  delivered: { from: string; to: string };
  why: string;
  /** His words behind it (the first quote), '' when none. */
  quote: string;
  /** For a revert: the eid it reverted. */
  reverts?: string;
}

const emptyFields = (): RuleFields => ({ text: '', headline: '', says: [], when: '', at_tag: null, doc: '' });
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The rule fields as they stood before the event at `index` (in {@link eventsOf} order). */
function fieldsBefore(events: readonly RuleEvent[], index: number, start: RuleFields): RuleFields {
  const f: RuleFields = { ...start, says: [...start.says] };
  for (let i = 0; i < index; i++) {
    const e = events[i]!;
    if (e.op !== 'create' && e.op !== 'replace' && e.op !== 'edit' && !(e.op === 'supersede' && e.supersedes)) continue;
    for (const k of RULE_FIELD_KEYS) if (e[k] !== undefined) (f as unknown as Record<string, unknown>)[k] = k === 'at_tag' ? (e[k] ?? null) : e[k];
  }
  return f;
}

/** The eid a revert edit names (`why: "reverted <eid>"`), or ''. */
export function revertedEid(e: Pick<RuleEvent, 'why'>): string {
  const m = /^reverted ([a-z2-7]{12})$/.exec(e.why ?? '');
  return m ? m[1]! : '';
}

/**
 * Every change of `rec`, oldest first. `locate` reads the rule a replacement replaced (any store), so
 * a replace shows the old rule's text as its old side.
 */
export function deriveChanges(rec: RuleRecord, locate?: RuleLocator | null, now?: Date): RuleChange[] {
  const events = eventsOf(rec);
  const out: RuleChange[] = [];
  const firstIdx = events.findIndex((e) => e.op === 'create' || e.op === 'replace');
  let start = emptyFields();
  if (firstIdx >= 0 && events[firstIdx]!.op === 'replace' && events[firstIdx]!.ref && locate) {
    try {
      const old = locateIn(locate, events[firstIdx]!.ref!, now);
      if (old) start = { text: old.view.text, headline: old.view.headline, says: old.view.says, when: old.view.when, at_tag: old.view.at_tag, doc: old.view.doc };
    } catch { /* the old side stays empty */ }
  }
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    const isFirst = i === firstIdx;
    if (!isFirst && e.op !== 'edit' && e.op !== 'same') continue;
    if (e.op === 'edit' && (e.moved_to || !setsRuleField(e))) continue;
    if (e.op === 'same' && !(e.quotes ?? []).some((x) => x.text)) continue;
    const before = isFirst ? start : fieldsBefore(events, i, emptyFields());
    const after = fieldsBefore(events, i + 1, emptyFields());
    const fields: RuleChange['fields'] = {};
    if (e.op !== 'same') {
      for (const k of RULE_FIELD_KEYS) {
        if (isFirst ? e[k] !== undefined || !sameValue(before[k], after[k]) : e[k] !== undefined) {
          if (!sameValue(before[k], after[k])) fields[k] = { from: before[k], to: after[k] };
        }
      }
    }
    const rev = e.op === 'edit' ? revertedEid(e) : '';
    const op: RuleChangeOp = isFirst ? (e.op === 'replace' ? 'replace' : 'create') : e.op === 'same' ? 'same' : rev ? 'revert' : 'edit';
    out.push({
      eid: e.eid, at: e.at, by: e.by, op, fields,
      delivered: { from: before.headline, to: after.headline },
      why: e.why ?? '',
      quote: (e.quotes ?? []).find((x) => x.text)?.text ?? '',
      ...(rev ? { reverts: rev } : {}),
    });
  }
  return out;
}

/**
 * Geri al of one edit (D9): one more `edit` that puts back, for every rule field `eid` set, the value
 * it had just before `eid`. Refused when a later change of a rule field (or a replace of the rule)
 * exists; a `same` never blocks it. "already reverted" when that later change is its own revert.
 */
export function revertEdit(ref: StoreRef, id: string, eid: string, actor: Actor & { owner?: boolean }): StatusChange & { eid?: string } {
  if (ref.scope === 'member' && !actor.owner) return { ok: false, reason: MEMBER_EDIT_REFUSAL };
  type R = Step & { eid?: string };
  const { result, notice } = storeWrite<R>(ref, (store) => {
    const rec = findRecord(store, id);
    if (!rec) return { result: { ok: false, reason: `no rule ${id} in the ${ref.scope} store` }, changed: false };
    const events = eventsOf(rec);
    const at = events.findIndex((e) => e.eid === eid);
    const target = events[at];
    if (!target || target.op !== 'edit' || target.moved_to || !setsRuleField(target)) return { result: { ok: false, reason: `${eid} is not an edit of ${id}` }, changed: false };
    // A title fill after it never blocks a Geri al: it set the headline only, and the revert restores both.
    const later = events.slice(at + 1).filter((e) => (e.op === 'edit' && setsRuleField(e) && !e.fill) || e.op === 'supersede' || e.op === 'replace');
    if (later.length > 0) {
      const own = later.some((e) => revertedEid(e) === eid);
      return { result: { ok: false, reason: own ? `${eid} is already reverted` : `${id} changed again after ${eid}: undo that change first` }, changed: false };
    }
    if (deriveRule(rec, actor.now).moved_to) return { result: { ok: false, reason: `${id} moved to another store` }, changed: false };
    const before = fieldsBefore(events, at, emptyFields());
    const back: Partial<Record<RuleFieldKey, unknown>> = {};
    for (const k of RULE_FIELD_KEYS) if (target[k] !== undefined) back[k] = before[k];
    // A fill after the edit set a title for the edited text: the revert gives back the old title too.
    if (back.text !== undefined && back.headline === undefined && events.slice(at + 1).some((e) => e.fill)) back.headline = before.headline;
    const ev: RuleEvent = { ...stamp(actor), op: 'edit', ...(back as Partial<RuleFields>), why: `reverted ${eid}` };
    rec.events.push(ev);
    return { result: { ok: true, rule: deriveRule(rec, actor.now), eid: ev.eid }, changed: true };
  }, actor.now, { actor: { owner: !!actor.owner }, quote: { text: '', here: false } });
  return result.ok ? { ...result, notice } : result;
}

/** The layer name a store stands for, as a move's `moved_from` records it. */
export function layerOf(ref: Pick<StoreRef, 'scope' | 'person' | 'member'>): string {
  if (ref.scope === 'person') return `person:${ref.person ?? ''}`;
  if (ref.scope === 'member') return `member:${ref.member?.slug ?? ''}`;
  return ref.scope;
}

/**
 * The store a layer name (`project`, `me`, `person:<slug>`, `member:<slug>`) stands for, as this caller
 * may reach it: a person layer only for the gate's own slug (C5). Null when it is not reachable here.
 */
export function storeRefForLayer(contextRoot: string | null, layer: string, home: string = homedir()): StoreRef | null {
  try {
    if (layer === 'me') return personalStoreRef(home);
    if (layer === 'project') return contextRoot ? projectStoreRef(contextRoot, home) : null;
    if (layer.startsWith('person:')) {
      const slug = layer.slice('person:'.length);
      if (!contextRoot || personGate(contextRoot, home) !== slug) return null;
      return personStoreRef(contextRoot, slug, home);
    }
    if (layer.startsWith('member:')) {
      const slug = layer.slice('member:'.length);
      return memberStoreRefs(contextRoot, home).find((r) => r.member.slug === slug) ?? null;
    }
  } catch { return null; }
  return null;
}

/**
 * One event of the history a move back copies into its FRESH record (C12). An earlier move's
 * `moved_from` marker stays with the record it moved (the fresh record's own move event is written
 * after the copy), so a later `memory undo <run>` never re-moves the copy and an undo finds only the
 * fresh record's own move. Every event keeps its `run`: `memory undo <run>` after a card Undo still
 * reverts that run's tags on the fresh record.
 */
function copiedEvent(e: RuleEvent): RuleEvent {
  const { moved_from: _m, ...rest } = e;
  void _m;
  return { ...rest };
}

/** A record as another store holds it: its scope and owner fields set for that store. */
function recordFor(to: StoreRef, rec: RuleRecord, id: string): RuleRecord {
  const { member: _m, person: _p, ...rest } = rec;
  void _m; void _p;
  return {
    ...rest,
    id,
    scope: to.scope,
    ...(to.member ? { member: to.member.slug } : {}),
    ...(to.scope === 'person' && to.person ? { person: to.person } : {}),
  };
}

/**
 * Move a rule to another store (`learn edit --scope`, `learn move`, sleep's layer moves). The target
 * is written FIRST (the whole history plus one edit carrying `moved_from`, C12); only then is the source
 * record marked moved, so a failed target write leaves the rule where it was. The source keeps the record
 * (a merge never brings a twin back).
 *
 * Back to a store the rule once left (its record there is marked `moved_to`): a FRESH record is written
 * there (new id, history copied, a `same` link to the old id), so the rule is active in its old layer for
 * this CLI and for an older one alike, which never reads `moved_from` (plan kural-yeri C12).
 */
export function moveRule(from: StoreRef, to: StoreRef, id: string, edit: RuleEdit, actor: Actor & { owner?: boolean }, opts: { dropRun?: string; moveBack?: boolean } = {}): StatusChange {
  if (from.file === to.file) return { ok: false, reason: `${id} is already in the ${to.scope} store` };
  if ((from.scope === 'member' || to.scope === 'member') && !actor.owner) return { ok: false, reason: MEMBER_EDIT_REFUSAL };
  const bad = validateRuleText(edit);
  if (bad) return { ok: false, reason: bad };
  const source = findRecord(readStore(from), id);
  if (!source || deriveRule(source, actor.now).moved_to) return { ok: false, reason: `no movable rule ${id} in the ${from.scope} store` };
  const taken: RuleRecord = JSON.parse(JSON.stringify(source));
  const ownerGate: MemberGate = { actor: { owner: !!actor.owner }, quote: { text: '', here: false } };
  const { result, notice } = storeWrite<RuleView>(to, (store) => {
    const existing = findRecord(store, id);
    const returning = !!existing && !!deriveRule(existing, actor.now).moved_to;
    let rec: RuleRecord;
    if (returning) {
      rec = recordFor(to, taken, newRuleId());
      // An undo of run R returns the record as it was before R: R's own events (its tags) are not copied back.
      rec.events = eventsOf(taken).filter((e) => !e.moved_to && (opts.dropRun === undefined || e.run !== opts.dropRun)).map(copiedEvent);
      store.rules.push(rec);
    } else if (existing) {
      rec = existing;
      for (const e of eventsOf(taken)) if (!eventsOf(existing).some((x) => x.eid === e.eid)) existing.events.push(e);
    } else {
      rec = recordFor(to, taken, id);
      store.rules.push(rec);
    }
    // The record it derives below is new to this store: it reads whose words are the owner's like the rest.
    stampOwner(to, { ...store, rules: [rec] });
    const before = deriveRule(rec, actor.now);
    const fields = changedFields(edit, before);
    const tags = changedTags(edit, before);
    const links = returning && !before.links.some((l) => l.kind === 'same' && l.id === id)
      ? { links: [...(tags.links ?? before.links), { kind: 'same' as const, id }] }
      : {};
    rec.events.push({
      ...stamp(actor), op: 'edit', ...fields, ...tags, ...links, moved_from: layerOf(from),
      ...(opts.moveBack ? { move_back: true as const } : {}),
      ...(edit.run ? { run: edit.run } : {}),
      ...(to.scope === 'person' && to.person ? { person: to.person } : {}),
    });
    return { result: deriveRule(rec, actor.now), changed: true };
  }, actor.now, ownerGate);
  storeWrite<null>(from, (store) => {
    const rec = findRecord(store, id);
    if (!rec || deriveRule(rec, actor.now).moved_to) return { result: null, changed: false };
    rec.events.push({ ...stamp(actor), op: 'edit', moved_to: to.scope, ...(edit.run ? { run: edit.run } : {}) });
    return { result: null, changed: true };
  }, actor.now, ownerGate);
  return { ok: true, rule: result, notice };
}

/**
 * Undo of a move (the learned card's Undo, `learn undo`, `memory undo <run>`; C12): the rule goes back to
 * the layer its move came from, as a fresh record there ({@link moveRule}). The move is found by its own
 * event: the newest event carrying `moved_from` (or, with `opts.run`, the newest one that run wrote), so a
 * tag or `same` event written after the move never blocks it. Null when the record was never moved here.
 * A second undo of the same move changes nothing: this copy is already marked `moved_to` and the fresh
 * record exists, so it answers a refusal and writes nothing. The actor's own owner flag is passed on, never
 * raised: an agent's undo never writes into a member store.
 */
export function undoMove(
  contextRoot: string | null, from: StoreRef, rec: RuleRecord, actor: Actor & { owner?: boolean },
  home: string = homedir(), opts: { run?: string } = {},
): StatusChange | null {
  const events = eventsOf(rec);
  let at = events.length - 1;
  while (at >= 0 && !(typeof events[at]!.moved_from === 'string' && (opts.run === undefined || events[at]!.run === opts.run))) at--;
  const move = at < 0 ? undefined : events[at];
  if (!move || typeof move.moved_from !== 'string') return null;
  // The move that brought it here was itself an Undo of a move: nothing to move back again (the
  // caller's ordinary undo switches the rule off), so his Undo never ping-pongs the rule between layers.
  if (move.move_back) return null;
  if (deriveRule(rec, actor.now).moved_to) return { ok: false, reason: `${rec.id} is already moved back: nothing changed` };
  // Only tag and `same` events may follow: a changed text or status after the move is not this undo's.
  const tagOnly = (e: RuleEvent): boolean => (e.op === 'edit' || e.op === 'same') && !setsRuleField(e) && !e.moved_to;
  if (!events.slice(at + 1).every(tagOnly)) return null;
  const back = storeRefForLayer(contextRoot, move.moved_from, home);
  if (!back) return { ok: false, reason: `${rec.id} came from ${move.moved_from}, which is not reachable from here` };
  return moveRule(from, back, rec.id, {}, actor, { dropRun: opts.run, moveBack: true });
}

// ─── Views (generated, never parsed back) ───────────────────────────────────

const fmDate = (iso: string): string => iso.slice(0, 10);

function ruleLine(v: RuleView, contextRoot: string | null): string[] {
  const lines = [`- **${v.headline}** (\`${v.id}\`)${v.text && v.text !== v.headline ? `: ${v.text}` : ''}`];
  const said = v.sayings.filter((s) => s.text);
  const last = said.at(-1);
  if (last) lines.push(`  - His words: "${last.text}" (${fmDate(last.at)}${said.length > 1 ? `, said ${said.length} times` : ''})`);
  const meta = [`written by ${v.created.by}`];
  if (v.at_tag) meta.push(`at ${v.at_tag}`);
  if (v.repeats > 0) meta.push(`repeated ${v.repeats}`);
  if (v.hot) meta.push(`hot until ${fmDate(v.hot_until!)}`);
  if (v.doc) meta.push(`detail: ${v.doc}`);
  lines.push(`  - ${meta.join(', ')}`);
  for (const f of supersedeFlags(contextRoot, v)) {
    if (f.still) lines.push(`  - Old text still says the opposite: ${f.path}: "${f.excerpt}"`);
  }
  return lines;
}

/** The readable view of a store: active, then waiting for his word, then replaced and undone. */
export function renderRulesView(store: RulesStoreFile, ref: Pick<StoreRef, 'scope' | 'contextRoot'> & { member?: StoreRef['member']; person?: string }, opts: { now?: Date } = {}): string {
  const views = deriveAll(store, opts.now);
  if (ref.scope === 'person') return renderPersonView(views, ref.person ?? 'person', ref.contextRoot);
  const personal = ref.scope === 'me';
  const member = ref.scope === 'member' ? (ref as Partial<StoreRef>).member?.slug ?? 'member' : null;
  const title = personal ? 'His preferences' : member ? `${member}'s rules` : 'Learned rules';
  const out: string[] = [
    '---',
    `name: ${title}`,
    `description: ${personal ? 'How to work with him, on every project on this Mac' : member ? `How ${member} works, in every project it works in, from the owner's words` : 'Rules this project learned from the owner\'s words'}. Generated by dreamcontext learn; change a rule with dreamcontext learn edit.`,
    'generated: true',
    '---',
    '',
    `# ${title}`,
    '',
    `Generated from \`${personal ? '~/.dreamcontext/me/rules.json' : member ? `the ${member} rules store` : RULES_JSON_REL}\` by \`dreamcontext learn\`. A hand edit here is not applied: use \`dreamcontext learn edit <id>\`.`,
    '',
  ];
  const section = (heading: string, list: RuleView[], render: (v: RuleView) => string[]): void => {
    out.push(`## ${heading}`, '');
    if (list.length === 0) out.push('None.');
    for (const v of list) out.push(...render(v));
    out.push('');
  };
  section('Active', views.filter((v) => v.status === 'active'), (v) => ruleLine(v, ref.contextRoot));
  section('Waiting for his word', views.filter((v) => v.status === 'proposed'), (v) => ruleLine(v, ref.contextRoot));
  section('Replaced and undone', views.filter((v) => v.status === 'superseded' || v.status === 'undone'), (v) => {
    const why = v.status === 'superseded' ? `replaced by \`${v.superseded_by}\``
      : v.moved_to ? `moved to the ${movedLabel(v.moved_to)} store`
        : v.dropped ? `dropped by ${v.status_by}` : `undone by ${v.status_by}`;
    return [`- ~~${v.headline}~~ (\`${v.id}\`): ${why}`];
  });
  const invalid = views.filter((v) => v.status === 'invalid');
  if (invalid.length > 0) {
    section('Invalid (not delivered)', invalid, (v) => [`- \`${v.id}\`: ${v.invalid_reason}`]);
  }
  return `${out.join('\n').trimEnd()}\n`;
}

function movedLabel(scope: RuleScope): string {
  return scope === 'me' ? 'personal' : scope === 'member' ? 'member' : scope === 'person' ? 'person' : 'project';
}

/** One person's view in this project (`people/<slug>/rules.md`): generated, never parsed back. */
function renderPersonView(views: RuleView[], slug: string, contextRoot: string | null): string {
  const out: string[] = [
    '---',
    `name: ${slug} rules`,
    `description: How ${slug} wants work done in this project, from their own words. Generated by dreamcontext learn; change a rule with dreamcontext learn edit.`,
    'generated: true',
    '---',
    '',
    `# ${slug}'s rules in this project`,
    '',
    `Generated from \`people/${slug}/rules.json\` by \`dreamcontext learn\`. Delivered only on a machine where ${slug} passes the person gate. A hand edit here is not applied: use \`dreamcontext learn edit <id>\`.`,
    '',
  ];
  const section = (heading: string, list: RuleView[], render: (v: RuleView) => string[]): void => {
    out.push(`## ${heading}`, '');
    if (list.length === 0) out.push('None.');
    for (const v of list) out.push(...render(v));
    out.push('');
  };
  section('Active', views.filter((v) => v.status === 'active'), (v) => ruleLine(v, contextRoot));
  section('Waiting for their word', views.filter((v) => v.status === 'proposed'), (v) => ruleLine(v, contextRoot));
  section('Replaced and undone', views.filter((v) => v.status === 'superseded' || v.status === 'undone'), (v) => {
    const why = v.status === 'superseded' ? `replaced by \`${v.superseded_by}\`` : v.moved_to ? `moved to the ${movedLabel(v.moved_to)} store` : `undone by ${v.status_by}`;
    return [`- ~~${v.headline}~~ (\`${v.id}\`): ${why}`];
  });
  return `${out.join('\n').trimEnd()}\n`;
}

// ─── Merge (brain sync's `rules-json` class) ────────────────────────────────

/**
 * The union of records by id and, inside a record, of events by `eid`. Nothing is chosen.
 * '' is an empty side. Returns null when a non-empty side does not parse (never treated as empty).
 */
export function mergeRulesStores(sides: readonly string[]): RulesStoreFile | null {
  const parsed: RulesStoreFile[] = [];
  for (const s of sides) {
    try { parsed.push(parseStore(s)); } catch { return null; }
  }
  const byId = new Map<string, RuleRecord>();
  for (const store of parsed) {
    for (const rec of store.rules) {
      const have = byId.get(rec.id);
      if (!have) { byId.set(rec.id, JSON.parse(JSON.stringify(rec))); continue; }
      if (rec.created.at < have.created.at) have.created = { ...rec.created };
      for (const e of eventsOf(rec)) if (!eventsOf(have).some((x) => x.eid === e.eid)) have.events.push(JSON.parse(JSON.stringify(e)));
    }
  }
  // Entries that are not records are kept too, once each: a merge never drops what it cannot read.
  const foreign: unknown[] = [];
  const seenForeign = new Set<string>();
  for (const store of parsed) for (const f of store.foreign ?? []) {
    const key = JSON.stringify(f);
    if (!seenForeign.has(key)) { seenForeign.add(key); foreign.push(f); }
  }
  return { version: RULES_STORE_VERSION, rules: [...byId.values()], ...(foreign.length ? { foreign } : {}) };
}

// ─── Personal store identity ────────────────────────────────────────────────

/**
 * Who the personal store belongs to. `local_owner`: written on a Mac with no email to name him
 * (D10): the store is his, shown in a vault with no roster; elsewhere one line says how to add it.
 */
export interface MeFile { emails: string[]; local_owner?: boolean }

export function readMeFile(home: string = homedir()): MeFile | null {
  const file = join(meDir(home), 'me.json');
  if (isSymlink(meDir(home)) || isSymlink(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { emails?: unknown; local_owner?: unknown };
    const emails = Array.isArray(raw.emails) ? raw.emails.filter((e): e is string => typeof e === 'string' && e.includes('@')).map((e) => e.trim().toLowerCase()) : [];
    if (emails.length > 0) return { emails };
    return raw.local_owner === true ? { emails: [], local_owner: true } : null;
  } catch { return null; }
}

/**
 * `me.json` when there is none: from the project's git `user.email`, else the global one, else a
 * `local_owner` file with no email (D10: the personal store never refuses). Null only when the
 * folder is a link (G2).
 */
export function ensureMeFile(home: string, gitEmail: string | null, globalEmail: string | null = null): MeFile | null {
  const have = readMeFile(home);
  if (have && (have.emails.length > 0 || !(gitEmail?.includes('@') || globalEmail?.includes('@')))) return have;
  const dir = meDir(home);
  if (isSymlink(dir)) return null;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const email = [gitEmail, globalEmail].find((e) => !!e && e.includes('@'));
  const me: MeFile = email ? { emails: [email.trim().toLowerCase()] } : { emails: [], local_owner: true };
  atomicWrite(join(dir, 'me.json'), `${JSON.stringify(me, null, 2)}\n`, 0o600);
  return me;
}

/**
 * Whether this vault shows his personal rules (C2): when its active person shares an email with
 * `me.json`, or the vault has no roster. Otherwise one line says they are not shown.
 */
export function personalRulesVisible(contextRoot: string, home: string = homedir()): { visible: boolean; line: string | null } {
  const me = readMeFile(home);
  if (!me) return { visible: false, line: null };
  let people: ReturnType<typeof readPeople> | null = null;
  try { people = readPeople(contextRoot); } catch { people = null; }
  if (!people || Object.keys(people).length === 0) return { visible: true, line: null };
  const active = resolveActivePerson(contextRoot);
  const person = active.slug ? people[active.slug] : undefined;
  const emails = (person?.emails ?? []).map((e) => e.trim().toLowerCase());
  if (emails.some((e) => me.emails.includes(e))) return { visible: true, line: null };
  // No email on either side (no git email on this Mac): the vault's active person here is this
  // Mac's local owner, and nothing names anyone else, so his preferences ride (D10).
  if (me.local_owner && me.emails.length === 0 && emails.length === 0) return { visible: true, line: null };
  if (me.local_owner) return { visible: false, line: 'His preferences are not shown here: ~/.dreamcontext/me/me.json names no email yet (add his once: {"emails": ["<his email>"]}).' };
  return { visible: false, line: 'His preferences are not shown here: this vault\'s active person shares no email with ~/.dreamcontext/me/me.json.' };
}

// ─── Every store an id can live in (C1) ─────────────────────────────────────

/** Every member store on this Mac a caller in `contextRoot` can reach: global members, this vault's project members. */
export function memberStoreRefs(contextRoot: string | null, home: string = homedir()): MemberStoreRef[] {
  const out: MemberStoreRef[] = [];
  for (const slug of listGlobalAgentSlugs(home)) {
    try { out.push(memberStoreRef({ slug, scope: 'global' }, contextRoot, home)); } catch { /* unsafe slug */ }
  }
  if (contextRoot) {
    let names: string[] = [];
    try { names = readdirSync(join(contextRoot, 'agents')); } catch { names = []; }
    for (const n of names.sort()) {
      const m = /^([a-z0-9][a-z0-9-]*)\.rules\.json$/.exec(n);
      if (!m || !isSafeAutomationSlug(m[1]!)) continue;
      try { out.push(memberStoreRef({ slug: m[1]!, scope: 'project' }, contextRoot, home)); } catch { /* unsafe */ }
    }
  }
  return out;
}

/**
 * The one locator the CLI, the `learned` card route and Telegram build (C1): this project, his
 * personal store (where `personal`), then every member store.
 */
export function visibleStores(contextRoot: string | null, home: string = homedir(), opts: { personal?: boolean } = {}): RuleLocator {
  return {
    refs: () => {
      const refs: StoreRef[] = [];
      if (contextRoot) refs.push(projectStoreRef(contextRoot, home));
      if (opts.personal !== false) refs.push(personalStoreRef(home));
      // The person layer: ONLY the gate's own slug (C5), never another person's store.
      if (contextRoot) {
        const gate = personGate(contextRoot, home);
        if (gate) { try { refs.push(personStoreRef(contextRoot, gate, home)); } catch { /* not on the roster: none */ } }
      }
      refs.push(...memberStoreRefs(contextRoot, home));
      return refs;
    },
  };
}

// ─── Stats ──────────────────────────────────────────────────────────────────

export interface WeekStat {
  /** Monday of the week (UTC), YYYY-MM-DD. */
  week: string;
  /** Sayings of an already stored rule (`same` events). */
  sayings: number;
  /** Distinct rules said again. */
  rules: number;
  /** Sayings that raised `repeats` (another occasion). */
  repeats: number;
}

function mondayOf(t: number): string {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

/** Per week, newest first, the sayings of an already stored rule (C9's weekly repeat count). */
export function weeklySayings(records: readonly RuleRecord[], now: Date = new Date(), weeks = 4): WeekStat[] {
  const out = new Map<string, { sayings: number; rules: Set<string>; repeats: number }>();
  for (let i = 0; i < weeks; i++) out.set(mondayOf(now.getTime() - i * 7 * DAY_MS), { sayings: 0, rules: new Set(), repeats: 0 });
  for (const rec of records) {
    const v = deriveRule(rec, now);
    const raising = new Set<string>();
    const seen = new Set(v.sayings.filter((s) => s.creating && s.occasion).map((s) => s.occasion));
    for (const s of v.sayings) {
      if (s.creating) continue;
      if (s.occasion && !seen.has(s.occasion)) { seen.add(s.occasion); raising.add(`${s.at}|${s.turn}`); }
    }
    for (const e of eventsOf(rec)) {
      if (e.op !== 'same') continue;
      const w = out.get(mondayOf(Date.parse(e.at)));
      if (!w) continue;
      w.sayings += 1;
      w.rules.add(rec.id);
      if ((e.quotes ?? []).some((q) => raising.has(`${e.at}|${q.turn}`))) w.repeats += 1;
    }
  }
  return [...out.entries()].map(([week, w]) => ({ week, sayings: w.sayings, rules: w.rules.size, repeats: w.repeats }));
}
