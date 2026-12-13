/**
 * People & permissions shapes and the one rule the page needs locally (slack-izin-profili G2):
 * which change lets more be shared, so it goes with the owner key. Mirrors `widens` in
 * `src/lib/access/profiles.ts` (pinned by tests/unit/access-ui-rules.test.ts); pure, no React.
 */

export type PersonStatus = 'asked' | 'allowed' | 'silent';
export type LineSource = 'card' | 'typed' | 'page';
export type AccessScope = 'project' | 'global';

export interface AccessLine { id: string; kind: 'grant' | 'refusal'; text: string; source: LineSource; at: number }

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
  | { op: 'tools'; tools: string[] };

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
