/**
 * The person gate (plan kural-yeri C5, decision 5): the ONE answer to "whose person-scope memory
 * may this machine read or write?".
 *
 * A person's own layer (`people/<slug>/rules.json`, the person file's tagged bullets) is in git, so a
 * teammate can open the file; their agents never get it. On a machine, the only person-scope data read
 * for delivery or display, or written, is the slug this returns: the active person (env
 * `DREAMCONTEXT_PERSON`, the machine pin, git email, a solo vault), and only when that person's roster
 * emails meet `~/.dreamcontext/me/me.json`. Anything else is null: no person layer here.
 *
 * Never throws: a corrupt roster, a missing or linked `me.json`, an unsafe slug all read as closed.
 */
import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isSafePersonSlug, readPeople, type PeopleMap } from './people-store.js';
import { resolveActivePerson } from './people-resolve.js';
import { readMeFile } from './rules-store.js';

export const PERSON_RULES_FILE = 'rules.json';
export const PERSON_RULES_VIEW_FILE = 'rules.md';

/** `people/<slug>/rules.json`, relative to the context root. Throws on an unsafe slug. */
export function personRulesRel(slug: string): string {
  if (!isSafePersonSlug(slug)) throw new Error(`"${slug}" is not a person slug`);
  return `people/${slug}/${PERSON_RULES_FILE}`;
}

/** `people/<slug>/rules.md`, relative to the context root (the generated view). Throws on an unsafe slug. */
export function personRulesViewRel(slug: string): string {
  if (!isSafePersonSlug(slug)) throw new Error(`"${slug}" is not a person slug`);
  return `people/${slug}/${PERSON_RULES_VIEW_FILE}`;
}

function safePeople(contextRoot: string): PeopleMap | null {
  try { return readPeople(contextRoot); } catch { return null; }
}

/**
 * The active person's slug iff that person's roster emails intersect `me.json`'s emails; else null.
 * A `me.json` with no email (`local_owner`) opens no person layer: it names nobody.
 */
export function personGate(contextRoot: string, home: string = homedir()): string | null {
  try {
    const me = readMeFile(home);
    if (!me || me.emails.length === 0) return null;
    const people = safePeople(contextRoot);
    if (!people || Object.keys(people).length === 0) return null;
    const active = resolveActivePerson(contextRoot);
    const slug = active.slug;
    if (!slug || !isSafePersonSlug(slug)) return null;
    const person = people[slug];
    if (!person) return null;
    const emails = person.emails.map((e) => e.trim().toLowerCase());
    return emails.some((e) => me.emails.includes(e)) ? slug : null;
  } catch {
    return null;
  }
}

/** True when `people/<slug>/rules.json` is a regular file (never a link). */
function hasPersonStore(contextRoot: string, slug: string): boolean {
  try {
    const st = lstatSync(join(contextRoot, personRulesRel(slug)));
    return st.isFile() && !st.isSymbolicLink();
  } catch { return false; }
}

/**
 * One line for `doctor` and session start: a roster person has a person store, but this machine opens
 * no person layer (no `me.json` email, or none on the roster). Null when the gate is open or no store exists.
 */
export function closedGateLine(contextRoot: string, home: string = homedir()): string | null {
  try {
    if (personGate(contextRoot, home)) return null;
    const people = safePeople(contextRoot);
    if (!people) return null;
    const withStore = Object.keys(people).filter((slug) => isSafePersonSlug(slug) && hasPersonStore(contextRoot, slug)).sort();
    if (withStore.length === 0) return null;
    const named = withStore.map((s) => `people/${s}/rules.json`).join(', ');
    return `Person rules (${named}) are not delivered on this machine: no roster person here shares an email with ~/.dreamcontext/me/me.json. If they are yours, run \`dreamcontext people whoami --set <your slug>\` and add your roster email to ~/.dreamcontext/me/me.json.`;
  } catch {
    return null;
  }
}

/**
 * The project owner's roster slug (decision 7, 8: "his words win", "his always/never is critical"): the
 * only person of a solo roster, else the one person whose role names the owner. Null when unknown.
 */
export function projectOwnerSlug(contextRoot: string): string | null {
  const people = safePeople(contextRoot);
  if (!people) return null;
  const slugs = Object.keys(people);
  if (slugs.length === 1) return slugs[0]!;
  const owners = slugs.filter((s) => /\b(owner|founder|ceo|sahip|kurucu)\b/i.test(people[s]?.role ?? ''));
  return owners.length === 1 ? owners[0]! : null;
}

/**
 * Whose words count as the owner's (decision 7, 8), one answer for the write (who spoke) and the read
 * (severity): the project owner named by the roster, else this machine's own person ({@link personGate}),
 * so with no owner named each person's own always/never stays critical to them and a teammate's words
 * reach them as anyone's. Null only when neither is known.
 */
export function ownerWordsSlug(contextRoot: string, home: string = homedir()): string | null {
  return projectOwnerSlug(contextRoot) ?? personGate(contextRoot, home);
}
