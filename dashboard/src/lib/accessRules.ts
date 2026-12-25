/**
 * People & permissions shapes and the one rule the page needs locally (slack-izin-profili G2):
 * which change lets more be shared, so it goes with the owner key. Mirrors `widens` in
 * `src/lib/access/profiles.ts` (pinned by tests/unit/access-ui-rules.test.ts); pure, no React.
 */

export type PersonStatus = 'asked' | 'allowed' | 'silent';
export type LineSource = 'card' | 'typed' | 'page';
export type AccessScope = 'project' | 'global';

export interface AccessLine { id: string; kind: 'grant' | 'refusal'; text: string; source: LineSource; at: number }

/** The permission domains (plan izin-domain D1), in display order: mirrors `DOMAINS` in
 *  `src/lib/access/domains.ts` (pinned by tests/unit/access-ui-rules.test.ts). Names and
 *  descriptions are i18n keys `access.domain.<id>.name|desc`. */
export const DOMAIN_ROWS = [
  { id: 'data' },
  { id: 'data.revenue', parent: 'data' },
  { id: 'data.spend', parent: 'data' },
  { id: 'work' },
  { id: 'product' },
] as const;
export type DomainId = (typeof DOMAIN_ROWS)[number]['id'];
/** What a person can be granted: a catalog domain, everything about the work, or files nobody can
 *  look into (izin-genis C1). Names are the same i18n keys (`access.domain.<id>.…`). */
export type GrantId = DomainId | 'all' | 'files';
/** The person page's rows: the wide choice on top, the unread files at the end. */
export const GRANT_ROWS: readonly { id: GrantId; parent?: string }[] = [{ id: 'all' }, ...DOMAIN_ROWS, { id: 'files' }];
export type DomainState = 'ask' | 'grant' | 'refusal';
export interface DomainEntry { state: 'grant' | 'refusal'; source: LineSource; at: number }

/**
 * What a row of the person page offers and shows. "Everything about the work" is by domain or
 * always (its Never is "Stop answering"); while it is on, no domain asks any more, so each is
 * always unless he said never. Unread files keep their own three.
 */
export function grantRow(id: GrantId, domains: Partial<Record<GrantId, DomainEntry>> | undefined): { options: DomainState[]; state: DomainState } {
  const state = domains?.[id]?.state ?? 'ask';
  if (id === 'all') return { options: ['ask', 'grant'], state };
  if (id !== 'files' && domains?.all?.state === 'grant') return { options: ['grant', 'refusal'], state: state === 'refusal' ? 'refusal' : 'grant' };
  return { options: ['ask', 'grant', 'refusal'], state };
}

export interface AccessPerson {
  id: string;
  label: string;
  carrier: 'telegram' | 'slack';
  status: PersonStatus;
  lines: AccessLine[];
  seen: string[];
  /** The agents the person wrote to, newest first; `name: null` is the Super. */
  asked?: { target: string; name: string | null }[];
  since: number;
  otherTeam?: true;
  /** Domain states; absent = ask for every domain. */
  domains?: Partial<Record<GrantId, DomainEntry>>;
}

export interface AccessPeople { people: AccessPerson[]; tools: string[]; tamper: boolean }

export interface ListedTool { name: string; full: string; description: string }
export type ServerTools = { server: string; ok: true; tools: ListedTool[] } | { server: string; ok: false; error: string };

export type CardChoice = 'always' | 'once' | 'typed' | 'deny' | 'send' | 'drop' | 'approve' | 'reject';

/** An open access, draft or (Slack) request card, as the Mac shows it. */
export interface AccessCardView {
  id: string;
  card: 'access' | 'draft' | 'request';
  scope: AccessScope;
  target: string;
  roomTitle: string;
  carrier: 'telegram' | 'slack';
  person: string;
  personLabel: string;
  isNew: boolean;
  firstInRoom: boolean;
  /** The person's waiting messages, in order (an access card); the question (a draft card). */
  words: string[];
  topic: string;
  /** What its Always grants, and what its Never refuses for good (empty: no such choice). */
  grants: GrantId[];
  refuses: DomainId[];
  /** What the card is about: for a draft what stopped it, whether or not a button can save it. */
  about: GrantId[];
  kind?: 'info' | 'change';
  at: number;
  draft?: string;
  why?: string;
  files?: string[];
  voice?: string;
  /** A request card: what the agent was asked to do, shown whole (slack-uye-botlari C2). */
  summary?: string;
  /** A Telegram copy of this card was sent (answering one closes the other). */
  phone?: boolean;
  choices: { choice: CardChoice; label: string }[];
}

export type AccessChange =
  | { op: 'add-line'; person: string; kind: 'grant' | 'refusal'; text: string }
  | { op: 'remove-line'; person: string; line: string }
  | { op: 'status'; person: string; status: PersonStatus }
  | { op: 'delete'; person: string }
  | { op: 'tools'; tools: string[] }
  | { op: 'domain'; person: string; domain: GrantId; state: DomainState };

/** Whether a change lets more be shared (the server's `widens`): those go with the owner key. */
export function widens(c: AccessChange, people: AccessPeople | undefined): boolean {
  switch (c.op) {
    case 'add-line': return true;
    case 'remove-line': {
      const p = people?.people.find((x) => x.id === c.person);
      return p?.lines.find((l) => l.id === c.line)?.kind === 'refusal';
    }
    case 'status': return c.status === 'allowed' && people?.people.find((x) => x.id === c.person)?.status !== 'allowed';
    case 'delete': return false;
    case 'tools': return c.tools.some((t) => !(people?.tools ?? []).includes(t));
    case 'domain': {
      const p = people?.people.find((x) => x.id === c.person);
      const cur = p?.domains?.[c.domain]?.state;
      if (c.state === 'grant') return cur !== 'grant' || p?.status === 'asked';
      if (c.state === 'ask') return cur === 'refusal';
      return false;
    }
  }
}

/**
 * What a ticked tool missing from the listing really is (the screen tells the truth): `unchecked`
 * while the listing is not in, failed, or its server could not list (it may well still work);
 * `toolGone` when its server listed fine without it; `gone` when a finished listing has no such
 * server at all. Only the last two may tell the owner to untick it.
 */
export type TickedToolState = 'unchecked' | 'toolGone' | 'gone';
export function tickedToolState(full: string, servers: ServerTools[] | undefined): TickedToolState {
  if (!servers) return 'unchecked';
  const server = servers
    .filter((s) => full.startsWith(`mcp__${s.server}__`))
    .sort((a, b) => b.server.length - a.server.length)[0];
  if (!server) return 'gone';
  return server.ok ? 'toolGone' : 'unchecked';
}
