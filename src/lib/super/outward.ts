import { MSG_REF_RE } from './types.js';

/**
 * A push, PR or deploy the owner allowed (owner, 2026-11-12: "when HIS message names a push, PR or
 * deploy, the child does exactly that"). Two sources (plan iyilesme-360 C7):
 *  - `msg`: a message of his named it. `ref` is that message, `words` its gist as the Super's
 *    record kept it when the grant was checked. A merge his message names rides as `merge` (D13).
 *  - `rule`: one of his ACTIVE standing rules covers a staging step (D5). `rule` is its id, `words`
 *    its quoted words, cut to MAX_OUTWARD when granted. Staging only, never a merge.
 *  - `card` (K4, Kitup 16-18 Dec): a `super ask --step` card showed him the exact command and he
 *    approved it: `by: 'tap'` he picked its first option (any surface), `by: 'words'` a plain yes of
 *    his answered it (typed in the card's box, or a message written while it was the open card).
 *    `card` is that ask item. Only a tap grants a merge with `--admin`, and only of that PR.
 * A record with no `source` is a `msg` grant (made before this build).
 *
 * A grant lives with the job that carries it, never with the ledger it was checked against: the
 * pool row keeps it, and so does the child record (a `--succeeds` hand-over passes it on). Checked
 * once, by the route; a `rule` grant is checked again when its child starts (the rule may be gone).
 */
export interface OutwardMerge { pr: number; method: 'squash' | 'merge' | 'rebase'; deleteBranch?: boolean; admin?: boolean }
export type OutwardGrant =
  | { source?: 'msg'; step: string; ref: string; words?: string; merge?: OutwardMerge }
  | { source: 'rule'; step: string; rule: string; words: string }
  | { source: 'card'; step: string; card: string; by: 'tap' | 'words'; ref?: string; merge?: OutwardMerge };

/** The longest `--outward` line, and the longest words kept beside it. */
export const MAX_OUTWARD = 300;

/** A rule id as the store writes it (`newRuleId`, base32 of 10). */
export const RULE_ID_RE = /^[a-z0-9]{6,16}$/;

/** No control characters (the line is one line of a child's first message). */
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** The one shape of a merge a message of his may grant (D13). */
export const MERGE_STEP_RE = /^gh pr merge (\d{1,7}) --(squash|merge|rebase)( --delete-branch)?$/;
/** The one shape of a merge a step card may grant (K4): the same, `--admin` last only here. */
export const CARD_MERGE_RE = /^gh pr merge (\d{1,7}) --(squash|merge|rebase)( --delete-branch)?( --admin)?$/;

export const isRuleGrant = (o: OutwardGrant | undefined): o is Extract<OutwardGrant, { source: 'rule' }> => o?.source === 'rule';
export const isCardGrant = (o: OutwardGrant | undefined): o is Extract<OutwardGrant, { source: 'card' }> => o?.source === 'card';
/** A queue item id as the store writes it (`newQueueId`). */
const CARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The merge a step's exact shape names, or null (`re`: the shape that source may grant). */
function mergeOf(step: string, re: RegExp): OutwardMerge | null {
  const shape = re.exec(step.trim());
  if (!shape) return null;
  return { pr: Number(shape[1]), method: shape[2] as OutwardMerge['method'], ...(shape[3] ? { deleteBranch: true } : {}), ...(shape[4] ? { admin: true } : {}) };
}

/** A stored merge equals the one its step names (nothing a hand edit added). */
function sameMerge(m: unknown, want: OutwardMerge | null): want is OutwardMerge {
  if (!want || !m || typeof m !== 'object') return false;
  const r = m as Record<string, unknown>;
  return r.pr === want.pr && r.method === want.method
    && (r.deleteBranch === true) === !!want.deleteBranch && (r.deleteBranch === undefined || r.deleteBranch === true)
    && (r.admin === true) === !!want.admin && (r.admin === undefined || r.admin === true);
}

/** A grant as a record holds it, or undefined for anything else (the record is local, but a
 *  hand-edited or older file never widens what a child is told). */
export function sanitizeOutward(raw: unknown): OutwardGrant | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.step !== 'string') return undefined;
  const step = r.step.trim();
  if (!step || step.length > MAX_OUTWARD || CONTROL_RE.test(step)) return undefined;
  const words = typeof r.words === 'string' && r.words.trim() && r.words.length <= MAX_OUTWARD + 1 && !CONTROL_RE.test(r.words) ? r.words.trim() : undefined;
  if (r.source === 'rule') {
    if (typeof r.rule !== 'string' || !RULE_ID_RE.test(r.rule) || !words || r.merge !== undefined) return undefined;
    return { source: 'rule', step, rule: r.rule, words };
  }
  if (r.source === 'card') {
    // Re-checked whole: a hand-edited record never widens it (an --admin only by a tap, only on its shape).
    if (typeof r.card !== 'string' || !CARD_ID_RE.test(r.card) || (r.by !== 'tap' && r.by !== 'words')) return undefined;
    if (r.ref !== undefined && (typeof r.ref !== 'string' || !MSG_REF_RE.test(r.ref))) return undefined;
    if (!cardCovers(step).ok) return undefined;
    const want = mergeOf(step, CARD_MERGE_RE);
    if (want ? !sameMerge(r.merge, want) : r.merge !== undefined) return undefined;
    if (want?.admin && r.by !== 'tap') return undefined;
    return { source: 'card', step, card: r.card, by: r.by, ...(typeof r.ref === 'string' ? { ref: r.ref } : {}), ...(want ? { merge: want } : {}) };
  }
  if (r.source !== undefined && r.source !== 'msg') return undefined;
  if (typeof r.ref !== 'string' || !MSG_REF_RE.test(r.ref)) return undefined;
  let merge: OutwardMerge | undefined;
  if (r.merge !== undefined) {
    const m = r.merge as Record<string, unknown> | null;
    const shape = MERGE_STEP_RE.exec(step);
    if (!m || typeof m !== 'object' || !shape || m.pr !== Number(shape[1]) || m.method !== shape[2]
      || (m.deleteBranch !== undefined && m.deleteBranch !== true) || (m.deleteBranch === true) !== !!shape[3]) return undefined;
    merge = { pr: m.pr as number, method: m.method as OutwardMerge['method'], ...(m.deleteBranch === true ? { deleteBranch: true } : {}) };
  }
  return { ...(r.source === 'msg' ? { source: 'msg' as const } : {}), step, ref: r.ref, ...(words ? { words } : {}), ...(merge ? { merge } : {}) };
}

const unquote = (s: string): string => s.replace(/[«»]/g, '"');

/** The exact merge command a `merge` grant allows. */
export function mergeCommand(m: OutwardMerge): string {
  return `gh pr merge ${m.pr} --${m.method}${m.deleteBranch ? ' --delete-branch' : ''}${m.admin ? ' --admin' : ''}`;
}

/** A rule grant checked again at the child's start found its rule no longer active (C7). */
export const RULE_GONE_LINE = 'The standing rule this step came from is no longer active: do not run it; ask the Super.';

/**
 * The delivery in the SAME session (slowness audit unit 7, 2026-12-05): kitUP 4 Dec, the code
 * took 3 min and a second child started cold took 69 min to push it to staging, poll it and take
 * shots; deploy and screenshot children cost 4,699 active min across both Macs. The step runs
 * right after the commit, the deploy is waited on once with a bound, and the report says live or
 * failed with the URL.
 */
export const DELIVERY_CLAUSE = 'Run the step in this session right after your commit, never left for another job. A deploy it starts: wait once, bounded, with the Bash tool\'s timeout 600000 (`dreamcontext ci wait --url <deployed url> --expect "<text only the new version has in its served HTML>"`, or `ci wait --branch <branch>` for a GitHub Actions deploy; never an until/sleep loop), take the shots the job asks for, then report "live <url>" or "failed <url>" with the last answer and stop. ';

/**
 * The child's line for an outward step: what the server checked (his message, or his active
 * standing rule), the step, the limits, and a refused or failed command going to him as a run
 * card, never around the refusal. One line (team-roster's SERVER_LINE_RE strips it from the
 * owner's words).
 */
export function outwardLine(o: OutwardGrant): string {
  const said = isCardGrant(o) ? undefined : o.words;
  const cut = !!said && said.endsWith('…');
  const words = said ? ` His words${cut ? ' (their first 300 characters)' : ''}: «${unquote(said)}».` : '';
  const merge = !isRuleGrant(o) && o.merge ? o.merge : undefined;
  const head = isRuleGrant(o)
    ? `The server checked that rule ${o.rule} is his active standing rule; staging only, never production, release, publish or merge. The Super passed on this outward step from it, and you may run exactly it: «${unquote(o.step)}».`
    : isCardGrant(o)
      ? `The server checked that the owner ${o.by === 'tap' ? 'approved this exact command on his card (his own tap)' : 'said a plain yes to the card that showed him this exact command'}; the Super passed it on, and you may run exactly it: «${unquote(o.step)}».`
      : `The server checked that ref ${o.ref} is the owner's own message; the Super passed on this outward step from it, and you may run exactly it: «${unquote(o.step)}».`;
  const mergeClause = merge
    ? `Never force-push (--force, --force-with-lease, -f, a +refspec) and never merge locally or push onto the default branch; you may run exactly \`${mergeCommand(merge)}\`${merge.admin ? ' (his approval covers --admin for this one PR only; no other PR, no --auto)' : ''}. `
    : 'Never force-push (--force, --force-with-lease, -f, a +refspec) and never merge into the default branch (locally, by `gh pr merge` or by pushing onto it). ';
  return `${head}${words} `
    + 'Nothing wider: no other remote, branch, environment or target. If his words plainly contradict the step, do not run it: ask. '
    + mergeClause
    + 'A pull request you open carries its migration decision in its body, one line: `Migration: src/migrations/<file>.ts` (one per migration file) or `Migration: none - <why an install made before it needs nothing>`; the release refuses a PR without it. '
    + DELIVERY_CLAUSE
    + 'If a permission check refuses the command, or it cannot reach the network, never work around it: leave him a `dream-view` run card with that exact command, and say so in your report.';
}

/** A member's request that carries an approved outward step (K4, `team ask --outward`): the one
 *  way the member's child gets it (`delegate --for <item> --outward`), never a wider one. */
export function requestOutwardLine(item: string, o: OutwardGrant): string {
  const from = isCardGrant(o) ? 'his approval on a card that showed it' : isRuleGrant(o) ? `his active standing rule ${o.rule}` : `his own message ${o.ref}`;
  return `The server checked that this request carries an outward step the owner approved (${from}): «${unquote(o.step)}». `
    + `Pass exactly it to the child that runs it: \`dreamcontext super delegate --for ${item} --outward "<that step>" …\`. `
    + 'Never widen it, never run it around a refusal, never force-push; a refused or failed command goes to him as a run card.';
}

// ─── What a grant may cover (S2) ─────────────────────────────────────────────

const TR_PLAIN: Record<string, string> = { ı: 'i', ç: 'c', ş: 's', ğ: 'g', ü: 'u', ö: 'o' };
const fold = (s: string): string => s.toLocaleLowerCase('tr').replace(/[ıçşğüö]/g, (c) => TR_PLAIN[c]);

/** A rule's words name the kind of step (S2 a). */
const RULE_KIND_RE = /(?<![a-z0-9])(?:staging\w*|gonder\w*|push\w*|pr|deploy\w*|yayinla\w*)(?![a-z0-9])/;
/** Never on a rule (S2 c): whole words. */
export const OUT_OF_SCOPE_RE = /(?<![\w-])(?:production|prod|--prod|live|canli\w*|release|publish|npm publish|gh release|merge|gh pr merge|force|--force(?:-with-lease)?|-f|--admin|--auto)(?![\w-])|(?:^|\s)\+[\w./:-]+/;
/** Never in any grant: force, --admin, --auto, a local merge (a push onto the default branch: `pushesDefault`). */
const NEVER_RE = /(?<![\w-])(?:--force(?:-with-lease)?|-f|--admin|--auto|git\s+merge)(?![\w-])|(?:^|\s)\+[\w./:-]+/;
/** A merge word in a step. */
const MERGE_WORD_RE = /(?<![\w-])merge(?![\w-])/;
/** His words name merging (D13, folded). */
const MERGE_VERB_RE = /(?<![a-z0-9])(?:birlestir\w*|merge\w*|mergele\w*)(?![a-z0-9])/;
/** A merge said NOT to happen (folded): "do not merge", "merge etme", "birleştirme", "mergeleme". */
const MERGE_NEG_RE = /(?<![a-z0-9])(?:(?:do not|don't|dont|never|no)\s+merge\w*|merge\s+(?:etme|yapma)\w*|mergeleme\w*|birlestirme(?:yin|yiniz)?)(?![a-z0-9])/g;
/** Production or live as a token, a hyphenated name too (`acme-prod`, `--prod`), folded. */
const PROD_TOKEN_RE = /(?<![a-z0-9])(?:production|prod|live|canli\w*)(?![a-z0-9])/;
/** The default branch in any spelling a push destination takes. */
const DEFAULT_BRANCH_RE = /^(?:refs\/heads\/|heads\/|refs\/remotes\/[^/]+\/|origin\/)?(?:main|master)$/i;
/** Shell substitution, which runs a command inside any argument, even a double-quoted one; a
 *  backslash or a brace, which the shell rewrites (`ma\\in`, `{main,x}`). */
const SUBST_RE = /[`$\\{]|<\(|>\(/;
/** A git alias set on the line (`git -c alias.x=push x …`), which hides the real subcommand. */
const GIT_ALIAS_RE = /(?:^|\s)(?:-c\s*|--config-env[=\s]+)alias\./i;

// ─── Reading a step as commands, for the default-branch and local-merge checks ──────────────────

/** Simple commands: joined by `&&`, `||`, `;`, `|`, `&`, a line, parentheses. */
const CMD_SPLIT_RE = /&&|\|\||[;|&\n()]/;
/** Prose pieces inside one command: ", ", ", then", " and ", " ve ", " sonra ". */
const PROSE_SPLIT_RE = /,\s+(?:(?:and|then|ve|sonra|ardindan)\s+)?|\s(?:and|then|ve|sonra|ardindan)\s/i;
/** Words that run the next one as the command (`sudo git push`, `env X=1 git push`). */
const PREFIX_WORDS: readonly string[] = ['sudo', 'command', 'exec', 'env', 'time', 'nohup', 'nice', 'npx'];
/** git's own options before its subcommand that take the next word (`git -C dir push`). */
const GIT_GLOBAL_VALUE: readonly string[] = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'];
/** `git push` options that take a value. */
const PUSH_VALUE_FLAGS = new Set(['-o', '--push-option', '--repo', '--exec', '--receive-pack']);

/** Every command piece of a step, as words. Quotes are removed, as the shell removes them, so
 *  `git push origin "main"` reads as the push onto main it is. */
function pieces(step: string): string[][] {
  return step.replace(/["']/g, '').split(CMD_SPLIT_RE)
    .flatMap((seg) => seg.split(PROSE_SPLIT_RE))
    .map((seg) => seg.trim().split(/\s+/).filter(Boolean))
    .filter((t) => t.length > 0);
}

/** The binary of a piece (its base name) and the words after it, env assignments and prefixes skipped. */
function binOf(t: readonly string[]): { bin: string; rest: string[] } | null {
  let i = 0;
  while (i < t.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t[i]) || PREFIX_WORDS.includes(t[i]))) i += 1;
  const head = t[i];
  if (!head) return null;
  return { bin: head.slice(head.lastIndexOf('/') + 1).toLowerCase(), rest: t.slice(i + 1) };
}

/** A git piece's subcommand and its words, git's own options skipped; null: not git. */
function gitSub(t: readonly string[]): { sub: string; args: string[] } | null {
  const b = binOf(t);
  if (!b || b.bin !== 'git') return null;
  let i = 0;
  while (i < b.rest.length && b.rest[i].startsWith('-')) {
    if (!b.rest[i].includes('=') && GIT_GLOBAL_VALUE.includes(b.rest[i])) i += 1;
    i += 1;
  }
  return { sub: (b.rest[i] ?? '').toLowerCase(), args: b.rest.slice(i + 1) };
}

interface GitPush { flags: string[]; remote?: string; refspecs: string[] }

/** The `git push` of a piece, parsed (`git -C dir push` too), or null when it is none. */
function gitPushOf(t: readonly string[]): GitPush | null {
  const g = gitSub(t);
  if (!g || g.sub !== 'push') return null;
  const flags: string[] = [];
  const pos: string[] = [];
  for (let i = 0; i < g.args.length; i++) {
    const x = g.args[i];
    if (x.startsWith('-')) { flags.push(x); if (!x.includes('=') && PUSH_VALUE_FLAGS.has(x)) i++; continue; }
    pos.push(x);
  }
  return { flags, remote: pos[0], refspecs: pos.slice(1) };
}

/** Where a refspec lands: the part after `:` (an empty source = a delete), else the name itself. */
const refDest = (r: string): string => { const x = r.replace(/^\+/, ''); const i = x.indexOf(':'); return i >= 0 ? x.slice(i + 1) : x; };

/**
 * S2: does the step push onto (or delete, mirror, push all onto) the default branch? The push's own
 * refspecs decide, whatever git options come first; another command in the line never counts
 * (`gh pr create --base main` is no push). A piece that says "push" without a git command (prose,
 * `sh -c git push …`) counts when it names main or master in any spelling.
 */
export function pushesDefault(step: string): boolean {
  for (const t of pieces(step)) {
    const p = gitPushOf(t);
    if (p) {
      if (p.flags.some((f) => f === '--mirror' || f === '--all')) return true;
      if (p.refspecs.some((r) => DEFAULT_BRANCH_RE.test(refDest(r)))) return true;
      continue;
    }
    if (gitSub(t)) continue;
    const c = t.join(' ').toLowerCase();
    if (/(?<![\w-])push\w*/.test(c) && !/\bgh\s+pr\b/.test(c) && /(?:^|[\s:(])(?:refs\/heads\/|origin\/)?(?:main|master)(?![\w/-])/.test(c)) return true;
  }
  return false;
}

/** Never in any grant: shell substitution or escapes, a git alias, a force (`-f` inside `-uf` too), --admin, --auto, a +refspec, a local merge, a push onto the default branch. */
function neverStep(step: string): boolean {
  if (SUBST_RE.test(step)) return true;
  if (NEVER_RE.test(fold(step.replace(/["']/g, '')))) return true;
  if (GIT_ALIAS_RE.test(step.replace(/["']/g, ''))) return true;
  if (pieces(step).some((t) => gitSub(t)?.sub === 'merge' || (gitPushOf(t)?.flags ?? []).some((f) => /^-[a-z]*f[a-z]*$/i.test(f)))) return true;
  return pushesDefault(step);
}

// ─── A rule grant: exact shapes only (owner, 22 Nov: "sabit kalıpla") ───────────────────────────

/** A name a shape may hold: letters, digits, `.`, `_`, `/`, `-`, never starting with `-`. */
const NAME = String.raw`[A-Za-z0-9._][A-Za-z0-9._/-]*`;
/** The one command a standing rule may grant, whole (Super for the owner, 22 Nov r7: "yalnız düz,
 *  tek bir git push <remote> <ref>:staging"): no flag, no quotes, nothing joined to it (`&&`, `;`,
 *  `|`), no redirection, substitution or subshell. A PR, a deploy or anything else is his message or a card. */
const RULE_PUSH_RE = new RegExp(String.raw`^git push [A-Za-z][A-Za-z0-9_-]* ${NAME}:staging$`);

type RuleKind = 'push' | 'pr' | 'deploy';

/** The one sentence a rule grants by (owner, 22 Nov r5: "sabit cümle"), folded: "staging'e kendin
 *  push et, PR aç ve deploy et" or any of its parts in any order. His prose is never read for
 *  permission: a ban or a condition in it cannot be mistaken for one. */
const RULE_PART = String.raw`(push et|pr ac|deploy et)`;
const RULE_SENTENCE_RE = new RegExp(String.raw`^staging'?e kendin ${RULE_PART}(?:(?:, | ve )${RULE_PART})*\.?$`);
const RULE_PART_KIND: Record<string, RuleKind> = { 'push et': 'push', 'pr ac': 'pr', 'deploy et': 'deploy' };
/** The sentence a refusal shows. */
export const RULE_SENTENCE = "staging'e kendin push et, PR aç ve deploy et";

/** The kinds his rule's words grant: only the fixed sentence (or its parts) counts; anything else
 *  grants none. A rule he said again holds each saying (joined by " / "): every saying must be the
 *  sentence, and only the kinds all of them name are granted. */
function ruleKinds(words: string): Set<RuleKind> {
  let kinds: Set<RuleKind> | null = null;
  for (const saying of words.split(' / ')) {
    const w = saying.replace(/[\u2018\u2019`]/g, "'").replace(/\s+/g, ' ').trim();
    if (!RULE_SENTENCE_RE.test(w)) return new Set();
    const these = new Set<RuleKind>([...w.matchAll(/push et|pr ac|deploy et/g)].map((m) => RULE_PART_KIND[m[0]]));
    kinds = kinds ? new Set([...kinds].filter((k: RuleKind) => these.has(k))) : these;
  }
  return kinds ?? new Set();
}

/** His words with every merge said not to happen taken out. */
const withoutNegatedMerge = (s: string): string => s.replace(MERGE_NEG_RE, ' ');

export type GrantVerdict = { ok: true; merge?: OutwardMerge } | { ok: false; error: 'outward_out_of_scope'; message: string };

/** May a standing rule with these words grant this step (S2 for `rule`)? Pure. */
export function ruleCovers(step: string, ruleWords: string, _stagingHost: string | null): GrantVerdict {
  const out = (why: string): GrantVerdict => ({ ok: false, error: 'outward_out_of_scope', message: `a standing rule allows only a staging push: ${why}; anything else is his word in a message, or \`super ask\` him` });
  const rw = fold(ruleWords);
  if (!RULE_KIND_RE.test(rw)) return out('this rule\'s words name no push, PR, deploy or staging');
  const f = fold(step);
  if (OUT_OF_SCOPE_RE.test(f) || PROD_TOKEN_RE.test(f) || neverStep(step)) return out('the step names production, live, a release, a publish, a merge, a force, the default branch or a shell substitution');
  if (!RULE_PUSH_RE.test(step.trim())) return out('a rule grants only one plain `git push <remote> <ref>:staging`, nothing joined to it (no `&&`, `;`, `|`, redirection or subshell), no flag; a PR, a deploy or anything else is his word in a message or a card');
  if (!ruleKinds(rw).has('push')) return out(`a rule grants the push only when its words are exactly "${RULE_SENTENCE}" or its push part`);
  return { ok: true };
}

/** Shipping or approving words (K4, folded): "canlıya al", "yayınla", "onaylıyorum", "onay veriyorum". */
const SHIP_VERB_RE = /(?<![a-z0-9])(?:canliya\s+(?:al|cik|cikar|gec)\w*|yayinla\w*|onayl\w*|onay\s+ver\w*|ship\w*|approve\w*)(?![a-z0-9])/;
/** The same said NOT to happen: "yayınlama", "onaylamıyorum", "canlıya alma", "don't ship". */
const SHIP_NEG_RE = /(?<![a-z0-9])(?:yayinlam\w*|onaylam\w*|canliya\s+(?:alma|cikma|cikarma|gecme)\w*|onay\s+verme\w*|(?:do not|don't|dont|never|no)\s+(?:ship|approve)\w*)(?![a-z0-9])/g;

/** His words name this PR's merge (D13, K4): a merge verb, or the PR's own number beside a
 *  ship or approval verb ("3075'i canlıya al", "#3075 onaylıyorum"). A yes with no number names
 *  nothing: that is a step card's (`cardCovers`), never a message's. */
function namesMerge(words: string, pr: number): boolean {
  const w = withoutNegatedMerge(fold(words));
  if (MERGE_VERB_RE.test(w)) return true;
  const ship = w.replace(SHIP_NEG_RE, ' ');
  return new RegExp(`(?<![0-9])#?${pr}(?![0-9])`).test(ship) && SHIP_VERB_RE.test(ship);
}

/** May his message with these words grant this step (S2 for `msg`, D13)? Pure. A message never
 *  grants `--admin`: only his tap on a step card does (K4). */
export function messageCovers(step: string, words: string | null): GrantVerdict {
  const out = (why: string): GrantVerdict => ({ ok: false, error: 'outward_out_of_scope', message: `${why}; the child never merges locally, never force-pushes and never pushes onto the default branch` });
  const f = fold(step);
  if (!MERGE_WORD_RE.test(withoutNegatedMerge(f))) {
    if (neverStep(step)) return out('the step forces, uses --admin or --auto, merges locally or pushes onto the default branch');
    return { ok: true };
  }
  if (CARD_MERGE_RE.exec(step.trim())?.[4]) return out('a merge with --admin is granted only by his tap on a step card that shows that exact command (`super ask --step "<command>"`), never by a message');
  const merge = mergeOf(step, MERGE_STEP_RE);
  if (!merge) return out('a merge is granted only as `gh pr merge <n> --squash|--merge|--rebase [--delete-branch]`');
  if (!words || !namesMerge(words, merge.pr)) return out('his message does not name merging (or this PR\'s number with "canlıya al", "yayınla" or "onayla"): open a step card instead, `super ask --step "<command>"`');
  return { ok: true, merge };
}

/** May a step card show (and his approval grant) this command (K4)? Pure. What any grant refuses
 *  stays refused (force, --auto, a local merge, a push onto the default branch, a substitution);
 *  the one widening: `--admin` on a `gh pr merge <n>` of the exact shape, for that PR only. */
export function cardCovers(step: string): GrantVerdict {
  const out = (why: string): GrantVerdict => ({ ok: false, error: 'outward_out_of_scope', message: `${why}; a step card never forces, never merges locally and never pushes onto the default branch` });
  if (!MERGE_WORD_RE.test(withoutNegatedMerge(fold(step)))) {
    if (neverStep(step)) return out('the step forces, uses --admin or --auto outside a PR merge, merges locally, pushes onto the default branch or runs a shell substitution');
    return { ok: true };
  }
  const merge = mergeOf(step, CARD_MERGE_RE);
  if (!merge) return out('a merge is shown only as `gh pr merge <n> --squash|--merge|--rebase [--delete-branch] [--admin]`');
  return { ok: true, merge };
}
